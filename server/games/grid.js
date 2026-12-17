'use strict';

/**
 * 通用网格引擎（回合制）
 * 支持：五子棋 / 四子棋（gravity 重力投放）/ 井字棋 / 黑白棋（variant: 'reversi'）
 * 规则与胜负判定全部在服务端完成。
 */

const DIRS = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

const FLIP_DIRS = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
];

class GridGame {
  constructor(cfg = {}) {
    this.kind = 'grid';
    this.variant = cfg.variant === 'reversi' ? 'reversi' : 'standard';
    this.cols = Math.max(2, Math.min(30, Number(cfg.cols) || 3));
    this.rows = Math.max(2, Math.min(30, Number(cfg.rows) || 3));
    this.winLength = Math.max(2, Math.min(10, Number(cfg.winLength) || 3));
    this.gravity = !!cfg.gravity;
    this.firstPlayer = cfg.firstPlayer === 2 ? 2 : 1;
    this.current = this.firstPlayer;
    this.winner = 0; // 0 未分 / 1 / 2 / 3 平局
    this.winnerReason = '';
    this.moveCount = 0;
    this.lastMove = null;
    this.winLine = [];
    this.board = Array.from({ length: this.rows }, () => Array(this.cols).fill(0));
    this.size = this.cols === this.rows ? this.cols : 0;
    this.passed = 0;

    if (this.variant === 'reversi') {
      this.winLength = 0;
      this.gravity = false;
      const cx = Math.floor(this.cols / 2);
      const cy = Math.floor(this.rows / 2);
      // 黑棋（1）先手：中心斜对角布置
      this.board[cy - 1][cx - 1] = 1;
      this.board[cy][cx] = 1;
      this.board[cy - 1][cx] = 2;
      this.board[cy][cx - 1] = 2;
      this.current = 1;
      this.firstPlayer = 1;
    }
    this.counts = this._counts();
    this.legal = this.variant === 'reversi' ? this.legalMoves(this.current) : [];
  }

  _counts() {
    let a = 0;
    let b = 0;
    for (let y = 0; y < this.rows; y++) {
      for (let x = 0; x < this.cols; x++) {
        if (this.board[y][x] === 1) a++;
        else if (this.board[y][x] === 2) b++;
      }
    }
    return { 1: a, 2: b };
  }

  _inBounds(x, y) {
    return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < this.cols && y >= 0 && y < this.rows;
  }

  _emptyCells() {
    const out = [];
    for (let y = 0; y < this.rows; y++) {
      for (let x = 0; x < this.cols; x++) {
        if (this.board[y][x] === 0) out.push({ x, y });
      }
    }
    return out;
  }

  /** 黑白棋：player 在 (x,y) 落子可翻转的对方棋子坐标 */
  _flips(player, x, y) {
    if (!this._inBounds(x, y) || this.board[y][x] !== 0) return [];
    const opp = player === 1 ? 2 : 1;
    const flips = [];
    for (const [dx, dy] of FLIP_DIRS) {
      const line = [];
      let nx = x + dx;
      let ny = y + dy;
      while (this._inBounds(nx, ny) && this.board[ny][nx] === opp) {
        line.push({ x: nx, y: ny });
        nx += dx;
        ny += dy;
      }
      if (line.length && this._inBounds(nx, ny) && this.board[ny][nx] === player) {
        flips.push(...line);
      }
    }
    return flips;
  }

  legalMoves(player) {
    const out = [];
    for (let y = 0; y < this.rows; y++) {
      for (let x = 0; x < this.cols; x++) {
        if (this.board[y][x] !== 0) continue;
        if (this._flips(player, x, y).length) out.push({ x, y });
      }
    }
    return out;
  }

  _gridLegal(player) {
    // 供测试与自动落子使用的可行位置
    if (this.gravity) {
      const cols = [];
      for (let x = 0; x < this.cols; x++) {
        if (this.board[0][x] === 0) cols.push({ x });
      }
      return cols;
    }
    return this._emptyCells();
  }

  _collectLine(x, y, dx, dy, player) {
    const cells = [{ x, y }];
    let nx = x + dx;
    let ny = y + dy;
    while (this._inBounds(nx, ny) && this.board[ny][nx] === player) {
      cells.push({ x: nx, y: ny });
      nx += dx;
      ny += dy;
    }
    nx = x - dx;
    ny = y - dy;
    while (this._inBounds(nx, ny) && this.board[ny][nx] === player) {
      cells.unshift({ x: nx, y: ny });
      nx -= dx;
      ny -= dy;
    }
    return cells;
  }

  move(player, mv) {
    if (this.winner) return { ok: false, error: '对局已结束' };
    if (player !== 1 && player !== 2) return { ok: false, error: '无效的玩家' };
    if (player !== this.current) return { ok: false, error: '还没轮到你落子' };
    if (!mv || typeof mv !== 'object') return { ok: false, error: '落子参数无效' };

    if (this.variant === 'reversi') {
      const x = Number(mv.x);
      const y = Number(mv.y);
      if (!this._inBounds(x, y)) return { ok: false, error: '落子超出棋盘' };
      if (this.board[y][x] !== 0) return { ok: false, error: '该位置已有棋子' };
      const flips = this._flips(player, x, y);
      if (!flips.length) return { ok: false, error: '此处无法夹击翻转对方棋子' };
      this.board[y][x] = player;
      for (const c of flips) this.board[c.y][c.x] = player;
      this.moveCount++;
      this.lastMove = { x, y, player };
      this.counts = this._counts();
      this.winLine = [];
      const opp = player === 1 ? 2 : 1;
      const oppMoves = this.legalMoves(opp);
      if (oppMoves.length === 0) {
        const myMoves = this.legalMoves(player);
        if (myMoves.length === 0) {
          this._finishReversi();
        } else {
          // 对方无处可下，自动跳过
          this.current = player;
          this.passed = 1;
          this.legal = myMoves;
          return { ok: true, passed: opp };
        }
      } else {
        this.current = opp;
        this.passed = 0;
        this.legal = oppMoves;
        return { ok: true };
      }
      return { ok: true };
    }

    // 标准网格（五子棋 / 四子棋 / 井字棋）
    let x = Number(mv.x);
    let y = Number(mv.y);
    if (!Number.isInteger(x) || x < 0 || x >= this.cols) return { ok: false, error: '落子超出棋盘' };
    if (this.gravity) {
      let dropY = -1;
      for (let yy = this.rows - 1; yy >= 0; yy--) {
        if (this.board[yy][x] === 0) {
          dropY = yy;
          break;
        }
      }
      if (dropY < 0) return { ok: false, error: '该列已满' };
      y = dropY;
    } else {
      if (!Number.isInteger(y) || y < 0 || y >= this.rows) return { ok: false, error: '落子超出棋盘' };
      if (this.board[y][x] !== 0) return { ok: false, error: '该位置已有棋子' };
    }

    this.board[y][x] = player;
    this.moveCount++;
    this.lastMove = { x, y, player };
    this.counts = this._counts();
    this.legal = [];

    // 判胜
    let best = null;
    for (const [dx, dy] of DIRS) {
      const line = this._collectLine(x, y, dx, dy, player);
      if (line.length >= this.winLength && (!best || line.length > best.length)) best = line;
    }
    if (best) {
      this.winner = player;
      this.winLine = best;
      const seat = player === 1 ? '先手' : '后手';
      this.winnerReason = `${seat}凑成 ${this.winLength} 连`;
      return { ok: true, win: true };
    }
    if (this._emptyCells().length === 0) {
      this.winner = 3;
      this.winnerReason = '平局 · 棋盘已满';
      return { ok: true, draw: true };
    }
    this.current = player === 1 ? 2 : 1;
    return { ok: true };
  }

  _finishReversi() {
    const c = this.counts;
    if (c[1] === c[2]) {
      this.winner = 3;
      this.winnerReason = `终局数子 · 双方 ${c[1]} : ${c[2]} 平局`;
    } else {
      this.winner = c[1] > c[2] ? 1 : 2;
      this.winnerReason = `终局数子 · 黑棋 ${c[1]} : 白棋 ${c[2]}`;
    }
    this.current = 0;
    this.legal = [];
    this.passed = 0;
  }

  snapshot() {
    return {
      kind: 'grid',
      variant: this.variant,
      cols: this.cols,
      rows: this.rows,
      size: this.size,
      winLength: this.winLength,
      gravity: this.gravity,
      firstPlayer: this.firstPlayer,
      current: this.current,
      winner: this.winner,
      winnerReason: this.winnerReason,
      moveCount: this.moveCount,
      lastMove: this.lastMove ? { ...this.lastMove } : null,
      winLine: this.winLine.map((c) => ({ x: c.x, y: c.y })),
      board: this.board.map((row) => row.slice()),
      counts: { 1: this.counts[1], 2: this.counts[2] },
      legal: this.legal.map((c) => ({ x: c.x, y: c.y })),
      passed: this.passed,
    };
  }
}

module.exports = { GridGame };
