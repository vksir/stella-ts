/**
 * 左侧抽屉：手机上的唯一导航层。
 *
 * 结构自上而下：品牌 → 新会话 / 记账两个动作 → 分割线 → 列表头（标题 + 筛选 + 搜索）
 * → 会话列表 → 设置（退出 / 检查更新 / 关于都在设置页）。筛选和搜索都收进图标，
 * 不再是常驻的表单行。
 */
import { useMemo, useState } from "react";
import { Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { ConversationSummary } from "@stella/protocol";
import type { AppView } from "../store/app-store";
import { formatRelativeTime } from "../platform";
import { stylesFor, type Theme } from "../theme";

interface Props {
	readonly theme: Theme;
	readonly section: AppView;
	readonly conversations: readonly ConversationSummary[];
	readonly running: readonly number[];
	readonly currentId: number | undefined;
	readonly baseUrl: string;
	readonly onSection: (section: AppView) => void;
	readonly onOpen: (id: number) => void;
	readonly onCreate: () => void;
	readonly onOpenSettings: () => void;
	readonly onArchive: (ids: readonly number[]) => void;
	readonly onDelete: (ids: readonly number[]) => void;
}

export type SessionFilter = "active" | "archived" | "all";

export const FILTER_LABEL: Record<SessionFilter, string> = {
	active: "未归档",
	archived: "已归档",
	all: "全部",
};

/** 菜单里的顺序：先收窄，再放开。 */
export const FILTER_ORDER: readonly SessionFilter[] = ["active", "archived", "all"];

export function SessionList({
	theme,
	section,
	conversations,
	running,
	currentId,
	onSection,
	onOpen,
	onCreate,
	baseUrl,
	onOpenSettings,
	onArchive,
	onDelete,
}: Props): React.ReactElement {
	const styles = stylesFor(theme, makeStyles);
	const p = theme.palette;
	const [query, setQuery] = useState("");
	const [searchOpen, setSearchOpen] = useState(false);
	const [filter, setFilter] = useState<SessionFilter>("all");
	const [filterOpen, setFilterOpen] = useState(false);
	const [selecting, setSelecting] = useState(false);
	const [selected, setSelected] = useState<readonly number[]>([]);

	const visible = useMemo(() => {
		const keyword = query.trim().toLowerCase();
		return conversations
			.filter((conversation) => {
				if (filter === "active") return conversation.archived !== true;
				if (filter === "archived") return conversation.archived === true;
				return true;
			})
			.filter((conversation) => keyword.length === 0 || (conversation.title ?? "").toLowerCase().includes(keyword))
			.sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0));
	}, [conversations, filter, query]);

	// 会话列表只在「对话」大类下有意义；切到记账时把列表压暗，避免两个层级抢注意力。
	const listDimmed = section === "ledger";

	const closeSearch = (): void => {
		setSearchOpen(false);
		setQuery("");
	};

	const exitSelect = (): void => {
		setSelecting(false);
		setSelected([]);
	};

	const toggle = (id: number): void => {
		setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
	};

	const visibleIds = visible.map((conversation) => conversation.id);
	const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id));

	const toggleAll = (): void => {
		const visibleSet = new Set(visibleIds);
		setSelected(allSelected ? selected.filter((id) => !visibleSet.has(id)) : visibleIds);
	};

	const runBulk = (action: (ids: readonly number[]) => void): void => {
		if (selected.length === 0) return;
		action(selected);
		exitSelect();
	};

	return (
		<View style={styles.root}>
			<View style={styles.head}>
				<Text style={styles.brand}>Stella</Text>
				<Text style={styles.workspace} numberOfLines={1}>
					{hostOf(baseUrl)}
				</Text>
			</View>

			<View style={styles.actions}>
				<Pressable
					onPress={onCreate}
					style={({ pressed }) => [styles.action, pressed && styles.actionPressed]}
					accessibilityRole="button"
					accessibilityLabel="新会话"
				>
					<Text style={styles.actionText}>新会话</Text>
				</Pressable>
				<Pressable
					onPress={() => onSection("ledger")}
					style={({ pressed }) => [styles.action, pressed && styles.actionPressed]}
					accessibilityRole="button"
					accessibilityState={{ selected: section === "ledger" }}
				>
					<Text style={[styles.actionText, section === "ledger" && styles.actionTextActive]}>记账</Text>
				</Pressable>
			</View>

			<View style={styles.divider} />

			<View style={[styles.listArea, listDimmed && styles.listAreaDimmed]}>
				<View style={styles.listHead}>
					<Text style={styles.listTitle}>{selecting ? `已选 ${selected.length}` : FILTER_LABEL[filter]}</Text>
					<View style={styles.listTools}>
						{selecting ? (
							<>
								<Pressable onPress={toggleAll} style={styles.headAction} hitSlop={6}>
									<Text style={styles.headActionText}>{allSelected ? "取消全选" : "全选"}</Text>
								</Pressable>
								<Pressable onPress={exitSelect} style={styles.headAction} hitSlop={6}>
									<Text style={styles.headActionText}>完成</Text>
								</Pressable>
							</>
						) : (
							<>
								<Pressable
									onPress={() => {
										setSearchOpen(false);
										setQuery("");
										setFilterOpen((open) => !open);
									}}
									style={styles.tool}
									hitSlop={8}
									accessibilityLabel="筛选会话"
								>
									<FilterIcon color={filter === "all" ? p.ink4 : p.accent} />
								</Pressable>
								<Pressable
									onPress={() => {
										if (searchOpen) {
											closeSearch();
											return;
										}
										setFilterOpen(false);
										setSearchOpen(true);
									}}
									style={styles.tool}
									hitSlop={8}
									accessibilityLabel={searchOpen ? "关闭搜索" : "搜索会话"}
								>
									<SearchIcon color={searchOpen ? p.accent : p.ink4} />
								</Pressable>
								<Pressable
									onPress={() => {
										setFilterOpen(false);
										setSelecting(true);
									}}
									style={styles.tool}
									hitSlop={8}
									accessibilityLabel="多选"
								>
									<SelectIcon color={p.ink4} />
								</Pressable>
							</>
						)}
					</View>
				</View>

				{filterOpen ? (
					<View style={styles.filterMenu}>
						{FILTER_ORDER.map((option) => {
							const selected = filter === option;
							return (
								<Pressable
									key={option}
									onPress={() => {
										setFilter(option);
										setFilterOpen(false);
									}}
									style={({ pressed }) => [styles.filterItem, pressed && styles.filterItemPressed]}
									accessibilityRole="button"
									accessibilityState={{ selected }}
								>
									<Text style={[styles.filterItemText, selected && styles.filterItemTextActive]}>
										{FILTER_LABEL[option]}
									</Text>
									{selected ? <View style={[styles.filterDot, { backgroundColor: p.accent }]} /> : null}
								</Pressable>
							);
						})}
					</View>
				) : null}

				{searchOpen ? (
					<TextInput
						style={styles.search}
						value={query}
						onChangeText={setQuery}
						placeholder="搜索会话"
						placeholderTextColor={p.ink5}
						autoCapitalize="none"
						autoCorrect={false}
						autoFocus
					/>
				) : null}

				<FlatList
					data={visible}
					keyExtractor={(item) => String(item.id)}
					contentContainerStyle={styles.listContent}
					keyboardShouldPersistTaps="handled"
					ListEmptyComponent={
						<Text style={styles.empty}>
							{query.trim().length > 0
								? "没有匹配的会话"
								: filter === "archived"
									? "没有归档的会话"
									: filter === "active"
										? "没有未归档的会话"
										: "还没有会话"}
						</Text>
					}
					renderItem={({ item }) => {
						const active = item.id === currentId && section === "chat";
						const isRunning = running.includes(item.id);
						return (
							<Pressable
								onPress={() => (selecting ? toggle(item.id) : onOpen(item.id))}
								style={({ pressed }) => [
									styles.row,
									(selecting ? selected.includes(item.id) : active) && styles.rowActive,
									pressed && styles.rowPressed,
								]}
							>
								{selecting ? (
									<CheckCircle checked={selected.includes(item.id)} accent={p.accent} line={p.ink5} />
								) : active ? (
									<View style={styles.activeBar} />
								) : null}
								<View style={styles.rowBody}>
									<View style={styles.titleRow}>
										{isRunning ? <View style={[styles.dot, { backgroundColor: p.accent }]} /> : null}
										<Text style={[styles.title, active && styles.titleActive]} numberOfLines={1}>
											{item.title ?? "新会话"}
										</Text>
									</View>
									<Text style={styles.time}>{formatRelativeTime(item.updatedAt ?? item.createdAt)}</Text>
								</View>
							</Pressable>
						);
					}}
				/>
			</View>

			{selecting ? (
				<View style={styles.foot}>
					<View style={styles.bulkRow}>
						<Pressable
							onPress={() =>
								Alert.alert("归档会话", `归档选中的 ${selected.length} 个会话？`, [
									{ text: "取消", style: "cancel" },
									{ text: "归档", onPress: () => runBulk(onArchive) },
								])
							}
							style={styles.bulkButton}
							disabled={selected.length === 0}
						>
							<Text style={[styles.bulkText, selected.length === 0 && styles.bulkTextDisabled]}>归档</Text>
						</Pressable>
						<Pressable
							onPress={() =>
								Alert.alert("删除会话", `永久删除选中的 ${selected.length} 个会话？此操作不可撤销。`, [
									{ text: "取消", style: "cancel" },
									{ text: "删除", style: "destructive", onPress: () => runBulk(onDelete) },
								])
							}
							style={styles.bulkButton}
							disabled={selected.length === 0}
						>
							<Text
								style={[
									styles.bulkText,
									{ color: selected.length === 0 ? p.ink5 : p.danger },
								]}
							>
								删除
							</Text>
						</Pressable>
					</View>
				</View>
			) : (
				<View style={styles.foot}>
					<Pressable onPress={onOpenSettings} style={styles.logout} hitSlop={6}>
						<Text style={styles.logoutText}>设置</Text>
					</Pressable>
				</View>
			)}
		</View>
	);
}

function hostOf(baseUrl: string): string {
	return baseUrl.replace(/^https?:\/\//, "");
}

/** 递减的三条线——比漏斗图标轻，和这一版的线条语言一致。 */
function FilterIcon({ color }: { readonly color: string }): React.ReactElement {
	return (
		<View style={{ width: 16, gap: 3, alignItems: "center" }}>
			{[16, 10, 4].map((width) => (
				<View key={width} style={{ width, height: 1.5, borderRadius: 1, backgroundColor: color }} />
			))}
		</View>
	);
}

function SearchIcon({ color }: { readonly color: string }): React.ReactElement {
	return (
		<View style={{ width: 16, height: 16 }}>
			<View
				style={{
					position: "absolute",
					left: 0,
					top: 0,
					width: 11,
					height: 11,
					borderRadius: 6,
					borderWidth: 1.5,
					borderColor: color,
				}}
			/>
			<View
				style={{
					position: "absolute",
					left: 10,
					top: 10,
					width: 5,
					height: 1.5,
					borderRadius: 1,
					backgroundColor: color,
					transform: [{ rotate: "45deg" }],
				}}
			/>
		</View>
	);
}

/** 多选入口：一个带勾的空心方框。 */
function SelectIcon({ color }: { readonly color: string }): React.ReactElement {
	return (
		<View
			style={{
				width: 15,
				height: 15,
				borderRadius: 3,
				borderWidth: 1.5,
				borderColor: color,
			}}
		/>
	);
}

function CheckCircle({
	checked,
	accent,
	line,
}: {
	readonly checked: boolean;
	readonly accent: string;
	readonly line: string;
}): React.ReactElement {
	return (
		<View
			style={{
				width: 17,
				height: 17,
				borderRadius: 9,
				borderWidth: 1.5,
				borderColor: checked ? accent : line,
				backgroundColor: checked ? accent : "transparent",
				alignItems: "center",
				justifyContent: "center",
			}}
		>
			{checked ? (
				<View
					style={{
						width: 7,
						height: 4,
						marginTop: -1,
						borderLeftWidth: 1.6,
						borderBottomWidth: 1.6,
						borderColor: "#fff",
						transform: [{ rotate: "-45deg" }],
					}}
				/>
			) : null}
		</View>
	);
}

type Styles = ReturnType<typeof makeStyles>;

function makeStyles(theme: Theme) {
	const p = theme.palette;
	return StyleSheet.create({
		root: { flex: 1, backgroundColor: p.bgSide },

		head: { paddingHorizontal: 20, paddingTop: 24, paddingBottom: 16 },
		brand: { color: p.ink, fontSize: 28, fontFamily: theme.font.serif, letterSpacing: -0.8 },
		workspace: { color: p.ink5, fontSize: theme.size.xs, letterSpacing: 0.3, marginTop: 3 },

		actions: { paddingHorizontal: 12, gap: 2 },
		action: { paddingVertical: 11, paddingHorizontal: 12, borderRadius: theme.radius.sm },
		actionPressed: { backgroundColor: p.surface3 },
		actionText: { color: p.ink3, fontSize: theme.size.lg, fontWeight: "500", letterSpacing: 0.1 },
		actionTextActive: { color: p.accent, fontWeight: "600" },

		divider: { height: StyleSheet.hairlineWidth, backgroundColor: p.line, marginTop: 12, marginHorizontal: 20 },

		listArea: { flex: 1, paddingTop: 14 },
		listAreaDimmed: { opacity: 0.4 },

		listHead: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			paddingLeft: 20,
			paddingRight: 14,
			paddingBottom: 6,
		},
		listTitle: { color: p.ink4, fontSize: theme.size.xs, fontWeight: "500", letterSpacing: 0.6 },
		listTools: { flexDirection: "row", gap: 4, alignItems: "center" },
		headAction: { paddingHorizontal: 6, paddingVertical: 4 },
		headActionText: { color: p.accent, fontSize: theme.size.sm },
		tool: { width: 30, height: 26, alignItems: "center", justifyContent: "center" },

		filterMenu: {
			position: "absolute",
			top: 30,
			left: 14,
			right: 14,
			zIndex: 10,
			paddingVertical: 3,
			backgroundColor: p.surface,
			borderWidth: StyleSheet.hairlineWidth,
			borderColor: p.line,
			borderRadius: theme.radius.sm,
			elevation: 0,
		},
		filterItem: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			paddingHorizontal: 12,
			paddingVertical: 10,
		},
		filterItemPressed: { backgroundColor: p.surface2 },
		filterItemText: { color: p.ink2, fontSize: theme.size.base },
		filterItemTextActive: { color: p.accent, fontWeight: "600" },
		filterDot: { width: 6, height: 6, borderRadius: 3 },

		search: {
			marginHorizontal: 16,
			marginTop: 6,
			marginBottom: 2,
			paddingHorizontal: 10,
			paddingVertical: 8,
			backgroundColor: p.surface2,
			borderRadius: theme.radius.sm,
			color: p.ink,
			fontSize: theme.size.sm,
		},

		listContent: { paddingHorizontal: 10, paddingTop: 6, paddingBottom: 16 },
		row: {
			flexDirection: "row",
			alignItems: "center",
			gap: 10,
			paddingHorizontal: 12,
			paddingVertical: 10,
			borderRadius: theme.radius.sm,
		},
		rowActive: { backgroundColor: p.accentSoft },
		rowPressed: { backgroundColor: p.surface2 },
		activeBar: {
			position: "absolute",
			left: 0,
			top: 9,
			bottom: 9,
			width: 2,
			borderRadius: 1,
			backgroundColor: p.accent,
		},
		rowBody: { flex: 1 },
		titleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
		dot: { width: 6, height: 6, borderRadius: 3 },
		title: { color: p.ink2, fontSize: theme.size.base, flexShrink: 1 },
		titleActive: { color: p.ink, fontWeight: "600" },
		time: { color: p.ink5, fontSize: theme.size.xs, marginTop: 3 },
		empty: { color: p.ink5, fontSize: theme.size.sm, textAlign: "center", paddingVertical: 28 },

		foot: {
			paddingHorizontal: 20,
			paddingTop: 14,
			paddingBottom: 24,
			borderTopWidth: StyleSheet.hairlineWidth,
			borderTopColor: p.line,
			marginTop: 4,
		},
		bulkRow: { flexDirection: "row", gap: 28 },
		bulkButton: { paddingVertical: 2 },
		bulkText: { color: p.accent, fontSize: theme.size.lg, letterSpacing: 0.2 },
		bulkTextDisabled: { color: p.ink5 },

		logout: { alignSelf: "flex-start", paddingVertical: 2 },
		logoutText: { color: p.ink4, fontSize: theme.size.sm, letterSpacing: 0.2 },
	});
}
