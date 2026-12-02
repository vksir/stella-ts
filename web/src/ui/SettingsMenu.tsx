/**
 * 侧栏左下角的设置菜单。
 *
 * 原先常驻的两个按钮（主题切换 / 退出登录）收进这里，另外加安卓版下载与「关于」版本号。
 * 开关行为对齐 SessionFilter：点外部 / Esc 关闭，Esc 把焦点还给触发按钮，↑↓ 在菜单项间移动。
 *
 * 版本信息在菜单打开时向 `/api/app/info` 拉一次：服务端版本用于「关于」，安卓清单决定
 * 下载入口的版本与大小；服务端没放 APK 时下载项禁用并显示「暂未提供」。
 */
import { useEffect, useRef, useState, type KeyboardEventHandler, type ReactNode, type RefObject } from "react";
import { downloadAndroidApk, fetchAppInfo, type AppInfo } from "../api";
import { store } from "../store/app-store";
import { loadThemePref, setThemePref, type ThemePref } from "../theme";
import {
	CheckIcon,
	DownloadIcon,
	LogoutIcon,
	MoonIcon,
	SettingsIcon,
	SunIcon,
	SystemIcon,
} from "./icons";

const THEME_ORDER: readonly ThemePref[] = ["light", "dark", "system"];
const THEME_LABEL: Record<ThemePref, string> = {
	light: "浅色",
	dark: "深色",
	system: "跟随系统",
};

function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "";
	const mb = bytes / (1024 * 1024);
	return `${mb.toFixed(mb >= 10 ? 0 : 1)} MB`;
}

export interface SettingsPanelProps {
	readonly themePref: ThemePref;
	readonly info: AppInfo | null;
	readonly infoError: string | null;
	readonly downloading: boolean;
	readonly progress: number;
	readonly notice: string | null;
	readonly authRequired: boolean;
	onSelectTheme(pref: ThemePref): void;
	onDownload(): void;
	onLogout(): void;
	readonly menuRef?: RefObject<HTMLDivElement>;
	readonly onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
}

/** 菜单本体（纯展示）：单测直接 renderToStaticMarkup，容器只负责拉数据与开关。 */
export function SettingsPanel({
	themePref,
	info,
	infoError,
	downloading,
	progress,
	notice,
	authRequired,
	onSelectTheme,
	onDownload,
	onLogout,
	menuRef,
	onKeyDown,
}: SettingsPanelProps): ReactNode {
	const release = info?.android ?? null;
	return (
		<div
			ref={menuRef}
			id="settings-menu"
			className="settings-menu"
			role="menu"
			aria-label="设置"
			onKeyDown={onKeyDown}
		>
			<div className="settings-menu-label">设置</div>

			<div className="settings-section-label" id="settings-theme-label">
				主题
			</div>
			{THEME_ORDER.map((pref) => {
				const selected = themePref === pref;
				return (
					<button
						key={pref}
						type="button"
						role="menuitemradio"
						aria-checked={selected}
						className={`settings-option${selected ? " is-current" : ""}`}
						onClick={() => onSelectTheme(pref)}
					>
						<span className="settings-check" aria-hidden="true">
							{selected && <CheckIcon />}
						</span>
						<span className="settings-icon" aria-hidden="true">
							{pref === "light" ? <SunIcon /> : pref === "dark" ? <MoonIcon /> : <SystemIcon />}
						</span>
						<span className="settings-option-label">{THEME_LABEL[pref]}</span>
					</button>
				);
			})}

			<div className="settings-divider" />

			<button
				id="android-download"
				type="button"
				role="menuitem"
				className="settings-option"
				disabled={release === null || downloading}
				onClick={onDownload}
			>
				<span className="settings-check" aria-hidden="true" />
				<span className="settings-icon" aria-hidden="true">
					<DownloadIcon />
				</span>
				<span className="settings-option-label">{downloading ? `正在下载 ${progress}%` : "下载安卓版"}</span>
				<span className="settings-meta">
					{release === null ? (infoError === null ? "读取中…" : "暂未提供") : formatBytes(release.sizeBytes)}
				</span>
			</button>

			<div className="settings-divider" />

			<div className="settings-about" role="group" aria-labelledby="settings-about-label">
				<div className="settings-section-label" id="settings-about-label">
					关于
				</div>
				<div className="settings-about-row">
					<span>Stella</span>
					<span className="settings-about-value">{info?.version ?? "—"}</span>
				</div>
				<div className="settings-about-row">
					<span>安卓版</span>
					<span className="settings-about-value">{release?.versionName ?? "暂未提供"}</span>
				</div>
			</div>

			{authRequired && (
				<>
					<div className="settings-divider" />
					<button id="logout" type="button" role="menuitem" className="settings-option" onClick={onLogout}>
						<span className="settings-check" aria-hidden="true" />
						<span className="settings-icon" aria-hidden="true">
							<LogoutIcon />
						</span>
						<span className="settings-option-label">退出登录</span>
					</button>
				</>
			)}

			{notice !== null && <p className="settings-notice">{notice}</p>}
		</div>
	);
}

export function SettingsMenu({ authRequired }: { authRequired: boolean }): ReactNode {
	const [open, setOpen] = useState(false);
	const [themePref, setTheme] = useState(loadThemePref);
	const [info, setInfo] = useState<AppInfo | null>(null);
	const [infoError, setInfoError] = useState<string | null>(null);
	const [downloading, setDownloading] = useState(false);
	const [progress, setProgress] = useState(0);
	const [notice, setNotice] = useState<string | null>(null);
	const wrapRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);

	const close = (restoreFocus: boolean): void => {
		setOpen(false);
		if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
	};

	// 打开时拉一次版本信息；关闭后不再覆盖结果，避免慢请求把旧值写回。
	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		setInfoError(null);
		void fetchAppInfo()
			.then((next) => {
				if (!cancelled) setInfo(next);
			})
			.catch((error: unknown) => {
				if (!cancelled) setInfoError(error instanceof Error ? error.message : "版本信息加载失败");
			});
		return () => {
			cancelled = true;
		};
	}, [open]);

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

	// 打开时把焦点放到当前主题（主入口），没有就第一项。
	useEffect(() => {
		if (!open) return;
		const menu = menuRef.current;
		(menu?.querySelector<HTMLElement>(".settings-option.is-current") ?? menu?.querySelector<HTMLElement>(".settings-option"))?.focus();
	}, [open]);

	const moveFocus = (step: number): void => {
		const menu = menuRef.current;
		if (menu === null) return;
		const options = [...menu.querySelectorAll<HTMLButtonElement>(".settings-option:not(:disabled)")];
		if (options.length === 0) return;
		const from = options.indexOf(document.activeElement as HTMLButtonElement);
		options[(from + step + options.length) % options.length]?.focus();
	};

	const startDownload = (): void => {
		const release = info?.android;
		if (release === null || release === undefined || downloading) return;
		setDownloading(true);
		setProgress(0);
		setNotice(null);
		void downloadAndroidApk(release, (received, total) => {
			if (total > 0) setProgress(Math.min(100, Math.round((received / total) * 100)));
		})
			.then(() => {
				setNotice("已开始下载");
			})
			.catch((error: unknown) => {
				setNotice(error instanceof Error ? error.message : "下载失败");
			})
			.finally(() => {
				setDownloading(false);
			});
	};

	return (
		<div className="settings-wrap" ref={wrapRef}>
			<button
				ref={triggerRef}
				id="settings-toggle"
				className="icon-btn subtle"
				type="button"
				title="设置"
				aria-label="设置"
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				onKeyDown={(event) => {
					if (event.key !== "ArrowDown") return;
					event.preventDefault();
					setOpen(true);
				}}
			>
				<SettingsIcon />
			</button>
			{open && (
				<SettingsPanel
					themePref={themePref}
					info={info}
					infoError={infoError}
					downloading={downloading}
					progress={progress}
					notice={notice}
					authRequired={authRequired}
					onSelectTheme={(pref) => setTheme(setThemePref(pref))}
					onDownload={startDownload}
					onLogout={() => {
						close(false);
						store.logout();
					}}
					menuRef={menuRef}
					onKeyDown={(event) => {
						if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
						event.preventDefault();
						moveFocus(event.key === "ArrowDown" ? 1 : -1);
					}}
				/>
			)}
		</div>
	);
}
