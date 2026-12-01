/**
 * 输入区：多行输入 + 发送/停止。
 *
 * 键盘处理交给平台：Android 用 adjustResize（默认），iOS 用 KeyboardAvoidingView。
 */
import { useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { stylesFor, type Theme } from "../theme";

interface Props {
	readonly theme: Theme;
	readonly busy: boolean;
	readonly sending: boolean;
	readonly connected: boolean;
	/** 没有当前会话时，"连接断开"和"正在连接"都是误导。 */
	readonly hasConversation: boolean;
	readonly onSend: (text: string) => void;
	readonly onStop: () => void;
}

export function Composer({ theme, busy, sending, connected, hasConversation, onSend, onStop }: Props): React.ReactElement {
	const styles = stylesFor(theme, makeStyles);
	const [text, setText] = useState("");

	const submit = (): void => {
		if (text.trim().length === 0 || sending) return;
		onSend(text);
		setText("");
	};

	return (
		<View style={styles.wrap}>
			<View style={styles.box}>
				<TextInput
					style={styles.input}
					value={text}
					onChangeText={setText}
					placeholder={
						hasConversation ? (connected ? "发消息…" : "连接已断开，正在重连…") : "发消息开始新会话"
					}
					placeholderTextColor={theme.palette.ink5}
					multiline
					textAlignVertical="top"
					scrollEnabled
					editable={!sending}
				/>
				{busy ? (
					<Pressable onPress={onStop} style={[styles.action, styles.stop]} accessibilityLabel="停止">
						<View style={styles.stopSquare} />
					</Pressable>
				) : (
					<Pressable
						onPress={submit}
						disabled={text.trim().length === 0 || sending}
						style={[styles.action, styles.send, (text.trim().length === 0 || sending) && styles.sendDisabled]}
						accessibilityLabel="发送"
					>
						{sending ? <ActivityIndicator size="small" color={theme.palette.onAccent} /> : <Text style={styles.sendGlyph}>↑</Text>}
					</Pressable>
				)}
			</View>
			<View style={styles.hintRow}>
				<Text style={styles.hint}>
					{busy
						? "运行中 · 发送会排队"
						: !hasConversation || connected
							? " "
							: "连接已断开，正在重连…"}
				</Text>
			</View>
		</View>
	);
}

function makeStyles(theme: Theme) {
	const p = theme.palette;
	return StyleSheet.create({
		wrap: {
			backgroundColor: p.bg,
			paddingHorizontal: 16,
			paddingTop: 10,
			paddingBottom: Platform.OS === "ios" ? 10 : 12,
		},
		box: {
			flexDirection: "row",
			alignItems: "flex-end",
			gap: 6,
			backgroundColor: p.surface,
			borderRadius: theme.radius.lg,
			borderWidth: StyleSheet.hairlineWidth,
			borderColor: p.lineStrong,
			paddingLeft: 16,
			paddingRight: 6,
			paddingVertical: 6,
			// 不用 elevation：Android 新架构下它会把阴影渲染成实心黑块压住输入框。
		},
		input: {
			flex: 1,
			minHeight: 40,
			maxHeight: 140,
			color: p.ink,
			fontSize: theme.size.base,
			lineHeight: theme.leading(theme.size.base, 1.5),
			paddingTop: 9,
			paddingBottom: 9,
		},
		action: {
			width: 36,
			height: 36,
			borderRadius: 18,
			alignItems: "center",
			justifyContent: "center",
			marginBottom: 1,
		},
		send: { backgroundColor: p.accent },
		sendDisabled: { backgroundColor: p.surface3 },
		sendGlyph: { color: p.onAccent, fontSize: 18, fontWeight: "600", marginTop: -2 },
		stop: { backgroundColor: p.dangerSoft, borderWidth: 1, borderColor: p.danger },
		stopSquare: { width: 10, height: 10, borderRadius: 2, backgroundColor: p.danger },
		hintRow: { height: 16, justifyContent: "center", paddingHorizontal: 6, paddingTop: 4 },
		hint: { color: p.ink5, fontSize: theme.size.xs, letterSpacing: 0.2 },
	});
}
