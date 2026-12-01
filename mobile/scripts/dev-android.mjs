#!/usr/bin/env node
/**
 * 一条命令跑起 Android 开发环境：模拟器 + faux 服务端 + Metro + adb reverse + 装包。
 *
 * 用法（仓库根）：
 *   npm run dev:android                 # 默认：debug 包 + 模拟器（带窗口）
 *   npm run dev:android -- --headless   # 模拟器无窗口
 *   npm run dev:android -- --device     # 不启模拟器，用已连接的手机（USB 调试）
 *   npm run dev:android -- --reinstall  # 强制重装 debug APK（改了原生依赖后用）
 *   npm run dev:android -- --clear      # Metro 清缓存重启（"改了没生效" 时用）
 *   npm run dev:android -- --release    # 装 release 包（不启 Metro；需要 HTTPS 服务端）
 *   npm run dev:android -- --faux       # 强制 faux 服务端（零 key，固定答复）
 *
 * 环境：
 *   ANDROID_HOME（或 ANDROID_SDK_ROOT）  可选；不设就从 PATH 里的 adb/emulator 反推 SDK 根
 *   PATH 里要有 <sdk>/platform-tools（跑 App 只需这个）
 *   STELLA_TOKEN / provider key           默认直接复用仓库根的 .env（与 web 同一套配置）
 *   STELLA_AVD                            模拟器名，默认 stella
 *   STELLA_DEV_PORT                       服务端端口，默认 5920
 *   STELLA_METRO_PORT                     Metro 端口，默认 8081
 *   STELLA_GPU                            模拟器渲染后端，默认 host（无窗口时 swiftshader_indirect）
 *
 * 生命周期：脚本退出（Ctrl+C）只停它自己起的服务端与 Metro；模拟器留着，下次启动更快。
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { resolveSdk, toolPath, toHostPath } from "./android-sdk.mjs";

const win32 = process.platform === "win32";
const root = resolve(import.meta.dirname, "../..");
const mobileDir = join(root, "mobile");
const serverDir = join(root, "server");
const androidDir = join(mobileDir, "android");
const exe = (name) => (win32 ? `${name}.exe` : name);

const args = new Set(process.argv.slice(2));
const headless = args.has("--headless");
const useDeviceOnly = args.has("--device");
const reinstall = args.has("--reinstall");
const clearMetro = args.has("--clear");
const releaseMode = args.has("--release");
const fauxMode = args.has("--faux") || process.env.STELLA_FAUX === "1";

const STELLA_PORT = Number(process.env.STELLA_DEV_PORT ?? 5920);
const METRO_PORT = Number(process.env.STELLA_METRO_PORT ?? 8081);
const AVD = process.env.STELLA_AVD ?? "stella";
const TOKEN = "dev-token-0123456789abcdef0123456789";

/**
 * 从仓库根的 .env 取一个值。
 *
 * 服务端自己会读 .env（server/src/config.ts），这里读是为了两件事：
 * 知道登录密钥、并在真的没有 provider key 时提前说清楚，而不是等服务端启动崩掉。
 */
function envValue(key) {
	const fromProcess = process.env[key];
	if (fromProcess !== undefined && fromProcess.length > 0) return fromProcess;
	try {
		const text = readFileSync(join(root, ".env"), "utf8");
		for (const line of text.split(/\r?\n/)) {
			const matched = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
			if (matched !== null && matched[1] === key) return matched[2].trim().replace(/^["']|["']$/g, "");
		}
	} catch {
		/* 没有 .env 就走默认值 */
	}
	return undefined;
}

const PROVIDER_KEYS = [
	"STELLA_DEFAULT_MODEL",
	"OPENAI_API_KEY",
	"ANTHROPIC_API_KEY",
	"DEEPSEEK_API_KEY",
	"ZAI_API_KEY",
	"MOONSHOT_API_KEY",
	"OPENROUTER_API_KEY",
	"GROQ_API_KEY",
	"XAI_API_KEY",
];

// 必须在 die() 之前声明：SDK 探测失败时 die() 会先于下面的初始化执行，
// 用 const 的话这里会抛 ReferenceError，把真正的错误盖掉。
const children = [];
let shuttingDown = false;

function die(message, hint) {
	console.error(`\n✖ ${message}`);
	if (hint !== undefined) console.error(`  ${hint}`);
	// 失败时不能把手上的子进程（服务端 / Metro）留成孤儿，下次会占住端口。
	for (const child of children) {
		try {
			child.kill();
		} catch {
			/* 已退出 */
		}
	}
	process.exit(1);
}

// SDK 定位：ANDROID_HOME 优先，没有就从 PATH 里的 adb/emulator 反推。
// 只跑 App 的话把 platform-tools（和 emulator）放进 PATH 就够了。
const resolved = resolveSdk();
if (resolved === undefined) {
	die(
		"找不到 Android SDK。",
		"任选其一：把 <sdk>/platform-tools 加进 PATH；或设 ANDROID_HOME=<sdk 根目录>（盘符路径）。",
	);
}
const sdk = resolved.sdk;
const adbPath = toolPath(sdk, "platform-tools", "adb");
const emulatorPath = toolPath(sdk, "emulator", "emulator");
if (adbPath === "adb" && !existsSync(join(sdk, "platform-tools", exe("adb")))) {
	// toolPath 只有在 SDK 里找不到 adb 时才会退化成裸命令名，这时只能靠 PATH。
	if (run("adb", ["version"]).status !== 0) {
		die("找不到 adb。", `SDK 里没有 ${join(sdk, "platform-tools", exe("adb"))}，PATH 里也没有。`);
	}
}

function run(command, commandArgs, options = {}) {
	return spawnSync(command, commandArgs, { encoding: "utf8", ...options });
}

function shutdown() {
	if (shuttingDown) return;
	shuttingDown = true;
	console.log("\n正在停止服务端与 Metro…");
	for (const child of children) {
		try {
			child.kill();
		} catch {
			/* 已退出 */
		}
	}
	process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// —— 端口占用的处理 ——

function listeningPid(port) {
	if (win32) {
		const out = run("netstat", ["-ano"]).stdout ?? "";
		for (const line of out.split(/\r?\n/)) {
			if (!/LISTENING/.test(line)) continue;
			const parts = line.trim().split(/\s+/);
			if (parts.length < 5) continue;
			const local = parts[1] ?? "";
			if (!local.endsWith(`:${port}`)) continue;
			const pid = Number(parts[parts.length - 1]);
			if (Number.isFinite(pid) && pid > 0) return pid;
		}
		return undefined;
	}
	const out = run("lsof", ["-ti", `:${port}`]).stdout?.trim() ?? "";
	const first = out.split("\n")[0];
	return first === undefined || first.length === 0 ? undefined : Number(first);
}

function commandLineOf(pid) {
	if (win32) {
		const out = run("powershell", [
			"-NoProfile",
			"-Command",
			`(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`,
		]).stdout;
		return (out ?? "").trim();
	}
	return (run("ps", ["-p", String(pid), "-o", "command="]).stdout ?? "").trim();
}

/**
 * 端口被占时只杀自己这类进程（expo/metro/tsx 服务端）：
 * 别人的 8081 不能碰，杀错了比报错更糟。
 */
function reclaimPort(port, label, pattern) {
	const pid = listeningPid(port);
	if (pid === undefined) return true;
	const command = commandLineOf(pid);
	if (!pattern.test(command)) {
		console.error(`\n✖ ${port} 被占用（PID ${pid}，${label}），但它不是本项目的进程：`);
		console.error(`  ${command.slice(0, 160)}`);
		console.error(`  请先自己停掉它，或换端口：STELLA_METRO_PORT=8082 npm run dev:android`);
		process.exit(1);
	}
	console.log(`  ${port} 上有残留的 ${label}（PID ${pid}），重启它`);
	if (win32) run("taskkill", ["/PID", String(pid), "/F", "/T"]);
	else run("kill", ["-9", String(pid)]);
	return true;
}

async function waitFor(url, label, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			const response = await fetch(url);
			if (response.ok) return;
		} catch {
			/* 还没起来 */
		}
		if (Date.now() > deadline) die(`${label} 在 ${Math.round(timeoutMs / 1000)}s 内没有就绪（${url}）`);
		await delay(300);
	}
}

function listDevices() {
	const out = run(adbPath, ["devices"]).stdout ?? "";
	return out
		.split(/\r?\n/)
		.slice(1)
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && line.endsWith("device"))
		.map((line) => line.split(/\s+/)[0]);
}

async function ensureDevice() {
	const existing = listDevices();
	if (existing.length > 0) {
		console.log(`  复用已连接设备：${existing.join(", ")}`);
		return;
	}
	if (useDeviceOnly) die("没有已连接的设备。", "插上手机并开启 USB 调试，或用默认（不带 --device）启动模拟器。");

	if (!existsSync(emulatorPath)) die(`找不到 emulator：${emulatorPath}`);
	const avds = (run(emulatorPath, ["-list-avds"]).stdout ?? "").split(/\r?\n/).map((line) => line.trim());
	if (!avds.includes(AVD)) {
		die(`没有名为 ${AVD} 的 AVD。`, `已创建的有：${avds.filter(Boolean).join("、") || "（无）"}。用 STELLA_AVD=<名字> 指定。`);
	}

	console.log(`  启动模拟器 ${AVD}${headless ? "（无窗口）" : ""}…`);
	// 上次被强杀的模拟器会留下 multiinstance.lock，emulator 会秒退。
	// 所以这里必须接住它自己的输出，而不是盲等 3 分钟。
	const lockPath = join(homedir(), ".android", "avd", `${AVD}.avd`, "multiinstance.lock");
	if (existsSync(lockPath)) {
		console.log(`  发现残留的 ${lockPath}（上次强杀留下的），清掉`);
		try {
			unlinkSync(lockPath);
		} catch {
			/* 正在被真正的实例占用时会失败，下面交给 emulator 自己报错 */
		}
	}

	// 默认走宿主 GPU（-gpu host）。emulator 的 auto 在没有 Vulkan 的 Windows 上会退到
	// SwiftShader（纯 CPU 光栅化），点击、滚动都会明显发慢；host 走 OpenGL 就不需要 Vulkan。
	const gpu = process.env.STELLA_GPU ?? (headless ? "swiftshader_indirect" : "host");
	const emulatorArgs = ["-avd", AVD, "-no-snapshot", "-no-audio", "-no-boot-anim", "-gpu", gpu];
	const emulator = spawn(emulatorPath, emulatorArgs, { stdio: ["ignore", "pipe", "pipe"], detached: true });
	let emulatorLog = "";
	emulator.stdout?.on("data", (chunk) => {
		emulatorLog += chunk.toString();
	});
	emulator.stderr?.on("data", (chunk) => {
		emulatorLog += chunk.toString();
	});
	emulator.unref();

	const deadline = Date.now() + 180_000;
	for (;;) {
		if (emulator.exitCode !== null) {
			die(
				`模拟器启动后立即退出（退出码 ${emulator.exitCode}）`,
				`${emulatorLog.trim().slice(-700) || "（没有输出）"}\n  常见原因：残留 multiinstance.lock、AVD 镜像损坏、显卡驱动。删掉 ${lockPath} 后重试。`,
			);
		}
		const devices = listDevices();
		if (devices.length > 0) {
			const booted = (run(adbPath, ["shell", "getprop", "sys.boot_completed"]).stdout ?? "").trim();
			if (booted === "1") {
				console.log(`  模拟器已就绪（${devices[0]}）`);
				return;
			}
		}
		if (Date.now() > deadline) {
			die(`模拟器 3 分钟内没有启动完成。`, `${emulatorLog.trim().slice(-500) || "（没有输出）"}\n  也可以手动跑：emulator -avd ${AVD}`);
		}
		await delay(2000);
	}
}

// —— 主流程 ——

console.log("\nStella · Android 开发环境\n");

console.log("1/5 检查端口");
reclaimPort(METRO_PORT, "Metro", /expo|metro/i);
reclaimPort(STELLA_PORT, "Stella 服务端", /tsx|server[\\/]src[\\/]main/i);

const hasProvider = PROVIDER_KEYS.some((key) => {
	const value = envValue(key);
	return value !== undefined && value.length > 0;
});
if (!fauxMode && !hasProvider) {
	die(
		"仓库根 .env 里没有可用的 provider key。",
		"配一个 provider 的 key（或 STELLA_DEFAULT_MODEL），或加 --faux 用内置示例答复。",
	);
}
// 两种模式共用同一个密钥，手机登录一次就够：优先 .env，只有 faux 且 .env 没配时才用内置 dev 密钥。
const tokenFromEnv = envValue("STELLA_TOKEN");
if (!fauxMode && tokenFromEnv === undefined) {
	die("仓库根 .env 里没有 STELLA_TOKEN。", "加一行 STELLA_TOKEN=<登录密钥>，或加 --faux 跳过登录。");
}
const token = tokenFromEnv ?? TOKEN;
console.log(fauxMode ? "2/5 启动服务端（faux，内置示例答复）" : "2/5 启动服务端（真实 provider，配置来自仓库根 .env）");
const serverLog = [];
const server = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
	cwd: serverDir,
	env: {
		...process.env,
		...(fauxMode ? { STELLA_FAUX: "1", STELLA_FAUX_RATE: process.env.STELLA_DEV_RATE ?? "8" } : {}),
		STELLA_TOKEN: token,
		STELLA_PORT: String(STELLA_PORT),
		STELLA_HOST: "127.0.0.1",
		STELLA_DATA_DIR: join(root, "data"),
	},
	stdio: ["ignore", "pipe", "pipe"],
});
children.push(server);
// 透传服务端日志：provider 报错、鉴权失败、工具异常都只在这里出现，
// 全吞掉的话前端只能看到「没有回答」，没法定位。
const relayServer = (chunk) => {
	const text = chunk.toString();
	serverLog.push(text);
	for (const line of text.split(new RegExp("\r?\n"))) {
		if (line.trim().length > 0) process.stdout.write(`  [server] ${line}\n`);
	}
};
server.stdout.on("data", relayServer);
server.stderr.on("data", relayServer);
server.on("exit", (code) => {
	if (!shuttingDown) {
		console.error(`\n✖ 服务端退出（${code}）\n${serverLog.join("").slice(-2000)}`);
		process.exit(1);
	}
});
await waitFor(`http://127.0.0.1:${STELLA_PORT}/api/health`, "服务端", 30_000);
console.log(`  http://127.0.0.1:${STELLA_PORT}/api/health 通过`);

console.log("3/5 启动 Metro");
// npm workspaces 会把 expo 装成嵌套（mobile/node_modules/expo），不能写死根路径。
let expoCli;
try {
	const mobileRequire = createRequire(join(mobileDir, "package.json"));
	expoCli = join(dirname(mobileRequire.resolve("expo/package.json")), "bin", "cli");
} catch {
	die("找不到 Expo CLI。", "先在仓库根跑 npm install。");
}
const metroArgs = [expoCli, "start", "--port", String(METRO_PORT)];
if (clearMetro) metroArgs.push("--clear");
const metro = spawn(process.execPath, metroArgs, {
	cwd: mobileDir,
	// npm run 会设 INIT_CWD 为调用目录（仓库根），Expo 拿它当 projectRoot，
	// 于是去找 stella-ts/index.ts 而报 UnableToResolveError。强制指回 mobile。
	env: { ...process.env, INIT_CWD: mobileDir },
	stdio: ["ignore", "pipe", "pipe"],
});
children.push(metro);
let metroLog = "";
metro.stdout.on("data", (chunk) => {
	metroLog += chunk.toString();
});
metro.stderr.on("data", (chunk) => {
	metroLog += chunk.toString();
});
metro.on("exit", (code) => {
	if (!shuttingDown) {
		console.error(`\n✖ Metro 退出（${code}）\n${metroLog.slice(-2000)}`);
		process.exit(1);
	}
});
await waitFor(`http://127.0.0.1:${METRO_PORT}/status`, "Metro", 90_000);
console.log(`  Metro 在 ${METRO_PORT}`);

console.log("4/5 准备设备");
await ensureDevice();
run(adbPath, ["reverse", `tcp:${METRO_PORT}`, `tcp:${METRO_PORT}`]);
run(adbPath, ["reverse", `tcp:${STELLA_PORT}`, `tcp:${STELLA_PORT}`]);
console.log(`  adb reverse：设备 ${METRO_PORT} → 宿主 ${METRO_PORT}，设备 ${STELLA_PORT} → 宿主 ${STELLA_PORT}`);

console.log("5/5 安装并启动");
const variant = releaseMode ? "release" : "debug";
const apk = join(androidDir, "app", "build", "outputs", "apk", variant, `app-${variant}.apk`);
if (!existsSync(apk)) {
	die(`没有 ${variant} APK：${apk}`, `先构建：npm run build:apk --workspace @stella/mobile${releaseMode ? "（并设 STELLA_APK_VARIANT=assembleRelease）" : ""}`);
}

const installed = (run(adbPath, ["shell", "pm", "path", "com.stella.mobile"]).stdout ?? "").includes("package:");
if (!installed || reinstall) {
	console.log(`  安装 ${variant} APK…`);
	const result = run(adbPath, ["install", "-r", apk], { stdio: "inherit" });
	if (result.status !== 0) die("安装失败。", "试试 adb uninstall com.stella.mobile 后重跑。");
} else {
	console.log("  已安装，跳过（原生依赖变了就加 --reinstall）");
}

// 先停再起：dev 下 App 已在跑时 am start 只会回到原 Activity，不会重新拉 bundle。
run(adbPath, ["shell", "am", "force-stop", "com.stella.mobile"]);
run(adbPath, ["shell", "am", "start", "-n", "com.stella.mobile/.MainActivity"]);
if (!releaseMode) {
	console.log("  首次启动要等 Metro 打包（约 30–60 秒），白屏是正常的");
}

console.log(`
────────────────────────────────────────
 服务端地址： http://127.0.0.1:${STELLA_PORT}
 登录密钥：   ${token === TOKEN ? TOKEN : "见仓库根 .env 的 STELLA_TOKEN"}
 ${releaseMode
		? "release 包禁止明文 HTTP：上面的 http 地址会被拒绝，需要 HTTPS 反代。"
		: "改 mobile/src 会自动热更新。改了原生依赖才需要 --reinstall。"}
 Ctrl+C 停止服务端与 Metro（模拟器保留）
────────────────────────────────────────
`);

await new Promise(() => {});
