/**
 * 工作目录选择器的纯逻辑（便于单测）：平台提示、隐藏目录过滤、路径比较。
 *
 * 这里刻意不从路径字符串里拆段或推断分隔符：目录形状全部由服务端探测结果
 * 给出（`separator` / `crumbs` / `parent`），客户端只展示，远程部署时不会
 * 把浏览器本机的路径习惯带进服务端。
 */
import type { DirectoryEntry } from "../api";

/** 服务端平台的可读标签：弹层里要明确「这些是服务端路径」。 */
export function platformLabel(platform: string): string {
	switch (platform) {
		case "win32":
			return "Windows 服务端";
		case "linux":
			return "Linux 服务端";
		case "darwin":
			return "macOS 服务端";
		default:
			return "服务端";
	}
}

/** 隐藏目录过滤：服务端已标记（点开头），是否显示由客户端决定。 */
export function visibleDirectories(
	entries: readonly DirectoryEntry[],
	showHidden: boolean,
): readonly DirectoryEntry[] {
	return showHidden ? entries : entries.filter((entry) => !entry.hidden);
}

/** 去掉尾部路径分隔符（根 `/` 与盘符根 `C:\` 保留）。 */
function stripTrailing(path: string): string {
	if (path.length <= 1) return path;
	const trimmed = path.replace(/[\\/]+$/, "");
	// `C:\` 去掉反斜杠后只剩 `C:`，仍然是同一个盘符根。
	return trimmed.endsWith(":") ? `${trimmed}\\` : trimmed;
}

/** 比较用的路径键：去掉尾部分隔符；Windows 还统一分隔符并忽略大小写。 */
function comparisonKey(path: string, platform: string): string {
	const trimmed = stripTrailing(path);
	return platform === "win32" ? trimmed.replace(/\//g, "\\").toLowerCase() : trimmed;
}

/** 两个目录路径是否是同一个（只用于快捷位置的选中态；Windows 大小写与分隔符不敏感）。 */
export function sameDirectory(
	left: string | undefined,
	right: string | undefined,
	platform: string,
): boolean {
	if (left === undefined || right === undefined || left.length === 0 || right.length === 0) return false;
	return comparisonKey(left, platform) === comparisonKey(right, platform);
}

/** 快捷位置去重（主目录与默认工作区可能相同），保持先出现的顺序。 */
export function uniquePlaces(places: readonly DirectoryEntry[], platform: string): readonly DirectoryEntry[] {
	const seen = new Set<string>();
	const result: DirectoryEntry[] = [];
	for (const place of places) {
		const key = comparisonKey(place.path, platform);
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(place);
	}
	return result;
}
