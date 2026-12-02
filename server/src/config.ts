/**
 * Stella 服务端配置。
 *
 * 配置只读当前目录（server 进程工作目录）的 `.env`，外加仓库根目录的 `.env`
 * （npm workspaces 脚本会把工作目录切到 server/，此时仓库根是它的上一级）。
 * dotenv 不覆盖已存在的环境变量，因此先读到的（进程 cwd）优先。
 */
import { config as loadDotenvFile } from "dotenv";
import { resolve } from "node:path";

export function loadDotEnv(cwd: string = process.cwd()): void {
	loadDotenvFile({ path: resolve(cwd, ".env") });
	loadDotenvFile({ path: resolve(cwd, "../.env") });
}

export interface StellaConfig {
	/** 免 key 模式：faux provider + MemoryStorage，测试与本地体验用。 */
	readonly faux: boolean;
	/** server 监听端口。 */
	readonly port: number;
	/**
	 * 监听地址（`STELLA_HOST`）。默认 `127.0.0.1`：只有本机能连；
	 * 要对外（局域网、Docker、反向代理）必须显式设为 `0.0.0.0` 或具体网卡地址。
	 */
	readonly host: string;
	/**
	 * 登录密钥（`STELLA_TOKEN`）。undefined 表示不启登录（仅 faux 模式）；
	 * 首次部署的自动生成不在这里做（见 auth.ts 的 resolveLoginKey），保持配置解析无副作用。
	 */
	readonly token: string | undefined;
	/** 数据目录（SQLite、默认工作区、运行配置文件都在这）。 */
	readonly dataDir: string;
	/** SQLite 数据库路径（faux 模式下不使用）。 */
	readonly sqlitePath: string;
	/** 运行配置文件路径（可选；不存在时用内置默认值）。 */
	readonly configPath: string;
	/** 默认工作区目录（新会话工作目录的默认值）。 */
	readonly workspaceDir: string;
	/** 技能目录：每个子目录放一个 `SKILL.md`。 */
	readonly skillsDir: string;
	/** 内置技能目录（随代码发布，只读）：与 `skillsDir` 合并扫描，重名时内置优先。 */
	readonly builtinSkillsDir: string;
	/** 默认模型原始写法（provider/modelId）。 */
	readonly defaultModelSpec: string;
	/** 模型请求的 provider attribution URL（identity）；不配用本地默认值。 */
	readonly attributionUrl: string;
	/**
	 * 可信反向代理（`STELLA_TRUSTED_PROXY`，逗号分隔的 IP 或 IPv4 CIDR）。
	 * 只有直连方在此名单内，才信任 `X-Forwarded-For` / `X-Forwarded-Proto`。
	 * 默认 `127.0.0.1,::1`：反代与 Stella 同机、Stella 只绑回环时成立；
	 * Docker 网桥或另一台机器上的反代必须把它的地址加进来，否则所有客户端共用
	 * 一个来源（登录限速退化成全局桶）且拿不到真实协议。
	 */
	readonly trustedProxies: readonly string[];
	/**
	 * 强制经 HTTPS（`STELLA_REQUIRE_HTTPS=1`）。开启后，除 `/api/health` 外所有 `/api` 请求
	 * 都要求可信 `X-Forwarded-Proto: https`；关闭时仍会拒绝明确标为 `http` 的请求。
	 * 非回环监听且未显式设置该项时，启动会被拒绝（见 auth.ts 的 `assertDeploymentSafety`）；
	 * 显式 `0`/`false` 才允许明文（局域网自担风险）。
	 */
	readonly httpsRequired: boolean;
	/** 是否显式设置过 `STELLA_REQUIRE_HTTPS`（`1`/`true` 或 `0`/`false`）。 */
	readonly httpsConfigured: boolean;
	/** 前端构建产物目录（`STELLA_WEB_DIST`，默认 `../web/dist`，相对进程 cwd）。 */
	readonly webDist: string;
	/**
	 * 客户端安装包目录（`STELLA_DOWNLOADS_DIR`，默认 `../downloads`，相对进程 cwd）。
	 * 安卓版放在 `<downloadsDir>/android/latest.json` + APK，`npm run build:apk` 生成、
	 * `deploy.sh` 同步进容器；目录不存在时下载入口显示「暂未提供」。
	 */
	readonly downloadsDir: string;
	/** faux 模式的流式速率（tokens/s），用于演示/测试排队与停止；不配则瞬时完成。 */
	readonly fauxRate?: number;
	/**
	 * 观察窗口条目数（`STELLA_ENTRY_WINDOW`，默认 200，范围 4–400）。
	 * 窗口装不下时 SSE view 带 `before`，客户端据此启用「加载更早」并翻页补齐。
	 * 调小可在短会话上验证翻页/缺口补页；调大用于长会话压测。
	 */
	readonly entryWindow: number;
	/** MCP 配置：`<dataDir>/mcp.json`（可选，热加载）。 */
	readonly mcpPath: string;
	/** MCP 的 OAuth 凭据：`<dataDir>/mcp-auth.json`（0600）。 */
	readonly mcpAuthPath: string;
	/** MCP 连接与工具调用日志：`<dataDir>/mcp.log`（5MB 轮转）。 */
	readonly mcpLogPath: string;
	/** MCP 结果全文与二进制落盘目录：`<dataDir>/mcp-output/`。 */
	readonly mcpOutputDir: string;
	/**
	 * 对外根地址（`STELLA_PUBLIC_URL`，如 `https://stella.example.com`）。
	 * OAuth 回调地址需要它：没有配置时只用回环地址拼，绝不信任未经校验的 Host 头。
	 */
	readonly publicUrl: string | undefined;
}

export const DEFAULT_MODEL_SPEC = "deepseek/deepseek-chat";
/** 观察窗口默认条目数（SSE view 携带的最近条目数）。 */
export const DEFAULT_ENTRY_WINDOW = 200;

export const DEFAULT_PORT = 5810;
export const DEFAULT_DATA_DIR = "./data";
/** 默认监听回环地址：暴露需要显式设置 `STELLA_HOST`（默认安全）。 */
export const DEFAULT_HOST = "127.0.0.1";
/** 默认可信代理：只有本机反代成立；Docker/跨机部署需显式加地址。 */
export const DEFAULT_TRUSTED_PROXIES = ["127.0.0.1", "::1"] as const;
/** 前端构建产物默认位置（相对进程 cwd；`npm start` 的 cwd 是 server/）。 */
export const DEFAULT_WEB_DIST = "../web/dist";
/**
 * 客户端安装包默认位置：仓库根的 `downloads/`。相对本模块解析（`server/src/` 与
 * `server/dist/` 都在 `server/` 下一层，`../../downloads` 两者都指回仓库根 / 容器 `/app`），
 * 因此不随进程 cwd 变（容器里的 node 以 `/app` 为 cwd，不是 `/app/server`）。
 */
export const DEFAULT_DOWNLOADS_DIR = resolve(import.meta.dirname, "../../downloads");
/**
 * 内置技能目录默认位置：仓库根的 `skills/`。相对本模块解析（`server/src/` 与 `server/dist/`
 * 都在 `server/` 下一层，`../../skills` 两者都指回仓库根），因此不随进程 cwd 变
 * （从仓库根直接 `node server/dist/main.js` 也找得到）。
 */
export const DEFAULT_BUILTIN_SKILLS_DIR = resolve(import.meta.dirname, "../../skills");

/** provider → 环境变量映射表（与 .env.example 一致）。 */
export const PROVIDER_ENV_VARS: Readonly<Record<string, string>> = {
	deepseek: "DEEPSEEK_API_KEY",
	zai: "ZAI_API_KEY",
	"moonshotai-cn": "MOONSHOT_API_KEY",
	openrouter: "OPENROUTER_API_KEY",
	"opencode-go": "OPENCODE_API_KEY",
	openai: "OPENAI_API_KEY",
	anthropic: "ANTHROPIC_API_KEY",
	groq: "GROQ_API_KEY",
	xai: "XAI_API_KEY",
};

export function isFauxMode(env: NodeJS.ProcessEnv): boolean {
	return env.STELLA_FAUX === "1" || env.STELLA_FAUX === "true";
}

/** 解析 `provider/modelId` 形式的默认模型，写法非法时给出中文报错。 */
export function parseModelSpec(spec: string): { provider: string; modelId: string } {
	const slash = spec.indexOf("/");
	const provider = slash <= 0 ? "" : spec.slice(0, slash);
	const modelId = slash <= 0 ? "" : spec.slice(slash + 1);
	if (provider.length === 0 || modelId.length === 0) {
		throw new Error(
			`STELLA_DEFAULT_MODEL 写法无效："${spec}"。应为 provider/modelId 形式，例如 deepseek/deepseek-flash。`,
		);
	}
	return { provider, modelId };
}

/** 解析 `STELLA_PUBLIC_URL`：必须是 http/https 的绝对地址，去掉末尾斜杠。 */
export function parsePublicUrl(raw: string | undefined): string | undefined {
	const value = raw?.trim();
	if (value === undefined || value.length === 0) return undefined;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error(`STELLA_PUBLIC_URL 写法无效："${value}"。应为 https://主机[:端口] 形式。`);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new Error(`STELLA_PUBLIC_URL 必须是 http 或 https 地址："${value}"`);
	}
	return url.origin;
}

/** 是否是回环监听地址（127/8、localhost、::1；也认 IPv4-mapped IPv6）。 */
export function isLoopbackHost(host: string): boolean {
	const value = host.trim().toLowerCase();
	if (value === "localhost" || value === "::1" || value === "[::1]" || value === "0:0:0:0:0:0:0:1") {
		return true;
	}
	const ipv4 = value.startsWith("::ffff:") ? value.slice("::ffff:".length) : value;
	const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4);
	return match !== null && [match[1], match[2], match[3]].every((part) => Number(part) <= 255);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): StellaConfig {
	const dataDir = resolve(env.STELLA_DATA_DIR?.trim() || DEFAULT_DATA_DIR);
	const spec = env.STELLA_DEFAULT_MODEL?.trim() || DEFAULT_MODEL_SPEC;
	parseModelSpec(spec); // 启动时即校验写法，给出明确中文报错
	const port = Number.parseInt(env.STELLA_PORT?.trim() ?? "", 10);
	const token = env.STELLA_TOKEN?.trim();
	const httpsRaw = env.STELLA_REQUIRE_HTTPS?.trim().toLowerCase();
	// 只把 1/0/true/false 当作显式配置；写成 on/yes 等未知值按“未配置”处理，
	// 这样非回环 + 未知值时会被启动断言拒绝，而不是静默按关闭放行。
	const httpsConfigured =
		httpsRaw === "1" || httpsRaw === "0" || httpsRaw === "true" || httpsRaw === "false";
	const httpsRequired = httpsRaw === "1" || httpsRaw === "true";
	const fauxRate = Number.parseFloat(env.STELLA_FAUX_RATE?.trim() ?? "");
	const rawWindow = Number.parseInt(env.STELLA_ENTRY_WINDOW?.trim() ?? "", 10);
	const trustedProxies = (env.STELLA_TRUSTED_PROXY ?? "")
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0);
	return {
		faux: isFauxMode(env),
		port: Number.isInteger(port) && port > 0 ? port : DEFAULT_PORT,
		host: env.STELLA_HOST?.trim() || DEFAULT_HOST,
		token: token !== undefined && token.length > 0 ? token : undefined,
		dataDir,
		sqlitePath: resolve(dataDir, "stella.sqlite"),
		configPath: resolve(dataDir, "stella.config.json"),
		workspaceDir: resolve(dataDir, "workspace"),
		skillsDir: resolve(dataDir, "skills"),
		mcpPath: resolve(dataDir, "mcp.json"),
		mcpAuthPath: resolve(dataDir, "mcp-auth.json"),
		mcpLogPath: resolve(dataDir, "mcp.log"),
		mcpOutputDir: resolve(dataDir, "mcp-output"),
		publicUrl: parsePublicUrl(env.STELLA_PUBLIC_URL),
		builtinSkillsDir: resolve(env.STELLA_BUILTIN_SKILLS_DIR?.trim() || DEFAULT_BUILTIN_SKILLS_DIR),
		defaultModelSpec: spec,
		attributionUrl: env.STELLA_ATTRIBUTION_URL?.trim() || "http://localhost",
		trustedProxies: trustedProxies.length > 0 ? trustedProxies : DEFAULT_TRUSTED_PROXIES,
		httpsRequired,
		httpsConfigured,
		webDist: resolve(env.STELLA_WEB_DIST?.trim() || DEFAULT_WEB_DIST),
		downloadsDir: resolve(env.STELLA_DOWNLOADS_DIR?.trim() || DEFAULT_DOWNLOADS_DIR),
		...(Number.isFinite(fauxRate) && fauxRate > 0 ? { fauxRate } : {}),
		entryWindow: Number.isInteger(rawWindow) ? Math.min(400, Math.max(4, rawWindow)) : DEFAULT_ENTRY_WINDOW,
	};
}
