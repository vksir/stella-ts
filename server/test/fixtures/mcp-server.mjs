/**
 * 测试用的最小 MCP server：换行分隔的 JSON-RPC，走 stdio。
 *
 * 只实现测试需要的方法：
 * - `initialize` / `notifications/initialized`
 * - `tools/list`、`tools/call`（`echo`、`fail`）
 * - 环境变量 `MCP_FIXTURE_RESOURCES=1` 时额外上报 resources 能力，
 *   实现 `resources/list`、`resources/read`
 * - `notifications/tools/list_changed`：收到 `MCP_FIXTURE_ADD_TOOL` 行后多一个工具
 *
 * 不依赖任何库：MCP 的 stdio 帧就是一行一个 JSON。
 */
let initialized = false;
let extraTool = false;
let buffer = "";

const TOOLS = [
	{
		name: "echo",
		description: "Echo the given text back.",
		inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
	},
	{
		name: "fail",
		description: "Always fail, as MCP reports tool errors.",
		inputSchema: { type: "object", properties: {} },
	},
];

const withResources = process.env.MCP_FIXTURE_RESOURCES === "1";

function send(message) {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}

function result(id, value) {
	send({ jsonrpc: "2.0", id, result: value });
}

function handle(message) {
	if (message.method === undefined) return; // 响应（本 fixture 不发请求）
	if (message.id === undefined) {
		if (message.method === "notifications/initialized") initialized = true;
		return;
	}
	const { id, method } = message;
	if (method === "initialize") {
		result(id, {
			protocolVersion: "2025-06-18",
			capabilities: {
				tools: {},
				...(withResources ? { resources: {} } : {}),
			},
			serverInfo: { name: "fixture", version: "1.0.0" },
			instructions: "Fixture server for tests. Use echo to repeat text.",
		});
		return;
	}
	if (!initialized && method !== "initialize") {
		send({ jsonrpc: "2.0", id, error: { code: -32000, message: "not initialized" } });
		return;
	}
	if (method === "tools/list") {
		result(id, { tools: extraTool ? [...TOOLS, EXTRA_TOOL] : TOOLS });
		return;
	}
	if (method === "tools/call") {
		const name = message.params?.name;
		const args = message.params?.arguments ?? {};
		if (name === "echo") {
			result(id, { content: [{ type: "text", text: `echo: ${String(args.text ?? "")}` }] });
			return;
		}
		if (name === "fail") {
			result(id, { content: [{ type: "text", text: "boom" }], isError: true });
			return;
		}
		if (name === EXTRA_TOOL.name) {
			result(id, { content: [{ type: "text", text: "extra: ok" }] });
			return;
		}
		send({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool ${name}` } });
		return;
	}
	if (method === "resources/list") {
		result(id, {
			resources: [
				{ uri: "fixture://doc", name: "doc", mimeType: "text/plain", description: "A fixture document." },
			],
		});
		return;
	}
	if (method === "resources/templates/list") {
		result(id, { resourceTemplates: [{ uriTemplate: "fixture://doc/{name}", name: "doc-template" }] });
		return;
	}
	if (method === "resources/read") {
		result(id, {
			contents: [{ uri: message.params?.uri ?? "fixture://doc", mimeType: "text/plain", text: "fixture body" }],
		});
		return;
	}
	send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } });
}

const EXTRA_TOOL = {
	name: "extra",
	description: "A tool added later, announced with tools/list_changed.",
	inputSchema: { type: "object", properties: {} },
};

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	let newline;
	while ((newline = buffer.indexOf("\n")) >= 0) {
		const line = buffer.slice(0, newline).trim();
		buffer = buffer.slice(newline + 1);
		if (line.length === 0) continue;
		if (line === "ADD_TOOL") {
			extraTool = true;
			send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
			continue;
		}
		try {
			handle(JSON.parse(line));
		} catch (error) {
			process.stderr.write(`fixture parse error: ${error}\n`);
		}
	}
});
process.stdin.on("end", () => process.exit(0));
