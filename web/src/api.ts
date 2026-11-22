/**
 * 服务端契约（SSE view / REST）：类型与 fetch 封装。
 * 从 legacy/main.ts 平移，UI 框架无关。
 *
 * 所有请求统一带登录票据（`Authorization: Bearer`）——见 auth.ts 与 ADR-0004。
 */
import { authHeaders, notifyUnauthorized } from "./auth";

// —— 服务端数据形状（SSE view / REST 翻页） ——

export interface ContentBlock {
	type: string;
	text?: string;
	name?: string;
	/** 工具调用块（pi.assistant 里）：id 关联 pi.tool-result 条目与 pi.live.tools 槽位 */
	id?: string;
	arguments?: Record<string, unknown>;
	argumentsError?: string;
	/** 思考块（pi-ai 的 ThinkingContent）：正文。 */
	thinking?: string;
	/** 思考块被安全过滤抹掉（原文不可读，密文在 thinkingSignature 里）。 */
	redacted?: boolean;
}

export interface ModelMessage {
	role: string;
	content: string | ContentBlock[];
	/** 该条消息的时间戳（epoch 毫秒）；用户与助手消息都有。 */
	timestamp?: number;
	/** 助手消息的本次用量（token 与成本）。 */
	usage?: TokenUsage;
	/** 助手消息的本次耗时（毫秒，来源侧测得）。 */
	durationMs?: number;
	/** 回答条目的停止原因："error" 表示这次尝试失败（pi-durable 保留的错误 attempt）。 */
	stopReason?: string;
	/** stopReason 为 "error" 时的底层错误文本。 */
	errorMessage?: string;
}

/** pi.tool-result 条目的 model[0]：工具结果，与 assistant 的 toolCall 块按 toolCallId 关联。 */
export interface ToolResultMessage {
	role: "toolResult";
	toolCallId?: string;
	toolName?: string;
	content: ContentBlock[];
	isError?: boolean;
}

/** pi.live.tools 槽位：当前工具轮次一个调用的运行态。 */
export interface LiveToolSlot {
	callId?: string;
	name?: string;
	status?: "pending" | "running" | "done";
	output?: string;
}

export interface ChatEntry {
	id: number;
	kind: string;
	model?: ModelMessage[];
	/** 自定义条目的载荷（如 `/skill:` 加载的技能名与正文）；服务端决定形状。 */
	data?: unknown;
}

/** 技能加载条目的 kind（与 `server/src/api.ts` 的 `SKILL_ENTRY_KIND` 一致）。 */
export const SKILL_ENTRY_KIND = "stella.skill";

/** 技能加载条目的载荷：气泡里的要求与侧边展开的正文。 */
export interface SkillEntryData {
	readonly name: string;
	readonly request: string;
	readonly body: string;
}

/** 读技能条目载荷：形状不对就当普通消息处理。 */
export function readSkillEntryData(entry: { kind: string; data?: unknown }): SkillEntryData | undefined {
	if (entry.kind !== SKILL_ENTRY_KIND) return undefined;
	if (typeof entry.data !== "object" || entry.data === null) return undefined;
	const value = entry.data as Partial<Record<keyof SkillEntryData, unknown>>;
	if (typeof value.name !== "string") return undefined;
	return {
		name: value.name,
		request: typeof value.request === "string" ? value.request : "",
		body: typeof value.body === "string" ? value.body : "",
	};
}

export interface LiveRun {
	/** 本次运行的第一个条目：回答条目的 id 必不小于它，用于 partial 去重。 */
	first?: number;
}

export interface LiveDoc {
	run?: LiveRun | null;
	generation?: { message?: ModelMessage } | null;
	tools?: LiveToolSlot[] | null;
	/** 运行结束无回答时的失败原因（含 detail 与失败运行的首条目 id），下一次运行开始时清除。 */
	runFailure?: { reason?: string; detail?: string; first?: number; inputs?: number[] };
}

/** pi.inbox 排队项：等待放置的提交（用户输入，mode 为 steer/followUp）。 */
export interface InboxItemView {
	id: number;
	mode?: string;
	/** 用户消息内容（string 或内容块数组）；write 型排队项无此字段，本端不发送。 */
	content?: string | ContentBlock[];
}

export interface SseView {
	conversation: { id: number };
	entries: ChatEntry[];
	before?: number;
	docs: {
		"pi.live"?: LiveDoc;
		"pi.inbox"?: { items?: InboxItemView[] };
		"pi.usage"?: UsageDoc;
		"pi.agent"?: { model?: ModelRefPayload };
	};
}

export interface EntriesPage {
	entries: ChatEntry[];
	hasMore: boolean;
}

/** pi.usage 的一次用量（pi-ai Usage 的 JSON 形状，取展示需要的字段）。 */
export interface TokenUsage {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	totalTokens?: number;
	cost?: { total?: number };
}

/** view.docs["pi.usage"]：按 provider/model 与工具名累计。 */
export interface UsageDoc {
	models?: Record<string, TokenUsage>;
	tools?: Record<string, TokenUsage>;
}

/** GET /api/presets 的条目。 */
export interface PresetSummary {
	id: string;
	name: string;
	description?: string;
	builtin: boolean;
	default: boolean;
	extensions: string[] | null;
	/** null = 全部已发现技能。 */
	skills: string[] | null;
	tools: string[] | null;
	missing: string[];
}

/** GET /api/skills 返回的一个技能（与服务端 Skill 同形）。 */
export interface SkillSummary {
	name: string;
	description: string;
	filePath: string;
	baseDir: string;
	disableModelInvocation: boolean;
}

/** GET /api/skills 响应：目录、扫描结果与坏文件诊断。 */
export interface SkillsResponse {
	/** 用户可写的技能目录（内置技能目录之外）。 */
	dir: string;
	/** 随代码发布的内置技能目录（只读）。 */
	builtinDir: string;
	skills: SkillSummary[];
	diagnostics: { severity: string; message: string; path: string }[];
}

export interface PresetsResponse {
	presets: PresetSummary[];
	defaultPreset: string;
	defaultMaxTurns: number;
}

/** GET /api/conversations/:id/context：上下文占用。 */
export interface ContextOccupancy {
	usedTokens: number;
	windowTokens: number | null;
	percent: number | null;
	breakdown: { system: number; tools: number; messages: number };
	model: ModelRefPayload | null;
	estimated: boolean;
}

/** 模型的一个工具声明（GET /api/conversations/:id/prompt）。 */
export interface PromptTool {
	name: string;
	description: string;
	/** 参数 JSON Schema（TypeBox 输出，原样透传）。 */
	parameters: unknown;
}

/**
 * GET /api/conversations/:id/prompt：模型请求的上下文前缀。
 * 系统提示词由服务端回放 `pi.system` 条目得出，与发给 provider 的文本一致；
 * 首次运行前为空串（条目尚未写入）。
 */
export interface ConversationPrompt {
	systemPrompt: string;
	tools: PromptTool[];
}

export interface ConversationSummary {
	id: number;
	title: string | null;
	createdAt?: number;
	/** 最近活动时间（epoch 毫秒）；旧会话缺失时回落 createdAt。 */
	updatedAt?: number;
	preset?: string | null;
	/** 已归档：默认不出现在侧栏，可通过筛选查看并取消归档恢复。 */
	archived?: boolean;
	/** 空白会话：尚未发出首条用户消息，不计入侧栏会话列表，新建时优先复用。 */
	blank?: boolean;
}

/** GET/PUT 会话设置的响应体：cwd 为当前生效值，defaultWorkspace 为服务端默认工作区。 */
export interface WorkspaceSettings {
	cwd: string;
	defaultWorkspace: string;
	custom: boolean;
	model: ModelRefPayload | null;
	preset: string | null;
}

/** 服务端目录探测的一行：子目录、面包屑或快捷位置。 */
export interface DirectoryEntry {
	name: string;
	path: string;
	hidden: boolean;
}

/** GET /api/fs/directories 的响应：列的是**服务端**文件系统，远程部署时与浏览器本机无关。 */
export interface DirectoryListing {
	path: string;
	parent: string | null;
	home: string;
	workspace: string;
	/** 服务端平台（`linux` / `win32` / `darwin`…），用于提示这是哪台机器的路径。 */
	platform: string;
	/** 服务端路径分隔符；客户端不自己猜 Windows 反斜杠。 */
	separator: "/" | "\\";
	roots: DirectoryEntry[];
	crumbs: DirectoryEntry[];
	entries: DirectoryEntry[];
	truncated: boolean;
}

/** 模型引用（provider/modelId），与服务端 ModelRef 同形。 */
export interface ModelRefPayload {
	provider: string;
	modelId: string;
}

/** GET /api/models 的目录条目。 */
export interface ModelInfo extends ModelRefPayload {
	providerName: string;
	name: string;
	selected?: boolean;
}

/** GET /api/models 响应：目录 + 默认模型 + （配置的默认模型不可用时的）回落信息。 */
export interface ModelCatalog {
	models: ModelInfo[];
	defaultModel: ModelRefPayload;
	defaultModelFallback?: { from: string; to: ModelRefPayload };
}

export interface ConversationList {
	conversations: ConversationSummary[];
}

// —— fetch ——

/** 注入登录票据（调用方显式给了 authorization 时不覆盖）。 */
function withAuth(init?: RequestInit): RequestInit {
	const headers = new Headers(init?.headers);
	const auth = authHeaders();
	if (auth !== undefined && !headers.has("authorization")) {
		for (const [name, value] of Object.entries(auth)) headers.set(name, value);
	}
	return { ...init, headers };
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, withAuth(init));
	if (response.status === 401) notifyUnauthorized();
	if (!response.ok) {
		const body = (await response.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `请求失败（${response.status}）：${url}`);
	}
	return (await response.json()) as T;
}

/** 技能目录与扫描结果（管理页用）。 */
export function fetchSkills(): Promise<SkillsResponse> {
	return fetchJson<SkillsResponse>("/api/skills");
}

/** 会话的上下文前缀（系统提示词 + 工具声明）。 */
export function fetchConversationPrompt(id: number): Promise<ConversationPrompt> {
	return fetchJson<ConversationPrompt>(`/api/conversations/${id}/prompt`);
}

/** GET /api/conversations/:id/skills 的一条技能：会话创建时定格的快照（含仅手动技能）。 */
export interface ConversationSkill {
	name: string;
	description: string;
	disableModelInvocation: boolean;
}

/** 本会话可用的技能：给 composer 的 `/skill:` 补全用（与 `/skill` 提交时的校验同一份数据）。 */
export function fetchConversationSkills(conversationId: number): Promise<{ skills: ConversationSkill[] }> {
	return fetchJson<{ skills: ConversationSkill[] }>(`/api/conversations/${conversationId}/skills`);
}

/** 列出服务端文件系统的一级子目录（缺省主目录）；signal 用于取消被覆盖的探测。 */
export function fetchDirectoryListing(path?: string, signal?: AbortSignal): Promise<DirectoryListing> {
	const query = path === undefined || path.length === 0 ? "" : `?path=${encodeURIComponent(path)}`;
	return fetchJson<DirectoryListing>(`/api/fs/directories${query}`, { signal });
}

/** 在服务端目录下新建一级子目录（非递归）。 */
export function createServerDirectory(path: string, name: string): Promise<{ path: string }> {
	return postJson<{ path: string }>("/api/fs/directories", { path, name });
}

/**
 * 是否是本机图片路径：对话里用 `![说明](C:/x.png)` 引用服务端图片时走 `/api/fs/image`。
 *
 * 只认绝对路径（Windows 盘符、UNC、POSIX 根）；相对路径与 http(s) 链接一律不当成本机图片。
 */
export function isLocalImagePath(url: string): boolean {
	return /^[A-Za-z]:[\\/]/.test(url) || /^\\\\[^\\]/.test(url) || /^\/(?!\/)/.test(url);
}

/** 已取回的图片 blob URL：同一路径只取一次（重新渲染不重复请求）。 */
const localImageUrls = new Map<string, Promise<string>>();

/** 取本机图片的 blob URL（带登录票据；失败从缓存里摸掉，下次重试）。 */
export function localImageUrl(path: string): Promise<string> {
	const cached = localImageUrls.get(path);
	if (cached !== undefined) return cached;
	const pending = fetch(`/api/fs/image?path=${encodeURIComponent(path)}`, withAuth()).then(async (response) => {
		if (response.status === 401) notifyUnauthorized();
		if (!response.ok) {
			const body = (await response.json().catch(() => ({}))) as { error?: string };
			throw new Error(body.error ?? `图片加载失败（${response.status}）`);
		}
		return URL.createObjectURL(await response.blob());
	});
	localImageUrls.set(path, pending);
	pending.catch(() => localImageUrls.delete(path));
	return pending;
}

/** 写回某个预设的技能开关：null = 全部。 */
export function updatePresetSkills(presetId: string, skills: string[] | null): Promise<void> {
	return putJson<{ ok: true }>(`/api/presets/${encodeURIComponent(presetId)}/skills`, { skills }).then(() => undefined);
}

export function postJson<T>(url: string, body: unknown): Promise<T> {
	return fetchJson<T>(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

export function putJson<T>(url: string, body: unknown): Promise<T> {
	return fetchJson<T>(url, {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

/** 非 objec 成功体（204 / {ok:true}）的宽松 POST/PUT/DELETE。 */
export async function postOk(url: string, body?: unknown): Promise<{ ok: true; error?: undefined } | { ok: false; error: string }> {
	const response = await fetch(url, withAuth({
		method: "POST",
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	}));
	if (response.status === 401) notifyUnauthorized();
	if (!response.ok) {
		const payload = (await response.json().catch(() => ({}))) as { error?: string };
		return { ok: false, error: payload.error ?? `请求失败（${response.status}）` };
	}
	return { ok: true };
}

// —— 文本抽取（string 或内容块数组 → 文本） ——

export function extractTextOf(content: string | ContentBlock[] | undefined): string {
	if (content === undefined) return "";
	if (typeof content === "string") return content;
	return content
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text ?? "")
		.join("");
}

export function extractText(message: ModelMessage | undefined): string {
	return message === undefined ? "" : extractTextOf(message.content);
}

/** 思考块抽取（string content 没有思考，返回 ""）。 */
export function extractThinkingOf(content: string | ContentBlock[] | undefined): string {
	if (content === undefined || typeof content === "string") return "";
	return content
		.filter((block) => block.type === "thinking" && block.redacted !== true && typeof block.thinking === "string")
		.map((block) => (block.thinking ?? "").trim())
		.filter((text) => text.length > 0)
		.join("\n\n")
		.trim();
}

export function extractThinking(message: ModelMessage | undefined): string {
	return message === undefined ? "" : extractThinkingOf(message.content);
}

export function isToolResult(message: ModelMessage | undefined): message is ToolResultMessage {
	return message?.role === "toolResult";
}

/** 流式 partial 里 id 匹配的 toolCall 块（运行中槽位的参数来源）。 */
export function partialToolCall(partial: ModelMessage | undefined, callId: string): ContentBlock | undefined {
	const content = partial?.content;
	if (!Array.isArray(content)) return undefined;
	return content.find((block) => block.type === "toolCall" && block.id === callId);
}

/** 工具结果的输出文本（content 里的 text 块）。 */
export function resultText(result: ToolResultMessage): string {
	return (result.content ?? [])
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text ?? "")
		.join("");
}

export function modelKey(model: ModelRefPayload): string {
	return `${model.provider}/${model.modelId}`;
}
