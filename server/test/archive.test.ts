/**
 * 会话归档冒烟测试：faux provider + MemoryStorage，零网络零 key。
 * 覆盖：归档后列表保留并带 archived 标记、取消归档恢复、归档不改最近活动时间、
 * 运行中的会话归档会先停止（已生成内容保留）、永久删除优先于取消归档、404。
 */
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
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
}

interface SseEntry {
	readonly id: number;
	readonly kind: string;
	readonly model?: readonly ModelMessage[];
}

interface LiveDoc {
	readonly run?: { readonly first?: number } | null;
	readonly generation?: { readonly message?: ModelMessage } | null;
	readonly runFailure?: { readonly reason?: string } | null;
}

interface SseView {
	readonly conversation: { readonly id: number };
	readonly entries: readonly SseEntry[];
	readonly docs: Record<string, LiveDoc>;
}

interface SseEvent {
	readonly event: string;
	readonly data: string;
}

interface ConversationSummary {
	readonly id: number;
	readonly title: string | null;
	readonly createdAt?: number;
	readonly updatedAt?: number;
	readonly archived?: boolean;
}

const RUNNING_ANSWER =
	"这段回答足够长，测试会在它尚未生成完时归档会话。归档会先停止运行，已经生成的部分应当保留，" +
	"未生成的部分被丢弃，取消归档后会话回到可输入状态。".repeat(12);

describe("会话归档：可恢复的隐藏", () => {
	let stella: Stella;
	let workspaceDir: string;

	beforeEach(async () => {
		workspaceDir = await mkdtemp(join(tmpdir(), "stella-test-"));
		const config = loadConfig({ STELLA_FAUX: "1", STELLA_DATA_DIR: workspaceDir });
		stella = await createStella(config, {}, { fauxTokensPerSecond: 120 });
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

	async function listConversations(app: ReturnType<typeof createApp>): Promise<ConversationSummary[]> {
		const response = await app.request("/api/conversations");
		expect(response.status).toBe(200);
		const body = (await response.json()) as { conversations: ConversationSummary[] };
		return body.conversations;
	}

	async function archive(app: ReturnType<typeof createApp>, id: number): Promise<void> {
		const response = await app.request(`/api/conversations/${id}/archive`, { method: "POST" });
		expect(response.status).toBe(200);
		expect(((await response.json()) as { ok: boolean }).ok).toBe(true);
	}

	async function unarchive(app: ReturnType<typeof createApp>, id: number): Promise<void> {
		const response = await app.request(`/api/conversations/${id}/unarchive`, { method: "POST" });
		expect(response.status).toBe(200);
		expect(((await response.json()) as { ok: boolean }).ok).toBe(true);
	}

	async function readSse(response: Response): Promise<SseEvent[]> {
		const events: SseEvent[] = [];
		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		const parseChunk = (chunk: string): void => {
			buffer += chunk;
			for (;;) {
				const boundary = buffer.indexOf("\n\n");
				if (boundary < 0) break;
				const raw = buffer.slice(0, boundary);
				buffer = buffer.slice(boundary + 2);
				const event = /^event: (.*)$/m.exec(raw)?.[1] ?? "message";
				const data = /^data: (.*)$/m.exec(raw)?.[1] ?? "";
				events.push({ event, data });
			}
		};
		void (async () => {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return;
				parseChunk(decoder.decode(value, { stream: true }));
			}
		})();
		return events;
	}

	async function waitForView(
		events: readonly SseEvent[],
		predicate: (view: SseView) => boolean,
	): Promise<SseView> {
		const deadline = Date.now() + 15_000;
		for (;;) {
			const hit = events
				.filter((event) => event.event === "view")
				.map((event) => JSON.parse(event.data) as SseView)
				.find(predicate);
			if (hit !== undefined) return hit;
			if (Date.now() > deadline) throw new Error("等待 SSE view 超时");
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}

	function messageText(message: ModelMessage | undefined): string {
		const content = message?.content;
		if (typeof content === "string") return content;
		if (Array.isArray(content)) {
			return content
				.filter((block): block is { type: "text"; text: string } => block.type === "text")
				.map((block) => block.text ?? "")
				.join("");
		}
		return "";
	}

	it("归档后列表仍保留会话并标记 archived；取消归档恢复且最近活动时间不变", async () => {
		const app = createApp(stella);
		const idA = await newConversation(app);
		const idB = await newConversation(app);
		const before = await listConversations(app);
		const updatedBefore = before.find((item) => item.id === idA)!.updatedAt;

		await archive(app, idA);
		await archive(app, idA); // 幂等
		const archivedList = await listConversations(app);
		expect(archivedList.map((item) => item.id)).toEqual([idA, idB]);
		expect(archivedList.find((item) => item.id === idA)!.archived).toBe(true);
		expect(archivedList.find((item) => item.id === idB)!.archived).toBe(false);
		expect(archivedList.find((item) => item.id === idA)!.updatedAt).toBe(updatedBefore);

		await unarchive(app, idA);
		await unarchive(app, idA); // 幂等
		const restored = await listConversations(app);
		expect(restored.find((item) => item.id === idA)!.archived).toBe(false);
	});

	it("归档运行中的会话会先停止运行，已生成内容保留，取消归档后可继续对话", async () => {
		const app = createApp(stella);
		const id = await newConversation(app);
		const events = await readSse(await app.request(`/api/conversations/${id}/events`));
		await waitForView(events, () => true);

		stella.faux?.setResponses([fauxAssistantMessage(RUNNING_ANSWER)]);
		const posted = await app.request(`/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "写一段长文" }),
		});
		expect(posted.status).toBe(202);

		// 等确实有内容在生成，再归档
		await waitForView(
			events,
			(view) =>
				view.docs["pi.live"]?.run != null &&
				messageText(view.docs["pi.live"]?.generation?.message).length > 0,
		);
		await archive(app, id);

		// 运行被停止（reason aborted），已落定的部分回答保留
		const ended = await waitForView(
			events,
			(view) => view.docs["pi.live"]?.run == null && view.docs["pi.live"]?.runFailure?.reason === "aborted",
		);
		const assistant = ended.entries.find((entry) => entry.kind === "pi.assistant");
		expect(assistant).toBeDefined();
		const kept = messageText(assistant?.model?.[0]);
		expect(kept.length).toBeGreaterThan(0);
		expect(RUNNING_ANSWER.startsWith(kept)).toBe(true);

		// 归档标记落盘；取消归档后能继续对话
		const archivedList = await listConversations(app);
		expect(archivedList.find((item) => item.id === id)!.archived).toBe(true);
		await unarchive(app, id);
		stella.faux?.setResponses([fauxAssistantMessage("我在。")]);
		const again = await app.request(`/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "继续" }),
		});
		expect(again.status).toBe(202);
		await waitForView(
			events,
			(view) =>
				view.docs["pi.live"]?.run == null &&
				view.entries.some(
					(entry) => entry.kind === "pi.assistant" && messageText(entry.model?.[0]) === "我在。",
				),
		);
	});

	it("永久删除优先：删除后的会话不会因取消归档回到列表", async () => {
		const app = createApp(stella);
		const id = await newConversation(app);
		await archive(app, id);
		const removed = await app.request(`/api/conversations/${id}`, { method: "DELETE" });
		expect(removed.status).toBe(200);
		expect(await listConversations(app)).toEqual([]);

		// 取消归档只清 archived；deleted 是 tombstone，列表仍永久过滤。
		await unarchive(app, id);
		expect(await listConversations(app)).toEqual([]);
	});

	it("归档/取消归档不存在的会话返回 404", async () => {
		const app = createApp(stella);
		const missingArchive = await app.request("/api/conversations/999/archive", { method: "POST" });
		expect(missingArchive.status).toBe(404);
		const missingUnarchive = await app.request("/api/conversations/999/unarchive", { method: "POST" });
		expect(missingUnarchive.status).toBe(404);
	});
});
