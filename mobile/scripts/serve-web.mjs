#!/usr/bin/env node
/**
 * 临时验证服务器：把 `expo export --platform web` 的产物托管起来，
 * 并把 `/api/*` 反向代理到本机 Stella。
 *
 * 为什么要它：App 的网络层给的是绝对地址（`baseUrl + path`），Web 导出产物没有
 * 同源代理；而 Stella 不设 CORS（原生 App 不需要）。这里补一层同源代理，
 * 让「手机端 UI 在浏览器里跑一遍」成为可重复的验证手段。
 *
 * 用法：
 *   node serve-web.mjs <webDir> <targetOrigin> [port]
 *
 * 稳定性要点：代理的上游可能在流已经开始之后断开（SSE 被 kill、服务重启），
 * 这时头已经发出去，不能再 writeHead(502)——否则整个进程会因 ERR_HTTP_HEADERS_SENT 退出。
 */

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";

const [webDir, target, portArg] = process.argv.slice(2);
if (webDir === undefined || target === undefined) {
	console.error("用法：node serve-web.mjs <webDir> <targetOrigin> [port]");
	process.exit(1);
}
const port = Number(portArg ?? 5921);

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".ico": "image/x-icon",
	".png": "image/png",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
};

const HOP_BY_HOP = new Set(["host", "connection", "keep-alive", "transfer-encoding", "upgrade", "accept-encoding"]);

function fail(response, status, message) {
	if (response.headersSent) {
		response.destroy();
		return;
	}
	response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
	response.end(JSON.stringify({ error: message }));
}

async function proxy(request, response) {
	const headers = {};
	for (const [name, value] of Object.entries(request.headers)) {
		if (!HOP_BY_HOP.has(name.toLowerCase()) && value !== undefined) headers[name] = value;
	}
	const hasBody = request.method !== "GET" && request.method !== "HEAD";
	let upstream;
	try {
		upstream = await fetch(`${target}${request.url}`, {
			method: request.method,
			headers,
			body: hasBody ? request : undefined,
			duplex: hasBody ? "half" : undefined,
			redirect: "manual",
		});
	} catch (error) {
		fail(response, 502, `上游不可达：${String(error)}`);
		return;
	}
	const outHeaders = {};
	for (const [name, value] of upstream.headers.entries()) {
		if (name.toLowerCase() === "transfer-encoding") continue;
		outHeaders[name] = value;
	}
	response.writeHead(upstream.status, outHeaders);
	response.flushHeaders();
	if (upstream.body === null) {
		response.end();
		return;
	}
	try {
		for await (const chunk of upstream.body) {
			if (response.writableEnded) break;
			response.write(chunk);
		}
	} catch {
		// 上游在流中间断开（服务重启 / kill）：直接把下游也断掉，不重写头。
		response.destroy();
		return;
	}
	response.end();
}

async function serveStatic(request, response) {
	const pathname = (request.url ?? "/").split("?")[0] ?? "/";
	const file = join(webDir, pathname === "/" ? "index.html" : pathname);
	try {
		const buffer = await readFile(file);
		if (response.headersSent) return;
		response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
		response.end(buffer);
	} catch {
		// SPA 回退：未知路径都交给 index.html
		try {
			const buffer = await readFile(join(webDir, "index.html"));
			if (response.headersSent) return;
			response.writeHead(200, { "content-type": MIME[".html"] });
			response.end(buffer);
		} catch (error) {
			fail(response, 404, `找不到文件：${String(error)}`);
		}
	}
}

createServer((request, response) => {
	if ((request.url ?? "/").startsWith("/api/")) {
		proxy(request, response).catch((error) => fail(response, 502, String(error)));
		return;
	}
	serveStatic(request, response).catch((error) => fail(response, 500, String(error)));
}).listen(port, "127.0.0.1", () => {
	console.log(`serving ${webDir} on http://127.0.0.1:${port} → ${target}`);
});
