/**
 * 消息流：keys 列表 + 每 key 一个 Seat（只订阅自己的 NodeSource）。
 * 流式期间只有 streaming 节点重渲；历史节点 DOM 纹丝不动。
 * Seat 外层 key 带会话 id 前缀：切换会话强制 remount（内容不同源）。
 *
 * 外观采用 dsh 风格的消息语言：助手无头像，用户是浅蓝气泡。
 * 消息底部一条常显操作行（GLOSSARY「状态行」），骨架照 dsh：复制只有图标，
 * token 是「图标 + 用量」，时间在用户消息开头 / 助手消息末尾。
 */

import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { failureCardText, store, type FlowNode, type ToolCard } from "../store/app-store";
import { useApp, useFlowKeys, useNode } from "./hooks";
import { IncrementalMarkdown } from "../markdown/incremental";
import { MarkdownBlocks } from "../markdown/view";
import { copyText } from "../platform";
import {
	BranchIcon,
	CheckCircleIcon,
	ChevronRightIcon,
	CheckIcon,
	CopyIcon,
	InfoIcon,
	MinusCircleIcon,
	PendingIcon,
	SpinnerIcon,
	TokenIcon,
	XCircleIcon,
} from "./icons";
import { SkillCard } from "./skill-block";
import { firstNonEmptyLine } from "./format";

function Seat({ nodeKey }: { nodeKey: string }): ReactNode {
	const node = useNode(nodeKey);
	if (node === null) return null;
	return <NodeView node={node} />;
}

const SeatMemo = memo(Seat);

export function ChatFlow({ columnRef }: { columnRef: React.RefObject<HTMLDivElement> }): ReactNode {
	const keys = useFlowKeys();
	const conversationId = useApp().conversationId ?? 0;
	// 状态行只有一个：流水末尾的 running 节点。流式节点自己不带状态，
	// 所以这里也不需要在流式期间把它藏起来。
	return (
		<div className="column" ref={columnRef}>
			{keys.map((key) => (
				<SeatMemo key={`${conversationId}:${key}`} nodeKey={key} />
			))}
		</div>
	);
}

// —— 轨迹视图（详情栏「查看全部」弹层）：全部工具调用按时间线展开 ——

export function TraceView(): ReactNode {
	const keys = useFlowKeys();
	const docsVersion = useSyncExternalStore(store.subscribeDocs, store.getDocsVersion);
	const cards = useMemo(() => store.getTraceCards(), [keys, docsVersion]);
	if (cards.length === 0) {
		return (
			<div className="column">
				<div className="flow-placeholder">（本会话还没有工具调用）</div>
			</div>
		);
	}
	return (
		<div className="column trace">
			{cards.map((item) => (
				<div className="flow-item" key={item.key}>
					<ToolRow card={item.card} />
				</div>
			))}
		</div>
	);
}

// —— 节点视图 ——

function NodeView({ node }: { node: FlowNode }): ReactNode {
	switch (node.type) {
		case "user":
			return <UserNode text={node.text} reveal={node.reveal} timestamp={node.timestamp} />;
		// 技能卡属于 agent 侧的流水（和思考块 / 工具卡同一条视觉线），不是用户消息的前缀。
		case "skill":
			return (
				<div className="flow-item tool-only" data-part="skill">
					<SkillCard name={node.name} body={node.body} />
				</div>
			);
		case "assistant":
			return (
				<AssistantNode
					entryId={node.entryId}
					text={node.text}
					thinking={node.thinking}
					calls={node.calls}
					reveal={node.reveal}
					timestamp={node.timestamp}
					tokens={node.tokens}
					aborted={node.aborted}
					finale={node.finale}
				/>
			);
		case "assistant-error":
			return (
				<div className="flow-item turn-error">
					<span className="error-dot" />
					<div className="turn-error-copy">
						<span className="turn-error-title">本次回答失败</span>
						<span className="turn-error-message">{node.message}</span>
					</div>
				</div>
			);
		case "streaming":
			return <StreamingNode text={node.text} thinking={node.thinking} />;
		case "tool":
			return (
				<div className="flow-item tool-only">
					<ToolRow card={node.card} />
				</div>
			);
		case "running":
			return <RunningRow />;
		case "stopped":
			return <div className="flow-item stopped-line">{node.text}</div>;
		case "notice":
			return <NoticeRow label={node.label} detail={node.detail} />;
		case "error":
			return <ErrorCard reason={node.reason} detail={node.detail} />;
		case "gap":
			return (
				<div className="load-earlier">
					<button type="button" title="断线期间的消息未到达，点击补齐" onClick={() => void store.fillGap(node.after, node.upTo)}>
						加载缺失的消息
					</button>
				</div>
			);
		case "load-earlier":
			return (
				<div className="load-earlier">
					<button type="button" onClick={() => void store.loadEarlier()}>
						加载更早
					</button>
				</div>
			);
		default:
			return null;
	}
}

/** 消息时间（参考 dsh）：同一天 `HH:mm`；今年更早 `M月D日 HH:mm`；往年带年份。 */
function formatStamp(ts?: number): string {
	if (ts === undefined || ts <= 0) return "";
	const d = new Date(ts);
	const now = new Date();
	const pad2 = (n: number): string => String(n).padStart(2, "0");
	const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
	const sameDay =
		d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
	if (sameDay) return hm;
	const date = `${d.getMonth() + 1}月${d.getDate()}日`;
	return d.getFullYear() === now.getFullYear() ? `${date} ${hm}` : `${d.getFullYear()}年${date} ${hm}`;
}

/** token 用量：1.2K / 11.8K / 1.2M。 */
function formatTokenCount(value: number): string {
	if (value < 1000) return String(Math.round(value));
	if (value < 1_000_000) return `${(value / 1000).toFixed(1)}K`;
	return `${(value / 1_000_000).toFixed(2)}M`;
}

// —— 用户消息：右对齐浅蓝气泡 + 操作行 ——

function UserNode({
	text,
	reveal,
	timestamp,
}: {
	text: string;
	reveal: boolean;
	timestamp?: number;
}): ReactNode {
	return (
		<div className="flow-item msg user" data-reveal={reveal ? undefined : "hover"}>
			<div className="bubble">{text}</div>
			<MessageActions text={text} timestamp={timestamp} clock="start" />
		</div>
	);
}

// —— 思考块：折叠的模型思考内容（流式中自动展开） ——

/**
 * 思考区（details/summary）。类名是 style.css 的契约，不能改名。
 * 已完成的回答默认折叠；流式中展开并显示「思考中」。
 */
export function ThinkingBlock({ thinking, streaming = false }: { thinking: string | undefined; streaming?: boolean }): ReactNode {
	const bodyRef = useRef<HTMLDivElement>(null);
	// 流式思考持续变长：跟到底部，别让新内容落在折叠区外（body 有 max-height 滚动）。
	useEffect(() => {
		if (!streaming) return;
		const body = bodyRef.current;
		if (body !== null) body.scrollTop = body.scrollHeight;
	}, [thinking, streaming]);
	if (thinking === undefined || thinking.length === 0) return null;
	return (
		<details className="thinking" open={streaming ? true : undefined}>
			<summary className="thinking-head">
				<span className="thinking-label">思考</span>
				<span className="thinking-preview">{firstNonEmptyLine(thinking)}</span>
				{streaming && <span className="thinking-status">思考中</span>}
				<span className="thinking-chev">
					<ChevronRightIcon width={12} height={12} />
				</span>
			</summary>
			<div className="thinking-body" ref={bodyRef}>
				{thinking}
			</div>
		</details>
	);
}

// —— 助手消息：思考/markdown/工具 + 悬停操作行 ——

export function AssistantNode({
	entryId,
	text,
	thinking,
	calls,
	reveal,
	timestamp,
	tokens,
	aborted,
	finale,
}: {
	/** 该回答的条目 ID：仅在收尾行上提供分支入口（fork 需以此为锚点）。 */
	entryId?: number;
	text: string;
	thinking?: string;
	calls: ToolCard[];
	reveal: boolean;
	timestamp?: number;
	tokens?: number;
	aborted?: boolean;
	finale?: boolean;
}): ReactNode {
	const parser = useRef<IncrementalMarkdown | null>(null);
	if (parser.current === null) parser.current = new IncrementalMarkdown();
	const blocks = useMemo(() => parser.current?.settle(text) ?? { blocks: [], frozenEnd: 0 }, [text]);

	// 只有工具调用、没有正文的 assistant 条目：直接贴工具卡，不另起一条消息框架。
	// 工具卡自己有状态与折叠；下一条正文回答再出悬停行。
	if (text.length === 0 && calls.length > 0) {
		return (
			<div className="flow-item tool-only" data-part="response">
				<ThinkingBlock thinking={thinking} />
				<div className="tool-stack">
					{calls.map((card, index) => (
						<ToolRow key={`${card.name}:${index}`} card={card} />
					))}
				</div>
			</div>
		);
	}

	return (
		<div
			className="flow-item msg agent"
			data-part="response"
			data-reveal={reveal ? undefined : "hover"}
			data-finale={finale ? "true" : undefined}
		>
			<div className="msg-main">
				<div className="msg-body">
					<ThinkingBlock thinking={thinking} />
					{text.length > 0 && <MarkdownBlocks blocks={blocks.blocks} />}
					{calls.length > 0 && (
						<div className="tool-stack">
							{calls.map((card, index) => (
								<ToolRow key={`${card.name}:${index}`} card={card} />
							))}
						</div>
					)}
					{text.length === 0 && calls.length === 0 && <span className="flow-placeholder">（无文本内容）</span>}
				</div>
				{/* 操作行只在轮次末尾出现：复制、token 与时间描述的是「这一轮」，不是每条正文。
				   分支同样只在轮次末尾提供：服务端会把 fork 点归一到整轮末尾。 */}
				{(finale === true || aborted === true) && (
					<MessageActions
						text={text}
						timestamp={timestamp}
						tokens={tokens}
						aborted={aborted}
						clock="end"
						onFork={finale === true && entryId !== undefined ? () => store.forkAt(entryId) : undefined}
					/>
				)}
			</div>
		</div>
	);
}

// —— 流式节点：增量 append（冻结块缓存 + rAF 上游已合帧） ——

export function StreamingNode({ text, thinking }: { text: string; thinking?: string }): ReactNode {
	const parser = useRef<IncrementalMarkdown | null>(null);
	if (parser.current === null) parser.current = new IncrementalMarkdown();
	const blocks = useMemo(() => parser.current?.append(text) ?? { blocks: [], frozenEnd: 0 }, [text]);
	// 状态行不在这里：它固定跟在整条流水的末尾（FlowNode 的 running），
	// 否则思考框一展开，状态就跑到了思考框上方。
	return (
		<div className="flow-item msg agent" data-part="response">
			<div className="msg-main">
				<div className="msg-body">
					<ThinkingBlock thinking={thinking} streaming />
					{text.length > 0 && <MarkdownBlocks blocks={blocks.blocks} streaming />}
				</div>
			</div>
		</div>
	);
}

// —— 操作行（对齐 dsh：复制只有一个图标；token 是图标 + 用量，不是代码 chip）——
// 用户消息把时间放前面，助手消息放末尾；中断标记跟在 token 位置。

function MessageActions({
	text,
	timestamp,
	tokens,
	aborted,
	clock,
	onFork,
}: {
	text: string;
	timestamp?: number;
	tokens?: number;
	aborted?: boolean;
	clock: "start" | "end";
	/** 分支（fork）动作：只在轮次末尾的收尾行传入。 */
	onFork?: () => Promise<boolean> | void;
}): ReactNode | null {
	const [copied, setCopied] = useState(false);
	const [forking, setForking] = useState(false);
	const stamp = formatStamp(timestamp);
	if (text.length === 0 && stamp.length === 0 && tokens === undefined && onFork === undefined) return null;
	const time = stamp.length > 0 ? <span className="msg-stamp">{stamp}</span> : null;
	const copy =
		text.length > 0 ? (
			<button
				type="button"
				className="action"
				title={copied ? "已复制" : "复制"}
				aria-label={copied ? "已复制" : "复制消息"}
				onClick={() => {
					void copyText(text)
						.then(() => {
							setCopied(true);
							return new Promise((resolve) => setTimeout(resolve, 1500));
						})
						.then(() => setCopied(false))
						.catch(() => store.showToast("复制失败：浏览器未授权剪贴板访问。"));
				}}
			>
				{copied ? <CheckIcon /> : <CopyIcon />}
			</button>
		) : null;
	const usage =
		tokens !== undefined && tokens > 0 ? (
			<span className="msg-tokens" title={`本条回答消耗 ${tokens.toLocaleString("en-US")} token`}>
				<TokenIcon width={15} height={15} />
				<span>{`消耗 ${formatTokenCount(tokens)}`}</span>
			</span>
		) : null;
	const stopped = aborted === true ? <span className="msg-stopped">已中断</span> : null;
	const fork =
		onFork === undefined ? null : (
			<button
				type="button"
				className="action"
				title="从这一轮分支出新会话"
				aria-label="从这一轮分支出新会话"
				disabled={forking}
				onClick={() => {
					setForking(true);
					void Promise.resolve(onFork()).finally(() => setForking(false));
				}}
			>
				<BranchIcon />
			</button>
		);
	return (
		<div className="msg-actions" data-clock={clock}>
			{clock === "start" ? time : null}
			{copy}
			{fork}
			{stopped}
			{usage}
			{clock === "end" ? time : null}
		</div>
	);
}

// —— 运行状态行：带实时耗时 ——

function useElapsedSeconds(): number | undefined {
	const startedAt = store.getRunStartedAt();
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (startedAt === undefined) return;
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [startedAt]);
	return startedAt === undefined ? undefined : Math.max(1, Math.round((now - startedAt) / 1000));
}

export function RunningRow(): ReactNode {
	const elapsed = useElapsedSeconds();
	// 整轮一个文案：这个计时是整轮的，写"正在思考 / 正在运行 bash"会读成"这一件事
	// 已经干了 N 秒"。「少女发呆中」只表达"还在跑"，不指向具体某一步。
	const label = "少女发呆中";
	return (
		<div className="running">
			<span className="running-content">
				<span className="running-text">
					{label}
					{elapsed === undefined ? "…" : `，用时 ${elapsed} 秒…`}
				</span>
				<span className="running-bar" aria-hidden="true" />
			</span>
		</div>
	);
}

// —— 非对话条目的通知行（压缩 / 重置 / 自定义类型）——

function NoticeRow({ label, detail }: { label: string; detail?: string }): ReactNode {
	if (detail === undefined) {
		return (
			<div className="flow-item turn-notice">
				<InfoIcon width={14} height={14} />
				<span>{label}</span>
			</div>
		);
	}
	return (
		<details className="flow-item turn-notice">
			<summary>
				<InfoIcon width={14} height={14} />
				<span>{label}</span>
				<span className="turn-notice-hint">查看摘要</span>
			</summary>
			<div className="turn-notice-body">{detail}</div>
		</details>
	);
}

// —— 错误卡片 ——

function ErrorCard({ reason, detail }: { reason: string; detail: string | undefined }): ReactNode {
	const [retrying, setRetrying] = useState(false);
	return (
		<div className="flow-item turn-error">
			<span className="error-dot" />
			<div className="turn-error-copy">
				<span className="turn-error-title">{failureCardText(reason, undefined)}</span>
				{detail !== undefined && detail.trim().length > 0 && <span className="turn-error-message">{detail}</span>}
			</div>
			<button
				type="button"
				className="error-retry"
				disabled={retrying}
				title="让模型接着回答停住的上下文，不重复用户消息"
				onClick={() => {
					setRetrying(true);
					void store.retryContinue().finally(() => setRetrying(false));
				}}
			>
				续跑
			</button>
		</div>
	);
}

// —— 工具卡（现代行卡：圆形状态图标 + 名字 + 摘要 + 展开详情） ——

export function ToolRow({ card }: { card: ToolCard }): ReactNode {
	// 模型自己 read 了技能文件：和 `/skill:` 加载一样显示成技能卡。
	if (card.skill !== undefined) return <SkillCard name={card.skill} body={card.output ?? ""} />;
	const statusText =
		card.status === "running"
			? "运行中"
			: card.status === "pending"
				? "排队中"
				: card.status === "done" && card.isError
					? "失败"
					: card.status === "lost"
						? "未完成"
						: "";
	return (
		<details className="tool">
			<summary className="tool-head">
				<span className="tool-ico">
					<ToolStatusIcon card={card} />
				</span>
				<span className="tool-label">{card.name}</span>
				<span
					className="tool-detail"
					title={card.summary}
					data-streaming={card.status === "running" || card.status === "pending" ? "" : undefined}
				>
					{card.summary}
				</span>
				{statusText.length > 0 && <span className={`tool-status${card.isError ? " is-error" : ""}`}>{statusText}</span>}
				<span className="tool-disclosure">
					<ChevronRightIcon width={12} height={12} />
				</span>
			</summary>
			<div className="tool-body">
				<div className="tool-section">参数</div>
				<pre>{card.argsText || "（无）"}</pre>
				{card.output !== undefined && card.output.length > 0 ? (
					<>
						<div className="tool-section">{card.isError ? "错误输出" : "输出"}</div>
						<pre className={card.isError ? "is-error" : undefined}>{card.output}</pre>
					</>
				) : card.status === "running" || card.status === "pending" ? (
					<>
						<div className="tool-section">输出</div>
						<pre>（等待输出…）</pre>
					</>
				) : null}
			</div>
		</details>
	);
}

function ToolStatusIcon({ card }: { card: ToolCard }): ReactNode {
	switch (card.status) {
		case "running":
			return (
				<span className="tool-icon-running">
					<SpinnerIcon />
				</span>
			);
		case "pending":
			return (
				<span className="tool-icon-pending">
					<PendingIcon />
				</span>
			);
		case "done":
			return card.isError ? (
				<span className="tool-icon-error">
					<XCircleIcon />
				</span>
			) : (
				<span className="tool-icon-done">
					<CheckCircleIcon />
				</span>
			);
		default:
			return (
				<span className="tool-icon-pending">
					<MinusCircleIcon />
				</span>
			);
	}
}
