/**
 * 上下文页：与 web 的「上下文」tab 对齐——占用条、分解、模型、系统提示词与工具声明。
 */
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { ContextOccupancy, ConversationPrompt, ModelRefPayload } from "@stella/protocol";
import { stylesFor, type Theme } from "../theme";

interface Props {
	readonly theme: Theme;
	readonly context: ContextOccupancy | null;
	readonly prompt: ConversationPrompt | null;
	readonly model: ModelRefPayload | null;
	readonly onRefresh: () => void;
}

export function ContextView({ theme, context, prompt, model, onRefresh }: Props): React.ReactElement {
	const styles = stylesFor(theme, makeStyles);
	const [showSystem, setShowSystem] = useState(false);
	const [openTool, setOpenTool] = useState<string | null>(null);

	const used = context?.usedTokens ?? 0;
	const windowTokens = context?.windowTokens ?? null;
	// 服务端的 percent 是 0–100（见 server/src/api.ts 的 ContextOccupancy），不是 0–1。
	const percent =
		context?.percent ??
		(windowTokens !== null && windowTokens > 0 ? Math.min((used / windowTokens) * 100, 100) : null);

	return (
		<ScrollView style={styles.root} contentContainerStyle={styles.content}>
			<View style={styles.card}>
				<View style={styles.cardHead}>
					<Text style={styles.cardTitle}>上下文占用</Text>
					<Pressable onPress={onRefresh}>
						<Text style={styles.refresh}>刷新</Text>
					</Pressable>
				</View>
				<Text style={styles.big}>
					{formatTokens(used)}
					<Text style={styles.bigDim}>{windowTokens === null ? "" : ` / ${formatTokens(windowTokens)}`}</Text>
				</Text>
				<View style={styles.barTrack}>
					<View
						style={[
							styles.barFill,
							{
								width: `${Math.round(percent ?? 0)}%`,
								backgroundColor: (percent ?? 0) > 85 ? theme.palette.danger : theme.palette.accent,
							},
						]}
					/>
				</View>
				{context === null ? null : (
					<View style={styles.breakdown}>
						<Breakdown label="系统" value={context.breakdown.system} styles={styles} />
						<Breakdown label="工具" value={context.breakdown.tools} styles={styles} />
						<Breakdown label="消息" value={context.breakdown.messages} styles={styles} />
					</View>
				)}
				{context?.estimated === true ? <Text style={styles.note}>按字符估算（最近一次请求没有用量）</Text> : null}
			</View>

			<View style={styles.card}>
				<Text style={styles.cardTitle}>模型</Text>
				<Text style={styles.value}>{model === null ? "未知" : `${model.provider} / ${model.modelId}`}</Text>
			</View>

			<Pressable onPress={() => setShowSystem((value) => !value)} style={styles.card}>
				<View style={styles.cardHead}>
					<Text style={styles.cardTitle}>系统提示词</Text>
					<Text style={styles.refresh}>{showSystem ? "收起" : "展开"}</Text>
				</View>
				<Text style={styles.value} numberOfLines={showSystem ? undefined : 3}>
					{prompt?.systemPrompt ?? "尚未发送首条消息"}
				</Text>
			</Pressable>

			<View style={styles.card}>
				<Text style={styles.cardTitle}>工具</Text>
				{(prompt?.tools ?? []).length === 0 ? (
					<Text style={styles.note}>暂无工具声明</Text>
				) : (
					(prompt?.tools ?? []).map((tool) => (
						<Pressable
							key={tool.name}
							onPress={() => setOpenTool(openTool === tool.name ? null : tool.name)}
							style={styles.toolRow}
						>
							<Text style={styles.toolName}>{tool.name}</Text>
							<Text style={styles.toolDesc} numberOfLines={openTool === tool.name ? undefined : 2}>
								{tool.description}
							</Text>
						</Pressable>
					))
				)}
			</View>
		</ScrollView>
	);
}

function Breakdown({
	label,
	value,
	styles,
}: {
	readonly label: string;
	readonly value: number;
	readonly styles: Styles;
}): React.ReactElement {
	return (
		<View style={styles.breakItem}>
			<Text style={styles.breakLabel}>{label}</Text>
			<Text style={styles.breakValue}>{formatTokens(value)}</Text>
		</View>
	);
}

function formatTokens(value: number): string {
	if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
	return String(value);
}

type Styles = ReturnType<typeof makeStyles>;

function makeStyles(theme: Theme) {
	const p = theme.palette;
	return StyleSheet.create({
		root: { flex: 1, backgroundColor: p.bg },
		content: { padding: 14, gap: 10 },
		card: {
			backgroundColor: p.surface,
			borderWidth: StyleSheet.hairlineWidth,
			borderColor: p.line,
			borderRadius: theme.radius.md,
			padding: 12,
			gap: 8,
		},
		cardHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
		cardTitle: { color: p.ink3, fontSize: theme.size.sm, fontWeight: "600" },
		refresh: { color: p.accent, fontSize: theme.size.sm },
		big: { color: p.ink, fontSize: 26, fontFamily: theme.font.serif },
		bigDim: { color: p.ink5, fontSize: 15 },
		barTrack: { height: 6, borderRadius: 3, backgroundColor: p.surface3, overflow: "hidden" },
		barFill: { height: 6, borderRadius: 3 },
		breakdown: { flexDirection: "row", gap: 18 },
		breakItem: { gap: 1 },
		breakLabel: { color: p.ink5, fontSize: theme.size.xs },
		breakValue: { color: p.ink2, fontSize: theme.size.sm },
		note: { color: p.ink5, fontSize: theme.size.xs },
		value: { color: p.ink2, fontSize: theme.size.sm, lineHeight: 20 },
		toolRow: { gap: 2, paddingVertical: 4 },
		toolName: { color: p.ink2, fontSize: theme.size.sm, fontWeight: "600", fontFamily: theme.font.mono },
		toolDesc: { color: p.ink4, fontSize: theme.size.xs, lineHeight: 17 },
	});
}
