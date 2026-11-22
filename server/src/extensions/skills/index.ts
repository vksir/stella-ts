/**
 * 技能扩展：把内置技能目录与 `data/skills/` 里的 `SKILL.md` 索引接入系统提示。
 *
 * 只有一件事：系统提示里放一段 `<available_skills>`，正文由模型用 read 按需读取。
 * 技能集合在**创建会话时**定格进 `SkillSnapshot`（见 snapshot.ts），所以这里只读
 * 快照，不扫目录——目录变化不会动到已有会话的提示词缓存。
 */
import { existsSync, watch, type FSWatcher } from "node:fs";
import { mkdir } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import { renderSkillsCatalog } from "./catalog.js";
import { scanSkillRoots } from "./scan.js";
import { SkillSnapshot } from "./snapshot.js";
import type { Skill, SkillDiagnostic, SkillDuplicate } from "./types.js";

/** 扩展名：预设按名字引用它。 */
export const SKILLS_EXTENSION_NAME = "stella-skills";

/**
 * 技能清单扩展。
 *
 * 读的是会话文档里的快照，不是磁盘。创建会话时没写快照（旧会话）时返回 undefined，
 * 系统提示里就不出现这一段，行为与没有技能功能时一致。
 *
 * 段名是 `skills`：渲染成 `<skills>` 包住索引头部三行与 `<available_skills>` 清单，
 * 与其他段一样可被系统提示的区段补丁单独替换。
 */
export const StellaSkills: Extension = defineExtension({
	name: SKILLS_EXTENSION_NAME,
	sections: [
		section("skills", async (input, context) => {
			const snapshot = await input.read.snapshot(SkillSnapshot, input.conversationId, context);
			const catalog = snapshot?.catalog ?? "";
			return catalog.length > 0 ? catalog : undefined;
		}),
	],
});

/** 目录变化后的防抖。 */
const RELOAD_DEBOUNCE_MS = 150;

/**
 * 技能目录的所有者：负责建目录、扫描、监听变化。
 *
 * 扫描两个根：**内置目录**（随代码发布，只读）在前，**用户目录**在后，合并成一份清单。
 * 技能名必须唯一：重名时保留先扫到的（内置优先），后来的跳过并记诊断，由宿主在
 * 创建会话时打警告。
 *
 * 扫描结果只给**新建会话**用；已有会话读自己的 `SkillSnapshot`。所以监听变化不会
 * 让任何正在进行的对话换技能。
 */
export class SkillsStore {
	readonly #builtinDir: string;
	readonly #userDir: string;
	readonly #roots: readonly string[];
	#skills: readonly Skill[] = [];
	#diagnostics: readonly SkillDiagnostic[] = [];
	#duplicates: readonly SkillDuplicate[] = [];
	#watchers: FSWatcher[] = [];
	#timer: NodeJS.Timeout | undefined;

	constructor(builtinDir: string, userDir: string) {
		this.#builtinDir = resolve(builtinDir);
		this.#userDir = resolve(userDir);
		this.#roots = [this.#builtinDir, this.#userDir];
	}

	/** 用户技能目录（可写，管理页显示的就是它）。 */
	get dir(): string {
		return this.#userDir;
	}

	/** 内置技能目录（随代码发布，只读）。 */
	get builtinDir(): string {
		return this.#builtinDir;
	}

	/** 扫描顺序：内置在前，用户目录在后。 */
	get roots(): readonly string[] {
		return this.#roots;
	}

	/** 当前扫描到的技能（新会话按预设白名单从这里取）。 */
	get skills(): readonly Skill[] {
		return this.#skills;
	}

	get diagnostics(): readonly SkillDiagnostic[] {
		return this.#diagnostics;
	}

	/** 重名记录：创建会话时宿主据此警告（清单定格的时刻）。 */
	get duplicates(): readonly SkillDuplicate[] {
		return this.#duplicates;
	}

	/** 文件是否落在某个技能根内：`/skill:<名字>` 读取正文前的越界检查。 */
	contains(filePath: string): boolean {
		const target = resolve(filePath);
		return this.#roots.some((root) => {
			const inside = relative(resolve(root), target);
			return inside.length > 0 && !inside.startsWith("..") && !isAbsolute(inside);
		});
	}

	/** 建用户目录（内置目录不属于运行时数据，不建）、扫描一次、开始监听。 */
	async start(): Promise<void> {
		await mkdir(this.#userDir, { recursive: true });
		this.reload();
		this.#startWatching();
	}

	/** 立即重扫一次。 */
	reload(): void {
		const scan = scanSkillRoots(this.#roots);
		this.#skills = scan.skills;
		this.#diagnostics = scan.diagnostics;
		this.#duplicates = scan.duplicates;
	}

	stop(): void {
		if (this.#timer !== undefined) {
			clearTimeout(this.#timer);
			this.#timer = undefined;
		}
		for (const watcher of this.#watchers) watcher.close();
		this.#watchers = [];
	}

	#startWatching(): void {
		if (this.#watchers.length > 0) return;
		for (const root of this.#roots) {
			// 内置目录可能没随部署发布：不存在时静默跳过（扫描同样静默）。
			if (!existsSync(root)) continue;
			try {
				const watcher = watch(root, { recursive: true, persistent: false }, () => this.#scheduleReload());
				watcher.on("error", (error) => {
					console.error(`[stella] 技能目录监听失败：${root}`, error);
				});
				this.#watchers.push(watcher);
			} catch (error) {
				console.warn(`[stella] 技能目录不可监听，新增技能需重启后生效：${root}`, error);
			}
		}
	}

	#scheduleReload(): void {
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			this.reload();
		}, RELOAD_DEBOUNCE_MS);
		this.#timer.unref?.();
	}
}

export { renderSkillsCatalog } from "./catalog.js";
export { parseFrontmatter, scanSkillRoots, scanSkills, validateDescription, validateName } from "./scan.js";
export { SkillSnapshot } from "./snapshot.js";
export type { Skill, SkillDiagnostic, SkillDuplicate, SkillScan } from "./types.js";
