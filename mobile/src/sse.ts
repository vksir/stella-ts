/**
 * SSE 传输层：React Native 的 fetch 不暴露可读流（`response.body.getReader` 不存在），
 * 所以用 XMLHttpRequest 的增量 `responseText` 读，帧解析仍复用 @stella/protocol。
 *
 * 语义与 web/src/sse.ts 对齐：非 2xx 抛 SseHttpError，abort 抛 AbortError，
 * 调用方据此区分「凭据失效」「网络抖动」「主动断开」。
 */
import { createSseDecoder, type SseFrame } from "@stella/protocol";
import { apiUrl, authHeaders } from "./net";

export class SseHttpError extends Error {
	constructor(readonly status: number) {
		super(`SSE 连接被拒绝（${status}）`);
		this.name = "SseHttpError";
	}
}

export interface SseHandlers {
	readonly onFrame: (frame: SseFrame) => void;
}

function abortError(): Error {
	const error = new Error("Aborted");
	error.name = "AbortError";
	return error;
}

/**
 * 打开一条 SSE 流并读到结束。返回的 Promise 在流关闭时 resolve，
 * 在非 2xx / 网络错误 / abort 时 reject。
 */
export function streamSse(url: string, handlers: SseHandlers, signal: AbortSignal): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		if (signal.aborted) {
			reject(abortError());
			return;
		}
		const xhr = new XMLHttpRequest();
		const decode = createSseDecoder();
		let consumed = 0;
		let settled = false;

		const finish = (error?: Error): void => {
			if (settled) return;
			settled = true;
			signal.removeEventListener("abort", onAbort);
			if (error === undefined) resolve();
			else reject(error);
		};

		function onAbort(): void {
			xhr.abort();
			finish(abortError());
		}

		signal.addEventListener("abort", onAbort);
		xhr.open("GET", apiUrl(url), true);
		const auth = authHeaders();
		if (auth !== undefined) {
			for (const [name, value] of Object.entries(auth)) xhr.setRequestHeader(name, value);
		}
		xhr.setRequestHeader("accept", "text/event-stream");

		xhr.onreadystatechange = (): void => {
			// 3 = LOADING：响应体正在增长，这是 RN 里拿到增量文本的唯一时机。
			if (xhr.readyState < 3) return;
			if (xhr.status !== 0 && (xhr.status < 200 || xhr.status >= 300)) return;
			drain();
		};

		function drain(): void {
			const text = xhr.responseText ?? "";
			if (text.length <= consumed) return;
			const chunk = text.slice(consumed);
			consumed = text.length;
			for (const frame of decode(chunk)) handlers.onFrame(frame);
		}

		// RN 在 Android 上走增量回调，
		// 少数版本只在 progress 上通知而不重复触发 readyState：两条路都接上。
		xhr.onprogress = drain;

		xhr.onerror = (): void => {
			finish(new Error("网络中断"));
		};

		xhr.ontimeout = (): void => {
			finish(new Error("连接超时"));
		};

		xhr.onload = (): void => {
			if (xhr.status >= 200 && xhr.status < 300) {
				// 最后一块可能没有 readyState 3 的完整回调，补喂一次。
				drain();
				finish();
				return;
			}
			finish(new SseHttpError(xhr.status));
		};

		xhr.send();
	});
}
