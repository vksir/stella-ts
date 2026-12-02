/**
 * `data/mcp.json` 的解析与校验。
 *
 * 形状与其它 MCP 客户端一致（`mcpServers`），可直接复制社区配置。校验交给
 * `@earendil-works/pi-mcp` 的 `validateMcpServerConfig`，本文件只补 Stella 的决定：
 *
 * - **`${VAR}` 展开**只作用于 `env` 的值、`headers` 的值与 `oauth.clientSecret`，来源是
 *   `.env`。`$$` 转义成字面 `$`。缺变量时整台 server 判无效，避免把空密钥发给远端。
 *   不实现 pi 的 `!command`（写配置的可能是模型，命令替换是第二个执行面）。
 * - **相对的 `cwd` 按数据目录解析**：MCP 连接是进程级的，没有会话级工作目录。
 * - **命名空间** = `mcp__<name>`（`-` 换成 `_`）。两台 server 归一后同名 → 报错，因为工具名
 *   会撞车（`pi-mcp` 的 `mcpNamespace` 也是这个规则）。
 * - 单台出错不影响其它 server：诊断逐条收集，交给 `manage` / 面板展示。
 */
import { isAbsolute, resolve } from "node:path";
import {
	validateMcpServerConfig,
	type McpHttpServerConfig,
	type McpStdioServerConfig,
} from "@earendil-works/pi-mcp";

/** 一台 server 的有效配置。 */
export type McpServerEntry = {
	readonly name: string;
	/** 工具名前缀，形如 `mcp__github`。 */
	readonly namespace: string;
	/** 配置里的 `description`，用于系统提示词段与搜索。 */
	readonly description?: string;
	readonly enabled: boolean;
	/** 每请求超时，毫秒。 */
	readonly timeoutMs: number;
} & (
	| { readonly kind: "stdio"; readonly config: McpStdioServerConfig & Record<string, unknown> }
	| { readonly kind: "http"; readonly config: McpHttpServerConfig & Record<string, unknown> }
);

/** 一条配置诊断：`name` 缺省表示文件级错误。 */
export interface McpConfigIssue {
	readonly name?: string;
	readonly message: string;
}

export interface McpConfig {
	/** 按名字母序，段与状态列表都按这个顺序。 */
	readonly entries: readonly McpServerEntry[];
	readonly issues: readonly McpConfigIssue[];
}

export const EMPTY_MCP_CONFIG: McpConfig = { entries: [], issues: [] };

/** server 名与工具名允许的字符，与 pi 一致。 */
const SERVER_NAME = /^[A-Za-z0-9_-]+$/;
/** `env` / `headers` 里 `oauth.clientSecret` 允许引用的变量名。 */
const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** 命名空间：`mcp__<name>`，`-` 归一成 `_`。 */
export function mcpNamespaceFor(name: string): string {
	return `mcp__${name.replace(/-/g, "_")}`;
}

/** 在 `env`、`headers`、`oauth.clientSecret` 上展开 `${VAR}`。 */
function expandValue(
	value: string,
	env: NodeJS.ProcessEnv,
): { readonly value: string } | { readonly error: string } {
	let missing: string | undefined;
	// `$$` 先换成哨兵，避免被当作变量前缀。
	const escaped = value.replace(/\$\$/g, "\u0000");
	const expanded = escaped.replace(VARIABLE, (_match, name: string) => {
		const resolved = env[name];
		if (resolved === undefined) {
			missing ??= name;
			return "";
		}
		return resolved;
	});
	if (missing !== undefined) return { error: `环境变量 ${missing} 未设置` };
	return { value: expanded.replace(/\u0000/g, "$") };
}

function expandRecord(
	record: Record<string, string>,
	env: NodeJS.ProcessEnv,
): { readonly record: Record<string, string> } | { readonly error: string } {
	const expanded: Record<string, string> = {};
	for (const [key, value] of Object.entries(record)) {
		const result = expandValue(value, env);
		if ("error" in result) return { error: `${key}: ${result.error}` };
		expanded[key] = result.value;
	}
	return { record: expanded };
}

/** 把超时（秒，pi 语义）换算成毫秒并夹在合理区间。 */
function timeoutMs(raw: unknown): number | undefined {
	if (raw === undefined) return 60_000;
	if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return undefined;
	return Math.min(600_000, Math.max(1_000, Math.round(raw * 1000)));
}

/**
 * 解析一份 `mcp.json` 文本。`dataDir` 用于解析相对的 `cwd` 与报错里的路径说明；
 * `env` 是 `${VAR}` 的来源（`.env` 已并入 `process.env`）。
 */
export function parseMcpConfig(text: string, dataDir: string, env: NodeJS.ProcessEnv): McpConfig {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		return { entries: [], issues: [{ message: `mcp.json 解析失败：${(error as Error).message}` }] };
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return { entries: [], issues: [{ message: "mcp.json 顶层必须是对象" }] };
	}
	const servers = (raw as Record<string, unknown>)["mcpServers"];
	if (servers === undefined) return EMPTY_MCP_CONFIG;
	if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
		return { entries: [], issues: [{ message: "mcpServers 必须是对象" }] };
	}

	const issues: McpConfigIssue[] = [];
	const entries: McpServerEntry[] = [];
	const namespaces = new Map<string, string>();

	for (const [name, value] of Object.entries(servers as Record<string, unknown>)) {
		if (!SERVER_NAME.test(name)) {
			issues.push({ name, message: "名字只能包含字母、数字、下划线与短横线" });
			continue;
		}
		const namespace = mcpNamespaceFor(name);
		const taken = namespaces.get(namespace);
		if (taken !== undefined) {
			issues.push({ name, message: `命名空间 ${namespace} 与 ${taken} 冲突（短横线与下划线视为相同）` });
			continue;
		}

		const validated = validateMcpServerConfig(name, value);
		if (validated.kind === "invalid") {
			issues.push({ name, message: validated.error });
			continue;
		}
		const timeout = timeoutMs(validated.config.timeout);
		if (timeout === undefined) {
			issues.push({ name, message: "timeout 必须是正数（秒）" });
			continue;
		}
		const description =
			typeof validated.config.description === "string" && validated.config.description.trim().length > 0
				? validated.config.description.trim()
				: undefined;
		const enabled = validated.config.enabled !== false;

		if (validated.kind === "stdio") {
			const envResult =
				validated.config.env === undefined
					? { record: undefined }
					: expandRecord(validated.config.env, env);
			if ("error" in envResult) {
				issues.push({ name, message: `env ${envResult.error}` });
				continue;
			}
			const cwd =
				typeof validated.config.cwd === "string" && validated.config.cwd.length > 0
					? isAbsolute(validated.config.cwd)
						? validated.config.cwd
						: resolve(dataDir, validated.config.cwd)
					: undefined;
			namespaces.set(namespace, name);
			entries.push({
				name,
				namespace,
				kind: "stdio",
				enabled,
				timeoutMs: timeout,
				...(description === undefined ? {} : { description }),
				config: {
					...validated.config,
					...(cwd === undefined ? {} : { cwd }),
					...(envResult.record === undefined ? {} : { env: envResult.record }),
				},
			});
			continue;
		}

		const headersResult =
			validated.config.headers === undefined
				? { record: undefined }
				: expandRecord(validated.config.headers, env);
		if ("error" in headersResult) {
			issues.push({ name, message: `headers ${headersResult.error}` });
			continue;
		}
		const oauth = validated.config.oauth;
		let expandedOAuth = oauth;
		if (oauth?.clientSecret !== undefined) {
			const secret = expandValue(oauth.clientSecret, env);
			if ("error" in secret) {
				issues.push({ name, message: `oauth.clientSecret ${secret.error}` });
				continue;
			}
			expandedOAuth = { ...oauth, clientSecret: secret.value };
		}
		namespaces.set(namespace, name);
		entries.push({
			name,
			namespace,
			kind: "http",
			enabled,
			timeoutMs: timeout,
			...(description === undefined ? {} : { description }),
			config: {
				...validated.config,
				...(headersResult.record === undefined ? {} : { headers: headersResult.record }),
				...(expandedOAuth === undefined ? {} : { oauth: expandedOAuth }),
			},
		});
	}

	entries.sort((left, right) => left.name.localeCompare(right.name));
	return { entries, issues };
}
