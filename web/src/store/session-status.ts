/**
 * 侧栏会话状态：运行中（working）/ 跑完未读（unread）/ 已读（read）。
 *
 * 状态来源分两半：
 * - 运行中由服务端说了算（`GET /api/runs`，pi-durable 任务图快照），跨会话、刷新后仍成立；
 * - 未读是「我看到的」：只能在页面停留期间观察到「运行 → 结束」，且结束时会话不是当前打开的
 *   那一个。dsh 同构；这里额外落 `localStorage`，刷新后未读标记不丢。
 *
 * 纯函数集中在这个模块，store 只负责轮询与派发。
 */
import type { ConversationSummary } from "../api";
import { isArchived, isBlank } from "./session-filter";

export type SessionState = "working" | "unread" | "read";

/** 未读会话 id 的浏览器本地偏好（只存 id，不碰服务端数据）。 */
const UNREAD_KEY = "stella-unread-sessions";

/** 读未读标记；脏值（非正整数数组）一律丢弃。 */
export function loadUnreadSessions(): readonly number[] {
	try {
		const raw = localStorage.getItem(UNREAD_KEY);
		if (raw === null) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		// 旧版本 / 手改过的值可能重复、乱序：统一成升序去重，后续比较才能直接用。
		return [
			...new Set(parsed.filter((item): item is number => Number.isInteger(item) && item >= 1)),
		].sort((left, right) => left - right);
	} catch {
		return [];
	}
}

/** 写未读标记（空集直接删除键，避免留一个空数组）。 */
export function saveUnreadSessions(ids: readonly number[]): void {
	try {
		if (ids.length === 0) localStorage.removeItem(UNREAD_KEY);
		else localStorage.setItem(UNREAD_KEY, JSON.stringify(ids));
	} catch {
		/* 仅本次生效 */
	}
}

/**
 * 一行的状态。运行中优先（轮询可能比当前会话的 SSE 慢半拍，调用方应把当前 busy 并进 running）；
 * 当前打开的会话永远是「已读」。
 */
export function sessionState(
	id: number,
	running: ReadonlySet<number>,
	unread: ReadonlySet<number>,
	currentId: number | undefined,
): SessionState {
	if (running.has(id)) return "working";
	if (unread.has(id) && id !== currentId) return "unread";
	return "read";
}

/**
 * 用两次运行集算出新的未读集合：停留期间结束（上次在跑、这次不在跑）且不是当前会话的，
 * 记为未读；当前会话始终已读。
 */
export function nextUnreadSessions(
	previous: ReadonlySet<number>,
	next: ReadonlySet<number>,
	unread: readonly number[],
	currentId: number | undefined,
): readonly number[] {
	const result = new Set(unread);
	for (const id of previous) {
		if (!next.has(id) && id !== currentId) result.add(id);
	}
	if (currentId !== undefined) result.delete(currentId);
	return [...result].sort((left, right) => left - right);
}

/**
 * 丢掉已经没有对应会话的未读标记（删除），以及归档会话的标记（归档行不显示状态，
 * 取消归档后也不该突然冒出一个旧的未读点）。空白会话同理——它不可能跑过。
 */
export function pruneUnreadSessions(
	unread: readonly number[],
	conversations: readonly ConversationSummary[],
): readonly number[] {
	const keep = new Set(
		conversations
			.filter((conversation) => !isArchived(conversation) && !isBlank(conversation))
			.map((conversation) => conversation.id),
	);
	return unread.filter((id) => keep.has(id)).sort((left, right) => left - right);
}

/** 两个 id 列表是否一致（store 用它避免无变化时通知订阅者）。 */
export function sameSessionIds(left: readonly number[], right: readonly number[]): boolean {
	return left.length === right.length && left.every((id, index) => id === right[index]);
}
