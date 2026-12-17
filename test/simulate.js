'use strict';

/**
 * 端到端自测：npm test
 * 覆盖：游戏引擎规则 / 插件契约 / 创作区生成与采用 / 持久化与旧配置迁移 /
 *       REST 接口与管理员令牌 / Socket 双人联机 / 断线重连 / 规则热更新 / 超时自动落子 / 解散房间
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { io: ioClient } = require('socket.io-client');
const games = require('../server/games');
const { GridGame } = require('../server/games/grid');
const { SnakeGame } = require('../server/games/snake');
const generator = require('../server/generator');
const requestsModule = require('../server/requests');
require('../public/snake-art.js'); // 五行元素美术引擎：挂到 globalThis.SnakeArt 供路径几何单测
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

function eq(actual, expected, msg) {
  if (Object.is(actual, expected)) {
    passed++;
    return;
  }
  console.error('❌ 失败：' + msg + ' — 期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual));
  throw new Error(msg);
}

function near(actual, expected, tol, msg) {
  ok(Math.abs(actual - expected) <= tol, msg + `（期望≈${expected}±${tol}，实际 ${actual}）`);
}

function inc(actual, expected, msg) {
  const s = String(actual);
  ok(s.indexOf(expected) >= 0, msg + `（期望包含「${expected}」，实际「${s}」）`);
}

function throwsLike(fn, pattern, msg) {
  try {
    fn();
  } catch (e) {
    ok(pattern.test(String((e && e.message) || e)), msg + ' — ' + ((e && e.message) || e));
    return;
  }
  ok(false, msg + '（未抛出异常）');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeout, msg, interval) {
  const t0 = Date.now();
  const step = interval || 25;
  while (Date.now() - t0 < (timeout || 4000)) {
    try {
      if (fn()) return true;
    } catch (e) {
      /* ignore */
    }
    await sleep(step);
  }
  throw new Error('❌ 等待超时：' + (msg || ''));
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ========================================================================== */
/* 1. 插件契约与注册表                                                         */
/* ========================================================================== */

function testRegistry() {
  eq(games.DEFAULT_ID, 'gomoku', '默认游戏应为五子棋');
  const ids = games.listIds();
  eq(ids.length, 5, '内置 5 种游戏引擎');
  ['gomoku', 'connect4', 'tictactoe', 'reversi', 'snake'].forEach((id) => ok(ids.includes(id), '注册表包含 ' + id));
  eq(new Set(ids).size, 5, '游戏 id 唯一');

  const cat = games.catalog();
  eq(cat.length, 5, 'catalog 返回 5 张游戏卡');
  cat.forEach((d) => {
    ok(!!d.id && !!d.name, '卡片有 id/name');
    ok(d.family === 'turn' || d.family === 'realtime', d.id + ' family 合法');
    ok(d.view === 'grid' || d.view === 'snake', d.id + ' view 合法');
    ok(Array.isArray(d.seatNames) && d.seatNames.length === 2, d.id + ' 有两个座位称呼');
    ok(Array.isArray(d.fields) && d.fields.length > 0, d.id + ' fields schema 非空');
    ok(Array.isArray(d.presets) && d.presets.length > 0, d.id + ' presets 非空');
    ok(!!d.defaults && typeof d.defaults === 'object', d.id + ' defaults 存在');
    ok(typeof d.summary === 'string' && d.summary.length > 4, d.id + ' summary 自动生成');
    ok(Array.isArray(d.tags) && d.tags.length > 0, d.id + ' tags 非空');
    const def = games.getDef(d.id);
    ok(typeof def.sanitize === 'function' && typeof def.describe === 'function' && typeof def.createEngine === 'function', d.id + ' 实现插件契约');
    ok(def.family === 'turn' || typeof def.tickMs === 'function', d.id + ' 实时游戏提供 tickMs');
    // 每个字段的默认值在选项内
    d.fields.forEach((f) => {
      ok(f.options.some((o) => String(o.id) === String(d.defaults[f.key])), d.id + '.' + f.key + ' 默认值在选项中');
    });
    // 默认配置 sanitize 幂等
    const s1 = def.sanitize(d.defaults, def.defaults);
    const s2 = def.sanitize(s1, def.defaults);
    eq(JSON.stringify(s1), JSON.stringify(s2), d.id + ' sanitize 幂等');
    eq(JSON.stringify(s1), JSON.stringify(d.defaults), d.id + ' 默认配置通过校验');
    // createEngine 返回快照字段齐全
    const eng = def.createEngine(def.defaults);
    const snap = eng.snapshot();
    ['kind', 'cols', 'rows', 'size', 'current', 'winner', 'moveCount', 'lastMove', 'winLine', 'firstPlayer'].forEach((k) => ok(k in snap, d.id + ' 快照含 ' + k));
    if (def.family === 'turn') {
      ['winLength', 'gravity', 'board', 'variant', 'counts', 'legal', 'passed'].forEach((k) => ok(k in snap, d.id + ' 回合制快照含 ' + k));
    } else {
      ['snakes', 'food', 'wrap', 'speedMs', 'tickMs', 'eatSeq', 'lastEat', 'winnerReason'].forEach((k) => ok(k in snap, d.id + ' 实时快照含 ' + k));
    }
  });

  ok(games.getDef('nope') === null, '未知游戏返回 null');
  throwsLike(() => games.requireDef('nope'), /未知的游戏类型/, 'requireDef 未知类型报错');
  throwsLike(() => games.sanitizeCfg('chess', {}), /未知的游戏类型/, 'sanitizeCfg 未知类型报错');

  // 各游戏 sanitize 非法输入回退 / 合法值保留
  eq(JSON.stringify(games.sanitizeCfg('gomoku', { size: 99, winLength: 'x', firstPlayer: 5, turnSeconds: -3 }, games.getDef('gomoku').defaults)), JSON.stringify(games.getDef('gomoku').defaults), '五子棋非法输入回退默认值');
  eq(games.sanitizeCfg('gomoku', { size: 19, winLength: 6, firstPlayer: 2, turnSeconds: 30 }, games.getDef('gomoku').defaults).size, 19, '五子棋合法 size 生效');
  eq(games.sanitizeCfg('gomoku', { size: 19 }, games.getDef('gomoku').defaults).winLength, 5, '五子棋未提供字段保留默认');
  eq(games.sanitizeCfg('connect4', { cols: 8, rows: 7, winLength: 5 }, games.getDef('connect4').defaults).cols, 8, '四子棋合法列数生效');
  eq(games.sanitizeCfg('connect4', { cols: 99, rows: 1, winLength: 9 }, games.getDef('connect4').defaults).rows, 6, '四子棋非法行数回退');
  eq(games.sanitizeCfg('tictactoe', { size: 4, winLength: 4 }, games.getDef('tictactoe').defaults).size, 4, '井字棋扩展棋盘生效');
  eq(games.sanitizeCfg('tictactoe', { turnSeconds: 60 }, games.getDef('tictactoe').defaults).turnSeconds, 0, '井字棋不支持的限时回退 0');
  eq(games.sanitizeCfg('reversi', { size: 10 }, games.getDef('reversi').defaults).size, 8, '黑白棋非法边长回退 8');
  eq(games.sanitizeCfg('reversi', { size: 6, firstPlayer: 2, turnSeconds: 15 }, games.getDef('reversi').defaults).firstPlayer, 2, '黑白棋白棋先手生效');
  eq(games.sanitizeCfg('snake', { size: 13, speedMs: 100, wrap: 1 }, games.getDef('snake').defaults).speedMs, 100, '贪吃蛇速度生效');
  eq(games.sanitizeCfg('snake', { size: 999, speedMs: 1, wrap: 'x' }, games.getDef('snake').defaults).size, 19, '贪吃蛇非法尺寸回退');
  eq(games.sanitizeCfg('snake', { wrap: 1 }, games.getDef('snake').defaults).wrap, 1, '贪吃蛇穿墙模式生效');

  // describe 文案
  inc(games.getDef('gomoku').describe(games.getDef('gomoku').defaults), '15×15', '五子棋描述含棋盘尺寸');
  inc(games.getDef('gomoku').describe({ size: 15, winLength: 5, firstPlayer: 1, turnSeconds: 30 }), '30 秒', '五子棋描述含限时');
  inc(games.getDef('connect4').describe(games.getDef('connect4').defaults), '下落式', '四子棋描述含下落式');
  inc(games.getDef('tictactoe').describe(games.getDef('tictactoe').defaults), '3 连', '井字棋描述含连子数');
  inc(games.getDef('reversi').describe(games.getDef('reversi').defaults), '夹击翻转', '黑白棋描述');
  inc(games.getDef('snake').describe(games.getDef('snake').defaults), '撞墙出局', '贪吃蛇描述');
  inc(games.getDef('snake').describe({ size: 19, speedMs: 150, wrap: 1 }), '穿墙', '贪吃蛇穿墙描述');
  eq(games.getDef('snake').tickMs({ speedMs: 100 }), 100, '贪吃蛇 tickMs 返回速度');
}

/* ========================================================================== */
/* 2. 网格引擎规则                                                            */
/* ========================================================================== */

function testGridEngine() {
  // 基础校验
  const g = new GridGame({ cols: 15, rows: 15, winLength: 5, firstPlayer: 1 });
  const snap0 = g.snapshot();
  eq(snap0.kind, 'grid', '网格引擎 kind');
  eq(snap0.cols, 15, '网格 cols');
  eq(snap0.rows, 15, '网格 rows');
  eq(snap0.size, 15, '正方形棋盘 size=边长');
  eq(snap0.current, 1, '先手为 1');
  eq(snap0.winner, 0, '初始未分胜负');
  eq(snap0.moveCount, 0, '初始手数 0');
  eq(snap0.gravity, false, '默认无重力');
  eq(JSON.stringify(snap0.counts), JSON.stringify({ 1: 0, 2: 0 }), '初始双方棋子 0');

  ok(!g.move(2, { x: 7, y: 7 }).ok, '非当前玩家落子被拒');
  inc(g.move(2, { x: 7, y: 7 }).error, '还没轮到', '非当前玩家错误信息');
  ok(!g.move(1, null).ok, '空落子被拒');
  ok(!g.move(1, { x: 15, y: 0 }).ok, 'x 越界被拒');
  ok(!g.move(1, { x: 0, y: -1 }).ok, 'y 负数被拒');
  ok(!g.move(1, { x: 1.5, y: 2 }).ok, '非整数坐标被拒');
  ok(!g.move(3, { x: 1, y: 1 }).ok, '非法玩家编号被拒');
  eq(g.moveCount, 0, '非法落子不计手数');

  const r1 = g.move(1, { x: 7, y: 7 });
  ok(r1.ok, '黑棋正常落子');
  eq(g.snapshot().board[7][7], 1, '落子写入棋盘');
  eq(g.snapshot().current, 2, '落子后换手');
  eq(g.snapshot().moveCount, 1, '手数 +1');
  eq(JSON.stringify(g.snapshot().lastMove), JSON.stringify({ x: 7, y: 7, player: 1 }), 'lastMove 记录');
  eq(g.snapshot().counts[1], 1, '黑棋数量 +1');
  ok(!g.move(2, { x: 7, y: 7 }).ok, '已占位置被拒');
  inc(g.move(2, { x: 7, y: 7 }).error, '已有棋子', '占位错误信息');
  ok(!g.move(1, { x: 8, y: 8 }).ok, '同手连下两子被拒');

  // 快照深拷贝
  const snapA = g.snapshot();
  snapA.board[7][7] = 9;
  snapA.lastMove.x = 99;
  eq(g.snapshot().board[7][7], 1, '快照棋盘深拷贝');
  eq(g.snapshot().lastMove.x, 7, '快照 lastMove 深拷贝');

  // 五子棋横向五连
  const g2 = new GridGame({ cols: 15, rows: 15, winLength: 5, firstPlayer: 1 });
  for (let i = 0; i < 4; i++) {
    ok(g2.move(1, { x: i, y: 7 }).ok, '黑棋横向第 ' + (i + 1) + ' 子');
    ok(g2.move(2, { x: i, y: 8 }).ok, '白棋陪练第 ' + (i + 1) + ' 子');
  }
  const winRes = g2.move(1, { x: 4, y: 7 });
  ok(winRes.ok && winRes.win, '第五子形成五连获胜');
  const s2 = g2.snapshot();
  eq(s2.winner, 1, '胜者为黑棋');
  eq(s2.winLine.length, 5, 'winLine 记录 5 子');
  inc(s2.winnerReason, '5 连', '胜利原因含连子数');
  eq(s2.current, 1, '结束后 current 不再切换（保持最后落子的玩家）');
  ok(!g2.move(2, { x: 9, y: 9 }).ok, '对局结束后禁止继续落子');
  inc(g2.move(2, { x: 9, y: 9 }).error, '已结束', '结束后错误信息');

  // 纵向三连
  const g3 = new GridGame({ cols: 5, rows: 5, winLength: 3, firstPlayer: 1 });
  g3.move(1, { x: 2, y: 0 });
  g3.move(2, { x: 0, y: 0 });
  g3.move(1, { x: 2, y: 1 });
  g3.move(2, { x: 0, y: 1 });
  ok(g3.move(1, { x: 2, y: 2 }).win, '纵向三连获胜');
  eq(g3.winner, 1, '纵向胜者为 1');
  eq(g3.winLine.length, 3, '纵向 winLine 长度 3');

  // 斜向三连
  const g4 = new GridGame({ cols: 4, rows: 4, winLength: 3, firstPlayer: 1 });
  g4.move(1, { x: 0, y: 0 });
  g4.move(2, { x: 0, y: 1 });
  g4.move(1, { x: 1, y: 1 });
  g4.move(2, { x: 0, y: 2 });
  ok(g4.move(1, { x: 2, y: 2 }).win, '斜向三连获胜');
  eq(g4.winLine.length, 3, '斜向 winLine 长度 3');
  ok(g4.winLine.some((c) => c.x === 1 && c.y === 1), '斜向 winLine 含中间子');

  // 反斜向
  const g4b = new GridGame({ cols: 4, rows: 4, winLength: 3, firstPlayer: 1 });
  g4b.move(1, { x: 2, y: 0 });
  g4b.move(2, { x: 0, y: 0 });
  g4b.move(1, { x: 1, y: 1 });
  g4b.move(2, { x: 0, y: 1 });
  ok(g4b.move(1, { x: 0, y: 2 }).win, '反斜向三连获胜');

  // 白棋先手
  const g5 = new GridGame({ cols: 5, rows: 5, winLength: 3, firstPlayer: 2 });
  eq(g5.snapshot().current, 2, '白棋先手 current=2');
  ok(!g5.move(1, { x: 0, y: 0 }).ok, '白棋先手时黑棋先下被拒');
  ok(g5.move(2, { x: 0, y: 0 }).ok, '白棋先手可落子');
  eq(g5.snapshot().current, 1, '白棋落子后轮到黑棋');

  // 井字棋平局
  const tt = new GridGame({ cols: 3, rows: 3, winLength: 3, firstPlayer: 1 });
  const seq = [[0, 0], [0, 1], [1, 2], [1, 0], [2, 1], [2, 2], [0, 2], [1, 1], [2, 0]];
  seq.forEach((m, i) => {
    const res = tt.move(i % 2 === 0 ? 1 : 2, { x: m[0], y: m[1] });
    ok(res.ok && !res.win, '井字棋平局序列第 ' + (i + 1) + ' 手正常');
  });
  eq(tt.snapshot().winner, 3, '棋盘下满平局 winner=3');
  inc(tt.snapshot().winnerReason, '平局', '平局原因');
  eq(tt.snapshot().moveCount, 9, '平局共 9 手');
  eq(tt.snapshot().current, 1, '平局后 current 保持最后落子者');

  // 四子棋：重力投放
  const c4 = new GridGame({ cols: 7, rows: 6, winLength: 4, gravity: true, firstPlayer: 1 });
  ok(c4.move(1, { x: 3 }).ok, '四子棋投放第 3 列');
  eq(c4.snapshot().lastMove.y, 5, '重力落点在最底行');
  eq(c4.snapshot().lastMove.x, 3, '投放列正确');
  ok(c4.move(2, { x: 3 }).ok, '第二枚落同一列');
  eq(c4.snapshot().lastMove.y, 4, '第二枚叠在上方');
  ok(!c4.move(1, { x: 7 }).ok, '列越界被拒');
  ok(!c4.move(1, { x: -1 }).ok, '负列被拒');
  eq(c4.snapshot().size, 0, '非正方形棋盘 size=0');

  // 横向四连
  g_connect4: {
    const e = new GridGame({ cols: 7, rows: 6, winLength: 4, gravity: true, firstPlayer: 1 });
    e.move(1, { x: 0 });
    e.move(2, { x: 0 });
    e.move(1, { x: 1 });
    e.move(2, { x: 1 });
    e.move(1, { x: 2 });
    e.move(2, { x: 2 });
    const res = e.move(1, { x: 3 });
    ok(res.ok && res.win, '四子棋横向四连获胜');
    eq(e.snapshot().winner, 1, '四子棋胜者红方');
    eq(e.snapshot().winLine.length, 4, '四子棋 winLine 长度 4');
    ok(e.snapshot().winLine.every((c) => c.y === 5), '横向四连都在最底行');
  }
  // 竖向四连
  {
    const e = new GridGame({ cols: 7, rows: 6, winLength: 4, gravity: true, firstPlayer: 1 });
    e.move(1, { x: 0 });
    e.move(2, { x: 1 });
    e.move(1, { x: 0 });
    e.move(2, { x: 1 });
    e.move(1, { x: 0 });
    e.move(2, { x: 1 });
    const res = e.move(1, { x: 0 });
    ok(res.ok && res.win, '四子棋竖向四连获胜');
    eq(e.snapshot().winLine.length, 4, '竖向 winLine 长度 4');
  }
  // 列满
  {
    const e = new GridGame({ cols: 1, rows: 2, winLength: 4, gravity: true, firstPlayer: 1 });
    ok(e.move(1, { x: 0 }).ok, '单列底层投放');
    ok(e.move(2, { x: 0 }).ok, '单列顶层投放');
    ok(!e.move(1, { x: 0 }).ok, '列满后无法投放');
    inc(e.move(1, { x: 0 }).error, '已满', '列满错误信息');
    eq(e.snapshot().lastMove.player, 2, '列满失败不改变 lastMove');
  }
}

/* ========================================================================== */
/* 3. 黑白棋引擎                                                              */
/* ========================================================================== */

function testReversi() {
  const def = games.getDef('reversi');
  const e = def.createEngine(def.defaults);
  let s = e.snapshot();
  eq(s.variant, 'reversi', '黑白棋 variant 标记');
  eq(s.kind, 'grid', '黑白棋 kind=grid');
  eq(s.counts[1], 2, '初始黑棋 2 子');
  eq(s.counts[2], 2, '初始白棋 2 子');
  eq(s.current, 1, '黑棋先行');
  eq(s.legal.length, 4, '初始 4 个合法落点');
  eq(s.passed, 0, '初始 passed=0');
  eq(s.winLength, 0, '黑白棋不按连子判胜（winLength=0）');

  ok(!e.move(1, { x: 0, y: 0 }).ok, '黑白棋不能落在无法翻转的位置');
  inc(e.move(1, { x: 0, y: 0 }).error, '无法夹击', '无效落点错误信息');
  ok(!e.move(2, e.snapshot().legal[0]).ok, '非当前玩家被拒');
  ok(!e.move(1, { x: 1, y: 1 }).ok, '已有棋子位置被拒');

  const first = e.snapshot().legal[0];
  const res = e.move(1, { x: first.x, y: first.y });
  ok(res.ok, '黑棋合法落子成功');
  s = e.snapshot();
  eq(s.board[first.y][first.x], 1, '落子进入棋盘');
  ok(s.counts[1] >= 4, '翻转后黑棋至少 4 子');
  eq(s.counts[2], 1, '翻转后白棋剩 1 子');
  eq(s.current, 2, '轮到白棋');
  eq(s.moveCount, 1, '手数 +1');
  ok(Array.isArray(s.legal) && s.legal.length > 0, '白棋有合法落点');

  // 白棋继续
  const wMove = e.snapshot().legal[0];
  ok(e.move(2, { x: wMove.x, y: wMove.y }).ok, '白棋合法落子成功');
  eq(e.snapshot().counts[1] + e.snapshot().counts[2], e.snapshot().moveCount + 4, '棋子总数 = 初始 4 + 手数');

  // 跳过（对方无子可下）
  {
    const p = new GridGame({ cols: 4, rows: 4, variant: 'reversi', firstPlayer: 1 });
    const realLegal = p.legalMoves.bind(p);
    eq(p.snapshot().legal.length, 4, '4×4 黑白棋初始同样 4 个合法点');
    const m = p.snapshot().legal[0];
    p.legalMoves = function (player) {
      return player === 2 ? [] : realLegal(player);
    };
    const r = p.move(1, { x: m.x, y: m.y });
    ok(r.ok && r.passed === 2, '对手无子可下时自动跳过并返回 passed');
    eq(p.snapshot().current, 1, '跳过对手后仍轮到落子方');
    eq(p.snapshot().passed, 1, 'passed 计数为 1');
    ok(p.snapshot().legal.length > 0, '落子方仍有合法落点（legal 刷新）');
  }

  // 终局数子
  {
    const p = new GridGame({ cols: 4, rows: 4, variant: 'reversi', firstPlayer: 1 });
    const m = p.snapshot().legal[0];
    p.legalMoves = () => [];
    const r = p.move(1, { x: m.x, y: m.y });
    ok(r.ok, '双方无子可下时结束');
    eq(p.snapshot().winner, 1, '黑白棋终局按棋子数判胜');
    inc(p.snapshot().winnerReason, '终局数子', '终局原因含终局数子');
    eq(p.snapshot().current, 0, '终局 current=0');
    eq(p.snapshot().legal.length, 0, '终局 legal 为空');
    ok(!p.move(1, { x: 0, y: 0 }).ok, '终局后禁止落子');
  }

  // 真实对弈到终局（贪心合法走子）
  {
    const e6 = def.createEngine({ size: 6, firstPlayer: 1, turnSeconds: 0 });
    let guard = 0;
    while (!e6.snapshot().winner && guard < 200) {
      guard++;
      const st = e6.snapshot();
      ok(st.legal.length > 0, '未终局时当前方必有合法落点');
      const pick = st.legal[(guard * 7) % st.legal.length];
      const r = e6.move(st.current, { x: pick.x, y: pick.y });
      ok(r.ok, '贪心走子始终合法');
      ok(e6.snapshot().counts[1] + e6.snapshot().counts[2] === e6.snapshot().moveCount + 4, '子数守恒');
    }
    ok(guard < 200, '黑白棋对局可以在有限步内结束');
    ok([1, 2, 3].includes(e6.snapshot().winner), '6×6 终局 winner ∈ {1,2,3}');
    inc(e6.snapshot().winnerReason, '终局数子', '真实对局结束原因');
    ok(e6.snapshot().counts[1] + e6.snapshot().counts[2] === 36, '6×6 棋盘终局填满 36 格');
  }
}

/* ========================================================================== */
/* 4. 双人贪吃蛇实时引擎                                                       */
/* ========================================================================== */

function testSnake() {
  const def = games.getDef('snake');
  const e = new SnakeGame({ size: 13, speedMs: 150, wrap: 0, rngSeed: 12345 });
  let s = e.snapshot();
  eq(s.kind, 'snake', '贪吃蛇 kind');
  eq(s.cols, 13, '贪吃蛇 cols');
  eq(s.rows, 13, '贪吃蛇 rows');
  eq(s.size, 13, '贪吃蛇 size');
  eq(s.wrap, 0, '默认不穿墙');
  eq(s.speedMs, 150, '速度记录');
  eq(s.tickMs, 150, 'tickMs 记录');
  eq(s.snakes.length, 2, '两条蛇');
  eq(s.snakes[0].color, 'cyan', '青蛇颜色');
  eq(s.snakes[1].color, 'orange', '橙蛇颜色');
  eq(s.snakes[0].dir.x, 1, '青蛇初始向右');
  eq(s.snakes[1].dir.x, -1, '橙蛇初始向左');
  // 1.8.1：两方开局位置错开（不再同处中线相对）
  eq(s.snakes[0].body[0].y, 4, '青蛇开局在上三分之一行（13 行 → y=4）');
  eq(s.snakes[1].body[0].y, 8, '橙蛇开局在下三分之一行（13 行 → y=8）');
  ok(s.snakes[0].body[0].y !== s.snakes[1].body[0].y, '两方开局不在同一行');
  ok(s.snakes[0].body.every((c) => c.y === s.snakes[0].body[0].y) && s.snakes[1].body.every((c) => c.y === s.snakes[1].body[0].y), '每条蛇初始蛇身水平');
  ok(s.snakes[0].alive && s.snakes[1].alive, '初始双方存活');
  eq(s.snakes[0].score, 0, '初始得分 0');
  ok(s.food && Number.isInteger(s.food.x), '初始有食物');
  for (const sn of s.snakes) {
    for (const c of sn.body) ok(!(c.x === s.food.x && c.y === s.food.y), '食物不生成在蛇身上');
    eq(new Set(sn.body.map((c) => c.x + ',' + c.y)).size, sn.body.length, '蛇身不重叠');
  }
  eq(s.current, 0, '实时游戏无回合');
  eq(s.winner, 0, '初始未分胜负');
  // 1.8.1：降低移速 —— 默认 200ms，并提供更慢的 320ms / 400ms 档位
  eq(def.defaults.speedMs, 200, '贪吃蛇默认速度常量降为 200ms');
  const defSnake = new SnakeGame({});
  eq(defSnake.speedMs, 200, '未指定速度时引擎默认 200ms');
  eq(defSnake.tickMs, 200, '未指定速度时 tickMs 默认 200ms');
  eq(defSnake.snapshot().speedMs, 200, '快照默认速度 200ms');
  const speedOpt = def.fields.find((f) => f.key === 'speedMs');
  ok(speedOpt.options.some((o) => o.id === 320), '速度档位新增 320ms 悠闲');
  ok(speedOpt.options.some((o) => o.id === 400), '速度档位新增 400ms 漫步');
  eq(def.sanitize({ speedMs: 400 }, {}).speedMs, 400, 'sanitize 接受 400ms');
  eq(def.sanitize({ speedMs: 320 }, {}).speedMs, 320, 'sanitize 接受 320ms');
  eq(def.tickMs({ speedMs: 0 }), 200, 'tickMs 缺省回退 200ms');
  const wide = new SnakeGame({ size: 19, rngSeed: 42 });
  const ws = wide.snapshot();
  eq(ws.snakes[0].body[0].y, 6, '19 路棋盘青蛇开局 y=6');
  eq(ws.snakes[1].body[0].y, 12, '19 路棋盘橙蛇开局 y=12');
  ok(ws.snakes[0].body[0].y < ws.snakes[1].body[0].y, '19 路棋盘双方开局上下错开');
  // 双方都不操作时先相向而行也不会很快迎头相撞（错行）
  const drift = new SnakeGame({ size: 19, rngSeed: 99 });
  let crashed = 0;
  for (let i = 0; i < 4; i++) { drift.tick(); if (drift.snapshot().winner) crashed++; }
  eq(crashed, 0, '错开开局后自然直行 4 步不会立刻迎头相撞');

  // 非法转向
  eq(e.move(3, { dir: 'up' }).ok, false, '非法玩家编号被拒');
  eq(e.move(1, { dir: 'diagonal' }).ok, false, '非法方向被拒');
  inc(e.move(1, { dir: 'diagonal' }).error, '无效的方向', '非法方向错误信息');
  eq(e.move(1, 'nonsense').ok, false, '非法方向字符串被拒');
  const rev = e.move(1, { dir: 'left' });
  eq(rev.ok, false, '不能直接掉头');
  inc(rev.error, '掉头', '掉头错误信息');
  ok(e.move(1, { dir: 'up' }).ok, '垂直转向允许');
  ok(e.move(1, { x: 1, y: 0 }).ok, '方向可用向量表示');
  ok(e.move(2, 'up').ok, '方向可用字符串表示');

  // tick 推进
  const before0 = s.snakes[0].body[0];
  const r0 = e.tick();
  ok(r0.ok, 'tick 正常推进');
  s = e.snapshot();
  eq(s.moveCount, 1, 'tick 后手数 +1');
  eq(s.snakes[0].body[0].x, before0.x + 1, '青蛇最终转向向右 x+1');
  eq(s.snakes[0].body[0].y, before0.y, '青蛇向右 y 不变');
  eq(s.snakes[0].body.length, 4, '未进食长度不变（初始长 4）');
  eq(s.snakes[1].body[0].x, 9, '橙蛇最终转向向上 x 不变');
  eq(s.snakes[1].body[0].y, 7, '橙蛇向上 y-1');
  eq(s.snakes[1].body[2].x, 10, '橙蛇身体在头部右侧（朝左）');

  // 进食与生长
  {
    const eat = new SnakeGame({ size: 13, speedMs: 150, wrap: 0, rngSeed: 7 });
    const st = eat.snapshot();
    const head = st.snakes[0].body[0];
    eat.food = { x: head.x + 1, y: head.y };
    const res = eat.tick();
    ok(res.ok, '进食 tick 成功');
    const after = eat.snapshot();
    eq(after.snakes[0].score, 1, '吃果实得分 +1');
    eq(after.eatSeq, 1, 'eatSeq 递增');
    eq(after.snakes[0].body.length, 5, '吃果实后蛇身 +1');
    ok(after.lastEat && after.lastEat.player === 1 && after.lastEat.x === head.x + 1, 'lastEat 记录正确');
    eq(after.snakes[1].score, 0, '另一方未得分');
    ok(after.food && !(after.food.x === head.x + 1 && after.food.y === head.y), '新食物不生成在刚吃掉的格子');
  }

  // 撞墙出局
  {
    const w = new SnakeGame({ size: 9, speedMs: 150, wrap: 0, rngSeed: 3 });
    w.snakes[0].body = [{ x: 0, y: 2 }, { x: 1, y: 2 }, { x: 2, y: 2 }];
    w.snakes[0].dir = { x: -1, y: 0 };
    w.snakes[0].nextDir = { x: -1, y: 0 };
    w.snakes[1].body = [{ x: 6, y: 6 }, { x: 7, y: 6 }, { x: 8, y: 6 }];
    w.snakes[1].dir = { x: -1, y: 0 };
    w.snakes[1].nextDir = { x: -1, y: 0 };
    w.food = { x: 4, y: 4 };
    const res = w.tick();
    ok(res.ok, '撞墙 tick 正常返回');
    const st = w.snapshot();
    eq(st.snakes[0].alive, false, '撞墙蛇出局');
    eq(st.snakes[1].alive, true, '对手存活');
    eq(st.winner, 2, '青蛇撞墙则橙蛇获胜');
    eq(st.winType, 'wall', 'winType=wall');
    inc(st.winnerReason, '橙蛇获胜', '胜利原因含胜者');
    inc(st.winnerReason, '撞墙出局', '胜利原因含撞墙');
    eq(w.tick().ok, false, '结束后 tick 被拒');
    eq(w.move(1, { dir: 'up' }).ok, false, '出局蛇不能再转向');
  }

  // 撞到自己
  {
    const w = new SnakeGame({ size: 9, speedMs: 150, wrap: 0, rngSeed: 5 });
    w.snakes[0].body = [{ x: 2, y: 2 }, { x: 2, y: 3 }, { x: 3, y: 3 }, { x: 3, y: 2 }, { x: 3, y: 1 }, { x: 2, y: 1 }];
    w.snakes[0].dir = { x: 0, y: 1 };
    w.snakes[0].nextDir = { x: 0, y: 1 };
    w.snakes[1].body = [{ x: 7, y: 7 }, { x: 8, y: 7 }];
    w.snakes[1].dir = { x: 1, y: 0 };
    w.snakes[1].nextDir = { x: 1, y: 0 };
    w.food = { x: 5, y: 5 };
    w.tick();
    const st = w.snapshot();
    eq(st.snakes[0].alive, false, '撞到自己出局');
    eq(st.winner, 2, '撞到自己判负');
    inc(st.winnerReason, '撞到自己', '原因含撞到自己');
  }

  // 迎头相撞平局
  {
    const w = new SnakeGame({ size: 9, speedMs: 150, wrap: 0, rngSeed: 9 });
    w.snakes[0].body = [{ x: 3, y: 4 }, { x: 2, y: 4 }, { x: 1, y: 4 }];
    w.snakes[0].dir = { x: 1, y: 0 };
    w.snakes[0].nextDir = { x: 1, y: 0 };
    w.snakes[1].body = [{ x: 5, y: 4 }, { x: 6, y: 4 }, { x: 7, y: 4 }];
    w.snakes[1].dir = { x: -1, y: 0 };
    w.snakes[1].nextDir = { x: -1, y: 0 };
    w.food = { x: 0, y: 8 };
    w.tick();
    const st = w.snapshot();
    eq(st.snakes[0].alive, false, '迎头相撞双方出局（青蛇）');
    eq(st.snakes[1].alive, false, '迎头相撞双方出局（橙蛇）');
    eq(st.winner, 3, '迎头相撞平局');
    eq(st.winType, 'headon', 'winType=headon');
    inc(st.winnerReason, '同时出局', '平局原因');
  }

  // 穿墙模式
  {
    const w = new SnakeGame({ size: 9, speedMs: 150, wrap: 1, rngSeed: 11 });
    eq(w.snapshot().wrap, 1, '穿墙模式快照 wrap=1');
    w.snakes[0].body = [{ x: 8, y: 2 }, { x: 7, y: 2 }, { x: 6, y: 2 }];
    w.snakes[0].dir = { x: 1, y: 0 };
    w.snakes[0].nextDir = { x: 1, y: 0 };
    w.snakes[1].body = [{ x: 6, y: 7 }, { x: 7, y: 7 }, { x: 8, y: 7 }];
    w.snakes[1].dir = { x: 1, y: 0 };
    w.snakes[1].nextDir = { x: 1, y: 0 };
    w.food = { x: 0, y: 8 };
    w.tick();
    const st = w.snapshot();
    eq(st.snakes[0].alive, true, '穿墙模式下从右侧穿越仍存活');
    eq(st.snakes[0].body[0].x, 0, '穿墙后蛇头到最左侧');
  }
  // 非穿墙同样位置应死亡
  {
    const w = new SnakeGame({ size: 9, speedMs: 150, wrap: 0, rngSeed: 11 });
    w.snakes[0].body = [{ x: 8, y: 2 }, { x: 7, y: 2 }, { x: 6, y: 2 }];
    w.snakes[0].dir = { x: 1, y: 0 };
    w.snakes[0].nextDir = { x: 1, y: 0 };
    w.snakes[1].body = [{ x: 6, y: 7 }, { x: 7, y: 7 }, { x: 8, y: 7 }];
    w.snakes[1].dir = { x: 0, y: 1 };
    w.snakes[1].nextDir = { x: 0, y: 1 };
    w.food = { x: 0, y: 8 };
    w.tick();
    eq(w.snapshot().snakes[0].alive, false, '非穿墙模式越界死亡');
    eq(w.snapshot().winner, 2, '越界死亡对手获胜');
  }

  // 快照深拷贝
  {
    const st = e.snapshot();
    const ox = st.snakes[0].body[0].x;
    st.snakes[0].body[0].x = 999;
    eq(e.snapshot().snakes[0].body[0].x, ox, '贪吃蛇快照深拷贝');
    const sf = e.snapshot().food;
    if (sf) {
      const ofx = sf.x;
      sf.x = 999;
      eq(e.snapshot().food.x, ofx, '食物快照深拷贝');
    }
  }
  // 撞上对手身体
  {
    const w = new SnakeGame({ size: 9, speedMs: 150, wrap: 0, rngSeed: 13 });
    w.snakes[0].body = [{ x: 3, y: 4 }, { x: 2, y: 4 }, { x: 1, y: 4 }];
    w.snakes[0].dir = { x: 1, y: 0 };
    w.snakes[0].nextDir = { x: 1, y: 0 };
    w.snakes[1].body = [{ x: 4, y: 6 }, { x: 4, y: 5 }, { x: 4, y: 4 }, { x: 4, y: 3 }];
    w.snakes[1].dir = { x: 0, y: 1 };
    w.snakes[1].nextDir = { x: 0, y: 1 };
    w.food = { x: 0, y: 8 };
    w.tick();
    const st = w.snapshot();
    eq(st.snakes[0].alive, false, '撞上对手身体出局');
    eq(st.winType, 'body', 'winType=body');
    inc(st.winnerReason, '撞上对手', '原因含撞上对手');
  }
}

/* ========================================================================== */
/* 5. 创作区生成器                                                             */
/* ========================================================================== */

function testGenerator() {
  eq(generator.KINDS.join(','), 'art,music,sfx,fx', '生成器支持四类资源');
  throwsLike(() => generator.generate('nope', 's'), /未知的生成类型/, '未知生成类型抛错');

  // 数量
  eq(generator.generate('art', 'seed-a').length, 4, '美术默认生成 4 个候选');
  eq(generator.generate('music', 'seed-m').length, 3, '配乐默认生成 3 个候选');
  eq(generator.generate('sfx', 'seed-s').length, 4, '音效默认生成 4 个候选');
  eq(generator.generate('fx', 'seed-f').length, 4, '特效默认生成 4 个候选');
  eq(generator.generate('art', 'seed-a', 2).length, 2, '可指定候选数量');
  eq(generator.generate('art', 'seed-a', 99).length, 8, '候选数量上限保护为 8');

  // 确定性 & 不同 seed 不同结果
  ['art', 'music', 'sfx', 'fx'].forEach((kind) => {
    const a = generator.generate(kind, 'det-' + kind);
    const b = generator.generate(kind, 'det-' + kind);
    eq(JSON.stringify(a), JSON.stringify(b), kind + ' 同 seed 生成结果完全一致');
    const c = generator.generate(kind, 'other-' + kind);
    ok(JSON.stringify(a) !== JSON.stringify(c), kind + ' 不同 seed 结果不同');
    const ids = new Set();
    a.forEach((x) => {
      ok(typeof x.id === 'string' && x.id.length > 3, kind + ' 候选有 id');
      ok(x.id.indexOf(kind + '-') === 0, kind + ' 候选 id 带类型前缀');
      ok(!ids.has(x.id), kind + ' 候选 id 互不重复');
      ids.add(x.id);
      eq(x.kind, kind, kind + ' 候选 kind 正确');
      eq(x.seed, 'det-' + kind, kind + ' 候选记录 seed');
      ok(typeof x.name === 'string' && x.name.length > 1, kind + ' 候选有名称');
    });
  });

  // 美术
  generator.generate('art', 'art-seed').forEach((c) => {
    ok(c.svg.indexOf('data:image/svg+xml,') === 0, '美术候选 svg 为 data URI');
    const svg = decodeURIComponent(c.svg.slice('data:image/svg+xml,'.length));
    inc(svg, '<svg', 'SVG 含 <svg 根节点');
    inc(svg, 'viewBox="0 0 1600 900"', 'SVG 为 1600×900 视口');
    inc(svg, '</svg>', 'SVG 闭合');
    eq(c.palette.length, 5, '美术调色板 5 色');
    c.palette.forEach((col) => ok(/^#[0-9a-fA-F]{6}$/.test(col), '调色板为十六进制颜色 ' + col));
    eq(c.width, 1600, '美术宽度 1600');
    eq(c.height, 900, '美术高度 900');
  });

  // 配乐
  generator.generate('music', 'music-seed').forEach((c) => {
    ok(c.bpm >= 60 && c.bpm <= 140, '配乐 BPM 合理：' + c.bpm);
    eq(c.steps, 32, '配乐 32 步循环');
    ok(Array.isArray(c.notes) && c.notes.length >= 4, '配乐有旋律音符');
    c.notes.forEach((n) => {
      ok(Number.isInteger(n.step) && n.step >= 0 && n.step < c.steps, '音符 step 合法');
      ok(Number.isInteger(n.len) && n.len >= 1 && n.step + n.len <= c.steps, '音符不超出循环长度');
      ok(n.freq > 40 && n.freq < 4000, '音符频率合理：' + n.freq);
      ok(n.vel > 0 && n.vel <= 1, '音符力度合法');
    });
    ok(Array.isArray(c.bass) && c.bass.length === 8, '配乐有 8 个低音铺底');
    ok(['sine', 'triangle', 'sawtooth', 'square'].includes(c.waveform), '配乐波形合法');
    ok(typeof c.mood === 'string' && c.mood.length > 3, '配乐有风格描述');
  });

  // 音效
  generator.generate('sfx', 'sfx-seed').forEach((c) => {
    ['move', 'eat', 'win', 'lose'].forEach((k) => ok(c[k] && typeof c[k] === 'object', '音效含 ' + k));
    ok(c.move.f0 > 30 && c.move.f1 > 30 && c.move.dur > 0, '落子音参数有效');
    ok(c.eat.f0 > 30 && c.eat.dur > 0, '进食音参数有效');
    eq(c.win.notes.length, 4, '取胜音为 4 连音');
    c.win.notes.forEach((f) => ok(typeof f === 'number' && f > 30, '取胜音频点有效'));
    ok(c.win.gap > 0 && c.win.dur > 0 && c.win.gain > 0, '取胜音节奏参数有效');
    ok(c.lose.notes.length >= 2, '失败音有音符');
    ok(['sine', 'triangle', 'square', 'sawtooth'].includes(c.move.type), '音效波形合法');
  });

  // 特效
  generator.generate('fx', 'fx-seed').forEach((c) => {
    const s = c.scheme;
    ok(s && typeof s === 'object', '特效方案存在');
    ok(Array.isArray(s.colors) && s.colors.length === 4, '特效 4 色调色板');
    ['move', 'eat', 'win'].forEach((k) => {
      ok(s[k].count > 0, k + ' 粒子数 > 0');
      ok(s[k].size > 0, k + ' 粒子尺寸 > 0');
      ok(s[k].speed > 0, k + ' 粒子速度 > 0');
      ok(s[k].life > 0, k + ' 粒子寿命 > 0');
      ok(typeof s[k].shape === 'string', k + ' 粒子形状存在');
    });
    ok(s.win.count > s.move.count, '取胜粒子数大于普通落子');
    ok(s.shake.ms > 0 && s.shake.intensity > 0, '震动参数有效');
    ok(s.flash.alpha > 0 && s.flash.ms > 0, '闪光参数有效');
    ok(typeof s.ring.enabled === 'boolean' && s.ring.width > 0, '光环参数有效');
    ok(Array.isArray(c.tags) && c.tags.length === 3, '特效有 3 个标签');
  });

  // 默认候选
  ['art', 'music', 'sfx', 'fx'].forEach((kind) => {
    const d1 = generator.defaultCandidate(kind);
    const d2 = generator.defaultCandidate(kind);
    eq(JSON.stringify(d1), JSON.stringify(d2), kind + ' 默认候选确定');
    eq(d1.id, kind + '-default', kind + ' 默认候选 id 固定');
    inc(d1.name, '默认 · ', kind + ' 默认候选名称带默认前缀');
  });
  eq(generator.defaultCandidate('art').kind, 'art', '默认美术 kind');
  // hashStr 稳定
  eq(generator.hashStr('abc'), generator.hashStr('abc'), 'hashStr 稳定');
  ok(generator.hashStr('abc') !== generator.hashStr('abd'), 'hashStr 区分不同输入');
  const rng = generator.makeRng('x');
  near(rng(), 0.5, 0.5, 'makeRng 输出在 [0,1)');
  near(rng(), 0.5, 0.5, 'makeRng 输出在 [0,1)');
}

/* ========================================================================== */
/* 6. 服务端：REST / 创作区 / 联机 E2E                                          */
/* ========================================================================== */

const BASE_URL_PLACEHOLDER = '';

function makeHttp(base) {
  async function getJson(p, headers) {
    const res = await fetch(base + p, { headers: headers || {} });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body, headers: res.headers };
  }
  async function postJson(p, payload, headers) {
    const res = await fetch(base + p, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
      body: JSON.stringify(payload || {}),
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  }
  return { getJson, postJson };
}

function connectClient(base) {
  return new Promise((resolve, reject) => {
    const s = ioClient(base, { transports: ['websocket'], forceNew: true, reconnection: false });
    s.latestRoom = null;
    s.events = { gameOver: [], timeout: [], announce: [], closed: [], studio: [], lobby: [] };
    s.on('room', (r) => {
      s.latestRoom = r;
    });
    s.on('lobby-stats', (d) => s.events.lobby.push(d));
    s.on('game-over', (d) => s.events.gameOver.push(d));
    s.on('turn-timeout', (d) => s.events.timeout.push(d));
    s.on('announce', (d) => s.events.announce.push(d));
    s.on('room-closed', (d) => s.events.closed.push(d));
    s.on('studio-update', (d) => s.events.studio.push(d));
    const timer = setTimeout(() => reject(new Error('socket 连接超时')), 4000);
    s.on('connect', () => {
      clearTimeout(timer);
      resolve(s);
    });
    s.on('connect_error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

function emit(socket, ev, payload) {
  return new Promise((resolve) => {
    socket.timeout(5000).emit(ev, payload || {}, (err, res) => {
      if (err) resolve({ ok: false, error: 'ack timeout' });
      else resolve(res || { ok: false, error: 'empty ack' });
    });
  });
}

async function testServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-test-'));
  const studioFile = path.join(tmpDir, 'studio.json');
  // 隔离的自更新目录：非 git 仓库但带 package.json，保证版本号与“无远端”行为都可测，且不会碰真实仓库
  const repoDir = path.join(tmpDir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'package.json'), path.join(repoDir, 'package.json'));
  const info = await startServer({
    port: 0,
    host: '127.0.0.1',
    studioFile,
    persist: true,
    autoUpdate: false,
    dir: repoDir,
    reconnectMs: 700,
  });
  const base = info.url;
  const http = makeHttp(base);
  const sockets = [];
  const newClient = async () => {
    const s = await connectClient(base);
    sockets.push(s);
    return s;
  };

  try {
    /* ----------------------------- 基础接口 ----------------------------- */
    eq(typeof base, 'string', '测试服务已启动');
    eq(info.port > 0, true, '随机端口有效');

    const health = await http.getJson('/health');
    eq(health.status, 200, '/health 返回 200');
    eq(health.body.ok, true, '/health ok=true');
    inc(health.body.version, '1.8.1', '/health 版本为 1.8.1');
    eq(health.body.autoUpdate, false, '测试实例关闭自动更新');

    const ver = await http.getJson('/api/version');
    eq(ver.body.ok, true, '/api/version ok');
    eq(ver.body.version, health.body.version, '版本接口一致');
    ok(typeof ver.body.commit === 'string', '/api/version 含 commit 字段');
    ok(typeof ver.body.serverNow === 'number', '/api/version 含 serverNow 用于倒计时校准');

    const cat = await http.getJson('/api/catalog');
    eq(cat.body.ok, true, '/api/catalog ok');
    eq(cat.body.defaultGame, 'gomoku', '目录默认游戏五子棋');
    eq(cat.body.games.length, 5, '目录返回 5 种游戏');
    eq(cat.body.games[0].fields.length > 0, true, '目录带字段 schema');

    // 大厅公开统计：初始为空但结构完整（5 种玩法键齐全）
    const lobby0 = await http.getJson('/api/lobby');
    eq(lobby0.status, 200, 'GET /api/lobby 对访客公开');
    eq(lobby0.body.ok, true, '/api/lobby ok=true');
    eq(lobby0.body.online, 0, '初始在线人数为 0');
    eq(Object.keys(lobby0.body.games).length, 5, '大厅统计覆盖 5 种游戏');
    eq(lobby0.body.games.gomoku.online, 0, '初始五子棋在线 0 人');
    eq(lobby0.body.games.snake.family, 'realtime', '大厅统计带玩法族别');
    eq(Array.isArray(lobby0.body.joinable), true, '大厅统计带可加入房间数组');
    eq(lobby0.body.joinable.length, 0, '初始无可加入房间');

    const html = await fetch(base + '/');
    const htmlText = await html.text();
    eq(html.status, 200, '首页可访问');
    inc(htmlText, '01', '首页含 01 区块编号');
    inc(htmlText, '匹配链接区', '首页含匹配链接区');
    inc(htmlText, '游戏创作区', '首页含游戏创作区');
    inc(htmlText, 'opsChain', '首页含运行链路节点容器');
    inc(htmlText, 'adminGate', '首页含管理入口门禁（?admin=1 解锁）');
    inc(htmlText, 'adminExitBtn', '首页含退出管理按钮');
    inc(htmlText, 'lobbyRooms', '首页含在线房间（可加入）列表容器');
    inc(htmlText, 'lobbyOnlineHint', '首页含大厅在线人数提示');
    inc(htmlText, 'data-admin="1"', '首页创作区导航默认标记为仅管理员可见');
    inc(htmlText, '/socket.io/socket.io.js', '首页引入 socket.io 客户端');
    inc(htmlText, '/studio.js', '首页加载创作区脚本');
    inc(htmlText, '/client.js', '首页加载主脚本');
    ok(htmlText.indexOf('login') < 0 && htmlText.indexOf('登录') < 0, '首页没有独立登录页要求');
    inc(String(html.headers.get('cache-control')), 'no-cache', '首页静态资源 no-cache');
    inc(html.headers.get('cache-control'), 'no-store', '首页静态资源 no-store');

    const cssRes = await fetch(base + '/style.css');
    eq(cssRes.status, 200, '样式文件可访问');
    const cssText = await cssRes.text();
    inc(cssText, '--accent', '样式定义强调色变量');
    inc(cssText, '@media (max-width: 760px)', '样式包含移动端适配');
    inc(cssText, 'body:not(.admin-mode) #sec-studio', '样式默认对访客隐藏游戏创作区');
    inc(cssText, 'body:not(.admin-mode) #opsPanel', '样式默认对访客隐藏运行链路监控');
    inc(cssText, '.game-card-online', '样式包含游戏卡片在线人数行');
    inc(cssText, '.lobby-room', '样式包含可加入房间列表');

    const jsRes = await fetch(base + '/client.js');
    eq(jsRes.status, 200, 'client.js 可访问');
    eq((await fetch(base + '/studio.js')).status, 200, 'studio.js 可访问');
    eq((await fetch(base + '/socket.io/socket.io.js')).status, 200, 'socket.io 客户端脚本可访问');
    inc(htmlText, '/snake-art.js', '首页加载五行元素美术引擎');
    const artRes = await fetch(base + '/snake-art.js');
    eq(artRes.status, 200, 'snake-art.js 可访问');
    const artText = await artRes.text();
    inc(artText, 'paintMetal', '美术引擎含金元素造型绘制');
    inc(artText, 'paintWood', '美术引擎含木元素造型绘制');
    inc(artText, 'paintWater', '美术引擎含水元素造型绘制');
    inc(artText, 'paintFire', '美术引擎含火元素造型绘制');
    inc(artText, 'paintEarth', '美术引擎含土元素造型绘制');
    inc(artText, 'headMetal', '美术引擎含金元素刃首绘制');
    inc(artText, 'drawTile', '美术引擎提供待检验预览缩略图入口');
    const reqJsText = await (await fetch(base + '/requests.js')).text();
    inc(reqJsText, 'SnakeArt.drawTile', '待检验预览复用元素造型引擎');
    const artPath = globalThis.SnakeArt._buildPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]);
    ok(artPath.length > 6 && artPath[0].t === 0 && Math.abs(artPath[artPath.length - 1].t - 1) < 1e-9, '五行美术引擎路径插值：首尾参数 0→1');
    ok(artPath.some((p) => p.x > 0 && p.x < 10 && p.y > 0 && p.y < 10), '路径在拐角处平滑过渡（非直角硬折）');
    const artSample = globalThis.SnakeArt._sampleAt(artPath, artPath[artPath.length - 1].len / 2);
    ok(artSample && typeof artSample.tx === 'number' && Math.abs(Math.hypot(artSample.tx, artSample.ty) - 1) < 1e-6, '路径采样切向量为单位向量');

    const unknown = await http.getJson('/api/not-exist');
    eq(unknown.status, 404, '未知 API 返回 404');
    eq(unknown.body.ok, false, '未知 API 返回 ok:false');

    /* ----------------------------- 创作区初始状态 ----------------------------- */
    const st0 = (await http.getJson('/api/studio')).body;
    eq(st0.ok, true, 'GET /api/studio ok');
    eq(st0.state.art.current.id, 'art-default', '美术默认候选为默认壁纸');
    eq(st0.state.music.bgm.id, 'music-default', '配乐默认候选');
    eq(st0.state.music.sfx.id, 'sfx-default', '音效默认候选');
    eq(st0.state.fx.scheme.id, 'fx-default', '特效默认候选');
    eq(Object.keys(st0.state.logic).length, 5, '底层逻辑按 5 种游戏分桶');
    eq(st0.state.logic.gomoku.size, 15, '五子棋默认 15 路');
    eq(st0.state.logic.connect4.cols, 7, '四子棋默认 7 列');
    eq(st0.state.logic.snake.speedMs, 200, '贪吃蛇默认移速降为 200ms');
    eq(Object.keys(st0.state.summaries).length, 5, 'state.summaries 覆盖全部游戏');
    inc(st0.state.summaries.gomoku, '5 连', '五子棋默认摘要');
    ok(st0.state.revision >= 1, 'revision 初始 >=1');

    /* ----------------------------- 生成与采用 ----------------------------- */
    const listener = await newClient();
    const genArt = await http.postJson('/api/studio/generate', { kind: 'art' });
    eq(genArt.status, 200, '生成美术候选返回 200');
    eq(genArt.body.candidates.length, 4, '生成 4 张美术候选');
    const genArtAgain = await http.postJson('/api/studio/generate', { kind: 'art', seed: 'fixed-seed' });
    const genArtAgain2 = await http.postJson('/api/studio/generate', { kind: 'art', seed: 'fixed-seed' });
    eq(genArtAgain.body.candidates[0].svg, genArtAgain2.body.candidates[0].svg, '同 seed 重复生成壁纸内容一致');
    eq(genArtAgain.body.candidates[0].name, genArtAgain2.body.candidates[0].name, '同 seed 重复生成名称一致');
    ok(genArtAgain.body.candidates[0].id !== genArtAgain2.body.candidates[0].id, '重复生成候选 id 自动去重避免覆盖草稿池');
    eq((await http.getJson('/api/studio')).body.state.art.current.id, 'art-default', '生成候选不改变正式配置');

    const badGen = await http.postJson('/api/studio/generate', { kind: 'nope' });
    eq(badGen.status, 400, '未知 kind 返回 400');
    eq(badGen.body.ok, false, '未知 kind ok:false');
    const noKind = await http.postJson('/api/studio/generate', {});
    eq(noKind.status, 400, '缺少 kind 返回 400');

    const artApply = await http.postJson('/api/studio/apply', { category: 'art', id: genArt.body.candidates[0].id });
    eq(artApply.status, 200, '采用美术候选成功');
    eq(artApply.body.state.art.current.id, genArt.body.candidates[0].id, '采用后正式配置切换');
    ok(artApply.body.state.revision > st0.state.revision, '采用后 revision 递增');
    await waitFor(() => listener.events.studio.length >= 1, 2000, 'studio-update 广播到达');
    eq(listener.events.studio[listener.events.studio.length - 1].art.current.id, artApply.body.state.art.current.id, 'studio-update 广播携带新配置');

    const badApply = await http.postJson('/api/studio/apply', { category: 'art', id: 'art-missing-id' });
    eq(badApply.status, 400, '采用不存在的候选返回 400');
    inc(badApply.body.error, '候选不存在', '不存在候选错误信息');
    const wrongApply = await http.postJson('/api/studio/apply', { category: 'music', id: genArt.body.candidates[1].id });
    eq(wrongApply.status, 400, '分类不匹配返回 400');
    inc(wrongApply.body.error, '类型不匹配', '分类不匹配错误信息');
    const missApply = await http.postJson('/api/studio/apply', { category: 'art' });
    eq(missApply.status, 400, '缺少 id 返回 400');

    const genBgm = await http.postJson('/api/studio/generate', { kind: 'music' });
    eq(genBgm.body.candidates.length, 3, '生成 3 首配乐候选');
    const bgmApply = await http.postJson('/api/studio/apply', { category: 'music', id: genBgm.body.candidates[0].id });
    eq(bgmApply.body.state.music.bgm.id, genBgm.body.candidates[0].id, '采用配乐生效');

    const genSfx = await http.postJson('/api/studio/generate', { kind: 'sfx' });
    eq(genSfx.body.candidates.length, 4, '生成 4 套音效候选');
    const sfxApply = await http.postJson('/api/studio/apply', { category: 'sfx', id: genSfx.body.candidates[0].id });
    eq(sfxApply.body.state.music.sfx.id, genSfx.body.candidates[0].id, '采用音效生效');

    const genFx = await http.postJson('/api/studio/generate', { kind: 'fx', prompt: '星火' });
    eq(genFx.body.candidates.length, 4, '生成 4 套特效候选');
    const fxApply = await http.postJson('/api/studio/apply', { category: 'fx', id: genFx.body.candidates[0].id });
    eq(fxApply.body.state.fx.scheme.id, genFx.body.candidates[0].id, '采用特效生效');

    // 持久化文件
    ok(fs.existsSync(studioFile), '正式配置写入 data/studio.json（STUDIO_FILE）');
    const saved1 = JSON.parse(fs.readFileSync(studioFile, 'utf8'));
    eq(saved1.art.current.id, genArt.body.candidates[0].id, '持久化文件记录已采用美术');
    eq(saved1.music.bgm.id, genBgm.body.candidates[0].id, '持久化文件记录已采用配乐');
    eq(saved1.music.sfx.id, genSfx.body.candidates[0].id, '持久化文件记录已采用音效');
    eq(saved1.fx.scheme.id, genFx.body.candidates[0].id, '持久化文件记录已采用特效');
    ok(!('summaries' in saved1), '持久化文件不冗余存储 summaries');

    // 草稿池上限 160（FIFO）
    for (let i = 0; i < 50; i++) {
      await http.postJson('/api/studio/generate', { kind: 'fx', count: 4, seed: 'pool-' + i });
    }
    const poolApply = await http.postJson('/api/studio/apply', { category: 'art', id: genArt.body.candidates[0].id + '-not' });
    eq(poolApply.status, 400, '无效 id 无法采用');
    // 新生成的仍可被采用
    const freshArt = await http.postJson('/api/studio/generate', { kind: 'art', count: 1 });
    const freshApply = await http.postJson('/api/studio/apply', { category: 'art', id: freshArt.body.candidates[0].id });
    eq(freshApply.status, 200, '池满淘汰后新候选仍可正常采用');
    const keepArtId = freshArt.body.candidates[0].id;

    /* ----------------------------- 重置 ----------------------------- */
    const resetMusic = await http.postJson('/api/studio/reset', { category: 'music' });
    eq(resetMusic.body.state.music.bgm.id, 'music-default', '重置配乐恢复默认');
    const resetSfx = await http.postJson('/api/studio/reset', { category: 'sfx' });
    eq(resetSfx.body.state.music.sfx.id, 'sfx-default', '重置音效恢复默认');
    const resetFx = await http.postJson('/api/studio/reset', { category: 'fx' });
    eq(resetFx.body.state.fx.scheme.id, 'fx-default', '重置特效恢复默认');
    const badReset = await http.postJson('/api/studio/reset', { category: 'nope' });
    eq(badReset.status, 400, '未知重置分类返回 400');
    // 重新应用一次美术并保留至重启测试
    const reArt = await http.postJson('/api/studio/apply', { category: 'art', id: keepArtId });
    eq(reArt.body.ok, true, '重启前美术采用状态保留');
    eq(reArt.body.state.art.current.id, keepArtId, '重启前美术配置为 keepArtId');

    /* ----------------------------- 底层逻辑 ----------------------------- */
    const logic1 = await http.postJson('/api/studio/logic', { game: 'gomoku', size: 19, winLength: 6, turnSeconds: 15 });
    eq(logic1.status, 200, '修改五子棋逻辑成功');
    eq(logic1.body.cfg.size, 19, '五子棋 size 更新');
    eq(logic1.body.cfg.winLength, 6, '五子棋 winLength 更新');
    inc(logic1.body.summary, '19×19', '逻辑摘要更新为 19×19');
    inc(logic1.body.summary, '6 连', '逻辑摘要更新为 6 连');
    inc(logic1.body.summary, '15 秒', '逻辑摘要更新为 15 秒');
    eq(logic1.body.state.logic.gomoku.winLength, 6, 'state.logic.gomoku 已更新');
    eq(logic1.body.state.logic.connect4.cols, 7, '其他游戏逻辑不受影响');
    inc(logic1.body.state.summaries.gomoku, '19×19', 'summaries.gomoku 同步');

    const logicBad = await http.postJson('/api/studio/logic', { game: 'chess', size: 1 });
    eq(logicBad.status, 400, '未知游戏逻辑修改返回 400');
    inc(logicBad.body.error, '未知的游戏类型', '未知游戏逻辑错误信息');
    const logicNoGame = await http.postJson('/api/studio/logic', { size: 3 });
    eq(logicNoGame.status, 400, '缺少 game 返回 400');
    const logicSan = await http.postJson('/api/studio/logic', { game: 'snake', size: 999, speedMs: 1, wrap: 5 });
    eq(logicSan.body.cfg.size, 19, '贪吃蛇非法尺寸回退默认');
    eq(logicSan.body.cfg.speedMs, 200, '贪吃蛇非法速度回退默认 200ms');
    eq(logicSan.body.cfg.wrap, 0, '贪吃蛇非法 wrap 回退默认');

    const resetLogic = await http.postJson('/api/studio/reset', { category: 'logic', game: 'gomoku' });
    eq(resetLogic.body.state.logic.gomoku.winLength, 5, '单游戏逻辑重置恢复默认');
    eq(resetLogic.body.state.logic.gomoku.turnSeconds, 0, '单游戏逻辑重置恢复不限时');
    // 为联机测试设置较小的棋盘与 4 连速胜
    const logicSmall = await http.postJson('/api/studio/logic', { game: 'gomoku', size: 13, winLength: 4 });
    eq(logicSmall.body.state.logic.gomoku.size, 13, '联机测试用 13 路五子棋');

    /* ----------------------------- 自由迭代需求 API ----------------------------- */
    const reqList0 = await http.getJson('/api/studio/requests');
    eq(reqList0.status, 200, '需求列表接口可访问');
    eq(reqList0.body.ok, true, '需求列表 ok=true');
    eq(reqList0.body.requests.length, 0, '初始需求列表为空');
    eq(reqList0.body.stats.total, 0, '需求列表带统计');
    ok(Array.isArray(reqList0.body.layers), '需求列表带层级选项');

    const reqBad = await http.postJson('/api/studio/requests', { text: '' });
    eq(reqBad.status, 400, '空需求返回 400');
    eq(reqBad.body.ok, false, '空需求响应 ok:false');
    const reqBadGame = await http.postJson('/api/studio/requests', { game: 'chess', text: '加个象棋' });
    eq(reqBadGame.status, 400, '未知游戏需求返回 400');

    const reqCreate = await http.postJson('/api/studio/requests', { game: 'snake', layer: 'gameplay', text: '贪吃蛇增设不同皮肤，玩家可在房间内自选' });
    eq(reqCreate.status, 200, '提交需求成功');
    eq(reqCreate.body.ok, true, '提交需求 ok=true');
    eq(reqCreate.body.request.status, 'pending', '提交后状态待实现');
    eq(reqCreate.body.stats.pending, 1, '提交后待实现统计为 1');
    const reqId = reqCreate.body.request.id;
    const reqCreate2 = await http.postJson('/api/studio/requests', { text: '全站换水墨风背景' });
    eq(reqCreate2.status, 200, '全站需求提交成功');

    const reqList1 = await http.getJson('/api/studio/requests');
    eq(reqList1.body.requests.length, 2, '列表返回两条需求');
    eq(reqList1.body.requests[0].id, reqId, '列表按时间顺序返回');
    eq(reqList1.body.stats.pending, 2, '两条待实现');

    const reqPrompt = await http.getJson('/api/studio/requests/prompt');
    eq(reqPrompt.status, 200, '待办指令接口可访问');
    inc(reqPrompt.body.prompt, '[双人贪吃蛇 · 玩法机制]', '待办指令含目标与层级');
    inc(reqPrompt.body.prompt, '增设不同皮肤', '待办指令含需求原文');

    const reqUpdBad = await http.postJson('/api/studio/requests/update', { id: 'nope', status: 'done' });
    eq(reqUpdBad.status, 400, '更新不存在需求返回 400');
    const reqUpd = await http.postJson('/api/studio/requests/update', { id: reqId, status: 'done', note: '已新增 5 套皮肤，房间内可切换', version: '1.5.0' });
    eq(reqUpd.status, 200, '回填需求状态成功');
    eq(reqUpd.body.request.status, 'done', '状态回填为已实现');
    eq(reqUpd.body.stats.done, 1, '统计含 1 条已实现');
    inc((await http.getJson('/api/studio/requests/prompt')).body.prompt, '全站', '已完成需求不再进入待办指令，仅剩全站需求');
    // 先检验再确定更新：待检验（review）→ 退回修改（pending + 退回意见）→ 再次待检验 → 确认采用（done）
    const req2Id = reqCreate2.body.request.id;
    const reqReview = await http.postJson('/api/studio/requests/update', { id: req2Id, status: 'review', note: '候选水墨背景已生成，请检验', version: '1.6.0' });
    eq(reqReview.status, 200, '需求可回填为待检验');
    eq(reqReview.body.request.status, 'review', '状态为待检验');
    eq(reqReview.body.stats.review, 1, '统计含 1 条待检验');
    eq((await http.getJson('/api/studio/requests/prompt')).body.prompt, '', '待检验需求不进入待办指令');
    const reqReopen = await http.postJson('/api/studio/requests/reopen', { id: req2Id, reason: '墨色太淡，再浓一点' });
    eq(reqReopen.status, 200, '待检验需求可退回修改');
    eq(reqReopen.body.request.status, 'pending', '退回后回到待实现');
    eq(reqReopen.body.request.feedback, '墨色太淡，再浓一点', '退回意见被记录');
    eq(reqReopen.body.stats.review, 0, '退回后待检验归零');
    inc((await http.getJson('/api/studio/requests/prompt')).body.prompt, '退回意见：墨色太淡', '待办指令附带退回意见');
    await http.postJson('/api/studio/requests/update', { id: req2Id, status: 'review', note: '已加深墨色，请再检验', version: '1.6.0' });
    const reqConfirm = await http.postJson('/api/studio/requests/confirm', { id: req2Id });
    eq(reqConfirm.status, 200, '管理员可确认采用待检验需求');
    eq(reqConfirm.body.request.status, 'done', '确认后状态为已实现');
    eq(reqConfirm.body.request.confirmedAt > 0, true, '确认后记录确认时间');
    eq(reqConfirm.body.request.feedback, '', '确认后清空退回意见');
    eq(reqConfirm.body.stats.done, 2, '确认后已实现统计为 2');
    const reqConfirmAgain = await http.postJson('/api/studio/requests/confirm', { id: req2Id });
    eq(reqConfirmAgain.status, 400, '已实现需求不能重复确认');
    const reqReopenDone = await http.postJson('/api/studio/requests/reopen', { id: req2Id });
    eq(reqReopenDone.status, 400, '已实现需求不能直接退回（需重新提交）');
    const reqRm = await http.postJson('/api/studio/requests/remove', { id: req2Id });
    eq(reqRm.status, 200, '删除需求成功');
    eq((await http.getJson('/api/studio/requests')).body.stats.total, 1, '删除后仅剩 1 条');
    ok(fs.existsSync(path.join(tmpDir, 'requests.json')), '需求持久化到与 studio.json 同目录的独立文件');

    /* ----------------------------- 贪吃蛇皮肤（自由迭代案例） ----------------------------- */
    const snakeCat = cat.body.games.find((g) => g.id === 'snake');
    eq(snakeCat.skins.length, 5, '目录返回 5 套五行贪吃蛇皮肤');
    eq(snakeCat.skins.map((s) => s.id).join(','), 'jin,mu,shui,huo,tu', '皮肤顺序为金木水火土');
    ok(snakeCat.skins.every((s) => s.id && s.name && s.snakes.length === 2 && s.food.length === 3 && s.trail && s.trail.length === 2 && s.element), '每套皮肤含双蛇配色、食物渐变、拖尾与元素标识');
    ok(snakeCat.skins.every((s) => s.epithet && s.core && s.shade && s.accent && Array.isArray(s.bg) && s.bg.length === 2), '每套皮肤含元素名号 epithet、亮色 core、暗色 shade、强调色 accent 与专属背景 bg');
    eq(snakeCat.skins.map((s) => s.element).join(','), 'metal,wood,water,fire,earth', '五行元素标识依次为金木水火土');
    eq(snakeCat.skins.map((s) => s.epithet).join(','), '鎏金刃甲,青藤叶灵,沧澜水灵,赤焰炎灵,磐岩晶兽', '五套皮肤各有元素造型名号');
    ok(snakeCat.skins.every((s) => s.bg[0] !== '#0b1424' && s.bg[0] !== s.bg[1]), '每套元素拥有专属场景底色');
    const snakeSkinField = snakeCat.fields.find((f) => f.key === 'skin');
    eq(snakeSkinField.options.length, 6, '创作区皮肤下拉含随机五行 + 5 套元素皮肤');
    eq(snakeSkinField.options[0].id, 'random', '皮肤下拉第一项为随机五行');
    eq(snakeCat.defaults.skin, 'random', '默认皮肤为随机五行（每次进入随机）');
    const skinLogic = await http.postJson('/api/studio/logic', { game: 'snake', skin: 'shui' });
    eq(skinLogic.status, 200, '创作区可切换默认皮肤');
    eq(skinLogic.body.cfg.skin, 'shui', '默认皮肤切到水 · 沧澜');
    inc(skinLogic.body.summary, '沧澜', '规则摘要反映当前皮肤');
    const skinAlias = await http.postJson('/api/studio/logic', { game: 'snake', skin: 'neon' });
    eq(skinAlias.body.cfg.skin, 'mu', '旧皮肤 id 通过别名迁移到五行皮肤');
    const skinBad = await http.postJson('/api/studio/logic', { game: 'snake', skin: 'not-exist' });
    eq(skinBad.body.cfg.skin, 'random', '非法皮肤回落到插件默认（随机五行）');
    await http.postJson('/api/studio/logic', { game: 'snake', skin: 'random' });
    eq(games.getDef('snake').sanitize({ skin: 'nope' }, { skin: 'lava' }).skin, 'huo', 'sanitize 保留合法基准皮肤（旧 id 别名迁移）');
    eq(games.getDef('snake').sanitize({ skin: 'random' }, { skin: 'lava' }).skin, 'random', 'sanitize 允许随机五行');
    inc(games.getDef('snake').describe({ size: 19, speedMs: 150, wrap: 0, skin: 'random' }), '随机五行', '随机皮肤在规则摘要中显示随机五行');
    const randomSeen = new Set();
    for (let i = 0; i < 80; i++) randomSeen.add(new SnakeGame({ skin: 'random' }).skin);
    eq(randomSeen.size, 5, '随机五行引擎会覆盖全部 5 套元素皮肤');

    /* ----------------------------- 管理员令牌 ----------------------------- */
    process.env.UPDATE_TOKEN = 'test-secret';
    const noToken = await http.postJson('/api/admin/pause', { paused: true });
    eq(noToken.status, 401, '设置 UPDATE_TOKEN 后无令牌返回 401');
    eq(noToken.body.ok, false, '401 响应 ok:false');
    const wrongToken = await http.postJson('/api/admin/pause', { paused: true }, { 'x-update-token': 'bad' });
    eq(wrongToken.status, 401, '错误令牌返回 401');
    const goodToken = await http.postJson('/api/admin/pause', { paused: false }, { 'x-update-token': 'test-secret' });
    eq(goodToken.status, 200, '正确令牌通过校验');
    const upd401 = await http.postJson('/api/admin/update', {});
    eq(upd401.status, 401, '更新接口同样受令牌保护');

    // 创作区写入接口：未解锁的访客一律 401（防止绕过页面直接改内容）
    const gen401 = await http.postJson('/api/studio/generate', { kind: 'art' });
    eq(gen401.status, 401, '创作区生成接口对访客返回 401');
    eq(gen401.body.ok, false, '生成接口 401 响应 ok:false');
    const apply401 = await http.postJson('/api/studio/apply', { category: 'art', id: 'art-default' });
    eq(apply401.status, 401, '创作区采用接口对访客返回 401');
    const reset401 = await http.postJson('/api/studio/reset', { category: 'art' });
    eq(reset401.status, 401, '创作区重置接口对访客返回 401');
    const logic401 = await http.postJson('/api/studio/logic', { game: 'gomoku', size: 15 });
    eq(logic401.status, 401, '底层逻辑修改接口对访客返回 401');
    const ops401 = await http.getJson('/api/ops');
    eq(ops401.status, 401, '链路监控接口对访客返回 401');
    const reqList401 = await http.getJson('/api/studio/requests');
    eq(reqList401.status, 401, '需求列表对访客返回 401');
    const reqAdd401 = await http.postJson('/api/studio/requests', { text: '访客乱提需求' });
    eq(reqAdd401.status, 401, '提交需求对访客返回 401');
    const reqUpd401 = await http.postJson('/api/studio/requests/update', { id: 'x', status: 'done' });
    eq(reqUpd401.status, 401, '回填需求状态对访客返回 401');
    const reqPrompt401 = await http.getJson('/api/studio/requests/prompt');
    eq(reqPrompt401.status, 401, '待办指令接口对访客返回 401');
    const reqConfirm401 = await http.postJson('/api/studio/requests/confirm', { id: 'x' });
    eq(reqConfirm401.status, 401, '确认采用接口对访客返回 401');
    const reqReopen401 = await http.postJson('/api/studio/requests/reopen', { id: 'x' });
    eq(reqReopen401.status, 401, '退回修改接口对访客返回 401');
    const runnerGet401 = await http.getJson('/api/studio/runner');
    eq(runnerGet401.status, 401, '即时执行器状态对访客返回 401');
    const runnerPost401 = await http.postJson('/api/studio/runner', { busy: false });
    eq(runnerPost401.status, 401, '即时执行器心跳对访客返回 401');
    // 访客可读、可看大厅
    const studioRead = await http.getJson('/api/studio');
    eq(studioRead.status, 200, '创作区配置读取保持公开（访客渲染已采用外观）');
    eq((await http.getJson('/api/lobby')).status, 200, '大厅统计对访客始终公开');
    // 管理模式解锁接口（校验失败用 200 + ok:false 返回，避免浏览器控制台产生网络报错噪音）
    const loginBad = await http.postJson('/api/admin/login', {});
    eq(loginBad.status, 200, '管理解锁校验失败不抛网络错');
    eq(loginBad.body.ok, false, '无令牌解锁返回 ok:false');
    inc(loginBad.body.error, '令牌不正确', '解锁失败提示令牌不正确');
    const loginWrong = await http.postJson('/api/admin/login', {}, { 'x-update-token': 'wrong' });
    eq(loginWrong.body.ok, false, '错误令牌解锁返回 ok:false');
    const loginOk = await http.postJson('/api/admin/login', {}, { 'x-update-token': 'test-secret' });
    eq(loginOk.status, 200, '正确令牌可解锁管理模式');
    eq(loginOk.body.ok && loginOk.body.admin === true, true, '解锁返回 admin:true');
    eq(loginOk.body.tokenRequired, true, '解锁返回 tokenRequired:true');
    // 带令牌后可正常调用
    const opsOk = await http.getJson('/api/ops', { 'x-update-token': 'test-secret' });
    eq(opsOk.status, 200, '带令牌可读取链路监控');
    eq(opsOk.body.ok, true, '带令牌 /api/ops ok');
    const genOk = await http.postJson('/api/studio/generate', { kind: 'art', count: 1, seed: 'guard-check' }, { 'x-update-token': 'test-secret' });
    eq(genOk.status, 200, '带令牌可生成美术候选');
    eq(genOk.body.candidates.length, 1, '带令牌生成返回候选');
    const logicOk = await http.postJson('/api/studio/logic', { game: 'gomoku', size: 13, winLength: 4 }, { 'x-update-token': 'test-secret' });
    eq(logicOk.status, 200, '带令牌可修改底层逻辑');
    const reqListOk = await http.getJson('/api/studio/requests', { 'x-update-token': 'test-secret' });
    eq(reqListOk.status, 200, '带令牌可读需求列表');
    eq(reqListOk.body.stats.total, 1, '带令牌看到持久化的需求');
    // 即时执行器（需求监听）心跳：页面据此显示「在线 · 提交即处理」
    const runner0 = await http.getJson('/api/studio/runner', { 'x-update-token': 'test-secret' });
    eq(runner0.status, 200, '带令牌可读即时执行器状态');
    eq(runner0.body.runner.online, false, '未上报心跳时即时执行器离线');
    const hb1 = await http.postJson('/api/studio/runner', { busy: false, note: '监听中', host: 'test-host' }, { 'x-update-token': 'test-secret' });
    eq(hb1.status, 200, '即时执行器心跳上报成功');
    eq(hb1.body.runner.online, true, '心跳后即时执行器在线');
    eq(hb1.body.runner.busy, false, '等待态 busy=false');
    eq(hb1.body.runner.note, '监听中', '心跳带备注');
    eq(hb1.body.runner.host, 'test-host', '心跳带主机名');
    const hb2 = await http.postJson('/api/studio/runner', { busy: true, note: '已接单 req-abc' }, { 'x-update-token': 'test-secret' });
    eq(hb2.body.runner.busy, true, '接单后 busy=true');
    inc(hb2.body.runner.note, 'req-abc', '接单备注带回需求 id');
    const runner1 = await http.getJson('/api/studio/runner', { 'x-update-token': 'test-secret' });
    eq(runner1.body.runner.online && runner1.body.runner.busy, true, '状态接口反映在线且正在加工');
    delete process.env.UPDATE_TOKEN;

    /* ----------------------------- 联机：五子棋全流程 ----------------------------- */
    const A = await newClient();
    const B = await newClient();
    const C = await newClient();
    await waitFor(() => A.events.lobby.length >= 1, 2000, '新连接立即收到一份大厅统计');
    eq(A.events.lobby[0].games.gomoku.online, 0, '连接初始大厅统计五子棋在线 0 人');
    const tokA = 'tok-A-' + Date.now();
    const tokB = 'tok-B-' + Date.now();
    const tokC = 'tok-C-' + Date.now();

    const badCreate = await emit(A, 'create-room', { game: 'chess', name: '甲', token: tokA });
    eq(badCreate.ok, false, '未知游戏类型建房被拒');
    inc(badCreate.error, '未知的游戏类型', '未知游戏类型错误信息');
    const badQuick = await emit(A, 'quick-match', { game: 'chess', name: '甲', token: tokA });
    eq(badQuick.ok, false, '未知游戏类型快速匹配被拒');

    const created = await emit(A, 'create-room', { game: 'gomoku', name: '甲', token: tokA });
    eq(created.ok, true, '创建五子棋房间成功');
    eq(/^[A-Z0-9]{6}$/.test(created.code), true, '房间号为 6 位大写字母数字：' + created.code);
    eq(created.seat, 1, '房主入座 1 号位');
    eq(created.gameId, 'gomoku', '房间游戏为五子棋');
    const code = created.code;

    // 大厅在线人数：房主进入五子棋房间后，该玩法在线 1 人且该房间出现在可加入列表
    await waitFor(() => A.events.lobby.some((s) => s.games.gomoku.online === 1 && s.joinable.some((r) => r.code === code)), 2000, '建房后大厅统计实时推送在线 1 人 + 可加入房间');
    const lobbyAfterCreate = (await http.getJson('/api/lobby')).body;
    eq(lobbyAfterCreate.online, 1, '大厅总在线 1 人');
    eq(lobbyAfterCreate.games.gomoku.online, 1, '五子棋在线 1 人');
    eq(lobbyAfterCreate.games.gomoku.waiting, 1, '五子棋等待中 1 间');
    eq(lobbyAfterCreate.games.gomoku.playing, 0, '五子棋对战中 0 间');
    eq(lobbyAfterCreate.games.connect4.online, 0, '其他玩法在线人数不受影响');
    eq(lobbyAfterCreate.joinable.length, 1, '可加入房间 1 间');
    eq(lobbyAfterCreate.joinable[0].code, code, '可加入房间为刚创建的房间');
    eq(lobbyAfterCreate.joinable[0].host, '甲', '可加入房间带房主昵称');
    eq(lobbyAfterCreate.joinable[0].gameName, '五子棋', '可加入房间带游戏名');
    inc(lobbyAfterCreate.joinable[0].summary, '13×13', '可加入房间带当前规则摘要');

    await waitFor(() => A.latestRoom && A.latestRoom.code === code, 2000, '房主收到房间广播');
    eq(A.latestRoom.status, 'waiting', '新房状态为等待中');
    eq(A.latestRoom.players.length, 1, '等待中 1 名玩家');
    eq(A.latestRoom.players[0].label, '黑棋', '座位称呼来自插件 seatNames');
    eq(A.latestRoom.seatNames.length, 2, '房间带 seatNames');
    eq(A.latestRoom.gameName, '五子棋', '房间带游戏名');
    inc(A.latestRoom.summary, '13×13', '房间摘要使用最新逻辑 13×13');
    inc(A.latestRoom.summary, '4 连', '房间摘要使用最新逻辑 4 连');
    eq(A.latestRoom.engine, null, '等待中尚无对局引擎');
    eq(A.latestRoom.players[0].ready, false, '初始未准备');

    const notFound = await emit(B, 'join-room', { code: 'ZZZZZZ', name: '乙', token: tokB });
    eq(notFound.ok, false, '加入不存在房间失败');
    inc(notFound.error, '房间不存在', '不存在房间错误信息');

    const joinedB = await emit(B, 'join-room', { code: code.toLowerCase(), name: '乙', token: tokB });
    eq(joinedB.ok, true, '好友凭 6 位房间号加入成功（小写自动转大写）');
    eq(joinedB.seat, 2, '好友入座 2 号位');
    eq(joinedB.code, code, '加入同一房间');

    // 两人到齐：在线人数变为 2，房间满员后不再出现在「可加入」列表
    await waitFor(() => A.events.lobby.some((s) => s.games.gomoku.online === 2 && s.joinable.length === 0), 2000, '第二人加入后大厅推送在线 2 人且无可加入房间');
    const lobbyFull = (await http.getJson('/api/lobby')).body;
    eq(lobbyFull.games.gomoku.online, 2, '两人房间五子棋在线 2 人');
    eq(lobbyFull.games.gomoku.waiting, 1, '等待开局房间仍计入等待中');
    eq(lobbyFull.joinable.length, 0, '满员房间不可加入');

    await waitFor(() => B.latestRoom && B.latestRoom.players.length === 2, 2000, '双方收到 2 人房间广播');
    eq(B.latestRoom.players[1].label, '白棋', '好友座位称呼为白棋');
    eq(B.latestRoom.players[0].name, '甲', '玩家昵称记录');
    eq(B.latestRoom.players[1].connected, true, '加入后 connected=true');

    const full = await emit(C, 'join-room', { code, name: '丙', token: tokC });
    eq(full.ok, false, '第三人加入满员房间被拒');
    inc(full.error, '房间已满', '满员错误信息');

    const rejoinA = await emit(A, 'join-room', { code, name: '甲', token: tokA });
    eq(rejoinA.ok && rejoinA.resumed === true && rejoinA.seat === 1, true, '同 token 再次加入回到原座位');

    // 准备 → 自动开局
    const readyA = await emit(A, 'ready', { ready: true });
    eq(readyA.ok && readyA.ready === true, true, '甲准备成功');
    await waitFor(() => A.latestRoom && A.latestRoom.players[0].ready === true, 2000, '准备状态广播');
    eq(A.latestRoom.status, 'waiting', '仅一方准备时不开局');
    const readyB = await emit(B, 'ready', { ready: true });
    eq(readyB.ok, true, '乙准备成功');
    await waitFor(() => A.latestRoom && A.latestRoom.status === 'playing', 2000, '双方准备后自动开局');
    eq(A.latestRoom.engine.kind, 'grid', '开局引擎为网格引擎');
    eq(A.latestRoom.engine.cols, 13, '开局棋盘按最新逻辑 13 列');
    eq(A.latestRoom.engine.current, 1, '开局黑棋先手');
    eq(A.latestRoom.engine.winner, 0, '开局未分胜负');
    eq(A.latestRoom.turnDeadline, null, '不限时房间无倒计时');
    await waitFor(() => A.events.lobby.some((s) => s.games.gomoku.playing === 1 && s.games.gomoku.waiting === 0), 2000, '开局后大厅统计切到对战中');
    await waitFor(() => B.latestRoom && B.latestRoom.status === 'playing', 2000, '乙同步收到开局');
    eq(B.latestRoom.engine.moveCount, 0, '双方初始手数一致');

    const readyDuring = await emit(A, 'ready', { ready: true });
    eq(readyDuring.ok, false, '对局进行中不能准备');
    const joinDuring = await emit(C, 'join-room', { code, name: '丙', token: tokC });
    eq(joinDuring.ok, false, '对局进行中第三人无法加入');
    inc(joinDuring.error, '无法加入', '对局中无法加入提示');

    // 落子校验与同步
    const wrongTurn = await emit(B, 'move', { move: { x: 0, y: 0 } });
    eq(wrongTurn.ok, false, '非当前回合落子被拒');
    inc(wrongTurn.error, '还没轮到', '非当前回合提示');
    const outOfBounds = await emit(A, 'move', { move: { x: 99, y: 0 } });
    eq(outOfBounds.ok, false, '越界落子被拒');
    const m1 = await emit(A, 'move', { move: { x: 0, y: 0 } });
    eq(m1.ok, true, '甲落子第 1 手成功');
    await waitFor(() => A.latestRoom && A.latestRoom.engine.moveCount === 1, 2000, '第 1 手广播');
    eq(A.latestRoom.engine.board[0][0], 1, '服务端棋盘记录黑子');
    eq(A.latestRoom.engine.current, 2, '第 1 手后轮到白棋');
    await waitFor(() => B.latestRoom && B.latestRoom.engine.moveCount === 1, 2000, '乙同步收到第 1 手');
    eq(B.latestRoom.engine.lastMove.player, 1, '乙看到最后落子方');
    const againA = await emit(A, 'move', { move: { x: 1, y: 1 } });
    eq(againA.ok, false, '同手连下被拒');
    const occupied = await emit(B, 'move', { move: { x: 0, y: 0 } });
    eq(occupied.ok, false, '已占位置落子被拒');
    inc(occupied.error, '已有棋子', '占位错误信息');

    // 甲竖向四连：甲 (0,0)..(0,3)，乙 (2,0)..(2,2)
    const moves = [
      [B, { x: 2, y: 0 }],
      [A, { x: 0, y: 1 }],
      [B, { x: 2, y: 1 }],
      [A, { x: 0, y: 2 }],
      [B, { x: 2, y: 2 }],
    ];
    for (const [sock, mv] of moves) {
      const r = await emit(sock, 'move', { move: mv });
      ok(r.ok, '陪练落子成功 ' + JSON.stringify(mv));
    }
    await waitFor(() => A.latestRoom && A.latestRoom.engine.moveCount === 6, 2000, '第 6 手广播');
    const winMove = await emit(A, 'move', { move: { x: 0, y: 3 } });
    eq(winMove.ok, true, '甲第 7 手四连制胜');
    await waitFor(() => A.latestRoom && A.latestRoom.status === 'ended', 2000, '结算状态广播');
    eq(A.latestRoom.engine.winner, 1, '胜者为甲（黑棋）');
    eq(A.latestRoom.engine.winLine.length, 4, 'winLine 记录 4 子');
    inc(A.latestRoom.engine.winnerReason, '4 连', '胜利原因含 4 连');
    await waitFor(() => A.events.gameOver.length >= 1, 2000, '收到 game-over 事件');
    eq(A.events.gameOver[0].winner, 1, 'game-over 携带胜者');
    eq(A.events.gameOver[0].code, code, 'game-over 携带房间号');
    await waitFor(() => B.latestRoom && B.latestRoom.status === 'ended', 2000, '乙收到结算');
    eq(B.latestRoom.engine.winner, 1, '乙看到胜者');
    const afterEnd = await emit(B, 'move', { move: { x: 9, y: 9 } });
    eq(afterEnd.ok, false, '结算后禁止继续落子');
    inc(afterEnd.error, '已结束', '结算后错误信息');

    // 再来一局
    const rmA = await emit(A, 'rematch', {});
    eq(rmA.ok && rmA.started === false, true, '甲单方同意再来一局不立即开始');
    await waitFor(() => A.latestRoom && A.latestRoom.rematchVotes.length === 1, 2000, '再来一局投票广播');
    eq(A.latestRoom.status, 'ended', '单方同意时仍为结算状态');
    const rmB = await emit(B, 'rematch', {});
    eq(rmB.ok && rmB.started === true, true, '双方同意后自动开始新一局');
    await waitFor(() => A.latestRoom && A.latestRoom.status === 'playing', 2000, '新一局开始广播');
    eq(A.latestRoom.engine.moveCount, 0, '新一局手数清零');
    eq(A.latestRoom.engine.winner, 0, '新一局无胜者');
    eq(A.latestRoom.rematchVotes.length, 0, '新一局清空投票');
    eq(A.latestRoom.players[0].ready, true, '再来一局沿用准备状态');

    // 离开房间：对局中离开判对手胜
    const leaveA = await emit(A, 'leave', {});
    eq(leaveA.ok, true, '甲离开房间');
    await waitFor(() => B.latestRoom && B.latestRoom.status === 'ended' && B.latestRoom.players.length === 1, 2000, '对局中离开判负广播');
    eq(B.latestRoom.engine.winner, 2, '对手离开后仍在座的白棋获胜');
    inc(B.latestRoom.engine.winnerReason, '对手离开', '离开判负原因');
    const leaveB = await emit(B, 'leave', {});
    eq(leaveB.ok, true, '乙离开房间');
    await waitFor(() => info.manager.rooms.size === 0, 2000, '空房间自动销毁');
    await waitFor(() => A.events.lobby.some((s) => s.games.gomoku.online === 0 && s.joinable.length === 0), 2000, '全部离开后大厅在线人数归零');
    const lobbyEmptyAgain = (await http.getJson('/api/lobby')).body;
    eq(lobbyEmptyAgain.online, 0, '房间清空后总在线 0 人');
    eq(lobbyEmptyAgain.games.gomoku.online, 0, '五子棋在线归零');
    eq(lobbyEmptyAgain.totals.rooms, 0, '大厅统计房间数归零');

    /* ----------------------------- 快速匹配：只匹配同类游戏 ----------------------------- */
    await http.postJson('/api/studio/logic', { game: 'snake', size: 13, speedMs: 260, wrap: 1, skin: 'shui' });
    const F = await newClient();
    const G = await newClient();
    const H = await newClient();
    const tokF = 'tok-F-' + Date.now();
    const tokG = 'tok-G-' + Date.now();
    const tokH = 'tok-H-' + Date.now();
    const qF = await emit(F, 'quick-match', { game: 'snake', name: '青', token: tokF });
    eq(qF.ok, true, '贪吃蛇快速匹配创建等待房间');
    eq(qF.gameId, 'snake', '匹配房间为贪吃蛇');
    await waitFor(() => F.latestRoom && F.latestRoom.code === qF.code, 2000, 'F 收到蛇房广播');
    eq(F.latestRoom.cfg.size, 13, '蛇房使用最新逻辑 13×13');
    eq(F.latestRoom.cfg.speedMs, 260, '蛇房使用最新逻辑 260ms');
    eq(F.latestRoom.cfg.wrap, 1, '蛇房使用最新逻辑穿墙');
    eq(F.latestRoom.cfg.skin, 'shui', '蛇房使用工作台设定的水 · 沧澜皮肤');
    inc(F.latestRoom.summary, '沧澜', '蛇房摘要反映当前皮肤');
    inc(F.latestRoom.summary, '穿墙', '蛇房摘要反映穿墙规则');
    eq(F.latestRoom.players[0].label, '青蛇', '蛇房座位称呼为青蛇');

    const qG = await emit(G, 'quick-match', { game: 'snake', name: '橙', token: tokG });
    eq(qG.ok && qG.code === qF.code && qG.seat === 2, true, '同游戏快速匹配进入同一等待房');

    // 多玩法并存时，大厅按游戏类型分别统计在线人数与可加入房间
    const lobbyMulti = (await http.getJson('/api/lobby')).body;
    eq(lobbyMulti.games.snake.online, 2, '贪吃蛇在线 2 人');
    eq(lobbyMulti.games.snake.waiting, 1, '贪吃蛇等待中 1 间');
    eq(lobbyMulti.games.gomoku.online, 0, '未进入五子棋则五子棋在线 0 人');
    eq(lobbyMulti.joinable.some((r) => r.code === qF.code), false, '两人到齐的蛇房不在可加入列表');
    eq(lobbyMulti.online, 2, '大厅总在线人数为各玩法之和');

    const qH = await emit(H, 'quick-match', { game: 'connect4', name: '四', token: tokH });
    eq(qH.ok, true, '四子棋快速匹配新建房间');
    ok(qH.code !== qF.code, '不同游戏不会被匹配进同一房间');
    eq(qH.gameId, 'connect4', '四子棋房间类型正确');
    await waitFor(() => H.latestRoom && H.latestRoom.code === qH.code, 2000, 'H 收到四子棋房广播');
    eq(H.latestRoom.players[0].label, '红方', '四子棋座位称呼红方');

    const lobbyWith4 = (await http.getJson('/api/lobby')).body;
    eq(lobbyWith4.games.connect4.online, 1, '四子棋在线 1 人');
    eq(lobbyWith4.games.connect4.waiting, 1, '四子棋等待中 1 间');
    eq(lobbyWith4.joinable.length, 1, '可加入房间只有等待中的四子棋房');
    eq(lobbyWith4.joinable[0].code, qH.code, '可加入房间为四子棋房');
    eq(lobbyWith4.joinable[0].host, '四', '可加入房间显示房主昵称');
    eq(lobbyWith4.joinable[0].gameId, 'connect4', '可加入房间带游戏类型');

    // 规则热更新：等待中的房间自动使用新规则，对局中/其他游戏不受影响
    const hot = await http.postJson('/api/studio/logic', { game: 'snake', size: 13, speedMs: 100, wrap: 0, skin: 'huo' });
    eq(hot.body.restarted >= 1, true, '热更新命中等待中的贪吃蛇房间');
    await waitFor(() => F.latestRoom && F.latestRoom.cfg.speedMs === 100, 2000, '等待中的蛇房热更新到 100ms');
    eq(F.latestRoom.cfg.wrap, 0, '蛇房热更新回撞墙模式');
    eq(F.latestRoom.cfg.skin, 'huo', '蛇房热更新到火 · 赤焰皮肤');
    inc(F.latestRoom.summary, '赤焰', '蛇房摘要皮肤热更新');
    inc(F.latestRoom.summary, '撞墙出局', '蛇房摘要热更新');
    eq(H.latestRoom.cfg.cols, 7, '其他游戏房间不受蛇规则影响（四子棋仍 7 列）');
    eq(H.latestRoom.cfg.winLength, 4, '四子棋连子规则不受影响');
    inc(H.latestRoom.summary, '7×6', '四子棋房间摘要保持不变');
    eq(H.latestRoom.status, 'waiting', '四子棋房间保持等待中');

    // 蛇房开局（F 青蛇 / G 橙蛇）
    await emit(F, 'ready', { ready: true });
    await emit(G, 'ready', { ready: true });
    await waitFor(() => F.latestRoom && F.latestRoom.status === 'playing', 2000, '贪吃蛇开局');
    eq(F.latestRoom.engine.kind, 'snake', '开局引擎为 snake');
    eq(F.latestRoom.engine.tickMs, 100, '引擎 tickMs 随规则热更新为 100');
    eq(F.latestRoom.engine.skin, 'huo', '开局快照下发当前皮肤 id');
    eq(F.latestRoom.engine.skinChoice, 'huo', '开局快照带皮肤选择值');
    eq(F.latestRoom.engine.snakes.length, 2, '开局两条蛇');
    eq(F.latestRoom.engine.wrap, 0, '开局为撞墙模式');
    eq(F.latestRoom.engine.current, 0, '实时游戏无当前回合');
    const backDir = await emit(F, 'move', { move: { dir: 'left' } });
    eq(backDir.ok, false, '蛇房开局直接掉头被拒');
    inc(backDir.error, '掉头', '蛇房掉头错误信息');
    const upDir = await emit(F, 'move', { move: { dir: 'up' } });
    eq(upDir.ok, true, '青蛇转向向上被接受');
    const badDir = await emit(G, 'move', { move: { dir: 'northwest' } });
    eq(badDir.ok, false, '非法方向被拒');
    inc(badDir.error, '无效的方向', '非法方向错误信息');

    await waitFor(() => F.latestRoom && F.latestRoom.engine.moveCount >= 1, 2000, '服务端定时 tick 推进');
    ok(F.latestRoom.engine.moveCount >= 1, '实时制由服务端 tick 推进 moveCount');
    await waitFor(() => F.latestRoom && F.latestRoom.status === 'ended', 4000, '贪吃蛇分胜负');
    eq(F.latestRoom.engine.winner, 2, '青蛇撞墙出局，橙蛇获胜');
    inc(F.latestRoom.engine.winnerReason, '橙蛇获胜', '蛇房胜利原因');
    inc(F.latestRoom.engine.winnerReason, '撞墙出局', '蛇房失败原因');
    eq(F.latestRoom.engine.snakes[0].alive, false, '青蛇标记出局');
    eq(F.latestRoom.engine.snakes[1].alive, true, '橙蛇存活');
    await waitFor(() => G.latestRoom && G.latestRoom.status === 'ended', 2000, '橙蛇端同步收到结算');
    eq(G.latestRoom.engine.winner, 2, '橙蛇端胜者一致');
    await waitFor(() => F.events.gameOver.length >= 1, 2000, '蛇房收到 game-over');
    eq(F.events.gameOver[F.events.gameOver.length - 1].winner, 2, '蛇房 game-over 胜者一致');

    /* ----------------------------- 断线重连与宽限期 ----------------------------- */
    const D = await newClient();
    const E = await newClient();
    const P = await newClient(); // 旁观测试客户端（使用独立连接）
    const tokD = 'tok-D-' + Date.now();
    const tokE = 'tok-E-' + Date.now();
    const cD = await emit(D, 'create-room', { game: 'tictactoe', name: '丁', token: tokD });
    eq(cD.ok && cD.gameId === 'tictactoe', true, '丁创建井字棋房间');
    await waitFor(() => D.latestRoom && D.latestRoom.code === cD.code, 2000, '井字棋房主收到房间');
    eq(D.latestRoom.players[0].label, '叉方', '井字棋座位称呼叉方');
    const jE = await emit(E, 'join-room', { code: cD.code, name: '戊', token: tokE });
    eq(jE.ok && jE.seat === 2, true, '戊加入井字棋房间');
    await emit(D, 'ready', { ready: true });
    await emit(E, 'ready', { ready: true });
    await waitFor(() => D.latestRoom && D.latestRoom.status === 'playing', 2000, '井字棋开局');
    const t1 = await emit(D, 'move', { move: { x: 0, y: 0 } });
    eq(t1.ok, true, '井字棋第 1 手成功');
    await waitFor(() => D.latestRoom && D.latestRoom.engine.moveCount === 1, 2000, '井字棋第 1 手同步');
    // 最后落子判定留给后续（第 1 手并未来得及形成胜局）

    // 断开 E，检查 D 看到掉线
    E.disconnect();
    await waitFor(() => D.latestRoom && D.latestRoom.players[1] && D.latestRoom.players[1].connected === false, 2000, '对方掉线状态广播');
    eq(D.latestRoom.engine.moveCount, 1, '掉线后对局状态保留');

    // 宽限期内重连续上原座位
    const E2 = await newClient();
    const resumed = await emit(E2, 'resume', { token: tokE, code: cD.code });
    eq(resumed.ok && resumed.seat === 2 && resumed.code === cD.code, true, '宽限期内刷新自动回到原座位');
    await waitFor(() => D.latestRoom && D.latestRoom.players[1] && D.latestRoom.players[1].connected === true, 2000, '重连后在线状态恢复');
    eq(D.latestRoom.engine.moveCount, 1, '重连后对局进度不丢失');
    eq(D.latestRoom.engine.current, 2, '重连后仍轮到戊落子');
    const t2 = await emit(E2, 'move', { move: { x: 1, y: 1 } });
    eq(t2.ok, true, '重连后可以在原座位继续落子');
    await waitFor(() => D.latestRoom && D.latestRoom.engine.moveCount === 2, 2000, '第 2 手广播');

    // 无效 token resume
    const badResume = await emit(P, 'resume', { token: 'not-a-real-token', code: cD.code });
    eq(badResume.ok, false, '无效 token 恢复失败');

    // 超出宽限期则移除并判对手胜
    E2.disconnect();
    await waitFor(() => D.latestRoom && D.latestRoom.status === 'ended' && D.latestRoom.players.length === 1, 3500, '超时未重连移除玩家并结算');
    eq(D.latestRoom.engine.winner, 1, '对手断线超时，丁获胜');
    inc(D.latestRoom.engine.winnerReason, '断线超时', '断线超时判负原因');
    eq(D.latestRoom.engine.moveCount, 2, '结算保留原有手数');
    await emit(D, 'leave', {});

    /* ----------------------------- 超时自动落子 ----------------------------- */
    const T = await newClient();
    const T2 = await newClient();
    const tokT = 'tok-T-' + Date.now();
    const tokT2 = 'tok-T2-' + Date.now();
    await http.postJson('/api/studio/logic', { game: 'gomoku', size: 13, winLength: 4, turnSeconds: 15 });
    const cT = await emit(T, 'create-room', { game: 'gomoku', name: '超', token: tokT });
    eq(cT.ok, true, '创建限时五子棋房间');
    await waitFor(() => T.latestRoom && T.latestRoom.code === cT.code, 2000, '限时房间广播');
    await emit(T2, 'join-room', { code: cT.code, name: '时', token: tokT2 });
    await emit(T, 'ready', { ready: true });
    await emit(T2, 'ready', { ready: true });
    await waitFor(() => T.latestRoom && T.latestRoom.status === 'playing', 2000, '限时对局开始');
    ok(typeof T.latestRoom.turnDeadline === 'number' && T.latestRoom.turnDeadline > Date.now(), '限时房间带倒计时 turnDeadline');
    // 缩短该房间的计时器，验证超时自动落子链路（不改正式配置）
    const roomObj = info.manager.rooms.get(cT.code);
    ok(!!roomObj, '可读取服务端房间对象');
    clearTimeout(roomObj.turnTimer);
    roomObj.cfg = Object.assign({}, roomObj.cfg, { turnSeconds: 0.12 });
    info.manager._scheduleTurnTimer(roomObj);
    await waitFor(() => T.events.timeout.length >= 1, 2000, '收到 turn-timeout 事件');
    eq(T.events.timeout[0].player, 1, '超时自动为当前回合黑棋落子');
    eq(T.latestRoom.engine.moveCount, 1, '超时自动落子计入手数');
    eq(T.latestRoom.engine.current, 2, '超时落子后换手到白棋');
    const opsAfterTimeout = (await http.getJson('/api/ops')).body;
    eq(opsAfterTimeout.lastTimeout.code, cT.code, 'ops 记录最近超时自动落子房间');
    eq(opsAfterTimeout.lastTimeout.player, 1, 'ops 记录超时落子玩家');
    await emit(T, 'leave', {});
    await emit(T2, 'leave', {});
    await http.postJson('/api/studio/logic', { game: 'gomoku', size: 13, winLength: 4, turnSeconds: 0 });

    /* ----------------------------- 运行链路 ops ----------------------------- */
    const ops = (await http.getJson('/api/ops')).body;
    eq(ops.ok, true, '/api/ops ok');
    ok(ops.online >= 1, 'ops 在线连接数 >=1');
    ok(ops.rooms.total >= 1, 'ops 统计房间总数');
    ok(typeof ops.rooms.playing === 'number' && typeof ops.rooms.waiting === 'number' && typeof ops.rooms.ended === 'number', 'ops 房间状态分类统计');
    eq(ops.games.length, 5, 'ops games 分布覆盖 5 种游戏');
    ok(ops.games.every((g) => g.id && g.name && g.familyName && typeof g.rooms === 'number'), 'ops games 行字段齐全');
    ok(ops.activeRooms.length >= 1, 'ops 活跃房间列表非空');
    const opsRoom = ops.activeRooms[0];
    ['code', 'gameName', 'summary', 'players', 'moveCount', 'status', 'familyName'].forEach((k) => ok(k in opsRoom, 'ops 活跃房间含 ' + k));
    eq(typeof ops.memoryMB, 'number', 'ops 内存统计');
    eq(typeof ops.uptimeSec, 'number', 'ops 运行时长');
    eq(typeof ops.version, 'string', 'ops 版本');
    eq(ops.paused, false, 'ops paused=false');
    eq(!!ops.chain && !!ops.chain.source && !!ops.chain.runtime && !!ops.chain.live, true, 'ops chain 三段节点数据齐全');
    eq(ops.chain.source.autoUpdate, false, 'chain.source.autoUpdate 反映关闭自动更新');
    eq(typeof ops.update.updateCount, 'number', 'ops update 信息齐全');

    /* ----------------------------- 公告 / 暂停 / 解散 ----------------------------- */
    const ann = await http.postJson('/api/admin/announce', { text: '今晚 8 点维护' });
    eq(ann.status, 200, '发送全员公告返回 200');
    eq(ann.body.ok, true, '发送全员公告成功');
    await waitFor(() => H.events.announce.length >= 1, 2000, '在线客户端收到公告');
    eq(H.events.announce[0].text, '今晚 8 点维护', '公告内容正确');
    const annEmpty = await http.postJson('/api/admin/announce', { text: '   ' });
    eq(annEmpty.status, 400, '空公告被拒');

    const pauseOn = await http.postJson('/api/admin/pause', { paused: true });
    eq(pauseOn.body.ok && pauseOn.body.paused === true, true, '暂停新对局成功');
    await waitFor(() => H.events.announce.length >= 2, 2000, '暂停公告广播');
    const Q = await newClient();
    const pausedCreate = await emit(Q, 'create-room', { game: 'gomoku', name: '暂', token: 'tok-paused-' + Date.now() });
    eq(pausedCreate.ok, false, '暂停期间创建房间被拒');
    inc(pausedCreate.error, '暂停新对局', '暂停提示文案');
    const pausedQuick = await emit(Q, 'quick-match', { game: 'gomoku', name: '暂', token: 'tok-paused2-' + Date.now() });
    eq(pausedQuick.ok, false, '暂停期间快速匹配被拒');
    inc(pausedQuick.error, '暂停新对局', '快速匹配暂停提示');
    const opsPaused = (await http.getJson('/api/ops')).body;
    eq(opsPaused.paused, true, 'ops 反映暂停状态');
    const pauseOff = await http.postJson('/api/admin/pause', { paused: false });
    eq(pauseOff.body.paused, false, '恢复新对局成功');
    const resumedCreate = await emit(Q, 'create-room', { game: 'gomoku', name: '复', token: 'tok-resumed-' + Date.now() });
    eq(resumedCreate.ok, true, '恢复后可再次创建房间');
    await waitFor(() => Q.latestRoom && Q.latestRoom.code === resumedCreate.code, 2000, '恢复后房间广播');

    // 解散全部房间
    const beforeDissolve = (await http.getJson('/api/ops')).body;
    ok(beforeDissolve.rooms.total >= 2, '解散前存在多个房间');
    const dissolve = await http.postJson('/api/admin/dissolve', {});
    eq(dissolve.body.ok, true, '解散全部房间成功');
    eq(dissolve.body.closed, beforeDissolve.rooms.total, '返回解散数量与房间总数一致');
    eq(dissolve.body.rooms, 0, '解散后服务端房间归零');
    const afterDissolve = (await http.getJson('/api/ops')).body;
    eq(afterDissolve.rooms.total, 0, 'ops 房间总数归零');
    await waitFor(() => H.events.closed.length >= 1, 2000, '在线房间收到 room-closed');
    inc(H.events.closed[0].reason, '解散', 'room-closed 原因');
    const createAfter = await emit(Q, 'create-room', { game: 'gomoku', name: '新', token: 'tok-after-' + Date.now() });
    eq(createAfter.ok, true, '解散后仍可正常创建新房间');
    await waitFor(() => Q.latestRoom && Q.latestRoom.code === createAfter.code, 2000, '解散后新房间广播');

    // 管理员更新接口（非 git 仓库时返回失败信息但不崩溃）
    const upd = await http.postJson('/api/admin/update', {});
    ok(upd.status === 200 || upd.status === 502, '更新接口在无远端时优雅返回');
    eq(upd.body.ok, false, '非 git 仓库检查更新返回 ok:false');
    ok(typeof upd.body.error === 'string' && upd.body.error.length > 0, '更新失败时带 error 信息');

    const studioBeforeRestart = (await http.getJson('/api/studio')).body.state;
    eq(studioBeforeRestart.art.current.id, keepArtId, '重启前 studio.art 保持 keepArtId');

    sockets.forEach((s) => {
      try {
        s.disconnect();
      } catch (e) {
        /* ignore */
      }
    });
    await sleep(80);
    await info.close();
    await sleep(120);

    /* ================================ 重启：持久化与旧配置迁移 ================================ */
    const raw = JSON.parse(fs.readFileSync(studioFile, 'utf8'));
    eq(raw.art.current.id, keepArtId, '重启读取文件前仍为已采用美术');
    // 模拟旧版扁平配置：logic 直接是五子棋字段，而非按游戏分桶
    raw.logic = { size: 15, winLength: 5, firstPlayer: 2, turnSeconds: 0 };
    raw.revision = 7;
    fs.writeFileSync(studioFile, JSON.stringify(raw, null, 2), 'utf8');

    const info2 = await startServer({ port: 0, host: '127.0.0.1', studioFile, persist: true, autoUpdate: false, dir: repoDir });
    try {
      const http2 = makeHttp(info2.url);
      const st2 = (await http2.getJson('/api/studio')).body.state;
      eq(st2.art.current.id, keepArtId, '重启后已采用美术配置持久化');
      eq(st2.revision, 7, '重启后 revision 从文件恢复');
      eq(st2.logic.gomoku.size, 15, '旧版扁平配置迁移到 logic.gomoku（size）');
      eq(st2.logic.gomoku.winLength, 5, '旧版扁平配置迁移到 logic.gomoku（winLength）');
      eq(st2.logic.gomoku.firstPlayer, 2, '旧版扁平配置迁移到 logic.gomoku（firstPlayer=白先）');
      eq(st2.logic.connect4.cols, 7, '迁移后其他游戏使用默认配置');
      eq(st2.logic.snake.speedMs, 200, '迁移后贪吃蛇默认配置 200ms');
      eq(Object.keys(st2.logic).length, 5, '迁移后逻辑按 5 种游戏分桶');
      // 重启后草稿池清空：旧候选 id 已失效
      const staleApply = await http2.postJson('/api/studio/apply', { category: 'art', id: keepArtId });
      eq(staleApply.status, 400, '重启后未采用的草稿候选失效（内存池清空）');
      inc(staleApply.body.error, '候选不存在', '失效候选提示重新生成');
      // 已采用的正式配置不受影响
      eq((await http2.getJson('/api/studio')).body.state.art.current.id, keepArtId, '已采用配置不受草稿池清空影响');
      // 旧房间不会持久化（重启即空）
      const ops2 = (await http2.getJson('/api/ops')).body;
      eq(ops2.rooms.total, 0, '重启后房间为空（内存房间不持久化）');
      eq(ops2.paused, false, '重启后暂停状态复位');
      const reqRestart = (await http2.getJson('/api/studio/requests')).body;
      eq(reqRestart.stats.total, 1, '重启后自由迭代需求仍持久化');
      eq(reqRestart.requests[0].status, 'done', '重启后需求实现状态保持');
      // 暂停状态不影响新进程
      // 可交互仍正常
      const C2 = await connectClient(info2.url);
      const c2 = await emit(C2, 'create-room', { game: 'reversi', name: '黑', token: 'tok-r-' + Date.now() });
      eq(c2.ok && c2.gameId === 'reversi', true, '重启后可创建黑白棋房间');
      await waitFor(() => C2.latestRoom && C2.latestRoom.code === c2.code, 2000, '黑白棋房间广播');
      eq(C2.latestRoom.players[0].label, '黑棋', '黑白棋座位称呼');
      inc(C2.latestRoom.summary, '8×8', '黑白棋默认规则摘要');
      C2.disconnect();
    } finally {
      await info2.close();
    }
  } catch (e) {
    sockets.forEach((s) => {
      try {
        s.disconnect();
      } catch (err) {
        /* ignore */
      }
    });
    try {
      await info.close();
    } catch (err) {
      /* ignore */
    }
    throw e;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {
      /* ignore */
    }
  }
}

/* ========================================================================== */
/* 6. 自由迭代需求模块（创作区对话框的服务端）                                  */
/* ========================================================================== */

function testRequestsModule() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-req-'));
  const file = path.join(dir, 'requests.json');
  try {
    requestsModule.init({ file, persist: true });
    const s0 = requestsModule.snapshot();
    eq(s0.ok, true, '需求快照 ok=true');
    eq(s0.requests.length, 0, '初始需求为空');
    eq(s0.stats.total, 0, '初始统计为 0');
    ok(s0.layers.includes('gameplay'), '快照带改动层级选项');
    eq(s0.layerNames.logic, '底层规则', '快照带层级中文名');

    eq(requestsModule.create({ text: '  ' }).ok, false, '空需求被拒');
    eq(requestsModule.create({ game: 'chess', text: '下棋' }).ok, false, '未知游戏被拒');
    eq(requestsModule.create({ layer: 'nope', text: '乱层' }).ok, false, '未知层级被拒');
    eq(requestsModule.create({ text: 'x'.repeat(1500) }).ok, true, '过长文本被截断后仍成为合法需求');
    eq(requestsModule.snapshot().stats.total, 1, '截断后的需求计入统计');
    const longReq = requestsModule.snapshot().requests[0];
    eq(longReq.text.length, 1000, '需求文本被截断到 1000 字符');

    const a = requestsModule.create({ game: 'snake', layer: 'gameplay', text: '增设不同皮肤，玩家进房后可自己选' });
    eq(a.ok, true, '可针对具体游戏与层级提需求');
    eq(a.request.status, 'pending', '新需求为待实现');
    eq(a.request.game, 'snake', '需求记录目标游戏');
    eq(a.request.layer, 'gameplay', '需求记录改动层级');
    ok(a.request.id.indexOf('req-') === 0, '需求带唯一 id');
    eq(typeof a.request.createdAt, 'number', '需求带创建时间');

    const b = requestsModule.create({ text: '全站换一套水墨风背景' });
    eq(b.request.game, '*', '未指定游戏时归为全站');
    eq(b.request.layer, 'any', '未指定层级时归为整体');
    eq(requestsModule.snapshot().stats.total, 3, '统计含全部需求');
    eq(requestsModule.snapshot().stats.pending, 3, '三条均为待实现');

    const p1 = requestsModule.promptFor();
    inc(p1, '改进（来自游戏创作区 · 自由迭代需求）', '待办指令带说明头');
    inc(p1, '[双人贪吃蛇 · 玩法机制]', '待办指令带游戏与层级标签');
    inc(p1, '增设不同皮肤', '待办指令含需求原文');
    inc(p1, '[全站 · 整体 / 不限]', '待办指令含全站需求');

    eq(requestsModule.update({ id: 'missing', status: 'done' }).ok, false, '更新不存在需求被拒');
    eq(requestsModule.update({ id: a.request.id, status: 'nope' }).ok, false, '未知状态被拒');
    const u1 = requestsModule.update({ id: a.request.id, status: 'doing' });
    eq(u1.request.status, 'doing', '状态可更新为实现中');
    const u1r = requestsModule.update({ id: a.request.id, status: 'review', note: '候选已生成，请检验' });
    eq(u1r.request.status, 'review', '状态可更新为待检验');
    eq(requestsModule.snapshot().stats.review, 1, '待检验统计正确');
    ok(!requestsModule.promptFor().includes('增设不同皮肤'), '待检验需求不进入待办指令');
    const ro = requestsModule.reopen({ id: a.request.id, reason: '颜色太暗，再调亮一点' });
    eq(ro.ok, true, '待检验需求可退回修改');
    eq(ro.request.status, 'pending', '退回后回到待实现');
    eq(ro.request.feedback, '颜色太暗，再调亮一点', '退回意见被记录');
    inc(requestsModule.promptFor(), '退回意见：颜色太暗', '退回后待办指令附带退回意见');
    eq(requestsModule.confirm({ id: a.request.id }).ok, false, '待实现的需求不能直接确认采用');
    requestsModule.update({ id: a.request.id, status: 'review' });
    const cf = requestsModule.confirm({ id: a.request.id });
    eq(cf.ok, true, '待检验需求可确认采用');
    eq(cf.request.status, 'done', '确认采用后变为已实现');
    eq(cf.request.confirmedAt > 0, true, '确认后记录确认时间');
    eq(cf.request.feedback, '', '确认后清空退回意见');
    eq(requestsModule.reopen({ id: a.request.id }).ok, false, '已实现需求不能直接退回');
    eq(requestsModule.confirm({ id: 'missing' }).ok, false, '确认不存在需求被拒');
    const u2 = requestsModule.update({ id: a.request.id, status: 'done', note: '已新增 5 套皮肤并在房间内可切换', version: '1.5.0' });
    eq(u2.request.status, 'done', '状态可更新为已实现');
    eq(u2.request.version, '1.5.0', '回填实现版本');
    inc(u2.request.note, '5 套皮肤', '回填实现说明');
    eq(requestsModule.snapshot().stats.done, 1, '已实现统计正确');
    eq(requestsModule.snapshot().stats.pending, 2, '待实现统计正确');
    ok(!requestsModule.promptFor().includes('增设不同皮肤'), '已实现需求不再进入待办指令');

    eq(fs.existsSync(file), true, '需求持久化到独立文件');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    eq(raw.requests.length, 3, '持久化文件含 3 条需求');

    // 重启后恢复（模拟容器重启 / 服务重启）
    requestsModule.init({ file, persist: true });
    const s2 = requestsModule.snapshot();
    eq(s2.requests.length, 3, '重启后需求恢复');
    eq(s2.requests.find((r) => r.id === a.request.id).status, 'done', '重启后状态保持');
    eq(s2.stats.done, 1, '重启后统计保持');

    eq(requestsModule.remove({ id: longReq.id }).ok, true, '可删除需求');
    eq(requestsModule.snapshot().stats.total, 2, '删除后统计更新');
    eq(requestsModule.remove({ id: longReq.id }).ok, false, '重复删除被拒');

    // 上限保护
    for (let i = 0; i < requestsModule.LIMIT + 5; i++) requestsModule.create({ text: '批量需求 ' + i });
    eq(requestsModule.snapshot().stats.total, requestsModule.LIMIT, '需求池不超过上限');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

/* ========================================================================== */
/* 运行全部                                                                   */
/* ========================================================================== */

async function main() {
  const t0 = Date.now();
  const parts = [
    ['插件契约与注册表', testRegistry],
    ['网格引擎规则', testGridEngine],
    ['黑白棋引擎', testReversi],
    ['贪吃蛇引擎', testSnake],
    ['创作区生成器', testGenerator],
    ['自由迭代需求模块', testRequestsModule],
  ];
  for (const [name, fn] of parts) {
    const before = passed;
    fn();
    console.log(`✔ ${name}：通过 ${passed - before} 项断言`);
  }
  const beforeSrv = passed;
  await testServer();
  console.log(`✔ 服务端与联机 E2E：通过 ${passed - beforeSrv} 项断言`);
  console.log(`\n✅ 全部通过：共 ${passed} 项断言，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main().catch((e) => {
  console.error('\n❌ 测试失败：', e && e.stack ? e.stack : e);
  process.exit(1);
});
