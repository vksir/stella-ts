# prompt —— 模型可见文案的唯一来源

## 这份目录管什么

「模型可见文案」指一切会进入模型上下文的文字：

- 工具 `description`、每个参数的 `description`
- 系统提示词的 section 正文（人设、`<cwd>`、`<available_skills>` 索引等）
- 工具返回正文与工具错误正文
- 扩展注入的消息正文里的固定文字（例如 `/skill:<名字>` 加载时的头行与 `<skill>` 包装标签）

**不在此列**：前端界面与 `/api` 的错误提示（中文、只给人看）、`console` 日志、`<available_skills>` 这类段标签的**结构**（标签内文字算文案，标签本身由渲染代码拼）。

**一律英文。** 仓库文档、命令输出、代码注释用中文；本目录的提示词用英文，避免模型在两种语言之间切换。

**技能正文（`skills/*/SKILL.md`、`data/skills/*/SKILL.md`）不在本目录，也不受本文件约束**：它们必须随技能目录发布（Agent Skills 规范要求 `SKILL.md` 就地存放），是内容而不是提示词——语言不限，也不走 `docs/prompt-review.md` 的前后对比。

## 放在哪

按扩展一文件，放在 `server/src/prompt/`，文件名与扩展同名（去掉 `stella-` 前缀时以扩展名为准）：

```
server/src/prompt/persona.ts     ← stella-persona
server/src/prompt/workspace.ts   ← stella-workspace
server/src/prompt/skills.ts      ← stella-skills（含 /skill: 注入的正文）
server/src/prompt/codemode.ts    ← codemode-hints
server/src/prompt/subagent.ts    ← subagent
server/src/prompt/guard.ts       ← stella-guard
```

每个文件导出**一个**对象，四段固定顺序（用不到哪段就不写，顺序不变）：

```ts
export const xxxPrompt = {
	declarations: { … },  // 常驻·工具声明
	system:       { … },  // 常驻·系统提示词（section 正文 / 索引行）
	results:      { … },  // 每次调用·工具返回与工具错误
	messages:     { … },  // 每次投递·注入给模型的消息正文
};
```

扩展代码只从这里取文案，不在扩展里内联任何模型可见字符串——包括错误 `message`：工具抛出的 `Error` 文本会作为工具结果回到模型。

## 怎么写

- **每条都注明呈现场景**，行注释用四种之一：`常驻·工具声明`、`常驻·系统提示词`、`每次调用`、`每次投递`。
- **静态文案是常量，带变量的才是函数**。函数名说清用途（`scriptCallHint`、`didNotAnswer`），参数只收原始值（名字、已格式化的类型文本、路径）。
- **本目录不允许 import 任何扩展代码**，保持纯字符串与纯格式化，方便单测与逐条检视。需要结构时用本地定义的只读接口（例如 `SkillCatalogItem`）。
- 数值与路径格式（`3.2s`、正斜杠路径）由本目录统一规整；扩展只管算好原始值传进来。
- 错误文案只写**前缀之后的部分**，`Error: ` 由宿主拼上。

## 选哪个载体

| 信息 | 载体 |
|---|---|
| 工具是什么、参数是什么 | `description` + 参数 `description` |
| 跨调用的行为规则（如「相对路径按工作目录解析」） | 系统提示词 section 正文 |
| 只在这次调用才需要的结果 | 工具返回 |
| 注入给模型的一段消息（技能正文、分隔符） | `messages` |

- **一条规则只写一处**。动作的语义写在工具 `description` 里，`action` 这类枚举参数只列可选值。
- **包裹宿主工具的文案要显眼**：覆盖 pi-durable 工具描述时（如 `codemode` 工具描述的替换句），被替换的原文也写在本目录，别散落在扩展代码里。

## 文案规范

1. **大小写**：工具返回以实体名小写开头（`bg_job <id>`、`bash`、`codemode`、`agent`），其后句子正常大写。
2. **标点**：句子之间只用 `.`，不用 `;` 和 `—`。`,` 只用于同句补充，`:` 只用于列举。
3. **重点在第一句**，细节在后。
4. **不写「下一步怎么做」的样板句**：规则进工具描述或系统提示词，返回值只陈述事实。
5. **不自造术语**：用模型已经知道的词，不引入只有我们懂的缩写。

## 检查清单

新增或修改模型可见文案时：

- [ ] 在 `server/src/prompt/<扩展>.ts` 里改，不在扩展代码里内联
- [ ] 有呈现场景注释
- [ ] 英文，且符合上面 5 条
- [ ] 这条信息是否已在系统提示词或其他工具描述里存在（避免重复常驻）
- [ ] 按 `docs/prompt-review.md` 出了前后对比并获认可
- [ ] `server/test/prompt-copy.test.ts` 里钉住文案的断言已同步（改文案必须动这个测试）

以上清单只管 `server/src/prompt/`。技能正文（`SKILL.md`）不在此列：不要求英文、不出前后对比。
