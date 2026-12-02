/**
 * 应用状态与渲染内核（React-free；组件经 useSyncExternalStore 订阅）：
 *
 * - appSource：全局快照（列表/工作区/预设/目录/连接/toast/确认框……），低频。
 * - flow：消息流节点。每 key 一个 NodeSource（快照引用不变不通知）——
 *   流式 partial 只更新 `streaming` 节点且经 rAF 合帧；历史节点零重渲。
 * - 结构判定：条目尾 id / run / inbox / tools 任一变化才算结构变更，立即发布。
 * - SSE：view 事件 → transcript.merge → 派生 flow；断线带 ?from= 重连。
 */

import {
	SKILL_ENTRY_KIND,
	type ChatEntry,
	type ContentBlock,
	type ContextOccupancy,
	type ConversationList,
	type ConversationSummary,
	type EntriesPage,
	type LiveDoc,
	type LiveToolSlot,
	type ModelCatalog,
	type ModelRefPayload,
	type ModelMessage,
	type PresetsResponse,
	type SseView,
	type ThinkingLevel,
	type ToolResultMessage,
	type UsageDoc,
	type WorkspaceSettings,
	extractText,
	extractThinking,
	fetchJson,
	fetchRunningConversations,
	isToolResult,
	modelKey,
	partialToolCall,
	postJson,
	postOk,
	putJson,
	readSkillEntryData,
	resultText,
} from "../api";
import { failureCardText, noticeForEntry, skillFromToolCall, stoppedText, summarizeToolCall } from "./labels";
import { thinkingLevelLabel } from "./thinking";
import { isHeroEmpty } from "./hero-empty";
import { type CommandSpec, parseCommand } from "./commands";
import {
	ARCHIVE_FILTER_KEY,
	type ArchiveFilter,
	firstOpenable,
	isArchived,
	isBlank,
	normalizeArchiveFilter,
	reusableBlank,
	sessionTitle,
} from "./session-filter";
import {
	loadUnreadSessions,
	nextUnreadSessions,
	pruneUnreadSessions,
	sameSessionIds,
	saveUnreadSessions,
} from "./session-status";
import {
	authHeaders,
	clearCredential,
	fetchAuthStatus,
	loginRequest,
	notifyUnauthorized,
	setUnauthorizedHandler,
	writeCredential,
} from "../auth";
import { SseHttpError, type SseFrame, streamSse } from "../sse";
import { newRequestId } from "../platform";
import { NodeBus, Source } from "./node-bus";
import { LEGACY_FAVORITES_KEY, readLegacyFavorites, sameFavorites } from "./model-favorites";
import { Transcript } from "./transcript";
import { LiveRateMeter, type LiveRate } from "./live-rate";

export { failureCardText, stoppedText };

/** 准入状态：问服务端中 / 等登录 / 可用。 */
export type AuthState = "checking" | "gated" | "ready";

/** SSE 传输句柄：fetch 流没有 close()，实现里换成 abort。 */
interface SseHandle {
	close(): void;
}

// —— 流节点 ——

/** 工具调用折叠行的展示状态。 */
export interface ToolCard {
	name: string;
	summary: string;
	argsText: string;
	output: string | undefined;
	isError: boolean;
	status: "done" | "running" | "pending" | "lost";
	/**
	 * 这次调用读的是技能文件（`…/skills/<名字>/SKILL.md`）：界面按技能卡渲染，
	 * 与 `/skill:` 加载的技能同一种卡片。
	 */
	skill?: string;
}

export type FlowNode =
	| {
			key: string;
			type: "user";
			text: string;
			reveal: boolean;
			timestamp?: number;
	  }
	/**
	 * `/skill:<名字>` 加载的技能：紧跟在用户消息之后的一条独立卡片（属于 agent 侧
	 * 的流水，和思考块 / 工具卡同一条视觉线），正文只在展开时渲染。
	 */
	| {
			key: string;
			type: "skill";
			name: string;
			body: string;
	  }
	| {
			key: string;
			type: "assistant";
			/** 该回答的条目 ID：分支（fork）以此为锚点，服务端再归一到轮次末尾。 */
			entryId: number;
			text: string;
			calls: ToolCard[];
			reveal: boolean;
			timestamp?: number;
			tokens?: number;
			/** 该回答的思考正文（pi-ai thinking 块；为空则不带该字段）。 */
			thinking?: string;
			/** 该回答是被中断的（stopReason: aborted，例如服务崩溃/手动停止留下的部分回答）。 */
			aborted?: boolean;
			/** 本回合最后一条回答（收尾）；ChatFlow 据此把与前面工具流水的间距拉大一档。 */
			finale?: boolean;
	  }
	| { key: string; type: "assistant-error"; message: string }
	| { key: string; type: "streaming"; text: string; thinking?: string }
	| { key: string; type: "tool"; card: ToolCard }
	| { key: string; type: "running" }
	| { key: string; type: "stopped"; text: string }
	| { key: string; type: "notice"; label: string; detail?: string }
	| { key: string; type: "error"; reason: string; detail: string | undefined }
	| { key: string; type: "gap"; after: number; upTo: number }
	| { key: string; type: "load-earlier" };

// —— 全局快照 ——

/** 待确认的侧栏动作：删除（永久隐藏）或归档（先停运行）。 */
export interface ConfirmRequest {
	action: "delete" | "archive";
	target: ConversationSummary;
}

export interface AppSnapshot {
	conversations: readonly ConversationSummary[];
	conversationId: number | undefined;
	connected: boolean;
	/** 当前会话的工作区与模型设置（cwd / model / preset）。 */
	workspace: WorkspaceSettings | undefined;
	/**
	 * 设置是否还在加载（刚切到另一个会话）。
	 * 期间界面上继续用上一份设置渲染（不然侧栏会跳成「本地工作区」、回复框会变成
	 * 「工作目录」/「加载中…」），但不允许拿它做选择——「换工作目录」的起点必须是
	 * 当前会话自己的目录。
	 */
	settingsPending: boolean;
	presets: PresetsResponse["presets"];
	defaultPreset: string;
	preset: string | null;
	context: ContextOccupancy | null;
	busyEnter: "queue" | "steer";
	modelCatalog: ModelCatalog | undefined;
	favorites: readonly string[];
	busy: boolean;
	/**
	 * hero 空态：有会话但无内容（composer 居中）。
	 * 首帧到达前不算空：切换会话时转写一定是空的，但目标会话可能有大段历史，
	 * 提前进空态会先闪一帧欢迎页再换成目标会话。
	 */
	heroEmpty: boolean;
	/** 空白态：没有任何会话。 */
	blank: boolean;
	/**
	 * 首屏的会话决策是否已落定（列表拉到 + 已决定打开哪个会话，或确认一个都不开）。
	 * 没落定之前界面留白：这时还不知道该不该画欢迎页。
	 */
	booted: boolean;
	toast: string | null;
	confirm: ConfirmRequest | null;
	/** 侧栏归档显示范围（浏览器本地偏好）：隐藏 / 显示 / 仅看已归档。 */
	archiveFilter: ArchiveFilter;
	/** 服务端有活动任务的会话 id（侧栏「运行中」图标；当前会话的 busy 由 UI 本地并集）。 */
	runningSessions: readonly number[];
	/** 跑完但还没打开过的会话 id（浏览器本地偏好，侧栏未读图标）。 */
	unreadSessions: readonly number[];
	/** 准入状态：checking → gated / ready（ADR-0004）。 */
	auth: AuthState;
	/** 服务端是否启用登录（faux 且未配 STELLA_TOKEN 时为 false）。 */
	authRequired: boolean;
}

// —— 微型 Source：引用不变不通知 ——

const BUSY_ENTER_KEY = "stella-busy-enter";
const PRESET_KEY = "stella-preset";
/** 上次打开的会话（刷新/重新登录后回到它，而不是永远回到列表第一条）。 */
const LAST_CONVERSATION_KEY = "stella-last-conversation";

/** 读取归档筛选偏好；旧值/脏值回落 hide（与 dsh 的隐藏已归档默认一致）。 */
function loadArchiveFilter(): ArchiveFilter {
	try {
		return normalizeArchiveFilter(localStorage.getItem(ARCHIVE_FILTER_KEY));
	} catch {
		return "hide";
	}
}

function loadBusyEnter(): "queue" | "steer" {
	try {
		return localStorage.getItem(BUSY_ENTER_KEY) === "steer" ? "steer" : "queue";
	} catch {
		return "queue";
	}
}

/** 上次打开的会话 id；没有/不合法时 undefined。 */
function loadLastConversation(): number | undefined {
	try {
		const raw = localStorage.getItem(LAST_CONVERSATION_KEY);
		if (raw === null) return undefined;
		const id = Number.parseInt(raw, 10);
		return Number.isInteger(id) && id >= 1 ? id : undefined;
	} catch {
		return undefined;
	}
}

function rememberLastConversation(id: number): void {
	try {
		localStorage.setItem(LAST_CONVERSATION_KEY, String(id));
	} catch {
		/* 仅本次生效 */
	}
}

function isQueuedInput(item: { content?: string | ContentBlock[] }): boolean {
	return item.content !== undefined;
}

function inboxText(item: { content?: string | ContentBlock[] }): string {
	return typeof item.content === "string" ? item.content : textOfBlocks(item.content ?? []);
}

function textOfBlocks(blocks: readonly ContentBlock[]): string {
	return blocks
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text ?? "")
		.join("");
}


function callCard(
	call: ContentBlock,
	result: ToolResultMessage | undefined,
	slot: LiveToolSlot | undefined,
): ToolCard {
	const name = call.name ?? "工具";
	const args = call.arguments ?? {};
	const status: ToolCard["status"] =
		result !== undefined
			? "done"
			: slot?.status === "running" || slot?.status === "pending"
				? slot.status
				: "lost";
	const isError = result?.isError === true;
	// 读失败（路径不对 / 没权限）只是一次普通工具调用，不冒充「已加载技能」。
	const skill = isError ? undefined : skillFromToolCall(name, args);
	return {
		name,
		summary: summarizeToolCall(name, args),
		argsText:
			call.argumentsError !== undefined ? "（模型给出的参数无法解析）" : (JSON.stringify(args, null, 2) ?? ""),
		output: result === undefined ? (slot?.output ?? undefined) : resultText(result),
		isError,
		status,
		...(skill === undefined ? {} : { skill }),
	};
}

/** 流式合帧载荷：正文与思考一起写进 streaming 节点。 */
interface StreamingPayload {
	text: string;
	thinking: string;
}

/** streaming 节点工厂（思考为空不带该字段，保持节点快照小）。 */
function streamingNode(text: string, thinking: string): FlowNode {
	return thinking.length > 0
		? { key: "streaming", type: "streaming", text, thinking }
		: { key: "streaming", type: "streaming", text };
}

function slotCard(slot: LiveToolSlot, call: ContentBlock | undefined): ToolCard {
	const name = slot.name ?? call?.name ?? "工具";
	const args = call?.arguments ?? {};
	const status = slot.status === "pending" || slot.status === "running" ? slot.status : "lost";
	const skill = skillFromToolCall(name, args);
	return {
		name,
		summary: summarizeToolCall(name, args),
		argsText: JSON.stringify(args, null, 2) ?? "",
		output: slot.output ?? undefined,
		isError: false,
		status,
		// 槽位还没有结果：先按技能卡显示，读失败后由正式条目接管（那时会退回工具卡）。
		...(skill === undefined ? {} : { skill }),
	};
}

/** 失败运行的落点：runFailure.first 之后的最后一条条目 id（错误卡片锚点）。 */
function failurePlacement(entries: readonly ChatEntry[], first: number | undefined): number | undefined {
	let last: ChatEntry | undefined;
	for (const entry of entries) {
		if (first !== undefined && entry.id < first) continue;
		last = entry;
	}
	return last?.id;
}



// —— Store ——

export class AppStore {
	// app 级
	private app = new Source<AppSnapshot>({
		conversations: [],
		conversationId: undefined,
		connected: false,
		workspace: undefined,
		settingsPending: false,
		presets: [],
		defaultPreset: "standard",
		preset: null,
		context: null,
		busyEnter: loadBusyEnter(),
		modelCatalog: undefined,
		favorites: [],
		busy: false,
		heroEmpty: false,
		blank: true,
		booted: false,
		toast: null,
		confirm: null,
		archiveFilter: loadArchiveFilter(),
		runningSessions: [],
		unreadSessions: loadUnreadSessions(),
		auth: "checking",
		authRequired: false,
	});

	// flow 级
	private keys = new Source<readonly string[]>([]);
	/**
	 * 文档版本：每收到一个 SSE view 加一。
	 * 队列条（pi.inbox）与用量面板（pi.usage）的数据都在 view.docs 里，而 app 快照只在
	 * busy/heroEmpty/会话身份变化时更新 —— 若它们只订阅 app，排队项被消费、用量跳变这类
	 * 「同一运行内」的变化就不会刷新（要靠 refreshList 之类的偶然通知兜底）。
	 */
	private docVersion = new Source<number>(0);
	/** 每个 key 一个节点快照 + 订阅桶（桥接已在 NodeBus 内完成）。 */
	private nodes = new NodeBus<FlowNode>();

	// 内部状态（派生快照用）
	private view: SseView | null = null;
	private source: SseHandle | undefined;
	private transcript: Transcript<ChatEntry>;
	private presetsLoadedAt = 0;
	/** 进行中的新建会话：同 preset + cwd 合并，连点新会话不会发出多个创建请求。 */
	private creating: { key: string; promise: Promise<void> } | undefined;
	/**
	 * 每个会话最近一次的设置快照：切回去时先拿它渲染，侧栏/回复框的名字一点都不闪。
	 * 真正的权威值仍以 `loadSettings` 的响应为准（其它标签页改了目录也能纠正）。
	 */
	private readonly settingsCache = new Map<number, WorkspaceSettings>();
	/** 收藏写入的串行链：连续点星时合并成一次保存，最后一次状态为准。 */
	private favoritesWrite: Promise<void> = Promise.resolve();
	/** 最近一次服务端确认的收藏（写入失败时回滚用）。 */
	private lastSavedFavorites: readonly string[] = [];
	/** 最近一次拿到的用量文档：切换会话的窗口里继续显示，页脚整行不消失。 */
	private lastUsage: UsageDoc | undefined;
	private contextKey = "";
	private contextTimer: number | undefined;
	/** 最近一次收到 SSE 事件（view / ping）的时间；用于心跳超时后主动重连。 */
	private lastEventAt = 0;
	/** 心跳守护定时器。 */
	private watchdog: number | undefined;
	/** 运行状态轮询的下一拍（undefined 表示未排定）。 */
	private runPollTimer: number | undefined;
	/** 是否有轮询在途；在途时的 kick 记在 runPollSoon，等本轮结束立即补一拍。 */
	private runPolling = false;
	private runPollSoon = false;
	/** 可见性监听只装一次（登录 / 退出可多次进出）。 */
	private runPollBound = false;
	private toastTimer: number | undefined;
	/** 待处理的聚焦请求：Composer 可能在本次 emit 之后才挂载（新建会话 / 空白态）。 */
	private pendingFocus = false;
	private framePending = false;
	/** 待合帧的流式载荷（正文 + 思考）；rAF 一次写入 streaming 节点。 */
	private pendingStreaming: StreamingPayload | undefined;
	private structureSignature = "";
	/** 本次运行开始时间（busy false→true 时打点），用于流式行的「正在回答 · N 秒」。 */
	private runStartedAt: number | undefined;
	/** 页脚实时速率：只有当前这次生成在流时才有读数（见 live-rate.ts）。 */
	private readonly liveRate = new LiveRateMeter();
	private listeners = new Map<string, Set<() => void>>();

	constructor() {
		this.transcript = new Transcript<ChatEntry>({
			before: (oldestId) => this.fetchEntries({ before: oldestId }),
			between: (afterId, upToId) => this.fetchEntries({ after: afterId, upTo: upToId }),
		});
	}

	// —— 订阅面 ——

	subscribeApp = this.app.subscribe;
	getApp = this.app.get;
	subscribeKeys = this.keys.subscribe;
	getKeys = this.keys.get;
	/**
	 * 本次运行开始时间（毫秒）；没有运行中返回 undefined。
	 * 状态行用它显示「用时 N 秒」——只读快照，计时由组件本地 state 每秒推进，
	 * 不往 store 里灌每秒一次的通知（那会连带重渲侧栏/composer）。
	 */
	getRunStartedAt(): number | undefined {
		return this.app.get().busy ? this.runStartedAt : undefined;
	}

	/**
	 * 页脚速率读数：正在生成时是实时值（首字耗时 + 最近窗口的输出速率），
	 * 生成结束后保留最近一次读数（`settled`），直到下一条回答或切会话。
	 * `now` 由组件每半秒推进，满一个窗口没有新 partial 时实时速率归零。
	 */
	getLiveRate(now: number = Date.now()): LiveRate | undefined {
		return this.liveRate.read(now);
	}

	/** 订阅 view.docs 的版本（每次 view 到达加一）。 */
	subscribeDocs = this.docVersion.subscribe;
	getDocsVersion = this.docVersion.get;

	subscribeNode = (key: string, listener: () => void): (() => void) => this.nodes.subscribe(key, listener);

	getNode = (key: string): FlowNode | null => this.nodes.get(key);

	/** UI 事件（focus-input / scroll-instant）。 */
	on(event: string, listener: () => void): () => void {
		const name = `@${event}`;
		let set = this.listeners.get(name);
		if (set === undefined) {
			set = new Set();
			this.listeners.set(name, set);
		}
		set.add(listener);
		return () => {
			set?.delete(listener);
		};
	}

	private emit(event: string): void {
		for (const listener of this.listeners.get(`@${event}`) ?? []) listener();
	}

	private patchApp(patch: Partial<AppSnapshot>): void {
		this.app.set({ ...this.app.get(), ...patch });
	}


	// —— toast / 确认 ——

	showToast(message: string): void {
		window.clearTimeout(this.toastTimer);
		this.patchApp({ toast: message });
		this.toastTimer = window.setTimeout(() => this.patchApp({ toast: null }), 6000);
	}

	openDeleteConfirm(target: ConversationSummary): void {
		this.patchApp({ confirm: { action: "delete", target } });
	}

	openArchiveConfirm(target: ConversationSummary): void {
		this.patchApp({ confirm: { action: "archive", target } });
	}

	closeConfirm(): void {
		this.patchApp({ confirm: null });
	}

	/** 归档筛选只改显示范围（浏览器本地偏好），不动服务端状态。 */
	setArchiveFilter(filter: ArchiveFilter): void {
		if (this.app.get().archiveFilter === filter) return;
		try {
			localStorage.setItem(ARCHIVE_FILTER_KEY, filter);
		} catch {
			/* 仅本次生效 */
		}
		this.patchApp({ archiveFilter: filter });
	}

	// —— 启动 ——

	async boot(): Promise<void> {
		setUnauthorizedHandler(() => this.handleUnauthorized());
		try {
			const status = await fetchAuthStatus();
			this.patchApp({ authRequired: status.authRequired });
			if (status.authRequired && !status.ok) {
				this.patchApp({ auth: "gated" });
				return;
			}
		} catch (error) {
			// 服务端不可达：把界面交给登录页（它会显示错误），不留一片空白。
			this.patchApp({ auth: "gated" });
			this.showError(error);
			return;
		}
		this.patchApp({ auth: "ready" });
		await this.loadSession();
	}
	/** 准入通过后拉取会话数据（登录成功与首次启动共用）。 */
	private async loadSession(): Promise<void> {
		void this.loadModelCatalog().catch((error) => this.showError(error));
		void this.loadPresets().catch((error) => this.showError(error));
		// 「上次打开的会话」的设置与列表并行拉：首屏切过去时侧栏/回复框已经有名字，
		// 不会先闪一帧「本地工作区」/「加载中…」。
		const remembered = loadLastConversation();
		const prefetched = remembered === undefined ? undefined : this.prefetchSettings(remembered);
		try {
			await this.refreshList();
			// 列表落地后再开始轮询：applyRunning 用会话列表裁剪未读，先有列表才不会误删。
			this.startRunPolling();
			const conversations = this.app.get().conversations;
			// 优先回到上次打开的会话（文件夹/多标签场景下这才符合直觉）；它已被删除、归档或
			// 不存在时回落最近可打开的会话，避免每次刷新都跳到同一个固定会话。
			// 所有会话都已归档时不自动新建：交由空白页的「新会话」按钮，保留归档数据。
			const target =
				conversations.find((conversation) => conversation.id === remembered && !isArchived(conversation))?.id ??
				firstOpenable(conversations)?.id;
			if (target !== undefined) {
				const summary = conversations.find((conversation) => conversation.id === target);
				// 空白会话可能创建于新技能加入之前：打开前让服务端按当前目录重定格快照。
				if (summary !== undefined && isBlank(summary)) await this.refreshBlankConversation(summary.id);
				await prefetched;
				// 回落的不是记住的那个会话（被删/归档了）时补拉一次。
				if (!this.settingsCache.has(target)) await this.prefetchSettings(target);
				this.switchTo(target);
			} else if (conversations.length === 0) {
				await this.createConversation();
			} else {
				this.clearCurrentConversation();
			}
		} finally {
			// 决策落定（含拉列表失败）：界面才允许画欢迎页 / 「新会话」标题。
			if (!this.app.get().booted) this.patchApp({ booted: true });
		}
	}

	/** 只把设置放进缓存，不改界面（首屏在切换之前预热用，失败交给 switchTo 的加载再试）。 */
	private async prefetchSettings(id: number): Promise<void> {
		try {
			this.settingsCache.set(id, await fetchJson<WorkspaceSettings>(`/api/conversations/${id}/settings`));
		} catch {
			/* 取不到就算了：切换后还会再拉一次 */
		}
	}

	/** 用登录密钥换票据并进入主界面（错误直接上抛给登录页显示）。 */
	async submitLogin(key: string): Promise<void> {
		const credential = await loginRequest(key.trim());
		if (credential.token.length > 0) writeCredential(credential);
		this.patchApp({ auth: "ready", toast: null });
		await this.loadSession();
	}

	/** 退出：只清本浏览器的票据（服务端无状态，不能单独撑销；见 ADR-0004）。 */
	logout(): void {
		// 未启用登录时没有可退出的东西（否则会卡在一个永远进不去的门禁上）。
		if (!this.app.get().authRequired) return;
		clearCredential();
		this.resetSession();
		this.patchApp({ auth: "gated" });
	}

	/** 任何请求 401：退回门禁，不清草稿（只丢服务端数据）。 */
	private handleUnauthorized(): void {
		if (this.app.get().auth !== "ready") return;
		clearCredential();
		this.resetSession();
		this.patchApp({ auth: "gated", toast: "登录已失效，请重新登录" });
	}

	/** 断开实时通道并丢弃服务端数据；纯前端状态（草稿等）不动。 */
	private resetSession(): void {
		this.stopRunPolling();
		this.source?.close();
		this.source = undefined;
		window.clearInterval(this.watchdog);
		this.watchdog = undefined;
		this.view = null;
		this.transcript.reset();
		this.liveRate.reset();
		this.clearFlow();
		this.lastEventAt = 0;
		this.lastUsage = undefined;
		this.settingsCache.clear();
		this.runStats = { rounds: 0, steps: 0 };
		this.patchApp({
			conversations: [],
			conversationId: undefined,
			connected: false,
			workspace: undefined,
			preset: null,
			context: null,
			busy: false,
			heroEmpty: false,
			blank: true,
			booted: false,
			settingsPending: false,
			confirm: null,
			runningSessions: [],
		});
	}

	async refreshList(): Promise<void> {
		const list = await fetchJson<ConversationList>("/api/conversations");
		this.patchApp({ conversations: list.conversations });
		// 删除/归档会让旧未读标记失去落点；列表是权威，顺手裁一次。
		const unread = pruneUnreadSessions(this.app.get().unreadSessions, list.conversations);
		if (!sameSessionIds(unread, this.app.get().unreadSessions)) {
			saveUnreadSessions(unread);
			this.patchApp({ unreadSessions: unread });
		}
	}

	// —— 会话状态（侧栏图标）——

	/**
	 * 启动运行状态轮询：有活在跑时 1.5s 一拍（尽快看到完成 → 未读），空闲 10s，
	 * 后台标签 30s。浏览器可见时立刻补一拍，避免切回来后状态停在旧值。
	 */
	private startRunPolling(): void {
		if (!this.runPollBound) {
			this.runPollBound = true;
			document.addEventListener("visibilitychange", () => {
				if (document.visibilityState !== "visible" || this.runPollTimer === undefined) return;
				window.clearTimeout(this.runPollTimer);
				this.runPollTimer = undefined;
				void this.pollRuns();
			});
		}
		if (this.runPolling) return;
		this.kickRunPolling();
	}

	/** 立刻补一拍（出现新运行、或刚切回前台）；在途轮询不叠加，等它结束后再拍。 */
	private kickRunPolling(): void {
		if (this.runPolling) {
			this.runPollSoon = true;
			return;
		}
		window.clearTimeout(this.runPollTimer);
		this.runPollTimer = undefined;
		void this.pollRuns();
	}

	private stopRunPolling(): void {
		window.clearTimeout(this.runPollTimer);
		this.runPollTimer = undefined;
		this.runPollSoon = false;
	}

	private async pollRuns(): Promise<void> {
		this.runPollTimer = undefined;
		if (this.runPolling) {
			this.runPollSoon = true;
			return;
		}
		this.runPolling = true;
		this.runPollSoon = false;
		try {
			if (this.app.get().auth !== "ready") return;
			let running: readonly number[] | undefined;
			try {
				running = (await fetchRunningConversations()).running;
			} catch {
				// 断线/拒登：保留上一份快照，下一拍再试；连接状态由当前会话的 SSE 心跳显示。
			}
			if (this.app.get().auth !== "ready") return; // 请求期间退出登录
			if (running !== undefined) this.applyRunning(running);
			const hidden = document.visibilityState !== "visible";
			const active = this.app.get().busy || this.app.get().runningSessions.length > 0;
			// kick 过（新运行开始）：不等 1.5s，立刻再问一次，避免短运行被两次长间隔跨过。
			const delay = this.runPollSoon ? 0 : hidden ? 30_000 : active ? 1_500 : 10_000;
			this.runPollSoon = false;
			this.runPollTimer = window.setTimeout(() => void this.pollRuns(), delay);
		} finally {
			this.runPolling = false;
		}
	}

	/** 用服务端运行集更新快照：运行→结束且不是当前会话的，记一笔未读。 */
	private applyRunning(ids: readonly number[]): void {
		const previous = new Set(this.app.get().runningSessions);
		const next = new Set(ids);
		const currentId = this.app.get().conversationId;
		const unread = nextUnreadSessions(previous, next, this.app.get().unreadSessions, currentId);
		const running = [...next].sort((left, right) => left - right);
		const changed =
			!sameSessionIds(running, this.app.get().runningSessions) ||
			!sameSessionIds(unread, this.app.get().unreadSessions);
		if (changed) {
			saveUnreadSessions(unread);
			this.patchApp({ runningSessions: running, unreadSessions: unread });
		}
		// 别的会话跑完了：服务端在完成时写过 updatedAt/标题，刷一次列表让时间和排序跟上。
		if ([...previous].some((id) => !next.has(id))) void this.refreshList().catch(() => undefined);
	}

	/** 打开会话即已读（dsh 同构：主视图就是阅读动作）。 */
	private markSessionRead(id: number): void {
		const unread = this.app.get().unreadSessions;
		if (!unread.includes(id)) return;
		const next = unread.filter((item) => item !== id);
		saveUnreadSessions(next);
		this.patchApp({ unreadSessions: next });
	}

	async loadPresets(): Promise<void> {
		const response = await fetchJson<PresetsResponse>("/api/presets");
		this.presetsLoadedAt = Date.now();
		this.patchApp({ presets: response.presets, defaultPreset: response.defaultPreset });
	}

	/**
	 * 新建会话。
	 *
	 * 空白会话不算真正的会话（dsh 同构）：已有当前空白时不再新建；有其它可复用的空白
	 * （同预设、未归档）时直接切过去；都没有才真正创建。并发调用按 preset + cwd 合并。
	 *
	 * @param preset 预设 id；缺省用最近一次选择的预设。
	 * @param cwd 服务端绝对路径：作为新会话的初始工作目录（「新建工作区」用）；缺省为默认工作区。
	 */
	async createConversation(preset?: string, cwd?: string): Promise<void> {
		// 配置文件热更新后，新会话要拿到最新预设；15s 内不重复拉。
		if (Date.now() - this.presetsLoadedAt > 15_000) await this.loadPresets().catch(() => undefined);
		const chosen = preset ?? this.lastPreset();
		const wanted = chosen.length > 0 ? chosen : undefined;

		// 显式 cwd（新建工作区）必须真的落在那个目录，不复用默认工作区的空白。
		if (cwd === undefined) {
			const conversations = this.app.get().conversations;
			const current = conversations.find((conversation) => conversation.id === this.app.get().conversationId);
			// 列表刷新可能滞后于首条消息：本地已有内容/正在运行时，不能再把当前当成空白。
			const currentHasContent =
				this.app.get().busy || this.transcript.items.some((item) => item.kind === "entry");
			// 当前就是空白：连点新会话只是回到同一个草稿，不产生新会话。
			if (
				current !== undefined &&
				isBlank(current) &&
				!currentHasContent &&
				!isArchived(current) &&
				(wanted === undefined || current.preset == null || current.preset === wanted)
			) {
				await this.refreshBlankConversation(current.id);
				this.requestInputFocus();
				return;
			}
			// 别处还留着一个空白：切过去复用，而不是再建一个空壳。
			const candidates = currentHasContent
				? conversations.filter((conversation) => conversation.id !== current?.id)
				: conversations;
			const blank = reusableBlank(candidates, wanted);
			if (blank !== undefined) {
				// 老空壳的技能快照可能缺后来新增的技能（如 bilibili）：先让服务端重定格。
				if (await this.refreshBlankConversation(blank.id)) {
					this.switchTo(blank.id);
					this.requestInputFocus();
					return;
				}
				// 刷新失败（可能已不是空白/网络异常）：拉最新列表后继续走创建。
				await this.refreshList().catch(() => undefined);
			}
		}

		const key = `${chosen}|${cwd ?? ""}`;
		if (this.creating?.key === key) return this.creating.promise;
		const original = this.createFreshConversation(chosen, cwd);
		let tracked: Promise<void>;
		tracked = original.finally(() => {
			if (this.creating?.promise === tracked) this.creating = undefined;
		});
		this.creating = { key, promise: tracked };
		return tracked;
	}

	/** 真正向服务端创建一个新会话（空白复用与并发合并由调用方负责）。 */
	private async createFreshConversation(chosen: string, cwd: string | undefined): Promise<void> {
		const body: { preset?: string; cwd?: string } = {};
		if (chosen.length > 0) body.preset = chosen;
		if (cwd !== undefined && cwd.length > 0) body.cwd = cwd;
		const created = await postJson<{ id: number }>("/api/conversations", body);
		await this.refreshList();
		this.switchTo(created.id);
		this.requestInputFocus();
	}

	/**
	 * 复用空白会话前刷新服务端快照：按当前技能目录重写 `SkillSnapshot`，
	 * 并按预设重新解析能力。空白没有历史，不会破坏提示缓存。
	 */
	private async refreshBlankConversation(id: number): Promise<boolean> {
		try {
			const result = await postOk(`/api/conversations/${id}/reuse`);
			return result.ok;
		} catch {
			return false;
		}
	}

	lastPreset(): string {
		try {
			return localStorage.getItem(PRESET_KEY) ?? this.app.get().defaultPreset;
		} catch {
			return this.app.get().defaultPreset;
		}
	}

	rememberPreset(id: string): void {
		try {
			localStorage.setItem(PRESET_KEY, id);
		} catch {
			/* 仅本次生效 */
		}
	}

	switchTo(id: number): void {
		// 已归档会话不可打开（与 dsh 一致）：先取消归档，再进入。
		const target = this.app.get().conversations.find((conversation) => conversation.id === id);
		if (target !== undefined && isArchived(target)) {
			this.showToast("已归档会话不可打开，请先取消归档。");
			return;
		}
		this.source?.close();
		this.source = undefined;
		window.clearInterval(this.watchdog);
		this.watchdog = undefined;
		this.view = null;
		this.transcript.reset();
		this.contextKey = "";
		this.framePending = false;
		this.pendingStreaming = undefined;
		this.structureSignature = "";
		this.runStartedAt = undefined;
		this.liveRate.reset();
		this.clearFlow();
		// 先拿上次看过的设置占位：视图不闪，等新会话的设置到了再换。
		// context / 用量文档同理（见 getUsageDoc / getRunStats）：整块页脚不能先没再回来。
		const cached = this.settingsCache.get(id);
		this.patchApp({
			conversationId: id,
			preset: cached?.preset ?? this.app.get().preset,
			workspace: cached ?? this.app.get().workspace,
			// 缓存命中时就是准确的设置，直接解锁；没有缓存才等一拍（期间文字沿用上一份）。
			settingsPending: cached === undefined,
		});
		this.connect(id);
		this.publish();
		this.emit("scroll-instant");
		rememberLastConversation(id);
		this.markSessionRead(id);
		void this.loadSettings(id).catch((error) => this.showError(error));
	}

	private clearFlow(): void {
		for (const key of this.keys.get()) this.nodes.set(key, null);
		this.keys.set([]);
		// 节点源只对当前会话有效（切换会话时 ChatFlow 会整体重挂）。不清掉的话，
		// 每切换一次就留下上一条会话的全部快照（含消息正文），属于真实内存泄漏。
		this.nodes.clear();
	}

	async loadSettings(id: number): Promise<void> {
		try {
			const settings = await fetchJson<WorkspaceSettings>(`/api/conversations/${id}/settings`);
			this.settingsCache.set(id, settings);
			if (this.app.get().conversationId !== id) return; // 切换会话后的迟到响应
			this.patchApp({ workspace: settings, preset: settings.preset ?? null });
		} finally {
			// 不管成功还是失败，都要解锁「换工作目录」（失败时退回到上一份设置）。
			if (this.app.get().conversationId === id && this.app.get().settingsPending) {
				this.patchApp({ settingsPending: false });
			}
		}
	}

	async deleteConversation(id: number): Promise<void> {
		await fetchJson(`/api/conversations/${id}`, { method: "DELETE" });
		this.settingsCache.delete(id);
		await this.refreshList();
		if (this.app.get().conversationId === id) await this.leaveCurrentConversation();
	}

	/** 归档：可恢复的隐藏；运行中的会话由服务端先停止（已生成内容保留）。 */
	async archiveConversation(id: number): Promise<void> {
		const target = this.app.get().conversations.find((conversation) => conversation.id === id);
		if (target === undefined) return;
		const wasBusy = this.app.get().conversationId === id && this.app.get().busy;
		const result = await postOk(`/api/conversations/${id}/archive`);
		if (!result.ok) {
			this.showToast(result.error);
			return;
		}
		await this.refreshList();
		if (this.app.get().conversationId === id) await this.leaveCurrentConversation();
		this.showToast(
			`${wasBusy ? "已停止并归档" : "已归档"}「${sessionTitle(target)}」，可在筛选「显示已归档」中恢复。`,
		);
	}

	/** 侧栏归档动作：运行中先确认（会把运行停掉），空闲时直接归档。 */
	requestArchive(target: ConversationSummary): void {
		if (this.app.get().conversationId === target.id && this.app.get().busy) {
			this.openArchiveConfirm(target);
			return;
		}
		void this.archiveConversation(target.id).catch((error) => this.showError(error));
	}

	async unarchiveConversation(id: number): Promise<void> {
		const target = this.app.get().conversations.find((conversation) => conversation.id === id);
		const result = await postOk(`/api/conversations/${id}/unarchive`);
		if (!result.ok) {
			this.showToast(result.error);
			return;
		}
		await this.refreshList();
		this.showToast(`已取消归档${target === undefined ? "" : `「${sessionTitle(target)}」`}。`);
	}

	/**
	 * 从某个已完成轮次的末尾分支出一段新会话（GLOSSARY「分支」）。
	 * 服务端复制到该轮末尾并返回新会话 id；切过去后输入框立即可用，可以接着聊另一条路。
	 * 失败时只提示，不动当前会话。
	 */
	async forkAt(entryId: number): Promise<boolean> {
		const source = this.app.get().conversationId;
		if (source === undefined) return false;
		try {
			const created = await postJson<{ id: number; title: string | null }>(`/api/conversations/${source}/fork`, {
				at: entryId,
			});
			// 列表刷新失败不应阻止切到已经建好的分支会话（侧栏过一拍会自己对齐）。
			await this.refreshList().catch(() => undefined);
			this.switchTo(created.id);
			this.requestInputFocus();
			return true;
		} catch (error) {
			this.showError(error);
			return false;
		}
	}

	/**
	 * 当前会话不可再用（被删除或归档）：切到最近可打开的会话；没有就回到空白态。
	 * 已经落定 conversationId 再 publish，空白态按钮与禁用态才能派生正确。
	 */
	private async leaveCurrentConversation(): Promise<void> {
		if (this.app.get().conversationId === undefined) return;
		const next = firstOpenable(this.app.get().conversations);
		if (next !== undefined) {
			if (isBlank(next)) await this.refreshBlankConversation(next.id);
			this.switchTo(next.id);
			return;
		}
		this.clearCurrentConversation();
	}

	/** 断开当前会话、丢弃转写与节点，回到「没有打开的会话」的空白态。 */
	private clearCurrentConversation(): void {
		this.source?.close();
		this.source = undefined;
		window.clearInterval(this.watchdog);
		this.watchdog = undefined;
		this.view = null;
		this.transcript.reset();
		this.contextKey = "";
		this.framePending = false;
		this.pendingStreaming = undefined;
		this.structureSignature = "";
		this.runStartedAt = undefined;
		this.liveRate.reset();
		this.clearFlow();
		this.patchApp({
			conversationId: undefined,
			connected: false,
			context: null,
			preset: null,
			workspace: undefined,
			settingsPending: false,
		});
		this.publish();
	}

	// —— SSE ——

	/**
	 * 建立实时通道：`fetch` 读流（Bearer 走请求头），不用 `EventSource`（不能设头）。
	 * 断线重连、静默守护与 `?from=` 续订语义与旧实现一致，只换了传输原语。
	 */
	private connect(id: number): void {
		const newest = this.transcript.newest;
		const query = newest === undefined ? "" : `?from=${newest + 1}`;
		const controller = new AbortController();
		const source: SseHandle = { close: (): void => controller.abort() };

		const onFrame = (frame: SseFrame): void => {
			if (frame.event === "ping") {
				this.lastEventAt = Date.now();
				this.setConnected(true);
				return;
			}
			if (frame.event !== "view") return;
			let view: SseView;
			try {
				view = JSON.parse(frame.data) as SseView;
			} catch {
				return; // 半帧/脏数据：丢掉，等下一次 commit 的完整 view
			}
			if (view.conversation.id !== this.app.get().conversationId) return;
			this.lastEventAt = Date.now();
			this.view = view;
			// 记下用量：切换会话的窗口里继续拿它渲染页脚（见 getUsageDoc）。
			if (view.docs["pi.usage"] !== undefined) this.lastUsage = view.docs["pi.usage"];
			// 先喂实时速率：紧接着的发布可能让页脚重渲，读数要已经是这一帧的。
			this.liveRate.observe(view.docs["pi.live"], Date.now());
			this.docVersion.set(this.docVersion.get() + 1);
			this.transcript.merge(view);
			this.setConnected(true);
			this.publish();
			this.scheduleContextRefresh(id);
		};

		const onLost = (): void => {
			this.setConnected(false);
			if (this.source !== source) return;
			source.close();
			this.source = undefined;
			if (this.app.get().conversationId !== id) return;
			window.setTimeout(() => {
				if (this.app.get().conversationId === id && this.source === undefined) this.connect(id);
			}, 1000);
		};

		this.lastEventAt = Date.now();
		this.source = source;
		this.startWatchdog(id, source);
		void (async () => {
			try {
				await streamSse(`/api/conversations/${id}/events${query}`, { onFrame }, controller.signal);
				if (!controller.signal.aborted) onLost();
			} catch (error) {
				if (controller.signal.aborted) return; // 主动断开（切会话/删除/守护重建）
				if (error instanceof SseHttpError && (error.status === 401 || error.status === 403)) {
					this.handleUnauthorized();
					return;
				}
				if (error instanceof SseHttpError && error.status === 404) {
					// 会话已不存在（例如在另一个标签页被删）：重连只会无限 404，停下来。
					this.setConnected(false);
					return;
				}
				onLost();
			}
		})();
	}

	/**
	 * 心跳守护：服务端每 15s 发一次 ping，60s 内一个事件都没有就判定连接已死并重建。
	 * 覆盖 EventSource 不报错但流已静默中断的场景（dev server 重启后最典型：
	 * 页面还挂着 busy=true、回答永远不渲染，必须手动刷新）。
	 */
	private startWatchdog(id: number, source: SseHandle): void {
		window.clearInterval(this.watchdog);
		this.watchdog = window.setInterval(() => {
			if (this.source !== source) return;
			if (this.app.get().conversationId !== id) return;
			// 运行中更灵敏（20s = 漏掉一个 ping 再多一档），空闲时宽松（60s）
			const staleMs = this.app.get().busy ? 20_000 : 60_000;
			if (Date.now() - this.lastEventAt < staleMs) return;
			// 静默超时：关旧连接、标记离线、重建（重建时不带 from，让服务端回完整窗口）
			source.close();
			this.source = undefined;
			this.setConnected(false);
			this.view = null;
			this.docVersion.set(this.docVersion.get() + 1);
			this.transcript.reset();
			this.structureSignature = "";
			this.liveRate.reset();
			this.clearFlow();
			this.connect(id);
		}, 10_000);
	}

	private setConnected(online: boolean): void {
		if (this.app.get().connected !== online) this.patchApp({ connected: online });
	}

	// —— 派生与发布 ——

	/** 结构签名：条目尾 id / run / inbox 尺寸 / tools 尺寸（判定是否需要重派生）。 */
	private computeSignature(items: readonly { kind: string }[], live: LiveDoc | undefined, inboxSize: number): string {
		const lastEntry = [...items].reverse().find((item) => item.kind === "entry");
		const entryId = lastEntry && "entry" in lastEntry ? (lastEntry as { entry: ChatEntry }).entry.id : -1;
		const runFirst = live?.run?.first ?? -1;
		const toolIds = (live?.tools ?? []).map((slot) => `${slot.callId ?? "?"}:${slot.status ?? "?"}`).join(",");
		return `${entryId}|${runFirst}|${inboxSize}|${toolIds}|${this.transcript.hasEarlier ? "1" : "0"}`;
	}

	publish(): void {
		const state = this.app.get();
		const items = this.transcript.items;
		const entries = items.flatMap((item) => (item.kind === "entry" ? [item.entry] : []));
		const live = this.view?.docs["pi.live"];
		const inbox = (this.view?.docs["pi.inbox"]?.items ?? []).filter(isQueuedInput);
		const run = live?.run ?? undefined;
		const busy = run !== undefined;
		const failure = !busy ? live?.runFailure : undefined;
		const partial = live?.generation?.message;

		const signature = this.computeSignature(items, live, inbox.length);
		const structural = signature !== this.structureSignature;

		// 计时打点：只服务流式行的「正在回答 · N 秒」，落定后清零。
		if (busy && this.runStartedAt === undefined) {
			this.runStartedAt = Date.now();
		} else if (!busy && this.runStartedAt !== undefined) {
			this.runStartedAt = undefined;
		}

		// 首帧还没到（刚切换会话）：转写是空的，但这只说明「还没加载」，不代表会话没有内容。
		// 规则见 hero-empty.ts：目标本身是已知的空白会话时不必等首帧。
		const summary = state.conversations.find((conversation) => conversation.id === state.conversationId);
		const heroEmpty = isHeroEmpty({
			conversationId: state.conversationId,
			frameArrived: this.view !== null,
			knownBlank: summary !== undefined && isBlank(summary),
			busy,
			entries: entries.length,
			queued: inbox.length,
			failed: failure !== undefined,
		});
		// 运行结束：服务端刚把 meta.updatedAt 推到完成时刻，刷新列表让侧栏分组/相对时间跟上。
		if (state.busy && !busy) void this.refreshList().catch(() => undefined);

		const appPatch: Partial<AppSnapshot> = { busy, heroEmpty, blank: state.conversationId === undefined };
		if (
			appPatch.busy !== state.busy ||
			appPatch.heroEmpty !== state.heroEmpty ||
			appPatch.blank !== state.blank
		) {
			this.patchApp(appPatch);
		}
		// 新运行开始：立刻补一拍运行状态，短运行也能被记上（结束后才可能落未读）。
		if (busy && !state.busy) this.kickRunPolling();

		// 流式 partial：正文与思考一起合帧——结构未变时只 rAF 更新 streaming 节点，
		// 两者都为空时不建节点（只留运行状态行）。
		const runFirst = run?.first;
		const answerCommitted =
			runFirst !== undefined && entries.some((entry) => entry.kind === "pi.assistant" && entry.id >= runFirst);
		const partialStream =
			busy && partial !== undefined && !answerCommitted
				? { text: extractText(partial), thinking: extractThinking(partial) }
				: undefined;
		const streaming =
			partialStream !== undefined && (partialStream.text.length > 0 || partialStream.thinking.length > 0)
				? partialStream
				: undefined;
		if (streaming !== undefined && !structural) {
			this.pendingStreaming = streaming;
			// 首次出现流式内容时，结构化派生可能已经跑过（那时 partial 还是空的），
			// keys 里没有 streaming 座位 —— 必须补上，否则节点更新了却没人渲染。
			this.ensureStreamingSeat();
			// 第一块内容（第一个思考片段 / 第一行正文）立刻落地，不等下一帧：
			// 思考框和工具输出要「到就有」。之后同一帧内的增量再合并。
			// 页面在后台时 rAF 不触发，同样直接落地，否则切回来才看到内容。
			const current = this.nodes.get("streaming");
			const hidden = typeof document !== "undefined" && document.visibilityState !== "visible";
			if (current === null || current.type !== "streaming" || hidden) {
				this.framePending = false;
				this.nodes.set("streaming", streamingNode(streaming.text, streaming.thinking));
				return;
			}
			if (!this.framePending) {
				this.framePending = true;
				requestAnimationFrame(() => {
					this.framePending = false;
					const pending = this.pendingStreaming;
					if (pending !== undefined) this.nodes.set("streaming", streamingNode(pending.text, pending.thinking));
				});
			}
			return;
		}
		this.pendingStreaming = streaming;
		if (streaming === undefined && this.nodes.get("streaming") != null) {
			this.nodes.set("streaming", null);
		}

		if (!structural) {
			// 工具输出热更新（output 文本变化）也走节点快照更新
			this.updateToolNodes(entries, live, partial);
			return;
		}
		this.structureSignature = signature;

		// —— 全量重派生 ——
		const toolResults = new Map<string, ToolResultMessage>();
		for (const entry of entries) {
			if (entry.kind !== "pi.tool-result") continue;
			const message = entry.model?.[0];
			if (isToolResult(message) && message.toolCallId !== undefined) {
				toolResults.set(message.toolCallId, message);
			}
		}
		const liveSlots = new Map<string, LiveToolSlot>();
		for (const slot of live?.tools ?? []) {
			if (slot.callId !== undefined) liveSlots.set(slot.callId, slot);
		}

		const nodes: FlowNode[] = [];
		const renderedCalls = new Set<string>();
		let lastUser = -1;
		let lastResponse = -1;

		const pushEntryNode = (entry: ChatEntry, node: FlowNode): void => {
			nodes.push(node);
			if (node.type === "user") lastUser = nodes.length - 1;
			if (node.type === "assistant" || node.type === "streaming") lastResponse = nodes.length - 1;
		};

		for (const item of items) {
			if (item.kind === "gap") {
				nodes.push({ key: `g:${item.after}:${item.upTo}`, type: "gap", after: item.after, upTo: item.upTo });
				continue;
			}
			const entry = item.entry;
			switch (entry.kind) {
				case "pi.user":
				case SKILL_ENTRY_KIND: {
					const userMsg = entry.model?.[0];
					const skill = entry.kind === SKILL_ENTRY_KIND ? readSkillEntryData(entry) : undefined;
					pushEntryNode(entry, {
						key: `e:${entry.id}`,
						type: "user",
						// 技能条目：气泡里只放用户当时写的要求，技能正文收进技能行。
						text:
							skill === undefined
								? extractText(userMsg)
								: skill.request.length > 0
									? skill.request
									: `请按技能「${skill.name}」的说明执行。`,
						reveal: false,
						timestamp: userMsg?.timestamp,
					});
					// 技能卡跟在用户消息后面，读作「agent 接下了这个技能」，而不是消息前缀。
					if (skill !== undefined) {
						nodes.push({ key: `s:${entry.id}`, type: "skill", name: skill.name, body: skill.body });
					}
					break;
				}
				case "pi.assistant": {
					const message = entry.model?.[0];
					if (message?.stopReason === "error") {
						nodes.push({
							key: `e:${entry.id}`,
							type: "assistant-error",
							message: message.errorMessage || "（模型请求出错）",
						});
						break;
					}
					const calls: ToolCard[] = [];
					const blocks = Array.isArray(message?.content) ? message.content : [];
					for (const block of blocks) {
						if (block.type !== "toolCall" || block.id === undefined) continue;
						renderedCalls.add(block.id);
						calls.push(callCard(block, toolResults.get(block.id), liveSlots.get(block.id)));
					}
					const thinking = extractThinking(message);
					pushEntryNode(entry, {
						key: `e:${entry.id}`,
						type: "assistant",
						entryId: entry.id,
						text: extractText(message),
						calls,
						reveal: false,
						timestamp: message?.timestamp,
						tokens: message?.usage?.totalTokens,
						...(thinking.length > 0 ? { thinking } : {}),
						aborted: message?.stopReason === "aborted",
					});
					break;
				}
				default:
					if (entry.kind === "pi.system" || entry.kind === "pi.tool-result") break;
					{
						// pi.compaction / pi.reset / 自定义类型 → 中性通知行（不是错误）
						const message = entry.model?.[0];
						const reason = (message as { data?: { reason?: string } } | undefined)?.data?.reason;
						const notice = noticeForEntry(entry.kind, extractText(message), reason);
						nodes.push({ key: `e:${entry.id}`, type: "notice", label: notice.label, detail: notice.detail });
					}
					break;
			}
		}

		// reveal：最新用户行与最新回答行常显
		if (lastUser >= 0) {
			const node = nodes[lastUser];
			if (node !== undefined && node.type === "user") nodes[lastUser] = { ...node, reveal: true };
		}
		if (lastResponse >= 0) {
			const node = nodes[lastResponse];
			if (node !== undefined && node.type === "assistant") nodes[lastResponse] = { ...node, reveal: true };
		}

		// finale：每个回合最后一条带正文的回答（还在流式 / 运行中的回合不算收尾）。
		// ChatFlow 用它把「工具流水 → 最终回答」的间距拉大一档，区别于同组内的 8px。
		{
			const liveTail = streaming !== undefined || busy;
			let marked = false;
			for (let index = nodes.length - 1; index >= 0; index--) {
				const node = nodes[index];
				if (node === undefined) continue;
				if (node.type === "user") {
					marked = false;
					continue;
				}
				if (marked) continue;
				// 当前未完成的回合：回答落地时再标，避免中途间距跳动
				if (liveTail && index > lastUser) continue;
				if (node.type === "assistant" && node.text.length > 0) {
					nodes[index] = { ...node, finale: true };
					marked = true;
				}
			}
		}

		// 流式节点 / 运行中工具槽位 / 运行状态行 / 错误卡片 / 停止行
		if (streaming !== undefined) {
			this.pendingStreaming = streaming;
			nodes.push(streamingNode(streaming.text, streaming.thinking));
		}
		if (busy && live !== undefined) {
			for (const slot of live.tools ?? []) {
				if (slot.callId === undefined || renderedCalls.has(slot.callId)) continue;
				nodes.push({ key: `t:${slot.callId}`, type: "tool", card: slotCard(slot, partialToolCall(partial, slot.callId)) });
			}
		}
		// 运行状态行只有一句话（「少女发呆中」）：轮次内的动作变化由流水本身表达，
		// 状态行只说明"还没收工"。
		if (busy) nodes.push({ key: "running", type: "running" });

		if (failure !== undefined && failure.reason !== "aborted") {
			const node: FlowNode = { key: "error:tail", type: "error", reason: failure.reason ?? "", detail: failure.detail };
			const anchor = failurePlacement(entries, failure.first);
			if (anchor === undefined) {
				nodes.push(node);
			} else {
				const index = nodes.findIndex((n) => n.key === `e:${anchor}`);
				if (index >= 0) nodes.splice(index + 1, 0, node);
				else nodes.push(node);
			}
		}
		if (failure?.reason === "aborted") nodes.push({ key: "stopped", type: "stopped", text: stoppedText() });

		if (this.transcript.hasEarlier) nodes.unshift({ key: "load-earlier", type: "load-earlier" });

		// 发布：新 key 列表 + 逐 key 快照（引用不变的不动）
		const keyList = nodes.map((node) => node.key);
		const byKey = new Map(nodes.map((node) => [node.key, node]));
		for (const key of this.keys.get()) {
			if (!byKey.has(key)) this.nodes.set(key, null);
		}
		for (const node of nodes) {
			const source = this.nodes.source(node.key);
			const prev = source.get();
			if (prev === null || prev.type !== node.type || !shallowEqualNode(prev, node)) source.set(node);
		}
		this.keys.set(keyList);
	}

	/** 确保 keys 里有 streaming 座位（插在 running 之前，保持"状态行在末"的视觉顺序）。 */
	private ensureStreamingSeat(): void {
		const keys = this.keys.get();
		if (keys.includes("streaming")) return;
		const runningAt = keys.indexOf("running");
		const next = runningAt < 0 ? [...keys, "streaming"] : [...keys.slice(0, runningAt), "streaming", ...keys.slice(runningAt)];
		this.keys.set(next);
	}

	/** 非结构变更时：更新工具槽位节点的 output（运行中工具输出流）。 */
	private updateToolNodes(entries: readonly ChatEntry[], live: LiveDoc | undefined, partial: ModelMessage | undefined): void {
		if (live?.run == null) return;
		const liveSlots = new Map<string, LiveToolSlot>();
		for (const slot of live.tools ?? []) {
			if (slot.callId !== undefined) liveSlots.set(slot.callId, slot);
		}
		if (liveSlots.size === 0) return;
		const toolResults = new Map<string, ToolResultMessage>();
		for (const entry of entries) {
			if (entry.kind !== "pi.tool-result") continue;
			const message = entry.model?.[0];
			if (isToolResult(message) && message.toolCallId !== undefined) toolResults.set(message.toolCallId, message);
		}
		for (const [callId, slot] of liveSlots) {
			const key = `t:${callId}`;
			const prev = this.nodes.get(key);
			if (prev?.type !== "tool") continue;
			const candidate: FlowNode = { key, type: "tool", card: slotCard(slot, partialToolCall(partial, callId)) };
			if (!shallowEqualNode(prev, candidate)) this.nodes.set(key, candidate);
		}
		// assistant 条目内的工具行（运行态 output 变化；done 落定走结构变更重派生）
		for (const entry of entries) {
			if (entry.kind !== "pi.assistant") continue;
			const message = entry.model?.[0];
			const blocks = Array.isArray(message?.content) ? message.content : [];
			if (!blocks.some((block) => block.type === "toolCall")) continue;
			const key = `e:${entry.id}`;
			const prev = this.nodes.get(key);
			if (prev?.type !== "assistant") continue;
			const calls: ToolCard[] = [];
			for (const block of blocks) {
				if (block.type !== "toolCall" || block.id === undefined) continue;
				calls.push(callCard(block, toolResults.get(block.id), liveSlots.get(block.id)));
			}
			const candidate: FlowNode = { ...prev, calls };
			if (!shallowEqualNode(prev, candidate)) this.nodes.set(key, candidate);
		}
	}

	// —— 发送 ——

	send(content: string, gesture: "primary" | "alternate" = "primary"): void {
		const text = content.trim();
		if (text.length === 0 || this.app.get().conversationId === undefined) return;
		void this.submitMessage(text, gesture);
	}

	private modeForGesture(gesture: "primary" | "alternate"): "steer" | "followUp" {
		const preferred = this.app.get().busyEnter === "steer";
		const steer = gesture === "primary" ? preferred : !preferred;
		return steer ? "steer" : "followUp";
	}

	setBusyEnter(value: "queue" | "steer"): void {
		try {
			localStorage.setItem(BUSY_ENTER_KEY, value);
		} catch {
			/* 仅本次生效 */
		}
		this.patchApp({ busyEnter: value });
	}

	private async submitMessage(content: string, gesture: "primary" | "alternate"): Promise<void> {
		// 已登记的斜杠指令走本地动作，不进消息流（未登记的 `/xxx` 仍当普通消息发给模型）
		const command = parseCommand(content);
		if (command !== undefined) {
			await this.runCommand(command);
			return;
		}
		const busy = this.view?.docs["pi.live"]?.run != null;
		const whenBusy = busy ? this.modeForGesture(gesture) : undefined;
		await this.submitWithRequest(content, newRequestId(), whenBusy);
	}

	async submitWithRequest(
		content: string,
		requestId: string,
		whenBusy?: "steer" | "followUp",
	): Promise<boolean> {
		const id = this.app.get().conversationId;
		if (id === undefined) return false;
		const result = await postOk(`/api/conversations/${id}/messages`, { content, requestId, ...(whenBusy === undefined ? {} : { whenBusy }) });
		if (!result.ok) {
			this.showToast(result.error);
			return false;
		}
		this.emit("scroll-instant");
		// 提交已受理：立刻查一次运行状态。SSE 的 busy 可能晚到，用户也可能马上切走。
		this.kickRunPolling();
		void this.refreshList().catch(() => undefined); // 首条消息更新了会话标题
		return true;
	}

	/** 加载技能：服务端按会话快照找到正文，把它拼在要求前面作为一条用户消息。 */
	async submitSkill(skill: string, request: string): Promise<void> {
		const id = this.app.get().conversationId;
		if (id === undefined) return;
		const busy = this.view?.docs["pi.live"]?.run != null;
		const whenBusy = busy ? this.modeForGesture("primary") : undefined;
		const result = await postOk(`/api/conversations/${id}/messages`, {
			content: request.length > 0 ? request : `请按技能「${skill}」的说明执行。`,
			skill,
			requestId: newRequestId(),
			...(whenBusy === undefined ? {} : { whenBusy }),
		});
		if (!result.ok) {
			this.showToast(result.error);
			return;
		}
		this.emit("scroll-instant");
		this.kickRunPolling();
		void this.refreshList().catch(() => undefined);
	}

	async retryContinue(): Promise<void> {
		const id = this.app.get().conversationId;
		if (id === undefined) return;
		const result = await postOk(`/api/conversations/${id}/messages`, { continue: true });
		if (!result.ok) this.showToast(result.error);
		else this.kickRunPolling();
	}

	/** 本地指令：只处理已登记的名字（表见 store/commands.ts）。 */
	private async runCommand(command: { spec: CommandSpec; args: string }): Promise<void> {
		switch (command.spec.name) {
			case "compact": {
				const instructions = command.args.length === 0 ? undefined : command.args;
				await this.runCompact(instructions);
				return;
			}
			case "new": {
				await this.createConversation();
				return;
			}
			case "stop": {
				if (this.view?.docs["pi.live"]?.run == null) {
					this.showToast("当前没有运行中的回答");
					return;
				}
				await this.stopRun();
				return;
			}
			case "skill": {
				const [name, ...rest] = command.args.split(/\s+/).filter((part) => part.length > 0);
				if (name === undefined) {
					this.showToast("请用 /skill:<名字> 指定要加载的技能");
					return;
				}
				await this.submitSkill(name, rest.join(" "));
				return;
			}
			default:
				return;
		}
	}

	private async runCompact(instructions: string | undefined): Promise<void> {
		const id = this.app.get().conversationId;
		if (id === undefined) return;
		const result = await postOk(`/api/conversations/${id}/compact`, instructions === undefined ? {} : { instructions });
		if (!result.ok) {
			this.showToast(result.error);
			return;
		}
		this.showToast("已提交上下文压缩。");
	}

	async stopRun(): Promise<void> {
		const id = this.app.get().conversationId;
		if (id === undefined) return;
		const queued = (this.view?.docs["pi.inbox"]?.items ?? []).filter(isQueuedInput).length;
		const result = await postOk(`/api/conversations/${id}/stop`);
		if (!result.ok) this.showToast(result.error);
		else if (queued > 0) this.showToast(`已停止：${queued} 条排队消息已撤回`);
	}

	// —— 排队 ——

	getInbox(): readonly { id: number; mode?: string; text: string }[] {
		return (this.view?.docs["pi.inbox"]?.items ?? [])
			.filter(isQueuedInput)
			.map((item) => ({ id: item.id, mode: item.mode, text: inboxText(item) }));
	}

	/**
	 * 用量文档（引用稳定：同一 view 的 docs 对象不变）。
	 * 切换会话的首帧到达前沿用上一次的：页脚那一行不能先消失再回来。
	 */
	getUsageDoc(): UsageDoc | undefined {
		return this.view?.docs["pi.usage"] ?? this.lastUsage;
	}

	/** 轮次数与回答步数（引用稳定：值不变则返回同一快照，供 useSyncExternalStore 使用）。 */
	getRunStats(): { rounds: number; steps: number } {
		// 首帧还没到（刚切换会话）：转写已被清空，但页脚那格不能因此先消失再出现
		// （与 getUsageDoc 同一口径）。
		if (this.view === null) return this.runStats;
		const entries = this.transcript.items.flatMap((item) => (item.kind === "entry" ? [item.entry] : []));
		const rounds = entries.filter((entry) => entry.kind === "pi.user" || entry.kind === SKILL_ENTRY_KIND).length;
		const steps = entries.filter((entry) => entry.kind === "pi.assistant").length;
		const prev = this.runStats;
		if (prev.rounds === rounds && prev.steps === steps) return prev;
		this.runStats = { rounds, steps };
		return this.runStats;
	}

	private runStats: { rounds: number; steps: number } = { rounds: 0, steps: 0 };

	/** 轨迹视图：全部工具调用按时间线（含运行中槽位）。 */
	getTraceCards(): { key: string; card: ToolCard }[] {
		const items = this.transcript.items;
		const entries = items.flatMap((item) => (item.kind === "entry" ? [item.entry] : []));
		const live = this.view?.docs["pi.live"];
		const toolResults = new Map<string, ToolResultMessage>();
		for (const entry of entries) {
			if (entry.kind !== "pi.tool-result") continue;
			const message = entry.model?.[0];
			if (isToolResult(message) && message.toolCallId !== undefined) toolResults.set(message.toolCallId, message);
		}
		const liveSlots = new Map<string, LiveToolSlot>();
		for (const slot of live?.tools ?? []) {
			if (slot.callId !== undefined) liveSlots.set(slot.callId, slot);
		}
		const partial = live?.generation?.message;
		const out: { key: string; card: ToolCard }[] = [];
		const rendered = new Set<string>();
		for (const entry of entries) {
			if (entry.kind !== "pi.assistant") continue;
			const message = entry.model?.[0];
			const blocks = Array.isArray(message?.content) ? message.content : [];
			for (const block of blocks) {
				if (block.type !== "toolCall" || block.id === undefined) continue;
				rendered.add(block.id);
				out.push({ key: `e:${entry.id}:${block.id}`, card: callCard(block, toolResults.get(block.id), liveSlots.get(block.id)) });
			}
		}
		if (live?.run != null) {
			for (const slot of live.tools ?? []) {
				if (slot.callId === undefined || rendered.has(slot.callId)) continue;
				out.push({ key: `t:${slot.callId}`, card: slotCard(slot, partialToolCall(partial, slot.callId)) });
			}
		}
		return out;
	}

	private async deleteSubmission(id: number): Promise<string> {
		const conversationId = this.app.get().conversationId;
		if (conversationId === undefined) return "failed";
		// 直接 fetch，但必须补上登录票据与 401 处理（这里是全前端唯一绕过 fetchJson 的写请求）。
		const response = await fetch(`/api/conversations/${conversationId}/submissions/${id}`, {
			method: "DELETE",
			headers: authHeaders(),
		});
		if (response.status === 401) notifyUnauthorized();
		if (!response.ok) {
			const body = (await response.json().catch(() => ({}))) as { error?: string };
			this.showToast(body.error ?? `撤回失败（${response.status}）`);
			return "failed";
		}
		return ((await response.json()) as { result: string }).result;
	}

	private explainWithdrawFailure(result: string): void {
		if (result === "already_placed") this.showToast("这条消息已经开始执行，无法撤回");
		else if (result === "settled") this.showToast("这条消息已经结束，无法撤回");
	}

	async withdrawQueued(item: { id: number }): Promise<void> {
		const result = await this.deleteSubmission(item.id);
		if (result === "aborted") this.showToast("已撤回排队消息");
		else this.explainWithdrawFailure(result);
	}

	async promoteQueued(item: { id: number; mode?: string; text: string }): Promise<void> {
		const result = await this.deleteSubmission(item.id);
		if (result !== "aborted") {
			this.explainWithdrawFailure(result);
			return;
		}
		const ok = await this.submitWithRequest(item.text, newRequestId(), "steer");
		if (ok) this.showToast("已改为插话发送");
	}

	async requeueEdited(item: { id: number; mode?: string }, text: string): Promise<void> {
		const result = await this.deleteSubmission(item.id);
		if (result !== "aborted") {
			this.explainWithdrawFailure(result);
			return;
		}
		await this.submitWithRequest(text, newRequestId(), item.mode === "steer" ? "steer" : undefined);
	}

	// —— 模型 ——

	async loadModelCatalog(): Promise<void> {
		const catalog = await fetchJson<ModelCatalog>("/api/models");
		const favorites = await this.migrateLegacyFavorites(catalog.favorites ?? []);
		this.lastSavedFavorites = favorites;
		this.patchApp({ modelCatalog: catalog, favorites });
		if (catalog.defaultModelFallback !== undefined) {
			const fallback = catalog.defaultModelFallback;
			this.showToast(`默认模型 ${fallback.from} 不可用，已改用 ${this.displayNameOf(fallback.to)}。`);
		}
	}

	/**
	 * 旧版收藏存在浏览器里：升级后首次拉到模型目录时搬到服务端一次。
	 * 服务端已有收藏则忽略旧值（另一个浏览器可能已经迁移过）；成功/无需迁移都删掉旧键。
	 * 写入失败时保留旧键，下次启动重试。
	 */
	private async migrateLegacyFavorites(serverFavorites: readonly string[]): Promise<readonly string[]> {
		let legacy: string[] = [];
		try {
			legacy = readLegacyFavorites(() => localStorage.getItem(LEGACY_FAVORITES_KEY));
		} catch {
			return serverFavorites;
		}
		if (serverFavorites.length > 0 || legacy.length === 0) {
			this.clearLegacyFavorites();
			return serverFavorites;
		}
		try {
			const result = await putJson<{ favorites: string[] }>("/api/models/favorites", { favorites: legacy });
			this.clearLegacyFavorites();
			return result.favorites;
		} catch {
			// 不阻塞模型目录加载；下次启动再试。
			return serverFavorites;
		}
	}

	private clearLegacyFavorites(): void {
		try {
			localStorage.removeItem(LEGACY_FAVORITES_KEY);
		} catch {
			/* 隐私模式等场景失败也不影响使用 */
		}
	}

	displayNameOf(model: ModelRefPayload): string {
		const info = this.app
			.get()
			.modelCatalog?.models.find((item) => item.provider === model.provider && item.modelId === model.modelId);
		return info !== undefined ? `${info.name}（${info.providerName}）` : modelKey(model);
	}

	async switchModel(key: string): Promise<void> {
		const id = this.app.get().conversationId;
		if (id === undefined) return;
		const slash = key.indexOf("/");
		if (slash <= 0) return;
		const provider = key.slice(0, slash);
		const modelId = key.slice(slash + 1);
		try {
			const result = await putJson<{ model: ModelRefPayload | null }>(`/api/conversations/${id}/model`, { provider, modelId });
			// 迟到响应不能写进另一个会话的界面（设置缓存可以等下次切换再拉）。
			if (this.app.get().conversationId === id) {
				const workspace = this.app.get().workspace;
				if (workspace !== undefined) {
					const next = { ...workspace, model: result.model };
					this.patchApp({ workspace: next });
					this.settingsCache.set(id, next);
				}
			}
			if (result.model !== null) {
				this.showToast(`模型已切换：${this.displayNameOf(result.model)}，对下一条消息生效。`);
			}
		} catch (error) {
			this.showError(error);
		}
	}

	/** 切换会话的思考强度：configure({ thinkingLevel }) 在服务端写入 pi.agent。 */
	async switchThinkingLevel(level: ThinkingLevel): Promise<void> {
		const id = this.app.get().conversationId;
		if (id === undefined) return;
		try {
			const result = await putJson<{ thinkingLevel: ThinkingLevel }>(`/api/conversations/${id}/thinking`, {
				thinkingLevel: level,
			});
			// 迟到响应不能写进另一个会话的界面。
			if (this.app.get().conversationId === id) {
				const workspace = this.app.get().workspace;
				if (workspace !== undefined) {
					const next = { ...workspace, thinkingLevel: result.thinkingLevel };
					this.patchApp({ workspace: next });
					this.settingsCache.set(id, next);
				}
			}
			this.showToast(`思考强度已切换：${thinkingLevelLabel(result.thinkingLevel)}，对下一条消息生效。`);
		} catch (error) {
			this.showError(error);
		}
	}

	/** 收藏 / 取消收藏任意模型（模型下拉每行右侧的星）；写入服务端，跨浏览器生效。 */
	toggleFavoriteOf(key: string): void {
		const favorites = this.app.get().favorites;
		const wasFavorite = favorites.includes(key);
		const next = wasFavorite ? favorites.filter((item) => item !== key) : [...favorites, key];
		this.patchApp({ favorites: next });
		this.saveFavorites();
		const info = this.app.get().modelCatalog?.models.find((item) => modelKey(item) === key);
		const name = info === undefined ? key : `${info.name}（${info.providerName}）`;
		this.showToast(wasFavorite ? `已取消收藏 ${name}` : `已收藏 ${name}，排在列表最前`);
	}

	/** 串行保存收藏：每步发送当前快照，连续点击自然合并；失败回滚到上次服务端确认值。 */
	private saveFavorites(): void {
		this.favoritesWrite = this.favoritesWrite.then(async () => {
			const desired = this.app.get().favorites;
			if (sameFavorites(desired, this.lastSavedFavorites)) return;
			try {
				const result = await putJson<{ favorites: string[] }>("/api/models/favorites", { favorites: desired });
				this.lastSavedFavorites = result.favorites;
			} catch (error) {
				// 失败后若用户又改了收藏（队列里还有更晚的一步），保留新状态交给它重试；
				// 否则回滚到上次服务端确认值。
				if (sameFavorites(this.app.get().favorites, desired)) {
					this.patchApp({ favorites: this.lastSavedFavorites });
				}
				this.showError(error);
			}
		});
	}

	// —— 工作目录 ——

	async saveWorkspace(cwd: string): Promise<{ ok: boolean; error?: string; settings?: WorkspaceSettings }> {
		const id = this.app.get().conversationId;
		if (id === undefined) return { ok: false };
		try {
			const settings = await putJson<WorkspaceSettings>(`/api/conversations/${id}/settings`, { cwd });
			this.patchApp({ workspace: settings });
			this.settingsCache.set(id, settings);
			this.showToast(`工作目录已更新：${settings.cwd}`);
			return { ok: true, settings };
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}

	async resetWorkspace(): Promise<{ ok: boolean; error?: string; settings?: WorkspaceSettings }> {
		const id = this.app.get().conversationId;
		if (id === undefined) return { ok: false };
		try {
			const settings = await putJson<WorkspaceSettings>(`/api/conversations/${id}/settings`, { cwd: null });
			this.patchApp({ workspace: settings });
			this.settingsCache.set(id, settings);
			this.showToast(`已恢复默认工作区：${settings.cwd}`);
			return { ok: true, settings };
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}

	// —— 翻页 / 缺口 ——

	async loadEarlier(): Promise<void> {
		try {
			if (await this.transcript.loadEarlier()) this.publish();
		} catch (error) {
			this.showError(error);
		}
	}

	async fillGap(after: number, upTo: number): Promise<void> {
		try {
			await this.transcript.fillGap(after, upTo);
			this.publish();
		} catch (error) {
			this.showError(error);
		}
	}

	private async fetchEntries(query: { before?: number; after?: number; upTo?: number }): Promise<EntriesPage> {
		const params = new URLSearchParams();
		if (query.before !== undefined) params.set("before", String(query.before));
		if (query.after !== undefined) params.set("after", String(query.after));
		if (query.upTo !== undefined) params.set("upTo", String(query.upTo));
		const id = this.app.get().conversationId;
		return fetchJson<EntriesPage>(`/api/conversations/${id}/entries?${params.toString()}`);
	}

	// —— 上下文占用 ——

	scheduleContextRefresh(id: number): void {
		window.clearTimeout(this.contextTimer);
		this.contextTimer = window.setTimeout(() => {
			void (async () => {
				if (this.app.get().conversationId !== id) return;
				const newest = this.transcript.newest ?? 0;
				const model = this.view?.docs["pi.agent"]?.model;
				const key = `${newest}:${model?.provider ?? ""}/${model?.modelId ?? ""}`;
				if (key === this.contextKey) return;
				this.contextKey = key;
				try {
					const context = await fetchJson<ContextOccupancy>(`/api/conversations/${id}/context`);
					if (this.app.get().conversationId !== id) return;
					this.patchApp({ context });
				} catch {
					// 上下文占用失败不打扰聊天（旧值继续显示）
				}
			})();
		}, 250);
	}

	/** 请求输入框聚焦：置标志并通知；Composer 未挂载时由挂载后的 effect 消费。 */
	requestInputFocus(): void {
		this.pendingFocus = true;
		this.emit("focus-input");
	}

	/** Composer 消费聚焦请求（挂载或收到通知时调用）。 */
	consumeInputFocus(): boolean {
		const pending = this.pendingFocus;
		this.pendingFocus = false;
		return pending;
	}

	showError(error: unknown): void {
		this.showToast(error instanceof Error ? error.message : String(error));
	}
}

/** 节点浅比较（calls 数组逐项比较；text / thinking 直接比较）。 */
function shallowEqualNode(a: FlowNode, b: FlowNode): boolean {
	if (a.type !== b.type) return false;
	if (a.type === "user" && b.type === "user") return a.text === b.text && a.reveal === b.reveal && a.timestamp === b.timestamp;
	if (a.type === "skill" && b.type === "skill") return a.name === b.name && a.body === b.body;
	if (a.type === "assistant" && b.type === "assistant") {
		if (a.entryId !== b.entryId) return false;
		if (a.timestamp !== b.timestamp || a.tokens !== b.tokens) return false;
		if (a.aborted !== b.aborted) return false;
		if (a.finale !== b.finale) return false;
		if (a.thinking !== b.thinking) return false;
		return a.text === b.text && a.reveal === b.reveal && a.calls.length === b.calls.length && a.calls.every((card, index) => {
			const other = b.calls[index];
			return other !== undefined && card.name === other.name && card.summary === other.summary && card.status === other.status && card.isError === other.isError && card.output === other.output && card.argsText === other.argsText && card.skill === other.skill;
		});
	}
	if (a.type === "streaming" && b.type === "streaming") return a.text === b.text && a.thinking === b.thinking;
	if (a.type === "tool" && b.type === "tool") {
		return a.card.name === b.card.name && a.card.summary === b.card.summary && a.card.status === b.card.status && a.card.output === b.card.output && a.card.isError === b.card.isError && a.card.skill === b.card.skill;
	}
	if (a.type === "error" && b.type === "error") return a.reason === b.reason && a.detail === b.detail;
	if (a.type === "stopped" && b.type === "stopped") return a.text === b.text;
	if (a.type === "notice" && b.type === "notice") return a.label === b.label && a.detail === b.detail;
	if (a.type === "gap" && b.type === "gap") return a.after === b.after && a.upTo === b.upTo;
	return true;
}

/** 全局单例（main.tsx 创建）。 */
export const store = new AppStore();
