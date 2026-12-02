/**
 * 客户端安装包：安卓版 APK 与版本清单。
 *
 * 产物由 `npm run build:apk`（mobile/scripts/build-apk.mjs）写到 `<downloadsDir>/android/`：
 * `stella-android.apk` + `latest.json`。部署脚本把整个目录同步进容器，服务只读不写。
 *
 * 目录缺失或清单不合法时视为「本次没有可下载的安卓版」，Web 设置菜单显示「暂未提供」，
 * 移动端检查更新得到「服务端未提供安装包」，都不是错误。
 */
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { Readable } from "node:stream";

/** 清单文件名与默认 APK 文件名（构建脚本写死，服务端只认这两个名字）。 */
export const ANDROID_MANIFEST_FILE = "latest.json";
export const ANDROID_APK_FILE = "stella-android.apk";

export interface AndroidRelease {
	/** 展示版本名，如 "0.2.0"。 */
	readonly versionName: string;
	/** Android versionCode，判定更新用。 */
	readonly versionCode: number;
	/** APK 文件名（只允许 android 目录下的单层文件名）。 */
	readonly fileName: string;
	readonly sizeBytes: number;
	readonly sha256: string;
	/** 构建时间（ISO 字符串），缺省为空串。 */
	readonly builtAt: string;
	/** 磁盘上的绝对路径（服务端内部用）。 */
	readonly path: string;
}

/** 应用版本：仓库根 package.json 的 version。 */
export function readAppVersion(): string {
	try {
		const path = join(import.meta.dirname, "../../package.json");
		const pkg = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown };
		return typeof pkg.version === "string" && pkg.version.length > 0 ? pkg.version : "0.0.0";
	} catch {
		return "0.0.0";
	}
}

/** 读清单并确认 APK 真的存在；任何一项不满足都返回 undefined。 */
export function readAndroidRelease(downloadsDir: string): AndroidRelease | undefined {
	const dir = join(downloadsDir, "android");
	const manifestPath = join(dir, ANDROID_MANIFEST_FILE);
	if (!existsSync(manifestPath)) return undefined;
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch {
		return undefined;
	}
	if (typeof raw !== "object" || raw === null) return undefined;
	const manifest = raw as Record<string, unknown>;
	const versionName = typeof manifest.versionName === "string" ? manifest.versionName.trim() : "";
	const versionCode = manifest.versionCode;
	const fileName = typeof manifest.fileName === "string" ? manifest.fileName.trim() : ANDROID_APK_FILE;
	if (versionName.length === 0) return undefined;
	if (typeof versionCode !== "number" || !Number.isInteger(versionCode) || versionCode < 1) return undefined;
	// 只允许目录内的单层文件名：清单是可替换的部署产物，不能让它带出目录。
	if (fileName !== basename(fileName) || !fileName.toLowerCase().endsWith(".apk")) return undefined;
	const path = join(dir, fileName);
	if (!existsSync(path)) return undefined;
	let sizeBytes: number;
	try {
		const stat = statSync(path);
		if (!stat.isFile()) return undefined;
		sizeBytes = stat.size;
	} catch {
		return undefined;
	}
	const sha256 = typeof manifest.sha256 === "string" ? manifest.sha256.trim() : "";
	const builtAt = typeof manifest.builtAt === "string" ? manifest.builtAt.trim() : "";
	return { versionName, versionCode, fileName, sizeBytes, sha256, builtAt, path };
}

/** 把 APK 变成 web ReadableStream：65MB 走流式，不进内存。 */
export function androidApkStream(release: AndroidRelease): ReadableStream {
	return Readable.toWeb(createReadStream(release.path)) as unknown as ReadableStream;
}
