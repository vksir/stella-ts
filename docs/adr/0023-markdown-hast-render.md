# Markdown 块渲染改走官方 hast 通道

> **Status: 已采纳（accepted）**。渲染映射层用开源实现，增量与高亮仍自研。

## 问题

`web/src/markdown/view.tsx` 原本是手写的 mdast → React 映射（344 行）：遍历每个节点类型，
自己拼列表、表格、引用块与行内标记。解析层用的是 `mdast-util-from-markdown` + GFM 扩展，
**自研的只是最后一层映射**。

手写映射的代价已经在线上兑现：GFM task list 的 `listItem` 在 mdast 里带一个 `paragraph`，
映射层原样包成 `<p>`，样式里 `.md li > p` 是块级元素，于是「勾选框」和「正文」被拆成两行，
`li::marker` 还多画一个圆点。官方 `mdast-util-to-hast` 对 **tight 列表会把段落拆开直接铺进
`li`**，这个坑在库的语义里根本不存在——问题不在解析库，在我们自己写的那一层。

## Decision

把「mdast → 元素」交给官方两段式转换，自研只留库不提供的那部分：

```
mdast 块（冻结） → mdast-util-to-hast → hast → hast-util-to-jsx-runtime → React
```

- **保留**：`incremental.ts` 的块级冻结（node 引用不变即不重转）、`streaming-highlight.tsx`
  的行级高亮会话、`highlight.ts` 的按需加载门面、`.md` 下的元素选择器样式。
- **改写进树里**（`prepareNodes`，只产出新节点，不动冻结的共享引用）：
  1. 软换行（`text` 里的 `\n`）→ `break` 节点（官方转 `<br>`，聊天惯例）；
  2. `html` → `text`（聊天里显示字面量，与改版前一致）；
  3. `linkReference` 取子节点、`imageReference` / `definition` 丢弃——块级渲染拿不到
     跨块定义，官方默认会输出 `[ref][1]` 字面量。
- **`components` 只覆盖 5 个节点**，其余交给官方默认：
  - `pre` → 代码块（banner / 复制 / 软换行 / shiki）；
  - `code` → 行内代码补 `.inline-code`；
  - `table` → 外包 `.table-scroll.table-fill`；
  - `a` → 仅 http(s) + 地球图标（官方会照抄 `javascript:`）；
  - `img` → 本机路径走 `/api/fs/image`，远端降级为链接（官方会让浏览器直接加载）；
  - `input` → 中文 `aria-label`。
- **缓存**：`WeakMap<mdast 节点, { plain, streaming }>`。不依赖 `memo` 的判定：
  冻结块的 node 引用不变，转换结果就只算一次（结论：同一批块第二次渲染零转换，见
  `web/test/markdown-render-cache.test.tsx`）。`streaming` 分两个槽，因为末尾块会在
  流式与落定各渲染一次。
- **CSS**：`.md li.task-list-item { list-style: none }` 关圆点，勾选框 `-14px`
  负边距拉回原圆点位置；tight 列表没有 `<p>`，行距由 `.md li { margin: 5px 0 }` 决定
  （实测与改版前像素级一致）。

## Considered Options

- **只改 CSS（`:has` 选中 task 项，把首段 `display: inline`）**：改动最小，但 tight/loose
  的语义仍旧自研，下一次边角（嵌套列表、引用块、表格）还要再修一遍。作为过渡可以，
  不适合作为终态。
- **整包换 `react-markdown`**：输出结构正确，但它是「整篇字符串进、`useEffect` 里异步
  `processor.run` 全量解析」。流式每个 chunk 都会重 parse + 重建整棵树，冻结层直接作废；
  且 `code` / `table` / `img` / `a` 仍要全部用 `components` 覆盖，净收益为负。
- **`streamdown`（Vercel）**：为 AI 流式设计，但它要求 Tailwind `@source` 扫描 + shadcn
  设计 token（实测 `styles.css` 只有 1KB 动画，布局类全在 Tailwind 工具类里）。为一个组件
  引入一套并行样式体系，与现有纸感 CSS 冲突。
- **保持现状、只修 task list**：能修掉这一次，但「映射层」这个反复出 bug 的层还在。

## Consequences

- 依赖 `+44KB raw / +14KB gzip`（esbuild minify，不含 react，实测）。
- 结构由库保证：tight/loose 列表、嵌套、表格对齐、引用块。官方还会给
  `contains-task-list` / `task-list-item` 类名，CSS 终于有语义钩子（替代 `:has`）。
- 行为差异（都是修正）：引用式链接显示子节点文本而不是字面量；`html` 从「`<span>` 包着
  的字面量」变成纯文本字面量；代码块不再多一个尾随换行。
- 契约测试升级：`markdown-view.test.tsx` 增加「task 项 li 里不能有 `<p>`」与两个类名断言
  （直接钉住这次 bug）；新增 `markdown-render-cache.test.tsx` 用 spy 数 `toHast` 调用，
  钉住「冻结块第二次渲染零转换」。
- 以后加节点定制：先看官方默认输出与 `.md` 样式是否够用，不够再往 `components` 里加一个，
  不要再回写 `BlockView` 的分支。
