/**
 * MCP 的 resources（与 pi 一致，工具名沿用 Codex / opencode 的叫法）：
 * `list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource`。
 *
 * 为什么单独三个工具而不是塞进 codemode：资源是"读数据"，模型需要先看到有哪些资源才知道
 * 要读什么。三个工具只在**某台已连接的 server 上报了 resources 能力**时才安装（见 index.ts），
 * 没有 MCP 资源的部署不会多出任何工具声明。
 *
 * 跳过 `ui://` 与 `profile=mcp-app` 的 MCP App 资源，以及图标：那是会渲染 UI 的宿主才用得上的
 * 东西，与本仓无关。
 */
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import {
	limitMcpContent,
	type LlmContent,
	type McpOutputSaver,
	type ReadResourceResult,
	type Resource,
	type ResourceTemplate,
} from "@earendil-works/pi-mcp";
import { mcpPrompt } from "../prompt/mcp.js";
import type { McpServerConnection } from "./connection.js";

export const LIST_MCP_RESOURCES_TOOL = "list_mcp_resources";
export const LIST_MCP_RESOURCE_TEMPLATES_TOOL = "list_mcp_resource_templates";
export const READ_MCP_RESOURCE_TOOL = "read_mcp_resource";

export interface McpResourceToolOptions {
	/** 当前已连上、且有资源能力的 server。 */
	readonly connections: () => readonly McpServerConnection[];
	readonly saveOutput: McpOutputSaver;
}

/** MCP App 的 UI 资源，宿主不渲染就用不上。 */
function isMcpAppResource(item: { readonly uri?: string; readonly uriTemplate?: string; readonly mimeType?: string }): boolean {
	const uri = item.uri ?? item.uriTemplate ?? "";
	return uri.startsWith("ui://") || /;\s*profile\s*=\s*"?mcp-app"?/i.test(item.mimeType ?? "");
}

/** 列表项：去掉 `_meta`、图标，标上来源 server。 */
function listed(server: string, item: Resource | ResourceTemplate): Record<string, unknown> {
	const { _meta: _ignored, icons: _icons, ...rest } = item as Resource & { icons?: unknown };
	return { server, ...rest };
}

function stringProperty(description: string): Record<string, unknown> {
	return { type: "string", description };
}

export function createMcpResourceTools(options: McpResourceToolOptions): ToolRegistration[] {
	const listParameters = {
		type: "object",
		properties: {
			server: stringProperty(mcpPrompt.declarations.parameters.serverFilter),
			cursor: stringProperty(mcpPrompt.declarations.parameters.cursor),
		},
		additionalProperties: false,
	};
	const readParameters = {
		type: "object",
		properties: {
			server: stringProperty(mcpPrompt.declarations.parameters.serverRequired),
			uri: stringProperty(mcpPrompt.declarations.parameters.uri),
		},
		required: ["server", "uri"],
		additionalProperties: false,
	};

	const listTool = (kind: "resources" | "templates"): ToolRegistration => {
		const registration = defineTool({
			name: kind === "resources" ? LIST_MCP_RESOURCES_TOOL : LIST_MCP_RESOURCE_TEMPLATES_TOOL,
			description:
				kind === "resources" ? mcpPrompt.declarations.listResources : mcpPrompt.declarations.listResourceTemplates,
			parameters: listParameters,
			callers: ["model", "tools"],
			replay: "safe",
			execute: async (args, _api, context) => {
				const input = args as { server?: unknown; cursor?: unknown };
				const server = typeof input.server === "string" ? input.server : undefined;
				const cursor = typeof input.cursor === "string" ? input.cursor : undefined;
				const servers =
					server === undefined
						? options.connections()
						: options.connections().filter((connection) => connection.name === server);
				if (server !== undefined && servers.length === 0) {
					throw new Error(mcpPrompt.results.unknownServer(server));
				}
				const errors: { server: string; error: string }[] = [];
				if (server !== undefined && servers[0]?.hasResources !== true) {
					throw new Error(mcpPrompt.results.noResources(server));
				}
				const items: Record<string, unknown>[] = [];
				let nextCursor: string | undefined;
				for (const connection of servers) {
					if (!connection.hasResources) continue;
					try {
						if (kind === "resources") {
							const page = await connection.listResources(cursor, context.abortSignal);
							items.push(
								...page.resources.filter((item) => !isMcpAppResource(item)).map((item) => listed(connection.name, item)),
							);
							nextCursor = page.nextCursor;
						} else {
							const page = await connection.listResourceTemplates(cursor, context.abortSignal);
							items.push(
								...page.resourceTemplates
									.filter((item) => !isMcpAppResource(item))
									.map((item) => listed(connection.name, item)),
							);
							nextCursor = page.nextCursor;
						}
					} catch (error) {
						errors.push({
							server: connection.name,
							error: error instanceof Error ? error.message : String(error),
						});
					}
				}
				const payload = {
					...(server === undefined ? {} : { server }),
					[kind === "resources" ? "resources" : "resourceTemplates"]: items,
					...(nextCursor === undefined ? {} : { nextCursor }),
					...(errors.length === 0 ? {} : { errors }),
				};
				return { output: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
			},
		});
		return registration as ToolRegistration;
	};

	const readRegistration = defineTool({
		name: READ_MCP_RESOURCE_TOOL,
		description: mcpPrompt.declarations.readResource,
		parameters: readParameters,
		callers: ["model", "tools"],
		replay: "safe",
		execute: async (args, _api, context) => {
			const input = args as { server: string; uri: string };
			const connection = options.connections().find((candidate) => candidate.name === input.server);
			if (connection === undefined) throw new Error(mcpPrompt.results.unknownServer(input.server));
			if (!connection.hasResources) throw new Error(mcpPrompt.results.noResources(input.server));
			let result: ReadResourceResult;
			try {
				result = await connection.readResource(input.uri, context.abortSignal);
			} catch (error) {
				throw new Error(
					mcpPrompt.results.readFailed(
						input.server,
						input.uri,
						error instanceof Error ? error.message : String(error),
					),
				);
			}
			const content = await readContent(result, options.saveOutput);
			const limited = await limitMcpContent(content, options.saveOutput);
			return {
				output: limited.content,
				details: { server: input.server, uri: input.uri },
			};
		},
	});

	return [listTool("resources"), listTool("templates"), readRegistration as ToolRegistration];
}

/** 读取结果的 `contents` 转成模型可读内容：文本直通、图片直通、其它二进制落盘给路径。 */
async function readContent(
	result: ReadResourceResult,
	saveOutput: McpOutputSaver,
): Promise<LlmContent[]> {
	const content: LlmContent[] = [];
	for (const entry of result.contents) {
		if ("text" in entry && typeof entry.text === "string") {
			content.push({ type: "text", text: entry.text });
			continue;
		}
		const blob = "blob" in entry ? entry.blob : undefined;
		if (typeof blob !== "string") continue;
		const mimeType = "mimeType" in entry && typeof entry.mimeType === "string" ? entry.mimeType : undefined;
		const data = Buffer.from(blob, "base64");
		if (mimeType?.startsWith("image/")) {
			content.push({ type: "image", data: blob, mimeType });
			continue;
		}
		const kind = `${mimeType ?? "unknown type"}, ${data.length}B`;
		try {
			const path = await saveOutput(data, extensionOf(entry.uri));
			content.push({ type: "text", text: `[Binary resource ${entry.uri} (${kind}) saved to ${path}]` });
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			content.push({ type: "text", text: `[Binary resource ${entry.uri} (${kind}) could not be saved: ${reason}]` });
		}
	}
	return content;
}

function extensionOf(uri: string): string {
	const match = /\.([A-Za-z0-9]{1,8})$/.exec(uri.split("?")[0] ?? "");
	return match === null ? ".bin" : `.${match[1]}`;
}
