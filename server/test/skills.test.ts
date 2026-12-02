/**
 * 技能：扫描 SKILL.md、渲染系统提示里的索引、按预设白名单定格进会话快照。
 *
 * 关键契约：
 * - 目录里只有 `SKILL.md` 才算技能；`description` 必需；重名先到先得。
 * - 系统提示只放名字/描述/路径，正文由 read 按需读取。
 * - 创建会话时把索引定格；之后目录增删只影响新会话（保住模型侧前缀缓存）。
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { SKILL_ENTRY_KIND, createApp, expandSkillMessage } from "../src/api.js";
import { ConversationMeta } from "../src/conversations.js";
import { loadConfig } from "../src/config.js";
import {
	parseFrontmatter,
	renderSkillsCatalog,
	scanSkillRoots,
	scanSkills,
	SkillSnapshot,
} from "../src/extensions/skills/index.js";
import { createStella, type Stella } from "../src/stella.js";

async function writeSkill(
	root: string,
	directory: string,
	frontmatter: string,
	body = "# 正文\n",
): Promise<void> {
	const dir = join(root, directory);
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "SKILL.md"), `---\n${frontmatter}\n---\n\n${body}`, "utf8");
}

describe("技能扫描与渲染", () => {
	let dir: string;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "stella-skills-"));
	});

	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("parseFrontmatter 只读顶层 key: value，支持引号", () => {
		expect(parseFrontmatter("---\nname: demo\ndescription: \"带引号\"\n---\n正文")).toEqual({
			name: "demo",
			description: "带引号",
		});
		expect(parseFrontmatter("没有 frontmatter")).toBeUndefined();
		expect(parseFrontmatter("---\nname: demo\n没有结束线")).toBeUndefined();
	});

	it("扫描目录：description 必需、name 缺省目录名、坏文件跳过", async () => {
		await writeSkill(dir, "alpha", "name: alpha\ndescription: 第一个技能");
		await writeSkill(dir, "beta", "description: 没写名字");
		await writeSkill(dir, "broken", "name: broken");
		await writeFile(join(dir, "broken", "SKILL.md"), "没有 frontmatter", "utf8");

		const scan = scanSkills(dir);
		expect(scan.skills.map((skill) => skill.name).sort()).toEqual(["alpha", "beta"]);
		expect(scan.skills.find((skill) => skill.name === "beta")?.description).toBe("没写名字");
		expect(scan.diagnostics.length).toBeGreaterThan(0);
	});

	it("frontmatter 支持块标量与行尾注释", () => {
		const folded = parseFrontmatter(`---
name: demo
description: >-
  第一行
  第二行
disable-model-invocation: true # 手动触发
---
正文`);
		expect(folded?.description).toBe("第一行 第二行");
		expect(folded?.["disable-model-invocation"]).toBe("true");

		const literal = parseFrontmatter(`---
description: |
  第一行
  第二行
---
`);
		expect(literal?.description).toBe("第一行\n第二行");
	});

	it("重名先到先得；disable-model-invocation 的技能保留在结果里", async () => {
		await writeSkill(dir, "a-first", "name: same\ndescription: 先到");
		await writeSkill(dir, "b-second", "name: same\ndescription: 后到");
		await writeSkill(dir, "hidden", "name: hidden\ndescription: 只能手动\ndisable-model-invocation: true");

		const scan = scanSkills(dir);
		expect(scan.skills.find((skill) => skill.name === "same")?.description).toBe("先到");
		expect(scan.skills.find((skill) => skill.name === "hidden")?.disableModelInvocation).toBe(true);
		expect(scan.duplicates).toEqual([
			{
				name: "same",
				keptPath: join(dir, "a-first", "SKILL.md"),
				skippedPath: join(dir, "b-second", "SKILL.md"),
			},
		]);
	});

	it("跨技能根不重名：先扫到的保留，后来者进诊断；不存在的根静默跳过", async () => {
		const builtin = join(dir, "builtin");
		const user = join(dir, "user");
		await writeSkill(builtin, "alpha", "name: alpha\ndescription: 内置的");
		await writeSkill(user, "alpha", "name: alpha\ndescription: 用户写的");
		await writeSkill(user, "beta", "name: beta\ndescription: 只在用户目录");

		const scan = scanSkillRoots([builtin, user, join(dir, "missing")]);
		expect(scan.skills.map((skill) => skill.name).sort()).toEqual(["alpha", "beta"]);
		expect(scan.skills.find((skill) => skill.name === "alpha")?.description).toBe("内置的");
		expect(scan.duplicates.map((duplicate) => duplicate.name)).toEqual(["alpha"]);
		expect(scan.diagnostics.some((item) => item.message.includes("重名"))).toBe(true);
		expect(scan.diagnostics.some((item) => item.message.includes("无法读取目录"))).toBe(false);
	});

	it("渲染索引：只放名字/描述/路径，转义 XML，隐藏技能不进提示", async () => {
		await writeSkill(dir, "alpha", "name: alpha\ndescription: 用 <与> & 的说明");
		await writeSkill(dir, "hidden", "name: hidden\ndescription: 不该出现\ndisable-model-invocation: true");
		const catalog = renderSkillsCatalog(scanSkills(dir).skills);

		expect(catalog).toContain("<available_skills>");
		expect(catalog).toContain("<name>alpha</name>");
		expect(catalog).toContain("用 &lt;与&gt; &amp; 的说明");
		expect(catalog).toContain(join(dir, "alpha", "SKILL.md"));
		expect(catalog).not.toContain("hidden");
		expect(renderSkillsCatalog([])).toBe("");
	});
});

describe("技能与预设、会话快照", () => {
	let stella: Stella;
	let dataDir: string;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "stella-test-"));
		await writeSkill(join(dataDir, "skills"), "alpha", "name: alpha\ndescription: 阿尔法");
		await writeSkill(join(dataDir, "skills"), "beta", "name: beta\ndescription: 贝塔");
		const config = loadConfig({
			STELLA_FAUX: "1",
			STELLA_DATA_DIR: dataDir,
			// 隔离随代码发布的内置技能，让每个用例的技能清单可控。
			STELLA_BUILTIN_SKILLS_DIR: join(dataDir, "builtin-skills"),
		});
		stella = await createStella(config, {});
		stella.faux?.setResponses([fauxAssistantMessage("收到。")]);
	});

	afterEach(async () => {
		await stella.close();
		await rm(dataDir, { recursive: true, force: true });
	});

	async function createConversation(presetId?: string): Promise<ConversationId> {
		const app = createApp(stella);
		const response = await app.request("/api/conversations", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(presetId === undefined ? {} : { preset: presetId }),
		});
		expect(response.status).toBe(201);
		return ((await response.json()) as { id: ConversationId }).id;
	}

	it("GET /api/skills 返回扫描结果与目录", async () => {
		const app = createApp(stella);
		const response = await app.request("/api/skills");
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			dir: string;
			skills: { name: string; description: string }[];
			diagnostics: unknown[];
		};
		expect(body.dir).toBe(join(dataDir, "skills"));
		expect(body.skills.map((skill) => skill.name).sort()).toEqual(["alpha", "beta"]);
	});

	it("GET /api/conversations/:id/skills 返回本会话快照（含仅手动技能）；未知会话 404", async () => {
		await writeSkill(
			join(dataDir, "skills"),
			"hidden",
			"name: hidden\ndescription: 只手动\ndisable-model-invocation: true",
		);
		stella.skills.reload();
		const id = await createConversation("standard");

		const app = createApp(stella);
		const response = await app.request(`/api/conversations/${id}/skills`);
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			skills: { name: string; description: string; disableModelInvocation: boolean }[];
		};
		// 快照里也包含不进系统提示的技能：菜单是手动加载的入口。
		expect(body.skills.map((skill) => skill.name).sort()).toEqual(["alpha", "beta", "hidden"]);
		expect(body.skills.find((skill) => skill.name === "hidden")?.disableModelInvocation).toBe(true);

		// 只读快照，不随目录变化：后加的技能不会出现在老会话里。
		await writeSkill(join(dataDir, "skills"), "late", "name: late\ndescription: 后来者");
		stella.skills.reload();
		const again = (await (await app.request(`/api/conversations/${id}/skills`)).json()) as {
			skills: { name: string }[];
		};
		expect(again.skills.map((skill) => skill.name)).not.toContain("late");

		expect((await app.request("/api/conversations/99999/skills")).status).toBe(404);
	});

	it("skills 为 null：创建会话时全部技能进入快照，并自动带上 stella-skills 扩展", async () => {
		const id = await createConversation("standard");
		const snapshot = await stella.harness.snapshot(SkillSnapshot, id, BACKGROUND_CONTEXT);
		expect(snapshot?.catalog).toContain("<name>alpha</name>");
		expect(snapshot?.catalog).toContain("<name>beta</name>");

		const conversation = await stella.harness.conversation(id, BACKGROUND_CONTEXT);
		const agent = await conversation!.agent(BACKGROUND_CONTEXT);
		expect(agent.extensions.map((extension) => extension.name)).toContain("stella-skills");
	});

	it("预设白名单只放进选中的技能；空数组表示全禁", async () => {
		const app = createApp(stella);
		await writeFile(
			join(dataDir, "stella.config.json"),
			JSON.stringify({
				presets: [
					{ id: "only-alpha", name: "只要 alpha", skills: ["alpha"] },
					{ id: "nothing", name: "没有技能", skills: [] },
				],
			}),
			"utf8",
		);
		expect(stella.settings.reload()).toBe(true);

		const alphaId = await createConversation("only-alpha");
		const alphaSnapshot = await stella.harness.snapshot(SkillSnapshot, alphaId, BACKGROUND_CONTEXT);
		expect(alphaSnapshot?.catalog).toContain("<name>alpha</name>");
		expect(alphaSnapshot?.catalog).not.toContain("<name>beta</name>");

		const noneId = await createConversation("nothing");
		const noneSnapshot = await stella.harness.snapshot(SkillSnapshot, noneId, BACKGROUND_CONTEXT);
		expect(noneSnapshot?.catalog).toBe("");
	});

	it("目录变化只影响新会话：已有会话的快照不变（前缀缓存稳定）", async () => {
		const oldId = await createConversation("standard");
		const before = await stella.harness.snapshot(SkillSnapshot, oldId, BACKGROUND_CONTEXT);

		await writeSkill(join(dataDir, "skills"), "gamma", "name: gamma\ndescription: 伽马");
		stella.skills.reload();
		const newId = await createConversation("standard");

		const oldAfter = await stella.harness.snapshot(SkillSnapshot, oldId, BACKGROUND_CONTEXT);
		const newSnapshot = await stella.harness.snapshot(SkillSnapshot, newId, BACKGROUND_CONTEXT);
		expect(oldAfter?.catalog).toBe(before?.catalog);
		expect(oldAfter?.catalog).not.toContain("gamma");
		expect(newSnapshot?.catalog).toContain("gamma");
	});

	it("复用空白会话与首条消息都会重定格技能快照；已开始的会话拒绝复用", async () => {
		const app = createApp(stella);
		const blankId = await createConversation("standard");
		const messageId = await createConversation("standard");

		// 两条空白都创建于 late 技能加入之前：快照里还没有它。
		await writeSkill(join(dataDir, "skills"), "late", "name: late\ndescription: 后来者");
		stella.skills.reload();
		for (const id of [blankId, messageId]) {
			const stale = (await (
				await app.request(`/api/conversations/${id}/skills`)
			).json()) as { skills: { name: string }[] };
			expect(stale.skills.map((skill) => skill.name)).not.toContain("late");
		}

		// 复用空白：服务端按当前目录重新定格技能快照。
		const reused = await app.request(`/api/conversations/${blankId}/reuse`, { method: "POST" });
		expect(reused.status).toBe(200);
		expect(((await reused.json()) as { ok: boolean }).ok).toBe(true);
		const refreshed = (await (
			await app.request(`/api/conversations/${blankId}/skills`)
		).json()) as { skills: { name: string }[] };
		expect(refreshed.skills.map((skill) => skill.name)).toContain("late");
		const snapshot = await stella.harness.snapshot(SkillSnapshot, blankId, BACKGROUND_CONTEXT);
		expect(snapshot?.catalog).toContain("<name>late</name>");

		// 未经过 /reuse 的空白：首条消息在同一 commit 里补定格，模型第一轮就能看到 late。
		stella.faux?.setResponses([fauxAssistantMessage("收到。")]);
		const posted = await app.request(`/api/conversations/${messageId}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "你好" }),
		});
		expect(posted.status).toBe(202);
		const messageSnapshot = await stella.harness.snapshot(SkillSnapshot, messageId, BACKGROUND_CONTEXT);
		expect(messageSnapshot?.catalog).toContain("<name>late</name>");
		await (await stella.harness.conversation(messageId, BACKGROUND_CONTEXT))?.waitForIdle(BACKGROUND_CONTEXT);

		// 已有标题的会话不是空白，拒绝复用；未知会话 404。
		expect((await app.request(`/api/conversations/${messageId}/reuse`, { method: "POST" })).status).toBe(409);
		expect((await app.request("/api/conversations/99999/reuse", { method: "POST" })).status).toBe(404);
	});

	it("隐藏技能可经 /skill 手动加载；文件被删后报「读不到」", async () => {
		await writeSkill(
			join(dataDir, "skills"),
			"hidden",
			"name: hidden\ndescription: 只允许手动\ndisable-model-invocation: true",
		);
		stella.skills.reload();
		const id = await createConversation("standard");

		const snapshot = await stella.harness.snapshot(SkillSnapshot, id, BACKGROUND_CONTEXT);
		expect(snapshot?.catalog).not.toContain("hidden");
		const loaded = await expandSkillMessage(stella, id, "hidden", "做点事");
		if (!("text" in loaded)) throw new Error(`expected text, got ${JSON.stringify(loaded)}`);
		expect(loaded.text).toContain("# 正文");

		await rm(join(dataDir, "skills", "hidden"), { recursive: true, force: true });
		const gone = await expandSkillMessage(stella, id, "hidden", "做点事");
		expect(gone).toEqual({ error: "unreadable" });
	});

	it("extensions 为空数组时，选了技能会自动带上 stella-skills，工作目录与 MCP 基础设施也补上", async () => {
		const app = createApp(stella);
		await writeFile(
			join(dataDir, "stella.config.json"),
			JSON.stringify({ presets: [{ id: "bare", name: "裸", extensions: [], skills: ["alpha"] }] }),
			"utf8",
		);
		expect(stella.settings.reload()).toBe(true);

		const id = await createConversation("bare");
		const conversation = await stella.harness.conversation(id, BACKGROUND_CONTEXT);
		const agent = await conversation!.agent(BACKGROUND_CONTEXT);
		expect(agent.extensions.map((extension) => extension.name)).toEqual([
			"stella-skills",
			"stella-workspace",
			"stella-mcp",
			"stella-manage",
		]);
	});

	it("写回只改 skills，保留其他预设、字段与内置预设的完整定义", async () => {
		const configPath = join(dataDir, "stella.config.json");
		await writeFile(
			configPath,
			JSON.stringify({
				defaultMaxTurns: 42,
				settings: { stream: { timeoutMs: 123 } },
				presets: [{ id: "custom", name: "自定义", description: "保留我" }],
			}),
			"utf8",
		);
		expect(stella.settings.reload()).toBe(true);

		const app = createApp(stella);
		const response = await app.request("/api/presets/standard/skills", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ skills: ["alpha"] }),
		});
		expect(response.status).toBe(200);

		const raw = JSON.parse(readFileSync(configPath, "utf8")) as {
			defaultMaxTurns: number;
			settings: { stream: { timeoutMs: number } };
			presets: { id: string; name?: string; description?: string; skills?: string[] | null }[];
		};
		expect(raw.defaultMaxTurns).toBe(42);
		expect(raw.settings.stream.timeoutMs).toBe(123);
		expect(raw.presets.find((preset) => preset.id === "custom")?.description).toBe("保留我");
		const standard = raw.presets.find((preset) => preset.id === "standard");
		expect(standard?.skills).toEqual(["alpha"]);
		expect(standard?.name).toBe("标准");
	});

	it("PUT 拒绝未知技能名与重复名字", async () => {
		const app = createApp(stella);
		const unknown = await app.request("/api/presets/standard/skills", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ skills: ["nope"] }),
		});
		expect(unknown.status).toBe(400);

		const deduped = await app.request("/api/presets/standard/skills", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ skills: ["alpha", "alpha"] }),
		});
		expect(deduped.status).toBe(200);
		expect(stella.settings.preset("standard")?.skills).toEqual(["alpha"]);
	});

	it("PUT /api/presets/:id/skills 写回配置文件，后续会话按新名单解析", async () => {
		const app = createApp(stella);
		const response = await app.request("/api/presets/standard/skills", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ skills: ["beta"] }),
		});
		expect(response.status).toBe(200);
		expect(stella.settings.preset("standard")?.skills).toEqual(["beta"]);

		const id = await createConversation("standard");
		const snapshot = await stella.harness.snapshot(SkillSnapshot, id, BACKGROUND_CONTEXT);
		expect(snapshot?.catalog).toContain("<name>beta</name>");
		expect(snapshot?.catalog).not.toContain("<name>alpha</name>");

		// 停用全部：写 null 表示回到「全部」
		const reset = await app.request("/api/presets/standard/skills", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ skills: null }),
		});
		expect(reset.status).toBe(200);
		expect(stella.settings.preset("standard")?.skills).toBeNull();
	});

	it("/skill <名字> 把正文拼在要求前面；名字不在快照里返回 400", async () => {
		const id = await createConversation("standard");
		const app = createApp(stella);
		const ok = await app.request(`/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "照着做", skill: "alpha" }),
		});
		expect(ok.status).toBe(202);
		const expanded = await expandSkillMessage(stella, id, "alpha", "照着做");
		if (!("text" in expanded)) throw new Error(`expected text, got ${JSON.stringify(expanded)}`);
		expect(expanded.text).toContain("# 正文");
		expect(expanded.text).toContain("照着做");
		// 正文里的相对路径要能按 baseDir 解析
		expect(expanded.text).toContain(join(dataDir, "skills", "alpha"));
		// 标题取用户写的要求，不取拼接进来的技能正文。
		const meta = await stella.harness.snapshot(ConversationMeta, id, BACKGROUND_CONTEXT);
		expect(meta?.title).toBe("照着做");

		const missing = await app.request(`/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "照着做", skill: "nope" }),
		});
		expect(missing.status).toBe(400);
		// 等这次运行收尾，避免 afterEach 关闭时打出 "Harness is closed" 噪声。
		await (await stella.harness.conversation(id, BACKGROUND_CONTEXT))?.waitForIdle(BACKGROUND_CONTEXT);
	});

	it("未知预设的技能开关返回 404；非法请求体返回 400", async () => {
		const app = createApp(stella);
		const missing = await app.request("/api/presets/nope/skills", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ skills: [] }),
		});
		expect(missing.status).toBe(404);

		const bad = await app.request("/api/presets/standard/skills", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ skills: "alpha" }),
		});
		expect(bad.status).toBe(400);
	});
});

describe("内置技能目录", () => {
	let stella: Stella;
	let dataDir: string;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "stella-test-"));
		// 不覆盖 STELLA_BUILTIN_SKILLS_DIR：读随仓库发布的 skills。
		const config = loadConfig({ STELLA_FAUX: "1", STELLA_DATA_DIR: dataDir });
		stella = await createStella(config, {});
	});

	afterEach(async () => {
		await stella.close();
		await rm(dataDir, { recursive: true, force: true });
	});

	async function createConversation(): Promise<ConversationId> {
		const app = createApp(stella);
		const response = await app.request("/api/conversations", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ preset: "standard" }),
		});
		expect(response.status).toBe(201);
		return ((await response.json()) as { id: ConversationId }).id;
	}

	it("/skill 提交写成 stella.skill 条目：气泡只留要求，正文进条目载荷", async () => {
		const app = createApp(stella);
		const id = await createConversation();
		const posted = await app.request(`/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "总结下这条视频", skill: "bilibili" }),
		});
		expect(posted.status).toBe(202);

		const deadline = Date.now() + 10_000;
		let entry: { kind: string; data?: unknown; model?: readonly { role: string; content: unknown }[] } | undefined;
		while (Date.now() < deadline) {
			const page = (await (
				await app.request(`/api/conversations/${id}/entries?before=999999`)
			).json()) as { entries: readonly { kind: string; data?: unknown; model?: readonly { role: string; content: unknown }[] }[] };
			entry = page.entries.find((item) => item.kind === SKILL_ENTRY_KIND);
			if (entry !== undefined) break;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		if (entry === undefined) throw new Error("没有写入技能条目");

		const data = entry.data as { name?: string; request?: string; body?: string };
		expect(data.name).toBe("bilibili");
		expect(data.request).toBe("总结下这条视频");
		// 正文非空即可：内容怎么写是技能自己的事。
		expect((data.body ?? "").length).toBeGreaterThan(0);
		// 模型看到的仍是技能正文 + 要求（条目名字只影响前端展示）。
		const message = entry.model?.[0];
		expect(message?.role).toBe("user");
		expect(String(message?.content)).toContain('<skill name="bilibili"');
		expect(String(message?.content)).toContain("总结下这条视频");
	});

	it("GET /api/skills 同时返回用户目录与内置目录", async () => {
		const app = createApp(stella);
		const body = (await (await app.request("/api/skills")).json()) as {
			dir: string;
			builtinDir: string;
			skills: { name: string }[];
		};
		expect(body.dir).toBe(join(dataDir, "skills"));
		expect(body.builtinDir).toBe(stella.config.builtinSkillsDir);
		expect(body.skills.map((skill) => skill.name)).toContain("skill-manage");
	});
});

describe("技能重名：不允许，创建会话时警告", () => {
	let stella: Stella;
	let dataDir: string;
	let builtinDir: string;
	let userDir: string;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "stella-test-"));
		builtinDir = join(dataDir, "builtin-skills");
		userDir = join(dataDir, "skills");
		await writeSkill(builtinDir, "shared", "name: shared\ndescription: 内置那份");
		await writeSkill(userDir, "shared", "name: shared\ndescription: 用户那份");
		const config = loadConfig({
			STELLA_FAUX: "1",
			STELLA_DATA_DIR: dataDir,
			STELLA_BUILTIN_SKILLS_DIR: builtinDir,
		});
		stella = await createStella(config, {});
	});

	afterEach(async () => {
		await stella.close();
		await rm(dataDir, { recursive: true, force: true });
	});

	it("保留内置那份，用户那份只进诊断", async () => {
		const app = createApp(stella);
		const body = (await (await app.request("/api/skills")).json()) as {
			skills: { name: string; description: string }[];
			diagnostics: { message: string; path: string }[];
		};
		expect(body.skills.filter((skill) => skill.name === "shared")).toHaveLength(1);
		expect(body.skills.find((skill) => skill.name === "shared")?.description).toBe("内置那份");
		expect(body.diagnostics.some((item) => item.message.includes("重名"))).toBe(true);
		expect(stella.skills.duplicates).toEqual([
			{
				name: "shared",
				keptPath: join(builtinDir, "shared", "SKILL.md"),
				skippedPath: join(userDir, "shared", "SKILL.md"),
			},
		]);
	});

	it("创建会话时警告一次：两份路径都在提示里，快照只用保留的那份", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const app = createApp(stella);
			const response = await app.request("/api/conversations", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ preset: "standard" }),
			});
			expect(response.status).toBe(201);
			const id = ((await response.json()) as { id: ConversationId }).id;

			const message = warn.mock.calls.map((call) => call.join(" ")).find((line) => line.includes("技能重名"));
			expect(message).toBeDefined();
			expect(message).toContain("shared");
			expect(message).toContain(join(builtinDir, "shared", "SKILL.md"));
			expect(message).toContain(join(userDir, "shared", "SKILL.md"));

			const snapshot = await stella.harness.snapshot(SkillSnapshot, id, BACKGROUND_CONTEXT);
			expect(snapshot?.catalog).toContain("内置那份");
			expect(snapshot?.catalog).not.toContain("用户那份");
		} finally {
			warn.mockRestore();
		}
	});
});
