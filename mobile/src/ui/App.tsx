/**
 * 根组件：登录门 → 工作台。
 *
 * 生命周期只有两件手机特有的事：启动时读连接并探活；进退后台时挂起 SSE。
 */
import { useEffect, useSyncExternalStore } from "react";
import { ActivityIndicator, AppState as RNAppState, Platform, Pressable, StatusBar as NativeStatusBar, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { store } from "../store/app-store";
import { useTheme } from "../theme";
import { LoginGate } from "./LoginGate";
import { Shell } from "./Shell";

export function Root(): React.ReactElement {
	const theme = useTheme();
	const state = useSyncExternalStore(store.subscribe, store.get);

	useEffect(() => {
		void store.boot();
	}, []);

	useEffect(() => {
		const subscription = RNAppState.addEventListener("change", (next) => {
			store.setSuspended(next !== "active");
		});
		return () => subscription.remove();
	}, []);

	// 状态栏高度：Android 读 StatusBar.currentHeight；iOS 的刘海留给将来的 SafeAreaView 处理。
	const topInset = Platform.OS === "android" ? (NativeStatusBar.currentHeight ?? 0) : 0;

	return (
		<>
			<StatusBar style="dark" />
			<View style={[styles.root, { backgroundColor: theme.palette.bg, paddingTop: topInset }]}>
				{state.phase === "loading" ? (
					<View style={styles.center}>
						<Text style={[styles.brand, { color: theme.palette.ink, fontFamily: theme.font.serif }]}>Stella</Text>
						<ActivityIndicator color={theme.palette.ink4} style={styles.spinner} />
					</View>
				) : state.phase === "login" ? (
					<LoginGate
						theme={theme}
						baseUrl={state.baseUrl}
						error={state.loginError}
						onSubmit={(address, key) => {
							void store.login(address, key);
						}}
					/>
				) : (
					<Shell
						state={state}
						theme={theme}
						onOpen={(id) => store.open(id)}
						onCreate={() => {
							void store.createConversation();
						}}
						onLogout={() => {
							void store.logout();
						}}
						onArchive={(ids) => {
							void store.archiveMany(ids);
						}}
						onDelete={(ids) => {
							void store.deleteMany(ids);
						}}
						onSend={(text) => {
							void store.send(text);
						}}
						onStop={() => {
							void store.stop();
						}}
						onLoadEarlier={() => {
							void store.loadEarlier();
						}}
						onSection={(section) => store.setSection(section)}
					/>
				)}

				{state.toast === null ? null : (
					<View style={styles.toastWrap} pointerEvents="box-none">
						<Pressable
							onPress={() => store.dismissToast()}
							style={[styles.toast, { backgroundColor: theme.palette.ink }]}
						>
							<Text style={[styles.toastText, { color: theme.palette.bg }]}>{state.toast}</Text>
						</Pressable>
					</View>
				)}
			</View>
		</>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1 },
	center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10 },
	brand: { fontSize: 34, letterSpacing: -0.5 },
	spinner: { marginTop: 4 },
	toastWrap: { position: "absolute", left: 0, right: 0, bottom: 84, alignItems: "center" },
	toast: {
		maxWidth: "88%",
		borderRadius: 999,
		paddingHorizontal: 16,
		paddingVertical: 9,
		opacity: 0.94,
	},
	toastText: { fontSize: 13, lineHeight: 18 },
});
