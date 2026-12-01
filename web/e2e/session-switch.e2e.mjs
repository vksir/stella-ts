#!/usr/bin/env node
/**
 * 浏览器 E2E：切换会话与首屏都不闪。
 *
 * 修复前有两类闪烁：
 * - 切到一个有内容的会话时，转写先被清空、首帧还没到，界面把「还没加载」当成
 *   「没有内容」，于是先画出「今天，想做点什么？」再换成目标会话（本地闪 1~2 帧，
 *   慢网络下更久）；首屏（登录后外壳挂载 → 列表落地）同理。
 * - 切换时同时清空了会话设置与用量，于是侧栏工作区名跳成「本地工作区」、回复框的
 *   工作区/模型变成占位符、用量行整块消失再回来。
 *
 * 覆盖：
 * 1. 切换会话：从有内容的会话点到另一个，整段切换里欢迎页一帧都不出现，
 *    目标会话的消息直接顶上；
 * 2. 新建会话：欢迎页在切过去那一帧就在，中间不会闪一下空的对话页；
 * 3. 首屏：有会话时「退出 → 重新登录」的挂载过程中一帧欢迎页都不出现，
 *    直接落到上次打开的会话（列表没到之前就留白，见 ConversationView 的 booting）；
 * 4. 侧栏与回复框不闪：切到一个本页还没打开过的会话（设置晚一拍才到），
 *    侧栏工作区名、回复框的工作区 chip / 模型名 / 用量行都不能改字或消失。
 *
 * 依赖：
 * - 仓库根 `npm run dev`（默认 http://127.0.0.1:5811/）或任何可访问的 Stella；
 * - faux 模式即可跑（`STELLA_FAUX=1`），不需要真实模型；
 * - 必须启用登录（配了 STELLA_TOKEN）：用例靠「退出 → 重新登录」重现首屏那一拍；
 * - agent-browser 在 PATH 上。
 *
 * 环境变量：
 * - STELLA_E2E_URL        默认 http://127.0.0.1:5811/
 * - STELLA_E2E_TOKEN      登录密钥；缺省时从仓库根 .env 的 STELLA_TOKEN 读取
 * - STELLA_E2E_TIMEOUT_MS 默认 60000
 *
 * 用例会新建会话，结束后通过 API 删除；截图写到 shots/e2e-session-switch/（已 gitignore）。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const E2E_URL = process.env.STELLA_E2E_URL ?? "http://127.0.0.1:5811/";
const TIMEOUT_MS = Number(process.env.STELLA_E2E_TIMEOUT_MS ?? 60_000);
const SESSION = `stella-e2e-switch-${randomUUID().slice(0, 8)}`;
const ARTIFACT_DIR = resolve(process.cwd(), "shots/e2e-session-switch");
const HERO_SHOT = `${ARTIFACT_DIR}/01-hero.png`;
const RUN = randomUUID().slice(0, 6);
const MESSAGE_A = `switch-e2e-A-${RUN}`;
const MESSAGE_B = `switch-e2e-B-${RUN}`;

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

/** 输入框就绪后填字并点发送。 */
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

/** 等这一会话落定（没有运行中的回答、没有错误卡片、至少有一条回答）。 */
async function waitSettled(label) {
	return waitFor(
		`(() => {
			const running = document.querySelector(".running") !== null;
			const errors = [...document.querySelectorAll(".turn-error, .error-card")].map((el) => (el.textContent ?? "").trim());
			const answers = document.querySelectorAll(".msg.agent").length;
			const users = [...document.querySelectorAll(".msg.user .bubble")].map((el) => (el.textContent ?? "").trim());
			if (running || errors.length > 0 || answers < 1) return undefined;
			return { ok: true, answers, users };
		})()`,
		TIMEOUT_MS,
		label,
	);
}

/**
 * 在页面里装采样器，延迟一小会儿自己点目标元素，采满 durationMs 后一次性返回：
 *
 * - `heroAdds`：欢迎页被插进 DOM 的时刻（MutationObserver）。它不看帧率与网络快慢——
 *   即使欢迎页被下一帧就换掉（用户看不到），这里也一定会记到：切换会话时先进入
 *   空态再换内容，本质上就是「错状态」被提交了一次。
 * - `frames`：逐帧快照（用户真能看到的东西）：有没有欢迎页、有几条消息。
 *
 * 「点」与「采样」在同一次 eval 内完成，Node 侧的往返延迟不会混进测量窗口。
 */
function armAndClickExpr({ selector, delayMs = 400, durationMs = 2500, token }) {
	const click = typeof token === "string" ? `${JSON.stringify(token)}` : "undefined";
	return `
		(async () => {
			const start = performance.now();
			const at = () => Math.round(performance.now() - start);
			const frames = [];
			const heroAdds = [];
			const read = () => ({
				at: at(),
				hero: document.querySelector(".welcome-title") !== null,
				messages: document.querySelectorAll(".msg").length,
				active: document.querySelector(".session-item.active")?.getAttribute("data-session-id") ?? null,
				shell: document.querySelector("#frame") !== null,
			});
			const isHero = (node) =>
				node !== null &&
				node.nodeType === 1 &&
				(typeof node.matches === "function" &&
					(node.matches(".welcome-title") || node.querySelector(".welcome-title") !== null));
			const observer = new MutationObserver((records) => {
				for (const record of records) {
					for (const node of record.addedNodes) {
						if (isHero(node)) heroAdds.push(at());
					}
				}
			});
			observer.observe(document.body, { childList: true, subtree: true });
			const tick = () => {
				if (performance.now() - start < ${durationMs}) {
					frames.push(read());
					requestAnimationFrame(tick);
				}
			};
			requestAnimationFrame(tick);
			await new Promise((resolve) => setTimeout(resolve, ${delayMs}));
			const token = ${click};
			if (token !== undefined) {
				// 登录页：填密钥再点「进入」（同一拍里完成，采样窗口才盖得住首屏）。
				const input = document.querySelector(".auth-input");
				if (input === null) return JSON.stringify({ ok: false, reason: "auth-input-missing" });
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
				setter.call(input, token);
				input.dispatchEvent(new Event("input", { bubbles: true }));
				await new Promise((resolve) => setTimeout(resolve, 150));
			}
			const target = token !== undefined ? document.querySelector(".auth-submit") : document.querySelector(${JSON.stringify(selector)});
			if (target === null) return JSON.stringify({ ok: false, reason: "click-target-missing", selector: ${JSON.stringify(selector)} });
			const clickAt = at();
			target.click();
			await new Promise((resolve) => setTimeout(resolve, Math.max(0, ${durationMs} - (performance.now() - start))));
			frames.push(read());
			observer.disconnect();
			return JSON.stringify({ ok: true, clickAt, heroAdds, frames });
		})()
	`;
}

/** 点击之后的事情（欢迎页插入 / 逐帧快照）。 */
function afterClick(result) {
	return {
		heroAdds: result.heroAdds.filter((time) => time >= result.clickAt),
		frames: result.frames.filter((frame) => frame.at >= result.clickAt),
	};
}

/**
 * 切换会话时那些「不该变」的东西：侧栏的工作区名、回复框里的工作区 chip / 模型名 / 用量行。
 *
 * 用 MutationObserver 盯这三个文字节点（子帧变化也不放过），同时逐帧记账
 * （chip 的不透明度、用量行在不在）。切到没被本页打开过的会话时，设置会晚一拍才到，
 * 修复前就会先变成「本地工作区」/「工作目录」/「加载中…」并把整个用量行拆掉。
 */
function armStabilityExpr({ selector, delayMs = 400, durationMs = 2000 }) {
	return `
		(async () => {
			const start = performance.now();
			const at = () => Math.round(performance.now() - start);
			const frames = [];
			const changes = [];
			const observers = [];
			const read = () => {
				const chip = document.querySelector("#workspace-chip");
				return {
					at: at(),
					footer: document.querySelector(".workspace-meta strong")?.textContent ?? null,
					chip: document.querySelector("#workspace-chip .ws-label")?.textContent ?? null,
					chipOpacity: chip === null ? null : getComputedStyle(chip).opacity,
					chipDisabled: chip === null ? null : chip.disabled,
					model: document.querySelector(".model-select")?.textContent ?? null,
					dock: document.querySelector("#usage-dock") !== null,
					active: document.querySelector(".session-item.active")?.getAttribute("data-session-id") ?? null,
				};
			};
			const watch = (label, el) => {
				if (el === null) return;
				const obs = new MutationObserver(() => {
					changes.push({ at: at(), label, text: (el.textContent ?? "").trim().slice(0, 40) });
				});
				obs.observe(el, { characterData: true, childList: true, subtree: true });
				observers.push(obs);
			};
			watch("footer", document.querySelector(".workspace-meta strong"));
			watch("chip", document.querySelector("#workspace-chip"));
			watch("model", document.querySelector(".model-select"));
			const seat = document.querySelector(".composer-seat");
			if (seat !== null) {
				const dockObs = new MutationObserver((records) => {
					const hasDock = (node) => node !== null && node.nodeType === 1 && (node.id === "usage-dock" || node.querySelector?.("#usage-dock") != null);
					for (const record of records) {
						for (const node of record.removedNodes) if (hasDock(node)) changes.push({ at: at(), label: "dock-removed", text: "" });
						for (const node of record.addedNodes) if (hasDock(node)) changes.push({ at: at(), label: "dock-added", text: "" });
					}
				});
				dockObs.observe(seat, { childList: true, subtree: true });
				observers.push(dockObs);
			}
			const tick = () => {
				if (performance.now() - start < ${durationMs}) {
					frames.push(read());
					requestAnimationFrame(tick);
				}
			};
			requestAnimationFrame(tick);
			await new Promise((resolve) => setTimeout(resolve, ${delayMs}));
			const target = document.querySelector(${JSON.stringify(selector)});
			const clickAt = at();
			if (target === null) {
				for (const obs of observers) obs.disconnect();
				return JSON.stringify({ ok: false, reason: "click-target-missing" });
			}
			target.click();
			await new Promise((resolve) => setTimeout(resolve, Math.max(0, ${durationMs} - (performance.now() - start))));
			frames.push(read());
			for (const obs of observers) obs.disconnect();
			return JSON.stringify({ ok: true, clickAt, frames, changes });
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

/** 在登录页 / 应用里等页面稳定：返回当前是否已经进入应用。 */
function waitForAppOrLogin() {
	return waitFor(
		`(document.querySelector("#new-conversation") !== null || document.querySelector(".auth-input") !== null)
			? { ok: true, app: document.querySelector("#new-conversation") !== null }
			: undefined`,
		20_000,
		"页面就绪",
	);
}

/** 新会话 + 一条消息：返回该会话的 id 与标题（用例自己造数据，不依赖现有会话）。 */
async function createConversationWithMessage(text) {
	evalResult(`document.querySelector("#new-conversation")?.click(); "ok"`);
	const ready = await waitFor(
		`document.querySelector(".welcome-title") !== null ? { ok: true } : undefined`,
		TIMEOUT_MS,
		"欢迎页出现",
	);
	if (ready.ok !== true) throw new Error("新建会话后没有出现欢迎页");
	fillAndSend(text);
	const settled = await waitSettled(`会话「${text}」落定`);
	if (!settled.users.some((value) => value.includes(text))) {
		throw new Error(`会话「${text}」没有发出消息：${JSON.stringify(settled.users)}`);
	}
	// 发首条消息后才算真会话（空白会话不进侧栏）：等它带标题出现，id 从 DOM 拿。
	const listed = await waitFor(
		`(() => {
			const item = [...document.querySelectorAll(".session-item")].find(
				(el) => (el.querySelector(".si-title")?.textContent ?? "").includes(${JSON.stringify(text)}),
			);
			if (item === undefined || item === null) return undefined;
			const id = item.getAttribute("data-session-id");
			return id === null ? undefined : { ok: true, id };
		})()`,
		TIMEOUT_MS,
		`会话「${text}」出现在侧栏`,
	);
	return { id: listed.id, text };
}

async function openConversation(id, label) {
	evalResult(`document.querySelector('[data-session-id="${id}"] .session-main')?.click(); "ok"`);
	const state = await waitFor(
		`(() => {
			const active = document.querySelector(".session-item.active")?.getAttribute("data-session-id") ?? null;
			const messages = document.querySelectorAll(".msg").length;
			if (active !== ${JSON.stringify(String(id))} || messages === 0) return undefined;
			return { ok: true, active, messages };
		})()`,
		TIMEOUT_MS,
		label,
	);
	return state;
}

async function main() {
	mkdirSync(ARTIFACT_DIR, { recursive: true });
	let beforeIds = [];
	let browserOpened = false;

	try {
		console.log(`[e2e] 打开 ${E2E_URL}（session ${SESSION}）`);
		ab(["open", E2E_URL]);
		browserOpened = true;
		ab(["set", "viewport", "1280", "900"]);

		const previous = await waitForAppOrLogin();
		if (previous.app !== true) {
			if (TOKEN.length === 0) {
				throw new Error("页面要求登录，但没有提供 STELLA_E2E_TOKEN，且仓库根 .env 没有 STELLA_TOKEN");
			}
			evalJson(`
				(async () => {
					const input = document.querySelector(".auth-input");
					const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
					setter.call(input, ${JSON.stringify(TOKEN)});
					input.dispatchEvent(new Event("input", { bubbles: true }));
					await new Promise((resolve) => setTimeout(resolve, 150));
					document.querySelector(".auth-submit")?.click();
					return JSON.stringify({ ok: true });
				})()
			`);
		}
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

		// —— 造两个有内容的会话 ——
		console.log("[e2e] 造两个有内容的会话…");
		const a = await createConversationWithMessage(MESSAGE_A);
		const b = await createConversationWithMessage(MESSAGE_B);
		console.log(`[e2e] A=${a.id}，B=${b.id}`);

		// —— 1. 切换会话：一次也不许进欢迎页 ——
		console.log(`[e2e] 点 A=${a.id}…`);
		await openConversation(a.id, "A 打开");
		const switched = evalJson(armAndClickExpr({ selector: `[data-session-id="${b.id}"] .session-main` }));
		if (switched.ok !== true) throw new Error(`切换会话失败：${JSON.stringify(switched)}`);
		const switchWindow = afterClick(switched);
		if (switchWindow.heroAdds.length > 0) {
			throw new Error(
				`切换会话时进了一次欢迎页（首帧未到被当成空会话）：` +
					`${JSON.stringify(switchWindow.heroAdds)}（点击在 ${switched.clickAt}ms）`,
			);
		}
		const heroesInSwitch = switchWindow.frames.filter((frame) => frame.hero);
		if (heroesInSwitch.length > 0) {
			throw new Error(
				`切换会话时欢迎页闪了 ${heroesInSwitch.length} 帧：` +
					`${JSON.stringify(heroesInSwitch.slice(0, 5))}（点击在 ${switched.clickAt}ms）`,
			);
		}
		const switchEnd = switchWindow.frames[switchWindow.frames.length - 1];
		if (switchEnd === undefined || switchEnd.active !== String(b.id) || switchEnd.messages === 0) {
			throw new Error(`切换后没有落到 B：${JSON.stringify(switchEnd)}`);
		}
		console.log(`[e2e] 切换 ${a.id} → ${b.id}：${switchWindow.frames.length} 帧采样，欢迎页 0 次 / 0 帧`);

		// —— 2. 新建会话：欢迎页与切换同一拍到位（不闪空的对话页） ——
		console.log("[e2e] 点新会话…");
		const created = evalJson(armAndClickExpr({ selector: "#new-conversation" }));
		if (created.ok !== true) throw new Error(`新建会话失败：${JSON.stringify(created)}`);
		const createWindow = afterClick(created);
		if (createWindow.heroAdds.length === 0) {
			throw new Error(`新建会话后没进欢迎页（数据：${JSON.stringify(createWindow.frames.slice(-1))}）`);
		}
		const blankFrames = createWindow.frames.filter((frame) => !frame.hero && frame.messages === 0);
		if (blankFrames.length > 0) {
			throw new Error(
				`新建会话时闪了 ${blankFrames.length} 帧空白对话页：` +
					`${JSON.stringify(blankFrames.slice(0, 5))}（点击在 ${created.clickAt}ms）`,
			);
		}
		const createEnd = createWindow.frames[createWindow.frames.length - 1];
		if (createEnd === undefined || !createEnd.hero) {
			throw new Error(`新建会话后没有停在欢迎页：${JSON.stringify(createEnd)}`);
		}
		ab(["screenshot", HERO_SHOT]);
		console.log(`[e2e] 新建会话：${createWindow.frames.length} 帧采样，空白对话页 0 帧`);

		// —— 3. 首屏：退出后重新登录，挂载过程中一帧欢迎页都不许出现 ——
		console.log("[e2e] 退出后重新登录（首屏）…");
		await openConversation(b.id, "B 打开（准备首屏）");
		const loggedOut = evalJson(`
			(async () => {
				const logout = document.querySelector("#logout");
				if (logout === null) return JSON.stringify({ ok: false, reason: "logout-missing" });
				logout.click();
				const deadline = Date.now() + 10000;
				while (Date.now() < deadline) {
					if (document.querySelector(".auth-input") !== null) return JSON.stringify({ ok: true });
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
				return JSON.stringify({ ok: false, reason: "login-page-missing" });
			})()
		`);
		if (loggedOut.ok !== true) {
			throw new Error(`退出登录失败（用例需要启用登录）：${JSON.stringify(loggedOut)}`);
		}
		const boot = evalJson(armAndClickExpr({ selector: "#new-conversation", token: TOKEN }));
		if (boot.ok !== true) throw new Error(`重新登录失败：${JSON.stringify(boot)}`);
		const bootWindow = afterClick(boot);
		if (bootWindow.heroAdds.length > 0) {
			throw new Error(
				`首屏（登录后的挂载过程）进了一次欢迎页：` +
					`${JSON.stringify(bootWindow.heroAdds)}（点击在 ${boot.clickAt}ms）`,
			);
		}
		const heroesInBoot = bootWindow.frames.filter((frame) => frame.hero);
		if (heroesInBoot.length > 0) {
			throw new Error(
				`首屏（登录后的挂载过程）欢迎页闪了 ${heroesInBoot.length} 帧：` +
					`${JSON.stringify(heroesInBoot.slice(0, 5))}（点击在 ${boot.clickAt}ms）`,
			);
		}
		const bootEnd = bootWindow.frames[bootWindow.frames.length - 1];
		if (bootEnd === undefined || bootEnd.shell !== true || bootEnd.messages === 0) {
			throw new Error(`首屏没有直接落到上次的会话：${JSON.stringify(bootEnd)}`);
		}
		console.log(`[e2e] 首屏：${bootWindow.frames.length} 帧采样，欢迎页 0 次 / 0 帧，落回会话 ${bootEnd.active}`);

		// —— 4. 切换会话时侧栏与回复框不闪 ——
		// 重新登录后缓存已清空：切到 A 是真正的冷启动（设置晚一拍才到），
		// 正好检验「先拿上一份渲染」这条路。名字、模型、用量行都不许换字或消失。
		console.log(`[e2e] 切到 A=${a.id}，看侧栏与回复框晃不晃…`);
		const stability = evalJson(armStabilityExpr({ selector: `[data-session-id="${a.id}"] .session-main` }));
		if (stability.ok !== true) throw new Error(`稳定性采样失败：${JSON.stringify(stability)}`);
		const identityChanges = stability.changes.filter((change) => change.at >= stability.clickAt);
		if (identityChanges.length > 0) {
			throw new Error(
				`切换会话时侧栏/回复框闪了：${JSON.stringify(identityChanges.slice(0, 6))}` +
					`（点击在 ${stability.clickAt}ms）`,
			);
		}
		const stableFrames = stability.frames.filter((frame) => frame.at >= stability.clickAt);
		const baseline = stability.frames.filter((frame) => frame.at < stability.clickAt).pop();
		for (const field of ["footer", "chip", "chipOpacity", "chipDisabled", "model", "dock"]) {
			const drifted = stableFrames.filter((frame) => baseline !== undefined && frame[field] !== baseline[field]);
			if (drifted.length > 0) {
				throw new Error(
					`切换会话时「${field}」变了：${JSON.stringify(baseline[field])} → ` +
						`${JSON.stringify(drifted.slice(0, 3).map((frame) => frame[field]))}`,
				);
			}
		}
		const stableEnd = stableFrames[stableFrames.length - 1];
		if (stableEnd === undefined || stableEnd.active !== String(a.id)) {
			throw new Error(`稳定性采样没有落到 A：${JSON.stringify(stableEnd)}`);
		}
		console.log(
			`[e2e] 侧栏/回复框：${identityChanges.length} 次改字，${stableFrames.length} 帧采样，工作区名与模型保持「${baseline?.footer}」/「${baseline?.model}」`,
		);

		console.log("[e2e] 全部通过");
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

main().catch((error) => {
	console.error(`[e2e] 失败：${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
});
