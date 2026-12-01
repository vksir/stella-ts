/**
 * 设计 tokens：近白底 + 中性墨 + 靛青强调，扁平平线风格。
 *
 * 只有一套浅色值——手机端不做暗色主题，`useTheme()` 不再跟随系统。
 * 层次靠细线、留白和字号，不靠投影和色块；圆角一律收紧，避免「卡片感」。
 */
import { Platform } from "react-native";

export interface Palette {
	/** 页面底色：近白，只带一点极淡冷灰。 */
	bg: string;
	/** 抽屉底色，比 bg 沉一档。 */
	bgSide: string;
	bgDetail: string;
	/** 浮起的卡片面。 */
	surface: string;
	/** 输入框、次级按钮、选中条目的填充。 */
	surface2: string;
	/** 更重的一档填充（禁用态、占位）。 */
	surface3: string;
	ink: string;
	ink2: string;
	ink3: string;
	ink4: string;
	ink5: string;
	line: string;
	lineStrong: string;
	accent: string;
	accentSoft: string;
	accentLine: string;
	danger: string;
	dangerSoft: string;
	success: string;
	warn: string;
	userBubble: string;
	skillBg: string;
	skillLine: string;
	skillInk: string;
	/** 主按钮的文字色。 */
	onAccent: string;
	/** 遮罩。 */
	scrim: string;
}

const palette: Palette = {
	bg: "#fafbfc",
	bgSide: "#f6f7f9",
	bgDetail: "#f8f9fa",
	surface: "#ffffff",
	surface2: "#f2f3f5",
	surface3: "#e7e9ec",
	ink: "#1b1b1e",
	ink2: "#3a3a3f",
	ink3: "#63636a",
	ink4: "#8b8b93",
	ink5: "#b2b2ba",
	line: "rgba(27,27,30,0.08)",
	lineStrong: "rgba(27,27,30,0.14)",
	accent: "#3f5286",
	accentSoft: "#eef1f8",
	accentLine: "#dde3f0",
	danger: "#b4392b",
	dangerSoft: "#fbeeec",
	success: "#2e7d5b",
	warn: "#a9761f",
	userBubble: "#eaeef7",
	skillBg: "#f3f2fa",
	skillLine: "#e4e1f2",
	skillInk: "#5b4a9e",
	onAccent: "#ffffff",
	scrim: "rgba(20,20,24,0.28)",
};

export interface Theme {
	palette: Palette;
	space: (n: number) => number;
	/** 扁平风格：圆角只到 12，大圆角会显得软。 */
	radius: { xs: number; sm: number; md: number; lg: number; pill: number };
	font: { sans: string; serif: string; mono: string };
	size: { xs: number; sm: number; base: number; lg: number; xl: number; xxl: number; display: number };
	/** 行高按字号给，不写死。 */
	leading: (size: number, ratio?: number) => number;
}

export const theme: Theme = {
	palette,
	space: (n) => n * 4,
	radius: { xs: 3, sm: 5, md: 8, lg: 12, pill: 999 },
	font: {
		sans: Platform.select({ ios: "System", android: "sans-serif", default: "System" })!,
		serif: Platform.select({ ios: "Georgia", android: "serif", default: "serif" })!,
		mono: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" })!,
	},
	size: { xs: 11, sm: 12.5, base: 14.5, lg: 16, xl: 19, xxl: 24, display: 30 },
	leading: (size, ratio = 1.55) => Math.round(size * ratio),
};

/**
 * 唯一主题。保留函数形态是为了让调用点不用改，也方便将来真的加回暗色。
 */
export function makeTheme(): Theme {
	return theme;
}

export function useTheme(): Theme {
	return theme;
}

/** 按构建函数缓存样式表：theme 是常量，建一次就够。 */
const styleCache = new WeakMap<(theme: Theme) => unknown, unknown>();

export function stylesFor<T>(theme: Theme, build: (theme: Theme) => T): T {
	const cached = styleCache.get(build);
	if (cached !== undefined) return cached as T;
	const built = build(theme);
	styleCache.set(build, built);
	return built;
}
