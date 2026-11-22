---
name: bilibili
description: 读 B 站（哔哩哔哩 / bilibili）视频字幕与逐字稿，必要时扫码登录。用户给出 B 站视频链接或 BV 号、要看字幕，或要求登录 B 站账号时使用。
---

# B 站字幕

两件事：取字幕、登录。都走本技能自带的两个脚本，不用自己解析 `bili` 的输出。

## 1. 取字幕

```bash
python "<本 SKILL.md 所在目录>/scripts/bili_sub.py" <BV号 或 URL>
```

产物默认落在当前工作目录（系统提示 `<cwd>` 的目录；技能目录只读，不要往里写），
脚本打印两行：

```text
TITLE=当你扒开某网盘的代码，就会发现人性难以想象
SUBTITLE_FILE=C:/work/subtitle-BV1x1WE6ZE4G.txt
```

完成判据：`SUBTITLE_FILE` 拿到了，并且用 `read` 读完了这个文件。

- 要时间轴就加 `--srt`，产物换成 `.srt`（时间轴取自字幕条目的起止时间）。
- 用户指定了位置就加 `--out <路径>`。
- 把字幕照原话交给用户，不改写、不压成要点；用户要总结才总结。回话带上 `TITLE`。

脚本没拿到字幕时打印 `NO_SUBTITLE=1` 和 `AUTHED=`：

- `AUTHED=false`：走第 2 步登录，登录后重跑上面这条命令。
- `AUTHED=true`：这视频确实没有字幕，如实告诉用户，不要重试。
- `AUTHED=unknown`：登录态没查到，直接走第 2 步扫码。

## 2. 登录（扫码）

```bash
python "<本 SKILL.md 所在目录>/scripts/bili_login.py" start   # 生成二维码，立即返回
python "<本 SKILL.md 所在目录>/scripts/bili_login.py" wait    # 阻塞轮询，默认 180 秒
```

分两段跑，中间那次回复要让用户先看到二维码：

1. 跑 `start`，拿到 `QR_FILE`。
2. 立刻回一条带图的消息：`![登录二维码](<QR_FILE>)`，再写一句「扫完请在手机上确认」。
   网页会把图片渲染出来，本地与远程访问都能扫。
3. 用户确认后再跑 `wait`：看到 `LOGIN_OK=<用户名>` 才算登录完成；`LOGIN_FAILED=<原因>` 原样转述，
   想继续等就再跑一次 `wait`（`wait --timeout 240` 多等一会儿）。

脚本不弹窗口（服务器可能没有桌面），二维码只经网页显示：不要 `read` 那个 png，
也不要把 base64 或字符画写进对话。

## 3. 不碰凭证

`~/.bilibili-cli/credential.json` 是账号凭证：不读、不贴、不写进对话。

## 故障

| 症状 | 处理 |
|---|---|
| `BILI_MISSING=1` | `uv tool install bilibili-cli`（没有 uv 用 `pip install bilibili-cli`），再重跑 |
| `BILI_ERROR=` 后面跟原因 | BV 号或链接写错就纠正后重跑；带 traceback 就 `pip install -U bilibili-cli`，仍失败原样转述给用户 |
| `NO_SUBTITLE=1` + `AUTHED=false` | 第 2 步扫码，登录后重跑 |
| `NO_SUBTITLE=1` + `AUTHED=true` | 视频真没字幕，如实告诉用户，不要重试 |
| HTTP 412 | 隔几秒重试；仍失败就重跑 `start` 换码重新登录 |
| `LOGIN_FAILED=二维码已过期` | 重跑 `start` 换新码 |
