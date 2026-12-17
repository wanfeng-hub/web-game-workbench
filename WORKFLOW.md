# WORKFLOW · 搭建与迭代工作流（本仓库可复用手册）

本文档把《网页联机游戏工作台 · 搭建与迭代工作流》落地为本仓库的可执行清单：阶段 0 → 4 每一步做什么、插件契约怎么扩展、线上如何做到「改完即上线，用户只需刷新网址」。

**分工约定**：用户只做「布置需求 + 一次性授权 + 提改进方向」；建仓库、推代码、建服务器、改代码、回归测试、触发线上更新全部由助手完成。凭据只走环境变量（`GH_TOKEN` / `UPDATE_TOKEN`），绝不写入仓库文件。

---

## 阶段 0 · 需求布置（不可跳过）

先让用户确认需求清单再写代码；用户不填的项给推荐值并说明理由。本仓库 v1.3.0 已确认的清单见 [CHANGELOG.md](./CHANGELOG.md#130---2026-12-17)。

可直接复制的提示词：

```
我要做一个「分享链接即可联机游玩」的网页联机游戏。先别写代码，请按下面几项让我布置需求，
我不填的项由你给出推荐值并说明理由，确认清单后再开工：
游戏类型 / 单局人数 / 胜负与规则 / 实时性 / 房间机制 / 分享形态 / 视觉风格与移动端适配 /
断线重连策略 / 后续是否扩展为多游戏工作台 / 创作区要开放哪些可调项。
```

产出：一份双方确认的需求清单（写入 `CHANGELOG.md` 或会话记录）。

---

## 阶段 1 · 基础版实现与验收

技术栈固定：Node.js 22 + Express 4 + Socket.IO 4（服务端权威）；原生 Canvas + 响应式 CSS + WebAudio（无构建步骤）。

必须能力：
1. 服务端权威校验（落子/输入、回合控制、胜负判定全在服务端）。
2. 房间：创建、6 位房号加入、快速匹配（只匹配同 `gameId`）、准备/开始、再来一局。
3. 分享链接 `?room=CODE`：打开显示邀请横幅，填昵称后自动加入。
4. 断线重连：`localStorage.wb_token`，默认 60 秒宽限期（`reconnectMs`）。
5. 基础 UI：玩家列表、回合/倒计时提示、结算浮层、连接状态。
6. 自更新就绪：`server/updater.js` + `scripts/start.sh` + `/api/version` + 前端刷新横幅。
7. 一体化集成页面：01 联机大厅 · 匹配链接区（含运行链路监控与调节）+ 02 游戏创作区（底层逻辑 / 美术资源 / 音乐音效 / 特效氛围，均支持「生成候选 → 预览/试听 → 采用替换」）。1.4.0 起访客默认只看到 01 大厅与房间对局；创作区与链路监控仅管理员通过 `/?admin=1` 输入 `UPDATE_TOKEN` 解锁后可见（服务端写入接口同样校验令牌）。
8. 多游戏插件框架：新玩法只写 `server/games/<id>.js` 并注册，房间、匹配、断线重连、热更新、创作区逻辑表单、监控统计、前端渲染与输入全部自动适配。

验收命令：

```sh
npm test                 # 端到端自测（1588 断言）
npm start &              # 本地服务
node test/browser-e2e.js # 可选：真无头浏览器 CDP 验收（169 断言、控制台零报错、1440/390 无横向溢出）
```

---

## 插件契约（阶段 1A）

### 1. 插件定义 `server/games/<id>.js`

```js
module.exports = {
  id: 'connect4',                     // 唯一标识（房间 / 配置 / 统计 / 路由都用它）
  name: '四子棋',
  family: 'turn',                     // 'turn' 回合制 | 'realtime' 实时制
  familyName: '回合制',
  view: 'grid',                       // 前端渲染器类型：'grid' | 'snake'（可继续扩展）
  tagline: '重力投放 · 四连获胜',
  desc: '……',                        // 规则说明
  tags: ['重力', '连子', '四连'],
  seatNames: ['红方', '黄方'],        // 两个座位称呼
  fields: [                           // 创作区底层逻辑表单 schema（驱动动态渲染）
    { key: 'cols', label: '列数', type: 'select', options: [{ id: 7, name: '7' }] },
    { key: 'winLength', label: '连子数（获胜所需）', type: 'select', options: [{ id: 4, name: '4 连' }] },
  ],
  presets: [{ id: 'classic', name: '经典 7×6 · 4 连', cfg: { cols: 7, rows: 6, winLength: 4, firstPlayer: 1, turnSeconds: 0 } }],
  defaults: { cols: 7, rows: 6, winLength: 4, firstPlayer: 1, turnSeconds: 0 },
  sanitize(input, base) { /* 纯函数：白名单收敛，非法/越界回退 base */ return out; },
  describe(cfg) { /* 一句话规则摘要 */ return '7×6 下落式棋盘 · 4 连获胜 · 红方先手 · 不限时'; },
  createEngine(cfg) { /* 返回引擎实例 */ return new GridGame({ ... }); },
  tickMs(cfg) { /* 仅 realtime：每 tick 毫秒数 */ return 150; },
};
```

注册：在 `server/games/index.js` 中引入并加入 `defs`；`sanitizeCfg / engineFor / catalog / getDef` 自动生效。`fields[].options` 的 `id` 保持与 `defaults` 同类型（数字或字符串），`sanitize` 要把值收敛回 options 白名单。

### 2. 引擎契约

引擎实例需实现：`move(player, mv)` 返回 `{ ok, error?, win?, draw?, passed? }`；`snapshot()` 返回深拷贝快照；网格类另有 `legalMoves(player)`。

快照公共字段：`kind`、`cols`、`rows`、`size`（正方形时=边长，否则 0）、`current`、`winner`（0 未分 / 1 / 2 / 3 平局或双亡）、`moveCount`、`lastMove`、`winLine`、`firstPlayer`。结束时不切换 `current`（保持最后行动方）。

- `kind: 'grid'` 追加：`winLength`、`gravity`、`board`（`board[y][x]`）、`variant: 'reversi'`、`counts`、`legal`、`passed`。
- `kind: 'snake'` 追加：`snakes: [{ color, dir, dirName, nextDir, alive, score, body }]`、`food`、`wrap`、`speedMs`、`tickMs`、`eatSeq`、`lastEat`、`winnerReason`、`winType`。

### 3. 两族在服务端的调度（`server/rooms.js`）

- 每个房间保存 `turnSeq` 与状态守卫；tick 与计时器回调都要检查 `room.status === 'playing'` 且 `turnSeq` 未过期，防止旧定时器污染重开后的对局。
- 回合制：`turnDeadline` + 每手限时（`turnSeconds>0`）到点由服务端自动落子并广播 `turn-timeout`。
- 实时制：按 `tickMs(cfg)` 用 `setInterval` 推进引擎 `tick()` 并广播快照；`_clearTimers` 在重开/结束/解散时清理全部计时器。
- 规则热更新：`applyLogic(gameId)` 只重开该 `gameId` 的「等待中」房间（`'*'` 为全部）；对局中的房间不打断。`POST /api/studio/reset {category:'logic', game}` 后同样调用 `applyLogic`。
- 公共视图 `publicRoom()` 带 `gameId / gameName / family / view / summary`，`players[i].label = seatNames[i]`；未知游戏返回 `{ ok:false, error:'未知的游戏类型：…' }`。

### 4. 前端如何自动适配

- 选卡：`localStorage.wb_game` 记忆选中游戏；游戏卡片渲染 `name / 徽章 / 简介 / 当前规则摘要`。
- 创作区底层逻辑：`#logicGameTabs`（游戏页签）+ `#logicFields`（按 `fields` schema 动态生成）+ `#logicPresets`（预设按钮）+ `#logicSummary`（`describe` 结果）；`select` 变更即 `POST /api/studio/logic {game, [key]: value}`。
- 棋盘：按 `room.game.kind` 在 `drawBoard` 分发 `drawGrid` / `drawSnake`。`grid` 点击画布落子（交叉点取整；格子布局取 floor；`gravity` 只传 `{ x }`）；`snake` 用方向键/WASD/屏幕方向键 `#snakePad` 发 `{ dir }`。贪吃蛇画面由 `public/snake-art.js`（`window.SnakeArt.drawScene`）绘制：蛇身按路径 + 元素造型（金=锭甲刃片、木=藤蔓叶片、水=流动水带、火=焰带火舌、土=咬合磐岩），并统一叠加拖尾残影与流光彗星；`/snake-art.js` 在 `client.js` / `requests.js` 之前加载。新增/调整元素皮肤只需改 `server/games/snake.js` 的 `SKINS` 调色板与 `snake-art.js` 对应元素绘制函数，待检验预览 `SnakeArt.drawTile` 自动同步。
- 动效：按 `moveCount` 增量触发落子特效与 `move` 音效；蛇按 `eatSeq` 增量触发吃果特效与 `eat` 音效；`winner` 首次出现触发胜利/失败特效与音效。
- 监控：`GET /api/ops` 带 `games:[{id,name,family,rooms}]`、活跃房间（游戏名 · 玩家 · 规则摘要 · 手数）、`chain.{source,runtime,live}` 三段链路；前端每 3s 轮询并支持 `/api/admin/*` 调节。

### 5. 新增一种游戏类型（清单）

1. 新建 `server/games/<id>.js`：导出 `def` + 引擎类（照抄 `snake.js` 或 `grid.js` 骨架）。回合制网格类优先复用 `GridGame`（`size/cols/rows/winLength/gravity/firstPlayer/variant`）。
2. 在 `server/games/index.js` 的 `defs` 里注册；需要新 `view` 时在 `public/client.js` 的 `drawBoard`、输入处理处加分支，在 `public/index.html` / `public/style.css` 加对应提示或控件。
3. 写单测：`test/simulate.js` 增加该引擎规则用例（非法输入、胜负、平局/重开）+ 房间双人链路用例。
4. 跑 `npm test` → 起本地服务 → 无头浏览器验证选卡、建房、双人同步、结算、移动端。
5. 更新 `README.md` 游戏表与 `CHANGELOG.md`，执行阶段 4 发布。

---

## 阶段 2 · GitHub 建立公开仓库（用户只授权一次）

连接器 `github` 的 `create_repository / push_files` 在本账号下返回 `403 Resource not accessible by integration`（平台 App 权限限制，重连不改变），因此走 PAT 路径，且只需授权一次。

用户唯一动作：提供一个具有 `repo` 权限的 GitHub Personal Access Token（classic PAT 勾选 `repo`，或 fine-grained 至少授予目标仓库/账号的 Contents + Administration 读写）。

助手执行（幂等，可反复运行）：

```sh
GH_TOKEN=<PAT> sh scripts/github-setup.sh [owner/repo]
```

脚本行为：`GET /user` 校验身份 → `GET /repos/:owner/:repo` 判断存在（不存在则 `POST /user/repos` 建 **Public** 仓库；私有会自动切公开）→ 本地 `main` 提交 → 用单次请求头 `http.https://github.com/.extraheader` 携带凭据 `git push -u origin main` → remote 始终是干净的 `https://github.com/<owner>/<repo>.git` → 校验远端。支持 `COMMIT_MSG` 自定义提交信息，`GH_API/GH_WEB` 覆盖地址。

仓库名使用小写连字符命名；必须 Public（Sealos 容器要能匿名 clone）。凭据不落盘到仓库：不要把 token 写进 remote URL、`.git/config`、`.env`（`.gitignore` 已忽略 `.env`）或任何被跟踪文件。本机可把 token 放在仓库之外的私有文件（如 `~/.workbuddy/secrets/github-token`，仅本人可读），每次通过 `GH_TOKEN="$(cat …)"` 注入。

**本次执行记录（2026-12-17）**：连接器 403 且 `api.github.com` 经本机代理 502，因此改走浏览器通道在已登录的 GitHub 页面创建公开仓库 `wanfeng-hub/web-game-workbench`（Public，默认分支 `main`）。推送使用仓库级 SSH Deploy Key（带写权限；私钥 `~/.ssh/wb_workbench_ed25519` 只在本机、不入库；GitHub 添加 Deploy Key 需要一次 sudo 密码确认）。`git remote` 仍为无凭据地址 `git@github.com:wanfeng-hub/web-game-workbench.git`，`main` 已推送（首个提交 `d8108aa`）。仍可用 `scripts/github-setup.sh` 走 PAT 幂等重建/推送。

---

## 阶段 3 · Sealos 建立服务器

部署前核对：**区域 + workspace + 余额**。同账号在不同区域可能落在不同 workspace（新加坡显示 `Private Team`）；**避开已下线的 Singapore，优先 Hangzhou H / Beijing A**。

部署参数（与 `sealos/app.yaml` 头部注释一致）：

| 项 | 值 |
| --- | --- |
| 镜像 | `node:22-bookworm`（模板）或本地 Dockerfile 构建的镜像 |
| 启动命令 | `sh -c 'set -eu; rm -rf /app; git clone --depth 1 -b "$BRANCH" "$REPO_URL" /app; exec sh /app/scripts/start.sh'` |
| 容器端口 | `3000`，开启公网访问 |
| 环境变量 | `REPO_URL=https://github.com/<owner>/<repo>.git`、`BRANCH=main`、`APP_DIR=/app`、`AUTO_UPDATE=1`、`PORT=3000`、`UPDATE_TOKEN=<可选>` |
| 资源 | 请求 `50m / 51Mi`，上限 `500m / 512Mi`（约 0.2 元/天量级） |

`scripts/start.sh` 幂等：有 `.git` 就 `fetch + reset --hard FETCH_HEAD`（失败回退磁盘现有版本），否则 `git clone --depth 1`；随后 `npm install --omit=dev`，导出 `AUTO_UPDATE=1 REPO_DIR=$APP_DIR`，`exec node server/index.js`（让 node 成为 PID 1，K8s 才能正确拉起/重启）。分支 / 仓库 / 目录都可用环境变量覆盖。

取公网域名：Sealos 桌面 UI 里地址文本会被列宽截断。最可靠的办法是应用详情页「导出 Yaml」，导出文件包含完整的 `Ingress.spec.rules[0].host`（也可点地址旁的复制图标）。部署后将真实域名回填到本文件与 `README.md` 顶部。

**本次部署记录（2026-12-17）**：

| 项 | 值 |
| --- | --- |
| 线上地址 | <https://qfrjpuzmewyx.sealoshzh.site> |
| 区域 / 工作空间 | Hangzhou H（`hzh.sealos.run`）/ My Workspace |
| 应用名 | `web-game-workbench`（Sealos 应用管理里显示 运行中、活跃 1） |
| 部署方式 | 内置浏览器登录 Sealos 后在「应用管理 → 新建应用」用配置表单部署（等价参数见下表） |
| 配置表单实际填写 | 应用名称 `web-game-workbench`；镜像 `node:22-bookworm`；端口 `3000` 开启公网访问；启动命令 `/bin/sh -c`；参数 `set -eu; rm -rf /app; git clone --depth 1 -b main https://github.com/wanfeng-hub/web-game-workbench.git /app; exec sh /app/scripts/start.sh`；资源 0.2C / 256M |
| 环境变量 | `REPO_URL=https://github.com/wanfeng-hub/web-game-workbench.git`、`BRANCH=main`、`APP_DIR=/app`、`PORT=3000`、`AUTO_UPDATE=1`、`UPDATE_TOKEN=<已设置，保存在本机 .env；不写入仓库>` |
| 线上验收 | `/health` 200 `{"ok":true,"version":"1.3.0-<commit>","autoUpdate":true}`；`/api/catalog` 5 种游戏；首页含两区；线上生成美术候选并采用成功；双人 Socket 建房 → 加入 → 准备 → 5 手井字棋判胜（两端快照完全一致）→ 再来一局成功；`/api/admin/reload` 无令牌 401、带令牌 200 |

本机 `.env`（被 `.gitignore` 忽略）已保存 `PUBLIC_BASE_URL` 与 `UPDATE_TOKEN`，`scripts/publish.sh` 会自动加载；因此阶段 4 只需 `sh scripts/publish.sh` 即可推送并等线上切换。

验收顺序：
1. `GET <域名>/health` → `{"ok":true,...}`；
2. 访客打开根地址只有「01 联机大厅」：5 张玩法卡（含在线人数行）、在线房间列表、创建/匹配/加入；创作区与链路监控不可见；
3. 管理员打开 `/?admin=1` → 输入 `UPDATE_TOKEN` → 顶栏出现「管理模式 / 退出管理」，才显示 02 游戏创作区与运行链路监控；
4. 创作区生成一张背景并采用 → 全站背景替换（访客端也立即生效）；
5. 创建房间得到 `?room=XXXXXX`（或另一访客在大厅「在线房间」列表直接点「加入房间」）→ 双方准备 → 落子/转向实时同步 → 结算与再来一局；建房/进房后大厅在线人数实时变化；
6. 工作台链路面板显示版本、在线数、活跃房间、游戏分布；访客直接请求 `/api/ops`、`POST /api/studio/generate` 均返回 401。

---

## 阶段 4 · 改进对话闭环

用户格式：

```
改进：① 悔棋功能，需对手同意 ② 增加聊天框 ③ 背景换成水墨风，连珠改成 4 连
```

助手步骤（1.5.0 起需求也可以直接来自创作区「💬 自由迭代」对话框，不一定要粘贴到聊天窗口；1.6.0 起改为「定时自动接单 + 待检验确认」）：
0. 拉取并接单需求（1.8.0 起默认「秒级即时执行器」）：用户点击创作区「提交需求」→ 服务端写入 `data/requests.json`（pending）；本机 `node scripts/wait-request.js` 每 3 秒轮询 `GET /api/studio/requests`，命中 pending 立刻退出唤醒挂着它的会话助手，助手先 `sh scripts/requests.sh doing <id> "已接单"` 再接第 1 步。执行器每 2 轮向 `POST /api/studio/runner` 上报心跳，页面显示「⚡ 即时执行器：在线 · 提交即处理 / 正在加工」，离线时显示「⏱ 即时执行器离线 · 每小时定时任务兜底」。兜底路径：WorkBuddy 定时自动化「网页联机游戏工作台 · 自由迭代需求自动处理」每小时整点运行，执行 `sh scripts/requests.sh list`：没有 `status=pending` 的需求就直接结束（若发现超过 15 分钟未更新的 `[doing]`，先 `reopen` 成 pending 再处理）；有则逐条处理。也可由用户点「复制待办指令」或直接发「改进：①…②…」立即触发。
1. 拆需求 → 改本地代码（调参型需求可引导用户直接在创作区完成；新增可调项则扩展 `server/generator.js`、`server/studio.js`、`public/studio.js`；新增玩法按阶段 1A 加插件；新增外观类可调项优先用插件 `fields` + `catalog` 下发，前端按需渲染）。开始处理时先 `sh scripts/requests.sh doing <id> "已接单"`。
2. `npm test` 回归；涉及前端/布局时再跑 `node test/browser-e2e.js`；同步更新 `README.md` / `WORKFLOW.md` / 插件清单。
3. 更新版本号与 `CHANGELOG.md`，`git add -A && git commit`。
4. `sh scripts/publish.sh`（根目录 `.env` 已含 `PUBLIC_BASE_URL` / `UPDATE_TOKEN` 时直接执行；否则 `GH_TOKEN=… PUBLIC_BASE_URL=https://<域名> UPDATE_TOKEN=<令牌> sh scripts/publish.sh`）。
5. 脚本推送 → `POST /api/admin/update` 触发立即检查 → 轮询 `GET /api/version` 直到线上 commit 等于本地 `HEAD`（最长 90s）。回报改动清单并提示「刷新网址即可」。
6. `CHANGELOG.md` 记录本轮全部改动（含用户原话要点）。
7. 回填需求状态（1.6.0 起先待检验）：`sh scripts/requests.sh review <id> "实现说明（怎么检验）" <版本>` 把需求标为「待检验」——管理端卡片会渲染候选预览（贪吃蛇类需求自动展示五行皮肤动画预览）与实现说明；由用户在卡片上点「✓ 确认采用」（`POST /api/studio/requests/confirm`）后才变成「已实现 · vX.X.X」，或点「↺ 退回修改」附意见回到 `pending`（`feedback` 会显示在卡片并写入下次待办指令）。视觉/体验/玩法类改动一律先 `review`，仅纯内部修复、无需用户拍板时才可直接 `done`；无法完成用 `reopen` 写原因。服务端广播 `studio-requests`，管理端页面实时同步。

自动更新链路：

```
push 到 GitHub main
  ↓ 容器每 15s 轮询 git ls-remote（server/updater.js）
发现新 commit → git fetch --depth 1 + reset --hard FETCH_HEAD（data/ 未跟踪不受影响）
  ├─ public/* 变化：立即生效，用户刷新页面即见新 UI
  ├─ package.json 变化：自动 npm install --omit=dev
  └─ server/* 变化：广播 server-restarting → 关闭旧服务 → 容器内热交接（spawn 新 node 进程接手，父进程 PID 1 常驻）→ Socket.IO 自动重连
     （不退出容器，K8s 不重建 → 可写层 data/ 里的创作区配置与需求保留；子进程异常退出才交由容器重启兜底）
前端每 20s 查 /api/version（管理员链路面板每 3s 轮询 /api/ops 也会发现）→ 版本变化 → 顶部「新版本已就绪，点击刷新」
```

- `scripts/publish.sh` 发现未提交改动会拒绝执行；`UPDATE_TOKEN` 与线上不一致时 `POST /api/admin/update` 返回 401，但容器 15s 轮询仍会自动更新，脚本继续等待 `/api/version` 匹配。
- 首次从旧版本升级需在 Sealos 应用管理里重启一次容器，之后闭环全自动。
- 静态资源响应带 `Cache-Control: no-cache, no-store, must-revalidate`，刷新必拿最新版本。
- 用户对程序化美术不满意时：用图像生成能力产出更高质量素材，作为内置素材提交进仓库（或接入候选列表）再推送，不引入实时外部生成服务。

本轮已落地改进（1.4.0）：
- 「客户端只有联机大厅的内容，工作台才能更改游戏内容」→ 访客默认只渲染联机大厅（创作区 / 链路监控 / 创作区导航均通过 `body:not(.admin-mode)` 隐藏）；管理员访问 `/?admin=1` 输入 `UPDATE_TOKEN`，经 `POST /api/admin/login` 校验通过后写入 `localStorage.wb_admin` 并给 `<body>` 加 `admin-mode`；顶栏「退出管理」清除令牌回到纯大厅；同时 `POST /api/studio/generate|apply|reset|logic`、`/api/ops` 与 `/api/admin/*` 全部校验 `x-update-token`，访客绕过页面直接请求返回 401（`GET /api/studio`、`GET /api/lobby` 保持公开只读）。
- 「进入某个游戏类型房间后，联机大厅显示在线人数，方便确定加入哪个游戏」→ `RoomManager.lobbySummary()` + `GET /api/lobby` + Socket 事件 `lobby-stats`（新连接即发、建房/加入/开局/结算/离开/掉线/重连/解散等节点实时推送，由 `_notifyLobby()` 触发）；前端每张玩法卡显示「在线 N 人 · 可加入 M 间」，大厅新增「在线房间 · 等待加入」列表显示房号 / 房主昵称 / 规则摘要，点「加入房间」即可入座，未填昵称会提示先填。

本轮已落地改进（1.8.1）：
- 「降低贪吃蛇移速，两方开局位置错开」→ `server/games/snake.js`：默认推进节奏由 150ms 调慢为 200ms（`DEFAULT_SPEED_MS`，`defaults.speedMs` / 引擎缺省 / `tickMs()` 回退一致），速度档位新增 320ms 悠闲 / 400ms 漫步（sanitize 白名单同步），经典与休闲预设同步调慢；开局不再同处中线相对——青蛇在上三分之一行向右、橙蛇在下三分之一行向左（19 路为 y=6 与 y=12），直行不再立刻迎头相撞。线上创作配置同步把默认速度设为 200ms；`test/simulate.js` 补充默认速度、新档位与错行开局断言。

本轮已落地改进（1.7.0）：
- 「皮肤没有元素设计感、蛇身不必是朴素方块，重新设计」→ 新增 `public/snake-art.js`（`window.SnakeArt` 五行元素美术引擎 2.0），把蛇当路径绘制：平滑圆角路径 + 各元素专属造型——金·鎏金（鎏金刃甲：叠压锭甲片、刃脊亮芯、后掠刃翼头盔、扫光星芒、尾刃）、木·青森（青藤叶灵：藤蔓脊、交替摆动叶片、花苞、飘飞花瓣、叶苞首、卷须尾）、水·沧澜（沧澜水灵：横向起伏水带、深水层、双道高光波光、泡沫气泡、水滴首、尾部飞溅）、火·赤焰（赤焰炎灵：四层焰带、逆卷双层火舌、焰冠首、余烬火星）、土·磐岩（磐岩晶兽：岩脉底衬、交错咬合的 7 边形巨岩块、裂纹与呼吸矿脉金纹、晶石碎片、巨岩符文首、浮尘碎石）；统一叠加拖尾残影 + 沿身流光彗星，食物与场景底色/四角符纹亦按元素设计。
- `server/games/snake.js` 每套皮肤新增造型调色板 `epithet / core / shade / accent / bg`（保留原有字段兼容）；`public/client.js` 的 `drawBoard` 对 `snake` 改调 `SnakeArt.drawScene`，旧方块绘制降级为 `/snake-art.js` 缺失时的兜底；`public/requests.js` 待检验卡片改调 `SnakeArt.drawTile` 并排展示五套元素造型动画缩略图（含名号）；`public/index.html` 在 `studio.js / requests.js / client.js` 之前加载 `/snake-art.js`。
- `test/simulate.js` 新增皮肤调色板字段断言、`snake-art.js` 静态资源与五元素绘制函数断言、路径插值几何单测；`test/browser-e2e.js` 新增贪吃蛇房间真实对局：双人转向保持对局、画布亮色像素、五套皮肤像素指纹互不相同、木/火元素色像素阈值、房间内逐套切换与本地覆盖清除、`SnakeArt 2.0` 加载，并输出 `desktop-snake-huo.png` 截图。

本轮已落地改进（1.6.0）：
- 「这条命令是否正在执行？如果没有，实现这种命令解决的路径搭建」→ 需求状态机增加 `review`（待检验），新增 `POST /api/studio/requests/confirm` / `reopen`（`adminGuard`）；创建 WorkBuddy 定时自动化（`FREQ=HOURLY;INTERVAL=1`，工作目录本项目）每小时自动 `requests.sh list` 拉取 `pending` 需求 → 实现 → 测试 → 提交 → `publish.sh` → `requests.sh review` 回填待检验，管理端实时收到；页面提交提示与文案同步；`scripts/requests.sh` 新增 `review` / `confirm`，`reopen` 支持退回原因并在 `list` 与待办指令中展示 `feedback`。
- 「先检验再确定更新」→ 待检验需求在「💬 自由迭代」渲染检验卡片：`public/requests.js` 用 Canvas 并排动画预览金/木/水/火/土 5 套皮肤（拖尾、外发光、流光彗星），管理员可填不满意原因并「退回修改」或「确认采用」；确认后卡片收起、状态变已实现并记录 `confirmedAt`。
- 需求本体「以金木水火土为设计灵感、每次进入随机选择、华丽、带拖尾和流光特效」→ `server/games/snake.js` `SKINS` 改为五行 5 套（金 · 鎏金 / 木 · 青森 / 水 · 沧澜 / 火 · 赤焰 / 土 · 磐岩，含 `trail / aura / element` 字段），默认皮肤 `random` 在引擎创建时随机解析（快照 `skin` 为实际皮肤、`skinChoice` 为配置值），旧 id 别名映射；`public/client.js` `drawSnake` 重写：拖尾残影、蛇身外发光渐变、沿身体流动的流光彗星、五行元素粒子、氛围光晕；房间内「蛇皮肤」下拉可本地覆盖体验全部五行；`public/requests.js` 检验卡片内置同款缩略预览。

本轮已落地改进（1.5.0）：
- 「游戏创作区要有更多自由度（比如贪吃蛇增设不同皮肤），预设不实际，所以创作区对应位置增加对话框，我可以自由地让你改动迭代对应游戏，然后你对接到代码中实现」→ 新增 `server/requests.js` 需求池（`data/requests.json` 持久化，自动更新不覆盖）+ 5 个受保护接口（列表 / 待办指令 / 提交 / 回填状态 / 删除）+ Socket `studio-requests` 实时广播；创作区新增「💬 自由迭代」页签（`public/requests.js` 对话气泡、复制待办指令、状态回填展示）与四层创作面板共 5 个「就此提需求」快捷入口（自动带层级 / 当前游戏）；`scripts/requests.sh` 让助手 `list`/`prompt` 拉需求、`done` 回填实现，形成不依赖预设的闭环。
- 同轮用该闭环落地首个自由度案例「双人贪吃蛇多皮肤」：`server/games/snake.js` 新增 `SKINS`（经典青橙 / 霓虹紫绿 / 熔岩红金 / 深海蓝白 / 极简黑白）与 `skin` 字段、预设、快照字段，`catalog()` 下发 skins；创作区底层逻辑自动生成皮肤下拉（工作台设默认并热重开等待房），房间内新增「蛇皮肤」下拉让玩家本地覆盖（`localStorage.wb_snake_skin`），`public/client.js` 按皮肤绘制双蛇 / 食物渐变 / 棋盘格纹。新增一套皮肤只需在 `SKINS` 追加一项。

---

## 环境变量速查

| 变量 | 默认 | 作用域 | 说明 |
| --- | --- | --- | --- |
| `PORT` | `3000` | 服务 | 监听端口 |
| `AUTO_UPDATE` | 关（`scripts/start.sh` 默认 `1`） | 服务 | 开启在线自更新 |
| `REPO_URL` | `origin` | 服务 / 启动脚本 | 公开仓库地址（无凭据） |
| `BRANCH` | `main` | 服务 / 启动脚本 | 分支 |
| `REPO_DIR` | 项目根 / `APP_DIR` | 服务 | 自更新工作目录 |
| `UPDATE_POLL_MS` | `15000` | 服务 | 自更新轮询间隔 |
| `UPDATE_TOKEN` | 空 | 服务 | 管理员令牌：设置后 `/api/admin/*`、`/api/ops`、`POST /api/studio/*` 需 `x-update-token`；也是 `/?admin=1` 解锁工作台的口令；`publish.sh` 用同名变量 |
| `STUDIO_FILE` | `data/studio.json` | 服务 | 创作区持久化文件 |
| `STUDIO_PERSIST` | 开 | 服务 | `0` 关闭持久化 |
| `APP_DIR` | `/app` | `scripts/start.sh` | 代码目录 |
| `GH_TOKEN` | — | `github-setup.sh` / `publish.sh` | GitHub PAT（只经环境变量） |
| `PUBLIC_BASE_URL` | — | `publish.sh` | 线上地址（可由被忽略的根目录 `.env` 提供）；不设则只推送不校验 |
| `WAIT_SEC` | `90` | `publish.sh` | 等待线上版本切换的秒数 |
| `REPO_NAME` / `COMMIT_MSG` | `web-game-workbench` / `chore: publish web-game-workbench` | `github-setup.sh` | 默认仓库名 / 提交信息 |
| `BROWSER_PATH` | 自动探测 Edge/Chrome | `test/browser-e2e.js` | 指定浏览器可执行文件 |

---

## 排障速查

| 现象 | 排查 |
| --- | --- |
| `/api/admin/*` 返回 401 | 线上设置了 `UPDATE_TOKEN`；先访问 `/?admin=1` 输入同一令牌解锁（解锁后请求自动带 `x-update-token`），或脚本请求带上 `UPDATE_TOKEN` / `x-update-token` |
| 看不到「游戏创作区 / 运行链路监控」 | 1.4.0 起访客默认只有联机大厅；访问 `/?admin=1` 输入管理员令牌解锁，本机浏览器会记住，顶栏「退出管理」可切回纯大厅 |
| 创作区生成/采用或点击调节按钮报「需要管理员权限 / 401」 | `localStorage.wb_admin` 令牌与服务端 `UPDATE_TOKEN` 不一致或已失效；访问 `/?admin=1` 重新解锁即可 |
| 大厅在线人数不更新 | 页面通过 Socket 事件 `lobby-stats` 实时接收（断线重连后自动补发）；可用 `GET /api/lobby` 核对当前统计 |
| `publish.sh` 等待超时 | 看脚本打印的线上 `version/commit/updateCount/lastError`；确认线上 `AUTO_UPDATE=1`、容器能访问 GitHub、分支一致；首次从旧版本升级需在 Sealos 重启一次容器 |
| 容器启动 CrashLoop | 检查 `REPO_URL` 是否为公开仓库地址（无 token）、仓库是否 Public、分支是否存在；查看容器日志中 `[start]` 与 `[web-game-workbench]` 输出 |
| 断线后无法回到座位 | token 存在 `localStorage.wb_token`；超过宽限期（默认 60s）或房间已结束/被解散则需重新加入；确认内网穿透/网关未提前断开 WebSocket |
| 刷新后仍是旧界面 | 静态资源已带 `no-cache`；仍可能被浏览器/网关缓存，强刷或看 `/api/version` 的 commit 是否已更新；服务端改动需要等容器重启完成 |
| 创作区配置丢失 | `data/studio.json` 是否被误提交/被删除；`STUDIO_PERSIST=0` 时不持久化；容器被重建且未挂持久卷时 `data/` 会丢失 |
| 浏览器验收失败 | 确认已安装 Edge/Chrome 或设置 `BROWSER_PATH`；确认 3000 端口未被占用（测试脚本会自选空闲端口启动服务）；截图在系统临时目录 `wb-shots` |
| `github-setup.sh` 403 / 404 | 令牌缺 `repo` 权限，或目标 owner 非本人且无组织建仓权限；连接器建仓 403 属平台限制，直接用 PAT |
