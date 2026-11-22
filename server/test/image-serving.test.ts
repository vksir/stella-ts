/**
 * `GET /api/fs/image`：把本机图片文件当响应体返回。
 *
 * 契约：只认图片扩展名与绝对路径；目录与只读失败都按 404；超出体积上限 413。
 * 对话里 `![说明](C:/x.png)` 靠它出图——模型只写路径，字节由网页自己取。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/api.js";
import { loadConfig } from "../src/config.js";
import { createStella, type Stella } from "../src/stella.js";

/** 1×1 透明 PNG。 */
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
	"base64",
);

describe("GET /api/fs/image", () => {
	let stella: Stella;
	let dataDir: string;
	let shotsDir: string;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "stella-test-"));
		shotsDir = await mkdtemp(join(tmpdir(), "stella-shots-"));
		const config = loadConfig({ STELLA_FAUX: "1", STELLA_DATA_DIR: dataDir });
		stella = await createStella(config, {});
	});

	afterEach(async () => {
		await stella.close();
		await rm(dataDir, { recursive: true, force: true });
		await rm(shotsDir, { recursive: true, force: true });
	});

	async function get(path: string): Promise<Response> {
		const app = createApp(stella);
		return app.request(`/api/fs/image?path=${encodeURIComponent(path)}`);
	}

	it("返回图片字节与 content-type", async () => {
		const file = join(shotsDir, "qr.png");
		await writeFile(file, PNG);
		const response = await get(file);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("image/png");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
	});

	it("相对路径与非图片扩展名都拒绝", async () => {
		expect((await get("qr.png")).status).toBe(400);
		const text = join(shotsDir, "note.txt");
		await writeFile(text, "hello");
		expect((await get(text)).status).toBe(400);
	});

	it("不存在、目录、空路径都不会 500", async () => {
		expect((await get(join(shotsDir, "missing.png"))).status).toBe(404);
		// 目录也可能带图片扩展名：按「不是文件」404。
		const folder = join(shotsDir, "folder.png");
		await mkdir(folder);
		expect((await get(folder)).status).toBe(404);
		const app = createApp(stella);
		expect((await app.request("/api/fs/image")).status).toBe(400);
	});
});
