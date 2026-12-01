/**
 * 侧栏会话状态单测（`src/store/session-status.ts`）。
 *
 * 三种状态的分派：运行中（服务端任务图）> 未读（停留期间看到运行→结束，且不是当前会话）> 已读。
 * 未读标记存 localStorage，这里用最小存储桩测读、写、裁剪与「打开即已读」。
 */

import { beforeEach, describe, expect, it } from "vitest";
import type { ConversationSummary } from "../src/api";
import {
	loadUnreadSessions,
	nextUnreadSessions,
	pruneUnreadSessions,
	sameSessionIds,
	saveUnreadSessions,
	sessionState,
} from "../src/store/session-status";

function installStorage(initial: Record<string, string> = {}): Map<string, string> {
	const map = new Map(Object.entries(initial));
	(globalThis as unknown as { localStorage: Storage }).localStorage = {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => void map.set(key, value),
		removeItem: (key: string) => void map.delete(key),
		clear: () => map.clear(),
		key: () => null,
		length: 0,
	} as Storage;
	return map;
}

function conversation(id: number, options: { archived?: boolean; title?: string | null } = {}): ConversationSummary {
	return {
		id,
		title: options.title === undefined ? `会话 ${id}` : options.title,
		...(options.archived === true ? { archived: true } : {}),
	};
}

beforeEach(() => {
	installStorage();
});

describe("未读标记的持久化", () => {
	it("读回正整数 id（去重升序）；脏值丢弃", () => {
		installStorage({ "stella-unread-sessions": JSON.stringify([3, 1, 3, 0, -2, "4", 2.5]) });
		expect(loadUnreadSessions()).toEqual([1, 3]);
	});

	it("不是数组 / 非法 JSON 时回落空集", () => {
		installStorage({ "stella-unread-sessions": "oops" });
		expect(loadUnreadSessions()).toEqual([]);
		installStorage({ "stella-unread-sessions": JSON.stringify({ id: 1 }) });
		expect(loadUnreadSessions()).toEqual([]);
	});

	it("空集直接删除键，非空写 JSON", () => {
		const map = installStorage();
		saveUnreadSessions([2, 1]);
		expect(map.get("stella-unread-sessions")).toBe("[2,1]");
		saveUnreadSessions([]);
		expect(map.has("stella-unread-sessions")).toBe(false);
	});
});

describe("三种状态", () => {
	const running = new Set([1, 2]);
	const unread = new Set([3, 4]);

	it("运行中优先于未读；当前打开的会话永远是已读", () => {
		expect(sessionState(1, running, unread, 3)).toBe("working");
		expect(sessionState(3, running, unread, 3)).toBe("read");
		expect(sessionState(4, running, unread, 3)).toBe("unread");
		expect(sessionState(9, running, unread, 3)).toBe("read");
	});

	it("没有当前会话时未读照常显示", () => {
		expect(sessionState(3, running, unread, undefined)).toBe("unread");
	});
});

describe("运行→结束时记未读", () => {
	it("只看结束的、非当前会话；已有未读保留并排序", () => {
		expect(
			nextUnreadSessions(new Set([1, 2]), new Set([2]), [5], 3),
		).toEqual([1, 5]);
	});

	it("当前会话结束时不算未读，还会清掉旧的误标", () => {
		expect(nextUnreadSessions(new Set([3]), new Set([]), [3, 7], 3)).toEqual([7]);
	});

	it("没有结束（集合不变）时不动未读", () => {
		expect(nextUnreadSessions(new Set([1, 2]), new Set([1, 2]), [5], 3)).toEqual([5]);
	});
});

describe("未读裁剪", () => {
	it("删掉已删除 / 已归档 / 空白会话的标记", () => {
		const conversations = [
			conversation(1),
			conversation(2, { archived: true }),
			conversation(3, { title: null }),
			conversation(4, { title: "   " }),
		];
		expect(pruneUnreadSessions([1, 2, 3, 4, 9], conversations)).toEqual([1]);
	});

	it("列表为空时全部丢弃", () => {
		expect(pruneUnreadSessions([1], [])).toEqual([]);
	});
});

describe("sameSessionIds", () => {
	it("顺序敏感、长度敏感", () => {
		expect(sameSessionIds([1, 2], [1, 2])).toBe(true);
		expect(sameSessionIds([1, 2], [2, 1])).toBe(false);
		expect(sameSessionIds([1], [1, 2])).toBe(false);
	});
});
