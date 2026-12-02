#!/usr/bin/env node
/**
 * 浏览器 E2E：思考强度显示与切换 + 主界面 provider 名称。
 *
 * 覆盖：
 * 1. composer 的模型位显示 `provider/modelId · 思考强度`（provider 前缀必须在）；
 * 2. 点开是两级菜单：根页「模型 / 思考强度」，各自下钻；
 * 3. 思考强度面板列出七档，当前档有勾选；
 * 4. 选「高」后菜单收起、模型位立刻变成「· 高」，服务端 settings 也变成 high；
 * 5. 刷新页面后仍是「· 高」（设置来自服务端，不是前端临时状态）。
 *
 * 依赖：
 * - 仓库根 `npm run dev`（默认 http://127.0.0.1:5811/）或任何可访问的 Stella；
 * - faux 模式即可（`STELLA_FAUX=1`），不需要真实模型；
 * - agent-browser 在 PATH 上。
 *
 * 环境变量：
 * - STELLA_E2E_URL      默认 http://127.0.0.1:5811/
 * - STELLA_E2E_TOKEN    登录密钥；缺省时从仓库根 .env 的 STELLA_TOKEN 读取
 * - STELLA_E2E_TIMEOUT_MS 默认 30000
 *
 * 用例会新建一个会话，结束后通过 API 删除它；截图写到 shots/e2e-thinking-level/（已 gitignore）。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const E2E_URL = process.env.STELLA_E2E_URL ?? "http://127.0.0.1:5811/";
const TIMEOUT_MS = Number(process.env.STELLA_E2E_TIMEOUT_MS ?? 30_000);
const SESSION = `stella-e2e-${randomUUID().slice(0, 8)}`;
const ARTIFACT_DIR = resolve(process.cwd(), "shots/e2e-thinking-level");
const ROOT_SHOT = `${ARTIFACT_DIR}/01-model-menu-root.png`;
const LEVEL_SHOT = `${ARTIFACT_DIR}/02-thinking-levels.png`;
const AFTER_SHOT = `${ARTIFACT_DIR}/03-after-switch.png`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/** 模型位当前文字（含思考强度）。 */
function triggerTextExpr() {
	return `(() => {
		const el = document.querySelector("#model-select");
		if (el === null) return undefined;
		return JSON.stringify({ ok: true, text: (el.textContent ?? "").trim(), title: el.getAttribute("title") ?? "" });
	})()`;
}

/** 菜单根页：两行「模型 / 思考强度」与各自当前值。 */
function rootMenuExpr() {
	return `(() => {
		const menu = document.querySelector("#model-menu");
		if (menu === null) return undefined;
		const cells = [...menu.querySelectorAll(".model-cell")].map((cell) => ({
			label: (cell.querySelector(".model-cell-label")?.textContent ?? "").trim(),
			value: (cell.querySelector(".model-cell-value")?.textContent ?? "").trim(),
		}));
		return JSON.stringify({ ok: true, cells, note: (menu.querySelector(".model-menu-note")?.textContent ?? "").trim() });
	})()`;
}

/** 思考强度面板：七档文案与当前勾选。 */
function levelPaneExpr() {
	return `(() => {
		const menu = document.querySelector("#model-menu");
		if (menu === null) return undefined;
		const rows = [...menu.querySelectorAll(".model-items .model-item")].map((row) => ({
			text: (row.querySelector(".model-item-text")?.textContent ?? "").trim(),
			checked: row.querySelector('[role="menuitemradio"]')?.getAttribute("aria-checked") === "true",
		}));
		if (rows.length === 0) return undefined;
		return JSON.stringify({ ok: true, title: (menu.querySelector(".model-pane-title")?.textContent ?? "").trim(), rows });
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

async function openApp() {
	ab(["open", E2E_URL]);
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
}

async function main() {
	mkdirSync(ARTIFACT_DIR, { recursive: true });
	let beforeIds = [];
	let browserOpened = false;

	try {
		console.log(`[e2e] 打开 ${E2E_URL}（session ${SESSION}）`);
		await openApp();
		browserOpened = true;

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
		const ready = await waitFor(
			`(() => { const el = document.querySelector("#model-select"); return el !== null && el.disabled === false ? { ok: true } : undefined; })()`,
			20_000,
		);
		if (ready.ok !== true) throw new Error(`模型位没有就绪：${JSON.stringify(ready)}`);

		// —— 1. 主界面显示 provider/modelId · 思考强度 ——
		const initial = await waitFor(triggerTextExpr());
		if (initial.ok !== true) throw new Error(`读不到模型位：${JSON.stringify(initial)}`);
		const match = /^([^/\s]+\/[^\s·]+)\s*·\s*(关闭|极低|低|中|高|极高|最高)$/.exec(initial.text);
		if (match === null) {
			throw new Error(`模型位应显示「provider/modelId · 思考强度」，实际是「${initial.text}」`);
		}
		const modelLabel = match[1];
		const initialLevel = match[2];
		// 重复跑同一个服务端时，空白会话可能已经是「高」；换一个目标档，确保真的发生了切换。
		const targetLevel = initialLevel === "高" ? "低" : "高";
		const targetId = targetLevel === "高" ? "high" : "low";
		console.log(`[e2e] 模型位：${initial.text}（目标：${targetLevel}）`);

		// —— 2. 根页两行 ——
		evalResult(`document.querySelector("#model-select")?.click(); "ok"`);
		const root = await waitFor(rootMenuExpr());
		if (root.ok !== true) throw new Error(`模型菜单没有打开：${JSON.stringify(root)}`);
		if (root.cells.map((cell) => cell.label).join("/") !== "模型/思考强度") {
			throw new Error(`根页应为「模型 / 思考强度」，实际是 ${JSON.stringify(root.cells)}`);
		}
		if (root.cells[0].value !== modelLabel) {
			throw new Error(`根页模型值「${root.cells[0].value}」与模型位「${modelLabel}」不一致`);
		}
		if (root.note !== "") {
			throw new Error(`根页不应有说明文字（不向用户解释 provider / 降级），实际是「${root.note}」`);
		}
		ab(["screenshot", ROOT_SHOT]);

		// —— 2b. 模型页：按 provider 分组，当前模型有选中标记；返回按钮回到根页 ——
		evalResult(`(() => {
			document.querySelector("#model-menu .model-cell")?.click();
			return "ok";
		})()`);
		const modelPane = await waitFor(`(() => {
			const menu = document.querySelector("#model-menu");
			if (menu === null) return undefined;
			const groups = [...menu.querySelectorAll(".model-group-label")].map((el) => (el.textContent ?? "").trim());
			const current = [...menu.querySelectorAll(".model-item.is-current .model-item-text")].map((el) => (el.textContent ?? "").trim());
			if (groups.length === 0 || current.length === 0) return undefined;
			return JSON.stringify({ ok: true, groups, current, hasBack: menu.querySelector(".model-back") !== null });
		})()`);
		if (modelPane.ok !== true) throw new Error(`模型页没有列出分组与当前模型：${JSON.stringify(modelPane)}`);
		const providerId = modelLabel.split("/")[0];
		if (!modelPane.groups.some((label) => label.includes(providerId))) {
			throw new Error(`模型分组标题应带 provider（${providerId}）：${JSON.stringify(modelPane.groups)}`);
		}
		if (modelPane.hasBack !== true) throw new Error("模型页没有返回按钮");
		console.log(`[e2e] 模型页分组：${modelPane.groups.join(" / ")}；当前：${modelPane.current.join(" / ")}`);
		evalResult(`(() => { document.querySelector("#model-menu .model-back")?.click(); return "ok"; })()`);
		await waitFor(`document.querySelector("#model-menu .model-cell") ? { ok: true } : undefined`);

		// —— 3. 思考强度面板：七档 + 当前勾选 ——
		evalResult(`(() => {
			const cells = [...document.querySelectorAll("#model-menu .model-cell")];
			const target = cells.find((cell) => (cell.querySelector(".model-cell-label")?.textContent ?? "").trim() === "思考强度");
			target?.click();
			return "ok";
		})()`);
		const pane = await waitFor(levelPaneExpr());
		if (pane.ok !== true) throw new Error(`思考强度面板没有打开：${JSON.stringify(pane)}`);
		const labels = pane.rows.map((row) => row.text);
		if (labels.join("/") !== "关闭/极低/低/中/高/极高/最高") {
			throw new Error(`思考强度应为七档，实际是 ${JSON.stringify(labels)}`);
		}
		if (pane.rows.filter((row) => row.checked).length !== 1) {
			throw new Error(`应当只有一档勾选，实际 ${JSON.stringify(pane.rows)}`);
		}
		if (pane.title !== "思考强度") throw new Error(`面板标题应为「思考强度」，实际是「${pane.title}」`);
		ab(["screenshot", LEVEL_SHOT]);

		// —— 4. 切到目标档：菜单收起，模型位立刻更新 ——
		evalResult(`(() => {
			const row = [...document.querySelectorAll("#model-menu .model-item")].find(
				(item) => (item.querySelector(".model-item-text")?.textContent ?? "").trim() === ${JSON.stringify(targetLevel)},
			);
			row?.querySelector("button")?.click();
			return "ok";
		})()`);
		const switched = await waitFor(`(() => {
			if (document.querySelector("#model-menu") !== null) return undefined;
			const el = document.querySelector("#model-select");
			if (el === null) return undefined;
			const text = (el.textContent ?? "").trim();
			return text.endsWith("·" + ${JSON.stringify(targetLevel)}) ? JSON.stringify({ ok: true, text }) : undefined;
		})()`);
		if (switched.ok !== true) throw new Error(`切到「${targetLevel}」后模型位没有更新：${JSON.stringify(switched)}`);
		console.log(`[e2e] 切换后：${switched.text}`);

		const settings = evalJson(`
			(async () => {
				const headers = ${authHeadersExpr()};
				const raw = localStorage.getItem("stella-last-conversation");
				if (raw === null) return JSON.stringify({ ok: false, reason: "no-conversation" });
				const id = Number(raw);
				if (!Number.isInteger(id) || id < 1) return JSON.stringify({ ok: false, reason: "bad-id", raw });
				const response = await fetch("/api/conversations/" + id + "/settings", { headers });
				if (!response.ok) return JSON.stringify({ ok: false, status: response.status });
				const body = await response.json();
				return JSON.stringify({ ok: true, id, thinkingLevel: body.thinkingLevel });
			})()
		`);
		if (settings.ok !== true) throw new Error(`读不到会话设置：${JSON.stringify(settings)}`);
		if (settings.thinkingLevel !== targetId) {
			throw new Error(`服务端 settings 应为 ${targetId}，实际是 ${JSON.stringify(settings)}`);
		}

		// —— 5. 刷新后仍是「· 高」（服务端持久化，不是前端临时值） ——
		await openApp();
		const composer = await waitFor(
			`(() => { const el = document.querySelector("#model-select"); return el !== null && el.disabled === false ? { ok: true } : undefined; })()`,
			20_000,
		);
		if (composer.ok !== true) throw new Error(`刷新后模型位没有就绪：${JSON.stringify(composer)}`);
		const afterReload = await waitFor(triggerTextExpr());
		if (afterReload.ok !== true || !afterReload.text.endsWith("·" + targetLevel)) {
			throw new Error(`刷新后应保留「· ${targetLevel}」，实际是 ${JSON.stringify(afterReload)}`);
		}
		console.log(`[e2e] 刷新后：${afterReload.text}`);
		ab(["screenshot", AFTER_SHOT]);

		console.log(`[e2e] PASS · 截图 ${ROOT_SHOT} / ${LEVEL_SHOT} / ${AFTER_SHOT}`);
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
