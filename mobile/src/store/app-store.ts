/**
 * 移动端应用状态（React-free，组件经 useSyncExternalStore 订阅）。
 *
 * 与 Web 的 app-store 保持同一套语义：服务端权威、SSE view 合并、断线带 ?from= 重连、
 * 提交带 requestId 幂等。规模小得多——只有「一个会话 + 一个抽屉列表 + 一个账本占位」。
 *
 * 手机特有：请求地址来自设置页；SSE 走 XHR 增量读（sse.ts）；进入后台要断开长连接。
 */
import {
	type ChatEntry,
	type ContextOccupancy,
	type ConversationPrompt,
	type ConversationSummary,
	type EntriesPage,
	type ModelCatalog,
	type ModelInfo,
	type ModelRefPayload,
	type SseView,
	type WorkspaceSettings,
	extractText,
} from "@stella/protocol";
import { newRequestId, normalizeBaseUrl } from "../platform";
import { deleteOk, fetchJson, postJson, postOk } from "../net";
import { SseHttpError, streamSse } from "../sse";
import { clearToken, connection, loadConnection, saveBaseUrl, saveToken } from "../settings";
import { Transcript, type TranscriptItem } from "./transcript";

export type Phase = "loading" | "login" | "ready";
/** 主视图：手机只保留「对话」和「记账」两个大类，上下文信息不进主界面。 */
export type AppView = "chat" | "ledger";

export interface AppState {
	readonly phase: Phase;
	readonly baseUrl: string;
	readonly loginError: string | null;
	readonly conversations: ConversationSummary[];
	readonly running: readonly number[];
	readonly currentId: number | undefined;
	readonly items: readonly TranscriptItem<ChatEntry>[];
	readonly view: SseView | null;
	readonly connected: boolean;
	readonly busy: boolean;
	readonly sending: boolean;
	readonly toast: string | null;
	readonly models: ModelInfo[];
	readonly model: ModelRefPayload | null;
	readonly context: ContextOccupancy | null;
	readonly prompt: ConversationPrompt | null;
	readonly hasEarlier: boolean;
	readonly loadingEarlier: boolean;
	/** 主视图大类。与 SSE 的 `view`（服务端下发的窗口快照）不是一回事。 */
	readonly section: AppView;
}

const INITIAL: AppState = {
	phase: "loading",
	baseUrl: "",
	loginError: null,
	conversations: [],
	running: [],
	currentId: undefined,
	items: [],
	view: null,
	connected: false,
	busy: false,
	sending: false,
	toast: null,
	models: [],
	model: null,
	context: null,
	prompt: null,
	hasEarlier: false,
	loadingEarlier: false,
	section: "chat",
};

type Listener = () => void;

export class AppStore {
	private state: AppState = INITIAL;
	private readonly listeners = new Set<Listener>();
	private transcript = new Transcript<ChatEntry>({
		before: (oldest): Promise<{ entries: ChatEntry[]; hasMore: boolean }> => this.loadBefore(oldest),
		between: (after, upTo): Promise<{ entries: ChatEntry[]; hasMore: boolean }> => this.loadBetween(after, upTo),
	});
	private source: { close: () => void } | undefined;
	private watchdog: ReturnType<typeof setInterval> | undefined;
	private runsPoll: ReturnType<typeof setInterval> | undefined;
	private lastEventAt = 0;
	private toastTimer: ReturnType<typeof setTimeout> | undefined;
	private suspended = false;

	readonly get = (): AppState => this.state;

	readonly subscribe = (listener: Listener): (() => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	private patch(next: Partial<AppState>): void {
		this.state = { ...this.state, ...next };
		for (const listener of [...this.listeners]) listener();
	}

	// —— 启动与登录 ——

	async boot(): Promise<void> {
		const saved = await loadConnection();
		const baseUrl = saved?.baseUrl ?? "";
		if (baseUrl.length === 0) {
			this.patch({ phase: "login", baseUrl });
			return;
		}
		try {
			const status = await fetchJson<{ authRequired?: boolean; ok?: boolean }>(
				"/api/auth/status",
			);
			if (status.authRequired !== true || status.ok === true) {
				this.patch({ phase: "ready", baseUrl });
				await this.enter().catch((error: unknown) => {
					this.showToast(error instanceof Error ? error.message : "加载会话失败");
				});
				return;
			}
		} catch (error) {
			// 地址不通：停在登录页，把原因留给用户（改地址或检查网络）。
			this.patch({
				phase: "login",
				baseUrl,
				loginError: error instanceof Error ? error.message : "无法连接服务端",
			});
			return;
		}
		this.patch({ phase: "login", baseUrl });
	}

	/** 登录页提交：地址与密钥一起填，成功即进入主界面。 */
	async login(address: string, key: string): Promise<void> {
		const baseUrl = normalizeBaseUrl(address);
		if (baseUrl.length === 0) {
			this.patch({ loginError: "请填写服务端地址" });
			return;
		}
		// 换地址就把旧票据丢掉：不要把上一台服务器的 bearer 发给新的主机。
		if ((connection()?.baseUrl ?? "") !== baseUrl) await clearToken();
		await saveBaseUrl(baseUrl);
		this.patch({ baseUrl, loginError: null });
		try {
			const response = await fetch(`${baseUrl}/api/auth/login`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ key }),
			});
			const body = (await response.json().catch(() => ({}))) as {
				error?: unknown;
				token?: unknown;
				expiresAt?: unknown;
			};
			if (!response.ok) {
				const message = typeof body.error === "string" ? body.error : `登录失败（${response.status}）`;
				this.patch({ loginError: message });
				return;
			}
			if (typeof body.token !== "string" || typeof body.expiresAt !== "number") {
				// 服务端未启用登录（faux 模式）：直接进，不存票据。
				this.patch({ phase: "ready" });
				await this.enter().catch((error: unknown) => {
					this.showToast(error instanceof Error ? error.message : "加载会话失败");
				});
				return;
			}
			await saveToken(body.token, body.expiresAt);
			this.patch({ phase: "ready", loginError: null });
			await this.enter().catch((error: unknown) => {
				this.showToast(error instanceof Error ? error.message : "加载会话失败");
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : "无法连接服务端";
			// release 包按 Android 网络安全策略禁止明文 HTTP，原生异常直接抛到这里。
			this.patch({
				loginError: message.includes("CLEARTEXT")
					? "这个安装包禁止明文 HTTP：请填写 HTTPS 地址（反向代理域名）。本地调试请用 debug 包。"
					: message,
			});
		}
	}

	async logout(): Promise<void> {
		this.disconnect();
		this.stopRunsPolling();
		await clearToken();
		this.transcript.reset();
		this.state = { ...INITIAL, phase: "login", baseUrl: this.state.baseUrl };
		for (const listener of [...this.listeners]) listener();
	}

	setSection(section: AppView): void {
		this.patch({ section });
	}

	/** 登录成功后加载列表与模型目录，并打开最近一个会话。 */
	private async enter(): Promise<void> {
		await Promise.all([this.refreshList(), this.loadModels()]);
		this.startRunsPolling();
		const first = this.state.conversations.find((conversation) => conversation.archived !== true);
		if (first !== undefined && this.state.currentId === undefined) this.open(first.id);
	}

	// —— 列表 ——

	/**
	 * 批量归档 / 删除。
	 *
	 * 服务端只有单条接口，这里串行调用——数量是个位数，串行比并发更容易看清失败点。
	 * 中途失败就停下并报错，已经成功的部分不回滚（归档本身可撤销，删除有 tombstone）。
	 */
	async archiveMany(ids: readonly number[]): Promise<boolean> {
		for (const id of ids) {
			const result = await postOk(`/api/conversations/${id}/archive`);
			if (!result.ok) {
				this.showToast(result.error);
				await this.refreshList();
				return false;
			}
		}
		await this.afterBulkChange(ids);
		this.showToast(`已归档 ${ids.length} 个会话`);
		return true;
	}

	async deleteMany(ids: readonly number[]): Promise<boolean> {
		for (const id of ids) {
			const result = await deleteOk(`/api/conversations/${id}`);
			if (!result.ok) {
				this.showToast(result.error);
				await this.refreshList();
				return false;
			}
		}
		await this.afterBulkChange(ids);
		this.showToast(`已删除 ${ids.length} 个会话`);
		return true;
	}

	/** 批量操作后列表会变；当前会话如果被波及就换一个。 */
	private async afterBulkChange(ids: readonly number[]): Promise<void> {
		const touched = this.state.currentId !== undefined && ids.includes(this.state.currentId);
		await this.refreshList();
		if (!touched) return;
		const next = this.state.conversations.find((conversation) => conversation.archived !== true);
		if (next === undefined) {
			this.patch({ currentId: undefined, section: "chat" });
			return;
		}
		this.open(next.id);
	}

	async refreshList(): Promise<void> {
		const list = await fetchJson<{ conversations: ConversationSummary[] }>("/api/conversations");
		this.patch({ conversations: list.conversations });
	}

	async refreshRuns(): Promise<void> {
		try {
			const list = await fetchJson<{ running: number[] }>("/api/runs");
			this.patch({ running: list.running });
		} catch {
			// 轮询失败不打扰用户：下一次再试。
		}
	}

	private startRunsPolling(): void {
		if (this.runsPoll !== undefined) return;
		void this.refreshRuns();
		this.runsPoll = setInterval(() => {
			if (this.suspended) return;
			void this.refreshRuns();
		}, 5_000);
	}

	private stopRunsPolling(): void {
		if (this.runsPoll !== undefined) clearInterval(this.runsPoll);
		this.runsPoll = undefined;
	}

	// —— 会话 ——

	open(id: number): void {
		if (this.state.currentId === id && this.source !== undefined) return;
		this.disconnect();
		this.transcript.reset();
		this.patch({
			currentId: id,
			items: [],
			view: null,
			busy: false,
			connected: false,
			context: null,
			prompt: null,
			hasEarlier: false,
		});
		this.connect(id);
		void this.refreshSettings(id);
	}

	close(): void {
		this.disconnect();
		this.transcript.reset();
		this.patch({ currentId: undefined, items: [], view: null, busy: false });
	}

	async createConversation(): Promise<void> {
		try {
			const created = await postJson<{ id: number }>("/api/conversations", {});
			await this.refreshList();
			this.open(created.id);
		} catch (error) {
			this.showToast(error instanceof Error ? error.message : "新建会话失败");
		}
	}

	async renameActivated(id: number): Promise<void> {
		this.open(id);
	}

	// —— 发送与停止 ——

	async send(content: string): Promise<boolean> {
		const text = content.trim();
		if (text.length === 0 || this.state.sending) return false;
		let id = this.state.currentId;
		if (id === undefined) {
			await this.createConversation();
			id = this.state.currentId;
			if (id === undefined) return false;
		}
		this.patch({ sending: true });
		try {
			const result = await postOk(`/api/conversations/${id}/messages`, {
				content: text,
				requestId: newRequestId(),
				...(this.state.busy ? { whenBusy: "followUp" } : {}),
			});
			if (!result.ok) {
				this.showToast(result.error);
				return false;
			}
			void this.refreshList().catch(() => undefined);
			return true;
		} finally {
			this.patch({ sending: false });
		}
	}

	async stop(): Promise<void> {
		const id = this.state.currentId;
		if (id === undefined) return;
		const result = await postOk(`/api/conversations/${id}/stop`);
		if (!result.ok) this.showToast(result.error);
	}

	// —— 翻页 ——

	async loadEarlier(): Promise<void> {
		if (!this.transcript.hasEarlier || this.state.loadingEarlier) return;
		this.patch({ loadingEarlier: true });
		try {
			await this.transcript.loadEarlier();
			this.patch({ items: this.transcript.items, hasEarlier: this.transcript.hasEarlier });
		} catch {
			// 网络错误：保留按钮，让用户再点。
		} finally {
			this.patch({ loadingEarlier: false });
		}
	}

	private async loadBefore(oldest: number): Promise<EntriesPage> {
		return fetchJson<EntriesPage>(`/api/conversations/${this.state.currentId}/entries?before=${oldest}`);
	}

	private async loadBetween(after: number, upTo: number): Promise<EntriesPage> {
		return fetchJson<EntriesPage>(
			`/api/conversations/${this.state.currentId}/entries?after=${after}&upTo=${upTo}`,
		);
	}

	// —— 上下文 / 模型 ——

	private async loadModels(): Promise<void> {
		try {
			const catalog = await fetchJson<ModelCatalog>("/api/models");
			this.patch({ models: catalog.models });
		} catch {
			// 模型目录只用于详情栏，失败不影响对话。
		}
	}

	private async refreshSettings(id: number): Promise<void> {
		try {
			const settings = await fetchJson<WorkspaceSettings>(`/api/conversations/${id}/settings`);
			if (this.state.currentId === id) this.patch({ model: settings.model });
		} catch {
			// 忽略
		}
	}

	async refreshContext(): Promise<void> {
		const id = this.state.currentId;
		if (id === undefined) return;
		const [context, prompt] = await Promise.allSettled([
			fetchJson<ContextOccupancy>(`/api/conversations/${id}/context`),
			fetchJson<ConversationPrompt>(`/api/conversations/${id}/prompt`),
		]);
		if (this.state.currentId !== id) return;
		this.patch({
			context: context.status === "fulfilled" ? context.value : this.state.context,
			prompt: prompt.status === "fulfilled" ? prompt.value : this.state.prompt,
		});
	}

	// —— SSE ——

	private connect(id: number): void {
		const newest = this.transcript.newest;
		const query = newest === undefined ? "" : `?from=${newest + 1}`;
		const controller = new AbortController();
		const source = { close: (): void => controller.abort() };

		const onFrame = (frame: { event: string; data: string }): void => {
			if (frame.event === "ping") {
				this.lastEventAt = Date.now();
				if (!this.state.connected) this.patch({ connected: true });
				return;
			}
			if (frame.event !== "view") return;
			let view: SseView;
			try {
				view = JSON.parse(frame.data) as SseView;
			} catch {
				return;
			}
			if (view.conversation.id !== this.state.currentId) return;
			this.lastEventAt = Date.now();
			this.transcript.merge(view);
			this.patch({
				view,
				items: this.transcript.items,
				hasEarlier: this.transcript.hasEarlier,
				busy: view.docs["pi.live"]?.run != null,
				connected: true,
			});
		};

		const lost = (): void => {
			if (this.source !== source) return;
			this.source = undefined;
			this.patch({ connected: false });
			if (this.state.currentId !== id) return;
			// 1s 后重连：带 ?from= 只补断线期间的新条目。
			setTimeout(() => {
				if (this.state.currentId === id && this.source === undefined) this.connect(id);
			}, 1_000);
		};

		this.lastEventAt = Date.now();
		this.source = source;
		this.startWatchdog(id, source);

		void streamSse(`/api/conversations/${id}/events${query}`, { onFrame }, controller.signal)
			.then(() => {
				if (!controller.signal.aborted) lost();
			})
			.catch((error: unknown) => {
				if (controller.signal.aborted) return;
				if (error instanceof SseHttpError && (error.status === 401 || error.status === 403)) {
					void this.handleUnauthorized();
					return;
				}
				if (error instanceof SseHttpError && error.status === 404) {
					// 会话已不存在（被删 / 服务端换了存储）：必须把 this.source 置空，
					// 否则 open() 的防重守卫会认为「还连着」，跳过 reset 与重连，
					// 界面就永远卡在旧条目 + 未连接上。
					this.disconnect();
					const stillCurrent = this.state.currentId === id;
					this.patch({
						connected: false,
						view: null,
						busy: false,
						...(stillCurrent ? { currentId: undefined, items: [], hasEarlier: false, context: null } : {}),
					});
					if (stillCurrent) {
						this.showToast("这个会话已不存在（可能被删除或服务端换了存储），请新建会话。");
						this.transcript.reset();
						void this.refreshList().catch(() => undefined);
					}
					return;
				}
				lost();
			});
	}

	/**
	 * 心跳守护：服务端 15s 一次 ping。运行中 20s、空闲 60s 没事件就判定连接已死，
	 * 丢掉窗口重建（不带 from），与 web 的 watchdog 同口径。
	 */
	private startWatchdog(id: number, source: { close: () => void }): void {
		if (this.watchdog !== undefined) clearInterval(this.watchdog);
		this.watchdog = setInterval(() => {
			if (this.source !== source || this.state.currentId !== id) return;
			const staleMs = this.state.busy ? 20_000 : 60_000;
			if (Date.now() - this.lastEventAt < staleMs) return;
			source.close();
			this.source = undefined;
			this.transcript.reset();
			this.patch({ connected: false, view: null, items: [], busy: false });
			this.connect(id);
		}, 10_000);
	}

	private disconnect(): void {
		this.source?.close();
		this.source = undefined;
		if (this.watchdog !== undefined) clearInterval(this.watchdog);
		this.watchdog = undefined;
	}

	/** 进入后台：断开长连接、停轮询；回前台再连。 */
	setSuspended(suspended: boolean): void {
		if (this.suspended === suspended) return;
		this.suspended = suspended;
		if (suspended) {
			this.disconnect();
			this.patch({ connected: false });
			return;
		}
		const id = this.state.currentId;
		if (id !== undefined) this.connect(id);
		void this.refreshRuns();
	}

	private async handleUnauthorized(): Promise<void> {
		this.disconnect();
		await clearToken();
		this.patch({ phase: "login", loginError: "登录已失效，请重新登录" });
	}

	// —— toast ——

	showToast(message: string): void {
		this.patch({ toast: message });
		if (this.toastTimer !== undefined) clearTimeout(this.toastTimer);
		this.toastTimer = setTimeout(() => this.patch({ toast: null }), 3_200);
	}

	dismissToast(): void {
		if (this.toastTimer !== undefined) clearTimeout(this.toastTimer);
		this.patch({ toast: null });
	}
}

/** 单例：App 挂载时创建一次（模块级，避免热重载时重复建连）。 */
export const store = new AppStore();

/** 当前会话的流式回答文本（\`pi.live.generation.message\`）。 */
export function streamingText(view: SseView | null): string {
	const message = view?.docs["pi.live"]?.generation?.message;
	return message === undefined ? "" : extractText(message);
}

/** 当前会话的排队提交数（详情栏与停止提示用）。 */
export function queuedCount(view: SseView | null): number {
	return view?.docs["pi.inbox"]?.items?.length ?? 0;
}


