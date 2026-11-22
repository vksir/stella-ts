/**
 * 平台能力兜底单测（`src/platform.ts`）。
 *
 * 关键场景：**明文 HTTP** 下面（非安全上下文）`crypto.randomUUID` 与 `navigator.clipboard` 都不存在，
 * 而开发时走 localhost（安全上下文）一切正常——这些用例把「缺失」显式造出来。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText, newRequestId } from "../src/platform";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("请求 ID", () => {
	it("有 crypto.randomUUID 时直接用它", () => {
		vi.stubGlobal("crypto", { randomUUID: () => "来自-randomUUID" });
		expect(newRequestId()).toBe("来自-randomUUID");
	});

	it("只有 getRandomValues 时（明文 HTTP）自己拼 UUID v4", () => {
		vi.stubGlobal("crypto", {
			getRandomValues: <T extends Uint8Array>(array: T): T => {
				for (let i = 0; i < array.length; i += 1) array[i] = (i * 37) % 256;
				return array;
			},
		});
		const id = newRequestId();
		expect(id).toMatch(UUID_V4);
		expect(newRequestId()).toBe(id);
	});

	it("连 getRandomValues 都没有时仍能产出合法且不重复的 ID", () => {
		vi.stubGlobal("crypto", undefined);
		const first = newRequestId();
		const second = newRequestId();
		expect(first).toMatch(UUID_V4);
		expect(second).toMatch(UUID_V4);
		expect(first).not.toBe(second);
	});

	it("没有 crypto 全局对象也不抛", () => {
		vi.stubGlobal("crypto", undefined);
		expect(() => newRequestId()).not.toThrow();
	});
});

type FakeArea = {
	value: string;
	style: { position: string; top: string; opacity: string };
	setAttribute: (name: string, value: string) => void;
	select: () => void;
	remove: () => void;
};

function installDocument(execCommand: (command: string) => boolean): FakeArea {
	const area: FakeArea = {
		value: "",
		style: { position: "", top: "", opacity: "" },
		setAttribute: () => undefined,
		select: () => undefined,
		remove: () => undefined,
	};
	vi.stubGlobal("document", {
		createElement: () => area,
		body: { appendChild: () => area },
		execCommand,
	});
	return area;
}

describe("复制文本", () => {
	it("有 navigator.clipboard 时走异步剪贴板", async () => {
		const writeText = vi.fn(async () => undefined);
		vi.stubGlobal("navigator", { clipboard: { writeText } });
		await copyText("你好");
		expect(writeText).toHaveBeenCalledWith("你好");
	});

	it("明文 HTTP 没有 clipboard 时退回 execCommand，并且用完移除临时节点", async () => {
		const remove = vi.fn();
		const area = installDocument(() => true);
		area.remove = remove;
		vi.stubGlobal("navigator", {});
		await copyText("要复制的代码");
		expect(area.value).toBe("要复制的代码");
		expect(remove).toHaveBeenCalledOnce();
	});

	it("execCommand 返回 false 时 reject，临时节点仍被移除", async () => {
		const remove = vi.fn();
		const area = installDocument(() => false);
		area.remove = remove;
		vi.stubGlobal("navigator", {});
		await expect(copyText("x")).rejects.toThrow(/拒绝/);
		expect(remove).toHaveBeenCalledOnce();
	});

	it("连 document 都没有时给出明确错误", async () => {
		vi.stubGlobal("navigator", {});
		vi.stubGlobal("document", undefined);
		await expect(copyText("x")).rejects.toThrow(/不支持复制/);
	});
});
