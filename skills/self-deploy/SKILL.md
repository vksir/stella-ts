---
name: self-deploy
description: 修改 Stella 自己的代码、提交推送并部署上线（自部署）。当用户要求改 Stella 的功能并发布、更新线上 Stella、或让 Stella 修改自身仓库时使用。
---

# 修改并部署 Stella 自己

线上 Stella 的仓库在容器 `/shared/repo/stella-ts`（宿主 `/opt/stella/shared/repo/stella-ts`），
代码工具和 node 都在容器里直接可用。改代码、跑测试、推送、部署是完整闭环。

## 1. 改之前

```bash
cd /shared/repo/stella-ts
git status -sb
git pull --ff-only
```

仓库不存在时先让用户配置 GitHub 权限（`/shared/bin/setup-github.sh`），不要自己猜 token。

- 工作区有未提交改动时先弄清是谁的改动，不要直接 `git reset --hard`。
- 不要读取或输出 `.env`、`GH_TOKEN`、`STELLA_TOKEN`，也不要 `cat /root/.config/gh/hosts.yml`。
- 改动遵守仓库根 `AGENTS.md`：模型可见文案在 `server/src/prompt/`，技能正文放 `skills/*/SKILL.md`。

## 2. 改完先验证

```bash
cd /shared/repo/stella-ts
npm test                       # 全量；至少跑受影响 workspace 的测试
npm run typecheck
```

如果改了前端或交互，按 `AGENTS.md` 做对应 E2E。不要用“构建能过”代替测试。

## 3. 提交并推送

```bash
cd /shared/repo/stella-ts
git add -A
git commit -m "简明说明这次的改动"
git push
```

推送失败先看权限与网络：

```bash
gh auth status
git remote -v
```

没有登录态时停下来让用户执行 `setup-github.sh`，不要猜 token。

## 4. 部署

线上运行中（容器内）：

```bash
bash /shared/bin/stella-deploy
# 等价于 bash /shared/repo/stella-ts/scripts/deploy/live.sh
```

脚本默认自分离，命令会立刻返回；它自己 `git pull`、装依赖、构建、替换 `/app`、重启 node。
**不要用 `--foreground` 在会话里跑**，除非只是调试：重启会切断当前回答。

看结果：

```bash
tail -n 80 /shared/logs/deploy-*.log
cat /shared/run/deploy-status.json
```

`state` 变成 `success` 即完成；`failed` 时脚本已自动回滚到上一版产物，报告日志里的错误即可，
不要连续盲目重试。

宿主机侧也可以部署（会 `docker exec` 进容器前台等待）：

```bash
ssh <host> 'bash /opt/stella/shared/bin/stella-deploy'
```

## 5. 特殊情况

- 只验证当前未提交的工作区：`stella-deploy --no-pull`。验证通过后仍要提交推送，否则下次拉取会冲突。
- 依赖没变时脚本跳过 `npm ci`；改了 `package.json` / `package-lock.json` 会自动装，
  要强制重装加 `--deps`。
- 改了 `scripts/deploy/live.sh` 本身：本次仍按旧脚本跑完，下一次生效；结构大改时先在
  宿主机用 `--foreground` 验证。
- 部署失败且自动回滚也没起来：看 `deploy-status.json`、`docker logs stella`，需要宿主操作时
  交给用户。
