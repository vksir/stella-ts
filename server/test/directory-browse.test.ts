/**
 * 服务端目录探测：工作目录选择器的路径发现契约。
 *
 * 选择器必须列服务端文件系统（远程部署时浏览器看不到服务端路径），所以这里锁的是
 * HTTP 契约与几个关键策略：只返回目录、隐藏项带标记、绝对路径限定、中文错误提示、
 * 新建目录与截断标记。
 */
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api.js";
import { loadConfig } from "../src/config.js";
import { createStella, type Stella } from "../src/stella.js";
import { fullyQualifiedPath, listDirectories, type DirectoryListing } from "../src/directories.js";

describe("服务端目录探测", () => {
	let dataDir: string;
	let browseDir: string;
	let stella: Stella;
	let app: ReturnType<typeof createApp>;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "stella-fs-data-"));
		browseDir = await mkdtemp(join(tmpdir(), "stella-fs-browse-"));
		await Promise.all([
			mkdir(join(browseDir, "alpha")),
			mkdir(join(browseDir, "beta")),
			mkdir(join(browseDir, ".hidden")),
			writeFile(join(browseDir, "note.txt"), "不是目录"),
		]);
		const config = loadConfig({ STELLA_FAUX: "1", STELLA_DATA_DIR: dataDir });
		stella = await createStella(config, {});
		app = createApp(stella);
	});

	afterEach(async () => {
		await stella.close();
		await rm(dataDir, { recursive: true, force: true });
		await rm(browseDir, { recursive: true, force: true });
	});

	async function list(path?: string): Promise<Response> {
		const query = path === undefined ? "" : `?path=${encodeURIComponent(path)}`;
		return await app.request(`/api/fs/directories${query}`);
	}

	async function create(path: string, name: string): Promise<Response> {
		return await app.request("/api/fs/directories", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ path, name }),
		});
	}

	async function readListing(response: Response): Promise<DirectoryListing> {
		expect(response.status).toBe(200);
		return (await response.json()) as DirectoryListing;
	}

	it("列出一级子目录：只含目录、隐藏项带标记、父级与面包屑完整", async () => {
		const body = await readListing(await list(browseDir));
		const names = body.entries.map((entry) => entry.name);

		expect(body.path).toBe(resolve(browseDir));
		expect(names).toContain("alpha");
		expect(names).toContain("beta");
		expect(names).toContain(".hidden");
		expect(names).not.toContain("note.txt");
		expect(body.entries.find((entry) => entry.name === ".hidden")?.hidden).toBe(true);
		expect(body.entries.find((entry) => entry.name === "alpha")?.hidden).toBe(false);
		// 路径由服务端拼好，客户端不需要自己拼分隔符。
		expect(body.entries.find((entry) => entry.name === "alpha")?.path).toBe(join(resolve(browseDir), "alpha"));
		// 名字排序稳定（与实现使用同一个比较器）。
		for (let index = 1; index < names.length; index += 1) {
			expect(names[index - 1]!.localeCompare(names[index]!)).toBeLessThanOrEqual(0);
		}
		expect(body.parent).toBe(dirname(resolve(browseDir)));
		expect(body.crumbs.at(-1)?.path).toBe(resolve(browseDir));
		expect(body.crumbs[0]?.path).toBe(process.platform === "win32" ? `${resolve(browseDir).slice(0, 2)}\\` : "/");
		expect(body.home).toBe(resolve(homedir()));
		expect(body.workspace).toBe(resolve(dataDir, "workspace"));
		expect(body.truncated).toBe(false);
		expect(body.roots.length).toBeGreaterThan(0);
		expect(body.separator).toBe(process.platform === "win32" ? "\\" : "/");
	});

	it("缺省路径是服务端主目录", async () => {
		const body = await readListing(await list());
		expect(body.path).toBe(resolve(homedir()));
		expect(body.home).toBe(body.path);
	});

	it("相对路径、文件、不存在目录都给出中文 400/404 提示", async () => {
		const relative = await list("relative/path");
		expect(relative.status).toBe(400);
		expect(((await relative.json()) as { error: string }).error).toContain("绝对路径");

		const file = await list(join(browseDir, "note.txt"));
		expect(file.status).toBe(400);
		expect(((await file.json()) as { error: string }).error).toContain("不是目录");

		const missing = await list(join(browseDir, "missing"));
		expect(missing.status).toBe(404);
		expect(((await missing.json()) as { error: string }).error).toContain("目录不存在");

		const nul = String.fromCharCode(0);
		const nulPath = await list(`${browseDir}${nul}x`);
		expect(nulPath.status).toBe(400);
		expect(((await nulPath.json()) as { error: string }).error).toContain("NUL");

		const nulName = await create(browseDir, `x${nul}`);
		expect(nulName.status).toBe(400);
		expect(((await nulName.json()) as { error: string }).error).toContain("NUL");
	});

	it("新建子目录后可列出；重名 409；非法名字与相对父目录 400", async () => {
		const created = await create(browseDir, "new folder");
		expect(created.status).toBe(201);
		const createdBody = (await created.json()) as { path: string };
		expect(createdBody.path).toBe(join(resolve(browseDir), "new folder"));

		const names = (await readListing(await list(browseDir))).entries.map((entry) => entry.name);
		expect(names).toContain("new folder");

		const duplicate = await create(browseDir, "new folder");
		expect(duplicate.status).toBe(409);
		expect(((await duplicate.json()) as { error: string }).error).toContain("已存在");

		for (const name of ["../escape", "a/b", ".", ".."]) {
			const invalid = await create(browseDir, name);
			expect(invalid.status).toBe(400);
			expect(((await invalid.json()) as { error: string }).error).toContain("不合法");
		}

		const relativeParent = await create("relative/parent", "child");
		expect(relativeParent.status).toBe(400);
		expect(((await relativeParent.json()) as { error: string }).error).toContain("绝对路径");

		const missingParent = await create(join(browseDir, "missing"), "child");
		expect(missingParent.status).toBe(404);
		expect(((await missingParent.json()) as { error: string }).error).toContain("父目录不存在");
	});

	it.skipIf(process.platform === "win32")("符号链接只在指向目录时出现", async () => {
		await symlink(join(browseDir, "alpha"), join(browseDir, "link-to-alpha"), "dir");
		await symlink(join(browseDir, "gone"), join(browseDir, "broken-link"), "dir");
		const names = (await readListing(await list(browseDir))).entries.map((entry) => entry.name);
		expect(names).toContain("link-to-alpha");
		expect(names).not.toContain("broken-link");
	});

	it("超过单次上限时截断并标记 truncated", async () => {
		const listing = await listDirectories(browseDir, {
			workspaceDir: dataDir,
			maxEntries: 2,
		});
		expect(listing.entries.length).toBe(2);
		expect(listing.truncated).toBe(true);
	});

	it("绝对路径判定覆盖 POSIX 与 Windows（盘符 / UNC / 盘符相对形式）", () => {
		expect(fullyQualifiedPath("/home/me", "linux")).toBe(true);
		expect(fullyQualifiedPath("home/me", "linux")).toBe(false);
		expect(fullyQualifiedPath("C:\\Users\\me", "win32")).toBe(true);
		expect(fullyQualifiedPath("C:/Users/me", "win32")).toBe(true);
		expect(fullyQualifiedPath(String.raw`\\server\share\dir`, "win32")).toBe(true);
		expect(fullyQualifiedPath(String.raw`\\server`, "win32")).toBe(false);
		expect(fullyQualifiedPath(String.raw`\foo`, "win32")).toBe(false);
		expect(fullyQualifiedPath("/foo", "win32")).toBe(false);
		expect(fullyQualifiedPath("C:", "win32")).toBe(false);
	});
});
