'use strict';

/**
 * 房间管理：服务端权威状态
 * - 6 位房间号 / 快速匹配（只匹配同类型游戏）/ 准备与自动开局 / 再来一局
 * - 回合制限时到点自动落子（turn-timeout）；实时制按 tickMs 定时 tick 广播
 * - 断线重连：token 在宽限期（默认 60 秒）内刷新自动回到原座位
 * - 规则热更新：applyLogic 只按新规则重开该游戏「等待中」的房间，对局中的房间不打断
 */

const crypto = require('crypto');
const games = require('./games');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_GRACE_MS = 60 * 1000;

function cleanName(name) {
  const s = String(name === undefined || name === null ? '' : name)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 12);
  return s || '玩家';
}

function cleanToken(token) {
  if (!token) return '';
  return String(token).slice(0, 80);
}

class RoomManager {
  constructor({ configFor, io, reconnectMs } = {}) {
    this.configFor = configFor || ((g) => games.getDef(g).defaults);
    this.io = io || null;
    this.rooms = new Map();
    this.socketIndex = new Map(); // socketId -> { code, seat }
    this.disconnectTimers = new Map(); // token -> timeout
    this.paused = false;
    this.lastTimeout = null;
    this.reconnectMs = Number.isFinite(Number(reconnectMs)) ? Math.max(50, Number(reconnectMs)) : DEFAULT_GRACE_MS;
    this.createdTotal = 0;
  }

  _now() {
    return Date.now();
  }

  _newCode() {
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = '';
      for (let i = 0; i < 6; i++) code += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)];
      if (!this.rooms.has(code)) return code;
    }
    return 'R' + Date.now().toString(36).toUpperCase().slice(-5);
  }

  _findRoomByToken(token) {
    if (!token) return null;
    for (const room of this.rooms.values()) {
      const seat = room.players.find((p) => p.token === token);
      if (seat) return { room, seat };
    }
    return null;
  }

  _findBySocket(socketId) {
    const idx = this.socketIndex.get(socketId);
    if (!idx) return null;
    const room = this.rooms.get(idx.code);
    if (!room) return null;
    const player = room.players.find((p) => p.seat === idx.seat);
    if (!player) return null;
    return { room, player };
  }

  _publicPlayer(p, def) {
    return {
      name: p.name,
      seat: p.seat,
      ready: !!p.ready,
      connected: !!p.connected,
      label: def.seatNames[p.seat - 1] || `座位 ${p.seat}`,
    };
  }

  publicRoom(room) {
    const def = room.def;
    const snap = room.engine ? room.engine.snapshot() : null;
    return {
      code: room.code,
      gameId: room.gameId,
      gameName: def.name,
      family: def.family,
      familyName: def.familyName,
      view: def.view,
      seatNames: def.seatNames.slice(),
      summary: def.describe(room.cfg),
      cfg: { ...room.cfg },
      status: room.status,
      rev: room.rev || 0,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
      players: room.players
        .slice()
        .sort((a, b) => a.seat - b.seat)
        .map((p) => this._publicPlayer(p, def)),
      engine: snap,
      turnDeadline: room.turnDeadline || null,
      rematchVotes: Array.from(room.rematchVotes),
    };
  }

  broadcast(room) {
    if (!this.io) return;
    this.io.to(room.code).emit('room', this.publicRoom(room));
  }

  /**
   * 大厅公开统计（不含房间内部的完整快照，只暴露判断「去哪玩、进哪间」所需的最小信息）：
   * - games[gameId]：该玩法当前在线人数（已入座且连接中）、房间数、等待中 / 对战中房间数
   * - joinable：等待中且只有 1 人（可被好友直接加入）的房间列表
   */
  lobbySummary() {
    const perGame = {};
    for (const def of games.defs) {
      perGame[def.id] = {
        id: def.id,
        name: def.name,
        family: def.family,
        familyName: def.familyName,
        online: 0,
        rooms: 0,
        waiting: 0,
        playing: 0,
      };
    }
    let online = 0;
    const joinable = [];
    for (const room of this.rooms.values()) {
      const g = perGame[room.gameId];
      const connected = room.players.reduce((n, p) => n + (p.connected ? 1 : 0), 0);
      online += connected;
      if (g) {
        g.rooms++;
        g.online += connected;
        if (room.status === 'waiting') g.waiting++;
        else if (room.status === 'playing') g.playing++;
      }
      if (room.status === 'waiting' && room.players.length === 1 && room.players[0].connected) {
        const host = room.players[0];
        joinable.push({
          code: room.code,
          gameId: room.gameId,
          gameName: room.def.name,
          family: room.def.family,
          host: host.name,
          summary: room.def.describe(room.cfg),
          createdAt: room.createdAt,
        });
      }
    }
    joinable.sort((a, b) => a.createdAt - b.createdAt);
    return {
      ok: true,
      updatedAt: this._now(),
      online,
      games: perGame,
      joinable,
      totals: { rooms: this.rooms.size, joinable: joinable.length },
    };
  }

  _notifyLobby() {
    if (!this.io) return;
    this.io.emit('lobby-stats', this.lobbySummary());
  }

  _clearTimers(room) {
    if (room.turnTimer) {
      clearTimeout(room.turnTimer);
      room.turnTimer = null;
    }
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = null;
    }
    room.turnDeadline = null;
  }

  _deleteRoom(room, reason, skipLobby) {
    this._clearTimers(room);
    for (const p of room.players) {
      if (room.players.some((x) => x.token === p.token)) {
        const t = this.disconnectTimers.get(p.token);
        if (t) {
          clearTimeout(t);
          this.disconnectTimers.delete(p.token);
        }
      }
      if (p.id) this.socketIndex.delete(p.id);
    }
    this.rooms.delete(room.code);
    if (!skipLobby) this._notifyLobby();
    if (this.io) {
      if (reason) this.io.to(room.code).emit('room-closed', { reason });
      // 让仍在房间频道的 socket 离开频道
      const ids = Array.from((this.io.sockets.adapter.rooms.get(room.code) || []));
      for (const sid of ids) {
        const s = this.io.sockets.sockets.get(sid);
        if (s) s.leave(room.code);
      }
    }
  }

  _attachSocket(room, player, socketId) {
    player.id = socketId;
    player.connected = true;
    player.lastSeen = this._now();
    this.socketIndex.set(socketId, { code: room.code, seat: player.seat });
    const timer = this.disconnectTimers.get(player.token);
    if (timer) {
      clearTimeout(timer);
      this.disconnectTimers.delete(player.token);
    }
    if (this.io && socketId) {
      const s = this.io.sockets.sockets.get(socketId);
      if (s) s.join(room.code);
    }
  }

  _detachSocket(socketId) {
    const idx = this.socketIndex.get(socketId);
    if (idx) this.socketIndex.delete(socketId);
  }

  /* ------------------------------- 房间操作 ------------------------------- */

  createRoom({ game, name, token, socketId }) {
    const def = games.getDef(game);
    if (!def) return { ok: false, error: `未知的游戏类型：${game || '(空)'}` };
    token = cleanToken(token);
    const existing = this._findRoomByToken(token);
    if (existing) {
      return { ok: true, code: existing.room.code, seat: existing.seat.seat, token, resumed: true, gameId: existing.room.gameId };
    }
    if (this.paused) return { ok: false, error: '服务已暂停新对局，请稍后重试' };
    const cfg = games.sanitizeCfg(def.id, this.configFor(def.id), def.defaults);
    const code = this._newCode();
    const now = this._now();
    const room = {
      code,
      gameId: def.id,
      def,
      cfg,
      status: 'waiting',
      engine: null,
      players: [],
      rev: 0,
      createdAt: now,
      updatedAt: now,
      turnTimer: null,
      tickTimer: null,
      turnDeadline: null,
      rematchVotes: new Set(),
    };
    const player = {
      token: token || crypto.randomBytes(12).toString('hex'),
      id: socketId,
      name: cleanName(name),
      seat: 1,
      ready: false,
      connected: true,
      lastSeen: now,
    };
    room.players.push(player);
    this.rooms.set(code, room);
    this.createdTotal++;
    this._attachSocket(room, player, socketId);
    room.rev++;
    this.broadcast(room);
    this._notifyLobby();
    return { ok: true, code, seat: 1, token: player.token, gameId: def.id, cfg: { ...cfg } };
  }

  joinRoom({ code, name, token, socketId }) {
    const room = this.rooms.get(String(code || '').trim().toUpperCase());
    if (!room) return { ok: false, error: '房间不存在或已解散' };
    token = cleanToken(token);
    // 同 token 重连回原座位
    const mine = token ? room.players.find((p) => p.token === token) : null;
    if (mine) {
      this._attachSocket(room, mine, socketId);
      room.rev++;
      this.broadcast(room);
      this._notifyLobby();
      return { ok: true, code: room.code, seat: mine.seat, token, resumed: true, gameId: room.gameId };
    }
    if (room.status !== 'waiting') return { ok: false, error: '对局进行中，无法加入' };
    if (room.players.length >= 2) return { ok: false, error: '房间已满' };
    const existingOther = this._findRoomByToken(token);
    if (existingOther && existingOther.room !== room) {
      return { ok: false, error: `你已在房间 ${existingOther.room.code} 中，请先离开该房间` };
    }
    const now = this._now();
    const seatNo = room.players.some((p) => p.seat === 1) ? 2 : 1;
    const player = {
      token: token || crypto.randomBytes(12).toString('hex'),
      id: socketId,
      name: cleanName(name),
      seat: seatNo,
      ready: false,
      connected: true,
      lastSeen: now,
    };
    room.players.push(player);
    room.updatedAt = now;
    room.rev++;
    this._attachSocket(room, player, socketId);
    this.broadcast(room);
    this._notifyLobby();
    return { ok: true, code: room.code, seat: seatNo, token: player.token, gameId: room.gameId };
  }

  quickMatch({ game, name, token, socketId }) {
    const def = games.getDef(game);
    if (!def) return { ok: false, error: `未知的游戏类型：${game || '(空)'}` };
    token = cleanToken(token);
    const existing = this._findRoomByToken(token);
    if (existing) {
      return { ok: true, code: existing.room.code, seat: existing.seat.seat, token, resumed: true, gameId: existing.room.gameId };
    }
    if (this.paused) return { ok: false, error: '服务已暂停新对局，请稍后重试' };
    for (const room of this.rooms.values()) {
      if (room.gameId === def.id && room.status === 'waiting' && room.players.length === 1) {
        // 让等待中的房间使用最新规则
        room.cfg = games.sanitizeCfg(def.id, this.configFor(def.id), def.defaults);
        return this.joinRoom({ code: room.code, name, token, socketId });
      }
    }
    return this.createRoom({ game: def.id, name, token, socketId });
  }

  resume({ token, code, socketId }) {
    token = cleanToken(token);
    if (!token) return { ok: false, error: '缺少身份令牌' };
    let hit = null;
    if (code) {
      const room = this.rooms.get(String(code).trim().toUpperCase());
      if (room) {
        const seat = room.players.find((p) => p.token === token);
        if (seat) hit = { room, seat };
      }
    }
    if (!hit) hit = this._findRoomByToken(token);
    if (!hit) return { ok: false, error: '未找到可恢复的房间' };
    const { room, seat } = hit;
    // 旧 socket 若还在（重复连接），解绑但不标掉线
    if (seat.id && seat.id !== socketId) this.socketIndex.delete(seat.id);
    this._attachSocket(room, seat, socketId);
    room.rev++;
    this.broadcast(room);
    this._notifyLobby();
    return { ok: true, code: room.code, seat: seat.seat, token, gameId: room.gameId, status: room.status };
  }

  setReady(socketId, ready) {
    const hit = this._findBySocket(socketId);
    if (!hit) return { ok: false, error: '你不在任何房间中' };
    const { room, player } = hit;
    if (room.status === 'ended') return { ok: false, error: '对局已结束，请发起再来一局' };
    if (room.status !== 'waiting') return { ok: false, error: '对局进行中，无需准备' };
    player.ready = ready === undefined ? true : !!ready;
    room.updatedAt = this._now();
    room.rev++;
    if (room.players.length === 2 && room.players.every((p) => p.ready && p.connected)) {
      this._startGame(room);
    } else {
      this.broadcast(room);
    }
    return { ok: true, ready: player.ready };
  }

  _startGame(room) {
    this._clearTimers(room);
    room.cfg = games.sanitizeCfg(room.gameId, this.configFor(room.gameId), room.def.defaults);
    room.engine = games.engineFor(room.gameId, room.cfg);
    room.status = 'playing';
    room.rematchVotes = new Set();
    room.updatedAt = this._now();
    room.rev++;
    this._clearTimers(room);
    if (room.def.family === 'turn') {
      const secs = Number(room.cfg.turnSeconds) || 0;
      if (secs) room.turnDeadline = this._now() + secs * 1000;
    }
    this.broadcast(room);
    this._notifyLobby();
    this._scheduleTimers(room);
  }

  _scheduleTimers(room) {
    this._clearTimers(room);
    if (!room.engine || room.status !== 'playing') return;
    if (room.def.family === 'realtime') {
      const ms = Math.max(40, Number(room.def.tickMs(room.cfg)) || 150);
      room.tickTimer = setInterval(() => {
        if (room.status !== 'playing' || !room.engine || this.rooms.get(room.code) !== room) return;
        const res = room.engine.tick();
        if (res && res.ok) this._afterEngineChange(room, { quietEmit: false });
      }, ms);
    } else if (room.def.family === 'turn') {
      this._scheduleTurnTimer(room);
    }
  }

  _scheduleTurnTimer(room) {
    if (room.turnTimer) {
      clearTimeout(room.turnTimer);
      room.turnTimer = null;
    }
    room.turnDeadline = null;
    const secs = Number(room.cfg.turnSeconds) || 0;
    if (!secs || !room.engine || room.status !== 'playing' || room.def.family !== 'turn') return;
    const seq = room.engine.moveCount;
    const rev = room.rev;
    room.turnDeadline = this._now() + secs * 1000;
    room.turnTimer = setTimeout(() => {
      room.turnTimer = null;
      if (this.rooms.get(room.code) !== room) return;
      if (room.status !== 'playing' || !room.engine || room.engine.winner) return;
      if (room.engine.moveCount !== seq || room.rev !== rev) return;
      const player = room.engine.current;
      const move = this._autoMove(room);
      if (!move) {
        room.engine.winner = 3;
        room.engine.winnerReason = '超时 · 无合法落子';
        this._afterEngineChange(room);
        return;
      }
      const res = room.engine.move(player, move);
      if (res.ok) {
        this.lastTimeout = { code: room.code, player, move, at: this._now() };
        if (this.io) this.io.to(room.code).emit('turn-timeout', { player, move });
        this._afterEngineChange(room);
      }
    }, secs * 1000 + 20);
  }

  _autoMove(room) {
    const engine = room.engine;
    if (!engine || engine.kind !== 'grid') return null;
    if (engine.variant === 'reversi') {
      return engine.legal && engine.legal.length ? { ...engine.legal[0] } : null;
    }
    if (engine.gravity) {
      const cols = [];
      for (let x = 0; x < engine.cols; x++) if (engine.board[0][x] === 0) cols.push({ x });
      if (!cols.length) return null;
      return cols[Math.floor(Math.random() * cols.length)];
    }
    const empty = [];
    for (let y = 0; y < engine.rows; y++) {
      for (let x = 0; x < engine.cols; x++) if (engine.board[y][x] === 0) empty.push({ x, y });
    }
    if (!empty.length) return null;
    return empty[Math.floor(Math.random() * empty.length)];
  }

  _afterEngineChange(room, opts = {}) {
    room.updatedAt = this._now();
    room.rev++;
    const engine = room.engine;
    if (!engine) return;
    if (engine.winner) {
      this._clearTimers(room);
      room.status = 'ended';
      this.broadcast(room);
      this._notifyLobby();
      if (this.io) {
        this.io.to(room.code).emit('game-over', {
          winner: engine.winner,
          winnerReason: engine.winnerReason || '',
          code: room.code,
        });
      }
      return;
    }
    if (room.def.family === 'turn') this._scheduleTurnTimer(room);
    if (!opts.quietEmit) this.broadcast(room);
  }

  move(socketId, move) {
    const hit = this._findBySocket(socketId);
    if (!hit) return { ok: false, error: '你不在任何房间中' };
    const { room, player } = hit;
    if (room.status !== 'playing' || !room.engine) {
      return { ok: false, error: room.status === 'ended' ? '对局已结束' : '对局尚未开始' };
    }
    const playerNo = player.seat; // 1 / 2
    const res = room.engine.move(playerNo, move);
    if (!res || !res.ok) return { ok: false, error: (res && res.error) || '操作无效' };
    this._afterEngineChange(room);
    return { ok: true };
  }

  rematch(socketId) {
    const hit = this._findBySocket(socketId);
    if (!hit) return { ok: false, error: '你不在任何房间中' };
    const { room, player } = hit;
    if (room.status !== 'ended') return { ok: false, error: '当前不在结算状态' };
    if (room.players.length < 2) return { ok: false, error: '对手已离开，无法再来一局' };
    room.rematchVotes.add(player.seat);
    room.updatedAt = this._now();
    if (room.rematchVotes.size >= 2) {
      this._startGame(room);
      return { ok: true, started: true };
    }
    room.rev++;
    this.broadcast(room);
    return { ok: true, started: false, votes: Array.from(room.rematchVotes) };
  }

  leave(socketId, reason) {
    const hit = this._findBySocket(socketId);
    if (!hit) return { ok: true, left: false };
    const { room, player } = hit;
    this._removePlayer(room, player, reason || '对手离开了房间');
    return { ok: true, left: true, code: room.code };
  }

  _removePlayer(room, player, forfeitReason) {
    this._detachSocket(player.id);
    const idx = room.players.indexOf(player);
    if (idx >= 0) room.players.splice(idx, 1);
    const timer = this.disconnectTimers.get(player.token);
    if (timer) {
      clearTimeout(timer);
      this.disconnectTimers.delete(player.token);
    }
    if (this.rooms.get(room.code) !== room) return;
    if (room.players.length === 0) {
      this._deleteRoom(room, null);
      return;
    }
    if (room.status === 'playing' && room.engine && room.players.length === 1) {
      const remain = room.players[0];
      remain.ready = false;
      room.engine.winner = remain.seat;
      room.engine.winnerReason = `${room.def.seatNames[remain.seat - 1]}获胜 · ${forfeitReason}`;
      this._clearTimers(room);
      room.status = 'ended';
      room.updatedAt = this._now();
      room.rev++;
      this.broadcast(room);
      this._notifyLobby();
      if (this.io) {
        this.io.to(room.code).emit('game-over', { winner: remain.seat, winnerReason: room.engine.winnerReason, code: room.code });
      }
      return;
    }
    room.updatedAt = this._now();
    room.rev++;
    this.broadcast(room);
    this._notifyLobby();
  }

  onDisconnect(socketId) {
    const hit = this._findBySocket(socketId);
    if (!hit) return;
    const { room, player } = hit;
    this._detachSocket(socketId);
    player.connected = false;
    player.id = null;
    player.lastSeen = this._now();
    room.rev++;
    this.broadcast(room);
    this._notifyLobby();
    const old = this.disconnectTimers.get(player.token);
    if (old) clearTimeout(old);
    const grace = room.status === 'playing' ? this.reconnectMs : Math.max(this.reconnectMs, 0);
    const timer = setTimeout(() => {
      this.disconnectTimers.delete(player.token);
      if (this.rooms.get(room.code) !== room) return;
      if (player.connected) return;
      this._removePlayer(room, player, '对手断线超时');
    }, grace);
    if (timer.unref) timer.unref();
    this.disconnectTimers.set(player.token, timer);
  }

  /* ------------------------------- 管理能力 ------------------------------- */

  setPaused(paused) {
    this.paused = !!paused;
    if (this.io) this.io.emit('service-state', { paused: this.paused });
    return this.paused;
  }

  dissolveAll() {
    const codes = Array.from(this.rooms.keys());
    for (const code of codes) {
      const room = this.rooms.get(code);
      if (room) this._deleteRoom(room, '房间已被管理员解散', true);
    }
    this.socketIndex.clear();
    for (const t of this.disconnectTimers.values()) clearTimeout(t);
    this.disconnectTimers.clear();
    this._notifyLobby();
    return codes.length;
  }

  applyLogic(gameId) {
    let changed = 0;
    for (const room of this.rooms.values()) {
      if (gameId !== '*' && room.gameId !== gameId) continue;
      const cfg = games.sanitizeCfg(room.gameId, this.configFor(room.gameId), room.def.defaults);
      if (JSON.stringify(cfg) === JSON.stringify(room.cfg)) continue;
      room.cfg = cfg;
      room.updatedAt = this._now();
      if (room.status === 'waiting') {
        // 等待中的房间按新规则重开
        this._clearTimers(room);
        room.engine = null;
        room.rev++;
        changed++;
        this.broadcast(room);
      } else if (room.status === 'ended') {
        room.rev++;
        changed++;
        this.broadcast(room);
      }
      // playing：不打断当前对局，保留旧规则引擎
    }
    return changed;
  }

  opsSummary() {
    const defs = games.defs;
    const dist = {};
    for (const def of defs) dist[def.id] = 0;
    let waiting = 0;
    let playing = 0;
    let ended = 0;
    let seated = 0;
    const activeRooms = [];
    for (const room of this.rooms.values()) {
      if (dist[room.gameId] !== undefined) dist[room.gameId]++;
      if (room.status === 'waiting') waiting++;
      else if (room.status === 'playing') playing++;
      else ended++;
      seated += room.players.length;
      const snap = room.engine ? room.engine.snapshot() : null;
      activeRooms.push({
        code: room.code,
        gameId: room.gameId,
        gameName: room.def.name,
        family: room.def.family,
        familyName: room.def.familyName,
        status: room.status,
        summary: room.def.describe(room.cfg),
        players: room.players.map((p) => `${p.name}${p.connected ? '' : '(掉线)'}`),
        moveCount: snap ? snap.moveCount : 0,
        winner: snap ? snap.winner : 0,
        createdAt: room.createdAt,
        updatedAt: room.updatedAt,
      });
    }
    const gamesList = defs.map((def) => ({
      id: def.id,
      name: def.name,
      family: def.family,
      familyName: def.familyName,
      rooms: dist[def.id] || 0,
    }));
    return {
      total: this.rooms.size,
      waiting,
      playing,
      ended,
      seated,
      activeRooms,
      games: gamesList,
      distribution: dist,
      createdTotal: this.createdTotal,
    };
  }
}

module.exports = { RoomManager, cleanName, DEFAULT_GRACE_MS };
