/**
 * `GET /api/runs`：侧栏「运行中」图标的数据源。
 *
 * 两组断言：
 * 1. 纯函数 `runningConversationIds` 只收会话自有任务（owner 缺省），忽略工具任务的 owner，
 *    去重并按 id 升序；
 * 2. 真实运行：faux 慢速流式期间会话出现在集合里，停止后集合清空（abort 会等到空闲）。
 */
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { TaskGraph } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/api.js";
import { loadConfig } from "../src/config.js";
import { runningConversationIds } from "../src/runs.js";
import { createStella, type Stella } from "../src/stella.js";

const LONG_ANSWER =
	"这段回答用来把运行状态维持几秒钟，便于在运行中途查询 /api/runs。".repeat(20);

function node(options: {
	id: number;
	conversation: number;
	owner?: number;
	kind?: string;
}): TaskGraph["tasks"][string] {
	return {
		id: options.id,
		kind: options.kind ?? "generation",
		conversationId: options.conversation,
		...(options.owner === undefined ? {} : { owner: options.owner }),
		background: false,
		abortRequested: false,
		state: { status: "running", phase: "request" },
		conversations: [],
	} as unknown as TaskGraph["tasks"][string];
}

function graph(...nodes: TaskGraph["tasks"][string][]): TaskGraph {
	return { tasks: Object.fromEntries(nodes.map((item) => [String(item.id), item])) };
}

describe("runningConversationIds", () => {
	it("只收会话自有任务，去重并升序", () => {
		expect(
			runningConversationIds(
				graph(
					node({ id: 1, conversation: 3 }),
					node({ id: 2, conversation: 3 }),
					node({ id: 3, conversation: 1, kind: "compaction" }),
				),
			),
		).toEqual([1, 3]);
	});

	it("工具任务（owner 指向 generation）不单独点亮会话", () => {
		expect(
			runningConversationIds(
				graph(node({ id: 7, conversation: 2, owner: 6, kind: "tool" })),
			),
		).toEqual([]);
	});

	it("空任务图没有运行中会话", () => {
		expect(runningConversationIds({ tasks: {} })).toEqual([]);
	});
});

describe("GET /api/runs", () => {
	let stella: Stella;
	let workspaceDir: string;

	beforeEach(async () => {
		workspaceDir = await mkdtemp(join(tmpdir(), "stella-test-"));
		const config = loadConfig({ STELLA_FAUX: "1", STELLA_DATA_DIR: workspaceDir });
		stella = await createStella(config, {}, { fauxTokensPerSecond: 20 });
		stella.faux?.setResponses([fauxAssistantMessage(LONG_ANSWER)]);
	});

	afterEach(async () => {
		await stella.close();
		await rm(workspaceDir, { recursive: true, force: true });
	});

	async function newConversation(app: ReturnType<typeof createApp>): Promise<number> {
		const created = await app.request("/api/conversations", { method: "POST" });
		expect(created.status).toBe(201);
		const { id } = (await created.json()) as { id: number };
		return id;
	}

	async function running(app: ReturnType<typeof createApp>): Promise<readonly number[]> {
		const response = await app.request("/api/runs");
		expect(response.status).toBe(200);
		const body = (await response.json()) as { running: number[] };
		expect(Array.isArray(body.running)).toBe(true);
		return body.running;
	}

	async function waitFor(
		app: ReturnType<typeof createApp>,
		predicate: (ids: readonly number[]) => boolean,
	): Promise<readonly number[]> {
		const deadline = Date.now() + 10_000;
		for (;;) {
			const ids = await running(app);
			if (predicate(ids)) return ids;
			if (Date.now() > deadline) throw new Error(`等待运行状态超时，最后一次：${ids.join(",")}`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}

	it("运行期间列出会话，停止后清空", async () => {
		const app = createApp(stella);
		const id = await newConversation(app);
		expect(await running(app)).toEqual([]);

		const posted = await app.request(`/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "写一段长回答" }),
		});
		expect(posted.status).toBe(202);

		expect(await waitFor(app, (ids) => ids.includes(id))).toContain(id);

		const stopped = await app.request(`/api/conversations/${id}/stop`, { method: "POST" });
		expect(stopped.status).toBe(200);
		expect(await waitFor(app, (ids) => !ids.includes(id))).not.toContain(id);
	});
});
