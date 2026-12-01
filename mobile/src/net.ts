/**
 * HTTP 层：绝对地址 + 登录票据 + 401 统一出口。
 *
 * 与 web 的差别只有一个：移动端没有同源服务，地址来自设置页，
 * 所以每个请求都要拼 baseUrl。
 */
import { connection } from "./settings";

export function apiUrl(path: string): string {
	const base = connection()?.baseUrl ?? "";
	return `${base}${path}`;
}

export function authHeaders(): Record<string, string> | undefined {
	const current = connection();
	if (current === null || current.token.length === 0) return undefined;
	return { authorization: `Bearer ${current.token}` };
}

let unauthorizedHandler: (() => void) | undefined;

export function setUnauthorizedHandler(handler: (() => void) | undefined): void {
	unauthorizedHandler = handler;
}

export function notifyUnauthorized(): void {
	unauthorizedHandler?.();
}

function withAuth(init?: RequestInit): RequestInit {
	const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) };
	const auth = authHeaders();
	if (auth !== undefined && headers.authorization === undefined) Object.assign(headers, auth);
	return { ...init, headers };
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(apiUrl(url), withAuth(init));
	if (response.status === 401) notifyUnauthorized();
	if (!response.ok) {
		const body = (await response.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `请求失败（${response.status}）`);
	}
	return (await response.json()) as T;
}

export function postJson<T>(url: string, body: unknown): Promise<T> {
	return fetchJson<T>(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

/** 非 JSON 成功体的宽松 POST/DELETE：返回错误文案而不是抛出（表单里直接显示）。 */
export async function postOk(
	url: string,
	body?: unknown,
): Promise<{ ok: true; error?: undefined } | { ok: false; error: string }> {
	const response = await fetch(
		apiUrl(url),
		withAuth({
			method: "POST",
			headers: body === undefined ? undefined : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
	if (response.status === 401) notifyUnauthorized();
	if (!response.ok) {
		const payload = (await response.json().catch(() => ({}))) as { error?: string };
		return { ok: false, error: payload.error ?? `请求失败（${response.status}）` };
	}
	return { ok: true };
}

export async function deleteOk(url: string): Promise<{ ok: true; error?: undefined } | { ok: false; error: string }> {
	const response = await fetch(apiUrl(url), withAuth({ method: "DELETE" }));
	if (response.status === 401) notifyUnauthorized();
	if (!response.ok) {
		const payload = (await response.json().catch(() => ({}))) as { error?: string };
		return { ok: false, error: payload.error ?? `请求失败（${response.status}）` };
	}
	return { ok: true };
}
