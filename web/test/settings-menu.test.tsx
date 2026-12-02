/**
 * 设置菜单的展示契约（`SettingsPanel`，renderToStaticMarkup，不需要 jsdom）：
 *
 * - 主题三选一，当前项带 aria-checked 与 is-current；
 * - 安卓下载项显示版本大小，服务端没放 APK 时禁用并写「暂未提供」；
 * - 「关于」显示服务端版本与安卓版本；
 * - 退出登录只在启用登录时出现。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AppInfo } from "../src/api";
import { SettingsPanel, type SettingsPanelProps } from "../src/ui/SettingsMenu";

const INFO: AppInfo = {
	version: "0.2.0",
	android: {
		versionName: "0.2.0",
		versionCode: 2,
		sizeBytes: 6.5 * 1024 * 1024,
		sha256: "abc",
		builtAt: "2026-01-01T00:00:00.000Z",
		downloadPath: "/api/app/android",
	},
};

function render(overrides: Partial<SettingsPanelProps> = {}): string {
	return renderToStaticMarkup(
		createElement(SettingsPanel, {
			themePref: "dark",
			info: INFO,
			infoError: null,
			downloading: false,
			progress: 0,
			notice: null,
			authRequired: true,
			onSelectTheme: () => undefined,
			onDownload: () => undefined,
			onLogout: () => undefined,
			...overrides,
		}),
	);
}

describe("SettingsPanel", () => {
	it("主题三项，当前项被选中", () => {
		const html = render();
		expect(html).toContain('id="settings-menu"');
		expect(html).toContain('role="menu"');
		expect(html.match(/role="menuitemradio"/g)).toHaveLength(3);
		expect(html).toContain("浅色");
		expect(html).toContain("深色");
		expect(html).toContain("跟随系统");
		expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
		// dark 是当前项：它所在按钮带 is-current。
		expect(html).toMatch(/aria-checked="true"[^>]*class="settings-option is-current"|class="settings-option is-current"[^>]*aria-checked="true"/);
	});

	it("下载项显示安卓版本大小；关于显示两个版本", () => {
		const html = render();
		expect(html).toContain('id="android-download"');
		expect(html).toContain("下载安卓版");
		expect(html).toContain("6.5 MB");
		expect(html).toContain("关于");
		expect(html).toContain('<span class="settings-about-value">0.2.0</span>');
		expect(html).toContain("安卓版");
	});

	it("服务端没有 APK 时下载项禁用并提示暂未提供", () => {
		const html = render({ info: { version: "0.2.0", android: null }, infoError: "404" });
		expect(html).toContain("暂未提供");
		expect(html).toMatch(/id="android-download"[^>]*disabled=""/);
	});

	it("下载中显示进度并禁用按钮", () => {
		const html = render({ downloading: true, progress: 42 });
		expect(html).toContain("正在下载 42%");
		expect(html).toMatch(/id="android-download"[^>]*disabled=""/);
	});

	it("退出登录只在启用登录时出现", () => {
		expect(render()).toContain('id="logout"');
		expect(render({ authRequired: false })).not.toContain('id="logout"');
	});
});
