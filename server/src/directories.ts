/**
 * 服务端目录探测：工作目录选择器的路径发现。
 *
 * 选择器不能依赖浏览器原生目录选择 API：Stella 将来会远程部署，浏览器所在机器
 * 与服务端不是同一台，只有服务端列出的路径才有意义。这里列出**服务器自己**文件
 * 系统的一级子目录（含指向目录的符号链接），供客户端逐级浏览；不读取文件内容。
 * 登录密钥持有者本就可以让 agent 在该文件系统里读写、执行命令，浏览目录名不扩大
 * 能力边界。
 */
import { mkdir, readdir, stat } from "node:fs/promises";
import type { Dirent, Stats } from "node:fs";
import { homedir } from "node:os";
import { join, posix, resolve, win32 } from "node:path";

/** 选择器里的一行：子目录、面包屑或快捷位置。 */
export interface DirectoryEntry {
	readonly name: string;
	readonly path: string;
	readonly hidden: boolean;
}

/** 一级目录的完整探测结果。 */
export interface DirectoryListing {
	/** 列出的目录（绝对路径）。 */
	readonly path: string;
	/** 上一级目录；已到根时是 null（客户端据此禁用「上一级」）。 */
	readonly parent: string | null;
	/** 服务端账户的主目录。 */
	readonly home: string;
	/** 默认工作区（`data/workspace`）。 */
	readonly workspace: string;
	/** 服务端平台（`process.platform`），客户端据此提示这是哪台机器的路径。 */
	readonly platform: NodeJS.Platform;
	/** 服务端路径分隔符；客户端不需要自己猜 Windows 反斜杠。 */
	readonly separator: "/" | "\\";
	/** 文件系统根（POSIX 只有 `/`；Windows 是存在的盘符，跨盘切换的入口）。 */
	readonly roots: readonly DirectoryEntry[];
	/** 从根到当前目录的面包屑（含当前目录），每一项都可跳转。 */
	readonly crumbs: readonly DirectoryEntry[];
	/** 一级子目录，按名字排序。 */
	readonly entries: readonly DirectoryEntry[];
	/** 子目录数超过单次上限时为 true（只丢了按名字排序的尾部）。 */
	readonly truncated: boolean;
}

/** 目录探测失败：`status` 直接作为 HTTP 状态码，`message` 是给用户看的中文提示。 */
export class DirectoryBrowseError extends Error {
	constructor(
		readonly status: 400 | 403 | 404 | 409 | 500,
		message: string,
	) {
		super(message);
		this.name = "DirectoryBrowseError";
	}
}

/** 单次探测返回的子目录上限：足够浏览日常目录，也避免超大目录打满响应体。 */
export const DEFAULT_MAX_ENTRIES = 1000;

/**
 * 路径是否是「固定指向一个位置」的绝对路径。
 *
 * Windows 上 `path.isAbsolute` 会把 `\foo`、`/foo` 也算绝对路径，但它们仍会按
 * 进程当前盘解析，不是稳定位置；只接受盘符限定（`C:\…`、`C:/…`）或完整 UNC
 * （`\\server\share…`）。
 */
export function fullyQualifiedPath(path: string, platform: NodeJS.Platform = process.platform): boolean {
	return platform === "win32"
		? win32.isAbsolute(path) && /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/.test(path)
		: posix.isAbsolute(path);
}

export interface DirectoryBrowseOptions {
	/** 默认工作区：随响应返回，客户端用作快捷位置。 */
	readonly workspaceDir: string;
	/** 主目录；测试可注入。 */
	readonly home?: string;
	/** 平台；测试可注入，默认当前进程。 */
	readonly platform?: NodeJS.Platform;
	/** 单次返回的子目录上限；测试可注入。 */
	readonly maxEntries?: number;
}

/**
 * 列出一级子目录。缺省路径为主目录；路径必须是服务端绝对路径。
 *
 * @param path 要列出的目录；undefined / 空串表示主目录。
 * @param options 默认工作区、主目录与平台（测试注入用）。
 * @returns 该目录的子目录、面包屑、根与快捷位置数据。
 */
export async function listDirectories(
	path: string | undefined,
	options: DirectoryBrowseOptions,
): Promise<DirectoryListing> {
	const platform = options.platform ?? process.platform;
	const home = resolve(options.home ?? homedir());
	const workspace = resolve(options.workspaceDir);
	const requested = path === undefined || path.trim().length === 0 ? home : path;
	if (requested.includes("\u0000")) {
		throw new DirectoryBrowseError(400, "路径包含非法字符（NUL）。");
	}
	if (!fullyQualifiedPath(requested, platform)) {
		const example = platform === "win32" ? "D:\\projects\\demo" : "/home/me/projects";
		throw new DirectoryBrowseError(
			400,
			`工作目录应为服务端绝对路径，收到的是："${requested}"。服务端示例：${example}。`,
		);
	}
	const target = resolve(requested);
	let info: Stats;
	try {
		info = await stat(target);
	} catch (error) {
		throw browseFailure(error, target);
	}
	if (!info.isDirectory()) {
		throw new DirectoryBrowseError(400, `该路径不是目录："${target}"。请选择一个目录。`);
	}
	const { entries, truncated } = await listChildDirectories(target, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
	return {
		path: target,
		parent: parentOf(target, platform),
		home,
		workspace,
		platform,
		separator: platform === "win32" ? "\\" : "/",
		roots: await filesystemRoots(platform),
		crumbs: ancestryCrumbs(target, platform),
		entries,
		truncated,
	};
}

/**
 * 在当前目录下新建一级子目录（非递归：父目录必须已经存在）。
 *
 * @param parent 父目录（服务端绝对路径）。
 * @param name 单段目录名（不做 trim，保留用户输入的真实拼写）。
 * @param options 平台（测试注入用）。
 * @returns 新目录的绝对路径。
 */
export async function createChildDirectory(
	parent: string,
	name: string,
	options: { platform?: NodeJS.Platform } = {},
): Promise<{ path: string }> {
	const platform = options.platform ?? process.platform;
	if (parent.includes("\u0000") || name.includes("\u0000")) {
		throw new DirectoryBrowseError(400, "路径或目录名包含非法字符（NUL）。");
	}
	if (!fullyQualifiedPath(parent, platform)) {
		throw new DirectoryBrowseError(400, `父目录应为服务端绝对路径，收到的是："${parent}"。`);
	}
	if (name.trim().length === 0) {
		throw new DirectoryBrowseError(400, "目录名不能为空。");
	}
	if (name === "." || name === ".." || /[/\\]/.test(name)) {
		throw new DirectoryBrowseError(400, `目录名不合法："${name}"。只能是单个目录名，不能包含 / 或 \\。`);
	}
	if (platform === "win32" && /[<>:"|?*\u0000-\u001f]/.test(name)) {
		throw new DirectoryBrowseError(400, `目录名包含 Windows 不允许的字符："${name}"。`);
	}
	const base = resolve(parent);
	const target = join(base, name);
	try {
		// 非递归：父目录就是选择器当前显示的目录，父目录缺失是真实错误，不是要补建的层级。
		await mkdir(target);
	} catch (error) {
		switch (errorCode(error)) {
			case "EEXIST":
				throw new DirectoryBrowseError(409, `同名文件或目录已存在："${target}"。`);
			case "ENOENT":
				throw new DirectoryBrowseError(404, `父目录不存在："${base}"。`);
			case "EACCES":
			case "EPERM":
				throw new DirectoryBrowseError(403, `没有权限在 "${base}" 下创建目录。`);
			case "EINVAL":
				throw new DirectoryBrowseError(400, `目录名不合法："${name}"。`);
			default:
				throw new DirectoryBrowseError(500, `无法创建目录："${target}"。${errorDetail(error)}`);
		}
	}
	return { path: target };
}

/** 读一层目录，只留目录与符号链接候选，按名字排序后截断。 */
async function listChildDirectories(
	target: string,
	maxEntries: number,
): Promise<{ entries: DirectoryEntry[]; truncated: boolean }> {
	let dirents: Dirent[];
	try {
		dirents = await readdir(target, { withFileTypes: true });
	} catch (error) {
		throw browseFailure(error, target);
	}
	const candidates: { name: string; isDirectory: boolean }[] = [];
	for (const dirent of dirents) {
		// 普通文件不参与；符号链接要 stat 探测目标，先保留候选。
		if (dirent.isDirectory()) candidates.push({ name: dirent.name, isDirectory: true });
		else if (dirent.isSymbolicLink()) candidates.push({ name: dirent.name, isDirectory: false });
	}
	candidates.sort((a, b) => a.name.localeCompare(b.name));
	const truncated = candidates.length > maxEntries;
	const entries: DirectoryEntry[] = [];
	for (const candidate of candidates.slice(0, maxEntries)) {
		const path = join(target, candidate.name);
		if (!candidate.isDirectory) {
			try {
				// 坏链接、循环链接与指向文件的链接都不该出现在目录选择器里。
				if (!(await stat(path)).isDirectory()) continue;
			} catch {
				continue;
			}
		}
		entries.push({ name: candidate.name, path, hidden: candidate.name.startsWith(".") });
	}
	return { entries, truncated };
}

/** 文件系统根：POSIX 只有 `/`；Windows 列出实际存在的盘符（进程内缓存，挂载变更需重启）。 */
let cachedRoots: { platform: NodeJS.Platform; roots: DirectoryEntry[] } | undefined;

async function filesystemRoots(platform: NodeJS.Platform): Promise<DirectoryEntry[]> {
	if (platform !== "win32") return [{ name: "/", path: "/", hidden: false }];
	if (cachedRoots?.platform === platform) return cachedRoots.roots;
	const roots: DirectoryEntry[] = [];
	await Promise.all(
		Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", async (letter) => {
			const path = `${letter}:\\`;
			try {
				if ((await stat(path)).isDirectory()) roots.push({ name: path, path, hidden: false });
			} catch {
				// 盘符不存在是常态，静默跳过。
			}
		}),
	);
	roots.sort((a, b) => a.name.localeCompare(b.name));
	cachedRoots = { platform, roots };
	return roots;
}

/** 从文件系统根到 target（含）的面包屑；根的 basename 为空，用完整路径当标签。 */
function ancestryCrumbs(target: string, platform: NodeJS.Platform): DirectoryEntry[] {
	const pathApi = platform === "win32" ? win32 : posix;
	const crumbs: DirectoryEntry[] = [];
	let current = target;
	for (;;) {
		const parent = pathApi.dirname(current);
		const name = parent === current ? current : pathApi.basename(current);
		crumbs.unshift({ name, path: current, hidden: false });
		if (parent === current) return crumbs;
		current = parent;
	}
}

/** 上一级；根没有上一级。 */
function parentOf(target: string, platform: NodeJS.Platform): string | null {
	const parent = (platform === "win32" ? win32 : posix).dirname(target);
	return parent === target ? null : parent;
}

/** Node 的 fs 错误码；其他异常返回 undefined。 */
function errorCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" ? code : undefined;
}

/** 把 fs 错误翻成用户能看懂的中文提示。 */
function browseFailure(error: unknown, target: string): DirectoryBrowseError {
	switch (errorCode(error)) {
		case "ENOENT":
		case "ENOTDIR":
			return new DirectoryBrowseError(404, `目录不存在："${target}"。请逐级浏览，或先新建该目录。`);
		case "EACCES":
		case "EPERM":
			return new DirectoryBrowseError(403, `没有权限读取目录："${target}"。`);
		case "ELOOP":
			return new DirectoryBrowseError(400, `符号链接循环，无法读取："${target}"。`);
		default:
			return new DirectoryBrowseError(500, `无法读取目录："${target}"。${errorDetail(error)}`);
	}
}

/** 异常细节（可能为空）。 */
function errorDetail(error: unknown): string {
	return error instanceof Error && error.message.length > 0 ? `（${error.message}）` : "";
}
