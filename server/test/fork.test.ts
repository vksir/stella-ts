/**
 * 会话分支（fork）：从某个已完成轮次的末尾复制出一段独立会话。
 * 覆盖：只继承到该轮末尾（不含后续轮次）、工具调用轮次完整、标题递增、
 * 预设与技能快照继承、分支后独立继续、参数校验。
 */
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/api.js";
import { loadConfig } from "../src/config.js";
import { createStella, type Stella } from "../src/stella.js";

interface ContentBlock {
	readonly type: string;
	readonly text?: string;
}

interface ModelMessage {
	readonly role: string;
	readonly content: string | readonly ContentBlock[];
	readonly stopReason?: string;
}

interface Entry {
	readonly id: number;
	readonly kind: string;
	readonly model?: readonly ModelMessage[];
}

interface ConversationSummary {
	readonly id: number;
	readonly title: string | null;
	readonly preset?: string | null;
	readonly blank?: boolean;
}

interface ListBody {
	readonly conversations: readonly ConversationSummary[];
}

interface EntriesBody {
	readonly entries: readonly Entry[];
}

interface SkillsBody {
	readonly skills: readonly { readonly name: string }[];
}

describe("会话分支（fork）：从轮次末尾复制出一段独立会话", () => {
	let stella: Stella;
	let workspaceDir: string;

	/** 每个请求新建 app（无状态）：同一测试内的会话与 harness 不变。 */
	const app = () => createApp(stella);

	beforeEach(async () => {
		workspaceDir = await mkdtemp(join(tmpdir(), "stella-test-"));
		stella = await createStella(loadConfig({ STELLA_FAUX: "1", STELLA_DATA_DIR: workspaceDir }), {});
	});

	afterEach(async () => {
		await stella.close();
		await rm(workspaceDir, { recursive: true, force: true });
	});

	function textOf(entry: Entry): string {
		const message = entry.model?.[0];
		if (message === undefined) return "";
		if (typeof message.content === "string") return message.content;
		return message.content.map((block) => block.text ?? "").join("");
	}

	async function createConversation(): Promise<number> {
		const created = await app().request("/api/conversations", { method: "POST" });
		expect(created.status).toBe(201);
		const { id } = (await created.json()) as { id: number };
		return id;
	}

	async function entries(id: number): Promise<readonly Entry[]> {
		const response = await app().request(`/api/conversations/${id}/entries?before=999999`);
		expect(response.status).toBe(200);
		return ((await response.json()) as EntriesBody).entries;
	}

	async function waitFor(
		id: number,
		predicate: (page: readonly Entry[]) => boolean,
	): Promise<readonly Entry[]> {
		const deadline = Date.now() + 20_000;
		for (;;) {
			const page = await entries(id);
			if (predicate(page)) return page;
			if (Date.now() > deadline) throw new Error("等待条目超时");
			await new Promise((resolve) => setTimeout(resolve, 30));
		}
	}

	async function send(id: number, content: string): Promise<void> {
		const posted = await app().request(`/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content }),
		});
		expect(posted.status).toBe(202);
	}

	async function fork(id: number, at: unknown): Promise<Response> {
		return app().request(`/api/conversations/${id}/fork`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ at }),
		});
	}

	const assistantCount = (page: readonly Entry[]): number =>
		page.filter((entry) => entry.kind === "pi.assistant").length;

	it("从历史轮次分支：只继承到该轮为止，分支会话独立继续", async () => {
		stella.faux?.setResponses([
			fauxAssistantMessage("第一轮回答"),
			fauxAssistantMessage("第二轮回答"),
			fauxAssistantMessage("分支后的回答"),
		]);
		const id = await createConversation();
		await send(id, "第一轮问题");
		const firstRound = await waitFor(id, (page) => assistantCount(page) === 1);
		const finale = firstRound.find((entry) => entry.kind === "pi.assistant");
		expect(finale).toBeDefined();

		await send(id, "第二轮问题");
		await waitFor(id, (page) => assistantCount(page) === 2);

		const response = await fork(id, finale?.id);
		expect(response.status).toBe(201);
		const child = (await response.json()) as { id: number; title: string | null };
		expect(child.id).not.toBe(id);
		// 标题沿用父标题（首条用户消息）并递增序号。
		expect(child.title).toBe("第一轮问题(1)");

		// 新会话的历史停在第一轮末尾：没有第二轮的用户消息与回答。
		const inherited = await entries(child.id);
		expect(inherited.filter((entry) => entry.kind === "pi.user")).toHaveLength(1);
		expect(inherited.map(textOf)).toContain("第一轮回答");
		expect(inherited.map(textOf)).not.toContain("第二轮回答");
		expect(inherited.map(textOf)).not.toContain("第二轮问题");

		// 预设与技能快照随 fork 继承（SkillSnapshot 的 fork 语义是 initial，必须显式复制）。
		const parentSkills = (await (
			await app().request(`/api/conversations/${id}/skills`)
		).json()) as SkillsBody;
		const childSkills = (await (
			await app().request(`/api/conversations/${child.id}/skills`)
		).json()) as SkillsBody;
		expect(parentSkills.skills.length).toBeGreaterThan(0);
		expect(childSkills.skills).toEqual(parentSkills.skills);
		const list = (await (await app().request("/api/conversations")).json()) as ListBody;
		const childSummary = list.conversations.find((item) => item.id === child.id);
		expect(childSummary).toBeDefined();
		expect(childSummary?.blank).toBe(false);
		expect(childSummary?.preset).toBe(
			list.conversations.find((item) => item.id === id)?.preset,
		);

		// 分支会话可以独立继续；父会话不受影响。
		await send(child.id, "分支问题");
		const childAfter = await waitFor(child.id, (page) => assistantCount(page) === 2);
		expect(childAfter.map(textOf)).toContain("分支后的回答");
		const parentAfter = await entries(id);
		expect(parentAfter.map(textOf)).not.toContain("分支后的回答");
		expect(parentAfter.filter((entry) => entry.kind === "pi.user")).toHaveLength(2);
	});

	it("分支点归一到轮次末尾：工具调用与工具结果都进入新会话", async () => {
		stella.faux?.setResponses([
			fauxAssistantMessage([fauxToolCall("bash", { command: "echo stella-fork" }, { id: "call-1" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("工具跑完后的收尾回答"),
		]);
		const id = await createConversation();
		await send(id, "跑个命令");
		const round = await waitFor(
			id,
			(page) =>
				page.some((entry) => entry.kind === "pi.tool-result") &&
				page.some((entry) => entry.kind === "pi.assistant" && textOf(entry) === "工具跑完后的收尾回答"),
		);
		const finale = round.find(
			(entry) => entry.kind === "pi.assistant" && textOf(entry) === "工具跑完后的收尾回答",
		);
		expect(finale).toBeDefined();

		const response = await fork(id, finale?.id);
		expect(response.status).toBe(201);
		const child = (await response.json()) as { id: number };
		const inherited = await entries(child.id);
		// 完整的一轮：工具调用、工具结果、收尾回答都在。
		expect(inherited.some((entry) => entry.kind === "pi.tool-result")).toBe(true);
		expect(inherited.map(textOf)).toContain("工具跑完后的收尾回答");
		const call = inherited
			.find((entry) => entry.kind === "pi.assistant")
			?.model?.[0]?.content;
		expect(JSON.stringify(call)).toContain("call-1");
	});

	it("同一父会话多次分支：标题序号递增", async () => {
		stella.faux?.setResponses([fauxAssistantMessage("回答")]);
		const id = await createConversation();
		await send(id, "题目");
		const page = await waitFor(id, (all) => assistantCount(all) === 1);
		const at = page.find((entry) => entry.kind === "pi.assistant")?.id;

		const first = (await (await fork(id, at)).json()) as { id: number; title: string | null };
		const second = (await (await fork(id, at)).json()) as { id: number; title: string | null };
		expect(first.title).toBe("题目(1)");
		expect(second.title).toBe("题目(2)");
		expect(second.id).not.toBe(first.id);
	});

	it("分支会话可以再次分支：父条目继续传递", async () => {
		stella.faux?.setResponses([fauxAssistantMessage("回答")]);
		const id = await createConversation();
		await send(id, "题目");
		const page = await waitFor(id, (all) => assistantCount(all) === 1);
		const at = page.find((entry) => entry.kind === "pi.assistant")?.id;

		const child = (await (await fork(id, at)).json()) as { id: number; title: string | null };
		// 子会话的可见历史包含父会话的条目，再次 fork 到同一个回答仍然能读到前缀。
		const grandchild = (await (await fork(child.id, at)).json()) as { id: number; title: string | null };
		expect(grandchild.title).toBe("题目(2)");
		const inherited = await entries(grandchild.id);
		expect(inherited.map(textOf)).toContain("题目");
		expect(inherited.map(textOf)).toContain("回答");
	});

	it("参数校验：缺 at / 非回答条目 / 不存在的条目", async () => {
		stella.faux?.setResponses([fauxAssistantMessage("回答")]);
		const id = await createConversation();
		await send(id, "问题");
		const page = await waitFor(id, (all) => assistantCount(all) === 1);
		const userEntry = page.find((entry) => entry.kind === "pi.user");
		expect(userEntry).toBeDefined();

		expect((await fork(id, undefined)).status).toBe(400);
		expect((await fork(id, "1")).status).toBe(400);
		expect((await fork(id, 0)).status).toBe(400);
		// 用户消息不是收尾回答：拒绝（fork 点必须是完整轮次的末尾）。
		expect((await fork(id, userEntry?.id)).status).toBe(400);
		expect((await fork(id, 999_999)).status).toBe(404);
		// 空会话没有可分支的条目。
		const blank = await createConversation();
		expect((await fork(blank, 1)).status).toBe(404);
	});

	it("中断或失败的轮次不能分支", async () => {
		stella.faux?.setResponses([
			fauxAssistantMessage("", { stopReason: "error", errorMessage: "模拟的模型故障" }),
		]);
		const id = await createConversation();
		await send(id, "会失败的问题");
		const page = await waitFor(id, (all) =>
			all.some((entry) => entry.kind === "pi.assistant" && entry.model?.[0]?.stopReason === "error"),
		);
		const failed = page.find(
			(entry) => entry.kind === "pi.assistant" && entry.model?.[0]?.stopReason === "error",
		);
		expect(failed).toBeDefined();
		expect((await fork(id, failed?.id)).status).toBe(400);
	});
});
