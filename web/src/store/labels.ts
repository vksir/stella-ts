/**
 * React-free、无副作用的文案与摘要（从 app-store 抽出，便于单测）。
 *
 * 抽出的动因：这些函数被 store 与组件共用，但原先放在 app-store.ts 里——该模块在
 * import 时就 `new AppStore()`（读 localStorage），在 Node 测试环境不可加载。
 */

/** 工具调用的关键参数摘要：压成一行交给 CSS 按宽度省略，只留一个防病态的上限。 */
export function summarizeToolCall(name: string, args: Readonly<Record<string, unknown>>): string {
	const str = (key: string): string => (typeof args[key] === "string" ? (args[key] as string) : "");
	let summary: string;
	switch (name) {
		case "bash":
			summary = str("command");
			break;
		case "read":
			summary = str("path");
			break;
		case "write": {
			const content = str("content");
			summary = `${str("path")}（写入 ${content.length} 字）`;
			break;
		}
		case "edit": {
			summary = `${str("path")}（替换 ${str("oldText").length} 字 → ${str("newText").length} 字）`;
			break;
		}
		// Stella / pi-durable 自有工具：code 模式脚本、子代理任务
		case "codemode": {
			const code = str("code");
			const firstLine = code.split("\n").find((line) => line.trim().length > 0) ?? "";
			summary = firstLine.length > 0 ? firstLine.trim() : `（脚本 ${code.length} 字）`;
			break;
		}
		case "subagent":
			summary = str("task").split("\n")[0] ?? "";
			break;
		default: {
			// 未知工具：优先挑一个像"主语"的字符串参数，避免把整个 JSON 甩在行上
			const preferred = ["command", "path", "query", "url", "name", "task", "code", "pattern", "prompt"];
			const picked = preferred.map((key) => str(key)).find((value) => value.length > 0);
			summary = picked ?? (JSON.stringify(args) ?? "");
		}
	}
	// 多行合并成一行（bash 的 `python -c "` 这类命令，真正的脚本从第二行起，
	// 只取首行等于什么都没显示），折叠多余空白；具体显示多长交给 CSS 按实际
	// 可用宽度省略。上限只用于防病态超长参数。
	const oneLine = summary.replace(/\s+/g, " ").trim();
	return oneLine.length > 400 ? `${oneLine.slice(0, 400)}…` : oneLine;
}

/**
 * `read` 工具读的是技能文件时，返回技能名；否则 undefined。
 *
 * 技能按 Agent Skills 规范就地存放在 `<某个技能根>/<名字>/SKILL.md`，Stella 的两个根
 * 都是 `…/skills/`。模型自己 read 技能正文时，界面上应当和 `/skill:` 加载一样显示成
 * 技能卡，所以识别放在这里（纯函数，便于单测）。
 */
export function skillFromToolCall(name: string, args: Readonly<Record<string, unknown>>): string | undefined {
	if (name !== "read") return undefined;
	const path = typeof args["path"] === "string" ? (args["path"] as string) : "";
	return /[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i.exec(path)?.[1];
}

/** 失败卡片文案：中文原因 + 可选错误详情。 */
export function failureCardText(reason: string | undefined, detail: string | undefined): string {
	let base: string;
	switch (reason) {
		case "model_error":
			base = "本次回答失败：模型请求出错";
			break;
		case "no_model":
			base = "本次回答失败：没有可用的模型";
			break;
		case "faulted":
			base = "本次回答失败：运行内部出错";
			break;
		case "interrupted":
			base = "本次回答失败：服务中断时回答未完成";
			break;
		case "restart_limit":
			base = "本次回答失败：重启后无法继续运行";
			break;
		case "orphaned":
			base = "本次回答失败：所属任务已丢失";
			break;
		case "turn_limit":
			base = "本次回答失败：工具调用轮次达到上限";
			break;
		case "nothing_to_answer":
			base = "本次没有需要回答的内容";
			break;
		default:
			base = `本次回答失败（原因：${reason ?? "未知"}）`;
	}
	const tail = detail !== undefined && detail.trim().length > 0 ? `，错误详情：${detail}` : "。";
	return base + tail;
}

/** 用户主动停止后的说明行文案。 */
export function stoppedText(): string {
	return "已停止本次运行，已生成的部分已保留。";
}

/**
 * 非对话条目（`pi.compaction` / `pi.reset` / 其他自定义类型）在消息流里的呈现。
 *
 * 早期实现把它们一律当错误卡片渲染（「本次回答失败（pi.compaction）」)——
 * 一次成功的上下文压缩会长成红色失败提示，属于会误导用户的错误表达。
 * 现在统一成中性通知行：`label` 是给人看的一句话，`detail` 是可选展开内容。
 */
export interface EntryNotice {
	/** 展示的标题（中文）。 */
	label: string;
	/** 可选展开内容（例如压缩摘要全文）。 */
	detail?: string;
}

/** 压缩摘要正文里 pi-durable 加的前后包装，展示前剥掉。 */
const SUMMARY_PREFIX = /^\s*<summary>\s*/i;
const SUMMARY_SUFFIX = /\s*<\/summary>\s*$/i;

export function noticeForEntry(kind: string, text: string, reason?: string): EntryNotice {
	if (kind === "pi.compaction") {
		const clean = text.replace(SUMMARY_PREFIX, "").replace(SUMMARY_SUFFIX, "").trim();
		const suffix = reason !== undefined && reason.trim().length > 0 ? `（${reason.trim()}）` : "";
		return { label: `上下文已压缩${suffix}`, ...(clean.length > 0 ? { detail: clean } : {}) };
	}
	if (kind === "pi.reset") return { label: "上下文已重置" };
	return { label: `（${kind}）`, ...(text.trim().length > 0 ? { detail: text.trim() } : {}) };
}
