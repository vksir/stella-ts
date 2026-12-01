/**
 * 页脚实时速率：首字耗时与输出速率都只量**当前这次生成**。
 *
 * 锁四件事：
 * 1. 首字从「generation 出现」量到「第一个内容块到达」，不依赖服务端时钟；
 * 2. 速率取最近 2 秒的滑动窗口，模型停顿时回落到 0，不是整段回答的平均；
 * 3. 每次请求（run.taskId 或 attempt 变化）重新计时；中途接入不给首字；
 * 4. token 估算覆盖正文、思考与工具调用参数。
 */

import { describe, expect, it } from "vitest";
import type { LiveDoc } from "../src/api";
import {
	LiveRateMeter,
	estimateStreamTokens,
	formatFirstToken,
	formatRate,
} from "../src/store/live-rate";

interface Step {
	taskId?: number;
	attempt?: number;
	/** undefined = 还没有 partial（请求刚开始）；字符串（含空串）= 已有内容块。 */
	text?: string;
	thinking?: string;
}

function live({ taskId = 7, attempt = 1, text, thinking }: Step): LiveDoc {
	const content = [
		...(thinking === undefined ? [] : [{ type: "thinking", thinking }]),
		...(text === undefined ? [] : [{ type: "text", text }]),
	];
	return {
		run: { taskId, first: 1 },
		generation: {
			attempt,
			...(content.length === 0 ? {} : { message: { role: "assistant", content } }),
		},
	};
}

describe("实时速率", () => {
	it("首字 = generation 出现到第一个内容块的间隔，空正文的 text_start 也算", () => {
		const meter = new LiveRateMeter();
		meter.observe(live({}), 1_000);
		// 请求刚开始：还没有任何可显示的数字
		expect(meter.read(1_000)).toBeUndefined();
		meter.observe(live({ text: "" }), 1_300);
		expect(meter.read(1_300)).toEqual({ firstTokenMs: 300 });
	});

	it("速率取最近 2 秒窗口；分批提交之间不跌落，停满一个窗口才归零", () => {
		const meter = new LiveRateMeter();
		meter.observe(live({}), 0);
		meter.observe(live({ text: "a".repeat(400) }), 1_000); // 100 token
		meter.observe(live({ text: "a".repeat(800) }), 2_000); // 200 token
		expect(meter.read(2_000)).toEqual({ firstTokenMs: 1_000, tokensPerSecond: 100 });
		// 下一批 partial 还没到：数字保持，不拿当前时间把窗口硬拉长
		expect(meter.read(3_000).tokensPerSecond).toBe(100);
		// 满一个窗口没有新 token：读数归零而不是停在旧值
		expect(meter.read(4_500).tokensPerSecond).toBe(0);
	});

	it("样本跨度太短时不给速率，避免个位毫秒的抖动被放大", () => {
		const meter = new LiveRateMeter();
		meter.observe(live({}), 0);
		meter.observe(live({ text: "a".repeat(400) }), 1_000); // 100 token
		meter.observe(live({ text: "a".repeat(408) }), 1_100); // 102 token
		expect(meter.read(1_100).tokensPerSecond).toBeUndefined();
		meter.observe(live({ text: "a".repeat(432) }), 1_400); // 108 token
		expect(meter.read(1_400).tokensPerSecond).toBeCloseTo(8 / 0.4, 5);
	});

	it("中途接入（切会话/断线重连）不给首字，只从接入后的增长算速率", () => {
		const meter = new LiveRateMeter();
		meter.observe(live({ text: "a".repeat(400) }), 5_000);
		expect(meter.read(5_000)).toBeUndefined();
		meter.observe(live({ text: "a".repeat(800) }), 6_000);
		expect(meter.read(6_000)).toEqual({ tokensPerSecond: 100 });
	});

	it("中途接入但 partial 带请求开始时间：用服务端时间戳补首字；时钟偏差过大就不编", () => {
		const message = { role: "assistant", content: [{ type: "text", text: "a".repeat(400) }], timestamp: 4_500 };
		const meter = new LiveRateMeter();
		meter.observe({ run: { taskId: 3 }, generation: { attempt: 1, message } }, 5_000);
		expect(meter.read(5_000)).toEqual({ firstTokenMs: 500 });

		const skewed = new LiveRateMeter();
		skewed.observe({ run: { taskId: 4 }, generation: { attempt: 1, message: { ...message, timestamp: 6_000 } } }, 5_000);
		expect(skewed.read(5_000)).toBeUndefined();
	});

	it("新一次请求（工具轮之后的生成、重试）重新计时", () => {
		const meter = new LiveRateMeter();
		meter.observe(live({}), 0);
		meter.observe(live({ text: "a".repeat(400) }), 500);
		meter.observe(live({ text: "a".repeat(800) }), 1_000);
		expect(meter.read(1_000).tokensPerSecond).toBeGreaterThan(0);

		// 新生成：run.taskId 换、attempt 从 1 重新开始
		const next: LiveDoc = { run: { taskId: 9, first: 1 }, generation: { attempt: 1 } };
		meter.observe(next, 2_000);
		expect(meter.read(2_000)).toBeUndefined();
		meter.observe({ ...next, generation: { attempt: 1, message: { role: "assistant", content: [{ type: "text", text: "b" }] } } }, 2_400);
		expect(meter.read(2_400)).toEqual({ firstTokenMs: 400 });
	});

	it("重试（attempt 递增）也重新计时", () => {
		const meter = new LiveRateMeter();
		meter.observe(live({}), 0);
		meter.observe(live({ text: "a".repeat(400) }), 1_000);
		meter.observe(live({ attempt: 2 }), 9_000);
		expect(meter.read(9_000)).toBeUndefined();
	});

	it("停很久之后重新出字：不把停顿前的时间算进窗口", () => {
		const meter = new LiveRateMeter();
		meter.observe(live({}), 0);
		meter.observe(live({ text: "a".repeat(400) }), 1_000);
		meter.observe(live({ text: "a".repeat(800) }), 2_000);
		meter.observe(live({ text: "a".repeat(1_200) }), 9_000);
		expect(meter.read(9_000).tokensPerSecond).toBeUndefined();
		meter.observe(live({ text: "a".repeat(1_600) }), 9_500);
		expect(meter.read(9_500).tokensPerSecond).toBeCloseTo(100 / 0.5, 5);
	});

	it("运行结束后保留最近一次读数（settled），切会话才清空", () => {
		const meter = new LiveRateMeter();
		meter.observe(live({}), 0);
		meter.observe(live({ text: "abcd" }), 500);
		expect(meter.read(500)).toEqual({ firstTokenMs: 500 });
		meter.observe({ run: null }, 600);
		// 回答太短、速率还没算出来：至少把首字留住
		expect(meter.read(60_000)).toEqual({ firstTokenMs: 500, settled: true });
		meter.reset();
		expect(meter.read(60_000)).toBeUndefined();
	});

	it("工具轮（有 run、没有 generation）也定格上一次读数", () => {
		const meter = new LiveRateMeter();
		meter.observe(live({}), 0);
		meter.observe(live({ text: "a".repeat(400) }), 1_000);
		meter.observe(live({ text: "a".repeat(800) }), 2_000);
		expect(meter.read(2_000).tokensPerSecond).toBe(100);
		meter.observe({ run: { taskId: 7, first: 1 }, tools: [] }, 2_100);
		expect(meter.read(2_100)).toEqual({ firstTokenMs: 1_000, tokensPerSecond: 100, settled: true });
	});

	it("下一次生成开始后、首字到之前：仍显示上一次的读数；首字一到就换成本次的", () => {
		const meter = new LiveRateMeter();
		meter.observe(live({}), 0);
		meter.observe(live({ text: "a".repeat(400) }), 1_000);
		meter.observe(live({ text: "a".repeat(800) }), 2_000);
		meter.observe(live({}), 3_000); // 第二轮请求开始（新的 taskId/attempt 也行）
		meter.observe({ run: null }, 3_100);
		const previous = meter.read(3_100);
		expect(previous).toEqual({ firstTokenMs: 1_000, tokensPerSecond: 100, settled: true });

		meter.observe(live({ taskId: 9 }), 9_000);
		expect(meter.read(9_500)).toEqual(previous);
		meter.observe(live({ taskId: 9, text: "b" }), 9_600);
		expect(meter.read(9_600)).toEqual({ firstTokenMs: 600 });
	});
});

describe("token 估算与格式", () => {
	it("正文、思考、工具调用参数都算输出", () => {
		const content = [
			{ type: "text", text: "abcd" },
			{ type: "thinking", thinking: "abcd" },
			{ type: "toolCall", name: "bash", arguments: { command: "echo hi" } },
		];
		const total = estimateStreamTokens({ role: "assistant", content });
		const argsOnly = estimateStreamTokens({ role: "assistant", content: [content[2]!] });
		expect(total).toBe(2 + argsOnly);
		expect(total).toBeGreaterThan(2);
	});

	it("CJK 按 1.5 字符/token，ASCII 按 4 字符/token", () => {
		expect(estimateStreamTokens({ role: "assistant", content: [{ type: "text", text: "abcd" }] })).toBe(1);
		expect(estimateStreamTokens({ role: "assistant", content: [{ type: "text", text: "你好" }] })).toBe(2);
		expect(estimateStreamTokens({ role: "assistant", content: [{ type: "text", text: "a你" }] })).toBe(1);
	});

	it("首字：一秒内用毫秒，再长用秒", () => {
		expect(formatFirstToken(0)).toBe("0ms");
		expect(formatFirstToken(850)).toBe("850ms");
		expect(formatFirstToken(999)).toBe("999ms");
		expect(formatFirstToken(1_000)).toBe("1.0s");
		expect(formatFirstToken(1_234)).toBe("1.2s");
	});

	it("速率：两位数以上取整，个位数一位小数", () => {
		expect(formatRate(42.4)).toBe("42");
		expect(formatRate(9.96)).toBe("10");
		expect(formatRate(3.14)).toBe("3.1");
		expect(formatRate(-1)).toBe("0");
	});
});
