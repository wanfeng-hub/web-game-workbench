#!/bin/sh
# 自由迭代需求：助手对接线上工作台的命令行入口
#
# 用法（自动加载仓库根目录 .env 中的 PUBLIC_BASE_URL / UPDATE_TOKEN）：
#   sh scripts/requests.sh list                      列出全部需求（含状态 / 实现说明）
#   sh scripts/requests.sh prompt                    输出可直接粘进对话的「改进：①…②…」指令
#   sh scripts/requests.sh add <game> <layer> "需求原文"
#   sh scripts/requests.sh doing <id> ["说明"]
#   sh scripts/requests.sh review <id> "实现说明（怎么检验）" [版本号]   候选已生成，等管理员检验确认
#   sh scripts/requests.sh confirm <id>              管理员确认采用：待检验 → 已实现
#   sh scripts/requests.sh reopen <id> ["退回原因"]   管理员退回 / 助手退回：回到待实现
#   sh scripts/requests.sh done <id> "实现说明" [版本号]   直接标为已实现（仅无需检验时使用）
#   sh scripts/requests.sh reject <id> ["原因"]
#   sh scripts/requests.sh drop <id>                  删除需求
#
# game：* 或 gomoku/connect4/tictactoe/reversi/snake
# layer：any/logic/art/music/fx/gameplay/ui
#
# 工作流：用户在创作区「💬 自由迭代」提需求 → 定时助手/本脚本 list/prompt 拉取 → 改代码、
# 测试、提交、sh scripts/publish.sh 发布 → review <id> "说明" <版本> 回填为待检验 →
# 管理员在页面预览后点「确认采用」→ confirm（或页面自动调用）标为已实现。
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if [ -f "$ROOT/.env" ]; then
  set -a
  . "$ROOT/.env"
  set +a
fi

BASE="${PUBLIC_BASE_URL:-}"
BASE="${BASE%/}"
TOKEN="${UPDATE_TOKEN:-}"
if [ -z "$BASE" ]; then
  echo "[requests] 缺少 PUBLIC_BASE_URL（可在 .env 配置）" >&2
  exit 1
fi

CMD="${1:-list}"
shift || true

call() {
  METHOD="$1"; PATHNAME="$2"; BODY="${3:-}"
  TMP="/tmp/wb-req-$$.json"
  trap 'rm -f "$TMP"' EXIT INT TERM
  if [ "$METHOD" = "GET" ]; then
    CODE="$(curl -sS -m 15 -o "$TMP" -w '%{http_code}' -H "x-update-token: $TOKEN" "$BASE$PATHNAME")"
  else
    CODE="$(curl -sS -m 15 -o "$TMP" -w '%{http_code}' -X POST \
      -H 'Content-Type: application/json' -H "x-update-token: $TOKEN" \
      --data-binary "$BODY" "$BASE$PATHNAME")"
  fi
  if [ "$CODE" != "200" ]; then
    echo "[requests] HTTP $CODE（令牌是否正确？）" >&2
    cat "$TMP" >&2 || true
    echo >&2
    exit 1
  fi
}

json_body() {
  # 用 node 生成 JSON，避免 shell 转义问题
  node -e '
    const args = process.argv.slice(1);
    const o = {};
    for (let i = 0; i + 1 < args.length; i += 2) o[args[i]] = args[i + 1];
    process.stdout.write(JSON.stringify(o));
  ' "$@"
}

case "$CMD" in
  list)
    call GET /api/studio/requests
    node -e '
      const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const s = d.stats || {};
      console.log(`需求 ${s.total || 0} 条：待实现 ${s.pending || 0} · 实现中 ${s.doing || 0} · 待检验 ${s.review || 0} · 已实现 ${s.done || 0} · 已搁置 ${s.rejected || 0}`);
      for (const r of d.requests || []) {
        console.log(`\n[${r.status}] ${r.id}  ${r.game} · ${r.layer}  ${new Date(r.createdAt).toLocaleString("zh-CN")}`);
        console.log(`  ${r.text}`);
        if (r.feedback) console.log(`  ↩ 退回意见：${r.feedback}`);
        if (r.note || r.version) console.log(`  ↳ 助手${r.version ? " · " + r.version : ""}：${r.note || ""}`);
      }
    ' "/tmp/wb-req-$$.json"
    ;;
  prompt)
    call GET /api/studio/requests/prompt
    node -e '
      const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      process.stdout.write(d.prompt ? d.prompt + "\n" : "（当前没有待实现的需求）\n");
    ' "/tmp/wb-req-$$.json"
    ;;
  add)
    GAME="${1:-*}"; LAYER="${2:-any}"; TEXT="${3:-}"
    if [ -z "$TEXT" ]; then echo "[requests] 用法：add <game> <layer> \"需求原文\"" >&2; exit 1; fi
    call POST /api/studio/requests "$(json_body game "$GAME" layer "$LAYER" text "$TEXT")"
    echo "[requests] 已提交需求：" && cat "/tmp/wb-req-$$.json" && echo
    ;;
  doing|review|confirm|done|reopen|reject|drop)
    ID="${1:-}"
    if [ -z "$ID" ]; then echo "[requests] 缺少需求 id（先执行 list）" >&2; exit 1; fi
    case "$CMD" in
      doing)   call POST /api/studio/requests/update "$(json_body id "$ID" status doing note "${2:-}")" ;;
      review)  call POST /api/studio/requests/update "$(json_body id "$ID" status review note "${2:-候选已生成，请检验}" version "${3:-}")" ;;
      confirm) call POST /api/studio/requests/confirm "$(json_body id "$ID")" ;;
      done)    call POST /api/studio/requests/update "$(json_body id "$ID" status done note "${2:-已实现并发布，刷新页面即可体验。}" version "${3:-}")" ;;
      reopen)  call POST /api/studio/requests/reopen "$(json_body id "$ID" reason "${2:-}")" ;;
      reject)  call POST /api/studio/requests/update "$(json_body id "$ID" status rejected note "${2:-}")" ;;
      drop)    call POST /api/studio/requests/remove "$(json_body id "$ID")" ;;
    esac
    echo "[requests] $CMD $ID 完成：" && cat "/tmp/wb-req-$$.json" && echo
    ;;
  *)
    echo "[requests] 未知命令：$CMD" >&2
    exit 1
    ;;
esac
