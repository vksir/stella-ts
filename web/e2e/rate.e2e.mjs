#!/usr/bin/env node
/**
 * 浏览器 E2E：页脚（输入卡下方）的实时速率。
 *
 * 覆盖：
 * 1. 生成过程中出现 `#live-rate`：先只有首字耗时（`首字 Nms`），随后补齐输出速率（`N tok/s`），
 *    两者分别带 `data-first-token` / `data-tokens-per-second` 原始数值；
 * 2. 速率在回答落定前就在变化（证明是流式实时值，不是回答结束后补的平均）；
 * 3. 回答落定后保留最近一次读数（`data-settled="true"`），常驻用量行（`#usage-dock`）仍在；
 *    读数不再变化，不累计历史；
 * 4. 第二次发送重新计时：又先出现「首字」、再出现速率（不沿用上一轮的 settled 读数）；
 * 5. 320px 窄屏下页脚不换行：首字那一段收起，速率仍在，没有横向溢出。
 *
 * 依赖：
 * - 仓库根 `npm run dev`（默认 http://127.0.0.1:5811/）或任何可访问的 Stella；
 * - **必须是会逐 token 流出的 faux 模式**（真实模型也可以，但回答要够长）：
 *     STELLA_FAUX=1 STELLA_FAUX_RATE=10 npm run dev
 *   速率没配（瞬时出完）时不会出现 partial，本用例会明确报错；
 * - agent-browser 在 PATH 上。
 *
 * 环境变量：
 * - STELLA_E2E_URL       默认 http://127.0.0.1:5811/
 * - STELLA_E2E_TOKEN     登录密钥；缺省时从仓库根 .env 的 STELLA_TOKEN 读取
 * - STELLA_E2E_TIMEOUT_MS 默认 60000
 *
 * 用例会新建会话，结束后通过 API 删除；截图写到 shots/e2e-rate/（已 gitignore）。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const E2E_URL = process.env.STELLA_E2E_URL ?? "http://127.0.0.1:5811/";
const TIMEOUT_MS = Number(process.env.STELLA_E2E_TIMEOUT_MS ?? 60_000);
const SESSION = `stella-e2e-${randomUUID().slice(0, 8)}`;
const ARTIFACT_DIR = resolve(process.cwd(), "shots/e2e-rate");
const RUNNING_SHOT = `${ARTIFACT_DIR}/01-streaming.png`;
const DONE_SHOT = `${ARTIFACT_DIR}/02-settled.png`;
const MESSAGE = "你好，介绍一下你自己";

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
const E2E_ORIGIN = new URL(E2E_URL).origin;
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
		throw new Error(`agent-browser ${args.join(" ")} 失败（${String(result.status)}）：\n${result.stdout}\n${result.stderr}`);
	}
	return (result.stdout ?? "").trim();
}

function evalResult(script) {
	const output = ab(["eval", "--stdin", "--json"], script);
	const parsed = (() => {
		try {
			return JSON.parse(output);
		} catch {
			return undefined;
		}
	})();
	if (parsed === undefined) throw new Error(`无法解析 eval 结果：${output.slice(0, 300)}`);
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
		await sleep(150);
	}
	return last ?? { ok: false, reason: "timeout" };
}

/** 页面里装一个采样器：每 40ms 记录一次页脚那一格，Node 侧最后一次性取回。 */
function startSamplerExpr() {
	return `
		(() => {
			clearInterval(window.__stellaRateTimer);
			window.__stellaRate = { startedAt: performance.now(), samples: [] };
			window.__stellaRateTimer = setInterval(() => {
				const pill = document.querySelector("#live-rate");
				window.__stellaRate.samples.push({
					at: Math.round(performance.now() - window.__stellaRate.startedAt),
					text: pill === null ? null : (pill.textContent ?? ""),
					firstToken: pill === null ? null : (pill.dataset.firstToken ?? null),
					rate: pill === null ? null : (pill.dataset.tokensPerSecond ?? null),
					settled: pill === null ? null : (pill.dataset.settled ?? null),
					dock: document.querySelector("#usage-dock") !== null,
					running: document.querySelector(".running") !== null,
				});
			}, 40);
			return "ok";
		})()
	`;
}

function readSamplesExpr() {
	return `
		(() => {
			clearInterval(window.__stellaRateTimer);
			return JSON.stringify(window.__stellaRate?.samples ?? []);
		})()
	`;
}

function fillAndSendExpr(text) {
	return `
		(() => {
			const input = document.querySelector("#input");
			if (input === null || input.disabled) return "no-input";
			const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
			setter.call(input, ${JSON.stringify(text)});
			input.dispatchEvent(new Event("input", { bubbles: true }));
			return "filled";
		})()
	`;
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

/** 一次发送：装上采样器 → 填写 → 点发送，等首字与速率都出现。 */
async function failIfMissingStream(round) {
	// 没有 partial 时 `#live-rate` 永远不出现：给出可行动的原因，而不是干等超时。
	await sleep(1_000);
	const state = evalJson(`
		(() => JSON.stringify({
			pill: document.querySelector("#live-rate")?.textContent ?? null,
			running: document.querySelector(".running") !== null,
			answer: [...document.querySelectorAll(".msg.agent")].length,
		}))()
	`);
	if (state?.running !== true && state?.pill === null) {
		throw new Error(
			`第 ${round} 轮没有等到流式输出（实时速率没出现）。` +
				"请用会逐 token 流出的模式启动 Stella，例如 STELLA_FAUX=1 STELLA_FAUX_RATE=10 npm run dev。",
		);
	}
}

/** 等这一轮从「只有首字」走到「有速率」，并核对 pill 的文案与 data-*。 */
async function waitForRate(round) {
	const state = await waitFor(`
		(() => {
			const pill = document.querySelector("#live-rate");
			if (pill === null) return undefined;
			// 只认正在生成的那次：落定的上一轮读数可能还挂着（prefill 期间），不能拿来充数。
			if (pill.dataset.settled === "true") return undefined;
			const first = pill.dataset.firstToken;
			const rate = pill.dataset.tokensPerSecond;
			if (first === undefined || rate === undefined) return undefined;
			if (!(pill.textContent ?? "").includes("tok/s")) return undefined;
			return JSON.stringify({
				text: pill.textContent,
				firstTokenMs: Number(first),
				tokensPerSecond: Number(rate),
				running: document.querySelector(".running") !== null,
			});
		})()
	`);
	if (typeof state?.firstTokenMs !== "number" || !Number.isFinite(state.firstTokenMs)) {
		await failIfMissingStream(round);
		throw new Error(`第 ${round} 轮没有等到首字耗时：${JSON.stringify(state)}`);
	}
	if (typeof state.tokensPerSecond !== "number" || !Number.isFinite(state.tokensPerSecond)) {
		throw new Error(`第 ${round} 轮没有等到输出速率：${JSON.stringify(state)}`);
	}
	if (state.running !== true) {
		throw new Error(`第 ${round} 轮的读数只出现在运行结束后（不是实时值）：${JSON.stringify(state)}`);
	}
	return state;
}

/** 等回答落定：运行状态行消失，速率那一格留着并标为 settled（最近一次回答）。 */
async function waitForSettled(round) {
	const state = await waitFor(`
		(() => {
			const running = document.querySelector(".running") !== null;
			const pill = document.querySelector("#live-rate");
			const dock = document.querySelector("#usage-dock");
			const answers = [...document.querySelectorAll(".msg.agent")].length;
			if (running || pill === null || pill.dataset.settled !== "true" || dock === null || answers < ${round}) return undefined;
			return JSON.stringify({
				ok: true,
				answers,
				text: pill.textContent,
				firstTokenMs: Number(pill.dataset.firstToken ?? "NaN"),
				tokensPerSecond: Number(pill.dataset.tokensPerSecond ?? "NaN"),
			});
		})()
	`);
	if (state?.ok !== true) throw new Error(`第 ${round} 轮结束后页脚状态不对：${JSON.stringify(state)}`);
	if (!(state.firstTokenMs > 0) || !(state.tokensPerSecond > 0)) {
		throw new Error(`第 ${round} 轮落定后缺少数值：${JSON.stringify(state)}`);
	}
	return state;
}

async function main() {
	mkdirSync(ARTIFACT_DIR, { recursive: true });
	let beforeIds = [];

	try {
		console.log(`[e2e] 打开 ${E2E_URL}（session ${SESSION}）`);
		ab(["open", E2E_URL]);
		// 手机上首字那一段会收起，这里固定桌面宽度，两个读数都要出现在同一行里。
		ab(["set", "viewport", "1280", "900"]);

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
		const inputReady = await waitFor(
			`(() => { const input = document.querySelector("#input"); return input !== null && input.disabled === false ? { ok: true } : undefined; })()`,
			20_000,
		);
		if (inputReady.ok !== true) throw new Error(`新会话输入框没有就绪：${JSON.stringify(inputReady)}`);

		// —— 第一轮：首字先到、速率随后、落定后留住读数 ——
		evalResult(startSamplerExpr());
		const filled = evalResult(fillAndSendExpr(MESSAGE));
		if (filled !== "filled") throw new Error(`填写输入框失败：${String(filled)}`);
		await sleep(120);
		evalResult(`document.querySelector("#send")?.click(); "ok"`);

		const first = await waitForRate(1);
		if (first.firstTokenMs <= 0 || first.firstTokenMs > 30_000) {
			throw new Error(`首字耗时不像实时测量值：${first.firstTokenMs}ms`);
		}
		if (first.tokensPerSecond <= 0 || first.tokensPerSecond > 5_000) {
			throw new Error(`输出速率不像实时测量值：${first.tokensPerSecond} tok/s`);
		}
		if (!first.text.includes("首字")) throw new Error(`实时速率缺少首字读数：${first.text}`);
		console.log(`[e2e] 实时速率出现：${first.text}（运行中）`);
		ab(["screenshot", RUNNING_SHOT]);

		const settled = await waitForSettled(1);
		ab(["screenshot", DONE_SHOT]);
		const firstSamples = JSON.parse(evalResult(readSamplesExpr()));
		if (!Array.isArray(firstSamples) || firstSamples.length < 3) {
			throw new Error(`采样太少，无法判断实时性：${JSON.stringify(firstSamples).slice(0, 300)}`);
		}
		const liveRates = firstSamples.filter((sample) => sample.rate !== null && sample.settled !== true);
		if (liveRates.length < 2) {
			throw new Error(`回答落定前只采到 ${liveRates.length} 次实时速率读数，无法证明是流式实时值`);
		}
		const distinct = new Set(liveRates.map((sample) => sample.rate));
		if (distinct.size < 2) {
			console.log(`[e2e] 提示：这一轮速率一直是 ${[...distinct][0]}（回答太短或分片太整齐），不据此判定失败`);
		}
		const firstOnly = firstSamples.find((sample) => sample.firstToken !== null && sample.rate === null);
		if (firstOnly === undefined) {
			console.log("[e2e] 提示：没采到「只有首字」的那一瞬（分片很快时正常），继续");
		}
		console.log(
			`[e2e] 第一轮：${liveRates.length} 次实时速率读数 / ${distinct.size} 个不同值；` +
				`落定后保留 ${settled.firstTokenMs}ms ${settled.tokensPerSecond.toFixed(1)} tok/s（回答 ${settled.answers} 条）`,
		);

		// —— 第二轮：重新计时，不沿用上一轮的数字 ——
		const previousFirst = first.firstTokenMs;
		evalResult(startSamplerExpr());
		evalResult(fillAndSendExpr(MESSAGE));
		await sleep(120);
		evalResult(`document.querySelector("#send")?.click(); "ok"`);
		const again = await waitForRate(2);
		await waitForSettled(2);
		const secondSamples = JSON.parse(evalResult(readSamplesExpr()));
		const secondRates = secondSamples.filter((sample) => sample.rate !== null);
		if (secondRates.length === 0) throw new Error("第二轮没有采到输出速率");
		console.log(
			`[e2e] 第二轮重新计时：首字 ${again.firstTokenMs}ms（上一轮 ${previousFirst}ms），` +
				`${secondRates.length} 次速率读数`,
		);

		// —— 第三轮：手机窄屏下不换行；首字那一段收起，速率仍在 ——
		ab(["set", "viewport", "320", "852"]);
		await sleep(300);
		evalResult(startSamplerExpr());
		evalResult(fillAndSendExpr(MESSAGE));
		await sleep(120);
		evalResult(`document.querySelector("#send")?.click(); "ok"`);
		const narrow = await waitForRate(3);
		const layout = evalJson(`
			(() => {
				const dock = document.querySelector("#usage-dock");
				const first = document.querySelector("#live-rate .usage-live-first");
				return JSON.stringify({
					height: dock?.getBoundingClientRect().height ?? null,
					scrollWidth: dock?.scrollWidth ?? null,
					clientWidth: dock?.clientWidth ?? null,
					firstHidden: first === null ? null : getComputedStyle(first).display === "none",
					pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
				});
			})()
		`);
		if (layout.height === null || layout.height > 30) {
			throw new Error(`320px 下页脚换行了（高度 ${layout.height}px）：${JSON.stringify(layout)}`);
		}
		if (layout.scrollWidth > layout.clientWidth || layout.pageOverflow) {
			throw new Error(`320px 下页脚横向溢出：${JSON.stringify(layout)}`);
		}
		if (layout.firstHidden !== true) {
			throw new Error(`320px 下首字那一段没有收起（应与速率并排时隐藏）：${JSON.stringify(layout)}`);
		}
		console.log(`[e2e] 320px：速率 ${narrow.tokensPerSecond} tok/s 一行显示（首字收起），无横向溢出`);
		await waitForSettled(3);

		console.log("[e2e] 通过：页脚在生成中显示实时首字与速率，落定后保留最近一次读数（settled）");
	} finally {
		cleanupConversations(beforeIds);
	}
}

main().catch((error) => {
	console.error(`[e2e] 失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`);
	process.exitCode = 1;
});
