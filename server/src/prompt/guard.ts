/**
 * stella-guard 的模型可见文案：命中兜底拦截时替换掉的工具结果，以及拦截原因短语。
 *
 * 呈现场景见每条注释。规则见 ./README.md。
 * 本文件不 import 任何扩展代码：只收已格式化的原始值。
 */

export const guardPrompt = {
	// ─── 每次调用·工具返回 ───

	results: {
		// 每次调用·工具返回：beforeTool 拦下的危险命令，替掉原本的 bash 结果。
		blocked: (reason: string): string =>
			`Blocked by Stella's safety guard: ${reason}. Ask the user before doing this.`,
	},

	// ─── 每次调用·拦截原因（进上面那句话） ───

	reasons: {
		recursiveDelete: "recursive delete of / or the home directory",
		filesystemFormat: "filesystem format",
		rawDeviceWrite: "raw device write",
		forkBomb: "fork bomb",
		hostShutdown: "host shutdown",
		diskFormat: "disk format",
		diskPartitioning: "disk partitioning",
		driveRootDelete: "recursive delete of a drive root",
		worldWritableRoot: "world-writable root",
	},
};
