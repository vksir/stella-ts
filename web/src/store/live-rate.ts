/**
 * 页脚实时速率：首字耗时 + 输出速率。
 *
 * 只量**当前这次生成**，从 SSE view 里的 `pi.live` 就地取数，不累计历史、不算会话平均：
 * - 首字：`pi.live.generation` 出现的那个 view 就是请求开始的时刻（pi-durable 在发请求前
 *   先提交它），第一个内容块到达就是首字。两个时刻都取自客户端时钟，不需要和服务端对表。
 * - 速率：最近 `RATE_WINDOW_MS` 的滑动窗口，窗口以最近一次 partial 到达为终点（避免两批提交
 *   之间无端跌落），满一个窗口没有新 token 则归零；不是「本次回答总字数 ÷ 总耗时」那种整段平均。
 * - 回答落定后不再更新，但把最后读数留在页脚（`settled: true`），不随后续提问/工具轮清掉；
 *   否则短回答的读数只存在一两秒，一眨眼就看不到。切会话/登出才清空。
 *
 * 流式期间拿不到 provider 的真实 token 数（usage 要等响应结束才完整），这里按字符估算：
 * ASCII 4 字符/token、CJK 1.5 字符/token，和主流分词器对中英混排的近似一致。因此展示的是
 * 估算速率，界面上用 tooltip 说明。
 */

import type { ContentBlock, LiveDoc, LiveGeneration, ModelMessage } from "../api";

/** 速率窗口：最近 2 秒，够抹平 100ms 一次的分片提交，又能跟上模型停顿时回落。 */
export const RATE_WINDOW_MS = 2_000;
/** 窗口短于这个长度不给速率：样本太少，数字只会乱跳。 */
export const RATE_MIN_SPAN_MS = 250;
/** 中途接入时用 partial 的服务端时间戳补首字：超出这个范围就当时钟偏差，不给值。 */
export const MAX_JOINED_FIRST_TOKEN_MS = 60_000;

/** 页脚要显示的两个实时读数；还没有可显示的值时对应字段缺省。 */
export interface LiveRate {
	/** 首字耗时：请求开始到第一个内容块到达（毫秒）。 */
	firstTokenMs?: number;
	/** 最近窗口内的输出速率（token/秒，按字符估算）。 */
	tokensPerSecond?: number;
	/** 已经落定：这是最近一次回答的读数（不再更新），不是正在生成中的实时值。 */
	settled?: boolean;
}

/** 一次采样：客户端收到 partial 的时刻与那一刻的累计 token 估算。 */
interface Sample {
	readonly at: number;
	readonly tokens: number;
}

/** 累计输出 token 估算：正文 + 思考 + 工具调用名与参数（都算模型输出）。 */
export function estimateStreamTokens(message: ModelMessage | undefined): number {
	const content = message?.content;
	if (!Array.isArray(content)) return 0;
	let tokens = 0;
	for (const block of content) {
		if (block.type === "text" && typeof block.text === "string") tokens += estimateTokens(block.text);
		else if (block.type === "thinking" && typeof block.thinking === "string") tokens += estimateTokens(block.thinking);
		else if (block.type === "toolCall") tokens += toolCallTokens(block);
	}
	return tokens;
}

function toolCallTokens(block: ContentBlock): number {
	let tokens = typeof block.name === "string" ? estimateTokens(block.name) : 0;
	if (block.arguments !== undefined) {
		try {
			tokens += estimateTokens(JSON.stringify(block.arguments));
		} catch {
			// 循环引用/非 JSON 的参数不可能来自 provider，防御性忽略
		}
	}
	return tokens;
}

/** 粗略 token 估算：ASCII 4 字符/token，CJK 约 1 token/1.5 字符。 */
export function estimateTokens(text: string): number {
	let ascii = 0;
	let wide = 0;
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		if (code < 0x2e80) ascii += 1;
		else wide += 1;
	}
	return Math.ceil(ascii / 4 + wide / 1.5);
}

/** 首字耗时：一秒以内用毫秒（`850ms`），再长用秒（`1.2s`）。 */
export function formatFirstToken(ms: number): string {
	const value = Math.max(0, ms);
	return value < 1000 ? `${Math.round(value)}ms` : `${(value / 1000).toFixed(1)}s`;
}

/** 输出速率：两位数以上取整，个位数保留一位小数（`42`、`3.4`、`10`）。 */
export function formatRate(tokensPerSecond: number): string {
	const value = Math.max(0, tokensPerSecond);
	return value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10);
}

/**
 * 一次生成的标识：同一运行里的每次请求是不同任务（`run.taskId` 换），
 * 重试则 `attempt` 递增。任一变化都说明「这是新的一次请求」，计时重新开始。
 */
function generationKey(live: LiveDoc, generation: LiveGeneration): string | undefined {
	const taskId = live.run?.taskId;
	if (taskId === undefined) return undefined; // 老/异常载荷没有任务 id：宁可不量，也不把两次请求接成一段
	return `${String(taskId)}:${generation.attempt ?? 0}`;
}

/**
 * 实时速率表：喂进每个 view 的 `pi.live`，按需读出当前读数。
 * 生成落定后保留最后一次读数（`settled: true`），让用户事后也能看到；
 * 不累计历史，切会话/登出时连同它一起清空。
 */
export class LiveRateMeter {
	private key: string | undefined;
	/** 这次请求开始的客户端时刻（收到 generation 但还没有正文的那个 view）。 */
	private startedAt = 0;
	private firstTokenMs: number | undefined;
	/** 最近一次见到的累计 token 估算。 */
	private tokens = 0;
	private samples: Sample[] = [];
	/** 中途接入（切会话/断线重连）：首字已经错过，不再给出首字耗时。 */
	private joinedLate = false;
	/** 最近一次生成落定时的读数：没有正在跑的生成时显示它。 */
	private last: LiveRate | undefined;

	/** 丢掉全部状态（切会话、登出、断线重建时调用）。 */
	reset(): void {
		this.clearActive();
		this.last = undefined;
	}

	/** 吃一个 view 的 `pi.live`；生成结束/进入工具轮时把当前读数留存下来。 */
	observe(live: LiveDoc | undefined, now: number): void {
		const generation = live?.run == null ? undefined : (live.generation ?? undefined);
		if (live === undefined || generation === undefined) {
			this.settle(now);
			return;
		}
		const key = generationKey(live, generation);
		if (key === undefined) {
			this.settle(now);
			return;
		}
		if (key !== this.key) {
			this.start(key, generation, now);
			return;
		}
		const message = generation.message;
		if (message === undefined) return;
		const content = message.content;
		if (!Array.isArray(content) || content.length === 0) return;
		// 第一个内容块（哪怕正文还是空串，如 text_start）就是首字。
		if (this.firstTokenMs === undefined && !this.joinedLate) {
			this.firstTokenMs = Math.max(0, now - this.startedAt);
		}
		const tokens = estimateStreamTokens(message);
		if (tokens <= this.tokens) return;
		this.tokens = tokens;
		const previous = this.samples[this.samples.length - 1];
		// 停了超过一个窗口：前面的样本对「现在」已无意义，从这次重新起算。
		if (previous === undefined || now - previous.at > RATE_WINDOW_MS) this.samples = [];
		this.samples.push({ at: now, tokens });
		const cutoff = now - RATE_WINDOW_MS;
		let keepFrom = 0;
		while (keepFrom + 1 < this.samples.length && this.samples[keepFrom + 1]!.at <= cutoff) keepFrom += 1;
		if (keepFrom > 0) this.samples = this.samples.slice(keepFrom);
	}

	/** 当前读数：有正在生成的就读它，否则给最近一次落定的那一组。 */
	read(now: number): LiveRate | undefined {
		return this.activeReading(now) ?? this.last;
	}

	/** 正在生成的这次请求的读数；没有生成或还无可显示值时 undefined。 */
	private activeReading(now: number): LiveRate | undefined {
		if (this.key === undefined) return undefined;
		const rate = this.rateAt(now);
		if (this.firstTokenMs === undefined && rate === undefined) return undefined;
		return {
			...(this.firstTokenMs === undefined ? {} : { firstTokenMs: this.firstTokenMs }),
			...(rate === undefined ? {} : { tokensPerSecond: rate }),
		};
	}

	/** 生成结束/进入工具轮：把最后读数定格，等下一条回答替换。 */
	private settle(now: number): void {
		if (this.key === undefined) return;
		const reading = this.activeReading(now);
		if (reading !== undefined) this.last = { ...reading, settled: true };
		this.clearActive();
	}

	private clearActive(): void {
		this.key = undefined;
		this.startedAt = 0;
		this.firstTokenMs = undefined;
		this.tokens = 0;
		this.samples = [];
		this.joinedLate = false;
	}

	private start(key: string, generation: LiveGeneration, now: number): void {
		this.clearActive();
		this.key = key;
		this.startedAt = now;
		// 第一个 view 就已经有内容：这是中途接入（重连/切到正在跑的会话）。
		// 首字已经错过，就用 partial 上服务端打的请求开始时间补一个（同机/时钟同步时可靠）。
		const message = generation.message;
		this.joinedLate = message !== undefined && Array.isArray(message.content) && message.content.length > 0;
		if (message === undefined || !this.joinedLate) return;
		this.tokens = estimateStreamTokens(message);
		this.samples = [{ at: now, tokens: this.tokens }];
		const requestStart = message.timestamp;
		const elapsed = typeof requestStart === "number" ? now - requestStart : Number.NaN;
		// 时钟偏差过大时不编造：宁可只显示速率。
		if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= MAX_JOINED_FIRST_TOKEN_MS) {
			this.firstTokenMs = Math.round(elapsed);
		}
	}

	/** 窗口速率：以最近一次采样为窗口终点，停满一个窗口后归零（不是整段回答的平均）。 */
	private rateAt(now: number): number | undefined {
		const samples = this.samples;
		if (samples.length < 2) return undefined;
		const last = samples[samples.length - 1]!;
		// 用「最近一次采样」作终点而不是当前时间：partial 提交可能每几百毫秒一批，
		// 拿 now 会让数字在两批之间无端跌落。确实停了（满一个窗口没有新 token）才是 0。
		if (now - last.at > RATE_WINDOW_MS) return 0;
		const windowStart = last.at - RATE_WINDOW_MS;
		let base = samples[0]!;
		for (const sample of samples) {
			if (sample.at > windowStart) break;
			base = sample;
		}
		const span = last.at - base.at;
		if (span < RATE_MIN_SPAN_MS) return undefined;
		const delta = Math.max(0, last.tokens - base.tokens);
		return delta / (span / 1000);
	}
}
