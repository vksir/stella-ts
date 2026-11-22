/**
 * 技能行（`/skill:` 加载的技能）契约单测。
 *
 * 两件事必须钉住：
 * 1. `readSkillEntryData` 只认 `stella.skill` 条目，载荷缺字段也不能抛；
 * 2. `SkillBlock` 的 DOM 契约——一行折叠（`details` 默认不开）、类名与 style.css 对齐，
 *    正文只在点开后可见（与 thinking.test.ts 同一套路，renderToStaticMarkup 无需 jsdom）。
 */

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SKILL_ENTRY_KIND, readSkillEntryData } from "../src/api";
import { SkillCard } from "../src/ui/skill-block";
import { skillFromToolCall } from "../src/store/labels";

const BODY = "# B 站字幕\n\n做两件事：读字幕、登录。\n\n## 0. 准备\n\n```bash\nbili --version\n```\n";

describe("readSkillEntryData", () => {
	it("读 stella.skill 条目的名字、要求与正文", () => {
		const data = readSkillEntryData({ kind: SKILL_ENTRY_KIND, data: { name: "bilibili", request: "总结这条", body: BODY } });
		expect(data).toEqual({ name: "bilibili", request: "总结这条", body: BODY });
	});

	it("其他 kind 不按技能条目处理", () => {
		expect(readSkillEntryData({ kind: "pi.user", data: { name: "x", request: "", body: "" } })).toBeUndefined();
	});

	it("载荷缺字段时给空串，没有名字就当普通消息", () => {
		expect(readSkillEntryData({ kind: SKILL_ENTRY_KIND, data: { name: "bilibili" } })).toEqual({
			name: "bilibili",
			request: "",
			body: "",
		});
		expect(readSkillEntryData({ kind: SKILL_ENTRY_KIND, data: {} })).toBeUndefined();
		expect(readSkillEntryData({ kind: SKILL_ENTRY_KIND })).toBeUndefined();
	});
});

describe("SkillCard 静态标记", () => {
	const html = renderToStaticMarkup(createElement(SkillCard, { name: "bilibili", body: BODY }));

	it("和工具卡同一骨架，默认折叠", () => {
		expect(html).toContain('<details class="tool skill-card">');
		expect(html).not.toContain("open");
		expect(html).toContain('<span class="tool-label skill-card-kind">技能</span>');
		expect(html).toContain('<span class="skill-card-name">bilibili</span>');
	});

	it("摘要栏只有技能名：不带正文首行、不带字数", () => {
		expect(html).not.toContain("skill-preview");
		expect(html).not.toContain(" 字</span>");
		const summary = html.slice(0, html.indexOf('<div class="tool-body'));
		expect(summary).not.toContain("做两件事");
		expect(summary).not.toContain("bili --version");
	});

	it("正文在展开区里，默认不可见", () => {
		expect(html).toContain('<pre class="skill-card-text">');
		expect(html).toContain("bili --version");
	});

	it("正文读不到时给出占位，不留空白卡片", () => {
		const empty = renderToStaticMarkup(createElement(SkillCard, { name: "x", body: "" }));
		expect(empty).toContain("（正文未读到）");
	});
});

describe("skillFromToolCall", () => {
	it("read 读技能文件时识别出技能名（正反斜杠都认）", () => {
		expect(skillFromToolCall("read", { path: "D:/Code/x/server/skills/bilibili/SKILL.md" })).toBe("bilibili");
		expect(skillFromToolCall("read", { path: "D:\\Code\\x\\server\\skills\\bilibili\\SKILL.md" })).toBe("bilibili");
	});

	it("别的情况不当作技能：其它工具、非 SKILL.md、路径里没有 skills 段", () => {
		expect(skillFromToolCall("bash", { command: "cat skills/x/SKILL.md" })).toBeUndefined();
		expect(skillFromToolCall("read", { path: "server/skills/bilibili/README.md" })).toBeUndefined();
		expect(skillFromToolCall("read", { path: "src/SKILL.md" })).toBeUndefined();
		expect(skillFromToolCall("read", {})).toBeUndefined();
	});
});
