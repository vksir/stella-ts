/**
 * 会话元数据：标题、创建时间与最近活动时间。
 *
 * pi-durable 的 `ConversationRecord` 只有 id 与归属关系，不含标题、创建时间，也没有删除会话的
 * API（Harness/Conversation/Tx/Storage 各层都没有）。因此元数据按 README「Your Own State」
 * 用会话级文档自持，与条目同一事务落盘（SQLite 下随会话一起持久化，重启后完好）。
 *
 * 隐藏的两种语义：
 * - 归档（`archived`）：可恢复的收起。列表默认不显示，取消归档后回到原位；数据完整保留。
 * - 删除（`deleted`）：永久隐藏。pi-durable 1.5.0 无法移除已创建的会话记录，所以删除是
 *   宿主层 tombstone：`conversation.abort()` 停掉运行并撤回排队输入，再把 `deleted` 置真，
 *   列表永久过滤；数据仍在存储中，但不再提供恢复入口。
 */
import { defineDoc } from "@earendil-works/pi-durable";

/** 会话标题的最大长度（GLOSSARY「会话标题」：首条用户消息截断约 30 字符）。 */
const TITLE_MAX_LENGTH = 30;

/** 会话元数据（满足 pi-durable `JsonObject` 约束，带索引签名）。 */
export interface ConversationMeta {
	/** 创建时间（epoch 毫秒）。旧数据（票 01 时代）缺失时为 0，列表按缺失处理。 */
	createdAt: number;
	/** 最近活动时间（epoch 毫秒）：提交消息、回答落定时更新；旧数据缺失时回落 createdAt。 */
	updatedAt: number;
	/** 会话标题；首条用户消息发出前为 null，前端显示占位名。 */
	title: string | null;
	/** 删除标记（tombstone）：置真后永久从列表隐藏，不提供恢复入口。数据不物理删除。 */
	deleted: boolean;
	/** 归档标记：置真后从默认列表收起，取消归档即可恢复。与永久隐藏的 `deleted` 区分。 */
	archived: boolean;
	/** 创建时选择的预设 id（只用于显示；能力已解析进 `pi.agent`，首轮后锁定）。 */
	preset: string | null;
	[key: string]: number | string | null | boolean;
}

/** 会话级元数据文档：每次变更都存完整基（元数据极小，重放无意义）。 */
export const ConversationMeta = defineDoc<ConversationMeta>({
	kind: "stella.meta",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ createdAt: 0, updatedAt: 0, title: null, deleted: false, archived: false, preset: null }),
	checkpointWhen: () => true,
});

/** 新会话元数据的初值（创建会话的同一 commit 写入）。 */
export function initialConversationMeta(): ConversationMeta {
	const now = Date.now();
	return { createdAt: now, updatedAt: now, title: null, deleted: false, archived: false, preset: null };
}

/** 把会话的最近活动时间推到当前时刻（列表按它分组与排序）。 */
export function touchConversation(meta: ConversationMeta): void {
	meta.updatedAt = Date.now();
}

/**
 * 空白会话：尚未发出首条用户消息（标题未生成）。
 * 空白不算真正的会话；侧栏不列，新建会话时优先复用它。
 */
export function isBlankConversationMeta(meta: Pick<ConversationMeta, "title">): boolean {
	return meta.title === null || meta.title.trim().length === 0;
}

/** 首条用户消息截断为会话标题：按码点取前 30 字符，截断时补省略号。 */
export function truncateTitle(content: string): string {
	const trimmed = content.trim();
	const chars = Array.from(trimmed);
	if (chars.length <= TITLE_MAX_LENGTH) return trimmed;
	return `${chars.slice(0, TITLE_MAX_LENGTH).join("")}…`;
}
