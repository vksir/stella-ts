/**
 * 会话筛选中枢单测（`src/store/session-filter.ts`）。
 *
 * 侧栏的「隐藏 / 显示 / 仅看已归档」与搜索都走这里：筛选只影响显示，不改变数据；
 * 搜索跟随当前归档范围，已归档会话不可打开（firstOpenable 跳过它们）。
 * 空白会话（未发首条消息）不算会话：不显示、不计数、不参与搜索，新建时优先复用。
 */

import { describe, expect, it } from "vitest";
import type { ConversationSummary } from "../src/api";
import {
	archivedCount,
	filterSessions,
	firstOpenable,
	isBlank,
	normalizeArchiveFilter,
	reusableBlank,
	sessionTitle,
	visibleInFilter,
} from "../src/store/session-filter";

function conversation(
	id: number,
	title: string | null,
	updatedAt: number,
	archived = false,
	preset: string | null = "standard",
): ConversationSummary {
	return { id, title, updatedAt, createdAt: updatedAt - 1_000, preset, ...(archived ? { archived } : {}) };
}

const older = conversation(1, "整理冰箱清单", 100);
const newer = conversation(2, "写一封道歉邮件", 300);
const archivedOlder = conversation(3, "上个月的旅行计划", 200, true);
const archivedNewer = conversation(4, "已完成的旧任务", 400, true);
/** 标题缺失 = 空白会话（服务端 blank: true 的等价数据）。 */
const blankNewer = conversation(5, null, 500);
const blankArchived = { ...conversation(6, null, 600, true), blank: true };
const all = [older, newer, archivedOlder, archivedNewer, blankNewer, blankArchived];

describe("归档范围", () => {
	it("hide（缺省）只显示未归档，并按最近活动倒序", () => {
		expect(filterSessions(all, "", "hide").map((item) => item.id)).toEqual([2, 1]);
	});

	it("show 显示全部（归档行保留原来的时间位置）", () => {
		expect(filterSessions(all, "", "show").map((item) => item.id)).toEqual([4, 2, 3, 1]);
	});

	it("only 只显示已归档", () => {
		expect(filterSessions(all, "", "only").map((item) => item.id)).toEqual([4, 3]);
	});

	it("visibleInFilter 只判断归档范围（空白由 filterSessions 统一剔除）", () => {
		expect(visibleInFilter(archivedOlder, "hide")).toBe(false);
		expect(visibleInFilter(archivedOlder, "show")).toBe(true);
		expect(visibleInFilter(archivedOlder, "only")).toBe(true);
		expect(visibleInFilter(older, "only")).toBe(false);
	});

	it("archivedCount 统计全部已归档会话（不受当前筛选影响，空白不计）", () => {
		expect(archivedCount(all)).toBe(2);
		expect(archivedCount([])).toBe(0);
	});
});

describe("空白会话不算会话", () => {
	it("标题为空或显式 blank 都判定为空白", () => {
		expect(isBlank(blankNewer)).toBe(true);
		expect(isBlank(conversation(7, "  ", 700))).toBe(true);
		expect(isBlank({ ...newer, blank: true })).toBe(true);
		expect(isBlank(newer)).toBe(false);
	});

	it("任何归档范围都不显示空白会话", () => {
		for (const filter of ["hide", "show", "only"] as const) {
			expect(filterSessions(all, "", filter).map((item) => item.id)).not.toContain(5);
			expect(filterSessions(all, "", filter).map((item) => item.id)).not.toContain(6);
		}
	});

	it("搜索「新会话」也搜不到空白会话", () => {
		expect(sessionTitle(blankNewer)).toBe("新会话");
		expect(filterSessions([blankNewer], "新会话", "hide")).toEqual([]);
	});
});

describe("搜索跟随归档范围", () => {
	it("hide 下搜不到已归档会话", () => {
		expect(filterSessions(all, "旅行", "hide")).toEqual([]);
		expect(filterSessions(all, "旅行", "only").map((item) => item.id)).toEqual([3]);
	});

	it("show 下两种会话都能搜到，并保持最近活动排序", () => {
		expect(filterSessions(all, "任务", "show").map((item) => item.id)).toEqual([4]);
		expect(filterSessions(all, "邮件", "show").map((item) => item.id)).toEqual([2]);
	});

	it("大小写不敏感且忽略首尾空白", () => {
		const english = conversation(9, "Review PR", 500);
		expect(filterSessions([english], "  review  ", "hide").map((item) => item.id)).toEqual([9]);
	});
});

describe("复用空白会话（新会话按钮）", () => {
	it("默认复用最近活动的未归档空白", () => {
		const olderBlank = conversation(10, null, 150);
		expect(reusableBlank([olderBlank, blankNewer], undefined)?.id).toBe(5);
	});

	it("预设不同的空白不复用（换了新会话预设时才建新壳）", () => {
		const readonlyBlank = conversation(11, null, 800, false, "readonly");
		expect(reusableBlank([readonlyBlank], "standard")).toBeUndefined();
		expect(reusableBlank([readonlyBlank], "readonly")?.id).toBe(11);
	});

	it("空白没有记录预设时（旧数据）可以复用", () => {
		const legacyBlank = conversation(12, null, 800, false, null);
		expect(reusableBlank([legacyBlank], "standard")?.id).toBe(12);
	});

	it("已归档的空白不复用，已归档的普通会话也不复用", () => {
		expect(reusableBlank([blankArchived, archivedNewer], "standard")).toBeUndefined();
	});

	it("没有空白时返回 undefined（调用方创建新会话）", () => {
		expect(reusableBlank([older, newer], "standard")).toBeUndefined();
	});
});

describe("打开会话的落点", () => {
	it("firstOpenable 优先真正的会话，即使空白更近", () => {
		expect(firstOpenable([blankNewer, older])?.id).toBe(1);
	});

	it("只有空白时回到最近的空白（复用同一草稿）", () => {
		expect(firstOpenable([conversation(13, null, 900), blankNewer])?.id).toBe(13);
	});

	it("全部归档时没有可打开的会话（不自动新建）", () => {
		expect(firstOpenable([archivedOlder, archivedNewer, blankArchived])).toBeUndefined();
	});

	it("空列表返回 undefined", () => {
		expect(firstOpenable([])).toBeUndefined();
	});
});

describe("本地偏好归一化", () => {
	it("合法值原样保留", () => {
		expect(normalizeArchiveFilter("show")).toBe("show");
		expect(normalizeArchiveFilter("only")).toBe("only");
		expect(normalizeArchiveFilter("hide")).toBe("hide");
	});

	it("缺失或脏值回落 hide（旧版 localStorage 不会带出奇怪状态）", () => {
		expect(normalizeArchiveFilter(null)).toBe("hide");
		expect(normalizeArchiveFilter(undefined)).toBe("hide");
		expect(normalizeArchiveFilter("archived")).toBe("hide");
		expect(normalizeArchiveFilter("")).toBe("hide");
	});
});
