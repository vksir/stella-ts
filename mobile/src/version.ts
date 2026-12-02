/**
 * 本机版本与更新判定（不碰原生模块，单测可直接 import）。
 *
 * 版本号在构建时注入：`mobile/scripts/build-apk.mjs` 把 app.json 的 version / versionCode
 * 写进 `EXPO_PUBLIC_STELLA_VERSION` / `EXPO_PUBLIC_STELLA_VERSION_CODE`；Metro 在打包时内联。
 */

export const APP_VERSION: string = process.env.EXPO_PUBLIC_STELLA_VERSION ?? "0.1.0";
export const APP_VERSION_CODE: number =
	Number.parseInt(process.env.EXPO_PUBLIC_STELLA_VERSION_CODE ?? "1", 10) || 1;

/** 服务端 `/api/app/info` 的 android 字段。 */
export interface AndroidRelease {
	readonly versionName: string;
	readonly versionCode: number;
	readonly sizeBytes: number;
	readonly sha256: string;
	readonly builtAt: string;
	readonly downloadPath: string;
}

export interface AppInfo {
	/** 服务端版本（仓库根 package.json）。 */
	readonly version: string;
	/** 服务端没有放 APK 时为 null。 */
	readonly android: AndroidRelease | null;
}

/** 服务端清单是否比本机新（null / 相同 / 更旧都不算）。 */
export function hasUpdate(
	release: AndroidRelease | null | undefined,
	currentCode: number = APP_VERSION_CODE,
): boolean {
	return release !== null && release !== undefined && release.versionCode > currentCode;
}
