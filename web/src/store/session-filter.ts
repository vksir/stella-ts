/**
 * 会话列表的归档筛选与选择规则（纯函数：store 与侧栏共用，便于单测）。
 *
 * 空白会话（尚未发出首条消息）不算一个会话：侧栏不列、搜索不匹配，
 * 新建会话时优先复用它，避免重复点击新会话造出一堆空壳。
 *
 * 筛选只影响**显示**，不改变任何会话数据：
 * - hide（缺省）：隐藏已归档；
 * - show：归档与普通会话一起显示（已归档行置灰、不可打开）；
 * - only：只看已归档。
 * 搜索跟随筛选，不会把被当前筛选排除的会话搜出来。
 */

import type { ConversationSummary } from "../api";
import { timeOf } from "../ui/format";

/** 侧栏的归档显示范围。 */
export type ArchiveFilter = "hide" | "show" | "only";

/** 归档筛选的浏览器本地偏好键。 */
export const ARCHIVE_FILTER_KEY = "stella-archive-filter";

/** 旧值/脏值一律回落到默认的 hide。 */
export function normalizeArchiveFilter(raw: string | null | undefined): ArchiveFilter {
	return raw === "show" || raw === "only" ? raw : "hide";
}

/** 列表显示名：未取标题的会话显示占位名。 */
export function sessionTitle(conversation: ConversationSummary): string {
	const title = conversation.title?.trim() ?? "";
	return title.length > 0 ? title : "新会话";
}

export function isArchived(conversation: ConversationSummary): boolean {
	return conversation.archived === true;
}

/**
 * 空白会话：尚未发出首条用户消息。
 * 服务端给 `blank`；标题缺失的数据也按空白处理（旧数据/兜底）。
 */
export function isBlank(conversation: ConversationSummary): boolean {
	return conversation.blank === true || (conversation.title?.trim() ?? "").length === 0;
}

/** 已归档会话数（空白会话不算会话，不计入筛选计数）。 */
export function archivedCount(conversations: readonly ConversationSummary[]): number {
	return conversations.filter((conversation) => isArchived(conversation) && !isBlank(conversation)).length;
}

/** 归档范围是否允许显示该会话（搜索与列表共用）。 */
export function visibleInFilter(conversation: ConversationSummary, filter: ArchiveFilter): boolean {
	switch (filter) {
		case "hide":
			return !isArchived(conversation);
		case "show":
			return true;
		case "only":
			return isArchived(conversation);
	}
}

/** 最近活动优先（与旧侧栏一致的唯一排序口径）。 */
function byRecency(a: ConversationSummary, b: ConversationSummary): number {
	return timeOf(b) - timeOf(a);
}

/**
 * 侧栏列表：先剔除空白会话，再按归档范围过滤，然后按标题搜索，最后按最近活动排序。
 * 空白搜索不改变成员，只做排序。
 */
export function filterSessions(
	conversations: readonly ConversationSummary[],
	query: string,
	filter: ArchiveFilter,
): ConversationSummary[] {
	const needle = query.trim().toLowerCase();
	return conversations
		.filter((conversation) => !isBlank(conversation))
		.filter((conversation) => visibleInFilter(conversation, filter))
		.filter(
			(conversation) =>
				needle.length === 0 || sessionTitle(conversation).toLowerCase().includes(needle),
		)
		.sort(byRecency);
}

/**
 * 可复用的空白会话：未归档、未发首条消息，且预设未指定或与请求一致。
 * 预设不同的空白不复用（用户明确换了新会话预设），与 dsh 的 workspace blank 规则一致。
 */
export function reusableBlank(
	conversations: readonly ConversationSummary[],
	preset: string | undefined,
): ConversationSummary | undefined {
	return [...conversations]
		.filter((conversation) => isBlank(conversation) && !isArchived(conversation))
		.filter(
			(conversation) =>
				preset === undefined ||
				preset.length === 0 ||
				conversation.preset === null ||
				conversation.preset === undefined ||
				conversation.preset === preset,
		)
		.sort(byRecency)[0];
}

/**
 * 打开/切换会话的落点：最近活动的未归档会话，优先真正的会话而不是空白壳。
 * 已归档会话不可打开（与 dsh 一致：需要先取消归档）。
 */
export function firstOpenable(conversations: readonly ConversationSummary[]): ConversationSummary | undefined {
	const openable = [...conversations].filter((conversation) => !isArchived(conversation)).sort(byRecency);
	return openable.find((conversation) => !isBlank(conversation)) ?? openable[0];
}
