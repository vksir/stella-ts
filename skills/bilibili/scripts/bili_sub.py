#!/usr/bin/env python3
"""取 B 站视频字幕，抽成纯文本或 SRT 落盘。

    bili_sub.py BV1x1WE6ZE4G                 # 写 ./subtitle-BV1x1WE6ZE4G.txt
    bili_sub.py https://b23.tv/xxx --srt     # 写带时间轴的 .srt
    bili_sub.py BV1xx --out /path/to/a.txt   # 指定落点

底层走 `bili video <x> --subtitle --json`：它的默认输出是 YAML 信封，`text` 里也没有
时间轴（`--subtitle-format srt` 只影响终端显示），所以抽取这一步交给本脚本。

只往 stdout 写状态行（一行一个 `KEY=值`，与 bili_login.py 同一协议）：

    TITLE=<视频标题>
    SUBTITLE_FILE=<产物绝对路径，正斜杠>

失败时打印其中之一，退出码 1：

    NO_SUBTITLE=1 + AUTHED=true|false   # 没取到字幕；AUTHED 用来区分「没登录」和「真没字幕」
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

BILI_TIMEOUT = 180.0


def emit(key: str, value: str) -> None:
	print(f"{key}={value}", flush=True)


def fail(key: str, value: str) -> int:
	emit(key, value)
	return 1


def markdown_path(path: str) -> str:
	"""正斜杠路径：可以直接写进 `![说明](路径)`，也省得模型再转义一次。"""
	return os.path.abspath(path).replace("\\", "/")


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

	try:
		code, stdout, stderr = run_bili(bili, ["video", args.target, "--subtitle", "--json"])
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
	title = str((data.get("video") or {}).get("title") or "")
	bvid = str((data.get("video") or {}).get("bvid") or args.target)
	text, items = pick_subtitle(data)

	if text.strip() == "" and not items:
		emit("NO_SUBTITLE", "1")
		emit("AUTHED", is_authenticated(bili))
		return 1

	if args.srt:
		content = build_srt(items)
		default_name = f"subtitle-{bvid}.srt"
	else:
		content = text if text.strip() else "\n".join(str(item.get("content") or "") for item in items)
		default_name = f"subtitle-{bvid}.txt"

	out_path = args.out or os.path.join(os.getcwd(), default_name)
	out_dir = os.path.dirname(os.path.abspath(out_path))
	if out_dir:
		os.makedirs(out_dir, exist_ok=True)
	with open(out_path, "w", encoding="utf-8", newline="\n") as handle:
		handle.write(content.rstrip("\n") + "\n")

	if title:
		emit("TITLE", title)
	emit("SUBTITLE_FILE", markdown_path(out_path))
	return 0


if __name__ == "__main__":
	sys.exit(main())
