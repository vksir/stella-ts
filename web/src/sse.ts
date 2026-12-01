/**
 * SSE 客户端：`fetch` 读流 + 手写帧解析。
 *
 * 为什么不用 `EventSource`：它不接受请求头，而 Bearer 凭据必须走请求头
 * （ADR-0004）。帧解析在 @stella/protocol（移动端复用同一份），
 * 这里只剩浏览器侧的连接管理。
 */
import { createSseDecoder, type SseFrame } from "@stella/protocol";
import { authHeaders } from "./auth";

// 解码器与帧类型来自共享契约：测试与调用方继续从 ./sse 取。
export { createSseDecoder, type SseFrame };

/** 服务端返回了非 2xx（最典型是 401：登录态失效）。 */
export class SseHttpError extends Error {
	constructor(readonly status: number) {
		super(`SSE 连接被拒绝（${status}）`);
		this.name = "SseHttpError";
	}
}

export interface SseHandlers {
	readonly onFrame: (frame: SseFrame) => void;
}

/**
 * 打开一条 SSE 流并一直读到结束；`signal` 中止时抛 `AbortError`（由调用方识别）。
 * 非 2xx 抛 `SseHttpError`，让调用方能区分「凭据失效」与「网络抖动」。
 */
export async function streamSse(url: string, handlers: SseHandlers, signal: AbortSignal): Promise<void> {
	const headers = authHeaders();
	const response = await fetch(url, { headers, signal });
	if (!response.ok) throw new SseHttpError(response.status);
	if (response.body === null) throw new Error("SSE 响应没有可读的流");

	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	const decode = createSseDecoder();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return;
		for (const frame of decode(decoder.decode(value, { stream: true }))) handlers.onFrame(frame);
	}
}
