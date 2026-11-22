#!/usr/bin/env node
/**
 * 浏览器 E2E：思考文本必须真的显示出来。
 *
 * 覆盖三条路径：
 * 1. 流式中：details 自动展开，.thinking-body 有文字且可见；
 * 2. 完成后：折叠摘要 .thinking-preview 有文字；点击后正文可见。
 *
 * 依赖：
 * - 仓库根 `npm run dev`（默认 http://127.0.0.1:5811/）或任何可访问的 Stella；
 * - 具备推理能力的模型与标准预设（thinkingLevel 不能是 off）；
 * - agent-browser 在 PATH 上。
 *
 * 环境变量：
 * - STELLA_E2E_URL      默认 http://127.0.0.1:5811/
 * - STELLA_E2E_TOKEN    登录密钥；缺省时从仓库根 .env 的 STELLA_TOKEN 读取
 * - STELLA_E2E_PROMPT   触发思考的提示词
 * - STELLA_E2E_TIMEOUT_MS 默认 120000
 *
 * 用例会新建一个会话，结束后通过 API 删除它；截图写到 shots/e2e-thinking/（已 gitignore）。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const E2E_URL = process.env.STELLA_E2E_URL ?? "http://127.0.0.1:5811/";
const PROMPT = process.env.STELLA_E2E_PROMPT ?? "请严谨证明 0.999... 等于 1，并解释常见误区。";
const TIMEOUT_MS = Number(process.env.STELLA_E2E_TIMEOUT_MS ?? 120_000);
const SESSION = `stella-e2e-${randomUUID().slice(0, 8)}`;
const ARTIFACT_DIR = resolve(process.cwd(), "shots/e2e-thinking");
const STREAM_SHOT = `${ARTIFACT_DIR}/01-thinking-streaming.png`;
const EXPANDED_SHOT = `${ARTIFACT_DIR}/02-thinking-expanded.png`;

function readRepoEnv(key) {
	try {
		const text = readFileSync(new URL("../../.env", import.meta.url), "utf8");
		for (const line of text.split(/\r?\n/)) {
			const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
			if (!match || match[1] !== key) continue;
			let value = match[2] ?? "";
			if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
				value = value.slice(1, -1);
			}
			return value.trim();
		}
	} catch {
		/* .env 不存在时交给调用方显式传 token */
	}
	return undefined;
}

const TOKEN = process.env.STELLA_E2E_TOKEN ?? readRepoEnv("STELLA_TOKEN") ?? "";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function ab(args, input) {
	const command = ["agent-browser", "--session", SESSION, ...args].join(" ");
	const result = spawnSync(command, {
		input,
		encoding: "utf8",
		shell: process.platform === "win32",
		timeout: 120_000,
	});
	if (result.error !== undefined) throw result.error;
	if (result.status !== 0) {
		throw new Error(
			`agent-browser ${args.join(" ")} 失败（${String(result.status)}）：\n${result.stdout}\n${result.stderr}`,
		);
	}
	return (result.stdout ?? "").trim();
}

function evalResult(script) {
	const output = ab(["eval", "--stdin", "--json"], script);
	const parsed = JSON.parse(output);
	if (parsed.success !== true) throw new Error(`浏览器脚本失败：${parsed.error ?? output}`);
	return parsed.data?.result;
}

function evalJson(script) {
	const result = evalResult(script);
	if (typeof result !== "string") return result;
	try {
		return JSON.parse(result);
	} catch {
		return result;
	}
}

function authHeadersExpr() {
	return `(() => {
		const raw = localStorage.getItem("stella-auth");
		if (raw === null) return {};
		try {
			const cred = JSON.parse(raw);
			return typeof cred?.token === "string" && cred.token.length > 0 ? { authorization: "Bearer " + cred.token } : {};
		} catch {
			return {};
		}
	})()`;
}

/** Node 侧轮询：每次 eval 很快返回，避免一个长 eval 把 agent-browser 连接拖死。 */
async function waitFor(stateExpr, timeoutMs = TIMEOUT_MS) {
	const deadline = Date.now() + timeoutMs;
	let last;
	let transportFailures = 0;
	while (Date.now() < deadline) {
		try {
			last = evalJson(stateExpr);
			transportFailures = 0;
			if (last !== undefined && last !== null && last !== false) return last;
		} catch (error) {
			transportFailures++;
			if (transportFailures >= 3) throw error;
		}
		await sleep(350);
	}
	return last ?? { ok: false, reason: "timeout" };
}

function streamThinkingStateExpr() {
	return `(() => {
		const error = document.querySelector(".turn-error");
		if (error !== null) return { ok: false, reason: "turn-error", error: error.innerText.slice(0, 240) };
		const el = document.querySelector(".thinking");
		if (el === null) return undefined;
		const body = el.querySelector(".thinking-body");
		const text = (body?.textContent ?? "").trim();
		const rect = body?.getBoundingClientRect();
		const visible = rect !== undefined && rect.width > 0 && rect.height > 0 && getComputedStyle(body).display !== "none";
		if (!el.open || text.length === 0 || !visible) return undefined;
		return { ok: true, status: el.querySelector(".thinking-status")?.textContent ?? "", text: text.slice(0, 240) };
	})()`;
}

function completedPreviewStateExpr() {
	return `(() => {
		const el = document.querySelector(".thinking");
		const preview = (el?.querySelector(".thinking-preview")?.textContent ?? "").trim();
		const running = document.querySelector(".running");
		if (running !== null || el === null || el.open || preview.length === 0) return undefined;
		return { ok: true, status: el.querySelector(".thinking-status")?.textContent ?? "", preview };
	})()`;
}

function cleanupConversations(beforeIds) {
	try {
		const result = evalJson(`
			(async () => {
				const headers = ${authHeadersExpr()};
				const before = new Set(${JSON.stringify(beforeIds)});
				const response = await fetch("/api/conversations", { headers });
				if (!response.ok) return JSON.stringify({ ok: false, status: response.status });
				const body = await response.json();
				const ids = body.conversations.map((item) => item.id).filter((id) => !before.has(id));
				for (const id of ids) {
					await fetch("/api/conversations/" + id, { method: "DELETE", headers });
				}
				return JSON.stringify({ ok: true, ids });
			})()
		`);
		if (result?.ok === true) {
			console.log(`[e2e] 已删除测试会话：${result.ids.length === 0 ? "（无）" : result.ids.join(", ")}`);
		}
	} catch (error) {
		console.warn(`[e2e] 清理会话失败：${error instanceof Error ? error.message : String(error)}`);
	}
}

async function main() {
	mkdirSync(ARTIFACT_DIR, { recursive: true });
	let beforeIds = [];
	let browserOpened = false;

	try {
		console.log(`[e2e] 打开 ${E2E_URL}（session ${SESSION}）`);
		ab(["open", E2E_URL]);
		browserOpened = true;

		const login = evalJson(`
			(async () => {
				const deadline = Date.now() + 20000;
				while (Date.now() < deadline) {
					if (document.querySelector("#new-conversation")) return JSON.stringify({ state: "app" });
					const input = document.querySelector(".auth-input");
					if (input && ${JSON.stringify(TOKEN)}.length > 0) {
						const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
						setter.call(input, ${JSON.stringify(TOKEN)});
						input.dispatchEvent(new Event("input", { bubbles: true }));
						await new Promise((resolve) => setTimeout(resolve, 120));
						document.querySelector(".auth-submit")?.click();
						return JSON.stringify({ state: "submitted" });
					}
					if (input) return JSON.stringify({ state: "need-token" });
					await new Promise((resolve) => setTimeout(resolve, 250));
				}
				return JSON.stringify({ state: "timeout", body: document.body.innerText.slice(0, 200) });
			})()
		`);
		if (login.state === "need-token") {
			throw new Error("页面要求登录，但没有提供 STELLA_E2E_TOKEN，且仓库根 .env 没有 STELLA_TOKEN");
		}
		if (login.state === "timeout") throw new Error(`等待页面超时：${login.body}`);

		const ready = await waitFor(
			`document.querySelector("#new-conversation") !== null ? { ok: true } : undefined`,
			20_000,
		);
		if (ready.ok !== true) throw new Error(`登录后没有进入应用：${JSON.stringify(ready)}`);

		const before = evalJson(`
			(async () => {
				const headers = ${authHeadersExpr()};
				const response = await fetch("/api/conversations", { headers });
				if (!response.ok) return JSON.stringify({ ok: false, status: response.status });
				const body = await response.json();
				return JSON.stringify({ ok: true, ids: body.conversations.map((item) => item.id) });
			})()
		`);
		if (before.ok !== true) throw new Error(`读取会话列表失败：${JSON.stringify(before)}`);
		beforeIds = before.ids;

		evalResult(`document.querySelector("#new-conversation")?.click(); "ok"`);
		const composerReady = await waitFor(
			`(() => { const input = document.querySelector("#input"); return input !== null && input.disabled === false ? { ok: true } : undefined; })()`,
			20_000,
		);
		if (composerReady.ok !== true) throw new Error(`新会话输入框没有就绪：${JSON.stringify(composerReady)}`);

		evalResult(`
			(() => {
				const input = document.querySelector("#input");
				const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
				setter.call(input, ${JSON.stringify(PROMPT)});
				input.dispatchEvent(new Event("input", { bubbles: true }));
				return "filled";
			})()
		`);
		const sent = evalJson(`
			(async () => {
				const deadline = Date.now() + 10000;
				while (Date.now() < deadline) {
					const button = document.querySelector("#send");
					if (button !== null && button.disabled === false) {
						button.click();
						return JSON.stringify({ ok: true });
					}
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
				return JSON.stringify({ ok: false, reason: "send-disabled" });
			})()
		`);
		if (sent.ok !== true) throw new Error(`发送按钮没有就绪：${JSON.stringify(sent)}`);

		console.log("[e2e] 等待流式思考文本…");
		const streaming = await waitFor(streamThinkingStateExpr());
		if (streaming.ok !== true) {
			throw new Error(`流式阶段没有看到可见的思考正文：${JSON.stringify(streaming)}`);
		}
		console.log(`[e2e] 流式思考可见：${streaming.text.slice(0, 100).replace(/\s+/g, " ")}…`);
		ab(["screenshot", STREAM_SHOT]);

		console.log("[e2e] 等待回答完成，检查折叠摘要…");
		const completed = await waitFor(completedPreviewStateExpr());
		if (completed.ok !== true) {
			throw new Error(`完成后折叠摘要没有显示思考文本：${JSON.stringify(completed)}`);
		}
		console.log(`[e2e] 折叠摘要可见：${completed.preview.slice(0, 100)}`);

		const expanded = evalJson(`
			(async () => {
				const el = document.querySelector(".thinking");
				if (el === null) return JSON.stringify({ ok: false, reason: "no-thinking" });
				if (!el.open) el.querySelector(".thinking-head")?.click();
				await new Promise((resolve) => setTimeout(resolve, 120));
				const body = el.querySelector(".thinking-body");
				const text = (body?.textContent ?? "").trim();
				const rect = body?.getBoundingClientRect();
				const visible = rect !== undefined && rect.width > 0 && rect.height > 0 && getComputedStyle(body).display !== "none";
				return JSON.stringify({ ok: el.open && text.length > 0 && visible, open: el.open, text: text.slice(0, 240) });
			})()
		`);
		if (expanded.ok !== true) throw new Error(`展开后思考正文不可见：${JSON.stringify(expanded)}`);
		console.log(`[e2e] 展开后思考正文可见：${expanded.text.slice(0, 100).replace(/\s+/g, " ")}…`);
		ab(["screenshot", EXPANDED_SHOT]);

		console.log(`[e2e] PASS · 截图 ${STREAM_SHOT} / ${EXPANDED_SHOT}`);
	} catch (error) {
		console.error(`[e2e] FAIL：${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	} finally {
		if (beforeIds.length > 0 || browserOpened) cleanupConversations(beforeIds);
		if (browserOpened) {
			try {
				ab(["close"]);
			} catch {
				/* 浏览器可能已经被关闭 */
			}
		}
	}
}

await main();
