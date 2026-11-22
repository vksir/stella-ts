/**
 * 工作目录选择器：在**服务端**文件系统里逐级发现路径。
 *
 * 与 dsh 的 browse 后端同一思路，而不是它的原生目录对话框：Stella 将来会远程
 * 部署，浏览器所在机器与服务端不是同一台，原生对话框只会显示客户端本机路径。
 * 这里的每一层目录都由 `GET /api/fs/directories` 从服务端探测，面包屑、上一级、
 * 根与快捷位置都由服务端给出，客户端只负责导航与确认。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { createServerDirectory, fetchDirectoryListing, type DirectoryListing } from "../api";
import { store } from "../store/app-store";
import { isComposingEvent } from "./composer-keys";
import { ArrowUpIcon, ChevronRightIcon, CloseIcon, EditIcon, FolderIcon } from "./icons";
import { useApp } from "./hooks";
import { platformLabel, sameDirectory, uniquePlaces, visibleDirectories } from "./workspace-path";

/** switch：改当前会话的工作目录；create：用选中的目录新建一个工作区（新会话）。 */
export type WorkspaceBrowserMode = "switch" | "create";

/** 弹层开合由打开它的 chip / 侧栏行持有；选择成功或取消后调用 onClose。 */
export interface WorkspaceBrowserProps {
	readonly open: boolean;
	readonly mode?: WorkspaceBrowserMode;
	readonly onClose: () => void;
}

/** 失败文案：接口错误已经是中文，其他异常兜底 String。 */
function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function WorkspaceBrowser({ open, mode = "switch", onClose }: WorkspaceBrowserProps): ReactNode {
	const app = useApp();
	const createMode = mode === "create";
	const settings = app.workspace;
	const [listing, setListing] = useState<DirectoryListing | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const [showHidden, setShowHidden] = useState(false);
	const [creating, setCreating] = useState(false);
	const [newName, setNewName] = useState("");
	const [createBusy, setCreateBusy] = useState(false);
	const [createError, setCreateError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [resetting, setResetting] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const pathInputRef = useRef<HTMLInputElement>(null);
	const editButtonRef = useRef<HTMLButtonElement>(null);
	const newFolderButtonRef = useRef<HTMLButtonElement>(null);
	const crumbRef = useRef<HTMLSpanElement>(null);
	const requestSeq = useRef(0);
	const controller = useRef<AbortController | null>(null);
	const settingsRef = useRef(settings);
	const listingRef = useRef(listing);
	const skipFocusRestore = useRef(false);
	settingsRef.current = settings;
	listingRef.current = listing;
	const editingRef = useRef(editing);
	const savingRef = useRef(false);
	const resettingRef = useRef(false);
	const createBusyRef = useRef(false);
	editingRef.current = editing;
	savingRef.current = saving;
	resettingRef.current = resetting;
	createBusyRef.current = createBusy;

	/** 正在保存 / 恢复 / 建目录时不允许关闭，避免操作结果落到已消失的弹层。 */
	const busy = saving || resetting || createBusy;
	const close = useCallback((): void => {
		if (savingRef.current || resettingRef.current || createBusyRef.current) return;
		onClose();
	}, [onClose]);

	/** 探测一层目录；新请求会终止上一层的网络请求。 */
	const navigate = useCallback((path: string | undefined): void => {
		controller.current?.abort();
		const next = new AbortController();
		controller.current = next;
		const seq = ++requestSeq.current;
		setLoading(true);
		setError(null);
		setCreating(false);
		setCreateError(null);
		fetchDirectoryListing(path, next.signal).then(
			(result) => {
				if (seq !== requestSeq.current) return;
				const wasEditing = editingRef.current;
				setListing(result);
				setDraft(result.path);
				setEditing(false);
				setLoading(false);
				// 路径编辑表单已卸载：把焦点停回铅笔按钮，别让它掉到 body。
				if (wasEditing) requestAnimationFrame(() => editButtonRef.current?.focus());
			},
			(reason: unknown) => {
				if (seq !== requestSeq.current) return;
				if (next.signal.aborted) return;
				setLoading(false);
				setError(messageOf(reason));
			},
		);
	}, []);

	// 每次打开都从当前会话的工作目录开始；关闭时终止在途探测，旧结果不能回填新弹层。
	useEffect(() => {
		if (!open) {
			controller.current?.abort();
			controller.current = null;
			requestSeq.current += 1;
			setLoading(false);
			return;
		}
		setListing(null);
		setDraft("");
		setShowHidden(false);
		setEditing(false);
		setCreating(false);
		setNewName("");
		setCreateError(null);
		setError(null);
		setSaving(false);
		setResetting(false);
		setCreateBusy(false);
		// 只在开合边沿探测：settings 变化（保存 / 恢复成功）随后就会关闭弹层，
		// 不应把刚选好的结果再探测一遍。
		navigate(settingsRef.current?.cwd ?? settingsRef.current?.defaultWorkspace);
	}, [open, navigate]);

	// 组件卸载（切换会话等）时终止在途探测，旧结果不再回填。
	useEffect(() => () => {
		controller.current?.abort();
		requestSeq.current += 1;
	}, []);

	// 打开后把焦点移进弹层；关闭后还给打开它的控件（chip / 侧栏工作区行）。
	useEffect(() => {
		if (!open) return;
		const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const frame = requestAnimationFrame(() => rootRef.current?.focus());
		return () => {
			cancelAnimationFrame(frame);
			// 新建工作区成功后焦点应留在新会话的输入框，不能被还给加号按钮。
			if (previous !== null && !skipFocusRestore.current) {
				requestAnimationFrame(() => previous.focus());
			}
		};
	}, [open]);

	/** 退出路径编辑：同时撤回编辑期间发起的探测，避免取消后页面又跳到新目录。 */
	const cancelEdit = useCallback((): void => {
		controller.current?.abort();
		controller.current = null;
		requestSeq.current += 1;
		setLoading(false);
		setEditing(false);
		setDraft(listingRef.current?.path ?? settingsRef.current?.cwd ?? "");
		setError(null);
		requestAnimationFrame(() => editButtonRef.current?.focus());
	}, []);

	/** 收起「新建文件夹」表单，焦点回到触发按钮。 */
	const cancelCreate = useCallback((): void => {
		setCreating(false);
		setCreateError(null);
		requestAnimationFrame(() => newFolderButtonRef.current?.focus());
	}, []);

	// Esc：先收起内嵌的新建表单，再退出路径编辑，最后才关弹层。
	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			if (savingRef.current || resettingRef.current || createBusyRef.current) return;
			if (creating) {
				cancelCreate();
				return;
			}
			if (editing) {
				cancelEdit();
				return;
			}
			onClose();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open, creating, editing, cancelEdit, cancelCreate, onClose]);

	// 深层目录的面包屑可能超出宽度：跟随当前目录滚到尾部。
	const crumbPath = listing?.path;
	useEffect(() => {
		const trail = crumbRef.current;
		if (trail !== null) trail.scrollLeft = trail.scrollWidth;
	}, [crumbPath]);

	const startEdit = (): void => {
		setError(null);
		setEditing(true);
		setDraft(listing?.path ?? settings?.cwd ?? "");
		requestAnimationFrame(() => {
			pathInputRef.current?.focus();
			pathInputRef.current?.select();
		});
	};

	const submitPath = (): void => {
		const next = draft.trim();
		if (next.length === 0) return;
		navigate(next);
	};

	const startCreate = (): void => {
		setCreating(true);
		setNewName("");
		setCreateError(null);
	};

	const confirmCreate = async (): Promise<void> => {
		const parent = listing?.path;
		if (parent === undefined || newName.trim().length === 0 || createBusy) return;
		setCreateBusy(true);
		setCreateError(null);
		try {
			const created = await createServerDirectory(parent, newName);
			setCreating(false);
			setNewName("");
			setCreateBusy(false);
			navigate(created.path);
		} catch (reason) {
			setCreateBusy(false);
			setCreateError(messageOf(reason));
		}
	};

	const save = async (): Promise<void> => {
		if (listing === null || busy) return;
		const path = listing.path;
		setSaving(true);
		setError(null);
		if (createMode) {
			// 创建过程会切换会话并刷新设置；焦点要留给新会话的输入框，不能被弹层还原抢走。
			skipFocusRestore.current = true;
			try {
				await store.createConversation(undefined, path);
				setSaving(false);
				store.showToast(`已新建工作区：${path}`);
				onClose();
			} catch (reason) {
				skipFocusRestore.current = false;
				setSaving(false);
				setError(messageOf(reason));
			}
			return;
		}
		const result = await store.saveWorkspace(path);
		setSaving(false);
		if (result.ok) onClose();
		else setError(result.error ?? "保存失败");
	};

	const reset = async (): Promise<void> => {
		if (busy) return;
		setResetting(true);
		setError(null);
		const result = await store.resetWorkspace();
		setResetting(false);
		if (result.ok) onClose();
		else setError(result.error ?? "恢复默认工作区失败");
	};

	if (!open) return null;

	const visible = listing === null ? [] : visibleDirectories(listing.entries, showHidden);
	const platform = listing?.platform ?? "";
	// 当前工作目录探测失败时 listing 还是 null：至少保留默认工作区作为回升入口，
	// 否则用户只剩「输入路径」一条路。
	const places = listing === null
		? settings?.defaultWorkspace !== undefined && settings.defaultWorkspace.length > 0
			? [{ name: "默认工作区", path: settings.defaultWorkspace, hidden: false }]
			: []
		: uniquePlaces(
				[
					// 自定义目录排在默认工作区前；两者相同时只留更明确的「默认工作区」。
					...(settings?.cwd !== undefined && settings.cwd.length > 0
						&& !sameDirectory(settings.cwd, listing.workspace, platform)
						? [{ name: "当前工作目录", path: settings.cwd, hidden: false }]
						: []),
					{ name: "默认工作区", path: listing.workspace, hidden: false },
					{ name: "主目录", path: listing.home, hidden: false },
					...listing.roots,
				],
				platform,
			);
	const crumbs = listing?.crumbs ?? [];
	const displayPath = listing?.path ?? settings?.cwd ?? "";

	return createPortal(
		<div className="modal-root">
			<div className="modal-mask" onClick={close} />
			<div
				className="modal-dialog workspace-dialog"
				role="dialog"
				aria-modal="true"
				aria-labelledby="workspace-browser-title"
				tabIndex={-1}
				ref={rootRef}
			>
				<div className="modal-header wsb-header">
					<div>
						<div className="modal-eyebrow">{createMode ? "工作区" : "工作目录"}</div>
						<h3 id="workspace-browser-title" className="modal-title">
							{createMode ? "新建工作区" : "选择工作目录"}
						</h3>
					</div>
					<div className="wsb-header-side">
						<span className="wsb-server-badge" title="列出的路径来自 Stella 服务端所在机器">
							{listing === null ? "服务端目录" : platformLabel(listing.platform)}
						</span>
						<button className="icon-btn subtle" type="button" aria-label="关闭" title="关闭" onClick={close}>
							<CloseIcon width={16} height={16} />
						</button>
					</div>
				</div>

				<div className="wsb-pathbar">
					<button
						className="icon-btn subtle wsb-up"
						type="button"
						aria-label="上一级目录"
						title="上一级目录"
						disabled={listing?.parent === null || listing === null || busy || editing}
						onClick={() => {
							if (listing !== null && listing.parent !== null) navigate(listing.parent);
						}}
					>
						<ArrowUpIcon />
					</button>
					{editing ? (
						<div className="wsb-path-edit">
							<input
								ref={pathInputRef}
								className="wsb-path-input"
								type="text"
								spellCheck={false}
								autoComplete="off"
								aria-label="服务端绝对路径"
								placeholder={platform === "win32" ? "例如 D:\\projects\\demo" : "例如 /home/me/projects"}
								value={draft}
								onChange={(event) => {
									setDraft(event.target.value);
									setError(null);
								}}
								onKeyDown={(event) => {
									if (event.key === "Enter") {
										if (isComposingEvent(event)) return;
										event.preventDefault();
										submitPath();
									}
								}}
							/>
							<button
								className="btn btn-sm btn-primary"
								type="button"
								disabled={draft.trim().length === 0 || loading}
								onClick={submitPath}
							>
								前往
							</button>
							<button className="btn btn-sm btn-ghost" type="button" onClick={cancelEdit}>
								取消
							</button>
						</div>
					) : (
						<>
							<span className="wsb-crumbs" role="navigation" aria-label="路径" ref={crumbRef}>
								{crumbs.map((crumb, index) => (
									<span key={crumb.path} className="wsb-crumb-seat">
										{index > 0 && <ChevronRightIcon width={10} height={10} />}
										<button
											type="button"
											className={`wsb-crumb${index === crumbs.length - 1 ? " is-current" : ""}`}
											title={crumb.path}
											disabled={busy}
											onClick={() => navigate(crumb.path)}
										>
											{crumb.name}
										</button>
									</span>
								))}
							</span>
							<button
								ref={editButtonRef}
								className="icon-btn subtle wsb-edit"
								type="button"
								aria-label="输入路径"
								title="输入或粘贴服务端路径"
								disabled={busy}
								onClick={startEdit}
							>
								<EditIcon />
							</button>
						</>
					)}
				</div>

				{error !== null && (
					<div className="wsb-error" role="alert">
						{error}
					</div>
				)}

				<div className="wsb-body">
					<aside className="wsb-places" aria-label="快捷位置">
						<div className="wsb-places-title">快捷位置</div>
						{places.map((place) => (
							<button
								key={place.path}
								type="button"
								className={`wsb-place${sameDirectory(place.path, listing?.path, platform) ? " is-active" : ""}`}
								title={place.path}
								disabled={busy}
								onClick={() => navigate(place.path)}
							>
								<span className="wsb-place-icon">
									<FolderIcon />
								</span>
								<span className="wsb-place-name">{place.name}</span>
							</button>
						))}
					</aside>

					<div className="wsb-main">
						<div className="wsb-list-head">
							<span className="wsb-list-title">子目录</span>
							{loading && (
								<span className="wsb-list-note" role="status">
									读取中…
								</span>
							)}
							{listing?.truncated === true && (
								<span className="wsb-list-note" title="目录项超过单次上限，按名字排序的尾部没有显示">
									仅显示前 1000 项
								</span>
							)}
							<button
								ref={newFolderButtonRef}
								className="wsb-tool"
								type="button"
								disabled={listing === null || loading || busy || editing}
								onClick={startCreate}
							>
								新建文件夹
							</button>
							<button
								className={`wsb-tool${showHidden ? " is-on" : ""}`}
								type="button"
								aria-pressed={showHidden}
								title="点开头的隐藏目录"
								onClick={() => setShowHidden((current) => !current)}
							>
								显示隐藏目录
							</button>
						</div>

						{creating && (
							<div className="wsb-new">
								<input
									className="wsb-new-input"
									type="text"
									spellCheck={false}
									autoComplete="off"
									autoFocus
									aria-label="新文件夹名"
									placeholder="新文件夹名"
									value={newName}
									onChange={(event) => setNewName(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Enter") {
											if (isComposingEvent(event)) return;
											event.preventDefault();
											void confirmCreate();
										}
									}}
								/>
								<button
									className="btn btn-sm btn-ghost"
									type="button"
									disabled={createBusy}
									onClick={cancelCreate}
								>
									取消
								</button>
								<button
									className="btn btn-sm btn-primary"
									type="button"
									disabled={createBusy || newName.trim().length === 0}
									onClick={() => void confirmCreate()}
								>
									{createBusy ? "创建中…" : "创建"}
								</button>
							</div>
						)}
						{createError !== null && (
							<div className="wsb-create-error" role="alert">
								{createError}
							</div>
						)}

						<ul className="wsb-list" aria-label="子目录" aria-busy={loading}>
							{listing === null && (loading || error === null) && (
								<li className="wsb-empty">正在读取服务端目录…</li>
							)}
							{listing === null && !loading && error !== null && (
								<li className="wsb-empty">
									这个目录读不到。可从左侧选默认工作区，或点右上角铅笔输入另一个服务端路径。
								</li>
							)}
							{listing !== null && visible.length === 0 && (
								<li className="wsb-empty">
									{loading ? "正在读取服务端目录…" : "这个目录下没有子目录。"}
								</li>
							)}
							{visible.map((entry) => (
								<li key={entry.path}>
									<button
										type="button"
										className="wsb-row"
										title={entry.path}
										disabled={busy}
										onClick={() => navigate(entry.path)}
									>
										<span className="wsb-row-icon">
											<FolderIcon />
										</span>
										<span className="wsb-row-name">{entry.name}</span>
										<span className="wsb-row-chevron">
											<ChevronRightIcon width={12} height={12} />
										</span>
									</button>
								</li>
							))}
						</ul>
					</div>
				</div>

				<div className="wsb-selection">
					<span className="wsb-selection-label">将使用</span>
					<span className="wsb-selection-body">
						<code className="wsb-selection-path" title={displayPath}>
							{listing?.path ?? (loading ? "正在读取…" : "—")}
						</code>
						<span className="wsb-selection-hint">
							{createMode
								? "新会话会以该目录为工作目录并立即打开；工具调用在服务端这台机器上执行。"
								: `${settings?.custom === true ? "当前为自定义工作目录" : "当前为默认工作区"}· 工具调用将在服务端这台机器的该目录中读写文件、执行命令，保存后立即生效。`}
						</span>
					</span>
				</div>

				<div className="modal-footer wsb-footer">
					{!createMode && settings?.custom === true && (
						<button className="btn btn-md btn-ghost" type="button" disabled={busy} onClick={() => void reset()}>
							{resetting ? "恢复中…" : "恢复默认"}
						</button>
					)}
					<span className="wsb-footer-gap" />
					<button className="btn btn-md btn-ghost" type="button" disabled={busy} onClick={close}>
						取消
					</button>
					<button
						className="btn btn-md btn-primary"
						type="button"
						disabled={listing === null || loading || busy || editing}
						onClick={() => void save()}
					>
						{saving ? (createMode ? "创建中…" : "保存中…") : createMode ? "新建并打开" : "选用此目录"}
					</button>
				</div>
			</div>
		</div>,
		document.body,
	);
}
