/**
 * 消息框架（状态行 / 操作行）契约单测。
 *
 * 外观骨架照 dsh：消息底部一条常显操作行——复制只有一个图标，token 是
 * 「图标 + 紧凑用量」而不是代码 chip，时间在用户消息开头、助手消息末尾，
 * 没有「已完成 · N 秒」与「收起」。
 * 静态渲染只能验证「它们落在哪一行」，类名由 chat.css 样式化，
 * 改名不会报错、只会静默丢样式，所以这里钉住 DOM 契约。
 */

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AssistantNode, RunningRow, StreamingNode } from "../src/ui/ChatFlow";

const TODAY = (() => {
	const d = new Date();
	d.setHours(11, 4, 0, 0);
	return d.getTime();
})();

const assistant = (props: Partial<Parameters<typeof AssistantNode>[0]> = {}): string =>
	renderToStaticMarkup(
		createElement(AssistantNode, {
			text: "两次 bash 都执行完了。",
			calls: [],
			reveal: true,
			timestamp: TODAY,
			tokens: 3300,
			...props,
		}),
	);

describe("已落定的助手消息", () => {
	it("静息不挂号：没有消息头、预设名、角色名与头部时间", () => {
		const markup = assistant();
		expect(markup).not.toContain("msg-head");
		expect(markup).not.toContain("msg-id");
		expect(markup).not.toContain("msg-name");
		expect(markup).not.toContain("回答</span>");
		expect(markup).not.toContain("标准");
	});

	it("轮次末尾的操作行：复制只有图标，token 是图标 + 用量，时间在末尾", () => {
		const markup = assistant({ finale: true });
		expect(markup).toContain('<div class="msg-actions" data-clock="end">');
		expect(markup).toContain('aria-label="复制消息"');
		expect(markup).not.toContain("<span>复制</span>");
		expect(markup).not.toContain("引用");
		expect(markup).toContain('<span class="msg-tokens" title="本条回答消耗 3,300 token">');
		expect(markup).toContain("<span>消耗 3.3K</span>");
		// 不再有「已完成 · N 秒」的用时状态与收起按钮
		expect(markup).not.toContain("已完成");
		expect(markup).not.toContain("收起");
		expect(markup).not.toContain("msg-aux");
		// 时间是操作行最后一个元素（助手 clock=end）
		expect(markup).toMatch(/<span class="msg-stamp">11:04<\/span><\/div>/);
	});

	it("时间跨天时带上日期，跨年时带上年份", () => {
		const past = new Date(2020, 2, 5, 8, 7).getTime();
		expect(assistant({ timestamp: past, finale: true })).toContain(
			'<span class="msg-stamp">2020年3月5日 08:07</span>',
		);
	});

	it("轮次中间的正文不挂操作行（复制 / token / 时间只属于收尾）", () => {
		const markup = assistant();
		expect(markup).not.toContain("msg-actions");
		expect(markup).not.toContain("msg-tokens");
		expect(markup).not.toContain("msg-stamp");
	});

	it("中断的回答标明「已中断」", () => {
		expect(assistant({ aborted: true })).toContain('<span class="msg-stopped">已中断</span>');
	});

	it("没有 token / 时间时不留空元信息", () => {
		const markup = assistant({ timestamp: undefined, tokens: undefined, finale: true });
		expect(markup).not.toContain("msg-tokens");
		expect(markup).not.toContain("msg-stamp");
	});

	it("收尾回答带 data-finale，普通中间回答不带", () => {
		expect(assistant({ finale: true })).toContain('data-finale="true"');
		expect(assistant()).not.toContain("data-finale");
	});

	it("轮次末尾提供分支入口：复制之后、token 之前", () => {
		const markup = assistant({ finale: true, entryId: 42 });
		expect(markup).toContain('aria-label="从这一轮分支出新会话"');
		expect(markup).toContain('title="从这一轮分支出新会话"');
		// 复制 → 分支 → token：分支贴着复制放，不挤在时间旁边。
		expect(markup).toMatch(/aria-label="复制消息".*aria-label="从这一轮分支出新会话".*msg-tokens/);
	});

	it("中间回答与中断回答不提供分支入口", () => {
		// finale 才是一整轮的末尾；被中断的轮次不完整。
		expect(assistant({ entryId: 42 })).not.toContain("从这一轮分支出新会话");
		expect(assistant({ aborted: true, entryId: 42 })).not.toContain("从这一轮分支出新会话");
	});
});

describe("流式回答", () => {
	const streaming = (text: string, thinking?: string): string =>
		renderToStaticMarkup(createElement(StreamingNode, thinking === undefined ? { text } : { text, thinking }));

	it("流式节点自己不带状态行：状态统一在流水末尾，思考框展开也不会跑到上方", () => {
		const markup = streaming("正在写。", "先想一下。");
		expect(markup).not.toContain("msg-status");
		expect(markup).not.toContain("msg-head");
		expect(markup).toContain('<details class="thinking" open="">');
		// 这里只放内容，状态在 RunningRow
		expect(markup).not.toContain("正在回答");
		expect(markup).not.toContain("正在思考");
		expect(markup).not.toContain("msg-actions");
	});

	it("正文还没出来时不摆占位文案", () => {
		const markup = streaming("", "嗯。");
		expect(markup).not.toContain("flow-placeholder");
		expect(markup).not.toContain("正在组织语言");
	});
});

describe("运行状态行", () => {
	it("只有一种文案：少女发呆中（整轮计时，不指向具体某一步）", () => {
		const markup = renderToStaticMarkup(createElement(RunningRow, {}));
		expect(markup).toContain("少女发呆中");
		expect(markup).not.toContain("正在思考");
		expect(markup).not.toContain("正在回答");
		expect(markup).not.toContain("正在运行");
	});
});
