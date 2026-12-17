#!/bin/sh
# 幂等启动脚本（容器 / 本地通用）
# - 首次启动：clone 仓库到 APP_DIR
# - 再次启动：复用 APP_DIR/.git 拉取最新代码（失败时回退到磁盘现有版本）
# - 安装生产依赖，开启 AUTO_UPDATE=1，exec 让 node 成为 PID 1（K8s 可正确拉起/重启）
#
# 环境变量：
#   REPO_URL    公开仓库地址，如 https://github.com/<owner>/<repo>.git（不设则使用镜像内置源码）
#   BRANCH      分支，默认 main
#   APP_DIR     代码目录，默认 /app
#   PORT        监听端口，默认 3000
#   AUTO_UPDATE 1 开启在线自更新（默认 1），0 关闭
set -eu

APP_DIR="${APP_DIR:-/app}"
BRANCH="${BRANCH:-main}"
REPO_URL="${REPO_URL:-}"
PORT="${PORT:-3000}"
AUTO_UPDATE="${AUTO_UPDATE:-1}"

case "$APP_DIR" in
  ""|"/"|"."|"..")
    echo "[start] APP_DIR 不安全：$APP_DIR" >&2
    exit 1
    ;;
esac

if [ -n "$REPO_URL" ]; then
  if [ -d "$APP_DIR/.git" ]; then
    cd "$APP_DIR"
    echo "[start] 拉取最新代码：$BRANCH"
    if git fetch --depth 1 origin "$BRANCH" && git reset --hard FETCH_HEAD; then
      :
    else
      echo "[start] 拉取失败，继续使用磁盘现有版本" >&2
    fi
  else
    echo "[start] 首次启动，克隆 $REPO_URL ($BRANCH) → $APP_DIR"
    rm -rf "$APP_DIR"
    git clone --depth 1 -b "$BRANCH" "$REPO_URL" "$APP_DIR"
    cd "$APP_DIR"
  fi
else
  if [ ! -f "$APP_DIR/package.json" ] || [ ! -d "$APP_DIR/server" ]; then
    echo "[start] 缺少 REPO_URL，且 $APP_DIR 下没有可用源码" >&2
    exit 1
  fi
  cd "$APP_DIR"
  echo "[start] 未设置 REPO_URL，使用镜像内置源码"
fi

echo "[start] 安装生产依赖"
npm install --omit=dev --no-audit --no-fund

export NODE_ENV="${NODE_ENV:-production}"
export PORT
export AUTO_UPDATE
export REPO_DIR="$APP_DIR"
export BRANCH
# 公开仓库用干净的 https 地址，凭据绝不写入仓库配置
if [ -n "$REPO_URL" ]; then
  export REPO_URL
fi

echo "[start] 启动服务：PORT=$PORT AUTO_UPDATE=$AUTO_UPDATE BRANCH=$BRANCH"
exec node server/index.js
