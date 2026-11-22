/**
 * 对话里的本机图片。
 *
 * 两件事：
 * 1. `isLocalImagePath` 的判定——只有绝对路径才算本机图片，相对路径与 http(s) 链接不走取图接口；
 * 2. markdown 的 image 节点：本机路径渲染成取图组件（首帧是占位文字），远程链接仍降级为链接。
 */

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isLocalImagePath } from "../src/api";
import { IncrementalMarkdown } from "../src/markdown/incremental";
import { MarkdownBlocks } from "../src/markdown/view";

function render(source: string): string {
	const { blocks } = new IncrementalMarkdown().settle(source);
	return renderToStaticMarkup(createElement(MarkdownBlocks, { blocks }));
}

describe("isLocalImagePath", () => {
	it("Windows 盘符、UNC 与 POSIX 根算本机图片", () => {
		expect(isLocalImagePath("C:/tmp/qr.png")).toBe(true);
		expect(isLocalImagePath("c:\\tmp\\qr.png")).toBe(true);
		expect(isLocalImagePath("\\\\server\\share\\qr.png")).toBe(true);
		expect(isLocalImagePath("/tmp/qr.png")).toBe(true);
	});

	it("相对路径与 http(s) 链接不算", () => {
		expect(isLocalImagePath("qr.png")).toBe(false);
		expect(isLocalImagePath("./qr.png")).toBe(false);
		expect(isLocalImagePath("https://example.com/qr.png")).toBe(false);
		expect(isLocalImagePath("//cdn.example.com/qr.png")).toBe(false);
	});
});

describe("markdown 图片", () => {
	it("本机路径渲染成取图组件（首帧占位）", () => {
		const html = render("![登录二维码](C:/tmp/qr.png)");
		expect(html).toContain('class="md-img"');
		expect(html).toContain("md-img-pending");
		expect(html).toContain("登录二维码");
	});

	it("http 图片照旧降级成链接", () => {
		const html = render("![图](https://example.com/a.png)");
		expect(html).toContain('href="https://example.com/a.png"');
		expect(html).not.toContain("md-img");
	});
});
