/**
 * MCP 集成：配置解析、连接与工具挂载、系统提示词段、热加载、codemode 调用、manage 诊断。
 *
 * fixture 是 `test/fixtures/mcp-server.mjs`（换行分隔 JSON-RPC 的 stdio server），
 * 不依赖网络与任何外部包。
 */
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "../src/api.js";
import { loadConfig } from "../src/config.js";
import { parseMcpConfig } from "../src/mcp/config.js";
import { createStella, type Stella } from "../src/stella.js";

const FIXTURE = join(import.meta.dirname, "fixtures", "mcp-server.mjs");
const OAUTH_FIXTURE = join(import.meta.dirname, "fixtures", "mcp-oauth-server.mjs");
const fixtureCommand = process.execPath;

function serverConfig(extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		command: fixtureCommand,
		args: [FIXTURE],
		env: { MCP_FIXTURE_RESOURCES: "1" },
		...extra,
	};
}

async function waitUntil<T>(
	read: () => T | undefined | Promise<T | undefined>,
	what: string,
	timeoutMs = 20_000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await read();
		if (value !== undefined) return value;
		if (Date.now() > deadline) throw new Error(`等待${what}超时`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

interface ToolResultEntry {
	readonly kind: string;
	readonly model?: readonly { readonly content?: readonly { readonly text?: string }[]; readonly isError?: boolean }[];
}

describe("mcp.json 解析", () => {
	const dataDir = "/tmp/data";

	it("展开 env / headers 里的 ${VAR}，并解析相对的 cwd", () => {
		const config = parseMcpConfig(
			JSON.stringify({
				mcpServers: {
					fs: { command: "node", args: ["x.mjs"], cwd: "workspace", env: { TOKEN: "${TOKEN_VALUE}" } },
					docs: { url: "https://example.com/mcp", headers: { Authorization: "Bearer ${TOKEN_VALUE}" } },
				},
			}),
			dataDir,
			{ TOKEN_VALUE: "s3cret" },
		);
		expect(config.issues).toEqual([]);
		const fs = config.entries.find((entry) => entry.name === "fs");
		expect(fs?.kind).toBe("stdio");
		if (fs?.kind === "stdio") {
			expect(fs.config.env?.["TOKEN"]).toBe("s3cret");
			expect(fs.config.cwd).toBe(resolve(dataDir, "workspace"));
		}
		const docs = config.entries.find((entry) => entry.name === "docs");
		if (docs?.kind === "http") {
			expect(docs.config.headers?.["Authorization"]).toBe("Bearer s3cret");
		}
	});

	it("缺变量、名字非法、命名空间撞车、坏 JSON 都只影响自己", () => {
		const config = parseMcpConfig(
			JSON.stringify({
				mcpServers: {
					bad: { command: "node", env: { TOKEN: "${MISSING}" } },
					"bad name": { command: "node" },
					"a-b": { command: "node" },
					a_b: { command: "node" },
					ok: { command: "node" },
				},
			}),
			dataDir,
			{},
		);
		expect(config.entries.map((entry) => entry.name)).toEqual(["a-b", "ok"]);
		expect(config.issues).toHaveLength(3);

		const broken = parseMcpConfig("{", dataDir, {});
		expect(broken.entries).toEqual([]);
		expect(broken.issues[0]?.message).toContain("解析失败");
	});
});

describe("MCP 运行时", () => {
	let stella: Stella;
	let dataDir: string;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "stella-mcp-"));
		await writeFile(
			join(dataDir, "mcp.json"),
			JSON.stringify({ mcpServers: { fixture: serverConfig() } }),
			"utf8",
		);
		stella = await createStella(loadConfig({ STELLA_FAUX: "1", STELLA_DATA_DIR: dataDir }), {});
	});

	afterEach(async () => {
		await stella.close();
		await rm(dataDir, { recursive: true, force: true });
	});

	it("连上后按 mcp__<server>__<tool> 挂工具，且只给脚本调用", async () => {
		const status = await waitUntil(
			() => stella.mcp.list().find((entry) => entry.name === "fixture" && entry.state === "connected"),
			"fixture 连接",
		);
		expect(status.tools).toBe(2);
		expect(status.resources).toBe(true);

		// 工具是连上之后异步 reinstall 进注册表的，等它出现再断言（并行跑测试时会慢一拍）。
		const extension = await waitUntil(() => {
			const candidate = stella.registry.snapshot().extension("stella-mcp");
			const names = (candidate?.tools ?? []).map((tool) => tool.name);
			return names.includes("mcp__fixture__echo") && names.includes("read_mcp_resource")
				? candidate
				: undefined;
		}, "fixture 工具挂载");
		const names = (extension?.tools ?? []).map((tool) => tool.name);
		expect(names).toContain("mcp__fixture__echo");
		expect(names).toContain("read_mcp_resource");
		const echo = extension?.tools?.find((tool) => tool.name === "mcp__fixture__echo");
		expect(echo?.callers).toEqual(["tools"]);
		expect(echo?.structuredOutputSchema).toBeDefined();
	}, 30_000);

	it("系统提示词段列命名空间与简介，装在 <cwd> 之后", async () => {
		await waitUntil(
			() => stella.mcp.list().find((entry) => entry.name === "fixture" && entry.state === "connected"),
			"fixture 连接",
		);
		const extension = stella.registry.snapshot().extension("stella-mcp");
		const rendered = await extension?.sections?.[0]?.render({} as never, {} as never);
		expect(rendered).toContain("MCP servers whose tools are not declared to you");
		// 配置里没写 description，简介回退到 server 的 instructions 首行。
		expect(rendered).toContain("- mcp__fixture (codemode): Fixture server for tests.");

		const snapshot = stella.registry.snapshot();
		const order = snapshot.sections().map((entry) => entry.section.key);
		expect(order.indexOf("mcp_servers")).toBeGreaterThan(order.indexOf("cwd"));
	}, 30_000);

	it("codemode 脚本能调 MCP 工具，结果回到模型", async () => {
		await waitUntil(
			() => stella.mcp.list().find((entry) => entry.name === "fixture" && entry.state === "connected"),
			"fixture 连接",
		);
		stella.faux?.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall(
						"codemode",
						{ code: 'return await tools.mcp__fixture__echo({ text: "hi" });' },
						{ id: "c1" },
					),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("完成"),
		]);
		const app = createApp(stella);
		const created = await app.request("/api/conversations", { method: "POST" });
		const { id } = (await created.json()) as { id: number };
		const posted = await app.request(`/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "echo 一下" }),
		});
		expect(posted.status).toBe(202);

		const result = await waitUntil(async () => {
			const response = await app.request(`/api/conversations/${id}/entries?before=999999`);
			const page = (await response.json()) as { entries: readonly ToolResultEntry[] };
			return page.entries.find((entry) => entry.kind === "pi.tool-result");
		}, "codemode 结果");
		const message = result.model?.[0];
		expect(message?.isError).toBe(false);
		expect((message?.content ?? []).map((block) => block.text ?? "").join("")).toContain("echo: hi");
	}, 40_000);

	it("改 mcp.json 后热加载：新 server 出现，工具随之增加", async () => {
		await waitUntil(
			() => stella.mcp.list().find((entry) => entry.name === "fixture" && entry.state === "connected"),
			"fixture 连接",
		);
		await writeFile(
			join(dataDir, "mcp.json"),
			JSON.stringify({
				mcpServers: { fixture: serverConfig(), fixture2: serverConfig({ description: "Second fixture." }) },
			}),
			"utf8",
		);
		await waitUntil(
			() =>
				stella.mcp.list().find((entry) => entry.name === "fixture2" && entry.state === "connected") !==
				undefined,
			"fixture2 连接",
		);
		const names = await waitUntil(() => {
			const tools = (stella.registry.snapshot().extension("stella-mcp")?.tools ?? []).map((tool) => tool.name);
			return tools.includes("mcp__fixture2__echo") ? tools : undefined;
		}, "fixture2 工具挂载");
		expect(names).toContain("mcp__fixture__echo");
	}, 30_000);

	it("面板接口：GET 给状态与路径，PUT 停用后工具消失，非 HTTP 服务不能登录", async () => {
		await waitUntil(
			() => stella.mcp.list().find((entry) => entry.name === "fixture" && entry.state === "connected"),
			"fixture 连接",
		);
		const app = createApp(stella);
		const status = (await (await app.request("/api/mcp")).json()) as {
			configPath: string;
			logPath: string;
			servers: readonly { name: string; state: string; tools: number }[];
		};
		expect(status.configPath).toBe(join(dataDir, "mcp.json"));
		expect(status.servers.find((server) => server.name === "fixture")?.state).toBe("connected");

		const disabled = await app.request("/api/mcp/fixture", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ enabled: false }),
		});
		expect(disabled.status).toBe(200);
		await waitUntil(
			() => stella.mcp.list().find((entry) => entry.name === "fixture" && entry.state === "disabled"),
			"fixture 停用",
		);
		const names = (stella.registry.snapshot().extension("stella-mcp")?.tools ?? []).map((tool) => tool.name);
		expect(names).not.toContain("mcp__fixture__echo");

		// 测试请求没有 Host 头、配置里也没有 STELLA_PUBLIC_URL：拼不出回调地址就明确拒绝，
		// 而不是拿一个不可信的 Host 去注册 redirect_uri。
		const login = await app.request("/api/mcp/fixture/login", { method: "POST" });
		expect(login.status).toBe(409);
		const body = (await login.json()) as { error: string };
		expect(body.error).toContain("STELLA_PUBLIC_URL");
	}, 30_000);

	it("manage 的 mcp_list 给出状态与两个路径", async () => {
		await waitUntil(
			() => stella.mcp.list().find((entry) => entry.name === "fixture" && entry.state === "connected"),
			"fixture 连接",
		);
		stella.faux?.setResponses([
			fauxAssistantMessage([fauxToolCall("manage", { action: "mcp_list" }, { id: "m1" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("完成"),
		]);
		const app = createApp(stella);
		const created = await app.request("/api/conversations", { method: "POST" });
		const { id } = (await created.json()) as { id: number };
		await app.request(`/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "看看 mcp 状态" }),
		});
		const result = await waitUntil(async () => {
			const response = await app.request(`/api/conversations/${id}/entries?before=999999`);
			const page = (await response.json()) as { entries: readonly ToolResultEntry[] };
			return page.entries.find((entry) => entry.kind === "pi.tool-result");
		}, "manage 结果");
		const text = (result.model?.[0]?.content ?? []).map((block) => block.text ?? "").join("");
		expect(text).toContain("mcp__fixture (codemode) connected · 2 tools · resources");
		expect(text).toContain(`config ${join(dataDir, "mcp.json")}`);
		expect(text).toContain(`log ${join(dataDir, "mcp.log")}`);
	}, 40_000);
});

describe("MCP OAuth", () => {
	let dataDir: string;
	let stella: Stella | undefined;
	let fixture: { readonly url: string; close(): void } | undefined;

	afterEach(async () => {
		await stella?.close();
		stella = undefined;
		fixture?.close();
		fixture = undefined;
		if (dataDir !== undefined) await rm(dataDir, { recursive: true, force: true });
	});

	it("401 → needs-auth → 登录两半 → 回调路由 → 连上并保存凭据", async () => {
		fixture = await startOauthFixture();
		dataDir = await mkdtemp(join(tmpdir(), "stella-mcp-oauth-"));
		await writeFile(
			join(dataDir, "mcp.json"),
			JSON.stringify({ mcpServers: { oauth: { url: `${fixture.url}/mcp` } } }),
			"utf8",
		);
		stella = await createStella(loadConfig({ STELLA_FAUX: "1", STELLA_DATA_DIR: dataDir }), {});

		await waitUntil(
			() => stella?.mcp.list().find((entry) => entry.name === "oauth" && entry.state === "needs-auth"),
			"oauth 服务进入需要登录",
		);

		const started = await stella.mcp.login("oauth", `${fixture.url}/api/mcp/oauth/callback`);
		expect(started.kind).toBe("redirect");
		if (started.kind !== "redirect") return;

		// 授权页 → 302 回 redirect_uri，从 Location 里取 code 与 state。
		const authorized = await fetch(started.url, { redirect: "manual" });
		expect(authorized.status).toBe(302);
		const location = authorized.headers.get("location");
		expect(location).not.toBeNull();
		const callback = new URL(location as string);
		const code = callback.searchParams.get("code") ?? "";
		const state = callback.searchParams.get("state") ?? "";
		expect(code.length).toBeGreaterThan(0);
		expect(state.length).toBeGreaterThan(0);

		const app = createApp(stella);
		const page = await app.request(`/api/mcp/oauth/callback?code=${code}&state=${state}`);
		expect(page.status).toBe(200);
		expect(await page.text()).toContain("已登录");

		await waitUntil(
			() => stella?.mcp.list().find((entry) => entry.name === "oauth" && entry.state === "connected"),
			"oauth 服务连上",
		);

		const tools = (stella.registry.snapshot().extension("stella-mcp")?.tools ?? []).map((tool) => tool.name);
		expect(tools).toContain("mcp__oauth__whoami");

		const credentials = JSON.parse(readFileSync(join(dataDir, "mcp-auth.json"), "utf8")) as Record<
			string,
			{ tokens?: { access_token?: string } }
		>;
		expect(Object.values(credentials).some((value) => value.tokens?.access_token === "token-abc")).toBe(true);
	}, 40_000);

	it("回调缺 code / state 时给出错误页，不换 token", async () => {
		fixture = await startOauthFixture();
		dataDir = await mkdtemp(join(tmpdir(), "stella-mcp-oauth-"));
		await writeFile(join(dataDir, "mcp.json"), JSON.stringify({ mcpServers: {} }), "utf8");
		stella = await createStella(loadConfig({ STELLA_FAUX: "1", STELLA_DATA_DIR: dataDir }), {});
		const app = createApp(stella);
		const page = await app.request("/api/mcp/oauth/callback?code=&state=");
		expect(page.status).toBe(400);
		expect(await page.text()).toContain("回调缺少 code 或 state");
	}, 20_000);
});

/** 起 OAuth fixture，读它打印的端口。 */
async function startOauthFixture(): Promise<{ readonly url: string; close(): void }> {
	const child = spawn(process.execPath, [OAUTH_FIXTURE], { stdio: ["ignore", "pipe", "pipe"] });
	const port = await new Promise<number>((resolve, reject) => {
		let output = "";
		const timer = setTimeout(() => reject(new Error(`OAuth fixture 启动超时：${output}`)), 10_000);
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			output += chunk;
			const match = /PORT (\d+)/.exec(output);
			if (match === null) return;
			clearTimeout(timer);
			resolve(Number(match[1]));
		});
		child.on("exit", (code) => {
			clearTimeout(timer);
			reject(new Error(`OAuth fixture 退出（${String(code)}）：${output}`));
		});
	});
	return {
		url: `http://127.0.0.1:${port}`,
		close: () => {
			child.kill();
		},
	};
}
