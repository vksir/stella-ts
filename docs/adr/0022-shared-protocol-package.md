# 共享协议包：@stella/protocol

> **Status: 已采纳（accepted）**。Web 与移动端的契约边界。

## 问题

移动端要复用 Web 的协议层（SSE view / REST 的类型、SSE 帧解析、文本抽取）。两个选择：

1. 复制一份到 `mobile/`；
2. 抽成 workspace 包，两端 import 同一份源码。

复制会在服务端契约变化时立刻漂移：`web/src/api.ts` 的类型是手写的，没有代码生成兜底，
漂移不会被任何测试发现——只会在手机上以「字段读不到、界面空白」的形式出现。

## Decision

- 新建 `packages/protocol`（`@stella/protocol`），**只放两端共用的数据形状与纯函数**：
  - 服务端契约类型（`ChatEntry`、`SseView`、`ConversationSummary`、`ModelCatalog`…）；
  - 纯转换函数（`extractText`、`extractThinking`、`resultText`、`modelKey`、`readSkillEntryData`）；
  - SSE 帧解码器 `createSseDecoder`（纯函数，无宿主 API）。
- **不放**：`fetch` 封装（Web 用同源相对路径，移动端要拼 `baseUrl` 并注入 Bearer）、
  传输层（Web 用 `fetch` 流，移动端用 XHR）、任何 DOM 或 RN API。
- 包以**源码形式直连**（`exports` 指向 `src/index.ts`），不引入构建步骤：
  Vite 与 Metro 都能直接编译 workspace 内的 TS。代价是 `packages/protocol` 必须满足
  两端最严格的 tsconfig（`strict` + `noUncheckedIndexedAccess`）。
- `web/src/api.ts` 与 `web/src/sse.ts` 改为 **`export * from "@stella/protocol"`**，
  现有调用方（含 23 个测试文件）的 import 路径不变——迁移是一次性的、零散改动。
- SSE 解码器的单测从 `web/test` 搬到 `packages/protocol/test`：它测的函数现在归包所有。

## Considered Options

- **复制粘贴**：零配置成本，但契约漂移不可见。放弃。
- **由服务端生成类型（OpenAPI / 类型导出）**：更根本，但 Stella 的响应形状里混着
  pi-durable 的持久化结构（`pi.live` / `pi.inbox` 等文档），生成器难以表达；
  且要为现有服务端引入 schema 工具链。第一期用「同一份手写类型」已经能把漂移关在同一个文件里。
- **独立构建产物（tsc → dist）**：类型与运行时代码分离更「正规」，但 dev 时多一步
  `watch` 构建，Metro 还要处理产物解析。源码直连对两种打包器都成立。

## Consequences

- 根 `package.json` 的 workspaces 增加 `packages/*`；`npm test` 从两个 workspace 变成三个。
- Metro 需要 `watchFolders` 指向仓库根，并关闭层级查找（`disableHierarchicalLookup`），
  否则 `packages/protocol` 下会再翻出一份 `node_modules`。
- 新增跨端契约字段的流程：改 `packages/protocol/src/types.ts` → 两端同时 typecheck 通过
  才算对齐。这是比「两端各写一份」更强的保证。
- `mobile/src/store/transcript.ts` 目前是 `web/src/store/transcript.ts` 的副本（纯 TS、零依赖）。
  它还不值得进包（只有转写语义、且可能分叉），但一旦两端出现第二个副本就搬进 protocol。
