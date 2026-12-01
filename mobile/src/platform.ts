/**
 * 宿主能力的收口：README 里 Web 端把这类 API 集中在 web/src/platform.ts，
 * 移动端同理——业务代码不直接摸 crypto / Linking。
 */
import { randomBytes } from "./random";

/** 请求幂等键：服务端按 requestId 去重，重发同一条只落一次。 */
export function newRequestId(): string {
	return `m${Date.now().toString(36)}${randomBytes(8)}`;
}

/**
 * 地址归一：去尾斜杠；用户只填域名时按 https 处理（部署前提是反代 + HTTPS）。
 * 显式写 http:// 的保留——局域网直连调试要用。
 */
export function normalizeBaseUrl(input: string): string {
	const trimmed = input.trim().replace(/\/+$/, "");
	if (trimmed.length === 0) return "";
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	return `https://${trimmed}`;
}

/** 与 web 的日期口径一致：今天 / 昨天 / M月D日。 */
export function formatRelativeTime(epochMs: number | undefined): string {
	if (epochMs === undefined || !Number.isFinite(epochMs)) return "";
	const now = new Date();
	const then = new Date(epochMs);
	const dayMs = 86_400_000;
	const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const startOfThen = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
	if (startOfThen >= startOfToday) {
		return `${String(then.getHours()).padStart(2, "0")}:${String(then.getMinutes()).padStart(2, "0")}`;
	}
	if (startOfThen === startOfToday - dayMs) return "昨天";
	if (startOfToday - startOfThen < dayMs * 7) return `${Math.round((startOfToday - startOfThen) / dayMs)} 天前`;
	return `${then.getMonth() + 1}月${then.getDate()}日`;
}
