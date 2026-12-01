/**
 * 连接配置：服务端地址（普通配置）+ 登录票据（加密存储）。
 *
 * 地址存 AsyncStorage，票据存 SecureStore——票据是 30 天的 bearer，
 * 一旦泄露等于把整台机器（文件与命令工具）交出去。
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { normalizeBaseUrl } from "./platform";

const BASE_URL_KEY = "stella.baseUrl";
const TOKEN_KEY = "stella.auth";

/**
 * 票据存储：原生走 SecureStore（Android Keystore 加密），
 * web 只是本仓库的调试目标（`expo export --platform web`），退回 sessionStorage——
 * 浏览器端不是发布形态，不在这里做安全承诺。
 */
const web = Platform.OS === "web";

async function readSecret(key: string): Promise<string | null> {
	if (web) {
		try {
			return globalThis.localStorage?.getItem(key) ?? null;
		} catch {
			return null;
		}
	}
	return SecureStore.getItemAsync(key);
}

async function writeSecret(key: string, value: string): Promise<void> {
	if (web) {
		try {
			globalThis.localStorage?.setItem(key, value);
		} catch {
			/* 隐私模式：本次会话内仍可用 */
		}
		return;
	}
	await SecureStore.setItemAsync(key, value);
}

async function deleteSecret(key: string): Promise<void> {
	if (web) {
		try {
			globalThis.localStorage?.removeItem(key);
		} catch {
			/* 忽略 */
		}
		return;
	}
	await SecureStore.deleteItemAsync(key).catch(() => undefined);
}

export interface Connection {
	baseUrl: string;
	token: string;
	expiresAt: number;
}

let cached: Connection | null = null;
let loaded = false;

async function readToken(): Promise<{ token: string; expiresAt: number } | null> {
	try {
		const raw = await readSecret(TOKEN_KEY);
		if (raw === null) return null;
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null) return null;
		const { token, expiresAt } = parsed as { token?: unknown; expiresAt?: unknown };
		if (typeof token !== "string" || token.length === 0) return null;
		if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
		if (expiresAt <= Date.now()) return null;
		return { token, expiresAt };
	} catch {
		return null;
	}
}

export async function loadConnection(): Promise<Connection | null> {
	if (loaded) return cached;
	loaded = true;
	const baseUrl = (await AsyncStorage.getItem(BASE_URL_KEY).catch(() => null)) ?? "";
	const auth = await readToken();
	if (baseUrl.length === 0 && auth === null) return null;
	cached = { baseUrl, token: auth?.token ?? "", expiresAt: auth?.expiresAt ?? 0 };
	return cached;
}

/** 同步读当前连接：网络层每次请求都取它（登录后就绪，不必等异步）。 */
export function connection(): Connection | null {
	return cached;
}

/** 只改地址、不动票据：首次登录时票据还没拿到，地址已经要先就位。 */
export async function saveBaseUrl(baseUrl: string): Promise<void> {
	const normalized = normalizeBaseUrl(baseUrl);
	await AsyncStorage.setItem(BASE_URL_KEY, normalized);
	cached = { baseUrl: normalized, token: cached?.token ?? "", expiresAt: cached?.expiresAt ?? 0 };
}

export async function saveToken(token: string, expiresAt: number): Promise<void> {
	await writeSecret(TOKEN_KEY, JSON.stringify({ token, expiresAt }));
	cached = { baseUrl: cached?.baseUrl ?? "", token, expiresAt };
}

export async function clearToken(): Promise<void> {
	await deleteSecret(TOKEN_KEY);
	if (cached !== null) cached = { ...cached, token: "", expiresAt: 0 };
}
