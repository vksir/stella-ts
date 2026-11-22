/**
 * 工作目录选择器的纯逻辑单测：平台提示、隐藏目录过滤与快捷位置去重。
 *
 * 目录形状（分隔符 / 面包屑 / 父级）全部由服务端探测结果给出，这里只锁客户端
 * 自己的判断，尤其是 Windows 大小写不敏感、根路径尾部分隔符这类容易写错的点。
 */
import { describe, expect, it } from "vitest";
import { platformLabel, sameDirectory, uniquePlaces, visibleDirectories } from "../src/ui/workspace-path";
import type { DirectoryEntry } from "../src/api";

function entry(name: string, path: string, hidden = false): DirectoryEntry {
	return { name, path, hidden };
}

describe("工作目录选择器纯逻辑", () => {
	it("平台提示明确指向服务端", () => {
		expect(platformLabel("linux")).toBe("Linux 服务端");
		expect(platformLabel("win32")).toBe("Windows 服务端");
		expect(platformLabel("darwin")).toBe("macOS 服务端");
		expect(platformLabel("freebsd")).toBe("服务端");
	});

	it("隐藏目录按开关过滤", () => {
		const entries = [entry("alpha", "/tmp/alpha"), entry(".git", "/tmp/.git", true)];
		expect(visibleDirectories(entries, false).map((item) => item.name)).toEqual(["alpha"]);
		expect(visibleDirectories(entries, true).map((item) => item.name)).toEqual(["alpha", ".git"]);
	});

	it("同一目录判断：Windows 大小写与尾部分隔符不敏感，POSIX 大小写敏感", () => {
		expect(sameDirectory("C:\\Work\\", "c:\\work", "win32")).toBe(true);
		expect(sameDirectory("C:/Work/", "c:\\work", "win32")).toBe(true);
		expect(sameDirectory("C:\\", "C:", "win32")).toBe(true);
		expect(sameDirectory("/home/me/", "/home/me", "linux")).toBe(true);
		expect(sameDirectory("/home/Me", "/home/me", "linux")).toBe(false);
		expect(sameDirectory(undefined, "/home/me", "linux")).toBe(false);
		expect(sameDirectory("", "", "linux")).toBe(false);
	});

	it("快捷位置去重保留先出现的顺序", () => {
		const places = [
			entry("当前工作目录", "/home/me"),
			entry("主目录", "/home/me"),
			entry("默认工作区", "/srv/stella/workspace"),
		];
		expect(uniquePlaces(places, "linux").map((item) => item.name)).toEqual(["当前工作目录", "默认工作区"]);
	});
});
