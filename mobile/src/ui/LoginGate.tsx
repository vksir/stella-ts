/**
 * 登录页：服务端地址 + 登录密钥。
 *
 * 与网页版的差别：网页与服务端同源，地址是隐含的；手机必须显式填写
 * （反代 + HTTPS 的对外地址），所以地址也在这里输入并记住。
 */
import { useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { stylesFor, type Theme } from "../theme";

interface Props {
	readonly theme: Theme;
	readonly baseUrl: string;
	readonly error: string | null;
	readonly onSubmit: (address: string, key: string) => void;
}

export function LoginGate({ theme, baseUrl, error, onSubmit }: Props): React.ReactElement {
	const styles = stylesFor(theme, makeStyles);
	const [address, setAddress] = useState(baseUrl);
	const [key, setKey] = useState("");
	const [busy, setBusy] = useState(false);

	const submit = (): void => {
		if (busy) return;
		setBusy(true);
		onSubmit(address, key);
	};

	// 失败时解禁按钮：不等固定超时，让错误文案与可重试状态同时到达。
	useEffect(() => {
		if (error !== null) setBusy(false);
	}, [error]);

	return (
		<KeyboardAvoidingView
			style={styles.root}
			behavior={Platform.OS === "ios" ? "padding" : undefined}
		>
			<ScrollView
				contentContainerStyle={styles.scroll}
				keyboardShouldPersistTaps="handled"
				showsVerticalScrollIndicator={false}
			>
				<Text style={styles.brand}>Stella</Text>
				<Text style={styles.tagline}>日常智能体</Text>

				<View style={styles.card}>
					<Text style={styles.label}>服务端地址</Text>
					<TextInput
						style={styles.input}
						value={address}
						onChangeText={setAddress}
						placeholder="https://stella.example.com"
						placeholderTextColor={theme.palette.ink5}
						autoCapitalize="none"
						autoCorrect={false}
						keyboardType="url"
						inputMode="url"
					/>

					<Text style={[styles.label, styles.labelGap]}>登录密钥</Text>
					<TextInput
						style={styles.input}
						value={key}
						onChangeText={setKey}
						placeholder="STELLA_TOKEN"
						placeholderTextColor={theme.palette.ink5}
						secureTextEntry
						autoCapitalize="none"
						autoCorrect={false}
						onSubmitEditing={submit}
					/>

					{error === null ? null : <Text style={styles.error}>{error}</Text>}

					<Pressable
						onPress={submit}
						disabled={busy}
						style={[styles.button, busy && styles.buttonDisabled]}
					>
						{busy ? <ActivityIndicator size="small" color={theme.palette.onAccent} /> : <Text style={styles.buttonText}>连接</Text>}
					</Pressable>

					<Text style={styles.note}>
						地址填反向代理的 HTTPS 地址；密钥即服务端 .env 里的 STELLA_TOKEN。
					</Text>
				</View>
			</ScrollView>
		</KeyboardAvoidingView>
	);
}

function makeStyles(theme: Theme) {
	const p = theme.palette;
	return StyleSheet.create({
		root: { flex: 1, backgroundColor: p.bg },
		scroll: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 28, paddingVertical: 32 },
		brand: { color: p.ink, fontSize: 40, fontFamily: theme.font.serif, letterSpacing: -1.6 },
		tagline: { color: p.ink4, fontSize: theme.size.base, marginTop: 6, marginBottom: 34, letterSpacing: 0.3 },
		card: { gap: 7 },
		label: { color: p.ink4, fontSize: theme.size.xs, fontWeight: "500", letterSpacing: 0.5 },
		labelGap: { marginTop: 16 },
		input: {
			borderWidth: StyleSheet.hairlineWidth,
			borderColor: p.lineStrong,
			backgroundColor: p.surface,
			borderRadius: theme.radius.md,
			paddingHorizontal: 14,
			paddingVertical: 13,
			color: p.ink,
			fontSize: theme.size.base,
		},
		error: { color: p.danger, fontSize: theme.size.sm, marginTop: 10, lineHeight: 19 },
		button: {
			marginTop: 26,
			backgroundColor: p.accent,
			borderRadius: theme.radius.md,
			paddingVertical: 15,
			alignItems: "center",
		},
		buttonDisabled: { opacity: 0.6 },
		buttonText: { color: p.onAccent, fontSize: theme.size.base, fontWeight: "600", letterSpacing: 0.4 },
		note: { color: p.ink5, fontSize: theme.size.xs, lineHeight: 18, marginTop: 18, letterSpacing: 0.2 },
	});
}
