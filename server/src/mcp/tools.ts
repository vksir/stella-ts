/**
 * 把一台 MCP server 的工具包装成 pi-durable 的工具声明。
 *
 * 对齐 pi 的取舍：
 * - `callers: ["tools"]`：模型永远看不到这些工具，只能从 codemode 脚本调用。
 * - `structuredOutputSchema: createMcpResultSchema(...)`：脚本拿到完整的 `CallToolResult`
 *   （去掉 `_meta`），也能读 MCP 的 `structuredContent`。
 * - 给模型的文本走 `toMcpModelContent` + `limitMcpContent`（20KB 截中间、全文落盘），
 *   MCP 的 `isError` 原样透传，由脚本自己判断。
 * - `replay: "unsafe"`（与默认值相同，写出来是为了让读代码的人看见）：MCP 工具是外部副作用，
 *   崩溃恢复时不重放，直接得到一条 interrupted 错误。
 */
import { defineTool, type JsonObject, type ToolRegistration } from "@earendil-works/pi-durable";
import {
	createMcpResultSchema,
	createMcpToolName,
	limitMcpContent,
	normalizeMcpInputSchema,
	toMcpModelContent,
	type CallToolResult,
	type McpOutputSaver,
	type Tool as McpTool,
} from "@earendil-works/pi-mcp";
import type { McpServerConnection } from "./connection.js";

export interface McpToolBuildOptions {
	/** 名字去重：`pi-mcp` 只做净化与 64 字符截断，撞名由调用方处理。 */
	readonly isTaken: (name: string) => boolean;
	readonly saveOutput: McpOutputSaver;
	/** 读取资源的工具名，用于把 resource link 变成可读指引。 */
	readonly readResourceTool: string;
}

/** 脚本拿到的结果：`CallToolResult`，去掉 `_meta`。 */
export function structuredMcpResult(result: CallToolResult): JsonObject {
	const { _meta: _ignored, ...rest } = result;
	return rest as unknown as JsonObject;
}

export function createMcpTools(
	connection: McpServerConnection,
	options: McpToolBuildOptions,
): ToolRegistration[] {
	return connection.tools.map((tool: McpTool) => {
		const registration = defineTool({
			name: createMcpToolName(connection.name, tool.name, options.isTaken),
			description: tool.description ?? tool.title ?? tool.name,
			parameters: normalizeMcpInputSchema(tool.inputSchema),
			callers: ["tools"],
			replay: "unsafe",
			structuredOutputSchema: createMcpResultSchema(
				typeof tool.outputSchema === "object" && tool.outputSchema !== null
					? (tool.outputSchema as Record<string, unknown>)
					: undefined,
			),
			execute: async (args, _api, context) => {
				const result = await connection.callTool(
					tool.name,
					args as Record<string, unknown>,
					context.abortSignal,
				);
				const content = await toMcpModelContent(connection.name, result, {
					saveOutput: options.saveOutput,
					readResourceTool: options.readResourceTool,
				});
				const limited = await limitMcpContent(content, options.saveOutput);
				return {
					output: limited.content,
					structuredOutput: structuredMcpResult(result),
					isError: result.isError === true,
				};
			},
		});
		return registration as ToolRegistration;
	});
}
