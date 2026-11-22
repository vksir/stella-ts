# 内置技能根从 `server/skills/` 迁到仓库根 `skills/`

> **Status: 已采纳（accepted）**。取代 [ADR-0008](0008-builtin-skills-and-no-duplicates.md) 中「内置技能放 `server/skills/`」这一条**位置**约定；ADR-0008 的其余决策（只读根、合并扫描、重名保留内置、正文白名单放宽、升级语义）全部不变。

## 问题

ADR-0008 把内置技能根放在 `server/skills/`，好处是 `config.builtinSkillsDir = resolve(import.meta.dirname, "../skills")` 只需往上一层。但技能正文是给人读、给模型读的 Markdown，属于「内容」而不是服务端源码：埋在 `server/` 里，改技能的人要先进服务端目录才找得到，和 `docs/`、`web/` 这些同级的顶层内容目录也不一致。

## Decision

- **内置技能根放仓库根的 `skills/`**，与 `docs/`、`server/`、`web/` 平级，随仓库提交。
- **`config.builtinSkillsDir` 改为 `resolve(import.meta.dirname, "../../skills")`**：`server/src/` 与 `server/dist/` 都在 `server/` 下一层，`../../skills` 两者都指回仓库根，仍然不随进程 cwd 变；`STELLA_BUILTIN_SKILLS_DIR` 覆盖能力保留。
- **目录不存在时仍静默跳过**，自定义部署可以不发布 `skills/`。
- **部署脚本跟随**：`deploy.sh` 把根 `skills/` 换到容器的 `/app/skills`（原先 `/app/server/skills`）。

## Considered Options

- **留在 `server/skills/`（现状）**：改动最小，但技能内容继续藏在服务端工程里；与「内容目录放顶层」的整体布局不一致。
- **放到 `.pi/skills/`**：名字像 harness 配置，会被误认为 pi 自己的技能目录；实际那是 pi 的项目技能位置，与 Stella 的运行时扫描根不是一回事。
- **放进 `data/skills/`**：`data/` 是运行时数据目录、整体 gitignore，仓库就发布不了内置技能（ADR-0008 已否决过这个方向）。
- **做成 npm workspace 或独立包**：为两个 Markdown 目录引入打包与解析成本，收益只是路径更「正式」，不划算。

## Consequences

- 仓库根多一个顶层目录 `skills/`，与用户技能目录 `data/skills/` 同名。文档与提示词里一律显式区分「仓库根 `skills/`（内置）」与「`$STELLA_DATA_DIR/skills/`（用户）」，不简称「skills 目录」。
- `resolve(import.meta.dirname, "../../skills")` 比原先多一层，从 `dist/` 跑或从仓库根跑都必须落回同一个绝对路径；`server/test/skills.test.ts` 的「默认读随代码发布的内置技能」用例覆盖这一点。
- 已部署实例升级后容器内技能目录从 `/app/server/skills` 变为 `/app/skills`；走 `deploy.sh` 的部署由脚本同步，手改挂载的需自行调整或设 `STELLA_BUILTIN_SKILLS_DIR`。
- `.env.example`、`README.md`、`GLOSSARY.md`、`AGENTS.md`、`docs/prompt-review.md`、`server/src/prompt/README.md`、`create-skill` 技能正文中的路径一并更新。
