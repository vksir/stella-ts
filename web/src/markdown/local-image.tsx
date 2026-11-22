/**
 * 对话里的本机图片：`![说明](C:/path/qr.png)` 渲染成真图片。
 *
 * 模型只写路径，像素不进上下文；字节由网页带登录票据从 `/api/fs/image` 取回成 blob URL，
 * 所以远程访问也能看到服务端的截图与二维码（不依赖看图程序开在用户那台机器上）。
 * 取不到就退回一行文字，不打断阅读。
 */

import { useEffect, useState, type ReactNode } from "react";
import { localImageUrl } from "../api";

export function LocalImage({ path, alt }: { path: string; alt?: string }): ReactNode {
	const [src, setSrc] = useState<string>();
	const [error, setError] = useState<string>();

	useEffect(() => {
		let live = true;
		setError(undefined);
		localImageUrl(path)
			.then((url) => {
				if (live) setSrc(url);
			})
			.catch((reason: unknown) => {
				if (live) setError(reason instanceof Error ? reason.message : String(reason));
			});
		return () => {
			live = false;
		};
	}, [path]);

	if (error !== undefined) {
		return (
			<span className="md-img-error" title={error}>
				{alt !== undefined && alt.length > 0 ? alt : path}（图片加载失败）
			</span>
		);
	}
	if (src === undefined) return <span className="md-img-pending">{alt !== undefined && alt.length > 0 ? alt : "加载图片…"}</span>;
	return <img src={src} alt={alt ?? ""} />;
}
