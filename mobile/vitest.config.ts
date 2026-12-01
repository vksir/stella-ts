import { defineConfig } from "vitest/config";

// 只跑纯逻辑测试：协议解析、转写合并、地址归一、时间格式。
// 涉及 react-native / expo 原生模块的代码不进单测，由 E2E 与真机验证。
export default defineConfig({
	test: {
		include: ["test/**/*.test.ts"],
		environment: "node",
	},
});
