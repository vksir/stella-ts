/**
 * hero 空态的判定（纯函数：store 用它派生快照，单测直接钉规则）。
 *
 * hero 空态 = 「打开着一个会话，而它确实没有内容」——欢迎页 + 居中的输入卡。
 * 关键是「首帧已到」这一条：切换会话时转写一定是空的，但那只是还没加载，
 * 不代表目标会话没有内容；把它当成空，界面就会先闪一帧「今天，想做点什么？」
 * 再换成目标会话。
 *
 * 例外：目标本身就是已知的空白会话（还没发出首条消息）时不必等首帧——它确定没有
 * 内容。有了这条，新建会话立刻进 hero，不会先闪一下空的对话页。
 */

/** 派生 hero 空态需要的输入（字段都是 publish 一次拍里已经算好的）。 */
export interface HeroEmptyInput {
	/** 当前打开的会话 id；没有打开任何会话时 undefined。 */
	conversationId: number | undefined;
	/** 当前会话的首帧是否已到（切换会话后、首帧到达前为 false）。 */
	frameArrived: boolean;
	/** 目标会话是否已知是空白会话（列表里 blank / 标题为空）。 */
	knownBlank: boolean;
	/** 有没有正在跑的运行。 */
	busy: boolean;
	/** 转写里的条目数。 */
	entries: number;
	/** 队列条里的待发项数。 */
	queued: number;
	/** 上一轮是否失败了（失败有错误卡片，不算空）。 */
	failed: boolean;
}

export function isHeroEmpty(input: HeroEmptyInput): boolean {
	const { conversationId, frameArrived, knownBlank, busy, entries, queued, failed } = input;
	if (conversationId === undefined) return false;
	if (busy || entries > 0 || queued > 0 || failed) return false;
	// 首帧没到之前只有「目标确定是空白」才允许进空态。
	return frameArrived || knownBlank;
}
