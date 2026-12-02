/**
 * 更新判定（`src/version.ts`）：只比较 Android versionCode，null / 相同 / 更旧都不算更新。
 */
import { describe, expect, it } from "vitest";
import { APP_VERSION_CODE, hasUpdate, type AndroidRelease } from "../src/version";

function release(versionCode: number, versionName = "0.2.0"): AndroidRelease {
	return {
		versionName,
		versionCode,
		sizeBytes: 1024,
		sha256: "abc",
		builtAt: "2026-01-01T00:00:00.000Z",
		downloadPath: "/api/app/android",
	};
}

describe("hasUpdate", () => {
	it("服务端 versionCode 更大才算更新", () => {
		expect(hasUpdate(release(APP_VERSION_CODE + 1))).toBe(true);
		expect(hasUpdate(release(APP_VERSION_CODE))).toBe(false);
		expect(hasUpdate(release(APP_VERSION_CODE - 1))).toBe(false);
	});

	it("没有清单时不提示更新", () => {
		expect(hasUpdate(null)).toBe(false);
		expect(hasUpdate(undefined)).toBe(false);
	});

	it("显式传入当前 versionCode 时以它为准", () => {
		expect(hasUpdate(release(5), 4)).toBe(true);
		expect(hasUpdate(release(4), 4)).toBe(false);
	});
});
