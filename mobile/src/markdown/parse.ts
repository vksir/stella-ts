/**
 * Markdown 解析：mdast（与 web 同一套解析器），只负责把文本变成节点树。
 *
 * 渲染在 Markdown.tsx —— RN 没有 DOM，web 的 mdast→HTML 那条路走不通，
 * 但节点树本身是纯 JS，两端的差别只在最后一层。
 */
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

export interface MdNode {
	readonly type: string;
	readonly value?: string;
	readonly children?: readonly MdNode[];
	readonly depth?: number;
	readonly ordered?: boolean;
	readonly start?: number | null;
	readonly url?: string;
	readonly alt?: string | null;
	readonly lang?: string | null;
	readonly checked?: boolean | null;
	readonly identifier?: string;
	readonly title?: string | null;
}

const options = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };

/** 空文本直接返回空子节点，省掉一次解析。 */
export function parseMarkdown(text: string): readonly MdNode[] {
	if (text.length === 0) return [];
	const root = fromMarkdown(text, options) as unknown as MdNode;
	return root.children ?? [];
}
