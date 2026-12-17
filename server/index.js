'use strict';

/**
 * 入口：Express 4 + Socket.IO 4
 * 一体化页面由 public/ 提供；本文件只负责 REST API、Socket 事件路由与运行链路数据。
 */

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const games = require('./games');
const studio = require('./studio');
const requests = require('./requests');
const updater = require('./updater');
const { RoomManager } = require('./rooms');

let ioRef = null;

function adminGuard(req, res, next) {
  const token = process.env.UPDATE_TOKEN;
  if (token && req.get('x-update-token') !== token) {
    return res.status(401).json({ ok: false, error: '需要管理员令牌（x-update-token）' });
  }
  return next();
}

function startServer(options = {}) {
  const startedAt = Date.now();
  let io = null;
  // 即时执行器（本机 wait-request.js）在线状态：超过 15 秒无心跳即视为离线
  const RUNNER_TTL_MS = 15000;
  const runnerState = { lastSeen: 0, busy: false, note: '', host: '', startedAt: 0 };
  function runnerSnapshot() {
    const online = runnerState.lastSeen > 0 && Date.now() - runnerState.lastSeen < RUNNER_TTL_MS;
    return {
      online,
      lastSeen: runnerState.lastSeen,
      busy: online && !!runnerState.busy,
      note: runnerState.note || '',
      host: runnerState.host || '',
      startedAt: runnerState.startedAt || 0,
    };
  }

  studio.init({
    file: options.studioFile,
    persist: options.persist,
    onChange(state) {
      if (io) io.emit('studio-update', state);
    },
  });

  requests.init({
    file: options.requestsFile || (options.studioFile ? path.join(path.dirname(options.studioFile), 'requests.json') : undefined),
    persist: options.persist,
    onChange(state) {
      if (io) io.emit('studio-requests', state);
    },
  });

  const manager = new RoomManager({
    configFor: (gameId) => studio.getLogic(gameId),
    io: null,
    reconnectMs: options.reconnectMs,
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));

  const publicDir = path.join(__dirname, '..', 'public');
  app.use(
    express.static(publicDir, {
      setHeaders(res) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      },
    })
  );

  /* ------------------------------- 基础接口 ------------------------------- */

  app.get('/health', (req, res) => {
    res.json({
      ok: true,
      version: updater.getVersion(),
      uptime: Math.round(process.uptime()),
      autoUpdate: updater.getStatus().enabled,
      paused: manager.paused,
    });
  });

  app.get('/api/version', (req, res) => {
    const st = updater.getStatus();
    res.json({
      ok: true,
      version: st.version,
      commit: st.currentCommit,
      updateCount: st.updateCount,
      lastError: st.lastError,
      startedAt,
      serverNow: Date.now(),
    });
  });

  app.get('/api/catalog', (req, res) => {
    res.json({
      ok: true,
      defaultGame: games.DEFAULT_ID,
      games: games.catalog(),
    });
  });

  // 大厅公开统计：各玩法在线人数 / 可加入的等待中房间（访客无需令牌）
  app.get('/api/lobby', (req, res) => {
    res.json(manager.lobbySummary());
  });

  /* ------------------------------- 创作区接口 ------------------------------- */
  // 读取开放给所有访客（页面需要按已采用配置渲染壁纸/配乐/特效）；写入仅管理员（UPDATE_TOKEN）

  app.get('/api/studio', (req, res) => {
    res.json({ ok: true, state: studio.getState() });
  });

  app.post('/api/studio/generate', adminGuard, (req, res) => {
    const body = req.body || {};
    try {
      if (!body.kind || typeof body.kind !== 'string') {
        return res.status(400).json({ ok: false, error: '缺少生成类型 kind（art / music / sfx / fx）' });
      }
      const candidates = studio.generate(body.kind, {
        prompt: body.prompt,
        count: body.count,
        seed: body.seed,
      });
      return res.json({ ok: true, kind: body.kind, candidates });
    } catch (e) {
      return res.status(400).json({ ok: false, error: (e && e.message) || '生成失败' });
    }
  });

  app.post('/api/studio/apply', adminGuard, (req, res) => {
    const body = req.body || {};
    if (!body.category || !body.id) {
      return res.status(400).json({ ok: false, error: '缺少 category 或 id' });
    }
    const r = studio.apply(String(body.category), String(body.id));
    if (!r.ok) return res.status(400).json(r);
    return res.json({ ok: true, category: r.category, current: r.current, state: r.state });
  });

  app.post('/api/studio/reset', adminGuard, (req, res) => {
    const body = req.body || {};
    const category = body.category || 'all';
    const game = body.game;
    const r = studio.reset(category, game);
    if (!r.ok) return res.status(400).json(r);
    if (category === 'logic' || category === 'all') {
      const target = category === 'all' ? '*' : game && game !== 'all' ? String(game) : '*';
      manager.applyLogic(target);
    }
    return res.json({ ok: true, category: r.category, game: r.game || null, state: r.state });
  });

  app.post('/api/studio/logic', adminGuard, (req, res) => {
    const body = req.body || {};
    const game = body.game;
    if (!game) return res.status(400).json({ ok: false, error: '缺少 game' });
    const patch = {};
    for (const k of Object.keys(body)) {
      if (k !== 'game') patch[k] = body[k];
    }
    const r = studio.setLogic(String(game), patch);
    if (!r.ok) return res.status(400).json(r);
    const restarted = manager.applyLogic(r.game);
    return res.json({ ok: true, game: r.game, cfg: r.cfg, summary: r.summary, restarted, state: r.state });
  });

  /* ------------------------ 即时执行器（本地监听进程心跳，仅管理员） ------------------------ */
  // 创作区「提交需求」不再只落盘等每小时定时任务：本机运行的 wait-request.js 每几秒轮询待实现需求，
  // 发现后退出并唤醒本会话助手立即接单改代码。它通过心跳上报在线状态，页面据此显示「即时执行器：在线」。

  app.get('/api/studio/runner', adminGuard, (req, res) => {
    res.json({ ok: true, runner: runnerSnapshot() });
  });

  app.post('/api/studio/runner', adminGuard, (req, res) => {
    const body = req.body || {};
    const before = runnerSnapshot();
    runnerState.lastSeen = Date.now();
    if (body.busy !== undefined) runnerState.busy = !!body.busy;
    if (body.note !== undefined) runnerState.note = String(body.note).slice(0, 120);
    if (body.host !== undefined) runnerState.host = String(body.host).slice(0, 60);
    if (body.startedAt !== undefined) runnerState.startedAt = Number(body.startedAt) || 0;
    const snap = runnerSnapshot();
    if (io && (snap.online !== before.online || snap.busy !== before.busy || snap.note !== before.note)) {
      io.emit('runner-status', snap);
    }
    res.json({ ok: true, runner: snap });
  });

  /* ------------------------------- 自由迭代需求（仅管理员） ------------------------------- */
  // 创作区「自由迭代」对话框：管理员用自然语言提需求 → 持久化 → 助手拉走改代码并回填状态

  app.get('/api/studio/requests', adminGuard, (req, res) => {
    res.json(requests.snapshot());
  });

  app.post('/api/studio/requests', adminGuard, (req, res) => {
    const r = requests.create(req.body || {});
    if (!r.ok) return res.status(400).json(r);
    return res.json({ ok: true, request: r.request, stats: r.state.stats });
  });

  app.post('/api/studio/requests/update', adminGuard, (req, res) => {
    const r = requests.update(req.body || {});
    if (!r.ok) return res.status(400).json(r);
    return res.json({ ok: true, request: r.request, stats: r.state.stats });
  });

  app.post('/api/studio/requests/confirm', adminGuard, (req, res) => {
    const r = requests.confirm(req.body || {});
    if (!r.ok) return res.status(400).json(r);
    return res.json({ ok: true, request: r.request, stats: r.state.stats });
  });

  app.post('/api/studio/requests/reopen', adminGuard, (req, res) => {
    const r = requests.reopen(req.body || {});
    if (!r.ok) return res.status(400).json(r);
    return res.json({ ok: true, request: r.request, stats: r.state.stats });
  });

  app.post('/api/studio/requests/remove', adminGuard, (req, res) => {
    const r = requests.remove(req.body || {});
    if (!r.ok) return res.status(400).json(r);
    return res.json({ ok: true, id: r.id, stats: r.state.stats });
  });

  app.get('/api/studio/requests/prompt', adminGuard, (req, res) => {
    res.json({ ok: true, prompt: requests.promptFor(), stats: requests.stats() });
  });

  /* ------------------------------- 运行链路监控（仅管理员） ------------------------------- */

  app.get('/api/ops', adminGuard, (req, res) => {
    const sum = manager.opsSummary();
    const up = updater.getStatus();
    const mem = process.memoryUsage();
    const now = Date.now();
    res.json({
      ok: true,
      now,
      startedAt,
      uptimeSec: Math.round(process.uptime()),
      online: io ? io.engine.clientsCount : 0,
      seated: sum.seated,
      rooms: { total: sum.total, waiting: sum.waiting, playing: sum.playing, ended: sum.ended },
      activeRooms: sum.activeRooms.slice(0, 24),
      games: sum.games,
      distribution: sum.distribution,
      createdTotal: sum.createdTotal,
      paused: manager.paused,
      version: up.version,
      uptimeText: `${Math.floor(process.uptime() / 60)}m ${Math.round(process.uptime() % 60)}s`,
      memoryMB: Math.round(mem.rss / 1048576),
      update: {
        enabled: up.enabled,
        updateCount: up.updateCount,
        lastCheck: up.lastCheck,
        lastUpdateAt: up.lastUpdateAt,
        lastError: up.lastError,
        branch: up.branch,
        commit: up.currentCommit,
        pollMs: up.pollMs,
        checking: up.checking,
      },
      chain: {
        source: {
          branch: up.branch,
          commit: up.currentCommit ? up.currentCommit.slice(0, 7) : 'dev',
          autoUpdate: up.enabled,
          updateCount: up.updateCount,
        },
        runtime: {
          version: up.version,
          startedAt,
          uptimeSec: Math.round(process.uptime()),
          memoryMB: Math.round(mem.rss / 1048576),
          lastCheck: up.lastCheck,
          lastError: up.lastError,
        },
        live: {
          online: io ? io.engine.clientsCount : 0,
          rooms: sum.total,
          playing: sum.playing,
          seated: sum.seated,
          paused: manager.paused,
        },
      },
      lastTimeout: manager.lastTimeout,
    });
  });

  /* ------------------------------- 管理员接口 ------------------------------- */

  // 管理模式解锁：验证管理员令牌（UPDATE_TOKEN）；未设置时任意非空令牌视为本地开发模式。
  // 校验结果统一用 200 + ok 字段返回，避免浏览器把「输错令牌」记成网络报错噪音。
  app.post('/api/admin/login', (req, res) => {
    const required = !!process.env.UPDATE_TOKEN;
    const granted = !required || req.get('x-update-token') === process.env.UPDATE_TOKEN;
    if (!granted) return res.json({ ok: false, error: '管理员令牌不正确' });
    return res.json({
      ok: true,
      admin: true,
      tokenRequired: required,
      version: updater.getVersion(),
    });
  });

  app.post('/api/admin/update', adminGuard, async (req, res) => {
    const r = await updater.checkNow(true);
    res.status(r.ok ? 200 : 502).json({ ...r, status: updater.getStatus() });
  });

  app.post('/api/admin/pause', adminGuard, (req, res) => {
    const body = req.body || {};
    const paused = manager.setPaused(!!body.paused);
    if (io) io.emit('announce', { text: paused ? '管理员已暂停新对局，已开始的房间不受影响' : '管理员已恢复新对局', at: Date.now() });
    res.json({ ok: true, paused });
  });

  app.post('/api/admin/dissolve', adminGuard, (req, res) => {
    const closed = manager.dissolveAll();
    res.json({ ok: true, closed, rooms: manager.rooms.size });
  });

  app.post('/api/admin/announce', adminGuard, (req, res) => {
    const text = String((req.body && req.body.text) || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200);
    if (!text) return res.status(400).json({ ok: false, error: '公告内容不能为空' });
    if (io) io.emit('announce', { text, at: Date.now() });
    return res.json({ ok: true, text });
  });

  app.post('/api/admin/reload', adminGuard, (req, res) => {
    if (io) io.emit('force-reload', { version: updater.getVersion() });
    res.json({ ok: true, version: updater.getVersion() });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, error: '接口不存在' });
  });

  /* ------------------------------- HTTP + Socket.IO ------------------------------- */

  const httpServer = http.createServer(app);
  io = new Server(httpServer, {
    cors: { origin: true, methods: ['GET', 'POST'] },
    pingInterval: 10000,
    pingTimeout: 15000,
  });
  ioRef = io;
  manager.io = io;
  manager.configFor = (gameId) => studio.getLogic(gameId);

  let infoRef = null;
  let handingOff = false;
  let activeChild = null;

  // 容器内热交接重启：关闭旧服务释放端口 → 在同一容器里拉起新的 node 进程接手 →
  // 父进程（PID 1）常驻不退出。这样 K8s 不会重建容器，可写层里的 data/（创作区配置、
  // 自由迭代需求）在自动更新后依然保留；若子进程异常退出，父进程随之退出交给容器重启兜底。
  // 自检：发布一次仅改到 server/ 的提交，确认重启后 requests.json / studio.json 仍在。
  // 2026-12-17 线上已验证：热交接后需求（待检验）与 studio.json 标记均保留。
  function restartInPlace() {
    if (handingOff || !infoRef) {
      process.exit(0);
      return;
    }
    handingOff = true;
    const { spawn } = require('child_process');
    const entry = path.join(__dirname, 'index.js');
    const root = path.join(__dirname, '..');
    const startedAtHandoff = Date.now();
    const trySpawn = (attempt) => {
      const child = spawn(process.execPath, [entry], { cwd: root, env: process.env, stdio: 'inherit' });
      activeChild = child;
      const bornAt = Date.now();
      let gone = false;
      const onGone = (why) => {
        if (gone) return;
        gone = true;
        const lived = Date.now() - bornAt;
        // 子进程刚起就退出（多半是旧端口尚未释放）：在同一容器内重试若干次，
        // 避免退出 PID 1 触发 K8s 重建容器（会清空可写层 data/）
        if (lived < 3000 && Date.now() - startedAtHandoff < 20000 && attempt < 15) {
          console.error(`[web-game-workbench] 热重启子进程未就绪（${why}），600ms 后第 ${attempt + 2} 次尝试`);
          setTimeout(() => trySpawn(attempt + 1), 600);
          return;
        }
        console.error(`[web-game-workbench] 热重启子进程退出（${why}，存活 ${lived}ms），交由容器重启兜底`);
        process.exit(1);
      };
      child.on('error', (e) => onGone('spawn error: ' + (e && e.message)));
      child.on('exit', (code, signal) => onGone(`code=${code}, signal=${signal}`));
      // 父进程保持存活（持有事件循环但不监听端口）
      if (!restartInPlace.keepAlive) restartInPlace.keepAlive = setInterval(() => {}, 1 << 30);
    };
    Promise.resolve()
      .then(() => infoRef.close())
      .catch(() => {})
      .then(() => new Promise((r) => setTimeout(r, 300)))
      .then(() => trySpawn(0));
  }

  function forwardSignal(sig) {
    return () => {
      if (activeChild && !activeChild.killed) {
        try {
          activeChild.kill(sig);
        } catch (e) {
          /* ignore */
        }
      }
      process.exit(0);
    };
  }
  process.on('SIGTERM', forwardSignal('SIGTERM'));
  process.on('SIGINT', forwardSignal('SIGINT'));

  updater.init({
    dir: options.dir,
    enabled: options.autoUpdate,
    intervalMs: options.updatePollMs,
    onRestarting() {
      if (io) io.emit('server-restarting', { reason: '新版本服务端代码已就绪，服务正在自动重启' });
    },
    onRestart() {
      // 仅 autoUpdate 开启时 updater 才会回调这里；主入口 startServer() 不传 options，
      // 因此不能依赖 options.autoUpdate 判断，否则会误走 process.exit(0)。
      restartInPlace();
    },
    onUpdated(r) {
      if (io) io.emit('version-updated', { version: r.version });
    },
  });

  io.on('connection', (socket) => {
    const reply = (ack, data) => {
      if (typeof ack === 'function') ack(data);
    };
    // 新连接立刻收到一份大厅统计（各游戏在线人数 + 可加入房间）
    socket.emit('lobby-stats', manager.lobbySummary());
    // 管理端多开时也能实时看到需求状态回填
    socket.emit('studio-requests', requests.snapshot());

    socket.on('create-room', (payload, ack) => {
      const p = payload || {};
      const r = manager.createRoom({
        game: p.game || games.DEFAULT_ID,
        name: p.name,
        token: p.token,
        socketId: socket.id,
      });
      reply(ack, r);
    });

    socket.on('quick-match', (payload, ack) => {
      const p = payload || {};
      const r = manager.quickMatch({
        game: p.game || games.DEFAULT_ID,
        name: p.name,
        token: p.token,
        socketId: socket.id,
      });
      reply(ack, r);
    });

    socket.on('join-room', (payload, ack) => {
      const p = payload || {};
      const r = manager.joinRoom({
        code: p.code,
        name: p.name,
        token: p.token,
        socketId: socket.id,
      });
      reply(ack, r);
    });

    socket.on('resume', (payload, ack) => {
      const p = payload || {};
      const r = manager.resume({ token: p.token, code: p.code, socketId: socket.id });
      reply(ack, r);
    });

    socket.on('ready', (payload, ack) => {
      const p = payload || {};
      const r = manager.setReady(socket.id, p.ready);
      reply(ack, r);
    });

    socket.on('move', (payload, ack) => {
      const p = payload || {};
      const move = p.move !== undefined ? p.move : p;
      const r = manager.move(socket.id, move);
      reply(ack, r);
    });

    socket.on('rematch', (payload, ack) => {
      const r = manager.rematch(socket.id);
      reply(ack, r);
    });

    socket.on('leave', (payload, ack) => {
      const r = manager.leave(socket.id);
      reply(ack, r);
    });

    socket.on('disconnect', () => {
      manager.onDisconnect(socket.id);
    });
  });

  const port = options.port !== undefined ? Number(options.port) : Number(process.env.PORT) || 3000;
  const host = options.host || '0.0.0.0';

  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => {
      const addr = httpServer.address();
      const actualPort = addr && addr.port ? addr.port : port;
      const info = {
        app,
        httpServer,
        io,
        manager,
        studio,
        requests,
        updater,
        port: actualPort,
        url: `http://127.0.0.1:${actualPort}`,
        startedAt,
        close: () =>
          new Promise((done) => {
            updater.stop();
            try {
              for (const room of manager.rooms.values()) manager._clearTimers(room);
              for (const t of manager.disconnectTimers.values()) clearTimeout(t);
              manager.disconnectTimers.clear();
            } catch (e) {
              /* ignore */
            }
            let finished = false;
            const finish = () => {
              if (!finished) {
                finished = true;
                done();
              }
            };
            try {
              io.close(finish);
            } catch (e) {
              finish();
            }
            // 断开所有挂起的 keep-alive / 轮询连接，确保 httpServer.close 立刻完成、端口立刻释放
            // （否则热交接时新进程可能 EADDRINUSE；测试环境同样能更快收尾）
            try {
              if (typeof httpServer.closeIdleConnections === 'function') httpServer.closeIdleConnections();
              if (typeof httpServer.closeAllConnections === 'function') httpServer.closeAllConnections();
            } catch (e) {
              /* ignore */
            }
            setTimeout(finish, 1500).unref();
          }),
      };
      infoRef = info;
      console.log(`[web-game-workbench] 服务已启动：${info.url}  版本 ${updater.getVersion()}`);
      resolve(info);
    });
  });
}

if (require.main === module) {
  startServer().catch((e) => {
    console.error('[web-game-workbench] 启动失败：', e);
    process.exit(1);
  });
}

module.exports = { startServer, adminGuard };
