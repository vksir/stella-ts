/**
 * 旧版模型收藏的迁移解析（`src/store/model-favorites.ts`）。
 *
 * 升级后收藏改存服务端；浏览器里已有的 `stella.model-favorites` 只在首次加载时
 * 读取一次，读出的值必须干净（形状、去重、去空白），脏值不能让启动报错。
 */
import { describe, expect, it } from "vitest";
import { readLegacyFavorites, sameFavorites } from "../src/store/model-favorites";

describe("旧版收藏迁移解析", () => {
	it("去空白、去重、丢弃不合 provider/modelId 形状的条目", () => {
		const raw = JSON.stringify([
			" faux/faux-2 ",
			"faux/faux-1",
			"faux/faux-2",
			"bad",
			"faux/",
			"/faux-1",
			"",
			3,
			null,
			"openrouter/anthropic/claude-x",
		]);
		expect(readLegacyFavorites(() => raw)).toEqual([
			"faux/faux-2",
			"faux/faux-1",
			"openrouter/anthropic/claude-x",
		]);
	});

	it("没有键、坏 JSON、非数组都回落空数组", () => {
		expect(readLegacyFavorites(() => null)).toEqual([]);
		expect(readLegacyFavorites(() => "{ not json")).toEqual([]);
		expect(readLegacyFavorites(() => JSON.stringify({ a: 1 }))).toEqual([]);
		expect(readLegacyFavorites(() => "null")).toEqual([]);
	});

	it("读 localStorage 抛错时回落空数组（隐私模式）", () => {
		expect(
			readLegacyFavorites(() => {
				throw new Error("denied");
			}),
		).toEqual([]);
	});
});

describe("收藏列表比较", () => {
	it("顺序不同也算不同", () => {
		expect(sameFavorites(["a/x", "b/y"], ["a/x", "b/y"])).toBe(true);
		expect(sameFavorites(["a/x", "b/y"], ["b/y", "a/x"])).toBe(false);
		expect(sameFavorites([], [])).toBe(true);
		expect(sameFavorites(["a/x"], [])).toBe(false);
	});
});
