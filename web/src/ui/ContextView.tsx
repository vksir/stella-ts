/**
 * 上下文视图（中栏 Tab「上下文」）：模型每次请求先读到的前缀——系统提示词与工具声明。
 *
 * 数据来自 `GET /api/conversations/:id/prompt`：服务端回放会话的 `pi.system` 条目得到
 * 系统提示词（与发给 provider 的文本一致），工具取会话 agent 的 `tools`。
 * 两者在会话创建后基本固定（保住模型侧的前缀缓存，见 ADR-0005），所以只在打开视图时取一次，
 * 不做轮询；切换会话或重新打开 Tab 会重新取。
 */

import { useEffect, useState, type ReactNode } from "react";
import { fetchConversationPrompt, type ConversationPrompt, type PromptTool } from "../api";
import { copyText } from "../platform";
import { store } from "../store/app-store";
import { useApp } from "./hooks";
import { CheckIcon, ChevronRightIcon, CopyIcon } from "./icons";
import { firstNonEmptyLine } from "./format";

type LoadState =
	| { readonly status: "loading" }
	| { readonly status: "error"; readonly message: string }
	| { readonly status: "ready"; readonly prompt: ConversationPrompt };

export function ContextView(): ReactNode {
	const app = useApp();
	const { state, reload } = useContextPrompt(app.conversationId);

	if (state.status === "loading") {
		return (
			<div className="column ctx-column">
				<div className="flow-placeholder">读取上下文…</div>
			</div>
		);
	}
	if (state.status === "error") {
		return (
			<div className="column ctx-column">
				<div className="ctx-error">
					<span>读取上下文失败：{state.message}</span>
					<button type="button" className="ctx-action" onClick={reload}>
						重试
					</button>
				</div>
			</div>
		);
	}
	return <ContextContent prompt={state.prompt} />;
}

/** 打开视图取一次前缀；重试按钮把 attempt 加一触发同一 effect。 */
function useContextPrompt(conversationId: number | undefined): { state: LoadState; reload: () => void } {
	const [state, setState] = useState<LoadState>({ status: "loading" });
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		if (conversationId === undefined) return;
		let live = true;
		setState({ status: "loading" });
		void fetchConversationPrompt(conversationId)
			.then((prompt) => {
				if (live) setState({ status: "ready", prompt });
			})
			.catch((error: unknown) => {
				if (live) setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
			});
		return () => {
			live = false;
		};
	}, [conversationId, attempt]);

	return { state, reload: () => setAttempt((value) => value + 1) };
}

/** 纯展示部分：系统提示词（原样文本，可复制）+ 工具声明（按需展开参数）。 */
export function ContextContent({ prompt }: { prompt: ConversationPrompt }): ReactNode {
	return (
		<div className="column ctx-column">
			<SystemPromptCard text={prompt.systemPrompt} />
			<ToolsCard tools={prompt.tools} />
		</div>
	);
}

function SystemPromptCard({ text }: { text: string }): ReactNode {
	const [copied, setCopied] = useState(false);
	return (
		<section className="ctx-card">
			<div className="ctx-card-head">
				<h2 className="ctx-card-title">系统提示词</h2>
				<div className="ctx-card-tools">
					{text.length > 0 && <span className="tag">{text.length} 字符</span>}
					{text.length > 0 && (
						<button
							type="button"
							className="ctx-action"
							title={copied ? "已复制" : "复制系统提示词"}
							aria-label="复制系统提示词"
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
							<span>{copied ? "已复制" : "复制"}</span>
						</button>
					)}
				</div>
			</div>
			{text.length === 0 ? (
				<div className="empty-note">首轮请求后显示：系统提示词在第一次运行开始时写入会话。</div>
			) : (
				<pre className="ctx-prompt">{text}</pre>
			)}
		</section>
	);
}

function ToolsCard({ tools }: { tools: readonly PromptTool[] }): ReactNode {
	return (
		<section className="ctx-card">
			<div className="ctx-card-head">
				<h2 className="ctx-card-title">工具</h2>
				<div className="ctx-card-tools">
					<span className="tag">{tools.length} 个工具</span>
				</div>
			</div>
			{tools.length === 0 ? (
				<div className="empty-note">这个会话没有把工具提供给模型。</div>
			) : (
				<div className="ctx-tools">
					{tools.map((tool) => (
						<ToolRow key={tool.name} tool={tool} />
					))}
				</div>
			)}
		</section>
	);
}

function ToolRow({ tool }: { tool: PromptTool }): ReactNode {
	const preview = firstNonEmptyLine(tool.description);
	return (
		<details className="ctx-tool">
			<summary className="ctx-tool-head">
				<span className="ctx-tool-chev">
					<ChevronRightIcon width={12} height={12} />
				</span>
				<span className="ctx-tool-name">{tool.name}</span>
				<span className="ctx-tool-preview" title={preview}>
					{preview.length === 0 ? "（无说明）" : preview}
				</span>
			</summary>
			<div className="ctx-tool-body">
				<p className="ctx-tool-desc">{tool.description.length === 0 ? "（没有工具说明）" : tool.description}</p>
				<div className="ctx-tool-label">参数</div>
				<pre className="ctx-tool-params">{formatParameters(tool.parameters)}</pre>
			</div>
		</details>
	);
}

/** 参数 Schema 的展示文本：非 JSON 或缺失时给占位，不让渲染循环把页面打崩。 */
export function formatParameters(parameters: unknown): string {
	if (parameters === undefined || parameters === null) return "（无参数）";
	try {
		return JSON.stringify(parameters, null, 2) ?? "（无参数）";
	} catch {
		return "（参数不是合法的 JSON Schema）";
	}
}
