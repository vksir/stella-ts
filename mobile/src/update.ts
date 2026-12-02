/**
 * 应用内更新：检查服务端清单 → 下载 APK → 交给系统安装器。
 *
 * 是否更新只看 Android versionCode；versionName 仅用于展示。下载走登录后的
 * `/api/app/android`（票据放在请求头里），落地到 cacheDirectory 后通过 FileProvider 的
 * content:// URI 启动系统安装器（需要 REQUEST_INSTALL_PACKAGES）。
 */
import * as FileSystem from "expo-file-system/legacy";
import * as IntentLauncher from "expo-intent-launcher";
import { apiUrl, authHeaders, fetchJson, notifyUnauthorized } from "./net";
import type { AndroidRelease, AppInfo } from "./version";

export { APP_VERSION, APP_VERSION_CODE, hasUpdate } from "./version";
export type { AndroidRelease, AppInfo } from "./version";

export function fetchAppInfo(): Promise<AppInfo> {
	return fetchJson<AppInfo>("/api/app/info");
}

/**
 * 下载并启动安装器。onProgress 的 ratio ∈ [0,1]；总大小未知时不回调。
 *
 * 安装器是系统 UI：用户还需要确认「允许安装未知应用」，应用内无法代劳。
 */
export async function downloadAndInstall(
	release: AndroidRelease,
	onProgress?: (ratio: number) => void,
): Promise<void> {
	const url = apiUrl(release.downloadPath);
	if (!/^https?:\/\//i.test(url)) throw new Error("请先填写服务端地址并登录");
	const directory = FileSystem.cacheDirectory;
	if (directory === null) throw new Error("当前平台不支持应用内安装");
	const target = `${directory}stella-android-${release.versionName}.apk`;
	// 同名旧包可能是半截的：先删再下，避免安装器读到损坏的 APK。
	await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => undefined);

	const download = FileSystem.createDownloadResumable(
		url,
		target,
		{ headers: authHeaders() ?? {} },
		(progress) => {
			if (progress.totalBytesExpectedToWrite <= 0) return;
			onProgress?.(Math.min(1, progress.totalBytesWritten / progress.totalBytesExpectedToWrite));
		},
	);
	const result = await download.downloadAsync();
	if (result === undefined) throw new Error("下载未完成");
	if (result.status === 401) {
		notifyUnauthorized();
		throw new Error("登录已失效，请重新登录");
	}
	if (result.status !== 200) throw new Error(`下载失败（${result.status}）`);

	const contentUri = await FileSystem.getContentUriAsync(result.uri);
	await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
		data: contentUri,
		type: "application/vnd.android.package-archive",
		flags: 1, // FLAG_GRANT_READ_URI_PERMISSION：让安装器能读 FileProvider 的文件
	});
}
