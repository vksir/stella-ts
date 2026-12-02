/**
 * 模型收藏的旧版本地存储：升级到服务端收藏后只读一次用于迁移。
 *
 * 旧版把收藏存在浏览器的 `localStorage`（`stella.model-favorites`）；迁移成功后删掉这个键。
 * 新代码不再写入它，所有读取都以 `GET /api/models` 的 `favorites` 为准。
 */

/** 旧版收藏键。迁移时读取，成功后删除；不再写入。 */
export const LEGACY_FAVORITES_KEY = "stella.model-favorites";

/** 只认 `provider/modelId` 形状；与服务端 `readFavoriteModels` 的规则一致。 */
function isModelKey(value: string): boolean {
	const slash = value.indexOf("/");
	return slash > 0 && slash < value.length - 1;
}

/**
 * 解析旧版收藏：去空白、去重、丢弃不合形状的条目。
 * 读不到、JSON 坏了或不是数组时返回空数组（升级不应该因为旧脏值报错）。
 */
export function readLegacyFavorites(read: () => string | null): string[] {
	let raw: string | null;
	try {
		raw = read();
	} catch {
		return [];
	}
	if (raw === null) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const keys: string[] = [];
	const seen = new Set<string>();
	for (const item of parsed) {
		if (typeof item !== "string") continue;
		const key = item.trim();
		if (!isModelKey(key) || seen.has(key)) continue;
		seen.add(key);
		keys.push(key);
	}
	return keys;
}

/** 收藏列表是否相同（顺序也算）。 */
export function sameFavorites(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((key, index) => key === b[index]);
}
