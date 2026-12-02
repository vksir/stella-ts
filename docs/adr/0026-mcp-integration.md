# MCP 集成：只接协议层，工具走 codemode，配置热加载

Stella 通过 MCP（Model Context Protocol）接入外部能力：搜索、仓库、监控这类服务自带 MCP 服务，配一个条目就能给模型用。本 ADR 记录四组决定：协议层从哪来、工具怎么进模型视野、长驻进程怎么管连接、OAuth 与 resources 怎么落。

## 问题

1. **协议层从哪来**：自己实现 JSON-RPC 与传输？依赖 `@earendil-works/pi-mcp`？还是把 pi 的 MCP 扩展（`@earendil-works/pi-coding-agent` 的 `extensions/mcp/*`，约 3200 行）搬进来？
2. **工具怎么进模型视野**：像内置工具那样直接声明？只在 codemode 脚本里可达？还是延迟加载？
3. **长驻进程怎么管**：pi 每次启动都拉起全部 MCP 服务；Stella 是一个常驻进程跑所有会话，连接粒度、热加载、资源开销都要重新决定。
4. **OAuth 与 resources**：pi 是 CLI（loopback 回调可用），Stella 是 Web 服务（固定 https 域名）；要不要跟、怎么跟。

## 决策

**只接协议层。** 依赖 `@earendil-works/pi-mcp`（pi 自己用的独立客户端，零 pi 依赖，只有 `cross-spawn`）。pi-coding-agent 的 MCP 扩展是它自己 `ExtensionFactory` API 的产物，与 pi-durable 的声明式扩展没有桥接点；整装还会带进第二份 `pi-ai`（它把 pi 包钉死在自版本）与 `pi-tui`、`quickjs-wasi` 等一整套 CLI 依赖。`pi-mcp` 不导出段文案、250/4096 限制与状态措辞——那些在 pi-coding-agent 里，本仓移植并另测。

**工具不直连模型，走 codemode。** MCP 工具注册为 `callers: ["tools"]`，模型永远不直接看到它们；系统提示词末尾给一段 `<mcp_servers>`（带标签，装在 `<cwd>` **之后**，与 pi 的 section 顺序一致），只列服务的命名空间与一句简介，文案照抄 pi（去掉 Stella 不存在的 `tool_search`、`direct` 分支）。不提供 `exposure` 配置字段。这样加一台服务只改动系统提示词末尾几行，模型工具声明完全不变。

**一个聚合扩展 `stella-mcp`，不是每台服务一个扩展。** 会话在创建时把 `extensions` 解析成对象（`presets.ts` → `harness/agent.js`），后安装的扩展名对已有会话不可见；只有名字固定的聚合扩展能靠同名 `registry.install` 原地替换来热更新。代价是 codemode 只有一个命名空间 `mcp`（`Extension.namespace` 是单值），`describeNamespace("mcp__github")` 不存在，用 `searchTools()` / `describeTool()` 按工具名找。

**一段 `<mcp_servers>`，简介不随连接抖动。** 单条简介取配置的 `description`，缺省用连接后 `instructions` 首行（`pi-mcp` 的 `mcpServerSummary`）；服务按名字母序；单条 250 字符、整段 4096 字符，超限砍末尾并补省略行。**段内不写连接状态**：状态变化不该改写系统提示词。没写 `description` 的服务首次连上会多写一次补丁，所以 `mcp-manage` 技能要求每台都写一句。

**每台服务全进程一个连接，所有会话共享。** Stella 单进程常驻（一个 `Harness`、一个 `registry`、单文件 SQLite，子代理也是进程内会话），所以打开十个对话不会变成十份 MCP 子进程，只有配置里的 M 台各一份。代价是 `cwd`/`env` 是进程级、服务侧状态跨会话共享、单连接多路复用受 `timeout`（默认 60s）约束；一台挂掉只让它自己的工具不可用。

**配置改完即生效，不重启进程。** `data/mcp.json`（`mcpServers` 形状）由 watcher 监听（150ms 防抖），按名字 diff 后建立/关闭连接，并以同名 `stella-mcp` 扩展 reinstall 来换工具集；`notifications/tools/list_changed` 走同一条路径。每个连接带代次，旧连接的迟到结果直接丢弃。pi-durable 的段每轮请求重渲染并做最小补丁，所以配置改动在**下一次提问**生效。

**发现类调用先等服务。** codemode 的工具表在脚本启动时定格（`searchTools()`、`ALL_TOOLS`、`describeTool()` 都读那份快照）。所以 `beforeTool` 钩子按脚本内容决定等待范围：出现发现类全局就等**全部**启用的服务，点名 `mcp__<server>` 就等那几台，resources 三个工具等全部；等待可中断，上限 15 秒，失败只记日志不阻塞脚本。

**OAuth 照 pi 的流程，回调地址换成本服务的 https 路由。** 用 `startMcpSignIn` / `completeMcpSignIn` 两半流程（PKCE、动态客户端注册、刷新互斥），凭据存 `data/mcp-auth.json`（0600）。pi 只能用 loopback 回调（CLI 没有固定 URL），Stella 主路径是 `/api/mcp/oauth/callback`：该路由注册在 **HTTPS 闸门之后、Bearer gate 之前**（浏览器跳转带不了票据），安全性靠一次性、十分钟过期的 `state`。回调地址只从 `STELLA_PUBLIC_URL` 或回环地址推导，**不信任未校验的 Host 头**。没有 CIMD 文档，只能走 DCR；只认已知客户端的服务需要 `oauth.clientName`。

**resources 与 pi 一致，按能力挂载。** `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource`（沿用 Codex/opencode 的工具名），跳过 `ui://` 与图标；只有某台已连接的服务上报 `resources` 能力时才安装这三个工具。`prompts` 能力不做（pi 也不做）。

**管理面只做诊断。** 新工具 `manage` 只有 `mcp_list` / `mcp_login` / `mcp_logout`：增删改由模型直接 `write` / `edit` 配置文件，日志由 `read` 读，重连由 `mcp_list` 自带的一次重试覆盖。配置怎么写全部放技能 `mcp-manage`，工具描述只说三个动作。内置技能改用 `<域>-manage` 命名（`create-skill` → `skill-manage`）。

**所有 `@earendil-works/pi-*` 依赖跟随最新版本**（见 `AGENTS.md`）。本次把 `pi-durable` / `pi-ai` / `pi-codemode` / `chord` 从 1.5.1 升到 1.7.0，唯一的接口变更 `Conversation.submit(tx, draft)` → `admit(tx, draft)`。

## 考虑过的替代方案

**整装 `pi-coding-agent`。** 拿到的是现成的 3200 行装配，但要翻译成 pi-durable 的声明式扩展，并引入第二份 `pi-ai` 使类型与 `instanceof` 分裂，还带进 `pi-tui`、`quickjs-wasi` 与 `~/.pi/agent/*` 的配置模型。

**自写 MCP 客户端。** 传输、JSON-RPC 关联、初始化协商、OAuth、工具名规范化、输出限长全要自己测；`pi-mcp` 已覆盖，且 pi 的段文案、命名、状态措辞都从它导出。

**每台服务一个扩展 `mcp-<server>`。** 工具与命名空间都能按服务分组（`describeNamespace("mcp__github")` 可用），但会话的 `extensions` 名单在创建时冻结，后装的扩展名对已有会话不可见——热加载直接失效。

**`direct` 曝光。** 加一台服务就改写工具声明，前缀缓存从工具块开始失效，大服务（几十上百个工具）还会把声明撑爆。

**每个会话一份 MCP 连接。** 常驻进程里十个对话就是十份子进程；OAuth 凭据与服务侧状态也会被复制。

**`manage` 工具做增删改。** 要维护一份随服务而变的参数映射，还要处理与面板并发写同一文件。让模型用文件工具改、配一个诊断动作把错误回给它，代码量与语义都更小。

**把连接状态写进段里。** 状态一抖就写一条 `pi.system` 补丁，长会话里反复击穿缓存。

**空闲回收（本次不做）。** 常驻进程里 M 台服务就是 M 个子进程，空闲也占着。可行做法是 N 分钟无调用即关闭、按需懒重连；作为 follow-up。

## Consequences

- **改配置会付出一次缓存代价。** 系统提示词在请求前缀最前，段一变，这一轮的历史全部按未命中重读，之后恢复命中。已把补丁次数压到「一次配置改动 = 一次补丁」，没写 `description` 的服务会多一次。
- **单进程是前提。** 多副本部署会让每个副本各拉起一份 MCP 连接；当前单文件 SQLite 已排除该形态。若将来改多副本，本节需重新决策。
- **`data/mcp.json` 与 `data/mcp-auth.json` 是模型可写路径**，等价于让模型持久化一段子进程启动配置。这与已有的 `bash` 能力同级，但会跨会话保留：写盘走校验与原子替换，敏感值不回显、不落日志。
- **OAuth 与 pi 有一处无法对齐**：Stella 不能发布 Client ID Metadata Document，只能走动态客户端注册。
- **codemode 只有一个 `mcp` 命名空间**，`describeNamespace` 无法按服务分组，`searchTools()` 与 `describeTool()` 不受影响，技能里按后者写。
- **测试成本集中在 OAuth**：需要一个 fixture authorization server（发现、注册、授权码、刷新），否则这条路径只能手测。
- **技能改名一次到位**：`create-skill` → `skill-manage`，旧目录保留一个 `disable-model-invocation: true` 的垫片，让改名前的会话快照仍能读到正文。
