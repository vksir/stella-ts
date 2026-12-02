/** 主题：light | dark | system（默认 system），localStorage 持久化；防闪脚本在 index.html。 */

export type ThemePref = "light" | "dark" | "system";

const THEME_KEY = "stella-theme";

/** 品牌图标：四角星轮廓（32 画布），同侧栏左上角的 brand-mark。 */
const ICON_STAR =
	"M16,11.3L17.25,14.6L20.7,16L17.25,17.4L16,20.7L14.75,17.4L11.3,16L14.75,14.6Z";

/** 深浅两版配色：浅色主题深底浅星，深色主题浅底深星（与 --ink / --bg 一致）。 */
const ICON_COLORS = {
	light: { square: "#0f1115", star: "#ffffff" },
	dark: { square: "#f9fafb", star: "#151517" },
} as const;

/** favicon 的 data URI；index.html 里的默认值对应浅色版。 */
export function iconHref(theme: "light" | "dark"): string {
	const { square, star } = ICON_COLORS[theme];
	return (
		"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='10' fill='" +
		encodeURIComponent(square) +
		"'/%3E%3Cpath d='" +
		ICON_STAR +
		"' fill='" +
		encodeURIComponent(star) +
		"'/%3E%3C/svg%3E"
	);
}

function systemPrefersDark(): boolean {
	return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function resolveTheme(pref: ThemePref): "light" | "dark" {
	if (pref === "system") return systemPrefersDark() ? "dark" : "light";
	return pref;
}

export function loadThemePref(): ThemePref {
	try {
		const raw = localStorage.getItem(THEME_KEY);
		if (raw === "light" || raw === "dark" || raw === "system") return raw;
	} catch {
		/* localStorage 不可用时跟随系统 */
	}
	return "system";
}

function applyTheme(pref: ThemePref): void {
	const resolved = resolveTheme(pref);
	document.documentElement.dataset.theme = resolved;
	document.documentElement.style.colorScheme = resolved;
	document
		.querySelector('meta[name="theme-color"]')
		?.setAttribute("content", resolved === "dark" ? "#151517" : "#ffffff");
	// 图标也得跟着反色：favicon 是 SVG data URI，吃不到 CSS 变量。
	document
		.querySelector('link[rel="icon"]')
		?.setAttribute("href", iconHref(resolved));
}

/** 直接设为指定主题（设置菜单的三选一）；持久化并立即生效。 */
export function setThemePref(pref: ThemePref): ThemePref {
	try {
		localStorage.setItem(THEME_KEY, pref);
	} catch {
		/* 存不进就仅本次生效 */
	}
	applyTheme(pref);
	return pref;
}

/** 循环切换：浅色 → 深色 → 跟随系统 → 浅色；持久化并立即生效。 */
export function cycleTheme(): ThemePref {
	const order: ThemePref[] = ["light", "dark", "system"];
	const current = order.indexOf(loadThemePref());
	const next = order[(current + 1) % order.length] ?? "system";
	setThemePref(next);
	return next;
}

/** 启动时应用一次，并跟随系统偏好变化（system 态）。 */
export function initTheme(): void {
	applyTheme(loadThemePref());
	window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
		applyTheme(loadThemePref());
	});
}
