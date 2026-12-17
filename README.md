# 网页联机游戏工作台 · web-game-workbench

分享一个网址链接，好友点开即可联机游玩。打开根地址就是一体化集成页面，不设独立后台、不需要登录：

**线上地址**：<https://qfrjpuzmewyx.sealoshzh.site>（Sealos 杭州 H · My Workspace；在其后加 `?room=CODE` 即邀请链接）

- **01 匹配链接区**：游戏类型卡片（5 种玩法）→ 创建房间 / 快速匹配 / 6 位房号加入 → 复制 `?room=CODE` 分享链接 → 双方准备 → 对局 → 结算 → 再来一局；右侧（窄屏自动堆叠到下方）是「运行链路监控与调节」面板。
- **02 游戏创作区**：底层逻辑（按游戏分页签的动态表单）、美术资源、音乐音效、特效氛围四层，全部支持 **生成候选 → 预览/试听 → 采用替换**，采用后实时广播到所有在线页面并持久化。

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
| 双人贪吃蛇 `snake` | 实时对战 | 19×19 · 150ms/步 · 撞墙出局 | 青蛇 / 橙蛇 | 13–21 边长、推进节奏、撞墙/穿墙 |

通用能力：服务端权威校验（客户端只发意图、只收快照）；6 位房号（字符集 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`）；`quickMatch` 只匹配同类型等待中房间；断线重连（`localStorage` 中的 token，默认 60 秒宽限期）；回合制限时到点由服务端自动落子（`turn-timeout`），实时制由服务端定时 tick 广播；等待中的房间会随规则热更新自动重开，对局中的房间不被打断。

## 目录结构

```
server/index.js        Express + Socket.IO 入口、REST、Socket 事件、/health、/api/version、/api/ops、/api/studio*、/api/admin/*
server/rooms.js        房间管理：建房/加入/匹配/准备/落子/再来一局/离开/断线重连/回合计时/实时 tick/规则热更新
server/games/index.js  游戏注册表 + 插件定义（gomoku / connect4 / tictactoe 内联，reversi / snake 引入）
server/games/grid.js   GridGame 通用网格引擎（N 连判胜、gravity 重力、reversi 变体）
server/games/reversi.js  黑白棋插件（夹击翻转、无子可下自动跳过、终局数子）
server/games/snake.js  实时对战插件（双蛇 tick、食物生长、撞墙/撞身/迎头判定、穿墙）
server/generator.js    创作区本地确定性生成器（程序化 SVG 壁纸 / 生成式编曲 / 音效参数 / 特效方案）
server/studio.js       创作区状态：候选草稿池（160 条 FIFO）、采用/重置、持久化 data/studio.json
server/updater.js      在线自更新：git ls-remote 轮询 → fetch/reset → 自动 npm install / 优雅重启
public/index.html      一体化集成页面（01 匹配链接区 + 02 游戏创作区）
public/client.js       大厅/房间/棋盘/输入/动效/链路面板/版本检查
public/studio.js       创作区面板、WebAudio 合成器、粒子特效覆盖层、背景应用
public/style.css       响应式样式（桌面 1440 / 移动 390 无横向溢出）
scripts/start.sh       幂等启动脚本（clone 或 fetch+reset → npm install → exec node）
scripts/github-setup.sh  GitHub API 建公开仓库 + 推送（凭据只走 GH_TOKEN 环境变量）
scripts/publish.sh     一键发布：push → 触发线上更新 → 轮询 /api/version 校验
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

引擎快照公共字段：`kind / cols / rows / size / current / winner / moveCount / lastMove / winLine / firstPlayer`；`grid` 另含 `winLength / gravity / board / variant / counts / legal / passed`；`snake` 另含 `snakes / food / wrap / speedMs / tickMs / eatSeq / lastEat / winnerReason / winType`。完整契约、两族调度细节与新增玩法清单见 [WORKFLOW.md](./WORKFLOW.md#插件契约阶段-1a)。

## 创作区（四层，缺一不可）

| 层 | 页签 | 生成 kind | 候选数 | 说明 |
| --- | --- | --- | --- | --- |
| 底层逻辑 | 底层逻辑 `?tab=logic` | 无（表单调参） | — | 按游戏分桶 `logic[gameId]` 独立保存，`POST /api/studio/logic {game,...}` 只改该游戏并热重开其等待中房间 |
| 美术资源 | 美术资源 `?tab=art` | `art` | 4 | 程序化 SVG 壁纸（7 种风格 × 9 套调色板），采用后全站背景替换 |
| 音乐音效 | 音乐音效 `?tab=music` | `music` / `sfx` | 3 / 4 | 32 步循环生成式配乐（4 种音阶、低音铺底）与落子/吃果/胜利/失败音效，可试听 |
| 特效氛围 | 特效氛围 `?tab=fx` | `fx` | 4 | 粒子方案（move/eat/win 的粒子数量/大小/速度/寿命/重力/形状 + 调色板 + 光环/震动/闪屏） |

- 通用流程：`POST /api/studio/generate {kind, prompt?, count?, seed?}` 生成候选进入内存草稿池（上限 160 条 FIFO，不改正式配置）→ 前端展示缩略图/试听/标签 → `POST /api/studio/apply {category, id}` 采用（`category`：`art` / `music` 或 `bgm` / `sfx` / `fx`）→ `revision++` → 持久化 → `io.emit('studio-update', state)` 全站在线页面即时生效。
- `POST /api/studio/reset {category?, game?}`：`category` 为 `art|music|sfx|fx|logic|all`，缺省 `all`；`logic` 带 `game` 只重置该游戏。
- 生成完全本地确定性（FNV 哈希 + mulberry32 PRNG，同 seed 可复现），不依赖外部素材与 API Key。
- 持久化：正式配置写入 `data/studio.json`（已被 `.gitignore` 忽略，自动更新 `git reset --hard` 不会清除）；`STUDIO_FILE` 可改路径，`STUDIO_PERSIST=0` 关闭。草稿池只在内存，服务重启后未采用候选失效，已采用配置不受影响。
- 浏览器自动播放策略：`AudioContext` 在首次 `pointerdown` 时 `resume()`；配乐默认开启，静音偏好保存在 `localStorage.wb_music`。

## HTTP / Socket 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | `{ok, version, uptime, autoUpdate, paused}` 健康检查 |
| GET | `/api/version` | 版本 / commit / updateCount / lastError / startedAt（前端每 20s 轮询发现新版本） |
| GET | `/api/catalog` | 默认游戏 + 全部游戏插件目录（前端卡片与动态表单的数据源） |
| GET | `/api/studio` | 创作区当前状态（含 `revision`、`summaries` 规则摘要） |
| POST | `/api/studio/generate` | `{kind, prompt?, count?, seed?}` 生成候选（不采用不生效） |
| POST | `/api/studio/apply` | `{category, id}` 采用草稿池候选 |
| POST | `/api/studio/reset` | `{category?, game?}` 重置一层或全部 |
| POST | `/api/studio/logic` | `{game, ...patch}` 修改某游戏底层逻辑并热重开其等待中房间 |
| GET | `/api/ops` | 链路监控：在线数、房间分布、活跃房间、游戏分布、版本、自更新状态、`lastTimeout` 等 |
| POST | `/api/admin/update` | 立即检查更新（可能触发服务重启） |
| POST | `/api/admin/pause` | `{paused}` 暂停/恢复「新建房间」 |
| POST | `/api/admin/dissolve` | 解散全部房间 |
| POST | `/api/admin/announce` | `{text}` 向全部在线页面广播公告（≤200 字） |
| POST | `/api/admin/reload` | 广播 `force-reload`，让所有在线页面刷新 |

`/api/admin/*` 复用 `UPDATE_TOKEN` 保护：设置了该环境变量时请求须带 `x-update-token` 头，否则 `401`；未设置时工作台按钮直接可用。

Socket.IO 事件（客户端 → 服务端，均带 ack）：`create-room {game,name,token}`、`quick-match {game,name,token}`、`join-room {code,name,token}`、`resume {token,code}`、`ready {ready}`、`move {move}`、`rematch`、`leave`。

Socket.IO 事件（服务端 → 客户端）：`room`、`room-closed`、`game-over`、`turn-timeout`、`studio-update`、`announce`、`version-updated`、`server-restarting`、`force-reload`、`service-state`。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 监听端口（Sealos 容器端口填 3000） |
| `AUTO_UPDATE` | 未设置=关；容器脚本默认 `1` | `1` 开启每 15s 检查 GitHub 新 commit 并自动 fetch/reset；`server/*` 变化时优雅退出，由 K8s 拉起新容器 |
| `REPO_URL` | `origin` | 公开仓库地址（`scripts/start.sh` 也用它做首次 clone） |
| `BRANCH` | `main` | 部署/更新分支 |
| `REPO_DIR` | 项目根 | 运行期代码目录（`scripts/start.sh` 自动设为 `APP_DIR`） |
| `UPDATE_POLL_MS` | `15000` | 自更新轮询间隔 |
| `UPDATE_TOKEN` | 空 | 设置后 `/api/admin/*` 需要 `x-update-token` |
| `STUDIO_FILE` | `data/studio.json` | 创作区正式配置持久化路径 |
| `STUDIO_PERSIST` | 开启 | `0` 关闭持久化（测试用） |
| `APP_DIR` | `/app`（容器） | `scripts/start.sh` 的代码目录 |

`scripts/github-setup.sh` 与 `scripts/publish.sh` 使用的一次性变量：`GH_TOKEN`（GitHub PAT，只经环境变量与单次请求头传递，不写入仓库文件，remote 保持无凭据 https 地址）、`PUBLIC_BASE_URL`、`UPDATE_TOKEN`、`WAIT_SEC`。`scripts/publish.sh` 会自动加载仓库根目录被忽略的 `.env`（可写入 `PUBLIC_BASE_URL` / `UPDATE_TOKEN`，例如线上部署用的 `.env`），因此日常发布只需 `sh scripts/publish.sh`。

## 测试与验收

- `npm test`：1374 项断言，覆盖插件契约、5 种引擎规则（非法输入、胜负、平局、翻转、穿墙、撞身、迎头）、生成器确定性、服务端 REST + 真实 Socket.IO 双人联机全流程、管理员令牌、超时自动落子、ops、公告/暂停/解散、重启持久化与旧版扁平逻辑配置迁移。
- `npm run test:browser`：真实无头 Edge/Chrome 69 项断言，覆盖桌面 1440 与移动端 390 布局无横向溢出、控制台零报错、切卡联动、改底层逻辑、创建房间、第二客户端加入、Canvas 点击落子四连判胜、结算特效、再来一局、离开、四类创作资源生成→试听/试放→采用、刷新持久化、逻辑重置、音乐开关。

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
- 公开部署时建议设置 `UPDATE_TOKEN`，并在工作台「链路面板 → 管理员令牌」输入同一令牌后再使用调节按钮。
