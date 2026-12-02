/**
 * Composer 席位（布局参考 dsh）：
 * - 大圆角输入卡：自动长高 textarea + 底部工具行。
 * - 左：加号（指令菜单）+ 工作区范围 / 工作目录；右：模型 + 思考强度选择 + 停止 / 发送。
 *   模型位显示 `provider/modelId · 思考强度`；点开是两级菜单（根页：模型 / 思考强度）。
 * - 空白页在工作区行显示「工作区 + 标准模式」，与 dsh 同构；会话页模式在标题旁。
 * - 队列条：运行中排队项（插话/编辑/删除）+ busyEnter 切换。
 * - 用量固定在输入卡下方，和 dsh 的统计行一致；点开分解面板（详情栏也显示上下文）。
 * - 页脚左侧的实时速率只在生成时出现：首字耗时 + 最近窗口的输出速率（不累计平均，落定后保留最近一次）。
 * - 指令菜单：整条输入还是 `/片段` 时在卡片上方弹出可选项（↑↓/Enter/Tab/Esc）。
 * - 触屏设备（`pointer: coarse`）上 Enter 只换行，发送只走按钮；桌面仍是 Enter 发送。
 */

import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
} from "react";
import { store } from "../store/app-store";
import { type CommandSpec, availableCommands, matchCommands, skillCommands, slashQuery, usageOf } from "../store/commands";
import { fetchConversationSkills, modelKey, THINKING_LEVELS, type ConversationSkill, type ModelInfo } from "../api";
import { enterIntent, isComposingEvent } from "./composer-keys";
import {
	ActivityIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	FolderIcon,
	PlusIcon,
	SendIcon,
	ShieldIcon,
	SpeedIcon,
	StarFilledIcon,
	StarOutlineIcon,
	StopIcon,
	TokenIcon,
} from "./icons";
import { useApp, useSoftKeyboard } from "./hooks";
import { modeLabel, presetOf } from "./preset";
import { displayBaseName } from "./format";
import { formatFirstToken, formatRate, type LiveRate } from "../store/live-rate";
import { THINKING_LEVEL_HINT, thinkingLevelLabel } from "../store/thinking";
import { WorkspaceBrowser, type WorkspaceBrowserMode } from "./WorkspaceBrowser";

const INPUT_MAX_HEIGHT = 260;
/** 菜单最多列出的指令条数（再多也没人往下翻）。 */
const MENU_LIMIT = 8;
/** 模型下拉距屏幕左右边缘的最小留白（只用在触屏窄屏上）。 */
const MODEL_MENU_MARGIN = 8;
/** 实时速率的本地推进间隔：partial 之间也按当前时间重算，模型停顿时数字会回落。 */
const LIVE_RATE_TICK_MS = 500;

// —— Composer 席位 ——

export function ComposerSeat({ hero = false }: { hero?: boolean }): ReactNode {
	return (
		<div className={hero ? "composer-seat hero-seat" : "composer-seat"}>
			<QueueDock />
			{hero && (
				<div className="hero-workspace-row">
					<WorkspaceChip />
					<PresetMode />
				</div>
			)}
			<Composer hero={hero} />
			<UsageMeter />
		</div>
	);
}

function Composer({ hero = false }: { hero?: boolean }): ReactNode {
	const app = useApp();
	const [value, setValue] = useState("");
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const disabled = app.conversationId === undefined;
	// 触屏软键盘上 Enter 只换行，发送只走按钮（桌面不变）。
	const softKeyboard = useSoftKeyboard();

	// —— 指令菜单 ——
	const [active, setActive] = useState(0);
	const [dismissed, setDismissed] = useState(false);
	const [pinned, setPinned] = useState(false);
	// 本会话可用的技能：与 `/skill` 提交时服务端快照校验的是同一份数据（含仅手动技能）。
	const [skills, setSkills] = useState<readonly ConversationSkill[]>([]);
	const query = disabled ? undefined : slashQuery(value);
	const allCommands = [...availableCommands({ busy: app.busy }), ...skillCommands(skills)];
	const options =
		query !== undefined
			? matchCommands(query, allCommands).slice(0, MENU_LIMIT)
			: pinned
				? allCommands.slice(0, MENU_LIMIT)
				: [];
	const menuOpen = (query !== undefined || pinned) && !dismissed && options.length > 0;
	const activeIndex = Math.min(active, Math.max(0, options.length - 1));
	/** 当前选中项的稳定名字：动画只在换项/开关菜单时重起，不随每次按键重启。 */
	const activeName = options[activeIndex]?.name;
	const itemRefs = useRef(new Map<string, HTMLDivElement>());

	// 会话切换时重拉一次技能清单；拉不到就当没有技能（菜单仍列通用指令）。
	useEffect(() => {
		const id = app.conversationId;
		if (id === undefined) {
			setSkills([]);
			return;
		}
		let live = true;
		void fetchConversationSkills(id)
			.then((response) => {
				if (live) setSkills(response.skills);
			})
			.catch(() => {
				if (live) setSkills([]);
			});
		return () => {
			live = false;
		};
	}, [app.conversationId]);

	// 片段一变就复位：Esc 只关当前这次片段，继续敲（或删改）菜单会重新出现。
	useEffect(() => {
		setActive(0);
		setDismissed(false);
	}, [query]);

	useEffect(() => {
		if (!menuOpen) return;
		if (activeName !== undefined) itemRefs.current.get(activeName)?.scrollIntoView({ block: "nearest" });
	}, [menuOpen, activeName]);

	// 选中项滚动露出全文：列宽装不下时把 .cmd-text 左右平移（往返）。
	// 距离按实际溢出量算，所以中英文、mono/正文都适用；每次换选中项重新量。
	useEffect(() => {
		if (!menuOpen) return;
		// 尊重系统的减少动态效果设置：不动画，直接显示开头部分。
		if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true) return;
		const item = itemRefs.current.get(activeName ?? "");
		if (item === undefined) return;
		const animations: Animation[] = [];
		for (const box of item.querySelectorAll<HTMLElement>(".cmd-name, .cmd-desc")) {
			const text = box.querySelector<HTMLElement>(".cmd-text");
			if (text === null) continue;
			const overflow = text.scrollWidth - box.clientWidth;
			if (overflow <= 1) continue;
			animations.push(
				text.animate([{ transform: "translateX(0)" }, { transform: `translateX(-${overflow}px)` }], {
					// 长文滞一点：大约每 35px 一帧步进，最快也不短于 0.9s 跑完一遍。
					duration: Math.max(900, overflow * 35),
					iterations: Infinity,
					direction: "alternate",
					easing: "linear",
					endDelay: 700,
				}),
			);
		}
		return () => {
			for (const animation of animations) animation.cancel();
		};
	}, [menuOpen, activeName]);

	const autosize = (): void => {
		const el = textareaRef.current;
		if (el === null) return;
		el.style.height = "auto";
		el.style.height = `${Math.min(el.scrollHeight, INPUT_MAX_HEIGHT)}px`;
	};

	useEffect(() => {
		const focusIfPending = (): void => {
			if (store.consumeInputFocus()) textareaRef.current?.focus();
		};
		focusIfPending();
		const off = store.on("focus-input", () => {
			requestAnimationFrame(() => {
				if (store.consumeInputFocus()) textareaRef.current?.focus();
			});
		});
		return () => {
			off();
		};
	}, []);

	const send = (gesture: "primary" | "alternate"): void => {
		const content = value.trim();
		if (content.length === 0 || disabled) return;
		setValue("");
		requestAnimationFrame(autosize);
		store.send(content, gesture);
		textareaRef.current?.focus();
	};

	const busy = app.busy;
	const sendLabel = !busy ? "发送" : app.busyEnter === "steer" ? "插话发送" : "排队发送";

	const openCommandMenu = (): void => {
		setPinned(true);
		setDismissed(false);
		setActive(0);
		textareaRef.current?.focus();
	};

	const accept = (spec: CommandSpec): void => {
		// 逐技能项直接补成 `/skill:<名字> `；通用项 `/skill ` 也进参数区（菜单自然收起）。
		const next = `/${spec.name} `;
		setPinned(false);
		setValue(next);
		requestAnimationFrame(() => {
			autosize();
			const el = textareaRef.current;
			el?.focus();
			el?.setSelectionRange(next.length, next.length);
		});
	};

	const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
		if (isComposingEvent(e)) return;
		if (menuOpen) {
			const count = options.length;
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setActive((activeIndex + 1) % count);
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				setActive((activeIndex - 1 + count) % count);
				return;
			}
			if ((e.key === "Enter" && !e.shiftKey && !softKeyboard) || e.key === "Tab") {
				e.preventDefault();
				accept(options[activeIndex]!);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setDismissed(true);
				setPinned(false);
				return;
			}
		}
		if (e.key === "Enter") {
			const intent = enterIntent(e, softKeyboard);
			// 换行交回浏览器：手机输入法的回车就是换行键。
			if (intent === "newline") return;
			e.preventDefault();
			send(intent);
		}
	};

	return (
		<footer id="composer" className="composer-shell">
			{menuOpen && (
				<div id="cmd-menu" className="cmd-pop" role="listbox" aria-label="可选指令">
					<div className="cmd-head">指令</div>
					<div className="cmd-list">
						{options.map((spec, index) => (
							<div
								key={spec.name}
								ref={(el) => {
									if (el === null) itemRefs.current.delete(spec.name);
									else itemRefs.current.set(spec.name, el);
								}}
								id={`cmd-option-${spec.name}`}
								className={`cmd-item${index === activeIndex ? " is-active" : ""}`}
								role="option"
								aria-selected={index === activeIndex}
								onMouseDown={(e) => e.preventDefault()}
								onMouseEnter={() => setActive(index)}
								onClick={() => accept(spec)}
							>
								<span className="cmd-name">
									<span className="cmd-text">{usageOf(spec)}</span>
								</span>
								<span className="cmd-desc">
									<span className="cmd-text">{spec.description}</span>
								</span>
							</div>
						))}
					</div>
					<div className="cmd-foot">{softKeyboard ? "点选补全 · 点空白关闭" : "↑↓ 选择 · Enter 补全 · Esc 关闭"}</div>
				</div>
			)}
			<div className="composer">
				<textarea
					id="input"
					ref={textareaRef}
					className="composer-input"
					rows={1}
					aria-label="消息输入框"
					aria-expanded={menuOpen}
					aria-controls={menuOpen ? "cmd-menu" : undefined}
					aria-activedescendant={menuOpen ? `cmd-option-${options[activeIndex]?.name ?? ""}` : undefined}
					disabled={disabled}
					placeholder={
						disabled
							? "先新建一个会话…"
							: busy
								? "正在运行，可以先写下一条想法…"
								: hero
									? "描述你想完成的事，/ 调用指令"
									: "发消息或创建任务，/ 调用指令"
					}
					title={
						softKeyboard
							? "Enter 换行 · 点右侧按钮发送"
							: busy
								? "Enter 排队发送 · Ctrl/Cmd+Enter 改用另一种投递方式"
								: "Enter 发送 · Shift+Enter 换行"
					}
					enterKeyHint={softKeyboard ? "enter" : "send"}
					value={value}
					onChange={(e) => {
						setValue(e.target.value);
						setDismissed(false);
						if (e.target.value.trim().length > 0) setPinned(false);
						autosize();
					}}
					onBlur={() => {
						setDismissed(true);
						setPinned(false);
					}}
					onKeyDown={onKeyDown}
				/>
				<div className="composer-bar">
					<div className="composer-left">
						<button
							type="button"
							className="composer-add"
							title="调用指令"
							aria-label="调用指令"
							onClick={openCommandMenu}
						>
							<PlusIcon />
						</button>
						{hero ? <WorkspaceScope /> : <WorkspaceChip />}
					</div>
					<div className="composer-right">
						<ModelArea />
						<button
							id="stop"
							className="send-btn stop"
							type="button"
							hidden={!busy}
							aria-label="停止生成"
							title="停止生成"
							onClick={() => void store.stopRun()}
						>
							<StopIcon />
						</button>
						<button
							id="send"
							className="send-btn"
							type="button"
							disabled={disabled || value.trim().length === 0}
							aria-label={sendLabel}
							title={busy ? `${sendLabel}（Ctrl/Cmd+Enter 用另一种）` : sendLabel}
							onClick={() => send("primary")}
						>
							<SendIcon />
						</button>
					</div>
				</div>
			</div>
		</footer>
	);
}

// —— 工作目录 chip + 弹层 ——

function WorkspaceChip(): ReactNode {
	const app = useApp();
	const [open, setOpen] = useState(false);
	const [mode, setMode] = useState<WorkspaceBrowserMode>("switch");
	const none = app.conversationId === undefined;
	const settings = app.workspace;
	// 设置还在路上（刚切换会话）：文字继续沿用上一份（不闪），但这次点击先不响应——
	// 「换目录」的起点必须是当前会话自己的目录。不真的 disabled：那会染灰（opacity .55），
	// 切换会话的那一瞬间就能看出来。
	const locked = none || app.settingsPending || settings === undefined;
	const closeBrowser = useCallback(() => setOpen(false), []);

	// chip / 侧栏工作区行打开「换工作目录」，侧栏的加号打开「新建工作区」。
	useEffect(() => {
		const openWorkspace = (): void => {
			setMode("switch");
			setOpen(true);
		};
		const createWorkspace = (): void => {
			setMode("create");
			setOpen(true);
		};
		window.addEventListener("stella:open-workspace", openWorkspace);
		window.addEventListener("stella:create-workspace", createWorkspace);
		return () => {
			window.removeEventListener("stella:open-workspace", openWorkspace);
			window.removeEventListener("stella:create-workspace", createWorkspace);
		};
	}, []);

	// 切换会话或设置还没加载好时关闭「换目录」选择器：不能拿上一个会话的目录做选择。
	// 「新建工作区」不依赖当前会话设置，创建过程中也不该被设置刷新关掉。
	useEffect(() => {
		if (mode === "switch" && locked) setOpen(false);
	}, [mode, locked]);

	return (
		<div className="ws-anchor">
			<button
				id="workspace-chip"
				className="chip ws-chip"
				type="button"
				aria-expanded={open}
				aria-haspopup="dialog"
				disabled={none || settings === undefined}
				aria-disabled={app.settingsPending || undefined}
				title={settings?.cwd ?? "工作目录"}
				onClick={() => {
					if (locked) return;
					setMode("switch");
					setOpen(true);
				}}
			>
				<span className="ws-folder">
					<FolderIcon />
				</span>
				<span className="ws-label">{displayBaseName(settings?.cwd ?? "") || settings?.cwd || "工作目录"}</span>
				<ChevronDownIcon width={10} height={10} />
			</button>
			{open && <WorkspaceBrowser open={open} mode={mode} onClose={closeBrowser} />}
		</div>
	);
}

// —— 工作区范围（只读提示，与 dsh 的「工作区内修改」同位） ——

function WorkspaceScope(): ReactNode {
	return (
		<button
			type="button"
			className="composer-scope"
			title="工具在当前工作目录内执行；毁灭性命令会被拦截。点击查看工作目录。"
			aria-haspopup="dialog"
			onClick={() => window.dispatchEvent(new Event("stella:open-workspace"))}
		>
			<ShieldIcon width={13} height={13} />
			<span>工作区内</span>
			<ChevronDownIcon width={10} height={10} />
		</button>
	);
}

// —— 预设模式（只读；预设创建时锁定，不在会话内切换） ——

export function PresetMode({
	variant = "hero",
	presetId,
}: {
	variant?: "hero" | "header";
	presetId?: string | null;
}): ReactNode {
	const app = useApp();
	const detailsRef = useRef<HTMLDetailsElement>(null);

	useEffect(() => {
		const closeIfOutside = (event: PointerEvent): void => {
			const el = detailsRef.current;
			if (el?.open === true && event.target instanceof Node && !el.contains(event.target)) el.open = false;
		};
		const closeOnEscape = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			const el = detailsRef.current;
			if (el?.open === true) el.open = false;
		};
		document.addEventListener("pointerdown", closeIfOutside);
		document.addEventListener("keydown", closeOnEscape);
		return () => {
			document.removeEventListener("pointerdown", closeIfOutside);
			document.removeEventListener("keydown", closeOnEscape);
		};
	}, []);

	const id = presetId ?? app.preset;
	if (id === null) return null;
	const preset = presetOf(app, id);
	const name = preset?.name ?? "标准";
	// 会话标题旁只是说明「这一轮按哪个预设跑」：预设创建时锁定，点不开也换不了，
	// 所以不给 chevron、不做弹层——带箭头只会读成一个能点的切换按钮。
	if (variant === "header") {
		return (
			<span
				className="mode-chip header-mode"
				title={`${name}：预设在创建会话时锁定；要换预设，请为新会话选择后再新建。`}
			>
				<ShieldIcon width={13} height={13} />
				<span>{modeLabel(name)}</span>
			</span>
		);
	}
	return (
		<details className="mode-disclosure" ref={detailsRef}>
			<summary
				id={variant === "hero" ? "preset-chip" : undefined}
				className={`mode-chip${variant === "hero" ? " hero-mode" : ""}`}
			>
				<ShieldIcon width={13} height={13} />
				<span>{modeLabel(name)}</span>
				<ChevronDownIcon width={10} height={10} />
			</summary>
			<div className="mode-pop">
				<div className="mode-pop-title">预设</div>
				<div className="mode-pop-name">{name}</div>
				{preset?.description !== undefined && <p className="mode-pop-desc">{preset.description}</p>}
				<p className="mode-pop-note">预设在创建会话时锁定；要换预设，请在侧栏为新会话选择后再新建。</p>
			</div>
		</details>
	);
}

// —— 模型区：触发按钮 + 自绘下拉（根页两行：模型 / 思考强度，各自下钻） ——

type ModelPane = "root" | "model" | "thinking";

function ModelArea(): ReactNode {
	const app = useApp();
	const catalog = app.modelCatalog;
	const none = app.conversationId === undefined;
	const current = app.workspace?.model ?? null;
	const currentKey = current === null ? "" : modelKey(current);
	const thinkingLevel = app.workspace?.thinkingLevel;
	const [open, setOpen] = useState(false);
	const [pane, setPane] = useState<ModelPane>("root");
	const wrapRef = useRef<HTMLSpanElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);

	const close = (restoreFocus: boolean): void => {
		setOpen(false);
		setPane("root");
		if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
	};

	// 点到模型区之外就收起
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent): void => {
			if (event.target instanceof Node && wrapRef.current?.contains(event.target) === true) return;
			setOpen(false);
			setPane("root");
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open]);

	// 打开或切换面板时把焦点放到当前项（根页第一行 / 当前项；找不到就第一项）
	useEffect(() => {
		if (!open) return;
		const menu = menuRef.current;
		if (menu === null) return;
		const target =
			pane === "root"
				? menu.querySelector<HTMLElement>(".model-cell")
				: (menu.querySelector<HTMLElement>(".model-item.is-current .model-item-name") ??
					menu.querySelector<HTMLElement>(".model-item-name"));
		target?.focus();
	}, [open, pane]);

	// 下拉靠模型区右边沿定位，而模型区在手机上并不贴屏：300px 的菜单会从左边溢出屏幕。
	// 打开后量一次，超出就整体右移（桌面放得下，transform 保持空）。用 layout effect：
	// 要在第一次绘制前挪好，否则会先闪一下被切掉半边的菜单。
	useLayoutEffect(() => {
		if (!open) return;
		const menu = menuRef.current;
		if (menu === null) return;
		const clamp = (): void => {
			menu.style.transform = "";
			const left = menu.getBoundingClientRect().left;
			if (left < MODEL_MENU_MARGIN) {
				menu.style.transform = `translateX(${MODEL_MENU_MARGIN - left}px)`;
			}
		};
		clamp();
		window.addEventListener("resize", clamp);
		return () => {
			window.removeEventListener("resize", clamp);
			menu.style.transform = "";
		};
	}, [open]);

	const currentInfo = catalog?.models.find((model) => modelKey(model) === currentKey);
	// 主界面一律显示 provider/modelId（provider 多时靠它区分），不再用模型友好名。
	const modelLabel =
		current === null ? (none ? "—" : "加载中…") : `${current.provider}/${current.modelId}`;
	const levelLabel = thinkingLevel === undefined ? undefined : thinkingLevelLabel(thinkingLevel);
	const triggerLabel = levelLabel === undefined ? modelLabel : `${modelLabel} · ${levelLabel}`;
	const triggerTitle =
		current === null
			? triggerLabel
			: `${currentInfo?.name ?? current.modelId}（${currentInfo?.providerName ?? current.provider}）` +
				(levelLabel === undefined ? "" : ` · 思考强度 ${levelLabel}`);

	// 上下键在菜单内的按钮之间移动（与原生下拉的键盘手感对齐）。
	const moveFocus = (step: number): void => {
		const menu = menuRef.current;
		if (menu === null) return;
		const buttons = [...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
		if (buttons.length === 0) return;
		const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
		const next = buttons[(from + step + buttons.length) % buttons.length];
		next?.focus();
	};

	const trigger = (
		<button
			id="model-select"
			ref={triggerRef}
			className="model-select"
			type="button"
			aria-label={`当前会话使用的模型与思考强度：${triggerLabel}`}
			aria-haspopup="menu"
			aria-expanded={open}
			disabled={none || catalog === undefined}
			title={triggerTitle}
			onClick={() => {
				if (open) close(true);
				else {
					setPane("root");
					setOpen(true);
				}
			}}
			onKeyDown={(event) => {
				if (event.key === "ArrowDown") {
					event.preventDefault();
					setPane("root");
					setOpen(true);
				}
			}}
		>
			<span className="model-label">
				<span className="model-id">{modelLabel}</span>
				{levelLabel !== undefined && (
					<>
						<span className="model-sep" aria-hidden="true">
							·
						</span>
						<span className="model-effort">{levelLabel}</span>
					</>
				)}
			</span>
		</button>
	);

	if (catalog === undefined) {
		return (
			<span className="model-wrap" ref={wrapRef}>
				{trigger}
				<span className="model-caret">
					<ChevronDownIcon width={10} height={10} />
				</span>
			</span>
		);
	}

	const byKey = new Map(catalog.models.map((model) => [modelKey(model), model]));
	const currentMissing = current !== null && !byKey.has(currentKey);
	const favoriteKeys = app.favorites.filter((key) => byKey.has(key));
	const groups: { provider: string; label: string; models: ModelInfo[] }[] = [];
	for (const model of catalog.models) {
		if (favoriteKeys.includes(modelKey(model))) continue;
		const last = groups[groups.length - 1];
		if (last === undefined || last.provider !== model.provider) {
			groups.push({ provider: model.provider, label: model.providerName, models: [model] });
		} else {
			last.models.push(model);
		}
	}

	const renderRow = (model: ModelInfo): ReactNode => {
		const key = modelKey(model);
		const selected = key === currentKey;
		const favorite = app.favorites.includes(key);
		return (
			<div className={`model-item${selected ? " is-current" : ""}`} key={key} role="none">
				<button
					type="button"
					role="menuitem"
					className="model-item-name"
					aria-current={selected ? "true" : undefined}
					title={`${key} · ${model.name}`}
					onClick={() => {
						void store.switchModel(key);
						close(true);
					}}
				>
					<span className="model-item-text">{model.name}</span>
				</button>
				<button
					type="button"
					role="menuitem"
					className={`model-fav${favorite ? " is-on" : ""}`}
					title={favorite ? `取消收藏 ${model.name}` : `收藏 ${model.name}`}
					aria-label={favorite ? `取消收藏 ${model.name}` : `收藏 ${model.name}`}
					aria-pressed={favorite}
					onClick={() => store.toggleFavoriteOf(key)}
				>
					{favorite ? <StarFilledIcon width={12} height={12} /> : <StarOutlineIcon width={12} height={12} />}
				</button>
			</div>
		);
	};

	const paneTitle = pane === "model" ? "模型" : "思考强度";

	return (
		<span className="model-wrap" ref={wrapRef}>
			{trigger}
			<span className="model-caret">
				<ChevronDownIcon width={10} height={10} />
			</span>
			{open && (
				<div
					id="model-menu"
					ref={menuRef}
					className="model-menu"
					role="menu"
					aria-label={pane === "root" ? "模型与思考强度" : paneTitle}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown" || event.key === "ArrowUp") {
							event.preventDefault();
							moveFocus(event.key === "ArrowDown" ? 1 : -1);
						} else if (event.key === "Escape") {
							event.preventDefault();
							// Esc 先退出下钻面板，再关闭菜单（与 dsh 的两级菜单一致）。
							if (pane === "root") close(true);
							else setPane("root");
						}
					}}
				>
					{pane !== "root" && (
						<div className="model-pane-head">
							<button
								type="button"
								className="model-back"
								aria-label="返回"
								title="返回"
								onClick={() => setPane("root")}
							>
								<ChevronRightIcon width={12} height={12} />
							</button>
							<span className="model-pane-title">{paneTitle}</span>
						</div>
					)}
					{pane === "root" && (
						<>
							<button
								type="button"
								role="menuitem"
								className="model-cell"
								title={modelLabel}
								onClick={() => setPane("model")}
							>
								<span className="model-cell-label">模型</span>
								<span className="model-cell-value">{modelLabel}</span>
								<ChevronRightIcon width={12} height={12} />
							</button>
							<button
								type="button"
								role="menuitem"
								className="model-cell"
								title={levelLabel === undefined ? "思考强度" : `思考强度：${levelLabel}`}
								onClick={() => setPane("thinking")}
							>
								<span className="model-cell-label">思考强度</span>
								<span className="model-cell-value">{levelLabel ?? "—"}</span>
								<ChevronRightIcon width={12} height={12} />
							</button>
							<p className="model-menu-note">{THINKING_LEVEL_HINT}</p>
						</>
					)}
					{pane === "model" && (
						<>
							{currentMissing && current !== null && (
								<>
									<div className="model-group-label">当前</div>
									<div className="model-item is-current" role="none">
										<button type="button" role="menuitem" className="model-item-name" onClick={() => close(true)}>
											<span className="model-item-text">{`${current.provider}/${current.modelId}（当前）`}</span>
										</button>
									</div>
								</>
							)}
							{favoriteKeys.length > 0 && (
								<>
									<div className="model-group-label">★ 收藏</div>
									{favoriteKeys.map((key) => renderRow(byKey.get(key)!))}
								</>
							)}
							{groups.map((group) => (
								<div key={group.provider} role="group" aria-label={group.label}>
									<div className="model-group-label">
										{group.label}
										{group.label === group.provider ? null : (
											<span className="model-group-id">{group.provider}</span>
										)}
									</div>
									{group.models.map((model) => renderRow(model))}
								</div>
							))}
						</>
					)}
					{pane === "thinking" && (
						<div className="model-items" role="group" aria-label="思考强度">
							{THINKING_LEVELS.map((level) => {
								const selected = level === thinkingLevel;
								return (
									<div className={`model-item${selected ? " is-current" : ""}`} key={level} role="none">
										<button
											type="button"
											role="menuitemradio"
											aria-checked={selected}
											className="model-item-name"
											onClick={() => {
												if (!selected) void store.switchThinkingLevel(level);
												close(true);
											}}
										>
											<span className="model-item-text">{thinkingLevelLabel(level)}</span>
											{selected && <CheckIcon width={13} height={13} />}
										</button>
									</div>
								);
							})}
						</div>
					)}
				</div>
			)}
		</span>
	);
}

// —— 队列条 ——

function QueueDock(): ReactNode {
	const docsVersion = useSyncExternalStore(store.subscribeDocs, store.getDocsVersion);
	const app = useApp();
	const inbox = store.getInbox();
	if (!app.busy || inbox.length === 0) return null;
	return (
		<div id="queue-dock" className="queue-dock" data-version={docsVersion}>
			<div className="queue-head">
				<span className="queue-count">{inbox.length} 条排队消息</span>
				<button
					type="button"
					className="queue-setting"
					title="运行中按 Enter 的投递方式；Ctrl/Cmd+Enter 用另一种"
					onClick={() => store.setBusyEnter(app.busyEnter === "queue" ? "steer" : "queue")}
				>
					{app.busyEnter === "queue" ? "Enter：排队" : "Enter：插话"}
				</button>
			</div>
			<div className="queue-rows">
				{inbox.map((item) => (
					<QueueRow key={item.id} item={item} />
				))}
			</div>
		</div>
	);
}

function QueueRow({ item }: { item: { id: number; mode?: string; text: string } }): ReactNode {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(item.text);
	const editorRef = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		if (editing) {
			editorRef.current?.focus();
			editorRef.current?.select();
		}
	}, [editing]);

	if (editing) {
		return (
			<div className="queue-row" data-id={item.id}>
				<textarea
					ref={editorRef}
					className="queue-editor"
					value={draft}
					rows={2}
					onChange={(e) => setDraft(e.target.value)}
				/>
				<div className="queue-actions">
					<button
						type="button"
						className="queue-action"
						onClick={() => {
							const text = draft.trim();
							if (text.length === 0) return;
							setEditing(false);
							void store.requeueEdited(item, text);
						}}
					>
						保存
					</button>
					<button type="button" className="queue-action" onClick={() => setEditing(false)}>
						取消
					</button>
				</div>
			</div>
		);
	}

	return (
		<div className="queue-row" data-id={item.id}>
			<span className={`queue-tag${item.mode === "steer" ? " is-steer" : ""}`}>{item.mode === "steer" ? "插话" : "排队"}</span>
			<span className="queue-text">{item.text}</span>
			<div className="queue-actions">
				{item.mode !== "steer" && (
					<button type="button" className="queue-action" onClick={() => void store.promoteQueued(item)}>
						插话
					</button>
				)}
				<button type="button" className="queue-action" onClick={() => setEditing(true)}>
					编辑
				</button>
				<button type="button" className="queue-action" onClick={() => void store.withdrawQueued(item)}>
					删除
				</button>
			</div>
		</div>
	);
}

// —— 用量（上下文环 + 累计花费） ——

function summarizeUsage(doc: import("../api").UsageDoc | undefined): { tokens: number; cost: number } {
	let tokens = 0;
	let cost = 0;
	for (const bucket of [doc?.models, doc?.tools]) {
		for (const usage of Object.values(bucket ?? {})) {
			tokens += usage.totalTokens ?? (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0);
			cost += usage.cost?.total ?? 0;
		}
	}
	return { tokens, cost };
}

function formatTokens(value: number): string {
	if (value < 1_000) return String(Math.round(value));
	if (value < 1_000_000) return `${(value / 1_000).toFixed(1)}K`;
	return `${(value / 1_000_000).toFixed(2)}M`;
}

function formatCost(value: number): string {
	if (value <= 0) return "$0";
	if (value < 0.0001) return "<$0.0001";
	if (value < 1) return `$${value.toFixed(4)}`;
	return `$${value.toFixed(2)}`;
}

function ContextRing({ percent }: { percent: number | null }): ReactNode {
	const radius = 5.5;
	const circumference = 2 * Math.PI * radius;
	const dash = percent !== null && percent > 0 ? `${(circumference * Math.min(100, percent)) / 100} ${circumference}` : undefined;
	return (
		<svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
			<circle cx="7" cy="7" r={radius} fill="none" stroke="var(--line-strong)" strokeWidth="2" />
			{dash !== undefined && (
				<circle cx="7" cy="7" r={radius} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeDasharray={dash} transform="rotate(-90 7 7)" />
			)}
		</svg>
	);
}

// —— 实时速率（只量当前这次生成，不累计平均） ——

/**
 * 实时速率读数（纯展示，单测直接渲染）：`首字 0.8s · 42 tok/s`。
 * 流式期间拿不到 provider 的真实 token 数，速率按字符估算；首字耗时是客户端实测。
 * 回答落定后仍在（`settled`）：同一组数字不再更新，tooltip 会标明是「最近一次回答」。
 */
export function LiveRateReading({ rate }: { rate: LiveRate }): ReactNode {
	const { firstTokenMs, tokensPerSecond, settled } = rate;
	// 两个读数都没有时不留一个只有图标的空格（正常流程里出现不了，纯展示保持自洽）。
	if (firstTokenMs === undefined && tokensPerSecond === undefined) return null;
	const speed = tokensPerSecond === undefined ? undefined : `${formatRate(tokensPerSecond)} tok/s`;
	const first = firstTokenMs === undefined ? undefined : `首字 ${formatFirstToken(firstTokenMs)}`;
	const lead = settled === true ? "最近一次回答" : "实时速率";
	const detail =
		first === undefined
			? `${speed ?? ""}（按字符估算，只算最近 2 秒）`
			: speed === undefined
				? `${first}：请求开始到第一个内容块`
				: `${first}：请求开始到第一个内容块 · ${speed}：最近 2 秒的输出（按字符估算，不累计平均）`;
	return (
		<span
			id="live-rate"
			className={`usage-pill usage-pill-live${speed === undefined ? "" : " has-rate"}`}
			title={`${lead} · ${detail}`}
			data-settled={settled === true ? "true" : undefined}
			data-first-token={firstTokenMs === undefined ? undefined : Math.round(firstTokenMs)}
			data-tokens-per-second={tokensPerSecond === undefined ? undefined : tokensPerSecond.toFixed(1)}
		>
			<SpeedIcon />
			{first !== undefined && (
				<>
					<span className="usage-live-first">{first}</span>
					{speed !== undefined && <span className="usage-sep">·</span>}
				</>
			)}
			{speed !== undefined && <span className="usage-live-rate">{speed}</span>}
		</span>
	);
}

/**
 * 页脚速率：每个 view 重渲一次（速率跟着流式 partial 走）；
 * partial 之间再由本地计时器推进 `now`，模型停顿时速率回落。
 * 回答落定后 store 保留最近一次读数（settled），所以这一格不会随运行结束而消失。
 */
function LiveRatePill(): ReactNode {
	const app = useApp();
	useSyncExternalStore(store.subscribeDocs, store.getDocsVersion);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!app.busy) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), LIVE_RATE_TICK_MS);
		return () => window.clearInterval(timer);
	}, [app.busy]);
	const rate = store.getLiveRate(now);
	return rate === undefined ? null : <LiveRateReading rate={rate} />;
}

function UsageMeter(): ReactNode {
	const app = useApp();
	const [open, setOpen] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const usageDoc = useSyncExternalStore(store.subscribeDocs, () => {
		store.getDocsVersion();
		return store.getUsageDoc();
	});
	const stats = useSyncExternalStore(store.subscribeApp, () => store.getRunStats());
	const usage = summarizeUsage(usageDoc);

	useEffect(() => {
		const openWorkspace = (): void => setOpen(true);
		window.addEventListener("stella:open-workspace", openWorkspace);
		return () => window.removeEventListener("stella:open-workspace", openWorkspace);
	}, []);

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent): void => {
			if (e.target instanceof Node && rootRef.current?.contains(e.target) !== true) setOpen(false);
		};
		const onKey = (e: KeyboardEvent): void => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	if (app.conversationId === undefined || app.heroEmpty || app.blank) return null;
	// 还没有任何用量/上下文时也先留着这一行：新会话的第一轮要能看到实时速率。
	if (usage.tokens <= 0 && app.context === null && !app.busy) return null;
	const percent = app.context?.percent ?? null;
	const percentText =
		percent === null
			? "—"
			: percent > 0 && percent < 0.1
				? "<0.1%"
				: percent > 0 && percent < 1
					? `${percent.toFixed(1)}%`
					: `${Math.round(percent)}%`;
	const cacheRead = Object.values(usageDoc?.models ?? {}).reduce((sum, u) => sum + (u.cacheRead ?? 0), 0);
	const inputTokens = Object.values(usageDoc?.models ?? {}).reduce((sum, u) => sum + (u.input ?? 0), 0);
	const cacheRate = cacheRead + inputTokens > 0 ? Math.round((cacheRead / (cacheRead + inputTokens)) * 100) : null;

	return (
		<div id="usage-dock" className="usage-dock" ref={rootRef}>
			<LiveRatePill />
			{usage.tokens > 0 && (
				<span id="usage-tokens" className="usage-pill" title="累计 token 与缓存命中率">
					<TokenIcon />
					{`${formatTokens(usage.tokens)} tok`}
					{cacheRate !== null && <span className="usage-cache">{` · 缓存命中 ${cacheRate}%`}</span>}
				</span>
			)}
			{stats.steps > 0 && (
				<span className="usage-pill usage-pill-activity" title="本会话的轮次与回答步数">
					<ActivityIcon />
					{`${stats.rounds} 轮 ${stats.steps} 步`}
				</span>
			)}
			<button
				type="button"
				className="usage-pill usage-trigger"
				aria-expanded={open}
				title={`上下文已用 ${percentText}${app.context?.estimated === true ? "（按字符估算）" : ""}，点开看分解`}
				onClick={() => setOpen(!open)}
			>
				<ContextRing percent={percent} />
				<span className="usage-percent">{percentText}</span>
				{usage.cost > 0 && (
					<>
						<span className="usage-sep">·</span>
						<span className="usage-cost">{formatCost(usage.cost)}</span>
					</>
				)}
			</button>
			{open && <UsagePanel context={app.context} usageDoc={usageDoc} />}
		</div>
	);
}

function UsagePanel({ context, usageDoc }: { context: import("../api").ContextOccupancy | null; usageDoc: import("../api").UsageDoc | undefined }): ReactNode {
	const rows: ReactNode[] = [];
	if (context !== null) {
		const total = context.breakdown.system + context.breakdown.tools + context.breakdown.messages;
		rows.push(
			<div className="usage-panel-head" key="head">
				<span className="usage-panel-title">上下文</span>
				<span className="usage-panel-value">
					{context.windowTokens === null ? `${formatTokens(context.usedTokens)} tokens` : `${formatTokens(context.usedTokens)} / ${formatTokens(context.windowTokens)}`}
				</span>
			</div>,
		);
		for (const [label, value] of [
			["系统提示", context.breakdown.system],
			["工具定义", context.breakdown.tools],
			["消息", context.breakdown.messages],
		] as const) {
			rows.push(
				<div className="usage-row" key={label}>
					<span className="usage-row-label">{label}</span>
					<span className="usage-bar">
						<span className="usage-bar-fill" style={{ width: total <= 0 ? "0%" : `${Math.max(2, (value / total) * 100)}%` }} />
					</span>
					<span className="usage-row-value">{formatTokens(value)}</span>
				</div>,
			);
		}
		if (context.model !== null) {
			rows.push(
				<div className="usage-panel-note" key="note">
					{`${context.model.provider}/${context.model.modelId}${context.estimated ? " · 估算值" : ""}`}
				</div>,
			);
		}
	}
	const models = Object.entries(usageDoc?.models ?? {});
	const tools = Object.entries(usageDoc?.tools ?? {});
	if (models.length > 0 || tools.length > 0) {
		rows.push(
			<div className="usage-panel-title" key="cost-title">
				累计花费
			</div>,
		);
		for (const [key, usage] of models) {
			rows.push(
				<div className="usage-row usage-row-cost" key={`m:${key}`}>
					<span className="usage-row-label">{key}</span>
					<span className="usage-row-value">{`${formatTokens(usage.totalTokens ?? (usage.input ?? 0) + (usage.output ?? 0))} · ${formatCost(usage.cost?.total ?? 0)}`}</span>
				</div>,
			);
		}
		for (const [key, usage] of tools) {
			rows.push(
				<div className="usage-row usage-row-cost" key={`t:${key}`}>
					<span className="usage-row-label">{`工具 ${key}`}</span>
					<span className="usage-row-value">{`${formatTokens(usage.totalTokens ?? (usage.input ?? 0) + (usage.output ?? 0))} · ${formatCost(usage.cost?.total ?? 0)}`}</span>
				</div>,
			);
		}
	}
	return (
		<div className="usage-panel" role="dialog" aria-label="上下文与花费">
			{rows}
		</div>
	);
}
