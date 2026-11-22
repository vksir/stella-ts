# 内置技能目录与 create-skill

> **Status: 已采纳（accepted）**。在 [ADR-0005](0005-skills-as-extension-with-session-snapshot.md) 之上新增一个只读技能根；技能「创建会话时定格」「按预设白名单选择」「一个扩展承载全部技能」三条不变。**内置技能根的路径已迁到仓库根 `skills/`，以 [ADR-0018](0018-builtin-skills-at-repo-root.md) 为准。**

技能此前只能放在 `$STELLA_DATA_DIR/skills/`，而 `data/` 整体 gitignore —— 仓库无法随代码发布任何技能。Stella 因此连「怎么给自己加技能」都讲不出来：模型不知道扫描根、frontmatter 字段与命名限制。本 ADR 记录新增一个随代码发布的内置技能根，以及随之而来的重名规则。

## 问题

三个约束互相牵制：

1. **上游没有可用实现**。pi-durable 没有技能概念（ADR-0005 已确认），写法规范只在 `pi-coding-agent/docs/skills.md`（Agent Skills 规范）。内置层必须本仓库自己做。
2. **技能正文靠文件路径读取**。`/skill:<名字>` 与模型 `read` 都指向快照里记下的绝对路径，所以「内置技能」要么落盘，要么改掉按需读正文的机制。
3. **两个目录会重名**。用户随手起一个 `create-skill` 就能盖住内置那份；无声覆盖会让升级后的内置内容静默失效。

## Decision

- **内置技能放 `skills/`，随仓库提交**。`config.builtinSkillsDir` 相对**模块位置**解析（`resolve(import.meta.dirname, "../skills")`），`src/` 与 `dist/` 都指向同一处，不随进程 cwd 变；`STELLA_BUILTIN_SKILLS_DIR` 可覆盖。目录不存在时静默跳过（自定义部署可以不发布它）。
- **合并扫描，内置在前**。`scanSkillRoots(roots)` 按顺序扫，`SkillsStore(builtinDir, userDir)` 把两个根合成一份清单；`GET /api/skills` 的 `dir` 仍是用户目录，新增 `builtinDir`。
- **技能名不允许重名**。重名时保留**先扫到的**（内置那份），另一份跳过，写入扫描诊断（`SkillDuplicate`），并在**创建会话**时打一条警告 —— 那是清单定格的时刻，用户刚选了预设，能对上号。不提供「用户覆盖内置」：覆盖幂等性和升级语义都更差，改名成本几乎为零。
- **正文白名单放宽到「任一技能根内」**。`SkillsStore.contains(filePath)` 取代原先「在用户技能目录内」的判断；否则 `/skill:create-skill` 读内置文件会被判越界。
- **首个内置技能 `create-skill`**：按 Agent Skills 规范写「怎么写技能」——位置、frontmatter 字段表、description 写法、正文结构、自查清单与示例。它和用户技能同处一份清单，可被预设关掉。
- **升级语义与用户技能一致**：内置目录只在扫描时读，快照在创建会话时定格，改动只影响新会话。

## Considered Options

- **把技能内容做成 TS 常量、不落盘**：省掉目录，但「按需读正文」依赖文件路径（模型 `read`、`/skill` 展开都按路径取），要么新增工具、要么改摘要机制；工具清单变动还会破坏前缀缓存。放弃。
- **把内置技能写进 `data/skills/`（首次启动播种）**：用户可随手改，但升级时要么覆盖用户修改、要么放弃更新；且与「数据目录是运行时数据」的边界混淆。
- **用户覆盖内置（用户目录优先）**：方便用户改内置行为，但升级后的内置更新对老用户静默失效，且「为什么我改的那份生效了」需要再解释一层顺序。选择拒绝重名，让冲突显式可见。
- **重名直接拒绝启动**：与「坏技能只记警告，不阻止启动」的既有容错风格相反；单用户本机部署下，一条警告 + 只保留一份已经足够。

## Consequences

- 新建会话的 `<available_skills>` 一定包含 `create-skill`（除非预设关掉技能或点名排除），系统提示略长；`disable-model-invocation: true` 不适用于它——它正是要被抓到才会被读。
- 用户若已有同名 `create-skill`，会看到诊断与创建会话警告，需要改名；不会丢文件。
- 技能来源现在有两个，管理页只显示合并后的清单（不区分来源）；要判断某个技能来自哪，看 `filePath` 前缀是 `builtinDir` 还是 `dir`。
- 内置技能的绝对路径会进会话快照：仓库换位置后，旧会话的 `/skill:` 仍指向旧路径而读不到（既有行为，与用户技能相同）。
