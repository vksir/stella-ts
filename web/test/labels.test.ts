/**
 * 文案与摘要单测（`src/store/labels.ts`）。
 *
 * 这些函数决定"失败时用户看到什么"和"工具行摘要显示什么"，属于产品文案契约。
 * 它们被 store 与组件共用，一旦被改动（少一种 reason、少一个工具名分支）不容易在
 * 人工点测中发现，所以用测试钉住。
 */

import { describe, expect, it } from "vitest";
import { failureCardText, noticeForEntry, stoppedText, summarizeToolCall } from "../src/store/labels";

describe("失败卡片文案", () => {
	it("每种已知失败原因都有独立中文说明", () => {
		const reasons = [
			"model_error",
			"no_model",
			"faulted",
			"interrupted",
			"restart_limit",
			"orphaned",
			"turn_limit",
			"nothing_to_answer",
		];
		const texts = reasons.map((reason) => failureCardText(reason, undefined));
		// 每条都以「本次」开头并是可读中文，不落进兜底分支
		for (const [index, text] of texts.entries()) {
			expect(text, reasons[index]).toMatch(/^本次/);
			expect(text, reasons[index]).not.toContain("原因：");
			expect(text, reasons[index]).toMatch(/。$/);
		}
		// 互不相同（没有两个原因共用同一句文案）
		expect(new Set(texts).size).toBe(reasons.length);
	});

	it("未知原因走兜底并带上原因名", () => {
		const text = failureCardText("some_new_reason", undefined);
		expect(text).toContain("本次回答失败");
		expect(text).toContain("some_new_reason");
	});

	it("缺省原因不报错（显示未知）", () => {
		expect(failureCardText(undefined, undefined)).toContain("未知");
	});

	it("有错误详情时追加 detail，空白 detail 视为没有", () => {
		expect(failureCardText("model_error", "HTTP 429")).toContain("错误详情：HTTP 429");
		expect(failureCardText("model_error", "   ")).toBe("本次回答失败：模型请求出错。");
		expect(failureCardText("model_error", "")).toBe("本次回答失败：模型请求出错。");
	});

	it("停止文案说明已生成部分保留", () => {
		expect(stoppedText()).toContain("已停止");
		expect(stoppedText()).toContain("已保留");
	});
});

describe("工具调用摘要", () => {
	it("bash 多行命令合并成一行（首行往往只剩 `python -c \"`，没有信息量）", () => {
		expect(summarizeToolCall("bash", { command: "ls -la" })).toBe("ls -la");
		expect(summarizeToolCall("bash", { command: "pwd\nwhoami" })).toBe("pwd whoami");
		expect(
			summarizeToolCall("bash", { command: 'cd /x && python -c "\nimport json\nprint(1)\n' }),
		).toBe('cd /x && python -c " import json print(1)');
	});

	it("read 取 path", () => {
		expect(summarizeToolCall("read", { path: "src/main.ts" })).toBe("src/main.ts");
	});

	it("write 带写入字数", () => {
		expect(summarizeToolCall("write", { path: "a.txt", content: "12345" })).toBe("a.txt（写入 5 字）");
	});

	it("edit 带替换前后字数", () => {
		expect(summarizeToolCall("edit", { path: "a.txt", oldText: "ab", newText: "cde" })).toBe(
			"a.txt（替换 2 字 → 3 字）",
		);
	});

	it("未知工具无字符串参数时回落 JSON 一行", () => {
		expect(summarizeToolCall("custom_tool", { a: 1 })).toBe('{"a":1}');
	});

	it("codemode 取脚本首个非空行", () => {
		expect(summarizeToolCall("codemode", { code: "\nconst x = await tools.read({path:'a'})" })).toBe(
			"const x = await tools.read({path:'a'})",
		);
		// 全是空白 → 退化为字数提示，不显示空白行
		expect(summarizeToolCall("codemode", { code: "   \n\n  " })).toBe("（脚本 7 字）");
	});

	it("长命令不在数据层按固定字数截断（显示长度交给 CSS 按宽度省略）", () => {
		const long = `cd /app/skills/bilibili && python -c "import json, sys"`;
		const summary = summarizeToolCall("bash", { command: long });
		expect(summary).toBe(long);
		// 多行合并成一行，连续空白折叠
		expect(summarizeToolCall("bash", { command: "pwd\n   whoami  " })).toBe("pwd whoami");
		expect(summarizeToolCall("bash", { command: "a    b" })).toBe("a b");
	});

	it("荒谬超长参数仍有上限，避免把整段内容塞进摘要", () => {
		const summary = summarizeToolCall("bash", { command: "x".repeat(1000) });
		expect(summary.length).toBe(401);
		expect(summary.endsWith("…")).toBe(true);
	});

	it("subagent 取 task 首行", () => {
		expect(summarizeToolCall("subagent", { task: "调研 X 方案的可行性\n并给出结论" })).toBe(
			"调研 X 方案的可行性",
		);
	});

	it("未知工具优先挑像主语的字符串参数，而不是整段 JSON", () => {
		expect(summarizeToolCall("some_tool", { query: "关键词", other: 1 })).toBe("关键词");
		expect(summarizeToolCall("some_tool", { url: "https://example.com" })).toBe("https://example.com");
		// 没有可读字符串时才回落 JSON
		expect(summarizeToolCall("some_tool", { n: 3, flag: true })).toBe('{"n":3,"flag":true}');
	});

	it("120 字命令不再被数据层截断（旧版在 80 字处切掉，宽屏也只显示一半）", () => {
		const long = "x".repeat(120);
		expect(summarizeToolCall("bash", { command: long })).toBe(long);
	});

	it("参数缺失或类型不符不抛错", () => {
		expect(summarizeToolCall("bash", {})).toBe("");
		expect(summarizeToolCall("read", { path: 42 })).toBe("");
		expect(summarizeToolCall("write", { path: "p", content: null })).toBe("p（写入 0 字）");
	});
});

describe("非对话条目的通知行（压缩 / 重置 / 自定义）", () => {
	it("压缩成功是中性通知，不是错误卡片", () => {
		const notice = noticeForEntry("pi.compaction", "<summary>早前讨论了 UI 配色</summary>", "manual");
		expect(notice.label).toBe("上下文已压缩（manual）");
		// 剥掉 pi-durable 加的 <summary> 包装
		expect(notice.detail).toBe("早前讨论了 UI 配色");
	});

	it("压缩无摘要文本时只显示标题", () => {
		const notice = noticeForEntry("pi.compaction", "   ");
		expect(notice.label).toBe("上下文已压缩");
		expect(notice.detail).toBeUndefined();
	});

	it("重置显示固定文案", () => {
		expect(noticeForEntry("pi.reset", "").label).toBe("上下文已重置");
	});

	it("未知类型仍可显示（用 kind 作标题，正文作详情）", () => {
		const notice = noticeForEntry("pi.custom-thing", "一些内容");
		expect(notice.label).toBe("（pi.custom-thing）");
		expect(notice.detail).toBe("一些内容");
	});
});
