/**
 * Composer 的键盘判定（抽成独立模块以便单测：Composer 依赖 store 与浏览器 API，
 * 在 Node 里加载不了）。
 */

/**
 * 键盘事件是否发生在输入法组合过程中。
 *
 * 组合期间（中文/日文/韩文选词）的 Enter 属于「确认候选词」，应用层不能当成提交，
 * 否则用户敲拼音按回车会把半截内容发出去。`keyCode === 229` 是 Safari 旧版本在组合
 * 期间给出的值（此时 `isComposing` 可能为 undefined）。
 */
export function isComposingEvent(e: {
	keyCode?: number;
	nativeEvent?: { isComposing?: boolean };
}): boolean {
	return e.nativeEvent?.isComposing === true || e.keyCode === 229;
}

/** 一次 Enter 只关心修饰键：Shift 换行，Ctrl/Cmd 换一种投递方式。 */
export interface EnterKeyEvent {
	readonly shiftKey?: boolean;
	readonly ctrlKey?: boolean;
	readonly metaKey?: boolean;
}

/** Enter 的落点：交给浏览器换行 / 提交 / 换一种投递方式提交。 */
export type EnterIntent = "newline" | "primary" | "alternate";

/**
 * 判断 Enter 该干什么。
 *
 * - Shift+Enter 一律换行；浏览器本来就这么做，只是应用层别把它当提交。
 * - Ctrl/Cmd+Enter 一律提交（换一种投递方式）：外接键盘也能用，手机上按不到。
 * - 触屏软键盘（`softKeyboard`）上 Enter 只换行：手机输入法的回车是「换行键」，
 *   用户想发送会点发送按钮。桌面指针（鼠标 / 触控板）不受影响。
 *
 * 组合中的 Enter（选词确认）由 `isComposingEvent` 先挡掉，不在这里判。
 */
export function enterIntent(e: EnterKeyEvent, softKeyboard: boolean): EnterIntent {
	if (e.shiftKey === true) return "newline";
	if (e.ctrlKey === true || e.metaKey === true) return "alternate";
	return softKeyboard ? "newline" : "primary";
}
