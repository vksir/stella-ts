/**
 * 思考强度的展示契约：七档顺序来自协议包，中文标签在 Web 侧统一。
 *
 * 面板与控制必需七档全部可点（服务端不做模型特判），所以这里也钉住
 * 「off 不是缺省、不显示成 —」这一点。
 */

import { describe, expect, it } from "vitest";
import { THINKING_LEVELS } from "@stella/protocol";
import { THINKING_LEVEL_LABEL, thinkingLevelLabel } from "../src/store/thinking";

describe("思考强度文案", () => {
	it("七档都有中文标签，顺序与协议包一致", () => {
		expect(Object.keys(THINKING_LEVEL_LABEL)).toEqual([...THINKING_LEVELS]);
		expect(THINKING_LEVELS.map((level) => thinkingLevelLabel(level))).toEqual([
			"关闭",
			"极低",
			"低",
			"中",
			"高",
			"极高",
			"最高",
		]);
	});

	it("off 是显式的关闭，不是「没设置」", () => {
		expect(thinkingLevelLabel("off")).toBe("关闭");
	});

	it("设置还没到（undefined / null）时显示占位，不抛错", () => {
		expect(thinkingLevelLabel(undefined)).toBe("—");
		expect(thinkingLevelLabel(null)).toBe("—");
	});
});
