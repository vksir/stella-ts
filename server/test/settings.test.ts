/**
 * 运行配置：解析、合并、失败回退。热更新的 fs.watch 只做接线，实际重读逻辑直接测 reload()。
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	DEFAULT_MAX_TURNS,
	DEFAULT_RUNTIME_CONFIG,
	StellaSettingsStore,
	resolveRuntimeConfig,
} from "../src/settings.js";

describe("运行配置解析", () => {
	it("空/非法配置回落到内置默认值", () => {
		expect(resolveRuntimeConfig(undefined)).toEqual(DEFAULT_RUNTIME_CONFIG);
		expect(resolveRuntimeConfig(null)).toEqual(DEFAULT_RUNTIME_CONFIG);
		expect(resolveRuntimeConfig("nope")).toEqual(DEFAULT_RUNTIME_CONFIG);
	});

	it("settings 与 defaultMaxTurns 覆盖默认值，stream 逐字段合并", () => {
		const config = resolveRuntimeConfig({
			defaultMaxTurns: 7,
			settings: { stream: { timeoutMs: 5 }, retry: { maxRetries: 1 } },
		});
		expect(config.defaultMaxTurns).toBe(7);
		expect(config.settings.stream?.timeoutMs).toBe(5);
		expect(config.settings.retry).toEqual({ maxRetries: 1 });
	});

	it("内置 standard 始终存在；文件同名预设整体覆盖，非法预设与未知默认值回落", () => {
		const config = resolveRuntimeConfig({
			defaultPreset: "nope",
			presets: [
				{ id: "readonly", name: "只读", tools: ["read"], maxTurns: 5 },
				{ id: "Bad Id", tools: ["read"] },
				{ id: "standard", name: "自定义标准" },
			],
		});
		expect(config.defaultPreset).toBe("standard");
		const ids = config.presets.map((preset) => preset.id);
		expect(ids).toContain("standard");
		expect(ids).toContain("readonly");
		expect(ids).not.toContain("Bad Id");
		expect(config.presets.find((preset) => preset.id === "standard")?.name).toBe("自定义标准");
		expect(config.presets.find((preset) => preset.id === "readonly")?.maxTurns).toBe(5);
	});

	it("defaultMaxTurns 非法时回落 128", () => {
		for (const value of [0, -1, 1.5, "8", null]) {
			expect(resolveRuntimeConfig({ defaultMaxTurns: value }).defaultMaxTurns).toBe(DEFAULT_MAX_TURNS);
		}
	});

	it("预设 thinkingLevel：合法值保留，非法值只忽略该字段", () => {
		const config = resolveRuntimeConfig({
			presets: [
				{ id: "low", name: "低思考", thinkingLevel: "low" },
				{ id: "max", name: "最高思考", thinkingLevel: "max" },
				{ id: "bad", name: "非法思考", thinkingLevel: "extreme", tools: ["read"] },
				{ id: "stringy", name: "字符串", thinkingLevel: 3 },
			],
		});
		expect(config.presets.find((preset) => preset.id === "low")?.thinkingLevel).toBe("low");
		expect(config.presets.find((preset) => preset.id === "max")?.thinkingLevel).toBe("max");
		// 非法值不拖垮整个预设：预设仍生效，只是没有 thinkingLevel 字段。
		const bad = config.presets.find((preset) => preset.id === "bad");
		expect(bad).toBeDefined();
		expect(bad?.tools).toEqual(["read"]);
		expect(bad !== undefined && "thinkingLevel" in bad).toBe(false);
		const stringy = config.presets.find((preset) => preset.id === "stringy");
		expect(stringy).toBeDefined();
		expect(stringy !== undefined && "thinkingLevel" in stringy).toBe(false);
	});

	it("内置 standard 默认 medium，且与 DEFAULT_RUNTIME_CONFIG 一致", () => {
		expect(DEFAULT_RUNTIME_CONFIG.presets[0]?.thinkingLevel).toBe("medium");
		expect(resolveRuntimeConfig(undefined).presets[0]?.thinkingLevel).toBe("medium");
	});

	it("favoriteModels：trim、去重、丢弃不合 provider/modelId 形状的条目", () => {
		expect(resolveRuntimeConfig(undefined).favoriteModels).toEqual([]);
		const config = resolveRuntimeConfig({
			favoriteModels: [" faux/faux-2 ", "faux/faux-1", "bad", "faux/", "/faux-1", "", 3, "faux/faux-2"],
		});
		expect(config.favoriteModels).toEqual(["faux/faux-2", "faux/faux-1"]);
		expect(resolveRuntimeConfig({ favoriteModels: "nope" }).favoriteModels).toEqual([]);
	});
});

describe("配置存储：读取与失败回退", () => {
	let dir: string;
	let path: string;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "stella-config-"));
		path = join(dir, "stella.config.json");
	});

	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("文件不存在时保持默认值", () => {
		const store = new StellaSettingsStore(path);
		store.load();
		expect(store.runtime).toEqual(DEFAULT_RUNTIME_CONFIG);
		store.stop();
	});

	it("读到新值后生效；解析失败保留上一份", async () => {
		await writeFile(path, JSON.stringify({ defaultMaxTurns: 9 }), "utf8");
		const store = new StellaSettingsStore(path);
		store.load();
		expect(store.runtime.defaultMaxTurns).toBe(9);

		await writeFile(path, "{ not json", "utf8");
		expect(store.reload()).toBe(false);
		expect(store.runtime.defaultMaxTurns).toBe(9);

		await writeFile(path, JSON.stringify({ defaultMaxTurns: 11 }), "utf8");
		expect(store.reload()).toBe(true);
		expect(store.runtime.defaultMaxTurns).toBe(11);
		store.stop();
	});

	it("updateFavoriteModels 写回 favoriteModels，保留文件里的其他字段", async () => {
		await writeFile(path, JSON.stringify({ defaultMaxTurns: 9, favoriteModels: ["old/x"] }), "utf8");
		const store = new StellaSettingsStore(path);
		store.load();
		expect(store.runtime.favoriteModels).toEqual(["old/x"]);

		expect(store.updateFavoriteModels(["faux/faux-2", "faux/faux-1"])).toBe(true);
		expect(store.runtime.favoriteModels).toEqual(["faux/faux-2", "faux/faux-1"]);

		const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
		expect(raw.defaultMaxTurns).toBe(9);
		expect(raw.favoriteModels).toEqual(["faux/faux-2", "faux/faux-1"]);
		store.stop();
	});
});
