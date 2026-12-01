/**
 * 账本页（占位）：结构与数据形状一次到位，采集接入后只是往列表里灌数据。
 *
 * 现在没有服务端账本 API，所以页面只展示汇总、待确认入口与空状态；
 * 采集能力属于系统设置，不进主界面。
 */
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { stylesFor, type Theme } from "../theme";

interface Props {
	readonly theme: Theme;
}

export function Ledger({ theme }: Props): React.ReactElement {
	const styles = stylesFor(theme, makeStyles);

	return (
		<ScrollView style={styles.root} contentContainerStyle={styles.content}>
			<View style={styles.summary}>
				<Text style={styles.month}>本月</Text>
				<View style={styles.amounts}>
					<View style={styles.amountCol}>
						<Text style={styles.amountLabel}>支出</Text>
						<Text style={styles.amount}>¥0.00</Text>
					</View>
					<View style={styles.divider} />
					<View style={styles.amountCol}>
						<Text style={styles.amountLabel}>收入</Text>
						<Text style={styles.amount}>¥0.00</Text>
					</View>
				</View>
			</View>

			<Pressable
				style={styles.inbox}
				onPress={() => Alert.alert("待确认", "采集与账本 API 尚未接入，这里将存放自动识别的账单草稿。")}
			>
				<View style={styles.inboxLeft}>
					<Text style={styles.inboxTitle}>待确认</Text>
					<Text style={styles.inboxSub}>自动识别的账单会先落在这里</Text>
				</View>
				<Text style={styles.inboxCount}>0 ›</Text>
			</Pressable>

			<View style={styles.sectionHead}>
				<Text style={styles.sectionTitle}>流水</Text>
				<Pressable
					style={styles.addButton}
					onPress={() => Alert.alert("记一笔", "手动记账表单将在账本 API 落地后接入。")}
				>
					<Text style={styles.addText}>＋ 记一笔</Text>
				</Pressable>
			</View>

			<View style={styles.empty}>
				<Text style={styles.emptyTitle}>还没有账单</Text>
				<Text style={styles.emptyBody}>账单保存在 Stella 服务端，这里只做录入与查看。</Text>
			</View>
		</ScrollView>
	);
}

type Styles = ReturnType<typeof makeStyles>;

function makeStyles(theme: Theme) {
	const p = theme.palette;
	return StyleSheet.create({
		root: { flex: 1, backgroundColor: p.bg },
		content: { padding: 20, paddingTop: 16, gap: 18 },
		summary: {
			backgroundColor: p.surface,
			borderRadius: theme.radius.lg,
			borderWidth: StyleSheet.hairlineWidth,
			borderColor: p.line,
			padding: 18,
		},
		month: { color: p.ink4, fontSize: theme.size.xs, letterSpacing: 0.6 },
		amounts: { flexDirection: "row", alignItems: "flex-start", marginTop: 14 },
		amountCol: { flex: 1, gap: 4 },
		amountLabel: { color: p.ink4, fontSize: theme.size.xs, letterSpacing: 0.4 },
		amount: {
			color: p.ink,
			fontSize: theme.size.display,
			fontFamily: theme.font.serif,
			letterSpacing: -0.8,
			fontVariant: ["tabular-nums"],
		},
		divider: { width: StyleSheet.hairlineWidth, alignSelf: "stretch", backgroundColor: p.line, marginHorizontal: 14 },
		inbox: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			backgroundColor: p.surface,
			borderRadius: theme.radius.lg,
			borderWidth: StyleSheet.hairlineWidth,
			borderColor: p.line,
			paddingVertical: 14,
			paddingHorizontal: 16,
		},
		inboxLeft: { gap: 3, flex: 1 },
		inboxTitle: { color: p.ink, fontSize: theme.size.base, fontWeight: "500" },
		inboxSub: { color: p.ink5, fontSize: theme.size.xs },
		inboxCount: { color: p.ink5, fontSize: theme.size.base, letterSpacing: 0.5 },
		sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 2 },
		sectionTitle: { color: p.ink4, fontSize: theme.size.xs, fontWeight: "500", letterSpacing: 0.6 },
		addButton: { paddingVertical: 2 },
		addText: { color: p.accent, fontSize: theme.size.sm, letterSpacing: 0.2 },
		empty: {
			alignItems: "center",
			gap: 8,
			paddingVertical: 44,
			paddingHorizontal: 24,
		},
		emptyTitle: { color: p.ink3, fontSize: theme.size.lg, fontWeight: "500", letterSpacing: -0.2 },
		emptyBody: { color: p.ink5, fontSize: theme.size.sm, textAlign: "center", lineHeight: 20 },
	});
}
