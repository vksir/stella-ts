#!/usr/bin/env python3
"""取 B 站视频字幕，抽成纯文本或 SRT 落盘。

    bili_sub.py BV1x1WE6ZE4G                 # 写 ./subtitle-BV1x1WE6ZE4G.txt
    bili_sub.py https://b23.tv/xxx --srt     # 写带时间轴的 .srt
    bili_sub.py BV1xx --out /path/to/a.txt   # 指定落点

输入可以是 BV 号、`bilibili.com/video/...` 链接，或 `b23.tv/xxx` 短链——短链会先跟一次
跳转把 BV 号抓出来（bili 自己只认 BV 号或完整视频链接）。

底层走 `bili video <BV> --subtitle --json`：它的默认输出是 YAML 信封，`text` 里也没有
时间轴（`--subtitle-format srt` 只影响终端显示），所以抽取这一步交给本脚本。

只往 stdout 写状态行（一行一个 `KEY=值`，与 bili_login.py 同一协议）：

    TITLE=<视频标题>
    PAGES=<总 P 数>   PAGE=1     # 只有多 P 视频才打这两行：bili 只会取第 1 P
    SUBTITLE_FILE=<产物绝对路径，正斜杠>

失败时打印其中之一，退出码 1：

    NO_SUBTITLE=1 + AUTHED=true|false   # 没取到字幕（退出码 0：这是正常结果，不是命令失败）
                                       # 这条分支也会先打 TITLE= 和 DESC=（省一次往返）
    BILI_MISSING=1                      # 找不到 bili 命令
    BILI_ERROR=<原因>                    # 其他失败（网络、412、解析）

依赖：装上 bilibili-cli 即可（本脚本只用标准库）。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request

BILI_TIMEOUT = 180.0
RESOLVE_TIMEOUT = 15.0
PAGES_TIMEOUT = 8.0
USER_AGENT = "Mozilla/5.0 (compatible; stella-bili-skill/1.0)"
BV_RE = re.compile(r"(BV[0-9A-Za-z]{10})")


def emit(key: str, value: str) -> None:
	print(f"{key}={value}", flush=True)


def fail(key: str, value: str) -> int:
	emit(key, value)
	return 1


def markdown_path(path: str) -> str:
	"""正斜杠路径：可以直接写进 `![说明](路径)`，也省得模型再转义一次。"""
	return os.path.abspath(path).replace("\\", "/")


def extract_bv(text: str) -> str | None:
	match = BV_RE.search(text or "")
	return match.group(1) if match else None


def resolve_bv(target: str) -> tuple[str | None, str]:
	"""脱成 BV 号。b23.tv 之类的短链跟一次跳转再抓（bili 只认 BV 号或完整链接）。"""
	bv = extract_bv(target)
	if bv is not None:
		return bv, ""
	if not re.match(r"^https?://", target, re.IGNORECASE):
		return None, target
	try:
		request = urllib.request.Request(target, headers={"User-Agent": USER_AGENT})
		with urllib.request.urlopen(request, timeout=RESOLVE_TIMEOUT) as response:
			landed = response.geturl()
	except Exception as error:  # noqa: BLE001 - 短链服务器抽风不该带堆栈
		return None, f"{target}（{type(error).__name__}: {error}）"
	bv = extract_bv(landed)
	if bv is None:
		return None, f"{target}（跳转到 {landed} 也没找到 BV 号）"
	return bv, ""


def total_pages(bvid: str) -> int | None:
	"""总 P 数（公开接口，不需要登录）。取不到就返回 None，不挡主流程。"""
	url = f"https://api.bilibili.com/x/web-interface/view?bvid={bvid}"
	try:
		request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
		with urllib.request.urlopen(request, timeout=PAGES_TIMEOUT) as response:
			payload = json.loads(response.read().decode("utf-8", errors="replace"))
	except Exception:  # noqa: BLE001 - 纯附加信息
		return None
	if payload.get("code") != 0:
		return None
	pages = (payload.get("data") or {}).get("videos")
	return pages if isinstance(pages, int) and pages > 1 else None


def emit_pages(bvid: str) -> None:
	"""多 P 视频只取第 1 P：把总 P 数说出来，别让调用方以为拿到了整条。"""
	pages = total_pages(bvid)
	if pages is not None:
		emit("PAGES", str(pages))
		emit("PAGE", "1")


def one_line(text: str, limit: int = 2000) -> str:
	"""压成单行：KEY=值 协议里一换行就断了。上限放宽到简介的实际体量，
	截得太短会让调用方以为「简介本身被截断」而去绕开技能重查。"""
	flat = re.sub(r"\s+", " ", str(text or "")).strip()
	return flat if len(flat) <= limit else flat[: limit - 1] + "…"


def bili_env() -> dict[str, str]:
	# Windows 控制台默认不是 UTF-8，子进程输出会乱码；这里固定住，不让调用方操心。
	env = dict(os.environ)
	env["PYTHONIOENCODING"] = "utf-8"
	env["PYTHONUTF8"] = "1"
	return env


def run_bili(bili: str, args: list[str]) -> tuple[int, str, str]:
	completed = subprocess.run(
		[bili, *args],
		capture_output=True,
		env=bili_env(),
		timeout=BILI_TIMEOUT,
	)
	stdout = completed.stdout.decode("utf-8", errors="replace")
	stderr = completed.stderr.decode("utf-8", errors="replace")
	return completed.returncode, stdout, stderr


def is_authenticated(bili: str) -> str:
	"""true / false / unknown。取不到状态就不猜，交给调用方当「未知」处理。"""
	try:
		code, stdout, _ = run_bili(bili, ["status"])
	except Exception:  # noqa: BLE001 - 只是辅助判断
		return "unknown"
	if code != 0:
		return "unknown"
	match = re.search(r"^\s*authenticated:\s*(true|false)", stdout, re.MULTILINE)
	return match.group(1) if match else "unknown"


def srt_timestamp(seconds: float) -> str:
	millis = max(0, int(round(float(seconds) * 1000)))
	hours, rest = divmod(millis, 3_600_000)
	minutes, rest = divmod(rest, 60_000)
	secs, millis = divmod(rest, 1000)
	return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


def build_srt(items: list[dict]) -> str:
	lines: list[str] = []
	index = 0
	for item in items:
		content = str(item.get("content") or "").strip()
		if content == "":
			continue
		index += 1
		start = float(item.get("from") or 0.0)
		end = float(item.get("to") or 0.0)
		if end <= start:
			end = start + 1.0
		lines.append(str(index))
		lines.append(f"{srt_timestamp(start)} --> {srt_timestamp(end)}")
		lines.append(content)
		lines.append("")
	return "\n".join(lines)


def describe_error(payload: dict) -> str:
	"""bili 的错误字段可能是字符串，也可能是 `{code, message}`。"""
	raw = payload.get("error") or payload.get("message") or "bili 返回 ok=false"
	if isinstance(raw, dict):
		parts = [str(raw[key]) for key in ("code", "message") if raw.get(key)]
		return " / ".join(parts) if parts else json.dumps(raw, ensure_ascii=False)
	return str(raw)


def pick_subtitle(data: dict) -> tuple[str, list[dict]]:
	subtitle = data.get("subtitle") or {}
	return str(subtitle.get("text") or ""), list(subtitle.get("items") or [])


def main() -> int:
	for stream in (sys.stdout, sys.stderr):
		try:
			stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
		except Exception:  # noqa: BLE001 - 老 Python 或已包装的流
			pass

	parser = argparse.ArgumentParser(description="取 B 站视频字幕，抽成纯文本或 SRT")
	parser.add_argument("target", help="BV 号或视频 URL")
	parser.add_argument("--out", help="产物路径；默认当前工作目录下的 subtitle-<BV号>.<扩展名>")
	parser.add_argument("--srt", action="store_true", help="写带时间轴的 SRT，而不是纯文本")
	args = parser.parse_args()

	bili = shutil.which("bili")
	if bili is None:
		return fail("BILI_MISSING", "1")

	bvid, detail = resolve_bv(args.target)
	if bvid is None:
		return fail("BILI_ERROR", f"无法解析 BV 号：{detail}")

	try:
		code, stdout, stderr = run_bili(bili, ["video", bvid, "--subtitle", "--json"])
	except subprocess.TimeoutExpired:
		return fail("BILI_ERROR", f"bili 超过 {int(BILI_TIMEOUT)} 秒没有返回")
	except Exception as error:  # noqa: BLE001 - 不让堆栈灌进上下文
		return fail("BILI_ERROR", f"{type(error).__name__}: {error}")

	try:
		payload = json.loads(stdout)
	except json.JSONDecodeError:
		detail = (stderr or stdout).strip().splitlines()
		reason = detail[-1] if detail else f"bili 退出码 {code}，没有输出"
		return fail("BILI_ERROR", reason)

	if not payload.get("ok", False):
		return fail("BILI_ERROR", describe_error(payload))

	data = payload.get("data") or {}
	video = data.get("video") or {}
	title = str(video.get("title") or "")
	description = str(video.get("description") or "")
	bvid = str(video.get("bvid") or bvid)
	text, items = pick_subtitle(data)

	if text.strip() == "" and not items:
		if title:
			emit("TITLE", title)
		if description.strip():
			emit("DESC", one_line(description))
		emit_pages(bvid)
		emit("NO_SUBTITLE", "1")
		emit("AUTHED", is_authenticated(bili))
		# 退出码 0：没字幕是预期内的正常结果。报非零会被工具层包成 [error]，
		# 模型会以为命令挂了，转身去裸跑 bili 自己找信息。
		return 0

	if args.srt:
		content = build_srt(items)
		default_name = f"subtitle-{bvid}.srt"
	else:
		content = text if text.strip() else "\n".join(str(item.get("content") or "") for item in items)
		default_name = f"subtitle-{bvid}.txt"

	# 有空 text 但 items 为空（或条目全空）的情形：以前会落一个 0 字节文件还报成功。
	if content.strip() == "":
		return fail("BILI_ERROR", "字幕条目为空（subtitle items empty），拿不到正文")

	out_path = args.out or os.path.join(os.getcwd(), default_name)
	out_dir = os.path.dirname(os.path.abspath(out_path))
	if out_dir:
		os.makedirs(out_dir, exist_ok=True)
	with open(out_path, "w", encoding="utf-8", newline="\n") as handle:
		handle.write(content.rstrip("\n") + "\n")

	if title:
		emit("TITLE", title)
	emit_pages(bvid)
	emit("SUBTITLE_FILE", markdown_path(out_path))
	return 0


if __name__ == "__main__":
	sys.exit(main())
