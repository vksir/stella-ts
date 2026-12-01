#!/usr/bin/env node
/**
 * 浏览器 E2E：轮次末尾的分支（fork）。
 *
 * 覆盖：
 * 1. 每个已完成轮次的收尾操作行都有分支按钮，且紧跟在复制按钮之后；
 * 2. 点第一轮的分支按钮 → 切到新会话，只继承到第一轮为止（第二轮不在）；
 * 3. 新会话标题沿用父标题并递增序号（`标题(1)`）；
 * 4. 新会话可以独立继续，父会话不出现后来的消息。
 *
 * 依赖：
 * - 仓库根 `npm run dev`（默认 http://127.0.0.1:5811/）或任何可访问的 Stella；
 * - faux 模式即可跑（`STELLA_FAUX=1`，回答是固定文本，不需要真实模型）；
 * - agent-browser 在 PATH 上。
 *
 * 环境变量：
 * - STELLA_E2E_URL      默认 http://127.0.0.1:5811/
 * - STELLA_E2E_TOKEN    登录密钥；缺省时从仓库根 .env 的 STELLA_TOKEN 读取
 * - STELLA_E2E_TIMEOUT_MS 默认 60000
 *
 * 用例会新建一个会话；结束后通过 API 删除它和它分出的会话；截图写到 shots/e2e-fork/（已 gitignore）。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const E2E_URL = process.env.STELLA_E2E_URL ?? "http://127.0.0.1:5811/";
const TIMEOUT_MS = Number(process.env.STELLA_E2E_TIMEOUT_MS ?? 60_000);
const SESSION = `stella-e2e-fork-${randomUUID().slice(0, 8)}`;
const ARTIFACT_DIR = resolve(process.cwd(), "shots/e2e-fork");
const ACTIONS_SHOT = `${ARTIFACT_DIR}/01-round-actions.png`;
const FORKED_SHOT = `${ARTIFACT_DIR}/02-forked-session.png`;
const RUN = randomUUID().slice(0, 6);
const FIRST = `fork-e2e-第一轮-${RUN}`;
const SECOND = `fork-e2e-第二轮-${RUN}`;
const THIRD = `fork-e2e-分支后-${RUN}`;
const CHILD_TITLE = `${FIRST}(1)`;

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
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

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
async function waitFor(stateExpr, timeoutMs = TIMEOUT_MS, label = "条件") {
	const deadline = Date.now() + timeoutMs;
	let last;
	let transportFailures = 0;
	while (Date.now() < deadline) {
		try {
			last = evalJson(stateExpr);
			transportFailures = 0;
			if (last !== undefined && last !== null && last !== false && last.ok !== false) return last;
		} catch (error) {
			transportFailures++;
			if (transportFailures >= 3) throw error;
		}
		await sleep(300);
	}
	throw new Error(`等待${label}超时：${JSON.stringify(last)}`);
}

/** 当前会话的对话状态：最终回答、用户气泡、分支按钮与运行状态。 */
function conversationStateExpr() {
	return `(() => {
		const running = document.querySelector(".running") !== null;
		const forks = [...document.querySelectorAll('.msg-actions [aria-label="从这一轮分支出新会话"]')];
		const users = [...document.querySelectorAll(".msg.user .bubble")].map((el) => (el.textContent ?? "").trim());
		const errors = [...document.querySelectorAll(".turn-error, .error-card")].map((el) => (el.textContent ?? "").trim());
		return { running, forks: forks.length, users, errors };
	})()`;
}

function fillAndSend(text) {
	const filled = evalJson(`
		(async () => {
			const deadline = Date.now() + 20000;
			while (Date.now() < deadline) {
				const input = document.querySelector("#input");
				if (input !== null && input.disabled === false) {
					const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
					setter.call(input, ${JSON.stringify(text)});
					input.dispatchEvent(new Event("input", { bubbles: true }));
					return JSON.stringify({ ok: true });
				}
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			return JSON.stringify({ ok: false, reason: "composer-not-ready" });
		})()
	`);
	if (filled.ok !== true) throw new Error(`输入框没有就绪：${JSON.stringify(filled)}`);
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
			"应用就绪",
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

		// —— 第一轮：出现一个分支按钮，且紧跟在复制按钮后面 ——
		console.log("[e2e] 第一轮…");
		fillAndSend(FIRST);
		const firstRound = await waitFor(
			`(() => {
				const state = ${conversationStateExpr()};
				if (state.running || state.errors.length > 0) return undefined;
				if (state.forks < 1) return undefined;
				const actions = document.querySelector('.msg-actions [aria-label="从这一轮分支出新会话"]')?.closest(".msg-actions");
				const order = actions === null || actions === undefined
					? []
					: [...actions.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
				return { ok: true, forks: state.forks, order };
			})()`,
			TIMEOUT_MS,
			"第一轮完成",
		);
		if (firstRound.forks !== 1) throw new Error(`第一轮应只有一个分支按钮，实际 ${firstRound.forks}`);
		if (firstRound.order[0] !== "复制消息" || firstRound.order[1] !== "从这一轮分支出新会话") {
			throw new Error(`分支按钮应紧跟在复制按钮之后，实际顺序：${JSON.stringify(firstRound.order)}`);
		}
		console.log(`[e2e] 第一轮操作行顺序：${firstRound.order.join(" → ")}`);

		// —— 第二轮：两个分支按钮（每轮一个） ——
		console.log("[e2e] 第二轮…");
		fillAndSend(SECOND);
		const twoRounds = await waitFor(
			`(() => {
				const state = ${conversationStateExpr()};
				if (state.running || state.errors.length > 0) return undefined;
				return state.forks === 2 ? { ok: true, ...state } : undefined;
			})()`,
			TIMEOUT_MS,
			"第二轮完成",
		);
		console.log(`[e2e] 两轮各有一个分支按钮；用户气泡 ${twoRounds.users.length} 条`);
		ab(["screenshot", ACTIONS_SHOT]);

		// —— 点第一轮的分支按钮：切到新会话，只继承到第一轮 ——
		console.log("[e2e] 点第一轮的分支按钮…");
		evalResult(
			`document.querySelectorAll('.msg-actions [aria-label="从这一轮分支出新会话"]')[0]?.click(); "ok"`,
		);
		const forked = await waitFor(
			`(() => {
				const state = ${conversationStateExpr()};
				if (state.running || state.errors.length > 0) return undefined;
				const titles = [...document.querySelectorAll(".session-item .si-title")].map((el) => (el.textContent ?? "").trim());
				const active = document.querySelector(".session-item.active .si-title");
				return {
					ok: active !== null && active !== undefined && (active.textContent ?? "").trim() === ${JSON.stringify(CHILD_TITLE)} && state.forks === 1 && state.users.length === 1,
					activeTitle: active === null || active === undefined ? null : (active.textContent ?? "").trim(),
					titles,
					forks: state.forks,
					users: state.users,
				};
			})()`,
			TIMEOUT_MS,
			"分支会话打开",
		);
		if (forked.users.length !== 1 || forked.users[0] !== FIRST) {
			throw new Error(`新会话应只含第一轮消息，实际：${JSON.stringify(forked.users)}`);
		}
		if (forked.forks !== 1) throw new Error(`新会话应只有一个分支按钮，实际 ${forked.forks}`);
		console.log(`[e2e] 已切到分支会话「${forked.activeTitle}」，历史只到第一轮`);
		ab(["screenshot", FORKED_SHOT]);

		// —— 分支会话独立继续 ——
		console.log("[e2e] 在分支会话继续…");
		fillAndSend(THIRD);
		const continued = await waitFor(
			`(() => {
				const state = ${conversationStateExpr()};
				if (state.running || state.errors.length > 0) return undefined;
				return state.forks === 2 && state.users.length === 2 ? { ok: true, users: state.users } : undefined;
			})()`,
			TIMEOUT_MS,
			"分支会话第二轮完成",
		);
		if (!continued.users.includes(THIRD)) throw new Error(`分支会话没有发出第三条消息：${JSON.stringify(continued.users)}`);

		// —— 父会话未被分支会话的后续消息污染 ——
		const isolation = evalJson(`
			(async () => {
				const headers = ${authHeadersExpr()};
				const list = await (await fetch("/api/conversations", { headers })).json();
				const parent = list.conversations.find((item) => item.title === ${JSON.stringify(FIRST)});
				const child = list.conversations.find((item) => item.title === ${JSON.stringify(CHILD_TITLE)});
				if (parent === undefined || child === undefined) {
					return JSON.stringify({ ok: false, reason: "sessions-missing", titles: list.conversations.map((item) => item.title) });
				}
				const read = async (id) => {
					const response = await fetch("/api/conversations/" + id + "/entries?before=999999", { headers });
					if (!response.ok) return [];
					const body = await response.json();
					return body.entries;
				};
				const texts = (entries) => entries.flatMap((entry) =>
					(entry.model ?? []).map((message) =>
						typeof message.content === "string"
							? message.content
							: (message.content ?? []).map((block) => block.text ?? "").join("")));
				const parentEntries = await read(parent.id);
				const childEntries = await read(child.id);
				const parentTexts = texts(parentEntries);
				const childTexts = texts(childEntries);
				return JSON.stringify({
					ok: true,
					parentHasFirst: parentTexts.includes(${JSON.stringify(FIRST)}),
					parentHasThird: parentTexts.includes(${JSON.stringify(THIRD)}),
					childHasFirst: childTexts.includes(${JSON.stringify(FIRST)}),
					childHasSecond: childTexts.includes(${JSON.stringify(SECOND)}),
					childHasThird: childTexts.includes(${JSON.stringify(THIRD)}),
				});
			})()
		`);
		if (isolation.ok !== true) throw new Error(`读取会话条目失败：${JSON.stringify(isolation)}`);
		if (isolation.parentHasFirst !== true || isolation.parentHasThird !== false) {
			throw new Error(`父会话被污染或丢了第一轮：${JSON.stringify(isolation)}`);
		}
		if (isolation.childHasFirst !== true || isolation.childHasThird !== true || isolation.childHasSecond !== false) {
			throw new Error(`分支会话历史不对：${JSON.stringify(isolation)}`);
		}

		console.log(`[e2e] PASS · 截图 ${ACTIONS_SHOT} / ${FORKED_SHOT}`);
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
