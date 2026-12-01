/**
 * 输入框键盘语义单测（`src/ui/Composer.tsx` 的 `isComposingEvent` 与 `enterIntent`）。
 *
 * 背景一：中文/日文/韩文输入法在选词时按 Enter 是"确认候选"，不是提交。修复前
 * 应用层的 onKeyDown 无条件发送，导致用户敲拼音按回车时把半截内容发出去
 * （实测：`isComposing: true` 的 Enter 仍会把消息发走）。这里把判定规则钉住。
 *
 * 背景二：手机软键盘的回车是「换行键」，应用层不再把它当提交；桌面鼠标/触控板
 * 上仍是 Enter 发送。两套行为都钉在这里。
 */

import { describe, expect, it } from "vitest";
import { enterIntent, isComposingEvent } from "../src/ui/composer-keys";

function keyEvent(init: { isComposing?: boolean; keyCode?: number; key?: string }) {
	return {
		key: init.key ?? "Enter",
		keyCode: init.keyCode ?? 0,
		nativeEvent: { isComposing: init.isComposing } as KeyboardEvent & { isComposing?: boolean },
	} as never;
}

describe("输入法组合期间的键盘判定", () => {
	it("isComposing=true 视为组合中（不发送）", () => {
		expect(isComposingEvent(keyEvent({ isComposing: true }))).toBe(true);
	});

	it("keyCode 229 视为组合中（Safari 老版本兜底）", () => {
		expect(isComposingEvent(keyEvent({ keyCode: 229 }))).toBe(true);
	});

	it("普通 Enter 不算组合（正常发送）", () => {
		expect(isComposingEvent(keyEvent({ isComposing: false, keyCode: 13 }))).toBe(false);
	});

	it("isComposing 缺失（浏览器不填）时不阻断", () => {
		expect(isComposingEvent(keyEvent({ keyCode: 13 }))).toBe(false);
	});
});

describe("Enter 的落点：桌面 vs 触屏软键盘", () => {
	it("桌面：Enter 提交（主投递方式）", () => {
		expect(enterIntent({}, false)).toBe("primary");
	});

	it("桌面：Shift+Enter 换行", () => {
		expect(enterIntent({ shiftKey: true }, false)).toBe("newline");
	});

	it("桌面：Ctrl/Cmd+Enter 换一种投递方式提交", () => {
		expect(enterIntent({ ctrlKey: true }, false)).toBe("alternate");
		expect(enterIntent({ metaKey: true }, false)).toBe("alternate");
	});

	it("触屏：Enter 只换行，不提交", () => {
		expect(enterIntent({}, true)).toBe("newline");
	});

	it("触屏：Shift+Enter 仍换行", () => {
		expect(enterIntent({ shiftKey: true }, true)).toBe("newline");
	});

	it("触屏外接键盘：Ctrl/Cmd+Enter 仍可提交", () => {
		expect(enterIntent({ ctrlKey: true }, true)).toBe("alternate");
		expect(enterIntent({ metaKey: true }, true)).toBe("alternate");
	});
});
