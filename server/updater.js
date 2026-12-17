'use strict';

/**
 * 在线自更新模块
 * 容器内（AUTO_UPDATE=1）每 15 秒轮询 git ls-remote：
 *  - 有新 commit → git fetch --depth 1 + reset --hard
 *  - package.json 变化 → 自动 npm install
 *  - server/* 变化 → 触发 onRestarting 提示 + onRestart（容器内热交接重启，不退出 PID 1，
 *    容器可写层保留 → data/ 里的创作区配置与自由迭代需求不会因自动更新丢失）
 *  - public/* 变化 → 无需重启，客户端轮询 /api/version 发现版本变化后提示刷新
 * data/ 在 .gitignore 中，git reset 不会清除用户创作区配置。
 */

const { execFileSync, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let pkgVersion = '1.0.0';
let opts = {};
let enabled = false;
let dir = '';
let branch = 'main';
let remote = 'origin';
let pollTimer = null;
let checking = false;
let currentCommit = '';
let updateCount = 0;
let lastCheck = 0;
let lastUpdateAt = 0;
let lastError = null;

function readPkgVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (pkg.version) pkgVersion = pkg.version;
  } catch (e) {
    /* ignore */
  }
  return pkgVersion;
}

function getCommit() {
  try {
    return execSync('git rev-parse HEAD', {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    })
      .toString()
      .trim();
  } catch (e) {
    return '';
  }
}

function fileHash(file) {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
  } catch (e) {
    return 'missing';
  }
}

function dirHash(target) {
  const h = crypto.createHash('sha1');
  const walk = (p) => {
    let entries = [];
    try {
      entries = fs.readdirSync(p, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      return;
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
      const full = path.join(p, ent.name);
      if (ent.isDirectory()) walk(full);
      else {
        h.update(path.relative(target, full));
        try {
          h.update(fs.readFileSync(full));
        } catch (e) {
          /* ignore */
        }
      }
    }
  };
  walk(target);
  return h.digest('hex');
}

function getVersion() {
  return `${pkgVersion}-${currentCommit ? currentCommit.slice(0, 7) : 'dev'}`;
}

function getStatus() {
  return {
    enabled,
    branch,
    currentCommit,
    version: getVersion(),
    updateCount,
    lastCheck,
    lastUpdateAt,
    lastError,
    checking,
    pollMs: Number(opts.intervalMs) || 15000,
  };
}

function init(options = {}) {
  opts = options;
  dir = options.dir || process.env.REPO_DIR || path.join(__dirname, '..');
  enabled = options.enabled !== undefined ? !!options.enabled : process.env.AUTO_UPDATE === '1';
  branch = options.branch || process.env.BRANCH || process.env.GIT_BRANCH || 'main';
  remote = options.remote || process.env.REPO_URL || 'origin';
  const pollMs = Math.max(1000, Number(options.intervalMs || process.env.UPDATE_POLL_MS || 15000));
  readPkgVersion();
  currentCommit = getCommit();
  updateCount = 0;
  lastCheck = 0;
  lastUpdateAt = 0;
  lastError = null;
  checking = false;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (enabled) {
    pollTimer = setInterval(() => {
      checkNow(false).catch(() => {});
    }, pollMs);
    if (pollTimer.unref) pollTimer.unref();
  }
  return getStatus();
}

async function checkNow(manual) {
  if (checking) return { ok: true, skipped: true, version: getVersion(), status: getStatus() };
  checking = true;
  lastCheck = Date.now();
  let result;
  try {
    if (!fs.existsSync(path.join(dir, '.git'))) {
      throw new Error('当前目录不是 git 仓库，无法自动更新');
    }
    const out = execFileSync('git', ['ls-remote', remote, `refs/heads/${branch}`], {
      cwd: dir,
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    const remoteCommit = (out.split(/\s+/)[0] || '').trim();
    if (!remoteCommit) throw new Error(`无法读取远端分支 ${branch}`);
    if (remoteCommit === currentCommit) {
      lastError = null;
      result = { ok: true, changed: false, version: getVersion() };
      return result;
    }
    const beforePkg = fileHash(path.join(dir, 'package.json'));
    const beforeServer = dirHash(path.join(dir, 'server'));
    execFileSync('git', ['fetch', '--depth', '1', remote, branch], {
      cwd: dir,
      timeout: 30000,
      stdio: 'ignore',
    });
    if (currentCommit !== remoteCommit) {
      execFileSync('git', ['reset', '--hard', 'FETCH_HEAD'], {
        cwd: dir,
        timeout: 20000,
        stdio: 'ignore',
      });
    }
    currentCommit = getCommit() || remoteCommit;
    readPkgVersion();
    updateCount++;
    lastUpdateAt = Date.now();
    lastError = null;

    const afterPkg = fileHash(path.join(dir, 'package.json'));
    const afterServer = dirHash(path.join(dir, 'server'));
    let installed = false;
    if (beforePkg !== afterPkg) {
      execSync('npm install --omit=dev --no-audit --no-fund', {
        cwd: dir,
        timeout: 180000,
        stdio: 'ignore',
      });
      installed = true;
    }
    const needRestart = beforeServer !== afterServer;
    result = {
      ok: true,
      changed: true,
      needRestart,
      installed,
      version: getVersion(),
      manual: !!manual,
    };
    if (typeof opts.onUpdated === 'function') {
      try {
        opts.onUpdated(result);
      } catch (e) {
        /* ignore */
      }
    }
    if (needRestart && typeof opts.onRestarting === 'function') {
      try {
        opts.onRestarting(result);
      } catch (e) {
        /* ignore */
      }
      if (enabled) {
        const t = setTimeout(() => {
          if (typeof opts.onRestart === 'function') {
            try {
              opts.onRestart(result);
            } catch (e) {
              process.exit(0);
            }
          } else {
            process.exit(0);
          }
        }, 900);
        if (t.unref) t.unref();
      }
    }
    return result;
  } catch (e) {
    lastError = String((e && e.message) || e).slice(0, 300);
    result = { ok: false, changed: false, error: lastError, version: getVersion() };
    return result;
  } finally {
    checking = false;
  }
}

function stop() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

module.exports = { init, checkNow, getStatus, getVersion, stop };
