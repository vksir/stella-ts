/**
 * stella-skills 的模型可见文案：系统提示里的技能索引，以及 `/skill:<名字>` 注入消息的包装文案
 * （技能正文是外部传入的 body，不属本文件）。
 *
 * 呈现场景见每条注释。规则见 ./README.md。
 * 本文件不 import 任何扩展代码：只收已格式化的原始值。
 */

/** 索引里的一项技能：只取渲染需要的三个字段，不收扩展侧的 `Skill` 类型。 */
export interface SkillCatalogItem {
	readonly name: string;
	readonly description: string;
	readonly filePath: string;
}

/** 手动加载的技能正文：SKILL.md 的路径与目录基准。 */
export interface LoadedSkill {
	readonly name: string;
	readonly baseDir: string;
	readonly filePath: string;
	/** 去掉 frontmatter 的 SKILL.md 正文。 */
	readonly body: string;
}

/** 索引段开头三行。与 pi 的 `<available_skills>` 文案一致，不逐字改写。 */
const CATALOG_HEADER = [
	"The following skills provide specialized instructions for specific tasks.",
	"Use the read tool to load a skill's file when the task matches its description.",
	"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
];

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

export const skillsPrompt = {
	// ─── 常驻·系统提示词 ───

	system: {
		// 常驻·系统提示词：索引段开头三行。可单独取用（例如测试或界面回显）。
		catalogHeader: CATALOG_HEADER,

	// 常驻·系统提示词：索引段正文。只放名字、描述与 SKILL.md 路径，正文由模型用 read 取。
		// 外面由 pi-durable 按 section key 包上 `<skills>`（见 extensions/skills/index.ts）。
		// 技能为空时返回空串，扩展据此省略整段。
		catalog: (skills: readonly SkillCatalogItem[]): string => {
			if (skills.length === 0) return "";
			const lines = [...CATALOG_HEADER, "", "<available_skills>"];
			for (const skill of skills) {
				lines.push("  <skill>");
				lines.push(`    <name>${escapeXml(skill.name)}</name>`);
				lines.push(`    <description>${escapeXml(skill.description)}</description>`);
				lines.push(`    <location>${escapeXml(skill.filePath)}</location>`);
				lines.push("  </skill>");
			}
			lines.push("</available_skills>");
			return lines.join("\n");
		},
	},

	// ─── 每次投递·注入的消息正文 ───

	messages: {
		// 每次投递：`/skill:<名字>` 手动加载。技能可能从未进过系统提示，所以把目录基准一起给。
		// 用户的请求（可能为空）接在正文之后，用一条水平线隔开。
		loaded: (skill: LoadedSkill, request: string): string => {
			const header = `Loaded skill "${skill.name}". Resolve relative paths against its directory: ${skill.baseDir}\n\n`;
			const block = `<skill name="${skill.name}" location="${skill.filePath}">\n${skill.body}\n</skill>`;
			return request.length > 0 ? `${header}${block}\n\n---\n\n${request}` : `${header}${block}`;
		},
	},
};
