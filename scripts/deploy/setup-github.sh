#!/usr/bin/env bash
# Stella 的 GitHub 一次性配置：安装/校验 gh，登录，配置 git 凭据，克隆仓库。
#
# 在容器内运行：
#   bash /shared/bin/setup-github.sh
# 在宿主机运行（会转进容器）：
#   bash /opt/stella/shared/bin/setup-github.sh
#
# 登录方式：把 fine-grained PAT 写进宿主 /opt/stella/config/.env 的 GH_TOKEN=...，
# 本脚本只读取、不回显。登录成功后凭据落在 /root/.config/gh/hosts.yml（由 /root 映射持久化）。
#
# 可选环境变量：
#   STELLA_GITHUB_REPO   owner/stella-ts（也可写进宿主 .env；必须设置）
#   STELLA_GIT_NAME      默认 Stella
#   STELLA_GIT_EMAIL     默认 stella@localhost
#   STELLA_REPO_DIR      默认 /shared/repo/stella-ts
set -Eeuo pipefail
export GIT_TERMINAL_PROMPT=0

SCRIPT_PATH=$(readlink -f "${BASH_SOURCE[0]}")
SCRIPT_DIR=$(cd "$(dirname "$SCRIPT_PATH")" && pwd)
IN_CONTAINER=0
if [ -f /.dockerenv ]; then IN_CONTAINER=1; fi
if [ "$IN_CONTAINER" = 1 ]; then
	DEFAULT_SHARED=/shared
else
	DEFAULT_SHARED=/opt/stella/shared
fi
SHARED_DIR=${STELLA_SHARED_DIR:-$DEFAULT_SHARED}
SHARED_DIR=${SHARED_DIR%/}
CONTAINER=${STELLA_CONTAINER:-stella}

RESET=0
for arg in "$@"; do
	case "$arg" in
		--reset) RESET=1 ;;
		-h | --help)
			sed -n '2,16p' "$SCRIPT_PATH"
			exit 0
			;;
		*)
			echo "未知参数：$arg" >&2
			exit 2
			;;
	esac
done

# 宿主机模式：凭据和 HOME 都在容器里，统一进去做。
if [ "$IN_CONTAINER" = 0 ]; then
	CONTAINER_SCRIPT="/shared/bin/setup-github.sh"
	if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)" != "true" ]; then
		echo "容器 $CONTAINER 未运行" >&2
		exit 1
	fi
	args=()
	[ "$RESET" = 1 ] && args+=(--reset)
	exec docker exec "$CONTAINER" bash "$CONTAINER_SCRIPT" "${args[@]}"
fi

fail() {
	echo "失败：$*" >&2
	exit 1
}

# 从 .env 读一个值（GH_TOKEN / STELLA_GITHUB_REPO），不打印。
read_env_value() {
	local key=$1 file=$2 value
	[ -f "$file" ] || return 0
	value=$(sed -n "s/^${key}=//p" "$file" 2>/dev/null | tail -1 | tr -d '\r')
	value=${value%\"}
	value=${value#\"}
	value=${value%\'}
	value=${value#\'}
	printf '%s' "$value"
}

REPO_DIR=${STELLA_REPO_DIR:-/shared/repo/stella-ts}
SLUG=${STELLA_GITHUB_REPO:-}
[ -n "$SLUG" ] || SLUG=$(read_env_value STELLA_GITHUB_REPO /etc/stella/.env)
[ -n "$SLUG" ] || SLUG=$(read_env_value STELLA_GITHUB_REPO /app/.env)
[ -n "$SLUG" ] || fail "未设置 STELLA_GITHUB_REPO（形如 owner/stella-ts）；写进宿主 .env 或导出环境变量"
SLUG=${SLUG%.git}
case "$SLUG" in
	*/*) ;;
	*) fail "STELLA_GITHUB_REPO 应写成 owner/repo，当前是：$SLUG" ;;
esac
GIT_NAME=${STELLA_GIT_NAME:-Stella}
GIT_EMAIL=${STELLA_GIT_EMAIL:-stella@localhost}

if ! command -v gh >/dev/null 2>&1; then
	if [ -x /shared/bin/gh ]; then
		ln -sf /shared/bin/gh /usr/local/bin/gh
	else
		echo "容器里没有 gh，尝试 apt 安装…"
		apt-get update -qq && apt-get install -y --no-install-recommends gh || fail "安装 gh 失败"
		mkdir -p /shared/bin
		cp -f "$(command -v gh)" /shared/bin/gh
		ln -sf /shared/bin/gh /usr/local/bin/gh
	fi
fi
gh --version | head -1

TOKEN=${GH_TOKEN:-}
[ -n "$TOKEN" ] || TOKEN=$(read_env_value GH_TOKEN /etc/stella/.env)
[ -n "$TOKEN" ] || TOKEN=$(read_env_value GH_TOKEN /app/.env)

if [ -n "$TOKEN" ]; then
	printf '%s' "$TOKEN" | gh auth login --with-token || fail "gh 登录失败：检查 GH_TOKEN 是否有效/过期"
else
	if ! gh auth status >/dev/null 2>&1; then
		cat >&2 <<'EOF'
还没有 GitHub 凭据。任选一种：

A. fine-grained PAT（推荐，gh 与 git 共用）
   1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens
   2. Repository access 只选 stella-ts
   3. Permissions：Contents = Read and write；Metadata = Read-only；
      要改 .github/workflows 再加 Workflows = Read and write
   4. 把 token 写进宿主 /opt/stella/config/.env：GH_TOKEN=github_pat_xxx
   5. 重新执行本脚本

B. 已登录过的 gh
   在容器里执行 gh auth login 完成设备码登录后再跑本脚本。
EOF
		exit 1
	fi
fi

gh auth setup-git || fail "gh auth setup-git 失败"
# 用 PATH 里的 gh，避免镜像重建后凭据助手指向不存在的绝对路径。
git config --global credential.https://github.com.helper '!gh auth git-credential'
git config --global user.name "$GIT_NAME"
git config --global user.email "$GIT_EMAIL"
git config --global init.defaultBranch master
git config --global pull.ff only
git config --global --add safe.directory "$REPO_DIR"

echo
echo "== GitHub 认证 =="
gh auth status 2>&1 | sed 's/^/  /' || true
echo "== 仓库权限 =="
default_branch=$(gh repo view "$SLUG" --json defaultBranchRef --jq '.defaultBranchRef.name' 2>/dev/null || true)
[ -n "$default_branch" ] || fail "访问不了 $SLUG；检查 token 的仓库范围与 Contents 权限"
push=$(gh api "repos/$SLUG" --jq '.permissions.push' 2>/dev/null || echo unknown)
echo "  $SLUG：默认分支 $default_branch，push=$push"
[ "$push" = "true" ] || echo "  警告：token 没有 push 权限，只能拉取" >&2

mkdir -p "$(dirname "$REPO_DIR")"
if [ ! -d "$REPO_DIR/.git" ]; then
	echo
	echo "== 克隆仓库 =="
	git clone "https://github.com/$SLUG.git" "$REPO_DIR" || fail "git clone 失败"
else
	echo
	echo "== 更新仓库引用 =="
	if git -C "$REPO_DIR" remote get-url origin >/dev/null 2>&1; then
		git -C "$REPO_DIR" remote set-url origin "https://github.com/$SLUG.git"
	else
		git -C "$REPO_DIR" remote add origin "https://github.com/$SLUG.git"
	fi
	git -C "$REPO_DIR" fetch --prune origin || fail "git fetch 失败"
	if [ "$RESET" = 1 ]; then
		echo "  --reset：重置到 origin/$default_branch"
		git -C "$REPO_DIR" fetch origin "$default_branch"
		git -C "$REPO_DIR" checkout -B "$default_branch" "origin/$default_branch"
		git -C "$REPO_DIR" reset --hard "origin/$default_branch"
	else
		echo "  未自动合并；需要与远端一致时加 --reset（会丢弃服务器上的本地改动）"
	fi
fi

echo
git -C "$REPO_DIR" status -sb || true
echo
echo "完成。下一步："
echo "  bash $REPO_DIR/scripts/deploy/live.sh --no-pull   # 先按当前代码构建部署一次"
echo "  bash $REPO_DIR/scripts/deploy/live.sh            # 以后：git pull + 构建 + 部署 + 重启"
