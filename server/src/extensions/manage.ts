/**
 * `manage` 工具：只管诊断，不管配置。
 *
 * 刻意不做 add / update / remove：配置文件由模型用 `write` / `edit` 直接改（`mcp_list` 返回
 * 绝对路径），热加载交给 `McpRuntime` 的 watcher。工具只补三件文件读不出来的事：
 *
 * 1. 连接状态与失败原因（在内存里）；
 * 2. 配置文件与日志的绝对路径（会话的 `<cwd>` 猜不到 `<data>` 在哪）；
 * 3. OAuth 登录链接（需要一个带 PKCE 的授权地址）。
 */
import { defineExtension, defineTool, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { McpRuntime, McpServerStatus } from "../mcp/index.js";
import { usesOAuth } from "../mcp/oauth.js";
import { managePrompt } from "../prompt/manage.js";

/** 扩展名：基础设施扩展，预设白名单漏写时会被补上（见 presets.ts）。 */
export const MANAGE_EXTENSION_NAME = "stella-manage";

const ACTIONS = ["mcp_list", "mcp_login", "mcp_logout"] as const;
type ManageAction = (typeof ACTIONS)[number];

export interface ManageOptions {
	/** 对外根地址；`undefined` 时 `mcp_login` 让用户去面板登录。 */
	readonly publicUrl: () => string | undefined;
}

function stateText(status: McpServerStatus): string {
	switch (status.state) {
		case "connected":
			return managePrompt.results.connected(status.tools, status.resources);
		case "starting":
		case "connecting":
			return managePrompt.results.connecting;
		case "needs-auth":
			return managePrompt.results.needsSignIn;
		case "disabled":
			return managePrompt.results.disabled;
		case "disconnected":
			return managePrompt.results.disconnected;
		case "failed":
			return managePrompt.results.failed(status.error ?? "unknown error");
	}
}

/** 列表正文：每台一行状态 + 两行路径 + 配置诊断。 */
function listText(mcp: McpRuntime): string {
	const servers = mcp.list();
	const lines = servers.map((status) =>
		managePrompt.results.stateLine(status.namespace, stateText(status)),
	);
	if (lines.length === 0) lines.push(managePrompt.results.noServers);
	lines.push(managePrompt.results.configPath(mcp.configPath));
	lines.push(managePrompt.results.logPath(mcp.logPath));
	for (const issue of mcp.config.issues) {
		lines.push(managePrompt.results.configIssue(issue.name === undefined ? issue.message : `${issue.name}: ${issue.message}`));
	}
	return lines.join("\n");
}

export function createManageExtension(mcp: McpRuntime, options: ManageOptions): Extension {
	const tool = defineTool({
		name: "manage",
		description: managePrompt.declarations.description,
		parameters: obj({
			action: oneOf(ACTIONS, { description: managePrompt.declarations.parameters.action }),
			server: opt(str({ description: managePrompt.declarations.parameters.server })),
		}),
		callers: ["model"],
		replay: "unsafe",
		execute: async (args) => {
			const action = args.action as ManageAction;
			const name = typeof args.server === "string" && args.server.length > 0 ? args.server : undefined;
			const text = (value: string, isError = false) => ({
				output: [{ type: "text" as const, text: value }],
				details: { action, ...(name === undefined ? {} : { server: name }) },
				...(isError ? { isError: true } : {}),
			});

			if (action === "mcp_list") {
				const statuses = mcp.list();
				const filtered = name === undefined ? statuses : statuses.filter((status) => status.name === name);
				if (name !== undefined && filtered.length === 0) {
					return text(managePrompt.results.unknownServer(name), true);
				}
				const body =
					name === undefined
						? listText(mcp)
						: [
								...filtered.map((status) =>
									managePrompt.results.stateLine(status.namespace, stateText(status)),
								),
								managePrompt.results.configPath(mcp.configPath),
								managePrompt.results.logPath(mcp.logPath),
							].join("\n");
				return {
					output: [{ type: "text" as const, text: body }],
					details: { action, servers: filtered },
				};
			}

			if (name === undefined) return text(managePrompt.results.unknownServer("(no server named)"), true);
			const status = mcp.list().find((candidate) => candidate.name === name);
			if (status === undefined) return text(managePrompt.results.unknownServer(name), true);

			if (action === "mcp_login") {
				const entry = mcp.config.entries.find((candidate) => candidate.name === name);
				if (entry === undefined) return text(managePrompt.results.unknownServer(name), true);
				if (!usesOAuth(entry)) {
					return text(managePrompt.results.noOAuth(status.namespace), true);
				}
				const publicUrl = options.publicUrl();
				if (publicUrl === undefined) return text(managePrompt.results.publicUrlMissing, true);
				const result = await mcp.login(name, `${publicUrl}/api/mcp/oauth/callback`);
				if (result.kind === "authorized") return text(managePrompt.results.alreadySignedIn(status.namespace));
				return {
					output: [{ type: "text" as const, text: managePrompt.results.signInUrl(status.namespace, result.url) }],
					details: { action, server: name, url: result.url },
				};
			}

			// mcp_logout
			const entry = mcp.config.entries.find((candidate) => candidate.name === name);
			if (entry === undefined) return text(managePrompt.results.unknownServer(name), true);
			if (!usesOAuth(entry)) {
				return text(managePrompt.results.noOAuth(status.namespace), true);
			}
			const removed = mcp.logout(name);
			return text(
				removed ? managePrompt.results.signedOut(status.namespace) : managePrompt.results.noCredentials(status.namespace),
			);
		},
	});

	return defineExtension({
		name: MANAGE_EXTENSION_NAME,
		tools: [tool as ToolRegistration],
	});
}
