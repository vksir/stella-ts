/**
 * 抽屉：手机上的左右两栏。
 *
 * 对应 web 的 responsive 退化——侧栏在 900px 以下变成左抽屉，详情栏在 1280px 以下
 * 变成右抽屉。「缩小版工作台」保留同一套导航语义，只把 CSS transform 换成 Animated。
 */
import { Animated, Pressable, StyleSheet } from "react-native";
import { useEffect, useRef } from "react";
import { theme } from "../theme";

interface Props {
	readonly open: boolean;
	readonly side: "left" | "right";
	readonly width: number;
	readonly onClose: () => void;
	readonly children: React.ReactNode;
}

export function Drawer({ open, side, width, onClose, children }: Props): React.ReactElement {
	const progress = useRef(new Animated.Value(0)).current;

	useEffect(() => {
		Animated.timing(progress, {
			toValue: open ? 1 : 0,
			duration: 220,
			useNativeDriver: true,
		}).start();
	}, [open, progress]);

	const translateX = progress.interpolate({
		inputRange: [0, 1],
		outputRange: [side === "left" ? -width : width, 0],
	});

	return (
		<>
			<Animated.View
				style={[StyleSheet.absoluteFill, { backgroundColor: theme.palette.scrim, opacity: progress }]}
				pointerEvents={open ? "auto" : "none"}
			>
				<Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
			</Animated.View>
			<Animated.View
				style={[
					styles.panel,
					{
						width,
						[side]: 0,
						transform: [{ translateX }],
					},
				]}
				pointerEvents={open ? "auto" : "none"}
			>
				{children}
			</Animated.View>
		</>
	);
}

const styles = StyleSheet.create({
	panel: {
		position: "absolute",
		top: 0,
		bottom: 0,
		zIndex: 20,
		borderRightWidth: StyleSheet.hairlineWidth,
		borderRightColor: theme.palette.line,
	},
});
