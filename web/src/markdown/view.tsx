/**
 * mdast → React 渲染器：块级 mdast 交给 `mdast-util-to-hast` 转 hast，
 * 再由 `hast-util-to-jsx-runtime` 转 JSX。
 *
 * 分层（改动前先读这里）：
 * - 解析与增量在 `incremental.ts`：块级冻结，node 引用不变则整块 memo 不重渲。
 * - 本文件的职责只剩「块 → 元素」：先把 mdast 里几处与聊天语义不同的地方改写成
 *   官方能直接转的形状（软换行→br、HTML 当纯文本、引用式链接取子节点），
 *   再按元素名覆盖需要定制的节点（代码块 / 表格 / 链接 / 图片 / 勾选框）。
 * - 结构（tight/loose 列表、嵌套、表格对齐、引用块）由官方转换器保证，不再手写
 *   分支；样式仍由 `.md` 下的元素选择器兜底。
 *
 * 与自研版本的行为差异（有意保留的自研语义）：
 * - 链接仅 http(s) 可点（官方默认照抄 href，javascript: 会漏进来）。
 * - 本机绝对路径出图（`/api/fs/image`），远端图片降级为链接，不在聊天里加载。
 * - 行内代码带 `.inline-code`（官方无类名）。
 * - 表格外包 `.table-scroll.table-fill`（官方直接给 `<table>`）。
 */

import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from "react";
import { jsx, jsxs } from "react/jsx-runtime";
import { toHast } from "mdast-util-to-hast";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import type { Root } from "mdast";
import type { Element, Nodes as HastNodes } from "hast";
import { highlightCode, highlightStreaming, isSupportedLang } from "./highlight";
import { LocalImage } from "./local-image";
import { isLocalImagePath } from "../api";
import { copyText } from "../platform";
import { StreamingHighlightSession } from "./streaming-highlight";

// —— 图标 ——

const COPY_ICON = (
	<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<rect x="7" y="7" width="9" height="9" rx="2" />
		<path d="M13 4.5A1.5 1.5 0 0 0 11.5 3h-6A2.5 2.5 0 0 0 3 5.5v6A1.5 1.5 0 0 0 4.5 13" />
	</svg>
);
const CHECK_ICON = (
	<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<path d="M4 10.5l4 4 8-8.5" />
	</svg>
);
const WRAP_ICON = (
	<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<path d="M3 5h14M3 9h7.5a3 3 0 1 1 0 6H8.5m1.5 0-2-2m2 2-2 2M3 15h2" />
	</svg>
);

// —— 安全链接：仅 http/https ——

function safeHref(url: string): string | undefined {
	return /^https?:\/\//i.test(url) ? url : undefined;
}

// —— mdast 预处理：把聊天语义写进树里，再交给官方转换 ——

type MdastBlock = Root["children"][number];

/**
 * mdast 节点是冻结块的共享引用，不能就地改；这里只产出新节点。
 * 处理三件事：
 * 1. 软换行（text 里的 `\n`）→ `break` 节点（官方转成 `<br>`，聊天惯例）。
 * 2. 行内/块级 `html` → `text`（聊天里显示字面量，与改版前一致）。
 * 3. 引用式链接/图片取子节点、`definition` 丢弃（块级渲染拿不到跨块定义，
 *    官方会输出 `[ref][1]` 字面量；改成取子节点更接近改版前的显示）。
 */
function prepareNodes(nodes: readonly { type: string }[]): MdastBlock[] {
	const out: MdastBlock[] = [];
	for (const raw of nodes) {
		const node = raw as MdastBlock;
		if (node.type === "html") {
			out.push({ type: "text", value: node.value } as MdastBlock);
			continue;
		}
		if (node.type === "definition") continue;
		if (node.type === "linkReference") {
			out.push(...prepareNodes(node.children));
			continue;
		}
		if (node.type === "imageReference") continue;
		if (node.type === "text") {
			const parts = node.value.split("\n");
			parts.forEach((part, index) => {
				if (index > 0) out.push({ type: "break" } as MdastBlock);
				if (part.length > 0) out.push({ type: "text", value: part } as MdastBlock);
			});
			continue;
		}
		if ("children" in node && Array.isArray(node.children)) {
			out.push({ ...node, children: prepareNodes(node.children) } as MdastBlock);
			continue;
		}
		out.push(node);
	}
	return out;
}

// —— hast 工具 ——

/** 取 hast 元素里的纯文本（代码块源码）。 */
function hastText(node: Element): string {
	return node.children.map((child) => (child.type === "text" ? child.value : "")).join("");
}

/** pre 里第一个 code 子元素。 */
function codeInPre(node: Element | undefined): Element | undefined {
	return node?.children.find((child): child is Element => child.type === "element" && child.tagName === "code");
}

/** `mdast-util-to-hast` 在 `<br>` 后补了一个换行文本（HTML 排版用），这里去掉，免得多一个空格。 */
function trimBreakPadding(node: HastNodes): void {
	if (!("children" in node)) return;
	const kids = node.children;
	for (let index = 0; index < kids.length; index += 1) {
		const child = kids[index];
		if (child === undefined) continue;
		if (child.type === "element" && child.tagName === "br") {
			const next = kids[index + 1];
			if (next !== undefined && next.type === "text" && next.value.startsWith("\n")) {
				next.value = next.value.slice(1);
				if (next.value.length === 0) kids.splice(index + 1, 1);
			}
		}
		trimBreakPadding(child);
	}
}

/** 围栏代码的 hast 文本带一个尾随换行（mdast 的 value 没有），去掉，复制内容才对。 */
function stripTrailingNewline(value: string): string {
	return value.endsWith("\n") ? value.slice(0, -1) : value;
}

function classNameOf(node: Element | undefined): string {
	const value = node?.properties?.className;
	if (Array.isArray(value)) return value.join(" ");
	return typeof value === "string" ? value : "";
}

// —— 代码块（banner + 软换行切换 + 复制 + shiki 落定高亮） ——

function CodeBlockView({
	value,
	lang,
	streaming = false,
}: {
	value: string;
	lang: string;
	streaming?: boolean;
}): ReactNode {
	const [copied, setCopied] = useState(false);
	const [wrapped, setWrapped] = useState(true);
	const [html, setHtml] = useState<string | null>(null);
	const [streamed, setStreamed] = useState<ReactNode | null>(null);
	const session = useRef<StreamingHighlightSession | null>(null);
	if (session.current === null) session.current = new StreamingHighlightSession();

	useEffect(() => {
		if (lang.length === 0 || !isSupportedLang(lang)) {
			setHtml(null);
			return;
		}
		// 流式中：走增量会话（行级缓存 + grammar 续接）；落定：整块高亮
		if (streaming) {
			let cancelled = false;
			void highlightStreaming(value, lang, session.current!).then((node2) => {
				if (!cancelled) setStreamed(node2);
			});
			return () => {
				cancelled = true;
			};
		}
		session.current?.reset();
		setStreamed(null);
		let cancelled = false;
		highlightCode(value, lang)
			.then((out) => {
				if (!cancelled) setHtml(extractCodeInner(out));
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [value, lang, streaming]);

	return (
		<div className="code-block">
			<div className="code-banner">
				<span className="code-lang">{lang}</span>
				<span className="code-banner-actions">
					<button
						type="button"
						className="code-tool"
						data-on={wrapped ? "" : undefined}
						title={wrapped ? "软换行：开（点击改为横向滚动）" : "软换行：关（点击改为自动换行）"}
						aria-label="切换软换行"
						onClick={() => setWrapped(!wrapped)}
					>
						{WRAP_ICON}
					</button>
					<button
						type="button"
						className="code-tool"
						title={copied ? "已复制" : "复制代码"}
						onClick={() => {
							void copyText(value)
								.then(() => {
									setCopied(true);
									return new Promise((resolve) => setTimeout(resolve, 1500));
								})
								.then(() => setCopied(false))
								.catch(() => undefined);
						}}
					>
						{copied ? CHECK_ICON : COPY_ICON}
					</button>
				</span>
			</div>
			<pre className={wrapped ? "wrap" : "nowrap"}>
				{streaming && streamed !== null ? (
					<code>{streamed}</code>
				) : html !== null ? (
					<code dangerouslySetInnerHTML={{ __html: html }} />
				) : (
					<code>{value}</code>
				)}
			</pre>
		</div>
	);
}

/** 取 shiki 输出 <code>…</code> 的内层 HTML（外壳 pre/样式用本组件自己的）。 */
function extractCodeInner(out: string): string {
	const match = /<code[^>]*>([\s\S]*)<\/code>/.exec(out);
	return match?.[1] ?? "";
}

// —— 需要定制的元素（其余交给官方默认转换） ——

function makeComponents(streaming: boolean): Partial<Components> {
	return {
		pre({ node }) {
			const code = codeInPre(node);
			if (node === undefined) return <pre />;
			if (code === undefined) return <pre>{hastText(node)}</pre>;
			const meta = (code.data as { meta?: string } | undefined)?.meta;
			const lang = (meta ?? "").trim() || classNameOf(code).replace(/^language-/, "");
			return <CodeBlockView value={stripTrailingNewline(hastText(code))} lang={lang} streaming={streaming} />;
		},
		code({ node, children }) {
			// 块级代码在 pre 里另走 CodeBlockView；这里只剩行内代码。
			if (classNameOf(node).startsWith("language-")) return <code>{children}</code>;
			return <code className="inline-code">{children}</code>;
		},
		table({ children }) {
			return (
				<div className="table-scroll table-fill">
					<table>{children}</table>
				</div>
			);
		},
		a({ node, children }) {
			const href = safeHref(typeof node?.properties?.href === "string" ? node.properties.href : "");
			if (href === undefined) return <span>{children}</span>;
			return (
				<a href={href} target="_blank" rel="noreferrer noopener">
					<svg
						viewBox="0 0 24 24"
						width="12"
						height="12"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.6"
						strokeLinecap="round"
						aria-hidden="true"
					>
						<circle cx="12" cy="12" r="9.5" />
						<path d="M2.5 12h19M12 2.5c2.6 2.6 2.6 16.4 0 19M12 2.5c-2.6 2.6-2.6 16.4 0 19" />
					</svg>
					{children}
				</a>
			);
		},
		img({ node }) {
			const src = typeof node?.properties?.src === "string" ? node.properties.src : "";
			const alt = typeof node?.properties?.alt === "string" ? node.properties.alt : undefined;
			// 本机绝对路径出图（截图、二维码）；其他一律降级为链接。
			if (isLocalImagePath(src)) {
				return (
					<span className="md-img">
						<LocalImage path={src} alt={alt} />
					</span>
				);
			}
			const href = safeHref(src);
			if (href === undefined) return <span>{alt ?? src}</span>;
			return (
				<a href={href} target="_blank" rel="noreferrer noopener">
					{alt !== undefined && alt.length > 0 ? alt : src}
				</a>
			);
		},
		input({ node }) {
			const checked = node?.properties?.checked === true || node?.properties?.checked === "";
			return (
				<input
					type="checkbox"
					checked={checked}
					disabled
					readOnly
					aria-label={checked ? "已勾选" : "未勾选"}
				/>
			);
		},
	};
}

// —— 块渲染 ——

function renderBlock(node: MdastBlock, streaming: boolean): ReactNode {
	const prepared = prepareNodes([node])[0];
	// 顶层 definition 之类的块预处理后什么都不剩（没有可渲染内容）。
	if (prepared === undefined) return null;
	const hast = toHast(prepared);
	trimBreakPadding(hast);
	return toJsxRuntime(hast, {
		Fragment,
		jsx,
		jsxs,
		development: false,
		passNode: true,
		components: makeComponents(streaming),
	});
}

/**
 * 按 mdast 节点引用缓存转换结果。
 *
 * 为什么不全靠 `memo`：memo 只在父组件重渲时按 props 拦截，判定失败（streaming 切换、
 * StrictMode 双调、父级强制更新）就会整块重转；冻结块的 node 引用本来就不变，
 * WeakMap 让「同一节点只转一次」成为硬保证，弱引用也不拦 GC。
 * streaming 分两个槽：同一节点可能在流式末尾与落定后各渲染一次。
 */
const blockCache = new WeakMap<MdastBlock, { plain?: ReactNode; streaming?: ReactNode }>();

function renderBlockCached(node: MdastBlock, streaming: boolean): ReactNode {
	let entry = blockCache.get(node);
	if (entry === undefined) {
		entry = {};
		blockCache.set(node, entry);
	}
	const key = streaming ? "streaming" : "plain";
	if (!(key in entry)) entry[key] = renderBlock(node, streaming);
	return entry[key];
}

function BlockViewInner({
	node,
	streaming,
}: {
	node: MdastBlock;
	streaming?: boolean;
}): ReactNode {
	return renderBlockCached(node, streaming === true);
}

const BlockView = memo(BlockViewInner);

// —— 根 ——

/** 渲染一组块（key = 源文本起始偏移，跨冻结边界稳定）。 */
export function MarkdownBlocks({
	blocks,
	streaming = false,
}: {
	blocks: readonly { node: MdastBlock; start: number }[];
	/** 流式渲染：代码块走增量高亮会话（落定时自动切回整块高亮）。 */
	streaming?: boolean;
}): ReactNode {
	return (
		<div className="md">
			{blocks.map((block) => (
				<BlockView key={block.start} node={block.node} streaming={streaming} />
			))}
		</div>
	);
}
