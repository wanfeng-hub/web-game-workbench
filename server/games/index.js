'use strict';

/**
 * 游戏插件注册表
 * 每个插件导出定义 def：
 *  id/name/family/familyName/view/tagline/desc/tags/seatNames/fields/presets/defaults/
 *  sanitize(input, base)/describe(cfg)/createEngine(cfg)/tickMs?(cfg)
 *
 * 新增一种玩法：新建 server/games/<id>.js 并在此注册，房间/监控/创作区/渲染自动适配。
 */

const { GridGame } = require('./grid');
const reversi = require('./reversi');
const snake = require('./snake').def;

const DEFAULT_ID = 'gomoku';

function commonTurnFields({ sizeOptions, winOptions, seats, turnOptions }) {
  const turnSeconds = turnOptions || [
    { id: 0, name: '不限时' },
    { id: 15, name: '15 秒（超时自动落子）' },
    { id: 30, name: '30 秒（超时自动落子）' },
    { id: 60, name: '60 秒（超时自动落子）' },
  ];
  return [
    { key: 'size', label: '棋盘边长', type: 'select', options: sizeOptions },
    { key: 'winLength', label: '连子数（获胜所需）', type: 'select', options: winOptions },
    {
      key: 'firstPlayer',
      label: '先手方',
      type: 'select',
      options: [
        { id: 1, name: `${seats[0]}先手` },
        { id: 2, name: `${seats[1]}先手` },
      ],
    },
    {
      key: 'turnSeconds',
      label: '每手限时（秒，0 为不限时）',
      type: 'select',
      options: turnSeconds,
    },
  ];
}

function pickNum(v, allowed, fallback) {
  const n = Number(v);
  return allowed.includes(n) ? n : fallback;
}

const gomoku = {
  id: 'gomoku',
  name: '五子棋',
  family: 'turn',
  familyName: '回合制',
  view: 'grid',
  tagline: '经典 15×15 · 五连获胜',
  desc: '双方轮流在棋盘交叉点落子，先在横、竖、斜任意方向连成指定子数的一方获胜。',
  tags: ['经典', '连子', '对弈'],
  seatNames: ['黑棋', '白棋'],
  fields: commonTurnFields({
    sizeOptions: [
      { id: 13, name: '13 × 13（快局）' },
      { id: 15, name: '15 × 15（标准）' },
      { id: 19, name: '19 × 19（大棋盘）' },
    ],
    winOptions: [
      { id: 4, name: '4 连（速胜）' },
      { id: 5, name: '5 连（标准）' },
      { id: 6, name: '6 连（进阶）' },
    ],
    seats: ['黑棋', '白棋'],
  }),
  presets: [
    { id: 'classic', name: '经典 15×15 · 5 连 · 黑先', cfg: { size: 15, winLength: 5, firstPlayer: 1, turnSeconds: 0 } },
    { id: 'blitz', name: '快棋 15×15 · 5 连 · 每手 30 秒', cfg: { size: 15, winLength: 5, firstPlayer: 1, turnSeconds: 30 } },
    { id: 'rapid4', name: '速胜 13×13 · 4 连', cfg: { size: 13, winLength: 4, firstPlayer: 1, turnSeconds: 0 } },
    { id: 'big', name: '大棋盘 19×19 · 5 连', cfg: { size: 19, winLength: 5, firstPlayer: 1, turnSeconds: 0 } },
  ],
  defaults: { size: 15, winLength: 5, firstPlayer: 1, turnSeconds: 0 },
  sanitize(input, base) {
    const b = { ...gomoku.defaults, ...(base && typeof base === 'object' ? base : {}) };
    const src = input && typeof input === 'object' ? input : {};
    return {
      size: pickNum(src.size, [13, 15, 19], b.size),
      winLength: pickNum(src.winLength, [4, 5, 6], b.winLength),
      firstPlayer: pickNum(src.firstPlayer, [1, 2], b.firstPlayer),
      turnSeconds: pickNum(src.turnSeconds, [0, 15, 30, 60], b.turnSeconds),
    };
  },
  describe(cfg) {
    const first = cfg.firstPlayer === 2 ? '白棋先手' : '黑棋先手';
    const timer = cfg.turnSeconds > 0 ? ` · 每手 ${cfg.turnSeconds} 秒` : ' · 不限时';
    return `${cfg.size}×${cfg.size} 棋盘 · ${cfg.winLength} 连获胜 · ${first}${timer}`;
  },
  createEngine(cfg) {
    return new GridGame({
      cols: cfg.size,
      rows: cfg.size,
      winLength: cfg.winLength,
      gravity: false,
      firstPlayer: cfg.firstPlayer,
    });
  },
};

const connect4 = {
  id: 'connect4',
  name: '四子棋',
  family: 'turn',
  familyName: '回合制',
  view: 'grid',
  tagline: '重力投放 · 四连获胜',
  desc: '双方轮流选择一列投放棋子，棋子落在该列最低空位；先在横、竖、斜方向连成四子的一方获胜。',
  tags: ['重力', '连子', '四连'],
  seatNames: ['红方', '黄方'],
  fields: [
    {
      key: 'cols',
      label: '列数',
      type: 'select',
      options: [
        { id: 6, name: '6 列' },
        { id: 7, name: '7 列（标准）' },
        { id: 8, name: '8 列' },
      ],
    },
    {
      key: 'rows',
      label: '行数',
      type: 'select',
      options: [
        { id: 6, name: '6 行（标准）' },
        { id: 7, name: '7 行' },
      ],
    },
    {
      key: 'winLength',
      label: '连子数（获胜所需）',
      type: 'select',
      options: [
        { id: 4, name: '4 连（标准）' },
        { id: 5, name: '5 连（进阶）' },
      ],
    },
    {
      key: 'firstPlayer',
      label: '先手方',
      type: 'select',
      options: [
        { id: 1, name: '红方先手' },
        { id: 2, name: '黄方先手' },
      ],
    },
    {
      key: 'turnSeconds',
      label: '每手限时（秒，0 为不限时）',
      type: 'select',
      options: [
        { id: 0, name: '不限时' },
        { id: 15, name: '15 秒（超时自动落子）' },
        { id: 30, name: '30 秒（超时自动落子）' },
        { id: 60, name: '60 秒（超时自动落子）' },
      ],
    },
  ],
  presets: [
    { id: 'classic', name: '经典 7×6 · 4 连 · 红先', cfg: { cols: 7, rows: 6, winLength: 4, firstPlayer: 1, turnSeconds: 0 } },
    { id: 'wide', name: '宽盘 8×6 · 4 连', cfg: { cols: 8, rows: 6, winLength: 4, firstPlayer: 1, turnSeconds: 0 } },
    { id: 'tall', name: '高盘 7×7 · 4 连', cfg: { cols: 7, rows: 7, winLength: 4, firstPlayer: 1, turnSeconds: 0 } },
    { id: 'five', name: '五连 8×7 · 5 连', cfg: { cols: 8, rows: 7, winLength: 5, firstPlayer: 1, turnSeconds: 0 } },
  ],
  defaults: { cols: 7, rows: 6, winLength: 4, firstPlayer: 1, turnSeconds: 0 },
  sanitize(input, base) {
    const b = { ...connect4.defaults, ...(base && typeof base === 'object' ? base : {}) };
    const src = input && typeof input === 'object' ? input : {};
    return {
      cols: pickNum(src.cols, [6, 7, 8], b.cols),
      rows: pickNum(src.rows, [6, 7], b.rows),
      winLength: pickNum(src.winLength, [4, 5], b.winLength),
      firstPlayer: pickNum(src.firstPlayer, [1, 2], b.firstPlayer),
      turnSeconds: pickNum(src.turnSeconds, [0, 15, 30, 60], b.turnSeconds),
    };
  },
  describe(cfg) {
    const first = cfg.firstPlayer === 2 ? '黄方先手' : '红方先手';
    const timer = cfg.turnSeconds > 0 ? ` · 每手 ${cfg.turnSeconds} 秒` : ' · 不限时';
    return `${cfg.cols}×${cfg.rows} 下落式棋盘 · ${cfg.winLength} 连获胜 · ${first}${timer}`;
  },
  createEngine(cfg) {
    return new GridGame({
      cols: cfg.cols,
      rows: cfg.rows,
      winLength: cfg.winLength,
      gravity: true,
      firstPlayer: cfg.firstPlayer,
    });
  },
};

const tictactoe = {
  id: 'tictactoe',
  name: '井字棋',
  family: 'turn',
  familyName: '回合制',
  view: 'grid',
  tagline: '3×3 快棋 · 三连获胜',
  desc: '双方轮流在方格内落子，先在横、竖、斜方向连成指定子数的一方获胜；棋盘下满未分胜负为平局。',
  tags: ['快节奏', '入门', '连子'],
  seatNames: ['叉方', '圈方'],
  fields: commonTurnFields({
    sizeOptions: [
      { id: 3, name: '3 × 3（经典）' },
      { id: 4, name: '4 × 4（扩展）' },
    ],
    winOptions: [
      { id: 3, name: '3 连' },
      { id: 4, name: '4 连' },
    ],
    seats: ['叉方', '圈方'],
    turnOptions: [
      { id: 0, name: '不限时' },
      { id: 15, name: '15 秒（超时自动落子）' },
      { id: 30, name: '30 秒（超时自动落子）' },
    ],
  }),
  presets: [
    { id: 'classic', name: '经典 3×3 · 3 连', cfg: { size: 3, winLength: 3, firstPlayer: 1, turnSeconds: 0 } },
    { id: 'big', name: '扩展 4×4 · 4 连', cfg: { size: 4, winLength: 4, firstPlayer: 1, turnSeconds: 0 } },
    { id: 'quick', name: '扩展 4×4 · 3 连快棋', cfg: { size: 4, winLength: 3, firstPlayer: 1, turnSeconds: 15 } },
  ],
  defaults: { size: 3, winLength: 3, firstPlayer: 1, turnSeconds: 0 },
  sanitize(input, base) {
    const b = { ...tictactoe.defaults, ...(base && typeof base === 'object' ? base : {}) };
    const src = input && typeof input === 'object' ? input : {};
    return {
      size: pickNum(src.size, [3, 4], b.size),
      winLength: pickNum(src.winLength, [3, 4], b.winLength),
      firstPlayer: pickNum(src.firstPlayer, [1, 2], b.firstPlayer),
      turnSeconds: pickNum(src.turnSeconds, [0, 15, 30], b.turnSeconds),
    };
  },
  describe(cfg) {
    const first = cfg.firstPlayer === 2 ? '圈方先手' : '叉方先手';
    const timer = cfg.turnSeconds > 0 ? ` · 每手 ${cfg.turnSeconds} 秒` : ' · 不限时';
    return `${cfg.size}×${cfg.size} 棋盘 · ${cfg.winLength} 连获胜 · ${first}${timer}`;
  },
  createEngine(cfg) {
    return new GridGame({
      cols: cfg.size,
      rows: cfg.size,
      winLength: cfg.winLength,
      gravity: false,
      firstPlayer: cfg.firstPlayer,
    });
  },
};

const defs = [gomoku, connect4, tictactoe, reversi, snake];
const byId = new Map(defs.map((d) => [d.id, d]));

function listIds() {
  return defs.map((d) => d.id);
}

function getDef(id) {
  return byId.get(String(id || '')) || null;
}

function requireDef(id) {
  const def = getDef(id);
  if (!def) throw new Error(`未知的游戏类型：${id}`);
  return def;
}

function sanitizeCfg(id, input, base) {
  const def = requireDef(id);
  return def.sanitize(input && typeof input === 'object' ? input : {}, base || def.defaults);
}

function engineFor(id, cfg) {
  const def = requireDef(id);
  return def.createEngine(cfg);
}

function catalog() {
  return defs.map((d) => ({
    id: d.id,
    name: d.name,
    family: d.family,
    familyName: d.familyName,
    view: d.view,
    tagline: d.tagline,
    desc: d.desc,
    tags: d.tags.slice(),
    seatNames: d.seatNames.slice(),
    fields: JSON.parse(JSON.stringify(d.fields)),
    presets: JSON.parse(JSON.stringify(d.presets)),
    skins: d.skins ? JSON.parse(JSON.stringify(d.skins)) : [],
    defaults: { ...d.defaults },
    summary: d.describe(d.defaults),
  }));
}

module.exports = {
  DEFAULT_ID,
  defs,
  getDef,
  requireDef,
  listIds,
  sanitizeCfg,
  engineFor,
  catalog,
};
