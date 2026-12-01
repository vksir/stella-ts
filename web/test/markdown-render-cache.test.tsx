/**
 * 块渲染缓存契约（`src/markdown/view.tsx`）。
 *
 * 增量 Markdown 的命脉是「冻结块不重转」：流式每个 chunk 都会重渲整棵树，
 * 只有 node 引用不变的块跳过转换才有性能可言。这里用 spy 直接数 `toHast` 调用，
 * 而不是靠 `memo` 的间接行为——memo 判定失败、StrictMode 双调都不会让测试变红，
 * 所以必须钉住「同一批块第二次渲染零转换」。
 */

import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toHast } from "mdast-util-to-hast";
import { IncrementalMarkdown } from "../src/markdown/incremental";
import { MarkdownBlocks } from "../src/markdown/view";

vi.mock("mdast-util-to-hast", async (importOriginal) => {
	const actual = await importOriginal<typeof import("mdast-util-to-hast")>();
	return { ...actual, toHast: vi.fn(actual.toHast) };
});

const spy = vi.mocked(toHast);

function render(blocks: readonly { node: never; start: number }[], streaming = false): string {
	return renderToStaticMarkup(
		createElement(MarkdownBlocks, { blocks: blocks as never, streaming }),
	);
}

describe("块渲染缓存", () => {
	it("同一批块重复渲染不再转换（冻结块零开销）", () => {
		const { blocks } = new IncrementalMarkdown().settle("# 一\n\n一段话。\n\n- a\n- b");
		spy.mockClear();

		const first = render(blocks);
		expect(spy.mock.calls.length).toBe(blocks.length);

		const second = render(blocks);
		expect(second).toBe(first);
		expect(spy.mock.calls.length).toBe(blocks.length);
	});

	it("流式与落定各占一个槽：切换只重转一次", () => {
		const { blocks } = new IncrementalMarkdown().settle("`code`");
		spy.mockClear();

		render(blocks, false);
		render(blocks, true);
		expect(spy.mock.calls.length).toBe(blocks.length * 2);
	});
});
