#!/usr/bin/env bash
# Stella 线上自部署脚本。
#
# 容器内运行（Stella 自己执行）：
#   默认把真正干活的部分放进 setsid 新会话，立刻返回日志与状态路径。
#   重启 node 不会带走部署进程；入口守护会在 5 秒后拉起新进程。
#
# 宿主机运行（仓库在 /opt/stella/shared/repo/stella-ts）：
#   自动 docker exec 进容器，前台等待部署结束，适合
#   `ssh <host> 'cd /opt/stella/shared/repo/stella-ts && bash scripts/deploy/live.sh'`。
#
# 用法：
#   bash scripts/deploy/live.sh              # pull → 按需装依赖 → build → 替换 /app → 重启 → 健康检查
#   bash scripts/deploy/live.sh --no-pull    # 不拉取，直接部署当前工作区（本地调试）
#   bash scripts/deploy/live.sh --deps       # 强制重装构建依赖与生产依赖
#   bash scripts/deploy/live.sh --foreground # 容器内也前台跑（调试用；重启时会断开当前 shell）
#
# 容器内相关路径：
#   /shared/repo/stella-ts          仓库（宿主 /opt/stella/shared/repo/stella-ts）
#   /shared/logs/deploy-*.log       部署日志
#   /shared/run/deploy-status.json  最近一次部署状态
#   /shared/backups/<时间>/         部署前的 /app 产物备份（保留最近 3 份）
set -Eeuo pipefail

SCRIPT_PATH=$(readlink -f "${BASH_SOURCE[0]}")
SCRIPT_DIR=$(cd "$(dirname "$SCRIPT_PATH")" && pwd)
REPO_DIR=${STELLA_REPO_DIR:-$(cd "$SCRIPT_DIR/../.." && pwd)}

IN_CONTAINER=0
if [ -f /.dockerenv ]; then IN_CONTAINER=1; fi
if [ "$IN_CONTAINER" = 1 ]; then
	DEFAULT_SHARED=/shared
else
	DEFAULT_SHARED=/opt/stella/shared
fi
SHARED_DIR=${STELLA_SHARED_DIR:-$DEFAULT_SHARED}
SHARED_DIR=${SHARED_DIR%/}
APP_DIR=${STELLA_APP_DIR:-/app}
CONTAINER=${STELLA_CONTAINER:-stella}
RUN_DIR="$SHARED_DIR/run"
LOG_DIR="$SHARED_DIR/logs"
BACKUP_DIR="$SHARED_DIR/backups"
STATUS_FILE="$RUN_DIR/deploy-status.json"

PULL=1
DEPS=0
FOREGROUND=0
WORKER=0
for arg in "$@"; do
	case "$arg" in
		--no-pull) PULL=0 ;;
		--deps) DEPS=1 ;;
		--foreground) FOREGROUND=1 ;;
		--worker) WORKER=1 ;;
		-h | --help)
			sed -n '2,22p' "$SCRIPT_PATH"
			exit 0
			;;
		*)
			echo "未知参数：$arg" >&2
			exit 2
			;;
	esac
done

# 宿主机模式：统一转进容器执行，凭据与构建环境都只在容器里。
if [ "$IN_CONTAINER" = 0 ] && [ "$WORKER" = 0 ]; then
	case "$REPO_DIR/" in
		"$SHARED_DIR"/*) ;;
		*)
			echo "宿主机运行要求仓库位于 $SHARED_DIR 下，当前是 $REPO_DIR" >&2
			exit 2
			;;
	esac
	[ -f "$REPO_DIR/scripts/deploy/live.sh" ] || {
		echo "找不到 $REPO_DIR/scripts/deploy/live.sh" >&2
		exit 2
	}
	REL=${REPO_DIR#"$SHARED_DIR"/}
	CONTAINER_SCRIPT="/shared/$REL/scripts/deploy/live.sh"
	if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)" != "true" ]; then
		echo "容器 $CONTAINER 未运行，尝试 docker start…"
		docker start "$CONTAINER" >/dev/null || {
			echo "启动容器失败，先看 docker logs $CONTAINER" >&2
			exit 1
		}
		sleep 3
	fi
	args=(--foreground)
	[ "$PULL" = 0 ] && args+=(--no-pull)
	[ "$DEPS" = 1 ] && args+=(--deps)
	exec docker exec "$CONTAINER" bash "$CONTAINER_SCRIPT" "${args[@]}"
fi

# 容器内默认自分离：让部署进程脱离当前 shell / node 的进程树。
if [ "$WORKER" = 0 ] && [ "$FOREGROUND" = 0 ]; then
	mkdir -p "$RUN_DIR" "$LOG_DIR" "$BACKUP_DIR"
	# 先在启动器里拿锁：状态先写成 running，再把锁交给 setsid 子进程继承。
	# 这样调用方立刻读状态不会读到上一次的 success；并发启动也会在这里被挡住。
	exec 9>"$RUN_DIR/deploy.lock"
	if ! flock -n 9; then
		echo "已有部署在运行；锁文件：$RUN_DIR/deploy.lock" >&2
		exit 3
	fi
	LOG="$LOG_DIR/deploy-$(date +%Y%m%d-%H%M%S).log"
	if command -v jq >/dev/null 2>&1; then
		jq -n 			--arg started "$(date -Iseconds)" 			--arg log "$LOG" 			'{state:"running",step:"queued",startedAt:$started,finishedAt:null,commit:"",previousCommit:"",log:$log,error:""}' 			>"$STATUS_FILE.tmp" && mv "$STATUS_FILE.tmp" "$STATUS_FILE"
	fi
	worker_args=(--worker)
	[ "$PULL" = 0 ] && worker_args+=(--no-pull)
	[ "$DEPS" = 1 ] && worker_args+=(--deps)
	export STELLA_DEPLOY_LOCK_HELD=1
	export STELLA_DEPLOY_LOG="$LOG"
	if command -v setsid >/dev/null 2>&1; then
		setsid bash "$SCRIPT_PATH" "${worker_args[@]}" </dev/null >>"$LOG" 2>&1 &
	else
		nohup bash "$SCRIPT_PATH" "${worker_args[@]}" </dev/null >>"$LOG" 2>&1 &
	fi
	echo "部署已在后台启动。"
	echo "日志：$LOG"
	echo "状态：$STATUS_FILE"
	echo "查看进度：tail -f $LOG"
	exit 0
fi

# ---------- worker：以下逻辑在独立会话中运行 ----------

export GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND=${GIT_SSH_COMMAND:-"ssh -o BatchMode=yes"}

mkdir -p "$RUN_DIR" "$LOG_DIR" "$BACKUP_DIR"
if [ "${STELLA_DEPLOY_LOCK_HELD:-0}" != "1" ]; then
	exec 9>"$RUN_DIR/deploy.lock"
	if ! flock -n 9; then
		echo "已有部署在运行；锁文件：$RUN_DIR/deploy.lock" >&2
		exit 3
	fi
fi

# 上次部署被强制中断时，可能只完成了 rename 的一半；先把还在 .old 的旧产物放回去。
recover_interrupted() {
	local rel
	for rel in server/dist web/dist skills; do
		if [ ! -e "$APP_DIR/$rel" ] && [ -e "$APP_DIR/$rel.old" ]; then
			echo "恢复中断部署留下的 $rel.old"
			mv "$APP_DIR/$rel.old" "$APP_DIR/$rel"
		fi
	done
	for rel in package.json package-lock.json; do
		if [ ! -e "$APP_DIR/$rel" ] && [ -e "$APP_DIR/$rel.old" ]; then
			echo "恢复中断部署留下的 $rel.old"
			mv "$APP_DIR/$rel.old" "$APP_DIR/$rel"
		fi
	done
	if [ ! -d "$APP_DIR/node_modules" ] && [ -d "$APP_DIR/node_modules.old" ]; then
		echo "恢复中断部署留下的 node_modules.old"
		mv "$APP_DIR/node_modules.old" "$APP_DIR/node_modules"
	fi
}
recover_interrupted

LOG_FILE=${STELLA_DEPLOY_LOG:-foreground}
STATE=running
STEP=init
ERROR=""
STARTED_AT=$(date -Iseconds)
PREVIOUS_COMMIT=""
COMMIT=""
APPLIED=0
SUCCESS=0
BACKUP_PATH=""
NEED_PROD_DEPS=0
LOCK_HASH=""

# 端口优先取当前进程环境，其次读入口复制到 /app 的 .env。
PORT=${STELLA_PORT:-}
if [ -z "$PORT" ] && [ -f "$APP_DIR/.env" ]; then
	PORT=$(sed -n 's/^STELLA_PORT=//p' "$APP_DIR/.env" 2>/dev/null | tail -1)
fi
PORT=${PORT:-5810}

write_status() {
	local tmp="$STATUS_FILE.tmp"
	local finished=""
	[ "$STATE" = running ] || finished=$(date -Iseconds)
	if command -v jq >/dev/null 2>&1; then
		jq -n \
			--arg state "$STATE" \
			--arg step "$STEP" \
			--arg started "$STARTED_AT" \
			--arg finished "$finished" \
			--arg commit "$COMMIT" \
			--arg previous "$PREVIOUS_COMMIT" \
			--arg log "$LOG_FILE" \
			--arg error "$ERROR" \
			'{
				state: $state,
				step: $step,
				startedAt: $started,
				finishedAt: (if $finished == "" then null else $finished end),
				commit: $commit,
				previousCommit: $previous,
				log: $log,
				error: $error
			}' >"$tmp" && mv "$tmp" "$STATUS_FILE"
	else
		printf '{"state":"%s","step":"%s","startedAt":"%s","finishedAt":%s,"commit":"%s","previousCommit":"%s","log":"%s","error":"%s"}\n' \
			"$STATE" "$STEP" "$STARTED_AT" \
			"$([ "$STATE" = running ] && echo null || printf '"%s"' "$finished")" \
			"$COMMIT" "$PREVIOUS_COMMIT" "$LOG_FILE" "$ERROR" >"$tmp" && mv "$tmp" "$STATUS_FILE"
	fi
}

step() {
	STEP=$1
	echo
	echo "==> $STEP"
	write_status
}

fail() {
	ERROR="$*"
	echo "失败：$*" >&2
	exit 1
}

wait_health() {
	local tries=${1:-60} i body
	for ((i = 1; i <= tries; i++)); do
		if body=$(curl -fsS --max-time 3 "http://127.0.0.1:$PORT/api/health" 2>/dev/null); then
			echo "health: $body"
			return 0
		fi
		sleep 1
	done
	return 1
}

restart_node() {
	local old_pid new_pid i pid1
	pid1=$(tr '\0' ' ' </proc/1/cmdline 2>/dev/null || true)
	case "$pid1" in
		*docker-entrypoint.sh*) ;;
		*)
			echo "警告：PID1 不是 docker-entrypoint.sh（$pid1），重启后可能不会自动拉起" >&2
			;;
	esac
	old_pid=$(pgrep -f 'node server/dist/main.js' | head -1 || true)
	if [ -z "$old_pid" ]; then
		echo "当前没有 node server/dist/main.js，等待入口守护拉起"
		return 0
	fi
	kill -TERM "$old_pid" 2>/dev/null || true
	for ((i = 1; i <= 30; i++)); do
		new_pid=$(pgrep -f 'node server/dist/main.js' | head -1 || true)
		if [ -n "$new_pid" ] && [ "$new_pid" != "$old_pid" ]; then
			echo "node 已重启：$old_pid -> $new_pid"
			return 0
		fi
		sleep 1
	done
	echo "node 未在 30 秒内重启（旧 PID $old_pid）" >&2
	return 1
}

swap_dir() {
	local src=$1 dst=$2
	rm -rf "${dst}.new"
	cp -a "$src" "${dst}.new" || return 1
	rm -rf "${dst}.old"
	if [ -e "$dst" ]; then mv "$dst" "${dst}.old" || return 1; fi
	mv "${dst}.new" "$dst"
}

swap_file() {
	local src=$1 dst=$2
	rm -f "${dst}.new"
	cp -a "$src" "${dst}.new" || return 1
	rm -f "${dst}.old"
	if [ -e "$dst" ]; then mv "$dst" "${dst}.old" || return 1; fi
	mv "${dst}.new" "$dst"
}

restore_path() {
	local src=$1 dst=$2
	[ -e "$src" ] || return 0
	rm -rf "$dst"
	cp -a "$src" "$dst"
}

rollback() {
	set +e
	echo
	echo "==> 回滚到部署前版本"
	if [ -n "$BACKUP_PATH" ] && [ -d "$BACKUP_PATH" ]; then
		restore_path "$BACKUP_PATH/server-dist" "$APP_DIR/server/dist"
		restore_path "$BACKUP_PATH/web-dist" "$APP_DIR/web/dist"
		restore_path "$BACKUP_PATH/skills" "$APP_DIR/skills"
		restore_path "$BACKUP_PATH/package.json" "$APP_DIR/package.json"
		restore_path "$BACKUP_PATH/package-lock.json" "$APP_DIR/package-lock.json"
		restore_path "$BACKUP_PATH/server-package.json" "$APP_DIR/server/package.json"
	fi
	if [ -d "$APP_DIR/node_modules.old" ]; then
		rm -rf "$APP_DIR/node_modules"
		mv "$APP_DIR/node_modules.old" "$APP_DIR/node_modules"
	fi
	restart_node
	wait_health 60 || true
}

on_exit() {
	local code=$?
	set +e
	if [ "$SUCCESS" = 1 ]; then
		return 0
	fi
	if [ "$APPLIED" = 1 ]; then
		rollback
	fi
	STATE=failed
	[ -n "$ERROR" ] || ERROR="部署失败（退出码 $code，见 $LOG_FILE）"
	write_status
	exit "$code"
}
trap on_exit EXIT

cd "$REPO_DIR" || fail "进不去仓库目录：$REPO_DIR"
[ -d .git ] || fail "$REPO_DIR 不是 git 仓库；先运行 scripts/deploy/setup-github.sh"

step "git pull"
PREVIOUS_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "")
if [ "$PULL" = 1 ]; then
	dirty=$(git status --porcelain --untracked-files=no)
	[ -z "$dirty" ] || fail "有未提交的已跟踪改动；先提交/推送，或用 --no-pull 部署当前工作区"
	branch=$(git rev-parse --abbrev-ref HEAD)
	[ "$branch" != "HEAD" ] || fail "当前是 detached HEAD，先切回分支"
	git fetch --prune origin || fail "git fetch 失败；检查 gh auth status / 网络"
	git merge --ff-only "origin/$branch" || fail "无法快进合并 origin/$branch；先在服务器上处理分叉"
fi
COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "")
write_status
echo "提交：${PREVIOUS_COMMIT:-?} -> ${COMMIT:-?}"

step "检查构建依赖"
if [ "$DEPS" = 1 ] || [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
	echo "npm ci（含开发依赖）"
	npm ci --no-audit --no-fund || fail "npm ci 失败"
else
	echo "package-lock.json 未变，跳过 npm ci"
fi

step "构建 server / web"
npm run build || fail "npm run build 失败"
[ -f server/dist/main.js ] || fail "缺少 server/dist/main.js"
[ -d web/dist ] || fail "缺少 web/dist"
[ -d skills ] || fail "缺少 skills"

step "准备生产依赖"
LOCK_HASH=$(sha256sum package-lock.json | awk '{print $1}')
STAMP="$RUN_DIR/app-deps.sha256"
if [ "$DEPS" = 1 ] || [ ! -d "$APP_DIR/node_modules" ] || [ ! -f "$STAMP" ] || [ "$(cat "$STAMP" 2>/dev/null)" != "$LOCK_HASH" ]; then
	NEED_PROD_DEPS=1
fi
TS=$(date +%Y%m%d-%H%M%S)
DEPLOY_TMP="$APP_DIR/.deploy"
rm -rf "$DEPLOY_TMP"
mkdir -p "$DEPLOY_TMP"
if [ "$NEED_PROD_DEPS" = 1 ]; then
	DEPS_STAGE="$DEPLOY_TMP/deps-$TS"
	mkdir -p "$DEPS_STAGE/server" "$DEPS_STAGE/web" "$DEPS_STAGE/mobile" "$DEPS_STAGE/packages/protocol"
	cp package.json package-lock.json "$DEPS_STAGE"/
	cp server/package.json "$DEPS_STAGE/server/"
	cp web/package.json "$DEPS_STAGE/web/"
	cp mobile/package.json "$DEPS_STAGE/mobile/"
	cp packages/protocol/package.json "$DEPS_STAGE/packages/protocol/"
	(cd "$DEPS_STAGE" && npm ci --omit=dev --no-audit --no-fund) || fail "生产依赖安装失败"
	[ -d "$DEPS_STAGE/node_modules" ] || fail "生产依赖 staging 没有生成 node_modules"
	echo "生产依赖已 staging"
else
	echo "生产依赖未变，跳过安装"
fi

step "stage 构建产物"
STAGE="$DEPLOY_TMP/stage-$TS"
mkdir -p "$STAGE"
cp -a server/dist "$STAGE/server-dist"
cp -a web/dist "$STAGE/web-dist"
cp -a skills "$STAGE/skills"
cp package.json package-lock.json "$STAGE/"
cp server/package.json "$STAGE/server-package.json"

step "备份 /app 当前产物"
BACKUP_PATH="$BACKUP_DIR/$TS"
mkdir -p "$BACKUP_PATH"
[ -e "$APP_DIR/server/dist" ] && cp -a "$APP_DIR/server/dist" "$BACKUP_PATH/server-dist"
[ -e "$APP_DIR/web/dist" ] && cp -a "$APP_DIR/web/dist" "$BACKUP_PATH/web-dist"
[ -e "$APP_DIR/skills" ] && cp -a "$APP_DIR/skills" "$BACKUP_PATH/skills"
[ -e "$APP_DIR/package.json" ] && cp -a "$APP_DIR/package.json" "$BACKUP_PATH/package.json"
[ -e "$APP_DIR/package-lock.json" ] && cp -a "$APP_DIR/package-lock.json" "$BACKUP_PATH/package-lock.json"
[ -e "$APP_DIR/server/package.json" ] && cp -a "$APP_DIR/server/package.json" "$BACKUP_PATH/server-package.json"
echo "备份：$BACKUP_PATH"

step "替换 /app 产物"
APPLIED=1
if [ "$NEED_PROD_DEPS" = 1 ]; then
	rm -rf "$APP_DIR/node_modules.old"
	if [ -e "$APP_DIR/node_modules" ]; then
		mv "$APP_DIR/node_modules" "$APP_DIR/node_modules.old" || fail "移动旧 node_modules 失败"
	fi
	mv "$DEPS_STAGE/node_modules" "$APP_DIR/node_modules" || fail "换入新 node_modules 失败"
	printf '%s\n' "$LOCK_HASH" >"$STAMP"
fi
swap_dir "$STAGE/server-dist" "$APP_DIR/server/dist" || fail "替换 server/dist 失败"
swap_dir "$STAGE/web-dist" "$APP_DIR/web/dist" || fail "替换 web/dist 失败"
swap_dir "$STAGE/skills" "$APP_DIR/skills" || fail "替换 skills 失败"
swap_file "$STAGE/package.json" "$APP_DIR/package.json" || fail "替换 package.json 失败"
swap_file "$STAGE/package-lock.json" "$APP_DIR/package-lock.json" || fail "替换 package-lock.json 失败"
# 工作区清单也要换：/app 里 `npm ci` 会连 server/package.json 一起校验锁文件。
swap_file "$STAGE/server-package.json" "$APP_DIR/server/package.json" || fail "替换 server/package.json 失败"

step "重启 node"
restart_node || fail "node 未按预期重启"

step "健康检查"
wait_health 60 || fail "健康检查失败（http://127.0.0.1:$PORT/api/health）"

SUCCESS=1
STATE=success
STEP=done
write_status
echo
echo "==> 清理"
set +e
rm -rf "$APP_DIR/server/dist.old" "$APP_DIR/web/dist.old" "$APP_DIR/skills.old"
rm -f "$APP_DIR/package.json.old" "$APP_DIR/package-lock.json.old"
rm -rf "$APP_DIR/node_modules.old"
rm -rf "$DEPLOY_TMP"
ls -1dt "$BACKUP_DIR"/* 2>/dev/null | tail -n +4 | xargs -r rm -rf
set -e
echo
echo "部署完成：${PREVIOUS_COMMIT:-?} -> ${COMMIT:-?}"
echo "状态：$STATUS_FILE"
echo "日志：$LOG_FILE"
