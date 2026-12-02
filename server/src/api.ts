/**
 * HTTP API：Hono 应用工厂。
 *
 * - GET /api/conversations：会话列表（含标题、创建时间、归档标记；已删除的会话被过滤）。
 * - GET /api/runs：运行中的会话 id（侧栏状态图标用）。来自 pi-durable 任务图的内存快照，
 *   含子代理的子会话；客户端按自己的会话列表取交集。
 * - POST /api/conversations：新建会话（首个是保留的 root 会话），同一 commit 写入元数据（创建时间）。
 * - POST /api/conversations/:id/messages：提交当前消息（客户端只发新消息，不带历史——服务端权威）。
 *   提交 admission 与首条消息的标题写入在同一 commit；回答由 pi-durable 的 generation 提交为
 *   AssistantEntry；提交后按 README 用法在 commit 中读取 AssistantEntry，回答经 watch 到达前端。
 *   排队（README「Busy Conversations」）：whenBusy 决定 busy 时的投递方式——
 *   steer 在当前工具轮次后插入、followUp（缺省）排队进 pi.inbox、reject 直接 409；
 *   运行结束（回答或失败）后按入队顺序依次执行。
 *   请求体可带 requestId：相同 requestId 的重复提交被 pi-durable 幂等去重，返回原提交（GLOSSARY「提交」）。
 * - DELETE /api/conversations/:id：永久删除会话（tombstone）。pi-durable 没有移除会话的 API，
 *   删除是宿主层永久隐藏：先 abort（停运行、撤回排队输入），再置元数据 deleted 标记，列表永久过滤。
 * - POST /api/conversations/:id/archive：归档会话（可恢复的隐藏）。先 abort（语义同停止，已生成
 *   内容保留），再置 archived 标记；列表仍返回该会话（带 archived: true），由前端按筛选决定是否显示。
 * - POST /api/conversations/:id/unarchive：取消归档，清零 archived 标记。
 * - POST /api/conversations/:id/fork：从某个已完成轮次的末尾分支出一段新会话。body { at: <收尾回答条目 ID> }；
 *   服务端把 at 归一到该轮次的末尾（不让 fork 点落在轮次中间），新会话继承父会话到那一刻的全部条目，
 *   并显式继承预设与技能快照（`SkillSnapshot` 的 fork 语义是 initial）。标题沿用父标题并递增序号。
 * - POST /api/conversations/:id/reuse：复用空白会话前刷新能力与技能快照。空白没有历史，
 *   可以安全地按当前预设/技能目录重新解析 `pi.agent` 与 `SkillSnapshot`（新加的技能如
 *   bilibili 不会因为空白创建得早而缺失）；已发首条消息的会话返回 409。
 * - GET /api/conversations/:id/events：SSE。先推送 watch 的初始 view，之后每次 commit 推送新 view；
 *   运行中的流式 partial（pi.live.generation.message）随每次 commit 一并到达前端。
 *   初始 view 在 `watch.start()` 之前推送（watch 会缓存 start 前的帧并随后补发，顺序不会颠倒）。
 *   可选 `?from=<条目 ID>`：断线重连时从客户端已持有的最新条目 + 1 开始取窗口
 *   （pi-durable `ConversationWindow.from` / `ConversationTranscript.resume`），只补断线期间的新条目。
 * - POST /api/conversations/:id/stop：停止当前运行（pi-durable 的 conversation.abort）。
 * - GET/PUT /api/conversations/:id/settings：会话工作目录、当前模型与思考强度。工作目录读取用
 *   conversation.agent()（resolved 值，未设置时为默认工作区）；修改用 conversation.configure()
 *   写入 pi.agent 文档——env 回调在每次工具调用使用时以当前 cwd 构建执行环境，修改立即生效于
 *   后续工具调用，无需重启会话（README「Per-Conversation Agent」）。cwd 传 null 恢复默认工作区。
 *   model / thinkingLevel 是会话当前值（新会话创建时用服务端默认模型与预设初值）。
 * - GET /api/models：可用模型目录——只含已装 provider 的聊天模型（provider/显示名/modelId），
 *   按装载顺序分组排序；带 ?conversationId= 时给当前会话选中的模型加 selected 标记；
 *   附 defaultModel、配置的默认模型不可用时的回落信息（defaultModelFallback，前端提示用），
 *   以及收藏的模型 favorites（服务端运行配置，跨浏览器生效）。
 * - PUT /api/models/favorites：整体替换收藏列表，写回 `stella.config.json` 的 favoriteModels；
 *   只校验 key 形状（provider/modelId）与去重，不要求模型此刻在目录里（服务端临时缺 key
 *   不应清掉收藏）。返回保存后的列表。
 * - PUT /api/conversations/:id/model：会话内切换模型，configure({ model }) 写入 pi.agent，
 *   立即生效于下一次生成（README：请求固定的只有发起时 resolve 的 model/prompt/tools）；
 *   provider 未装或 modelId 不在目录时 400 拒绝（generation 对未知模型只会 model_error，提前拦截给中文提示）。
 * - PUT /api/conversations/:id/thinking：会话内切换思考强度，configure({ thinkingLevel }) 写入
 *   pi.agent，与模型一样对下一次生成生效；合法值为 pi-ai 的 ModelThinkingLevel 七档。
 *   不做模型支持度校验（ADR-0007）：不支持的等级由 provider 自行降级。
 * - GET /api/conversations/:id/entries：视图窗口有限，两个方向翻页——`before` 取更早的一页
 *   （"加载更早"），`after` + `upTo` 取缺口内的一页（断线重连后补齐中间缺失）。
 *   条目 ID 有空洞，客户端只用开区间边界（`before`/`after`/`upTo`）与 `hasMore`，
 *   不按 ID 推算条目数，语义对齐 pi-durable `ConversationTranscript`。
 * - GET /api/presets：预设列表（内置 + 配置文件）、默认预设、默认 maxTurns；
 *   POST /api/conversations 可带 { preset, cwd }：preset 创建时解析进 pi.agent（首轮后能力不再变），
 *   cwd 是服务端绝对路径，校验后作为会话初始工作目录（缺省为默认工作区）。
 * - POST /api/conversations/:id/messages 支持 { continue: true }（续跑，不新增用户消息）
 *   与 whenBusy（steer/followUp/reject）；reject 在忙时返回 409。
 * - POST /api/conversations/:id/compact：手动压缩（可带 instructions），返回任务 id。
 * - DELETE /api/conversations/:id/submissions/:submissionId：撤回一条排队提交。
 * - GET /api/conversations/:id/context：上下文占用（已用 token / 窗口 / 系统·工具·消息分解），
 *   优先用最近一次模型请求的 input usage，否则按字符启发式估算。
 * - GET /api/conversations/:id/prompt：模型请求前缀——回放 `pi.system` 条目得到系统提示词，
 *   会话 agent 的 `tools` 给出工具声明（名称 / 说明 / JSON Schema）。中栏「上下文」页用。
 * - GET /api/fs/directories?path=<服务端绝对路径>：列出一级子目录（缺省主目录），给工作目录
 *   选择器做路径探测。远程部署时浏览器看不到服务端文件系统，路径发现必须由服务端完成；
 *   响应含 path/parent/home/workspace/platform/separator/roots/crumbs/entries/truncated，
 *   只列目录（含指向目录的符号链接），不读文件内容。
 * - POST /api/fs/directories：body { path, name } 在当前目录下新建一级子目录（非递归）。
 * - GET /api/fs/image?path=<服务端绝对路径>：把本机图片文件当响应体返回，供对话里显示截图、
 *   二维码这类本地图片（模型只写路径，像素不进上下文；远程访问也能看到）。只认图片扩展名，
 *   单文件上限 `MAX_IMAGE_BYTES`；不列目录、不改文件。
 * - GET /api/app/info：客户端版本信息——服务端版本号 + 安卓版清单（versionName / versionCode /
 *   大小 / sha256 / 下载路径）；服务端没有放 APK 时 android 为 null。Web 设置菜单与移动端
 *   检查更新都读它。
 * - GET /api/app/android：安卓版 APK 本体（流式，需登录）。Web 设置菜单下载、移动端应用内
 *   更新都用同一个地址；文件名与版本来自同目录的 latest.json。
 * - 静态资源：生产模式伺服 web/dist（npm run build 产物），npm start 直接可用。
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getCurrentSystemPrompt, toToolDeclaration, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
	AgentChange,
	Conversation,
	Cursor,
	EntryId,
	ModelRef,
	Submission,
	SubmissionId,
	Tx,
} from "@earendil-works/pi-durable";
import { AssistantEntry, ConversationBusy, ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import {
	ConversationMeta,
	initialConversationMeta,
	isBlankConversationMeta,
	touchConversation,
	truncateTitle,
} from "./conversations.js";
import {
	DirectoryBrowseError,
	createChildDirectory,
	listDirectories,
} from "./directories.js";
import { renderSkillsCatalog, SkillSnapshot, type Skill, type SkillsStore } from "./extensions/skills/index.js";
import { skillsPrompt } from "./prompt/skills.js";
import {
	bearerToken,
	clientSource,
	connectionProto,
	createAuthGate,
	issueToken,
	loginKeyMatches,
	verifyToken,
} from "./auth.js";
import { loadConfig, isLoopbackHost } from "./config.js";
import { resolvePresetAgent, presetSummaries } from "./presets.js";
import { buildModelCatalog } from "./providers.js";
import { androidApkStream, readAndroidRelease, readAppVersion } from "./releases.js";
import { RunningSessions } from "./runs.js";
import { THINKING_LEVELS } from "./settings.js";
import type { Stella } from "./stella.js";

/** 观察窗口上限：初始 view 携带最近 config.entryWindow 条（默认 200），
 *  最多 400 条，超出部分走 /entries 翻页。 */
const WATCH_WINDOW_MAX = { max: 400 } as const;
/** 视图窗口之外的翻页单页上限。 */
const ENTRIES_PAGE_LIMIT = 200;
/** 轮次末尾扫描上限：一轮的条目通常几十条，设上限防止异常历史把分支请求拖住。 */
const ROUND_SCAN_LIMIT = 400;
const SSE_PING_MS = 15_000;
/** API 请求体上限：要容纳长粘贴，但不能让未鉴权请求拿大 body 打爆内存。 */
const API_BODY_LIMIT_BYTES = 4 * 1024 * 1024;
/** 登录请求体上限：一枚登录密钥加 JSON 包装，4KB 足够。 */
const LOGIN_BODY_LIMIT_BYTES = 4 * 1024;
/** `GET /api/fs/image` 可返回的图片类型：只认浏览器能直接显示、且不自己执行脚本的格式。 */
const IMAGE_MEDIA_TYPES: Readonly<Record<string, string>> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".bmp": "image/bmp",
};
/** 图片响应上限：截图/二维码远小于此，超出的一律不让接口变成文件下载通道。 */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export function createApp(stella: Stella): Hono {
	const app = new Hono();
	const { harness } = stella;
	/** 运行中会话的内存快照：第一次问 /api/runs 时挂上任务图观察。 */
	const runningSessions = new RunningSessions(harness);
	/** 上下文占用缓存：键 = 最新条目 + 模型 + 工具集，流式 partial 不触发重算。 */
	const contextCache = new Map<number, { key: string; value: ContextOccupancy }>();
	/** 明文请求只记一次日志，避免公网扫描把日志打爆。 */
	let warnedInsecure = false;

	app.onError((error, c) => {
		console.error("[stella] 接口错误：", error);
		// 生产环境只回泛化文案：error.message 可能带路径、依赖内部信息。
		// faux 模式（测试/免 key 体验）保留细节，便于排查。
		const message = stella.config.faux && error instanceof Error ? error.message : "服务器内部错误";
		return c.json({ error: message }, 500);
	});
	app.notFound((c) => c.json({ error: "接口不存在" }, 404));

	// 请求体上限先于鉴权：未登录的请求也能被打，不能等验完票据再限。
	// 登录端点另有一层 4KB 的更严限制（见下）。
	app.use(
		"/api/*",
		bodyLimit({
			maxSize: API_BODY_LIMIT_BYTES,
			onError: (c) => c.json({ error: `请求体过大（上限 ${API_BODY_LIMIT_BYTES / 1024 / 1024}MB）` }, 413),
		}),
	);

	app.get("/api/health", (c) => c.json({ ok: true }));

	// —— HTTPS 闸门：不只是登录 ——
	//
	// `STELLA_REQUIRE_HTTPS=1` 时，除探针外所有 `/api` 请求都必须来自可信反代的
	// `X-Forwarded-Proto: https`；直连（没有可信代理头）一律拒绝。反代明确标为 `http`
	// 时即使没开 REQUIRE_HTTPS 也拒绝，防止反代配错/降级。这样即使 5810 端口被绕过
	// 反代直连，也无法用明文票据调用 API。
	app.use("/api/*", async (c, next) => {
		if (c.req.path === "/api/health") return next();
		const proto = connectionProto(c, stella.config.trustedProxies);
		if (proto === "http" || (stella.config.httpsRequired && proto !== "https")) {
			if (!warnedInsecure) {
				warnedInsecure = true;
				console.warn(
					"[stella] API 请求未经 HTTPS，已拒绝（检查反向代理的 X-Forwarded-Proto / TLS 配置；直连开发请关闭 STELLA_REQUIRE_HTTPS）。",
				);
			}
			return c.json(
				{
					error:
						"必须经 HTTPS 访问：缺少可信的 X-Forwarded-Proto: https。" +
						"请用 https:// 访问并让反向代理覆盖该头；本地直连开发请设置 STELLA_REQUIRE_HTTPS=0。",
				},
				400,
			);
		}
		return next();
	});

	// —— 准入：登录密钥（GLOSSARY「准入」） ——
	//
	// 无用户系统：全进程只有一枚登录密钥（`STELLA_TOKEN`）。登录用密钥换一枚 HMAC 票据，
	// 之后一律 `Authorization: Bearer <票据>`；服务端不存会话表，轮换密钥即全员失效。
	// 免登录的情形只有一种：faux 模式（测试与免 key 体验）。
	const gate = stella.config.token === undefined ? undefined : createAuthGate(stella.config.token);

	// 这两个端点必须在鉴权中间件之前注册（登录页本身当然不能要求先登录）。
	app.get("/api/auth/status", (c) => {
		if (gate === undefined) return c.json({ authRequired: false, ok: true });
		const checked = verifyToken(gate.key, bearerToken(c));
		return c.json(
			checked.ok
				? { authRequired: true, ok: true, expiresAt: checked.expiresAt }
				: { authRequired: true, ok: false },
		);
	});

	app.post(
		"/api/auth/login",
		bodyLimit({
			maxSize: LOGIN_BODY_LIMIT_BYTES,
			onError: (c) => c.json({ error: "登录请求体过大" }, 413),
		}),
		async (c) => {
			if (gate === undefined) return c.json({ authRequired: false, ok: true });
			const source = clientSource(c, stella.config.trustedProxies);
			const waitMs = gate.throttle.retryAfterMs(source);
			if (waitMs > 0) {
				const seconds = Math.ceil(waitMs / 1000);
				return c.json({ error: `尝试过于频繁，请 ${seconds} 秒后再试` }, 429, { "retry-after": String(seconds) });
			}
			const body = (await c.req.json().catch(() => undefined)) as { key?: unknown } | undefined;
			const candidate = typeof body?.key === "string" ? body.key.trim() : "";
			if (candidate.length === 0) return c.json({ error: "请输入登录密钥" }, 400);
			if (!loginKeyMatches(gate.key, candidate)) {
				const failures = gate.throttle.recordFailure(source);
				// ADR-0004：失败日志只记来源与次数，不记用户输入。
				console.warn(`[stella] 登录失败：来源 ${source}（本窗口第 ${failures} 次）`);
				return c.json({ error: "登录密钥不正确" }, 401);
			}
			gate.throttle.reset(source);
			const issued = issueToken(gate.key);
			return c.json({ ok: true, token: issued.token, expiresAt: issued.expiresAt });
		},
	);

	// —— MCP OAuth 回调：浏览器跳转，带不了 Bearer，必须在鉴权中间件之前注册 ——
	//
	// 安全性靠 `state`：一次性、十分钟过期、只对发起它的 server 有效（见 mcp/oauth.ts）。
	// HTTPS 闸门仍在它之前，所以明文请求同样进不来。
	app.get("/api/mcp/oauth/callback", async (c) => {
		const state = c.req.query("state") ?? "";
		const code = c.req.query("code") ?? "";
		const error = c.req.query("error") ?? "";
		const page = (title: string, text: string): string =>
			`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>` +
			`<style>body{font-family:system-ui,sans-serif;margin:15vh auto;max-width:32rem;line-height:1.6;padding:0 1.5rem;color:#222}` +
			`h1{font-size:1.25rem}</style></head><body><h1>${title}</h1><p>${text}</p></body></html>`;
		if (error.length > 0) {
			return c.html(page("登录未完成", `授权服务器返回：${error}`), 400);
		}
		if (state.length === 0 || code.length === 0) {
			return c.html(page("登录未完成", "回调缺少 code 或 state。"), 400);
		}
		try {
			const name = await stella.mcp.completeLogin(state, {
				code,
				state,
				...(c.req.query("iss") === undefined ? {} : { iss: c.req.query("iss") as string }),
			});
			return c.html(page("已登录", `${name} 已登录，可以关闭此页面。`));
		} catch (failure) {
			const message = failure instanceof Error ? failure.message : String(failure);
			return c.html(page("登录失败", message), 400);
		}
	});

	// 中间件必须在其余 /api/* 路由之前注册（Hono 的 use 只作用于此后的处理器）。
	// /api/health 在中间件内部放行（探针不该要凭据）。SSE 不需要特例：
	// 实时通道用 fetch 读流，`Authorization` 头能正常带上。
	if (gate !== undefined) app.use("/api/*", gate.middleware);

	// —— 客户端版本与安卓安装包 ——
	//
	// 下载走鉴权后的 API，而不是公开静态目录：登录票据只放在请求头里，浏览器与移动端都
	// 用 fetch 带 Authorization 取字节。APK 按流返回，不整块读进内存。

	app.get("/api/app/info", (c) => {
		const release = readAndroidRelease(stella.config.downloadsDir);
		return c.json({
			version: readAppVersion(),
			android:
				release === undefined
					? null
					: {
							versionName: release.versionName,
							versionCode: release.versionCode,
							sizeBytes: release.sizeBytes,
							sha256: release.sha256,
							builtAt: release.builtAt,
							downloadPath: "/api/app/android",
						},
		});
	});

	app.get("/api/app/android", (c) => {
		const release = readAndroidRelease(stella.config.downloadsDir);
		if (release === undefined) return c.json({ error: "服务端未提供安卓安装包" }, 404);
		return c.body(androidApkStream(release), 200, {
			"content-type": "application/vnd.android.package-archive",
			"content-length": String(release.sizeBytes),
			"content-disposition": `attachment; filename="stella-${release.versionName}.apk"`,
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"x-stella-version-name": release.versionName,
			"x-stella-version-code": String(release.versionCode),
		});
	});

	// —— 模型目录：可用模型列表 + 默认模型 ——

	app.get("/api/models", async (c) => {
		const catalog = buildModelCatalog(stella.models, stella.registeredProviders);
		// 带会话 id 时给当前会话选中的模型加 selected 标记；会话不存在时全部不标（前端另行兜底）
		const conversationId = Number.parseInt(c.req.query("conversationId") ?? "", 10);
		let current: ModelRef | undefined;
		if (Number.isInteger(conversationId) && conversationId >= 1) {
			const conversation = await stella.harness.conversation(
				conversationId as Conversation["id"],
				BACKGROUND_CONTEXT,
			);
			current = (await conversation?.agent(BACKGROUND_CONTEXT))?.model;
		}
		const models = catalog.map((entry) => ({
			...entry,
			...(current !== undefined && entry.provider === current.provider && entry.modelId === current.modelId
				? { selected: true }
				: {}),
		}));
		const fallback = stella.defaultModel.fallbackFrom;
		return c.json({
			models,
			defaultModel: { provider: stella.defaultModel.provider, modelId: stella.defaultModel.modelId },
			favorites: stella.settings.runtime.favoriteModels,
			...(fallback !== undefined
				? {
						defaultModelFallback: {
							from: fallback,
							to: { provider: stella.defaultModel.provider, modelId: stella.defaultModel.modelId },
						},
					}
				: {}),
		});
	});

	// 收藏整体替换（模型下拉的星标）：写回运行配置，换浏览器/客户端仍然生效。
	app.put("/api/models/favorites", async (c) => {
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ error: "请求体应为 JSON" }, 400);
		}
		const favorites = readModelKeys(body, "favorites");
		if (favorites === undefined) {
			return c.json({ error: "favorites 应为模型 key（provider/modelId）数组" }, 400);
		}
		if (!stella.settings.updateFavoriteModels(favorites)) {
			return c.json({ error: `写入配置文件失败：${stella.settings.path}` }, 500);
		}
		return c.json({ favorites });
	});

	// —— 预设：内置 + 配置文件，按名字引用扩展/工具；创建会话时解析 ——

	app.get("/api/presets", (c) =>
		c.json({
			presets: presetSummaries(stella.settings, stella.registry, stella.skills.skills),
			defaultPreset: stella.settings.runtime.defaultPreset,
			defaultMaxTurns: stella.settings.runtime.defaultMaxTurns,
		}),
	);

	// —— 技能：目录扫描结果 + 预设的技能开关 ——

	app.get("/api/skills", (c) => {
		// 管理页每次打开都重扫一次：watcher 丢事件时不必重启服务。只影响新会话（快照不读目录）。
		stella.skills.reload();
		return c.json({
			// `dir` 是用户可写的技能目录（管理页提示往这里放）；`builtinDir` 随代码发布、只读。
			dir: stella.skills.dir,
			builtinDir: stella.skills.builtinDir,
			skills: stella.skills.skills,
			diagnostics: stella.skills.diagnostics,
		});
	});

	// —— MCP：状态、启用开关、OAuth 登录 ——

	app.get("/api/mcp", (c) =>
		c.json({
			configPath: stella.mcp.configPath,
			logPath: stella.mcp.logPath,
			servers: stella.mcp.list(),
			issues: stella.mcp.config.issues,
		}),
	);

	/**
	 * OAuth 回调地址：优先 `STELLA_PUBLIC_URL`。没配时只允许回环部署按请求头拼——
	 * 非回环部署的 Host 头可能是任意主机名，把它写进 redirect_uri 等于让授权码寄给攻击者。
	 */
	const redirectUrl = (c: { req: { header: (name: string) => string | undefined } }): string | undefined => {
		if (stella.config.publicUrl !== undefined) return `${stella.config.publicUrl}/api/mcp/oauth/callback`;
		if (!isLoopbackHost(stella.config.host)) return undefined;
		const host = c.req.header("host");
		if (host === undefined || host.length === 0) return undefined;
		const proto = connectionProto(c as never, stella.config.trustedProxies);
		return `${proto === "https" ? "https" : "http"}://${host}/api/mcp/oauth/callback`;
	};

	app.post("/api/mcp/:name/login", async (c) => {
		const name = c.req.param("name");
		const url = redirectUrl(c);
		if (url === undefined) {
			return c.json({ error: "未配置 STELLA_PUBLIC_URL，无法拼出 OAuth 回调地址" }, 409);
		}
		try {
			const result = await stella.mcp.login(name, url);
			return c.json(result);
		} catch (error) {
			return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
		}
	});

	app.post("/api/mcp/:name/logout", (c) => {
		const name = c.req.param("name");
		const removed = stella.mcp.logout(name);
		return c.json({ ok: true, removed });
	});

	app.put("/api/mcp/:name", async (c) => {
		const name = c.req.param("name");
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ error: "请求体应为 JSON" }, 400);
		}
		const enabled = (body as { enabled?: unknown } | undefined)?.enabled;
		if (typeof enabled !== "boolean") return c.json({ error: "enabled 应为布尔值" }, 400);
		if (!stella.mcp.setEnabled(name, enabled)) {
			return c.json({ error: `写入 ${stella.mcp.configPath} 失败` }, 500);
		}
		return c.json({ ok: true, enabled });
	});

	// 写回 data/stella.config.json 的预设；null = 全部技能，[] = 全禁，数组 = 白名单。
	app.put("/api/presets/:id/skills", async (c) => {
		const id = c.req.param("id");
		if (stella.settings.preset(id) === undefined) return c.json({ error: "预设不存在" }, 404);
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ error: "请求体应为 JSON" }, 400);
		}
		const requested = readOptionalStringArray(body, "skills");
		if (requested === undefined) return c.json({ error: "skills 应为字符串数组或 null" }, 400);
		const skills = requested === null ? null : [...new Set(requested)];
		if (skills !== null) {
			const known = new Set(stella.skills.skills.map((skill) => skill.name));
			const unknown = skills.filter((name) => !known.has(name));
			if (unknown.length > 0) return c.json({ error: `未知技能：${unknown.join("、")}` }, 400);
		}
		if (!stella.settings.updatePresetSkills(id, skills)) {
			return c.json({ error: `写入配置文件失败：${stella.settings.path}` }, 500);
		}
		return c.json({ ok: true, preset: id, skills });
	});

	// —— 会话 ——

	app.get("/api/conversations", async (c) => {
		// 同一 commit 扫描会话并读各自元数据：标题、创建时间、预设都在会话文档里（conversations.ts）。
		// 只列宿主会话（ownerless）；子代理创建的子会话带 owner，不进侧栏。
		const conversations = await harness.commit(async (tx) => {
			const page = await tx.scanConversations({}, 500);
			const items: {
				id: number;
				title: string | null;
				createdAt?: number;
				updatedAt?: number;
				preset: string | null;
				archived: boolean;
				blank: boolean;
			}[] = [];
			for (const record of page.items) {
				if (record.owner !== undefined) continue; // 子代理子会话不列
				const meta = await tx.doc(ConversationMeta, record.id);
				if (meta.deleted) continue; // 已删除（tombstone）的会话不进列表；归档的仍返回
				const updatedAt = typeof meta.updatedAt === "number" && meta.updatedAt > 0 ? meta.updatedAt : meta.createdAt;
				items.push({
					id: record.id,
					title: meta.title,
					...(meta.createdAt > 0 ? { createdAt: meta.createdAt } : {}),
					...(updatedAt > 0 ? { updatedAt } : {}),
					preset: meta.preset ?? null,
					archived: meta.archived === true,
					// 空白会话（尚未发首条消息）仍返回，由前端以「不算会话」处理；
					// 新建会话复用与侧栏隐藏都靠这个字段。
					blank: isBlankConversationMeta(meta),
				});
			}
			return items;
		}, BACKGROUND_CONTEXT);
		return c.json({ conversations });
	});

	app.get("/api/runs", async (c) => {
		return c.json({ running: await runningSessions.list(BACKGROUND_CONTEXT) });
	});

	app.post("/api/conversations", async (c) => {
		let body: unknown = {};
		try {
			body = await c.req.json();
		} catch {
			// 空请求体：使用默认预设
		}
		const requestedPreset = readOptionalString(body, "preset");
		if (requestedPreset === null) return c.json({ error: "preset 应为非空字符串" }, 400);
		if (requestedPreset !== undefined && stella.settings.preset(requestedPreset) === undefined) {
			return c.json(
				{ error: `预设 "${requestedPreset}" 不存在。可用：${stella.settings.runtime.presets.map((p) => p.id).join("、")}` },
				400,
			);
		}
		const requestedCwd = readOptionalString(body, "cwd");
		if (requestedCwd === null) return c.json({ error: "cwd 应为非空字符串（服务端绝对路径）" }, 400);
		if (requestedCwd !== undefined) {
			const invalid = validateWorkspaceDir(requestedCwd);
			if (invalid !== undefined) return c.json({ error: invalid }, 400);
		}
		const presetId = requestedPreset ?? stella.settings.runtime.defaultPreset;
		// 预设只决定能力与人设；模型仍用服务端默认值（之后由模型选择器独立切换）。
		const { agent, skills, preset } = resolvePresetAgent(
			stella.settings,
			stella.registry,
			presetId,
			{
				provider: stella.defaultModel.provider,
				modelId: stella.defaultModel.modelId,
			},
			stella.skills.skills,
		);
		// 新建工作区：把选中的服务端目录直接写进会话的初始 agent，后续工具调用从第一次就落在这里。
		const initialAgent = requestedCwd === undefined ? agent : { ...agent, cwd: requestedCwd };
		// 重名不允许：清单在这一刻定格，也是提醒用户改名的地方。
		warnSkillDuplicates(stella.skills, preset.id);
		// 用解析后的预设 id：配置在请求过程中被热更新删除时，回落值与请求值可能不同。
		const init = (tx: Tx, conversationId: Conversation["id"]): Promise<void> =>
			writeMeta(tx, conversationId, preset.id, skills);
		// 创建会话的同一 commit 写入元数据（创建时间、预设）；首个会话是保留的 root 会话，之后是独立普通会话。
		const root = await harness.conversation(ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT);
		const conversation =
			root === undefined
				? await harness.root(BACKGROUND_CONTEXT, { agent: initialAgent, init })
				: await harness.createConversation(
						{ ownership: { kind: "ownerless" }, agent: initialAgent, init },
						BACKGROUND_CONTEXT,
					);
		return c.json({ id: conversation.id, preset: preset.id }, 201);
	});

	// —— 删除：永久隐藏（tombstone）；归档是可恢复的隐藏，两者独立 ——

	app.delete("/api/conversations/:id", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		// 先停掉运行、撤回排队输入（已生成的部分保留，语义与「停止」一致），再置删除标记。
		await conversation.abort(BACKGROUND_CONTEXT);
		await conversation.commit(async (tx) => {
			(await tx.doc(ConversationMeta, conversation.id)).deleted = true;
		}, BACKGROUND_CONTEXT);
		return c.json({ ok: true });
	});

	// —— 归档：可恢复的隐藏；运行中的会话归档会先停止运行 ——

	app.post("/api/conversations/:id/archive", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		await conversation.abort(BACKGROUND_CONTEXT);
		await conversation.commit(async (tx) => {
			(await tx.doc(ConversationMeta, conversation.id)).archived = true;
		}, BACKGROUND_CONTEXT);
		return c.json({ ok: true });
	});

	app.post("/api/conversations/:id/unarchive", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		await conversation.commit(async (tx) => {
			(await tx.doc(ConversationMeta, conversation.id)).archived = false;
		}, BACKGROUND_CONTEXT);
		return c.json({ ok: true });
	});

	// —— 分支：从某个已完成轮次的末尾复制出一段独立会话（fork） ——

	/**
	 * 客户端在轮次末尾的复制按钮旁点「分支」时调用。
	 *
	 * - `at` 是收尾回答的条目 ID；服务端把它归一到该轮次的末尾（`roundEndEntry`），
	 *   新会话继承父会话到那一刻的全部条目，之后独立继续。
	 * - 标题沿用父标题并递增序号（与 dsh 同构），避免侧栏出现两个同名会话。
	 * - 技能快照不随 fork 自动复制（`SkillSnapshot` 声明 `fork: "initial"`），必须在 init 里显式继承；
	 *   否则新会话的系统提示没有技能目录，模型看到的前缀与父会话不同。
	 * - fork 出的会话是宿主会话（ownerless），出现在侧栏；父会话的后续条目不受影响。
	 */
	app.post("/api/conversations/:id/fork", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ error: "请求体应为 JSON" }, 400);
		}
		const at = readEntryId(body);
		if (at === undefined) return c.json({ error: "请求体应为 { at: <条目 ID> }（正整数）" }, 400);
		// 确认 at 是本会话的可见条目，且是一条已落定的助手回答（中断/失败的轮次不完整，不能分支）。
		const target = (
			await conversation.entries(
				{ minEntryId: at as EntryId, maxEntryId: at as EntryId, order: "ascending" },
				1,
				undefined,
				BACKGROUND_CONTEXT,
			)
		).items[0];
		if (target === undefined || target.id !== at) return c.json({ error: "条目不存在" }, 404);
		if (target.kind !== "pi.assistant") return c.json({ error: "只能从已完成轮次的收尾回答分支" }, 400);
		const stopReason = (target.model?.[0] as { stopReason?: string } | undefined)?.stopReason;
		if (stopReason === "aborted" || stopReason === "error") {
			return c.json({ error: "中断或失败的轮次不能分支" }, 400);
		}
		const forkAt = await roundEndEntry(conversation, at as EntryId);
		const taken = await conversationTitles(stella);
		const child = await conversation.fork(
			forkAt,
			{
				ownership: { kind: "ownerless" },
				init: async (tx, childId) => {
					const parentMeta = await tx.doc(ConversationMeta, conversation.id);
					const parentSkills = await tx.doc(SkillSnapshot, conversation.id);
					Object.assign(await tx.doc(ConversationMeta, childId), initialConversationMeta(), {
						preset: parentMeta.preset,
						title: forkedTitle(parentMeta.title, taken),
					});
					Object.assign(await tx.doc(SkillSnapshot, childId), {
						catalog: parentSkills.catalog,
						entries: parentSkills.entries,
					});
				},
			},
			BACKGROUND_CONTEXT,
		);
		const meta = await harness.snapshot(ConversationMeta, child.id, BACKGROUND_CONTEXT);
		return c.json({ id: child.id, title: meta?.title ?? null }, 201);
	});

	// —— 复用空白会话：按当前预设/技能目录重新定格能力与技能快照 ——

	/**
	 * 客户端点「新会话」复用一条已存在的空白时调用。
	 *
	 * 空白没有消息，重新解析 `pi.agent` 与 `SkillSnapshot` 不会破坏提示前缀缓存；
	 * 这修复了一个真实问题：空白创建后新增的技能（如 bilibili）原本不会出现在复用后的
	 * 新会话里，因为技能清单在创建时已定格。模型、工作目录与思考强度保持用户当前选择，
	 * 不重置（它们都是会话内可手动调整的设置）。
	 */
	app.post("/api/conversations/:id/reuse", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		const meta = await harness.snapshot(ConversationMeta, conversation.id, BACKGROUND_CONTEXT);
		if (meta === undefined) return notFoundConversation(c);
		if (!isBlankConversationMeta(meta)) {
			return c.json({ error: "只有尚未发首条消息的会话可以复用" }, 409);
		}
		const current = await conversation.agent(BACKGROUND_CONTEXT);
		const { agent, preset, skills } = resolvePresetAgent(
			stella.settings,
			stella.registry,
			meta.preset ?? undefined,
			current.model ?? stella.defaultModel,
			stella.skills.skills,
		);
		// 按预设重新解析能力；模型、cwd、思考强度不在这次刷新范围内（用户可能已手动调过）。
		const change: AgentChange = {
			extensions: preset.extensions == null ? null : agent.extensions ?? [],
			tools: preset.tools == null ? null : agent.tools ?? [],
			modelTools: preset.modelTools == null ? null : agent.modelTools ?? [],
			instructions: preset.instructions ?? null,
			maxTurns: agent.maxTurns ?? stella.settings.runtime.defaultMaxTurns,
		};
		await conversation.configure(change, BACKGROUND_CONTEXT);
		await conversation.commit(async (tx) => {
			(await tx.doc(ConversationMeta, conversation.id)).preset = preset.id;
			await writeSkillSnapshot(tx, conversation.id, skills);
		}, BACKGROUND_CONTEXT);
		return c.json({ ok: true, id: conversation.id, preset: preset.id });
	});

	// —— 会话设置：工作目录、当前模型与思考强度 ——

	app.get("/api/conversations/:id/settings", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		const agent = await conversation.agent(BACKGROUND_CONTEXT);
		const meta = await harness.snapshot(ConversationMeta, conversation.id, BACKGROUND_CONTEXT);
		return c.json(settingsPayload(stella, agent, meta?.preset ?? null));
	});

	app.put("/api/conversations/:id/settings", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ error: "请求体应为 JSON" }, 400);
		}
		const cwd = readCwdChange(body);
		if (cwd === undefined) return c.json({ error: '请求体应为 { cwd: "绝对路径" } 或 { cwd: null }（恢复默认）' }, 400);
		if (cwd !== null) {
			const invalid = validateWorkspaceDir(cwd);
			if (invalid !== undefined) return c.json({ error: invalid }, 400);
		}
		// configure() 在自己的 commit 里写入 pi.agent；env 回调按当前 cwd 构建执行环境，
		// 后续工具调用（含已在运行的运行发出的新调用）立即用上新目录。
		await conversation.configure({ cwd }, BACKGROUND_CONTEXT);
		const agent = await conversation.agent(BACKGROUND_CONTEXT);
		const meta = await harness.snapshot(ConversationMeta, conversation.id, BACKGROUND_CONTEXT);
		return c.json(settingsPayload(stella, agent, meta?.preset ?? null));
	});

	// —— 模型切换：configure({ model }) 写入 pi.agent，立即生效于下一次生成 ——

	app.put("/api/conversations/:id/model", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ error: "请求体应为 JSON" }, 400);
		}
		const model = readModelRef(body);
		if (model === undefined) {
			return c.json({ error: '请求体应为 { provider: "provider id", modelId: "模型 id" }' }, 400);
		}
		const invalid = validateModelChoice(stella, model);
		if (invalid !== undefined) return c.json({ error: invalid }, 400);
		await conversation.configure({ model }, BACKGROUND_CONTEXT);
		const agent = await conversation.agent(BACKGROUND_CONTEXT);
		return c.json({ model: agent.model ?? null });
	});

	// —— 思考强度切换：configure({ thinkingLevel }) 写入 pi.agent，对下一次生成生效 ——
	//
	// 不做模型支持度校验（ADR-0007：「不支持思考的模型/provider 由 pi-ai 自行降级」）；
	// 这里只拦住拼错的等级，避免 writing 一个 pi-durable 不认的值进 pi.agent。
	app.put("/api/conversations/:id/thinking", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ error: "请求体应为 JSON" }, 400);
		}
		const thinkingLevel = readThinkingLevel(body);
		if (thinkingLevel === undefined) {
			return c.json(
				{ error: `请求体应为 { thinkingLevel: "${THINKING_LEVELS.join('" | "')}" }` },
				400,
			);
		}
		await conversation.configure({ thinkingLevel }, BACKGROUND_CONTEXT);
		const agent = await conversation.agent(BACKGROUND_CONTEXT);
		return c.json({ thinkingLevel: agent.thinkingLevel });
	});

	// —— 服务端目录探测：工作目录选择器的路径发现 ——
	//
	// 远程部署时，浏览器所在机器与服务端不是同一台：选择器不能依赖浏览器原生目录
	// 选择 API，必须列服务端自己的文件系统。这里只返回目录与目录名，不读文件内容；
	// 登录密钥持有者本就可以让 agent 读写该文件系统，浏览路径不扩大能力边界。
	app.get("/api/fs/directories", async (c) => {
		try {
			const listing = await listDirectories(c.req.query("path"), {
				workspaceDir: stella.config.workspaceDir,
			});
			return c.json(listing);
		} catch (error) {
			if (error instanceof DirectoryBrowseError) return c.json({ error: error.message }, error.status);
			throw error;
		}
	});

	// —— 本地图片：对话里引用本机图片时取字节 ——
	//
	// 模型只写路径（`![二维码](C:/x.png)`），像素不进上下文；网页自己带登录票据取回，
	// 所以远程访问也能看到服务端的截图、二维码，不依赖看图程序是否在用户那台机器上。
	app.get("/api/fs/image", async (c) => {
		const requested = c.req.query("path") ?? "";
		if (requested.length === 0 || requested.includes("\u0000")) {
			return c.json({ error: "path 应为图片文件的绝对路径" }, 400);
		}
		if (!isAbsolute(requested)) return c.json({ error: "path 应为绝对路径" }, 400);
		const mediaType = IMAGE_MEDIA_TYPES[extname(requested).toLowerCase()];
		if (mediaType === undefined) {
			return c.json({ error: `只支持图片：${Object.keys(IMAGE_MEDIA_TYPES).join("、")}` }, 400);
		}
		let size: number;
		try {
			const stat = statSync(requested);
			if (!stat.isFile()) return c.json({ error: "不是文件" }, 404);
			size = stat.size;
		} catch {
			return c.json({ error: "图片文件不存在" }, 404);
		}
		if (size > MAX_IMAGE_BYTES) {
			return c.json({ error: `图片超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB` }, 413);
		}
		try {
			const bytes = await readFile(requested);
			return c.body(bytes, 200, {
				"content-type": mediaType,
				"content-length": String(bytes.byteLength),
				// 路径即文件：换图（比如重新扫码）要能立即看到新内容。
				"cache-control": "no-store",
			});
		} catch {
			return c.json({ error: "图片文件读不到（可能没有权限）" }, 404);
		}
	});

	app.post("/api/fs/directories", async (c) => {
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ error: "请求体应为 JSON" }, 400);
		}
		const parent = readOptionalString(body, "path");
		// 目录名保留原始拼写（只拒绝全空白）：trim 会创建出另一个同级的名字。
		const name = readRawString(body, "name");
		if (parent === null || name === null) return c.json({ error: "path 与 name 应为非空字符串" }, 400);
		if (parent === undefined || name === undefined) {
			return c.json({ error: '请求体应为 { path: "父目录绝对路径", name: "新目录名" }' }, 400);
		}
		try {
			const created = await createChildDirectory(parent, name);
			return c.json(created, 201);
		} catch (error) {
			if (error instanceof DirectoryBrowseError) return c.json({ error: error.message }, error.status);
			throw error;
		}
	});

	// —— 消息提交 ——

	app.post("/api/conversations/:id/messages", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ error: "请求体应为 JSON" }, 400);
		}

		// 续跑：不新增用户消息，让模型接着回答停住的上下文（README「Busy Conversations」）。
		// 只在空闲时可用；忙时 pi-durable 抛 ConversationBusy（409），不会排队。
		if (readContinue(body)) {
			try {
				const submission = await conversation.submit({ type: "continue" }, BACKGROUND_CONTEXT);
				void settleSubmission(conversation, submission);
				return c.json({ conversationId: conversation.id, submissionId: submission.id }, 202);
			} catch (error) {
				if (error instanceof ConversationBusy) {
					return c.json({ error: "会话正在运行，无法续跑" }, 409);
				}
				throw error;
			}
		}

		// `/skill <名字> [要求]`：把技能正文拼在用户要求前面（正文不进系统提示，按需加载）。
		const requestedSkill = readOptionalString(body, "skill");
		if (requestedSkill === null) return c.json({ error: "skill 应为非空字符串" }, 400);
		const rawContent = readContent(body);
		if (rawContent === undefined && requestedSkill === undefined) {
			return c.json({ error: "缺少非空的消息文本 content" }, 400);
		}
		const request = rawContent ?? "";
		const expansion =
			requestedSkill === undefined
				? undefined
				: await expandSkillMessage(stella, conversation.id, requestedSkill, request);
		if (expansion !== undefined && "error" in expansion) {
			return c.json(
				{
					error:
						expansion.error === "missing"
							? `技能 "${requestedSkill}" 不在本会话的可用清单里`
							: `技能 "${requestedSkill}" 的文件读不到（可能已删除或没有权限）`,
				},
				400,
			);
		}
		const content = expansion === undefined ? request : expansion.text;
		// 技能加载落在自定义条目上（不是 `pi.user`）：前端据此把技能正文收成一行。
		// 条目的模型消息仍是 `content`（技能正文 + 要求），模型看到的上下文不变。
		const skillEntry =
			expansion === undefined
				? undefined
				: {
						kind: SKILL_ENTRY_KIND,
						data: {
							name: expansion.name,
							request,
							body: expansion.body,
							filePath: expansion.filePath,
							baseDir: expansion.baseDir,
						},
					};
		const requestId = readRequestId(body);
		const whenBusy = readWhenBusy(body);
		if (whenBusy === null) {
			return c.json({ error: 'whenBusy 只能是 "steer"、"followUp" 或 "reject"' }, 400);
		}

		// 同一 commit：先 admit 提交（README：admission 必须先于其他 table write），
		// 再写首条消息的会话标题（GLOSSARY「会话标题」）。
		const draft = {
			type: "input",
			content,
			...(skillEntry !== undefined ? { entry: skillEntry } : {}),
			...(requestId !== undefined ? { requestId } : {}),
			...(whenBusy !== undefined ? { whenBusy } : {}),
		} as const;
		try {
			const submissionId = await conversation.commit(async (tx) => {
				const id = await conversation.admit(tx, draft);
				const meta = await tx.doc(ConversationMeta, conversation.id);
				if (meta.title === null) {
					// 空白会话的第一条消息：技能目录可能在空白创建后变过（例如新增 bilibili）。
					// 此刻还没有历史与提示缓存，按当前目录重新定格技能快照是安全的。
					const { preset: resolvedPreset, skills: currentSkills } = resolvePresetAgent(
						stella.settings,
						stella.registry,
						meta.preset ?? undefined,
						stella.defaultModel,
						stella.skills.skills,
					);
					meta.preset = resolvedPreset.id;
					await writeSkillSnapshot(tx, conversation.id, currentSkills);
					// 标题取用户写的要求，不取拼接进来的技能正文（否则标题会变成 frontmatter）。
					meta.title = truncateTitle(request.length > 0 ? request : "技能");
				}
				touchConversation(meta);
				return id;
			}, BACKGROUND_CONTEXT);
			// 运行在后台进行；条目（用户消息与回答）经 watch/SSE 到达前端。
			const submission = await stella.harness.submission(submissionId, BACKGROUND_CONTEXT);
			if (submission !== undefined) void settleSubmission(conversation, submission);
			return c.json({ conversationId: conversation.id, submissionId }, 202);
		} catch (error) {
			// whenBusy: "reject" 在忙时抛 ConversationBusy（写入前拒绝）。
			if (error instanceof ConversationBusy) {
				return c.json({ error: "会话正在运行，已拒绝这条消息（whenBusy = reject）" }, 409);
			}
			throw error;
		}
	});

	// —— 手动压缩：任何时候可用；忙时摘要按 pi-durable 语义在下一轮次边界落位 ——

	app.post("/api/conversations/:id/compact", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		let body: unknown = {};
		try {
			body = await c.req.json();
		} catch {
			// 空请求体：无额外说明
		}
		const instructions = readCompactInstructions(body);
		if (instructions === null) return c.json({ error: "instructions 应为字符串" }, 400);
		const taskId = await conversation.compact(instructions, BACKGROUND_CONTEXT);
		return c.json({ taskId }, 202);
	});

	// —— 撤回排队提交（队列条的删除/编辑/插话前置操作）——

	app.delete("/api/conversations/:id/submissions/:submissionId", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		const submissionId = Number.parseInt(c.req.param("submissionId"), 10);
		if (!Number.isInteger(submissionId) || submissionId < 1) {
			return c.json({ error: "submissionId 应为正整数" }, 400);
		}
		const result = await harness.abortSubmission(
			submissionId as SubmissionId,
			BACKGROUND_CONTEXT,
			conversation.id,
		);
		if (result === "not_found") return c.json({ error: "排队消息不存在或不属于该会话" }, 404);
		return c.json({ result });
	});

	// —— 停止：中断当前运行 ——

	// pi-durable README「Abort and Subagents」：abort 撤回排队输入、中止当前运行的全部任务，
	// 等到会话空闲才 resolve；已生成的 partial 由 pi-durable 转为 aborted assistant 条目保留，
	// 运行结束状态（runFailure.reason "aborted"）经 watch/SSE 到达前端。
	app.post("/api/conversations/:id/stop", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		await conversation.abort(BACKGROUND_CONTEXT);
		return c.json({ ok: true });
	});

	// —— SSE：初始 view + 每次 commit 的新 view ——

	app.get("/api/conversations/:id/events", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);

		// from：断线重连时客户端给出它已持有的最新条目 + 1（`ConversationTranscript.resume`），
		// 窗口从那里开始，只补断线期间的新条目；缺失超过窗口上限时 pi-durable 回落到最新 min 条，
		// 中间的缺口由客户端的转写显式标出并补页。
		const from = readEntryBound(c.req.query("from"));
		const window =
			from === undefined
				? { ...WATCH_WINDOW_MAX, min: stella.config.entryWindow }
				: { ...WATCH_WINDOW_MAX, min: stella.config.entryWindow, from: from as EntryId };

		// 反向代理（nginx）默认缓冲响应，会把流式回答攒成整批；显式关掉。
		// 反代侧仍需 `proxy_buffering off`（见 README 部署说明）。
		c.header("X-Accel-Buffering", "no");

		return streamSSE(c, async (stream) => {
			const watch = await conversation.watch(BACKGROUND_CONTEXT, window);
			let stopped = false;
			const stop = (): void => {
				stopped = true;
			};
			const ping = setInterval(() => {
				if (!stopped) void stream.writeSSE({ event: "ping", data: "1" }).catch(stop);
			}, SSE_PING_MS);
			stream.onAbort(() => {
				stop();
				clearInterval(ping);
			});

			const ended = new Promise<void>((resolveEnd) => {
				watch.closed.then(() => resolveEnd());
				stream.onAbort(() => resolveEnd());
			});

			// 初始 view 先于 start 推送：pi-durable 的 watch 会缓存 start 之前的帧，
			// start 之后按顺序补发，客户端因此不会先收到增量、再收到更旧的初始值。
			// 官方示例（test/examples/18-json.ts、31-transcript.ts）同样是先取 watch.value 再 start。
			await stream.writeSSE({ event: "view", data: JSON.stringify(watch.value) });

			watch.start(async (call) => {
				if (stopped) return;
				if (call.kind !== "value") return; // pi-durable 的 watch 失败即终结，不会发 failed call
				try {
					await stream.writeSSE({ event: "view", data: JSON.stringify(call.value) });
				} catch {
					stop();
					clearInterval(ping);
				}
			});

			await ended;
			clearInterval(ping);
			await watch.stop();
		});
	});

	// —— 向前翻页：视图窗口之外的更早条目 ——

	app.get("/api/conversations/:id/entries", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		const after = readEntryBound(c.req.query("after"));
		const upTo = readEntryBound(c.req.query("upTo"));
		if (after !== undefined && upTo !== undefined && upTo > after) {
			// 缺口补页：严格在 (after, upTo) 之间，升序（窗口两端的条目客户端已持有）。
			// ID 有空洞，开区间换算成 EntryQuery 的闭区间，不按差值推算条目数。
			const page = await conversation.entries(
				{
					minEntryId: (after + 1) as EntryId,
					maxEntryId: (upTo - 1) as EntryId,
					order: "ascending",
				},
				ENTRIES_PAGE_LIMIT,
				undefined,
				BACKGROUND_CONTEXT,
			);
			return c.json({ entries: page.items, hasMore: page.next !== undefined });
		}
		const before = readEntryBound(c.req.query("before"));
		if (before === undefined) {
			return c.json(
				{ error: "查询参数应为 before（条目 ID，正整数），或 after + upTo（缺口两端，正整数且 upTo > after）" },
				400,
			);
		}
		const page = await conversation.entries(
			{ maxEntryId: (before - 1) as EntryId, order: "descending" },
			ENTRIES_PAGE_LIMIT,
			undefined,
			BACKGROUND_CONTEXT,
		);
		return c.json({ entries: [...page.items].reverse(), hasMore: page.next !== undefined });
	});

	// —— 本会话可用的技能（创建时定格的快照）：给 composer 的 `/skill:` 补全用 ——

	app.get("/api/conversations/:id/skills", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		const snapshot = await stella.harness.snapshot(SkillSnapshot, conversation.id, BACKGROUND_CONTEXT);
		return c.json({
			skills: readSkillEntries(snapshot).map((entry) => ({
				name: entry.name,
				description: entry.description,
				disableModelInvocation: entry.disableModelInvocation,
			})),
		});
	});

	// —— 上下文页：模型每次请求的前缀（系统提示词 + 工具声明） ——

	app.get("/api/conversations/:id/prompt", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		return c.json(await conversationPrompt(conversation));
	});

	// —— 上下文占用：给 composer 底部的 dsh 风格上下文环 + 分解面板 ——

	app.get("/api/conversations/:id/context", async (c) => {
		const conversation = await requireConversation(stella, c.req.param("id"));
		if (conversation === undefined) return notFoundConversation(c);
		const occupancy = await contextOccupancy(stella, conversation, contextCache);
		return c.json(occupancy);
	});

	// —— 生产模式静态资源：伺服 web/dist ——

	const webDist = stella.config.webDist;
	if (existsSync(webDist)) {
		const root = relative(process.cwd(), webDist).split("\\").join("/");
		app.use("*", serveStatic({ root }));
		app.get("/", (c) =>
			c.text("Stella 正在运行，但 web/dist 缺少 index.html。请先在仓库根执行 npm run build。", 500),
		);
	} else {
		app.get("/", (c) =>
			c.text(
				"Stella API 正在运行。开发模式请用仓库根的 npm run dev（Vite 端口见控制台）；" +
					"生产模式请先 npm run build 再 npm start。",
				200,
			),
		);
	}

	return app;
}

/** 会话设置的响应体：cwd 是当前生效的工作目录，model / thinkingLevel 是会话当前模型与思考强度。 */
function settingsPayload(
	stella: Stella,
	agent: { cwd?: string; model?: ModelRef; thinkingLevel: ModelThinkingLevel },
	preset: string | null,
): {
	cwd: string;
	defaultWorkspace: string;
	custom: boolean;
	model: ModelRef | null;
	preset: string | null;
	thinkingLevel: ModelThinkingLevel;
} {
	return {
		cwd: agent.cwd ?? stella.config.workspaceDir,
		defaultWorkspace: stella.config.workspaceDir,
		custom: agent.cwd !== undefined,
		model: agent.model ?? null, // 创建会话时已写入默认模型；null 仅在旧数据/异常兜底时出现
		preset,
		thinkingLevel: agent.thinkingLevel, // pi-durable 缺省为 off，不会是 undefined
	};
}

/** 请求体 { provider: string, modelId: string }：两个字段都为非空字符串才算合法，否则返回 undefined。 */
function readModelRef(body: unknown): ModelRef | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const provider = (body as { provider?: unknown }).provider;
	const modelId = (body as { modelId?: unknown }).modelId;
	if (typeof provider !== "string" || provider.trim().length === 0) return undefined;
	if (typeof modelId !== "string" || modelId.trim().length === 0) return undefined;
	return { provider: provider.trim(), modelId: modelId.trim() };
}

/** 请求体 { thinkingLevel: ModelThinkingLevel }：不在七档之内的值（含拼写错误）返回 undefined。 */
function readThinkingLevel(body: unknown): ModelThinkingLevel | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const level = (body as { thinkingLevel?: unknown }).thinkingLevel;
	if (typeof level !== "string") return undefined;
	return THINKING_LEVELS.find((candidate) => candidate === level);
}

/** 校验待切换的模型：provider 必须已装，modelId 最好在该 provider 目录里；不合法时返回中文提示。 */
function validateModelChoice(stella: Stella, model: ModelRef): string | undefined {
	if (!stella.registeredProviders.includes(model.provider)) {
		return (
			`provider "${model.provider}" 未启用：没有它的 API key，无法切换到它的模型。` +
			`已启用的 provider：${stella.registeredProviders.join("、") || "（无）"}。`
		);
	}
	if (stella.models.getModel(model.provider, model.modelId) === undefined) {
		const known = stella.models
			.getModels(model.provider)
			.slice(0, 5)
			.map((m) => m.id)
			.join("、");
		return (
			`模型 "${model.provider}/${model.modelId}" 不在该 provider 的目录中。` +
			`可用的模型如：${known}…（完整列表见模型下拉）。`
		);
	}
	return undefined;
}

/** 请求体 { cwd: string | null }：null 表示恢复默认工作区；空串等写法非法返回 undefined。 */
function readCwdChange(body: unknown): string | null | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const cwd = (body as { cwd?: unknown }).cwd;
	if (cwd === null) return null;
	if (typeof cwd !== "string") return undefined;
	const trimmed = cwd.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

/** 校验待设置的工作目录：绝对路径、存在且是目录；不合法时返回中文提示。 */
function validateWorkspaceDir(dir: string): string | undefined {
	if (!isAbsolute(dir)) {
		return `工作目录应为绝对路径，收到的是相对路径："${dir}"。例如 D:\\projects\\demo。`;
	}
	if (!existsSync(dir)) {
		return `目录不存在："${dir}"。请先创建该目录，或改用其他已有路径。`;
	}
	if (!statSync(dir).isDirectory()) {
		return `该路径不是目录："${dir}"。请改用一个目录路径。`;
	}
	return undefined;
}

/** 读取当前消息文本：请求体 { content: string }。 */
function readContent(body: unknown): string | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const content = (body as { content?: unknown }).content;
	if (typeof content !== "string") return undefined;
	const trimmed = content.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * 技能重名警告：清单在**创建会话**时定格，所以警告也放在这一刻——用户刚选了预设，
 * 能对上哪一份被用上。扫描期发现的重名同时进 GET /api/skills 的诊断（技能名为先到先得：
 * 内置目录在前，用户目录在后）。
 */
function warnSkillDuplicates(skills: SkillsStore, presetId: string): void {
	for (const duplicate of skills.duplicates) {
		console.warn(
			`[stella] 技能重名：“${duplicate.name}”（预设 ${presetId}）。` +
				`保留 ${duplicate.keptPath}，忽略 ${duplicate.skippedPath}；请改名，技能不允许重名。`,
		);
	}
}

/** 技能加载条目的 kind（`pi.` 前缀归 pi-durable，宿主只能用其他名字）。 */
export const SKILL_ENTRY_KIND = "stella.skill";

/** 快照里的一条技能（`SkillSnapshot.entries` 是 `Skill[]` 的 JSON）。 */
type SkillSnapshotEntry = Pick<Skill, "name" | "description" | "filePath" | "baseDir" | "disableModelInvocation">;

/** 读会话快照里的技能：没快照/坏 JSON/元素不完整都当作没技能。 */
function readSkillEntries(snapshot: { readonly entries: string } | undefined): readonly SkillSnapshotEntry[] {
	if (snapshot === undefined) return [];
	let entries: unknown;
	try {
		entries = JSON.parse(snapshot.entries);
	} catch {
		return [];
	}
	if (!Array.isArray(entries)) return [];
	return entries.filter((item): item is SkillSnapshotEntry => {
		if (typeof item !== "object" || item === null) return false;
		const value = item as Partial<Record<keyof SkillSnapshotEntry, unknown>>;
		return (
			typeof value.name === "string" &&
			typeof value.description === "string" &&
			typeof value.filePath === "string" &&
			typeof value.baseDir === "string" &&
			typeof value.disableModelInvocation === "boolean"
		);
	});
}

/** `/skill` 展开的结果：成功给正文与展示用的元数据，失败区分「不在会话清单」与「文件读不到」。 */
export type SkillExpansion =
	| {
			readonly text: string;
			readonly name: string;
			readonly filePath: string;
			readonly baseDir: string;
			readonly body: string;
	  }
	| { readonly error: "missing" | "unreadable" };

/**
 * 把技能正文拼在用户要求前面。技能只在本会话创建时的快照里找，不读目录：
 * 快照之外的技能（后来新增的、或预设置没开）返回 `missing`。
 */
export async function expandSkillMessage(
	stella: Stella,
	conversationId: Conversation["id"],
	name: string,
	request: string,
): Promise<SkillExpansion> {
	const snapshot = await stella.harness.snapshot(SkillSnapshot, conversationId, BACKGROUND_CONTEXT);
	const entry = readSkillEntries(snapshot).find((item) => item.name === name);
	if (entry === undefined) return { error: "missing" };
	// 快照由服务端扫描写入，这里再守一道：只读技能根（内置 + 用户目录）里的文件。
	if (!stella.skills.contains(entry.filePath)) return { error: "unreadable" };
	let body: string;
	try {
		body = readFileSync(entry.filePath, "utf8");
	} catch {
		return { error: "unreadable" };
	}
	const content = stripFrontmatter(body);
	// 手动加载的技能可能从未进过系统提示，所以正文里带上目录基准（文案在 prompt/skills.ts）。
	return {
		text: skillsPrompt.messages.loaded(
			{ name: entry.name, baseDir: entry.baseDir, filePath: entry.filePath, body: content },
			request,
		),
		name: entry.name,
		filePath: entry.filePath,
		baseDir: entry.baseDir,
		body: content,
	};
}

/** 去掉 SKILL.md 开头的 frontmatter，只把正文发给模型。 */
function stripFrontmatter(text: string): string {
	const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
	if (!normalized.startsWith("---")) return normalized;
	const end = normalized.indexOf("\n---", 3);
	if (end < 0) return normalized;
	return normalized.slice(end + 4).replace(/^\n+/, "");
}

/** 可选字符串数组字段：缺失或非法返回 undefined，null 表示「全部」。 */
function readOptionalStringArray(body: unknown, key: string): readonly string[] | null | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const value = (body as Record<string, unknown>)[key];
	if (value === null) return null;
	if (!Array.isArray(value)) return undefined;
	const names: string[] = [];
	for (const item of value) {
		if (typeof item !== "string" || item.trim().length === 0) return undefined;
		names.push(item.trim());
	}
	return names;
}

/** 模型 key 数组（provider/modelId）：任一条目形状非法时整个请求判为非法；结果去重。 */
function readModelKeys(body: unknown, key: string): readonly string[] | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const value = (body as Record<string, unknown>)[key];
	if (!Array.isArray(value)) return undefined;
	const keys: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		if (typeof item !== "string") return undefined;
		const modelKey = item.trim();
		const slash = modelKey.indexOf("/");
		if (slash <= 0 || slash === modelKey.length - 1) return undefined;
		if (seen.has(modelKey)) continue;
		seen.add(modelKey);
		keys.push(modelKey);
	}
	return keys;
}

/** 可选字符串字段：缺失返回 undefined，非法（不是字符串/空串）返回 null。 */
function readOptionalString(body: unknown, key: string): string | undefined | null {
	if (typeof body !== "object" || body === null) return undefined;
	const value = (body as Record<string, unknown>)[key];
	if (value === undefined) return undefined;
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

/** 可选原始字符串字段：缺失返回 undefined，非法（不是字符串/空串）返回 null；不做 trim。 */
function readRawString(body: unknown, key: string): string | undefined | null {
	if (typeof body !== "object" || body === null) return undefined;
	const value = (body as Record<string, unknown>)[key];
	if (value === undefined) return undefined;
	if (typeof value !== "string" || value.length === 0) return null;
	return value;
}

/** 请求体 { continue: true }：续跑当前上下文，不新增用户消息。 */
function readContinue(body: unknown): boolean {
	return typeof body === "object" && body !== null && (body as { continue?: unknown }).continue === true;
}

/** 请求体 { whenBusy?: "steer" | "followUp" | "reject" }：缺失返回 undefined，非法返回 null。 */
function readWhenBusy(body: unknown): "steer" | "followUp" | "reject" | undefined | null {
	if (typeof body !== "object" || body === null) return undefined;
	const value = (body as { whenBusy?: unknown }).whenBusy;
	if (value === undefined) return undefined;
	return value === "steer" || value === "followUp" || value === "reject" ? value : null;
}

/** 请求体 { instructions?: string }：缺失/空串返回 undefined，非字符串返回 null。 */
function readCompactInstructions(body: unknown): string | undefined | null {
	if (typeof body !== "object" || body === null) return undefined;
	const value = (body as { instructions?: unknown }).instructions;
	if (value === undefined) return undefined;
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

/** 条目翻页边界：条目 ID 为正整数；缺失或非法时 undefined。 */
function readEntryBound(raw: string | undefined): number | undefined {
	if (raw === undefined) return undefined;
	const value = Number.parseInt(raw, 10);
	return Number.isInteger(value) && value >= 1 ? value : undefined;
}

/** 请求体 { at: number }：要分支的条目 ID（正整数）；缺失或非法时 undefined。 */
function readEntryId(body: unknown): number | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const value = (body as { at?: unknown }).at;
	return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

/** 请求体 { requestId?: string }：相同 requestId 的重复提交会被去重（GLOSSARY「提交」）。 */
function readRequestId(body: unknown): string | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const requestId = (body as { requestId?: unknown }).requestId;
	return typeof requestId === "string" && requestId.length > 0 ? requestId : undefined;
}

async function requireConversation(stella: Stella, rawId: string): Promise<Conversation | undefined> {
	const id = Number.parseInt(rawId, 10);
	if (!Number.isInteger(id) || id < 1) return undefined;
	return stella.harness.conversation(id as Conversation["id"], BACKGROUND_CONTEXT);
}

/**
 * 把 fork 点归一到轮次末尾（GLOSSARY「轮次」）：一轮从用户输入开始，到下一次用户输入之前结束。
 * 从 at 往后扫到下一条 `pi.user` / 技能条目之前；已到会话末尾就是最后一条。
 * 这样即使收尾回答后面还跟着工具结果或通知，分支也不会停在半轮上。
 */
async function roundEndEntry(conversation: Conversation, at: EntryId): Promise<EntryId> {
	let last: EntryId = at;
	let scanned = 0;
	let cursor: Cursor | undefined;
	for (;;) {
		const page = await conversation.entries(
			{ minEntryId: at, order: "ascending" },
			100,
			cursor,
			BACKGROUND_CONTEXT,
		);
		for (const entry of page.items) {
			if (entry.id !== at && (entry.kind === "pi.user" || entry.kind === SKILL_ENTRY_KIND)) return last;
			last = entry.id;
			if (++scanned >= ROUND_SCAN_LIMIT) return last;
		}
		cursor = page.next;
		if (cursor === undefined) return last;
	}
}

/** 侧栏已占用的会话标题（分支标题递增时跳过）；只算宿主会话，已删除的不算。 */
async function conversationTitles(stella: Stella): Promise<Set<string>> {
	return stella.harness.commit(async (tx) => {
		const titles = new Set<string>();
		const page = await tx.scanConversations({}, 500);
		for (const record of page.items) {
			if (record.owner !== undefined) continue;
			const meta = await tx.doc(ConversationMeta, record.id);
			if (meta.deleted || meta.title === null || meta.title.trim().length === 0) continue;
			titles.add(meta.title);
		}
		return titles;
	}, BACKGROUND_CONTEXT);
}

/** 分支会话的标题：父标题后追加递增序号，跳过已占用的标题（`标题(1)`、`标题(2)`…）。 */
function forkedTitle(parent: string | null, taken: ReadonlySet<string>): string {
	const base = parent === null || parent.trim().length === 0 ? "会话" : parent.trim();
	let next = incrementTitle(base);
	while (taken.has(next)) next = incrementTitle(next);
	return next;
}

/** 末位 `(N)` 递增；没有序号时从 `(1)` 开始。 */
function incrementTitle(title: string): string {
	const match = /^(.*?)\((\d+)\)$/.exec(title);
	if (match !== null && match[1] !== undefined && match[2] !== undefined) {
		return `${match[1]}(${Number.parseInt(match[2], 10) + 1})`;
	}
	return `${title}(1)`;
}

/** 创建会话的 init 回调：在创建 commit 里写入会话元数据初值（创建时间、预设）。 */
async function writeMeta(
	tx: Tx,
	conversationId: Conversation["id"],
	preset: string,
	skills: readonly Skill[],
): Promise<void> {
	Object.assign(await tx.doc(ConversationMeta, conversationId), initialConversationMeta(), { preset });
	// 技能清单在这一刻定格：之后目录增删改都不会动这个会话的系统提示（保住模型侧的前缀缓存）。
	await writeSkillSnapshot(tx, conversationId, skills);
}

/** 把当前技能清单写进会话快照（创建会话与复用空白会话共用）。 */
async function writeSkillSnapshot(
	tx: Tx,
	conversationId: Conversation["id"],
	skills: readonly Skill[],
): Promise<void> {
	Object.assign(await tx.doc(SkillSnapshot, conversationId), {
		catalog: renderSkillsCatalog(skills),
		entries: JSON.stringify(skills),
	});
}

function notFoundConversation(c: Context): Response {
	return c.json({ error: "会话不存在" }, 404);
}

/**
 * 等待一次提交尘埃落定，并按 pi-durable README 的用法在 commit 中读取 AssistantEntry：
 * 回答由 generation 提交为 pi.assistant 条目，经 watch 到达前端；此处读取既是 README
 * 用法的落实，也保证回答条目落定后才结束这次提交的处理。
 *
 * settled.status 非 done 时（unanswered：运行失败、被停止，或排队中的提交随停止被撤回）
 * 不产生回答条目；失败原因（runFailure）与排队状态都在 view.docs 里，前端据此渲染错误卡片
 * 与「等待中」，此处只留服务端日志。
 */
async function settleSubmission(conversation: Conversation, submission: Submission): Promise<void> {
	try {
		const settled = await submission.wait(BACKGROUND_CONTEXT);
		if (settled.status === "done" && settled.type !== "write") {
			await conversation.commit(async (tx) => {
				await tx.entry(AssistantEntry, settled.answer);
				touchConversation(await tx.doc(ConversationMeta, conversation.id));
			}, BACKGROUND_CONTEXT);
		} else if (settled.status === "unanswered") {
			if (settled.reason === "aborted") {
				console.info(`[stella] 提交 ${submission.id} 已被用户停止，已生成的部分已保留`);
			} else {
				console.error(`[stella] 提交 ${submission.id} 未获回答：${settled.reason}`, settled.detail);
			}
		}
	} catch (error) {
		console.error(`[stella] 提交 ${submission.id} 处理失败：`, error);
	}
}

// —— 请求前缀：系统提示词与工具声明 ——

/** `GET /api/conversations/:id/prompt` 的响应：模型请求的上下文前缀。 */
interface ConversationPrompt {
	/** 完整系统提示词：`content` 加上有序 section（section 自带 `<key>` 标签）。首轮请求前为空串。 */
	readonly systemPrompt: string;
	/** 本轮会提供给模型的工具声明。 */
	readonly tools: readonly {
		readonly name: string;
		readonly description: string;
		readonly parameters: unknown;
	}[];
}

/**
 * 回放会话的 `pi.system` 条目得到系统提示词，再取 agent 的工具声明。
 * 系统提示词在第一次运行开始时写入会话，之后基本固定（前缀缓存的前提，见 ADR-0005）；
 * 重置会话后，下一次请求会按当时的 section 重新渲染。
 */
async function conversationPrompt(conversation: Conversation): Promise<ConversationPrompt> {
	const [context, agent] = await Promise.all([
		conversation.context(BACKGROUND_CONTEXT),
		conversation.agent(BACKGROUND_CONTEXT),
	]);
	return {
		systemPrompt: getCurrentSystemPrompt(context.messages),
		tools: agent.tools.map((tool) => {
			const declaration = toToolDeclaration(tool);
			return {
				name: declaration.name,
				description: declaration.description ?? "",
				parameters: declaration.parameters,
			};
		}),
	};
}

// —— 上下文占用估算（dsh ContextMeter 的等价物） ——

/** `GET /api/conversations/:id/context` 的响应。 */
interface ContextOccupancy {
	/** 已用上下文 token：优先最近一次模型请求的 `usage.input`，没有时用估算。 */
	readonly usedTokens: number;
	/** 当前模型的 contextWindow；未知为 null。 */
	readonly windowTokens: number | null;
	/** usedTokens / windowTokens，0–100；窗口未知为 null。 */
	readonly percent: number | null;
	/** 系统提示 / 工具定义 / 消息的估算分解，按 usedTokens 等比缩放。 */
	readonly breakdown: { readonly system: number; readonly tools: number; readonly messages: number };
	readonly model: ModelRef | null;
	/** 是否没有 provider usage、只能用字符启发式估算。 */
	readonly estimated: boolean;
}

type OccupancyCache = Map<number, { readonly key: string; readonly value: ContextOccupancy }>;

/**
 * 计算一个会话的上下文占用。缓存键 = 最新条目 + 模型 + 工具集，流式 partial 不触发重算。
 * 「已用」优先用最近一次 assistant 请求的 `usage.input`（provider 报的 prompt tokens），
 * 没有时按字符启发式（ASCII 4 字符/token，CJK 约 1 token/1.5 字符）估算。
 */
async function contextOccupancy(
	stella: Stella,
	conversation: Conversation,
	cache: OccupancyCache,
): Promise<ContextOccupancy> {
	const agent = await conversation.agent(BACKGROUND_CONTEXT);
	const model = agent.model ?? null;
	const newestPage = await conversation.entries({}, 1, undefined, BACKGROUND_CONTEXT);
	const newest = newestPage.items[0];
	const key = `${newest?.id ?? 0}:${model?.provider ?? ""}/${model?.modelId ?? ""}:${agent.tools
		.map((tool) => tool.name)
		.join(",")}`;
	const cached = cache.get(conversation.id);
	if (cached?.key === key) return cached.value;

	const [context, recent] = await Promise.all([
		conversation.context(BACKGROUND_CONTEXT),
		conversation.entries({}, 20, undefined, BACKGROUND_CONTEXT),
	]);
	const estimate = estimateContext(context.messages, agent.tools);
	let usageInput: number | undefined;
	for (const entry of recent.items) {
		if (entry.kind !== "pi.assistant") continue;
		const message = entry.model?.[0] as { usage?: { input?: unknown } } | undefined;
		if (typeof message?.usage?.input === "number" && message.usage.input > 0) {
			usageInput = message.usage.input;
			break;
		}
	}
	const usedTokens = usageInput ?? estimate.total;
	const windowTokens =
		model === null ? null : (stella.models.getModel(model.provider, model.modelId)?.contextWindow ?? null);
	const percent =
		windowTokens === null || windowTokens <= 0 ? null : Math.min(100, (usedTokens / windowTokens) * 100);
	const value: ContextOccupancy = {
		usedTokens,
		windowTokens,
		percent,
		breakdown: scaleBreakdown(estimate.breakdown, usedTokens, estimate.total),
		model,
		estimated: usageInput === undefined,
	};
	cache.set(conversation.id, { key, value });
	if (cache.size > 200) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	return value;
}

function estimateContext(
	messages: readonly unknown[],
	tools: readonly { readonly name: string; readonly description?: string; readonly parameters?: unknown }[],
): { readonly total: number; readonly breakdown: { readonly system: number; readonly tools: number; readonly messages: number } } {
	let system = 0;
	let toolsTokens = 0;
	let messagesTokens = 0;
	for (const tool of tools) {
		toolsTokens += estimateTokens(tool.name);
		toolsTokens += estimateTokens(tool.description ?? "");
		if (tool.parameters !== undefined) {
			try {
				toolsTokens += estimateTokens(JSON.stringify(tool.parameters));
			} catch {
				// 非 JSON 的 schema 不可能，防御性忽略
			}
		}
	}
	for (const message of messages) {
		const tokens = estimateMessage(message);
		const role = (message as { role?: unknown }).role;
		if (role === "system") system += tokens;
		else messagesTokens += tokens;
	}
	return { total: system + toolsTokens + messagesTokens, breakdown: { system, tools: toolsTokens, messages: messagesTokens } };
}

function estimateMessage(message: unknown): number {
	if (typeof message !== "object" || message === null) return 0;
	const content = (message as { content?: unknown }).content;
	let total = 0;
	if (typeof content === "string") {
		total += estimateTokens(content);
	} else if (Array.isArray(content)) {
		for (const block of content) {
			if (typeof block === "string") {
				total += estimateTokens(block);
				continue;
			}
			if (typeof block !== "object" || block === null) continue;
			const value = block as { type?: unknown; text?: unknown; name?: unknown; arguments?: unknown };
			if (typeof value.text === "string") total += estimateTokens(value.text);
			if (typeof value.name === "string") total += estimateTokens(value.name);
			if (value.arguments !== undefined) {
				try {
					total += estimateTokens(JSON.stringify(value.arguments));
				} catch {
					// 防御性忽略
				}
			}
			if (value.type === "image") total += 800; // 图片按固定估算，不读像素
		}
	}
	// 系统消息的正文在 sections 里（content 为空串）；人设与 codemode 段都在这里。
	const sections = (message as { sections?: unknown }).sections;
	if (typeof sections === "object" && sections !== null) {
		for (const text of Object.values(sections)) {
			if (typeof text === "string") total += estimateTokens(text);
		}
	}
	return total;
}

/** 粗略 token 估算：ASCII 4 字符/token，CJK 约 1 token/1.5 字符。 */
function estimateTokens(text: string): number {
	let ascii = 0;
	let wide = 0;
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		if (code < 0x2e80) ascii += 1;
		else wide += 1;
	}
	return Math.ceil(ascii / 4 + wide * 1.5);
}

/** 把估算分解按实际 usedTokens 等比缩放，保证三段之和接近 usedTokens。 */
function scaleBreakdown(
	breakdown: { readonly system: number; readonly tools: number; readonly messages: number },
	usedTokens: number,
	estimatedTotal: number,
): ContextOccupancy["breakdown"] {
	if (estimatedTotal <= 0) return { system: usedTokens, tools: 0, messages: 0 };
	const scale = usedTokens / estimatedTotal;
	const system = Math.round(breakdown.system * scale);
	const tools = Math.round(breakdown.tools * scale);
	return { system, tools, messages: Math.max(0, usedTokens - system - tools) };
}
