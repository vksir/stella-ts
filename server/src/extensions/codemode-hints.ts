/**
 * code mode 的「脚本调用提示」：去掉 pi-durable 的 `<codemode>` 段，改成 pi 编码助手
 * `codemode.mode = "on"` 的呈现 —— 工具照常声明，只在描述末尾追加一行
 * ``Codemode: `tools.read(args)` resolves to …``。
 *
 * 为什么不直接用 pi-durable 的默认形态：pi-durable 的 code mode 没有 mode 选项
 * （README「Code Mode」的示例就是三行 install，test/examples 里也没有 codemode 示例），
 * 段里会把每个可脚本化工具的描述和 TypeScript 声明再印一遍；当这些工具同时也直接声明给
 * 模型时（Stella 的默认设置），描述文字就是纯重复。pi 的做法是不开新段，用一行后缀补上
 * 段里唯一真正新增的信息：脚本内调用的**返回类型**。
 *
 * describeOutput / describeScriptCall / describeFields / describeUnionFields / followRef
 * 逐行移植自 pi 的 dist/extensions/codemode/tool.js，未改写逻辑。
 */
import {
	defineExtension,
	wrapSection,
	wrapTool,
	type Extension,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import {
	renderToolOutputType,
	resolveSchemaRef,
	toCodemodeIdentifier,
} from "@earendil-works/pi-codemode/declarations";
import { codemodePrompt } from "../prompt/codemode.js";

/** pi-codemode 输出 schema 的类型；无 schema 的工具按「返回文本」处理。 */
type OutputSchema = Parameters<typeof renderToolOutputType>[0];

const TEXT_OUTPUT_SCHEMA: OutputSchema = { type: "string" };

/** 工具描述末尾的那一行：脚本里怎么调、解析成什么。文案在 prompt/codemode.ts。 */
function scriptCallHint(tool: ToolRegistration): string {
	const schema = (tool.structuredOutputSchema as OutputSchema) ?? TEXT_OUTPUT_SCHEMA;
	return codemodePrompt.declarations.scriptCallHint(
		tool.description.trim(),
		`tools.${toCodemodeIdentifier(tool.name)}(args)`,
		describeOutput(tool.name, schema),
	);
}

/** 返回类型的模型友好说法：`a string`、`{ a?: string }`、或回落到 TS 类型本身。 */
function describeOutput(name: string, schema: OutputSchema): string {
	const type = renderToolOutputType(schema);
	if (type === "string") return codemodePrompt.declarations.outputText;
	const fields = describeFields(schema, schema, 1) ?? describeUnionFields(schema, schema);
	if (fields !== undefined) return codemodePrompt.declarations.outputFields(fields);
	return type.includes("\n")
		? codemodePrompt.declarations.outputUnclear(name)
		: codemodePrompt.declarations.outputType(type);
}

/** 对象 schema 渲染成 `{ a: string, b?: number }`，最多向下展开 `depth` 层。 */
function describeFields(schema: unknown, root: unknown, depth: number): string | undefined {
	const resolved = followRef(schema, root);
	if (typeof resolved !== "object" || resolved === null) return undefined;
	const { type, properties, required } = resolved as Record<string, unknown>;
	if (type !== "object" || typeof properties !== "object" || properties === null) return undefined;
	const requiredNames = new Set(Array.isArray(required) ? required : []);
	const fields = Object.entries(properties as Record<string, unknown>).map(([name, field]) => {
		const constValue = (followRef(field, root) as Record<string, unknown> | undefined)?.const;
		const nested =
			constValue !== undefined
				? JSON.stringify(constValue)
				: depth > 0
					? describeFields(field, root, depth - 1)
					: undefined;
		return `${name}${requiredNames.has(name) ? "" : "?"}${nested === undefined ? "" : `: ${nested}`}`;
	});
	return `{ ${fields.join(", ")} }`;
}

/** `anyOf`/`oneOf` 的每个分支都是对象时，用 ` | ` 连起来（例如 read 的 `图片 | 文本`）。 */
function describeUnionFields(schema: unknown, root: unknown): string | undefined {
	const resolved = followRef(schema, root);
	if (typeof resolved !== "object" || resolved === null) return undefined;
	const { anyOf, oneOf } = resolved as Record<string, unknown>;
	const variants = anyOf ?? oneOf;
	if (!Array.isArray(variants) || variants.length === 0) return undefined;
	const described = variants.map((variant) => describeFields(variant, root, 0));
	return described.every((fields) => fields !== undefined) ? described.join(" | ") : undefined;
}

/** 顺着本地 `$ref` 走到底（远端引用或成环时停住）。 */
function followRef(schema: unknown, root: unknown): unknown {
	const seen = new Set<unknown>();
	let current = schema;
	while (typeof current === "object" && current !== null && !seen.has(current)) {
		const ref = (current as Record<string, unknown>).$ref;
		if (typeof ref !== "string") break;
		const target = resolveSchemaRef(ref, root);
		if (target === undefined) break;
		seen.add(current);
		current = target;
	}
	return current;
}

/**
 * pi-durable 的 codemode 工具描述硬写了两处「`codemode` 段」的引用；段被去掉后必须同步改掉，
 * 否则模型会去找一个不存在的段。替换表在 prompt/codemode.ts（改后的措辞取自 pi 的同段文字）。
 */
function withoutSectionReferences(description: string): string {
	return codemodePrompt.declarations.codemodeToolDescription.reduce(
		(updated, { from, to }) => updated.replace(from, to),
		description,
	);
}

/**
 * 与 pi `codemode.mode = "on"` 一致的呈现：可脚本化的工具各加一行调用提示，`codemode` 段置空。
 * `tools` 传全部注册工具即可：`callers` 不含 `tools` 的工具（如 `subagent`）会被过滤掉。
 */
export function createCodemodeHints(tools: readonly ToolRegistration[]): Extension {
	const scriptable = tools.filter(
		(tool) => tool.callers === undefined || tool.callers.includes("tools"),
	);
	return defineExtension({
		name: "codemode-hints",
		wraps: [
			...scriptable.map((tool) =>
				wrapTool(tool, (wrapped) => ({ ...wrapped, description: scriptCallHint(wrapped) })),
			),
			// 信息已分摊到各工具描述，段本身不再输出。
			wrapSection("codemode", (codeSection) => ({ ...codeSection, render: () => undefined })),
			// wrapTool 只按名字匹配（pi-durable 的 define.js: wrapTool），不需要完整工具对象。
			wrapTool({ name: CODEMODE_TOOL_NAME } as ToolRegistration, (codemode) => ({
				...codemode,
				description: withoutSectionReferences(codemode.description),
			})),
		],
	});
}
