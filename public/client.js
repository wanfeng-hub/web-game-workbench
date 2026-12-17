/* 联机游戏工作台 · 大厅 / 房间 / 棋盘与贪吃蛇渲染 / 链路监控与调节 / 版本检查 */
(function () {
  'use strict';

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  /* ------------------------------- 全局状态 ------------------------------- */

  var catalog = [];
  var defaultGame = 'gomoku';
  var selectedGame = localStorage.getItem('wb_game') || 'gomoku';
  var token = localStorage.getItem('wb_token') || '';
  if (!token) {
    token = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'tk-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    localStorage.setItem('wb_token', token);
  }

  var socket = null;
  var connected = false;
  var room = null;
  var my = { seat: null, code: null };
  var latestStudio = null;
  var latestOps = null;
  var lobbyStats = null;
  var adminMode = false;
  var opsTimer = null;
  var loadedVersion = '';
  var currentVersion = '';
  var clockSkew = 0;
  var lastMetrics = null;
  var prevSnap = { code: null, moveCount: 0, eatSeq: 0, winner: 0 };

  var snakeVisTimer = null;
  var snakeSkinOverride = localStorage.getItem('wb_snake_skin') || '';
  var announceTimer = null;
  var dragging = false;

  function wbToast(msg, kind) {
    var host = $('toastHost');
    if (!host) return;
    var t = el('div', 'toast' + (kind ? ' ' + kind : ''), msg);
    host.appendChild(t);
    setTimeout(function () {
      t.style.opacity = '0';
      t.style.transition = 'opacity .25s';
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 260);
    }, 3200);
    while (host.children.length > 4) host.removeChild(host.firstChild);
  }
  window.wbToast = wbToast;

  function findDef(id) {
    for (var i = 0; i < catalog.length; i++) if (catalog[i].id === id) return catalog[i];
    return null;
  }

  /* ------------------------------- 贪吃蛇皮肤 ------------------------------- */

  var SNAKE_SKIN_ALIASES = { classic: 'jin', neon: 'mu', lava: 'huo', ocean: 'shui', mono: 'tu' };
  var FALLBACK_SKINS = [
    {
      id: 'jin', element: 'metal', epithet: '鎏金刃甲', name: '金 · 鎏金', snakes: ['#ffd75e', '#e8eef7'], head: '#fffbe8',
      food: ['#fffbe0', '#fbbf24', '#92400e'], glow: '#ffcf4d', grid: 'rgba(255,215,94,0.08)',
      trail: ['#ffe9a6', '#cbd5e1'], aura: 'rgba(255,207,77,0.20)',
      core: '#fffbe8', shade: '#7a4d00', accent: '#ffffff', bg: ['#0d1018', '#2b2415'],
    },
  ];

  function snakeSkins() {
    var d = findDef('snake');
    return d && d.skins && d.skins.length ? d.skins : FALLBACK_SKINS;
  }

  function activeSnakeSkin(eng) {
    var id = snakeSkinOverride || (eng && eng.skin) || 'jin';
    id = SNAKE_SKIN_ALIASES[id] || id;
    var list = snakeSkins();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return list[0];
  }

  function renderSnakeSkinRow() {
    var row = $('snakeSkinRow');
    var sel = $('snakeSkinSelect');
    if (!row || !sel) return;
    if (!room || room.view !== 'snake') { row.classList.add('hidden'); return; }
    row.classList.remove('hidden');
    var list = snakeSkins();
    var keep = SNAKE_SKIN_ALIASES[snakeSkinOverride] || snakeSkinOverride || '';
    var key = list.map(function (s) { return s.id; }).join(',');
    if (sel.getAttribute('data-skins') !== key) {
      sel.textContent = '';
      sel.appendChild(new Option('跟随工作台默认', ''));
      list.forEach(function (s) { sel.appendChild(new Option(s.name, s.id)); });
      sel.setAttribute('data-skins', key);
    }
    var defaultId = (room.engine && room.engine.skin) || 'jin';
    defaultId = SNAKE_SKIN_ALIASES[defaultId] || defaultId;
    var defaultSkin = list[0];
    for (var i = 0; i < list.length; i++) if (list[i].id === defaultId) defaultSkin = list[i];
    if (sel.options.length) sel.options[0].text = '跟随工作台默认（' + defaultSkin.name + '）';
    sel.value = keep;
  }

  /* ------------------------------- 昵称与身份 ------------------------------- */

  function savedName() {
    return (localStorage.getItem('wb_name') || '').trim();
  }

  function nameFromInput() {
    var input = $('nickname');
    var raw = input ? input.value.trim() : '';
    if (!raw) raw = savedName();
    if (!raw) return '';
    localStorage.setItem('wb_name', raw.slice(0, 12));
    return raw.slice(0, 12);
  }

  /* ------------------------------- 网络请求 ------------------------------- */

  function fetchJson(url, opts) {
    return fetch(url, opts || { cache: 'no-store' }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok || data.ok === false) {
          var err = new Error((data && data.error) || '请求失败（' + res.status + '）');
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  function emitAck(event, payload) {
    return new Promise(function (resolve) {
      if (!socket || !socket.connected) {
        resolve({ ok: false, error: '尚未连接到服务器，请稍候重试' });
        return;
      }
      socket.timeout(8000).emit(event, payload || {}, function (err, res) {
        if (err) resolve({ ok: false, error: '请求超时，请检查网络后重试' });
        else resolve(res || { ok: false, error: '服务端无响应' });
      });
    });
  }

  /* ------------------------------- 连接状态 ------------------------------- */

  function setConn(ok, text) {
    connected = !!ok;
    var pill = $('connStatus');
    var txt = $('connText');
    if (pill) pill.className = 'pill ' + (ok ? 'pill-ok' : (text === '连接中…' ? 'pill-warn' : 'pill-err'));
    if (txt) txt.textContent = text || (ok ? '已连接' : '已断开，重连中…');
  }

  function initSocket() {
    setConn(false, '连接中…');
    socket = window.io({ transports: ['websocket', 'polling'], reconnection: true, reconnectionDelay: 800, reconnectionDelayMax: 5000 });
    window.__wbSocket = socket;

    socket.on('connect', function () {
      setConn(true);
      tryResume();
      if (window.Studio && window.Studio.refresh) window.Studio.refresh();
    });
    socket.on('disconnect', function () {
      setConn(false, '已断开，重连中…');
    });
    socket.on('connect_error', function () {
      setConn(false, '已断开，重连中…');
    });

    socket.on('room', function (r) {
      onRoom(r);
    });
    socket.on('room-closed', function (data) {
      var reason = data && data.reason ? data.reason : '房间已关闭';
      resetLocalRoom(true);
      wbToast(reason, 'err');
    });
    socket.on('turn-timeout', function (data) {
      if (!room || !data) return;
      if (data.player === my.seat) wbToast('超时未落子，系统已自动替你落子', 'err');
      else wbToast('对手超时，系统已自动落子', 'ok');
    });
    socket.on('announce', function (data) {
      if (data && data.text) showAnnounce(data.text);
    });
    socket.on('server-restarting', function (data) {
      wbToast((data && data.reason) || '服务正在热更新，将自动重连…', 'err');
    });
    socket.on('force-reload', function () {
      wbToast('管理员已通知全员加载新版，正在刷新…', 'ok');
      setTimeout(function () { location.reload(); }, 500);
    });
    socket.on('service-state', function (data) {
      if (data) wbToast(data.paused ? '服务已暂停新对局' : '服务已恢复新对局', data.paused ? 'err' : 'ok');
      pollOps();
    });
    socket.on('version-updated', function () {
      checkVersion();
    });
    socket.on('studio-update', function (s) {
      latestStudio = s;
      updateCurrentRule();
      if (room) drawBoard();
    });
    socket.on('lobby-stats', function (s) {
      onLobbyStats(s);
    });
  }

  /* ------------------------------- 版本检查与刷新提示 ------------------------------- */

  function showRefresh() {
    var banner = $('refreshBanner');
    if (!banner) return;
    $('refreshText').textContent = '✨ 新版本已就绪（v' + (currentVersion || '新版本') + '），点击刷新即可体验';
    banner.classList.remove('hidden');
  }

  function hideRefresh() {
    var banner = $('refreshBanner');
    if (banner) banner.classList.add('hidden');
  }

  function applyVersionInfo(v, isInitial) {
    if (!v) return;
    currentVersion = v.version || '';
    if (isInitial || !loadedVersion) loadedVersion = currentVersion;
    clockSkew = (typeof v.serverNow === 'number' ? v.serverNow : Date.now()) - Date.now();
    var badge = $('versionBadge');
    if (badge) badge.textContent = 'v' + currentVersion;
    if (loadedVersion && currentVersion && currentVersion !== loadedVersion) showRefresh();
    else if (!isInitial) hideRefresh();
  }

  function loadVersion(isInitial) {
    return fetchJson('/api/version').then(function (v) {
      applyVersionInfo(v, isInitial);
    }).catch(function () { /* ignore */ });
  }

  function checkVersion() {
    return loadVersion(false);
  }

  /* ------------------------------- 游戏类型与大厅 ------------------------------- */

  function selectGame(id) {
    if (!findDef(id)) return;
    selectedGame = id;
    localStorage.setItem('wb_game', id);
    renderGameCards();
    updateCurrentRule();
    if (window.Studio && window.Studio.selectLogicGame) window.Studio.selectLogicGame(id);
  }

  function updateCurrentRule() {
    var box = $('currentRule');
    if (!box) return;
    var def = findDef(room ? room.gameId : selectedGame);
    if (!def) {
      box.textContent = '—';
      return;
    }
    var rule = latestStudio && latestStudio.summaries && latestStudio.summaries[def.id] ? latestStudio.summaries[def.id] : def.summary;
    box.textContent = def.name + ' · ' + rule;
    // 同步卡片上的规则行
    var cards = document.querySelectorAll('#gameCards .game-card');
    for (var i = 0; i < cards.length; i++) {
      var gid = cards[i].getAttribute('data-game');
      var gdef = findDef(gid);
      var ruleEl = cards[i].querySelector('.game-card-rule');
      if (gdef && ruleEl) {
        var r = latestStudio && latestStudio.summaries && latestStudio.summaries[gdef.id] ? latestStudio.summaries[gdef.id] : gdef.summary;
        ruleEl.textContent = r;
      }
    }
  }

  function renderGameCards() {
    var host = $('gameCards');
    if (!host) return;
    host.textContent = '';
    catalog.forEach(function (def) {
      var card = el('button', 'game-card' + (def.id === selectedGame ? ' selected' : ''));
      card.type = 'button';
      card.setAttribute('data-game', def.id);
      var top = el('div', 'game-card-top');
      top.appendChild(el('span', 'game-card-name', def.name));
      top.appendChild(el('span', 'badge ' + (def.family === 'realtime' ? 'badge-realtime' : 'badge-turn'), def.familyName));
      card.appendChild(top);
      card.appendChild(el('div', 'game-card-tag', def.tagline || ''));
      card.appendChild(el('div', 'game-card-desc', def.desc || ''));
      var onlineRow = el('div', 'game-card-online');
      onlineRow.setAttribute('data-online', def.id);
      card.appendChild(onlineRow);
      var rule = latestStudio && latestStudio.summaries && latestStudio.summaries[def.id] ? latestStudio.summaries[def.id] : def.summary;
      card.appendChild(el('div', 'game-card-rule', rule || ''));
      card.addEventListener('click', function () {
        selectGame(def.id);
        if (window.Studio && window.Studio.switchTab && !room) {
          /* 仅同步创作区底层逻辑页签，不强制切换用户当前所在分页 */
          window.Studio.selectLogicGame(def.id);
        }
      });
      host.appendChild(card);
    });
    updateLobbyCounts();
  }

  /* ------------------------------- 大厅在线人数与可加入房间 ------------------------------- */

  function onLobbyStats(s) {
    if (!s || !s.games) return;
    lobbyStats = s;
    updateLobbyCounts();
    renderLobbyRooms();
  }

  function loadLobby() {
    return fetchJson('/api/lobby').then(onLobbyStats).catch(function () { /* ignore */ });
  }

  function gameOnlineInfo(id) {
    var g = lobbyStats && lobbyStats.games ? lobbyStats.games[id] : null;
    return g || { online: 0, waiting: 0, playing: 0, rooms: 0 };
  }

  function updateLobbyCounts() {
    var cards = document.querySelectorAll('#gameCards .game-card');
    for (var i = 0; i < cards.length; i++) {
      var gid = cards[i].getAttribute('data-game');
      var g = gameOnlineInfo(gid);
      var row = cards[i].querySelector('.game-card-online');
      if (!row) continue;
      row.textContent = '';
      row.appendChild(el('i', 'online-dot' + (g.online > 0 ? ' on' : '')));
      row.appendChild(document.createTextNode(g.online > 0 ? '在线 ' + g.online + ' 人' : '暂无在线'));
      if (g.waiting > 0) row.appendChild(el('b', 'online-join', '可加入 ' + g.waiting + ' 间'));
      else if (g.playing > 0) row.appendChild(el('b', 'online-play', '对战中 ' + g.playing + ' 间'));
      row.classList.toggle('has-online', g.online > 0);
    }
    var hint = $('lobbyOnlineHint');
    if (hint) {
      var s = lobbyStats || {};
      var joinable = s.joinable && s.joinable.length ? s.joinable.length : 0;
      hint.textContent = '当前在线 ' + (s.online || 0) + ' 人 · 可加入 ' + joinable + ' 间';
    }
  }

  function renderLobbyRooms() {
    var host = $('lobbyRooms');
    if (!host) return;
    host.textContent = '';
    var list = (lobbyStats && lobbyStats.joinable) || [];
    if (!list.length) {
      host.appendChild(el('div', 'lobby-rooms-empty', '暂时没有等待中的房间：选一种玩法，点「创建房间」或「快速匹配」，你的房间会实时出现在这里，好友可直接点「加入房间」。'));
      return;
    }
    list.forEach(function (r) {
      var row = el('div', 'lobby-room');
      row.setAttribute('data-code', r.code);
      var info = el('div', 'lobby-room-info');
      var title = el('div', 'lobby-room-title');
      title.appendChild(el('span', 'badge badge-game', r.gameName));
      title.appendChild(el('strong', 'lobby-room-code', r.code));
      title.appendChild(el('span', 'pill pill-warn', (r.host || '房主') + ' 等待中'));
      info.appendChild(title);
      info.appendChild(el('div', 'lobby-room-sub', '1 / 2 人 · ' + (r.summary || '')));
      var btn = el('button', 'btn btn-small btn-primary', '加入房间');
      btn.type = 'button';
      btn.addEventListener('click', function () {
        joinRoomFromLobby(r.code);
      });
      row.appendChild(info);
      row.appendChild(btn);
      host.appendChild(row);
    });
  }

  function joinRoomFromLobby(code) {
    if (!code) return;
    var name = nameFromInput();
    if (!name) {
      wbToast('请先填写昵称，再点击「加入房间」', 'err');
      var input = $('nickname');
      if (input) input.focus();
      return;
    }
    clearUrlRoomParam();
    joinRoomFlow(code, name);
  }

  function showInvite(code) {
    var banner = $('inviteBanner');
    if (!banner) return;
    $('inviteCode').textContent = code;
    var input = $('inviteName');
    if (input && !input.value) input.value = nameFromInput() || savedName();
    banner.classList.remove('hidden');
  }

  function hideInvite() {
    var banner = $('inviteBanner');
    if (banner) banner.classList.add('hidden');
  }

  function urlRoomCode() {
    try {
      return (new URLSearchParams(location.search).get('room') || '').trim().toUpperCase();
    } catch (e) {
      return '';
    }
  }

  function clearUrlRoomParam() {
    try {
      var u = new URL(location.href);
      if (u.searchParams.has('room')) {
        u.searchParams.delete('room');
        history.replaceState(null, '', u.pathname + (u.searchParams.toString() ? '?' + u.searchParams.toString() : '') + u.hash);
      }
    } catch (e) { /* ignore */ }
  }

  function tryResume() {
    var fromUrl = urlRoomCode();
    var stored = localStorage.getItem('wb_room') || '';
    var code = fromUrl || stored;
    if (!code) return;
    emitAck('resume', { token: token, code: code }).then(function (res) {
      if (res && res.ok) {
        enterRoomLocal(res.code, res.seat);
        if (room && room.code === res.code) renderRoom();
      } else {
        if (room) resetLocalRoom(true);
        if (fromUrl) {
          showInvite(fromUrl);
        } else {
          localStorage.removeItem('wb_room');
          if (stored) wbToast('原房间已失效，已返回大厅', 'err');
        }
      }
    });
  }

  function enterRoomLocal(code, seat) {
    my.code = code;
    if (seat !== null && seat !== undefined) my.seat = seat;
    localStorage.setItem('wb_room', code);
    hideInvite();
    var home = $('lobbyHome');
    var view = $('roomView');
    if (home) home.classList.add('hidden');
    if (view) view.classList.remove('hidden');
    clearUrlRoomParam();
  }

  function resetLocalRoom(silent) {
    room = null;
    my.code = null;
    my.seat = null;
    localStorage.removeItem('wb_room');
    prevSnap = { code: null, moveCount: 0, eatSeq: 0, winner: 0 };
    var home = $('lobbyHome');
    var view = $('roomView');
    if (home) home.classList.remove('hidden');
    if (view) view.classList.add('hidden');
    if (!silent) hideInvite();
    var overlay = $('resultOverlay');
    if (overlay) overlay.classList.add('hidden');
    updateCurrentRule();
  }

  /* ------------------------------- 房间操作 ------------------------------- */

  function createRoom() {
    var name = nameFromInput();
    if (!name) {
      wbToast('请先填写昵称', 'err');
      var input = $('nickname');
      if (input) input.focus();
      return;
    }
    emitAck('create-room', { game: selectedGame, name: name, token: token }).then(function (res) {
      if (!res.ok) {
        wbToast(res.error || '创建房间失败', 'err');
        return;
      }
      enterRoomLocal(res.code, res.seat);
      if (room && room.code === res.code) renderRoom();
      wbToast(res.resumed ? '已回到你的房间 ' + res.code : '房间已创建，复制邀请链接发给好友吧', 'ok');
    });
  }

  function quickMatch() {
    var name = nameFromInput();
    if (!name) {
      wbToast('请先填写昵称', 'err');
      var input = $('nickname');
      if (input) input.focus();
      return;
    }
    emitAck('quick-match', { game: selectedGame, name: name, token: token }).then(function (res) {
      if (!res.ok) {
        wbToast(res.error || '快速匹配失败', 'err');
        return;
      }
      enterRoomLocal(res.code, res.seat);
      if (room && room.code === res.code) renderRoom();
      wbToast(res.resumed ? '已回到你的房间 ' + res.code : '匹配成功，房间号 ' + res.code, 'ok');
    });
  }

  function joinRoomFlow(code, name) {
    emitAck('join-room', { code: code, name: name, token: token }).then(function (res) {
      if (res.ok) {
        enterRoomLocal(res.code, res.seat);
        if (room && room.code === res.code) renderRoom();
        wbToast(res.resumed ? '已回到原座位' : '已加入房间 ' + res.code, 'ok');
        return;
      }
      // 若此前还留在别的房间，尝试先退出再重试一次
      if (res.error && res.error.indexOf('已在房间') >= 0) {
        emitAck('resume', { token: token }).then(function (rr) {
          if (rr && rr.ok) {
            emitAck('leave', {}).then(function () {
              emitAck('join-room', { code: code, name: name, token: token }).then(function (res2) {
                if (res2.ok) {
                  enterRoomLocal(res2.code, res2.seat);
                  if (room && room.code === res2.code) renderRoom();
                  wbToast('已加入房间 ' + res2.code, 'ok');
                } else {
                  wbToast(res2.error || '加入房间失败', 'err');
                }
              });
            });
          } else {
            wbToast(res.error, 'err');
          }
        });
      } else {
        wbToast(res.error || '加入房间失败', 'err');
      }
    });
  }

  function joinFromInput() {
    var codeInput = $('joinCodeInput');
    var code = (codeInput ? codeInput.value : '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      wbToast('请输入 6 位房间号（大写字母 / 数字）', 'err');
      if (codeInput) codeInput.focus();
      return;
    }
    var name = nameFromInput();
    if (!name) {
      wbToast('请先填写昵称', 'err');
      var input = $('nickname');
      if (input) input.focus();
      return;
    }
    clearUrlRoomParam();
    joinRoomFlow(code, name);
  }

  function joinFromInvite() {
    var code = ($('inviteCode') ? $('inviteCode').textContent : '').trim().toUpperCase();
    var inviteInput = $('inviteName');
    var name = inviteInput ? inviteInput.value.trim().slice(0, 12) : '';
    if (!name) {
      wbToast('请输入昵称后再加入', 'err');
      if (inviteInput) inviteInput.focus();
      return;
    }
    localStorage.setItem('wb_name', name);
    var nick = $('nickname');
    if (nick && !nick.value) nick.value = name;
    clearUrlRoomParam();
    joinRoomFlow(code, name);
  }

  function copyInviteLink() {
    if (!my.code) return;
    var url = location.origin + '/?room=' + my.code;
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = url;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        wbToast('邀请链接已复制：' + url, 'ok');
      } catch (e) {
        wbToast('请手动复制链接：' + url, 'ok');
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () {
        wbToast('邀请链接已复制，发给好友即可联机：' + url, 'ok');
      }).catch(fallback);
    } else {
      fallback();
    }
  }

  function toggleReady() {
    if (!room || room.status !== 'waiting') return;
    var me = findMe();
    var next = !(me && me.ready);
    emitAck('ready', { ready: next }).then(function (res) {
      if (!res.ok) wbToast(res.error || '操作失败', 'err');
    });
  }

  function rematch() {
    emitAck('rematch', {}).then(function (res) {
      if (!res.ok) {
        wbToast(res.error || '发起再来一局失败', 'err');
        return;
      }
      if (!res.started) wbToast('已同意再来一局，等待对手确认…', 'ok');
    });
  }

  function leaveRoom() {
    emitAck('leave', {}).then(function () {
      resetLocalRoom(false);
      wbToast('已离开房间', 'ok');
    });
  }

  function findMe() {
    if (!room || my.seat === null) return null;
    for (var i = 0; i < room.players.length; i++) {
      if (room.players[i].seat === my.seat) return room.players[i];
    }
    return null;
  }

  /* ------------------------------- 房间渲染 ------------------------------- */

  function onRoom(r) {
    var oldRoom = room;
    room = r;
    enterRoomLocal(r.code, my.seat);
    var eng = r.engine;
    var sameRoom = oldRoom && oldRoom.code === r.code && prevSnap.code === r.code;
    if (sameRoom && eng) {
      if (eng.kind === 'grid') {
        if (eng.moveCount > prevSnap.moveCount && eng.lastMove) {
          triggerGridMoveFx(eng.lastMove);
          if (window.Studio && window.Studio.playSfx) window.Studio.playSfx('move');
        }
      } else if (eng.kind === 'snake') {
        if (eng.eatSeq > prevSnap.eatSeq && eng.lastEat) {
          triggerSnakeEatFx(eng.lastEat);
          if (window.Studio && window.Studio.playSfx) window.Studio.playSfx('eat');
        }
      }
      if (eng.winner && !prevSnap.winner) triggerWinFx(eng);
    }
    prevSnap = {
      code: r.code,
      moveCount: eng ? eng.moveCount : 0,
      eatSeq: eng ? eng.eatSeq : 0,
      winner: eng ? eng.winner : 0,
    };
    renderRoom();
  }

  function statusText(status) {
    if (status === 'waiting') return '等待中';
    if (status === 'playing') return '对局中';
    if (status === 'ended') return '已结束';
    return status;
  }

  function renderRoom() {
    if (!room) return;
    var home = $('lobbyHome');
    var view = $('roomView');
    if (home) home.classList.add('hidden');
    if (view) view.classList.remove('hidden');

    $('roomGameTag').textContent = room.gameName + ' · ' + room.familyName;
    $('roomCode').textContent = room.code;
    var st = $('roomStatusTag');
    st.textContent = statusText(room.status);
    st.className = 'pill ' + (room.status === 'playing' ? 'pill-ok' : room.status === 'ended' ? 'pill-err' : 'pill-warn');

    renderPlayers();
    $('roomRule').textContent = '规则：' + room.summary;

    // 结算浮层
    var overlay = $('resultOverlay');
    var eng = room.engine;
    if (room.status === 'ended' && eng) {
      overlay.classList.remove('hidden');
      var winner = eng.winner || 0;
      var title, sub;
      if (winner === 3) {
        title = '平局';
      } else {
        var wName = room.seatNames[winner - 1] || '';
        var wPlayer = null;
        for (var i = 0; i < room.players.length; i++) if (room.players[i].seat === winner) wPlayer = room.players[i];
        if (winner === my.seat) title = '🎉 你获胜了！';
        else title = (wPlayer ? wPlayer.name : wName) + ' 获胜';
      }
      sub = eng.winnerReason || '';
      if (eng.kind === 'grid' && room.gameId === 'reversi' && eng.counts) {
        sub += '（黑棋 ' + eng.counts[1] + ' : 白棋 ' + eng.counts[2] + '）';
      }
      $('resultTitle').textContent = title;
      $('resultSub').textContent = sub;
      var votes = room.rematchVotes || [];
      var mineVoted = my.seat !== null && votes.indexOf(my.seat) >= 0;
      var rematchBtn = $('rematchBtn');
      rematchBtn.disabled = mineVoted || room.players.length < 2;
      rematchBtn.textContent = mineVoted ? '已同意，等待对手…' : '再来一局';
      var note = '';
      if (room.players.length < 2) note = '对手已离开，返回大厅重新匹配吧。';
      else if (votes.length) {
        note = '已同意：' + votes.map(function (s) {
          var pp = null;
          for (var k = 0; k < room.players.length; k++) if (room.players[k].seat === s) pp = room.players[k];
          return pp ? pp.name : ('座位' + s);
        }).join('、') + '（双方同意后自动开始）';
      } else {
        note = '双方都同意后自动开始下一局。';
      }
      $('rematchNote').textContent = note;
    } else {
      overlay.classList.add('hidden');
      var resetRematch = $('rematchBtn');
      if (resetRematch) {
        resetRematch.disabled = false;
        resetRematch.textContent = '再来一局';
      }
      var resetNote = $('rematchNote');
      if (resetNote) resetNote.textContent = '';
    }

    // 准备按钮
    var actionRow = $('roomActionRow');
    var readyBtn = $('readyBtn');
    if (room.status === 'waiting') {
      actionRow.classList.remove('hidden');
      var me = findMe();
      readyBtn.disabled = false;
      readyBtn.textContent = me && me.ready ? '取消准备' : '准备';
    } else {
      actionRow.classList.add('hidden');
    }

    // 贪吃蛇方向键、皮肤选择与提示
    var pad = $('snakePad');
    if (room.view === 'snake') pad.classList.remove('hidden');
    else pad.classList.add('hidden');
    renderSnakeSkinRow();

    var hint = $('controlHint');
    if (!hint) { /* noop */ } else if (room.view === 'snake') {
      hint.textContent = '方向键 / WASD / 屏幕方向键控制转向（不能直接掉头）；吃果实变长，撞墙/撞到身体/迎头相撞即出局。';
    } else if (room.gameId === 'connect4') {
      hint.textContent = '点击某一列，棋子会落到该列最低的空位；横、竖、斜连成 ' + (eng ? eng.winLength : 4) + ' 子获胜。';
    } else if (room.gameId === 'reversi') {
      hint.textContent = '点击可夹击翻转对方棋子的位置（棋盘上浅色点为合法落点）；无处可下自动跳过，终局按棋子数判胜。';
    } else {
      hint.textContent = '点击棋盘格子落子；' + (room.seatNames[0] || '先手') + '与' + (room.seatNames[1] || '后手') + '轮流行动。';
    }

    var board = $('board');
    if (board) board.className = canPlay() ? '' : 'no-input';

    updateTurnHint();
    drawBoard();
    ensureSnakeTicker();
  }

  function renderPlayers() {
    var host = $('playersList');
    if (!host || !room) return;
    host.textContent = '';
    var eng = room.engine;
    for (var seat = 1; seat <= 2; seat++) {
      var p = null;
      for (var i = 0; i < room.players.length; i++) if (room.players[i].seat === seat) p = room.players[i];
      var slot = el('div', 'player-slot');
      slot.setAttribute('data-seat', String(seat));
      if (!p) slot.classList.add('empty');
      if (p && p.seat === my.seat) slot.classList.add('me');
      if (p && !p.connected) slot.classList.add('offline');
      if (p && eng && room.status === 'playing' && room.view === 'grid' && eng.current === seat) slot.classList.add('is-turn');
      if (p && eng && room.status === 'ended' && eng.winner === seat) slot.classList.add('is-winner');

      var label = room.seatNames[seat - 1] || ('座位 ' + seat);
      var badge = el('span', 'player-seat-badge', label.slice(0, 2));
      slot.appendChild(badge);

      var meta = el('div', 'player-meta');
      if (p) {
        var nameRow = el('div', 'player-name');
        nameRow.appendChild(document.createTextNode(p.name));
        meta.appendChild(nameRow);
        meta.appendChild(el('div', 'player-sub', label + (p.seat === my.seat ? ' · 你' : '') + (p.seat === 1 ? ' · 房主' : '')));
      } else {
        meta.appendChild(el('div', 'player-name', '等待加入…'));
        meta.appendChild(el('div', 'player-sub', label + ' · 空位'));
      }
      slot.appendChild(meta);

      if (p) {
        if (p.seat === my.seat) slot.appendChild(el('span', 'player-flag you', '你'));
        if (!p.connected) {
          slot.appendChild(el('span', 'player-flag offline', '掉线'));
        } else if (room.status === 'waiting') {
          slot.appendChild(el('span', 'player-flag' + (p.ready ? ' ready' : ''), p.ready ? '已准备' : '未准备'));
        } else if (room.status === 'ended' && eng) {
          if (eng.winner === 3) slot.appendChild(el('span', 'player-flag', '平局'));
          else if (eng.winner === seat) slot.appendChild(el('span', 'player-flag ready', '获胜'));
          else slot.appendChild(el('span', 'player-flag', '惜败'));
        } else if (eng && room.view === 'grid') {
          slot.appendChild(el('span', 'player-flag' + (eng.current === seat ? ' ready' : ''), eng.current === seat ? '落子中' : '等待'));
        } else if (eng && room.view === 'snake') {
          var sn = eng.snakes && eng.snakes[seat - 1];
          slot.appendChild(el('span', 'player-flag' + (sn && sn.alive ? ' ready' : ''), sn ? (sn.alive ? '存活 · ' + sn.score + ' 分' : '已出局 · ' + sn.score + ' 分') : '对战中'));
        }
      }
      host.appendChild(slot);
    }
  }

  function updateTurnHint() {
    var hint = $('turnHint');
    if (!hint) return;
    if (!room) {
      hint.textContent = '—';
      return;
    }
    if (room.status === 'waiting') {
      if (room.players.length < 2) hint.textContent = '等待对手加入：点击「🔗 复制邀请链接」发给好友';
      else hint.textContent = '双方已就位，点击「准备」开始对局';
      return;
    }
    if (!room.engine) {
      hint.textContent = '等待对局开始…';
      return;
    }
    var eng = room.engine;
    if (room.status === 'ended') {
      if (eng.winner === 3) hint.textContent = '对局结束 · 平局';
      else {
        var wp = null;
        for (var i = 0; i < room.players.length; i++) if (room.players[i].seat === eng.winner) wp = room.players[i];
        hint.textContent = '对局结束 · ' + (wp ? wp.name : room.seatNames[(eng.winner || 1) - 1]) + '（' + room.seatNames[(eng.winner || 1) - 1] + '）获胜';
      }
      return;
    }
    if (room.view === 'snake') {
      var s = eng.snakes && eng.snakes[my.seat - 1];
      hint.textContent = s && s.alive ? '实时对战中 · 你是 ' + room.seatNames[my.seat - 1] + '，用方向键 / WASD / 屏幕方向键转向' : '你的蛇已出局，等待本局结算…';
      return;
    }
    var curLabel = room.seatNames[(eng.current || 1) - 1] || ('座位 ' + eng.current);
    var cd = '';
    if (room.turnDeadline) {
      var remain = Math.max(0, Math.ceil((room.turnDeadline - (Date.now() + clockSkew)) / 1000));
      cd = ' · 倒计时 ' + remain + 's';
    }
    if (eng.current === my.seat) hint.textContent = '轮到你了（' + curLabel + '）· 请落子' + cd;
    else hint.textContent = '等待对手（' + curLabel + '）落子' + cd;
  }

  function tickCountdown() {
    if (room && room.status === 'playing' && room.view === 'grid') updateTurnHint();
  }

  /* ------------------------------- 棋盘渲染 ------------------------------- */

  function canPlay() {
    return !!(room && room.status === 'playing' && room.engine && room.view === 'grid' && room.engine.current === my.seat);
  }

  function roundRect(ctx, x, y, w, h, r) {
    var rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function palette() {
    if (window.Studio && window.Studio.getPalette) return window.Studio.getPalette();
    return ['#0b1424', '#17304f', '#5e93c9', '#bfe0ff', '#ffffff'];
  }

  function drawBoard() {
    var cv = $('board');
    if (!cv || !room || !room.engine) return;
    var eng = room.engine;
    var wrap = $('boardWrap');
    if (!wrap) return;
    var pal = palette();
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var availW = wrap.clientWidth || 560;
    if (availW < 60) availW = 560;
    var cssW = Math.min(560, availW);
    var cssH = Math.max(180, Math.round(cssW * eng.rows / eng.cols));
    // 当容器比 560 窄时，画布 CSS 宽度 100%，使用容器宽度绘制坐标
    cssW = availW;
    cssH = Math.max(180, Math.round(cssW * eng.rows / eng.cols));
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    if (eng.kind === 'snake') {
      if (window.SnakeArt && window.SnakeArt.drawScene) {
        lastMetrics = window.SnakeArt.drawScene(ctx, 0, 0, cssW, cssH, {
          cols: eng.cols,
          rows: eng.rows,
          pad: 8,
          skin: activeSnakeSkin(eng),
          snakes: eng.snakes || [],
          food: eng.food,
          now: Date.now(),
        });
      } else {
        drawSnakeLegacy(ctx, cssW, cssH, eng, pal);
      }
      return;
    }

    var cols = eng.cols, rows = eng.rows;
    var pad = Math.max(10, Math.round(Math.min(cssW, cssH) * 0.045));
    var cellW = (cssW - pad * 2) / cols;
    var cellH = (cssH - pad * 2) / rows;
    lastMetrics = { kind: 'grid', cssW: cssW, cssH: cssH, pad: pad, cellW: cellW, cellH: cellH, cols: cols, rows: rows };

    // 背景与棋盘底
    var bgGrad = ctx.createLinearGradient(0, 0, cssW, cssH);
    bgGrad.addColorStop(0, pal[0] || '#0b1424');
    bgGrad.addColorStop(1, pal[1] || '#17304f');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, cssW, cssH);

    var boardX = pad, boardY = pad, boardW = cols * cellW, boardH = rows * cellH;
    ctx.save();
    roundRect(ctx, boardX, boardY, boardW, boardH, Math.min(14, cellW * 0.4));
    ctx.clip();
    var plate = ctx.createLinearGradient(boardX, boardY, boardX + boardW, boardY + boardH);
    plate.addColorStop(0, 'rgba(255,255,255,0.09)');
    plate.addColorStop(1, 'rgba(0,0,0,0.22)');
    ctx.fillStyle = plate;
    ctx.fillRect(boardX, boardY, boardW, boardH);
    ctx.restore();

    // 网格线
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    for (var i = 0; i <= cols; i++) {
      var gx = Math.round(pad + i * cellW) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, pad);
      ctx.lineTo(gx, pad + rows * cellH);
      ctx.stroke();
    }
    for (var j = 0; j <= rows; j++) {
      var gy = Math.round(pad + j * cellH) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad, gy);
      ctx.lineTo(pad + cols * cellW, gy);
      ctx.stroke();
    }

    // 合法落点提示（黑白棋）
    if (eng.variant === 'reversi' && eng.legal && eng.legal.length && room.status === 'playing') {
      ctx.fillStyle = currentAccentColor();
      ctx.globalAlpha = 0.55;
      eng.legal.forEach(function (p) {
        var c = cellCenter(lastMetrics, p.x, p.y);
        ctx.beginPath();
        ctx.arc(c.x, c.y, Math.min(cellW, cellH) * 0.1, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
    }

    // 悬停列提示（四子棋）
    if (eng.gravity && room.status === 'playing') {
      // 不追踪悬停，仅高亮最后落子所在列
    }

    // 棋子 / 标记
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var v = eng.board[y][x];
        if (!v) continue;
        var cc = cellCenter(lastMetrics, x, y);
        drawPiece(ctx, cc.x, cc.y, Math.min(cellW, cellH), v, room.gameId);
      }
    }

    // 最后落子标记
    if (eng.lastMove && !eng.winner) {
      var lm = cellCenter(lastMetrics, eng.lastMove.x, eng.lastMove.y);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(lm.x, lm.y, Math.min(cellW, cellH) * 0.44, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // 获胜连线高亮
    if (eng.winLine && eng.winLine.length) {
      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 3;
      ctx.shadowColor = '#ffd166';
      ctx.shadowBlur = 12;
      eng.winLine.forEach(function (p) {
        var c = cellCenter(lastMetrics, p.x, p.y);
        ctx.beginPath();
        ctx.arc(c.x, c.y, Math.min(cellW, cellH) * 0.42, 0, Math.PI * 2);
        ctx.stroke();
      });
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
    }
  }

  function currentAccentColor() {
    try {
      return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2f6fed';
    } catch (e) {
      return '#2f6fed';
    }
  }

  function cellCenter(m, x, y) {
    return { x: m.pad + (x + 0.5) * m.cellW, y: m.pad + (y + 0.5) * m.cellH };
  }

  function drawPiece(ctx, cx, cy, cell, player, gameId) {
    var r = cell * 0.37;
    if (gameId === 'tictactoe') {
      ctx.strokeStyle = player === 1 ? '#7cc4ff' : '#ffd166';
      ctx.lineWidth = Math.max(3, cell * 0.14);
      ctx.lineCap = 'round';
      var d = r * 0.72;
      if (player === 1) {
        ctx.beginPath();
        ctx.moveTo(cx - d, cy - d);
        ctx.lineTo(cx + d, cy + d);
        ctx.moveTo(cx + d, cy - d);
        ctx.lineTo(cx - d, cy + d);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(cx, cy, d, 0, Math.PI * 2);
        ctx.stroke();
      }
      return;
    }

    var colors;
    if (gameId === 'connect4') {
      colors = player === 1 ? { a: '#ff7a6b', b: '#d92d20', stroke: 'rgba(255,255,255,.35)' } : { a: '#ffe08a', b: '#e0a800', stroke: 'rgba(255,255,255,.35)' };
    } else if (gameId === 'reversi') {
      colors = player === 1 ? { a: '#3b4a5d', b: '#0b1118', stroke: 'rgba(255,255,255,.28)' } : { a: '#ffffff', b: '#d6d0c0', stroke: 'rgba(0,0,0,.28)' };
    } else {
      colors = player === 1 ? { a: '#3b4a5d', b: '#0b1118', stroke: 'rgba(255,255,255,.28)' } : { a: '#ffffff', b: '#d6d0c0', stroke: 'rgba(0,0,0,.28)' };
    }
    var g = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.15, cx, cy, r);
    g.addColorStop(0, colors.a);
    g.addColorStop(1, colors.b);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = colors.stroke;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  /* --------------------------- 皮肤配色工具（拖尾 / 流光） --------------------------- */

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
    var alpha = Math.max(0, Math.min(1, a));
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + alpha.toFixed(3) + ')';
  }

  function mixColor(a, b, t) {
    var x = parseColor(a), y = parseColor(b);
    var k = Math.max(0, Math.min(1, t));
    return 'rgb(' + Math.round(x[0] + (y[0] - x[0]) * k) + ',' + Math.round(x[1] + (y[1] - x[1]) * k) + ',' + Math.round(x[2] + (y[2] - x[2]) * k) + ')';
  }

  // 五行元素粒子：金=四角星，木=叶片，水=气泡环，火=焰滴，土=岩晶
  function snakeSpark(ctx, element, x, y, r, alpha, color) {
    if (r <= 0.4) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color || '#ffffff';
    if (element === 'metal') {
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.quadraticCurveTo(x, y, x, y + r);
      ctx.quadraticCurveTo(x, y, x - r, y);
      ctx.quadraticCurveTo(x, y, x, y - r);
      ctx.fill();
    } else if (element === 'wood') {
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * 0.45, -0.7, 0, Math.PI * 2);
      ctx.fill();
    } else if (element === 'water') {
      ctx.strokeStyle = color || '#ffffff';
      ctx.lineWidth = Math.max(1, r * 0.35);
      ctx.beginPath();
      ctx.arc(x, y, r * 0.7, 0, Math.PI * 2);
      ctx.stroke();
    } else if (element === 'fire') {
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.quadraticCurveTo(x + r * 0.8, y + r * 0.2, x, y + r * 0.7);
      ctx.quadraticCurveTo(x - r * 0.8, y + r * 0.2, x, y - r);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r * 0.7, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r * 0.7, y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // 兜底：仅当 /snake-art.js 未加载时使用的旧版方块绘制
  function drawSnakeLegacy(ctx, cssW, cssH, eng, pal) {
    var skin = activeSnakeSkin(eng);
    var cols = eng.cols, rows = eng.rows;
    var pad = 8;
    var cellW = (cssW - pad * 2) / cols;
    var cellH = (cssH - pad * 2) / rows;
    lastMetrics = { kind: 'snake', cssW: cssW, cssH: cssH, pad: pad, cellW: cellW, cellH: cellH, cols: cols, rows: rows };

    var bg = ctx.createLinearGradient(0, 0, cssW, cssH);
    bg.addColorStop(0, pal[0] || '#0b1424');
    bg.addColorStop(1, pal[1] || '#17304f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cssW, cssH);

    // 五行元素氛围光晕（横向铺开，让整套皮肤更华丽）
    var aura = ctx.createRadialGradient(cssW / 2, cssH / 2, Math.min(cssW, cssH) * 0.04, cssW / 2, cssH / 2, Math.max(cssW, cssH) * 0.62);
    aura.addColorStop(0, skin.aura || colorAlpha(skin.glow || '#ffffff', 0.14));
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, cssW, cssH);

    // 棋盘格
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        if ((x + y) % 2 === 0) {
          ctx.fillStyle = skin.grid || 'rgba(255,255,255,0.035)';
          ctx.fillRect(pad + x * cellW, pad + y * cellH, cellW, cellH);
        }
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad + 0.5, pad + 0.5, cols * cellW - 1, rows * cellH - 1);

    // 食物
    if (eng.food) {
      var fc = cellCenter(lastMetrics, eng.food.x, eng.food.y);
      var pulse = 0.5 + 0.5 * Math.sin(Date.now() / 220);
      var fr = Math.min(cellW, cellH) * (0.24 + 0.05 * pulse);
      ctx.save();
      ctx.shadowColor = skin.glow || '#ff5d5d';
      ctx.shadowBlur = 14 + 8 * pulse;
      var fg = ctx.createRadialGradient(fc.x - fr * 0.3, fc.y - fr * 0.3, fr * 0.1, fc.x, fc.y, fr);
      var foodColors = skin.food || ['#ffd0c0', '#ff6b5d', '#c32222'];
      fg.addColorStop(0, foodColors[0]);
      fg.addColorStop(0.5, foodColors[1]);
      fg.addColorStop(1, foodColors[2]);
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(fc.x, fc.y, fr, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    var nowMs = Date.now();
    var cell = Math.min(cellW, cellH);
    var paletteSnake = skin.snakes || ['#ffd166', '#e2e8f0'];
    var trailPalette = skin.trail || paletteSnake;

    // ① 拖尾：沿蛇尾方向向外延伸的渐隐残影（流动相位让它看起来在拖曳）
    (eng.snakes || []).forEach(function (s, idx) {
      var body = s.body || [];
      var n = body.length;
      if (!s.alive || n < 2) return;
      var tail = cellCenter(lastMetrics, body[n - 1].x, body[n - 1].y);
      var prev = cellCenter(lastMetrics, body[n - 2].x, body[n - 2].y);
      var tdx = tail.x - prev.x, tdy = tail.y - prev.y;
      var tlen = Math.sqrt(tdx * tdx + tdy * tdy);
      if (tlen < cell * 0.2 || tlen > cell * 1.6) return; // 穿墙瞬移不画拖尾
      var ux = tdx / tlen, uy = tdy / tlen;
      var trailColor = trailPalette[idx] || trailPalette[0] || skin.glow || '#ffffff';
      var phase = (nowMs / 460) % 1;
      ctx.save();
      for (var g = 0; g < 8; g++) {
        var f = (g + phase) / 8;
        var dist = f * cell * 1.9;
        var rad = cell * (0.74 - f * 0.5);
        var gx = tail.x + ux * dist, gy = tail.y + uy * dist;
        var gr = ctx.createRadialGradient(gx, gy, 0, gx, gy, rad);
        gr.addColorStop(0, colorAlpha(trailColor, (1 - f) * 0.5));
        gr.addColorStop(1, colorAlpha(trailColor, 0));
        ctx.fillStyle = gr;
        ctx.beginPath();
        ctx.arc(gx, gy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    });

    // ② 蛇身：外发光 + 渐变 + 沿身体流动的高光
    (eng.snakes || []).forEach(function (s, idx) {
      var baseColor = paletteSnake[idx] || paletteSnake[0];
      var tailColor = trailPalette[idx] || baseColor;
      var body = s.body || [];
      var n = body.length;
      if (!n) return;
      ctx.save();
      for (var k = n - 1; k >= 0; k--) {
        var c = cellCenter(lastMetrics, body[k].x, body[k].y);
        var shrink = k === 0 ? 0.08 : 0.16;
        var w = cellW * (1 - shrink);
        var h = cellH * (1 - shrink);
        var flow = 0.5 + 0.5 * Math.sin((nowMs / 820 - k * 0.42) * Math.PI * 2);
        var bodyColor = k === 0 ? baseColor : mixColor(baseColor, tailColor, (k / Math.max(1, n - 1)) * 0.38);
        ctx.save();
        ctx.globalAlpha = s.alive ? 1 : 0.3;
        ctx.shadowColor = skin.glow || baseColor;
        ctx.shadowBlur = s.alive ? (k === 0 ? 18 : 9 + 9 * flow) : 0;
        if (k === 0) {
          // 蛇头：亮边 + 本色填充
          ctx.fillStyle = skin.head || '#ffffff';
          roundRect(ctx, c.x - w / 2, c.y - h / 2, w, h, Math.min(w, h) * 0.32);
          ctx.fill();
          ctx.fillStyle = bodyColor;
          roundRect(ctx, c.x - w / 2 + 2, c.y - h / 2 + 2, w - 4, h - 4, Math.min(w, h) * 0.26);
          ctx.fill();
        } else {
          var grad = ctx.createLinearGradient(c.x - w / 2, c.y - h / 2, c.x + w / 2, c.y + h / 2);
          grad.addColorStop(0, mixColor(bodyColor, '#ffffff', 0.1 + 0.4 * flow));
          grad.addColorStop(1, bodyColor);
          ctx.fillStyle = grad;
          roundRect(ctx, c.x - w / 2, c.y - h / 2, w, h, Math.min(w, h) * 0.3);
          ctx.fill();
          if (s.alive && flow > 0.76) {
            // 流光扫过时的内层高光
            ctx.shadowBlur = 0;
            ctx.globalAlpha = ((flow - 0.76) / 0.24) * 0.5;
            ctx.fillStyle = '#ffffff';
            roundRect(ctx, c.x - w * 0.26, c.y - h * 0.26, w * 0.52, h * 0.52, Math.min(w, h) * 0.2);
            ctx.fill();
          }
        }
        ctx.restore();
        // 元素粒子：围绕蛇身闪烁
        if (s.alive && k > 0) {
          var ang = k * 2.399 + idx * 1.7 + nowMs / 2600;
          var orbit = cell * (0.58 + 0.14 * Math.sin(nowMs / 420 + k * 1.3));
          var tw = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(nowMs / 320 + k * 1.9 + idx));
          snakeSpark(ctx, skin.element, c.x + Math.cos(ang) * orbit, c.y + Math.sin(ang) * orbit, cell * 0.1, tw * 0.85, skin.glow || '#ffffff');
        }
      }
      // ③ 流光彗星：沿蛇身从头流向尾的光球
      if (s.alive && n >= 2) {
        var fp = ((nowMs / 1500 + idx * 0.37) % 1) * (n - 1);
        var i0 = Math.floor(fp), i1 = Math.min(n - 1, i0 + 1), fr = fp - i0;
        var p0 = cellCenter(lastMetrics, body[i0].x, body[i0].y);
        var p1 = cellCenter(lastMetrics, body[i1].x, body[i1].y);
        if (Math.sqrt((p1.x - p0.x) * (p1.x - p0.x) + (p1.y - p0.y) * (p1.y - p0.y)) < cell * 1.6) {
          var ox = p0.x + (p1.x - p0.x) * fr, oy = p0.y + (p1.y - p0.y) * fr;
          var orbColor = skin.glow || '#ffffff';
          var orb = ctx.createRadialGradient(ox, oy, 0, ox, oy, cell * 0.6);
          orb.addColorStop(0, 'rgba(255,255,255,0.95)');
          orb.addColorStop(0.35, colorAlpha(orbColor, 0.6));
          orb.addColorStop(1, colorAlpha(orbColor, 0));
          ctx.save();
          ctx.shadowColor = orbColor;
          ctx.shadowBlur = 16;
          ctx.fillStyle = orb;
          ctx.beginPath();
          ctx.arc(ox, oy, cell * 0.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
      // 蛇眼
      if (s.alive && body.length) {
        var head = cellCenter(lastMetrics, body[0].x, body[0].y);
        var dx = s.dir ? s.dir.x : 1;
        var dy = s.dir ? s.dir.y : 0;
        var px = -dy, py = dx;
        var eyeOff = Math.min(cellW, cellH) * 0.16;
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#0b1424';
        ctx.beginPath();
        ctx.arc(head.x + dx * eyeOff + px * eyeOff, head.y + dy * eyeOff + py * eyeOff, Math.max(1.5, cellW * 0.07), 0, Math.PI * 2);
        ctx.arc(head.x + dx * eyeOff - px * eyeOff, head.y + dy * eyeOff - py * eyeOff, Math.max(1.5, cellW * 0.07), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    });
  }

  function ensureSnakeTicker() {
    if (snakeVisTimer) return;
    snakeVisTimer = setInterval(function () {
      if (!room || room.view !== 'snake') return;
      if (room.status === 'playing' || room.status === 'waiting') {
        if (document.visibilityState === 'visible') drawBoard();
      }
    }, 140);
  }

  /* ------------------------------- 特效触发 ------------------------------- */

  function boardPointClient(x, y) {
    var cv = $('board');
    if (!cv || !lastMetrics) return null;
    var rect = cv.getBoundingClientRect();
    var c = cellCenter(lastMetrics, x, y);
    return { clientX: rect.left + c.x * (rect.width / lastMetrics.cssW), clientY: rect.top + c.y * (rect.height / lastMetrics.cssH) };
  }

  function boardCenterClient() {
    var cv = $('board');
    if (!cv) return null;
    var rect = cv.getBoundingClientRect();
    return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
  }

  function triggerGridMoveFx(lastMove) {
    var pt = boardPointClient(lastMove.x, lastMove.y);
    if (pt && window.Studio && window.Studio.burst) window.Studio.burst('move', pt);
  }

  function triggerSnakeEatFx(lastEat) {
    var pt = boardPointClient(lastEat.x, lastEat.y);
    if (pt && window.Studio && window.Studio.burst) window.Studio.burst('eat', pt);
  }

  function triggerWinFx(eng) {
    var pt = boardCenterClient() || { clientX: window.innerWidth / 2, clientY: window.innerHeight * 0.45 };
    if (window.Studio && window.Studio.burst) window.Studio.burst('win', pt);
    if (window.Studio && window.Studio.shake) window.Studio.shake();
    if (window.Studio && window.Studio.playSfx) window.Studio.playSfx(eng.winner === my.seat ? 'win' : 'lose');
  }

  /* ------------------------------- 落子交互 ------------------------------- */

  function emitMove(move) {
    emitAck('move', { move: move }).then(function (res) {
      if (!res.ok && res.error) wbToast(res.error, 'err');
    });
  }

  function onBoardClick(ev) {
    if (!canPlay() || !lastMetrics || lastMetrics.kind !== 'grid') return;
    var cv = $('board');
    var rect = cv.getBoundingClientRect();
    var px = (ev.clientX - rect.left) * (lastMetrics.cssW / rect.width);
    var py = (ev.clientY - rect.top) * (lastMetrics.cssH / rect.height);
    var col = Math.floor((px - lastMetrics.pad) / lastMetrics.cellW);
    var row = Math.floor((py - lastMetrics.pad) / lastMetrics.cellH);
    if (col < 0 || row < 0 || col >= lastMetrics.cols || row >= lastMetrics.rows) return;
    if (room.engine.gravity) emitMove({ x: col });
    else emitMove({ x: col, y: row });
  }

  function emitDir(dir) {
    if (!room || room.status !== 'playing' || room.view !== 'snake') return;
    var s = room.engine && room.engine.snakes ? room.engine.snakes[my.seat - 1] : null;
    if (!s || !s.alive) return;
    emitMove({ dir: dir });
  }

  function isTypingTarget(t) {
    if (!t) return false;
    var tag = (t.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable;
  }

  function onKeyDown(ev) {
    if (!room || room.status !== 'playing' || room.view !== 'snake') return;
    if (isTypingTarget(ev.target)) return;
    var k = ev.key;
    var dir = null;
    if (k === 'ArrowUp' || k === 'w' || k === 'W') dir = 'up';
    else if (k === 'ArrowDown' || k === 's' || k === 'S') dir = 'down';
    else if (k === 'ArrowLeft' || k === 'a' || k === 'A') dir = 'left';
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') dir = 'right';
    if (!dir) return;
    ev.preventDefault();
    emitDir(dir);
  }

  /* ------------------------------- 运行链路面板 ------------------------------- */

  function renderOps(o) {
    latestOps = o;
    if (loadedVersion && o.version && o.version !== loadedVersion) {
      currentVersion = o.version;
      showRefresh();
    }
    var upd = $('opsUpdated');
    if (upd) upd.textContent = '更新于 ' + new Date(o.now).toLocaleTimeString('zh-CN', { hour12: false });

    var chain = o.chain || {};
    var src = chain.source || {};
    var rt = chain.runtime || {};
    var lv = chain.live || {};

    setChain('source', !!o.update && !o.update.lastError ? 'ok' : 'warn', '分支 ' + (src.branch || 'main') + ' · ' + (src.commit || 'dev') + ' · 自动更新' + (src.autoUpdate ? '开' : '关') + ' · 已更新 ' + (src.updateCount || 0) + ' 次');
    setChain('runtime', o.update && o.update.lastError ? 'warn' : 'ok', 'v' + o.version + ' · 内存 ' + o.memoryMB + 'MB · 已运行 ' + o.uptimeText + (o.update && o.update.lastError ? ' · 更新失败' : ''));
    setChain('live', o.paused ? 'warn' : 'ok', o.online + ' 在线 · ' + o.rooms.playing + ' 间对战 / ' + o.rooms.total + ' 间房' + (o.paused ? ' · 已暂停新对局' : ''));

    var stats = $('opsStats');
    if (stats) {
      stats.textContent = '';
      var items = [
        ['在线人数', o.online],
        ['房间总数', o.rooms.total],
        ['对战中', o.rooms.playing],
        ['等待中', o.rooms.waiting],
        ['已结束', o.rooms.ended],
        ['内存 MB', o.memoryMB],
      ];
      items.forEach(function (it) {
        var box = el('div', 'stat-box');
        box.appendChild(el('div', 'stat-num', String(it[1])));
        box.appendChild(el('div', 'stat-label', it[0]));
        stats.appendChild(box);
      });
    }

    var roomsHost = $('opsRooms');
    var roomsCount = $('opsRoomsCount');
    if (roomsCount) roomsCount.textContent = '（' + o.activeRooms.length + (o.rooms.total > o.activeRooms.length ? ' / 共 ' + o.rooms.total : '') + '）';
    if (roomsHost) {
      roomsHost.textContent = '';
      if (!o.activeRooms.length) {
        roomsHost.appendChild(el('div', 'ops-empty', '暂无房间，去创建一间或快速匹配吧'));
      } else {
        o.activeRooms.forEach(function (r) {
          var row = el('div', 'ops-room');
          var top = el('div', 'ops-room-top');
          var stPill = el('span', 'pill ' + (r.status === 'playing' ? 'pill-ok' : r.status === 'ended' ? 'pill-err' : 'pill-warn'), r.status === 'playing' ? '对战' : r.status === 'ended' ? '结算' : '等待');
          stPill.style.fontSize = '10.5px';
          stPill.style.padding = '1px 7px';
          top.appendChild(stPill);
          top.appendChild(el('span', null, r.code + ' · ' + r.gameName));
          top.appendChild(el('span', 'hint', r.familyName));
          row.appendChild(top);
          row.appendChild(el('div', 'ops-room-sub', r.summary));
          row.appendChild(el('div', 'ops-room-sub', '玩家：' + (r.players.length ? r.players.join(' / ') : '—') + ' · 手数 ' + r.moveCount + (r.winner ? ' · 已分胜负' : '')));
          roomsHost.appendChild(row);
        });
      }
    }

    var dist = $('opsDist');
    if (dist) {
      dist.textContent = '';
      var games = o.games || [];
      var max = 1;
      games.forEach(function (g) { if (g.rooms > max) max = g.rooms; });
      games.forEach(function (g) {
        var row = el('div', 'dist-row');
        row.appendChild(el('span', 'dist-name', g.name));
        var bar = el('span', 'dist-bar');
        var fill = document.createElement('i');
        fill.style.width = Math.round((g.rooms / max) * 100) + '%';
        bar.appendChild(fill);
        row.appendChild(bar);
        row.appendChild(el('span', 'dist-num', String(g.rooms)));
        dist.appendChild(row);
      });
    }

    var pauseBtn = $('btnTogglePause');
    if (pauseBtn) pauseBtn.textContent = o.paused ? '恢复新对局' : '暂停新对局';

    var lt = $('lastTimeout');
    if (lt) {
      if (o.lastTimeout) {
        lt.textContent = '最近超时自动落子：房间 ' + o.lastTimeout.code + ' · 座位 ' + o.lastTimeout.player + ' · ' + new Date(o.lastTimeout.at).toLocaleTimeString('zh-CN', { hour12: false });
      } else {
        lt.textContent = '暂无超时自动落子记录';
      }
    }
  }

  function setChain(node, cls, meta) {
    var box = document.querySelector('#opsChain [data-node="' + node + '"]');
    if (box) {
      box.classList.remove('ok', 'warn', 'err');
      box.classList.add(cls);
    }
    var metaEl = $('chain' + node.charAt(0).toUpperCase() + node.slice(1));
    if (metaEl) metaEl.textContent = meta;
  }

  /* ------------------------------- 管理模式（令牌解锁） ------------------------------- */

  var ADMIN_KEY = 'wb_admin';

  function storedAdminToken() {
    try {
      return (localStorage.getItem(ADMIN_KEY) || '').trim();
    } catch (e) {
      return '';
    }
  }

  function applyAdminMode(on) {
    adminMode = !!on;
    document.body.classList.toggle('admin-mode', adminMode);
    var tokenInput = $('adminToken');
    if (adminMode) {
      var tok = storedAdminToken();
      if (tokenInput && tok) tokenInput.value = tok;
      pollOps();
      if (opsTimer) clearInterval(opsTimer);
      opsTimer = setInterval(pollOps, 3000);
      if (window.RequestDesk && window.RequestDesk.start) window.RequestDesk.start();
    } else {
      if (opsTimer) {
        clearInterval(opsTimer);
        opsTimer = null;
      }
      if (window.RequestDesk && window.RequestDesk.stop) window.RequestDesk.stop();
      if (tokenInput) tokenInput.value = '';
    }
  }

  function openAdminGate(msg) {
    var gate = $('adminGate');
    if (!gate) return;
    gate.classList.remove('hidden');
    var msgEl = $('adminGateMsg');
    if (msgEl) msgEl.textContent = msg || '';
    var input = $('adminGateToken');
    if (input) {
      input.value = '';
      setTimeout(function () {
        try { input.focus(); } catch (e) { /* ignore */ }
      }, 40);
    }
  }

  function closeAdminGate() {
    var gate = $('adminGate');
    if (gate) gate.classList.add('hidden');
    try {
      var u = new URL(location.href);
      if (u.searchParams.has('admin')) {
        u.searchParams.delete('admin');
        history.replaceState(null, '', u.pathname + (u.searchParams.toString() ? '?' + u.searchParams.toString() : '') + u.hash);
      }
    } catch (e) { /* ignore */ }
  }

  function verifyAdminToken(token) {
    return fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-update-token': token || '' },
      body: '{}',
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { ok: res.ok && !!data && data.ok !== false, status: res.status, error: (data && data.error) || '' };
      });
    }).catch(function (e) {
      return { ok: false, status: 0, error: '网络异常：' + e.message };
    });
  }

  function submitAdminGate() {
    var input = $('adminGateToken');
    var token = input ? input.value.trim() : '';
    var msg = $('adminGateMsg');
    if (!token) {
      if (msg) msg.textContent = '请输入管理员令牌';
      if (input) input.focus();
      return;
    }
    var btn = $('adminGateSubmit');
    if (btn) btn.disabled = true;
    if (msg) msg.textContent = '验证中…';
    verifyAdminToken(token).then(function (r) {
      if (btn) btn.disabled = false;
      if (!r.ok) {
        if (msg) {
          var bad = r.status === 401 || (r.error && r.error.indexOf('令牌') >= 0);
          msg.textContent = bad ? '令牌不正确，请重新输入' : '验证失败：' + (r.error || '请稍后重试');
        }
        return;
      }
      try { localStorage.setItem(ADMIN_KEY, token); } catch (e) { /* ignore */ }
      closeAdminGate();
      applyAdminMode(true);
      wbToast('管理模式已解锁：已显示游戏创作区与运行链路监控', 'ok');
      if (window.Studio && window.Studio.refresh) window.Studio.refresh();
    });
  }

  function exitAdminMode() {
    try { localStorage.removeItem(ADMIN_KEY); } catch (e) { /* ignore */ }
    applyAdminMode(false);
    wbToast('已退出管理模式，回到纯联机大厅', 'ok');
  }

  function checkAdminSession() {
    var stored = storedAdminToken();
    if (stored) {
      verifyAdminToken(stored).then(function (r) {
        if (r.ok) {
          applyAdminMode(true);
          return;
        }
        try { localStorage.removeItem(ADMIN_KEY); } catch (e) { /* ignore */ }
        applyAdminMode(false);
      });
    }
    var adminParam = '';
    try {
      adminParam = (new URLSearchParams(location.search).get('admin') || '').trim();
    } catch (e) { /* ignore */ }
    if (adminParam) openAdminGate('');
  }

  function pollOps() {
    if (!adminMode) return Promise.resolve();
    return fetchJson('/api/ops', { cache: 'no-store', headers: adminHeaders() }).then(function (o) {
      renderOps(o);
    }).catch(function (e) {
      if (e && e.status === 401) {
        try { localStorage.removeItem(ADMIN_KEY); } catch (err) { /* ignore */ }
        applyAdminMode(false);
        wbToast('管理员令牌已失效，请通过 ?admin=1 重新解锁', 'err');
        return;
      }
      var upd = $('opsUpdated');
      if (upd) upd.textContent = '刷新失败，重试中…';
      var runtime = document.querySelector('#opsChain [data-node="runtime"]');
      if (runtime) {
        runtime.classList.remove('ok');
        runtime.classList.add('err');
      }
    });
  }

  /* ------------------------------- 管理员 / 链路调节 ------------------------------- */

  function adminHeaders() {
    var headers = { 'Content-Type': 'application/json' };
    var tokenInput = $('adminToken');
    var t = storedAdminToken() || (tokenInput ? tokenInput.value.trim() : '');
    if (t) headers['x-update-token'] = t;
    return headers;
  }

  function adminPost(path, body) {
    return fetch(path, { method: 'POST', headers: adminHeaders(), body: JSON.stringify(body || {}) })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok || data.ok === false) {
            wbToast(data.error || ('操作失败（' + res.status + '）'), 'err');
            return null;
          }
          return data;
        });
      })
      .catch(function (e) {
        wbToast('请求失败：' + e.message, 'err');
        return null;
      });
  }

  function bindAdmin() {
    var btnUpdate = $('btnCheckUpdate');
    if (btnUpdate) btnUpdate.addEventListener('click', function () {
      btnUpdate.disabled = true;
      wbToast('正在检查更新…', 'ok');
      adminPost('/api/admin/update', {}).then(function (data) {
        btnUpdate.disabled = false;
        if (!data) {
          pollOps();
          return;
        }
        if (data.changed) {
          wbToast('已上线新版本 v' + data.version + (data.needRestart ? '，服务容器即将自动重启' : '，刷新页面即可生效'), 'ok');
        } else if (data.ok) {
          wbToast('已是最新版本（v' + data.version + '）', 'ok');
        } else {
          wbToast('检查更新失败：' + (data.error || '未知错误'), 'err');
        }
        pollOps();
        checkVersion();
      });
    });

    var btnReload = $('btnForceReload');
    if (btnReload) btnReload.addEventListener('click', function () {
      adminPost('/api/admin/reload', {}).then(function (data) {
        if (data) wbToast('已通知所有在线页面加载新版', 'ok');
      });
    });

    var btnPause = $('btnTogglePause');
    if (btnPause) btnPause.addEventListener('click', function () {
      var next = latestOps ? !latestOps.paused : true;
      adminPost('/api/admin/pause', { paused: next }).then(function (data) {
        if (data) {
          wbToast(data.paused ? '已暂停新对局（已有房间不受影响）' : '已恢复新对局', 'ok');
          pollOps();
        }
      });
    });

    var btnDissolve = $('btnDissolve');
    if (btnDissolve) btnDissolve.addEventListener('click', function () {
      if (!window.confirm('确定解散全部房间吗？所有在线对局会立即结束。')) return;
      adminPost('/api/admin/dissolve', {}).then(function (data) {
        if (data) {
          wbToast('已解散 ' + data.closed + ' 个房间', 'ok');
          pollOps();
        }
      });
    });

    var btnAnnounce = $('btnAnnounce');
    if (btnAnnounce) btnAnnounce.addEventListener('click', function () {
      var input = $('announceInput');
      var text = input ? input.value.trim() : '';
      if (!text) {
        wbToast('请输入公告内容', 'err');
        return;
      }
      adminPost('/api/admin/announce', { text: text }).then(function (data) {
        if (data) {
          if (input) input.value = '';
          wbToast('公告已发送', 'ok');
        }
      });
    });
  }

  function showAnnounce(text) {
    var bar = $('announceBar');
    if (!bar) return;
    bar.textContent = '📢 ' + text;
    bar.classList.remove('hidden');
    if (announceTimer) clearTimeout(announceTimer);
    announceTimer = setTimeout(function () {
      bar.classList.add('hidden');
    }, 6500);
  }

  /* ------------------------------- 事件绑定与启动 ------------------------------- */

  function bindUi() {
    var nickname = $('nickname');
    if (nickname) nickname.value = savedName();

    on('createRoomBtn', 'click', createRoom);
    on('quickMatchBtn', 'click', quickMatch);
    on('joinRoomBtn', 'click', joinFromInput);
    on('joinCodeInput', 'keydown', function (ev) {
      if (ev.key === 'Enter') joinFromInput();
    });
    on('nickname', 'keydown', function (ev) {
      if (ev.key === 'Enter') createRoom();
    });
    on('inviteJoinBtn', 'click', joinFromInvite);
    on('inviteName', 'keydown', function (ev) {
      if (ev.key === 'Enter') joinFromInvite();
    });
    on('copyLinkBtn', 'click', copyInviteLink);
    on('leaveRoomBtn', 'click', leaveRoom);
    on('leaveAfterBtn', 'click', leaveRoom);
    on('readyBtn', 'click', toggleReady);
    on('rematchBtn', 'click', rematch);
    on('refreshBtn', 'click', function () { location.reload(); });

    var board = $('board');
    if (board) board.addEventListener('click', onBoardClick);
    var skinSel = $('snakeSkinSelect');
    if (skinSel) skinSel.addEventListener('change', function () {
      snakeSkinOverride = skinSel.value || '';
      try {
        if (snakeSkinOverride) localStorage.setItem('wb_snake_skin', snakeSkinOverride);
        else localStorage.removeItem('wb_snake_skin');
      } catch (e) { /* ignore */ }
      if (room && room.engine) drawBoard();
    });
    document.addEventListener('keydown', onKeyDown);

    var padButtons = document.querySelectorAll('#snakePad .pad-btn');
    for (var i = 0; i < padButtons.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          emitDir(btn.getAttribute('data-dir'));
        });
      })(padButtons[i]);
    }

    var tabParam = '';
    try {
      tabParam = (new URLSearchParams(location.search).get('tab') || '').trim().toLowerCase();
    } catch (e) { /* ignore */ }
    window.__wbInitialTab = tabParam;

    window.addEventListener('resize', function () {
      if (room) drawBoard();
    });
    bindAdmin();

    // 管理门禁与退出
    on('adminGateSubmit', 'click', submitAdminGate);
    on('adminGateCancel', 'click', function () {
      closeAdminGate();
      wbToast('已返回纯联机大厅', 'ok');
    });
    on('adminExitBtn', 'click', exitAdminMode);
    on('adminGateToken', 'keydown', function (ev) {
      if (ev.key === 'Enter') submitAdminGate();
    });
  }

  function on(id, evt, fn) {
    var e = $(id);
    if (e) e.addEventListener(evt, fn);
  }

  function boot() {
    bindUi();
    checkAdminSession();
    fetchJson('/api/catalog').then(function (cat) {
      catalog = cat.games || [];
      defaultGame = cat.defaultGame || 'gomoku';
      if (!findDef(selectedGame)) selectedGame = defaultGame;
      if (!findDef(selectedGame) && catalog.length) selectedGame = catalog[0].id;
      renderGameCards();
      loadLobby();
      initSocket();
      if (window.RequestDesk && window.RequestDesk.attachSocket) window.RequestDesk.attachSocket(socket);
      var p = window.Studio && window.Studio.init ? window.Studio.init({ socket: socket, catalog: catalog, initialTab: window.__wbInitialTab }) : null;
      if (p && p.then) {
        p.then(function (s) {
          if (s) {
            latestStudio = s;
            updateCurrentRule();
            renderGameCards();
            if (room) drawBoard();
          }
        });
      }
      loadVersion(true);
      setInterval(checkVersion, 20000);
      setInterval(tickCountdown, 500);
    }).catch(function (e) {
      wbToast('初始化失败：' + e.message, 'err');
      setConn(false, '连接失败');
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
