#!/usr/bin/env node
/**
 * 浏览器 E2E：MCP 面板。
 *
 * 覆盖：
 * 1. 侧栏「MCP」入口打开面板，列出配置里的服务与状态（含 `mcp__<server>` 命名空间）；
 * 2. 点「停用」后状态变「已停用」，再点「启用」回到「已连接」——面板动作写回 mcp.json，
 *    热加载把工具摘掉又装回来；
 * 3. 面板底部给出配置文件与日志的绝对路径。
 *
 * 依赖：
 * - 一个以 faux 模式运行的本机 Stella（`STELLA_FAUX=1 npm run dev`，默认 http://127.0.0.1:5811/）；
 * - 能写它用的 `mcp.json`（本机路径，默认仓库根 `data/mcp.json`）；
 * - agent-browser 在 PATH 上。
 *
 * 环境变量：
 * - STELLA_E2E_URL         默认 http://127.0.0.1:5811/
 * - STELLA_E2E_TOKEN       登录密钥；缺省时从仓库根 .env 的 STELLA_TOKEN 读取
 * - STELLA_E2E_MCP_CONFIG  运行实例的 mcp.json 路径，默认仓库根 data/mcp.json
 * - STELLA_E2E_TIMEOUT_MS  默认 60000
 *
 * 用例开始前保存原 mcp.json，结束后原样恢复（文件不存在则删除）。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const E2E_URL = process.env.STELLA_E2E_URL ?? "http://127.0.0.1:5811/";
const TIMEOUT_MS = Number(process.env.STELLA_E2E_TIMEOUT_MS ?? 60_000);
const SESSION = `stella-e2e-${randomUUID().slice(0, 8)}`;
const ARTIFACT_DIR = resolve(process.cwd(), "shots/e2e-mcp");
const SCREENSHOT = `${ARTIFACT_DIR}/01-panel.png`;
const REPO_ROOT = resolve(import.meta.dirname, "../..");
const MCP_CONFIG = resolve(process.env.STELLA_E2E_MCP_CONFIG ?? resolve(REPO_ROOT, "data/mcp.json"));
const BACKUP = `${MCP_CONFIG}.e2e-backup`;
const FIXTURE = resolve(REPO_ROOT, "server/test/fixtures/mcp-server.mjs");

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

async function waitFor(stateExpr, timeoutMs = TIMEOUT_MS) {
	const deadline = Date.now() + timeoutMs;
	let last;
	while (Date.now() < deadline) {
		last = evalJson(stateExpr);
		if (last !== undefined && last !== null && last !== false) return last;
		await sleep(300);
	}
	return last ?? { ok: false, reason: "timeout" };
}

function writeMcpConfig() {
	if (existsSync(MCP_CONFIG)) renameSync(MCP_CONFIG, BACKUP);
	mkdirSync(resolve(MCP_CONFIG, ".."), { recursive: true });
	writeFileSync(
		MCP_CONFIG,
		JSON.stringify(
			{
				mcpServers: {
					"e2e-fixture": {
						command: process.execPath,
						args: [FIXTURE],
						description: "E2E fixture server.",
					},
				},
			},
			null,
			"\t",
		),
		"utf8",
	);
}

function restoreMcpConfig() {
	try {
		rmSync(MCP_CONFIG, { force: true });
		if (existsSync(BACKUP)) renameSync(BACKUP, MCP_CONFIG);
	} catch (error) {
		console.warn(`[e2e] 恢复 mcp.json 失败：${error instanceof Error ? error.message : String(error)}`);
	}
}

function panelState() {
	return `(() => {
		const dialog = document.querySelector(".modal-dialog");
		if (dialog === null) return undefined;
		const rows = [...dialog.querySelectorAll(".skill-row")].map((row) => row.innerText.replace(/\\s+/g, " ").trim());
		const footer = [...dialog.querySelectorAll(".skills-note")].map((node) => node.textContent ?? "").join(" | ");
		const error = dialog.querySelector(".skills-error")?.textContent ?? null;
		return { rows, footer, error };
	})()`;
}

function clickButton(label) {
	return `(() => {
		const dialog = document.querySelector(".modal-dialog");
		if (dialog === null) return { ok: false, reason: "no-dialog" };
		const button = [...dialog.querySelectorAll("button")].find((node) => node.textContent?.trim() === ${JSON.stringify(label)});
		if (button === undefined) return { ok: false, reason: "no-button", labels: [...dialog.querySelectorAll("button")].map((node) => node.textContent?.trim()) };
		button.click();
		return { ok: true };
	})()`;
}

async function main() {
	mkdirSync(ARTIFACT_DIR, { recursive: true });
	writeMcpConfig();
	let browserOpened = false;
	try {
		console.log(`[e2e] 打开 ${E2E_URL}（session ${SESSION}）`);
		ab(["open", E2E_URL]);
		browserOpened = true;

		const login = await waitFor(`
			(async () => {
				if (document.querySelector("#new-conversation")) return { state: "app" };
				const input = document.querySelector(".auth-input");
				if (input && ${JSON.stringify(TOKEN)}.length > 0) {
					const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
					setter.call(input, ${JSON.stringify(TOKEN)});
					input.dispatchEvent(new Event("input", { bubbles: true }));
					await new Promise((resolve) => setTimeout(resolve, 120));
					document.querySelector(".auth-submit")?.click();
					return undefined;
				}
				return undefined;
			})()
		`, 20_000);
		if (login?.state !== "app") throw new Error(`没有进入应用：${JSON.stringify(login)}`);

		// 打开 MCP 面板，等 fixture 连上。
		evalJson(`(() => { document.querySelector("#mcp-open")?.click(); return { ok: true }; })()`);
		const connected = await waitFor(`
			(() => {
				const state = ${panelState()};
				if (state === undefined) return undefined;
				if (state.error !== null) return { ok: false, reason: "panel-error", error: state.error };
				const row = state.rows.find((text) => text.includes("e2e-fixture"));
				if (row === undefined || !row.includes("已连接")) return undefined;
				if (!state.footer.includes("mcp.json") || !state.footer.includes("mcp.log")) return undefined;
				return { ok: true, row, footer: state.footer };
			})()
		`);
		if (connected?.ok !== true) throw new Error(`面板没显示已连接：${JSON.stringify(connected)}`);
		if (!connected.row.includes("mcp__e2e_fixture")) {
			throw new Error(`状态行没有命名空间：${connected.row}`);
		}
		ab(["screenshot", SCREENSHOT, "--full-page"]);
		console.log(`[e2e] 已连接：${connected.row}`);

		// 停用 → 已停用；启用 → 回到已连接。
		if (evalJson(clickButton("停用"))?.ok !== true) throw new Error("找不到「停用」按钮");
		const disabled = await waitFor(`
			(() => {
				const state = ${panelState()};
				if (state === undefined) return undefined;
				const row = state.rows.find((text) => text.includes("e2e-fixture"));
				return row !== undefined && row.includes("已停用") ? { ok: true, row } : undefined;
			})()
		`);
		if (disabled?.ok !== true) throw new Error(`停用后状态没变：${JSON.stringify(disabled)}`);
		console.log(`[e2e] 停用后：${disabled.row}`);

		if (evalJson(clickButton("启用"))?.ok !== true) throw new Error("找不到「启用」按钮");
		const enabled = await waitFor(`
			(() => {
				const state = ${panelState()};
				if (state === undefined) return undefined;
				const row = state.rows.find((text) => text.includes("e2e-fixture"));
				return row !== undefined && row.includes("已连接") ? { ok: true, row } : undefined;
			})()
		`);
		if (enabled?.ok !== true) throw new Error(`启用后没有恢复连接：${JSON.stringify(enabled)}`);
		console.log(`[e2e] 启用后：${enabled.row}`);

		// 面板给出的两个路径就是运行实例在用的文件。
		const normalizePath = (value) => value.replaceAll("\\", "/");
		if (!normalizePath(connected.footer).includes(normalizePath(MCP_CONFIG))) {
			throw new Error(`面板里的配置路径不是 ${MCP_CONFIG}：${connected.footer}`);
		}
		console.log("[e2e] MCP 面板通过");
	} finally {
		if (browserOpened) {
			try {
				ab(["close"]);
			} catch {
				/* 浏览器可能已经退出 */
			}
		}
		restoreMcpConfig();
	}
}

await main();
