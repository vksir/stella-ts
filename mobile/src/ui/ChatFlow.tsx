/**
 * 对话流：条目 + 流式回答。
 *
 * 与 web 的渲染语义对齐——用户消息是浅蓝气泡，助手回答无气泡（quiet chrome），
 * 思考块与工具调用默认折起。手机上不画头像与时间线装饰，把宽度留给正文。
 */
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import {
	type ChatEntry,
	type ContentBlock,
	type ModelMessage,
	SKILL_ENTRY_KIND,
	extractText,
	extractThinking,
	isToolResult,
	readSkillEntryData,
	resultText,
} from "@stella/protocol";
import { Markdown } from "../markdown/Markdown";
import { stylesFor, type Theme } from "../theme";
import type { AppState } from "../store/app-store";
import type { TranscriptItem } from "../store/transcript";
import { formatRelativeTime } from "../platform";

interface Props {
	readonly state: AppState;
	readonly theme: Theme;
	readonly onLoadEarlier: () => void;
}

type Row =
	| { readonly kind: "entry"; readonly entry: ChatEntry }
	| { readonly kind: "gap"; readonly after: number; readonly upTo: number };

export function ChatFlow({ state, theme, onLoadEarlier }: Props): React.ReactElement {
	const styles = stylesFor(theme, makeStyles);
	const listRef = useRef<FlatList<Row>>(null);
	const atBottom = useRef(true);
	const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());

	const rows: Row[] = state.items.map((item): Row =>
		item.kind === "entry"
			? { kind: "entry", entry: item.entry }
			: { kind: "gap", after: item.after, upTo: item.upTo },
	);
	const streaming = streamingMessage(state);
	const tail = streaming === undefined ? undefined : { key: "streaming", text: extractText(streaming), thinking: extractThinking(streaming) };
	// 停止运行后服务端把原因写进 pi.live.runFailure；与 web 的 stopped-line 同义。
	const stopped = state.view?.docs["pi.live"]?.runFailure?.reason === "aborted" && tail === undefined;

	useEffect(() => {
		// 用户往上翻历史时不抢滚动：只有贴底时才跟到最新一条。
		if (!atBottom.current) return;
		const timer = setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 40);
		return () => clearTimeout(timer);
	}, [rows.length, tail?.text]);

	const toggle = (id: number): void => {
		setExpanded((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	return (
		<FlatList
			ref={listRef}
			style={styles.list}
			contentContainerStyle={styles.content}
			data={rows}
			keyExtractor={(row) => (row.kind === "entry" ? `e${row.entry.id}` : `g${row.after}`)}
			scrollEventThrottle={64}
			onScroll={(event) => {
				const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
				atBottom.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 96;
			}}
			ListHeaderComponent={
				state.hasEarlier ? (
					<Pressable onPress={onLoadEarlier} style={styles.earlier} disabled={state.loadingEarlier}>
						{state.loadingEarlier ? (
							<ActivityIndicator size="small" color={theme.palette.ink4} />
						) : (
							<Text style={styles.earlierText}>加载更早</Text>
						)}
					</Pressable>
				) : undefined
			}
			ListEmptyComponent={
				tail !== undefined ? undefined : state.currentId === undefined ? (
					<View style={styles.empty}>
						<Text style={styles.emptyMark}>Stella</Text>
						<Text style={styles.emptyTitle}>还没有会话</Text>
						<Text style={styles.emptyBody}>在下方输入一句话开始。</Text>
					</View>
				) : (
					<View style={styles.empty}>
						<Text style={styles.emptyBody}>发一条消息开始这段会话。</Text>
					</View>
				)
			}
			ListFooterComponent={
				tail === undefined ? (
					stopped ? (
						<View style={styles.stoppedRow}>
							<Text style={styles.stopped}>已停止本次运行，已生成的部分已保留。</Text>
						</View>
					) : undefined
				) : (
					<View style={styles.assistant}>
						{tail.thinking.length > 0 ? (
							<ThinkingBlock text={tail.thinking} theme={theme} styles={styles} />
						) : null}
						{tail.text.length > 0 ? (
							<>
								<Markdown text={tail.text} theme={theme} streaming />
								<View style={[styles.caret, { backgroundColor: theme.palette.accent }]} />
							</>
						) : (
							<ActivityIndicator size="small" color={theme.palette.ink4} style={styles.thinkingSpinner} />
						)}
					</View>
				)
			}
			renderItem={({ item }) =>
				item.kind === "gap" ? (
					<View style={styles.gap}>
						<Text style={styles.gapText}>中间有一段历史未加载</Text>
					</View>
				) : (
					<EntryRow
						entry={item.entry}
						theme={theme}
						styles={styles}
						expanded={expanded.has(item.entry.id)}
						onToggle={() => toggle(item.entry.id)}
					/>
				)
			}
		/>
	);
}

function streamingMessage(state: AppState): ModelMessage | undefined {
	return state.view?.docs["pi.live"]?.generation?.message;
}

function EntryRow({
	entry,
	theme,
	styles,
	expanded,
	onToggle,
}: {
	readonly entry: ChatEntry;
	readonly theme: Theme;
	readonly styles: Styles;
	readonly expanded: boolean;
	readonly onToggle: () => void;
}): React.ReactElement | null {
	if (entry.kind === SKILL_ENTRY_KIND) {
		const skill = readSkillEntryData(entry);
		if (skill === undefined) return null;
		return (
			<View style={styles.skillCard}>
				<Text style={styles.skillName}>{`技能 · ${skill.name}`}</Text>
				{skill.request.length > 0 ? <Text style={styles.skillRequest}>{skill.request}</Text> : null}
			</View>
		);
	}

	const messages = entry.model ?? [];
	const user = messages.find((message) => message.role === "user");
	if (user !== undefined) {
		const text = extractText(user);
		if (text.trim().length === 0) return null;
		return (
			<View style={styles.userRow}>
				<View style={styles.userBubble}>
					<Text style={styles.userText}>{text}</Text>
				</View>
				<Text style={styles.time}>{formatRelativeTime(user.timestamp)}</Text>
			</View>
		);
	}

	const assistant = messages.filter((message) => message.role === "assistant").at(-1);
	const toolResult = messages.find((message) => isToolResult(message));

	if (toolResult !== undefined && isToolResult(toolResult)) {
		const output = resultText(toolResult).trim();
		const title = toolResult.toolName ?? "工具";
		const isError = toolResult.isError === true;
		return (
			<Pressable onPress={onToggle} style={styles.toolRow}>
				<View style={styles.toolHead}>
					<View style={[styles.toolDot, { backgroundColor: isError ? theme.palette.danger : theme.palette.ink5 }]} />
					<Text style={[styles.toolName, isError && { color: theme.palette.danger }]}>{title}</Text>
					<Text style={styles.toolHint}>{expanded ? "收起" : output.length === 0 ? "无输出" : "展开"}</Text>
				</View>
				{expanded && output.length > 0 ? <Text style={styles.toolOutput}>{output}</Text> : null}
			</Pressable>
		);
	}

	if (assistant === undefined) return null;
	const thinking = extractThinking(assistant);
	const blocks = Array.isArray(assistant.content) ? assistant.content : [{ type: "text", text: String(assistant.content) }];
	const textBlocks = blocks.filter((block) => block.type === "text" && (block.text ?? "").length > 0);
	const toolCalls = blocks.filter((block) => block.type === "toolCall");
	const failed = assistant.stopReason === "error";

	return (
		<View style={styles.assistant}>
			{thinking.length > 0 ? <ThinkingBlock text={thinking} theme={theme} styles={styles} /> : null}
			{textBlocks.map((block, index) => (
				<Markdown key={index} text={block.text ?? ""} theme={theme} />
			))}
			{toolCalls.length > 0 ? (
				<View style={styles.toolGroup}>
					{toolCalls.map((call, index) => (
						<Text key={index} style={styles.toolCall}>
							{`↳ ${call.name ?? "工具"}${summaryOf(call)}`}
						</Text>
					))}
				</View>
			) : null}
			{failed ? (
				<Text style={styles.error}>{assistant.errorMessage ?? "这次回答失败了"}</Text>
			) : null}
			<Text style={styles.time}>{formatRelativeTime(assistant.timestamp)}</Text>
		</View>
	);
}

function summaryOf(call: ContentBlock): string {
	const args = call.arguments;
	if (args === undefined) return "";
	const first = Object.entries(args).find(([, value]) => typeof value === "string" || typeof value === "number");
	if (first === undefined) return "";
	const [, value] = first;
	const text = String(value).replace(/\s+/g, " ");
	return ` · ${text.length > 60 ? `${text.slice(0, 60)}…` : text}`;
}

function ThinkingBlock({ text, theme, styles }: { readonly text: string; readonly theme: Theme; readonly styles: Styles }): React.ReactElement {
	const [open, setOpen] = useState(false);
	return (
		<Pressable onPress={() => setOpen((value) => !value)} style={styles.thinking}>
			<Text style={styles.thinkingHead}>{open ? "思考 · 收起" : "思考"}</Text>
			{open ? (
				<Text style={styles.thinkingBody}>{text}</Text>
			) : (
				<Text style={styles.thinkingBody} numberOfLines={2}>
					{text}
				</Text>
			)}
		</Pressable>
	);
}

type Styles = ReturnType<typeof makeStyles>;

function makeStyles(theme: Theme) {
	const p = theme.palette;
	return StyleSheet.create({
		list: { flex: 1, backgroundColor: p.bg },
		content: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 24, gap: 20 },
		earlier: { alignSelf: "center", paddingVertical: 10, paddingHorizontal: 16 },
		earlierText: { color: p.ink5, fontSize: theme.size.sm, letterSpacing: 0.2 },
		userRow: { alignItems: "flex-end", gap: 5 },
		userBubble: {
			maxWidth: "84%",
			backgroundColor: p.userBubble,
			borderRadius: theme.radius.lg,
			borderBottomRightRadius: theme.radius.xs,
			paddingHorizontal: 15,
			paddingVertical: 11,
		},
		userText: { color: p.ink, fontSize: theme.size.base, lineHeight: theme.leading(theme.size.base, 1.55) },
		assistant: { alignSelf: "stretch", gap: 8 },
		time: { color: p.ink5, fontSize: theme.size.xs, letterSpacing: 0.3 },
		caret: { width: 6, height: 16, borderRadius: 1, marginTop: -2 },
		thinking: {
			backgroundColor: p.surface2,
			borderRadius: theme.radius.sm,
			paddingHorizontal: 12,
			paddingVertical: 10,
			gap: 5,
		},
		thinkingHead: { color: p.ink4, fontSize: theme.size.xs, fontWeight: "600", letterSpacing: 0.4 },
		thinkingBody: { color: p.ink3, fontSize: theme.size.sm, lineHeight: theme.leading(theme.size.sm, 1.7) },
		thinkingSpinner: { alignSelf: "flex-start", marginVertical: 6 },
		toolRow: {
			borderWidth: StyleSheet.hairlineWidth,
			borderColor: p.line,
			borderRadius: theme.radius.sm,
			paddingHorizontal: 12,
			paddingVertical: 9,
			gap: 6,
			backgroundColor: p.surface,
		},
		toolHead: { flexDirection: "row", alignItems: "center", gap: 7 },
		toolDot: { width: 5, height: 5, borderRadius: 3 },
		toolName: { color: p.ink3, fontSize: theme.size.sm, fontWeight: "500", flex: 1, letterSpacing: 0.1 },
		toolHint: { color: p.ink5, fontSize: theme.size.xs },
		toolOutput: {
			color: p.ink3,
			fontSize: theme.size.sm,
			lineHeight: theme.leading(theme.size.sm, 1.65),
			fontFamily: theme.font.mono,
		},
		toolCall: { color: p.ink4, fontSize: theme.size.sm, fontFamily: theme.font.mono },
		toolGroup: { gap: 4 },
		skillCard: {
			backgroundColor: p.skillBg,
			borderColor: p.skillLine,
			borderWidth: StyleSheet.hairlineWidth,
			borderRadius: theme.radius.sm,
			paddingHorizontal: 12,
			paddingVertical: 10,
			gap: 4,
		},
		skillName: { color: p.skillInk, fontSize: theme.size.sm, fontWeight: "600", letterSpacing: 0.2 },
		skillRequest: { color: p.ink3, fontSize: theme.size.sm },
		error: { color: p.danger, fontSize: theme.size.sm, lineHeight: theme.leading(theme.size.sm, 1.6) },
		gap: { alignItems: "center", paddingVertical: 8 },
		gapText: { color: p.ink5, fontSize: theme.size.xs, letterSpacing: 0.4 },
		stoppedRow: { paddingVertical: 5 },
		stopped: { color: p.ink5, fontSize: theme.size.xs, letterSpacing: 0.3 },
		empty: { alignItems: "center", gap: 8, paddingVertical: 64, paddingHorizontal: 24 },
		emptyMark: { color: p.ink5, fontSize: 26, fontFamily: theme.font.serif, letterSpacing: -0.6, marginBottom: 10 },
		emptyTitle: { color: p.ink2, fontSize: theme.size.lg, fontWeight: "500", letterSpacing: -0.2 },
		emptyBody: { color: p.ink5, fontSize: theme.size.sm, textAlign: "center", lineHeight: 20 },
	});
}
