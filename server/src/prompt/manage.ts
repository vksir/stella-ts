/**
 * `manage` 工具的模型可见文案：三个动作的声明、参数与返回。
 *
 * 呈现场景见每条注释。规则见 ./README.md。
 * 首行与 MCP 无关（这个工具管 Stella 的连接服务），配置怎么写全部在 `skills/mcp-manage/`。
 */
import { mcpPrompt } from "./mcp.js";

export const managePrompt = {
	// ─── 常驻·工具声明 ───

	declarations: {
		// 常驻·工具声明：动作语义逐条列出；`action` 字段本身只列可选值。
		description: [
			"Manage Stella: the services it is connected to and their state.",
			"",
			"- mcp_list: what each configured MCP server is doing, with the paths of its configuration and log.",
			"- mcp_login: start an OAuth sign-in for one MCP server and return the URL the user opens.",
			"- mcp_logout: forget one MCP server's stored credentials.",
		].join("\n"),

		parameters: {
			// 常驻·工具声明：枚举字段只列值。
			action: "One of: mcp_list, mcp_login, mcp_logout.",

			// 常驻·工具声明：`server` 字段。
			server:
				"MCP server name. Required for `mcp_login` and `mcp_logout`. On `mcp_list`, limits the report to that server.",
		},
	},

	// ─── 每次调用·工具返回与工具错误 ───

	results: {
		// 每次调用·工具返回：一台 server 的状态行，命名空间 + 到达方式 + 状态。
		stateLine: (namespace: string, state: string): string => `${namespace} (codemode) ${state}`,

		// 每次调用·工具返回：配置文件与日志的绝对路径，模型据此 `read` / `edit`。
		configPath: (path: string): string => `config ${path}`,
		logPath: (path: string): string => `log ${path}`,

		// 每次调用·工具返回：状态措辞照抄 pi 的 `describeState`。
		connected: (tools: number, resources: boolean): string =>
			`connected · ${tools} tool${tools === 1 ? "" : "s"}${resources ? " · resources" : ""}`,
		connecting: "connecting…",
		needsSignIn: "needs sign-in",
		disabled: "disabled",
		disconnected: "disconnected",
		failed: (reason: string): string => `failed: ${reason}`,
		starting: "starting",

		// 每次调用·工具返回：没有配置任何 server。
		noServers: mcpPrompt.results.noServers,

		// 每次调用·工具返回：配置诊断一行。
		configIssue: (message: string): string => `config: ${message}`,

		// 每次调用·工具错误：没有配置公开地址，登录取不到回调地址。
		publicUrlMissing:
			"Sign-in needs STELLA_PUBLIC_URL. Set it to this server's public address, or sign in from the settings panel.",

		// 每次调用·工具错误：叫了不存在的 server。
		unknownServer: mcpPrompt.results.unknownServer,

		// 每次调用·工具返回：登录。
		signInUrl: (namespace: string, url: string): string => `${namespace} needs sign-in. Open: ${url}`,
		alreadySignedIn: (namespace: string): string => `${namespace} is already signed in.`,
		noOAuth: (namespace: string): string => `${namespace} does not use OAuth; it needs no sign-in.`,
		notConnected: mcpPrompt.results.notConnected,

		// 每次调用·工具返回：登出。
		signedOut: (namespace: string): string => `${namespace} signed out.`,
		noCredentials: (namespace: string): string => `${namespace} has no stored credentials.`,
	},
};
