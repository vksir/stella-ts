#!/usr/bin/env node
/**
 * 浏览器 E2E：「上下文」页（取代原来的「轨迹」页）。
 *
 * 覆盖：
 * 1. 会话头部只剩「对话 / 上下文」两个 Tab，轨迹 Tab 不存在；
 * 2. 上下文页显示系统提示词（含人设与技能目录；没有 <codemode> 段，code mode 提示在工具描述里）与工具列表；
 * 3. 展开一个工具后能看到参数 JSON Schema；
 * 4. 首轮回答后数据才出现（新建会话 → 发一条消息 → 再打开该 Tab）。
 *
 * 依赖：
 * - 仓库根 `npm run dev`（默认 http://127.0.0.1:5811/）或任何可访问的 Stella；
 * - 具备可用模型的真实会话（faux 模式也能通过：系统提示词与工具同样会落库）；
 * - agent-browser 在 PATH 上。
 *
 * 环境变量：
 * - STELLA_E2E_URL      默认 http://127.0.0.1:5811/
 * - STELLA_E2E_TOKEN    登录密钥；缺省时从仓库根 .env 的 STELLA_TOKEN 读取
 * - STELLA_E2E_PROMPT   触发首轮回答的提示词
 * - STELLA_E2E_TIMEOUT_MS 默认 120000
 *
 * 用例会新建一个真实会话，结束后通过 API 删除它；截图写到 shots/e2e-context/（已 gitignore）。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const E2E_URL = process.env.STELLA_E2E_URL ?? "http://127.0.0.1:5811/";
const PROMPT = process.env.STELLA_E2E_PROMPT ?? "用一句话说明什么是潮汐。";
const TIMEOUT_MS = Number(process.env.STELLA_E2E_TIMEOUT_MS ?? 120_000);
const SESSION = `stella-e2e-${randomUUID().slice(0, 8)}`;
const ARTIFACT_DIR = resolve(process.cwd(), "shots/e2e-context");
const CONTEXT_SHOT = `${ARTIFACT_DIR}/01-context.png`;
const TOOL_SHOT = `${ARTIFACT_DIR}/02-tool-open.png`;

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

/** Tab 文案与上下文页的静态契约。 */
function tabStateExpr() {
	return `(() => {
		const tabs = [...document.querySelectorAll("#chat-header .header-tab")].map((el) => el.textContent.trim());
		return tabs.length === 2 ? { ok: true, tabs } : undefined;
	})()`;
}

function contextReadyExpr() {
	return `(() => {
		const root = document.querySelector("#context");
		if (root === null) return undefined;
		const prompt = (root.querySelector(".ctx-prompt")?.textContent ?? "").trim();
		const toolRows = [...root.querySelectorAll(".ctx-tool")].map((el) => ({
			name: el.querySelector(".ctx-tool-name")?.textContent?.trim() ?? "",
			desc: el.querySelector(".ctx-tool-desc")?.textContent ?? "",
		}));
		const tools = toolRows.map((row) => row.name);
		if (prompt.length === 0 || tools.length === 0) return undefined;
		const bash = toolRows.find((row) => row.name === "bash")?.desc ?? "";
		const codemode = toolRows.find((row) => row.name === "codemode")?.desc ?? "";
		return {
			ok: true,
			checks: {
				persona: prompt.includes("You are Stella"),
				noCodemodeSection: !prompt.includes("<codemode>"),
				codemodeHint: bash.includes("Codemode: \`tools.bash(args)\` resolves to"),
				codemodeNoSectionRef: !codemode.includes("\`codemode\` section"),
				skills: prompt.includes("<available_skills>"),
				hasBash: tools.includes("bash"),
			},
			tools,
			promptLength: prompt.length,
		};
	})()`;
}

function cleanupConversations(before) {
	// 防呆：快照为空时绝不删任何东西（曾因变量遮蔽把整个会话列表当成测试新建的清理掉）。
	if (before.ids.length === 0) {
		console.warn("[e2e] 跳过清理：没有拿到测试前的会话快照");
		return;
	}
	try {
		const result = evalJson(`
			(async () => {
				const headers = ${authHeadersExpr()};
				const beforeIds = new Set(${JSON.stringify(before.ids)});
				const beforeBlanks = new Set(${JSON.stringify(before.blanks)});
				const response = await fetch("/api/conversations", { headers });
				if (!response.ok) return JSON.stringify({ ok: false, status: response.status });
				const body = await response.json();
				// 新建会话会复用空白会话：它本来就在列表里（blank: true），发完消息才“出现”。
				const ids = body.conversations
					.filter((item) => !beforeIds.has(item.id) || (beforeBlanks.has(item.id) && item.blank !== true))
					.map((item) => item.id);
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
	let before = { ids: [], blanks: [] };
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

		const listBefore = evalJson(`
			(async () => {
				const headers = ${authHeadersExpr()};
				const response = await fetch("/api/conversations", { headers });
				if (!response.ok) return JSON.stringify({ ok: false, status: response.status });
				const body = await response.json();
				return JSON.stringify({
					ok: true,
					ids: body.conversations.map((item) => item.id),
					blanks: body.conversations.filter((item) => item.blank === true).map((item) => item.id),
				});
			})()
		`);
		if (listBefore.ok !== true) throw new Error(`读取会话列表失败：${JSON.stringify(listBefore)}`);
		before = { ids: listBefore.ids, blanks: listBefore.blanks };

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

		console.log("[e2e] 等待首轮回答落定…");
		const answered = await waitFor(
			`(() => {
				const running = document.querySelector(".running");
				const assistant = document.querySelector(".msg.agent .msg-body");
				return running === null && assistant !== null ? { ok: true } : undefined;
			})()`,
		);
		if (answered.ok !== true) throw new Error(`首轮回答没有完成：${JSON.stringify(answered)}`);

		const tabs = await waitFor(tabStateExpr(), 10_000);
		if (tabs.ok !== true) throw new Error(`会话头部 Tab 不是两项：${JSON.stringify(tabs)}`);
		if (tabs.tabs.join("/") !== "对话/上下文") {
			throw new Error(`Tab 文案应为「对话 / 上下文」，实际：${tabs.tabs.join(" / ")}`);
		}

		evalResult(`[...document.querySelectorAll("#chat-header .header-tab")].find((el) => el.textContent.trim() === "上下文")?.click(); "ok"`);
		const context = await waitFor(contextReadyExpr(), 30_000);
		if (context.ok !== true) throw new Error(`上下文页没有就绪：${JSON.stringify(context)}`);
		if (context.checks.persona !== true) throw new Error("系统提示词缺少人设文本");
		if (context.checks.noCodemodeSection !== true) throw new Error("系统提示词不应再有 <codemode> 段");
		if (context.checks.codemodeHint !== true) throw new Error("bash 的工具描述缺少 code mode 调用提示");
		if (context.checks.codemodeNoSectionRef !== true) throw new Error("codemode 工具描述仍在引用不存在的 codemode 段");
		if (context.checks.skills !== true) throw new Error("系统提示词缺少技能目录段");
		if (context.checks.hasBash !== true) throw new Error("工具列表缺少 bash");
		console.log(
			`[e2e] 上下文页就绪：${context.promptLength} 字符；工具 ${context.tools.join(", ")}`,
		);
		ab(["screenshot", CONTEXT_SHOT]);

		const opened = evalJson(`
			(() => {
				const tool = document.querySelector(".ctx-tool");
				if (tool === null) return JSON.stringify({ ok: false });
				tool.querySelector("summary")?.scrollIntoView({ block: "center" });
				tool.querySelector("summary")?.click();
				const params = (tool.querySelector(".ctx-tool-params")?.textContent ?? "").trim();
				return JSON.stringify({
					ok: tool.open === true && params.includes('"type"') && params.includes('"properties"'),
					name: tool.querySelector(".ctx-tool-name")?.textContent ?? "",
					params: params.slice(0, 160),
				});
			})()
		`);
		if (opened.ok !== true) throw new Error(`展开工具后没有参数 Schema：${JSON.stringify(opened)}`);
		console.log(`[e2e] 展开 ${opened.name}：${opened.params.split("\n").slice(0, 3).join(" ")}`);
		evalResult(`document.querySelector(".ctx-tool[open]")?.scrollIntoView({ block: "center" }); "ok"`);
		ab(["screenshot", TOOL_SHOT]);

		console.log("[e2e] 通过：Tab 文案、系统提示词、工具列表与参数 Schema 均符合预期");
	} finally {
		if (browserOpened) {
			cleanupConversations(before);
			ab(["close"]);
		}
	}
}

main().catch((error) => {
	console.error(`[e2e] 失败：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
	process.exitCode = 1;
});
