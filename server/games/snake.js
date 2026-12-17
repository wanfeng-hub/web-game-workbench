'use strict';

/**
 * 实时对战引擎：双人贪吃蛇
 * 服务端定时 tick 广播快照；玩家只发送转向意图（不能掉头）。
 */

const DIRS = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

const DIR_NAMES = { '0,-1': 'up', '0,1': 'down', '-1,0': 'left', '1,0': 'right' };

const SEATS = ['青蛇', '橙蛇'];
/** 默认推进节奏：200ms/步（1.8.1 需求「降低贪吃蛇移速」由 150ms 调慢） */
const DEFAULT_SPEED_MS = 200;
const REASONS = { wall: '撞墙出局', self: '撞到自己', body: '撞上对手', headon: '迎头相撞' };

/**
 * 五行皮肤方案（1.6.0 自由迭代需求：金木水火土 + 随机选择 + 拖尾流光）
 * 服务端只下发 skin id，具体配色随 /api/catalog 下发；玩家可在房间内本地覆盖，不影响判定。
 * - element 供前端绘制元素粒子（metal/wood/water/fire/earth）
 * - snakes/head/food/glow/grid 兼容旧结构；trail/aura 供拖尾与光晕使用
 * - 默认可选 random：每个房间引擎创建时随机解析为五行之一（双方看到同一套），每次进入随机
 */
const SKINS = [
  {
    id: 'jin', element: 'metal', epithet: '鎏金刃甲', name: '金 · 鎏金',
    snakes: ['#ffd75e', '#e8eef7'], head: '#fffbe8',
    food: ['#fffbe0', '#fbbf24', '#92400e'],
    glow: '#ffcf4d', grid: 'rgba(255,215,94,0.08)',
    trail: ['#ffe9a6', '#cbd5e1'], aura: 'rgba(255,207,77,0.20)',
    core: '#fffbe8', shade: '#7a4d00', accent: '#ffffff', bg: ['#0d1018', '#2b2415'],
  },
  {
    id: 'mu', element: 'wood', epithet: '青藤叶灵', name: '木 · 青森',
    snakes: ['#22c55e', '#a3e635'], head: '#ecfccb',
    food: ['#fecdd3', '#f472b6', '#9d174d'],
    glow: '#4ade80', grid: 'rgba(52,211,153,0.08)',
    trail: ['#6ee7b7', '#bef264'], aura: 'rgba(52,211,153,0.18)',
    core: '#f0fdf4', shade: '#14532d', accent: '#f9a8d4', bg: ['#06180e', '#123524'],
  },
  {
    id: 'shui', element: 'water', epithet: '沧澜水灵', name: '水 · 沧澜',
    snakes: ['#38bdf8', '#818cf8'], head: '#e0f7ff',
    food: ['#ecfeff', '#22d3ee', '#0369a1'],
    glow: '#22d3ee', grid: 'rgba(56,189,248,0.08)',
    trail: ['#7dd3fc', '#a5b4fc'], aura: 'rgba(56,189,248,0.20)',
    core: '#e0fbff', shade: '#0c4a6e', accent: '#ffffff', bg: ['#05192b', '#0f3a5c'],
  },
  {
    id: 'huo', element: 'fire', epithet: '赤焰炎灵', name: '火 · 赤焰',
    snakes: ['#fb923c', '#f43f5e'], head: '#fff7ed',
    food: ['#fff7cc', '#f97316', '#991b1b'],
    glow: '#fb923c', grid: 'rgba(251,113,133,0.085)',
    trail: ['#fdba74', '#fde047'], aura: 'rgba(251,113,133,0.20)',
    core: '#fff7cc', shade: '#7f1d1d', accent: '#fde047', bg: ['#1b0907', '#3a140b'],
  },
  {
    id: 'tu', element: 'earth', epithet: '磐岩晶兽', name: '土 · 磐岩',
    snakes: ['#d6a25f', '#a8a29e'], head: '#fff8ec',
    food: ['#fef3c7', '#f59e0b', '#78350f'],
    glow: '#e0a84f', grid: 'rgba(214,162,95,0.08)',
    trail: ['#e7c08b', '#d6d3d1'], aura: 'rgba(214,162,95,0.18)',
    core: '#fef3c7', shade: '#3f342b', accent: '#fbbf24', bg: ['#12100d', '#2c251c'],
  },
];
const SKIN_IDS = SKINS.map((s) => s.id);
const RANDOM_SKIN = 'random';
const SKIN_CHOICES = [RANDOM_SKIN, ...SKIN_IDS];
/** 1.5.0 旧皮肤 id 的兼容别名（旧配置 / 旧本地覆盖平滑迁移到五行） */
const SKIN_ALIASES = { classic: 'jin', neon: 'mu', lava: 'huo', ocean: 'shui', mono: 'tu' };

function normSkinId(v) {
  const s = String(v === undefined || v === null ? '' : v);
  if (SKIN_CHOICES.includes(s)) return s;
  if (SKIN_ALIASES[s]) return SKIN_ALIASES[s];
  return '';
}

function resolveSkin(choice) {
  const c = normSkinId(choice) || RANDOM_SKIN;
  if (c === RANDOM_SKIN) return SKIN_IDS[Math.floor(Math.random() * SKIN_IDS.length)];
  return c;
}

function skinNameOf(choice) {
  const c = normSkinId(choice) || RANDOM_SKIN;
  if (c === RANDOM_SKIN) return '随机五行';
  return (SKINS.find((s) => s.id === c) || SKINS[0]).name;
}

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normDir(d) {
  if (!d) return null;
  if (typeof d === 'string') {
    const key = d.toLowerCase();
    if (DIRS[key]) return { ...DIRS[key] };
    const parts = key.split(',').map(Number);
    if (parts.length === 2) return normDir({ x: parts[0], y: parts[1] });
    return null;
  }
  const x = Number(d.x);
  const y = Number(d.y);
  if ((x === 0 || x === 1 || x === -1) && (y === 0 || y === 1 || y === -1) && Math.abs(x) + Math.abs(y) === 1) {
    return { x, y };
  }
  return null;
}

class SnakeGame {
  constructor(cfg = {}) {
    this.kind = 'snake';
    const size = Math.max(9, Math.min(31, Number(cfg.size) || 19));
    this.cols = size;
    this.rows = size;
    this.size = size;
    this.wrap = cfg.wrap ? 1 : 0;
    this.skinChoice = normSkinId(cfg.skin) || RANDOM_SKIN;
    // 每次创建引擎（进入房间 / 重开）都重新随机：随机五行保证同房双方看到同一套皮肤
    this.skin = resolveSkin(this.skinChoice);
    this.speedMs = Number(cfg.speedMs) || DEFAULT_SPEED_MS;
    this.tickMs = this.speedMs;
    const seed = Number.isFinite(Number(cfg.rngSeed)) ? Number(cfg.rngSeed) : ((Date.now() & 0x7fffffff) ^ Math.floor(Math.random() * 1e9));
    this._rng = mulberry32(seed);
    // 两方开局位置错开：青蛇在棋盘上三分之一处向右，橙蛇在下三分之一处向左，
    // 不再同排相对（旧版同处中线会立刻迎头相撞）。
    const row1 = Math.max(1, Math.floor(this.rows / 3));
    const row2 = Math.max(row1 + 1, Math.min(this.rows - 2, this.rows - 1 - row1));
    const len = Math.max(2, Math.min(3, Math.floor(this.cols / 4)));
    const b1 = [];
    for (let i = len; i >= 0; i--) b1.push({ x: i, y: row1 });
    const b2 = [];
    // 橙蛇朝左：蛇头在左侧，身体向右延伸（位于下三分之一行）
    for (let i = 0; i <= len; i++) b2.push({ x: this.cols - 1 - len + i, y: row2 });
    this.snakes = [
      { color: 'cyan', dir: { x: 1, y: 0 }, nextDir: { x: 1, y: 0 }, alive: true, score: 0, body: b1 },
      { color: 'orange', dir: { x: -1, y: 0 }, nextDir: { x: -1, y: 0 }, alive: true, score: 0, body: b2 },
    ];
    this.food = null;
    this._spawnFood();
    this.current = 0;
    this.firstPlayer = 0;
    this.winner = 0;
    this.winnerReason = '';
    this.winLine = [];
    this.lastMove = null;
    this.moveCount = 0;
    this.eatSeq = 0;
    this.lastEat = null;
    this.winType = null;
  }

  _occupied() {
    const set = new Set();
    for (const s of this.snakes) for (const c of s.body) set.add(c.x + ',' + c.y);
    return set;
  }

  _spawnFood() {
    const occ = this._occupied();
    const free = [];
    for (let y = 0; y < this.rows; y++) {
      for (let x = 0; x < this.cols; x++) {
        if (!occ.has(x + ',' + y)) free.push({ x, y });
      }
    }
    if (!free.length) {
      this.food = null;
      return;
    }
    this.food = free[Math.floor(this._rng() * free.length)];
  }

  _wrapCell(x, y) {
    if (this.wrap) {
      return { x: ((x % this.cols) + this.cols) % this.cols, y: ((y % this.rows) + this.rows) % this.rows, out: false };
    }
    const out = x < 0 || y < 0 || x >= this.cols || y >= this.rows;
    return { x, y, out };
  }

  move(player, mv) {
    if (this.winner) return { ok: false, error: '对局已结束' };
    const idx = player === 1 ? 0 : player === 2 ? 1 : -1;
    if (idx < 0) return { ok: false, error: '无效的玩家' };
    const s = this.snakes[idx];
    if (!s.alive) return { ok: false, error: '你的蛇已出局' };
    const dir = normDir(mv && (mv.dir !== undefined ? mv.dir : mv));
    if (!dir) return { ok: false, error: '无效的方向' };
    if (dir.x === -s.dir.x && dir.y === -s.dir.y) return { ok: false, error: '不能直接掉头' };
    s.nextDir = dir;
    return { ok: true, dir };
  }

  tick() {
    if (this.winner) return { ok: false, error: '对局已结束' };
    this.moveCount++;
    const snakes = this.snakes;
    const deaths = [null, null];

    // 1) 应用方向
    for (const s of snakes) {
      if (!s.alive) continue;
      if (!(s.nextDir.x === -s.dir.x && s.nextDir.y === -s.dir.y)) s.dir = { ...s.nextDir };
    }

    // 2) 计算新蛇头 + 撞墙
    const heads = [null, null];
    for (let i = 0; i < 2; i++) {
      const s = snakes[i];
      if (!s.alive) continue;
      const head = s.body[0];
      const cell = this._wrapCell(head.x + s.dir.x, head.y + s.dir.y);
      if (cell.out) {
        deaths[i] = 'wall';
      } else {
        heads[i] = { x: cell.x, y: cell.y };
      }
    }

    // 3) 蛇头相撞
    if (heads[0] && heads[1] && heads[0].x === heads[1].x && heads[0].y === heads[1].y) {
      deaths[0] = deaths[0] || 'headon';
      deaths[1] = deaths[1] || 'headon';
    }

    // 4) 撞身体（自己或对手，尾格在下一步会移开，不算碰撞）
    const bodyHas = (si, cell) => {
      const b = snakes[si].body;
      const limit = snakes[si].alive && !deaths[si] ? b.length - 1 : b.length;
      for (let k = 0; k < limit; k++) {
        if (b[k].x === cell.x && b[k].y === cell.y) return true;
      }
      return false;
    };
    for (let i = 0; i < 2; i++) {
      if (!heads[i] || deaths[i]) continue;
      if (bodyHas(i, heads[i])) {
        deaths[i] = 'self';
        continue;
      }
      const j = 1 - i;
      if (snakes[j].alive && heads[j] && bodyHas(j, heads[i])) deaths[i] = 'body';
    }

    // 5) 应用移动与进食
    let ate = false;
    for (let i = 0; i < 2; i++) {
      const s = snakes[i];
      if (!s.alive) continue;
      if (deaths[i]) {
        s.alive = false;
        continue;
      }
      const nh = heads[i];
      const eat = this.food && nh.x === this.food.x && nh.y === this.food.y;
      s.body.unshift(nh);
      if (eat) {
        s.score++;
        this.eatSeq++;
        this.lastEat = { player: i + 1, x: nh.x, y: nh.y, score: s.score, seq: this.eatSeq };
        ate = true;
      } else {
        s.body.pop();
      }
    }
    if (ate) this._spawnFood();

    // 6) 判定
    const alive0 = snakes[0].alive;
    const alive1 = snakes[1].alive;
    if (!alive0 && !alive1) {
      this.winner = 3;
      this.winType = deaths[0] === 'headon' && deaths[1] === 'headon' ? 'headon' : 'both';
      this.winnerReason = this.winType === 'headon' ? '迎头相撞 · 双方同时出局' : '双方同时出局 · 平局';
      this.current = 0;
    } else if (!alive0 || !alive1) {
      const deadIdx = alive0 ? 1 : 0;
      const winIdx = 1 - deadIdx;
      this.winner = winIdx + 1;
      this.winType = deaths[deadIdx] || 'wall';
      this.winnerReason = `${SEATS[winIdx]}获胜 · ${SEATS[deadIdx]}${REASONS[this.winType] || '出局'}`;
      this.current = 0;
    }
    return { ok: true, winner: this.winner };
  }

  snapshot() {
    return {
      kind: 'snake',
      cols: this.cols,
      rows: this.rows,
      size: this.size,
      current: this.current,
      firstPlayer: this.firstPlayer,
      winner: this.winner,
      winnerReason: this.winnerReason,
      winType: this.winType,
      moveCount: this.moveCount,
      lastMove: null,
      winLine: [],
      wrap: this.wrap,
      skin: this.skin,
      skinChoice: this.skinChoice,
      speedMs: this.speedMs,
      tickMs: this.tickMs,
      eatSeq: this.eatSeq,
      lastEat: this.lastEat ? { ...this.lastEat } : null,
      food: this.food ? { x: this.food.x, y: this.food.y } : null,
      snakes: this.snakes.map((s) => ({
        color: s.color,
        dir: { x: s.dir.x, y: s.dir.y },
        dirName: DIR_NAMES[s.dir.x + ',' + s.dir.y] || '',
        nextDir: { x: s.nextDir.x, y: s.nextDir.y },
        alive: s.alive,
        score: s.score,
        body: s.body.map((c) => ({ x: c.x, y: c.y })),
      })),
    };
  }
}

const def = {
  id: 'snake',
  name: '双人贪吃蛇',
  family: 'realtime',
  familyName: '实时对战',
  view: 'snake',
  tagline: '实时 tick · 吃果生长 · 活到最后',
  desc: '两条蛇在同一张棋盘上实时游走，吃果实变长；撞墙、撞到自己或撞上对手即出局，活到最后的一方获胜。',
  tags: ['实时', '反应', '双人'],
  seatNames: ['青蛇', '橙蛇'],
  fields: [
    {
      key: 'size',
      label: '棋盘尺寸',
      type: 'select',
      options: [
        { id: 13, name: '13 × 13（紧凑）' },
        { id: 17, name: '17 × 17（标准）' },
        { id: 19, name: '19 × 19（经典）' },
        { id: 21, name: '21 × 21（宽阔）' },
      ],
    },
    {
      key: 'speedMs',
      label: '推进节奏（每步毫秒）',
      type: 'select',
      options: [
        { id: 100, name: '100ms · 极速' },
        { id: 130, name: '130ms · 偏快' },
        { id: 150, name: '150ms · 标准' },
        { id: 200, name: '200ms · 休闲（默认）' },
        { id: 260, name: '260ms · 慢速' },
        { id: 320, name: '320ms · 悠闲' },
        { id: 400, name: '400ms · 漫步' },
      ],
    },
    {
      key: 'wrap',
      label: '边界规则',
      type: 'select',
      options: [
        { id: 0, name: '撞墙出局（经典）' },
        { id: 1, name: '穿墙模式（环绕）' },
      ],
    },
    {
      key: 'skin',
      label: '默认皮肤（玩家可在房间内自行覆盖）',
      type: 'select',
      options: SKIN_CHOICES.map((id) => ({ id, name: id === RANDOM_SKIN ? '随机五行（每次进入随机）' : skinNameOf(id) })),
    },
  ],
  skins: SKINS,
  presets: [
    { id: 'classic', name: '经典 19×19 · 200ms · 撞墙 · 随机五行', cfg: { size: 19, speedMs: 200, wrap: 0, skin: 'random' } },
    { id: 'fast', name: '极速 17×17 · 100ms · 撞墙 · 金', cfg: { size: 17, speedMs: 100, wrap: 0, skin: 'jin' } },
    { id: 'wrap', name: '穿墙 19×19 · 160ms · 环绕 · 水', cfg: { size: 19, speedMs: 160, wrap: 1, skin: 'shui' } },
    { id: 'chill', name: '休闲 21×21 · 260ms · 穿墙 · 木', cfg: { size: 21, speedMs: 260, wrap: 1, skin: 'mu' } },
    { id: 'lava', name: '赤焰 17×17 · 130ms · 撞墙 · 火', cfg: { size: 17, speedMs: 130, wrap: 0, skin: 'huo' } },
    { id: 'earth', name: '磐岩 19×19 · 200ms · 撞墙 · 土', cfg: { size: 19, speedMs: 200, wrap: 0, skin: 'tu' } },
  ],
  defaults: { size: 19, speedMs: DEFAULT_SPEED_MS, wrap: 0, skin: 'random' },
  sanitize(input, base) {
    const b = { ...def.defaults, ...(base && typeof base === 'object' ? base : {}) };
    const src = input && typeof input === 'object' ? input : {};
    const sizes = [13, 17, 19, 21];
    const speeds = [100, 130, 150, 160, 200, 220, 260, 320, 400];
    const size = Number(src.size);
    const speedMs = Number(src.speedMs);
    const wrap = Number(src.wrap);
    const skin = normSkinId(src.skin) || normSkinId(b.skin) || def.defaults.skin;
    return {
      size: sizes.includes(size) ? size : b.size,
      speedMs: speeds.includes(speedMs) ? speedMs : b.speedMs,
      wrap: wrap === 0 ? 0 : wrap === 1 ? 1 : b.wrap ? 1 : 0,
      skin,
    };
  },
  describe(cfg) {
    const skinName = skinNameOf(cfg && cfg.skin);
    return `${cfg.size}×${cfg.size} 棋盘 · ${cfg.speedMs}ms/步 · ${cfg.wrap ? '可穿墙环绕' : '撞墙出局'} · ${skinName}皮肤 · 吃果生长`;
  },
  createEngine(cfg) {
    return new SnakeGame(cfg);
  },
  tickMs(cfg) {
    return Number(cfg.speedMs) || DEFAULT_SPEED_MS;
  },
};

module.exports = { SnakeGame, def, normDir, SKINS, SKIN_IDS, SKIN_CHOICES, RANDOM_SKIN, SKIN_ALIASES, normSkinId, resolveSkin, skinNameOf, DEFAULT_SPEED_MS };
