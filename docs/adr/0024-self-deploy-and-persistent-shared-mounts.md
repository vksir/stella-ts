# 自部署与容器持久区

> **Status: 已采纳（accepted）**。Stella 能改自己的代码、提交推送，并在线上完成构建、替换与重启。

## 问题

线上 Stella 跑在 Docker 容器里，代码在镜像的 `/app`，只有 `config` 与 `data` 两个挂载。要让
Stella 修改自己的代码，需要同时解决四件事：

1. **代码与凭据要跨容器重建存活**：仓库、`gh` 登录态、SSH 私钥、B 站登录态不能每次重建就丢；
2. **部署进程必须在重启 node 时存活**：如果 Stella 自己执行脚本，脚本不能随服务进程一起被杀；
3. **构建与替换要可回滚**：线上直接 `rm -rf` 再拷贝会把失败窗口放大；
4. **权限边界**：不能为了重启容器就给 Stella 挂 Docker socket。

## Decision

### 两个通用持久挂载

在保留 `/opt/stella/config`、`/opt/stella/data` 的基础上，增加：

| 宿主 | 容器 | 内容 |
| --- | --- | --- |
| `/opt/stella/home` | `/root` | `gh` 登录态、`.gitconfig`、`.ssh`、`.bilibili-cli`、npm 缓存 |
| `/opt/stella/shared` | `/shared` | 通用工作区：仓库、日志、部署状态、备份、工具二进制 |

`/shared` 不按功能拆成多个挂载，避免每加一种资源就重建容器。仓库固定在
`/shared/repo/stella-ts`，日志与状态在 `/shared/logs`、`/shared/run`。

### GitHub 凭据

用 fine-grained PAT（只给目标仓库，Contents 读写 + Metadata 读；改 workflow 再加 Workflows 读写），
`gh auth login --with-token` 后落在 `/root/.config/gh/hosts.yml`，由 `/opt/stella/home` 持久化。
`gh auth setup-git` 让 HTTPS 的 `git clone/pull/push` 共用这份凭据。token 只写宿主
`.env`，不提交仓库、不进日志。不挂 Docker socket，Stella 只能操作容器内资源。

### 双模式部署脚本

`scripts/deploy/live.sh`：

- **容器内**默认用 `setsid` 起独立会话，stdout/stderr 重定向到日志，**立即返回**；重启 node
  不会杀掉部署进程。启动器先拿 `flock` 并把锁 fd 交给子进程，状态先写 `running`，避免读到
  上一次的 `success`。
- **宿主机**自动 `docker exec` 进容器并前台等待，适合 `ssh <host> 'bash /opt/stella/shared/bin/stella-deploy'`。
- 流程：`git fetch + merge --ff-only` → 按需 `npm ci` → `npm run build` → 在 `/app/.deploy`
  staging 生产依赖与产物 → 备份 `/app` → rename 替换 → `kill -TERM` node → 入口 5 秒后拉起
  → 健康检查。失败自动恢复产物与 `node_modules`，再拉旧进程。
- `/shared/bin/stella-deploy` 是稳定入口，实际执行仓库里的脚本，仓库位置可覆盖。

### 入口脚本

`docker-entrypoint.sh` 保持 PID 1 的 `while true` 循环，但每次拉起 node 前重新复制
`/etc/stella/.env`、`cd /app`，并在 `/shared/bin/gh` 存在时补 `/usr/local/bin/gh` 与 `/usr/bin/gh` 链接。
因此改 `.env` 只需重启 node；重建镜像后 `gh` 也能自动回来。

## Considered Options

- **挂 Docker socket，让脚本 `docker restart` 自己**：能解决重启，但把宿主 Docker 控制面交给
  Agent，权限过大；而且容器重启会杀掉部署进程本身。放弃。
- **整个 `/app` 挂宿主目录**：看似简单，但代码、`node_modules`、下载包与 `.env` 混在一起，
  回滚和依赖切换更难；镜像里的运行时也会被遮住。放弃。
- **只在宿主机构建**：能避免容器内工具链问题，但 Stella 自己无法执行，且服务器拉取后还要人工
  拷贝。双模式脚本把构建放容器里，宿主只做转发。放弃单模式。
- **用 systemd / supervisord 管理 node**：容器里没有 systemd；引入 supervisor 只是把现有
  `while` 循环换个实现，不解决部署进程存活。保留入口循环。
- **每次部署重建容器**：会丢掉运行时与登录态，且重启时间更长。只在改挂载/镜像/Node 版本时做。

## Consequences

- 重建容器必须带四个挂载；漏掉 `home` 会丢登录态，漏掉 `shared` 会丢仓库与工具。
- 部署脚本更新在**下一次**部署才生效（当前进程已读入旧脚本）；结构大改先在宿主用
  `--foreground` 验证。
- 容器内不构建 APK（没有 Android 工具链）；APK 仍由本地 `deploy.sh` 推送。
- 服务器仓库是部署镜像，不是唯一副本；改代码应在本地提交推送，再让服务器拉取。
- 自部署只改容器内的 `/app`，不更新镜像层；重建容器前先 `docker commit stella stella:latest`
  或重新推一份构建产物，否则会回到旧代码。
- 部署状态是单文件 `/shared/run/deploy-status.json`，并发部署被锁挡住；不要在一次部署
  进行中执行 `docker restart`，那会杀掉部署进程。
