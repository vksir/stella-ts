/**
 * 应用外壳（现代工作台，布局参考 dsh）：侧栏 / 对话 / 详情三栏。
 *
 * - 侧栏：品牌、新会话、技能 / 外观、工作区树、会话列表、工作区账户。
 * - 中栏：空白页无标题；会话页为标题 + 模式徽标 + 对话 / 上下文 Tab。
 * - 右栏：预设卡、上下文、工具轨迹、会话信息；<1280px 变成抽屉。
 *
 * 功能语义沿用 Stella：预设创建时锁定、排队/插话、续跑、复制、压缩通知、缺口补齐。
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { store } from "../store/app-store";
import {
	archivedCount,
	filterSessions,
	isBlank,
	sessionTitle,
	type ArchiveFilter,
} from "../store/session-filter";
import { sessionState } from "../store/session-status";
import { cycleTheme, loadThemePref } from "../theme";
import {
	ArchiveIcon,
	CheckIcon,
	ChevronRightIcon,
	FilterIcon,
	FolderIcon,
	FolderPlusIcon,
	LogoutIcon,
	MenuIcon,
	MoonIcon,
	PanelCollapseIcon,
	PanelIcon,
	SearchIcon,
	SessionWorkingIcon,
	SkillIcon,
	StarIcon,
	SunIcon,
	SystemIcon,
	TrashIcon,
	UnarchiveIcon,
} from "./icons";
import { ComposerSeat, PresetMode } from "./Composer";
import { ChatFlow } from "./ChatFlow";
import { ContextView } from "./ContextView";
import { DetailsRail } from "./DetailsRail";
import { LoginGate } from "./LoginGate";
import { SkillsPanel } from "./SkillsPanel";
import { useApp, useMedia } from "./hooks";
import { displayBaseName, relativeTime, timeOf } from "./format";
import { initialOf, presetOf } from "./preset";

// —— 侧栏状态（App 持有，dataset 同步给 CSS） ——

const SIDEBAR_KEY = "stella-sidebar-collapsed";

function loadSidebarCollapsed(): boolean | undefined {
	try {
		const raw = localStorage.getItem(SIDEBAR_KEY);
		if (raw === "1") return true;
		if (raw === "0") return false;
	} catch {
		/* 忽略 */
	}
	return undefined;
}

function storeSidebarCollapsed(collapsed: boolean): void {
	try {
		localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0");
	} catch {
		/* 仅本次生效 */
	}
}

function isMac(): boolean {
	return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

function initialCollapsed(): boolean {
	// 手机/平板宽度下侧栏是抽屉：首帧必须关闭，不能被桌面的「展开」偏好带开。
	if (window.innerWidth < 900) return true;
	return loadSidebarCollapsed() ?? window.innerWidth < 1024;
}

/** 归档筛选的三档文案（与 dsh 的 view options 对齐）。 */
const ARCHIVE_FILTER_LABEL: Record<ArchiveFilter, string> = {
	hide: "只看未归档",
	show: "显示全部",
	only: "只看已归档",
};

/** 侧栏筛选菜单：归档显示范围（只改本地显示偏好，不动会话数据）。 */
function SessionFilter({ total }: { total: number }): ReactNode {
	const app = useApp();
	const [open, setOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);

	const close = (restoreFocus: boolean): void => {
		setOpen(false);
		if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
	};

	// 点到菜单外 / Esc 关闭；Esc 把焦点还给触发按钮。
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent): void => {
			if (event.target instanceof Node && wrapRef.current?.contains(event.target) === true) return;
			setOpen(false);
		};
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			close(true);
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	// 打开时把焦点放到当前选项（找不到就第一项）。
	useEffect(() => {
		if (!open) return;
		const menu = menuRef.current;
		(menu?.querySelector<HTMLElement>(".filter-option.is-current") ?? menu?.querySelector<HTMLElement>(".filter-option"))?.focus();
	}, [open]);

	const moveFocus = (step: number): void => {
		const menu = menuRef.current;
		if (menu === null) return;
		const options = [...menu.querySelectorAll<HTMLButtonElement>(".filter-option")];
		if (options.length === 0) return;
		const from = options.indexOf(document.activeElement as HTMLButtonElement);
		options[(from + step + options.length) % options.length]?.focus();
	};

	const currentLabel = ARCHIVE_FILTER_LABEL[app.archiveFilter];
	return (
		<div className="filter-wrap" ref={wrapRef}>
			<button
				ref={triggerRef}
				id="session-filter"
				className={`icon-btn subtle filter-trigger${app.archiveFilter !== "hide" ? " is-on" : ""}`}
				type="button"
				title={`筛选会话：${currentLabel}`}
				aria-label={`筛选会话（当前：${currentLabel}）`}
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				onKeyDown={(event) => {
					if (event.key !== "ArrowDown") return;
					event.preventDefault();
					setOpen(true);
				}}
			>
				<FilterIcon />
				{app.archiveFilter !== "hide" && <span className="filter-indicator" aria-hidden="true" />}
			</button>
			{open && (
				<div
					ref={menuRef}
					className="filter-menu"
					role="menu"
					aria-label="筛选会话"
					onKeyDown={(event) => {
						if (event.key === "ArrowDown" || event.key === "ArrowUp") {
							event.preventDefault();
							moveFocus(event.key === "ArrowDown" ? 1 : -1);
						}
					}}
				>
					<div className="filter-menu-label">筛选会话</div>
					{(["hide", "only", "show"] as const).map((option) => {
						const selected = app.archiveFilter === option;
						return (
							<button
								key={option}
								type="button"
								role="menuitemradio"
								aria-checked={selected}
								className={`filter-option${selected ? " is-current" : ""}`}
								onClick={() => {
									store.setArchiveFilter(option);
									close(true);
								}}
							>
								<span className="filter-check" aria-hidden="true">
									{selected && <CheckIcon />}
								</span>
								<span className="filter-option-label">{ARCHIVE_FILTER_LABEL[option]}</span>
								{option === "only" && total > 0 && <span className="filter-count">{total}</span>}
							</button>
						);
					})}
					<p className="filter-hint">已归档会话不可打开；取消归档后恢复。</p>
				</div>
			)}
		</div>
	);
}

interface SidebarState {
	collapsed: boolean;
	desktop: boolean;
	toggle(persist: boolean): void;
	set(next: boolean, animate: boolean): void;
}

// —— 侧栏 ——

const Sidebar = memo(function Sidebar({
	state,
	onOpenSkills,
}: {
	state: SidebarState;
	onOpenSkills: () => void;
}): ReactNode {
	const app = useApp();
	const [themePref, setThemePref] = useState(loadThemePref);
	const [query, setQuery] = useState("");
	const [searchOpen, setSearchOpen] = useState(false);
	const [newPreset, setNewPreset] = useState(() => store.lastPreset());
	const searchRef = useRef<HTMLInputElement>(null);
	const wantSearchFocus = useRef(false);
	const collapsed = state.collapsed;

	const sessions = useMemo(
		() => filterSessions(app.conversations, query, app.archiveFilter),
		[app.conversations, query, app.archiveFilter],
	);
	const archivedTotal = archivedCount(app.conversations);
	const current = app.conversations.find((conversation) => conversation.id === app.conversationId);
	const currentBlank = current !== undefined && isBlank(current);
	const needle = query.trim();
	/** 正在跑的会话：服务端轮询 + 当前会话的本地 busy（轮询慢半拍时不丢图标）。 */
	const running = useMemo(() => {
		const ids = new Set(app.runningSessions);
		if (app.busy && app.conversationId !== undefined) ids.add(app.conversationId);
		return ids;
	}, [app.runningSessions, app.busy, app.conversationId]);
	const unread = useMemo(() => new Set(app.unreadSessions), [app.unreadSessions]);
	const themeTitle =
		themePref === "light" ? "主题：浅色" : themePref === "dark" ? "主题：深色" : "主题：跟随系统";

	// 切换会话 / 打开抽屉后把当前行滚进可视区（列表很长时否则看不到高亮）
	useEffect(() => {
		const frame = requestAnimationFrame(() => {
			const active = document.querySelector<HTMLElement>(".session-item.active");
			active?.scrollIntoView({ block: "nearest" });
		});
		return () => cancelAnimationFrame(frame);
	}, [app.conversationId, app.conversations.length, collapsed]);

	// 搜索打开后把焦点交给输入框
	useEffect(() => {
		if (!searchOpen) return;
		const frame = requestAnimationFrame(() => searchRef.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, [searchOpen]);

	// 从 rail 展开后，把焦点交给搜索框
	useEffect(() => {
		if (collapsed || !wantSearchFocus.current) return;
		wantSearchFocus.current = false;
		setSearchOpen(true);
	}, [collapsed]);

	// `/` 聚焦搜索（输入框/文本域里不抢）
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
			if (document.querySelector(".modal-root") !== null) return;
			const target = event.target;
			if (target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']") !== null) return;
			event.preventDefault();
			if (collapsed) {
				wantSearchFocus.current = true;
				state.set(false, true);
			} else {
				setSearchOpen(true);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [collapsed, state.set]);

	const cwd = app.workspace?.cwd ?? "";
	const cwdName = displayBaseName(cwd);
	// 首屏还没落定、或当前会话的设置还在路上：先写一行空白（\u00A0 撑住行高，页脚不抖）。
	// 先写「本地工作区」再换成真名字就是闪烁——那只是个猜测，不是当下的事实。
	const cwdLabel = cwdName.length > 0 ? cwdName : app.booted && !app.settingsPending ? "本地工作区" : "\u00A0";
	const connText = app.connected ? "已连接" : app.conversationId === undefined ? "未连接" : "重连中…";

	/** 新建会话；抽屉宽度下建完就收起，直接看到新会话。 */
	const createSession = (): void => {
		setQuery("");
		setSearchOpen(false);
		void store.createConversation().catch((error) => store.showError(error));
		if (!state.desktop) state.set(true, true);
	};

	return (
		<>
			<aside id="sidebar" className="sidebar-col" aria-label="会话侧栏">
				<div className="sidebar-root">
					<div className="logo-row">
						<button
							id="brand"
							className="brand"
							type="button"
							title="Stella"
							onClick={() => {
								if (collapsed) {
									state.toggle(true);
									return;
								}
								createSession();
							}}
						>
							<span className="brand-mark" aria-hidden="true">
								<StarIcon width={9} height={9} />
							</span>
							<span className="brand-word">Stella</span>
						</button>
						<button
							id="sidebar-collapse"
							className="icon-btn sidebar-collapse"
							type="button"
							aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
							title={collapsed ? "展开侧栏" : "收起侧栏"}
							onClick={() => state.toggle(true)}
						>
							<PanelCollapseIcon />
						</button>
					</div>

					<button
						id="new-conversation"
						className="new-session"
						type="button"
						aria-label="新会话"
						onClick={createSession}
					>
						<span className="ns-plus" aria-hidden="true" />
						<span className="new-session-label">新会话</span>
						{!collapsed && <kbd>{isMac() ? "⌘⌥N" : "Ctrl Alt N"}</kbd>}
					</button>

					{app.presets.length > 1 && (
						<div className="preset-row">
							<label className="preset-label" htmlFor="preset-select">
								新会话预设
							</label>
							<select
								id="preset-select"
								className="preset-select"
								aria-label="新会话预设"
								value={newPreset}
								onChange={(event) => {
									setNewPreset(event.target.value);
									store.rememberPreset(event.target.value);
								}}
							>
								{app.presets.map((preset) => (
									<option key={preset.id} value={preset.id} title={preset.description}>
										{preset.name}
									</option>
								))}
							</select>
						</div>
					)}

					<nav className="panel-list" aria-label="全局入口">
						<button id="skills-open" className="panel-row" type="button" onClick={onOpenSkills}>
							<span className="panel-glyph">
								<SkillIcon />
							</span>
							<span className="panel-title">技能</span>
						</button>
					</nav>

					{collapsed ? (
						<button
							type="button"
							className="rail-search"
							title="搜索会话"
							aria-label="搜索会话"
							onClick={() => {
								wantSearchFocus.current = true;
								state.set(false, true);
							}}
						>
							<SearchIcon />
						</button>
					) : null}

					<div className="region-area">
						<div className="section-header">
							{searchOpen ? (
								<label className="section-search">
									<span className="search-icon" aria-hidden="true">
										<SearchIcon />
									</span>
									<input
										ref={searchRef}
										type="search"
										value={query}
										placeholder="搜索会话"
										aria-label="搜索会话"
										autoComplete="off"
										spellCheck={false}
										onChange={(event) => setQuery(event.target.value)}
										onBlur={() => {
											if (query.trim().length === 0) setSearchOpen(false);
										}}
										onKeyDown={(event) => {
											if (event.key === "Escape") {
												setQuery("");
												setSearchOpen(false);
											}
										}}
									/>
								</label>
							) : (
								<>
									<span className="section-label">{app.archiveFilter === "only" ? "已归档" : "工作区"}</span>
									<div className="section-actions">
										<SessionFilter total={archivedTotal} />
										<button
											className="icon-btn subtle"
											type="button"
											title="搜索会话"
											aria-label="搜索会话"
											onClick={() => setSearchOpen(true)}
										>
											<SearchIcon />
										</button>
										<button
											className="icon-btn subtle"
											type="button"
											title="新建工作区"
											aria-label="新建工作区"
											onClick={() => {
												window.dispatchEvent(new Event("stella:create-workspace"));
												if (!state.desktop) state.set(true, true);
											}}
										>
											<FolderPlusIcon />
										</button>
									</div>
								</>
							)}
						</div>

						<div className="tree-body">
							<button
								type="button"
								className="workspace-row"
								title={cwd ? `工作目录：${cwd}（点击更换）` : "工作目录"}
								aria-haspopup="dialog"
								onClick={() => window.dispatchEvent(new Event("stella:open-workspace"))}
							>
								<span className="workspace-folder">
									<FolderIcon />
								</span>
								<span className="workspace-name">{cwdName.length > 0 ? cwdName : "工作区"}</span>
								<span className="workspace-row-chevron" aria-hidden="true">
									<ChevronRightIcon width={12} height={12} />
								</span>
							</button>

							{sessions.length === 0 && (
								<div className="empty-list">
									{needle.length > 0 ? (
										`没有找到与「${needle}」相关的会话`
									) : app.archiveFilter === "only" ? (
										<>
											<div>还没有已归档的会话。</div>
											<button
												type="button"
												className="empty-action"
												onClick={() => store.setArchiveFilter("hide")}
											>
												查看全部会话
											</button>
										</>
									) : currentBlank ? (
										<>
											<div>当前是新会话。</div>
											<div>发送第一条消息后，它才会出现在会话列表里。</div>
										</>
									) : archivedTotal > 0 ? (
										<>
											<div>当前没有未归档的会话。</div>
											<button
												type="button"
												className="empty-action"
												onClick={() => store.setArchiveFilter("only")}
											>
												{`查看已归档（${archivedTotal}）`}
											</button>
										</>
									) : (
										"还没有会话，点击上方「新会话」开始。"
									)}
								</div>
							)}
							<ul className="session-list">
								{sessions.map((conversation) => {
									const preset = presetOf(app, conversation.preset ?? app.preset);
									const name = preset?.name ?? "默认预设";
									const title = sessionTitle(conversation);
									const active = conversation.id === app.conversationId;
									const archived = conversation.archived === true;
									const status = archived
										? undefined
										: sessionState(conversation.id, running, unread, app.conversationId);
									const statusLabel =
										status === "working" ? "运行中" : status === "unread" ? "未读" : "";
									return (
										<li
											key={conversation.id}
											data-session-id={conversation.id}
											className={`session-item${active ? " active" : ""}${archived ? " archived" : ""}`}
										>
											<button
												type="button"
												className="session-main"
												aria-label={`${title} · ${name}${archived ? " · 已归档" : statusLabel ? ` · ${statusLabel}` : ""}`}
												title={`${title} · ${name} · ${relativeTime(timeOf(conversation))}${archived ? " · 已归档" : statusLabel ? ` · ${statusLabel}` : ""}`}
												onClick={() => {
													if (archived) {
														store.showToast("已归档会话不可打开，请先取消归档。");
														return;
													}
													if (!active) store.switchTo(conversation.id);
													if (!state.desktop) state.set(true, true);
												}}
											>
												<span className="si-status" data-state={status ?? "archived"} aria-hidden="true">
													{status === "working" ? (
														<SessionWorkingIcon />
													) : status === "unread" ? (
														<span className="si-status-dot" />
													) : null}
												</span>
												<span className="si-rail-char" aria-hidden="true">
													{initialOf(conversation.title)}
												</span>
												<span className="si-title">{title}</span>
												{archived ? (
													<span className="si-archived">已归档</span>
												) : (
													<span className="si-time">{relativeTime(timeOf(conversation))}</span>
												)}
											</button>
											<span className="session-actions">
												{archived ? (
													<button
														type="button"
														className="session-action"
														title="取消归档"
														aria-label={`取消归档：${title}`}
														onClick={() => {
															void store.unarchiveConversation(conversation.id).catch((error) => store.showError(error));
														}}
													>
														<UnarchiveIcon />
													</button>
												) : (
													<button
														type="button"
														className="session-action"
														title="归档会话"
														aria-label={`归档会话：${title}`}
														onClick={() => store.requestArchive(conversation)}
													>
														<ArchiveIcon />
													</button>
												)}
												<button
													type="button"
													className="session-action danger"
													title="删除会话"
													aria-label={`删除会话：${title}`}
													onClick={() => store.openDeleteConfirm(conversation)}
												>
													<TrashIcon />
												</button>
											</span>
										</li>
									);
								})}
							</ul>
						</div>
					</div>

					<div className="sidebar-foot">
						<div className="workspace">
							<span className="workspace-avatar" title={cwd}>
								{cwdName.length > 0 ? initialOf(cwdName) : <FolderIcon />}
							</span>
							<span className="workspace-meta">
								<strong>{cwdLabel}</strong>
								<small>
									<span className={`conn-dot${app.connected ? " on" : ""}`} />
									{connText}
								</small>
							</span>
							<span className="foot-actions">
								<button
									id="theme-toggle"
									className="icon-btn subtle"
									type="button"
									data-pref={themePref}
									title={`${themeTitle}，点击切换`}
									aria-label={`${themeTitle}，点击切换`}
									onClick={() => setThemePref(cycleTheme())}
								>
									{themePref === "light" ? <SunIcon /> : themePref === "dark" ? <MoonIcon /> : <SystemIcon />}
								</button>
								{app.authRequired && (
									<button id="logout" className="icon-btn subtle" type="button" title="退出登录" aria-label="退出登录" onClick={() => store.logout()}>
										<LogoutIcon />
									</button>
								)}
							</span>
						</div>
					</div>
				</div>
			</aside>
		</>
	);
});

// —— 欢迎页 ——

function Welcome({ blank, onNew }: { blank: boolean; onNew: () => void }): ReactNode {
	return (
		<div className="welcome">
			<div className="welcome-heading">
				<span className="welcome-mark" aria-hidden="true">
					<StarIcon width={13} height={13} />
				</span>
				<h1 className="welcome-title">今天，想做点什么？</h1>
			</div>
			{blank ? (
				<button type="button" className="btn btn-md btn-primary hero-new" onClick={onNew}>
					新会话
				</button>
			) : (
				<ComposerSeat hero />
			)}
		</div>
	);
}

// —— 中央列 ——

interface DetailsState {
	open: boolean;
	toggle(): void;
	close(): void;
}

function ConversationView({ sidebar, details }: { sidebar: SidebarState; details: DetailsState }): ReactNode {
	const app = useApp();
	const scrollerRef = useRef<HTMLDivElement>(null);
	const columnRef = useRef<HTMLDivElement>(null);
	const followingRef = useRef(true);
	const [view, setView] = useState<"chat" | "context">("chat");

	/**
	 * 首屏：会话列表还没拉到，也就还没决定要打开哪个会话。
	 * 这时什么都不画（与 auth 门禁的留白一致）——先把欢迎页或「新会话」标题闪出来，
	 * 紧接着又换成目标会话，比多等一帧难受得多。
	 */
	const booting = !app.booted && app.conversationId === undefined;
	const heroMode = !booting && (app.heroEmpty || app.blank);

	// 切换会话回到对话 Tab
	useEffect(() => {
		setView("chat");
	}, [app.conversationId, heroMode]);

	// scroll follow：意图（nearBottom 阈值）与内容增长分离
	useEffect(() => {
		if (view !== "chat") return;
		const scroller = scrollerRef.current;
		const column = columnRef.current;
		if (scroller === null || column === null) return;
		const onScroll = (): void => {
			followingRef.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
		};
		scroller.addEventListener("scroll", onScroll, { passive: true });
		const observer = new ResizeObserver(() => {
			if (followingRef.current) scroller.scrollTop = scroller.scrollHeight;
		});
		observer.observe(column);
		return () => {
			scroller.removeEventListener("scroll", onScroll);
			observer.disconnect();
		};
	}, [app.conversationId, heroMode, view]);

	// 自己发送 / 切换会话：立即贴底
	useEffect(() => {
		const offInstant = store.on("scroll-instant", () => {
			const scroller = scrollerRef.current;
			if (scroller !== null) {
				followingRef.current = true;
				scroller.scrollTop = scroller.scrollHeight;
			}
		});
		return () => {
			offInstant();
		};
	}, [app.conversationId]);

	// 运行结束的那一帧再补一次贴底（最后一个 chunk 与完成事件同帧到达的竞态）。
	const busyRef = useRef(app.busy);
	useEffect(() => {
		const wasBusy = busyRef.current;
		busyRef.current = app.busy;
		if (!wasBusy || app.busy) return;
		if (!followingRef.current) return;
		requestAnimationFrame(() => {
			const scroller = scrollerRef.current;
			if (scroller !== null && followingRef.current) scroller.scrollTop = scroller.scrollHeight;
		});
	}, [app.busy]);

	const current = app.conversations.find((conversation) => conversation.id === app.conversationId);
	const title = app.blank ? "新会话" : current?.title ?? "新会话";

	const newConversation = (): void => {
		void store.createConversation().catch((error) => store.showError(error));
	};

	return (
		<section id="center" className="center-col">
			<header id="chat-header" className={`topbar${heroMode ? " topbar-hero" : ""}`}>
				<div className="topbar-head">
					<button
						id="menu-toggle"
						className="icon-btn mobile-menu"
						type="button"
						aria-label={sidebar.collapsed ? "打开会话列表" : "关闭会话列表"}
						aria-expanded={!sidebar.collapsed}
						aria-controls="sidebar"
						onClick={() => sidebar.set(!sidebar.collapsed, true)}
					>
						<MenuIcon />
					</button>
					{!heroMode && !booting && (
						<div className="topbar-title">
							<h1 id="chat-title" className="session-title" title={title}>
								{title}
							</h1>
							<PresetMode variant="header" presetId={current?.preset ?? app.preset} />
						</div>
					)}
					<div className="topbar-actions">
						{app.conversationId !== undefined && (
							<button
								id="details-toggle"
								className="icon-btn"
								type="button"
								aria-label={details.open ? "关闭会话详情" : "打开会话详情"}
								aria-expanded={details.open}
								title="会话详情"
								onClick={details.toggle}
							>
								<PanelIcon />
							</button>
						)}
					</div>
				</div>
				{!heroMode && !booting && (
					<div className="header-tabs" role="tablist" aria-label="会话视图">
						<button
							type="button"
							role="tab"
							aria-selected={view === "chat"}
							className={`header-tab${view === "chat" ? " active" : ""}`}
							onClick={() => setView("chat")}
						>
							对话
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={view === "context"}
							className={`header-tab${view === "context" ? " active" : ""}`}
							onClick={() => setView("context")}
						>
							上下文
						</button>
					</div>
				)}
			</header>

			<div id="scroll-body" className="chat-scroll" ref={scrollerRef}>
				{booting ? null : heroMode ? (
					<div id="hero" className="hero">
						<Welcome blank={app.blank} onNew={newConversation} />
					</div>
				) : view === "context" ? (
					<main id="context" className="messages context-page" tabIndex={-1}>
						<ContextView />
					</main>
				) : (
					<>
						<main id="messages" className="messages" tabIndex={-1} aria-live="polite">
							<ChatFlow columnRef={columnRef} />
						</main>
						<ComposerSeat />
					</>
				)}
			</div>
		</section>
	);
}

// —— 根 ——

/**
 * 准入分支：未通过登录门禁时只渲染登录页。
 * 外壳拆成独立组件（`Shell`），所以这里的 hooks 不受分支影响：App 永远只调一次 `useApp`。
 */
export function App(): ReactNode {
	const app = useApp();
	if (app.auth === "checking") return <div className="auth-gate" aria-busy="true" />;
	if (app.auth !== "ready") return <LoginGate />;
	return <Shell />;
}

function Shell(): ReactNode {
	const app = useApp();
	const desktop = useMedia("(min-width: 900px)");
	const wide = useMedia("(min-width: 1280px)");
	const [collapsed, setCollapsed] = useState(initialCollapsed);
	const [animating, setAnimating] = useState(false);
	const [skillsOpen, setSkillsOpen] = useState(false);
	const [detailsOpen, setDetailsOpen] = useState(false);
	const animatingTimer = useRef<number | undefined>(undefined);

	const set = useCallback((next: boolean, animate: boolean) => {
		if (animate) {
			setAnimating(true);
			window.clearTimeout(animatingTimer.current);
			animatingTimer.current = window.setTimeout(() => setAnimating(false), 320);
		}
		setCollapsed(next);
	}, []);

	// state 提升后的 ref 镜像（toggle 闭包读最新值）
	const collapsedRef = useRef(collapsed);
	collapsedRef.current = collapsed;

	const toggle = useCallback((persist: boolean) => {
		const next = !collapsedRef.current;
		if (persist) storeSidebarCollapsed(next);
		set(next, true);
	}, [set]);

	// 视口跨越断点：进入抽屉宽度时强制关闭；回到桌面时恢复用户的收起偏好。
	useEffect(() => {
		if (!desktop) {
			setCollapsed(true);
			return;
		}
		setCollapsed(loadSidebarCollapsed() ?? window.innerWidth < 1024);
	}, [desktop]);

	// 新会话快捷键：Ctrl/Cmd + Alt + N（与侧栏键帽一致）
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if ((event.ctrlKey || event.metaKey) && event.altKey && event.key.toLowerCase() === "n") {
				event.preventDefault();
				void store.createConversation().catch((error) => store.showError(error));
				if (!desktop) set(true, true);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [desktop, set]);

	// dataset 同步给 CSS（grid 轨道 / rail 显隐 / 抽屉）
	useEffect(() => {
		const frame = document.getElementById("frame");
		if (frame === null) return;
		frame.dataset.sidebarCollapsed = String(collapsed);
		frame.toggleAttribute("data-sidebar-drawer", !desktop);
		frame.dataset.details = detailsOpen && app.conversationId !== undefined ? "open" : "closed";
		frame.toggleAttribute("data-details-drawer", !wide);
		frame.toggleAttribute("data-animating", animating);
	}, [collapsed, animating, desktop, detailsOpen, wide, app.conversationId]);

	// Esc 关闭抽屉 / 详情
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			if (document.querySelector(".modal-root") !== null) return;
			if (!desktop && !collapsed) set(true, true);
			else if (!wide && detailsOpen) setDetailsOpen(false);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [desktop, collapsed, wide, detailsOpen, set]);

	const sidebar: SidebarState = { collapsed, desktop, toggle, set };
	const details: DetailsState = {
		open: detailsOpen && app.conversationId !== undefined,
		toggle: () => setDetailsOpen(!detailsOpen),
		close: () => setDetailsOpen(false),
	};
	const scrimVisible = (!desktop && !collapsed) || (!wide && detailsOpen && app.conversationId !== undefined);

	return (
		<div
			id="frame"
			className="frame"
			data-sidebar-collapsed={String(collapsed)}
			data-sidebar-drawer={desktop ? undefined : ""}
			data-details={details.open ? "open" : "closed"}
			data-details-drawer={wide ? undefined : ""}
		>
			<div className="grain" aria-hidden="true" />
			<Sidebar state={sidebar} onOpenSkills={() => setSkillsOpen(true)} />
			<ConversationView sidebar={sidebar} details={details} />
			{details.open && <DetailsRail onClose={details.close} />}
			<button
				type="button"
				className="scrim"
				hidden={!scrimVisible}
				aria-label="关闭浮层"
				onClick={() => {
					if (!desktop) set(true, true);
					if (!wide) setDetailsOpen(false);
				}}
			/>
			{skillsOpen && (
				<SkillsPanel
					presets={app.presets}
					initialPreset={app.preset ?? store.lastPreset()}
					onClose={() => setSkillsOpen(false)}
				/>
			)}
			<ConfirmDialog />
			<Toast message={app.toast} />
		</div>
	);
}

function ConfirmDialog(): ReactNode {
	const app = useApp();
	const request = app.confirm;
	const cancelRef = useRef<HTMLButtonElement>(null);
	const restoreRef = useRef<HTMLElement | null>(null);

	useEffect(() => {
		if (request !== null) {
			restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			cancelRef.current?.focus();
			return;
		}
		const back = restoreRef.current;
		restoreRef.current = null;
		back?.focus();
	}, [request]);

	useEffect(() => {
		if (request === null) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.preventDefault();
				store.closeConfirm();
			}
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [request]);

	if (request === null) return null;
	const target = request.target;
	const archiving = request.action === "archive";
	const title = sessionTitle(target);
	return (
		<div id="confirm" className="modal-root">
			<div className="modal-mask" onClick={() => store.closeConfirm()} />
			<div id="confirm-card" className="modal-dialog confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
				<div className="modal-header">
					<h3 id="confirm-title" className="modal-title">
						{archiving ? "停止并归档" : "删除会话"}
					</h3>
				</div>
				<p id="confirm-text" className="modal-desc">
					{archiving
						? `「${title}」正在运行。归档会先停止运行（已生成的内容保留），之后可在会话筛选「显示已归档」中取消归档恢复。`
						: `删除会话「${title}」？删除是永久隐藏，不提供恢复入口；该会话的消息将不再显示。`}
				</p>
				<div className="modal-footer">
					<button ref={cancelRef} id="confirm-cancel" className="btn btn-md btn-ghost" type="button" onClick={() => store.closeConfirm()}>
						取消
					</button>
					<button
						id="confirm-action"
						className={`btn btn-md ${archiving ? "btn-primary" : "btn-danger"}`}
						type="button"
						onClick={() => {
							const id = target.id;
							store.closeConfirm();
							if (archiving) {
								void store.archiveConversation(id).catch((error) => store.showError(error));
							} else {
								void store.deleteConversation(id).catch((error) => store.showError(error));
							}
						}}
					>
						{archiving ? "停止并归档" : "删除"}
					</button>
				</div>
			</div>
		</div>
	);
}

function Toast({ message }: { message: string | null }): ReactNode {
	if (message === null) return null;
	return (
		<div id="banner" className="toast" role="status">
			{message}
		</div>
	);
}
