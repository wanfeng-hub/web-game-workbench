/* 创作区「自由迭代 · 需求对话」前端
 * 用自然语言提需求 → 服务端持久化 → 助手拉取改代码并上线 → 回填状态与实现说明。
 * 仅管理模式启动，访客不会请求任何受保护接口。
 */
(function () {
  'use strict';

  var socket = null;
  var started = false;
  var bound = false;
  var timer = null;
  var snap = null;
  var catalog = [];
  var snakeSkins = [];
  var logicGame = 'gomoku';
  var previews = [];
  var previewTimer = null;

  var LAYER_NAMES = {
    any: '整体 / 不限', logic: '底层规则', art: '美术资源', music: '音乐音效',
    fx: '特效氛围', gameplay: '玩法机制', ui: '界面交互',
  };

  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function toast(msg, kind) {
    if (typeof window.wbToast === 'function') window.wbToast(msg, kind);
  }

  function token() {
    try { return (localStorage.getItem('wb_admin') || '').trim(); } catch (e) { return ''; }
  }

  function headers() {
    var h = { 'Content-Type': 'application/json' };
    var t = token();
    if (t) h['x-update-token'] = t;
    return h;
  }

  function api(path, body) {
    var opt = { cache: 'no-store', headers: headers() };
    if (body !== undefined) { opt.method = 'POST'; opt.body = JSON.stringify(body); }
    return fetch(path, opt).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401) throw new Error('需要管理员权限：请通过 ?admin=1 解锁工作台');
        if (!res.ok || data.ok === false) throw new Error((data && data.error) || ('请求失败（' + res.status + '）'));
        return data;
      });
    });
  }

  function gameName(id) {
    if (id === '*') return '全站';
    for (var i = 0; i < catalog.length; i++) if (catalog[i].id === id) return catalog[i].name;
    return id || '全站';
  }

  function layerName(id) { return LAYER_NAMES[id] || id || '整体 / 不限'; }

  function fmtTime(t) {
    if (!t) return '';
    try {
      var d = new Date(t);
      var p = function (n) { return n < 10 ? '0' + n : String(n); };
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) { return ''; }
  }

  function statusText(s) {
    return ({ pending: '待实现', doing: '实现中', review: '待检验', done: '已实现', rejected: '已搁置' })[s] || s;
  }

  /* --------------------------- 五行皮肤预览（检验用） --------------------------- */

  function parseColor(str) {
    var s = String(str || '').trim();
    var m = /^#([0-9a-f]{3})$/i.exec(s);
    if (m) return [parseInt(m[1].charAt(0) + m[1].charAt(0), 16), parseInt(m[1].charAt(1) + m[1].charAt(1), 16), parseInt(m[1].charAt(2) + m[1].charAt(2), 16)];
    m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
    m = /^rgba?\(([^)]+)\)$/i.exec(s);
    if (m) {
      var p = m[1].split(',');
      return [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0];
    }
    return [255, 255, 255];
  }

  function colorAlpha(str, a) {
    var c = parseColor(str);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + Math.max(0, Math.min(1, a)).toFixed(3) + ')';
  }

  function mixColor(a, b, t) {
    var x = parseColor(a), y = parseColor(b), k = Math.max(0, Math.min(1, t));
    return 'rgb(' + Math.round(x[0] + (y[0] - x[0]) * k) + ',' + Math.round(x[1] + (y[1] - x[1]) * k) + ',' + Math.round(x[2] + (y[2] - x[2]) * k) + ')';
  }

  function rr(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  // 单个五行皮肤缩略图：与房间内绘制同一套语言（拖尾 + 外发光 + 流光彗星）
  function drawPreviewTile(ctx, x, y, w, h, skin, now) {
    var bg = ctx.createLinearGradient(x, y, x + w, y + h);
    bg.addColorStop(0, '#0b1424');
    bg.addColorStop(1, '#17304f');
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);

    var aura = ctx.createRadialGradient(x + w / 2, y + h * 0.55, 4, x + w / 2, y + h * 0.55, h * 0.85);
    aura.addColorStop(0, skin.aura || colorAlpha(skin.glow || '#ffffff', 0.14));
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.fillRect(x, y, w, h);

    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    for (var gx = x + 18; gx < x + w; gx += 18) {
      ctx.beginPath(); ctx.moveTo(gx, y); ctx.lineTo(gx, y + h); ctx.stroke();
    }
    for (var gy = y + 18; gy < y + h; gy += 18) {
      ctx.beginPath(); ctx.moveTo(x, gy); ctx.lineTo(x + w, gy); ctx.stroke();
    }

    var pts = [[0.16, 0.58], [0.27, 0.58], [0.38, 0.58], [0.49, 0.58], [0.49, 0.42], [0.6, 0.42], [0.71, 0.42]];
    var cell = Math.min(w, h) * 0.125;
    var progress = (now / 5200) % 1; // 蛇缓慢向前游动，让拖尾活起来
    var shift = Math.sin(progress * Math.PI * 2) * 0.025;
    function P(p) { return { x: x + (p[0] + shift) * w, y: y + (p[1] + Math.abs(shift) * 0.3) * h }; }

    var colors = skin.snakes || ['#ffd166', '#e2e8f0'];
    var trail = skin.trail || colors;
    var color = colors[0], trailColor = trail[0] || color;

    // 拖尾
    var tail = P(pts[pts.length - 1]), prev = P(pts[pts.length - 2]);
    var dx = tail.x - prev.x, dy = tail.y - prev.y;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var ux = dx / len, uy = dy / len;
    var phase = (now / 460) % 1;
    for (var g = 0; g < 7; g++) {
      var f = (g + phase) / 7;
      var rad = cell * (0.72 - f * 0.45);
      var dist = f * cell * 1.8;
      var tx = tail.x + ux * dist, ty = tail.y + uy * dist;
      var gr = ctx.createRadialGradient(tx, ty, 0, tx, ty, rad);
      gr.addColorStop(0, colorAlpha(trailColor, (1 - f) * 0.55));
      gr.addColorStop(1, colorAlpha(trailColor, 0));
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.arc(tx, ty, rad, 0, Math.PI * 2); ctx.fill();
    }

    // 蛇身
    var n = pts.length;
    for (var k = n - 1; k >= 0; k--) {
      var p = P(pts[k]);
      var flow = 0.5 + 0.5 * Math.sin((now / 820 - k * 0.42) * Math.PI * 2);
      var c2 = k === 0 ? color : mixColor(color, trailColor, (k / (n - 1)) * 0.38);
      var s = cell * (k === 0 ? 0.94 : 0.84);
      ctx.save();
      ctx.shadowColor = skin.glow || color;
      ctx.shadowBlur = k === 0 ? 16 : 8 + 8 * flow;
      ctx.fillStyle = k === 0 ? (skin.head || '#ffffff') : mixColor(c2, '#ffffff', 0.1 + 0.4 * flow);
      rr(ctx, p.x - s / 2, p.y - s / 2, s, s, s * 0.3);
      ctx.fill();
      if (k === 0) {
        ctx.fillStyle = color;
        rr(ctx, p.x - s / 2 + 2, p.y - s / 2 + 2, s - 4, s - 4, s * 0.24);
        ctx.fill();
      }
      ctx.restore();
    }

    // 流光彗星
    var fp = ((now / 1400) % 1) * (n - 1);
    var i0 = Math.floor(fp), i1 = Math.min(n - 1, i0 + 1), fr = fp - i0;
    var q0 = P(pts[i0]), q1 = P(pts[i1]);
    var ox = q0.x + (q1.x - q0.x) * fr, oy = q0.y + (q1.y - q0.y) * fr;
    var orb = ctx.createRadialGradient(ox, oy, 0, ox, oy, cell * 0.62);
    orb.addColorStop(0, 'rgba(255,255,255,0.95)');
    orb.addColorStop(0.35, colorAlpha(skin.glow || '#ffffff', 0.6));
    orb.addColorStop(1, colorAlpha(skin.glow || '#ffffff', 0));
    ctx.fillStyle = orb;
    ctx.beginPath(); ctx.arc(ox, oy, cell * 0.62, 0, Math.PI * 2); ctx.fill();

    // 名称
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.font = 'bold 15px system-ui, -apple-system, "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(skin.name || skin.id, x + w / 2, y + h - 14);
  }

  function drawPreviewCanvas(canvas, skins, now) {
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    var W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    var n = skins.length || 1;
    var gap = 8;
    var tileW = (W - gap * (n + 1)) / n;
    for (var i = 0; i < skins.length; i++) {
      var x = gap + i * (tileW + gap);
      ctx.save();
      rr(ctx, x, gap, tileW, H - gap * 2, 12);
      ctx.clip();
      drawPreviewTile(ctx, x, gap, tileW, H - gap * 2, skins[i], now);
      ctx.restore();
    }
  }

  function ensurePreviewLoop() {
    if (previewTimer) return;
    previewTimer = setInterval(function () {
      previews = previews.filter(function (p) { return p.canvas && document.body.contains(p.canvas); });
      if (!previews.length) {
        clearInterval(previewTimer);
        previewTimer = null;
        return;
      }
      var now = Date.now();
      previews.forEach(function (p) { drawPreviewCanvas(p.canvas, p.skins, now); });
    }, 100);
  }

  /* ------------------------------ 下拉框 ------------------------------ */

  function buildSelects() {
    var g = $('reqGame');
    if (g && !g.options.length) {
      g.appendChild(new Option('全站 / 通用', '*'));
      catalog.forEach(function (d) { g.appendChild(new Option(d.name, d.id)); });
    }
    var l = $('reqLayer');
    if (l && !l.options.length) {
      Object.keys(LAYER_NAMES).forEach(function (k) { l.appendChild(new Option(LAYER_NAMES[k], k)); });
      l.value = 'any';
    }
  }

  /* ------------------------------ 渲染对话 ------------------------------ */

  function statsText(stats) {
    var s = stats || {};
    return '待实现 ' + (s.pending || 0) + ' 条 · 实现中 ' + (s.doing || 0) + ' 条 · 待检验 ' + (s.review || 0) + ' 条 · 已实现 ' + (s.done || 0) + ' 条';
  }

  /* 待检验卡片：预览候选 + 确认采用 / 退回修改，实现「先检验再确定更新」 */
  function buildReviewPanel(r) {
    var panel = el('div', 'req-review');
    panel.appendChild(el('div', 'req-review-title', '🧪 候选已生成 · 请先检验再确定更新'));

    if (snakeSkins.length) {
      var preview = el('div', 'req-preview');
      var cv = document.createElement('canvas');
      cv.className = 'req-preview-canvas';
      cv.width = 1100;
      cv.height = 236;
      cv.setAttribute('aria-label', '五行皮肤预览');
      preview.appendChild(cv);
      panel.appendChild(preview);
      panel.appendChild(el('div', 'req-preview-hint', '金 / 木 / 水 / 火 / 土 五套皮肤，含拖尾残影、外发光与流光彗星；进入贪吃蛇房间同样可见，房间内「蛇皮肤」下拉可逐个切换体验。'));
      previews.push({ canvas: cv, skins: snakeSkins });
      drawPreviewCanvas(cv, snakeSkins, Date.now());
      ensurePreviewLoop();
    }

    var fb = document.createElement('input');
    fb.type = 'text';
    fb.className = 'req-feedback-input';
    fb.maxLength = 300;
    fb.placeholder = '哪里还不满意？（点「退回修改」时附上，可留空）';
    panel.appendChild(fb);

    var actions = el('div', 'req-review-actions');
    var okBtn = el('button', 'btn btn-small btn-primary req-confirm-btn', '✓ 确认采用（标为已实现）');
    okBtn.type = 'button';
    okBtn.addEventListener('click', function () { confirmRequest(r.id, okBtn); });
    var noBtn = el('button', 'btn btn-small req-reopen-btn', '↺ 退回修改');
    noBtn.type = 'button';
    noBtn.addEventListener('click', function () { reopenRequest(r.id, fb.value, noBtn, okBtn); });
    actions.appendChild(okBtn);
    actions.appendChild(noBtn);
    panel.appendChild(actions);
    return panel;
  }

  function render(data) {
    snap = data;
    var host = $('reqThread');
    if (!host) return;
    previews = [];
    var statsEl = $('reqStats');
    if (statsEl) statsEl.textContent = statsText(data && data.stats);
    host.textContent = '';
    var list = (data && data.requests) || [];
    if (!list.length) {
      var empty = el('div', 'req-empty');
      empty.appendChild(el('div', 'req-empty-icon', '💬'));
      empty.appendChild(el('div', 'req-empty-title', '还没有提过需求'));
      empty.appendChild(el('p', null, '选好目标游戏和层级，写下一句想改什么就行。比如「给双人贪吃蛇增设不同皮肤，玩家进房后可自己选」。'));
      host.appendChild(empty);
      return;
    }
    list.forEach(function (r) {
      var row = el('div', 'req-item' + (r.status === 'done' ? ' is-done' : '') + (r.status === 'rejected' ? ' is-rejected' : '') + (r.status === 'review' ? ' is-review' : ''));
      row.setAttribute('data-req-id', r.id);
      var bubble = el('div', 'req-bubble');
      var meta = el('div', 'req-meta');
      meta.appendChild(el('span', 'req-target', '[' + gameName(r.game) + ' · ' + layerName(r.layer) + ']'));
      meta.appendChild(el('span', 'req-status ' + r.status, statusText(r.status)));
      meta.appendChild(el('span', 'req-time', fmtTime(r.createdAt)));
      bubble.appendChild(meta);
      bubble.appendChild(el('div', 'req-text', r.text));
      row.appendChild(bubble);

      if (r.feedback) row.appendChild(el('div', 'req-feedback', '我的退回意见：' + r.feedback));

      if (r.status !== 'pending' && (r.note || r.status === 'done' || r.status === 'rejected')) {
        var reply = el('div', 'req-reply');
        reply.appendChild(el('div', 'req-reply-head', '助手' + (r.version ? ' · ' + r.version : '')));
        reply.appendChild(el('div', 'req-reply-text', r.note || (r.status === 'done' ? '已实现并发布，刷新页面即可体验。' : '这条需求暂未采纳。')));
        row.appendChild(reply);
      }

      if (r.status === 'review') row.appendChild(buildReviewPanel(r));

      host.appendChild(row);
    });
    host.scrollTop = host.scrollHeight;
  }

  function load() {
    if (!started) return Promise.resolve();
    return api('/api/studio/requests').then(function (data) {
      render(data);
      return data;
    }).catch(function (e) {
      var msg = $('reqMsg');
      if (msg) msg.textContent = e.message;
      throw e;
    });
  }

  /* ------------------------------ 操作 ------------------------------ */

  function submit() {
    var input = $('reqInput');
    var msg = $('reqMsg');
    if (!input) return;
    var text = input.value.trim();
    if (!text) {
      if (msg) msg.textContent = '请先写下想改什么';
      input.focus();
      return;
    }
    var btn = $('reqSendBtn');
    if (btn) btn.disabled = true;
    if (msg) msg.textContent = '提交中…';
    api('/api/studio/requests', {
      game: $('reqGame') ? $('reqGame').value : '*',
      layer: $('reqLayer') ? $('reqLayer').value : 'any',
      text: text,
    }).then(function () {
      input.value = '';
      if (msg) msg.textContent = '需求已入队：助手定时任务每小时自动拉取（急用可点「复制待办指令」立即发我）；实现后会先回到「待检验」，你预览确认后才正式更新。';
      toast('需求已提交', 'ok');
      return load();
    }).catch(function (e) {
      if (msg) msg.textContent = '提交失败：' + e.message;
      toast('提交失败：' + e.message, 'err');
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function confirmRequest(id, btn) {
    if (btn) btn.disabled = true;
    api('/api/studio/requests/confirm', { id: id }).then(function () {
      toast('已确认采用，需求标为已实现', 'ok');
      var msg = $('reqMsg');
      if (msg) msg.textContent = '已确认采用：这条需求正式完成。';
      return load();
    }).catch(function (e) {
      toast('确认失败：' + e.message, 'err');
      if (btn) btn.disabled = false;
    });
  }

  function reopenRequest(id, reason, btn, okBtn) {
    if (btn) btn.disabled = true;
    if (okBtn) okBtn.disabled = true;
    api('/api/studio/requests/reopen', { id: id, reason: reason || '' }).then(function () {
      toast('已退回修改，等待助手重新处理', 'ok');
      var msg = $('reqMsg');
      if (msg) msg.textContent = '已退回修改，退回意见会一并在卡片上显示，助手下次拉取时会看到。';
      return load();
    }).catch(function (e) {
      toast('退回失败：' + e.message, 'err');
      if (btn) btn.disabled = false;
      if (okBtn) okBtn.disabled = false;
    });
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
  }

  function copyPrompt() {
    api('/api/studio/requests/prompt').then(function (data) {
      if (!data.prompt) { toast('当前没有待实现的需求', 'ok'); return; }
      return copyText(data.prompt).then(function () {
        var msg = $('reqMsg');
        if (msg) msg.textContent = '已复制待办指令，粘贴到对话窗口发给我即可开始迭代。';
        toast('已复制待办指令', 'ok');
      });
    }).catch(function (e) { toast('复制失败：' + e.message, 'err'); });
  }

  function launch(layer, game) {
    if (!started) return;
    if (window.Studio && window.Studio.switchTab) window.Studio.switchTab('requests');
    else {
      document.querySelectorAll('.studio-panel').forEach(function (p) { p.classList.toggle('active', p.id === 'panel-requests'); });
      document.querySelectorAll('#studioTabs .studio-tab').forEach(function (t) { t.classList.toggle('active', t.getAttribute('data-tab') === 'requests'); });
    }
    if (layer && $('reqLayer')) $('reqLayer').value = layer;
    if (game && $('reqGame')) $('reqGame').value = game;
    var panel = $('panel-requests');
    if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    var input = $('reqInput');
    if (input) setTimeout(function () { try { input.focus(); } catch (e) { /* ignore */ } }, 260);
    load().catch(function () {});
  }

  function onLogicGame(id, name) {
    logicGame = id;
    var lab = $('reqLogicGameName');
    if (lab) lab.textContent = name || id;
  }

  /* ------------------------------ 事件与生命周期 ------------------------------ */

  function bind() {
    if (bound) return;
    bound = true;
    var send = $('reqSendBtn');
    if (send) send.addEventListener('click', submit);
    var input = $('reqInput');
    if (input) input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); submit(); }
    });
    var cp = $('reqCopyBtn');
    if (cp) cp.addEventListener('click', copyPrompt);
    var rf = $('reqRefreshBtn');
    if (rf) rf.addEventListener('click', function () { load().catch(function () {}); });
    document.querySelectorAll('.req-launch').forEach(function (b) {
      b.addEventListener('click', function () {
        var layer = b.getAttribute('data-layer') || 'any';
        var game = layer === 'logic' ? (window.Studio && window.Studio.currentLogicGame ? window.Studio.currentLogicGame() : logicGame) : '*';
        launch(layer, game);
      });
    });
    var tab = document.querySelector('#studioTabs .studio-tab[data-tab="requests"]');
    if (tab) tab.addEventListener('click', function () { if (started) load().catch(function () {}); });
  }

  function start() {
    if (started) return;
    started = true;
    bind();
    buildSelects();
    fetch('/api/catalog', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (c) {
      catalog = (c && c.games) || [];
      var sd = null;
      for (var i = 0; i < catalog.length; i++) if (catalog[i].id === 'snake') sd = catalog[i];
      snakeSkins = sd && sd.skins ? sd.skins : [];
      if (snap) render(snap);
      var g = $('reqGame');
      if (g) {
        var keep = g.value;
        g.textContent = '';
        g.appendChild(new Option('全站 / 通用', '*'));
        catalog.forEach(function (d) { g.appendChild(new Option(d.name, d.id)); });
        if (keep) g.value = keep;
      }
    }).catch(function () {});
    load().catch(function () {});
    if (timer) clearInterval(timer);
    timer = setInterval(function () {
      var ae = document.activeElement;
      if (ae && (ae.id === 'reqInput' || (ae.className && String(ae.className).indexOf('req-feedback-input') >= 0))) return;
      load().catch(function () {});
    }, 12000);
  }

  function stop() {
    started = false;
    if (timer) { clearInterval(timer); timer = null; }
  }

  function attachSocket(s) {
    socket = s;
    if (socket) socket.on('studio-requests', function (data) { if (started) render(data); });
  }

  window.RequestDesk = {
    start: start,
    stop: stop,
    load: load,
    launch: launch,
    render: render,
    onLogicGame: onLogicGame,
    attachSocket: attachSocket,
    getSnapshot: function () { return snap; },
  };
})();
