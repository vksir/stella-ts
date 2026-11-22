/**
 * 模型可见文案的定点校验：`server/src/prompt/` 里的每条文案都钉在这里。
 *
 * 用途是审核闸门：文案一改，这个测试就会红，逼改动方同步更新断言并走
 * `docs/prompt-review.md` 的前后对比。断言写全文，不写片段。
 */
import { describe, expect, it } from "vitest";
import { codemodePrompt } from "../src/prompt/codemode.js";
import { guardPrompt } from "../src/prompt/guard.js";
import { personaPrompt } from "../src/prompt/persona.js";
import { skillsPrompt } from "../src/prompt/skills.js";
import { subagentPrompt } from "../src/prompt/subagent.js";
import { workspacePrompt } from "../src/prompt/workspace.js";

/** 递归收集对象里的字符串常量（函数留到各自的用例里按样例调用）。 */
function stringLeaves(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap(stringLeaves);
	if (typeof value === "object" && value !== null) {
		return Object.values(value as Record<string, unknown>).flatMap(stringLeaves);
	}
	return [];
}

const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

describe("prompt 包：文案定点", () => {
	it("人设：整段英文", () => {
		expect(personaPrompt.system.persona).toBe(
			"You are Stella, an everyday assistant for ordinary tasks. " +
				"You are not a coding-specialized agent: help with files, documents, notes, plans, " +
				"calculations, research, small automations, and whatever else comes up in daily life. " +
				"You can read and write files and run commands in your working directory; use these " +
				"tools when they help, and tell the user plainly what you did. " +
				"Always reply in the language the user writes in. Be practical, warm, and concise.",
		);
	});

	it("工作目录：只有路径，反斜杠统一成正斜杠", () => {
		expect(workspacePrompt.system.cwd("C:\\Users\\me\\workspace")).toBe("C:/Users/me/workspace");
		expect(workspacePrompt.system.cwd("/home/me/workspace")).toBe("/home/me/workspace");
	});

	it("技能索引：头部三行、条目转义、空清单返回空串", () => {
		expect(skillsPrompt.system.catalogHeader).toEqual([
			"The following skills provide specialized instructions for specific tasks.",
			"Use the read tool to load a skill's file when the task matches its description.",
			"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
		]);

		const catalog = skillsPrompt.system.catalog([
			{ name: "bilibili", description: "用 <与> & 的说明", filePath: "C:/skills/bilibili/SKILL.md" },
		]);
		expect(catalog).toBe(
			[
				...skillsPrompt.system.catalogHeader,
				"",
				"<available_skills>",
				"  <skill>",
				"    <name>bilibili</name>",
				"    <description>用 &lt;与&gt; &amp; 的说明</description>",
				"    <location>C:/skills/bilibili/SKILL.md</location>",
				"  </skill>",
				"</available_skills>",
			].join("\n"),
		);
		expect(skillsPrompt.system.catalog([])).toBe("");
	});

	it("手动加载技能：正文 + 目录基准，用户请求用 `---` 隔开", () => {
		const skill = {
			name: "bilibili",
			baseDir: "C:/skills/bilibili",
			filePath: "C:/skills/bilibili/SKILL.md",
			body: "# B 站字幕",
		};
		expect(skillsPrompt.messages.loaded(skill, "")).toBe(
			'Loaded skill "bilibili". Resolve relative paths against its directory: C:/skills/bilibili\n\n' +
				'<skill name="bilibili" location="C:/skills/bilibili/SKILL.md">\n# B 站字幕\n</skill>',
		);
		expect(skillsPrompt.messages.loaded(skill, "做个总结")).toBe(
			'Loaded skill "bilibili". Resolve relative paths against its directory: C:/skills/bilibili\n\n' +
				'<skill name="bilibili" location="C:/skills/bilibili/SKILL.md">\n# B 站字幕\n</skill>\n\n---\n\n做个总结',
		);
	});

	it("code mode：调用提示一行、返回类型的三种说法", () => {
		expect(codemodePrompt.declarations.scriptCallHint("Read a file.", "tools.read(args)", "a string")).toBe(
			"Read a file.\n\nCodemode: `tools.read(args)` resolves to a string.",
		);
		expect(codemodePrompt.declarations.outputText).toBe("a string");
		expect(codemodePrompt.declarations.outputFields("{ lines: number }")).toBe("`{ lines: number }`");
		expect(codemodePrompt.declarations.outputType("Promise<void>")).toBe("`Promise<void>`");
		expect(codemodePrompt.declarations.outputUnclear("read")).toBe(
			'a value; `await describeTool("read")` shows its type',
		);
	});

	it("code mode：`codemode` 工具描述的两处替换", () => {
		expect(codemodePrompt.declarations.codemodeToolDescription).toEqual([
			{
				from: ": find tools the `codemode` section does not list.",
				to: ": find unlisted tools, such as MCP tools.",
			},
			{
				from: "\n\nThe `codemode` section of the system prompt lists the tools scripts can call, by namespace, as far as space allows.",
				to: "",
			},
		]);
	});

	it("子代理：工具声明、返回与错误", () => {
		expect(subagentPrompt.declarations.description).toBe(
			"Delegate a self-contained task to a fresh subagent with its own context and get its final answer back. " +
				"Use it for a focused piece of work that would otherwise flood this conversation with intermediate steps.",
		);
		expect(subagentPrompt.declarations.parameters.task).toBe("What the subagent should do, in full");
		expect(subagentPrompt.results.noText).toBe("(subagent returned no text)");
		expect(subagentPrompt.results.unavailable).toBe("Subagent conversation is unavailable");
		expect(subagentPrompt.results.didNotAnswer("error")).toBe("Subagent did not answer: error");
	});

	it("安全兜底：结果句与原因短语", () => {
		expect(guardPrompt.results.blocked(guardPrompt.reasons.forkBomb)).toBe(
			"Blocked by Stella's safety guard: fork bomb. Ask the user before doing this.",
		);
		expect(Object.values(guardPrompt.reasons)).toEqual([
			"recursive delete of / or the home directory",
			"filesystem format",
			"raw device write",
			"fork bomb",
			"host shutdown",
			"disk format",
			"disk partitioning",
			"recursive delete of a drive root",
			"world-writable root",
		]);
	});

	it("prompt 包的所有文案都是英文（无中日韩全角字符）", () => {
		const rendered = [
			...stringLeaves(personaPrompt),
			...stringLeaves(workspacePrompt),
			...stringLeaves(codemodePrompt),
			...stringLeaves(guardPrompt),
			...stringLeaves(subagentPrompt),
			workspacePrompt.system.cwd("C:\\ws"),
			skillsPrompt.system.catalog([{ name: "a", description: "b", filePath: "/c/SKILL.md" }]),
			skillsPrompt.messages.loaded({ name: "a", baseDir: "/c", filePath: "/c/SKILL.md", body: "b" }, "req"),
			codemodePrompt.declarations.scriptCallHint("d", "tools.x(args)", "a string"),
			codemodePrompt.declarations.outputUnclear("x"),
			subagentPrompt.results.didNotAnswer("error"),
			guardPrompt.results.blocked("reason"),
		];
		for (const text of rendered) expect(text, text).not.toMatch(CJK);
	});
});
