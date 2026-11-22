/**
 * 上下文页的展示契约：
 *
 * 1. 系统提示词原样落在 `pre.ctx-prompt` 里，不重新排版；
 * 2. 工具默认折叠（`details` 不带 open），参数 Schema 只在展开后才读得到重点；
 * 3. 首轮请求前提示词为空时给出占位说明，而不是一张空卡片。
 *
 * 与 skill-block / thinking 同一套路：renderToStaticMarkup，不需要 jsdom。
 */

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConversationPrompt } from "../src/api";
import { ContextContent, formatParameters } from "../src/ui/ContextView";

const PROMPT: ConversationPrompt = {
	systemPrompt:
		"You are Stella, an everyday assistant.\n\n### Skills\n\n- read the skill file first\n- use `await tools.read(...)` when needed\n\n<available_skills>\n<skill>\n<name>bilibili</name>\n</skill>\n</available_skills>",
	tools: [
		{
			name: "read",
			description: "Read the contents of a file.",
			parameters: { type: "object", properties: { path: { type: "string" } } },
		},
		{
			name: "bash",
			description: "Execute a bash command.\nReturns stdout and stderr.",
			parameters: { type: "object", properties: { command: { type: "string" } } },
		},
	],
};

const html = renderToStaticMarkup(createElement(ContextContent, { prompt: PROMPT }));

describe("ContextContent 静态标记", () => {
	it("系统提示词原样落在 pre 里，不做 Markdown 排版", () => {
		expect(html).toContain('<h2 class="ctx-card-title">系统提示词</h2>');
		expect(html).toContain('<pre class="ctx-prompt">');
		expect(html).toContain("You are Stella, an everyday assistant.");
		// Markdown 标记不被解析：标题与行内代码按原文显示。
		expect(html).toContain("### Skills");
		expect(html).toContain("`await tools.read(...)`");
		expect(html).not.toContain('<div class="md">');
		expect(html).toContain(`${PROMPT.systemPrompt.length} 字符`);
	});

	it("工具默认折叠：摘要一行，参数在 details 内部", () => {
		expect(html).toContain('<details class="ctx-tool">');
		expect(html).not.toContain('<details class="ctx-tool" open');
		expect(html).toContain('<span class="ctx-tool-name">read</span>');
		expect(html).toContain('<span class="ctx-tool-name">bash</span>');
		// 摘要取说明的第一行，换行后的内容留在展开区。
		expect(html).toContain("Execute a bash command.");
		expect(html).toContain('<div class="ctx-tool-label">参数</div>');
		expect(html).toContain("&quot;type&quot;: &quot;object&quot;");
	});

	it("首轮请求前：提示词为空时显示占位说明，不渲染空 pre", () => {
		const empty = renderToStaticMarkup(
			createElement(ContextContent, { prompt: { systemPrompt: "", tools: [] } }),
		);
		expect(empty).not.toContain("ctx-prompt");
		expect(empty).toContain("首轮请求后显示");
		expect(empty).toContain("这个会话没有把工具提供给模型");
	});
});

describe("formatParameters", () => {
	it("缺失参数给占位，正常 Schema 缩进两格", () => {
		expect(formatParameters(undefined)).toBe("（无参数）");
		expect(formatParameters({ type: "object" })).toBe('{\n  "type": "object"\n}');
	});

	it("循环引用不抛异常", () => {
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		expect(formatParameters(circular)).toBe("（参数不是合法的 JSON Schema）");
	});
});
