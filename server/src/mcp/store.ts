/**
 * `data/mcp.json` 的读写与热更新。
 *
 * 与 `StellaSettingsStore` 同一套做法：同步读取、目录级 `fs.watch` + 150ms 防抖、
 * 写盘走同目录临时文件 + rename。差别只有一处：MCP 文件**必须**容错到"保留上一份
 * 生效配置"——解析失败时把诊断带给调用方，但绝不把正在跑的 server 全部推倒。
 *
 * 这里是唯一的写者：Web 面板的启用开关与将来的任何写操作都走 `updateEnabled`，
 * 使 `mcp.json` 的内容只有一条写入路径。
 */
import { readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { EMPTY_MCP_CONFIG, parseMcpConfig, type McpConfig } from "./config.js";

/** 目录变化后的防抖，与技能目录一致。 */
const RELOAD_DEBOUNCE_MS = 150;

export class McpConfigStore {
	readonly #path: string;
	readonly #dataDir: string;
	readonly #env: NodeJS.ProcessEnv;
	#config: McpConfig = EMPTY_MCP_CONFIG;
	/** 上次成功解析的文本，用来跳过"写了但内容没变"的重复重连。 */
	#text: string | undefined;
	#watcher: FSWatcher | undefined;
	#timer: NodeJS.Timeout | undefined;

	constructor(path: string, dataDir: string, env: NodeJS.ProcessEnv = process.env) {
		this.#path = path;
		this.#dataDir = dataDir;
		this.#env = env;
	}

	get path(): string {
		return this.#path;
	}

	get config(): McpConfig {
		return this.#config;
	}

	/** 读一次；文件不存在时是空配置（MCP 是可选的）。 */
	load(): void {
		this.reload();
	}

	/**
	 * 重读并采纳。返回 `true` 表示内容确实变了（需要按新配置重连）；
	 * 解析失败时保留上一份配置，只更新诊断。
	 */
	reload(): boolean {
		let text: string;
		try {
			text = readFileSync(this.#path, "utf8");
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT") {
				const changed = this.#text !== undefined && this.#text !== "";
				this.#text = "";
				this.#config = EMPTY_MCP_CONFIG;
				return changed;
			}
			console.warn(`[stella] 读取 mcp.json 失败，继续使用当前值：${this.#path}`, error);
			return false;
		}
		const parsed = parseMcpConfig(text, this.#dataDir, this.#env);
		const changed = text !== this.#text;
		this.#text = text;
		// 解析出零条目且只有文件级错误时，保留上一份生效配置：一个手滑的逗号不该停掉所有 server。
		const broken = parsed.entries.length === 0 && parsed.issues.some((issue) => issue.name === undefined);
		if (broken && this.#config.entries.length > 0) {
			this.#config = { ...this.#config, issues: parsed.issues };
			return false;
		}
		this.#config = parsed;
		return changed;
	}

	/** 监听文件变化（监听目录，兼容编辑器替换文件）。 */
	start(onChange: () => void): void {
		if (this.#watcher !== undefined) return;
		const directory = dirname(this.#path);
		const name = basename(this.#path);
		try {
			this.#watcher = watch(directory, (_event, filename) => {
				if (filename !== null && filename !== name) return;
				if (this.#timer !== undefined) clearTimeout(this.#timer);
				this.#timer = setTimeout(() => {
					this.#timer = undefined;
					if (this.reload()) onChange();
				}, RELOAD_DEBOUNCE_MS);
			});
			this.#watcher.on("error", (error) => {
				console.warn(`[stella] 监听 mcp.json 失败，热更新停止：${this.#path}`, error);
			});
		} catch (error) {
			console.warn(`[stella] 无法监听 mcp.json（热更新不可用）：${this.#path}`, error);
		}
	}

	stop(): void {
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#watcher?.close();
		this.#watcher = undefined;
	}

	/**
	 * 改一台 server 的 `enabled`（面板用）。读-改-写，保留其余内容；成功后立即重读，
	 * 热更新由 `start` 的回调统一触发。
	 */
	updateEnabled(name: string, enabled: boolean): boolean {
		let raw: Record<string, unknown> = {};
		try {
			const parsed: unknown = JSON.parse(readFileSync(this.#path, "utf8"));
			if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
				raw = parsed as Record<string, unknown>;
			}
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOENT") {
				console.error(`[stella] mcp.json 无法解析，未写入：${this.#path}`, error);
				return false;
			}
		}
		const servers = raw["mcpServers"];
		if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
			console.error(`[stella] mcp.json 缺少 mcpServers，未写入：${this.#path}`);
			return false;
		}
		const entry = (servers as Record<string, unknown>)[name];
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
			return false;
		}
		(servers as Record<string, unknown>)[name] = {
			...(entry as Record<string, unknown>),
			enabled,
		};
		const temporary = `${this.#path}.tmp`;
		try {
			writeFileSync(temporary, `${JSON.stringify(raw, null, "\t")}\n`, "utf8");
			renameSync(temporary, resolve(this.#path));
		} catch (error) {
			console.error(`[stella] 写入 mcp.json 失败：${this.#path}`, error);
			return false;
		}
		this.reload();
		return true;
	}
}
