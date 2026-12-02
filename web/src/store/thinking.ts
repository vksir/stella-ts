/**
 * 思考强度的展示文案（Web 侧）。
 *
 * 值域是 pi-ai `ModelThinkingLevel` 的七档，协议包 `THINKING_LEVELS` 定了顺序；
 * 这里只负责中文标签，detail / toast / composer 共用同一套，避免各处自己写。
 */

import type { ThinkingLevel } from "../api";

/** 从关到最高，与 `THINKING_LEVELS` 一一对应。 */
export const THINKING_LEVEL_LABEL: Readonly<Record<ThinkingLevel, string>> = {
	off: "关闭",
	minimal: "极低",
	low: "低",
	medium: "中",
	high: "高",
	xhigh: "极高",
	max: "最高",
};

/** 思考强度的中文标签；缺省（旧服务端/设置还没到）显示为「—」。 */
export function thinkingLevelLabel(level: ThinkingLevel | null | undefined): string {
	return level === null || level === undefined ? "—" : THINKING_LEVEL_LABEL[level];
}

/** 触发按钮上的短说明：服务端不做模型特判，所以七档总是全部可点。 */
export const THINKING_LEVEL_HINT = "模型不支持的等级由 provider 自行降级；对下一条消息生效。";
