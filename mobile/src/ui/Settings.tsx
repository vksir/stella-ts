/**
 * 设置页（手机）：关于 / 检查更新 / 退出登录。
 *
 * 抽屉底部的「设置」进入这里。版本信息来自 `/api/app/info`：服务端版本号显示在「关于」，
 * 安卓清单决定是否显示更新入口。下载完成后交给系统安装器，应用内只负责下载与校验状态。
 */
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { stylesFor, type Theme } from "../theme";
import {
	APP_VERSION,
	APP_VERSION_CODE,
	downloadAndInstall,
	fetchAppInfo,
	hasUpdate,
	type AndroidRelease,
} from "../update";

interface Props {
	readonly theme: Theme;
	readonly baseUrl: string;
	readonly onClose: () => void;
	readonly onLogout: () => void;
}

function hostOf(baseUrl: string): string {
	return baseUrl.replace(/^https?:\/\//, "");
}

export function Settings({ theme, baseUrl, onClose, onLogout }: Props): React.ReactElement {
	const styles = stylesFor(theme, makeStyles);
	const p = theme.palette;
	const [serverVersion, setServerVersion] = useState<string | null>(null);
	const [androidVersion, setAndroidVersion] = useState<string | null>(null);
	const [release, setRelease] = useState<AndroidRelease | null>(null);
	const [checking, setChecking] = useState(false);
	const [checked, setChecked] = useState(false);
	const [downloading, setDownloading] = useState(false);
	const [progress, setProgress] = useState(0);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	// 打开设置就拉一次清单：关于里的版本号不必等用户点「检查更新」。
	useEffect(() => {
		let cancelled = false;
		void fetchAppInfo()
			.then((info) => {
				if (cancelled) return;
				setServerVersion(info.version);
				setAndroidVersion(info.android?.versionName ?? null);
				if (hasUpdate(info.android)) setRelease(info.android);
			})
			.catch(() => {
				/* 离线时关于只显示本机版本；检查更新会给出具体错误 */
			});
		return () => {
			cancelled = true;
		};
	}, []);

	const check = (): void => {
		if (checking) return;
		setChecking(true);
		setError(null);
		setNotice(null);
		void fetchAppInfo()
			.then((info) => {
				setServerVersion(info.version);
				setAndroidVersion(info.android?.versionName ?? null);
				const next = hasUpdate(info.android) ? info.android : null;
				setRelease(next);
				setChecked(true);
				setNotice(next === null ? "已是最新版本" : null);
			})
			.catch((cause: unknown) => {
				setError(cause instanceof Error ? cause.message : "检查更新失败");
			})
			.finally(() => setChecking(false));
	};

	const install = (): void => {
		if (release === null || downloading) return;
		setDownloading(true);
		setProgress(0);
		setError(null);
		setNotice(null);
		void downloadAndInstall(release, (ratio) => setProgress(Math.round(ratio * 100)))
			.then(() => {
				setNotice("已打开系统安装器，按提示完成安装");
			})
			.catch((cause: unknown) => {
				setError(cause instanceof Error ? cause.message : "下载或安装失败");
			})
			.finally(() => setDownloading(false));
	};

	return (
		<View style={styles.root}>
			<View style={styles.topbar}>
				<Pressable onPress={onClose} hitSlop={10} style={styles.backButton} accessibilityLabel="返回">
					<Text style={styles.backText}>返回</Text>
				</Pressable>
				<Text style={styles.title}>设置</Text>
				<View style={styles.backButton} />
			</View>

			<ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
				<Text style={styles.sectionLabel}>关于</Text>
				<View style={styles.card}>
					<View style={styles.row}>
						<Text style={styles.rowLabel}>版本</Text>
						<Text style={styles.rowValue}>
							{APP_VERSION}（{APP_VERSION_CODE}）
						</Text>
					</View>
					<View style={styles.row}>
						<Text style={styles.rowLabel}>服务端</Text>
						<Text style={styles.rowValue} numberOfLines={1}>
							{hostOf(baseUrl)}
						</Text>
					</View>
					<View style={styles.row}>
						<Text style={styles.rowLabel}>服务端版本</Text>
						<Text style={styles.rowValue}>{serverVersion ?? "—"}</Text>
					</View>
					<View style={styles.row}>
						<Text style={styles.rowLabel}>安卓版</Text>
						<Text style={styles.rowValue}>{androidVersion ?? "—"}</Text>
					</View>
				</View>

				<Text style={styles.sectionLabel}>更新</Text>
				<View style={styles.card}>
					{release === null ? (
						<Text style={styles.body}>
							{checked ? "当前已是最新版本。" : "检查服务端是否发布了新的安卓安装包。"}
						</Text>
					) : (
						<>
							<Text style={styles.updateTitle}>发现新版本 {release.versionName}</Text>
							<Text style={styles.body}>
								当前 {APP_VERSION}（{APP_VERSION_CODE}）→ 可更新到 {release.versionName}（
								{release.versionCode}）
							</Text>
							<Pressable
								onPress={install}
								disabled={downloading}
								style={[styles.primaryButton, downloading && styles.buttonDisabled]}
								accessibilityRole="button"
								accessibilityLabel="下载并安装"
							>
								{downloading ? (
									<ActivityIndicator size="small" color={p.onAccent} />
								) : (
									<Text style={styles.primaryText}>下载并安装</Text>
								)}
							</Pressable>
							{downloading && (
								<Text style={styles.progressText}>正在下载 {progress}%</Text>
							)}
						</>
					)}
					<Pressable
						onPress={check}
						disabled={checking || downloading}
						style={styles.secondaryButton}
						accessibilityRole="button"
						accessibilityLabel="检查更新"
					>
						<Text style={styles.secondaryText}>{checking ? "检查中…" : "检查更新"}</Text>
					</Pressable>
					{error === null ? null : <Text style={styles.error}>{error}</Text>}
					{notice === null ? null : <Text style={styles.notice}>{notice}</Text>}
				</View>

				<Pressable onPress={onLogout} style={styles.logout} hitSlop={6} accessibilityLabel="退出登录">
					<Text style={styles.logoutText}>退出登录</Text>
				</Pressable>
			</ScrollView>
		</View>
	);
}

type Styles = ReturnType<typeof makeStyles>;

function makeStyles(theme: Theme) {
	const p = theme.palette;
	return StyleSheet.create({
		root: { flex: 1, backgroundColor: p.bg },
		topbar: {
			height: 58,
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			paddingHorizontal: 6,
		},
		backButton: { width: 60, paddingHorizontal: 8, paddingVertical: 8 },
		backText: { color: p.accent, fontSize: theme.size.base },
		title: { color: p.ink, fontSize: theme.size.lg, fontWeight: "600", letterSpacing: -0.2 },
		scroll: { paddingHorizontal: 20, paddingBottom: 32 },
		sectionLabel: {
			color: p.ink4,
			fontSize: theme.size.xs,
			fontWeight: "500",
			letterSpacing: 0.6,
			marginTop: 18,
			marginBottom: 6,
		},
		card: {
			borderWidth: StyleSheet.hairlineWidth,
			borderColor: p.line,
			borderRadius: theme.radius.md,
			backgroundColor: p.surface,
			paddingHorizontal: 14,
			paddingVertical: 5,
		},
		row: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			gap: 16,
			paddingVertical: 10,
			borderBottomWidth: StyleSheet.hairlineWidth,
			borderBottomColor: p.line,
		},
		rowLabel: { color: p.ink4, fontSize: theme.size.sm },
		rowValue: { flexShrink: 1, color: p.ink2, fontSize: theme.size.sm, textAlign: "right" },
		body: { color: p.ink3, fontSize: theme.size.sm, lineHeight: 21, paddingVertical: 8 },
		updateTitle: {
			color: p.ink,
			fontSize: theme.size.base,
			fontWeight: "600",
			paddingTop: 10,
		},
		primaryButton: {
			marginTop: 10,
			marginBottom: 6,
			backgroundColor: p.accent,
			borderRadius: theme.radius.md,
			paddingVertical: 12,
			alignItems: "center",
		},
		primaryText: { color: p.onAccent, fontSize: theme.size.base, fontWeight: "600" },
		buttonDisabled: { opacity: 0.6 },
		progressText: { color: p.ink4, fontSize: theme.size.xs, paddingBottom: 6 },
		secondaryButton: { paddingVertical: 9 },
		secondaryText: { color: p.accent, fontSize: theme.size.sm },
		error: { color: p.danger, fontSize: theme.size.sm, lineHeight: 19, paddingBottom: 8 },
		notice: { color: p.ink4, fontSize: theme.size.sm, lineHeight: 19, paddingBottom: 8 },
		logout: { alignSelf: "flex-start", marginTop: 26, paddingVertical: 4 },
		logoutText: { color: p.ink4, fontSize: theme.size.sm },
	});
}
