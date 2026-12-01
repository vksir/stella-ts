#!/usr/bin/env node
/**
 * 浏览器 E2E：手机（触屏软键盘）上 Enter 只换行、桌面仍 Enter 发送，
 * 以及手机 composer 右侧「模型 / 停止 / 发送」三个按钮互不重叠。
 *
 * 覆盖：
 * 1. 桌面（鼠标）：Shift+Enter 换行、Enter 发送（输入框清空），`enterkeyhint` 是 `send`；
 * 2. 切到手机（`set device "iPhone 16"`）后 `(pointer: coarse)` 成立、`enterkeyhint` 变成 `enter`；
 * 3. 手机上输入后按 Enter → 输入框里多出一个换行符，消息没有发出（没有用户气泡、没有开始运行）；
 * 4. 手机上点发送按钮 → 消息才发出，两行内容都保存；
 * 5. 手机上开着指令菜单按 Enter → 仍然只换行，不补全也不发送；
 * 6. 手机最窄几档下，模型名再长也只在自己的格子里省略，不与停止/发送按钮重叠；
 * 7. 手机上模型下拉整体落在屏幕里（修复前 360/320px 会从左边溢出）；
 * 8. 桌面上模型下拉位置不变（手机那套夹取不生效）。
 *
 * 依赖：
 * - 仓库根 `npm run dev`（默认 http://127.0.0.1:5811/）或任何可访问的 Stella；
 * - faux 模式即可（不需要真实模型）；
 * - agent-browser 在 PATH 上。
 *
 * 环境变量：
 * - STELLA_E2E_URL      默认 http://127.0.0.1:5811/
 * - STELLA_E2E_TOKEN    登录密钥；缺省时从仓库根 .env 的 STELLA_TOKEN 读取
 * - STELLA_E2E_TIMEOUT_MS 默认 60000
 *
 * 用例会新建会话，结束后通过 API 删除；截图写到 shots/e2e-mobile/（已 gitignore）。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const E2E_URL = process.env.STELLA_E2E_URL ?? "http://127.0.0.1:5811/";
const TIMEOUT_MS = Number(process.env.STELLA_E2E_TIMEOUT_MS ?? 60_000);
const SESSION = `stella-e2e-${randomUUID().slice(0, 8)}`;
const ARTIFACT_DIR = resolve(process.cwd(), "shots/e2e-mobile");
const PHONE_SHOT = `${ARTIFACT_DIR}/01-phone-newline.png`;
const CONTROLS_SHOT = `${ARTIFACT_DIR}/02-phone-controls.png`;
const MENU_SHOT = `${ARTIFACT_DIR}/03-phone-model-menu.png`;
/** 部署里真实用到的长模型名：手机会把它省略，这里拿来做布局压力测试。 */
const LONG_MODEL_NAME = "opencode-go/deepseek-v4.1-flash";

const DESKTOP_TEXT = "桌面回车发送";
const PHONE_LINE = "手机第一行";
const PHONE_LINE2 = "手机第二行";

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

/**
 * 开触摸模拟：agent-browser 的 `set device` 只改视口与 UA，不打开触摸，
 * `(pointer: coarse)` 仍是 false。DevTools 的手机模式额外发
 * `Emulation.setTouchEmulationEnabled`，这里用同一招把媒体查询拨过去。
 *
 * 返回的连接要一直开着直到用例结束（会话一断，模拟可能被撤掉）。
 */
async function enableTouchEmulation() {
	const cdpUrl = ab(["get", "cdp-url"])
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.startsWith("ws://"))
		.pop();
	if (cdpUrl === undefined) throw new Error("拿不到浏览器的 CDP 地址（get cdp-url）");

	const socket = new WebSocket(cdpUrl);
	const pending = new Map();
	let seq = 0;
	socket.addEventListener("message", (event) => {
		const message = JSON.parse(event.data);
		const slot = pending.get(message.id);
		if (slot === undefined) return;
		pending.delete(message.id);
		if (message.error !== undefined) slot.reject(new Error(message.error.message));
		else slot.resolve(message.result);
	});
	await new Promise((resolve, reject) => {
		socket.addEventListener("open", resolve, { once: true });
		socket.addEventListener("error", () => reject(new Error("连不上浏览器的 CDP")), { once: true });
	});
	const send = (method, params = {}, sessionId) => {
		const id = ++seq;
		socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
		return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
	};

	try {
		const { targetInfos } = await send("Target.getTargets");
		const page = targetInfos.filter((info) => info.type === "page" && info.url.startsWith(E2E_ORIGIN)).pop();
		if (page === undefined) throw new Error(`没有找到 ${E2E_ORIGIN} 的页面 target`);
		const { sessionId } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
		await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
	} catch (error) {
		socket.close();
		throw error;
	}
	return socket;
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
		await sleep(300);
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

/** 当前输入框状态：内容、enterkeyhint、触屏判定、用户消息条数与原文。 */
function composerStateExpr() {
	return `
		(() => {
			const input = document.querySelector("#input");
			if (input === null) return undefined;
			const bubbles = [...document.querySelectorAll(".msg.user .bubble")].map((el) => el.textContent ?? "");
			return {
				value: input.value,
				enterKeyHint: input.getAttribute("enterkeyhint"),
				coarse: window.matchMedia("(pointer: coarse)").matches,
				userMessages: bubbles.length,
				texts: bubbles,
				running: document.querySelector(".running") !== null,
			};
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

async function newConversation() {
	evalResult(`document.querySelector("#new-conversation")?.click(); "ok"`);
	const ready = await waitFor(
		`(() => { const input = document.querySelector("#input"); return input !== null && input.disabled === false ? { ok: true } : undefined; })()`,
		20_000,
	);
	if (ready.ok !== true) throw new Error(`新会话输入框没有就绪：${JSON.stringify(ready)}`);
}

async function main() {
	mkdirSync(ARTIFACT_DIR, { recursive: true });
	let beforeIds = [];
	let browserOpened = false;
	let touchSocket;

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

		// —— 1. 桌面：Shift+Enter 换行、Enter 发送 ——
		await newConversation();
		evalResult(fillComposerExpr(DESKTOP_TEXT));
		ab(["press", "Shift+Enter"]);
		const deskShift = await waitFor(`
			(() => {
				const state = ${composerStateExpr()};
				if (state === undefined) return undefined;
				if (state.value !== ${JSON.stringify(DESKTOP_TEXT + "\n")}) return undefined;
				return state;
			})()
		`);
		if (deskShift.value !== `${DESKTOP_TEXT}\n` || deskShift.userMessages !== 0) {
			throw new Error(`桌面 Shift+Enter 没有换行：${JSON.stringify(deskShift)}`);
		}
		console.log("[e2e] 桌面：Shift+Enter 换行，没有发送");
		ab(["press", "Enter"]);
		const desktop = await waitFor(`
			(() => {
				const state = ${composerStateExpr()};
				if (state === undefined) return undefined;
				if (state.userMessages < 1 || state.value !== "") return undefined;
				return state;
			})()
		`);
		if (desktop.userMessages < 1 || desktop.value !== "") {
			throw new Error(`桌面 Enter 没有发送：${JSON.stringify(desktop)}`);
		}
		if (desktop.coarse) throw new Error(`桌面被当成触屏设备：${JSON.stringify(desktop)}`);
		if (desktop.enterKeyHint !== "send") throw new Error(`桌面 enterkeyhint 不是 send：${desktop.enterKeyHint}`);
		console.log("[e2e] 桌面：Enter 发送正常，输入框已清空");

		// —— 2. 切到手机 ——
		// 设备名带空格：CLI 按 argv 取名字，必须让 shell 先把引号剥掉。
		ab(["set", "device", '"iPhone 16"']);
		touchSocket = await enableTouchEmulation();
		const phone = await waitFor(`
			(() => {
				const state = ${composerStateExpr()};
				if (state === undefined || !state.coarse || state.enterKeyHint !== "enter") return undefined;
				return state;
			})()
		`);
		if (phone.coarse !== true || phone.enterKeyHint !== "enter") {
			throw new Error(`手机模拟下触屏判定没有生效：${JSON.stringify(phone)}`);
		}
		console.log("[e2e] 手机：媒体查询已切到触屏，enterkeyhint=enter");

		// 手机上另起一个会话，避免受上一条运行影响
		await newConversation();
		const startedAt = evalJson(composerStateExpr());
		if (startedAt.userMessages !== 0) throw new Error(`新会话里已有消息：${JSON.stringify(startedAt)}`);

		// —— 3. 手机：Enter 只换行 ——
		evalResult(fillComposerExpr(PHONE_LINE));
		ab(["press", "Enter"]);
		// 回车后的光标在第二行开头，接着敲第二行
		ab(["keyboard", "inserttext", PHONE_LINE2]);
		await sleep(500);
		const afterEnter = evalJson(composerStateExpr());
		if (afterEnter.value !== `${PHONE_LINE}\n${PHONE_LINE2}`) {
			throw new Error(`手机 Enter 没有换行：${JSON.stringify(afterEnter)}`);
		}
		if (afterEnter.userMessages !== 0) throw new Error(`手机 Enter 把消息发出去了：${JSON.stringify(afterEnter)}`);
		if (afterEnter.running) throw new Error(`手机 Enter 启动了运行：${JSON.stringify(afterEnter)}`);
		console.log("[e2e] 手机：Enter 只换行，没有发送");
		ab(["screenshot", PHONE_SHOT]);

		// —— 4. 手机：点发送按钮才提交，换行保留 ——
		ab(["click", "#send"]);
		const sent = await waitFor(`
			(() => {
				const state = ${composerStateExpr()};
				if (state === undefined) return undefined;
				if (state.userMessages < 1 || state.value !== "") return undefined;
				return state;
			})()
		`);
		if (sent.userMessages < 1 || sent.value !== "") {
			throw new Error(`手机点发送按钮没有提交：${JSON.stringify(sent)}`);
		}
		if (!sent.texts.some((text) => text.includes(PHONE_LINE) && text.includes(PHONE_LINE2))) {
			throw new Error(`手机发出的消息没有保留两行：${JSON.stringify(sent.texts)}`);
		}
		console.log("[e2e] 手机：点发送按钮提交成功，两行都在");

		// —— 5. 手机：指令菜单开着时 Enter 也不补全、不发送 ——
		await newConversation();
		ab(["click", "#input"]);
		ab(["keyboard", "inserttext", "/"]);
		const menu = await waitFor(
			`document.querySelector("#cmd-menu") !== null ? { ok: true } : undefined`,
			10_000,
		);
		if (menu.ok !== true) throw new Error("手机上敲 / 没有弹出指令菜单");
		ab(["press", "Enter"]);
		await sleep(400);
		const afterMenuEnter = evalJson(composerStateExpr());
		if (afterMenuEnter.value !== "/\n") {
			throw new Error(`菜单开着时手机 Enter 没有换行：${JSON.stringify(afterMenuEnter)}`);
		}
		if (afterMenuEnter.userMessages !== 0) {
			throw new Error(`菜单开着时手机 Enter 把消息发出去了：${JSON.stringify(afterMenuEnter)}`);
		}
		console.log("[e2e] 手机：菜单开着时 Enter 仍是换行（补全走点选）");

		// —— 6. 手机：模型 / 停止 / 发送不重叠、留得出间距 ——
		// 停止按钮只在运行中显示，这里只量布局：先把它显形、模型名换成部署里最长的那个，
		// 量完（截完图）再复原——不触发真实运行，也不花钱。
		const stress = evalJson(`
			(() => {
				const select = document.querySelector("#model-select");
				const stop = document.querySelector("#stop");
				if (select === null || stop === null) return { ok: false, reason: "missing-control" };
				const label = select.querySelector(".model-label");
				select.dataset.originalLabel = label?.textContent ?? "";
				if (label !== null) label.textContent = ${JSON.stringify(LONG_MODEL_NAME)};
				stop.hidden = false;
				return { ok: true };
			})()
		`);
		if (stress.ok !== true) throw new Error(`摆不出布局压力状态：${JSON.stringify(stress)}`);

		const widths = [393, 360, 320];
		for (const width of widths) {
			ab(["set", "viewport", String(width), "740"]);
			await sleep(300);
			const layout = evalJson(`
				(() => {
					const wrap = document.querySelector(".model-wrap");
					const select = document.querySelector("#model-select");
					const stop = document.querySelector("#stop");
					const send = document.querySelector("#send");
					if (wrap === null || select === null || stop === null || send === null) {
						return { ok: false, reason: "missing-control" };
					}
					const rect = (el) => el.getBoundingClientRect();
					const m = rect(select);
					const s = rect(stop);
					const d = rect(send);
					const w = rect(wrap);
					return {
						ok: true,
						overflow: +(m.width - w.width).toFixed(1),
						gapModelStop: +(s.x - m.right).toFixed(1),
						gapStopSend: +(d.x - s.right).toFixed(1),
						onTop: m.right > s.x,
					};
				})()
			`);
			if (layout.ok !== true) throw new Error(`量不到 composer 控件：${JSON.stringify(layout)}`);
			if (layout.overflow > 0.5) {
				throw new Error(`模型名溢出自己的格子（${width}px）：${JSON.stringify(layout)}`);
			}
			if (layout.onTop || layout.gapModelStop < 8) {
				throw new Error(`模型和停止按钮重叠或贴太近（${width}px）：${JSON.stringify(layout)}`);
			}
			if (layout.gapStopSend < 8) {
				throw new Error(`停止和发送按钮贴太近（${width}px）：${JSON.stringify(layout)}`);
			}
			console.log(
				`[e2e] ${width}px：模型/停止间距 ${layout.gapModelStop}px，停止/发送间距 ${layout.gapStopSend}px，无溢出`,
			);
		}
		ab(["screenshot", CONTROLS_SHOT]);
		evalJson(`
			(() => {
				const select = document.querySelector("#model-select");
				const stop = document.querySelector("#stop");
				const label = select?.querySelector(".model-label");
				if (label !== null && label !== undefined && select?.dataset.originalLabel !== undefined) {
					label.textContent = select.dataset.originalLabel;
				}
				if (stop !== null) stop.hidden = true;
				return { ok: true };
			})()
		`);

		// —— 7. 手机：模型下拉不出屏 ——
		// 下拉按模型区右边沿定位，而模型区在手机上不贴屏，窄屏会从左边溢出。
		for (const width of [393, 360, 320]) {
			ab(["set", "viewport", String(width), "740"]);
			await sleep(250);
			const menu = evalJson(`
				(async () => {
					const trigger = document.querySelector("#model-select");
					if (trigger === null) return { ok: false, reason: "missing-trigger" };
					trigger.click();
					await new Promise((resolve) => setTimeout(resolve, 250));
					const el = document.querySelector("#model-menu");
					if (el === null) return { ok: false, reason: "no-menu" };
					const rect = el.getBoundingClientRect();
					return {
						ok: true,
						left: +rect.left.toFixed(1),
						right: +rect.right.toFixed(1),
						menuWidth: +rect.width.toFixed(1),
						vw: window.innerWidth,
					};
				})()
			`);
			if (menu.ok !== true) throw new Error(`模型下拉没有打开：${JSON.stringify(menu)}`);
			if (menu.left < -0.5 || menu.right > menu.vw + 0.5) {
				throw new Error(`模型下拉溢出屏幕（${width}px）：${JSON.stringify(menu)}`);
			}
			console.log(`[e2e] ${width}px：模型下拉 ${menu.menuWidth}px，left=${menu.left}，未出屏`);
			if (width === 320) ab(["screenshot", MENU_SHOT]);
			// 再点一次触发按钮收起
			evalJson(`(() => { document.querySelector("#model-select")?.click(); return { ok: true }; })()`);
			const closed = await waitFor(
				`document.querySelector("#model-menu") === null ? { ok: true } : undefined`,
				5_000,
			);
			if (closed.ok !== true) throw new Error(`模型下拉没有收起：${JSON.stringify(closed)}`);
		}

		// —— 8. 桌面：下拉位置不变（没被手机那套夹取逻辑挪动） ——
		ab(["set", "viewport", "1280", "800"]);
		await sleep(250);
		const deskMenu = evalJson(`
			(async () => {
				const trigger = document.querySelector("#model-select");
				if (trigger === null) return { ok: false, reason: "missing-trigger" };
				const anchor = trigger.getBoundingClientRect();
				trigger.click();
				await new Promise((resolve) => setTimeout(resolve, 250));
				const el = document.querySelector("#model-menu");
				if (el === null) return { ok: false, reason: "no-menu" };
				const rect = el.getBoundingClientRect();
				trigger.click();
				return {
					ok: true,
					left: +rect.left.toFixed(1),
					right: +rect.right.toFixed(1),
					anchorRight: +anchor.right.toFixed(1),
				};
			})()
		`);
		if (deskMenu.ok !== true) throw new Error(`桌面上模型下拉没有打开：${JSON.stringify(deskMenu)}`);
		if (deskMenu.left < 100 || Math.abs(deskMenu.right - deskMenu.anchorRight) > 1) {
			throw new Error(`桌面上的模型下拉被挪动了：${JSON.stringify(deskMenu)}`);
		}
		console.log(`[e2e] 桌面：模型下拉仍贴着模型区（left=${deskMenu.left}），位置未变`);

		console.log(`[e2e] PASS · 截图 ${PHONE_SHOT} / ${CONTROLS_SHOT} / ${MENU_SHOT}`);
	} catch (error) {
		console.error(`[e2e] FAIL：${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	} finally {
		touchSocket?.close();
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
