# 移动端：React Native + Expo，先 Android

> **Status: 已采纳（accepted）**。术语见 [GLOSSARY](../../GLOSSARY.md)；准入沿用 [ADR-0004](0004-login-key-over-trusted-localhost.md)。

## 问题

Stella 目前只有浏览器界面。要做一个手机应用，要求：

1. 对话能力与 Web 一致（会话、流式回答、思考、工具调用、上下文、断线补页）。
2. 手机上要有「对话之外」的账本窗口，账本数据最终落在 Stella 服务端数据库。
3. 将来用 Android 无障碍服务监听其它进程（如支付软件）自动记账——**本期不实现，但架构必须为它留位**。
4. 开发者没有移动端经验，现有资产是 TypeScript + React 18。

## Decision

- **React Native + Expo（SDK 58，development build / prebuild，不用 Expo Go）**。
  - 语言与 Web 一致，`@stella/protocol` 的契约类型、SSE 帧解码器、Markdown 的 mdast 解析、
    会话转写（`Transcript`）全部直接复用；只有渲染层要换成 RN 组件。
  - 采集能力走**原生模块**（Kotlin），由 Expo config plugin 注入
    `AccessibilityService` / `NotificationListenerService` 与权限声明。只在 `modules/` 里写一次。
  - 不用 Expo Go：它无法加载自定义原生模块，且无障碍服务必须注册进 `AndroidManifest.xml`。
- **信息架构采用「缩小版工作台」**，与 Web 的桌面三栏保持同一套语义：
  - 顶栏 = 菜单（左抽屉）+ 会话标题 + 新建/详情（右抽屉）。
  - 视图 tab = 「对话 / 上下文 / 账本」。账本是新增的第三个 tab，**不引入底部导航**，
    也不把桌面折叠行为改写成全新的信息架构。
  - 侧栏、详情栏在手机上各自是抽屉（对应 `web/src/styles/responsive.css` 的 900px / 1280px 两档退化）。
  - 不引入 expo-router / react-navigation：没有需要深链的多级页面，抽屉 + tab 的状态就是全部导航。
    少一套路由就少一套与 Web 的心智错位。
- **账本是服务端的数据，不是手机的本地库**：手机只做录入与展示，Agent 通过服务端工具查询。
  离线优先（本地队列 + 幂等上行）留到账本 API 落地时再做，但数据形状现在就按
  「金额整数分 + `source`/`source_ref`/`status` + 幂等去重」设计。
- **采集层只留契约，不实现**：`mobile/src/capture` 定义 `CaptureProvider`（能力探测 / 跳授权页 / 取本地队列）
  与账单草稿形状（金额整数分 + `source` + `occurredAt` + `rawText`），实现返回「支持但未启用」；
  iOS 一律 `supported: false`。账本页把这份状态直接展示出来。规则（包名 + 文本正则 + 金额提取）
  将来由服务端下发，App 不硬编码，避免支付 App 一更新就要发版。
- **iOS 的边界先说清**：iOS 没有读取其它 App 界面/通知/短信的能力，
  所以自动记账是 Android 专属；iOS 版 = 对话 + 账本（手动/服务端同步）。
  构建必须 macOS 或云端 macOS（EAS Build）——Windows 上可以写代码、出 Android 包，
  出 iOS 包需 EAS Build + Apple 开发者账号。

## Considered Options

- **Kotlin + Jetpack Compose（全原生）**：采集侧最省事、长期上限最高，
  但 Markdown 流式渲染、代码高亮、工具卡片全部从零重做，且要同时学 Kotlin 与 Android 平台。
  现有 TS 资产归零，第一期成本最高。
- **Flutter**：UI 一致性好，但 Dart 与现有资产零复用，Markdown/协议层同样重写；
  采集能力仍需写 platform channel。没有比 RN 更强的理由。
- **Capacitor 套壳**：能 100% 复用 Web 前端、一天出包，
  但长会话滚动、输入法、手势、内存全是 WebView 的短板，且「像 Web」正是要避免的——
  用户已经有浏览器。可作为一次性验证工具，不作为最终架构。
- **PWA**：无障碍、通知监听、后台常驻全部做不到，直接排除。
- **底部 Tab 导航（重新设计信息架构）**：手机上更原生，但与 Web 的入口语义分叉；
  用户选择了「缩小版工作台」，账本改挂顶栏 tab。

## Consequences

- `mobile/` 成为第三个 workspace；Metro 需要 monorepo 配置（`watchFolders` + 两级 `nodeModulesPaths`）。
- SSE 在 RN 里没有 `response.body.getReader()`，传输层换成 XHR 增量 `responseText`；
  帧解析仍在 `@stella/protocol`，两端共用同一份测试。（见 ADR-0022）
- 票据存 `expo-secure-store`（加密），服务端地址存 AsyncStorage。
  Web 端「浏览器不持有登录密钥」的约定在手机端不变：只存 30 天票据。
- 进入后台断开 SSE、停止轮询；回前台重连（移动网络下长连接不能假设一直活着）。
- 无障碍与通知采集的入口先隐藏。落地时新增 `modules/capture`，不改动现有页面结构：
  账本的「待确认」收件箱就是它的落点。
- 已知边界：无 expo-router 意味着没有系统级深链与多窗口；出现这类需求时再补，不在第一期预支。
- **Windows 构建受限**：RN 新架构的 codegen 目录会撞 `MAX_PATH`（260）。
  `react-native-safe-area-context` 的 `build/generated/source/codegen/...` 路径实测超过 300 字符，
  ninja 直接报 `Filename longer than 260 characters`。不改系统设置时的绕法是避开该库：
  安全区改用 `StatusBar.currentHeight`（Android）；要正式支持 iOS 剧头屏时，
  先启用 Windows 长路径（`LongPathsEnabled=1`，需管理员），再决定是否装回它。
