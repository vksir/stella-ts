# 会话内切换思考强度与显示 provider

> **Status: 已采纳（accepted）**。补充 [ADR-0007](0007-thinking-content-in-chat.md) 中「思考等级按预设配置」的限制：预设仍是新会话的初值，但不再要求用户为了改思考强度而新建会话。

Stella 的思考等级此前只能由预设决定，创建会话时写进 `pi.agent`，之后就没有入口可改。用户想「这轮想深一点」只能换预设、新建会话，历史与已排队的内容全都带不过去。同时，模型位只显示模型的友好名：Stella 支持的 provider 越来越多，`deepseek-v4.1-flash` 可能同时出现在多个 provider 目录里，友好名不足以让人判断这条请求到底走哪个 provider。

## Decision

- **会话内切换思考强度**：新增 `PUT /api/conversations/:id/thinking`，body `{ thinkingLevel }`，服务端用 `conversation.configure({ thinkingLevel })` 写入 `pi.agent`。语义与 `PUT /api/conversations/:id/model` 一致：对**下一次**生成生效，运行中的请求保留发起时解析的值。`GET/PUT settings` 的响应体新增 `thinkingLevel`，前端以服务端值为准。
- **值域是 pi-ai 的完整七档**：`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`，协议包新增 `THINKING_LEVELS` 与 `ThinkingLevel`。服务端只校验「是不是这七档」，**不按模型支持度过滤**——沿用 ADR-0007 的结论「不支持思考的模型/provider 由 pi-ai 自行降级，Stella 不做特判」。这样自定义 provider、目录元数据缺失或在线刷新时，控制面不会突然少几档。
- **前端两段式展示**：composer 的模型位显示 `provider/modelId · 思考强度`，不再回落到模型友好名；`title` 里保留友好名与 provider 显示名。菜单参考 dsh 的两级结构：根页是「模型 / 思考强度」两行，各下钻一页；模型页沿用按 provider 分组的列表与收藏，思考强度页列七档并勾选当前值。分组标题在显示名与 provider id 不同时补一个 `provider` 小字，避免同名 provider 混淆。
- **预设语义不变**：预设的 `thinkingLevel` 仍决定新会话的初值；会话内修改只改该会话的 `pi.agent`，不会被预设热更新回写。已有会话也无需迁移。
- **其他端不强制跟随**：移动端继续只读会话模型；协议新增字段是可选的展示面，移动端不受影响。后续需要时复用同一端点。

## Considered Options

- **只让用户从新会话选择**：改动最小，但「运行三轮后想把强度调高」是日常需求，逼用户重建会话等于丢掉上下文，违反万用日常型 Agent 的使用方式。放弃。
- **按 `getSupportedThinkingLevels(model)` 过滤档位**：更贴近 dsh 的体验，但 pi-ai 的模型目录来自各 provider 且可能在线刷新，`reasoning: false` / `thinkingLevelMap` 缺失都不代表 provider 端真的不支持；过滤会造成「降级能力在客户端先消失」。ADR-0007 已经选择不做特判，保持一条规则。放弃。
- **把 `thinkingLevel` 塞进 `PUT /settings`**：该端点的 body 目前只认 `{ cwd }`，把模型/思考强度混进去会让「改工作目录」与「改生成参数」的语义边界变糊；单独端点与模型切换对称，也方便客户端只缓存需要的那一段。放弃。
- **只在详情栏显示**：详情栏是诊断面板，不是常用控制面；思考强度与模型一样，是每次发言前都可能要调的东西，放在 composer 才能用。放弃。

## Consequences

- 运行中的请求不会被中途改变；用户切换后要等这一轮结束，下一条消息才用新强度。界面的提示文案统一为「对下一条消息生效」。
- 七档全开意味着用户可能选到一个 provider 不支持的等级，此时 pi-ai 按模型映射降级（可能不产生思考）。这是有意的取舍，与 ADR-0007 一致；面板底部有一行说明。
- 服务端 settings 的响应体多一个必填字段 `thinkingLevel`；协议包与 Web、移动端同仓库发布，不需要兼容旧客户端。旧服务端 + 新 Web 时该字段缺失，界面显示「—」，不会崩。
- 模型位改回显示 `provider/modelId` 后，窄屏更依赖省略号。**修订**：牺牲顺序反过来了——思考强度是一到两个字，被挤到只剩半个字就什么都读不出来，所以它 `flex: none` 永不让位，由 `provider/modelId` 先省略（它本来就有省略号，完整值留在 `title` 里）。
- E2E 验收：`web/e2e/thinking-level.e2e.mjs`（`npm run test:e2e:thinking-level`）在 faux 模式即可跑，断言模型位含 provider 前缀与强度、根页两行、七档勾选、切换后 settings 与刷新后的界面都保持目标档。
