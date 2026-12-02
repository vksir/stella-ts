/**
 * 页脚实时速率那一格的 DOM 契约：`首字 0.8s · 42 tok/s`。
 *
 * 数字本身由 live-rate.test.ts 钉住，这里只看展示：首字/速率各自缺失时不留下空段，
 * data-* 带原始数值（E2E 用它断言区间），tooltip 只说读数的含义，不解释算法。
 */

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveRateReading } from "../src/ui/Composer";

const html = (rate: Parameters<typeof LiveRateReading>[0]["rate"]): string =>
	renderToStaticMarkup(createElement(LiveRateReading, { rate }));

describe("页脚实时速率", () => {
	it("首字与速率同时在场：一个 pill 里两段读数", () => {
		const markup = html({ firstTokenMs: 850, tokensPerSecond: 42.4 });
		expect(markup).toContain('id="live-rate"');
		expect(markup).toContain('class="usage-pill usage-pill-live has-rate"');
		expect(markup).toContain('<span class="usage-live-first">首字 850ms</span>');
		expect(markup).toContain('<span class="usage-live-rate">42 tok/s</span>');
		expect(markup).toContain('data-first-token="850"');
		expect(markup).toContain('data-tokens-per-second="42.4"');
		// tooltip 只说两个读数是什么，不写按字符估算之类的实现细节
		expect(markup).toContain("从发送到出现第一个字");
		expect(markup).toContain("最近 2 秒的输出速度");
		expect(markup).not.toContain("按字符估算");
	});

	it("刚出首字、速率还没到：只显示首字", () => {
		const markup = html({ firstTokenMs: 1_234 });
		expect(markup).toContain("首字 1.2s");
		// 手机上只有 has-rate 才隐藏首字：这阶段要能看到它
		expect(markup).not.toContain("has-rate");
		expect(markup).not.toContain("tok/s");
		expect(markup).not.toContain("data-tokens-per-second");
	});

	it("中途接入（首字已错过）：只显示速率，不凭空编首字", () => {
		const markup = html({ tokensPerSecond: 3.14 });
		expect(markup).toContain('<span class="usage-live-rate">3.1 tok/s</span>');
		expect(markup).toContain("has-rate");
		expect(markup).not.toContain("首字");
		expect(markup).not.toContain("data-first-token");
	});

	it("已落定：同一组数字留着，标明是「最近一次回答」", () => {
		const markup = html({ firstTokenMs: 1_100, tokensPerSecond: 28.2, settled: true });
		expect(markup).toContain('data-settled="true"');
		expect(markup).toContain("最近一次回答");
		expect(markup).toContain("首字 1.1s");
		expect(markup).toContain("28 tok/s");
	});
});
