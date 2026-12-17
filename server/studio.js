'use strict';

/**
 * 创作区状态管理
 * - 四层正式配置：art.current / music.bgm / music.sfx / fx.scheme / logic[gameId]
 * - 草稿池只在内存（上限 160，先进先出），重启后未采用的候选失效
 * - 正式配置写入 data/studio.json（.gitignore 已忽略，自动更新不会覆盖）
 */

const fs = require('fs');
const path = require('path');
const generator = require('./generator');
const games = require('./games');

const POOL_LIMIT = 160;

let state = null;
let draftPool = new Map();
let genSeq = 0;
let studioFile = null;
let persistEnabled = true;
let onChange = null;

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function defaultState() {
  const d = {
    revision: 1,
    genSeq: 0,
    art: { current: generator.defaultCandidate('art') },
    music: {
      bgm: generator.defaultCandidate('music'),
      sfx: generator.defaultCandidate('sfx'),
    },
    fx: { scheme: generator.defaultCandidate('fx') },
    logic: {},
  };
  for (const def of games.defs) d.logic[def.id] = { ...def.defaults };
  return d;
}

function validArt(c) {
  return !!(c && typeof c === 'object' && c.id && c.palette && Array.isArray(c.palette) && typeof c.svg === 'string');
}

function validMusic(c) {
  return !!(c && typeof c === 'object' && c.id && Array.isArray(c.notes) && c.notes.length && c.bpm);
}

function validSfx(c) {
  return !!(c && typeof c === 'object' && c.id && c.move && c.win && Array.isArray(c.win.notes));
}

function validFx(c) {
  return !!(c && typeof c === 'object' && c.id && c.scheme && c.scheme.move && c.scheme.win);
}

function normalizeLoaded(saved) {
  const base = defaultState();
  if (!saved || typeof saved !== 'object') return base;
  const out = base;
  out.revision = Number.isFinite(Number(saved.revision)) ? Math.max(1, Number(saved.revision)) : 1;
  out.genSeq = Number.isFinite(Number(saved.genSeq)) ? Math.max(0, Number(saved.genSeq)) : 0;
  if (saved.art && validArt(saved.art.current)) out.art.current = saved.art.current;
  if (saved.music && validMusic(saved.music.bgm)) out.music.bgm = saved.music.bgm;
  if (saved.music && validSfx(saved.music.sfx)) out.music.sfx = saved.music.sfx;
  if (saved.fx && validFx(saved.fx.scheme)) out.fx.scheme = saved.fx.scheme;

  // 底层逻辑按游戏分桶；兼容旧版扁平配置（迁移到五子棋）
  let savedLogic = saved.logic;
  if (savedLogic && typeof savedLogic === 'object') {
    const flatKeys = ['size', 'winLength', 'firstPlayer', 'turnSeconds', 'cols', 'rows'];
    const isFlat = flatKeys.some((k) => Object.prototype.hasOwnProperty.call(savedLogic, k));
    if (isFlat) {
      out.logic.gomoku = games.sanitizeCfg('gomoku', savedLogic, base.logic.gomoku);
    } else {
      for (const def of games.defs) {
        if (savedLogic[def.id] && typeof savedLogic[def.id] === 'object') {
          out.logic[def.id] = games.sanitizeCfg(def.id, savedLogic[def.id], base.logic[def.id]);
        }
      }
    }
  }
  return out;
}

function init(opts = {}) {
  persistEnabled = opts.persist !== undefined ? !!opts.persist : process.env.STUDIO_PERSIST !== '0';
  studioFile = opts.file || process.env.STUDIO_FILE || path.join(__dirname, '..', 'data', 'studio.json');
  onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
  draftPool = new Map();
  genSeq = 0;
  let loaded = null;
  if (persistEnabled) {
    try {
      if (fs.existsSync(studioFile)) loaded = JSON.parse(fs.readFileSync(studioFile, 'utf8'));
    } catch (e) {
      console.warn('[studio] 读取配置失败，使用默认配置：', e.message);
    }
  }
  state = normalizeLoaded(loaded);
  if (persistEnabled && !loaded) save();
  return getState();
}

function save() {
  if (!persistEnabled || !studioFile) return;
  try {
    fs.mkdirSync(path.dirname(studioFile), { recursive: true });
    fs.writeFileSync(studioFile, JSON.stringify(state, null, 2), 'utf8');
  } catch (e) {
    console.warn('[studio] 写入配置失败：', e.message);
  }
}

function emitChange() {
  if (onChange) {
    try {
      onChange(getState());
    } catch (e) {
      console.warn('[studio] onChange 回调失败：', e.message);
    }
  }
}

function getState() {
  const out = clone(state);
  out.summaries = {};
  for (const def of games.defs) {
    const cfg = def.sanitize((state.logic && state.logic[def.id]) || {}, def.defaults);
    out.summaries[def.id] = def.describe(cfg);
  }
  return out;
}

function addDraft(list) {
  for (const c of list) {
    draftPool.set(c.id, c);
    while (draftPool.size > POOL_LIMIT) {
      const first = draftPool.keys().next().value;
      draftPool.delete(first);
    }
  }
}

function generate(kind, opts = {}) {
  if (!generator.KINDS.includes(kind)) throw new Error(`未知的生成类型：${kind}`);
  genSeq++;
  const prompt = typeof opts.prompt === 'string' ? opts.prompt.slice(0, 80) : '';
  const seed = typeof opts.seed !== 'undefined' && opts.seed !== null && opts.seed !== '' ? String(opts.seed) : `g${genSeq}-${kind}${prompt ? '-' + prompt : ''}`;
  const count = opts.count;
  let candidates;
  try {
    candidates = generator.generate(kind, seed, count);
  } catch (e) {
    throw new Error(e.message || '生成失败');
  }
  // 防止与历史默认候选/池中候选 id 冲突
  for (const c of candidates) {
    if (draftPool.has(c.id) || c.id === state.art.current.id || c.id === state.music.bgm.id || c.id === state.music.sfx.id || c.id === state.fx.scheme.id) {
      c.id = `${c.id}-${genSeq}`;
    }
  }
  addDraft(candidates);
  state.genSeq = genSeq;
  save();
  return candidates;
}

function apply(category, id) {
  const c = draftPool.get(String(id || ''));
  if (!c) {
    return { ok: false, error: '候选不存在或已过期，请重新生成' };
  }
  if (category === 'art') {
    if (c.kind !== 'art') return { ok: false, error: '候选类型不匹配：需要美术资源' };
    state.art.current = c;
  } else if (category === 'music' || category === 'bgm') {
    if (c.kind !== 'music') return { ok: false, error: '候选类型不匹配：需要配乐' };
    state.music.bgm = c;
  } else if (category === 'sfx') {
    if (c.kind !== 'sfx') return { ok: false, error: '候选类型不匹配：需要音效' };
    state.music.sfx = c;
  } else if (category === 'fx') {
    if (c.kind !== 'fx') return { ok: false, error: '候选类型不匹配：需要特效方案' };
    state.fx.scheme = c;
  } else {
    return { ok: false, error: `未知的创作分类：${category}` };
  }
  state.revision++;
  save();
  emitChange();
  return { ok: true, category: category === 'bgm' ? 'music' : category, current: clone(c), state: getState() };
}

function reset(category, game) {
  const cat = category || 'all';
  const base = defaultState();
  if (cat === 'art') {
    state.art.current = base.art.current;
  } else if (cat === 'music' || cat === 'bgm') {
    state.music.bgm = base.music.bgm;
  } else if (cat === 'sfx') {
    state.music.sfx = base.music.sfx;
  } else if (cat === 'fx') {
    state.fx.scheme = base.fx.scheme;
  } else if (cat === 'logic') {
    if (game && game !== 'all') {
      const def = games.getDef(game);
      if (!def) return { ok: false, error: `未知的游戏类型：${game}` };
      state.logic[def.id] = { ...def.defaults };
    } else {
      for (const def of games.defs) state.logic[def.id] = { ...def.defaults };
    }
  } else if (cat === 'all') {
    state.art.current = base.art.current;
    state.music.bgm = base.music.bgm;
    state.music.sfx = base.music.sfx;
    state.fx.scheme = base.fx.scheme;
    state.logic = base.logic;
  } else {
    return { ok: false, error: `未知的创作分类：${cat}` };
  }
  state.revision++;
  save();
  emitChange();
  return { ok: true, category: cat, game: game || null, state: getState() };
}

function setLogic(game, patch) {
  const def = games.getDef(game);
  if (!def) return { ok: false, error: `未知的游戏类型：${game || '(空)'}` };
  const cur = state.logic[def.id] || { ...def.defaults };
  const merged = patch && typeof patch === 'object' ? { ...cur, ...patch } : { ...cur };
  const next = def.sanitize(merged, def.defaults);
  state.logic[def.id] = next;
  state.revision++;
  save();
  emitChange();
  return { ok: true, game: def.id, cfg: { ...next }, summary: def.describe(next), state: getState() };
}

function getLogic(game) {
  const def = games.getDef(game);
  if (!def) return null;
  const cur = state && state.logic && state.logic[def.id];
  return def.sanitize(cur || {}, def.defaults);
}

function getDefaultLogic(game) {
  const def = games.requireDef(game);
  return { ...def.defaults };
}

module.exports = {
  POOL_LIMIT,
  init,
  getState,
  generate,
  apply,
  reset,
  setLogic,
  getLogic,
  getDefaultLogic,
  _defaultState: defaultState,
};
