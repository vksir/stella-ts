## MCP 面板（`mcp.e2e.mjs`）

验证侧栏「MCP」入口与面板：

1. 面板列出配置里的服务，状态行含命名空间（`mcp__<server>`）与「已连接 · N 个工具」；
2. 点「停用」→ 状态变「已停用」；点「启用」→ 回到「已连接」（动作写回 `mcp.json`，热加载摘掉又装回工具）；
3. 面板底部给出运行实例正在用的 `mcp.json` 与 `mcp.log` 绝对路径。

用例会临时写入 `mcp.json` 指向 stdio fixture（`server/test/fixtures/mcp-server.mjs`），
开始前备份、结束后原样恢复。

### 运行

```bash
npm run test:e2e:mcp
```

需要本机跑一个 faux 模式的 Stella（`STELLA_FAUX=1 npm run dev`）。可选环境变量：
`STELLA_E2E_URL`、`STELLA_E2E_TOKEN`、`STELLA_E2E_MCP_CONFIG`（运行实例用的 `mcp.json` 路径，
默认仓库根 `data/mcp.json`）、`STELLA_E2E_TIMEOUT_MS`。截图在 `shots/e2e-mcp/`。

# E2E 测试

真实浏览器用例，依赖已启动的 Stella 与 `agent-browser`；不在 `npm test` 里跑（需要真实模型、耗时与 token 成本都不适合每次单测）。

## 手机回车与 composer 布局（`mobile.e2e.mjs`）

验证「手机 Enter 换行、桌面 Enter 发送」这对行为，以及手机上模型 / 停止 / 发送三个控件的布局：

1. 桌面（鼠标）上输入后按 Enter → 消息发出、输入框清空，`enterkeyhint` 是 `send`；
2. `set device "iPhone 16"` + CDP `Emulation.setTouchEmulationEnabled` 后 `(pointer: coarse)` 成立、`enterkeyhint` 变成 `enter`；
3. 手机上输入后按 Enter → 输入框里多出一个换行符，消息没有发出、也没有启动运行；
4. 手机上点发送按钮 → 消息才发出，两行内容都在；
5. 手机上开着指令菜单按 Enter → 仍然只换行，不补全也不发送；
6. 393 / 360 / 320px 三档宽度下把模型名换成部署里最长的那个：模型选择器不溢出自己的格子，
   与停止按钮、停止与发送之间的间距都 ≥ 8px（修复前模型名会压到停止按钮上）；
7. 同样三档宽度下打开模型下拉：整个菜单落在屏幕里（修复前 360/320px 会从左边溢出）；
8. 回到桌面宽度：下拉仍贴着模型区，位置没被手机那套夹取挪动。

`set device` 只改视口与 UA，不打开触摸，媒体查询仍是 `pointer: fine`；用例额外用
CDP 的 `Emulation.setTouchEmulationEnabled` 把触摸打开（DevTools 手机模式就是这么做的）。

### 运行

```bash
npm run test:e2e:mobile
```

faux 模式（`STELLA_FAUX=1`）即可跑，不需要真实模型。可选环境变量：
`STELLA_E2E_URL`、`STELLA_E2E_TOKEN`（缺省读仓库根 `.env` 的 `STELLA_TOKEN`）、`STELLA_E2E_TIMEOUT_MS`。
用例会新建会话，结束后通过 API 删除；截图在 `shots/e2e-mobile/`（`shots/` 已 gitignore）。

## 上下文页（`context.e2e.mjs`）

验证会话头部的「上下文」Tab（取代原来的「轨迹」页）：

1. 头部只剩「对话 / 上下文」两个 Tab，没有「轨迹」；
2. 首轮回答后，系统提示词包含人设与技能目录，但没有 `<codemode>` 段（code mode 的调用提示在工具描述末尾）；
3. 工具列表包含 `bash` 等声明，其描述带 `Codemode: `tools.bash(args)` resolves to …`，展开任一工具能看到参数 JSON Schema。

### 运行

```bash
npm run test:e2e:context
```

可选环境变量与思考用例相同：`STELLA_E2E_URL`、`STELLA_E2E_TOKEN`（缺省读仓库根 `.env` 的 `STELLA_TOKEN`）、`STELLA_E2E_PROMPT`、`STELLA_E2E_TIMEOUT_MS`。

用例会新建一个真实会话、发送一条短消息，完成后通过 API 删除它；截图在 `shots/e2e-context/`（`shots/` 已 gitignore）。

## 轮次末尾分支（`fork.e2e.mjs`）

验证轮次末尾的分支（fork）入口：

1. 每个已完成轮次的收尾操作行都有「从这一轮分支出新会话」按钮，紧跟在复制按钮之后；
2. 点第一轮的分支按钮 → 切到新会话，历史只到第一轮为止（第二轮的用户消息与回答都不在）；
3. 新会话标题沿用父标题并递增序号（`标题(1)`）；
4. 新会话可以独立继续，父会话不出现分支会话里后来的消息（两个会话互不污染）。

### 运行

```bash
npm run test:e2e:fork
```

faux 模式（`STELLA_FAUX=1`）即可跑，不需要真实模型。可选环境变量与其它用例相同：
`STELLA_E2E_URL`、`STELLA_E2E_TOKEN`（缺省读仓库根 `.env` 的 `STELLA_TOKEN`）、`STELLA_E2E_TIMEOUT_MS`。
用例会新建会话并自动删除它和它分出的会话；截图在 `shots/e2e-fork/`（`shots/` 已 gitignore）。

## 侧栏会话状态（`session-status.e2e.mjs`）

验证侧栏每行前面的三档状态图标：

1. 在会话 A 发出一条慢回答后立刻切到新会话：A 行出现「运行中」转环（蓝色）；
2. 运行结束（不刷新）：A 行变成「未读」实心点（绿色），aria-label 带「未读」；
3. 刷新页面：`localStorage` 里的未读标记恢复，A 行仍显示未读；
4. 打开 A：变成「已读」留白（状态槽保留、标题不左移），未读标记从 `localStorage` 中清除。

回答要持续到客户端第一次轮询看到「运行中」。faux 模式启动时设
`STELLA_FAUX=1 STELLA_FAUX_RATE=5` 把固定回答放慢；真实模型用默认的长提示词即可。
若运行太快错过窗口，用例会直接报错并提示调慢。

### 运行

```bash
npm run test:e2e:status
```

可选环境变量与其他用例相同：`STELLA_E2E_URL`、`STELLA_E2E_TOKEN`（缺省读仓库根 `.env`
的 `STELLA_TOKEN`）、`STELLA_E2E_PROMPT`、`STELLA_E2E_TIMEOUT_MS`。用例会新建会话，
结束后通过 API 删除；截图在 `shots/e2e-session-status/`（`shots/` 已 gitignore）。

## 切换会话 / 首屏不闪欢迎页（`session-switch.e2e.mjs`）

验证「还没加载」不会被当成「没有内容」：

1. **切换会话**：从一个有内容的会话点到另一个，整段切换里欢迎页一次都不许进。
   判定看两样：欢迎页节点有没有被插进 DOM（MutationObserver，跟帧率/网络快慢无关），
   以及逐帧快照里有没有画出来（用户真能看到的）；
2. **新建会话**：欢迎页与切换同一拍到位，中间不闪「空的对话页」（既没欢迎页也没消息）；
3. **首屏**：有会话时「退出 → 重新登录」，外壳挂载到列表落地这段同样一次欢迎页都不进，
   直接落到上次打开的会话（列表还没到之前界面留白）；
4. **侧栏与回复框不闪**：切到一个本页还没打开过的会话（设置晚一拍才到），侧栏工作区名、
   回复框的工作区 chip / 模型名 / 用量行都不能改字、染灰或消失。

修复前的表现：切到一个有历史的会话会先画一帧「今天，想做点什么？」再换成目标会话；
同时侧栏工作区名跳成「本地工作区」、回复框变成「工作目录」/「加载中…」、
用量行整块拆掉再回来。本地约 1~2 帧，慢网络下更久。

### 运行

```bash
npm run test:e2e:switch
```

faux 模式（`STELLA_FAUX=1`）即可跑，不需要真实模型；但**必须启用登录**（配了 `STELLA_TOKEN`，
否则退出登录按钮不出现，首屏那一拍重现不了）。可选环境变量与其他用例相同：
`STELLA_E2E_URL`、`STELLA_E2E_TOKEN`（缺省读仓库根 `.env` 的 `STELLA_TOKEN`）、`STELLA_E2E_TIMEOUT_MS`。
用例会新建会话，结束后通过 API 删除；截图在 `shots/e2e-session-switch/`（`shots/` 已 gitignore）。

## 思考强度与 provider 显示（`thinking-level.e2e.mjs`）

验证 composer 模型位的思考强度控制与 provider 名称：

1. 模型位显示 `provider/modelId · 思考强度`（provider 前缀必须在，不能只有模型友好名）；
2. 点开是两级菜单：根页只有「模型 / 思考强度」两行，模型值与模型位一致，没有解释 provider
   或降级机制的说明文字；
3. 思考强度面板列出七档（关闭 / 极低 / 低 / 中 / 高 / 极高 / 最高），当前档有勾选；
4. 选一个与当前不同的档（新部署下是「高」，重复跑时目标会换成「低」）后菜单收起、
   模型位立刻更新，服务端 settings 的 `thinkingLevel` 与目标档一致；
5. 刷新页面后仍是目标档——设置来自服务端，不是前端临时状态。

### 运行

```bash
npm run test:e2e:thinking-level
```

faux 模式（`STELLA_FAUX=1`）即可跑，不需要真实模型。可选环境变量与其他用例相同：
`STELLA_E2E_URL`、`STELLA_E2E_TOKEN`（缺省读仓库根 `.env` 的 `STELLA_TOKEN`）、`STELLA_E2E_TIMEOUT_MS`。
用例会新建会话，结束后通过 API 删除；截图在 `shots/e2e-thinking-level/`（`shots/` 已 gitignore）。

## 页脚速率（`rate.e2e.mjs`）

验证输入卡下方页脚里的速率读数：

1. 生成过程中出现 `#live-rate`：先只有首字耗时（`首字 Nms`），随后补齐输出速率（`N tok/s`），
   两者分别带 `data-first-token` / `data-tokens-per-second` 原始数值；
2. 速率在回答落定前就在变化：证明它是流式实时值，不是回答结束后补算的整段平均；
3. 回答落定后保留最近一次读数（`data-settled="true"`），常驻用量行（`#usage-dock`）仍在；
   读数不再变化，也不累计历史——否则短回答的速率只存在一两秒，一眨眼就看不到；
4. 第二次发送重新计时（重新出现首字与速率），prefill 期间可以暂时挂着上一轮，但不拿它充数；
5. 320px 窄屏下页脚仍是一行：首字那一段收起（只留速率），没有横向溢出。

### 前置条件

- agent-browser 在 PATH 上。
- Stella 已启动，且模型会**逐 token 流出**。faux 模式需要显式配速率（默认瞬时出完，
  不会产生流式 partial，用例会直接报错）：

```bash
STELLA_FAUX=1 STELLA_FAUX_RATE=10 npm run dev
```

- 登录密钥：优先 `STELLA_E2E_TOKEN`，否则读取仓库根 `.env` 的 `STELLA_TOKEN`。

### 运行

```bash
npm run test:e2e:rate
```

可选环境变量与其他用例相同：`STELLA_E2E_URL`、`STELLA_E2E_TOKEN`、`STELLA_E2E_TIMEOUT_MS`。
用例会新建会话，结束后通过 API 删除；截图在 `shots/e2e-rate/`（`shots/` 已 gitignore）。

## 思考文本（`thinking.e2e.mjs`）

验证三件事：

1. **流式中**：思考块自动展开，`.thinking-body` 有可见文字；
2. **完成后**：折叠行 `.thinking-preview` 显示第一行思考文本，而不是只有「N 字」；
3. **展开后**：`.thinking-body` 仍可看到完整内容。

### 前置条件

- agent-browser 在 PATH 上（`agent-browser --version` 能跑）。
- Stella 已启动（默认 `http://127.0.0.1:5811/`，即 `npm run dev` 的 web 端口）。
- 当前模型具备推理能力，且新建会话使用 `thinkingLevel` 不为 `off` 的预设。
  本地默认的 `opencode-go/deepseek-v4.1-flash` 可以触发思考。
- 登录密钥：优先 `STELLA_E2E_TOKEN`，否则读取仓库根 `.env` 的 `STELLA_TOKEN`。

### 运行

```bash
npm run test:e2e
```

可选环境变量：

```bash
STELLA_E2E_URL=http://127.0.0.1:5811/ \
STELLA_E2E_TOKEN=... \
STELLA_E2E_PROMPT='请严谨证明 0.999... 等于 1。' \
STELLA_E2E_TIMEOUT_MS=120000 \
npm run test:e2e
```

用例会新建一个真实会话并发送一条会触发 thinking 的消息；完成后通过 API 删除该会话（不影响已有会话）。截图在 `shots/e2e-thinking/`（`shots/` 已 gitignore）。

## 模型收藏跨浏览器（`model-favorites.e2e.mjs`）

验证收藏从浏览器本地迁到服务端运行配置后仍然工作：

0. 旧版 `localStorage` 里的收藏在启动时自动迁移到服务端一次，成功后删除旧键；
1. 浏览器 A 收藏一个模型：模型下拉出现「★ 收藏」组，星标点亮，`GET /api/models`
   的 `favorites` 包含它；
2. 浏览器 B（agent-browser 独立 session = 独立 localStorage）打开同一部署：收藏从服务端恢复，
   同一个模型在「★ 收藏」组里，且 `localStorage` 里没有旧的 `stella.model-favorites` 键；
3. 浏览器 B 取消收藏：服务端立即移除；
4. 浏览器 A 刷新：取消收藏同样生效（服务端权威，不是本地缓存）；
5. 用例结束恢复原收藏列表并删除新建的测试会话。

### 运行

```bash
npm run test:e2e:favorites
```

faux 模式（`STELLA_FAUX=1`）即可跑，不需要真实模型。可选环境变量与其他用例相同：
`STELLA_E2E_URL`、`STELLA_E2E_TOKEN`（缺省读仓库根 `.env` 的 `STELLA_TOKEN`）、`STELLA_E2E_TIMEOUT_MS`。
截图在 `shots/e2e-model-favorites/`（`shots/` 已 gitignore）。
