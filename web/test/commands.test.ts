/**
 * 斜杠指令表单测（`src/store/commands.ts`）。
 *
 * 规则要点：只有整条输入还是"指令名片段"时才弹菜单（出现空白即收起）；提交时只有
 * **已登记**的名字才被拦成本地动作，`/usr/bin/env` 这类正文照常发给模型。
 */

import { describe, expect, it } from "vitest";
import {
	availableCommands,
	COMMANDS,
	matchCommands,
	parseCommand,
	skillCommands,
	slashQuery,
	usageOf,
} from "../src/store/commands";

describe("slashQuery：何时弹指令菜单", () => {
	it("刚敲下 / 时片段为空（列出全部指令）", () => {
		expect(slashQuery("/")).toBe("");
	});

	it("指令名片段返回 / 之后的部分", () => {
		expect(slashQuery("/comp")).toBe("comp");
	});

	it("出现空白（进入参数区）即收起", () => {
		expect(slashQuery("/compact 保留工具结果")).toBeUndefined();
		expect(slashQuery("/compact\n第二行")).toBeUndefined();
	});

	it("正文里出现 / 不弹菜单", () => {
		expect(slashQuery("看看 /usr/bin")).toBeUndefined();
		expect(slashQuery("")).toBeUndefined();
	});
});

describe("matchCommands：过滤与排序", () => {
	it("空片段按传入顺序返回全部指令", () => {
		expect(matchCommands("", COMMANDS).map((spec) => spec.name)).toEqual(["compact", "new", "stop", "skill"]);
	});

	it("名字前缀命中排在最前", () => {
		expect(matchCommands("n").map((spec) => spec.name)).toEqual(["new"]);
		expect(matchCommands("co").map((spec) => spec.name)).toEqual(["compact"]);
	});

	it("描述命中也能找到（支持直接敲中文）", () => {
		expect(matchCommands("停止").map((spec) => spec.name)).toEqual(["stop"]);
	});

	it("无命中返回空", () => {
		expect(matchCommands("zzz")).toEqual([]);
	});
});

describe("availableCommands：菜单里出现哪些指令", () => {
	it("空闲时不列 /stop，也不列隐藏的 /skill", () => {
		expect(availableCommands({ busy: false }).map((spec) => spec.name)).toEqual(["compact", "new"]);
	});

	it("运行中列出 /stop", () => {
		expect(availableCommands({ busy: true }).map((spec) => spec.name)).toEqual(["compact", "new", "stop"]);
	});
});

describe("parseCommand：提交时拦截哪些输入", () => {
	it("无参指令 args 为空", () => {
		const parsed = parseCommand("/new");
		expect(parsed?.spec.name).toBe("new");
		expect(parsed?.args).toBe("");
	});

	it("带参指令保留参数原文（折叠多余空白）", () => {
		expect(parseCommand("/compact   保留工具结果 ")?.args).toBe("保留工具结果");
	});

	it("冒号参数与空格参数等价（/skill:名字 要求）", () => {
		expect(parseCommand("/skill:alpha 让它更简洁")?.args).toBe("alpha 让它更简洁");
		expect(parseCommand("/skill:alpha")?.args).toBe("alpha");
		expect(parseCommand("/skill alpha")?.args).toBe("alpha");
	});

	it("名字大小写不敏感", () => {
		expect(parseCommand("/Compact")?.spec.name).toBe("compact");
	});

	it("未登记的名字与路径不当指令（照常发给模型）", () => {
		expect(parseCommand("/usr/bin/env")).toBeUndefined();
		expect(parseCommand("/foo")).toBeUndefined();
		expect(parseCommand("hello")).toBeUndefined();
	});

	it("用法展示：没写参数占位就只显示指令名", () => {
		expect(usageOf({ name: "new", description: "" })).toBe("/new");
		expect(usageOf({ name: "compact", description: "" })).toBe("/compact");
		// 占位是可选的：将来真有需要展示的指令才写 args。
		expect(usageOf({ name: "demo", args: "[x]", description: "" })).toBe("/demo [x]");
	});
});

describe("skillCommands：逐技能候选", () => {
	const skills = [
		{ name: "skill-manage", description: "怎么加技能", disableModelInvocation: false },
		{ name: "hidden-one", description: "只手动", disableModelInvocation: true },
	];

	it("生成 /skill:<名字> 项，描述带「仅手动」标记", () => {
		const list = skillCommands(skills);
		expect(list.map((spec) => spec.name)).toEqual(["skill:skill-manage", "skill:hidden-one"]);
		expect(list[0]?.description).toBe("怎么加技能");
		expect(list[1]?.description).toBe("只手动（仅手动）");
		expect(usageOf(list[0]!)).toBe("/skill:skill-manage");
		expect(list.every((spec) => spec.args === undefined)).toBe(true);
	});

	it("敲 / 就列出技能（排在通用指令之后，顺序稳定）", () => {
		const all = [...availableCommands({ busy: false }), ...skillCommands(skills)];
		expect(matchCommands("", all).map((spec) => spec.name)).toEqual([
			"compact",
			"new",
			"skill:skill-manage",
			"skill:hidden-one",
		]);
		// 通用 `/skill` 已被逐技能项取代，不进菜单。
		expect(all.some((spec) => spec.name === "skill")).toBe(false);
	});

	it("技能名片段能命中（/man、/skill:skill）", () => {
		const all = [...COMMANDS, ...skillCommands(skills)];
		expect(matchCommands("man", all).map((spec) => spec.name)).toEqual(["skill:skill-manage"]);
		expect(matchCommands("skill:skill", all).map((spec) => spec.name)).toEqual(["skill:skill-manage"]);
	});

	it("/skill 片段列出全部技能（不含已隐藏的通用项）", () => {
		const all = [...availableCommands({ busy: false }), ...skillCommands(skills)];
		expect(matchCommands("skill", all).map((spec) => spec.name)).toEqual([
			"skill:skill-manage",
			"skill:hidden-one",
		]);
	});

	it("补全出的 /skill:<名字> 仍被 parseCommand 认成 skill 指令", () => {
		const parsed = parseCommand("/skill:skill-manage 写一个周报技能");
		expect(parsed?.spec.name).toBe("skill");
		expect(parsed?.args).toBe("skill-manage 写一个周报技能");
	});
});
