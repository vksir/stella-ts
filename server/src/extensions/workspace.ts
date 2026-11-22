/**
 * 工作目录 section：把本次请求的执行目录写进系统提示，形式与 pi 的 `<cwd>` 一致：
 *
 * ```text
 * <cwd>
 * /work/my-project
 * </cwd>
 * ```
 *
 * 为什么必须有：bash 命令在当前工作目录里跑，read / write / edit 的相对路径也按它解析；
 * 不写出来时模型会自己挑基准——技能索引里那句「相对路径按 SKILL.md 所在目录解析」就足以
 * 让它把产物写进技能目录（B 站字幕的 `subtitle.json` 曾因此落进只读的内置技能目录）。
 *
 * 目录来源按优先级取：本次请求的执行环境（`HarnessOptions.env` 按会话 cwd 构建，改工作目录
 * 立即生效）→ agent 存储的 cwd → 都没有就省略这一段。文案在 `server/src/prompt/workspace.ts`。
 *
 * 装载顺序很重要：section 按扩展装载顺序渲染，本扩展在 `stella.ts` 里**最后**安装，
 * 所以 `<cwd>` 落在系统提示词末尾（与 pi 一致）。
 */
import { defineExtension, section } from "@earendil-works/pi-durable";
import { workspacePrompt } from "../prompt/workspace.js";

/** 扩展名：预设可以不写它（创建会话时自动补上，见 presets.ts）。 */
export const WORKSPACE_EXTENSION_NAME = "stella-workspace";

export const StellaWorkspace = defineExtension({
	name: WORKSPACE_EXTENSION_NAME,
	sections: [
		section("cwd", (input) => {
			const cwd = input.env?.cwd ?? input.agent.cwd;
			if (typeof cwd !== "string" || cwd.length === 0) return undefined;
			return workspacePrompt.system.cwd(cwd);
		}),
	],
});
