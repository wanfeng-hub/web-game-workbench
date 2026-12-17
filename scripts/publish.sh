#!/bin/sh
# 一键发布：推送 main → 触发线上自动更新 → 校验线上版本
#
# 用法：
#   sh scripts/publish.sh
#
# 环境变量（均可选）：
#   PUBLIC_BASE_URL  线上地址（如 https://xxxx.sealos.site）；不设置则只推送、不触发不校验
#   UPDATE_TOKEN     线上设置了管理员令牌时需同时提供（与容器环境变量一致）
#   GH_TOKEN         推送凭据（只通过单次请求头携带，不落盘、不写入 remote）
#   BRANCH           分支，默认 main
#   WAIT_SEC         等待线上版本更新的最长秒数，默认 90
#
# 前置：先在本地执行 npm test 并 git commit；脚本发现有未提交改动会拒绝执行。
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# 可选：自动加载仓库根目录 .env（已被 .gitignore 忽略；可放 PUBLIC_BASE_URL / UPDATE_TOKEN）
if [ -f "$ROOT/.env" ]; then
  set -a
  . "$ROOT/.env"
  set +a
fi

BRANCH="${BRANCH:-main}"
BASE="${PUBLIC_BASE_URL:-}"
WAIT_SEC="${WAIT_SEC:-90}"
BASE="${BASE%/}"

say() { echo "[publish] $*"; }

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "[publish] 当前目录不是 git 仓库" >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "[publish] 存在未提交改动，请先提交（npm test 通过后再提交）：" >&2
  git status --short >&2
  exit 1
fi

LOCAL_SHA="$(git rev-parse HEAD)"
LOCAL_SHORT="$(git rev-parse --short=7 HEAD)"
PKG_VER="$(node -p "require('./package.json').version")"
EXPECT_VER="$PKG_VER-$LOCAL_SHORT"

# ---------- 1. 推送 ----------
say "1/3 推送 $BRANCH → origin（$LOCAL_SHORT）…"
if [ -n "${GH_TOKEN:-}" ]; then
  B64="$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\r\n')"
  git -c "http.https://github.com/.extraheader=AUTHORIZATION: basic $B64" push origin "$BRANCH"
else
  git push origin "$BRANCH"
fi
say "推送完成"

if [ -z "$BASE" ]; then
  say "未设置 PUBLIC_BASE_URL，跳过线上触发与校验（仅完成推送）"
  exit 0
fi

# ---------- 2. 触发线上立即检查更新 ----------
say "2/3 触发线上更新：$BASE"
TRIG_BODY="/tmp/wb-publish-$$.json"
: > "$TRIG_BODY"
trap 'rm -f "$TRIG_BODY"' EXIT INT TERM
if [ -n "${UPDATE_TOKEN:-}" ]; then
  TRIG_CODE="$(curl -sS -m 10 -o "$TRIG_BODY" -w '%{http_code}' -X POST \
    -H "x-update-token: $UPDATE_TOKEN" "$BASE/api/admin/update" 2>/dev/null || true)"
else
  TRIG_CODE="$(curl -sS -m 10 -o "$TRIG_BODY" -w '%{http_code}' -X POST \
    "$BASE/api/admin/update" 2>/dev/null || true)"
fi
TRIG_CODE="$(printf '%s' "$TRIG_CODE" | tr -dc '0-9')"
say "触发响应 HTTP ${TRIG_CODE:-000}（服务端重启时代理可能提前断开，属正常，继续轮询版本）"

# ---------- 3. 轮询 /api/version 直到线上 commit 与本地一致 ----------
say "3/3 等待线上版本变为 $EXPECT_VER（最长 ${WAIT_SEC}s，容器每 15s 也会自行轮询）…"
DEADLINE=$(( $(date +%s) + WAIT_SEC ))
LAST_INFO=""
while :; do
  BODY="$(curl -fsS -m 5 "$BASE/api/version" 2>/dev/null || true)"
  if [ -n "$BODY" ]; then
    INFO="$(printf '%s' "$BODY" | node -e '
      let s = "";
      process.stdin.on("data", (d) => (s += d)).on("end", () => {
        try {
          const o = JSON.parse(s);
          process.stdout.write([o.version || "", o.commit || "", o.updateCount == null ? "" : o.updateCount, o.lastError || ""].join("|"));
        } catch (e) {}
      });
    ')"
    if [ -n "$INFO" ]; then
      LAST_INFO="$INFO"
      V_COMMIT="$(printf '%s' "$INFO" | cut -d'|' -f2)"
      V_VER="$(printf '%s' "$INFO" | cut -d'|' -f1)"
      V_COUNT="$(printf '%s' "$INFO" | cut -d'|' -f3)"
      if [ "$V_COMMIT" = "$LOCAL_SHA" ]; then
        say "✅ 线上已是最新版本：$V_VER（updateCount=$V_COUNT）"
        say "打开或刷新 $BASE 即可体验"
        exit 0
      fi
    fi
  fi
  NOW="$(date +%s)"
  if [ "$NOW" -ge "$DEADLINE" ]; then break; fi
  sleep 2
done

echo "[publish] 等待超时：线上尚未切换到 $EXPECT_VER" >&2
if [ -n "$LAST_INFO" ]; then
  echo "[publish] 线上最后一次响应：version=$(printf '%s' "$LAST_INFO" | cut -d'|' -f1) commit=$(printf '%s' "$LAST_INFO" | cut -d'|' -f2) updateCount=$(printf '%s' "$LAST_INFO" | cut -d'|' -f3) lastError=$(printf '%s' "$LAST_INFO" | cut -d'|' -f4)" >&2
fi
echo "[publish] 排查提示：线上是否设置 AUTO_UPDATE=1 且容器可访问 GitHub；UPDATE_TOKEN 是否与线上一致；首次从旧版本升级需在 Sealos 重启一次容器。" >&2
exit 1
