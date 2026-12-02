/**
 * MCP 服务面板：看连接状态、登录 / 登出、启用 / 停用。
 *
 * 配置本身不在这里编辑（`data/mcp.json` 由用户或模型直接改，改完自动热加载），
 * 面板只回答"哪台连上了、哪台挂了、哪台要登录"，并把面板里的动作写回同一个文件。
 * 打开期间每 2 秒刷一次状态：连接是后台异步建立的。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
	fetchMcpStatus,
	logoutMcpServer,
	setMcpEnabled,
	startMcpLogin,
	type McpServerStatusView,
	type McpStatusResponse,
} from "../api";

const REFRESH_MS = 2000;

interface McpPanelProps {
	onClose: () => void;
}

function stateLabel(server: McpServerStatusView): string {
	switch (server.state) {
		case "connected":
			return `已连接 · ${server.tools} 个工具${server.resources ? " · 有资源" : ""}`;
		case "starting":
		case "connecting":
			return "连接中…";
		case "needs-auth":
			return "需要登录";
		case "failed":
			return `连接失败：${server.error ?? "未知原因"}`;
		case "disabled":
			return "已停用";
		case "disconnected":
			return "已断开";
	}
}

export function McpPanel({ onClose }: McpPanelProps): ReactNode {
	const [status, setStatus] = useState<McpStatusResponse | null>(null);
	const [error, setError] = useState<string | undefined>(undefined);
	const [busy, setBusy] = useState<string | undefined>(undefined);
	const [notice, setNotice] = useState<string | undefined>(undefined);
	const cancelRef = useRef<HTMLButtonElement>(null);
	const restoreRef = useRef<HTMLElement | null>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	useEffect(() => {
		restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		cancelRef.current?.focus();
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.preventDefault();
				onCloseRef.current();
			}
		};
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("keydown", onKey);
			restoreRef.current?.focus();
		};
	}, []);

	useEffect(() => {
		let live = true;
		const load = async (): Promise<void> => {
			try {
				const next = await fetchMcpStatus();
				if (!live) return;
				setStatus(next);
				setError(undefined);
			} catch (caught) {
				if (live) setError(caught instanceof Error ? caught.message : String(caught));
			}
		};
		void load();
		const timer = setInterval(() => void load(), REFRESH_MS);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, []);

	const run = async (name: string, action: () => Promise<string | undefined>): Promise<void> => {
		setBusy(name);
		setError(undefined);
		try {
			setNotice(await action());
			const next = await fetchMcpStatus();
			setStatus(next);
		} catch (caught) {
			setError(caught instanceof Error ? caught.message : String(caught));
		} finally {
			setBusy(undefined);
		}
	};

	const login = (server: McpServerStatusView): void => {
		void run(server.name, async () => {
			const result = await startMcpLogin(server.name);
			if (result.kind === "authorized") return `${server.name} 已用现有凭据登录`;
			window.open(result.url, "_blank", "noopener,noreferrer");
			return `已打开 ${server.name} 的授权页，完成后回到这里`;
		});
	};

	const logout = (server: McpServerStatusView): void => {
		void run(server.name, async () => {
			const result = await logoutMcpServer(server.name);
			return result.removed ? `已退出 ${server.name}` : `${server.name} 没有保存的凭据`;
		});
	};

	const toggle = (server: McpServerStatusView): void => {
		void run(server.name, async () => {
			await setMcpEnabled(server.name, !server.enabled);
			return server.enabled ? `已停用 ${server.name}` : `已启用 ${server.name}`;
		});
	};

	const servers = status?.servers ?? [];

	return (
		<div className="modal-root">
			<div className="modal-mask" onClick={onClose} />
			<div className="modal-dialog skills-dialog" role="dialog" aria-modal="true" aria-labelledby="mcp-title">
				<div className="modal-header">
					<div>
						<div className="modal-eyebrow">能力</div>
						<h3 id="mcp-title" className="modal-title">
							MCP 服务
						</h3>
					</div>
				</div>
				<div className="skills-body">
					{status === null && error === undefined ? (
						<p className="skills-empty">正在读取 MCP 状态…</p>
					) : servers.length === 0 ? (
						<p className="skills-empty">
							还没有 MCP 服务。把 <code>mcpServers</code> 写进 <code>{status?.configPath ?? "mcp.json"}</code>
							，保存后自动生效。
						</p>
					) : (
						<ul className="skills-list">
							{servers.map((server) => (
								<li key={server.name}>
									<div className="skill-row">
										<span className="skill-text">
											<span className="skill-name">
												{server.name}
												<span className="skill-desc">{`（${server.namespace}）`}</span>
											</span>
											<span className="skill-desc">{server.description ?? stateLabel(server)}</span>
											{server.description !== undefined && (
												<span className="skill-desc">{stateLabel(server)}</span>
											)}
										</span>
										<span className="mcp-actions">
											{server.needsSignIn && (
												<button
													className="btn btn-sm btn-primary"
													type="button"
													disabled={busy === server.name}
													onClick={() => login(server)}
												>
													登录
												</button>
											)}
											<button
												className="btn btn-sm btn-ghost"
												type="button"
												disabled={busy === server.name}
												onClick={() => toggle(server)}
											>
												{server.enabled ? "停用" : "启用"}
											</button>
											{server.enabled && server.state === "connected" && server.needsSignIn === false && (
												<button
													className="btn btn-sm btn-ghost"
													type="button"
													disabled={busy === server.name}
													onClick={() => logout(server)}
												>
													登出
												</button>
											)}
										</span>
									</div>
								</li>
							))}
						</ul>
					)}

					{status !== null && status.issues.length > 0 && (
						<div className="skills-diagnostics">
							{status.issues.map((issue, index) => (
								<p key={`${issue.name ?? "config"}-${index}`}>
									{`${issue.name ?? "配置"}：${issue.message}`}
								</p>
							))}
						</div>
					)}
					{status !== null && (
						<p className="skills-note">{`配置 ${status.configPath} · 日志 ${status.logPath}`}</p>
					)}
					{notice !== undefined && <p className="skills-note">{notice}</p>}
					{error !== undefined && <p className="skills-error">{error}</p>}
				</div>
				<div className="modal-footer">
					<button ref={cancelRef} className="btn btn-md btn-ghost" type="button" onClick={onClose}>
						关闭
					</button>
				</div>
			</div>
		</div>
	);
}
