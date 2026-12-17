'use strict';

/**
 * 可选的真浏览器验收（CDP 直连无头 Edge / Chrome，无第三方依赖）：
 *   node test/browser-e2e.js
 * 覆盖：桌面 1440 与移动端 390 无横向溢出、控制台零报错、
 *       游戏卡/规则联动、创建房间、与 Node 第二客户端双人联机、落子、四连判胜、
 *       再来一局、离开、创作区四层生成→预览/试听→采用、逻辑热更新与重置。
 * 截图输出到系统临时目录 wb-shots 下（路径会打印）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { io: ioClient } = require('socket.io-client');
const { startServer } = require('../server/index.js');

let passed = 0;
function ok(cond, msg) {
  if (cond) {
    passed++;
    return;
  }
  console.error('❌ 失败：' + msg);
  throw new Error(msg);
}
function inc(actual, expected, msg) {
  ok(String(actual).indexOf(expected) >= 0, msg + `（期望含「${expected}」，实际「${actual}」）`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeout, msg, interval) {
  const t0 = Date.now();
  while (Date.now() - t0 < (timeout || 5000)) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      /* ignore */
    }
    await sleep(interval || 40);
  }
  throw new Error('❌ 等待超时：' + msg);
}

function findBrowser() {
  const candidates = [
    process.env.BROWSER_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (e) {
      /* ignore */
    }
  }
  throw new Error('未找到可用的 Edge/Chrome，请设置环境变量 BROWSER_PATH');
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = [];
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error('CDP WebSocket 连接失败')));
      this.ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch (e) {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        } else if (msg.method) {
          for (const h of this.handlers) {
            try {
              h(msg);
            } catch (e) {
              /* ignore */
            }
          }
        }
      });
    });
  }
  send(method, params) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  on(fn) {
    this.handlers.push(fn);
  }
  close() {
    try {
      this.ws && this.ws.close();
    } catch (e) {
      /* ignore */
    }
  }
}

(async () => {
  const shotsDir = path.join(os.tmpdir(), 'wb-shots');
  fs.mkdirSync(shotsDir, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-browser-'));
  const userDir = path.join(tmpDir, 'edge-profile');
  const studioFile = path.join(tmpDir, 'studio.json');

  let info = null;
  let browser = null;
  let cdp = null;
  let nodeB = null;
  const errors = [];

  const step = (name) => console.log('  → ' + name);

  try {
    info = await startServer({ port: 0, host: '127.0.0.1', studioFile, persist: true, autoUpdate: false, reconnectMs: 500 });
    const base = info.url;

    const browserPath = findBrowser();
    const dbgPort = 9400 + Math.floor(Math.random() * 400);
    browser = spawn(
      browserPath,
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        '--mute-audio',
        '--autoplay-policy=no-user-gesture-required',
        '--window-size=1440,1000',
        '--remote-debugging-port=' + dbgPort,
        '--user-data-dir=' + userDir,
        'about:blank',
      ],
      { stdio: 'ignore' }
    );

    await waitFor(async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${dbgPort}/json/version`);
        return r.ok;
      } catch (e) {
        return false;
      }
    }, 12000, '无头浏览器调试端口就绪', 200);

    const targetRes = await fetch(`http://127.0.0.1:${dbgPort}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' });
    const target = await targetRes.json();
    ok(!!target.webSocketDebuggerUrl, '取得页面调试 WebSocket 地址');

    cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.open();
    cdp.on((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails || {};
        errors.push('exception: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text || 'unknown'));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push('console.error: ' + (msg.params.args || []).map((a) => (a.value !== undefined ? a.value : a.description || '')).join(' '));
      } else if (msg.method === 'Log.entryAdded' && msg.params.entry && msg.params.entry.level === 'error') {
        errors.push('log: ' + msg.params.entry.text + ' ' + (msg.params.entry.url || ''));
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    async function evaluate(expression) {
      const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) {
        throw new Error('页面求值异常：' + JSON.stringify(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text));
      }
      return r.result ? r.result.value : undefined;
    }

    async function screenshot(name, fullPage) {
      const r = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: !!fullPage,
        fromSurface: true,
      });
      const file = path.join(shotsDir, name);
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
      return file;
    }

    const checkNoOverflow = async (label) => {
      const m = await evaluate(`(() => ({
        inner: window.innerWidth,
        scroll: document.documentElement.scrollWidth,
        bodyScroll: document.body.scrollWidth
      }))()`);
      ok(m.scroll <= m.inner + 1, label + ' 无横向溢出（scrollWidth ' + m.scroll + ' <= innerWidth ' + m.inner + '）');
      ok(m.bodyScroll <= m.inner + 1, label + ' body 无横向溢出（' + m.bodyScroll + '）');
      return m;
    };

    // 先设置桌面视口并导航
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: base });
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#gameCards .game-card').length`)) === 5, 8000, '首页加载并渲染 5 张游戏卡');
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#logicGameTabs .logic-game-tab').length`)) === 5, 5000, '创作区逻辑页签渲染 5 个游戏');
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#opsStats .stat-box').length`)) === 6, 5000, '运行链路统计渲染');
    await sleep(700);

    step('桌面 1440 初始页面检查');
    ok((await evaluate(`document.getElementById('versionBadge').textContent`)).indexOf('v1.3.0') === 0, '顶栏显示版本 v1.3.0');
    inc(await evaluate(`document.getElementById('connText').textContent`), '已连接', 'Socket 连接状态显示已连接');
    ok((await evaluate(`document.getElementById('lobbyHome').classList.contains('hidden')`)) === false, '默认展示大厅');
    ok((await evaluate(`document.getElementById('roomView').classList.contains('hidden')`)) === true, '默认隐藏房间视图');
    ok((await evaluate(`document.getElementById('bgLayer').style.backgroundImage.indexOf('data:image/svg+xml') >= 0`)) === true, '默认壁纸已应用到背景层');
    inc(await evaluate(`document.getElementById('chainSource').textContent`), '自动更新关', '链路面板显示自动更新状态');
    inc(await evaluate(`document.getElementById('currentRule').textContent`), '五子棋', '当前规则显示五子棋');
    await checkNoOverflow('桌面 1440px');
    const shotDesktop = await screenshot('desktop-home.png', true);
    step('桌面截图：' + shotDesktop);

    // 选卡联动
    step('切换游戏卡与规则联动');
    await evaluate(`document.querySelector('#gameCards .game-card[data-game="connect4"]').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('currentRule').textContent`)).indexOf('四子棋') >= 0, 3000, '规则摘要切到四子棋');
    inc(await evaluate(`document.getElementById('currentRule').textContent`), '7×6', '四子棋规则摘要含 7×6');
    eqChecked(await evaluate(`document.querySelector('#logicGameTabs .logic-game-tab.active').textContent`), '四子棋', '创作区底层逻辑页签跟随切到四子棋');
    await evaluate(`document.querySelector('#gameCards .game-card[data-game="gomoku"]').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('currentRule').textContent`)).indexOf('五子棋') >= 0, 3000, '规则摘要切回五子棋');

    // 创作区底层逻辑：通过界面表单改参数
    step('创作区底层逻辑：界面修改五子棋规则');
    await evaluate(`document.getElementById('sec-studio').scrollIntoView()`);
    await evaluate(`(() => { const s = document.getElementById('logic_gomoku_size'); s.value = '13'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(async () => (await evaluate(`document.getElementById('currentRule').textContent`)).indexOf('13×13') >= 0, 4000, '修改 size 后当前规则同步 13×13');
    await evaluate(`(() => { const s = document.getElementById('logic_gomoku_winLength'); s.value = '4'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(async () => (await evaluate(`document.getElementById('currentRule').textContent`)).indexOf('4 连') >= 0, 4000, '修改 winLength 后当前规则同步 4 连');
    const stLogic = await (await fetch(base + '/api/studio')).json();
    ok(stLogic.state.logic.gomoku.size === 13 && stLogic.state.logic.gomoku.winLength === 4, '逻辑修改已写入正式配置');
    inc(await evaluate(`document.getElementById('logicSummary').textContent`), '13×13', '逻辑面板摘要同步');

    // 创建房间
    step('创建房间（浏览器）');
    await evaluate(`document.getElementById('sec-lobby').scrollIntoView()`);
    await evaluate(`(() => { const n = document.getElementById('nickname'); n.value = '浏览器甲'; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await evaluate(`document.getElementById('createRoomBtn').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('roomView').classList.contains('hidden')`)) === false, 5000, '创建房间后切换到房间视图');
    const code = (await evaluate(`document.getElementById('roomCode').textContent`)).trim();
    ok(/^[A-Z0-9]{6}$/.test(code), '页面显示 6 位房间号：' + code);
    eqChecked((await evaluate(`document.getElementById('roomStatusTag').textContent`)).trim(), '等待中', '房间状态等待中');
    inc(await evaluate(`document.getElementById('roomGameTag').textContent`), '五子棋', '房间显示游戏徽章');
    inc(await evaluate(`document.getElementById('roomRule').textContent`), '13×13', '房间规则使用最新逻辑 13×13');
    eqChecked((await evaluate(`document.querySelectorAll('#playersList .player-slot').length`)), 2, '房间固定渲染 2 个座位卡');
    eqChecked((await evaluate(`document.querySelectorAll('#playersList .player-slot:not(.empty)').length`)), 1, '初始只有 1 名玩家入座，另一座位为空');
    inc(await evaluate(`document.getElementById('turnHint').textContent`), '等待对手加入', '等待对手提示');

    // Node 第二客户端加入
    step('Node 第二客户端加入、准备开局');
    nodeB = ioClient(base, { transports: ['websocket'], forceNew: true, reconnection: false });
    nodeB.latestRoom = null;
    nodeB.on('room', (r) => {
      nodeB.latestRoom = r;
    });
    await new Promise((res, rej) => {
      nodeB.on('connect', res);
      nodeB.on('connect_error', rej);
      setTimeout(() => rej(new Error('nodeB connect timeout')), 4000);
    });
    const emitB = (ev, p) =>
      new Promise((resolve) => {
        nodeB.timeout(4000).emit(ev, p || {}, (err, res) => resolve(err ? { ok: false, error: 'timeout' } : res || {}));
      });
    const tokB = 'browser-b-' + Date.now();
    const joinB = await emitB('join-room', { code, name: '节点乙', token: tokB });
    ok(joinB.ok && joinB.seat === 2, '第二个客户端加入为 2 号位');
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#playersList .player-slot:not(.empty)').length`)) === 2, 4000, '页面显示两名玩家');
    inc(await evaluate(`document.getElementById('playersList').textContent`), '节点乙', '页面显示对手昵称');
    inc(await evaluate(`document.getElementById('playersList').textContent`), '白棋', '页面显示白棋座位');
    eqChecked(await evaluate(`document.querySelector('#playersList .player-slot.me .player-name').textContent`), '浏览器甲', '自己的座位高亮标记');
    inc(await evaluate(`document.getElementById('turnHint').textContent`), '双方已就位', '双方就位提示准备');

    await evaluate(`document.getElementById('readyBtn').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('readyBtn').textContent`)).indexOf('取消准备') >= 0, 3000, '准备按钮切换为取消准备');
    const readyB = await emitB('ready', { ready: true });
    ok(readyB.ok, '第二客户端准备成功');
    await waitFor(async () => (await evaluate(`document.getElementById('resultOverlay').classList.contains('hidden')`)) === true && (await evaluate(`document.getElementById('roomStatusTag').textContent`)).indexOf('对局中') >= 0, 4000, '双方准备后进入对局中');
    inc(await evaluate(`document.getElementById('turnHint').textContent`), '轮到你了', '黑棋先手提示轮到你了');
    ok((await evaluate(`document.getElementById('readyBtn').closest('#roomActionRow').classList.contains('hidden')`)) === true, '对局中隐藏准备按钮');
    const canvasPainted = await evaluate(`(() => { const c = document.getElementById('board'); const ctx = c.getContext('2d'); const d = ctx.getImageData(Math.floor(c.width/2), Math.floor(c.height/2), 1, 1).data; return d[3] > 0; })()`);
    ok(canvasPainted, '画布已实际绘制棋盘');
    inc(await evaluate(`document.getElementById('controlHint').textContent`), '点击棋盘格子落子', '五子棋操作提示');

    // 界面点击落子 → 与节点客户端交替下到四连
    step('浏览器点击落子 + 对手配合，完成四连判胜');
    let expectedMoves = 0;
    async function browserClickCell(x, y, cols, rows) {
      await evaluate(`(() => {
        const cv = document.getElementById('board');
        const rect = cv.getBoundingClientRect();
        const cssW = rect.width, cssH = rect.height;
        const pad = Math.max(10, Math.round(Math.min(cssW, cssH) * 0.045));
        const cellW = (cssW - 2 * pad) / ${cols};
        const cellH = (cssH - 2 * pad) / ${rows};
        const cx = rect.left + pad + (${x} + 0.5) * cellW;
        const cy = rect.top + pad + (${y} + 0.5) * cellH;
        cv.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: cx, clientY: cy }));
      })()`);
    }
    async function nodeMove(mv, expected) {
      const r = await emitB('move', { move: mv });
      ok(r.ok, '第二客户端落子成功 ' + JSON.stringify(mv));
      await waitFor(() => nodeB.latestRoom && nodeB.latestRoom.engine && nodeB.latestRoom.engine.moveCount === expected, 3000, '页面与第二客户端同步手数 ' + expected);
    }
    const cols = 13, rows = 13;
    // 先滚动到棋盘，便于截图与点击
    await evaluate(`document.getElementById('boardWrap').scrollIntoView({ block: 'center' })`);
    await browserClickCell(0, 0, cols, rows);
    expectedMoves = 1;
    await waitFor(() => nodeB.latestRoom && nodeB.latestRoom.engine.moveCount === 1, 3000, '浏览器落子同步给第二客户端');
    ok(nodeB.latestRoom.engine.lastMove.x === 0 && nodeB.latestRoom.engine.lastMove.y === 0, '服务端记录的落子坐标与点击一致');
    await waitFor(async () => (await evaluate(`document.getElementById('turnHint').textContent`)).indexOf('等待对手') >= 0, 2500, '落子后提示等待对手');
    await nodeMove({ x: 2, y: 0 }, 2);
    expectedMoves = 2;
    await waitFor(async () => (await evaluate(`document.getElementById('turnHint').textContent`)).indexOf('轮到你了') >= 0, 2500, '对手落子后提示轮到你了');
    await browserClickCell(0, 1, cols, rows);
    await waitFor(() => nodeB.latestRoom && nodeB.latestRoom.engine.moveCount === 3, 3000, '第 3 手同步');
    await nodeMove({ x: 2, y: 1 }, 4);
    await waitFor(async () => (await evaluate(`document.getElementById('turnHint').textContent`)).indexOf('轮到你了') >= 0, 2500, '第 4 手后浏览器提示轮到你了');
    await browserClickCell(0, 2, cols, rows);
    await waitFor(() => nodeB.latestRoom && nodeB.latestRoom.engine.moveCount === 5, 3000, '第 5 手同步');
    await nodeMove({ x: 2, y: 2 }, 6);
    await waitFor(async () => (await evaluate(`document.getElementById('turnHint').textContent`)).indexOf('轮到你了') >= 0, 2500, '第 6 手后浏览器提示轮到你了');
    await browserClickCell(0, 3, cols, rows);
    await waitFor(() => nodeB.latestRoom && nodeB.latestRoom.status === 'ended', 3000, '四连后服务端结算');
    ok(nodeB.latestRoom.engine.winner === 1, '服务端判定浏览器一方（黑棋）获胜');
    ok(nodeB.latestRoom.engine.winLine.length === 4, 'winLine 记录四连');
    await waitFor(async () => (await evaluate(`document.getElementById('resultOverlay').classList.contains('hidden')`)) === false, 3000, '页面弹出结算浮层');
    inc(await evaluate(`document.getElementById('resultTitle').textContent`), '你获胜了', '结算标题显示你获胜了');
    inc(await evaluate(`document.getElementById('resultSub').textContent`), '4 连', '结算副标题显示胜利原因');
    await sleep(250);
    const shotGame = await screenshot('desktop-game-over.png', false);
    step('对局结算截图：' + shotGame);

    // 再来一局
    step('再来一局与离开房间');
    await evaluate(`document.getElementById('rematchBtn').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('rematchBtn').disabled`)) === true, 3000, '单方同意后按钮禁用等待对手');
    inc(await evaluate(`document.getElementById('rematchNote').textContent`), '已同意', '显示已同意名单');
    const rmB = await emitB('rematch', {});
    ok(rmB.ok && rmB.started === true, '双方同意后开始新一局');
    await waitFor(async () => (await evaluate(`document.getElementById('resultOverlay').classList.contains('hidden')`)) === true && (await evaluate(`document.getElementById('turnHint').textContent`)).indexOf('轮到你了') >= 0, 4000, '新一局开始回到轮到你了');
    ok((await evaluate(`document.getElementById('rematchBtn').textContent`)).indexOf('再来一局') >= 0, '再来一局按钮复位');
    await evaluate(`document.getElementById('leaveRoomBtn').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('lobbyHome').classList.contains('hidden')`)) === false, 3000, '离开房间回到大厅');
    await emitB('leave', {});
    ok((await evaluate(`window.localStorage.getItem('wb_room')`)) === null, '离开后清除本地房间记忆');

    // 创作区：美术 / 配乐 / 音效 / 特效
    step('创作区：美术资源生成→采用');
    await evaluate(`document.getElementById('sec-studio').scrollIntoView()`);
    await evaluate(`document.querySelector('#studioTabs .studio-tab[data-tab="art"]').click()`);
    ok((await evaluate(`document.getElementById('panel-art').classList.contains('active')`)) === true, '切到美术资源分页');
    await evaluate(`document.getElementById('artGenBtn').click()`);
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#artCandidates .cand-card').length`)) === 4, 5000, '生成 4 张美术候选卡片');
    const artPreviewOk = await evaluate(`Array.from(document.querySelectorAll('#artCandidates .cand-preview')).every(el => (el.style.backgroundImage || '').indexOf('data:image/svg+xml') >= 0)`);
    ok(artPreviewOk, '4 张候选均渲染 SVG 缩略预览');
    await evaluate(`document.querySelector('#artCandidates .cand-card .btn-primary').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('artCurrent').textContent`)).indexOf('当前背景') >= 0 && (await evaluate(`document.getElementById('artCurrent').textContent`)).indexOf('默认') < 0, 4000, '采用美术候选后当前背景更新');
    ok((await evaluate(`document.querySelector('#artCandidates .cand-card .btn-primary').disabled`)) === true, '已采用卡片按钮禁用并标记');
    ok((await evaluate(`document.getElementById('bgLayer').style.backgroundImage.indexOf('data:image/svg+xml') >= 0`)) === true, '新壁纸应用到页面背景');
    inc(await evaluate(`document.getElementById('artMsg').textContent`), '已生成 4 个候选', '美术生成提示文案');

    step('创作区：配乐生成→试听→采用');
    await evaluate(`document.querySelector('#studioTabs .studio-tab[data-tab="music"]').click()`);
    await evaluate(`document.getElementById('bgmGenBtn').click()`);
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#bgmCandidates .cand-card').length`)) === 3, 5000, '生成 3 首配乐候选卡片');
    await evaluate(`document.querySelector('#bgmCandidates .cand-card [data-act="preview"]').click()`);
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#bgmCandidates .cand-card.playing').length`)) === 1, 3000, '试听按钮进入播放状态');
    ok((await evaluate(`document.querySelector('#bgmCandidates .cand-card [data-act="preview"]').textContent`)) === '停止', '播放中试听按钮变为停止');
    await evaluate(`document.querySelector('#bgmCandidates .cand-card .btn-primary').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('bgmCurrent').textContent`)).indexOf('当前配乐') >= 0 && (await evaluate(`document.getElementById('bgmCurrent').textContent`)).indexOf('默认') < 0, 4000, '采用配乐后当前配乐更新');
    ok((await evaluate(`document.querySelector('#bgmCandidates .cand-card .btn-primary').disabled`)) === true, '配乐候选标记已采用');

    step('创作区：音效生成→试听→采用');
    await evaluate(`document.getElementById('sfxGenBtn').click()`);
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#sfxCandidates .cand-row').length`)) === 4, 5000, '生成 4 套音效候选');
    await evaluate(`document.querySelector('#sfxCandidates .cand-row button').click()`);
    await evaluate(`document.querySelector('#sfxCandidates .cand-row .btn-primary').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('sfxCurrent').textContent`)).indexOf('当前音效') >= 0 && (await evaluate(`document.getElementById('sfxCurrent').textContent`)).indexOf('默认') < 0, 4000, '采用音效后当前音效更新');
    ok((await evaluate(`document.querySelector('#sfxCandidates .cand-row .btn-primary').disabled`)) === true, '音效候选标记已采用');

    step('创作区：特效生成→试放→采用');
    await evaluate(`document.querySelector('#studioTabs .studio-tab[data-tab="fx"]').click()`);
    await evaluate(`document.getElementById('fxGenBtn').click()`);
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#fxCandidates .cand-card').length`)) === 4, 5000, '生成 4 套特效候选');
    await evaluate(`document.querySelector('#fxCandidates .cand-card .btn').click()`);
    await sleep(450);
    await evaluate(`document.querySelector('#fxCandidates .cand-card .btn-primary').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('fxCurrent').textContent`)).indexOf('当前特效') >= 0 && (await evaluate(`document.getElementById('fxCurrent').textContent`)).indexOf('默认') < 0, 4000, '采用特效后当前特效更新');
    const stAfter = await (await fetch(base + '/api/studio')).json();
    ok(stAfter.state.art.current.id !== 'art-default', '服务端美术配置已切换');
    ok(stAfter.state.music.bgm.id !== 'music-default', '服务端配乐配置已切换');
    ok(stAfter.state.music.sfx.id !== 'sfx-default', '服务端音效配置已切换');
    ok(stAfter.state.fx.scheme.id !== 'fx-default', '服务端特效配置已切换');
    // 刷新页面后已采用配置仍生效（持久化）
    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#gameCards .game-card').length`)) === 5, 8000, '刷新后页面重新加载');
    await sleep(700);
    const stAfterReload = await (await fetch(base + '/api/studio')).json();
    ok(stAfterReload.state.art.current.id === stAfter.state.art.current.id, '刷新后采用的美术配置保持');
    ok((await evaluate(`document.getElementById('bgLayer').style.backgroundImage`)).indexOf('data:image/svg+xml') >= 0, '刷新后背景仍为新壁纸');
    ok((await evaluate(`window.localStorage.getItem('wb_name')`)) === '浏览器甲', '刷新后记住昵称');

    // 重置逻辑参数，方便检查重置按钮
    step('重置当前游戏参数');
    await evaluate(`document.querySelector('#studioTabs .studio-tab[data-tab="logic"]').click()`);
    await evaluate(`document.getElementById('logicResetBtn').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('currentRule').textContent`)).indexOf('15×15') >= 0, 4000, '重置五子棋逻辑后规则摘要回到 15×15');
    inc(await evaluate(`document.getElementById('currentRule').textContent`), '5 连', '重置后连子数回到 5 连');

    // 顶栏音乐开关
    await evaluate(`document.getElementById('musicToggle').click()`);
    ok((await evaluate(`document.getElementById('musicToggle').textContent`)) === '♪ 音乐 关', '点击顶栏音乐开关切换为关');
    ok((await evaluate(`window.localStorage.getItem('wb_music')`)) === '0', '音乐开关状态本地保存');
    await evaluate(`document.getElementById('musicToggle').click()`);
    ok((await evaluate(`document.getElementById('musicToggle').textContent`)) === '♪ 音乐 开', '再次点击切回音乐开');

    /* ----------------------------- 移动端 390px ----------------------------- */
    step('移动端 390px：布局与溢出检查');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#gameCards .game-card').length`)) === 5, 8000, '移动端视口重新加载');
    await sleep(800);
    ok((await evaluate(`window.innerWidth`)) === 390, '移动端视口宽度 390');
    await checkNoOverflow('移动端 390px 大厅/创作区');
    const wideEls = await evaluate(`(() => {
      const out = [];
      const w = window.innerWidth;
      document.querySelectorAll('body *').forEach(el => {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') return;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && (r.right > w + 1 || r.left < -1)) out.push((el.id ? '#' + el.id : el.tagName + '.' + el.className) + ':' + Math.round(r.left) + '-' + Math.round(r.right));
      });
      return out.slice(0, 8);
    })()`);
    ok(wideEls.length === 0, '移动端没有超出视口的元素：' + JSON.stringify(wideEls));
    const shotMobile = await screenshot('mobile-390-full.png', true);
    step('移动端截图：' + shotMobile);

    // 移动端切到创作区查看候选项，确保窄屏也正常
    await evaluate(`document.querySelector('#studioTabs .studio-tab[data-tab="art"]').click()`);
    await evaluate(`document.getElementById('artGenBtn').click()`);
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#artCandidates .cand-card').length`)) === 4, 5000, '移动端生成美术候选');
    await checkNoOverflow('移动端生成候选后');
    await sleep(300);
    const shotMobileArt = await screenshot('mobile-390-art.png', true);
    step('移动端创作区截图：' + shotMobileArt);

    /* ----------------------------- 控制台零报错 ----------------------------- */
    ok(errors.length === 0, '浏览器控制台零报错' + (errors.length ? '：\n' + errors.join('\n') : ''));
    console.log('\n✅ 真浏览器验收通过：共 ' + passed + ' 项断言，控制台零报错');
    console.log('截图目录：' + shotsDir);
  } catch (e) {
    if (errors.length) console.error('浏览器控制台错误：\n' + errors.join('\n'));
    console.error('\n❌ 真浏览器验收失败：', e && e.stack ? e.stack : e);
    process.exitCode = 1;
  } finally {
    try {
      if (nodeB) nodeB.disconnect();
    } catch (e) {
      /* ignore */
    }
    try {
      if (cdp) cdp.close();
    } catch (e) {
      /* ignore */
    }
    try {
      if (browser) browser.kill();
    } catch (e) {
      /* ignore */
    }
    try {
      if (info) await info.close();
    } catch (e) {
      /* ignore */
    }
    try {
      await sleep(300);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {
      /* ignore */
    }
    setTimeout(() => process.exit(process.exitCode || 0), 200);
  }
})();

function eqChecked(actual, expected, msg) {
  ok(actual === expected, msg + '（期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual) + '）');
}
