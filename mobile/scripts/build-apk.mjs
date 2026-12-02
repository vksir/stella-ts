#!/usr/bin/env node
/**
 * 构建 Android APK 并生成部署用的清单（`downloads/android/latest.json`）。
 *
 * 前置：`npm run prebuild:android`（生成 android/）。
 * 环境：
 * - ANDROID_HOME 或 ANDROID_SDK_ROOT：Android SDK 根目录（必填）
 * - JAVA_HOME：JDK 17+（必填；Gradle 不会从 PATH 猜）
 * - STELLA_APK_VARIANT：assembleRelease（默认，可覆盖安装更新）/ assembleDebug
 * - STELLA_ANDROID_ARCHITECTURES：打包的 ABI，默认 arm64-v8a,x86_64
 *   （手机用 arm64；x86_64 留给模拟器装 release 包。全量构建约 65MB，按需再减）
 * - STELLA_APK_OUT：输出目录，默认仓库根 downloads/android
 * - STELLA_MAVEN_MIRROR=1：本次构建走 `scripts/maven-mirror.gradle` 的国内镜像
 *
 * 不写死任何个人路径，也不把 local.properties 提交进仓库——它由本脚本按环境生成。
 * 签名密钥首次从 prebuild 的 debug.keystore 复制到 `~/.stella/android/stella.keystore`
 * （可用 STELLA_ANDROID_KEYSTORE 覆盖），之后每次构建都复用它：prebuild 会清空 android/，
 * 不持久化的话每次签名都变，旧版本无法覆盖安装。
 *
 * 版本号：读 mobile/app.json 的 expo.version / android.versionCode，注入
 * EXPO_PUBLIC_STELLA_VERSION / EXPO_PUBLIC_STELLA_VERSION_CODE（Metro 打包时内联进 JS），
 * 同时写进 latest.json 供服务端 /api/app/info 与客户端更新判断使用。
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { resolveSdk, toHostPath } from "./android-sdk.mjs";

const mobileRoot = resolve(import.meta.dirname, "..");
const repoRoot = resolve(mobileRoot, "..");
const androidDir = join(mobileRoot, "android");

function die(message, hint) {
	console.error(`\n${message}`);
	if (hint !== undefined) console.error(hint);
	process.exit(1);
}

if (!existsSync(androidDir)) {
	die("android/ 不存在。", "先跑：npm run prebuild:android");
}

// SDK 定位与 dev-android 共用：ANDROID_HOME 优先，没有就从 PATH 里的 adb 反推。
const resolved = resolveSdk();
if (resolved === undefined) {
	die(
		"找不到 Android SDK。",
		"任选其一：把 <sdk>/platform-tools 加进 PATH；或设 ANDROID_HOME=<sdk 根目录>（盘符路径）。",
	);
}
if (process.env.JAVA_HOME === undefined || process.env.JAVA_HOME.length === 0) {
	die("没有 JAVA_HOME。", "安装 JDK 17+ 并设置 JAVA_HOME（Gradle 不会从 PATH 猜）。");
}
const sdkRoot = resolved.sdk;
console.log(`SDK：${sdkRoot}（来自 ${resolved.source}）`);

const appJson = JSON.parse(readFileSync(join(mobileRoot, "app.json"), "utf8"));
const expo = appJson.expo ?? {};
const versionName = typeof expo.version === "string" ? expo.version : "0.1.0";
const versionCode = Number.isInteger(expo.android?.versionCode) ? expo.android.versionCode : 1;
console.log(`App 版本：${versionName}（versionCode ${versionCode}）`);

// Windows 的 local.properties 用正斜杠（AGP 对反斜杠转义敏感：写错会抛「文件名语法不正确」）。
// 路径归一在 android-sdk.mjs 里做，resolveSdk 已经返回盘符路径。
const sdkPath = sdkRoot;
writeFileSync(join(androidDir, "local.properties"), `sdk.dir=${sdkPath}\n`, "utf8");

// 签名：expo prebuild 每次都会清空重建 android/，debug.keystore 也随之换新；
// 如果每次都用新的，装过旧版的手机无法覆盖安装（INSTALL_FAILED_UPDATE_INCOMPATIBLE）。
// 因此把第一次生成的 keystore 存到仓库外，后续构建前再放回 android/app/。
const keystorePath =
	process.env.STELLA_ANDROID_KEYSTORE ?? join(homedir(), ".stella", "android", "stella.keystore");
const androidKeystore = join(androidDir, "app", "debug.keystore");
if (existsSync(keystorePath)) {
	copyFileSync(keystorePath, androidKeystore);
	console.log(`签名：复用 ${keystorePath}`);
} else if (existsSync(androidKeystore)) {
	mkdirSync(dirname(keystorePath), { recursive: true });
	copyFileSync(androidKeystore, keystorePath);
	console.log(`签名：首次保存到 ${keystorePath}（以后构建都用它）`);
} else {
	die("找不到签名密钥。", "先跑：npm run prebuild:android（生成 android/app/debug.keystore）");
}

const variant = process.env.STELLA_APK_VARIANT ?? "assembleRelease";
const architectures = process.env.STELLA_ANDROID_ARCHITECTURES ?? "arm64-v8a,x86_64";
const command = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
const args = [variant, `-PreactNativeArchitectures=${architectures}`, "--console=plain"];
if (process.env.STELLA_MAVEN_MIRROR === "1") {
	args.push("-I", join(mobileRoot, "scripts/maven-mirror.gradle"));
}
// Gradle 子进程也要拿到宿主风格路径：MSYS 的 /c/... 在 JDK 里是相对路径，
// AGP 会把它当成项目内目录去 canonicalFile，抛「文件名、目录名或卷标语法不正确」。
const env = {
	...process.env,
	ANDROID_HOME: sdkPath,
	ANDROID_SDK_ROOT: sdkPath,
	// 同上：gradlew 会把 JAVA_HOME 拼成 "$JAVA_HOME/bin/java"，MSYS 路径拼出来不合法。
	JAVA_HOME: toHostPath(process.env.JAVA_HOME),
	EXPO_PUBLIC_STELLA_VERSION: versionName,
	EXPO_PUBLIC_STELLA_VERSION_CODE: String(versionCode),
};

const result = spawnSync(command, args, {
	cwd: androidDir,
	stdio: "inherit",
	shell: process.platform === "win32",
	env,
});

if (result.error !== undefined) die(`Gradle 启动失败：${result.error.message}`);
if (result.status !== 0) process.exit(result.status ?? 1);

// assembleRelease → release，assembleDebug → debug；AGP 也可能把 APK 放在 apk/<variant>/ 下。
const flavor = variant.replace(/^assemble/, "").toLowerCase();
const apkDir = join(androidDir, "app/build/outputs/apk");
const candidates = [join(apkDir, flavor, `app-${flavor}.apk`), join(apkDir, `app-${flavor}.apk`)];
const builtApk = candidates.find((path) => existsSync(path));
if (builtApk === undefined) die(`构建结束但没有找到 APK（${candidates.join(" 或 ")}）`);

const outDir = process.env.STELLA_APK_OUT ?? join(repoRoot, "downloads/android");
mkdirSync(outDir, { recursive: true });
const outApk = join(outDir, "stella-android.apk");
copyFileSync(builtApk, outApk);

const bytes = readFileSync(outApk);
const manifest = {
	versionName,
	versionCode,
	fileName: "stella-android.apk",
	sizeBytes: statSync(outApk).size,
	sha256: createHash("sha256").update(bytes).digest("hex"),
	builtAt: new Date().toISOString(),
};
writeFileSync(join(outDir, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

const sizeMb = (manifest.sizeBytes / 1024 / 1024).toFixed(1);
console.log(`\nAPK：${outApk}（${sizeMb} MB）`);
console.log(`清单：${join(outDir, "latest.json")}`);
console.log(`版本：${versionName}（versionCode ${versionCode}）`);
