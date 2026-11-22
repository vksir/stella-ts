/**
 * 把技能列表渲染成系统提示里的一段文字。
 *
 * 只放名字、描述与 SKILL.md 路径，不放正文——这正是「技能」与「扩展」的分界。
 * 格式照 Agent Skills 规范（pi 的 `<available_skills>`），模型按 location 用 read 读取。
 * 文案与渲染在 `server/src/prompt/skills.ts`（模型可见文案统一放 prompt 包，规则见其 README）。
 */
import { skillsPrompt } from "../../prompt/skills.js";
import type { Skill } from "./types.js";

/**
 * 渲染成一段可直接放进系统提示的文字；没有可展示的技能时返回空串。
 *
 * `disableModelInvocation` 的技能不进提示（只能 `/skill:<name>` 手动加载）。
 */
export function renderSkillsCatalog(skills: readonly Skill[]): string {
	return skillsPrompt.system.catalog(skills.filter((skill) => !skill.disableModelInvocation));
}
