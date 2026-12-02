/**
 * 服务端契约（SSE view / REST）：fetch 封装。
 *
 * 数据形状与纯函数在 @stella/protocol（Web 与移动端共用），这里只做 HTTP。
 * 所有请求统一带登录票据（`Authorization: Bearer`）——见 auth.ts 与 ADR-0004。
 */
import {
	type ConversationPrompt,
	type ConversationSkill,
	type DirectoryListing,
	type McpStatusResponse,
	type RunningConversationList,
	type SkillsResponse,
} from "@stella/protocol";
import { authHeaders, notifyUnauthorized } from "./auth";

// 透传共享契约：调用方继续从 ./api 取类型与纯函数。
export * from "@stella/protocol";

// —— fetch ——

/** 注入登录票据（调用方显式给了 authorization 时不覆盖）。 */
function withAuth(init?: RequestInit): RequestInit {
	const headers = new Headers(init?.headers);
	const auth = authHeaders();
	if (auth !== undefined && !headers.has("authorization")) {
		for (const [name, value] of Object.entries(auth)) headers.set(name, value);
	}
	return { ...init, headers };
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, withAuth(init));
	if (response.status === 401) notifyUnauthorized();
	if (!response.ok) {
		const body = (await response.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `请求失败（${response.status}）`);
	}
	return (await response.json()) as T;
}

/** 运行中的会话 id（服务端任务图快照；客户端按自己的会话列表取交集）。 */
export function fetchRunningConversations(): Promise<RunningConversationList> {
	return fetchJson<RunningConversationList>("/api/runs");
}

/** 技能目录与扫描结果（管理页用）。 */
export function fetchSkills(): Promise<SkillsResponse> {
	return fetchJson<SkillsResponse>("/api/skills");
}

/** 会话的上下文前缀（系统提示词 + 工具声明）。 */
export function fetchConversationPrompt(id: number): Promise<ConversationPrompt> {
	return fetchJson<ConversationPrompt>(`/api/conversations/${id}/prompt`);
}


export function fetchConversationSkills(conversationId: number): Promise<{ skills: ConversationSkill[] }> {
	return fetchJson<{ skills: ConversationSkill[] }>(`/api/conversations/${conversationId}/skills`);
}

/** 列出服务端文件系统的一级子目录（缺省主目录）；signal 用于取消被覆盖的探测。 */
export function fetchDirectoryListing(path?: string, signal?: AbortSignal): Promise<DirectoryListing> {
	const query = path === undefined || path.length === 0 ? "" : `?path=${encodeURIComponent(path)}`;
	return fetchJson<DirectoryListing>(`/api/fs/directories${query}`, { signal });
}

/** 在服务端目录下新建一级子目录（非递归）。 */
export function createServerDirectory(path: string, name: string): Promise<{ path: string }> {
	return postJson<{ path: string }>("/api/fs/directories", { path, name });
}

/**
 * 是否是本机图片路径：对话里用 `![说明](C:/x.png)` 引用服务端图片时走 `/api/fs/image`。
 *
 * 只认绝对路径（Windows 盘符、UNC、POSIX 根）；相对路径与 http(s) 链接一律不当成本机图片。
 */
export function isLocalImagePath(url: string): boolean {
	return /^[A-Za-z]:[\\/]/.test(url) || /^\\\\[^\\]/.test(url) || /^\/(?!\/)/.test(url);
}

/** 已取回的图片 blob URL：同一路径只取一次（重新渲染不重复请求）。 */
const localImageUrls = new Map<string, Promise<string>>();

/** 取本机图片的 blob URL（带登录票据；失败从缓存里摸掉，下次重试）。 */
export function localImageUrl(path: string): Promise<string> {
	const cached = localImageUrls.get(path);
	if (cached !== undefined) return cached;
	const pending = fetch(`/api/fs/image?path=${encodeURIComponent(path)}`, withAuth()).then(async (response) => {
		if (response.status === 401) notifyUnauthorized();
		if (!response.ok) {
			const body = (await response.json().catch(() => ({}))) as { error?: string };
			throw new Error(body.error ?? `图片加载失败（${response.status}）`);
		}
		return URL.createObjectURL(await response.blob());
	});
	localImageUrls.set(path, pending);
	pending.catch(() => localImageUrls.delete(path));
	return pending;
}

/** 写回某个预设的技能开关：null = 全部。 */
export function updatePresetSkills(presetId: string, skills: string[] | null): Promise<void> {
	return putJson<{ ok: true }>(`/api/presets/${encodeURIComponent(presetId)}/skills`, { skills }).then(() => undefined);
}

/** 安卓版清单：服务端 `/api/app/info` 的 android 字段。 */
export interface AndroidReleaseInfo {
	versionName: string;
	versionCode: number;
	sizeBytes: number;
	sha256: string;
	builtAt: string;
	downloadPath: string;
}

export interface AppInfo {
	/** 服务端版本（仓库根 package.json）。 */
	version: string;
	/** 服务端没有放 APK 时为 null。 */
	android: AndroidReleaseInfo | null;
}

/** 版本信息：设置菜单的「关于」与安卓下载入口用。 */
export function fetchAppInfo(): Promise<AppInfo> {
	return fetchJson<AppInfo>("/api/app/info");
}

/**
 * 下载安卓版 APK（带登录票据），完成后交给浏览器保存。
 *
 * 下载链接在鉴权后的 `/api` 上，不能直接塞进 `<a href>`；用 fetch 读流后再造 blob 下载，
 * 顺带按 Content-Length 回调进度。onProgress 的 total 未知时为 0。
 */
export async function downloadAndroidApk(
	release: AndroidReleaseInfo,
	onProgress?: (received: number, total: number) => void,
): Promise<void> {
	const response = await fetch(release.downloadPath, withAuth());
	if (response.status === 401) notifyUnauthorized();
	if (!response.ok) {
		const body = (await response.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `下载失败（${response.status}）`);
	}
	const header = Number.parseInt(response.headers.get("content-length") ?? "", 10);
	const total = Number.isFinite(header) && header > 0 ? header : release.sizeBytes;
	const reader = response.body?.getReader();
	const chunks: Uint8Array[] = [];
	let received = 0;
	if (reader === undefined) {
		const buffer = new Uint8Array(await response.arrayBuffer());
		chunks.push(buffer);
		onProgress?.(buffer.byteLength, total);
	} else {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value === undefined) continue;
			chunks.push(value);
			received += value.byteLength;
			onProgress?.(received, total);
		}
	}
	const blob = new Blob(chunks as BlobPart[], { type: "application/vnd.android.package-archive" });
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = `stella-android-${release.versionName}.apk`;
	document.body.append(anchor);
	anchor.click();
	anchor.remove();
	// Safari 需要 URL 在点击后存活一会儿；10 秒足够大文件开始写盘。
	window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function postJson<T>(url: string, body: unknown): Promise<T> {
	return fetchJson<T>(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

export function putJson<T>(url: string, body: unknown): Promise<T> {
	return fetchJson<T>(url, {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

/** 非 objec 成功体（204 / {ok:true}）的宽松 POST/PUT/DELETE。 */
export async function postOk(url: string, body?: unknown): Promise<{ ok: true; error?: undefined } | { ok: false; error: string }> {
	const response = await fetch(url, withAuth({
		method: "POST",
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	}));
	if (response.status === 401) notifyUnauthorized();
	if (!response.ok) {
		const payload = (await response.json().catch(() => ({}))) as { error?: string };
		return { ok: false, error: payload.error ?? `请求失败（${response.status}）` };
	}
	return { ok: true };
}

// —— MCP ——

/** MCP 服务状态、配置文件与日志路径。 */
export function fetchMcpStatus(): Promise<McpStatusResponse> {
	return fetchJson<McpStatusResponse>("/api/mcp");
}

/** 发起 OAuth 登录：返回要用户打开的授权链接，或表示已用存量令牌授权。 */
export function startMcpLogin(name: string): Promise<{ kind: "authorized" } | { kind: "redirect"; url: string }> {
	return fetchJson(`/api/mcp/${encodeURIComponent(name)}/login`, { method: "POST" });
}

/** 忘掉一台服务的凭据。 */
export function logoutMcpServer(name: string): Promise<{ ok: boolean; removed: boolean }> {
	return fetchJson(`/api/mcp/${encodeURIComponent(name)}/logout`, { method: "POST" });
}

/** 启用 / 停用一台服务（写回 mcp.json）。 */
export function setMcpEnabled(name: string, enabled: boolean): Promise<{ ok: boolean; enabled: boolean }> {
	return fetchJson(`/api/mcp/${encodeURIComponent(name)}`, {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ enabled }),
	});
}
