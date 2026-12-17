# CHANGELOG

本项目所有值得记录的改动都写在这里，每次线上发布对应一条版本记录（遵循 Keep a Changelog 风格，版本号 SemVer）。
最新发布在最上方。

## [1.8.1] - 2026-12-17

### 阶段 4 · 改进对话闭环（用户原话，来自创作区「提交需求」待实现队列）

> 降低贪吃蛇移速，两方开局位置错开

### 调整：双人贪吃蛇默认更慢、双方上下错行开局

- **降低移速**：`server/games/snake.js` 新增 `DEFAULT_SPEED_MS = 200`——`defaults.speedMs`、引擎未指定速度时的默认值、`tickMs()` 缺省回退统一由 150ms 调为 200ms；速度档位在既有 100/130/150/200/260ms 基础上新增 **320ms · 悠闲**、**400ms · 漫步**，`sanitize` 速度白名单同步扩展；经典预设改为 `19×19 · 200ms`，休闲预设改为 `21×21 · 260ms`；创作区「推进节奏」下拉与规则摘要自动反映。
- **两方开局位置错开**：原先双蛇同处 `rows/2` 中线相向而行（不操作很快迎头相撞）。现改为青蛇在棋盘**上三分之一行**向右出发（`row = floor(rows/3)`，19 路为 y=6）、橙蛇在**下三分之一行**向左出发（`row = rows-1-row1`，19 路为 y=12），水平蛇身与长度不变，仍对称公平；进房间/重开/热更新自动生效。
- **线上配置**：发布后同步把线上 `data/studio.json` 的贪吃蛇默认速度设为 200ms，等待中的贪吃蛇房间自动热重开。
- **测试**：`test/simulate.js` 新增默认 200ms、320/400ms 档位、`sanitize`、`tickMs` 回退、13/19 路错行开局位置与自然直行 4 步不撞断言，更新旧默认值断言；共 **1617 项断言**。真浏览器 **174 项**、控制台零报错。

## [1.8.0] - 2026-12-17

### 阶段 4 · 改进对话闭环（用户原话）

> 你在这个界面的提交需求要同时接到响应的程序呀，点击提交需求后就进行代码的加工啊

### 新增：秒级「即时执行器」（提交需求 → 立刻接单改代码）

- **根因**：此前「提交需求」只把需求写入 `data/requests.json`，处理器是每小时运行一次的 WorkBuddy 定时自动化；点击后要等最长近 1 小时才开始加工。
- **新增 `scripts/wait-request.js`（即时执行器 / 需求监听）**：独立 Node 脚本，自动读取根目录 `.env`（`PUBLIC_BASE_URL` / `UPDATE_TOKEN`），每 3 秒轮询 `GET /api/studio/requests`：
  - 发现最早的 `pending` 需求 → 打印 `WB_WAIT_RESULT={"type":"request","request":{...}}` 并立刻退出（退出码 0），从而唤醒挂着它的本机 WorkBuddy 会话助手立即接单：`requests.sh doing` → 改代码 → 测试 → 提交 → `sh scripts/publish.sh` → `requests.sh review` 回填「待检验」；
  - 等待期间向 `POST /api/studio/runner` 上报心跳（`busy / note / host / startedAt`），并支持 `--interval`、`--max-seconds`、`--no-heartbeat`。
- **服务端新增即时执行器状态**：`GET /api/studio/runner`（管理员）返回 `{online, busy, note, host, startedAt}`（15 秒无心跳判离线）；`POST /api/studio/runner` 记录心跳，`online / busy / note` 变化时通过 Socket 广播 `runner-status`。两个接口均受 `adminGuard` 保护（访客 401）。
- **页面联动（`public/requests.js` + `index.html` + `style.css`）**：需求面板工具栏新增状态徽标 `#reqRunner`——离线时「⏱ 即时执行器离线 · 每小时定时任务兜底」，在线「⚡ 即时执行器：在线 · 提交即处理」，接单后「⚡ 即时执行器：正在加工（已接单 req-…）」；每 4 秒轮询 + 监听 Socket `runner-status` 实时切换；提交成功提示按在线状态说明「几秒内自动接单加工」或「已排入每小时定时任务队列」。
- **兜底不变**：即时执行器离线（WorkBuddy / 会话未打开）时，WorkBuddy 定时自动化每小时自动拉取；也可点「复制待办指令」手动触发。自动化提示词同步更新：无 pending 时检查超过 15 分钟未更新的 `[doing]` 并 `reopen` 后续跑。

### 测试与文档

- `test/simulate.js`：新增即时执行器 REST 断言（访客 GET/POST 401；带令牌初始离线 → 心跳后在线 → busy 接单 → 状态接口反映）；共 **1600 项断言**。
- `test/browser-e2e.js`：新增徽标断言（初始离线 → 模拟心跳后 Socket 实时在线 → busy 后「正在加工」→ 在线提交提示「自动接单」）；共 **174 项断言**、控制台零报错。
- 版本号 1.8.0；`README.md` / `WORKFLOW.md` 同步即时执行器与兜底路径。

## [1.7.0] - 2026-12-17

### 阶段 4 · 改进对话闭环（用户原话）

> 将贪吃蛇皮肤更改：以金木水火土五种元素为设计灵感，每次进入随机选择。要求皮肤华丽一点，带拖尾和流光特效，生成先让我检验再确定更新

> （退回意见）这个没有元素设计感，只是普通的变色，贪吃蛇身体不必是朴素的方块，重新设计

### 重构：贪吃蛇五行皮肤改为「元素造型」（蛇身不再是方块）

- **新增 `public/snake-art.js`（五行元素美术引擎 2.0，`window.SnakeArt`）**：把整条蛇当路径来画——由格子中心生成平滑圆角路径，再按元素用不同造型语言沿路径绘制，房间内棋盘与创作区待检验预览复用同一引擎（`SnakeArt.drawScene` / `SnakeArt.drawTile`）：
  - **金 · 鎏金（鎏金刃甲）**：沿身叠压的切面锭甲片（六边形刃片，亮面/暗面/棱线/中脊）、刃脊亮芯、后掠双刃翼 + 矛尖头盔（额嵌宝石、窄缝眼），沿身扫过的刃光与十字星芒、环绕星屑，尾刃收尖。
  - **木 · 青藤叶灵（青藤叶灵）**：藤蔓脊（暗槽 + 亮芯）、左右交替的摆动叶片（渐变叶面 + 叶脉）、每六站一朵粉色花苞、飘飞花瓣、卷须尾；头部为叶苞形蛇首 + 主侧叶脉 + 后掠双嫩叶。
  - **水 · 沧澜水灵（沧澜水灵）**：随时间横向起伏的流动水带（尾→头渐变 + 青色外发光）、深水层、受光侧双道高光与细波光、贴边泡沫与上浮气泡、尾部水滴飞溅；头部为水滴形水灵 + 浪卷高光 + 后侧水珠。
  - **火 · 赤焰炎灵（赤焰炎灵）**：外焰光晕 + 抖动外焰带 + 内焰带 + 焰心亮线四层，沿身两侧交替、逆风向后上方舔动的双层火舌（随帧闪动），上升余烬；头部为五舌焰冠 + 火球 + 摇曳顶焰 + 炽亮斜眼；尾部火星。
  - **土 · 磐岩晶兽（磐岩晶兽）**：岩脉底衬 + 交错咬合的 7 边形巨岩块（受光面/背面弧光/裂纹/呼吸发光的矿脉金纹/附带琥珀晶石碎片）、浮尘砂砾、尾部滚落碎石；头部为巨岩头颅 + 后掠晶簇 + 石刻发光符文 + 琥珀竖瞳眼。
  - **统一叠加**：尾部拖尾残影（各元素分别为刃片碎光 / 叶片 / 水滴 / 火星 / 碎石尘土）、沿蛇身从头流向尾的流光彗星（光尾 + 十字星芒）、元素专属食物造型（金晶 / 灵果 / 露珠 / 炎珠 / 琥珀晶簇）、专属场景底色与四角符纹。
- **`server/games/snake.js`**：`SKINS` 扩充为完整元素调色板——每套新增 `epithet`（元素名号）、`core`（亮色）、`shade`（暗色）、`accent`（强调色）、`bg`（专属场景底色），保留 `snakes / head / food / glow / grid / trail / aura / element` 兼容字段；随机五行、旧 id 别名迁移、热更新逻辑不变。
- **`public/client.js`**：`drawBoard` 在 `eng.kind === 'snake'` 时改由 `SnakeArt.drawScene` 渲染（返回棋盘度量供落点/特效复用）；旧方块绘制保留为 `/snake-art.js` 加载失败时的兜底（`drawSnakeLegacy`）；`FALLBACK_SKINS` 同步新字段。
- **`public/requests.js`**：待检验卡片缩略图改调 `SnakeArt.drawTile`（9×9 小场景：元素蛇身 + 食物 + 拖尾 + 流光 + 名称与名号），检验文字更新为元素造型说明。
- **`public/index.html`**：在 `studio.js / requests.js / client.js` 之前加载 `/snake-art.js`。

### 测试

- `npm test`：1588 项断言全部通过；新增 `snake-art.js` 静态可访问与元素绘制函数检查、五套皮肤调色板字段（`epithet / core / shade / accent / bg`）与元素顺序断言、美术引擎路径插值（首尾 0→1、拐角平滑过渡、单位切向量）单测。
- `npm run test:browser`：169 项断言全部通过、控制台零报错；新增贪吃蛇房间真实对局验收——`SnakeArt 2.0` 加载、进入蛇房显示「蛇皮肤」下拉（6 项）、双人准备开局并转向保持对局、画布亮色像素实际绘制、逐套切换金/木/水/火/土皮肤像素指纹两两不同、木皮肤含成片青绿像素、火皮肤含成片橙黄火焰像素、本地记忆与「跟随工作台默认」清除覆盖，并输出火 · 赤焰房间截图 `desktop-snake-huo.png`。
- 版本号升至 `1.7.0`（`package.json` 与 `package-lock.json` 顶层两处同步）。

## [1.6.1] - 2026-12-17

### 修复

- **自动更新不再清空运行数据**：此前自更新触发 `process.exit(0)`，K8s 重建容器会丢弃可写层里的 `data/`（`studio.json` 与 `requests.json`）——本轮线上发布即导致刚提交的自由迭代需求与创作区配置丢失。现改为容器内热交接重启：`server/index.js` 收到 `onRestart` 后关闭旧服务释放端口 → 在同一容器内 `spawn` 新的 `node server/index.js` 接手 → 父进程（PID 1）常驻不退出并转发 SIGTERM/SIGINT；子进程异常退出才交由容器重启兜底。自动更新后 `data/` 里的创作区配置、自由迭代需求与已记住的状态均保留。
- `server/updater.js` 新增 `onRestart` 回调（默认仍回退 `process.exit(0)`），测试与本地 `AUTO_UPDATE` 关闭时行为不变。
- 版本升至 `1.6.1`，测试断言同步。

## [1.6.0] - 2026-12-17

### 阶段 4 · 改进对话闭环（用户原话）

> 我这条命令是否正在执行，如果没有，实现这种命令解决的路径搭建

> （创作区自由迭代需求）将贪吃蛇皮肤更改：以金木水火土五种元素为设计灵感，每次进入随机选择。要求皮肤华丽一点，带拖尾和流光特效，生成先让我检验再确定更新

### 新增

**需求自动处理路径（提需求不再需要手动转发）**
- 状态机扩展为 `pending` 待实现 → `doing` 实现中 → `review` 待检验 → `done` 已实现（另含 `rejected` 已搁置）；新增需求字段 `feedback`（退回意见）与 `confirmedAt`（确认时间）。
- 新增接口 `POST /api/studio/requests/confirm`（管理员确认采用：待检验/实现中 → 已实现）与 `POST /api/studio/requests/reopen`（退回修改：回到待实现并记录退回意见，写进下次待办指令）；均走 `adminGuard`（访客 401）。
- 创建 WorkBuddy 定时自动化「网页联机游戏工作台 · 自由迭代需求自动处理」（`FREQ=HOURLY;INTERVAL=1`，工作目录为本项目）：每小时运行 `sh scripts/requests.sh list`，存在 `pending` 需求则逐条实现 → `npm test`（界面改动加 `node test/browser-e2e.js`）→ 升版本 → `CHANGELOG` → commit → `sh scripts/publish.sh` → `review` 回填待检验；无需求直接结束。也可继续用「复制待办指令」立即触发。
- `scripts/requests.sh` 新增 `review` / `confirm` 子命令，`reopen` 改为走退回接口并可带退回原因，`list` 显示待检验统计、退回意见；前端提交后的提示改为「已入队，助手定时任务每小时自动拉取，实现后先待检验」。

**先检验再确定更新（待检验卡片 + 动画预览）**
- `public/requests.js`：`review` 需求渲染专属检验卡片——候选预览 Canvas（金/木/水/火/土 5 套皮肤并排动画，含拖尾、外发光与流光彗星，与房间内同一套绘制语言）、不满意原因输入框、「✓ 确认采用（标为已实现）」「↺ 退回修改」按钮；退回意见会在卡片与需求列表显示。
- `public/style.css` 追加待检验状态徽标、检验卡片、预览画布、退回意见与按钮样式（760px 以下自适应）。

**贪吃蛇五行皮肤（金木水火土 + 随机 + 拖尾流光）**
- `server/games/snake.js`：`SKINS` 改为 5 套元素皮肤——金 · 鎏金 / 木 · 青森 / 水 · 沧澜 / 火 · 赤焰 / 土 · 磐岩，各带 `snakes / head / food / glow / grid / trail / aura / element`；新增默认选项 `random`（随机五行），每次创建 / 重开房间引擎随机解析为五行之一并下发 `engine.skin`（同房双方一致），快照新增 `skinChoice`；`sanitize / describe / presets` 同步适配；旧皮肤 id（classic/neon/lava/ocean/mono）通过别名映射到对应五行，旧配置与旧本地覆盖平滑迁移。
- `public/client.js`：`drawSnake` 重写为五行华丽渲染——蛇尾拖尾残影（渐隐光斑随流动相位拖曳）、蛇身外发光渐变、沿身体从头流向尾的流光彗星、元素粒子（金=四角星、木=叶片、水=气泡环、火=焰滴、土=岩晶）、五行氛围光晕；房间内「蛇皮肤」下拉可按五行逐个体验并本地覆盖（`localStorage.wb_snake_skin`），旧 id 自动映射。

### 测试

- `npm test`：1571 项断言全部通过；新增 `review / confirm / reopen` 接口与单测（含越权 401）、五行皮肤目录 / 随机解析覆盖 5 套 / 别名迁移 / 非法回落 / 摘要、蛇房皮肤热更新断言同步更名。
- `node test/browser-e2e.js`：148 项断言零报错；新增待检验卡片渲染、预览画布实际绘制（中心像素非透明）、退回修改附意见、再次待检验、点击确认采用、统计更新，以及五行皮肤下拉默认「随机五行」与切回校验。

### 变更

- `package.json` 版本升至 `1.6.0`；`README.md`、`WORKFLOW.md` 更新自动处理路径、待检验确认流程、五行皮肤与测试数字；`public/index.html` 更新自由迭代说明文案。
- 线上生产配置的默认皮肤切换为 `random`（随机五行），待在创作区检验确认。

## [1.5.0] - 2026-12-17

### 阶段 4 · 改进对话闭环（用户原话）

> 游戏创作区要有更多自由度，比如在贪吃蛇大战中我想增设不同的皮肤，当然，我的要求可能更多，全部预设不实际，所以你在创作区对应位置应该增加对话框，我可以更自由地让你改动迭代对应的游戏，让后你对接到代码中实现

### 新增

**创作区「💬 自由迭代」需求对话（不依赖预设的改进闭环）**
- 新增创作区第 5 个页签「自由迭代」：选目标游戏（全站 / 5 种玩法）与改动层级（`any / logic / art / music / fx / gameplay / ui`），用自然语言写需求；对话气泡展示历史需求、状态与助手回填的实现说明。
- 四层创作面板与底层逻辑页共 5 个「💬 就此提需求」快捷入口，点击自动切到需求面板并预填层级 / 当前游戏；支持 `Ctrl / ⌘ + Enter` 发送。
- 「复制待办指令」生成 `改进（来自游戏创作区 · 自由迭代需求）：① [双人贪吃蛇 · 玩法机制] …`，可直接粘进对话窗口让助手立即处理；需求状态 `pending → doing → done`（可 reopen / reject / drop）。
- 服务端 `server/requests.js`：需求池上限 200、文本清洗与长度校验、状态 / 说明 / 版本回填、持久化 `data/requests.json`（`data/` 已忽略，自动更新不覆盖）、`promptFor()` 待办指令生成。
- 新增 5 个仅管理员接口：`GET /api/studio/requests`、`GET /api/studio/requests/prompt`、`POST /api/studio/requests`、`POST /api/studio/requests/update`、`POST /api/studio/requests/remove`，全部走 `adminGuard`（访客 401）；Socket 事件 `studio-requests` 在连接即发与每次变化时广播，管理端多开实时同步。
- `scripts/requests.sh`：`list / prompt / add / doing / done / reopen / reject / drop`，自动加载 `.env`，供助手拉取线上需求、发布后回填「已实现 · v1.5.0」说明，完成「提需求 → 改代码 → 上线 → 回填」闭环。

**首个自由度案例：双人贪吃蛇 5 套皮肤**
- `server/games/snake.js` 新增 `SKINS`：经典青橙 / 霓虹紫绿 / 熔岩红金 / 深海蓝白 / 极简黑白，各含双蛇配色、蛇头色、食物渐变、辉光与棋盘格纹；`skin` 加入 `fields` / `presets` / `defaults` / `sanitize` / `describe`，快照下发 `skin`，`catalog()` 下发 `skins`。
- 创作区底层逻辑自动生成「默认皮肤」下拉，切换后规则摘要与等待中蛇房热重开同步；房间内新增「蛇皮肤」下拉，玩家可本地覆盖（`localStorage.wb_snake_skin`），可选择「跟随工作台默认」，不影响服务端判定与其他玩家。
- `public/client.js` 的 `drawSnake` 按当前皮肤绘制双蛇、食物渐变、辉光与格纹；新增一套皮肤只需在 `SKINS` 追加一项，目录 / 表单 / 预设 / 渲染自动适配。

### 测试

- `npm test`：1532 项断言全部通过；新增自由迭代需求模块单测（校验 / 状态流转 / 待办指令 / 持久化 / 重启恢复 / 上限）、需求 REST 接口与越权 401、皮肤字段与目录、蛇房快照与热更新皮肤断言。
- `node test/browser-e2e.js`：138 项断言通过、控制台零报错；新增自由迭代对话框全流程（提交 → 对话气泡 → 复制待办指令 → 助手经接口回填状态 → Socket 广播显示「已实现 · 1.5.0」）、5 个快捷入口、创作区皮肤下拉与房间内皮肤选择器隐藏态，并保留桌面 1440 / 移动端 390 无横向溢出与原全流程验收。

### 变更

- `package.json` 版本升至 `1.5.0`；`README.md` 补充第五层创作区、需求接口、皮肤、脚本与测试数字；`WORKFLOW.md` 阶段 4 增加「从创作区需求池拉需求 / 发布后回填状态」两步并记录本轮改进。

## [1.4.0] - 2026-12-17

### 阶段 4 · 改进对话闭环（用户原话）

> 1.让客户端只有联机大厅的内容，我这里的工作台才可以更改游戏内容
> 2.一个进入某个游戏类型房间后，对应的联机大厅显示在线人数，方便用户确定加入哪个游戏

### 新增

**访客 / 管理员分离（令牌解锁工作台）**
- 访客打开根地址只看到「01 联机大厅 · 匹配链接区」与房间对局：`<body>` 默认无 `admin-mode`，`#sec-studio`（游戏创作区）、`#opsPanel`（运行链路监控）、创作区导航与「管理模式 / 退出管理」均通过 CSS `body:not(.admin-mode)` 隐藏，大厅自动单列居中。
- 管理入口：访问 `/?admin=1` 弹出令牌门禁 `#adminGate`，输入 `UPDATE_TOKEN` → `POST /api/admin/login` 校验 → 通过后写入 `localStorage.wb_admin`、`<body>` 加 `admin-mode` 展示创作区与链路监控；地址栏自动去掉 `?admin=1`；刷新后自动校验已记住的令牌恢复管理模式；顶栏「退出管理」清除令牌回到纯大厅。
- 服务端权限边界：`POST /api/studio/generate|apply|reset|logic`、`GET /api/ops` 与 `/api/admin/*` 统一走 `adminGuard`（设置 `UPDATE_TOKEN` 后必须带 `x-update-token`，否则 401）；`GET /api/studio`（访客渲染已采用壁纸/配乐/特效所需）与 `GET /api/lobby` 保持公开只读。`studio.js` 的写请求自动附带 `localStorage.wb_admin` 令牌，401 时提示通过 `?admin=1` 解锁。
- 管理解锁校验 `POST /api/admin/login` 失败时返回 `200 + {ok:false, error}`（而非 401），避免浏览器把输错令牌记录为控制台网络报错。
- 访客端不再轮询 `/api/ops`（仅版本检查每 20s 查 `/api/version`）；解锁后自动开始每 3s 轮询链路监控。

**联机大厅在线人数与可加入房间**
- 服务端 `RoomManager.lobbySummary()`：按玩法统计在线人数（已入座且连接中）、房间数、等待中 / 对战中房间数，以及可加入房间列表（等待中且仅 1 人、房主在线：房号 / 游戏 / 房主昵称 / 规则摘要）。
- 新增 `GET /api/lobby`（公开）与 Socket 事件 `lobby-stats`：新连接即发一份；建房、加入、断线重连、开局、结算、再来一局开局、离开、掉线、断线超时移除、解散全部房间等节点由 `_notifyLobby()` 实时广播。
- 前端大厅：每张玩法卡新增实时在线行「● 在线 N 人 · 可加入 M 间 / 暂无在线」；新增「在线房间 · 等待加入」卡片（顶部提示当前在线人数与可加入间数），列出等待中房间并可点「加入房间」直接入座（未填昵称会提示先填昵称）。

### 测试

- `npm test`：1439 项断言全部通过；新增创作区写入 / `/api/ops` 对访客 401 与带令牌可用、`/api/admin/login` 校验、`/api/lobby` 与 `lobby-stats` 实时推送（建房在线 1 人 + 出现可加入房间 → 第二人加入在线 2 人且不可加入 → 开局切对战中 → 全部离开归零；多玩法并存按类型分别统计）。
- `node test/browser-e2e.js`：114 项断言通过、控制台零报错；新增访客视角（创作区/链路监控/管理入口不可见、越权接口 401）、大厅实时在线人数与列表一键加入、`?admin=1` 令牌门禁（错令牌拒绝 / 正确令牌解锁 / 刷新记住 / 退出管理），并保留桌面 1440 与移动端 390 无横向溢出及原全流程验收。

### 变更

- 顶栏导航「01 匹配链接区」改为「01 联机大厅」，区块标题改为「联机大厅 · 匹配链接区」；`package.json` 版本升至 `1.4.0`。
- 文档同步：`README.md` 增加管理入口与权限边界、`/api/lobby` 与 `/api/admin/login` 接口说明；`WORKFLOW.md` 更新阶段 1/3/4 验收与排障条目。

## [1.3.0] - 2026-12-17

### 阶段 0 · 需求清单（双方确认值）

| 项目 | 确认结果 |
| --- | --- |
| 游戏类型 | 多游戏工作台，内置 5 种：五子棋、四子棋、井字棋、黑白棋、双人贪吃蛇 |
| 单局人数 | 2 人 |
| 胜负与规则 | 经典规则（N 连判胜；黑白棋夹击翻转、终局数子；贪吃蛇吃果生长、撞墙/撞身/迎头出局） |
| 实时性 | 两类族并存：回合制（可选每手限时，超时自动落子）+ 实时制（服务端定时 tick） |
| 房间机制 | 6 位房号（大写去易混字符）+ 快速匹配（只匹配同类型）+ 准备/开始 + 再来一局 |
| 分享形态 | `?room=CODE` 房间链接，打开显示邀请横幅，填昵称自动加入；可一键复制 |
| 视觉风格与移动端适配 | 深色科技感一体化页面；桌面 1440 与移动端 390 均无横向溢出 |
| 断线重连策略 | 本机 `localStorage` token，默认 60 秒宽限期自动回座 |
| 多游戏扩展 | 游戏插件契约（`server/games/<id>.js` 导出 def 并注册），房间/监控/创作区/前端自动适配 |
| 创作区可调项 | 四层：底层逻辑（按游戏分桶）、美术资源、音乐音效、特效氛围；均为「生成候选 → 预览/试听 → 采用替换」，持久化到不入库的 `data/studio.json` |

### 新增

**01 匹配链接区**
- 游戏类型卡片（5 张，族别徽章 + 规则摘要 + 当前规则联动），创建房间 / 快速匹配 / 房号加入 / `?room=CODE` 邀请链接 / 复制链接。
- 服务端权威规则引擎：`GridGame` 通用网格（N 连、重力四子棋、黑白棋翻转变体）与实时双蛇引擎；非法/越界输入由服务端拒绝并回滚；结算不切换 `current`。
- 回合制限时由服务端自动落子并广播 `turn-timeout`；实时制按插件 `tickMs` 推进并广播快照；旧定时器由 `turnSeq` 守卫防污染。
- 断线重连（token 宽限期 60s）、再来一局双人同意、离开判负原因「对手离开了房间」、管理员暂停期间拒绝新建房间。
- 运行链路监控与调节面板：代码源 → 运行容器 → 在线对局三段状态灯与指标；活跃房间列表（游戏名 · 玩家 · 规则摘要 · 手数）、游戏分布、内存/在线数每 3s 刷新；一键「立即检查更新 / 全员加载新版 / 暂停恢复 / 解散全部房间 / 全员公告」；`/api/admin/*` 支持 `UPDATE_TOKEN` 令牌保护。

**02 游戏创作区**
- 底层逻辑：按插件 `fields` schema 动态表单 + 预设按钮；`logic[gameId]` 分桶保存；修改后只热重开该游戏的等待中房间。
- 美术资源：本地确定性生成程序化 SVG 壁纸（7 种风格 × 9 套调色板，1600×900），候选 4 张，采用后全站背景即时替换。
- 音乐音效：生成式 32 步循环配乐（4 种音阶、低音铺底、BPM 可变，候选 3 首）与落子/吃果/胜利/失败音效（候选 4 套），支持 WebAudio 合成试听/试放；静音偏好持久化在 `localStorage.wb_music`。
- 特效氛围：粒子方案（move/eat/win 的粒子数量、大小、速度、寿命、重力、形状 + 调色板 + 光环/震动/闪屏），候选 4 套；落子/吃果/取胜触发对应动效。
- 通用机制：`POST /api/studio/generate|apply|reset|logic`；草稿池内存 Map 上限 160 条 FIFO；采用后 `revision++` → 写 `data/studio.json` → `studio-update` 广播全站在线页面。
- 支持 `?tab=art|music|fx|logic` 直达创作区分页。

**多游戏插件框架**
- 注册表 `server/games/index.js`：`defs / getDef / catalog / sanitizeCfg / engineFor / DEFAULT_ID`；未知游戏返回「未知的游戏类型：…」。
- 5 个内置插件：`gomoku`、`connect4`、`tictactoe`（内联 `commonTurnFields` 定义）、`reversi`、`snake`；覆盖回合制网格与实时对战两大家族。
- 公共快照字段、两族调度、按游戏分桶的创作区逻辑与 ops 统计全部就绪；`WORKFLOW.md` 记录插件契约与新增玩法清单。

**自更新与发布链路**
- `server/updater.js`：容器内 `AUTO_UPDATE=1` 每 15s `git ls-remote` → `fetch --depth 1 + reset --hard` → `package.json` 变化自动 `npm install --omit=dev` → `server/*` 变化广播 `server-restarting` 后优雅退出；`public/*` 变化由前端轮询 `/api/version`（20s）与 `/api/ops`（3s）发现并弹出刷新横幅。
- 静态资源响应带 `Cache-Control: no-cache, no-store, must-revalidate`。
- 新增 `scripts/start.sh`（幂等 clone/fetch + 安装依赖 + `exec node`）、`Dockerfile`、`.dockerignore`、`sealos/app.yaml`、`scripts/github-setup.sh`、`scripts/publish.sh`。
- 新增 `README.md`、`WORKFLOW.md`、`CHANGELOG.md`。
- `package.json`：版本 `1.3.0`，`test` 脚本；devDependencies 增加 `socket.io-client`（联机测试用）。

### 修复（开发期）

- `server/games/index.js` 注册表引用了 `require('./snake')` 模块对象而非 `.def`，导致 `snake` 未注册。
- 贪吃蛇橙蛇初始身体方向与蛇头朝向相反，首 tick 即撞自己；修正为蛇头最左、身体在右。
- `joinRoom` 对局中房间先报「房间已满」而非「对局进行中，无法加入」；调整判断顺序。
- `leave` 默认原因改为「对手离开了房间」，与结算副标题一致。
- 前端 `updateTurnHint` 对等待中（尚无引擎快照）房间未显示等待提示；补齐 `waiting` 分支。
- 新一局开始时结算浮层隐藏但「再来一局」按钮仍禁用；在 `renderRoom` 中复位按钮与提示。
- 页面缺少 favicon 导致浏览器控制台 404；补充 data-URI favicon。

### 验收

- `npm test`：**1374 项断言全部通过**（插件契约、5 种引擎规则、生成器确定性、服务端 REST + 真实 Socket.IO 双人联机、断线重连、超时自动落子、管理员令牌、公告/暂停/解散、重启持久化与旧版扁平逻辑配置迁移到 `logic.gomoku`）。
- `node test/browser-e2e.js`：**69 项断言全部通过，控制台零报错**；无头 Edge 覆盖桌面 1440 与移动端 390 无横向溢出、选卡联动、改底层逻辑（五子棋 13×13 / 4 连）、创建房间 → 第二客户端加入 → Canvas 落子四连判胜 → 结算特效 → 再来一局、离开、四类创作资源生成/试听/试放/采用、刷新后持久化、逻辑重置、音乐开关、移动端布局。

### 阶段 2 / 3 · 上线记录（2026-12-17）

- GitHub 公开仓库：`wanfeng-hub/web-game-workbench`（Public，`main`），经浏览器页面创建，用仓库级 SSH Deploy Key（写权限）推送；首个提交 `d8108aa`。
- Sealos 部署：Hangzhou H / My Workspace，应用 `web-game-workbench` 运行中；镜像 `node:22-bookworm`，端口 3000 开公网访问，启动命令 `/bin/sh -c` + 内联 `git clone → exec sh /app/scripts/start.sh`，环境变量 `REPO_URL / BRANCH=main / APP_DIR=/app / PORT=3000 / AUTO_UPDATE=1 / UPDATE_TOKEN`。
- **线上地址**：<https://qfrjpuzmewyx.sealoshzh.site>（`?room=CODE` 即邀请链接；管理员令牌存本机被忽略的 `.env`，未入库）。
- 线上验收：`/health` 返回 `ok:true, version:1.3.0-d8108aa, autoUpdate:true`；`/api/catalog` 返回 5 种游戏；首页渲染两区；线上生成美术候选并采用成功；双人 Socket 联机（建房 → 加入 → 准备 → 井字棋 5 手判胜，两端快照一致 → 再来一局）全部通过；`/api/admin/reload` 无令牌 401、带线上令牌 200。
- `scripts/publish.sh` 自动加载仓库根 `.env` 中的 `PUBLIC_BASE_URL` / `UPDATE_TOKEN`，日常发布收敛为 `sh scripts/publish.sh`。

### 阶段状态

- [x] 阶段 0 需求布置（已确认）
- [x] 阶段 1 基础版 + 多游戏插件框架 + 一体化集成页面（本地实现与验收完成）
- [x] 阶段 2 GitHub 公开仓库建仓与推送
- [x] 阶段 3 Sealos 部署上线并取得可分享网址
- [ ] 阶段 4 改进对话闭环首轮验证
