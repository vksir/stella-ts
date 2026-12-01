import { describe, expect, it } from "vitest";
import { formatRelativeTime, normalizeBaseUrl } from "../src/platform";

describe("normalizeBaseUrl", () => {
	it("无协议时补 https", () => {
		expect(normalizeBaseUrl("stella.example.com")).toBe("https://stella.example.com");
	});

	it("显式 http 保留（局域网调试）", () => {
		expect(normalizeBaseUrl("http://192.168.1.5:5810")).toBe("http://192.168.1.5:5810");
	});

	it("去掉尾斜杠与空白", () => {
		expect(normalizeBaseUrl("  https://a.example.com///  ")).toBe("https://a.example.com");
	});

	it("空串保持空串", () => {
		expect(normalizeBaseUrl("   ")).toBe("");
	});
});

describe("formatRelativeTime", () => {
	it("今天的显示时分", () => {
		const now = new Date();
		const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 5).getTime();
		expect(formatRelativeTime(at)).toBe("09:05");
	});

	it("昨天的显示「昨天」", () => {
		const now = new Date();
		const at = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - 86_400_000;
		expect(formatRelativeTime(at)).toBe("昨天");
	});

	it("无值时不显示", () => {
		expect(formatRelativeTime(undefined)).toBe("");
	});
});
