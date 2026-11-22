/**
 * Stella 人设：万用日常型助手，不偏向编程；回复跟随用户语言。
 * 文案在 `server/src/prompt/persona.ts`（模型可见文案统一放 prompt 包，规则见其 README）。
 */
import { defineExtension, section } from "@earendil-works/pi-durable";
import { personaPrompt } from "../prompt/persona.js";

export const StellaPersona = defineExtension({
	name: "stella-persona",
	sections: [section("stella-persona", () => personaPrompt.system.persona, { tag: false })],
});
