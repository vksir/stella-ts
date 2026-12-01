---
name: bilibili
description: 读 B 站（哔哩哔哩 / bilibili）视频字幕与逐字稿，必要时扫码登录。用户给出 B 站视频链接（含 b23.tv 短链）或 BV 号、要看字幕，或要求登录 B 站账号时使用。
---

# B 站字幕

两件事：取字幕、登录。都走本技能自带的两个脚本，不用自己解析 `bili` 的输出。

## 1. 取字幕

```bash
python3 "<本 SKILL.md 所在目录>/scripts/bili_sub.py" <BV号 / 视频链接 / b23.tv 短链>
```

输入三种都行：BV 号、`bilibili.com/video/BV...` 链接、`b23.tv/xxx` 短链（脚本自己跟跳转抽 BV 号）。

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
- 输出里出现 `PAGES=<n>` + `PAGE=1` = 这是多 P 视频，**脚本只取第 1 P**（`bili` 没有选 P 的参数）。
  这时要主动告诉用户「只取了 P1，共 n P」，不要把 P1 的字幕当成整个视频交给用户。

脚本没拿到字幕时打印 `TITLE=`、`DESC=`（视频标题与简介，已压成单行）和 `NO_SUBTITLE=1`、`AUTHED=`，
**退出码是 0**（没字幕是正常结果，不是命令失败；信息就在 `TITLE` / `DESC` 里，不要再去裸跑 `bili`）：

- `AUTHED=false`：走第 2 步登录，登录后重跑上面这条命令。
- `AUTHED=true`：这视频确实没有字幕。就用 `TITLE` / `DESC` 回答（简介里常有章节时间轴），
  并明确告诉用户「没有 CC 字幕，以下信息来自简介」——不要重试，也不要拿简介冒充字幕。
- `AUTHED=unknown`：登录态没查到，直接走第 2 步扫码。
- 没有任何转写能力（这台机器没装 ASR）：不要试 `bili audio` 自己转，也不要凭标题编字幕。

## 2. 登录（扫码）

```bash
python3 "<本 SKILL.md 所在目录>/scripts/bili_login.py" start   # 生成二维码，立即返回
python3 "<本 SKILL.md 所在目录>/scripts/bili_login.py" wait    # 阻塞轮询，默认 180 秒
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
| `BILI_ERROR=无法解析 BV 号` | `b23.tv` 短链要能跟跳转：确认短链没失效（过期/删稿会跳到首页），也可能是短链服务器刚才没响应，重跑一次；仍失败就让用户给 BV 号或完整链接 |
| `BILI_ERROR=字幕条目为空` | 有字幕文本却没有时间轴条目（`--srt` 会撞上）：去掉 `--srt` 走纯文本 |
| `NO_SUBTITLE=1` + `AUTHED=false` | 第 2 步扫码，登录后重跑 |
| `NO_SUBTITLE=1` + `AUTHED=true` | 视频真没字幕，如实告诉用户，不要重试 |
| `PAGES=2` 以上但只给了 P1 | 多 P 视频的技能限制，说清只取了 P1；要其他分 P 让用户给完整链接并说明当前技能只支持首 P |
| HTTP 412 | 隔几秒重试；仍失败就重跑 `start` 换码重新登录 |
| `LOGIN_FAILED=二维码已过期` | 重跑 `start` 换新码 |
