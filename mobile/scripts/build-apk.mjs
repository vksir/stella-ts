#!/usr/bin/env node
/**
 * 构建 Android debug APK。
 *
 * 前置：`npm run prebuild:android`（生成 android/）。
 * 环境：
 * - ANDROID_HOME 或 ANDROID_SDK_ROOT：Android SDK 根目录（必填）
 * - JAVA_HOME：JDK 17+（必填；Gradle 不会从 PATH 猜）
 * - STELLA_APK_VARIANT：assembleDebug（默认）/ assembleRelease
 * - STELLA_MAVEN_MIRROR=1：本次构建走 `scripts/maven-mirror.gradle` 的国内镜像
 *
 * 不写死任何个人路径，也不把 local.properties 提交进仓库——它由本脚本按环境生成。
 */

import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveSdk, toHostPath } from "./android-sdk.mjs";

const mobileRoot = resolve(import.meta.dirname, "..");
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

// Windows 的 local.properties 用正斜杠（AGP 对反斜杠转义敏感：写错会抛「文件名语法不正确」）。
// 路径归一在 android-sdk.mjs 里做，resolveSdk 已经返回盘符路径。
const sdkPath = sdkRoot;
writeFileSync(join(androidDir, "local.properties"), `sdk.dir=${sdkPath}\n`, "utf8");

const variant = process.env.STELLA_APK_VARIANT ?? "assembleDebug";
const command = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
const args = [variant, "--console=plain"];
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
};

const result = spawnSync(command, args, {
	cwd: androidDir,
	stdio: "inherit",
	shell: process.platform === "win32",
	env,
});

if (result.error !== undefined) die(`Gradle 启动失败：${result.error.message}`);
if (result.status !== 0) process.exit(result.status ?? 1);

const apkDir = join(androidDir, "app/build/outputs/apk");
if (existsSync(apkDir)) {
	console.log(`\nAPK 输出：${apkDir}`);
}
