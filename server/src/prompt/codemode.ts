/**
 * codemode-hints 的模型可见文案：可脚本化工具描述末尾那行调用提示，以及 `codemode`
 * 工具描述里被改写的两句。
 *
 * 呈现场景见每条注释。规则见 ./README.md。
 * 本文件不 import 任何扩展代码：只收已格式化的原始值。
 */

export const codemodePrompt = {
	// ─── 常驻·工具声明 ───

	declarations: {
		// 常驻·工具声明：可脚本化工具描述末尾追加的一行（pi 的 `codemode.mode = "on"` 呈现）。
		// `call` 形如 `tools.read(args)`，`resolves` 是下面三选一的结果。
		scriptCallHint: (description: string, call: string, resolves: string): string =>
			`${description}\n\nCodemode: \`${call}\` resolves to ${resolves}.`,

		// 常驻·工具声明：返回类型是纯文本。
		outputText: "a string",

		// 常驻·工具声明：对象返回类型的字段表，形如 `{ a: string, b?: number }`。
		outputFields: (fields: string): string => `\`${fields}\``,

		// 常驻·工具声明：返回的 TS 类型本身（多行或无法展开成字段）。
		outputType: (type: string): string => `\`${type}\``,

		// 常驻·工具声明：类型多行、展开不成字段时，指路 describeTool。
		outputUnclear: (toolName: string): string =>
			`a value; \`await describeTool(${JSON.stringify(toolName)})\` shows its type`,

		// 常驻·工具声明：`codemode` 工具描述里指向已删掉的 `<codemode>` 段的句子，
		// 换成 pi 同一段的措辞（原文照抄 pi-durable，替换后不要再引用那个段）。
		codemodeToolDescription: [
			{
				from: ": find tools the `codemode` section does not list.",
				to: ": find unlisted tools, such as MCP tools.",
			},
			{
				// 整段删除：这段只讲那个段里有什么，段被去掉后就是空引用。
				from: "\n\nThe `codemode` section of the system prompt lists the tools scripts can call, by namespace, as far as space allows.",
				to: "",
			},
		],
	},
};
