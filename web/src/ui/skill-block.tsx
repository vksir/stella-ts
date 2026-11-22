/**
 * 技能卡：`/skill:<名字>` 加载的技能，以及模型自己 `read` 技能文件，都渲染成这一张卡。
 *
 * 它和工具卡同一套骨架（`details.tool` + `.tool-head`：34px 高、点开才展开正文），
 * 但颜色走靛蓝一系，把它从灰调的工具流水里拎出来。摘要栏只给技能名——正文首行
 * 与字数对"这是哪个技能"没有帮助。
 */

import type { ReactNode } from "react";
import { ChevronRightIcon, SkillIcon } from "./icons";

/** 模型 read 出来的是 SKILL.md 原文：展开时去掉开头的 frontmatter，和服务端一致。 */
function stripFrontmatter(text: string): string {
	const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
	if (!normalized.startsWith("---")) return normalized;
	const end = normalized.indexOf("\n---", 3);
	if (end < 0) return normalized;
	return normalized.slice(end + 4).replace(/^\n+/, "");
}

export function SkillCard({ name, body }: { name: string; body: string }): ReactNode {
	const text = stripFrontmatter(body);
	return (
		<details
			className="tool skill-card"
			// 展开后正文向上长，会话又贴着底部：把整块顶对齐，否则标题行会滑到屏外。
			onToggle={(event) => {
				if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: "start" });
			}}
		>
			<summary className="tool-head skill-card-head">
				<span className="tool-ico">
					<SkillIcon width={15} height={15} />
				</span>
				<span className="tool-label skill-card-kind">技能</span>
				<span className="skill-card-name">{name}</span>
				<span className="tool-disclosure">
					<ChevronRightIcon width={12} height={12} />
				</span>
			</summary>
			<div className="tool-body skill-card-body">
				<pre className="skill-card-text">{text.length > 0 ? text : "（正文未读到）"}</pre>
			</div>
		</details>
	);
}
