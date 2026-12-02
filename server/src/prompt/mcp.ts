/**
 * stella-mcp 的模型可见文案：`mcp_servers` 段、三个 resources 工具的声明与返回。
 *
 * 呈现场景见每条注释。规则见 ./README.md。
 * `mcp_servers` 段与 resources 工具名照抄 pi（`pi-coding-agent` 的 `extensions/mcp`），
 * 只有 Stella 不存在的 `tool_search`、`direct` 分支被删掉。
 */

/** `mcp_servers` 段里的一台 server：命名空间 `mcp__<server>` 与一句简介。 */
export interface McpServerLine {
	readonly namespace: string;
	/** 配置里的 `description`，缺省时是连接后 server `instructions` 的首行。 */
	readonly summary?: string;
}

export const mcpPrompt = {
	// ─── 常驻·工具声明 ───

	declarations: {
		// 常驻·工具声明：列出某台 server（或全部）的资源。
		listResources:
			"List the resources an MCP server offers, such as documents, logs, or database schemas. " +
			"Without a `server`, every server with resources is listed.",

		// 常驻·工具声明：列出资源模板（URI 模式）。
		listResourceTemplates:
			"List the resource templates of MCP servers, which describe the URIs of resources that are not listed as fixed entries.",

		// 常驻·工具声明：按 URI 读一个资源。
		readResource:
			"Read one MCP resource by URI. Use the URI `list_mcp_resources` returns.",

		parameters: {
			// 常驻·工具声明：`server` 字段（两个列表工具）。
			serverFilter: "MCP server name. Omit to list every server with resources.",

			// 常驻·工具声明：`cursor` 字段。
			cursor: "Opaque cursor from a previous call with the same server. Omit for the first page.",

			// 常驻·工具声明：`server` 字段（读取工具）。
			serverRequired:
				"MCP server name exactly as configured. It is the `server` field `list_mcp_resources` returns.",

			// 常驻·工具声明：`uri` 字段（读取工具）。
			uri: "Resource URI to read. It is one of the URIs `list_mcp_resources` returns.",
		},
	},

	// ─── 常驻·系统提示词 ───

	system: {
		// 常驻·系统提示词：段首行。照抄 pi，删掉 `tool_search` 那句（Stella 只有 codemode 一种曝光）。
		intro: "MCP servers whose tools are not declared to you. Call the tools of `codemode` servers from codemode scripts.",

		// 常驻·系统提示词：一台 server 一行；没有简介时只留命名空间与到达方式。
		serverLine: (server: McpServerLine): string =>
			server.summary === undefined || server.summary.length === 0
				? `- ${server.namespace} (codemode)`
				: `- ${server.namespace} (codemode): ${server.summary}`,

		// 常驻·系统提示词：装不下时补的一行。照抄 pi 的措辞，句号代替原文的分号（仓库规范：句间只用 `.`）。
		omitted: (count: number): string =>
			`- … ${count} more server${count === 1 ? "" : "s"}. Find their tools with \`searchTools()\`.`,
	},

	// ─── 每次调用·工具返回与工具错误 ───

	results: {
		// 每次调用·工具返回：没有配置任何 server。
		noServers: "No MCP servers are configured.",

		// 每次调用·工具返回：叫了配置里不存在的 server。
		unknownServer: (name: string): string => `${name} is not configured.`,

		// 每次调用·工具错误：server 没有连上。
		notConnected: (name: string, state: string): string => `${name} is not connected: ${state}`,

		// 每次调用·工具错误：这台 server 没有资源能力。
		noResources: (name: string): string => `${name} does not offer resources.`,

		// 每次调用·工具返回：某台 server 列出资源失败，作为 `errors` 数组的一项。
		listFailed: (name: string, reason: string): string => `${name} resources could not be listed: ${reason}`,

		// 每次调用·工具错误：读取资源失败。
		readFailed: (name: string, uri: string, reason: string): string =>
			`${name} could not read ${uri}: ${reason}`,
	},
};
