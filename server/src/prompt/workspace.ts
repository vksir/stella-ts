/**
 * stella-workspace 的模型可见文案。
 *
 * 呈现场景见每条注释。规则见 ./README.md。
 * 本文件不 import 任何扩展代码：只收已格式化的原始值。
 */

export const workspacePrompt = {
	// ─── 常驻·系统提示词 ───

	system: {
		// 常驻·系统提示词：`<cwd>` 段正文。段标签由 pi-durable 按 section key 加，这里只给路径。
		// 一行路径就够：模型据此把相对路径落在会话工作目录，而不是 SKILL.md 所在目录。
		cwd: (directory: string) => directory.replace(/\\/g, "/"),
	},
};
