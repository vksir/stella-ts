/**
 * Android SDK 定位：两个脚本共用。
 *
 * 优先 `ANDROID_HOME` / `ANDROID_SDK_ROOT`；没有就从 PATH 里的 `adb` 反推
 * （adb 固定在 `<sdk>/platform-tools/adb`，往上两级就是 SDK 根）。
 * 这样「只想跑一下 App」的人只要把 platform-tools 加进 PATH 就行，
 * 不必再单独设一个变量；只有构建时才真的需要 SDK 根（而且脚本会自己写 local.properties）。
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

const win32 = process.platform === "win32";

/** MSYS 的 /c/... 在 JDK/AGP 眼里是相对路径，统一归一成盘符路径。 */
export function toHostPath(value) {
	if (!win32) return value;
	const msys = /^\/([a-zA-Z])\/(.*)$/.exec(value);
	if (msys !== null) return `${msys[1].toUpperCase()}:/${msys[2]}`;
	return value.replace(/\\/g, "/");
}

function which(name) {
	const result = win32
		? spawnSync("where", [name], { encoding: "utf8" })
		: spawnSync("which", [name], { encoding: "utf8" });
	if (result.status !== 0) return undefined;
	const line = (result.stdout ?? "")
		.split(/\r?\n/)
		.map((value) => value.trim())
		.find((value) => value.length > 0);
	return line;
}

/**
 * 返回 `{ sdk, source }`；找不到时 undefined。
 * `source` 只用于打印，方便排查“到底用了哪个 SDK”。
 */
export function resolveSdk() {
	const configured = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
	if (configured !== undefined && configured.length > 0) {
		const sdk = toHostPath(configured);
		if (existsSync(join(sdk, "platform-tools"))) return { sdk, source: "ANDROID_HOME" };
	}

	const adb = which("adb");
	if (adb !== undefined) {
		// <sdk>/platform-tools/adb(.exe)
		const candidate = dirname(dirname(adb));
		if (existsSync(join(candidate, "platforms")) || existsSync(join(candidate, "build-tools"))) {
			return { sdk: toHostPath(candidate), source: "PATH" };
		}
	}

	// PATH 里有 emulator 但没有 adb 时，同样能反推（emulator 在 <sdk>/emulator/emulator）
	const emulator = which("emulator");
	if (emulator !== undefined) {
		const candidate = dirname(dirname(emulator));
		if (existsSync(join(candidate, "platform-tools"))) return { sdk: toHostPath(candidate), source: "PATH" };
	}

	return undefined;
}

/** SDK 下的工具绝对路径；SDK 里没有就退回命令名（交给 PATH 找）。 */
export function toolPath(sdk, group, name) {
	const candidate = join(sdk, group, win32 ? `${name}.exe` : name);
	return existsSync(candidate) ? candidate : name;
}
