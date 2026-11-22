/**
 * 浏览器平台能力兜底。
 *
 * 有些 Web API 只在**安全上下文**（HTTPS，或 localhost / 127.0.0.1）里存在：`crypto.randomUUID()`、
 * `navigator.clipboard` 都属于这一类。用明文 HTTP 访问（局域网 IP、公网端口直连）时它们直接是
 * `undefined`，调用点会同步抛 TypeError——本地 `npm run dev` 是 localhost，所以开发时发现不了。
 * 这里统一收口，按能力逐级降级，不要求部署必须是 HTTPS。
 */

type CryptoLike = {
	randomUUID?: () => string;
	getRandomValues?: <T extends Uint8Array>(array: T) => T;
};

type NavigatorLike = { clipboard?: { writeText?: (text: string) => Promise<void> } };

type DocumentLike = {
	createElement: (tag: string) => {
		value: string;
		style: { position: string; top: string; opacity: string };
		setAttribute: (name: string, value: string) => void;
		select: () => void;
		remove: () => void;
	};
	body: { appendChild: (node: unknown) => unknown };
	execCommand?: (command: string) => boolean;
};

const HEX = "0123456789abcdef";

function randomBytes(length: number): Uint8Array {
	const source = (globalThis as { crypto?: CryptoLike }).crypto;
	const bytes = new Uint8Array(length);
	if (typeof source?.getRandomValues === "function") {
		source.getRandomValues(bytes);
		return bytes;
	}
	// 最后兜底：这些 ID 只用于前端把「乐观消息」和回包对上，不是安全用途
	for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
	return bytes;
}

/** 请求 ID（UUID v4）。`crypto.randomUUID` 缺失时用 `getRandomValues` 自己拼。 */
export function newRequestId(): string {
	const source = (globalThis as { crypto?: CryptoLike }).crypto;
	if (typeof source?.randomUUID === "function") return source.randomUUID();
	const bytes = randomBytes(16);
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	let out = "";
	for (let i = 0; i < bytes.length; i += 1) {
		if (i === 4 || i === 6 || i === 8 || i === 10) out += "-";
		const byte = bytes[i] ?? 0;
		out += HEX.charAt(byte >>> 4) + HEX.charAt(byte & 0x0f);
	}
	return out;
}

/**
 * 复制文本。`navigator.clipboard` 缺失（明文 HTTP）时退回隐藏 textarea + `execCommand("copy")`。
 * 失败一律 reject，由调用方决定提示文案。
 */
export async function copyText(text: string): Promise<void> {
	const clipboard = (globalThis as { navigator?: NavigatorLike }).navigator?.clipboard;
	if (typeof clipboard?.writeText === "function") {
		await clipboard.writeText(text);
		return;
	}

	const doc = (globalThis as { document?: DocumentLike }).document;
	if (doc === undefined || typeof doc.execCommand !== "function") {
		throw new Error("当前浏览器不支持复制");
	}
	const area = doc.createElement("textarea");
	area.value = text;
	area.setAttribute("readonly", "");
	area.style.position = "fixed";
	area.style.top = "-1000px";
	area.style.opacity = "0";
	doc.body.appendChild(area);
	try {
		area.select();
		if (!doc.execCommand("copy")) throw new Error("复制被浏览器拒绝");
	} finally {
		area.remove();
	}
}
