# 网页联机游戏工作台 · web-game-workbench

分享一个网址链接，好友点开即可联机游玩。打开根地址就是**联机大厅**，访客无需登录、只看得到大厅与对局；「游戏创作区」和「运行链路监控」只对管理员开放（`?admin=1` 输入管理员令牌解锁，本机浏览器记住，顶栏「退出管理」回到纯大厅）：

**线上地址**：<https://qfrjpuzmewyx.sealoshzh.site>（Sealos 杭州 H · My Workspace；在其后加 `?room=CODE` 即邀请链接）
**管理入口**：<https://qfrjpuzmewyx.sealoshzh.site/?admin=1>（令牌为部署时设置的 `UPDATE_TOKEN`）

- **01 联机大厅 · 匹配链接区**：游戏类型卡片（5 种玩法，每张卡实时显示该游戏在线人数与可加入房间数）→ 创建房间 / 快速匹配 / 6 位房号加入 / 「在线房间」列表一键加入 → 复制 `?room=CODE` 分享链接 → 双方准备 → 对局 → 结算 → 再来一局。
- **02 游戏创作区（仅管理员）**：底层逻辑（按游戏分页签的动态表单）、美术资源、音乐音效、特效氛围四层，全部支持 **生成候选 → 预览/试听 → 采用替换**，采用后实时广播到所有在线页面并持久化；新增 **💬 自由迭代** 需求对话框——预设列不全的想法，用自然语言写下「针对哪个游戏 / 哪一层 / 想改成什么」即可；**点击「提交需求」即进入代码加工链路**：本机**即时执行器**（`scripts/wait-request.js`，每 3 秒轮询待实现需求并上报心跳，页面显示「⚡ 即时执行器：在线 · 提交即处理」）发现需求立刻退出并唤醒本机 WorkBuddy 会话助手 → 改代码 → 测试 → 发布 → 先回填「待检验」，页面给出候选预览，**管理员确认采用后才标为已实现**，不满意可附意见退回修改；即时执行器离线时由每小时定时任务兜底，也可「复制待办指令」粘进对话窗口立即处理。当前案例：**双人贪吃蛇五行元素皮肤（金木水火土，蛇身为刃甲 / 藤叶 / 水带 / 焰带 / 磐岩元素造型，每次进入随机 + 拖尾流光）**。右侧（窄屏自动堆叠到下方）是「运行链路监控与调节」面板，同样仅管理员可见。
- **权限边界**：访客只能看大厅、加入房间、对局；创作区写入接口与 `/api/ops`、`/api/admin/*` 在设置 `UPDATE_TOKEN` 后均要求 `x-update-token`，访客绕过页面直接请求也会被 `401` 拒绝。

技术栈：Node.js 22 + Express 4 + Socket.IO 4（服务端权威）；原生 HTML5 Canvas + 响应式 CSS + WebAudio（无前端构建步骤、零外部素材与 API Key 依赖）。

## 快速开始

```sh
npm install
npm start                 # http://127.0.0.1:3000
npm test                  # 规则 / 插件契约 / 创作区 / 联机 / ops / 热更新 / 自更新 全量自测
npm run test:browser      # 真无头浏览器（Edge/Chrome CDP）端到端验收，可选
```

要求 Node.js ≥ 20（推荐 22）与 git。`npm run test:browser` 会启动本机 Edge/Chrome 无头实例（也可用 `BROWSER_PATH` 指定路径），需要先 `npm install`（含 devDependencies 里的 `socket.io-client` 作为第二客户端）。

## 内置 5 种玩法

| 游戏 | 族别 | 默认规则 | 座位 | 可调项（创作区底层逻辑） |
| --- | --- | --- | --- | --- |
| 五子棋 `gomoku` | 回合制 · 网格 | 15×15 · 5 连 · 黑先 · 不限时 | 黑棋 / 白棋 | 棋盘 13/15/19、连子 4/5/6、先手、每手限时 |
| 四子棋 `connect4` | 回合制 · 网格（重力投放） | 7×6 · 4 连 · 红先 | 红方 / 黄方 | 6–8 列、6–7 行、4/5 连、先手、每手限时 |
| 井字棋 `tictactoe` | 回合制 · 网格 | 3×3 · 3 连 · 叉先 | 叉方 / 圈方 | 3/4 边长、3/4 连、先手、每手限时 |
| 黑白棋 `reversi` | 回合制 · 网格（翻转） | 8×8 · 黑先 · 终局数子 | 黑棋 / 白棋 | 6/8 边长、先手、每手限时 |
| 双人贪吃蛇 `snake` | 实时对战 | 19×19 · 200ms/步 · 撞墙出局 · 随机五行皮肤 · 两方上下错行开局 | 青蛇 / 橙蛇 | 13–21 边长、推进节奏（100–400ms，默认 200ms 休闲）、撞墙/穿墙、默认皮肤（随机五行 + 5 套） |

通用能力：服务端权威校验（客户端只发意图、只收快照）；6 位房号（字符集 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`）；`quickMatch` 只匹配同类型等待中房间；断线重连（`localStorage` 中的 token，默认 60 秒宽限期）；回合制限时到点由服务端自动落子（`turn-timeout`），实时制由服务端定时 tick 广播；等待中的房间会随规则热更新自动重开，对局中的房间不被打断。

## 目录结构

```
server/index.js        Express + Socket.IO 入口、REST、Socket 事件、/health、/api/version、/api/lobby、/api/ops、/api/studio*、/api/admin/*
server/rooms.js        房间管理：建房/加入/匹配/准备/落子/再来一局/离开/断线重连/回合计时/实时 tick/规则热更新
server/games/index.js  游戏注册表 + 插件定义（gomoku / connect4 / tictactoe 内联，reversi / snake 引入）
server/games/grid.js   GridGame 通用网格引擎（N 连判胜、gravity 重力、reversi 变体）
server/games/reversi.js  黑白棋插件（夹击翻转、无子可下自动跳过、终局数子）
server/games/snake.js  实时对战插件（双蛇 tick、食物生长、撞墙/撞身/迎头判定、穿墙）
server/generator.js    创作区本地确定性生成器（程序化 SVG 壁纸 / 生成式编曲 / 音效参数 / 特效方案）
server/studio.js       创作区状态：候选草稿池（160 条 FIFO）、采用/重置、持久化 data/studio.json
server/requests.js     自由迭代需求池：自然语言需求 CRUD、状态机（待实现/实现中/待检验/已实现/已搁置）、确认采用 / 退回修改、待办指令生成、持久化 data/requests.json
server/updater.js      在线自更新：git ls-remote 轮询 → fetch/reset → 自动 npm install / 优雅重启
public/index.html      一体化集成页面（访客仅见 01 联机大厅；?admin=1 令牌解锁后显示 02 游戏创作区与运行链路监控）
public/client.js       大厅/房间/棋盘与输入/动效/大厅在线人数与可加入房间/贪吃蛇皮肤选择（渲染委托 SnakeArt，含兜底）/管理模式门禁/版本检查
public/snake-art.js    五行元素美术引擎（金·刃甲 / 木·藤叶 / 水·水带 / 火·焰带 / 土·磐岩的蛇身、蛇首、食物、拖尾与流光；房间棋盘与待检验预览共用）
public/studio.js       创作区面板、WebAudio 合成器、粒子特效覆盖层、背景应用
public/requests.js      「💬 自由迭代」需求对话框前端（对话气泡、待检验卡片与五行皮肤动画预览、确认采用 / 退回修改、复制待办指令、快捷提需求入口）
public/style.css       响应式样式（桌面 1440 / 移动 390 无横向溢出）
scripts/start.sh       幂等启动脚本（clone 或 fetch+reset → npm install → exec node）
scripts/github-setup.sh  GitHub API 建公开仓库 + 推送（凭据只走 GH_TOKEN 环境变量）
scripts/publish.sh     一键发布：push → 触发线上更新 → 轮询 /api/version 校验
scripts/requests.sh   助手对接线上需求：list / prompt / add / doing / review / confirm / reopen / reject / drop
scripts/wait-request.js 即时执行器：每 3 秒轮询线上待实现需求，命中原样输出并退出以唤醒本机助手；同时向 /api/studio/runner 上报心跳
sealos/app.yaml        Sealos 部署模板（Template + Deployment/Service/Ingress/App）与 App Launchpad 参数
Dockerfile             容器镜像（node:22-bookworm-slim + git + curl，HEALTHCHECK /health）
test/simulate.js       端到端自测（含真实 Socket.IO 双人联机流程）
test/browser-e2e.js    真浏览器 CDP 验收（截图存临时目录 wb-shots）
CHANGELOG.md / WORKFLOW.md  迭代记录 / 可复用搭建与迭代工作流（含插件契约与排障）
```

## 插件框架一览

每种玩法是一个插件：`server/games/<id>.js` 导出 `def`，在 `server/games/index.js` 的 `defs` 中注册，房间、匹配、断线重连、热更新、创作区逻辑表单、监控统计与前端渲染全部自动适配。

```js
// def 字段
{
  id, name, family: 'turn' | 'realtime', familyName, view: 'grid' | 'snake',
  tagline, desc, tags, seatNames: [座位1, 座位2],
  fields: [{ key, label, type: 'select', options: [{ id, name }] }],  // 驱动创作区动态表单
  presets: [{ id, name, cfg }], defaults: { ... },
  sanitize(input, base),   // 纯函数：白名单收敛，非法/越界回退 base
  describe(cfg),           // 一句话规则摘要
  createEngine(cfg),       // 返回引擎实例
  tickMs(cfg),             // 仅 realtime：每 tick 毫秒数
}
```

引擎快照公共字段：`kind / cols / rows / size / current / winner / moveCount / lastMove / winLine / firstPlayer`；`grid` 另含 `winLength / gravity / board / variant / counts / legal / passed`；`snake` 另含 `snakes / food / skin / skinChoice / wrap / speedMs / tickMs / eatSeq / lastEat / winnerReason / winType`（`skin` 为实际渲染皮肤 id，`skinChoice` 为工作台配置值，可能为 `random`）。完整契约、两族调度细节与新增玩法清单见 [WORKFLOW.md](./WORKFLOW.md#插件契约阶段-1a)。

## 创作区（四层可调 + 自由迭代）

| 层 | 页签 | 生成 kind | 候选数 | 说明 |
| --- | --- | --- | --- | --- |
| 底层逻辑 | 底层逻辑 `?tab=logic` | 无（表单调参） | — | 按游戏分桶 `logic[gameId]` 独立保存，`POST /api/studio/logic {game,...}` 只改该游戏并热重开其等待中房间 |
| 美术资源 | 美术资源 `?tab=art` | `art` | 4 | 程序化 SVG 壁纸（7 种风格 × 9 套调色板），采用后全站背景替换 |
| 音乐音效 | 音乐音效 `?tab=music` | `music` / `sfx` | 3 / 4 | 32 步循环生成式配乐（4 种音阶、低音铺底）与落子/吃果/胜利/失败音效，可试听 |
| 特效氛围 | 特效氛围 `?tab=fx` | `fx` | 4 | 粒子方案（move/eat/win 的粒子数量/大小/速度/寿命/重力/形状 + 调色板 + 光环/震动/闪屏） |

- 通用流程：`POST /api/studio/generate {kind, prompt?, count?, seed?}` 生成候选进入内存草稿池（上限 160 条 FIFO，不改正式配置）→ 前端展示缩略图/试听/标签 → `POST /api/studio/apply {category, id}` 采用（`category`：`art` / `music` 或 `bgm` / `sfx` / `fx`）→ `revision++` → 持久化 → `io.emit('studio-update', state)` 全站在线页面即时生效。
- `POST /api/studio/reset {category?, game?}`：`category` 为 `art|music|sfx|fx|logic|all`，缺省 `all`；`logic` 带 `game` 只重置该游戏。
- 生成完全本地确定性（FNV 哈希 + mulberry32 PRNG，同 seed 可复现），不依赖外部素材与 API Key。
- 持久化：正式配置写入 `data/studio.json`（已被 `.gitignore` 忽略，自动更新不会清除）；`STUDIO_FILE` 可改路径，`STUDIO_PERSIST=0` 关闭。自动更新需要重启服务端时采用**容器内热交接**（关闭旧服务后在同一容器 spawn 新 node 进程，PID 1 常驻不退出，不触发 K8s 重建容器），因此 `data/` 在自动更新后仍然保留（1.6.1 起；旧版靠容器重启曾导致 `data/` 被清空）。草稿池只在内存，服务重启后未采用候选失效，已采用配置不受影响。若平台重建 Pod/容器（缩容、迁移等），可写层仍会丢失，重要数据请自行备份 `data/` 或为应用挂载持久卷。
- 浏览器自动播放策略：`AudioContext` 在首次 `pointerdown` 时 `resume()`；配乐默认开启，静音偏好保存在 `localStorage.wb_music`。

### 第五层：💬 自由迭代（需求对话闭环）

预设永远列不全想法。创作区新增「💬 自由迭代」页签（四层创作面板各有一个「就此提需求」快捷入口，会自动带上该层、底层逻辑层还会带上当前游戏）：

1. 选目标游戏（全站 / 5 种玩法）与改动层级（`any / logic / art / music / fx / gameplay / ui`），用自然语言写下想改什么 → `POST /api/studio/requests`，持久化到 `data/requests.json`（`data/` 已忽略，自动更新不会覆盖）。
2. 需求以对话气泡展示；点「复制待办指令」可生成 `改进（来自游戏创作区 · 自由迭代需求）：① [双人贪吃蛇 · 玩法机制] …` 直接粘进对话窗口让助手立刻处理。
3. 需求可被三种方式接走：**即时执行器（默认，秒级）**——本机 `node scripts/wait-request.js` 每 3 秒轮询 `GET /api/studio/requests`，命中 `pending` 后立即退出唤醒挂着它的会话助手接单，页面通过 4 秒轮询 / Socket `runner-status` 显示「⚡ 即时执行器：在线 / 正在加工」；**定时助手任务**（WorkBuddy 自动化，每小时整点运行，自动 `sh scripts/requests.sh list` 拉取 `pending` → 改代码 → 测试 → 提交 → `sh scripts/publish.sh` 上线 → 回填 `review`）兜底；或点「复制待办指令」把待办指令粘进对话窗口立即触发。提交时执行器在线则提示「几秒内自动接单加工」，离线则提示已排入每小时队列。
4. **先检验再确定更新**：助手发布后先用 `sh scripts/requests.sh review <id> "实现说明" <版本>` 标为「待检验」，管理端需求卡片会展示候选预览（贪吃蛇类需求直接渲染五行皮肤动画预览）与实现说明；你点「✓ 确认采用」→ `POST /api/studio/requests/confirm` 才变为「已实现」并记录确认时间；点「↺ 退回修改」可附意见 → `POST /api/studio/requests/reopen` 回到「待实现」，退回意见会显示在卡片上并写进下次的待办指令里。Socket 事件 `studio-requests` 让所有管理端实时同步。

需求状态：`pending` 待实现 → `doing` 实现中 → `review` 待检验（候选已生成，等确认）→ `done` 已实现（可 `reopen` 重新打开，`reject` 搁置，`drop` 删除；待检验可退回）。仅管理员可读写，访客全部 `401`。

自动处理路径（无需你手动转发）：

- **提交端**：`POST /api/studio/requests` 落盘并即时广播；页面按即时执行器在线状态提示「几秒内自动接单加工」或「已排入每小时队列」。
- **即时执行器**：`scripts/wait-request.js`（`node scripts/wait-request.js [--interval 3] [--max-seconds N] [--no-heartbeat]`，自动读取根目录 `.env`）每轮 `GET /api/studio/requests` 找最早的 `pending`；每 2 轮向 `POST /api/studio/runner` 发心跳（服务端 15 秒无心跳判离线，状态变化通过 Socket `runner-status` 广播）；命中后打印 `WB_WAIT_RESULT={"type":"request","request":{...}}` 并退出，由挂着它的会话助手立即 `requests.sh doing` → 实现 → 测试 → 发布 → `review`。
- **接单端**：WorkBuddy 定时自动化（名称「网页联机游戏工作台 · 自由迭代需求自动处理」，`FREQ=HOURLY;INTERVAL=1`，工作目录为本项目）每次运行：`requests.sh list` → 无 `pending` 直接结束 → 有则逐条 `doing` → 按 `WORKFLOW.md` 阶段 4 实现、`npm test`（界面改动加 `node test/browser-e2e.js`）、升版本号、写 `CHANGELOG.md`、commit、`sh scripts/publish.sh` → `review` 回填待检验；无法完成则 `reopen` 写原因。
- **确认端**：你在创作区「💬 自由迭代」看到待检验卡片与预览，点确认或退回即完成闭环；也可让助手立即处理（复制待办指令）。

贪吃蛇五行元素皮肤（1.7.0 重构，替代 1.6.0 的变色方块方案）：`server/games/snake.js` 的 `SKINS` 为金 · 鎏金（鎏金刃甲）/ 木 · 青森（青藤叶灵）/ 水 · 沧澜（沧澜水灵）/ 火 · 赤焰（赤焰炎灵）/ 土 · 磐岩（磐岩晶兽），每套含 `snakes / head / food / glow / grid / trail / aura / element` 与造型调色板 `epithet / core / shade / accent / bg`；默认配置 `skin: 'random'`（随机五行，每次创建/重开房间随机解析并下发 `engine.skin`，双方看到同一套），玩家在房间内仍可用「蛇皮肤」下拉本地覆盖；旧 id（classic/neon/lava/ocean/mono）通过别名迁移到对应五行。`public/snake-art.js`（`window.SnakeArt` 2.0）把蛇身当路径绘制：平滑圆角路径 + 元素专属造型——金为叠压切面锭甲片与后掠刃翼头盔，木为藤蔓脊 + 交替叶片 + 花苞 + 叶苞首 + 卷须尾，水为起伏水带 + 高光 + 气泡 + 水滴首，火为多层焰带 + 逆卷火舌 + 焰冠首 + 余烬，土为咬合砾岩 + 矿脉裂纹 + 晶簇首 + 浮尘；统一叠加拖尾残影与沿身流光彗星，食物也随元素变形。`public/client.js` 的 `drawBoard` 在 `snake` 视图调用 `SnakeArt.drawScene`（旧方块绘制仅作加载失败兜底）；`public/requests.js` 的待检验卡片调用 `SnakeArt.drawTile` 并排渲染五套皮肤动画缩略图。

## HTTP / Socket 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | `{ok, version, uptime, autoUpdate, paused}` 健康检查 |
| GET | `/api/version` | 版本 / commit / updateCount / lastError / startedAt（前端每 20s 轮询发现新版本） |
| GET | `/api/catalog` | 默认游戏 + 全部游戏插件目录（前端卡片与动态表单的数据源） |
| GET | `/api/lobby` | 大厅公开统计：各玩法在线人数 / 等待中 / 对战中房间数 + 可加入的等待中房间列表（访客可用） |
| GET | `/api/studio` | 创作区当前状态（含 `revision`、`summaries` 规则摘要；访客渲染已采用外观需要，公开只读） |
| POST | `/api/studio/generate` | 🔒 `{kind, prompt?, count?, seed?}` 生成候选（不采用不生效） |
| POST | `/api/studio/apply` | 🔒 `{category, id}` 采用草稿池候选 |
| POST | `/api/studio/reset` | 🔒 `{category?, game?}` 重置一层或全部 |
| POST | `/api/studio/logic` | 🔒 `{game, ...patch}` 修改某游戏底层逻辑并热重开其等待中房间 |
| GET | `/api/studio/runner` | 🔒 即时执行器在线状态 `{online, busy, note, host, startedAt}`（15 秒无心跳判离线） |
| POST | `/api/studio/runner` | 🔒 即时执行器心跳 `{busy?, note?, host?, startedAt?}`，状态变化广播 Socket `runner-status` |
| GET | `/api/studio/requests` | 🔒 自由迭代需求列表 + 统计 + 层级选项 |
| GET | `/api/studio/requests/prompt` | 🔒 生成可直接粘进对话窗口的「改进：①…」待办指令 |
| POST | `/api/studio/requests` | 🔒 `{game, layer, text}` 提交自然语言需求（≤1000 字） |
| POST | `/api/studio/requests/update` | 🔒 `{id, status?, note?, version?}` 回填实现状态 / 说明 / 版本（`status` 可为 `pending/doing/review/done/rejected`） |
| POST | `/api/studio/requests/confirm` | 🔒 `{id}` 管理员确认采用：待检验/实现中 → 已实现，记录 `confirmedAt` |
| POST | `/api/studio/requests/reopen` | 🔒 `{id, reason?}` 退回修改：回到待实现并记录退回意见 `feedback` |
| POST | `/api/studio/requests/remove` | 🔒 `{id}` 删除需求 |
| GET | `/api/ops` | 🔒 链路监控：在线数、房间分布、活跃房间、游戏分布、版本、自更新状态、`lastTimeout` 等 |
| POST | `/api/admin/login` | `x-update-token` 校验管理员令牌解锁工作台（失败返回 `200 + ok:false`） |
| POST | `/api/admin/update` | 🔒 立即检查更新（可能触发服务重启） |
| POST | `/api/admin/pause` | 🔒 `{paused}` 暂停/恢复「新建房间」 |
| POST | `/api/admin/dissolve` | 🔒 解散全部房间 |
| POST | `/api/admin/announce` | 🔒 `{text}` 向全部在线页面广播公告（≤200 字） |
| POST | `/api/admin/reload` | 🔒 广播 `force-reload`，让所有在线页面刷新 |

带 🔒 的接口在设置了 `UPDATE_TOKEN` 时须带 `x-update-token` 头，否则 `401`；未设置时（本地开发）直接可用。管理员访问 `/?admin=1` 输入令牌 → `POST /api/admin/login` 通过 → 令牌保存在 `localStorage.wb_admin`，`<body>` 加上 `admin-mode` 后才渲染「游戏创作区」和「运行链路监控」；「退出管理」清除本地令牌回到纯大厅。

Socket.IO 事件（客户端 → 服务端，均带 ack）：`create-room {game,name,token}`、`quick-match {game,name,token}`、`join-room {code,name,token}`、`resume {token,code}`、`ready {ready}`、`move {move}`、`rematch`、`leave`。

Socket.IO 事件（服务端 → 客户端）：`room`、`room-closed`、`game-over`、`turn-timeout`、`lobby-stats`（各游戏在线人数 + 可加入房间，连接即发、房间变化即推）、`studio-update`、`studio-requests`（需求池变化实时广播，连接即发）、`runner-status`（即时执行器在线/接单状态变化广播）、`announce`、`version-updated`、`server-restarting`、`force-reload`、`service-state`。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 监听端口（Sealos 容器端口填 3000） |
| `AUTO_UPDATE` | 未设置=关；容器脚本默认 `1` | `1` 开启每 15s 检查 GitHub 新 commit 并自动 fetch/reset；`server/*` 变化时优雅退出，由 K8s 拉起新容器 |
| `REPO_URL` | `origin` | 公开仓库地址（`scripts/start.sh` 也用它做首次 clone） |
| `BRANCH` | `main` | 部署/更新分支 |
| `REPO_DIR` | 项目根 | 运行期代码目录（`scripts/start.sh` 自动设为 `APP_DIR`） |
| `UPDATE_POLL_MS` | `15000` | 自更新轮询间隔 |
| `UPDATE_TOKEN` | 空 | 管理员令牌：设置后 `/api/admin/*`、`/api/ops` 与创作区写入接口（`POST /api/studio/*`）需要 `x-update-token`；也是 `/?admin=1` 解锁工作台的口令 |
| `STUDIO_FILE` | `data/studio.json` | 创作区正式配置持久化路径 |
| `REQUESTS_FILE` | `data/requests.json` | 自由迭代需求持久化路径（测试可随 `STUDIO_FILE` 同目录隔离） |
| `STUDIO_PERSIST` | 开启 | `0` 关闭持久化（测试用） |
| `APP_DIR` | `/app`（容器） | `scripts/start.sh` 的代码目录 |

`scripts/github-setup.sh` 与 `scripts/publish.sh` 使用的一次性变量：`GH_TOKEN`（GitHub PAT，只经环境变量与单次请求头传递，不写入仓库文件，remote 保持无凭据 https 地址）、`PUBLIC_BASE_URL`、`UPDATE_TOKEN`、`WAIT_SEC`。`scripts/publish.sh` 会自动加载仓库根目录被忽略的 `.env`（可写入 `PUBLIC_BASE_URL` / `UPDATE_TOKEN`，例如线上部署用的 `.env`），因此日常发布只需 `sh scripts/publish.sh`。

## 测试与验收

- `npm test`：1617 项断言，覆盖插件契约、5 种引擎规则（非法输入、胜负、平局、翻转、穿墙、撞身、迎头）、生成器确定性、自由迭代需求模块与 REST（越权 401 / 持久化 / 状态回填 / 待检验 / 退回修改 / 确认采用 / 待办指令 / 即时执行器心跳与越权 401）、五行皮肤字段与造型调色板（`epithet / core / shade / accent / bg`）、随机解析与旧 id 别名迁移、皮肤热更新、五行元素美术引擎路径几何与静态资源、服务端 REST + 真实 Socket.IO 双人联机全流程、管理员令牌（含创作区写入 / ops 越权 401 与门禁解锁）、大厅在线人数与可加入房间实时推送、超时自动落子、ops、公告/暂停/解散、重启持久化与旧版扁平逻辑配置迁移。
- `npm run test:browser`：真实无头 Edge/Chrome 174 项断言，覆盖访客视角（创作区/链路监控隐藏、越权接口 401）、大厅实时在线人数与列表一键加入、`?admin=1` 令牌门禁（错令牌拒绝 / 正确令牌解锁 / 刷新记住 / 退出管理）、自由迭代对话框（提交 / 对话气泡 / 复制指令 / 助手回填状态广播 / 待检验卡片与五行预览画布实际绘制 / 退回修改附意见 / 确认采用 / 5 个快捷入口 / 即时执行器徽标离线→心跳在线→正在加工实时切换）、五行皮肤下拉（随机 + 5 套）、贪吃蛇房间真实对局与元素造型验收（`SnakeArt 2.0`、双人转向、画布像素指纹五套互不相同、木/火元素色像素、房间内逐套切换与本地覆盖清除）、桌面 1440 与移动端 390 布局无横向溢出、控制台零报错、切卡联动、改底层逻辑、创建房间、第二客户端加入、Canvas 点击落子四连判胜、结算特效、再来一局、离开、四类创作资源生成→试听/试放→采用、刷新持久化、逻辑重置、音乐开关。

## 部署与在线更新

```sh
# 1) 建公开仓库并推送（幂等；owner/repo 可省略，默认 <你的账号>/web-game-workbench）
GH_TOKEN=<PAT> sh scripts/github-setup.sh [owner/repo]

# 2) Sealos：优先 Hangzhou H / Beijing A 区域、核对 workspace 与余额；按 sealos/app.yaml
#    或 App Launchpad 表单部署（镜像 node:22-bookworm，容器端口 3000 开公网访问，启动命令见 app.yaml 注释）

# 3) 日常发布：先 npm test + git commit，再一键推送并等待线上版本切换
#    .env 里已有 PUBLIC_BASE_URL / UPDATE_TOKEN 时直接执行；否则显式传入
sh scripts/publish.sh
# 或：GH_TOKEN=<PAT> PUBLIC_BASE_URL=https://<你的域名> UPDATE_TOKEN=<令牌> sh scripts/publish.sh
```

自动更新链路：推代码到 GitHub `main` → 容器每 15s `git ls-remote` 发现新 commit → `git fetch + reset --hard`（`data/` 未跟踪不受影响）→ `public/*` 立即生效（刷新页面即见）、`package.json` 变化自动 `npm install`、`server/*` 变化优雅退出由 K8s 拉起新容器 → 前端轮询 `/api/version` 发现版本变化显示「新版本已就绪，点击刷新」。首次从旧版本升级需在 Sealos 应用管理里重启一次容器，之后全自动；也可在工作台链路面板点「立即检查更新」。

更完整的流程、插件契约与排障见 [WORKFLOW.md](./WORKFLOW.md)，版本记录见 [CHANGELOG.md](./CHANGELOG.md)。

## 注意事项

- `data/` 已被 `.gitignore` 忽略，**不要提交运行期用户配置**（`data/studio.json`）。
- 容器内 `data/` 位于容器可写层：自动更新与进程重启不会丢失，但容器被重建/重新调度时会随实例消失；需要跨实例长期保留时请为 `/app/data` 挂载持久卷。
- 公开部署时建议设置 `UPDATE_TOKEN`：访客只需打开根地址玩；管理员访问 `/?admin=1` 输入同一令牌解锁「游戏创作区 / 运行链路监控 / 链路调节按钮」，解锁后本机浏览器记住，可随时在顶栏「退出管理」回到纯大厅。
