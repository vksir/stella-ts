/**
 * 上下文前缀端点（`GET /api/conversations/:id/prompt`）：
 * 系统提示词由服务端回放 `pi.system` 条目得出，工具取会话 agent 的声明。
 *
 * 钉住三件事：
 * 1. 首轮请求前没有系统提示词（条目尚未写入），工具却已经可见；
 * 2. 首轮之后提示词包含人设与技能目录，但**没有** <codemode> 段（呈现与 pi 的 codemode.mode="on"
 *    一致：调用提示在工具描述末尾，而不是单独一段）；
 * 3. 工具声明带名称、说明与 JSON Schema，未知会话 404。
 */
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/api.js";
import { loadConfig } from "../src/config.js";
import { createStella, type Stella } from "../src/stella.js";

interface Entry {
	readonly id: number;
	readonly kind: string;
}

interface PromptTool {
	readonly name: string;
	readonly description: string;
	readonly parameters: unknown;
}

interface ConversationPrompt {
	readonly systemPrompt: string;
	readonly tools: readonly PromptTool[];
}

describe("上下文前缀", () => {
	let stella: Stella;
	let workspaceDir: string;

	/** 每个请求新建 app（无状态）：同一测试内的会话与 harness 不变。 */
	const app = () => createApp(stella);

	beforeEach(async () => {
		workspaceDir = await mkdtemp(join(tmpdir(), "stella-test-"));
		const config = loadConfig({ STELLA_FAUX: "1", STELLA_DATA_DIR: workspaceDir });
		stella = await createStella(config, {});
		stella.faux?.setResponses([fauxAssistantMessage("第一答。")]);
	});

	afterEach(async () => {
		await stella.close();
		await rm(workspaceDir, { recursive: true, force: true });
	});

	async function answer(id: number, content: string): Promise<void> {
		const posted = await app().request(`/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content }),
		});
		expect(posted.status).toBe(202);
		const deadline = Date.now() + 10_000;
		for (;;) {
			const response = await app().request(`/api/conversations/${id}/entries?before=999999`);
			const page = (await response.json()) as { entries: readonly Entry[] };
			if (page.entries.at(-1)?.kind === "pi.assistant") return;
			if (Date.now() > deadline) throw new Error("等待回答超时");
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}

	async function prompt(id: number): Promise<ConversationPrompt> {
		const response = await app().request(`/api/conversations/${id}/prompt`);
		expect(response.status).toBe(200);
		return (await response.json()) as ConversationPrompt;
	}

	it("首轮请求前：提示词为空，工具已可见", async () => {
		const created = await app().request("/api/conversations", { method: "POST" });
		const { id } = (await created.json()) as { id: number };

		const before = await prompt(id);
		expect(before.systemPrompt).toBe("");
		expect(before.tools.map((tool) => tool.name)).toEqual(
			expect.arrayContaining(["read", "write", "edit", "bash", "codemode", "subagent"]),
		);
	});

	it("首轮之后：回放人设与技能目录，code mode 走工具描述而非独立段", async () => {
		const created = await app().request("/api/conversations", { method: "POST" });
		const { id } = (await created.json()) as { id: number };
		await answer(id, "你好");

		const after = await prompt(id);
		expect(after.systemPrompt).toContain("You are Stella");
		expect(after.systemPrompt).toContain("<available_skills>");
		// 技能索引整段包在 `<skills>` 里：头部三行与清单同属一个可替换段。
		expect(after.systemPrompt).toContain(
			"<skills>\nThe following skills provide specialized instructions for specific tasks.",
		);
		expect(after.systemPrompt.indexOf("<skills>")).toBeLessThan(after.systemPrompt.indexOf("<available_skills>"));
		expect(after.systemPrompt.indexOf("</available_skills>")).toBeLessThan(after.systemPrompt.indexOf("</skills>"));
		// 工作目录进提示词（对齐 pi 的 <cwd>）：模型据此把相对路径落在工作区，而不是技能目录。
		// 位置在系统提示词末尾：与其他段拼不在一起，也不打断人设与技能索引。
		expect(after.systemPrompt).toContain("<cwd>");
		expect(after.systemPrompt).toContain(stella.config.workspaceDir.replace(/\\/g, "/"));
		expect(after.systemPrompt.trimEnd().endsWith("</cwd>")).toBe(true);
		// pi-durable 的 <codemode> 段被 wrap 掉：不再把工具描述与声明再印一遍。
		expect(after.systemPrompt).not.toContain("<codemode>");

		const bash = after.tools.find((tool) => tool.name === "bash");
		expect(bash?.description.length ?? 0).toBeGreaterThan(0);
		expect(bash?.parameters).toMatchObject({ type: "object" });
		// 每个可脚本化工具的描述末尾都有一行 pi 风格的调用提示（含脚本内的返回类型）。
		expect(bash?.description).toContain("Codemode: `tools.bash(args)` resolves to");
		for (const name of ["read", "write", "edit"]) {
			const tool = after.tools.find((candidate) => candidate.name === name);
			expect(tool?.description).toContain(`Codemode: \`tools.${name}(args)\` resolves to`);
		}
		// subagent 是 callers: ["model"]，脚本调不到，因此不带这行提示。
		expect(after.tools.find((tool) => tool.name === "subagent")?.description).not.toContain("Codemode:");
		// codemode 工具描述不再指向已被去掉的段，并改用 pi 的措辞。
		const codemode = after.tools.find((tool) => tool.name === "codemode")?.description ?? "";
		expect(codemode).not.toContain("`codemode` section");
		expect(codemode).toContain("find unlisted tools, such as MCP tools.");
	});

	it("工作目录：<cwd> 跟随会话设置，改目录后立即反映到提示词", async () => {
		const created = await app().request("/api/conversations", { method: "POST" });
		const { id } = (await created.json()) as { id: number };
		await answer(id, "你好");

		const before = await prompt(id);
		expect(before.systemPrompt).toContain(stella.config.workspaceDir.replace(/\\/g, "/"));

		const other = await mkdtemp(join(tmpdir(), "stella-cwd-"));
		try {
			const updated = await app().request(`/api/conversations/${id}/settings`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ cwd: other }),
			});
			expect(updated.status).toBe(200);

			stella.faux?.setResponses([fauxAssistantMessage("换个目录。")]);
			await answer(id, "换个目录");
			const after = await prompt(id);
			expect(after.systemPrompt).toContain(other.replace(/\\/g, "/"));
			expect(after.systemPrompt).not.toContain(stella.config.workspaceDir.replace(/\\/g, "/"));
		} finally {
			await rm(other, { recursive: true, force: true });
		}
	});

	it("未知会话返回 404", async () => {
		const response = await app().request("/api/conversations/9999/prompt");
		expect(response.status).toBe(404);
	});
});
