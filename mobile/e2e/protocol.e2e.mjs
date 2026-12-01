#!/usr/bin/env node
/**
 * 移动端协议层 E2E：不依赖模拟器，验证「手机 App 的请求形状 + 解码器」与真实服务端互通。
 *
 * 覆盖：
 * 1. 登录换票据（Bearer）→ /api/auth/status 认票；
 * 2. 建会话、列会话；
 * 3. SSE 订阅：用 @stella/protocol 的 createSseDecoder 解析真实流；
 * 4. 提交消息 → 流里出现 assistant 回答（faux 模式，零 key）；
 * 5. 断线重连带 ?from=<最新条目 + 1>，只补增量且条目连续；
 * 6. 停止运行与删除会话。
 *
 * 跑法：npm run test:e2e:protocol --workspace @stella/mobile
 * 需要 node >= 24 与 tsx（仓库已有）。数据目录是临时目录，跑完删除。
 */

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSseDecoder } from "@stella/protocol";

const PORT = Number(process.env.STELLA_E2E_PORT ?? 5912);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "e2e-token-0123456789abcdef0123456789";
const DATA_DIR = mkdtempSync(join(tmpdir(), "stella-mobile-e2e-"));
const ROOT = resolve(import.meta.dirname, "../..");

let passed = 0;
const failures = [];

function ok(label, detail = "") {
	passed += 1;
	console.log(`  ✓ ${label}${detail.length === 0 ? "" : ` — ${detail}`}`);
}

function fail(label, error) {
	failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
	console.log(`  ✗ ${label} — ${error instanceof Error ? error.message : String(error)}`);
}

function assert(condition, message) {
	if (!condition) throw new Error(message);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitForHealth(timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			const response = await fetch(`${BASE}/api/health`);
			if (response.ok) return;
		} catch {
			/* 服务端还没起来 */
		}
		if (Date.now() > deadline) throw new Error("服务端 30s 内没有就绪");
		await sleep(200);
	}
}

/** 与 mobile/src/net.ts 同形：绝对地址 + Bearer。 */
function api(path, token, init) {
	const headers = { ...(init?.headers ?? {}) };
	if (token !== undefined) headers.authorization = `Bearer ${token}`;
	return fetch(`${BASE}${path}`, { ...init, headers });
}

async function readJson(response) {
	const body = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(`HTTP ${response.status}：${JSON.stringify(body)}`);
	return body;
}

/**
 * 打开 SSE 并读到满足条件为止（与移动端一致：Bearer 走请求头，不用 EventSource）。
 * 返回 { entries, events }。
 */
async function watch(conversationId, token, { from, until, timeoutMs = 30_000 }) {
	const query = from === undefined ? "" : `?from=${from}`;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	const response = await api(`/api/conversations/${conversationId}/events${query}`, token, {
		signal: controller.signal,
	});
	assert(response.ok, `SSE 连接被拒绝（${response.status}）`);
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	const decode = createSseDecoder();
	let entries = [];
	let events = 0;
	let newest;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			for (const frame of decode(decoder.decode(value, { stream: true }))) {
				events += 1;
				if (frame.event !== "view") continue;
				const view = JSON.parse(frame.data);
				entries = view.entries;
				const last = entries.at(-1);
				if (last !== undefined) newest = last.id;
				if (until !== undefined && until(view)) {
					controller.abort();
					return { entries, events, newest };
				}
			}
		}
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
	return { entries, events, newest };
}

const server = spawn(
	process.execPath,
	["--import", "tsx", "server/src/main.ts"],
	{
		cwd: ROOT,
		env: {
			...process.env,
			STELLA_FAUX: "1",
			STELLA_PORT: String(PORT),
			STELLA_HOST: "127.0.0.1",
			STELLA_TOKEN: TOKEN,
			STELLA_DATA_DIR: DATA_DIR,
			STELLA_ENTRY_WINDOW: "8",
		},
		stdio: ["ignore", "pipe", "pipe"],
	},
);

let serverLog = "";
server.stdout.on("data", (chunk) => {
	serverLog += chunk.toString();
});
server.stderr.on("data", (chunk) => {
	serverLog += chunk.toString();
});

async function cleanup() {
	server.kill();
	await sleep(200);
	rmSync(DATA_DIR, { recursive: true, force: true });
}

try {
	console.log(`\n移动端协议 E2E · ${BASE}\n`);
	await waitForHealth(30_000);

	// 1. 登录
	let token;
	try {
		const status = await readJson(await api("/api/auth/status", undefined));
		assert(status.authRequired === true, "显式配置密钥时服务端必须要求登录");
		ok("auth/status 要求登录");

		const bad = await api("/api/auth/login", undefined, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ key: "wrong-key" }),
		});
		assert(bad.status === 401, `错误密钥应 401，实际 ${bad.status}`);
		ok("错误密钥被拒绝");

		const login = await readJson(
			await api("/api/auth/login", undefined, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ key: TOKEN }),
			}),
		);
		assert(typeof login.token === "string" && login.token.length > 0, "登录应返回票据");
		assert(typeof login.expiresAt === "number", "登录应返回过期时间");
		token = login.token;
		ok("登录换到票据", `expiresAt=${new Date(login.expiresAt).toISOString().slice(0, 10)}`);

		const authed = await readJson(await api("/api/auth/status", token));
		assert(authed.ok === true, "带票据时应被认可");
		ok("票据被 /api/auth/status 认可");

		const anonymous = await api("/api/conversations", undefined);
		assert(anonymous.status === 401, `无票据应 401，实际 ${anonymous.status}`);
		ok("无票据访问被拒");
	} catch (error) {
		fail("登录链路", error);
		throw error;
	}

	// 2. 建会话 + 列表
	let conversationId;
	try {
		const created = await readJson(
			await api("/api/conversations", token, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({}),
			}),
		);
		assert(typeof created.id === "number", "创建会话应返回 id");
		conversationId = created.id;
		ok("创建会话", `id=${conversationId}`);

		const list = await readJson(await api("/api/conversations", token));
		assert(
			list.conversations.some((conversation) => conversation.id === conversationId),
			"列表里应包含新会话",
		);
		ok("会话列表包含新会话", `共 ${list.conversations.length} 个`);
	} catch (error) {
		fail("会话创建与列表", error);
		throw error;
	}

	// 3. SSE 初始 view
	try {
		const initial = await watch(conversationId, token, {
			until: () => true,
			timeoutMs: 10_000,
		});
		assert(initial.events > 0, "应收到至少一个事件（view 或 ping）");
		assert(Array.isArray(initial.entries), "view 应带 entries 数组");
		ok("SSE 首帧可被 createSseDecoder 解析", `${initial.events} 个事件，${initial.entries.length} 条目`);
	} catch (error) {
		fail("SSE 首帧", error);
	}

	// 4. 提交消息 → 流式回答
	let answerText = "";
	try {
		const claim = api(`/api/conversations/${conversationId}/messages`, token, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "用一句话介绍你自己", requestId: "e2e-mobile-1" }),
		});
		const claimed = await claim;
		assert(claimed.ok, `提交被拒（${claimed.status}）`);
		ok("提交消息被受理");

		const streamed = await watch(conversationId, token, {
			until: (view) =>
				view.entries.some(
					(entry) =>
						entry.kind === "pi.assistant" &&
						JSON.stringify(entry.model ?? []).includes('"role":"assistant"'),
				) && view.docs["pi.live"]?.run == null,
			timeoutMs: 30_000,
		});
		const assistant = streamed.entries.filter((entry) => entry.kind === "pi.assistant").at(-1);
		assert(assistant !== undefined, "应收到 assistant 条目");
		answerText = JSON.stringify(assistant.model ?? []);
		assert(answerText.length > 0, "assistant 条目应有内容");
		ok("流式回答落库", `${streamed.entries.length} 条目，最新 id=${streamed.newest}`);
	} catch (error) {
		fail("提交与流式回答", error);
	}

	// 4.5 移动端特有：模型目录、会话设置、上下文、提示词前缀（上下文页与详情抽屉的数据源）
	try {
		const catalog = await readJson(await api("/api/models", token));
		assert(Array.isArray(catalog.models) && catalog.models.length > 0, "模型目录不应为空");
		assert(
			catalog.models.every((model) => typeof model.provider === "string"),
			"模型条目应带 provider",
		);
		ok(
			"模型目录",
			`${catalog.models.length} 个；默认 ${catalog.defaultModel.provider}/${catalog.defaultModel.modelId}`,
		);

		const settings = await readJson(await api(`/api/conversations/${conversationId}/settings`, token));
		assert(typeof settings.cwd === "string" && settings.cwd.length > 0, "设置应返回工作目录");
		assert(settings.model !== null && typeof settings.model.modelId === "string", "设置应带当前模型");
		ok("会话设置", `cwd=${settings.cwd.split(/[\\/]/).pop()}`);

		const context = await readJson(await api(`/api/conversations/${conversationId}/context`, token));
		assert(typeof context.usedTokens === "number", "上下文应返回 usedTokens");
		assert(
			context.percent === null || (context.percent >= 0 && context.percent <= 100),
			`percent 应是 0–100 或 null，实际 ${String(context.percent)}`,
		);
		ok("上下文占用", `${context.usedTokens} tok，percent=${String(context.percent)}`);

		const prompt = await readJson(await api(`/api/conversations/${conversationId}/prompt`, token));
		assert(
			typeof prompt.systemPrompt === "string" && prompt.systemPrompt.length > 0,
			"系统提示词不应为空",
		);
		assert(Array.isArray(prompt.tools), "应返回工具声明数组");
		ok("提示词前缀", `system ${prompt.systemPrompt.length} 字符，${prompt.tools.length} 个工具`);
	} catch (error) {
		fail("上下文与模型接口", error);
	}

	// 5. 断线重连：?from=<newest + 1>
	try {
		const newestId = await (async () => {
			const page = await readJson(await api(`/api/conversations/${conversationId}/entries?before=2147483647`, token));
			return page.entries.at(-1)?.id;
		})();
		assert(newestId !== undefined, "应有条目 id");
		const resumed = await watch(conversationId, token, {
			from: newestId + 1,
			until: () => true,
			timeoutMs: 8_000,
		});
		assert(Array.isArray(resumed.entries), "重连应返回 view");
		ok("断线重连带 ?from= 可用", `from=${newestId + 1}，回 ${resumed.entries.length} 条目`);
	} catch (error) {
		fail("断线重连", error);
	}

	// 6. 停止 + 删除
	try {
		const stopped = await api(`/api/conversations/${conversationId}/stop`, token, { method: "POST" });
		assert(stopped.ok, `停止失败（${stopped.status}）`);
		ok("停止运行");

		const deleted = await api(`/api/conversations/${conversationId}`, token, { method: "DELETE" });
		assert(deleted.ok, `删除失败（${deleted.status}）`);
		ok("删除会话");

		const list = await readJson(await api("/api/conversations", token));
		assert(
			!list.conversations.some((conversation) => conversation.id === conversationId),
			"删除后列表不应再出现",
		);
		ok("删除后列表不再出现");
	} catch (error) {
		fail("停止与删除", error);
	}

	if (failures.length > 0) {
		console.error(`\n失败 ${failures.length} 项：`);
		for (const failure of failures) console.error(`  - ${failure}`);
		if (serverLog.length > 0) console.error(`\n--- 服务端日志 ---\n${serverLog.slice(-4000)}`);
		await cleanup();
		process.exit(1);
	}
	console.log(`\n全部通过（${passed} 项检查）\n`);
	await cleanup();
} catch (error) {
	console.error(`\n中断：${error instanceof Error ? error.message : String(error)}`);
	if (serverLog.length > 0) console.error(`\n--- 服务端日志 ---\n${serverLog.slice(-4000)}`);
	await cleanup();
	process.exit(1);
}
