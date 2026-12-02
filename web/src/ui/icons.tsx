/** 共享图标（现代工作台：16/14px 槽位、1.5–1.8 线宽、round cap）。 */
import type { ReactNode, SVGProps } from "react";

function Svg({ width = 16, height = 16, children, ...rest }: SVGProps<SVGSVGElement> & { children: ReactNode }): ReactNode {
	return (
		<svg
			viewBox="0 0 24 24"
			width={width}
			height={height}
			fill="none"
			stroke="currentColor"
			strokeWidth="1.6"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			{...rest}
		>
			{children}
		</svg>
	);
}

export const StarIcon = ({ width = 18, height = 18 }: { width?: number; height?: number }): ReactNode => (
	<svg viewBox="0 0 24 24" width={width} height={height} fill="currentColor" aria-hidden="true">
		<path d="M12 2.6l2.5 6.6 6.9 2.8-6.9 2.8L12 21.4l-2.5-6.6-6.9-2.8 6.9-2.8z" />
	</svg>
);

/** 会话详情栏开关（右侧分栏的面板）。 */
export const PanelIcon = (): ReactNode => (
	<Svg strokeWidth="1.5">
		<rect x="3" y="4" width="18" height="16" rx="3" />
		<path d="M15 4v16" />
	</Svg>
);

export const CloseIcon = ({ width = 16, height = 16 }: { width?: number; height?: number }): ReactNode => (
	<svg viewBox="0 0 20 20" width={width} height={height} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
		<path d="M5 5l10 10M15 5L5 15" />
	</svg>
);

export const PanelCollapseIcon = (): ReactNode => (
	<Svg strokeWidth="1.5">
		<rect x="3" y="4" width="18" height="16" rx="3" />
		<path d="M9.5 4v16M15.5 10l-2 2 2 2" />
	</Svg>
);

export const PanelExpandIcon = (): ReactNode => (
	<Svg strokeWidth="1.5">
		<rect x="3" y="4" width="18" height="16" rx="3" />
		<path d="M9.5 4v16M14.5 10l2 2-2 2" />
	</Svg>
);

export const PlusIcon = (): ReactNode => (
	<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
		<path d="M8 3v10M3 8h10" />
	</svg>
);

export const SkillIcon = ({ width = 16, height = 16 }: { width?: number; height?: number } = {}): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.6">
		<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5z" />
		<path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20" />
		<path d="M9 7.5h7M9 11h5" />
	</Svg>
);

export const MenuIcon = (): ReactNode => (
	<Svg width={18} height={18} strokeWidth="1.8">
		<path d="M4 6h16M4 12h16M4 18h16" />
	</Svg>
);

export const SunIcon = (): ReactNode => (
	<Svg strokeWidth="1.8">
		<circle cx="12" cy="12" r="4" />
		<path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
	</Svg>
);

export const MoonIcon = (): ReactNode => (
	<Svg strokeWidth="1.8">
		<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
	</Svg>
);

/** 退出登录：门向右开，箭头向外。 */
export const LogoutIcon = (): ReactNode => (
	<Svg>
		<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
		<path d="M10 8l-4 4 4 4M6 12h9" />
	</Svg>
);

export const SystemIcon = (): ReactNode => (
	<Svg strokeWidth="1.8">
		<rect x="2" y="4" width="20" height="13" rx="2" />
		<path d="M8 21h8m-4-4v4" />
	</Svg>
);

/** 设置：齿轮。左下角唯一的常驻入口（主题 / 退出 / 下载 / 关于都收进菜单）。 */
export const SettingsIcon = (): ReactNode => (
	<Svg strokeWidth="1.6">
		<circle cx="12" cy="12" r="3" />
		<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
	</Svg>
);

/** 下载安卓版：向下的箭头 + 托盘。 */
export const DownloadIcon = ({ width = 15, height = 15 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.7">
		<path d="M12 3v11M7.5 10.5 12 15l4.5-4.5" />
		<path d="M4 17v2.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V17" />
	</Svg>
);

export const FolderIcon = (): ReactNode => (
	<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<path d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3l1.5 1.5H13A1.5 1.5 0 0 1 14.5 6v5A1.5 1.5 0 0 1 13 12.5H3A1.5 1.5 0 0 1 1.5 11z" />
	</svg>
);

/** 新建工作区：带加号的文件夹。 */
export const FolderPlusIcon = (): ReactNode => (
	<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<path d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3l1.5 1.5H13A1.5 1.5 0 0 1 14.5 6v5A1.5 1.5 0 0 1 13 12.5H3A1.5 1.5 0 0 1 1.5 11z" />
		<path d="M8 7.5v3.5M6.25 9.25h3.5" />
	</svg>
);

/** 归档会话：带盖的收纳盒。 */
export const ArchiveIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.6">
		<rect x="3.5" y="4" width="17" height="4.5" rx="1.2" />
		<path d="M5 8.5V19a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8.5" />
		<path d="M10 13h4" />
	</Svg>
);

/** 取消归档：同一个盒子，向上取回。 */
export const UnarchiveIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.6">
		<rect x="3.5" y="4" width="17" height="4.5" rx="1.2" />
		<path d="M5 8.5V19a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8.5" />
		<path d="M12 17.5V13M10 15l2-2 2 2" />
	</Svg>
);

/** 筛选会话：滑杆。 */
export const FilterIcon = ({ width = 15, height = 15 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.6">
		<path d="M4 7h4M12 7h8M4 12h8M16 12h4M4 17h2M10 17h10" />
		<circle cx="10" cy="7" r="2" />
		<circle cx="14" cy="12" r="2" />
		<circle cx="8" cy="17" r="2" />
	</Svg>
);

export const ChevronDownIcon = ({ width = 12, height = 12 }: { width?: number; height?: number }): ReactNode => (
	<svg viewBox="0 0 12 12" width={width} height={height} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<path d="M3 4.5L6 7.5L9 4.5" />
	</svg>
);

export const SendIcon = (): ReactNode => (
	<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<path d="M10 16V4M4.5 9.5 10 4l5.5 5.5" />
	</svg>
);

export const StopIcon = (): ReactNode => (
	<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
		<rect x="3" y="3" width="10" height="10" rx="2.5" fill="currentColor" />
	</svg>
);

export const TrashIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height}>
		<path d="M4 7h16M10 7V5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2M6.5 7l1 13h9l1-13" />
	</Svg>
);

/* 复制 / 勾选 / 令牌走 dsh 的 16 网格与 1px 线宽：缩放比 1:1 时线正好落在像素上，
   不会像 24 网格（缩放后 1.07px）那样发虚。 */
export const CopyIcon = ({ width = 16, height = 16 }: { width?: number; height?: number }): ReactNode => (
	<svg viewBox="0 0 16 16" width={width} height={height} fill="none" strokeWidth="1" aria-hidden="true">
		<rect x="1.52" y="4.07" width="10.39" height="10.39" rx="2" stroke="currentColor" />
		<path
			d="M11.979 1.533a2.5 2.5 0 0 1 2.5 2.5v5.395a2.5 2.5 0 0 1-1.303 2.195v-1.293a1.5 1.5 0 0 0 .303-.9V4.032a1.5 1.5 0 0 0-1.5-1.5H6.584a1.5 1.5 0 0 0-.824.246H4.424a2.5 2.5 0 0 1 2.16-1.246z"
			fill="currentColor"
		/>
	</svg>
);

export const CheckIcon = ({ width = 16, height = 16 }: { width?: number; height?: number }): ReactNode => (
	<svg viewBox="0 0 16 16" width={width} height={height} fill="none" strokeWidth="1" strokeLinecap="round" aria-hidden="true">
		<path
			d="M2.25 8.5l3.247 3.247a1 1 0 0 0 1.457-.045L13.75 4"
			stroke="currentColor"
		/>
	</svg>
);

export const StarOutlineIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height}>
		<path d="M12 3.6l2.5 5.1 5.6 0.8-4 4 0.9 5.6-5-2.6-5 2.6 0.9-5.6-4-4 5.6-0.8z" />
	</Svg>
);

/** 分支（fork）：把当前轮次末尾复制成一段新会话。图形照 git branch：两条结点线。 */
export const BranchIcon = ({ width = 16, height = 16 }: { width?: number; height?: number }): ReactNode => (
	<svg viewBox="0 0 16 16" width={width} height={height} fill="none" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<circle cx="4" cy="12" r="2" stroke="currentColor" />
		<circle cx="12" cy="4" r="2" stroke="currentColor" />
		<path d="M4 10V7a3 3 0 0 1 3-3h3" stroke="currentColor" />
		<path d="M12 6a6 6 0 0 1-6 6" stroke="currentColor" />
	</svg>
);

export const StarFilledIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<svg viewBox="0 0 24 24" width={width} height={height} fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
		<path d="M12 3.6l2.5 5.1 5.6 0.8-4 4 0.9 5.6-5-2.6-5 2.6 0.9-5.6-4-4 5.6-0.8z" />
	</svg>
);

export const SpinnerIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<svg viewBox="0 0 24 24" width={width} height={height} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
		<path d="M12 3a9 9 0 1 0 9 9" />
	</svg>
);

export const CheckCircleIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.8">
		<circle cx="12" cy="12" r="9" />
		<path d="M8.5 12.5l2.5 2.5 4.5-5" />
	</Svg>
);

export const XCircleIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.8">
		<circle cx="12" cy="12" r="9" />
		<path d="M9 9l6 6M15 9l-6 6" />
	</Svg>
);

export const PendingIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.8">
		<circle cx="12" cy="12" r="9" />
		<path d="M12 7v5l3 2" />
	</Svg>
);

export const MinusCircleIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.8">
		<circle cx="12" cy="12" r="9" />
		<path d="M8.5 12h7" />
	</Svg>
);

export const ChevronRightIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<svg viewBox="0 0 24 24" width={width} height={height} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<path d="M9 6l6 6-6 6" />
	</svg>
);

/** 上一级目录：向上的箭头。 */
export const ArrowUpIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.8">
		<path d="M12 19V5M6 11l6-6 6 6" />
	</Svg>
);

/** 编辑路径：铅笔。 */
export const EditIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.6">
		<path d="M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10z" />
		<path d="M13.5 7.5l3 3" />
	</Svg>
);

export const SearchIcon = ({ width = 15, height = 15 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height}>
		<circle cx="10.5" cy="10.5" r="6.5" />
		<path d="M15.5 15.5L21 21" />
	</Svg>
);

export const InfoIcon = ({ width = 14, height = 14 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.7">
		<circle cx="12" cy="12" r="9" />
		<path d="M12 11v5.5M12 7.6v.8" />
	</Svg>
);

/** 预设 / 模式：盾形，用在模式徽标与工作区范围提示上。 */
export const ShieldIcon = ({ width = 13, height = 13 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.5">
		<path d="M12 3.2 19 6v5.1c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6z" />
	</Svg>
);

/** 轮次 / 步数：一段活动脉冲。 */
export const ActivityIcon = ({ width = 13, height = 13 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.6">
		<path d="M3 12h3l2.2-5 3.3 10L14 9l2 3h5" />
	</Svg>
);

/** 实时速率：速度表（弧 + 指针）。 */
export const SpeedIcon = ({ width = 13, height = 13 }: { width?: number; height?: number }): ReactNode => (
	<Svg width={width} height={height} strokeWidth="1.6">
		<path d="M3.34 19a10 10 0 1 1 17.32 0" />
		<path d="M12 14l4-4" />
	</Svg>
);

/**
 * 会话状态「运行中」：细环上一段亮弧，整体匀速转动（与 dsh 的 ongoing spinner 同款）。
 * 颜色由外层 `.si-status` 的 currentColor 决定；动画在 shell.css，尊重 reduced-motion。
 */
export const SessionWorkingIcon = (): ReactNode => (
	<svg viewBox="0 0 24 24" width={12} height={12} fill="none" className="si-spinner" aria-hidden="true">
		<g className="si-spinner-rotate">
			<circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="2.2" opacity="0.22" />
			<circle
				className="si-spinner-arc"
				cx="12"
				cy="12"
				r="9.5"
				stroke="currentColor"
				strokeWidth="2.6"
				strokeLinecap="round"
				strokeDasharray="22 150"
			/>
		</g>
	</svg>
);

/** token 用量：dsh 的数据库图标（16 网格 1px），表示「消耗的数据量」。 */
export const TokenIcon = ({ width = 16, height = 16 }: { width?: number; height?: number }): ReactNode => (
	<svg viewBox="0 0 16 16" width={width} height={height} fill="none" strokeWidth="1" strokeLinecap="round" aria-hidden="true">
		<ellipse cx="8" cy="3.828" rx="6" ry="2.718" stroke="currentColor" />
		<path d="M2 3.804v7.981" stroke="currentColor" />
		<path d="M14 3.804v7.981" stroke="currentColor" />
		<path d="M2 7.814c0 1.5 2.686 2.984 6 2.984s6-1.209 6-2.984" stroke="currentColor" />
		<path d="M2 11.785c0 1.5 2.686 3.104 6 3.104s6-1.209 6-3.104" stroke="currentColor" />
	</svg>
);

