/**
 * hero 空态单测（`src/store/hero-empty.ts`）。
 *
 * 规则：打开着会话、且确实没有内容时，才进 hero（欢迎页 + 居中输入卡）。
 * 关键是「首帧已到」——切换会话时转写一定是空的，若把它当成空，界面会先闪一帧
 * 「今天，想做点什么？」再换成目标会话；目标本身是已知空白会话时不必等首帧，
 * 新建会话因此立刻进 hero。
 */

import { describe, expect, it } from "vitest";
import { isHeroEmpty, type HeroEmptyInput } from "../src/store/hero-empty";

/** 缺省：打开了会话、首帧已到、确实没有内容。 */
function input(patch: Partial<HeroEmptyInput> = {}): HeroEmptyInput {
	return {
		conversationId: 7,
		frameArrived: true,
		knownBlank: false,
		busy: false,
		entries: 0,
		queued: 0,
		failed: false,
		...patch,
	};
}

describe("hero 空态：确实没有内容", () => {
	it("打开的会话首帧已到且为空：进 hero", () => {
		expect(isHeroEmpty(input())).toBe(true);
	});

	it("没有打开任何会话：不进 hero（空白态由 Welcome 的「新会话」分支负责）", () => {
		expect(isHeroEmpty(input({ conversationId: undefined }))).toBe(false);
	});

	it("有内容 / 有排队 / 正在跑 / 上一轮失败：都不进 hero", () => {
		expect(isHeroEmpty(input({ entries: 3 }))).toBe(false);
		expect(isHeroEmpty(input({ queued: 1 }))).toBe(false);
		expect(isHeroEmpty(input({ busy: true }))).toBe(false);
		expect(isHeroEmpty(input({ failed: true }))).toBe(false);
	});
});

describe("hero 空态：首帧还没到（切换会话）", () => {
	it("切到有历史的会话：首帧前不进 hero（否则先闪一帧欢迎页）", () => {
		expect(isHeroEmpty(input({ frameArrived: false }))).toBe(false);
	});

	it("切到已知的空白会话：不等首帧，立刻进 hero（新建会话不闪空白对话页）", () => {
		expect(isHeroEmpty(input({ frameArrived: false, knownBlank: true }))).toBe(true);
	});

	it("已知空白但不巧是运行中：仍不进 hero", () => {
		expect(isHeroEmpty(input({ frameArrived: false, knownBlank: true, busy: true }))).toBe(false);
	});

	it("首帧到达后一律按内容判定（空白会话依旧是 hero）", () => {
		expect(isHeroEmpty(input({ frameArrived: true, knownBlank: true }))).toBe(true);
		expect(isHeroEmpty(input({ frameArrived: true, knownBlank: true, entries: 2 }))).toBe(false);
	});
});
