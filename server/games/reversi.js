'use strict';

const { GridGame } = require('./grid');

const def = {
  id: 'reversi',
  name: '黑白棋',
  family: 'turn',
  familyName: '回合制',
  view: 'grid',
  tagline: '夹击翻转 · 终局数子',
  desc: '黑棋先行，在 8×8 棋盘上落子并夹击翻转对方棋子；一方无处可下时自动跳过，双方都无子可下时按棋子数判胜。',
  tags: ['翻转', '策略', '经典'],
  seatNames: ['黑棋', '白棋'],
  fields: [
    {
      key: 'size',
      label: '棋盘边长',
      type: 'select',
      options: [
        { id: 6, name: '6 × 6（快节奏）' },
        { id: 8, name: '8 × 8（经典）' },
      ],
    },
    {
      key: 'firstPlayer',
      label: '先手方',
      type: 'select',
      options: [
        { id: 1, name: '黑棋先手' },
        { id: 2, name: '白棋先手' },
      ],
    },
    {
      key: 'turnSeconds',
      label: '每手限时（秒，0 为不限时）',
      type: 'select',
      options: [
        { id: 0, name: '不限时' },
        { id: 15, name: '15 秒' },
        { id: 30, name: '30 秒' },
        { id: 60, name: '60 秒' },
      ],
    },
  ],
  presets: [
    { id: 'classic', name: '经典 8×8 · 黑先', cfg: { size: 8, firstPlayer: 1, turnSeconds: 0 } },
    { id: 'blitz', name: '快棋 8×8 · 每手 15 秒', cfg: { size: 8, firstPlayer: 1, turnSeconds: 15 } },
    { id: 'mini', name: '迷你 6×6 · 白先', cfg: { size: 6, firstPlayer: 2, turnSeconds: 0 } },
  ],
  defaults: { size: 8, firstPlayer: 1, turnSeconds: 0 },
  sanitize(input, base) {
    const b = { ...def.defaults, ...(base && typeof base === 'object' ? base : {}) };
    const src = input && typeof input === 'object' ? input : {};
    const size = Number(src.size);
    const firstPlayer = Number(src.firstPlayer);
    const turnSeconds = Number(src.turnSeconds);
    return {
      size: [6, 8].includes(size) ? size : b.size,
      firstPlayer: [1, 2].includes(firstPlayer) ? firstPlayer : b.firstPlayer === 2 ? 2 : 1,
      turnSeconds: [0, 15, 30, 60].includes(turnSeconds) ? turnSeconds : b.turnSeconds,
    };
  },
  describe(cfg) {
    const first = cfg.firstPlayer === 2 ? '白棋先手' : '黑棋先手';
    const timer = cfg.turnSeconds > 0 ? ` · 每手 ${cfg.turnSeconds} 秒` : ' · 不限时';
    return `${cfg.size}×${cfg.size} 棋盘 · 夹击翻转 · 终局数子 · ${first}${timer}`;
  },
  createEngine(cfg) {
    return new GridGame({
      cols: cfg.size,
      rows: cfg.size,
      winLength: 0,
      variant: 'reversi',
      firstPlayer: cfg.firstPlayer,
    });
  },
};

module.exports = def;
