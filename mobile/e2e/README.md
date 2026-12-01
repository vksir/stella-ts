# 移动端 E2E

## 协议层（`protocol.e2e.mjs`）

不依赖模拟器：脚本自起一个 `STELLA_FAUX=1` 的服务端（临时数据目录），
用 `@stella/protocol` 的同一份解码器与真实 HTTP/SSE 交互。它验证的是
「手机端发出的请求形状 + 服务端响应」这一层——也就是最容易在重构时静默坏掉的部分。

覆盖：

1. `/api/auth/status` 要求登录；错误密钥 401；正确密钥换到票据；
2. 票据被认可；无票据访问 401；
3. 创建会话并出现在列表；
4. SSE 首帧能被 `createSseDecoder` 解析（`event: view`）；
5. 提交消息后流里出现 assistant 条目；
6. 断线重连带 `?from=<最新条目 + 1>` 可用；
7. 停止运行、删除会话、删除后列表不再出现。

```bash
npm run test:e2e:protocol --workspace @stella/mobile
# 或
node --import tsx mobile/e2e/protocol.e2e.mjs
```

不需要真实模型、不需要密钥；端口默认 5912（`STELLA_E2E_PORT` 可改）。

## 浏览器里跑同一份 UI（`scripts/serve-web.mjs`）

`expo export --platform web` 产出的是同一份 `src/` 的 react-native-web 渲染（原生模块走 shim）。
配一个同源代理就能在浏览器里做完整的交互验收——不需要模拟器。

```bash
# 1. 导出 web 产物
npx expo export --platform web --output-dir /tmp/mobile-web

# 2. 起一个 faux 服务端（零 key）
STELLA_FAUX=1 STELLA_FAUX_RATE=12 STELLA_PORT=5920 STELLA_HOST=127.0.0.1 \
  STELLA_TOKEN=<32 字符以上> STELLA_DATA_DIR=/tmp/stella-web-data \
  node --import tsx server/src/main.ts

# 3. 同源代理：静态产物 + /api 转发
node mobile/scripts/serve-web.mjs /tmp/mobile-web http://127.0.0.1:5920 5921
```

打开 `http://127.0.0.1:5921/`，服务端地址填它自己（同源），密钥填上面的 token。
已用它验证过的路径：

1. 启动 → 登录页 → 填地址与密钥 → 进入工作台；
2. 首个会话：空状态、提交后出现用户气泡与助手回答、会话标题进侧栏；
3. 流式：`STELLA_FAUX_RATE` 限速后可见文本逐步增长、页脚从「运行中」变「空闲」；
4. 顶栏三个 tab：对话 / 上下文（占用条与分解、系统提示词、工具列表）/ 账本（汇总卡、待确认、空状态）；
5. 左抽屉会话列表（搜索、归档筛选、状态点）、右抽屉详情（模型、状态、排队、上下文）；
6. 系统返回键关闭抽屉（Android 真机行为，浏览器里由 BackHandler shim 近似）。

这是开发期的验证手段，不是发布形态：`expo export --platform web` 不进构建产物，
`web` 平台只在 `mobile/` 里作为调试目标存在。

UI 层的真机验证要 Android SDK + 系统镜像 + 可用的硬件加速，属于开发机本地能力，
不适合放进每次 `npm test`。当前 UI 的正确性靠三件事保证：

- `mobile/src/**` 的纯逻辑单测（转写合并、Markdown 解析、地址归一、时间格式）；
- `expo export`（Metro 打包必须成功，能抓住解析/依赖/语法问题）；
- `npm run build:apk`（原生工程 + Hermes + 原生模块链接必须成功）。

真机/模拟器装包后的手工验收清单见根 `README.md` 的「手机端」一节。

## 真机 / 模拟器装包验收

浏览器验证不覆盖原生壳：Hermes bundle、明文 HTTP 策略、返回键、后台挂起都要在设备上看。
下面是实际跑过一遍的流程（Android 16 / API 36 模拟器，WHPX 加速，`-no-window`）。

```bash
# 一次性：镜像 + AVD（sdkmanager 不走镜像时很慢，见根 README）
avdmanager create avd -n stella -k "system-images;android-36;google_apis;x86_64" -d pixel_7

# 启动（无窗口，截图靠 adb screencap）
emulator -avd stella -no-snapshot -no-audio -no-boot-anim \
  -gpu swiftshader_indirect -no-window &
adb wait-for-device

# release：验证内嵌 bundle 能启动、明文 HTTP 被拦
adb install -r mobile/android/app/build/outputs/apk/release/app-release.apk
adb shell am start -n com.stella.mobile/.MainActivity
adb exec-out screencap -p > shots/apk/release.png

# debug：需要 Metro，完整跑登录 + SSE + 交互
adb uninstall com.stella.mobile
(cd mobile && npx expo start --port 8081 &)
adb reverse tcp:8081 tcp:8081
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.stella.mobile/.MainActivity
```

模拟器里的服务端地址写 `http://10.0.2.2:<端口>`（宿主回环）。输入用 `adb shell input text`，
它不能输空格（用 `%s`）和中文；要验证中文正文就从浏览器版验。

已跑过的清单：

1. release 包启动 → 登录页；填 `http://…` → 报 `CLEARTEXT … not permitted`（网络安全策略生效，
   已转成中文文案）；
2. debug 包启动 → 登录 → 进入空工作台（「发消息开始新会话」）；
3. 发消息 → 标题更新、用户气泡、回答落定；把 `STELLA_FAUX_RATE` 压到 4 后可见逐字增长 + 光标 + 停止按钮；
4. 点停止 → 回答停在半途，底部出现「已停止本次运行，已生成的部分已保留。」；
5. 三个 tab：上下文（2.0k/128.0k、系统/工具/消息分解、模型、系统提示词、工具声明）、
   账本（汇总卡、待确认、空状态，以及 **Android 专属**的「本机支持：通知监听、无障碍服务、短信；尚未启用」）；
6. 左抽屉（品牌、服务器、新会话、搜索、归档筛选、会话行、退出）与右抽屉（模型/状态/排队/上下文）；
7. 系统返回键先关右抽屉、再关左抽屉；
8. HOME 回桌面再回来：SSE 挂起重连，内容完整、无异常日志。

这轮暴露并修掉的两个真实 bug：

- SSE 收到 404 时没清 `source`，`open()` 的防重守卫会短路，界面卡在旧条目 + 永久「正在重连」；
- 缺 web 那种「已中断」标记。

没覆盖的部分：真实 HTTPS 反代（release 包只验证了明文被拦）、长会话「加载更早」分页、
多设备并发、多厂商 ROM 的键盘/手势差异。
