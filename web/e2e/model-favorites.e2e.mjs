#!/usr/bin/env node
/**
 * 浏览器 E2E：模型收藏跨浏览器持久化。
 *
 * 覆盖：
 * 0. 旧版存在 localStorage 的收藏会在启动时自动迁移到服务端，并删除旧键；
 * 1. 浏览器 A 收藏一个模型：模型下拉出现「★ 收藏」组，星标点亮；
 * 2. 浏览器 B（独立 session / 独立 localStorage）打开同一部署：收藏从服务端恢复，
 *    同一个模型在「★ 收藏」组里，且 localStorage 里没有旧收藏键；
 * 3. 浏览器 B 取消收藏：服务端列表立即移除；
 * 4. 浏览器 A 刷新：取消收藏同样生效（服务端权威，不是本地缓存）；
 * 5. 用例结束恢复原收藏列表并删除新建的测试会话。
 *
 * 依赖：
 * - 仓库根 `npm run dev`（默认 http://127.0.0.1:5811/）或任何可访问的 Stella；
 * - faux 模式即可（`STELLA_FAUX=1`），不需要真实模型；
 * - agent-browser 在 PATH 上。
 *
 * 环境变量：
 * - STELLA_E2E_URL        默认 http://127.0.0.1:5811/
 * - STELLA_E2E_TOKEN      登录密钥；缺省时从仓库根 .env 的 STELLA_TOKEN 读取
 * - STELLA_E2E_TIMEOUT_MS 默认 30000
 *
 * 截图写到 shots/e2e-model-favorites/（已 gitignore）。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const E2E_URL = process.env.STELLA_E2E_URL ?? "http://127.0.0.1:5811/";
const TIMEOUT_MS = Number(process.env.STELLA_E2E_TIMEOUT_MS ?? 30_000);
const SESSION_A = `stella-e2e-a-${randomUUID().slice(0, 8)}`;
const SESSION_B = `stella-e2e-b-${randomUUID().slice(0, 8)}`;
const ARTIFACT_DIR = resolve(process.cwd(), "shots/e2e-model-favorites");
const FAVORITED_SHOT = `${ARTIFACT_DIR}/01-favorited.png`;
const OTHER_BROWSER_SHOT = `${ARTIFACT_DIR}/02-other-browser.png`;
const AFTER_REMOVE_SHOT = `${ARTIFACT_DIR}/03-after-remove.png`;

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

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

function ab(session, args, input) {
	const command = ["agent-browser", "--session", session, ...args].join(" ");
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

function evalResult(session, script) {
	const output = ab(session, ["eval", "--stdin", "--json"], script);
	const parsed = JSON.parse(output);
	if (parsed.success !== true) throw new Error(`浏览器脚本失败：${parsed.error ?? output}`);
	return parsed.data?.result;
}

function evalJson(session, script) {
	const result = evalResult(session, script);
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

async function waitFor(session, stateExpr, timeoutMs = TIMEOUT_MS) {
	const deadline = Date.now() + timeoutMs;
	let last;
	let transportFailures = 0;
	while (Date.now() < deadline) {
		try {
			last = evalJson(session, stateExpr);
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

/** 登录并进入应用（每个 session 只调用一次）。 */
async function openApp(session) {
	ab(session, ["open", E2E_URL]);
	// 页面刚导航完时 CDP 偶发「target navigated」，先让它稳定再执行脚本。
	await sleep(300);
	const login = evalJson(
		session,
		`(async () => {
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
		})()`,
	);
	if (login.state === "need-token") {
		throw new Error("页面要求登录，但没有提供 STELLA_E2E_TOKEN，且仓库根 .env 没有 STELLA_TOKEN");
	}
	if (login.state === "timeout") throw new Error(`等待页面超时：${login.body}`);
	const ready = await waitFor(session, `document.querySelector("#new-conversation") !== null ? { ok: true } : undefined`, 20_000);
	if (ready.ok !== true) throw new Error(`登录后没有进入应用：${JSON.stringify(ready)}`);
}

/** 打开一个新会话并等模型位就绪。 */
async function openConversation(session) {
	evalResult(session, `document.querySelector("#new-conversation")?.click(); "ok"`);
	const ready = await waitFor(
		session,
		`(() => { const el = document.querySelector("#model-select"); return el !== null && el.disabled === false ? { ok: true } : undefined; })()`,
		20_000,
	);
	if (ready.ok !== true) throw new Error(`模型位没有就绪：${JSON.stringify(ready)}`);
}

/** 打开模型下拉的模型页（根页 → 「模型」）。 */
async function openModelPane(session) {
	evalResult(session, `document.querySelector("#model-select")?.click(); "ok"`);
	const root = await waitFor(
		session,
		`document.querySelector("#model-menu .model-cell") !== null ? { ok: true } : undefined`,
	);
	if (root.ok !== true) throw new Error(`模型菜单没有打开：${JSON.stringify(root)}`);
	evalResult(session, `document.querySelector("#model-menu .model-cell")?.click(); "ok"`);
	const pane = await waitFor(
		session,
		`(() => {
			const menu = document.querySelector("#model-menu");
			if (menu === null) return undefined;
			const rows = [...menu.querySelectorAll(".model-item")];
			return rows.length > 0 ? { ok: true } : undefined;
		})()`,
	);
	if (pane.ok !== true) throw new Error(`模型页没有列出模型：${JSON.stringify(pane)}`);
}

function closeMenu(session) {
	evalResult(session, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); "ok"`);
}

/** 模型页快照：分组标题 + 每行的 key 与收藏状态。 */
function modelPaneExpr() {
	return `(() => {
		const menu = document.querySelector("#model-menu");
		if (menu === null) return undefined;
		const groups = [...menu.querySelectorAll(".model-group-label")].map((el) => (el.textContent ?? "").trim());
		const rows = [...menu.querySelectorAll(".model-item")].map((row) => {
			const title = row.querySelector(".model-item-name")?.getAttribute("title") ?? "";
			return {
				key: title.split(" · ")[0],
				favorite: row.querySelector(".model-fav")?.getAttribute("aria-pressed") === "true",
			};
		});
		if (rows.length === 0) return undefined;
		return JSON.stringify({ ok: true, groups, rows });
	})()`;
}

function clickStarExpr(key) {
	return `(() => {
		const row = [...document.querySelectorAll("#model-menu .model-item")].find(
			(item) => (item.querySelector(".model-item-name")?.getAttribute("title") ?? "").split(" · ")[0] === ${JSON.stringify(key)},
		);
		if (row === undefined) return JSON.stringify({ ok: false, reason: "row-not-found" });
		row.querySelector(".model-fav")?.click();
		return JSON.stringify({ ok: true });
	})()`;
}

/** 直接读服务端收藏（不经过界面）。 */
function serverFavoritesExpr() {
	return `(async () => {
		const headers = ${authHeadersExpr()};
		const response = await fetch("/api/models", { headers });
		if (!response.ok) return JSON.stringify({ ok: false, status: response.status });
		const body = await response.json();
		return JSON.stringify({
			ok: true,
			favorites: body.favorites,
			models: body.models.map((model) => model.provider + "/" + model.modelId),
		});
	})()`;
}

/** 整体写回收藏（清理用）。 */
function putFavoritesExpr(favorites) {
	return `(async () => {
		const headers = Object.assign({ "content-type": "application/json" }, ${authHeadersExpr()});
		const response = await fetch("/api/models/favorites", {
			method: "PUT",
			headers,
			body: JSON.stringify({ favorites: ${JSON.stringify(favorites)} }),
		});
		if (!response.ok) return JSON.stringify({ ok: false, status: response.status });
		const body = await response.json();
		return JSON.stringify({ ok: true, favorites: body.favorites });
	})()`;
}

/** 旧版浏览器收藏键（迁移测试用）。 */
function setLegacyFavoritesExpr(favorites) {
	return `localStorage.setItem("stella.model-favorites", ${JSON.stringify(JSON.stringify(favorites))}); "ok"`;
}

function legacyFavoritesPresentExpr() {
	return `localStorage.getItem("stella.model-favorites") === null ? "absent" : "present"`;
}

function conversationIdsExpr() {
	return `(async () => {
		const headers = ${authHeadersExpr()};
		const response = await fetch("/api/conversations", { headers });
		if (!response.ok) return JSON.stringify({ ok: false, status: response.status });
		const body = await response.json();
		return JSON.stringify({ ok: true, ids: body.conversations.map((item) => item.id) });
	})()`;
}

function deleteConversationsExpr(ids) {
	return `(async () => {
		const headers = ${authHeadersExpr()};
		for (const id of ${JSON.stringify(ids)}) {
			await fetch("/api/conversations/" + id, { method: "DELETE", headers });
		}
		return JSON.stringify({ ok: true, ids: ${JSON.stringify(ids)} });
	})()`;
}

async function main() {
	mkdirSync(ARTIFACT_DIR, { recursive: true });
	let beforeFavorites = [];
	let beforeIds = [];
	let openedA = false;

	try {
		console.log(`[e2e] 浏览器 A：打开 ${E2E_URL}（session ${SESSION_A}）`);
		await openApp(SESSION_A);
		openedA = true;

		const before = await waitFor(SESSION_A, serverFavoritesExpr(), 20_000);
		if (before.ok !== true) throw new Error(`读取模型目录失败：${JSON.stringify(before)}`);
		beforeFavorites = before.favorites;
		const ids = await waitFor(SESSION_A, conversationIdsExpr(), 20_000);
		if (ids.ok !== true) throw new Error(`读取会话列表失败：${JSON.stringify(ids)}`);
		beforeIds = ids.ids;
		console.log(`[e2e] 原收藏：${beforeFavorites.join(", ") || "（空）"}`);

		// —— 0. 旧版 localStorage 收藏迁移到服务端 ——
		const migrationTarget = before.models[0];
		if (migrationTarget !== undefined) {
			evalJson(SESSION_A, putFavoritesExpr([]));
			evalResult(SESSION_A, setLegacyFavoritesExpr([migrationTarget]));
			await openApp(SESSION_A);
			const migrated = await waitFor(SESSION_A, serverFavoritesExpr());
			if (migrated.ok !== true || migrated.favorites.join(",") !== migrationTarget) {
				throw new Error(`旧版收藏没有迁移到服务端：${JSON.stringify(migrated)}`);
			}
			if (evalResult(SESSION_A, legacyFavoritesPresentExpr()) !== "absent") {
				throw new Error("迁移成功后旧版 localStorage 收藏键仍然存在");
			}
			console.log(`[e2e] 旧版 localStorage 收藏已迁移：${migrationTarget}`);
		}

		// 主流程从干净状态开始。
		evalJson(SESSION_A, putFavoritesExpr([]));
		await openApp(SESSION_A);
		const fresh = await waitFor(SESSION_A, serverFavoritesExpr());
		if (fresh.ok !== true) throw new Error(`读取模型目录失败：${JSON.stringify(fresh)}`);
		await openConversation(SESSION_A);
		await openModelPane(SESSION_A);

		// 选一个当前未收藏的模型；若全都收藏了，先取消第一个再收藏它。
		let target = fresh.models.find((key) => !fresh.favorites.includes(key));
		if (target === undefined) {
			target = fresh.models[0];
			if (target === undefined) throw new Error("模型目录为空，无法测试收藏");
			evalResult(SESSION_A, clickStarExpr(target));
			await waitFor(
				SESSION_A,
				`(() => {
					const row = [...document.querySelectorAll("#model-menu .model-item")].find(
						(item) => (item.querySelector(".model-item-name")?.getAttribute("title") ?? "").split(" · ")[0] === ${JSON.stringify(target)},
					);
					return row?.querySelector(".model-fav")?.getAttribute("aria-pressed") === "false" ? { ok: true } : undefined;
				})()`,
			);
		}
		console.log(`[e2e] 目标模型：${target}`);

		// —— 1. 浏览器 A 收藏 ——
		const clicked = evalJson(SESSION_A, clickStarExpr(target));
		if (clicked.ok !== true) throw new Error(`点不到 ${target} 的收藏星：${JSON.stringify(clicked)}`);
		const localFavorite = await waitFor(
			SESSION_A,
			`(() => {
				const menu = document.querySelector("#model-menu");
				if (menu === null) return undefined;
				const groups = [...menu.querySelectorAll(".model-group-label")].map((el) => (el.textContent ?? "").trim());
				const row = [...menu.querySelectorAll(".model-item")].find(
					(item) => (item.querySelector(".model-item-name")?.getAttribute("title") ?? "").split(" · ")[0] === ${JSON.stringify(target)},
				);
				if (!groups.includes("★ 收藏")) return undefined;
				return row?.querySelector(".model-fav")?.getAttribute("aria-pressed") === "true"
					? JSON.stringify({ ok: true, groups })
					: undefined;
			})()`,
		);
		if (localFavorite.ok !== true) throw new Error(`收藏后界面没有出现「★ 收藏」组：${JSON.stringify(localFavorite)}`);
		ab(SESSION_A, ["screenshot", FAVORITED_SHOT]);

		const saved = await waitFor(SESSION_A, serverFavoritesExpr());
		if (saved.ok !== true || !saved.favorites.includes(target)) {
			throw new Error(`服务端没有保存收藏 ${target}：${JSON.stringify(saved)}`);
		}
		console.log(`[e2e] 浏览器 A 收藏后，服务端收藏：${saved.favorites.join(", ")}`);

		// —— 2. 浏览器 B：独立 session（独立 localStorage）也能看到 ——
		console.log(`[e2e] 浏览器 B：打开 ${E2E_URL}（session ${SESSION_B}）`);
		await openApp(SESSION_B);
		await openConversation(SESSION_B);
		await openModelPane(SESSION_B);

		const paneB = await waitFor(SESSION_B, modelPaneExpr());
		if (paneB.ok !== true) throw new Error(`浏览器 B 的模型页没有打开：${JSON.stringify(paneB)}`);
		const rowB = paneB.rows.find((row) => row.key === target);
		if (rowB === undefined) throw new Error(`浏览器 B 的模型页里没有 ${target}`);
		if (rowB.favorite !== true) throw new Error(`浏览器 B 里 ${target} 没有显示为已收藏`);
		if (!paneB.groups.includes("★ 收藏")) throw new Error(`浏览器 B 没有「★ 收藏」组：${JSON.stringify(paneB.groups)}`);
		const localStorageFavorites = evalResult(
			SESSION_B,
			`localStorage.getItem("stella.model-favorites") === null ? "absent" : "present"`,
		);
		if (localStorageFavorites !== "absent") {
			throw new Error("浏览器 B 仍在用 localStorage 的收藏键，说明收藏不是从服务端恢复的");
		}
		ab(SESSION_B, ["screenshot", OTHER_BROWSER_SHOT]);
		console.log(`[e2e] 浏览器 B 从服务端恢复收藏：${target}`);

		// —— 3. 浏览器 B 取消收藏：服务端立即移除 ——
		const unclicked = evalJson(SESSION_B, clickStarExpr(target));
		if (unclicked.ok !== true) throw new Error(`点不到 ${target} 的取消收藏星：${JSON.stringify(unclicked)}`);
		const removed = await waitFor(SESSION_B, serverFavoritesExpr());
		if (removed.ok !== true || removed.favorites.includes(target)) {
			throw new Error(`浏览器 B 取消收藏后服务端仍保留 ${target}：${JSON.stringify(removed)}`);
		}
		const paneBAfter = await waitFor(
			SESSION_B,
			`(() => {
				const menu = document.querySelector("#model-menu");
				if (menu === null) return undefined;
				const row = [...menu.querySelectorAll(".model-item")].find(
					(item) => (item.querySelector(".model-item-name")?.getAttribute("title") ?? "").split(" · ")[0] === ${JSON.stringify(target)},
				);
				if (row === undefined) return undefined;
				return row.querySelector(".model-fav")?.getAttribute("aria-pressed") === "false" ? { ok: true } : undefined;
			})()`,
		);
		if (paneBAfter.ok !== true) throw new Error("浏览器 B 取消收藏后星标没有熄灭");

		// —— 4. 浏览器 A 刷新：看到浏览器 B 的取消 ——
		await openApp(SESSION_A);
		await openConversation(SESSION_A);
		await openModelPane(SESSION_A);
		const paneAAfter = await waitFor(SESSION_A, modelPaneExpr());
		if (paneAAfter.ok !== true) throw new Error(`浏览器 A 刷新后模型页没有打开：${JSON.stringify(paneAAfter)}`);
		const rowAAfter = paneAAfter.rows.find((row) => row.key === target);
		if (rowAAfter === undefined) throw new Error(`浏览器 A 刷新后模型页里没有 ${target}`);
		if (rowAAfter.favorite !== false) throw new Error(`浏览器 A 刷新后 ${target} 仍显示已收藏（本地缓存没有让位给服务端）`);
		ab(SESSION_A, ["screenshot", AFTER_REMOVE_SHOT]);
		console.log("[e2e] 浏览器 A 刷新后看到浏览器 B 的取消收藏");
	} finally {
		// 恢复收藏列表；删除浏览器 A/B 新建的会话。
		if (openedA) {
			try {
				evalResult(SESSION_A, `localStorage.removeItem("stella.model-favorites"); "ok"`);
			} catch {
				/* 浏览器已关闭时忽略 */
			}
			try {
				const restored = evalJson(SESSION_A, putFavoritesExpr(beforeFavorites));
				if (restored.ok === true) {
					console.log(`[e2e] 已恢复原收藏：${restored.favorites.join(", ") || "（空）"}`);
				} else {
					console.warn(`[e2e] 恢复收藏失败：${JSON.stringify(restored)}`);
				}
			} catch (error) {
				console.warn(`[e2e] 恢复收藏失败：${error instanceof Error ? error.message : String(error)}`);
			}
			try {
				const after = evalJson(SESSION_A, conversationIdsExpr());
				const created = after.ok === true ? after.ids.filter((id) => !beforeIds.includes(id)) : [];
				if (created.length > 0) {
					evalJson(SESSION_A, deleteConversationsExpr(created));
					console.log(`[e2e] 已删除测试会话：${created.join(", ")}`);
				}
			} catch (error) {
				console.warn(`[e2e] 清理会话失败：${error instanceof Error ? error.message : String(error)}`);
			}
		}
	}
}

main().catch((error) => {
	console.error(`[e2e] 失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`);
	process.exitCode = 1;
});
