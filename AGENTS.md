# Stella

Stella 是一个万用日常型 Agent：Web 页面对话，可读写文件、运行命令协助完成各类任务。
领域术语见 `GLOSSARY.md`，架构决策见 `docs/adr/`。

## 规范

### 项目规范

- 模型可见文案（系统提示词段、工具描述、工具返回与工具错误、扩展注入消息里的固定文字）一律集中放在 `server/src/prompt/`，按扩展一文件，必须用英文。
- 载体选择、文案规范与检查清单见 `server/src/prompt/README.md`。
- 改动提示词时，动手前必须按 `docs/prompt-review.md` 的格式出一版前后对比表，审过再改。
- 技能正文（`skills/*/SKILL.md`、`data/skills/*/SKILL.md`）不是提示词，不归这套规范管：必须随
  技能目录发布，但不要求英文、不出前后对比、不需审核。
- 文案会被 `server/test/prompt-copy.test.ts` 钉住；改文案必须同步改该测试。
- `@earendil-works/pi-*` 与 `@earendil-works/chord` 依赖一律跟随 npm 最新版，升级不再逐次确认；升完跑
  全量 `npm test` 与 `npm run typecheck`，接口变更按 `CHANGELOG.md` 的 Migration 改。
- 界面文案（按钮、空态、toast、tooltip、`aria-label`）只说明状态、操作与后果，禁止解释实现原理、
  数据来源或代码细节；规则与检查清单见 `docs/web-ui-copy.md`。

## 测试规范

- 功能开发完成后，每一个功能点都必须进行 E2E 验证。

### 安全规范

Git 仓库中禁止泄露：
- 个人网址、域名、IP 地址。
- 账号、密钥，特别是 LLM 密钥。
- 个人路径，如代码库绝对路径等。

## Agent skills

### Issue tracker

议题以本地 markdown 文件记录在 `.scratch/<feature-slug>/`。见 `docs/agents/issue-tracker.md`。

### Triage labels

使用默认五角色标签（needs-triage / needs-info / ready-for-agent / ready-for-human / wontfix）。见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文：仓库根 `GLOSSARY.md` + `docs/adr/`。见 `docs/agents/domain.md`。
