/**
 * Stella 运行配置：`data/stella.config.json`（可选文件，热更新）。
 *
 * 分工：
 * - `.env` 管部署相关、变更需要重启的项：provider key、端口、数据目录、默认模型。
 * - 本文件管运行策略与预设：pi-durable `HarnessSettings`、默认预设、默认 `maxTurns`。
 *
 * 语义对齐 pi-durable「Settings」：`settings` 以 getter 形式交给 `Harness.open`，每次使用时
 * 重新读取，所以热更新不需要重启 Harness；预设只在**创建会话时**解析进 `pi.agent`，
 * 因此修改预设只影响之后新建的会话（已有会话保留自己的 agent）。
 *
 * 容错：文件不存在用内置默认值；解析失败保留上一份生效配置并记录错误。
 * 部署字段只读；管理页可经 `updatePresetSkills` 写回 `presets[].skills`（见 ADR-0005），
 * 模型收藏可经 `updateFavoriteModels` 写回 `favoriteModels`（见 ADR-0025）。
 */
import { readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import type { HarnessSettings } from "@earendil-works/pi-durable";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

/** 一个会话预设：创建会话时选择的一套能力与人设，按名字引用已安装的扩展/工具。 */
export interface PresetDefinition {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	/** 扩展名；`null`/缺省 = 全部已安装扩展。 */
	readonly extensions?: readonly string[] | null;
	/** 技能名；`null`/缺省 = 全部已发现技能，`[]` = 全部禁用。 */
	readonly skills?: readonly string[] | null;
	/** 工具名；`null`/缺省 = 全部已启用工具。 */
	readonly tools?: readonly string[] | null;
	/** 模型可见工具名；`null`/缺省 = 默认（全部可调用工具，deferred 除外）。 */
	readonly modelTools?: readonly string[] | null;
	/** 渲染在扩展 section 之后的人设/指令。 */
	readonly instructions?: string | null;
	/** 单次运行的工具有限轮次；缺省用 defaultMaxTurns。 */
	readonly maxTurns?: number | null;
	/**
	 * 该预设创建的会话的模型思考等级（`thinkingLevel`）。缺省 = 不指定，pi-durable
	 * 按 `"off"` 处理（不向 provider 请求 reasoning）；`"off"` = 显式关闭。
	 */
	readonly thinkingLevel?: ModelThinkingLevel;
	/** 内置预设（目前只有 standard）。 */
	readonly builtin?: boolean;
}

/** `thinkingLevel` 的合法值，与 pi-ai `ModelThinkingLevel` 一致。 */
export const THINKING_LEVELS: readonly ModelThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

/** 配置文件解析后的生效值。 */
export interface StellaRuntimeConfig {
	readonly settings: HarnessSettings;
	readonly presets: readonly PresetDefinition[];
	readonly defaultPreset: string;
	readonly defaultMaxTurns: number;
	/**
	 * 收藏的模型（`provider/modelId`，按收藏顺序）——Stella 对 pi `scoped-models` 的对应物。
	 * 只在模型列表里排到最前，不限制可用模型；持久化在运行配置文件里，跨浏览器生效。
	 */
	readonly favoriteModels: readonly string[];
}

/** 内置标准预设：选择全部已安装扩展与工具（名单为 null，意味着跟随注册表）。 */
export const STANDARD_PRESET: PresetDefinition = {
	id: "standard",
	name: "标准",
	description: "全部已安装能力：读写文件、执行命令、代码模式、子代理。",
	extensions: null,
	skills: null,
	tools: null,
	modelTools: null,
	instructions: null,
	maxTurns: null,
	thinkingLevel: "medium",
	builtin: true,
};

export const DEFAULT_MAX_TURNS = 128;

/** Stella 的默认运行策略：只显式化模型请求超时，其余沿用 pi-durable 默认值。 */
export const DEFAULT_SETTINGS: HarnessSettings = {
	stream: { timeoutMs: 120_000 },
};

export const DEFAULT_RUNTIME_CONFIG: StellaRuntimeConfig = {
	settings: DEFAULT_SETTINGS,
	presets: [STANDARD_PRESET],
	defaultPreset: STANDARD_PRESET.id,
	defaultMaxTurns: DEFAULT_MAX_TURNS,
	favoriteModels: [],
};

/** `presets` 里允许的 id：小写字母/数字/短横线，且不以短横线开头。 */
const PRESET_ID = /^[a-z0-9][a-z0-9-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function readStringArray(value: unknown): readonly string[] | null | undefined {
	if (value === null) return null;
	if (!Array.isArray(value)) return undefined;
	const names = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
	return names.map((name) => name.trim());
}

/**
 * 模型收藏的键：`provider/modelId`。只校验形状（第一段非空、第二段非空），
 * 不要求模型此刻在目录里——provider 的 key 暂时撤掉时收藏不该被清掉。
 */
function isModelKey(value: string): boolean {
	const slash = value.indexOf("/");
	return slash > 0 && slash < value.length - 1;
}

/** 读取 `favoriteModels`：去空白、去重、丢弃不合形状的条目。 */
function readFavoriteModels(value: unknown): readonly string[] {
	if (!Array.isArray(value)) return [];
	const keys: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		if (typeof item !== "string") continue;
		const key = item.trim();
		if (!isModelKey(key) || seen.has(key)) continue;
		seen.add(key);
		keys.push(key);
	}
	return keys;
}

function readPreset(value: unknown): PresetDefinition | undefined {
	if (!isRecord(value)) return undefined;
	const id = typeof value.id === "string" ? value.id.trim() : "";
	if (!PRESET_ID.test(id)) return undefined;
	const extensions = readStringArray(value.extensions);
	let skills = readStringArray(value.skills);
	// 对能力白名单要失败关闭：写成字符串等非法值不能落到「全部技能」。
	if (value.skills !== undefined && skills === undefined) {
		console.warn(`[stella] 预设 "${id}" 的 skills 应为字符串数组或 null，已按空数组处理`);
		skills = [];
	}
	const tools = readStringArray(value.tools);
	const modelTools = readStringArray(value.modelTools);
	const maxTurns = value.maxTurns === null || value.maxTurns === undefined ? null : value.maxTurns;
	if (maxTurns !== null && !isPositiveInteger(maxTurns)) return undefined;
	// 思考等级非法时只忽略该字段，不整体丢弃预设（与 skills 的容错风格一致）。
	let thinkingLevel: ModelThinkingLevel | undefined;
	if (value.thinkingLevel !== undefined) {
		if (THINKING_LEVELS.includes(value.thinkingLevel as ModelThinkingLevel)) {
			thinkingLevel = value.thinkingLevel as ModelThinkingLevel;
		} else {
			console.warn(
				`[stella] 预设 "${id}" 的 thinkingLevel 应为 ${THINKING_LEVELS.join(" / ")} 之一，已忽略该字段`,
			);
		}
	}
	return {
		id,
		name: typeof value.name === "string" && value.name.trim().length > 0 ? value.name.trim() : id,
		...(typeof value.description === "string" ? { description: value.description } : {}),
		...(extensions !== undefined ? { extensions } : {}),
		...(skills !== undefined ? { skills } : {}),
		...(tools !== undefined ? { tools } : {}),
		...(modelTools !== undefined ? { modelTools } : {}),
		...(typeof value.instructions === "string" ? { instructions: value.instructions } : {}),
		...(maxTurns !== null ? { maxTurns } : {}),
		...(thinkingLevel === undefined ? {} : { thinkingLevel }),
		builtin: id === STANDARD_PRESET.id,
	};
}

/**
 * 把配置文件内容解析成生效值。非法条目跳过并给出警告，不让一个坏预设拖垮启动。
 * 导出给测试直接使用（不必经过 fs.watch）。
 */
export function resolveRuntimeConfig(raw: unknown): StellaRuntimeConfig {
	if (!isRecord(raw)) return DEFAULT_RUNTIME_CONFIG;

	const fileSettings = isRecord(raw.settings) ? raw.settings : {};
	const { extensions: _ignored, ...rest } = fileSettings as Record<string, unknown>;
	const settings: HarnessSettings = {
		...DEFAULT_SETTINGS,
		...rest,
		stream: {
			...DEFAULT_SETTINGS.stream,
			...(isRecord(fileSettings.stream) ? fileSettings.stream : {}),
		},
	};

	const defaultMaxTurns = isPositiveInteger(raw.defaultMaxTurns) ? raw.defaultMaxTurns : DEFAULT_MAX_TURNS;
	const favoriteModels = readFavoriteModels(raw.favoriteModels);

	// 内置标准预设先入位；文件里的同名预设整体覆盖它，其余按文件顺序追加。
	const presets = new Map<string, PresetDefinition>([[STANDARD_PRESET.id, STANDARD_PRESET]]);
	if (raw.presets !== undefined) {
		if (!Array.isArray(raw.presets)) {
			console.warn("[stella] 配置 presets 应为数组，已忽略");
		} else {
			for (const item of raw.presets) {
				const preset = readPreset(item);
				if (preset === undefined) {
					console.warn("[stella] 配置里有非法预设，已跳过：", JSON.stringify(item));
					continue;
				}
				presets.set(preset.id, preset);
			}
		}
	}

	const presetList = [...presets.values()];
	const requested = typeof raw.defaultPreset === "string" ? raw.defaultPreset : STANDARD_PRESET.id;
	const defaultPreset = presetList.some((preset) => preset.id === requested) ? requested : STANDARD_PRESET.id;
	if (defaultPreset !== requested) {
		console.warn(`[stella] 默认预设 "${requested}" 不存在，改用 "${defaultPreset}"`);
	}
	return { settings, presets: presetList, defaultPreset, defaultMaxTurns, favoriteModels };
}

/** 配置文件的读取、校验与热更新。 */
export class StellaSettingsStore {
	readonly #path: string;
	#runtime: StellaRuntimeConfig = DEFAULT_RUNTIME_CONFIG;
	#watcher: FSWatcher | undefined;
	#timer: NodeJS.Timeout | undefined;

	constructor(path: string) {
		this.#path = path;
	}

	/** 当前生效值；`Harness.open` 的 settings getter 与预设解析都读它。 */
	get runtime(): StellaRuntimeConfig {
		return this.#runtime;
	}

	get settings(): HarnessSettings {
		return this.#runtime.settings;
	}

	get path(): string {
		return this.#path;
	}

	/** 按 id 找预设；找不到返回 undefined。 */
	preset(id: string): PresetDefinition | undefined {
		return this.#runtime.presets.find((preset) => preset.id === id);
	}

	/**
	 * 把某个预设的技能白名单写回配置文件（管理页用），返回是否成功。
	 *
	 * 内置预设（文件里没有）追加一条同名覆盖定义，其余能力沿用缺省。
	 */
	updatePresetSkills(presetId: string, skills: readonly string[] | null): boolean {
		const existing = this.preset(presetId);
		return this.#write((raw) => {
			const presets: unknown[] = Array.isArray(raw.presets) ? [...raw.presets] : [];
			// 与 resolveRuntimeConfig 的 Map 一致：同 id 多条时最后一条生效，写回也要改最后一条。
			const index = presets.findLastIndex((item) => isRecord(item) && item.id === presetId);
			if (index >= 0) {
				const item = presets[index];
				if (!isRecord(item)) return undefined;
				presets[index] = { ...item, skills };
			} else {
				if (existing === undefined) return undefined;
				// 写出完整生效定义：将来内置预设新增非 null 字段时不会被静默重置。
				presets.push({ ...existing, skills });
			}
			return { ...raw, presets };
		});
	}

	/** 把模型收藏写回配置文件，返回是否成功。 */
	updateFavoriteModels(models: readonly string[]): boolean {
		return this.#write((raw) => ({ ...raw, favoriteModels: [...models] }));
	}

	/**
	 * 读-改-写配置文件：保留其他字段；写同目录临时文件再 rename，避免 fs.watch
	 * 读到半截内容。mutate 返回 undefined 表示放弃写入（例如预设不存在）。
	 */
	#write(mutate: (raw: Record<string, unknown>) => Record<string, unknown> | undefined): boolean {
		let raw: Record<string, unknown> = {};
		let text: string;
		try {
			text = readFileSync(this.#path, "utf8");
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOENT") {
				console.warn(`[stella] 读取配置失败，未写入：${this.#path}`, error);
				return false;
			}
			text = "{}";
		}
		try {
			const parsed: unknown = JSON.parse(text);
			if (isRecord(parsed)) raw = parsed;
		} catch (error) {
			console.error(`[stella] 配置文件解析失败，未写入：${this.#path}`, error);
			return false;
		}

		const next = mutate(raw);
		if (next === undefined) return false;
		const temporary = `${this.#path}.tmp`;
		try {
			writeFileSync(temporary, `${JSON.stringify(next, null, "\t")}\n`, "utf8");
			renameSync(temporary, this.#path);
		} catch (error) {
			console.error(`[stella] 写入配置失败：${this.#path}`, error);
			return false;
		}
		this.reload();
		return true;
	}

	/** 启动时读一次；文件不存在时保持默认值。 */
	load(): void {
		this.reload();
	}

	/** 立即重读一次（测试与 fs.watch 共用）。返回是否成功采纳了新值。 */
	reload(): boolean {
		let text: string;
		try {
			text = readFileSync(this.#path, "utf8");
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			// 文件是可选的：不存在时静默使用内置默认值（示例见仓库根 stella.config.example.json）。
			if (code !== "ENOENT") {
				console.warn(`[stella] 读取配置失败，继续使用当前值：${this.#path}`, error);
			}
			return false;
		}
		try {
			const parsed: unknown = JSON.parse(text);
			this.#runtime = resolveRuntimeConfig(parsed);
			return true;
		} catch (error) {
			console.error(`[stella] 配置文件解析失败，继续使用上一份生效配置：${this.#path}`, error);
			return false;
		}
	}

	/** 监听所在目录（编辑器常以替换文件的方式保存），防抖后重读。 */
	startWatching(): void {
		if (this.#watcher !== undefined) return;
		try {
			this.#watcher = watch(dirname(this.#path), { persistent: false }, (_event, filename) => {
				if (filename !== null && String(filename) !== basename(this.#path)) return;
				this.#scheduleReload();
			});
			this.#watcher.on("error", (error) => {
				console.error(`[stella] 配置文件监听失败：${this.#path}`, error);
			});
		} catch (error) {
			// 目录不存在（例如首次启动、faux 模式）时不监听；文件建好后重启即可生效。
			console.warn(`[stella] 无法监听配置文件目录，热更新不可用：${this.#path}`, error);
		}
	}

	stop(): void {
		if (this.#timer !== undefined) {
			clearTimeout(this.#timer);
			this.#timer = undefined;
		}
		this.#watcher?.close();
		this.#watcher = undefined;
	}

	#scheduleReload(): void {
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			this.reload();
		}, 150);
		this.#timer.unref?.();
	}
}
