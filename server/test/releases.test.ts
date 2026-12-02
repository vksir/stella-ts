/**
 * `GET /api/app/info` 与 `GET /api/app/android`：安卓版清单与 APK 下载。
 *
 * 契约：目录里没有清单时 android 为 null、下载 404（不是错误）；清单不合法（路径穿越、
 * 非 APK、缺文件）同样按「没有可下载版本」处理；下载响应带版本头与附件文件名。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/api.js";
import { loadConfig } from "../src/config.js";
import { readAndroidRelease } from "../src/releases.js";
import { createStella, type Stella } from "../src/stella.js";

const APK = Buffer.from("fake-apk-bytes-for-test");

describe("客户端版本与安卓下载", () => {
	let stella: Stella;
	let dataDir: string;
	let downloadsDir: string;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "stella-test-"));
		downloadsDir = await mkdtemp(join(tmpdir(), "stella-downloads-"));
		const config = loadConfig({
			STELLA_FAUX: "1",
			STELLA_DATA_DIR: dataDir,
			STELLA_DOWNLOADS_DIR: downloadsDir,
		});
		stella = await createStella(config, {});
	});

	afterEach(async () => {
		await stella.close();
		await rm(dataDir, { recursive: true, force: true });
		await rm(downloadsDir, { recursive: true, force: true });
	});

	async function writeRelease(manifest: unknown, file: string = "stella-android.apk"): Promise<void> {
		const dir = join(downloadsDir, "android");
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, file), APK);
		await writeFile(join(dir, "latest.json"), JSON.stringify(manifest));
	}

	function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
		return {
			versionName: "0.2.0",
			versionCode: 2,
			fileName: "stella-android.apk",
			sha256: "abc123",
			builtAt: "2026-01-01T00:00:00.000Z",
			...overrides,
		};
	}

	it("info 返回服务端版本与安卓清单；没有 APK 时 android 为 null", async () => {
		const app = createApp(stella);
		const empty = await app.request("/api/app/info");
		expect(empty.status).toBe(200);
		const emptyBody = (await empty.json()) as { version: string; android: unknown };
		expect(emptyBody.version).toMatch(/^\d+\.\d+\.\d+/);
		expect(emptyBody.android).toBeNull();
		expect((await app.request("/api/app/android")).status).toBe(404);

		await writeRelease(manifest());
		const response = await app.request("/api/app/info");
		const body = (await response.json()) as {
			version: string;
			android: Record<string, unknown>;
		};
		expect(body.android).toMatchObject({
			versionName: "0.2.0",
			versionCode: 2,
			sizeBytes: APK.length,
			sha256: "abc123",
			downloadPath: "/api/app/android",
		});
	});

	it("APK 按附件返回，带版本头", async () => {
		await writeRelease(manifest());
		const app = createApp(stella);
		const response = await app.request("/api/app/android");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("application/vnd.android.package-archive");
		expect(response.headers.get("content-disposition")).toBe('attachment; filename="stella-0.2.0.apk"');
		expect(response.headers.get("x-stella-version-code")).toBe("2");
		expect(Buffer.from(await response.arrayBuffer()).equals(APK)).toBe(true);
	});

	it("清单不合法时不暴露目录：路径穿越 / 非 apk / 缺文件都按未提供处理", async () => {
		await writeRelease(manifest({ fileName: "../secret.apk" }));
		const app = createApp(stella);
		expect(((await (await app.request("/api/app/info")).json()) as { android: unknown }).android).toBeNull();

		await writeRelease(manifest({ fileName: "readme.txt" }));
		expect(((await (await app.request("/api/app/info")).json()) as { android: unknown }).android).toBeNull();

		await writeRelease(manifest({ fileName: "missing.apk" }));
		expect(((await (await app.request("/api/app/info")).json()) as { android: unknown }).android).toBeNull();

		await writeRelease(manifest({ versionCode: 0 }));
		expect(((await (await app.request("/api/app/info")).json()) as { android: unknown }).android).toBeNull();
	});

	it("readAndroidRelease 只认 android 子目录", () => {
		expect(readAndroidRelease(downloadsDir)).toBeUndefined();
	});
});
