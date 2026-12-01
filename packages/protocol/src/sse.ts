/**
 * SSE 帧解析：纯函数，Web 与移动端共用。
 *
 * 帧语法极简——服务端只发 `event: view|ping` + 单行 JSON，`data` 不会跨行
 * （`JSON.stringify` 会把换行转义）。连接与重连由各端的传输层负责。
 */

export interface SseFrame {
	readonly event: string;
	readonly data: string;
}


export function createSseDecoder(): (chunk: string) => SseFrame[] {
	let buffer = "";
	return (chunk: string): SseFrame[] => {
		buffer += chunk;
		const frames: SseFrame[] = [];
		for (;;) {
			const boundary = /\r?\n\r?\n/.exec(buffer);
			if (boundary === null) break;
			const raw = buffer.slice(0, boundary.index);
			buffer = buffer.slice(boundary.index + boundary[0].length);
			const frame = parseFrame(raw);
			if (frame !== undefined) frames.push(frame);
		}
		return frames;
	};
}

function parseFrame(raw: string): SseFrame | undefined {
	let event = "message";
	const data: string[] = [];
	for (const line of raw.split(/\r?\n/)) {
		if (line.length === 0 || line.startsWith(":")) continue;
		const colon = line.indexOf(":");
		const field = colon < 0 ? line : line.slice(0, colon);
		let value = colon < 0 ? "" : line.slice(colon + 1);
		if (value.startsWith(" ")) value = value.slice(1);
		if (field === "event") event = value;
		else if (field === "data") data.push(value);
	}
	// 只有一个空行（心跳帧之间）时没有可派发的字段。
	if (data.length === 0 && event === "message") return undefined;
	return { event, data: data.join("\n") };
}
