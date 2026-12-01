/**
 * Metro 的 monorepo 配置。
 *
 * - `watchFolders` 指到仓库根：`@stella/protocol` 是 workspace 符号链接，
 *   源码（.ts）就在 `packages/protocol/src`，Metro 必须能监听到它。
 * - `nodeModulesPaths` 两级：npm workspaces 会把依赖提升到根 `node_modules`，
 *   `mobile/node_modules` 通常不存在。
 * - 关掉层级查找，避免 Metro 在 `packages/protocol` 下面再翻一遍 node_modules
 *   而装出第二份 react。
 */
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "..");
const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
	path.resolve(projectRoot, "node_modules"),
	path.resolve(workspaceRoot, "node_modules"),
];
config.resolver.disableHierarchicalLookup = true;

// 注意：不要设 config.server.unstable_serverRoot。
// Expo 的 dev client 请求的是 `.expo/.virtual-metro-entry.bundle`，那个虚拟入口内部
// import "./mobile/index"——它是相对「仓库根」写的。把 serverRoot 钉到 mobile 会变成
// mobile/mobile/index 而解析失败。（用 /index.bundle 探测 Metro 健康会得到误判。）

module.exports = config;
