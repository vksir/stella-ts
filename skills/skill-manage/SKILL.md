---
name: skill-manage
description: Create, edit, or place a Stella skill, a directory containing SKILL.md. Use when a workflow, checklist, or domain knowledge should become reusable, or when the user asks how to add, change, or place a skill.
---

# Manage Stella skills

A skill is a directory containing `SKILL.md`. Stella puts each skill's name, description, and path in the system prompt and loads the body only when a task matches. The description decides whether the skill loads, the body decides how well it runs.

Skills follow the [Agent Skills specification](https://agentskills.io/specification), the same one pi and Claude Code implement.

## 1. Place the directory

One directory per skill, named after the skill:

```text
<skills dir>/<name>/
├── SKILL.md
├── scripts/      # executable helpers
├── references/   # long reference material
└── assets/       # templates, sample data
```

Stella scans two roots: the built-in `skills/` shipped with the repo, then the user directory `<data dir>/skills/`. Write new skills under the user directory. `GET /api/skills` reports both paths as `builtinDir` and `dir`, with the scan diagnostics.

The built-in root belongs to the repo. Changes there ship to every deployment and are replaced on upgrade, so it is the wrong home for a user's skill.

## 2. Write the frontmatter

`SKILL.md` opens with frontmatter between two `---` lines, then the instructions:

```markdown
---
name: pdf-tools
description: Extract text and tables from PDF files. Use when reading, converting, or inspecting PDFs.
---

# PDF tools

Read `references/formats.md` before converting a document.
```

The specification defines these fields:

| Field | Purpose |
|---|---|
| `name` | Command and display name |
| `description` | Routing description shown to the model |
| `license` | License name or bundled license file |
| `compatibility` | Environment requirements |
| `metadata` | Additional key-value metadata |
| `allowed-tools` | Experimental pre-approved tool list |
| `disable-model-invocation` | Hide the skill from automatic model selection |

`description` is the one field the loader requires. A skill without it is skipped.

Names use lowercase letters, numbers, and hyphens, with no leading, trailing, or consecutive hyphens, up to 64 characters. Descriptions stay under 1024 characters. Stella warns about a name or description that breaks these rules but still lists the skill.

Stella takes a missing `name` from the directory name and accepts a declared name that differs from it, but matching names are what other Agent Skills implementations expect.

The description determines when the model considers loading the skill. State both what the skill does and when it applies. "Helps with PDFs" gives the model nothing to route on.

Frontmatter is read as plain top-level `key: value` scalars, with quotes, `#` comments, and `|` or `>` block scalars. Anchors, aliases, and flow collections stay literal text.

## 3. Write the body

- Order the body as steps the model can follow, not as general principles.
- Refer to bundled files by paths relative to the skill directory, for example `assets/template.md`. The model resolves them against the absolute directory in its prompt, and tool calls need absolute paths.
- Push long material out of the body: `references/` for what only some tasks read, `scripts/` for work a script does more reliably, `assets/` for templates and sample data. The body says when to read or run each one.
- Keep the skill self-contained. Dependencies, keys, and required CLIs belong in the body, since the model cannot infer them.
- Write in English. Stella's other model-facing text is English, and one language in context reads more reliably than two.
- Write outputs to the user's working directory. The skill directory ships with the code, so files written there do not survive an upgrade.

## 4. Check it

- A new skill reaches conversations created after it. Each conversation freezes its skill list at creation.
- `GET /api/skills` rescans the roots. Every warning in `diagnostics` names the file to fix.
- A preset that lists skills sees only the names it lists. A `null` or missing list means every discovered skill.
- The model can miss a relevant skill. `/skill:<name>` forces it to load.
- `disable-model-invocation: true` keeps the skill out of the system prompt, so `/skill:<name>` is the only way in.
- A file that fails to load warns and is skipped. The server still starts, and the other skills stay listed.
- Names must be unique across both roots. The scan keeps the first one it reaches, which is the built-in skill, and warns when a conversation is created.
- A `disable-model-invocation` value other than `true` or `false` warns and counts as `false`.

## Example

```text
data/skills/weekly-report/
├── SKILL.md
└── assets/report-template.md
```

```markdown
---
name: weekly-report
description: Write a summary of one week of work. Use when asked for a weekly report or for a recap of the week.
---

# Weekly report

1. Read `assets/report-template.md` for the structure.
2. Gather the week from the sources the user names (notes, commits, chat exports) and fill each section.
3. Write the result where the user asks, or to `weekly-report-<date>.md` in the working directory.

Report only facts and verifiable progress. Mark anything uncertain as unconfirmed instead of inventing numbers.
```
