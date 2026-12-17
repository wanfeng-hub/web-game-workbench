#!/bin/sh
# 直接对接 GitHub API：校验身份 → 必要时建公开仓库 → 提交并推送 main → 保持 remote 无凭据
# 幂等：仓库已存在会跳过创建，可反复运行（每轮改进都复用它推送）
#
# 用法：
#   GH_TOKEN=<GitHub PAT> sh scripts/github-setup.sh [owner/repo]
#   GH_TOKEN=... sh scripts/github-setup.sh <repo>          # owner = 当前令牌对应账号
#   GH_TOKEN=... sh scripts/github-setup.sh                 # 默认 <login>/web-game-workbench
#
# 环境变量：
#   GH_TOKEN         必填，GitHub 个人访问令牌（需 repo 权限；经典 PAT 勾选 public_repo/repo）
#   REPO_NAME        未传 owner/repo 时的默认仓库名，默认 web-game-workbench
#   COMMIT_MSG       本次提交信息，默认 "chore: publish web-game-workbench"
#   GH_API           API 地址覆盖，默认 https://api.github.com
#   GH_WEB           网页地址覆盖，默认 https://github.com
#
# 凭据只通过环境变量 + 单次请求头传递，不写入仓库文件，remote 始终为无凭据 https 地址。
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [ -z "${GH_TOKEN:-}" ]; then
  echo "[github-setup] 缺少 GH_TOKEN。用法：GH_TOKEN=<PAT> sh scripts/github-setup.sh [owner/repo]" >&2
  exit 2
fi

API="${GH_API:-https://api.github.com}"
WEB="${GH_WEB:-https://github.com}"
REPO_ARG="${1:-}"
REPO_NAME_DEFAULT="${REPO_NAME:-web-game-workbench}"
BRANCH="main"

TMP_BODY="/tmp/wb-gh-$$.json"
: > "$TMP_BODY"
trap 'rm -f "$TMP_BODY"' EXIT INT TERM

json_get() {
  # 用法：json_get key1 key2 ... < body.json
  node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try {
        let v = JSON.parse(s);
        for (const k of process.argv.slice(1)) v = v == null ? v : v[k];
        if (v !== undefined && v !== null) process.stdout.write(typeof v === "object" ? JSON.stringify(v) : String(v));
      } catch (e) {}
    });
  ' "$@"
}

api() {
  # 用法：code=$(api METHOD PATH [JSON_BODY])；响应体写入 $TMP_BODY
  _method="$1"; _path="$2"; _body="${3:-}"
  if [ -n "$_body" ]; then
    _out="$(curl -sS -m 30 -o "$TMP_BODY" -w '%{http_code}' -X "$_method" \
      -H "Authorization: Bearer $GH_TOKEN" \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      -H "Content-Type: application/json" \
      -d "$_body" "$API$_path" || true)"
  else
    _out="$(curl -sS -m 30 -o "$TMP_BODY" -w '%{http_code}' -X "$_method" \
      -H "Authorization: Bearer $GH_TOKEN" \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      "$API$_path" || true)"
  fi
  _code="$(printf '%s' "$_out" | tr -dc '0-9' | tail -c 3)"
  if [ -z "$_code" ]; then _code="000"; fi
  echo "$_code"
}

api_retry() {
  # 网络抖动（000 / 5xx）重试 3 次
  _try=1
  while :; do
    _code="$(api "$1" "$2" "${3:-}")"
    case "$_code" in
      000|502|503|504) if [ "$_try" -lt 3 ]; then _try=$((_try + 1)); sleep 2; continue; fi ;;
    esac
    echo "$_code"
    return 0
  done
}

# ---------- 1. 校验身份 ----------
echo "[github-setup] 1/5 校验 GitHub 令牌…"
CODE="$(api_retry GET /user)"
if [ "$CODE" != "200" ]; then
  echo "[github-setup] 令牌校验失败（HTTP $CODE）：$(cat "$TMP_BODY" 2>/dev/null | head -c 300)" >&2
  echo "[github-setup] 请确认 GH_TOKEN 有效且具备 repo 权限。" >&2
  exit 1
fi
LOGIN="$(json_get login < "$TMP_BODY")"
if [ -z "$LOGIN" ]; then
  echo "[github-setup] 无法解析账号信息：$(head -c 300 "$TMP_BODY")" >&2
  exit 1
fi
echo "[github-setup] 已认证账号：$LOGIN"

# ---------- 2. 解析 owner/repo ----------
if [ -n "$REPO_ARG" ]; then
  case "$REPO_ARG" in
    */*) OWNER="${REPO_ARG%%/*}"; REPO="${REPO_ARG#*/}" ;;
    *) OWNER="$LOGIN"; REPO="$REPO_ARG" ;;
  esac
else
  OWNER="$LOGIN"
  REPO="$REPO_NAME_DEFAULT"
fi
if [ -z "$OWNER" ] || [ -z "$REPO" ]; then
  echo "[github-setup] 仓库参数不合法：$REPO_ARG" >&2
  exit 1
fi
echo "[github-setup] 目标仓库：$OWNER/$REPO"

# ---------- 3. 检查 / 创建公开仓库 ----------
echo "[github-setup] 2/5 检查仓库是否存在…"
CODE="$(api_retry GET "/repos/$OWNER/$REPO")"
if [ "$CODE" = "200" ]; then
  IS_PRIVATE="$(json_get private < "$TMP_BODY")"
  echo "[github-setup] 仓库已存在（private=$IS_PRIVATE），跳过创建"
  if [ "$IS_PRIVATE" = "true" ]; then
    echo "[github-setup] 仓库当前为私有，切换为公开（Sealos 容器需匿名 clone）…"
    CODE="$(api_retry PATCH "/repos/$OWNER/$REPO" '{"private":false}')"
    if [ "$CODE" != "200" ]; then
      echo "[github-setup] 切换公开失败（HTTP $CODE）：$(head -c 300 "$TMP_BODY")" >&2
      exit 1
    fi
  fi
elif [ "$CODE" = "404" ]; then
  echo "[github-setup] 仓库不存在，创建公开仓库…"
  BODY="$(node -e '
    const [name, desc] = process.argv.slice(1);
    process.stdout.write(JSON.stringify({
      name,
      description: desc,
      private: false,
      auto_init: false,
      has_issues: true,
      has_projects: false,
      has_wiki: false,
    }));
  ' "$REPO" "网页联机游戏工作台：匹配链接区 + 游戏创作区，多游戏插件框架")"
  if [ "$OWNER" = "$LOGIN" ]; then
    CREATE_PATH="/user/repos"
  else
    CREATE_PATH="/orgs/$OWNER/repos"
  fi
  CODE="$(api_retry POST "$CREATE_PATH" "$BODY")"
  if [ "$CODE" = "201" ] || [ "$CODE" = "422" ]; then
    echo "[github-setup] 仓库已创建（HTTP $CODE）"
  else
    echo "[github-setup] 创建仓库失败（HTTP $CODE）：$(head -c 300 "$TMP_BODY")" >&2
    exit 1
  fi
else
  echo "[github-setup] 查询仓库失败（HTTP $CODE）：$(head -c 300 "$TMP_BODY")" >&2
  exit 1
fi

# ---------- 4. 本地提交 ----------
echo "[github-setup] 3/5 准备本地 main 分支与提交…"
if [ ! -d .git ]; then
  git init -b "$BRANCH" >/dev/null
fi

CUR_BRANCH="$(git symbolic-ref --quiet --short HEAD 2>/dev/null || true)"
HAS_COMMIT=0
if git rev-parse --verify HEAD >/dev/null 2>&1; then HAS_COMMIT=1; fi
if [ -z "$CUR_BRANCH" ]; then
  git checkout -b "$BRANCH" >/dev/null 2>&1 || true
elif [ "$CUR_BRANCH" != "$BRANCH" ]; then
  if [ "$HAS_COMMIT" = "1" ]; then
    git branch -M "$BRANCH"
  else
    git checkout -b "$BRANCH" >/dev/null 2>&1 || true
  fi
fi

git add -A
GIT_NAME="$(git config user.name || true)"
GIT_EMAIL="$(git config user.email || true)"
IDENTITY=""
if [ -z "$GIT_NAME" ] || [ -z "$GIT_EMAIL" ]; then
  IDENTITY="-c user.name=web-game-workbench -c user.email=web-game-workbench@users.noreply.github.com"
fi
if ! git diff --cached --quiet; then
  # shellcheck disable=SC2086
  git $IDENTITY commit -m "${COMMIT_MSG:-chore: publish web-game-workbench}" >/dev/null
  echo "[github-setup] 已生成新提交：$(git log -1 --oneline)"
elif [ "$HAS_COMMIT" != "1" ]; then
  # shellcheck disable=SC2086
  git $IDENTITY commit --allow-empty -m "${COMMIT_MSG:-chore: publish web-game-workbench}" >/dev/null
  echo "[github-setup] 已生成初始提交：$(git log -1 --oneline)"
else
  echo "[github-setup] 工作区无新改动，使用现有提交：$(git log -1 --oneline)"
fi

# ---------- 5. 推送（凭据只走单次请求头，remote 始终干净） ----------
echo "[github-setup] 4/5 推送 main → $OWNER/$REPO…"
CLEAN_URL="$WEB/$OWNER/$REPO.git"
if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "$CLEAN_URL"
else
  git remote add origin "$CLEAN_URL"
fi
# 若旧 remote 里曾带凭据，重置为干净地址；再把任何可能残留的 userinfo 去掉
git remote set-url origin "$CLEAN_URL"

B64="$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\r\n')"
if ! git -c "http.https://github.com/.extraheader=AUTHORIZATION: basic $B64" \
     push -u origin "$BRANCH" >/dev/null 2>&1; then
  echo "[github-setup] 推送失败，重试一次…" >&2
  git -c "http.https://github.com/.extraheader=AUTHORIZATION: basic $B64" \
     push -u origin "$BRANCH"
fi
# 无论如何都确保 remote 不带凭据
git remote set-url origin "$CLEAN_URL"

# ---------- 6. 校验 ----------
echo "[github-setup] 5/5 校验远端…"
CODE="$(api_retry GET "/repos/$OWNER/$REPO")"
if [ "$CODE" = "200" ]; then
  HTML_URL="$(json_get html_url < "$TMP_BODY")"
  DEFAULT_BRANCH="$(json_get default_branch < "$TMP_BODY")"
  echo "[github-setup] ✅ 完成：$HTML_URL （默认分支：$DEFAULT_BRANCH，提交：$(git rev-parse --short HEAD)）"
  echo "[github-setup] 仓库公开地址（无凭据）：$CLEAN_URL"
else
  echo "[github-setup] 推送后校验失败（HTTP $CODE），请稍后手动查看 $WEB/$OWNER/$REPO" >&2
  exit 1
fi
