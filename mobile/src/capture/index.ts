/**
 * 采集层契约（本期只留形状，不实现）。
 *
 * 将来的能力：从通知、无障碍服务、短信里识别支付信息，转成账目草稿。
 * 现在只定义边界，好让账本页、「待确认」入口与权限引导有个稳定的挂载点，
 * 也让 Android 专属能力与 iOS 的「不支持」在类型上就分得开。
 *
 * 两条硬约束（见 docs/adr/0021）：
 * 1. 规则（包名 + 文本正则 + 金额提取）由服务端下发，App 不硬编码——
 *    支付 App 一更新，UI 树就变，不能靠发版适配；
 * 2. 采集结果先进「待确认」，不计入统计。误判是常态，人工确认是产品的一部分。
 */
import { Platform } from "react-native";

export type CaptureSource = "notification" | "accessibility" | "sms";

export interface CaptureCapabilities {
	/** 这台设备是否具备采集能力（iOS 恒为 false）。 */
	readonly supported: boolean;
	/** 平台理论上可用的来源；Android 才有。 */
	readonly sources: readonly CaptureSource[];
	/** 用户是否已经授权并开启采集（本期恒为 false）。 */
	readonly enabled: boolean;
}

/** 一条待确认的账目草稿：服务端 `ledger_*` 落地后按这张表上行。 */
export interface PendingBill {
	readonly id: string;
	/** 金额一律整数「分」，不用浮点。 */
	readonly amountCents: number;
	readonly currency: string;
	/** 交易发生时间（UTC 毫秒）；本地日期由服务端派生。 */
	readonly occurredAt: number;
	readonly source: CaptureSource;
	readonly merchant?: string;
	/** 原始文本，仅用于追溯与重新解析；上报前应脱敏。 */
	readonly rawText?: string;
}

export interface CaptureProvider {
	capabilities(): Promise<CaptureCapabilities>;
	/** 跳到系统设置里对应的授权页（无障碍 / 通知使用权）。 */
	openSettings(source: CaptureSource): Promise<boolean>;
	/** 取走本地尚未上报的草稿（本期的空实现返回空数组）。 */
	drain(): Promise<readonly PendingBill[]>;
}

const androidCapabilities: CaptureCapabilities = {
	supported: true,
	sources: ["notification", "accessibility", "sms"],
	enabled: false,
};

const unsupportedCapabilities: CaptureCapabilities = {
	supported: false,
	sources: [],
	enabled: false,
};

/**
 * 空实现：不做任何采集，也不申请任何权限。
 * 接入时替换成 `modules/capture` 暴露的原生实现，调用方（账本页）不用改。
 */
export const capture: CaptureProvider = {
	async capabilities(): Promise<CaptureCapabilities> {
		return Platform.OS === "android" ? androidCapabilities : unsupportedCapabilities;
	},
	async openSettings(): Promise<boolean> {
		return false;
	},
	async drain(): Promise<readonly PendingBill[]> {
		return [];
	},
};
