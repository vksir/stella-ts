# E2E 测试

真实浏览器用例，依赖已启动的 Stella 与 `agent-browser`；不在 `npm test` 里跑（需要真实模型、耗时与 token 成本都不适合每次单测）。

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
