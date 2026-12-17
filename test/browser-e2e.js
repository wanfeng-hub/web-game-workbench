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
  const prevUpdateToken = process.env.UPDATE_TOKEN;
  process.env.UPDATE_TOKEN = 'e2e-admin-token';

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

    // 先设置桌面视口并导航（访客视角，不带 ?admin=1）
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: base });
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#gameCards .game-card').length`)) === 5, 8000, '首页加载并渲染 5 张游戏卡');
    await waitFor(async () => (await evaluate(`document.getElementById('lobbyRooms').textContent`)).indexOf('暂时没有等待中的房间') >= 0, 5000, '大厅在线房间空态渲染');
    await sleep(600);

    /* ----------------------------- 访客视角：只有联机大厅 ----------------------------- */
    step('访客视角：只显示联机大厅，创作区与链路监控不可见');
    ok((await evaluate(`getComputedStyle(document.getElementById('sec-studio')).display`)) === 'none', '访客看不到游戏创作区');
    ok((await evaluate(`getComputedStyle(document.getElementById('opsPanel')).display`)) === 'none', '访客看不到运行链路监控面板');
    ok((await evaluate(`getComputedStyle(document.querySelector('.navlink[data-admin="1"]')).display`)) === 'none', '访客看不到创作区导航链接');
    ok((await evaluate(`getComputedStyle(document.getElementById('adminExitBtn')).display`)) === 'none', '访客看不到退出管理按钮');
    ok((await evaluate(`document.body.classList.contains('admin-mode')`)) === false, '访客默认不是管理模式');
    ok((await evaluate(`document.querySelectorAll('#gameCards .game-card .game-card-online').length`)) === 5, '5 张游戏卡均带在线人数行');
    inc(await evaluate(`document.querySelector('#gameCards .game-card[data-game="gomoku"] .game-card-online').textContent`), '暂无在线', '初始五子棋卡片显示暂无在线');
    inc(await evaluate(`document.getElementById('lobbyOnlineHint').textContent`), '当前在线 0 人 · 可加入 0 间', '大厅在线人数提示初始为 0');
    ok((await evaluate(`document.querySelectorAll('#lobbyRooms .lobby-room').length`)) === 0, '初始没有可加入房间');
    const opsGuest = await fetch(base + '/api/ops');
    ok(opsGuest.status === 401, '访客直接请求 /api/ops 返回 401');
    const studioGuest = await fetch(base + '/api/studio/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'art' }) });
    ok(studioGuest.status === 401, '访客直接调用创作区生成接口返回 401');
    ok((await evaluate(`document.getElementById('currentRule').textContent`)).indexOf('五子棋') >= 0, '访客大厅正常显示当前规则');
    await checkNoOverflow('访客桌面 1440px');
    const shotGuest = await screenshot('desktop-guest.png', true);
    step('访客桌面截图：' + shotGuest);

    /* ----------------------------- 大厅在线人数与可加入房间（访客可用） ----------------------------- */
    step('大厅在线人数：节点玩家建房后，访客大厅实时显示在线人数与可加入房间');
    const lobbyNode = ioClient(base, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise((res, rej) => {
      lobbyNode.on('connect', res);
      lobbyNode.on('connect_error', rej);
      setTimeout(() => rej(new Error('lobbyNode timeout')), 4000);
    });
    const emitLobby = (ev, p) =>
      new Promise((resolve) => {
        lobbyNode.timeout(4000).emit(ev, p || {}, (err, res) => resolve(err ? { ok: false, error: 'timeout' } : res || {}));
      });
    const lc = await emitLobby('create-room', { game: 'tictactoe', name: '大厅访客', token: 'lobby-node-' + Date.now() });
    ok(lc.ok, '节点玩家创建井字棋等待房间');
    await waitFor(async () => (await evaluate(`document.querySelector('#gameCards .game-card[data-game="tictactoe"] .game-card-online').textContent`)).indexOf('在线 1 人') >= 0, 4000, '浏览器大厅井字棋卡片实时显示在线 1 人');
    inc(await evaluate(`document.querySelector('#gameCards .game-card[data-game="tictactoe"] .game-card-online').textContent`), '可加入 1 间', '卡片显示可加入 1 间');
    inc(await evaluate(`document.getElementById('lobbyOnlineHint').textContent`), '当前在线 1 人 · 可加入 1 间', '大厅顶部提示同步在线人数');
    inc(await evaluate(`document.querySelector('#gameCards .game-card[data-game="gomoku"] .game-card-online').textContent`), '暂无在线', '其他玩法卡片仍显示暂无在线');
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#lobbyRooms .lobby-room').length`)) === 1, 4000, '大厅列出 1 个可加入房间');
    inc(await evaluate(`document.querySelector('#lobbyRooms .lobby-room').textContent`), lc.code, '可加入列表显示房间号');
    inc(await evaluate(`document.querySelector('#lobbyRooms .lobby-room').textContent`), '大厅访客', '可加入列表显示房主昵称');
    inc(await evaluate(`document.querySelector('#lobbyRooms .lobby-room').textContent`), '井字棋', '可加入列表显示游戏名');
    // 未填昵称时点击加入：提示先填昵称，不进入房间
    await evaluate(`document.querySelector('#lobbyRooms .lobby-room .btn-primary').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('toastHost').textContent`)).indexOf('请先填写昵称') >= 0, 3000, '未填昵称点击加入给出提示');
    ok((await evaluate(`document.getElementById('roomView').classList.contains('hidden')`)) === true, '未填昵称不会进入房间');
    await evaluate(`(() => { const n = document.getElementById('nickname'); n.value = '大厅甲'; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await evaluate(`document.querySelector('#lobbyRooms .lobby-room .btn-primary').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('roomView').classList.contains('hidden')`)) === false, 4000, '填好昵称后从大厅列表一键加入房间');
    inc(await evaluate(`document.getElementById('roomGameTag').textContent`), '井字棋', '进入的是列表对应的井字棋房间');
    ok((await evaluate(`document.getElementById('roomCode').textContent`)).trim() === lc.code, '进入的是列表里那间房：' + lc.code);
    ok((await evaluate(`document.getElementById('lobbyHome').classList.contains('hidden')`)) === true, '进入房间后隐藏大厅首页');
    await evaluate(`document.getElementById('leaveRoomBtn').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('lobbyHome').classList.contains('hidden')`)) === false, 3000, '离开房间回到大厅');
    await emitLobby('leave', {});
    await waitFor(async () => (await evaluate(`document.getElementById('lobbyOnlineHint').textContent`)).indexOf('当前在线 0 人 · 可加入 0 间') >= 0, 4000, '双方离开后大厅在线人数归零');
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#lobbyRooms .lobby-room').length`)) === 0, 4000, '离开后可加入房间列表清空');
    inc(await evaluate(`document.getElementById('lobbyRooms').textContent`), '暂时没有等待中的房间', '清空后恢复空态提示');
    lobbyNode.disconnect();

    /* ----------------------------- 管理入口：?admin=1 令牌解锁 ----------------------------- */
    step('管理入口：访问 ?admin=1 输入管理员令牌解锁工作台');
    await cdp.send('Page.navigate', { url: base + '/?admin=1' });
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#gameCards .game-card').length`)) === 5, 8000, '管理入口页面加载');
    await waitFor(async () => (await evaluate(`document.getElementById('adminGate').classList.contains('hidden')`)) === false, 4000, '访问 ?admin=1 弹出管理员令牌门禁');
    ok((await evaluate(`getComputedStyle(document.getElementById('sec-studio')).display`)) === 'none', '解锁前仍看不到创作区');
    ok((await evaluate(`getComputedStyle(document.getElementById('opsPanel')).display`)) === 'none', '解锁前仍看不到链路监控');
    await evaluate(`(() => { const i = document.getElementById('adminGateToken'); i.value = 'wrong-token'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await evaluate(`document.getElementById('adminGateSubmit').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('adminGateMsg').textContent`)).indexOf('令牌不正确') >= 0, 4000, '错误令牌提示令牌不正确');
    ok((await evaluate(`document.body.classList.contains('admin-mode')`)) === false, '错误令牌不会解锁管理模式');
    ok((await evaluate(`window.localStorage.getItem('wb_admin')`)) === null, '错误令牌不会被本机记住');
    await evaluate(`(() => { const i = document.getElementById('adminGateToken'); i.value = 'e2e-admin-token'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await evaluate(`document.getElementById('adminGateSubmit').click()`);
    await waitFor(async () => (await evaluate(`document.body.classList.contains('admin-mode')`)) === true, 4000, '正确令牌解锁管理模式');
    ok((await evaluate(`document.getElementById('adminGate').classList.contains('hidden')`)) === true, '解锁后关闭门禁弹层');
    ok((await evaluate(`getComputedStyle(document.getElementById('sec-studio')).display`)) !== 'none', '管理员可见游戏创作区');
    ok((await evaluate(`getComputedStyle(document.getElementById('opsPanel')).display`)) !== 'none', '管理员可见运行链路监控');
    ok((await evaluate(`getComputedStyle(document.getElementById('adminBadge')).display`)) !== 'none', '顶栏显示管理模式徽标');
    ok((await evaluate(`window.localStorage.getItem('wb_admin')`)) === 'e2e-admin-token', '本机浏览器记住管理员令牌');
    ok((await evaluate(`window.location.search.indexOf('admin') < 0`)) === true, '解锁后地址栏去掉 ?admin=1');
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#logicGameTabs .logic-game-tab').length`)) === 5, 5000, '创作区逻辑页签渲染 5 个游戏');
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#opsStats .stat-box').length`)) === 6, 6000, '运行链路统计渲染');
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#reqGame option').length`)) === 6, 5000, '需求对话框目标游戏下拉已填充（全站 + 5 种玩法）');
    await sleep(600);

    /* ----------------------------- 创作区「自由迭代」对话框 ----------------------------- */
    step('创作区自由迭代：自然语言提需求 → 列表 → 回填状态');
    ok((await evaluate(`document.querySelectorAll('#studioTabs .studio-tab').length`)) === 5, '创作区新增「💬 自由迭代」分页');
    await evaluate(`document.querySelector('#studioTabs .studio-tab[data-tab="requests"]').click()`);
    ok((await evaluate(`document.getElementById('panel-requests').classList.contains('active')`)) === true, '切到自由迭代需求面板');
    eqChecked(await evaluate(`document.querySelectorAll('#reqLayer option').length`), 7, '改动层级下拉含 7 个选项');
    ok((await evaluate(`document.querySelectorAll('#reqThread .req-empty').length`)) === 1, '空状态提示：还没有提过需求');
    inc(await evaluate(`document.getElementById('reqStats').textContent`), '待实现 0 条', '初始统计为待实现 0 条');
    ok((await evaluate(`document.getElementById('reqRunner') !== null`)) === true, '需求面板显示即时执行器状态徽标');
    await waitFor(async () => (await evaluate(`document.getElementById('reqRunner').classList.contains('offline')`)) === true, 5000, '无心跳时徽标显示离线');
    inc(await evaluate(`document.getElementById('reqRunner').textContent`), '离线', '离线文案提示定时任务兜底');
    // 模拟本机 wait-request.js 心跳：页面通过 Socket runner-status 变为在线
    await fetch(base + '/api/studio/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-update-token': 'e2e-admin-token' },
      body: JSON.stringify({ busy: false, note: '监听中', host: 'e2e-host' }),
    });
    await waitFor(async () => (await evaluate(`document.getElementById('reqRunner').classList.contains('online')`)) === true, 6000, '心跳后徽标实时变为在线（无需刷新）');
    inc(await evaluate(`document.getElementById('reqRunner').textContent`), '在线 · 提交即处理', '在线徽标文案');
    await evaluate(`(() => { const g = document.getElementById('reqGame'); g.value = 'snake'; const l = document.getElementById('reqLayer'); l.value = 'gameplay'; const t = document.getElementById('reqInput'); t.value = '增设不同皮肤，玩家进房后可自己选'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await evaluate(`document.getElementById('reqSendBtn').click()`);
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#reqThread .req-item').length`)) === 1, 6000, '提交需求后对话列表出现 1 条');
    inc(await evaluate(`document.querySelector('#reqThread .req-target').textContent`), '[双人贪吃蛇 · 玩法机制]', '气泡显示目标游戏与层级');
    inc(await evaluate(`document.querySelector('#reqThread .req-text').textContent`), '增设不同皮肤', '气泡显示需求原文');
    inc(await evaluate(`document.querySelector('#reqThread .req-status').textContent`), '待实现', '气泡显示待实现状态');
    inc(await evaluate(`document.getElementById('reqStats').textContent`), '待实现 1 条', '统计更新为待实现 1 条');
    eqChecked(await evaluate(`document.getElementById('reqInput').value`), '', '提交后清空输入框');
    inc(await evaluate(`document.getElementById('reqMsg').textContent`), '自动接单', '执行器在线时提交提示会说明立即自动接单');
    await fetch(base + '/api/studio/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-update-token': 'e2e-admin-token' },
      body: JSON.stringify({ busy: true, note: '已接单测试' }),
    });
    await waitFor(async () => (await evaluate(`document.getElementById('reqRunner').classList.contains('busy')`)) === true, 6000, '心跳 busy 后徽标显示正在加工');
    inc(await evaluate(`document.getElementById('reqRunner').textContent`), '正在加工', '加工中徽标文案');
    const reqApi = await (await fetch(base + '/api/studio/requests', { headers: { 'x-update-token': 'e2e-admin-token' } })).json();
    ok(reqApi.ok && reqApi.requests.length === 1 && reqApi.requests[0].game === 'snake', '服务端已持久化该需求且目标为双人贪吃蛇');
    await evaluate(`document.getElementById('reqCopyBtn').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('reqMsg').textContent`)).indexOf('复制') >= 0, 4000, '复制待办指令按钮给出反馈');
    // 助手对接：通过受保护接口回填实现状态与说明
    const doneRes = await fetch(base + '/api/studio/requests/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-update-token': 'e2e-admin-token' },
      body: JSON.stringify({ id: reqApi.requests[0].id, status: 'done', note: '已新增 5 套皮肤并在房间内可自选', version: '1.5.0' }),
    });
    eqChecked(doneRes.status, 200, '回填需求状态接口可用');
    await waitFor(async () => (await evaluate(`document.querySelector('#reqThread .req-status').textContent`)).indexOf('已实现') >= 0, 6000, 'Socket 广播后页面显示已实现状态');
    inc(await evaluate(`document.querySelector('#reqThread .req-reply-text').textContent`), '5 套皮肤', '页面显示助手回填的实现说明');
    inc(await evaluate(`document.querySelector('#reqThread .req-reply-head').textContent`), '1.5.0', '页面显示实现版本');
    // 先检验再确定更新：待检验卡片带五行预览 → 退回修改附意见 → 再次待检验 → 确认采用
    const req2Create = await fetch(base + '/api/studio/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-update-token': 'e2e-admin-token' },
      body: JSON.stringify({ game: 'snake', layer: 'any', text: '贪吃蛇改为金木水火土五行皮肤，每次进入随机选择' }),
    });
    const req2 = (await req2Create.json()).request;
    await fetch(base + '/api/studio/requests/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-update-token': 'e2e-admin-token' },
      body: JSON.stringify({ id: req2.id, status: 'review', note: '五行皮肤候选已生成，请检验预览', version: '1.6.0' }),
    });
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#reqThread .req-item').length`)) === 2, 6000, '待检验需求出现在列表');
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#reqThread .req-review').length`)) === 1, 6000, '待检验需求渲染检验卡片');
    inc(await evaluate(`document.querySelector('#reqThread .req-item.is-review .req-status').textContent`), '待检验', '待检验状态文案');
    ok((await evaluate(`document.querySelectorAll('#reqThread .req-preview-canvas').length`)) === 1, '待检验卡片含五行皮肤预览画布');
    ok((await evaluate(`(() => { const c = document.querySelector('#reqThread .req-preview-canvas'); const d = c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data; return d[3] === 255 && (d[0] + d[1] + d[2]) > 0; })()`)) === true, '预览画布已实际绘制（中心像素不透明）');
    inc(await evaluate(`document.getElementById('reqStats').textContent`), '待检验 1 条', '统计显示待检验 1 条');
    await evaluate(`(() => { const i = document.querySelector('#reqThread .req-feedback-input'); i.value = '金色再亮一点'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await evaluate(`document.querySelector('#reqThread .req-reopen-btn').click()`);
    await waitFor(async () => (await evaluate(`document.querySelector('#reqThread .req-item.is-review')`)) === null, 6000, '退回修改后待检验卡片消失');
    inc(await evaluate(`document.querySelector('#reqThread .req-feedback').textContent`), '金色再亮一点', '页面显示退回意见');
    inc(await evaluate(`document.querySelector('#reqThread .req-item:last-child .req-status').textContent`), '待实现', '退回后需求回到待实现');
    await fetch(base + '/api/studio/requests/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-update-token': 'e2e-admin-token' },
      body: JSON.stringify({ id: req2.id, status: 'review', note: '已调整金色亮度，请再检验', version: '1.6.0' }),
    });
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#reqThread .req-confirm-btn').length`)) === 1, 6000, '再次待检验后出现确认按钮');
    await evaluate(`document.querySelector('#reqThread .req-confirm-btn').click()`);
    await waitFor(async () => (await evaluate(`document.querySelector('#reqThread .req-item:last-child .req-status').textContent`)).indexOf('已实现') >= 0, 6000, '点击确认采用后标为已实现');
    ok((await evaluate(`document.querySelectorAll('#reqThread .req-review').length`)) === 0, '确认采用后检验卡片收起');
    eqChecked((await evaluate(`document.getElementById('reqStats').textContent`)).indexOf('已实现 2 条') >= 0, true, '统计更新为已实现 2 条');
    await fetch(base + '/api/studio/requests/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-update-token': 'e2e-admin-token' },
      body: JSON.stringify({ id: req2.id }),
    });
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#reqThread .req-item').length`)) === 1, 6000, '清理检验流程测试需求');
    // 各创作层「就此提需求」快捷入口
    await evaluate(`document.querySelector('#studioTabs .studio-tab[data-tab="logic"]').click()`);
    inc(await evaluate(`document.getElementById('reqLogicGameName').textContent`), '五子棋', '底层逻辑页显示当前游戏名');
    await evaluate(`document.querySelector('.req-launch[data-layer="logic"]').click()`);
    ok((await evaluate(`document.getElementById('panel-requests').classList.contains('active')`)) === true, '快捷入口切到需求对话');
    eqChecked(await evaluate(`document.getElementById('reqLayer').value`), 'logic', '快捷入口预填改动层级为底层规则');
    eqChecked(await evaluate(`document.getElementById('reqGame').value`), 'gomoku', '快捷入口预填当前游戏为五子棋');
    await evaluate(`document.querySelector('#studioTabs .studio-tab[data-tab="art"]').click()`);
    await evaluate(`document.querySelector('#panel-art .req-launch[data-layer="art"]').click()`);
    eqChecked(await evaluate(`document.getElementById('reqLayer').value`), 'art', '美术层快捷入口预填美术资源');
    eqChecked(await evaluate(`document.querySelectorAll('.req-launch').length`), 5, '共 5 个「就此提需求」快捷入口');

    /* ----------------------------- 贪吃蛇皮肤（自由度案例） ----------------------------- */
    step('贪吃蛇皮肤：创作区默认皮肤字段 + 房间内自选');
    const catSkins = (await (await fetch(base + '/api/catalog')).json()).games.find((g) => g.id === 'snake').skins;
    eqChecked(catSkins.length, 5, '目录返回 5 套五行皮肤');
    eqChecked(catSkins.map((s) => s.id).join(','), 'jin,mu,shui,huo,tu', '皮肤为金木水火土');
    await evaluate(`document.querySelector('#studioTabs .studio-tab[data-tab="logic"]').click()`);
    await evaluate(`document.querySelector('#logicGameTabs .logic-game-tab[data-game="snake"]').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('logic_snake_skin') !== null`)) === true, 4000, '创作区自动生成皮肤下拉');
    eqChecked(await evaluate(`document.querySelectorAll('#logic_snake_skin option').length`), 6, '皮肤下拉含随机五行 + 5 套元素皮肤');
    eqChecked(await evaluate(`document.getElementById('logic_snake_skin').value`), 'random', '默认皮肤为随机五行');
    await evaluate(`(() => { const s = document.getElementById('logic_snake_skin'); s.value = 'shui'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(async () => (await evaluate(`document.getElementById('logicSummary').textContent`)).indexOf('沧澜') >= 0, 4000, '切换皮肤后规则摘要同步');
    const stSkin = await (await fetch(base + '/api/studio')).json();
    eqChecked(stSkin.state.logic.snake.skin, 'shui', '默认皮肤已写入正式配置');
    await evaluate(`(() => { const s = document.getElementById('logic_snake_skin'); s.value = 'random'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(async () => (await evaluate(`document.getElementById('logicSummary').textContent`)).indexOf('随机五行') >= 0, 4000, '切回随机五行后规则摘要同步');
    ok((await evaluate(`document.getElementById('snakeSkinRow').classList.contains('hidden')`)) === true, '未进入蛇房时房间内皮肤选择器隐藏');
    await evaluate(`document.querySelector('#studioTabs .studio-tab[data-tab="logic"]').click()`);
    await cdp.send('Page.navigate', { url: base + '/' });
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#gameCards .game-card').length`)) === 5, 8000, '需求/皮肤验收后重新加载页面');
    await waitFor(async () => (await evaluate(`document.body.classList.contains('admin-mode')`)) === true, 5000, '重新加载后仍为管理模式');
    await sleep(600);

    step('桌面 1440 初始页面检查（管理模式）');
    ok((await evaluate(`document.getElementById('versionBadge').textContent`)).indexOf('v1.8.1') === 0, '顶栏显示版本 v1.8.1');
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

    /* ----------------------------- 贪吃蛇房间：五行元素造型皮肤 ----------------------------- */
    step('贪吃蛇房间：元素造型蛇身渲染与房间内五套皮肤切换');
    ok((await evaluate(`typeof window.SnakeArt === 'object' && window.SnakeArt.version === '2.0'`)) === true, '五行元素美术引擎已加载（SnakeArt 2.0）');
    // 穿墙 + 慢速，保证对局不会中途撞墙结束，便于逐套皮肤检查
    const snakeCfgRes = await fetch(base + '/api/studio/logic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-update-token': 'e2e-admin-token' },
      body: JSON.stringify({ game: 'snake', size: 19, speedMs: 260, wrap: 1, skin: 'random' }),
    });
    eqChecked(snakeCfgRes.status, 200, '切到贪吃蛇穿墙慢速配置用于皮肤验收');
    await evaluate(`document.getElementById('sec-lobby').scrollIntoView()`);
    await evaluate(`document.querySelector('#gameCards .game-card[data-game="snake"]').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('currentRule').textContent`)).indexOf('贪吃蛇') >= 0, 3000, '切到贪吃蛇玩法卡');
    await evaluate(`document.getElementById('createRoomBtn').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('roomView').classList.contains('hidden')`)) === false && (await evaluate(`document.getElementById('roomGameTag').textContent`)).indexOf('贪吃蛇') >= 0, 5000, '创建贪吃蛇房间');
    const snakeCode = (await evaluate(`document.getElementById('roomCode').textContent`)).trim();
    ok(/^[A-Z0-9]{6}$/.test(snakeCode) && snakeCode !== code, '贪吃蛇房间号生成：' + snakeCode);
    ok((await evaluate(`document.getElementById('snakeSkinRow').classList.contains('hidden')`)) === false, '进入蛇房后显示「蛇皮肤」下拉');
    eqChecked(await evaluate(`document.querySelectorAll('#snakeSkinSelect option').length`), 6, '房间内皮肤下拉为跟随默认 + 5 套五行');
    const joinSnakeB = await emitB('join-room', { code: snakeCode, name: '节点乙', token: 'browser-b-snake-' + Date.now() });
    ok(joinSnakeB.ok && joinSnakeB.seat === 2, '第二客户端加入贪吃蛇房');
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#playersList .player-slot:not(.empty)').length`)) === 2, 4000, '蛇房显示两名玩家');
    await evaluate(`document.getElementById('readyBtn').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('readyBtn').textContent`)).indexOf('取消准备') >= 0, 3000, '蛇房准备按钮切换');
    const readySnakeB = await emitB('ready', { ready: true });
    ok(readySnakeB.ok, '第二客户端在蛇房准备成功');
    await waitFor(async () => (await evaluate(`document.getElementById('roomStatusTag').textContent`)).indexOf('对局中') >= 0, 4000, '蛇房双方准备后进入对局中');
    await waitFor(() => nodeB.latestRoom && nodeB.latestRoom.engine && nodeB.latestRoom.engine.moveCount >= 1, 3000, '蛇房服务端 tick 开始推进');
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))`);
    const snakeTurnB = await emitB('move', { move: { dir: 'up' } });
    ok(snakeTurnB.ok, '第二客户端贪吃蛇转向 up 成功');
    await waitFor(() => nodeB.latestRoom.engine.snakes[0].dirName === 'up' && nodeB.latestRoom.engine.snakes[1].dirName === 'up', 3000, '双蛇转向同步（避开迎头相撞，保持对局进行）');
    await waitFor(() => nodeB.latestRoom && nodeB.latestRoom.engine && nodeB.latestRoom.engine.moveCount >= 3, 4000, '蛇房服务端 tick 推进至少 3 步');
    ok((await evaluate(`document.getElementById('resultOverlay').classList.contains('hidden')`)) === true, '转向后贪吃蛇对局仍在进行（未弹出结算）');
    ok(nodeB.latestRoom.engine.kind === 'snake' && nodeB.latestRoom.engine.skin, '蛇房快照带实际渲染皮肤 id');
    await sleep(350);
    const snakePainted = await evaluate(`(() => { const c = document.getElementById('board'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let lit = 0; for (let i = 0; i < d.length; i += 40) if (d[i] + d[i + 1] + d[i + 2] > 120) lit++; return lit; })()`);
    ok(snakePainted > 400, '贪吃蛇棋盘画布已实际绘制元素造型（亮色像素 ' + snakePainted + '）');
    // 在页面里计算画布像素指纹：五套皮肤必须画出明显不同的画面
    await evaluate(`window.__snakeHash = function () { const c = document.getElementById('board'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 5381; for (let i = 0; i < d.length; i += 53) h = ((h * 33) ^ d[i]) >>> 0; return h; }; window.__snakeGreen = function () { const c = document.getElementById('board'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 16) if (d[i + 1] > d[i] + 30 && d[i + 1] > d[i + 2] + 20) n++; return n; }; window.__snakeFlame = function () { const c = document.getElementById('board'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 16) if (d[i] > 220 && d[i + 1] > 110 && d[i + 1] < 215 && d[i + 2] < 130) n++; return n; };`);
    const skinHashes = {};
    for (const sid of ['jin', 'mu', 'shui', 'huo', 'tu']) {
      await evaluate(`(() => { const s = document.getElementById('snakeSkinSelect'); s.value = '${sid}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await sleep(420);
      skinHashes[sid] = await evaluate(`window.__snakeHash()`);
      ok((await evaluate(`window.localStorage.getItem('wb_snake_skin')`)) === sid, '房间内切换皮肤本地记住：' + sid);
      if (sid === 'mu') ok((await evaluate(`window.__snakeGreen()`)) > 60, '木 · 青森画面含成片青绿藤叶像素');
      if (sid === 'huo') ok((await evaluate(`window.__snakeFlame()`)) > 40, '火 · 赤焰画面含成片橙黄火焰像素');
      if (sid === 'huo') {
        await evaluate(`document.getElementById('boardWrap').scrollIntoView({ block: 'center' })`);
        await sleep(260);
        const shotSnake = await screenshot('desktop-snake-huo.png', false);
        step('贪吃蛇火 · 赤焰房间截图：' + shotSnake);
      }
    }
    eqChecked(new Set(Object.values(skinHashes)).size, 5, '五套五行皮肤画面互不相同（像素指纹）：' + JSON.stringify(skinHashes));
    ok((await evaluate(`(() => { const s = document.getElementById('snakeSkinSelect'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); return window.localStorage.getItem('wb_snake_skin'); })()`)) === null, '切回「跟随工作台默认」后清除本地皮肤覆盖');
    inc(await evaluate(`document.getElementById('snakeSkinSelect').options[0].textContent`), '跟随工作台默认', '房间皮肤下拉首项显示跟随工作台默认');
    await evaluate(`document.getElementById('leaveRoomBtn').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('lobbyHome').classList.contains('hidden')`)) === false, 3000, '离开贪吃蛇房间回到大厅');
    await emitB('leave', {});
    await evaluate(`document.querySelector('#gameCards .game-card[data-game="gomoku"]').click()`);
    await waitFor(async () => (await evaluate(`document.getElementById('currentRule').textContent`)).indexOf('五子棋') >= 0, 3000, '切回五子棋玩法卡');
    await fetch(base + '/api/studio/logic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-update-token': 'e2e-admin-token' },
      body: JSON.stringify({ game: 'snake', size: 19, speedMs: 150, wrap: 0, skin: 'random' }),
    });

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
    await waitFor(async () => (await evaluate(`document.body.classList.contains('admin-mode')`)) === true, 5000, '刷新后本机记住管理员身份自动解锁工作台');
    await sleep(500);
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
    await waitFor(async () => (await evaluate(`document.body.classList.contains('admin-mode')`)) === true, 5000, '移动端刷新后仍为管理模式');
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

    /* ----------------------------- 退出管理模式：回到访客纯大厅 ----------------------------- */
    step('退出管理模式：回到纯联机大厅（移动端）');
    await evaluate(`document.getElementById('adminExitBtn').click()`);
    await waitFor(async () => (await evaluate(`document.body.classList.contains('admin-mode')`)) === false, 3000, '点击退出管理后移除管理模式');
    ok((await evaluate(`getComputedStyle(document.getElementById('sec-studio')).display`)) === 'none', '退出后创作区对当前页隐藏');
    ok((await evaluate(`getComputedStyle(document.getElementById('opsPanel')).display`)) === 'none', '退出后链路监控对当前页隐藏');
    ok((await evaluate(`window.localStorage.getItem('wb_admin')`)) === null, '退出后清除本机管理员令牌');
    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(async () => (await evaluate(`document.querySelectorAll('#gameCards .game-card').length`)) === 5, 8000, '退出管理后刷新页面');
    await sleep(600);
    ok((await evaluate(`document.body.classList.contains('admin-mode')`)) === false, '刷新后仍为访客（只显示联机大厅）');
    ok((await evaluate(`getComputedStyle(document.getElementById('sec-studio')).display`)) === 'none', '刷新后访客看不到创作区');
    ok((await evaluate(`getComputedStyle(document.querySelector('.navlink[data-admin="1"]')).display`)) === 'none', '退出后看不到创作区导航入口');
    ok((await evaluate(`document.querySelectorAll('#gameCards .game-card .game-card-online').length`)) === 5, '访客移动端仍显示 5 张带在线人数的玩法卡');
    await checkNoOverflow('访客移动端 390px');
    const shotGuestMobile = await screenshot('mobile-390-guest.png', true);
    step('访客移动端截图：' + shotGuestMobile);

    /* ----------------------------- 控制台零报错 ----------------------------- */
    ok(errors.length === 0, '浏览器控制台零报错' + (errors.length ? '：\n' + errors.join('\n') : ''));
    console.log('\n✅ 真浏览器验收通过：共 ' + passed + ' 项断言，控制台零报错');
    console.log('截图目录：' + shotsDir);
  } catch (e) {
    if (errors.length) console.error('浏览器控制台错误：\n' + errors.join('\n'));
    console.error('\n❌ 真浏览器验收失败：', e && e.stack ? e.stack : e);
    process.exitCode = 1;
  } finally {
    if (prevUpdateToken === undefined) delete process.env.UPDATE_TOKEN;
    else process.env.UPDATE_TOKEN = prevUpdateToken;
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
