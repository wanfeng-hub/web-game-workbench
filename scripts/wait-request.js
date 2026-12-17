#!/usr/bin/env node
'use strict';

/**
 * 即时执行器（需求监听）：把创作区「提交需求」接到代码加工链路。
 *
 * 浏览器点击「提交需求」→ 服务端写入 data/requests.json（status=pending）→ 本脚本每 3 秒轮询
 * GET /api/studio/requests；一旦发现待实现需求，立刻打印并退出（退出码 0），从而唤醒挂着它的
 * 本机助手会话立即接单：doing → 改代码 → 测试 → 提交 → publish.sh 上线 → review 回填待检验。
 *
 * 运行期间每轮都会向 POST /api/studio/runner 发心跳，页面据此显示「⚡ 即时执行器：在线」。
 * 若本进程不在线（WorkBuddy 关闭 / 会话结束），页面会提示由每小时定时任务兜底。
 *
 * 用法：
 *   node scripts/wait-request.js                # 永久监听（默认每 3 秒一轮）
 *   node scripts/wait-request.js --interval 2   # 自定义轮询间隔（秒）
 *   node scripts/wait-request.js --max-seconds 3600
 *   node scripts/wait-request.js --no-heartbeat # 只监听，不向页面上报在线状态
 *
 * 输出约定：退出前打印一行 `WB_WAIT_RESULT=<json>`，形如
 *   {"type":"request","request":{...}} | {"type":"idle","waitedSeconds":...} | {"type":"stopped"}
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');

function loadEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  const raw = fs.readFileSync(file, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i < 1) continue;
    const k = s.slice(0, i).trim();
    let v = s.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!(k in process.env)) process.env[k] = v;
  }
}

loadEnv();

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1] !== undefined) return process.argv[i + 1];
  return fallback;
}

const BASE = String(process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
const TOKEN = String(process.env.UPDATE_TOKEN || '');
const INTERVAL_MS = Math.max(1, Number(argValue('--interval', 3)) || 3) * 1000;
const MAX_SECONDS = Number(argValue('--max-seconds', 0)) || 0;
const HEARTBEAT = !process.argv.includes('--no-heartbeat');
const STARTED_AT = Date.now();

if (!BASE) {
  console.error('[wait-request] 缺少 PUBLIC_BASE_URL（需要在项目根目录 .env 配置线上地址）');
  process.exit(1);
}

function log(msg) {
  const ts = new Date().toTimeString().slice(0, 8);
  console.log(`[wait-request ${ts}] ${msg}`);
}

function headers() {
  const h = { 'Content-Type': 'application/json' };
  if (TOKEN) h['x-update-token'] = TOKEN;
  return h;
}

async function request(method, pathname, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(BASE + pathname, {
      method,
      headers: headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(data && data.error) || ''}`.trim());
    return data;
  } finally {
    clearTimeout(timer);
  }
}

let lastWarnAt = 0;
function warn(msg) {
  const now = Date.now();
  if (now - lastWarnAt < 30000) return;
  lastWarnAt = now;
  console.error(`[wait-request ${new Date().toTimeString().slice(0, 8)}] ${msg}`);
}

let stopping = false;
function finish(payload) {
  console.log('WB_WAIT_RESULT=' + JSON.stringify(payload));
}

async function heartbeat(busy, note) {
  if (!HEARTBEAT) return null;
  try {
    const r = await request('POST', '/api/studio/runner', {
      busy: !!busy,
      note: note || '',
      host: os.hostname(),
      startedAt: STARTED_AT,
    });
    return r && r.runner ? r.runner : null;
  } catch (e) {
    warn('心跳上报失败：' + (e && e.message));
    return null;
  }
}

function pickPending(list) {
  const pending = (list || [])
    .filter((r) => r && r.status === 'pending')
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  return pending[0] || null;
}

async function main() {
  log(`即时执行器启动：监听 ${BASE} 的待实现需求（每 ${INTERVAL_MS / 1000} 秒一轮，命中即退出唤醒助手）`);
  let rounds = 0;
  let lastOnline = null;
  while (!stopping) {
    if (MAX_SECONDS > 0 && Date.now() - STARTED_AT >= MAX_SECONDS * 1000) {
      await heartbeat(false, '监听超时退出');
      log(`监听满 ${MAX_SECONDS} 秒仍无新需求，退出`);
      finish({ type: 'idle', waitedSeconds: Math.round((Date.now() - STARTED_AT) / 1000) });
      return;
    }
    let list = null;
    try {
      list = await request('GET', '/api/studio/requests');
    } catch (e) {
      warn('轮询需求失败：' + (e && e.message));
      lastOnline = false;
    }
    const hit = list ? pickPending(list.requests) : null;
    if (hit) {
      await heartbeat(true, '已接单 ' + hit.id);
      log(`发现待实现需求 ${hit.id}（${hit.game} · ${hit.layer}）：${String(hit.text || '').slice(0, 80)}`);
      finish({ type: 'request', request: hit, stats: list.stats || null });
      return;
    }
    rounds++;
    if (lastOnline !== true) {
      const r = await heartbeat(false, rounds === 0 ? '监听中' : '等待新需求');
      if (r && r.online) {
        log('已接入线上工作台，心跳正常，等待需求…');
        lastOnline = true;
      }
    } else {
      // 每 5 轮补一次心跳即可（远小于 15 秒离线阈值）
      if (rounds % 2 === 0) await heartbeat(false, '等待新需求');
    }
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
  log('收到终止信号，退出监听');
  finish({ type: 'stopped' });
}

process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });

main().catch((e) => {
  console.error('[wait-request] 异常退出：', e && e.message);
  process.exit(1);
});
