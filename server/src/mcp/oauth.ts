/**
 * MCP 的 OAuth：凭据存储、刷新互斥、登录的两半流程。
 *
 * 与 pi 的差别只有一处：pi 是 CLI，只能起 loopback 回调；Stella 是常驻 Web 服务，主路径是
 * 自己的 https 回调路由 `/api/mcp/oauth/callback`，`redirectUrl` 由调用方（api 层）按可信
 * 反代头推导。loopback 与"粘贴重定向 URL"保留为兜底，做法与 pi 相同。
 *
 * 两半流程之间要留住第一半的结果（PKCE verifier、DCR 注册的 client、redirect URI），
 * 所以 `start()` 把它存进 pending 表，`complete()` 按 `state` 取回。`state` 一次性、
 * 十分钟过期、每台 server 同时只允许一个挂起登录。
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { McpServerEntry } from "./config.js";
import {
	type McpAuthorizationResponse,
	type McpOAuthServerStore,
	type McpOAuthSettings,
	type McpOAuthState,
	completeMcpSignIn,
	McpRefreshLockBusyError,
	startMcpSignIn,
} from "@earendil-works/pi-mcp/oauth";

/** 挂起登录的有效期。 */
const PENDING_TTL_MS = 10 * 60_000;

/** 交给 `createMcpAuthProvider` 的应用身份。 */
export const MCP_CLIENT_NAME = "Stella";

interface PendingSignIn {
	readonly name: string;
	readonly serverUrl: string;
	readonly redirectUrl: string;
	readonly challenge: Parameters<typeof startMcpSignIn>[0]["challenge"];
	readonly authorization: Extract<Awaited<ReturnType<typeof startMcpSignIn>>, { kind: "redirect" }>;
	readonly expiresAt: number;
}

/** 从有效配置里取 pi-mcp 的 OAuth 设置。 */
export function oauthSettings(entry: McpServerEntry): McpOAuthSettings {
	if (entry.kind !== "http") return {};
	const oauth = entry.config.oauth;
	if (oauth === undefined) return {};
	const metadata = oauth.authServerMetadataUrl;
	return {
		...(oauth.clientId === undefined ? {} : { clientId: oauth.clientId }),
		...(oauth.clientSecret === undefined ? {} : { clientSecret: oauth.clientSecret }),
		...(oauth.scope === undefined ? {} : { scope: oauth.scope }),
		...(oauth.clientName === undefined ? {} : { clientName: oauth.clientName }),
		...(oauth.clientRegistration === undefined ? {} : { clientRegistration: oauth.clientRegistration }),
		...(metadata === undefined ? {} : { authServerMetadataUrl: new URL(String(metadata)) }),
	};
}

/**
 * 这台 server 会不会走 OAuth：HTTP 且没有直接给 `Authorization` 头。
 *
 * 与 pi 一致：没配 `oauth` 字段也算——服务端 401 时由 DCR 现注册客户端。配了
 * `Authorization` 头则视为自带令牌，不参与 OAuth。
 */
export function usesOAuth(entry: McpServerEntry): boolean {
	if (entry.kind !== "http") return false;
	const headers = entry.config.headers ?? {};
	return !Object.keys(headers).some((key) => key.toLowerCase() === "authorization");
}

/**
 * `data/mcp-auth.json`：按 `命名空间|URL` 存每台 server 的 OAuth 状态（client 注册、
 * tokens、PKCE verifier）。文件权限 0600；写盘原子替换。
 *
 * 刷新锁是**进程内**的：Stella 单进程，不需要 pi 的跨进程文件锁。锁按 key 放在 store 上
 * （不是连接上），连接热替换时不会各持一把锁。
 */
export class McpCredentialStore {
	readonly #path: string;
	#states: Record<string, McpOAuthState> = {};
	readonly #locks = new Map<string, Promise<unknown>>();

	constructor(path: string) {
		this.#path = path;
	}

	get path(): string {
		return this.#path;
	}

	load(): void {
		try {
			const parsed: unknown = JSON.parse(readFileSync(this.#path, "utf8"));
			this.#states =
				typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
					? (parsed as Record<string, McpOAuthState>)
					: {};
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOENT") console.warn(`[stella] 读取 MCP 凭据失败，按未登录处理：${this.#path}`, error);
			this.#states = {};
		}
	}

	#key(name: string, serverUrl: string): string {
		return `mcp__${name.replace(/-/g, "_")}|${serverUrl}`;
	}

	#write(): void {
		mkdirSync(dirname(this.#path), { recursive: true });
		const temporary = `${this.#path}.tmp`;
		writeFileSync(temporary, `${JSON.stringify(this.#states, null, "\t")}\n`, { mode: 0o600 });
		renameSync(temporary, this.#path);
		try {
			chmodSync(this.#path, 0o600);
		} catch {
			// Windows 上 chmod 基本无效，忽略。
		}
	}

	/** 一台 server 的状态存取，交给 pi-mcp 的 OAuth 流程与 auth provider。 */
	forServer(name: string, serverUrl: string): McpOAuthServerStore {
		const key = this.#key(name, serverUrl);
		return {
			load: () => this.#states[key],
			save: (state) => {
				this.#states[key] = state;
				this.#write();
			},
			withRefreshLock: <T>(fn: () => Promise<T>): Promise<T> => this.#withLock(key, fn),
		};
	}

	async #withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
		const previous = this.#locks.get(key) ?? Promise.resolve();
		const run = previous.then(fn, fn);
		this.#locks.set(
			key,
			run.catch(() => undefined),
		);
		try {
			return await run;
		} finally {
			if (this.#locks.get(key) === run) this.#locks.delete(key);
		}
	}

	/** 是否存过 tokens；给状态展示与"是不是需要登录"的判断用。 */
	hasTokens(name: string, serverUrl: string): boolean {
		return this.#states[this.#key(name, serverUrl)]?.tokens !== undefined;
	}

	remove(name: string, serverUrl: string): boolean {
		const key = this.#key(name, serverUrl);
		if (!(key in this.#states)) return false;
		delete this.#states[key];
		this.#write();
		return true;
	}
}

/** 登录的两半流程与挂起表。 */
export class McpSignInBroker {
	readonly #credentials: McpCredentialStore;
	readonly #lookup: (name: string) => McpServerEntry | undefined;
	readonly #pending = new Map<string, PendingSignIn>();
	readonly #byServer = new Map<string, string>();

	constructor(credentials: McpCredentialStore, lookup: (name: string) => McpServerEntry | undefined) {
		this.#credentials = credentials;
		this.#lookup = lookup;
	}

	/** 第一半：刷新已有 tokens，或给出要用户打开的授权链接。 */
	async start(
		name: string,
		redirectUrl: string,
	): Promise<{ kind: "authorized" } | { kind: "redirect"; url: string; expiresAt: number }> {
		const entry = this.#lookup(name);
		if (entry === undefined) throw new Error(`未知的 MCP server：${name}`);
		if (entry.kind !== "http" || entry.config.url === undefined) {
			throw new Error(`${name} 不是 HTTP server，无法使用 OAuth`);
		}
		this.#sweep();
		// 同一台 server 只留一个挂起登录：新的登录覆盖旧的。
		const previous = this.#byServer.get(name);
		if (previous !== undefined) this.#pending.delete(previous);

		const options = {
			serverUrl: entry.config.url,
			store: this.#credentials.forServer(name, entry.config.url),
			settings: oauthSettings(entry),
			clientName: MCP_CLIENT_NAME,
			redirectUrl,
		};
		const started = await startMcpSignIn(options);
		if (started.kind === "authorized") return { kind: "authorized" };
		const expiresAt = Date.now() + PENDING_TTL_MS;
		this.#pending.set(started.state, { name, serverUrl: options.serverUrl, redirectUrl, challenge: undefined, authorization: started, expiresAt });
		this.#byServer.set(name, started.state);
		return { kind: "redirect", url: started.authorizationUrl, expiresAt };
	}

	/** 第二半：按回调里的 `state` 找回挂起登录并换 token。 */
	async complete(state: string, response: McpAuthorizationResponse): Promise<string> {
		this.#sweep();
		const pending = this.#pending.get(state);
		if (pending === undefined) throw new Error("登录已过期或已使用，请重新发起登录");
		this.#pending.delete(state);
		if (this.#byServer.get(pending.name) === state) this.#byServer.delete(pending.name);

		const entry = this.#lookup(pending.name);
		if (entry === undefined) throw new Error(`${pending.name} 已不在配置里`);
		const store = this.#credentials.forServer(pending.name, pending.serverUrl);
		await completeMcpSignIn({
			serverUrl: pending.serverUrl,
			store,
			settings: oauthSettings(entry),
			clientName: MCP_CLIENT_NAME,
			redirectUrl: pending.redirectUrl,
			authorization: pending.authorization,
			response,
		});
		return pending.name;
	}

	/** 是否有挂起登录；面板据此显示"等待授权"。 */
	hasPending(name: string): boolean {
		this.#sweep();
		return this.#byServer.has(name);
	}

	cancel(name: string): void {
		const state = this.#byServer.get(name);
		if (state === undefined) return;
		this.#byServer.delete(name);
		this.#pending.delete(state);
	}

	#sweep(): void {
		const now = Date.now();
		for (const [state, pending] of this.#pending) {
			if (pending.expiresAt <= now) {
				this.#pending.delete(state);
				if (this.#byServer.get(pending.name) === state) this.#byServer.delete(pending.name);
			}
		}
	}
}

/** 刷新锁被别的流程占着时，转成可读的中文错误。 */
export function describeOAuthError(error: unknown): string {
	if (error instanceof McpRefreshLockBusyError) return "另一个刷新正在进行，稍后重试";
	return error instanceof Error ? error.message : String(error);
}
