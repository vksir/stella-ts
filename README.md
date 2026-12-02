# Stella

Stella 是一个万用日常型 Web Agent：通过浏览器页面对话，能读写文件、运行命令来协助完成各类任务（不偏科于编程）。对话能力构建在 [`@earendil-works/pi-durable`](https://www.npmjs.com/package/@earendil-works/pi-durable)（1.5.1，精确锁定）之上：SQLite 单文件持久化、进程重启后会话与历史完整恢复、未完成的运行可续跑。

领域术语见 [`GLOSSARY.md`](GLOSSARY.md)，架构决策见 [`docs/adr/`](docs/adr/)。

## 目录结构

```
skills/   内置技能（随代码发布、只读；用户技能在 data/skills/）
packages/protocol/  跨端契约：服务端数据形状、纯转换函数、SSE 帧解码器（Web 与移动端共用）
server/   服务端（Node 24、TS ESM、Hono + @hono/node-server、pi-durable Harness）
web/      前端（React 18 + Vite 6；渲染内核参考 dsh：每 key 订阅 + 增量 Markdown；外观按 dsh 骨架的现代三栏工作台）
mobile/   Android 客户端（Expo SDK 58 + React Native；信息架构是 Web 的「缩小版工作台」）
data/     运行时数据（SQLite 数据库、默认工作区 data/workspace、技能目录 data/skills，已 gitignore）
```

## 快速开始

需要 Node ≥ 24（用了内置 `node:sqlite`）。

```bash
npm install
npm run dev        # 并行起 server(:5810) 与 Vite(:5811)，浏览器打开 http://localhost:5811
```

生产模式：

```bash
npm run build
npm start          # node server/dist/main.js，同时伺服 web/dist，打开 http://localhost:5810
```

线上部署（本机推产物 / 服务器 git pull 自部署）见 [`scripts/deploy/README.md`](scripts/deploy/README.md)。

### 免 key 体验（faux 模式）

没有 API key 也能体验页面与消息流程：

```bash
# Windows (cmd)：set STELLA_FAUX=1&& npm run dev
# 或写入 .env：STELLA_FAUX=1
```

faux 模式使用固定示例回答与内存存储，不读 key、不落盘。

### 真实对话

```bash
cp .env.example .env   # 然后编辑 .env
```

在 `.env` 中配置任一 provider 的 key（`DEEPSEEK_API_KEY`、`ZAI_API_KEY`、`MOONSHOT_API_KEY`、`OPENROUTER_API_KEY`、`OPENCODE_API_KEY`、`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GROQ_API_KEY`、`XAI_API_KEY`），配了 key 的 provider 自动启用。注意 `STELLA_DEFAULT_MODEL` 要写成 pi-ai 模型目录里存在的 `provider/modelId`（缺省 `deepseek/deepseek-chat` 不在 1.5.1 目录中时会自动改用该 provider 的第一个模型并提示，建议显式设置，如 `opencode-go/deepseek-v4.1-flash` 或 `deepseek/deepseek-flash`）。一个 key 都没有时启动会给出明确中文报错。

## 常用命令（仓库根）

| 命令 | 作用 |
|---|---|
| `npm run dev` | 并行启动 server（tsx watch）与 web（Vite），`/api` 代理到 server |
| `npm run dev:mobile` | 启动 Expo 开发服务器（需要先在手机上装 development build） |
| `npm run dev:android` | 一条命令：模拟器 + faux 服务端 + Metro + adb reverse + 装 debug 包（见「手机端」） |
| `npm run build` | 构建 server（tsc）与 web（vite build） |
| `npm start` | 运行构建产物（同时伺服 web/dist） |
| `npm test` | 跑全部测试（零网络零 key）；`test:server` / `test:web` / `test:mobile` 可单跑 |
| `npm run test:e2e` | 真实浏览器 E2E（需要运行中的 web + 推理模型 + login key）；见 `web/e2e/README.md` |
| `npm run test:e2e:protocol --workspace @stella/mobile` | 移动端协议层 E2E：自起 faux 服务端，跑登录 / SSE / 提交 / 重连 / 删除 |
| `npm run build:apk --workspace @stella/mobile` | 构建 Android debug APK（需 `ANDROID_HOME` 与 `JAVA_HOME`） |
| `npm run typecheck` | 全部 workspace 的 tsc strict 检查 |

## 手机端（Android）

`mobile/` 是一个 Expo（React Native）应用。信息架构是 Web 的「缩小版工作台」：顶栏三个视图 tab
（对话 / 上下文 / 账本），会话列表与详情栏在手机上各自是抽屉。账本页目前是结构占位——
采集与服务端账本 API 尚未接入，见 [`docs/adr/0021-mobile-app-react-native-expo.md`](docs/adr/0021-mobile-app-react-native-expo.md)。

首次构建需要 JDK 17+、Android SDK（platform-tools 与任一 platform；AGP 9 会按需自动拉 build-tools 37 / platform 37）与 **NDK 27.1**（React Native 新架构的 prefab 依赖需要它）。Windows 上请把路径写成盘符风格（`C:/...`）；MSYS 风格（`/c/...`）会被 JDK 当成相对路径，AGP 直接报“文件名、目录名或卷标语法不正确”。

`sdkmanager` 不支持自定义下载源，国内直连 `dl.google.com` 实测约 200 KB/s（NDK 要下一个小时）。
SDK 包可以手动从镜像（如腾讯云 `mirrors.cloud.tencent.com/AndroidSDK/`）下载 zip，解压到
`$ANDROID_HOME/ndk/<版本>/` 即可，`source.properties` 存在就算装好。

```bash
# 跑 App 只需要 SDK 的工具在 PATH 里（ANDROID_HOME 可设可不设，脚本会从 adb 反推 SDK 根）
export PATH="$PATH:<sdk>/platform-tools:<sdk>/emulator"
npm run dev:android

# 构建 APK 额外需要 JAVA_HOME（Gradle 不会从 PATH 猜 JDK）
export JAVA_HOME="C:/path/to/jdk-21"
npm run build:apk --workspace @stella/mobile
```

想永久生效（Windows）就在「系统环境变量」里给 `Path` 加两个目录、再建 `JAVA_HOME`；
不必动 `ANDROID_HOME`。（`ANDROID_HOME` 真正的用途是给 Gradle/AGP 定位 platform、build-tools、NDK，
以及给 `emulator` 定位 system-image；两者都能被脚本自动探测到。）

`dev:android` 的参数：`--headless`（模拟器无窗口）、`--device`（用已连接的手机，不启模拟器）、
`--reinstall`（原生依赖变了，强制重装）、`--clear`（Metro 清缓存）、`--release`（装 release 包）、
`--faux`（零 key 的内置示例回答）。

**默认复用仓库根 `.env`**：provider key、`STELLA_DEFAULT_MODEL`、`STELLA_TOKEN` 都从那里读，
和你跑 web 版用的是同一套配置，不需要为手机再配一份。服务端的 stdout/stderr 会带 `[server]` 前缀
透传到终端（provider 报错只在这里出现）。想跳过登录和真实 provider，加 `--faux` 即可。

它会把登录地址与密钥打在终端末尾；Ctrl+C 只停它自己的服务端与 Metro，模拟器留着下次复用。

debug 包不内嵌 JS（运行时连 Metro），适合开发；要一个能直接安装、离线也能启动的包，
构建 release：

```bash
STELLA_APK_VARIANT=assembleRelease npm run build:apk --workspace @stella/mobile
# 产物：mobile/android/app/build/outputs/apk/release/app-release.apk
```

release 包内嵌 Hermes 字节码（`assets/index.android.bundle`），默认用 RN 模板的 debug keystore 签名，
只能自签侧载；正式分发需要自己的 keystore 并在 `signingConfigs.release` 里配置。release 不允许明文 HTTP，
服务端必须是上文的 HTTPS 反向代理。

首次打开要填两项：**服务端地址**（反向代理的 HTTPS 地址，如 `https://stella.example.com`）与
**登录密钥**（服务端 `.env` 的 `STELLA_TOKEN`）。手机只存登录票据（`expo-secure-store` 加密存储），
不存密钥本身；票据 30 天过期，轮换密钥后需重新登录。

与 Web 的差异：

- SSE 用 XHR 增量读取（RN 的 `fetch` 不提供可读流），帧解析与 Web 共用 `@stella/protocol`；
- 进入后台断开长连接并停止轮询，回前台带 `?from=` 重连，只补增量；
- 没有 expo-router / 深链；`mobile/android/` 是 `expo prebuild` 产物，不入库。

协议层 E2E 不依赖模拟器：`npm run test:e2e:protocol --workspace @stella/mobile` 会自起一个 faux
服务端，验证登录、SSE 首帧、提交与流式回答、断线重连、停止与删除。

## 访问控制（登录密钥）

Stella 没有用户系统，只有一把锁：**登录密钥**（`STELLA_TOKEN`）。凡能访问端口的人必须先在登录页
输入它，才能使用页面对话、文件与命令工具。

- **首次启动自动生成**：没有 `STELLA_TOKEN` 时，服务端生成一枚 32 字节随机密钥（43 字符）并追加进
  **已存在的那个 `.env`**（当前目录优先，其次仓库根）；密钥不回显，请从 `.env` 读取。两个位置都没有
  可写的 `.env` 时启动失败，提示手动写：`npm run token:gen` 生成后粘贴 `STELLA_TOKEN=<那一串>`。
  显式配置的 `STELLA_TOKEN` 少于 32 字符时**启动失败**（它同时是票据的 HMAC 密钥）。
- **浏览器不持有密钥**：登录时用它换一枚 HMAC 签名的**票据**（30 天固定过期），之后请求带
  `Authorization: Bearer <票据>`；密钥本身始终只在服务端。
- **退出**只清掉本浏览器的票据；服务端不存会话表，因此无法单独吊销某一台设备。
  要让所有浏览器重新登录：改 `.env` 的 `STELLA_TOKEN` 后**重启**（配置只在启动时读取）。
- **faux 模式**（`STELLA_FAUX=1`）与测试，在**未配 `STELLA_TOKEN` 时**不启用登录；两者同时存在时以显式配置的密钥为准（E2E 验证就靠这个组合）。未配密钥的 faux 只允许监听回环地址，非回环会**拒绝启动**。
- 登录失败按来源限速（60 秒内 5 次）。来源取连接地址；直连方在 `STELLA_TRUSTED_PROXY`
  名单内（默认只有回环）时取 `X-Forwarded-For` 的最右一项，否则忽略该头防伪造。
- **公网部署必须让反代强制 HTTPS**：`STELLA_REQUIRE_HTTPS=1` 时，除 `/api/health` 外
  **所有 `/api` 请求**（不只是登录）都必须有可信 `X-Forwarded-Proto: https`；直连端口即使拿到票据
  也无法用明文调用 API。即使不开，反代明确标为 `http` 的请求也会被拒。非回环监听
  （`STELLA_HOST` 不是 127.0.0.1/localhost/::1）在未显式设置该项时**拒绝启动**；确实要在局域网
  用明文 HTTP 才显式写 `STELLA_REQUIRE_HTTPS=0`。
- **反代与 Stella 不同机时**（Docker 网桥、另一台机器）要把反代地址加进 `STELLA_TRUSTED_PROXY`，
  否则所有客户端共用一个来源：登录限速退化成全局桶（攻击者 5 次失败就能把你锁在门外），
  真实 IP 也进不了日志。最省事的做法仍是反代与 Stella 同机、Stella 只绑回环。
- **API 有请求体上限**：普通接口 4MB，登录接口 4KB。
- **SSE 需要反代关闭缓冲**：应用已发 `X-Accel-Buffering: no`，nginx 仍需
  `proxy_buffering off; proxy_read_timeout 1h; proxy_http_version 1.1;`，否则流式回答会攒成整批。
- **TLS 由反向代理终止**：Stella 自身不提供 HTTPS，直连公网等于明文传密钥。
- **明文 HTTP 部署时浏览器没有安全上下文 API**：`crypto.randomUUID()`、`navigator.clipboard` 这类接口
  只在 HTTPS 或 localhost 下存在（`npm run dev` 走 localhost，所以本地测不出来）。前端已收口到
  `web/src/platform.ts`：请求 ID 退回 `crypto.getRandomValues`，复制退回隐藏 textarea + `execCommand`。
  新增前端功能时不要直接用这两个 API。
- 实现取舍见 [`docs/adr/0004-login-key-over-trusted-localhost.md`](docs/adr/0004-login-key-over-trusted-localhost.md)。

## 配置项（`.env`，只读 cwd 与仓库根两级）

| 变量 | 说明 |
|---|---|
| `<PROVIDER>_API_KEY` | 见 `.env.example` 的九个映射（deepseek / zai / moonshotai-cn / openrouter / opencode-go / openai / anthropic / groq / xai） |
| `STELLA_DEFAULT_MODEL` | 默认模型 `provider/modelId`，缺省 `deepseek/deepseek-chat` |
| `STELLA_PORT` | server 端口，默认 5810（Vite 代理目标） |
| `STELLA_HOST` | 监听地址，默认 `127.0.0.1`（**只有本机能连**）。对外（局域网、Docker 端口映射、反代）必须显式设 `0.0.0.0` 或具体网卡地址；非回环时还必须显式设置 `STELLA_REQUIRE_HTTPS=1`（或显式 `0`），否则**启动失败** |
| `STELLA_TRUSTED_PROXY` | 可信反向代理名单（逗号分隔的 IP 或 IPv4 CIDR，默认 `127.0.0.1,::1`）。只有直连方在此名单内才信任 `X-Forwarded-For` / `X-Forwarded-Proto`；写 `0.0.0.0/0` 会拒绝启动 |
| `STELLA_REQUIRE_HTTPS` | `1` 时除 `/api/health` 外所有 `/api` 请求都要求可信 `X-Forwarded-Proto: https`；非回环监听未显式设置时启动失败，显式 `0` 才允许明文（自担风险） |
| `STELLA_WEB_DIST` | 前端构建产物目录，默认 `../web/dist`（相对进程 cwd；不从 `server/` 启动时必须显式指定） |
| `STELLA_TOKEN` | 登录密钥，至少 32 字符。缺省时首次启动自动生成 43 字符密钥并写入 `.env`；短于 32 字符启动失败；改这一行并重启可让所有浏览器重新登录 |
| `STELLA_DATA_DIR` | 数据目录（SQLite + 默认工作区 + `stella.config.json`），默认 `./data`（相对 server 进程 cwd，即 `server/data`）。仓库 `.env` 里写作 `../data`，让它落在仓库根的 `data/` |
| `STELLA_ATTRIBUTION_URL` | 模型请求 attribution 的 url（OpenRouter 排行分组），缺省 `http://localhost` |
| `STELLA_FAUX` | `1` 时 faux provider + 内存存储（免 key 体验/测试） |
| `STELLA_FAUX_RATE` | faux 模式下的流式速率（tokens/s），用于观察排队/停止；不配则瞬时完成 |
| `STELLA_PUBLIC_URL` | 对外根地址（如 `https://stella.example.com`）。MCP 的 OAuth 回调需要它；没配时只允许回环部署按请求头拼回调地址，非回环部署的登录会被拒绝（ADR-0026） |
| `STELLA_ENTRY_WINDOW` | SSE view 携带的最近条目数，默认 200（范围 4–400）。调小便于在短会话上验证「加载更早」与断线补页，调大用于长会话压测 |
| `STELLA_ORIGIN` | 仅 Vite dev 使用：`/api` 代理目标，默认 `http://localhost:5810`（例如给沙箱实例换端口） |

## 运行配置（`data/stella.config.json`）

`.env` 管部署与密钥；运行策略与预设放在**可选的** `data/stella.config.json`（复制仓库根的
`stella.config.example.json`）。文件热更新，不需要重启服务；解析失败保留上一份生效配置。
文件里的 `settings` 直接对应 pi-durable `HarnessSettings`（`stream` / `retry` / `compaction` /
`progress` / `toolExecution` / `followUpMode` / `afterFailedRun` / `restartLimit` 等）。

```json
{
  "defaultPreset": "standard",
  "defaultMaxTurns": 128,
  "favoriteModels": ["deepseek/deepseek-chat"],
  "settings": { "stream": { "timeoutMs": 120000 } },
  "presets": [
    { "id": "standard", "name": "标准", "extensions": null, "skills": null, "tools": null, "maxTurns": 128 },
    { "id": "readonly", "name": "只读", "extensions": ["stella-persona"], "skills": [], "tools": ["read"], "maxTurns": 16 }
  ]
}
```

`favoriteModels` 是模型收藏（`provider/modelId`，按收藏顺序）：模型列表把它排在最前。
收藏与浏览器无关，模型下拉的星标点一下就写回这个字段（`PUT /api/models/favorites`），
换浏览器或客户端仍然一致；它不限制哪些模型可用。升级前存在浏览器 `localStorage` 里的收藏，
会在首次加载时自动迁移到服务端一次。

### 预设的三个轴：`extensions`、`skills` 与 `tools`

三者**互不推导**，配置时要自己保持一致：

- `tools` 过滤**工具列表**（模型能调用什么）。
- `extensions` 决定装载哪些**扩展**；扩展还会往系统提示里注入 section（例如 `stella-persona`
  注入人设段），也会改写工具声明（例如 `codemode` 扩展给每个可脚本化的工具描述末尾加一行
  ``Codemode: `tools.<name>(args)` resolves to …``）。
- `skills` 决定哪些**技能**可用；技能只把名字、描述与 `SKILL.md` 路径放进系统提示，
  正文由模型用 `read` 按需读取。
- 因此「只保留 `read` 工具」时，code mode 的调用提示只跟着剩下的工具走，不会留下指向
  不存在工具的说明；但 `codemode` 工具仍在预设里时模型仍可写脚本。示例配置里的 `readonly`
  预设因此同时把 `extensions` 收窄为 `["stella-persona"]`。

已安装扩展名：`stella-persona`（人设）、`stella-workspace`（工作目录）、`stella-skills`（技能索引）、
`codemode`（代码模式）、`subagent`（子代理）。`null` / 缺省 = 跟随宿主默认（全部装载）；
`[]` = 全部不装。`stella-skills` 在预设有可用技能时自动加入，`stella-workspace` 总是补上，
都不需要手写——后者往系统提示里放一段 `<cwd>`（本次请求的工作目录），对齐 pi，
免得模型把相对路径当成技能目录里的相对路径。

### 技能（skills）

技能有两个来源，扫描后合并成一份清单：

- **内置技能** `skills/<名字>/SKILL.md`：随代码发布、只读，升级时随之更新。
- **用户技能** `data/skills/<名字>/SKILL.md`：运行时数据（`$STELLA_DATA_DIR/skills`），
  管理页显示的就是它（`GET /api/skills` 的 `dir`；内置目录是 `builtinDir`）。

**技能名必须唯一**：内置在前、用户在后，重名时保留先扫到的那份，另一份跳过并记进扫描诊断，
创建会话时控制台再警告一次（清单定格的时刻）。想改行为就换个名字，不要靠覆盖。

格式与 pi / Claude Code 的 Agent Skills 规范一致，自带的内置技能 `skill-manage` 就是一份写法指南
（模型会在用户要加技能时读到它）。另一个内置技能是 `bilibili`：读 B 站视频字幕，字幕要登录态时
用自带的 `scripts/bili_login.py` 扫码——二维码落成图片后由网页自己取字节显示（`start` 先出图、
`wait` 再轮询），本地与远程访问都能扫；脚本不弹任何窗口（服务器可能是无桌面的 Linux），也从不把
二维码画进终端或读进上下文。

```markdown
---
name: meeting-notes
description: 把散乱的会议记录整理成结构化纪要。需要整理会议记录时使用。
---

# 会议纪要

按 `references/template.md` 的模板输出……
```

- 只有 `name`、`description`（必需）与 SKILL.md 的绝对路径进入系统提示；正文由模型用
  `read` 按需读取。`disable-model-invocation: true` 的技能不进提示，留给 `/skill:<名字>`
  手动加载。
- **创建会话时把技能清单定格**：之后往目录里增删技能只影响新会话。系统提示是模型请求的
  前缀，中途变化会让 provider 的前缀缓存失效（见 ADR-0005）。
- 侧栏底部的「技能」按钮打开管理页：按预设勾选可用技能。开关写回
  `stella.config.json` 的 `presets[].skills`（`null` = 全部；全选保存时写 `null`，
  以后新增的技能才自动启用）。改预设只影响之后新建的会话。
- `GET /api/skills` 返回扫描结果与坏文件诊断（每次请求重扫一次）；坏技能只记警告，不阻止启动。
- 内置目录不存在时静默跳过（自定义部署可以不发布它），可用 `STELLA_BUILTIN_SKILLS_DIR` 覆盖。
- 升级前创建的会话没有技能快照，系统提示里不会有技能段；新建会话即可。子代理子会话同样
  不继承父会话的技能快照。

### 提示词（`server/src/prompt/`）

模型可见文案（人设、`<cwd>`、技能索引、工具描述后缀、工具返回与工具错误、`/skill:` 注入时的包装文字）集中在 `server/src/prompt/`，按扩展一文件、一律英文；扩展代码只从那里取字符串，不内联。
读哪份、写什么见 [`server/src/prompt/README.md`](server/src/prompt/README.md)；改文案前必须先按
[`docs/prompt-review.md`](docs/prompt-review.md) 出一版前后对比表。文案被
`server/test/prompt-copy.test.ts` 钉住，改字就会红。

技能正文（`SKILL.md`）必须随技能目录发布，不在 prompt 包里，也不是提示词：不出前后对比、不需
审核、不要求英文，当普通文档写。

- **预设**：创建会话时选择的一套能力与人设（扩展、工具、`instructions`、`maxTurns`），按名字
  引用已安装的扩展/工具；模型与工作目录仍由会话设置独立控制。解析结果写进 `pi.agent`，
  因此改预设只影响之后新建的会话。内置 `standard`（全部工具）；配置文件可覆盖同名或新增。

- **`/compact`**：手动压缩当前上下文，可在后面附一句保留提示；忙时摘要按 pi-durable 语义在下一
  轮次边界落位。
- **`/skill:<名字>`**（也接受 `/skill 名字`）：把该技能的 `SKILL.md` 正文拼在后面的要求前面
  发给模型；只在本会话创建时的技能清单里查找。`disable-model-invocation` 的技能不进系统提示，
  只能这样手动加载。这条输入写成自定义条目 `stella.skill`（载荷带技能名、要求与正文），
  气泡里只留用户写的要求，技能正文收进一行「技能行」点开看（模型上下文不变：条目的模型消息
  仍是完整正文）。
- **续跑**：失败后重试改为 `POST /messages { "continue": true }`，不新增用户消息。
- **排队/插话**：运行中发送默认排队；`whenBusy: "steer"` 在当前工具轮次后插入，
  `"reject"` 忙时返回 409。`DELETE /conversations/:id/submissions/:id` 撤回排队提交。
- **上下文占用**：`GET /api/conversations/:id/context` 返回已用 token、窗口、百分比与
  系统/工具/消息分解（优先 provider usage，缺失时启发式估算）。
- **上下文页**：会话头部的「上下文」Tab 展示模型请求的前缀——系统提示词（服务端回放
  `pi.system` 条目，与发给 provider 的文本一致，原样展示）与工具声明（名称 / 说明 /
  参数 JSON Schema，逐个可展开）。`GET /api/conversations/:id/prompt` 提供数据；前缀在
  会话创建后基本固定（前缀缓存的前提），只在打开视图时取一次。

### 工作目录（服务端路径选择）

输入卡左侧的目录 chip 与侧栏的工作区行都能打开工作目录选择器。它列的是**服务端**的
文件系统，而不是浏览器所在机器：远程部署时看到的就是远程 Linux / Windows 主机的路径。

- 面包屑、上一级、主目录 / 默认工作区 / 盘符快捷位置用于逐级发现路径；点一行进入子目录，
  「选用此目录」选中的是当前列出的这一层。路径输入框只作为粘贴或手输的补充，提交后同样由
  服务端校验绝对路径、存在性与目录类型，错误直接显示在弹层里。
- 「新建文件夹」在当前层创建一个子目录（非递归），创建后直接进入；「恢复默认」回到
  `data/workspace`。保存成功后立即对后续工具调用生效（无需重启会话）。
- 侧栏「工作区」标题右侧的文件夹加号是**新建工作区**：打开同一个选择器，选中目录后会
  以它为初始工作目录新建一个会话并立即打开（模型与预设沿用当前选择）。Stella 没有独立的
  workspace 实体，「工作区」就是会话的工作目录；对应 API 是 `POST /api/conversations`
  的 `{ cwd }` 字段（服务端校验绝对路径、存在性与目录类型）。
- API：`GET /api/fs/directories?path=<服务端绝对路径>`（缺省主目录）返回
  `path / parent / home / workspace / platform / separator / roots / crumbs / entries / truncated`；
  `POST /api/fs/directories` body `{ path, name }` 创建一级子目录。只列目录（含指向目录的
  符号链接），不返回文件内容；单层最多 1000 项，超出时 `truncated` 为 true。
- **对话里的本机图片**：`![说明](C:/path/qr.png)` 这种绝对路径会被网页渲染成真图片；字节走
  `GET /api/fs/image?path=<绝对路径>`（只认图片扩展名，单文件 ≤ 20 MB，`no-store`）。模型只写
  路径、像素不进上下文，远程访问也能看到服务端的截图与二维码（ADR-0013）。

### 会话管理（归档 / 筛选 / 删除）

侧栏的会话行悬停出现两个动作：归档与删除；分节标题的筛选按钮切换列表的归档显示范围：

- **归档**：可恢复的收起。`POST /api/conversations/:id/archive` 先把运行停掉（已生成的内容
  保留，语义同「停止」），再写会话元数据的 `archived` 标记。默认「隐藏已归档」看不到它；
  切到「显示已归档」可看到置灰行，用「取消归档」恢复到原来的时间位置。归档不改变
  `updatedAt`，也不删除任何消息。已归档会话不可打开，需先取消归档。
- **筛选**：隐藏已归档（默认）/ 显示已归档 / 仅看已归档三档；选择存浏览器本地，搜索跟随
  当前范围（不会把被筛掉的会话搜出来）。所有会话都已归档时，侧栏给出去「看已归档」或
  新建会话的入口，不会自动清掉归档数据。
- **删除**：永久隐藏（tombstone），从列表永久消失且不提供恢复入口；与归档是两件事。
  归档运行中的会话会先确认（说明将停止运行），删除仍走单独的确认弹窗。
- **空白会话**：新建后未发首条消息的会话不算会话——侧栏不显示、搜索不匹配；点「新会话」
  会复用当前或其它同预设的未归档空白，连点只会回到同一个草稿。复用前由服务端按当前
  预设与技能目录重定格能力/技能快照（老空壳因此能拿到后来新增的 bilibili 等技能）；
  首条消息发出后标题生成，下次列表刷新才出现。显式「新建工作区」（带 cwd）不复用默认工作区的空白。
- **分支**：每个已完成轮次的收尾操作行（复制按钮旁）都有「从这一轮分支出新会话」。服务端把
  该轮末尾复制成一个新会话（`POST /api/conversations/:id/fork`，body `{ at: <收尾回答条目 ID> }`）：
  新会话继承到该轮为止的全部条目、模型/工作目录与技能快照，标题为父标题加序号
  （`标题(1)`、`标题(2)`…）；之后两个会话各自独立继续，父会话不受影响。
- **会话状态**：侧栏每行前面的三档图标——运行中（蓝色转环，服务端任务图说了算，
  跨会话、刷新都准）、未读（绿色实心点，页面看到「运行 → 结束」且结束时会话不是当前打开的）、
  已读（留白，不画图标，打开会话即清）。运行状态来自 `GET /api/runs`（pi-durable 任务图的
  内存快照，不扫存储），客户端按 1.5s / 10s / 30s 自适应轮询（提交与切回前台立刻补一拍）；
  未读存浏览器本地，刷新不丢。归档行不显示状态，窄栏只有运行中 / 未读的小角标（ADR-0020）。

## 架构一览

- **服务端权威**：客户端只 POST 当前这条新消息，不带历史；会话、消息历史与所选模型都在服务端（pi-durable Conversation 的转写条目）。
- **SSE 下行 + POST 上行**（无 WebSocket）：`GET /api/conversations/:id/events` 先推 watch 的初始 view，之后每次 commit 推送新 view。view 的 `entries` 只是窗口：客户端用 `web/src/store/transcript.ts`（与 pi-durable `ConversationTranscript` 同构）累加整段转写，断线重连带 `?from=` 只补错过的新条目，超过窗口上限的部分显式标缺口并用 `/entries?after=&upTo=` 补齐；向前翻页用 `hasMore`，不按条目 ID 推算。
- **交互**：Enter 发送、Shift+Enter 换行；触屏设备（`pointer: coarse`）上 Enter 只换行，发送只走按钮。运行中发送默认排队（composer 上方的队列条，逐项插话/编辑/删除），Ctrl/Cmd+Enter 用另一种投递方式（触屏外接键盘同样可用）；失败后的「续跑」走 `{ continue: true }`，不重复用户消息；`/compact` 是手动压缩指令。
- **指令**：输入框里以 `/` 开头的单行输入由客户端本地执行，不进消息流。敲下 `/`（尚未输入到参数）时 composer 上方弹出可选指令表，↑↓ 选、Enter/Tab 补全、Esc 关闭、点选也行（触屏上 Enter 只换行，补全走点选）；当前有 `/compact`（压缩）、`/new`（新建会话）、`/skill:<名字>`（每个可用技能一条）与运行中才出现的 `/stop`（停止）。未登记的名字（`/usr/bin`）仍当普通消息发给模型。
- **预设**：创建会话时从侧栏选择（配置文件可新增），能力解析进 `pi.agent` 后显示为 composer 的只读 chip。
- **上下文/花费**：composer 的上下文环与右侧详情栏都显示占用（优先 provider usage，缺失时启发式估算），点开看系统/工具/消息分解与累计 token/成本。
- **工具**：`read`/`write`/`edit`/`bash`（read 带图片处理器）、`codemode`（QuickJS 沙箱，脚本调用工具）、`subagent`（前台子代理，子会话拥有独立上下文）；经 `NodeExecutionEnv` 在会话工作目录直接执行（服务端执行、无沙箱，见 ADR）。`StellaGuard` 只拦毁灭性命令，能力边界由预设负责。新会话工作目录缺省为默认工作区 `data/workspace`。
- **MCP**：`data/mcp.json`（`mcpServers` 形状，与其它客户端通用）里配置的服务由常驻进程连接，**一台一份、所有会话共享**；工具注册为 `mcp__<server>__<tool>`，`callers: ["tools"]`，只在 `codemode` 脚本里可达，系统提示词末尾的 `<mcp_servers>` 段只列命名空间与一句简介；改文件即热加载，`manage` 工具做诊断与 OAuth 登录，OAuth 回调走 `/api/mcp/oauth/callback`（ADR-0026）。
- **技能**：两个目录合并扫描——内置 `skills/`（随代码发布，自带 `skill-manage`、`mcp-manage`、`bilibili`、`self-deploy`）与用户 `data/skills/`；name/description 被渲染进系统提示，正文由模型 `read` 按需读取；重名不允许（保留先扫到的，创建会话时警告）；清单在创建会话时定格进会话文档，目录变化只影响新会话（ADR-0005、ADR-0008）。
- **人设**：英语 section（万用日常型助手、回复跟随用户语言），不偏向编程。
- **持久化**：`data/stella.sqlite`（`node:sqlite`）；重启后 `harness.resume()` 续跑未完成的运行。
- **前端渲染内核**（参考 DeepSeek Harness，见 ADR-0003）：React 18 + 自研 store（`useSyncExternalStore`，不引状态管理库/组件库/Tailwind）。
  - 消息流按稳定 key 拆成 seat，**每个 seat 只订阅自己的数据切片**：流式输出时只有流式节点重渲，历史消息 DOM 不动（实测 200+ 次采样、历史节点变化 0）。
  - Markdown 走**冻结块增量解析**（`mdast-util-from-markdown` + GFM，末尾 2 块之外冻结），每 chunk 只重 parse 尾部切片；React key 取块源文本起始偏移，跨冻结边界不 remount。
  - 流式更新走 rAF 合帧（一帧至多一次）；受控输入同步通知，textarea 不跳光标。
  - 代码高亮用 shiki（JS 正则引擎、无 WASM），按需动态加载（主包 ~300KB）；落定整块高亮，流式中走 `StreamingHighlightSession`（行级缓存 + grammar 状态续接）。
  - 观感层为 `style.css` 入口 + `styles/` 拆分（现代中性 token：白 / 冷灰 / `#4176e6` 强调蓝，见 ADR-0009）：三栏布局（280px 侧栏 / `clamp(680px, 64cqw, 920px)` 对话列 / 360px 详情栏），<1280px 详情变抽屉、<900px 侧栏变抽屉；侧栏工作区树、标题 + 模式徽标 + 对话/上下文 Tab、输入区加号/范围/模型与思考强度 + 统计行均按 dsh 骨架对齐；浅色为验收基准，深色是同一套 token 的石墨黑派生，经 `html[data-theme]` 切换。
  - 字体优先系统 UI 栈（`-apple-system` / `Segoe UI` / `PingFang SC` / `Microsoft YaHei`，与 dsh 一致），自托管 Inter（OFL）作后备西文，Instrument Serif（OFL）仅用于 Stella 字标 / 空状态；不依赖 Google Fonts，离线可用。

测试：`npm test`（313 项，零网络零 key）。

- **server（131）**：faux provider + MemoryStorage 进程内起 app，验证「POST 消息 → SSE 收到用户条目与回答条目」闭环，以及翻页/`?from=` 续订、排队与错误重试、工作目录工具、服务端目录探测、上下文占用、请求前缀（系统提示词与工具声明）、续跑、压缩、技能扫描与预设白名单/会话快照等契约。
- **web（182）**：增量 Markdown 冻结块（7）、Markdown 渲染类名契约（13）、转写窗口合并与缺口（10）、节点总线（10）、失败文案与工具摘要（19）、斜杠指令匹配与拦截（21）、流式高亮（12，含真实 shiki）、键盘/输入法判定（4）、主题（5）、思考摘要（12）、登录票据（6）、SSE 解析（8）、会话筛选（14）、工作目录选择器纯逻辑（4）、上下文页展示契约（5）。

E2E：`npm run test:e2e` 用真实浏览器与真实推理模型验证「流式思考正文可见 → 完成后折叠摘要显示文本 → 展开正文可见」；`npm run test:e2e:context` 验证「上下文」页的 Tab 文案、系统提示词与工具参数展开；`npm run test:e2e:fork` 验证轮次末尾的分支入口（只继承到该轮为止、标题递增、两个会话互不污染）；`npm run test:e2e:status` 验证侧栏会话状态（运行中转环 → 未读 → 刷新仍在 → 打开变已读）；`npm run test:e2e:thinking-level` 验证模型位的 `provider/modelId · 思考强度`、两级菜单与刷新后的持久化。用例都会自动删除测试会话；见 [`web/e2e/README.md`](web/e2e/README.md)。
