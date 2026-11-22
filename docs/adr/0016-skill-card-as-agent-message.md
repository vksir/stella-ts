# 技能卡：把「加载技能」升成 agent 侧的一条消息

> **Status: 已采纳（accepted）**。修订 [ADR-0009](0009-modern-workbench-redesign.md) 消息语言里「技能行落在用户消息内」的落点。

## 问题

技能原先渲染成用户消息里的一行折叠块（`.skill`，右对齐、宽度跟随气泡），读起来像「用户随消息带了一个附件」。由此带来三个具体问题：

1. **归因错了**：加载技能是 agent 接下了一件带说明的任务，不是用户写的正文；技能卡压在气泡上方，用户的话反倒成了配角。
2. **模型自己读技能时没有对应表达**：系统提示里只给 `<available_skills>` 索引，正文由模型用 `read` 取。同一个「技能被读进来」的动作，用户触发时是技能行，模型触发时却只是一张普通的 `read` 工具卡。
3. **摘要没有信息量**：技能行显示 `SKILL.md` 的正文首行与字数。首行通常是 `# 标题`，字数与「这是哪个技能」无关。

## Decision

- **技能卡是一条独立消息**：`FlowNode` 新增 `type: "skill"`，紧跟用户消息之后、`tool-only` 容器内渲染；用户消息只剩气泡与要求。
- **两个来源合成同一种卡**：
  - 用户 `/skill:<名字>` → 服务端写入的 `stella.skill` 条目 → `type: "skill"`；
  - 模型 `read …/skills/<名字>/SKILL.md` → `ToolCard.skill` 被赋值 → 同一个 `SkillCard` 组件。
  识别规则（`skillFromToolCall`）只认 `read` + 路径尾部的 `skills/<名字>/SKILL.md`，正反斜杠都认；读取失败（`isError`）不识别，那次调用仍是普通工具卡并显示错误。
- **骨架复用工具卡**：`details.tool.skill-card` + `.tool-head`，34px 高、8px 间距、点开才展开正文，与思考块 / 工具卡同一条视觉线。
- **颜色区分**：新增 `--skill-bg / --skill-line / --skill-hover / --skill-ink` 四枚 token（浅色为靛紫 `#6a5acd` 系，深色为 `#a99bf5` 系），只用在技能卡上；图标、`技能` 标签与 chevron 取 `--skill-ink`。
- **摘要只给技能名**：不再显示正文首行与字数。
- **正文展开时剥 frontmatter**：模型 `read` 拿到的是 `SKILL.md` 原文，展开前去掉 `---` 包起来的头，和服务端 `/skill:` 路径的处理一致。

## Considered Options

- **保持技能行在用户消息内，只改配色**：归因仍然是错的，而且无法和模型自己 `read` 的技能统一。
- **把技能卡拆成独立服务端条目**（模型读技能时也写一条 `stella.skill`）：模型上下文会被重复注入 `SKILL.md`，且要改回放与压缩逻辑；前端识别路径足以表达同一件事。
- **用普通工具卡 + 一个「技能」徽标**：省一个组件，但读起来仍是工具调用，无法一眼分开「加载技能」与「跑命令」。

## Consequences

- `SkillBlock` 改名为 `SkillCard`（`web/src/ui/skill-block.tsx`），DOM 契约测试同步改写；`skillFromToolCall` 有独立单测（正反斜杠、非 `read`、非 `SKILL.md`、失败不识别）。
- `.skill` / `.skill-head` / `.skill-preview` / `.skill-status` 这一组样式删除，思考块的组选择器只剩自己。
- 技能卡不参与 finale 的间距规则（它和工具卡一样属于流水），`data-finale` 仍只标带正文的收尾回答。
- 模型 `read` 技能时若失败（路径不存在），卡片会退回普通工具卡；成功后同一位置换成技能卡。
- 技能正文在卡片里按纯文本渲染（<code>pre</code>，最大 320px 滚动），不解析 markdown——它是给模型看的说明书，不是回答正文。
