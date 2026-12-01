/**
 * Markdown 渲染：mdast 节点树 → RN 组件。
 *
 * 块级用 View，行内用嵌套 Text（RN 里只有 Text 能承接行内样式与换行）。
 * 表格按「单元格用 · 连接」降级——手机上横向滚动表格比换行更难读。
 */
import { useMemo } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { type MdNode, parseMarkdown } from "./parse";
import type { Theme } from "../theme";

interface Props {
	readonly text: string;
	readonly theme: Theme;
	/** 流式输出中：不显示末尾空行带来的抖动。 */
	readonly streaming?: boolean;
}

export function Markdown({ text, theme, streaming = false }: Props): React.JSX.Element {
	const nodes = useMemo(() => (streaming ? parseMarkdown(text.replace(/\n+$/, "")) : parseMarkdown(text)), [text, streaming]);
	const styles = useMemo(() => makeStyles(theme), [theme]);
	if (nodes.length === 0) return <View />;
	return (
		<View style={styles.root}>
			{nodes.map((node, index) => (
				<Block key={index} node={node} theme={theme} styles={styles} parent="root" />
			))}
		</View>
	);
}

type Styles = ReturnType<typeof makeStyles>;
type Parent = "root" | "list" | "quote";

function Block({
	node,
	theme,
	styles,
	parent,
}: {
	readonly node: MdNode;
	readonly theme: Theme;
	readonly styles: Styles;
	readonly parent: Parent;
}): React.JSX.Element | null {
	switch (node.type) {
		case "paragraph":
			return <Text style={styles.paragraph}>{inline(node.children, theme, styles)}</Text>;
		case "heading": {
			const depth = Math.min(node.depth ?? 1, 6);
			const size = depth === 1 ? theme.size.xxl : depth === 2 ? theme.size.xl : theme.size.lg;
			return (
				<Text style={[styles.heading, { fontSize: size, marginTop: depth <= 2 ? 14 : 10 }]}>
					{inline(node.children, theme, styles)}
				</Text>
			);
		}
		case "thematicBreak":
			return <View style={styles.rule} />;
		case "blockquote":
			return (
				<View style={styles.quote}>
					{(node.children ?? []).map((child, index) => (
						<Block key={index} node={child} theme={theme} styles={styles} parent="quote" />
					))}
				</View>
			);
		case "list": {
			const ordered = node.ordered === true;
			let counter = typeof node.start === "number" && node.start > 0 ? node.start : 1;
			return (
				<View style={styles.list}>
					{(node.children ?? []).map((item, index) => {
						const marker = ordered ? `${counter + index}.` : "•";
						// GFM 待办项：勾选框替掉圆点，正文仍走同一列（与 Web 端一致）。
						const task = item.checked === true || item.checked === false;
						return (
							<View key={index} style={styles.listItem}>
								{task ? (
									<View style={styles.taskBox}>
										{item.checked === true ? <Text style={styles.taskCheck}>✓</Text> : null}
									</View>
								) : (
									<Text style={styles.listMarker}>{marker}</Text>
								)}
								<View style={styles.listBody}>
									{(item.children ?? []).map((child, childIndex) => (
										<Block
											key={childIndex}
											node={child}
											theme={theme}
											styles={styles}
											parent="list"
										/>
									))}
								</View>
							</View>
						);
					})}
				</View>
			);
		}
		case "code":
			return (
				<View style={styles.codeBlock}>
					{node.lang !== undefined && node.lang !== null && node.lang.length > 0 ? (
						<Text style={styles.codeLang}>{node.lang}</Text>
					) : null}
					<Text style={styles.code}>{node.value ?? ""}</Text>
				</View>
			);
		case "table":
			return <Text style={styles.table}>{renderTable(node)}</Text>;
		case "html":
			return <Text style={styles.paragraph}>{node.value ?? ""}</Text>;
		case "definition":
			return null;
		default:
			return (
				<Text style={parent === "quote" ? styles.quoteText : styles.paragraph}>
					{inline([node], theme, styles)}
				</Text>
			);
	}
}

function renderTable(node: MdNode): string {
	const rows = (node.children ?? []).map((row) =>
		(row.children ?? []).map((cell) => textOf(cell)).join("  ·  "),
	);
	return rows.join("\n");
}

function textOf(node: MdNode): string {
	if (node.value !== undefined) return node.value;
	return (node.children ?? []).map(textOf).join("");
}

function inline(nodes: readonly MdNode[] | undefined, theme: Theme, styles: Styles): React.ReactNode {
	if (nodes === undefined) return null;
	return nodes.map((node, index) => {
		switch (node.type) {
			case "text":
				return <Text key={index}>{node.value ?? ""}</Text>;
			case "strong":
				return (
					<Text key={index} style={styles.strong}>
						{inline(node.children, theme, styles)}
					</Text>
				);
			case "emphasis":
				return (
					<Text key={index} style={styles.emphasis}>
						{inline(node.children, theme, styles)}
					</Text>
				);
			case "delete":
				return (
					<Text key={index} style={styles.delete}>
						{inline(node.children, theme, styles)}
					</Text>
				);
			case "inlineCode":
				return (
					<Text key={index} style={styles.inlineCode}>
						{node.value ?? ""}
					</Text>
				);
			case "link":
				return (
					<Text
						key={index}
						style={styles.link}
						onPress={() => {
							if (node.url !== undefined) void Linking.openURL(node.url).catch(() => undefined);
						}}
					>
						{inline(node.children, theme, styles)}
					</Text>
				);
			case "break":
				return "\n";
			case "image":
				return (
					<Text key={index} style={styles.imageAlt}>
						{`[图片${node.alt === undefined || node.alt === null || node.alt.length === 0 ? "" : `：${node.alt}`}]`}
					</Text>
				);
			case "footnoteReference":
				return <Text key={index} style={styles.footnote}>{`[${node.identifier ?? ""}]`}</Text>;
			default:
				return (
					<Text key={index}>
						{node.value ?? inline(node.children, theme, styles)}
					</Text>
				);
		}
	});
}

function makeStyles(theme: Theme) {
	const p = theme.palette;
	return StyleSheet.create({
		root: { gap: 8 },
		paragraph: {
			color: p.ink2,
			fontSize: theme.size.base,
			lineHeight: theme.leading(theme.size.base, 1.65),
		},
		heading: {
			color: p.ink,
			fontWeight: "600",
			letterSpacing: -0.2,
			lineHeight: 30,
		},
		strong: { fontWeight: "600" },
		emphasis: { fontStyle: "italic" },
		delete: { textDecorationLine: "line-through" },
		inlineCode: {
			fontFamily: theme.font.mono,
			fontSize: theme.size.base - 1,
			backgroundColor: p.surface3,
			color: p.ink2,
		},
		codeBlock: {
			backgroundColor: p.surface2,
			borderRadius: theme.radius.sm,
			borderWidth: StyleSheet.hairlineWidth,
			borderColor: p.line,
			paddingHorizontal: 12,
			paddingVertical: 11,
			gap: 6,
		},
		codeLang: {
			color: p.ink5,
			fontSize: theme.size.xs,
			fontFamily: theme.font.mono,
			letterSpacing: 0.6,
			textTransform: "uppercase",
		},
		code: {
			color: p.ink2,
			fontSize: theme.size.sm + 1,
			lineHeight: (theme.size.sm + 1) * 1.55,
			fontFamily: theme.font.mono,
		},
		rule: { height: StyleSheet.hairlineWidth, backgroundColor: p.lineStrong, marginVertical: 8 },
		quote: {
			borderLeftWidth: 2,
			borderLeftColor: p.accentLine,
			paddingLeft: 12,
			gap: 4,
		},
		quoteText: { color: p.ink3, fontSize: theme.size.base, lineHeight: theme.leading(theme.size.base, 1.65) },
		list: { gap: 3 },
		listItem: { flexDirection: "row", gap: 7 },
		listMarker: {
			color: p.ink5,
			fontSize: theme.size.base,
			lineHeight: theme.leading(theme.size.base, 1.65),
			minWidth: 15,
		},
		// 勾选框与 marker 同宽，正文列对齐；框顶与首行文字视觉居中。
		taskBox: {
			width: 15,
			height: 15,
			borderWidth: StyleSheet.hairlineWidth * 2,
			borderColor: p.lineStrong,
			borderRadius: 3,
			alignItems: "center",
			justifyContent: "center",
			marginTop: Math.max(2, Math.round((theme.leading(theme.size.base, 1.65) - 15) / 2)),
		},
		taskCheck: {
			color: p.ink3,
			fontSize: 10,
			lineHeight: 12,
		},
		listBody: { flex: 1, gap: 4 },
		link: { color: p.accent, textDecorationLine: "underline" },
		imageAlt: { color: p.ink4, fontStyle: "italic" },
		footnote: { color: p.accent, fontSize: theme.size.sm },
		table: {
			color: p.ink2,
			fontSize: theme.size.sm,
			fontFamily: theme.font.mono,
			lineHeight: theme.size.sm * 1.7,
		},
	});
}
