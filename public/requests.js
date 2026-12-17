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
  var logicGame = 'gomoku';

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
    return ({ pending: '待实现', doing: '实现中', done: '已实现', rejected: '已搁置' })[s] || s;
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

  function render(data) {
    snap = data;
    var host = $('reqThread');
    if (!host) return;
    var stats = (data && data.stats) || {};
    var statsEl = $('reqStats');
    if (statsEl) {
      statsEl.textContent = '待实现 ' + (stats.pending || 0) + ' 条 · 实现中 ' + (stats.doing || 0) + ' 条 · 已实现 ' + (stats.done || 0) + ' 条';
    }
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
      var row = el('div', 'req-item' + (r.status === 'done' ? ' is-done' : '') + (r.status === 'rejected' ? ' is-rejected' : ''));
      var bubble = el('div', 'req-bubble');
      var meta = el('div', 'req-meta');
      meta.appendChild(el('span', 'req-target', '[' + gameName(r.game) + ' · ' + layerName(r.layer) + ']'));
      meta.appendChild(el('span', 'req-status ' + r.status, statusText(r.status)));
      meta.appendChild(el('span', 'req-time', fmtTime(r.createdAt)));
      bubble.appendChild(meta);
      bubble.appendChild(el('div', 'req-text', r.text));
      row.appendChild(bubble);

      if (r.note || r.status === 'done' || r.status === 'rejected') {
        var reply = el('div', 'req-reply');
        reply.appendChild(el('div', 'req-reply-head', '助手' + (r.version ? ' · ' + r.version : '')));
        reply.appendChild(el('div', 'req-reply-text', r.note || (r.status === 'done' ? '已实现并发布，刷新页面即可体验。' : '这条需求暂未采纳。')));
        row.appendChild(reply);
      }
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
      if (msg) msg.textContent = '需求已保存：我会拉取它改代码并发布，状态会在这里回填；也可以点「复制待办指令」直接发给我。';
      toast('需求已提交', 'ok');
      return load();
    }).catch(function (e) {
      if (msg) msg.textContent = '提交失败：' + e.message;
      toast('提交失败：' + e.message, 'err');
    }).then(function () {
      if (btn) btn.disabled = false;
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
    timer = setInterval(function () { load().catch(function () {}); }, 12000);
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
