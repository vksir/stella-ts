/**
 * Markdown 解析单测：只验证节点树形状（渲染层需要真实 RN 环境，交给 E2E）。
 */
import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../src/markdown/parse";

describe("Markdown 解析", () => {
	it("空文本不产生节点", () => {
		expect(parseMarkdown("")).toEqual([]);
	});

	it("段落与行内强调", () => {
		const nodes = parseMarkdown("hello **world**");
		expect(nodes).toHaveLength(1);
		expect(nodes[0]?.type).toBe("paragraph");
		expect(nodes[0]?.children?.map((node) => node.type)).toEqual(["text", "strong"]);
	});

	it("围栏代码块保留语言与正文", () => {
		const nodes = parseMarkdown("```ts\nconst a = 1;\n```");
		expect(nodes[0]?.type).toBe("code");
		expect(nodes[0]?.lang).toBe("ts");
		expect(nodes[0]?.value).toBe("const a = 1;");
	});

	it("有序列表保留起始序号", () => {
		const nodes = parseMarkdown("3. a\n4. b");
		expect(nodes[0]?.type).toBe("list");
		expect(nodes[0]?.ordered).toBe(true);
		expect(nodes[0]?.start).toBe(3);
		expect(nodes[0]?.children).toHaveLength(2);
	});

	it("GFM 表格被识别", () => {
		const nodes = parseMarkdown("| a | b |\n| - | - |\n| 1 | 2 |");
		expect(nodes[0]?.type).toBe("table");
	});

	it("流式输出中的半截围栏不抛错", () => {
		expect(() => parseMarkdown("```ts\nconst a")).not.toThrow();
	});
});

describe("GFM 待办项", () => {
	it("保留勾选状态（渲染层用它画勾选框）", () => {
		const nodes = parseMarkdown("- [x] done\n- [ ] todo");
		const items = nodes[0]?.children ?? [];
		expect(items[0]?.checked).toBe(true);
		expect(items[1]?.checked).toBe(false);
	});

	it("普通列表项不带勾选状态", () => {
		const nodes = parseMarkdown("- a\n- b");
		const items = nodes[0]?.children ?? [];
		expect(items[0]?.checked ?? null).toBeNull();
	});
});
