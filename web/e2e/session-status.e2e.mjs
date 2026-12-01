#!/usr/bin/env node
/**
 * 浏览器 E2E：侧栏会话状态图标（运行中 / 未读 / 已读）。
 *
 * 覆盖：
 * 1. 在会话 A 发出一条慢回答后立刻切到新会话：A 行出现「运行中」转环（蓝色）；
 * 2. 运行结束：A 行变成「未读」实心点（绿色），无刷新；
 * 3. 刷新页面：未读标记从 localStorage 恢复，页面仍显示未读；
 * 4. 打开 A：变成「已读」留白（状态槽保留），localStorage 里的未读标记清掉。
 *
 * 依赖：
 * - 仓库根 `npm run dev`（默认 http://127.0.0.1:5811/）或任何可访问的 Stella；
 * - 回答必须持续到客户端第一次轮询看到「运行中」。faux 模式请设
 *   `STELLA_FAUX=1 STELLA_FAUX_RATE=5`；真实模型用一条要求长回答的提示词。
 * - agent-browser 在 PATH 上。
 *
 * 环境变量：
 * - STELLA_E2E_URL        默认 http://127.0.0.1:5811/
 * - STELLA_E2E_TOKEN      登录密钥；缺省时从仓库根 .env 的 STELLA_TOKEN 读取
 * - STELLA_E2E_PROMPT     触发生成（默认要求 300 字以上的长回答）
 * - STELLA_E2E_TIMEOUT_MS 默认 180000
 *
 * 用例会新建会话，结束后通过 API 删除；截图写到 shots/e2e-session-status/（已 gitignore）。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const E2E_URL = process.env.STELLA_E2E_URL ?? "http://127.0.0.1:5811/";
const PROMPT = process.env.STELLA_E2E_PROMPT ?? "请写一段不少于 300 字的短文，介绍 Stella 这个名字的由来。";
const TIMEOUT_MS = Number(process.env.STELLA_E2E_TIMEOUT_MS ?? 180_000);
const SESSION = `stella-e2e-${randomUUID().slice(0, 8)}`;
const ARTIFACT_DIR = resolve(process.cwd(), "shots/e2e-session-status");
const WORKING_SHOT = `${ARTIFACT_DIR}/01-working.png`;
const UNREAD_SHOT = `${ARTIFACT_DIR}/02-unread.png`;
const READ_SHOT = `${ARTIFACT_DIR}/03-read.png`;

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
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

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
		await sleep(250);
	}
	return last ?? { ok: false, reason: "timeout" };
}

/** 用 React 认得的路径写 textarea，并把光标放到末尾。 */
function fillComposerExpr(text) {
	return `
		(() => {
			const input = document.querySelector("#input");
			if (input === null) return "no-input";
			const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
			setter.call(input, ${JSON.stringify(text)});
			input.dispatchEvent(new Event("input", { bubbles: true }));
			input.focus();
			const end = input.value.length;
			input.setSelectionRange(end, end);
			return "filled";
		})()
	`;
}

/** 等待输入框可用（新会话切换 / 首屏就绪）。 */
async function waitComposerReady() {
	const ready = await waitFor(
		`(() => { const input = document.querySelector("#input"); return input !== null && input.disabled === false ? { ok: true } : undefined; })()`,
		20_000,
	);
	if (ready.ok !== true) throw new Error(`输入框没有就绪：${JSON.stringify(ready)}`);
}

/**
 * 会话行的状态：返回指定会话（不指定则第一行）的 data-state 与标题。
 * `id` 是 App 的 `data-session-id`，跨刷新稳定。
 */
function rowStateExpr(id) {
	const pick = id === undefined
		? `[...document.querySelectorAll(".session-item")].find((row) => row.dataset.sessionId !== undefined)`
		: `[...document.querySelectorAll(".session-item")].find((row) => row.dataset.sessionId === ${JSON.stringify(id)})`;
	return `
		(() => {
			const row = ${pick};
			if (row === undefined) return undefined;
			const status = row.querySelector(".si-status");
			return {
				id: row.dataset.sessionId,
				state: status?.dataset.state ?? null,
				label: row.querySelector(".session-main")?.getAttribute("aria-label") ?? "",
			};
		})()
	`;
}

/**
 * 等待出现「运行中」的行并返回它的会话 id；这是本次用例的目标会话。
 */
async function waitWorkingRow() {
	const hit = await waitFor(`
		(() => {
			const row = [...document.querySelectorAll(".session-item")].find(
				(item) => item.querySelector('.si-status[data-state="working"]') !== null
			);
			return row === undefined ? undefined : JSON.stringify({ id: row.dataset.sessionId });
		})()
	`, 30_000);
	if (hit.id === undefined) {
		throw new Error(
			"没有看到「运行中」图标：回答可能已经结束（faux 模式请把 STELLA_FAUX_RATE 调到 5，真实模型请换更长的提示词）。",
		);
	}
	return hit.id;
}

/** 删除本次用例创建的会话（beforeIds 之外的全部）。 */
async function cleanup(beforeIds) {
	try {
		const result = evalJson(`
			(async () => {
				const headers = ${authHeadersExpr()};
				const response = await fetch("/api/conversations", { headers });
				if (!response.ok) return JSON.stringify({ ok: false, status: response.status });
				const body = await response.json();
				const before = new Set(${JSON.stringify(beforeIds)});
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

		// —— 1. 发一条慢回答，马上切到新会话 ——
		evalResult(`document.querySelector("#new-conversation")?.click(); "ok"`);
		await waitComposerReady();
		if (evalResult(fillComposerExpr(PROMPT)) !== "filled") throw new Error("没能写入输入框");
		ab(["press", "Enter"]);
		const sent = await waitFor(`
			(() => {
				const items = document.querySelectorAll(".session-item").length;
				const input = document.querySelector("#input");
				return items > 0 && input !== null ? JSON.stringify({ ok: true }) : undefined;
			})()
		`, 20_000);
		if (sent.ok !== true) throw new Error(`消息没有发出：${JSON.stringify(sent)}`);

		const id = await waitWorkingRow();
		console.log(`[e2e] 会话 ${id} 显示「运行中」`);
		ab(["screenshot", WORKING_SHOT]);
		evalResult(`document.querySelector("#new-conversation")?.click(); "ok"`);

		// —— 2. 运行结束 → 未读（无需刷新） ——
		const unread = await waitFor(
			`(() => { const row = ${rowStateExpr(id)}; return row?.state === "unread" ? row : undefined; })()`,
		);
		if (unread.state !== "unread" || !unread.label.includes("未读")) {
			throw new Error(`运行结束后没有变成未读：${JSON.stringify(unread)}`);
		}
		console.log("[e2e] 运行结束：显示「未读」");
		ab(["screenshot", UNREAD_SHOT]);

		// —— 3. 刷新 → 未读不丢 ——
		ab(["open", E2E_URL]);
		const restored = await waitFor(
			`(() => { const row = ${rowStateExpr(id)}; return row?.state === "unread" ? row : undefined; })()`,
			30_000,
		);
		if (restored.state !== "unread") throw new Error(`刷新后未读标记丢了：${JSON.stringify(restored)}`);
		console.log("[e2e] 刷新后仍未读");

		// —— 4. 打开会话 → 已读，标记清掉 ——
		evalResult(`
			(() => {
				const row = [...document.querySelectorAll(".session-item")].find(
					(item) => item.dataset.sessionId === ${JSON.stringify(id)}
				);
				row?.querySelector(".session-main")?.click();
				return row === undefined ? "no-row" : "clicked";
			})()
		`);
		const read = await waitFor(
			`(() => { const row = ${rowStateExpr(id)}; return row?.state === "read" ? row : undefined; })()`,
			20_000,
		);
		if (read.state !== "read") throw new Error(`打开会话后没有变成已读：${JSON.stringify(read)}`);
		// F 方案：已读留白，只保留 16px 槽位，不画任何图标（防止以后又把空心环加回来）。
		const readSlot = evalResult(`
			(() => {
				const row = [...document.querySelectorAll(".session-item")].find(
					(item) => item.dataset.sessionId === ${JSON.stringify(id)}
				);
				const status = row?.querySelector(".si-status");
				if (status === null || status === undefined) return "missing-slot";
				return status.childElementCount === 0 ? "blank" : status.innerHTML;
			})()
		`);
		if (readSlot !== "blank") throw new Error(`已读状态没有留白：${readSlot}`);
		const stored = JSON.parse(
			evalResult(`localStorage.getItem("stella-unread-sessions") ?? "[]"`),
		);
		if (stored.includes(Number(id))) throw new Error(`已读会话仍留在未读标记里：${JSON.stringify(stored)}`);
		console.log("[e2e] 打开会话：显示「已读」，未读标记已清除");
		ab(["screenshot", READ_SHOT]);
	} finally {
		await cleanup(beforeIds);
		if (browserOpened) {
			try {
				ab(["close"]);
			} catch {
				/* 浏览器可能已经关闭 */
			}
		}
	}
}

main().catch((error) => {
	console.error(`[e2e] 失败：${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
});
