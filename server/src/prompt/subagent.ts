/**
 * subagent 的模型可见文案。
 *
 * 呈现场景见每条注释。规则见 ./README.md。
 * 本文件不 import 任何扩展代码：只收已格式化的原始值。
 */

export const subagentPrompt = {
	// ─── 常驻·工具声明 ───

	declarations: {
		// 常驻·工具声明。
		description:
			"Delegate a self-contained task to a fresh subagent with its own context and get its final answer back. " +
			"Use it for a focused piece of work that would otherwise flood this conversation with intermediate steps.",

		parameters: {
			// 常驻·工具声明。
			task: "What the subagent should do, in full",
		},
	},

	// ─── 每次调用·工具返回与工具错误 ───

	results: {
		// 每次调用·工具返回：子会话跑完了但没有文本回答。
		noText: "(subagent returned no text)",

		// 每次调用·工具错误：子会话句柄拿不到（会话已被删除等）。
		unavailable: "Subagent conversation is unavailable",

		// 每次调用·工具错误：子会话没给出回答。`reason` 由扩展格式化（未回答的具体原因或运行状态）。
		didNotAnswer: (reason: string): string => `Subagent did not answer: ${reason}`,
	},
};
