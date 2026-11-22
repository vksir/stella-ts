#!/usr/bin/env python3
"""B 站扫码登录：二维码写进图片文件，不打印到终端。

两段式，中间那次回复要让用户看到二维码：

    bili_login.py start    # 生成二维码、写 QR_FILE，立即返回
    bili_login.py wait     # 阻塞轮询，直到扫码确认 / 过期 / 超时
    bili_login.py both     # 一次性跑完（本地自己扫时用）

登录成功后写 `~/.bilibili-cli/credential.json`，之后 `bili video <BV号> --subtitle`
就能取到需要登录态才给的字幕。

只往 stdout 写状态行（一行一个 `KEY=值`）：

    QR_FILE=<二维码图片绝对路径，正斜杠>
    WAITING=用 B 站 App 扫描二维码
    SCANNED=已扫码，请在手机上确认        # 只有真扫了才会出现
    LOGIN_OK=<用户名>
    CRED_FILE=<credential.json 绝对路径>

失败时打印 LOGIN_FAILED=<原因>，退出码 1。

依赖：qrcode（bilibili-cli 自带）。有 Pillow 出 PNG，没有则退化成 SVG。
"""

from __future__ import annotations

import argparse
import http.cookiejar
import json
import os
import sys
import tempfile
import time
import urllib.parse
import urllib.request

GENERATE_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate"
POLL_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll"
FINGER_URL = "https://api.bilibili.com/x/frontend/finger/spi"
NAV_URL = "https://api.bilibili.com/x/web-interface/nav"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)
HEADERS = {"User-Agent": USER_AGENT, "Referer": "https://passport.bilibili.com/"}
CRED_DIR = os.path.expanduser("~/.bilibili-cli")
CRED_FILE = os.path.join(CRED_DIR, "credential.json")
STATE_FILE = os.path.join(CRED_DIR, "login-state.json")

# poll 接口的 data.code
CODE_OK = 0
CODE_SCANNED = 86090
CODE_EXPIRED = 86038

POLL_INTERVAL = 2.0


def emit(key: str, value: str) -> None:
	print(f"{key}={value}", flush=True)


def markdown_path(path: str) -> str:
	"""正斜杠路径：可以直接写进 `![说明](路径)`。"""
	return os.path.abspath(path).replace("\\", "/")


def request_json(url: str, params: dict[str, str] | None = None, opener=None) -> dict:
	if params:
		url = f"{url}?{urllib.parse.urlencode(params)}"
	request = urllib.request.Request(url, headers=HEADERS)
	open_func = opener.open if opener is not None else urllib.request.urlopen
	with open_func(request, timeout=20) as response:
		return json.load(response)


def render_qr(url: str, base_path: str) -> str:
	"""把二维码写成图片，返回文件路径。优先 PNG，缺 Pillow 时写 SVG。"""
	try:
		import qrcode
	except ImportError:
		raise SystemExit("LOGIN_FAILED=缺少 qrcode，先安装：pip install \"qrcode[pil]\"")

	png_path = f"{base_path}.png"
	try:
		qrcode.make(url).save(png_path)
		return png_path
	except Exception:
		pass
	try:
		import qrcode.image.svg

		svg_path = f"{base_path}.svg"
		qrcode.make(url, image_factory=qrcode.image.svg.SvgPathImage).save(svg_path)
		return svg_path
	except Exception as error:  # noqa: BLE001 - 生成失败只可能是依赖缺失
		raise SystemExit(f"LOGIN_FAILED=二维码图片生成失败（{error}）：先安装 pip install \"qrcode[pil]\"")



def parse_query(url: str) -> dict[str, str]:
	"""从回调 URL 的查询串里取 cookie 字段（旧格式才有）。"""
	query = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
	return {key: values[0] for key, values in query.items() if values}


def cookies_via_redirect(url: str) -> dict[str, str]:
	"""新格式兜底：拿 ticket 请求 crossDomain 页，从 Set-Cookie 换真实 cookie。"""
	jar = http.cookiejar.CookieJar()
	opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
	try:
		with opener.open(urllib.request.Request(url, headers=HEADERS), timeout=20) as response:
			response.read()
	except Exception:  # noqa: BLE001 - 跳转页本身可能 404，cookie 已经到手
		pass
	return {cookie.name: cookie.value for cookie in jar}


def finger_print() -> dict[str, str]:
	"""取 buvid3/buvid4：带上它能显著降低 412 风控概率。"""
	try:
		data = request_json(FINGER_URL).get("data") or {}
		return {"buvid3": data.get("b_3", ""), "buvid4": data.get("b_4", "")}
	except Exception:  # noqa: BLE001 - 拿不到就给空值，不阻塞登录
		return {"buvid3": "", "buvid4": ""}


def nickname(sessdata: str) -> str:
	try:
		request = urllib.request.Request(NAV_URL, headers={**HEADERS, "Cookie": f"SESSDATA={sessdata}"})
		with urllib.request.urlopen(request, timeout=20) as response:
			data = json.load(response).get("data") or {}
		return str(data.get("uname") or "")
	except Exception:  # noqa: BLE001 - 只是锦上添花的确认信息
		return ""


def save_credential(cookies: dict[str, str], refresh_token: str) -> None:
	credential = {
		"sessdata": cookies["sessdata"],
		"bili_jct": cookies.get("bili_jct", ""),
		"ac_time_value": refresh_token,
		"buvid3": cookies.get("buvid3", ""),
		"buvid4": cookies.get("buvid4", ""),
		"dedeuserid": cookies.get("dedeuserid", ""),
		"saved_at": time.time(),
	}
	os.makedirs(CRED_DIR, exist_ok=True)
	with open(CRED_FILE, "w", encoding="utf-8") as handle:
		json.dump(credential, handle, ensure_ascii=False, indent=2)
	try:
		os.chmod(CRED_FILE, 0o600)
	except OSError:
		pass


def write_state(qr_key: str, qr_path: str) -> None:
	os.makedirs(CRED_DIR, exist_ok=True)
	with open(STATE_FILE, "w", encoding="utf-8") as handle:
		json.dump({"qrcode_key": qr_key, "qr_path": qr_path, "created_at": time.time()}, handle)


def read_state() -> dict:
	try:
		with open(STATE_FILE, encoding="utf-8") as handle:
			state = json.load(handle)
	except (OSError, json.JSONDecodeError):
		return {}
	return state if isinstance(state, dict) else {}


def clear_state() -> None:
	try:
		os.remove(STATE_FILE)
	except OSError:
		pass


def cmd_start(qr_base: str) -> int:
	data = request_json(GENERATE_URL).get("data") or {}
	qr_url, qr_key = data.get("url", ""), data.get("qrcode_key", "")
	if not qr_url or not qr_key:
		emit("LOGIN_FAILED", "二维码接口没有返回 url/qrcode_key")
		return 1
	qr_path = render_qr(qr_url, qr_base)
	write_state(qr_key, qr_path)
	emit("QR_FILE", markdown_path(qr_path))
	emit("WAITING", "用 B 站 App 扫描二维码")
	return 0


def cmd_wait(timeout: float) -> int:
	state = read_state()
	qr_key = str(state.get("qrcode_key") or "")
	if qr_key == "":
		emit("LOGIN_FAILED", "没有待扫码的二维码：先跑 start")
		return 1

	scanned = False
	deadline = time.monotonic() + timeout
	while time.monotonic() < deadline:
		payload = request_json(POLL_URL, {"qrcode_key": qr_key}).get("data") or {}
		code = payload.get("code")
		if code == CODE_OK:
			callback = payload.get("url", "")
			query = parse_query(callback)
			sessdata = query.get("SESSDATA", "")
			bili_jct = query.get("bili_jct", "")
			dedeuserid = query.get("DedeUserID", "")
			if not sessdata:
				# 新版回调只有 ticket：换成真实 cookie 再继续。
				redirect = cookies_via_redirect(callback)
				sessdata = redirect.get("SESSDATA", "")
				bili_jct = bili_jct or redirect.get("bili_jct", "")
				dedeuserid = dedeuserid or redirect.get("DedeUserID", "")
			if not sessdata:
				emit("LOGIN_FAILED", "扫码成功但没换到 SESSDATA，重跑一次")
				return 1
			cookies = {"sessdata": sessdata, "bili_jct": bili_jct, "dedeuserid": dedeuserid, **finger_print()}
			save_credential(cookies, payload.get("refresh_token", ""))
			clear_state()
			emit("LOGIN_OK", nickname(sessdata) or "(已登录)")
			emit("CRED_FILE", markdown_path(CRED_FILE))
			return 0
		if code == CODE_SCANNED and not scanned:
			scanned = True
			emit("SCANNED", "已扫码，请在手机上确认")
		elif code == CODE_EXPIRED:
			clear_state()
			emit("LOGIN_FAILED", "二维码已过期，重跑 start")
			return 1
		time.sleep(POLL_INTERVAL)

	emit("LOGIN_FAILED", f"等了 {int(timeout)} 秒还没确认：再跑 wait 继续等，或重跑 start 换一张二维码")
	return 1


def main() -> int:
	# 控制台代码页不是 UTF-8 时，中文输出会直接抛 UnicodeEncodeError。
	for stream in (sys.stdout, sys.stderr):
		try:
			stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
		except Exception:  # noqa: BLE001 - 老 Python 或已包装的流
			pass

	parser = argparse.ArgumentParser(description="B 站扫码登录，二维码写图片不打印")
	parser.add_argument(
		"mode",
		nargs="?",
		default="both",
		choices=("start", "wait", "both"),
		help="start 只生成二维码；wait 轮询结果；both 一次跑完（默认）",
	)
	parser.add_argument(
		"--out",
		# 每次一个带时间戳的新文件：路径变了，网页那边按路径缓存的图片才不会拿旧二维码。
		default=os.path.join(tempfile.gettempdir(), f"bili-login-qr-{int(time.time())}"),
		help="二维码图片路径（不带扩展名），默认系统临时目录里带时间戳的文件",
	)
	parser.add_argument("--timeout", type=float, default=180.0, help="等待扫码确认的秒数，默认 180")
	args = parser.parse_args()

	try:
		if args.mode == "start":
			return cmd_start(args.out)
		if args.mode == "wait":
			return cmd_wait(args.timeout)
		started = cmd_start(args.out)
		return started if started != 0 else cmd_wait(args.timeout)
	except SystemExit:
		raise
	except Exception as error:  # noqa: BLE001 - 网络异常按失败上报，不让堆栈灌进上下文
		emit("LOGIN_FAILED", f"{type(error).__name__}: {error}")
		return 1


if __name__ == "__main__":
	sys.exit(main())
