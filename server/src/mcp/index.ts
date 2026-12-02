/**
 * MCP 运行时：配置、连接池、系统提示词段、工具挂载、OAuth。
 *
 * 三条与 pi 不同的关键决定（理由见 ADR-0025）：
 *
 * 1. **一个聚合扩展 `stella-mcp`**，不是每台 server 一个扩展。会话创建时把 `extensions` 解析
 *    成对象，后安装的扩展名对已有会话不可见；只有名字固定的聚合扩展能靠同名
 *    `registry.install` 原地替换来热更新。
 * 2. **连接是进程级共享的**：一台 server 一个连接，所有会话复用。
 * 3. **段每次请求重渲染，只由配置与简介决定**：状态、错误、工具数都不进系统提示词，
 *    避免连接抖动反复击穿前缀缓存。
 */
import { appendFileSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	defineExtension,
	hook,
	section,
	ToolTask,
	type Extension,
	type Registry,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { createMcpAuthProvider, type OAuthChallenge } from "@earendil-works/pi-mcp/oauth";
import type { McpOutputSaver } from "@earendil-works/pi-mcp";
import { mcpPrompt } from "../prompt/mcp.js";
import { McpServerConnection, type McpConnectionState } from "./connection.js";
import type { McpConfig, McpServerEntry } from "./config.js";
import { McpCredentialStore, McpSignInBroker, oauthSettings } from "./oauth.js";
import {
	LIST_MCP_RESOURCES_TOOL,
	LIST_MCP_RESOURCE_TEMPLATES_TOOL,
	READ_MCP_RESOURCE_TOOL,
	createMcpResourceTools,
} from "./resources.js";
import { McpConfigStore } from "./store.js";
import { createMcpTools } from "./tools.js";

/** 扩展名：固定不变，热更新靠同名 reinstall。 */
export const MCP_EXTENSION_NAME = "stella-mcp";
/** 系统提示词段名。 */
export const MCP_SERVERS_SECTION = "mcp_servers";
/** 段总长与单条简介上限，照抄 pi。 */
const MAX_SECTION_CHARS = 4096;
const MAX_DESCRIPTION_CHARS = 250;
/** 日志轮转阈值。 */
const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** 发现类调用等 server 连上的上限。 */
const READY_TIMEOUT_MS = 15_000;

export interface McpRuntimeOptions {
	readonly configPath: string;
	readonly authPath: string;
	readonly logPath: string;
	/** 全文与二进制落盘目录。 */
	readonly outputDir: string;
	/** 传给 server 的 root（`roots` 能力）与日志里的路径基准。 */
	readonly rootDir: string;
	readonly dataDir: string;
	readonly env?: NodeJS.ProcessEnv;
}

/** 面板与 `manage` 用的一台 server 的状态快照。 */
export interface McpServerStatus {
	readonly name: string;
	readonly namespace: string;
	readonly state: McpConnectionState;
	readonly enabled: boolean;
	readonly tools: number;
	readonly resources: boolean;
	readonly needsSignIn: boolean;
	readonly description?: string;
	readonly error?: string;
}

export class McpRuntime {
	readonly #options: McpRuntimeOptions;
	readonly #store: McpConfigStore;
	readonly #credentials: McpCredentialStore;
	readonly #signIn: McpSignInBroker;
	readonly #connections = new Map<string, McpServerConnection>();
	/** 工具名 → 所属 server，reinstall 之间保持稳定，脚本里记下的名字不会换含义。 */
	readonly #owners = new Map<string, string>();
	#registry: Registry | undefined;
	#rebuildTimer: NodeJS.Timeout | undefined;
	#closed = false;

	constructor(options: McpRuntimeOptions) {
		this.#options = options;
		this.#store = new McpConfigStore(options.configPath, options.dataDir, options.env ?? process.env);
		this.#credentials = new McpCredentialStore(options.authPath);
		this.#signIn = new McpSignInBroker(this.#credentials, (name) =>
			this.#store.config.entries.find((entry) => entry.name === name),
		);
	}

	get configPath(): string {
		return this.#options.configPath;
	}

	get logPath(): string {
		return this.#options.logPath;
	}

	get config(): McpConfig {
		return this.#store.config;
	}

	get credentials(): McpCredentialStore {
		return this.#credentials;
	}

	/** 是否有任何启用的 server。 */
	get hasServers(): boolean {
		return this.config.entries.some((entry) => entry.enabled);
	}

	/** 装扩展、读配置、起后台连接、开始监听。 */
	start(registry: Registry): void {
		this.#registry = registry;
		this.#credentials.load();
		this.#store.load();
		this.#syncConnections();
		this.#publish();
		for (const connection of this.#connections.values()) {
			if (connection.entry.enabled) void connection.ready().catch(() => undefined);
		}
		this.#store.start(() => this.#reload());
	}

	/** 已配置 server 的状态快照，按名字母序。 */
	list(): McpServerStatus[] {
		return this.config.entries.map((entry) => {
			const connection = this.#connections.get(entry.name);
			return {
				name: entry.name,
				namespace: entry.namespace,
				state: connection?.state ?? (entry.enabled ? "starting" : "disabled"),
				enabled: entry.enabled,
				tools: connection?.tools.length ?? 0,
				resources: connection?.hasResources ?? false,
				needsSignIn:
					connection?.state === "needs-auth" || this.#signIn.hasPending(entry.name),
				...(entry.description === undefined ? {} : { description: entry.description }),
				...(connection?.error === undefined ? {} : { error: connection.error }),
			};
		});
	}

	/**
	 * 等 server 连上，供 codemode 的发现调用与 resources 工具使用。
	 *
	 * `"all"` = 所有启用的 server；数组 = 脚本里点名的命名空间。失败不阻塞调用方：
	 * 脚本照常运行，缺的工具体现在结果里，原因进日志。
	 */
	async ready(scope: "all" | readonly string[], signal?: AbortSignal): Promise<void> {
		const targets = [...this.#connections.values()].filter((connection) => {
			if (!connection.entry.enabled) return false;
			if (scope === "all") return true;
			return scope.some(
				(name) =>
					connection.namespace === name ||
					connection.namespace.startsWith(name) ||
					connection.name === name,
			);
		});
		if (targets.length === 0) return;
		const deadline = AbortSignal.timeout(READY_TIMEOUT_MS);
		const combined = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
		await Promise.allSettled(targets.map((connection) => connection.ready(combined)));
	}

	/** OAuth 第一半：返回要用户打开的授权链接。 */
	async login(
		name: string,
		redirectUrl: string,
	): Promise<{ kind: "authorized" } | { kind: "redirect"; url: string }> {
		const result = await this.#signIn.start(name, redirectUrl);
		if (result.kind === "authorized") {
			this.#reconnect(name);
			return { kind: "authorized" };
		}
		return { kind: "redirect", url: result.url };
	}

	/** OAuth 第二半：换 token 并重连该 server。 */
	async completeLogin(
		state: string,
		response: { code: string; state: string; iss?: string },
	): Promise<string> {
		const name = await this.#signIn.complete(state, response);
		this.#reconnect(name);
		return name;
	}

	hasPendingLogin(name: string): boolean {
		return this.#signIn.hasPending(name);
	}

	logout(name: string): boolean {
		const entry = this.config.entries.find((candidate) => candidate.name === name);
		if (entry === undefined) return false;
		const url = entry.kind === "http" ? entry.config.url : undefined;
		const removed = url === undefined ? false : this.#credentials.remove(name, url);
		this.#signIn.cancel(name);
		this.#reconnect(name);
		return removed;
	}

	/** 面板开关：写回 `mcp.json` 并重连。 */
	setEnabled(name: string, enabled: boolean): boolean {
		if (!this.#store.updateEnabled(name, enabled)) return false;
		this.#reload();
		return true;
	}

	/** 停掉热加载（宿主开始关闭时先调，避免关闭中又连上新 server）。 */
	pause(): void {
		this.#store.stop();
	}

	async close(): Promise<void> {
		this.#closed = true;
		if (this.#rebuildTimer !== undefined) clearTimeout(this.#rebuildTimer);
		this.#rebuildTimer = undefined;
		this.#store.stop();		await Promise.allSettled([...this.#connections.values()].map((connection) => connection.dispose()));
		this.#connections.clear();
	}

	/** 全文/二进制落盘：`<data>/mcp-output/`，0600，`data/` 已被 Git 忽略。 */
	saveOutput: McpOutputSaver = async (data, extension) => {
		mkdirSync(this.#options.outputDir, { recursive: true });
		const name = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}${extension}`;
		const path = join(this.#options.outputDir, name);
		writeFileSync(path, data, { mode: 0o600 });
		return path;
	};

	// —— 配置与连接 ——

	#reload(): void {
		if (this.#closed) return;
		this.#syncConnections();
		this.#publish();
		for (const connection of this.#connections.values()) {
			if (connection.entry.enabled && connection.state !== "connected") {
				void connection.ready().catch(() => undefined);
			}
		}
	}

	/** 按名字对齐连接：配置变了就重建那一台，其余保持原连接。 */
	#syncConnections(): void {
		const entries = this.config.entries;
		const wanted = new Map(entries.map((entry) => [entry.name, entry]));
		for (const [name, connection] of this.#connections) {
			const entry = wanted.get(name);
			if (entry !== undefined && signature(entry) === signature(connection.entry)) continue;
			this.#connections.delete(name);
			for (const [toolName, owner] of this.#owners) {
				if (owner === name) this.#owners.delete(toolName);
			}
			void connection.dispose();
		}
		for (const entry of entries) {
			if (this.#connections.has(entry.name)) continue;
			this.#connections.set(
				entry.name,
				new McpServerConnection({
					entry,
					rootDir: this.#options.rootDir,
					log: (level, message) => this.#log(level, message),
					onTools: () => this.#scheduleRebuild(),
					onChange: () => undefined,
					authFor: (serverEntry, onChallenge) => this.#authFor(serverEntry, onChallenge),
				}),
			);
		}
	}

	#scheduleRebuild(): void {
		if (this.#rebuildTimer !== undefined || this.#closed) return;
		this.#rebuildTimer = setTimeout(() => {
			this.#rebuildTimer = undefined;
			if (!this.#closed) this.#publish();
		}, 0);
	}

	/**
	 * 立即把待发布的工具装进注册表。codemode 的工具表在脚本启动时定格，
	 * 所以等完连接之后必须保证注册表已经是最新的，否则脚本会因为工具"还没到"而报错。
	 */
	#flushRebuild(): void {
		if (this.#rebuildTimer === undefined) return;
		clearTimeout(this.#rebuildTimer);
		this.#rebuildTimer = undefined;
		if (!this.#closed) this.#publish();
	}

	/** 重建并安装聚合扩展（工具表变化时调用）。 */
	#publish(): void {
		const registry = this.#registry;
		if (registry === undefined || this.#closed) return;
		registry.install(this.#extension());
	}

	#extension(): Extension {
		const connections = [...this.#connections.values()].sort((left, right) =>
			left.entry.name.localeCompare(right.entry.name),
		);
		const tools: ToolRegistration[] = [];
		for (const connection of connections) {
			if (connection.state !== "connected") continue;
			for (const tool of createMcpTools(connection, {
				isTaken: (name) => this.#isTaken(name, connection.name),
				saveOutput: this.saveOutput,
				readResourceTool: READ_MCP_RESOURCE_TOOL,
			})) {
				tools.push(tool);
				this.#owners.set(tool.name, connection.name);
			}
		}
		if (connections.some((connection) => connection.state === "connected" && connection.hasResources)) {
			tools.push(
				...createMcpResourceTools({
					connections: () => [...this.#connections.values()].filter((connection) => connection.hasResources),
					saveOutput: this.saveOutput,
				}),
			);
		}
		const instructions = connections
			.map((connection) => connection.instructions?.trim())
			.filter((text): text is string => text !== undefined && text.length > 0)
			.join("\n\n");
		return defineExtension({
			name: MCP_EXTENSION_NAME,
			...(connections.length === 0
				? {}
				: {
						namespace: {
							name: "mcp",
							description: "Tools of the configured MCP servers.",
							...(instructions.length === 0 ? {} : { instructions: instructions.slice(0, 4000) }),
						},
					}),
			tools,
			sections: [section(MCP_SERVERS_SECTION, () => this.#section())],
			hooks: [
				hook(ToolTask, {
					beforeTool: async (call, _api, context) => {
						await this.#waitForTools(call.name, call.arguments, context.abortSignal);
						return undefined;
					},
				}),
			],
		});
	}

	#isTaken(name: string, owner: string): boolean {
		const existing = this.#owners.get(name);
		return existing !== undefined && existing !== owner;
	}

	/**
	 * 段的渲染：只列启用的 server，按名字母序，超限砍末尾并补省略行。
	 * 与 pi 的差异只剩「不写连接状态」。
	 */
	#section(): string | undefined {
		const listed = [...this.#connections.values()]
			.filter((connection) => connection.entry.enabled)
			.sort((left, right) => left.entry.name.localeCompare(right.entry.name));
		if (listed.length === 0) return undefined;
		const line = (index: number, summary: string | undefined): string =>
			mcpPrompt.system.serverLine({ namespace: listed[index]!.namespace, ...(summary === undefined ? {} : { summary }) });
		const size = (kept: number): number =>
			[
				mcpPrompt.system.intro,
				...listed.slice(0, kept).map((_connection, index) => line(index, undefined)),
				...(listed.length > kept ? [mcpPrompt.system.omitted(listed.length - kept)] : []),
			].join("\n").length;
		let kept = listed.length;
		while (kept > 0 && size(kept) > MAX_SECTION_CHARS) kept--;
		const perServer =
			kept === 0 ? 0 : Math.min(MAX_DESCRIPTION_CHARS, Math.floor((MAX_SECTION_CHARS - size(kept)) / kept) - 2);
		const lines = listed.slice(0, kept).map((connection, index) => {
			const summary = connection.summary;
			return line(index, perServer <= 0 || summary === undefined ? undefined : truncate(summary, perServer));
		});
		return [
			mcpPrompt.system.intro,
			...lines,
			...(listed.length > kept ? [mcpPrompt.system.omitted(listed.length - kept)] : []),
		].join("\n");
	}

	/**
	 * 执行前等 server 连上。
	 *
	 * codemode 的工具表在脚本启动时定格（`searchTools()`、`ALL_TOOLS`、`describeTool()` 都读那份
	 * 快照），所以脚本用发现类全局时必须等**全部** server，否则模型会得到"没有这个工具"的错误
	 * 答案；脚本里点名 `mcp__<server>` 时只等那几台。resources 三个工具等全部。
	 */
	async #waitForTools(
		toolName: string,
		args: Record<string, unknown> | undefined,
		signal: AbortSignal | undefined,
	): Promise<void> {
		if (toolName === CODEMODE_TOOL_NAME) {
			const code = typeof args?.["code"] === "string" ? (args["code"] as string) : "";
			// 先等连接，再把注册表刷到最新：脚本启动时会拍下工具表。
			if (/\b(searchTools|describeTool|describeNamespace|ALL_TOOLS)\b/.test(code)) {
				await this.ready("all", signal);
				this.#flushRebuild();
				return;
			}
			const mentioned = [...new Set([...code.matchAll(/mcp__[A-Za-z0-9_]+/g)].map((match) => match[0]))];
			if (mentioned.length > 0) await this.ready(mentioned, signal);
			this.#flushRebuild();
			return;
		}
		if (
			toolName === LIST_MCP_RESOURCES_TOOL ||
			toolName === LIST_MCP_RESOURCE_TEMPLATES_TOOL ||
			toolName === READ_MCP_RESOURCE_TOOL
		) {
			await this.ready("all", signal);
			this.#flushRebuild();
		}
	}

	#reconnect(name: string): void {
		const connection = this.#connections.get(name);
		if (connection === undefined) return;
		void connection.reconnect().catch(() => undefined);
	}

	#authFor(entry: McpServerEntry, onChallenge: (challenge: OAuthChallenge) => void) {
		if (entry.kind !== "http" || entry.config.url === undefined) return undefined;
		return createMcpAuthProvider({
			serverUrl: entry.config.url,
			store: this.#credentials.forServer(entry.name, entry.config.url),
			settings: () => oauthSettings(entry),
			clientName: "Stella",
			onChallenge,
		});
	}

	#log(level: "info" | "warn" | "error", message: string): void {
		const line = `${new Date().toISOString()} ${level} ${message}`;
		if (level === "error") console.error(message);
		else if (level === "warn") console.warn(message);
		else console.info(message);
		try {
			mkdirSync(dirname(this.#options.logPath), { recursive: true });
			try {
				if (statSync(this.#options.logPath).size > MAX_LOG_BYTES) {
					renameSync(this.#options.logPath, `${this.#options.logPath}.1`);
				}
			} catch {
				// 文件还不存在。
			}
			appendFileSync(this.#options.logPath, `${line}\n`, { mode: 0o600 });
		} catch {
			// 日志写失败不影响运行。
		}
	}
}

function signature(entry: McpServerEntry): string {
	return JSON.stringify(entry);
}

function truncate(text: string, max: number): string {
	if (text.length <= max) return text;
	return max <= 1 ? "" : `${text.slice(0, max - 1).trimEnd()}…`;
}
