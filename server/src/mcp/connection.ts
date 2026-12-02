/**
 * 一台 MCP server 的连接与状态机。
 *
 * ```text
 * disabled ──启用──▶ connecting ──▶ connected ──关闭/断线──▶ disconnected ──调用──▶ connecting
 *                         ├── 401 且无法刷新 ──▶ needs-auth ──登录──▶ connecting
 *                         └── 启动/握手失败 ──▶ failed ──再调用（退避后）──▶ connecting
 * ```
 *
 * 连接是**进程级**的：所有会话共用一份，创建代价（`npx` 冷启动）只付一次。状态与错误只
 * 出现在 `manage`、面板与日志里，**不进系统提示词**（见 ADR-0025 的缓存一节）。
 *
 * 代次（`#generation`）用来处理热加载竞态：旧连接的握手回来时如果代次已经变了，直接丢弃，
 * 不许它覆盖新连接的状态或工具表。
 */
import { pathToFileURL } from "node:url";
import type { AuthProvider } from "@earendil-works/pi-mcp";
import {
	McpAuthRequiredError,
	McpClient,
	StdioTransport,
	StreamableHttpTransport,
	type CallToolResult,
	type ListResourceTemplatesResult,
	type ListResourcesResult,
	type ReadResourceResult,
	type Tool as McpTool,
} from "@earendil-works/pi-mcp";
import {
	McpOAuthAuthorizationRequiredError,
	createMcpAuthProvider,
	type OAuthChallenge,
} from "@earendil-works/pi-mcp/oauth";
import type { McpServerEntry } from "./config.js";
import { oauthSettings, usesOAuth } from "./oauth.js";

export type McpConnectionState =
	| "disabled"
	| "starting"
	| "connecting"
	| "connected"
	| "needs-auth"
	| "failed"
	| "disconnected";

/** 失败后多久才允许自动重试，避免每次查看状态都去 spawn 一个进程。 */
const RETRY_AFTER_MS = 10_000;
/** stderr 保留尾部字节数，供错误信息使用。 */
const STDERR_TAIL_BYTES = 2_048;

export interface McpConnectionOptions {
	readonly entry: McpServerEntry;
	/** 传给 server 的 root（`roots` 能力）：进程级工作区。 */
	readonly rootDir: string;
	readonly log: (level: "info" | "warn" | "error", message: string) => void;
	/** 工具表变化（连上、`tools/list_changed`、断线）。 */
	readonly onTools: (connection: McpServerConnection) => void;
	/** 状态或错误变化。 */
	readonly onChange: (connection: McpServerConnection) => void;
	/** 新建 auth provider；不支持的 server 返回 undefined。 */
	readonly authFor: (
		entry: McpServerEntry,
		onChallenge: (challenge: OAuthChallenge) => void,
	) => AuthProvider | undefined;
}

export class McpServerConnection {
	readonly entry: McpServerEntry;
	state: McpConnectionState;
	error: string | undefined;
	tools: readonly McpTool[] = [];
	instructions: string | undefined;
	hasResources = false;
	challenge: OAuthChallenge | undefined;

	readonly #options: McpConnectionOptions;
	#client: McpClient | undefined;
	#stderr = "";
	#opening: Promise<void> | undefined;
	#generation = 0;
	#lastFailureAt = 0;
	#closed = false;

	constructor(options: McpConnectionOptions) {
		this.#options = options;
		this.entry = options.entry;
		this.state = options.entry.enabled ? "starting" : "disabled";
	}

	get name(): string {
		return this.entry.name;
	}

	get namespace(): string {
		return this.entry.namespace;
	}

	/** 系统提示词段里的简介：配置的 `description` 优先，缺省用连接后 `instructions` 首行。 */
	get summary(): string | undefined {
		if (this.entry.description !== undefined) return this.entry.description;
		const text = this.instructions?.trim();
		if (text === undefined || text.length === 0) return undefined;
		return (text.split("\n", 1)[0] ?? "").trim();
	}

	/** 连上（或复用已有连接）；失败抛错，状态留在 `failed` / `needs-auth`。 */
	async ready(signal?: AbortSignal): Promise<void> {
		if (this.#closed) throw new Error("MCP 连接已关闭");
		if (this.state === "disabled") throw new Error(`${this.name} 已在配置里禁用`);
		if (this.#isConnected()) return;
		if (this.#opening !== undefined) {
			await this.#opening;
			if (this.#isConnected()) return;
		}
		const state = this.state as McpConnectionState;
		if ((state === "failed" || state === "disconnected") && Date.now() - this.#lastFailureAt < RETRY_AFTER_MS) {
			throw new Error(this.error ?? `${this.name} 尚未连接`);
		}
		if (this.#opening !== undefined) return;
		this.#opening = this.#open(signal).finally(() => {
			this.#opening = undefined;
		});
		await this.#opening;
		if (!this.#isConnected()) throw new Error(this.error ?? `${this.name} 尚未连接`);
	}

	/** 强制重连：跳过失败退避（登录完成、面板手动重试都用它）。 */
	async reconnect(): Promise<void> {
		this.#lastFailureAt = 0;
		await this.close();
		await this.ready();
	}

	async close(): Promise<void> {
		this.#generation++;
		const client = this.#client;
		this.#client = undefined;
		this.tools = [];
		if (client !== undefined) await client.close().catch(() => undefined);
		this.#setState(this.entry.enabled ? "disconnected" : "disabled");
	}

	/** 永久关闭（宿主退出时）：之后不再自动重连。 */
	async dispose(): Promise<void> {
		this.#closed = true;
		await this.close();
	}

	async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
		await this.ready(signal);
		const client = this.#require();
		return client.callTool(name, args, { ...this.#request(signal) });
	}

	async listResources(cursor: string | undefined, signal?: AbortSignal): Promise<ListResourcesResult> {
		await this.ready(signal);
		const client = this.#require();
		return cursor === undefined
			? client.listResourcesPage(undefined, this.#request(signal))
			: client.listResourcesPage(cursor, this.#request(signal));
	}

	async listResourceTemplates(
		cursor: string | undefined,
		signal?: AbortSignal,
	): Promise<ListResourceTemplatesResult> {
		await this.ready(signal);
		const client = this.#require();
		return client.listResourceTemplatesPage(cursor, this.#request(signal));
	}

	async readResource(uri: string, signal?: AbortSignal): Promise<ReadResourceResult> {
		await this.ready(signal);
		const client = this.#require();
		return client.readResource(uri, this.#request(signal));
	}

	#request(signal: AbortSignal | undefined): { timeoutMs: number; signal?: AbortSignal } {
		return { timeoutMs: this.entry.timeoutMs, ...(signal === undefined ? {} : { signal }) };
	}

	/** 状态可能被 await 之间的连接动作改掉，用方法读，别让类型收窄骗人。 */
	#isConnected(): boolean {
		return this.state === "connected";
	}

	#require(): McpClient {
		const client = this.#client;
		if (client === undefined || !this.#isConnected()) {
			throw new Error(`${this.name} 尚未连接`);
		}
		return client;
	}

	#setState(state: McpConnectionState, error?: string): void {
		this.state = state;
		this.error = error;
		this.#options.onChange(this);
	}

	async #open(signal?: AbortSignal): Promise<void> {
		const generation = ++this.#generation;
		this.#stderr = "";
		this.#setState("connecting");
		const client = new McpClient({
			name: "stella",
			version: "0",
			roots: [{ uri: pathToFileURL(this.#options.rootDir).href, name: "workspace" }],
		});
		try {
			const transport =
				this.entry.kind === "stdio"
					? new StdioTransport({
							command: this.entry.config.command,
							args: this.entry.config.args ?? [],
							...(this.entry.config.cwd === undefined ? {} : { cwd: this.entry.config.cwd }),
							...(this.entry.config.env === undefined ? {} : { env: this.entry.config.env }),
							inheritEnv: true,
							onStderr: (chunk) => {
								this.#stderr = `${this.#stderr}${chunk}`.slice(-STDERR_TAIL_BYTES);
							},
						})
					: new StreamableHttpTransport({
							url: this.entry.config.url,
							...(this.entry.config.headers === undefined ? {} : { headers: this.entry.config.headers }),
							...(usesOAuth(this.entry)
								? {
										authProvider: this.#options.authFor(this.entry, (challenge) => {
											this.challenge = challenge;
										}),
									}
								: {}),
						});
			await withTimeout(client.connect(transport), this.entry.timeoutMs, `${this.name} 连接超时`);
			if (generation !== this.#generation) {
				await client.close().catch(() => undefined);
				return;
			}
			this.#client = client;
			client.onClose(() => {
				if (generation !== this.#generation) return;
				this.#client = undefined;
				this.tools = [];
				this.#setState("disconnected");
				this.#options.onTools(this);
			});
			client.onNotification("notifications/tools/list_changed", () => {
				void this.#refreshTools(generation);
			});
			const tools = await client.listTools(this.#request(signal));
			if (generation !== this.#generation) return;
			this.tools = tools;
			this.instructions = client.instructions;
			this.hasResources = client.serverCapabilities?.resources !== undefined;
			this.#setState("connected");
			this.#options.onTools(this);
			this.#options.log(
				"info",
				`[stella] mcp ${this.name} 已连接（${tools.length} 个工具${this.hasResources ? "，有资源" : ""}）`,
			);
		} catch (error) {
			if (generation !== this.#generation) return;
			this.#client = undefined;
			this.#lastFailureAt = Date.now();
			const cancelled = signal?.aborted === true;
			if (cancelled) {
				this.#setState("disconnected");
				return;
			}
			if (error instanceof McpOAuthAuthorizationRequiredError || error instanceof McpAuthRequiredError) {
				this.#setState("needs-auth");
				this.#options.log("warn", `[stella] mcp ${this.name} 需要登录`);
				return;
			}
			const tail = this.#stderr.trim();
			const message = error instanceof Error ? error.message : String(error);
			this.#setState("failed", tail.length > 0 ? `${message}（stderr: ${firstLine(tail)}）` : message);
			this.#options.log("error", `[stella] mcp ${this.name} 连接失败：${this.error ?? message}`);
		}
	}

	async #refreshTools(generation: number): Promise<void> {
		const client = this.#client;
		if (client === undefined || generation !== this.#generation) return;
		try {
			const tools = await client.listTools({ timeoutMs: this.entry.timeoutMs });
			if (generation !== this.#generation) return;
			this.tools = tools;
			this.#options.onTools(this);
		} catch (error) {
			this.#options.log("warn", `[stella] mcp ${this.name} 刷新工具失败：${describe(error)}`);
		}
	}
}

function firstLine(text: string): string {
	return text.split("\n", 1)[0] ?? text;
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** `promise` 超过 `ms` 毫秒就 reject；超时后由调用方关闭底层传输。 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => reject(new Error(message)), ms);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

/** 给连接表用：这台 server 会不会走 OAuth（透传，避免调用方再引 oauth.ts）。 */
export { usesOAuth, oauthSettings };
