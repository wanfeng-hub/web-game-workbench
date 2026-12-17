'use strict';

/**
 * 自由迭代需求池（创作区「自由迭代」对话框的服务端）
 *
 * 设计意图：预设永远列不全用户的想法，因此创作区开放一个自然语言对话框。
 * 管理员在页面上写下「针对哪个游戏 / 哪一层 / 想改成什么」→ 落盘到 data/requests.json
 * （data/ 已被 .gitignore 忽略，自动更新 reset 不会覆盖）→ 助手通过
 * GET /api/studio/requests 拉取需求、改代码并发布、再用 update 标记 done 并回填实现说明，
 * 形成「提需求 → 对接代码 → 上线 → 回填状态」的闭环。
 *
 * 也可用页面上的「复制待办指令」把需求粘进对话窗口，让助手立即处理。
 */

const fs = require('fs');
const path = require('path');
const games = require('./games');

const LIMIT = 200;
// pending 待实现 → doing 实现中 → review 待检验（候选已生成，等管理员在页面上检验确认）→ done 已实现 / rejected 已搁置
const STATUSES = ['pending', 'doing', 'review', 'done', 'rejected'];
const LAYERS = ['any', 'logic', 'art', 'music', 'fx', 'gameplay', 'ui'];

const LAYER_NAMES = {
  any: '整体 / 不限',
  logic: '底层规则',
  art: '美术资源',
  music: '音乐音效',
  fx: '特效氛围',
  gameplay: '玩法机制',
  ui: '界面交互',
};

let requests = [];
let seq = 0;
let reqFile = null;
let persistEnabled = true;
let onChange = null;

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function now() {
  return Date.now();
}

function validGame(g) {
  return g === '*' || games.getDef(g) !== null;
}

function normText(v, max) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max || 1000);
}

function stats() {
  const out = { total: requests.length, pending: 0, doing: 0, review: 0, done: 0, rejected: 0, lastAt: 0 };
  for (const r of requests) {
    if (out[r.status] !== undefined) out[r.status]++;
    if (r.updatedAt > out.lastAt) out.lastAt = r.updatedAt;
  }
  return out;
}

function snapshot() {
  return { ok: true, requests: clone(requests), stats: stats(), layers: LAYERS.slice(), layerNames: { ...LAYER_NAMES } };
}

function save() {
  if (!persistEnabled || !reqFile) return;
  try {
    fs.mkdirSync(path.dirname(reqFile), { recursive: true });
    fs.writeFileSync(reqFile, JSON.stringify({ revision: 1, seq, requests }, null, 2), 'utf8');
  } catch (e) {
    console.warn('[requests] 写入需求失败：', e.message);
  }
}

function emit() {
  if (onChange) {
    try {
      onChange(snapshot());
    } catch (e) {
      console.warn('[requests] onChange 回调失败：', e.message);
    }
  }
}

function normalizeLoaded(saved) {
  const out = [];
  const raw = saved && Array.isArray(saved.requests) ? saved.requests : [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const text = normText(r.text, 1000);
    if (!text) continue;
    const createdAt = Number.isFinite(Number(r.createdAt)) ? Number(r.createdAt) : now();
    out.push({
      id: String(r.id || `req-${createdAt.toString(36)}-${out.length}`),
      game: validGame(r.game) ? String(r.game) : '*',
      layer: LAYERS.includes(r.layer) ? r.layer : 'any',
      text,
      status: STATUSES.includes(r.status) ? r.status : 'pending',
      note: normText(r.note, 500),
      feedback: normText(r.feedback, 300),
      version: normText(r.version, 40),
      createdAt,
      updatedAt: Number.isFinite(Number(r.updatedAt)) ? Number(r.updatedAt) : createdAt,
      confirmedAt: Number.isFinite(Number(r.confirmedAt)) ? Number(r.confirmedAt) : 0,
    });
  }
  out.sort((a, b) => a.createdAt - b.createdAt);
  return out.slice(-LIMIT);
}

function init(opts = {}) {
  persistEnabled = opts.persist !== undefined ? !!opts.persist : process.env.REQUESTS_PERSIST !== '0';
  reqFile = opts.file || process.env.REQUESTS_FILE || path.join(__dirname, '..', 'data', 'requests.json');
  onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
  seq = 0;
  requests = [];
  if (persistEnabled) {
    try {
      if (fs.existsSync(reqFile)) {
        const saved = JSON.parse(fs.readFileSync(reqFile, 'utf8'));
        requests = normalizeLoaded(saved);
        seq = Number.isFinite(Number(saved && saved.seq)) ? Number(saved.seq) : requests.length;
      }
    } catch (e) {
      console.warn('[requests] 读取需求失败，使用空列表：', e.message);
    }
  }
  if (persistEnabled && !fs.existsSync(reqFile)) save();
  return snapshot();
}

function create(input = {}) {
  const text = normText(input.text, 1000);
  if (!text) return { ok: false, error: '需求内容不能为空' };
  const game = input.game === undefined || input.game === null || input.game === '' ? '*' : String(input.game);
  if (!validGame(game)) return { ok: false, error: `未知的游戏类型：${game}` };
  const layer = input.layer === undefined || input.layer === null || input.layer === '' ? 'any' : String(input.layer);
  if (!LAYERS.includes(layer)) return { ok: false, error: `未知的需求层级：${layer}` };
  const t = now();
  const r = {
    id: `req-${t.toString(36)}-${++seq}`,
    game,
    layer,
    text,
    status: 'pending',
    note: '',
    feedback: '',
    version: '',
    createdAt: t,
    updatedAt: t,
    confirmedAt: 0,
  };
  requests.push(r);
  while (requests.length > LIMIT) requests.shift();
  save();
  emit();
  return { ok: true, request: clone(r), state: snapshot() };
}

function update(input = {}) {
  const id = String(input.id || '');
  const r = requests.find((x) => x.id === id);
  if (!r) return { ok: false, error: '需求不存在（可能已被清理）' };
  if (input.status !== undefined) {
    const s = String(input.status);
    if (!STATUSES.includes(s)) return { ok: false, error: `未知的状态：${s}` };
    r.status = s;
  }
  if (input.note !== undefined) r.note = normText(input.note, 500);
  if (input.version !== undefined) r.version = normText(input.version, 40);
  r.updatedAt = now();
  save();
  emit();
  return { ok: true, request: clone(r), state: snapshot() };
}

/** 管理员检验通过：待检验（review）→ 已实现（done），记录确认时间 */
function confirm(input = {}) {
  const id = String(input.id || '');
  const r = requests.find((x) => x.id === id);
  if (!r) return { ok: false, error: '需求不存在（可能已被清理）' };
  if (r.status !== 'review' && r.status !== 'doing') {
    return { ok: false, error: `当前状态（${r.status}）不需要检验确认` };
  }
  r.status = 'done';
  if (!r.note) r.note = '已由管理员检验确认采用。';
  r.feedback = '';
  r.confirmedAt = now();
  r.updatedAt = r.confirmedAt;
  save();
  emit();
  return { ok: true, request: clone(r), state: snapshot() };
}

/** 管理员检验不通过：待检验（review）/ 实现中（doing）→ 退回待实现（pending），并附带退回意见 */
function reopen(input = {}) {
  const id = String(input.id || '');
  const r = requests.find((x) => x.id === id);
  if (!r) return { ok: false, error: '需求不存在（可能已被清理）' };
  if (r.status === 'done' || r.status === 'rejected') {
    return { ok: false, error: '已完成或已搁置的需求如需继续，请重新提交或先改回待实现' };
  }
  r.status = 'pending';
  r.feedback = normText(input.reason, 300) || '检验未通过，需要继续调整';
  r.updatedAt = now();
  save();
  emit();
  return { ok: true, request: clone(r), state: snapshot() };
}

function remove(input = {}) {
  const id = String(input.id || '');
  const i = requests.findIndex((x) => x.id === id);
  if (i < 0) return { ok: false, error: '需求不存在（可能已被清理）' };
  requests.splice(i, 1);
  save();
  emit();
  return { ok: true, id, state: snapshot() };
}

/** 生成可直接粘进对话窗口的改进指令（只取未完成的需求） */
function promptFor(list) {
  const items = (list || requests).filter((r) => r.status === 'pending' || r.status === 'doing');
  if (!items.length) return '';
  const lines = items.map((r, i) => {
    const g = r.game === '*' ? '全站' : (games.getDef(r.game) ? games.getDef(r.game).name : r.game);
    const l = LAYER_NAMES[r.layer] || r.layer;
    const fb = r.feedback ? `（退回意见：${r.feedback}）` : '';
    const text = `[${g} · ${l}] ${r.text}${fb}`;
    return '①②③④⑤⑥⑦⑧⑨⑩'[i] ? `${'①②③④⑤⑥⑦⑧⑨⑩'[i]} ${text}` : `${i + 1}. ${text}`;
  });
  return `改进（来自游戏创作区 · 自由迭代需求）：\n${lines.join('\n')}`;
}

module.exports = {
  LIMIT,
  STATUSES,
  LAYERS,
  LAYER_NAMES,
  init,
  snapshot,
  stats,
  create,
  update,
  confirm,
  reopen,
  remove,
  promptFor,
};
