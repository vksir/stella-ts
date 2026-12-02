/**
 * 工作台外壳：一个抽屉 + 一个主视图。
 *
 * 手机不需要 Web 的三栏结构。顶层只有「对话」「记账」两个大类，都从左上角的抽屉切换；
 * 主界面不挂视图 tab，也没有右侧详情栏——少一层入口，少一层脏。
 */
import { useEffect, useMemo, useState } from "react";
import { BackHandler, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import type { AppState, AppView } from "../store/app-store";
import { stylesFor, type Theme } from "../theme";
import { ChatFlow } from "./ChatFlow";
import { Composer } from "./Composer";
import { Drawer } from "./Drawer";
import { Ledger } from "./Ledger";
import { SessionList } from "./SessionList";
import { Settings } from "./Settings";

interface Props {
	readonly state: AppState;
	readonly theme: Theme;
	readonly onOpen: (id: number) => void;
	readonly onCreate: () => void;
	readonly onLogout: () => void;
	readonly onArchive: (ids: readonly number[]) => void;
	readonly onDelete: (ids: readonly number[]) => void;
	readonly onSend: (text: string) => void;
	readonly onStop: () => void;
	readonly onLoadEarlier: () => void;
	readonly onSection: (section: AppView) => void;
}

export function Shell(props: Props): React.ReactElement {
	const { state, theme, onOpen, onCreate, onLogout, onArchive, onDelete, onSend, onStop, onLoadEarlier, onSection } = props;
	const styles = stylesFor(theme, makeStyles);
	const { width: screenWidth } = useWindowDimensions();
	const drawerWidth = Math.min(310, Math.round(screenWidth * 0.86));

	const [sidebar, setSidebar] = useState(false);
	const [settingsOpen, setSettingsOpen] = useState(false);

	useEffect(() => {
		const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
			if (settingsOpen) {
				setSettingsOpen(false);
				return true;
			}
			if (!sidebar) return false;
			setSidebar(false);
			return true;
		});
		return () => subscription.remove();
	}, [sidebar, settingsOpen]);

	const current = useMemo(
		() => state.conversations.find((conversation) => conversation.id === state.currentId),
		[state.conversations, state.currentId],
	);

	const title = state.section === "ledger" ? "记账" : (current?.title ?? "新会话");

	return (
		<View style={styles.root}>
			<View style={styles.topbar}>
				<Pressable
					onPress={() => setSidebar(true)}
					style={styles.iconButton}
					hitSlop={8}
					accessibilityLabel="打开菜单"
				>
					<MenuIcon theme={theme} />
				</Pressable>
				<Text style={styles.title} numberOfLines={1}>
					{title}
				</Text>
				{/* 右上角按大类各给一个动作：对话只有新建，记账暂时没有（记一笔要等账本 API）。 */}
				{state.section === "chat" ? (
					<Pressable
						onPress={() => {
							onCreate();
							setSidebar(false);
						}}
						style={styles.iconButton}
						hitSlop={8}
						accessibilityLabel="新会话"
					>
						<Text style={styles.glyph}>＋</Text>
					</Pressable>
				) : (
					<View style={styles.iconButton} />
				)}
			</View>

			<View style={styles.body}>
				{state.section === "chat" ? (
					<>
						<ChatFlow state={state} theme={theme} onLoadEarlier={onLoadEarlier} />
						<Composer
							theme={theme}
							busy={state.busy}
							sending={state.sending}
							connected={state.connected}
							hasConversation={state.currentId !== undefined}
							onSend={onSend}
							onStop={onStop}
						/>
					</>
				) : (
					<Ledger theme={theme} />
				)}
			</View>

			<Drawer open={sidebar} side="left" width={drawerWidth} onClose={() => setSidebar(false)}>
				<SessionList
					theme={theme}
					section={state.section}
					conversations={state.conversations}
					running={state.running}
					currentId={state.currentId}
					baseUrl={state.baseUrl}
					onSection={(next) => {
						onSection(next);
						setSidebar(false);
					}}
					onOpen={(id) => {
						onOpen(id);
						setSidebar(false);
						onSection("chat");
					}}
					onOpenSettings={() => {
						setSidebar(false);
						setSettingsOpen(true);
					}}
					onCreate={() => {
						onCreate();
						setSidebar(false);
						onSection("chat");
					}}
					onArchive={onArchive}
					onDelete={onDelete}
				/>
			</Drawer>

			{settingsOpen && (
				<View style={styles.settingsOverlay}>
					<Settings
						theme={theme}
						baseUrl={state.baseUrl}
						onClose={() => setSettingsOpen(false)}
						onLogout={() => {
							setSettingsOpen(false);
							onLogout();
						}}
					/>
				</View>
			)}

		</View>
	);
}

function MenuIcon({ theme }: { readonly theme: Theme }): React.ReactElement {
	return (
		<View style={{ width: 18, gap: 4.5 }}>
			{[0, 1, 2].map((index) => (
				<View key={index} style={{ height: 1.5, borderRadius: 1, backgroundColor: theme.palette.ink2 }} />
			))}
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
			paddingHorizontal: 6,
			gap: 2,
			backgroundColor: p.bg,
		},
		iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: theme.radius.pill },
		glyph: { color: p.ink2, fontSize: 22, lineHeight: 26, fontFamily: theme.font.sans },
		title: {
			flex: 1,
			color: p.ink,
			fontSize: theme.size.lg,
			fontWeight: "600",
			letterSpacing: -0.2,
			marginHorizontal: 6,
		},
		body: { flex: 1, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.line },
		settingsOverlay: {
			position: "absolute",
			top: 0,
			right: 0,
			bottom: 0,
			left: 0,
			zIndex: 30,
			backgroundColor: p.bg,
		},

	});
}
