# 部署与自部署

Stella 线上跑在 Docker 容器里。容器只保留**入口脚本 + 运行时**，代码、配置、数据与工具放在宿主映射目录，
重建容器不丢。

## 目录布局（宿主）

| 宿主 | 容器 | 用途 |
| --- | --- | --- |
| `/opt/stella/config` | `/etc/stella`（只读） | `.env`（provider key、`STELLA_TOKEN`、`GH_TOKEN`） |
| `/opt/stella/data` | `/data` | SQLite、默认工作区、用户技能、运行配置 |
| `/opt/stella/home` | `/root` | `gh` 登录态、`.gitconfig`、`.ssh`、B 站登录态、npm 缓存 |
| `/opt/stella/shared` | `/shared` | 通用持久区：仓库、日志、部署状态、备份、工具二进制 |

`/shared` 是给 Stella 自己用的工作区：

```text
/shared/repo/stella-ts      代码仓库（git clone，宿主也能直接看）
/shared/logs/deploy-*.log   自部署日志
/shared/run/deploy-status.json
/shared/backups/<时间>/     部署前的 /app 产物备份（保留最近 3 份）
/shared/bin/                stella-deploy、setup-github.sh、gh 副本
```

## 一、给 Stella 推送权限

推荐用 **fine-grained PAT**，权限最小、`gh` 与 `git` 共用：

1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens**。
2. Repository access 只选 `stella-ts`。
3. Permissions：
   - **Contents: Read and write**（clone / pull / push / 改文件）
   - **Metadata: Read-only**（必带）
   - 要改 `.github/workflows/*` 时再加 **Workflows: Read and write**
4. 把仓库与 token 写进宿主 `/opt/stella/config/.env`：

   ```bash
   STELLA_GITHUB_REPO=<owner>/stella-ts
   GH_TOKEN=github_pat_xxx
   ```

   这个文件是 600、不进 git。不要写进仓库、聊天记录或日志。
5. 在容器里执行一次性配置（宿主机执行会自动 `docker exec`）：

   ```bash
   ssh <host> 'bash /opt/stella/shared/bin/setup-github.sh'
   ```

   脚本会 `gh auth login --with-token`、`gh auth setup-git`、克隆
   `https://github.com/<owner>/stella-ts.git` 到 `/shared/repo/stella-ts`。
   登录态落在 `/root/.config/gh/hosts.yml`，随 `/opt/stella/home` 持久化；之后即使从 `.env`
   删掉 `GH_TOKEN`，`gh` 与 `git` 仍可用（token 过期时再补）。

验证：

```bash
bash -lc 'gh auth status; gh repo view <owner>/stella-ts --json nameWithOwner,viewerPermission; \
  git -C /shared/repo/stella-ts fetch --dry-run'
```

也可以改用 **SSH deploy key**：在容器里生成密钥、把公钥加到仓库 Deploy keys 并勾选
“Allow write access”，然后 `git remote set-url origin git@github.com:<owner>/stella-ts.git`。
这种方式只能用 git，`gh` API 仍需 PAT。

## 二、日常部署

### 本机编译 → 推产物（现有方式）

在开发者机器上执行，宿主只负责构建产物替换与 `docker restart`：

```bash
bash .agents/skills/deploy-stella/scripts/deploy.sh
```

### 先推送 → 服务器拉取后自部署

```bash
# 本地
git push

# 服务器（宿主）
ssh <host> 'bash /opt/stella/shared/bin/stella-deploy'
```

`stella-deploy` 是稳定入口，实际调用仓库里的 `scripts/deploy/live.sh`。在宿主机上它会自动
`docker exec` 进容器，前台等待结果；在容器内直接运行则默认 **自分离**，适合 Stella 自己执行。
Git 凭据只在容器里，所以服务器侧的 pull 也在容器内完成；宿主不需要另装 GitHub 登录态。
等价的手动 pull：

```bash
docker exec stella git -C /shared/repo/stella-ts pull --ff-only
```

```bash
bash /shared/bin/stella-deploy
# 等价于 bash /shared/repo/stella-ts/scripts/deploy/live.sh
```

它做这些事：

1. `git fetch` + `git merge --ff-only`（有未提交的已跟踪改动时拒绝，除非 `--no-pull`）
2. `npm ci`（`package-lock.json` 变过或 `--deps` 时）
3. `npm run build`
4. 在 `/app/.deploy` 里预装生产依赖、stage 构建产物
5. 备份 `/app` 的 `server/dist`、`web/dist`、`skills` 与包清单
6. 替换产物（目录用 rename，缩短缺口）
7. `kill -TERM` 当前 node；入口脚本 5 秒后拉起新进程
8. 健康检查 `http://127.0.0.1:5810/api/health`
9. 失败自动回滚产物与 `node_modules`，并再拉一次旧进程

关键点：容器内默认用 `setsid` 起独立会话，**重启 node 不会杀死部署进程**。命令立刻返回，
结果看：

```bash
tail -f /shared/logs/deploy-*.log
cat /shared/run/deploy-status.json
```

`deploy-status.json` 的 `state` 为 `running` / `success` / `failed`，带提交号、步骤、日志路径与错误。

### 只部署当前工作区（不拉取）

```bash
bash /shared/bin/stella-deploy --no-pull
```

用于 Stella 改完代码、跑过测试但还没提交时先验证。验证通过后仍应提交并推送，否则下次
`git pull` 会拒绝或有分叉。

## 三、部署前的环境变量检查清单

`live.sh` / 本地 `deploy.sh` 只做健康检查，**不会**替你补这些变量；缺了服务能起，但对应功能是残的。

| 变量 | 缺失时的表现 | 检查 |
| --- | --- | --- |
| `STELLA_TOKEN` | 启动即失败（非回环监听时） | `docker exec stella sh -c 'echo ${STELLA_TOKEN:+set}'` |
| `STELLA_PUBLIC_URL` | MCP 的 OAuth 登录拼不出回调地址：`manage` 的 `mcp_login` 与面板「登录」都只会报错（见 ADR-0026） | `awk -F= '/^STELLA_PUBLIC_URL=/{print $2}' /opt/stella/config/.env` |
| `STELLA_BUILTIN_SKILLS_DIR` | 斜杠菜单里没有 `/skill:*`（部署脚本会警告） | `sed -n 's/^STELLA_BUILTIN_SKILLS_DIR=//p' /opt/stella/config/.env` |
| `STELLA_DOWNLOADS_DIR` | 设置菜单显示「暂未提供」安卓版（部署脚本会警告） | `sed -n 's/^STELLA_DOWNLOADS_DIR=//p' /opt/stella/config/.env` |

`STELLA_PUBLIC_URL` 就是用户浏览器访问的那个地址（含反代端口），例如 `https://stella.example.com`。
它不进仓库，只放宿主 `/opt/stella/config/.env`：OAuth 的 `redirect_uri` 用它拼，绝不会拿未校验的
`Host` 头去注册回调地址。

## 四、依赖与容器重建

- 只改代码：`live.sh` 默认路径即可。
- 改了 `package.json` / `package-lock.json`：`live.sh` 检测到锁文件变化会自动装生产依赖；
  想强制重装用 `--deps`。
- 改挂载、镜像、Node 版本、apt 包：必须重建容器。重建时保留四个挂载：
  `config`、`data`、`home`、`shared`；具体步骤见部署运维手册。

## 五、安全边界

- `GH_TOKEN` 与 `STELLA_TOKEN` 只放宿主 `/opt/stella/config/.env`，不要提交。
- `/opt/stella/home` 含 `gh` 登录态与 SSH 私钥，权限保持 700；`/shared` 是代码与日志，不含密钥。
- 自部署脚本只使用容器内 git 凭据，不挂 Docker socket；Stella 不能借它操作宿主 Docker。
- 部署失败优先看 `deploy-status.json` 与日志；需要人工兜底时，重启容器仍会用上一次成功产物
  （回滚已自动完成）。
