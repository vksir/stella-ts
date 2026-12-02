/**
 * 测试用的 OAuth 授权服务器 + 受保护的 MCP 端点（streamable HTTP，JSON 响应）。
 *
 * 覆盖 pi-mcp 的完整登录链路：protected-resource metadata、authorization-server metadata、
 * 动态客户端注册、授权码（PKCE）、token 交换；`/mcp` 在没拿到 `Bearer token-abc` 时返回 401，
 * 带上 `resource_metadata` 的 `WWW-Authenticate`，让客户端进入"需要登录"。
 *
 * 启动后往 stdout 打一行 `PORT <端口>`，测试据此拼 URL。
 */
import { createServer } from "node:http";

const issuedCodes = new Map();
let clientCounter = 0;
let tokenCounter = 0;

const server = createServer((request, response) => {
	void handle(request, response).catch((error) => {
		response.writeHead(500, { "content-type": "application/json" });
		response.end(JSON.stringify({ error: String(error) }));
	});
});

/** 读完整请求体。 */
async function body(request) {
	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	return Buffer.concat(chunks).toString("utf8");
}

function json(response, status, value, headers = {}) {
	response.writeHead(status, { "content-type": "application/json", ...headers });
	response.end(JSON.stringify(value));
}

async function handle(request, response) {
	const origin = `http://127.0.0.1:${server.address().port}`;
	const url = new URL(request.url, origin);

	if (url.pathname === "/.well-known/oauth-protected-resource") {
		json(response, 200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
		return;
	}
	if (url.pathname === "/.well-known/oauth-authorization-server") {
		json(response, 200, {
			issuer: origin,
			authorization_endpoint: `${origin}/authorize`,
			token_endpoint: `${origin}/token`,
			registration_endpoint: `${origin}/register`,
			response_types_supported: ["code"],
			grant_types_supported: ["authorization_code", "refresh_token"],
			code_challenge_methods_supported: ["S256"],
			token_endpoint_auth_methods_supported: ["none"],
			scopes_supported: ["mcp"],
		});
		return;
	}
	if (url.pathname === "/register" && request.method === "POST") {
		const parsed = JSON.parse((await body(request)) || "{}");
		json(response, 201, {
			...parsed,
			client_id: `client-${++clientCounter}`,
			client_id_issued_at: Math.floor(Date.now() / 1000),
		});
		return;
	}
	if (url.pathname === "/authorize") {
		const redirectUri = url.searchParams.get("redirect_uri");
		const state = url.searchParams.get("state");
		const code = `code-${++tokenCounter}`;
		issuedCodes.set(code, {
			redirectUri,
			codeChallenge: url.searchParams.get("code_challenge"),
		});
		response.writeHead(302, { location: `${redirectUri}?code=${code}&state=${state}` });
		response.end();
		return;
	}
	if (url.pathname === "/token" && request.method === "POST") {
		const form = new URLSearchParams(await body(request));
		const code = form.get("code");
		const grant = form.get("grant_type");
		if (grant === "authorization_code" && code === null) {
			json(response, 400, { error: "invalid_request" });
			return;
		}
		if (code !== null) issuedCodes.delete(code);
		json(response, 200, {
			access_token: "token-abc",
			token_type: "Bearer",
			expires_in: 3600,
			refresh_token: "refresh-abc",
			scope: "mcp",
		});
		return;
	}
	if (url.pathname === "/mcp") {
		if (request.headers.authorization !== "Bearer token-abc") {
			json(
				response,
				401,
				{ error: "unauthorized" },
				{ "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` },
			);
			return;
		}
		const message = JSON.parse((await body(request)) || "{}");
		if (message.id === undefined) {
			response.writeHead(202);
			response.end();
			return;
		}
		const reply = (result) =>
			json(response, 200, { jsonrpc: "2.0", id: message.id, result });
		switch (message.method) {
			case "initialize":
				reply({
					protocolVersion: "2025-06-18",
					capabilities: { tools: {} },
					serverInfo: { name: "oauth-fixture", version: "1.0.0" },
					instructions: "OAuth fixture server.",
				});
				return;
			case "tools/list":
				reply({
					tools: [
						{
							name: "whoami",
							description: "Return the authenticated identity.",
							inputSchema: { type: "object", properties: {} },
						},
					],
				});
				return;
			case "tools/call":
				reply({ content: [{ type: "text", text: "token-abc" }] });
				return;
			default:
				json(response, 200, {
					jsonrpc: "2.0",
					id: message.id,
					error: { code: -32601, message: `unknown method ${message.method}` },
				});
		}
		return;
	}
	json(response, 404, { error: "not found" });
}

server.listen(0, "127.0.0.1", () => {
	process.stdout.write(`PORT ${server.address().port}\n`);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
	process.on(signal, () => server.close(() => process.exit(0)));
}
