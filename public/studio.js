/* 游戏创作区前端：底层逻辑动态表单 / 美术资源 / 音乐音效（WebAudio）/ 特效氛围 */
(function () {
  'use strict';

  var socket = null;
  var catalog = [];
  var state = null;
  var logicGame = 'gomoku';
  var activeTab = 'logic';
  var drafts = { art: [], music: [], sfx: [], fx: [] };
  var initialized = false;

  var bgmOn = localStorage.getItem('wb_music') !== '0';
  var actx = null;
  var masterGain = null;
  var playing = null; // { track, preview, id, nodes, iv, nextTime }
  var rafFx = null;
  var particles = [];
  var rings = [];
  var fxLast = 0;
  var shakeTO = null;
  var fxW = 0;
  var fxH = 0;
  var currentAccent = '#2f6fed';

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function toast(msg, kind) {
    if (typeof window.wbToast === 'function') window.wbToast(msg, kind);
  }

  function apiGet(url) {
    return fetch(url, { cache: 'no-store' }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok || data.ok === false) throw new Error((data && data.error) || '请求失败（' + res.status + '）');
        return data;
      });
    });
  }

  function adminToken() {
    try {
      return (localStorage.getItem('wb_admin') || '').trim();
    } catch (e) {
      return '';
    }
  }

  function apiPost(url, body) {
    var headers = { 'Content-Type': 'application/json' };
    var t = adminToken();
    if (t) headers['x-update-token'] = t;
    return fetch(url, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(body || {}),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401) throw new Error('需要管理员权限：请通过 ?admin=1 解锁工作台后再试');
        if (!res.ok || data.ok === false) throw new Error((data && data.error) || '请求失败（' + res.status + '）');
        return data;
      });
    });
  }

  /* ================================ 颜色工具 ================================ */

  function hexToRgb(hex) {
    var h = String(hex || '#2f6fed').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h.slice(0, 6), 16);
    if (!isFinite(n)) return [47, 111, 237];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgbToHex(rgb) {
    return '#' + rgb.map(function (v) {
      var s = Math.max(0, Math.min(255, Math.round(v))).toString(16);
      return s.length < 2 ? '0' + s : s;
    }).join('');
  }

  function mix(c1, c2, ratio) {
    return [c1[0] * (1 - ratio) + c2[0] * ratio, c1[1] * (1 - ratio) + c2[1] * ratio, c1[2] * (1 - ratio) + c2[2] * ratio];
  }

  function lum(rgb) {
    return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  }

  function tuneAccent(hex) {
    var rgb = hexToRgb(hex);
    var l = lum(rgb);
    var guard = 0;
    while (l > 0.46 && guard < 12) {
      rgb = mix(rgb, [20, 28, 46], 0.18);
      l = lum(rgb);
      guard++;
    }
    while (l < 0.16 && guard < 24) {
      rgb = mix(rgb, [255, 255, 255], 0.14);
      l = lum(rgb);
      guard++;
    }
    var out = rgbToHex(rgb);
    return { accent: out, ink: '#ffffff' };
  }

  /* ================================ 状态应用 ================================ */

  function applyArt(art) {
    if (!art) return;
    var layer = $('bgLayer');
    if (layer) layer.style.backgroundImage = 'url("' + art.svg + '")';
    var pal = Array.isArray(art.palette) && art.palette.length ? art.palette : ['#0b1424', '#17304f', '#5e93c9', '#bfe0ff', '#ffffff'];
    var tuned = tuneAccent(pal[2] || '#2f6fed');
    currentAccent = tuned.accent;
    document.documentElement.style.setProperty('--accent', tuned.accent);
    document.documentElement.style.setProperty('--accent-ink', tuned.ink);
    document.documentElement.style.setProperty('--art-deep', pal[0] || '#0b1424');
    document.documentElement.style.setProperty('--art-mid', pal[1] || '#17304f');
  }

  function stateIds(s) {
    if (!s) return null;
    return {
      art: s.art && s.art.current ? s.art.current.id : '',
      bgm: s.music && s.music.bgm ? s.music.bgm.id : '',
      sfx: s.music && s.music.sfx ? s.music.sfx.id : '',
      fx: s.fx && s.fx.scheme ? s.fx.scheme.id : '',
    };
  }

  function applyState(next) {
    if (!next) return;
    var prevIds = stateIds(state);
    state = next;
    var ids = stateIds(state);
    if (!prevIds || prevIds.art !== ids.art) applyArt(state.art.current);
    if (!prevIds || prevIds.bgm !== ids.bgm) {
      if (playing) stopTrack();
      if (bgmOn && actx && state.music.bgm) startTrack(state.music.bgm, false);
    }
    renderAll();
    maybeStartBgm();
  }

  function renderAll() {
    if (!state) return;
    var rev = $('studioRev');
    if (rev) rev.textContent = 'rev ' + state.revision;
    updateMusicButton();
    renderLogic();
    renderCurrentBoxes();
    renderArtCards();
    renderBgmCards();
    renderSfxCards();
    renderFxCards();
  }

  function renderCurrentBoxes() {
    if (!state) return;
    var a = state.art.current;
    var bgm = state.music.bgm;
    var sfx = state.music.sfx;
    var fx = state.fx.scheme;
    setBox('artCurrent', '当前背景', a ? a.name + '（' + (a.paletteName || '自定义') + ' · 1600×900 程序化 SVG）' : '—');
    setBox('bgmCurrent', '当前配乐', bgm ? bgm.name + '（' + bgm.mood + '）' : '—');
    setBox('sfxCurrent', '当前音效', sfx ? sfx.name + '（' + sfx.tone + '音色 · 落子/进食/取胜）' : '—');
    setBox('fxCurrent', '当前特效', fx ? fx.name + '（' + (fx.tags || []).join(' / ') + '）' : '—');
  }

  function setBox(id, label, text) {
    var box = $(id);
    if (!box) return;
    box.textContent = '';
    box.appendChild(document.createTextNode(label + '：'));
    var b = el('b', null, text);
    box.appendChild(b);
  }

  /* ================================ 底层逻辑 ================================ */

  function findDef(id) {
    for (var i = 0; i < catalog.length; i++) if (catalog[i].id === id) return catalog[i];
    return catalog[0] || { id: 'gomoku', fields: [], presets: [], seatNames: ['黑棋', '白棋'], name: '五子棋' };
  }

  function getLogicCfg(gameId) {
    if (state && state.logic && state.logic[gameId]) return state.logic[gameId];
    return findDef(gameId).defaults || {};
  }

  function selectLogicGame(gameId) {
    if (!gameId) return;
    logicGame = gameId;
    renderLogic();
  }

  function renderLogic() {
    var tabs = $('logicGameTabs');
    if (!tabs) return;
    tabs.textContent = '';
    catalog.forEach(function (def) {
      var b = el('button', 'logic-game-tab' + (def.id === logicGame ? ' active' : ''), def.name);
      b.type = 'button';
      b.dataset.game = def.id;
      b.addEventListener('click', function () {
        logicGame = def.id;
        renderLogic();
      });
      tabs.appendChild(b);
    });

    var def = findDef(logicGame);
    var cfg = getLogicCfg(logicGame);
    if (window.RequestDesk && window.RequestDesk.onLogicGame) {
      try { window.RequestDesk.onLogicGame(def.id, def.name); } catch (e) { /* ignore */ }
    }
    var fields = $('logicFields');
    fields.textContent = '';
    (def.fields || []).forEach(function (f) {
      var wrap = el('div', 'field');
      var lab = el('label', null, f.label || f.key);
      lab.setAttribute('for', 'logic_' + def.id + '_' + f.key);
      var sel = el('select');
      sel.id = 'logic_' + def.id + '_' + f.key;
      sel.dataset.game = def.id;
      sel.dataset.key = f.key;
      (f.options || []).forEach(function (opt) {
        var o = document.createElement('option');
        o.value = String(opt.id);
        o.textContent = opt.name;
        if (String(opt.id) === String(cfg[f.key])) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener('change', function () {
        var payload = { game: def.id };
        var raw = sel.value;
        payload[f.key] = isFinite(Number(raw)) && raw !== '' ? Number(raw) : raw;
        submitLogic(payload, '已更新 ' + def.name + ' 规则');
      });
      wrap.appendChild(lab);
      wrap.appendChild(sel);
      fields.appendChild(wrap);
    });

    var presets = $('logicPresets');
    presets.textContent = '';
    (def.presets || []).forEach(function (p) {
      var active = Object.keys(p.cfg).every(function (k) {
        return String(p.cfg[k]) === String(cfg[k]);
      });
      var b = el('button', 'preset-btn' + (active ? ' active' : ''), p.name);
      b.type = 'button';
      b.addEventListener('click', function () {
        var payload = { game: def.id };
        Object.keys(p.cfg).forEach(function (k) { payload[k] = p.cfg[k]; });
        submitLogic(payload, '已套用预设：' + p.name);
      });
      presets.appendChild(b);
    });

    var sum = $('logicSummary');
    if (sum) {
      var summary = state && state.summaries && state.summaries[def.id] ? state.summaries[def.id] : def.summary || '';
      sum.textContent = def.name + ' 当前规则：' + summary + '　（等待中的房间会按新规则自动重开，对局中不受影响）';
    }
  }

  function submitLogic(payload, okMsg) {
    apiPost('/api/studio/logic', payload)
      .then(function (data) {
        if (data.state) applyState(data.state);
        if (okMsg) toast(okMsg, 'ok');
      })
      .catch(function (e) {
        toast(e.message, 'err');
        renderLogic();
      });
  }

  /* ================================ 美术资源 ================================ */

  function renderArtCards() {
    var host = $('artCandidates');
    if (!host) return;
    host.textContent = '';
    if (!drafts.art.length) {
      host.appendChild(el('div', 'hint', '还没有候选：点击「生成候选」生成 4 张壁纸，预览满意后点击「采用」即可全站生效。'));
      return;
    }
    var curId = state && state.art.current ? state.art.current.id : '';
    drafts.art.forEach(function (c) {
      var card = el('div', 'cand-card' + (c.id === curId ? ' selected' : ''));
      var prev = el('div', 'cand-preview');
      prev.style.backgroundImage = 'url("' + c.svg + '")';
      var body = el('div', 'cand-body');
      body.appendChild(el('div', 'cand-name', c.name));
      body.appendChild(el('div', 'cand-meta', (c.paletteName || '') + ' · ' + (c.style || '') + ' · 1600×900 SVG'));
      var sw = el('div', 'swatch-row');
      (c.palette || []).forEach(function (col) {
        var s = el('span', 'swatch');
        s.style.backgroundColor = col;
        sw.appendChild(s);
      });
      body.appendChild(sw);
      var actions = el('div', 'cand-actions');
      var btn = el('button', 'btn btn-primary' + (c.id === curId ? '' : ''), c.id === curId ? '已采用' : '采用');
      btn.type = 'button';
      btn.disabled = c.id === curId;
      btn.addEventListener('click', function () {
        applyCandidate('art', c.id, '已采用背景：' + c.name);
      });
      actions.appendChild(btn);
      body.appendChild(actions);
      card.appendChild(prev);
      card.appendChild(body);
      host.appendChild(card);
    });
  }

  function applyCandidate(category, id, okMsg) {
    apiPost('/api/studio/apply', { category: category, id: id })
      .then(function (data) {
        if (data.state) applyState(data.state);
        if (okMsg) toast(okMsg, 'ok');
      })
      .catch(function (e) {
        toast(e.message, 'err');
      });
  }

  /* ================================ 音效与配乐 ================================ */

  function ensureAudio() {
    try {
      if (!actx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        actx = new AC();
        masterGain = actx.createGain();
        masterGain.gain.value = 0.5;
        masterGain.connect(actx.destination);
      }
      if (actx.state === 'suspended') actx.resume().catch(function () {});
    } catch (e) {
      return null;
    }
    return actx;
  }

  function playBlip(cfg, tOffset) {
    if (!actx || !cfg) return;
    var t = actx.currentTime + (tOffset || 0);
    var dur = Math.max(0.04, Number(cfg.dur) || 0.1);
    var osc = actx.createOscillator();
    var g = actx.createGain();
    osc.type = cfg.type || 'sine';
    var f0 = Math.max(30, Number(cfg.f0) || 440);
    var f1 = Math.max(30, Number(cfg.f1) || f0);
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
    var gainV = Math.max(0.01, Number(cfg.gain) || 0.15);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gainV, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(masterGain);
    osc.start(t);
    osc.stop(t + dur + 0.04);
  }

  function playArp(cfg, tOffset) {
    if (!actx || !cfg) return;
    var notes = cfg.notes || [];
    var gap = Math.max(0.03, Number(cfg.gap) || 0.09);
    var dur = Math.max(0.08, Number(cfg.dur) || 0.22);
    var gainV = Math.max(0.01, Number(cfg.gain) || 0.16);
    var base = actx.currentTime + (tOffset || 0);
    notes.forEach(function (freq, i) {
      var t = base + i * gap;
      var osc = actx.createOscillator();
      var g = actx.createGain();
      osc.type = cfg.type || 'sine';
      osc.frequency.setValueAtTime(Math.max(30, Number(freq) || 440), t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gainV, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g);
      g.connect(masterGain);
      osc.start(t);
      osc.stop(t + dur + 0.04);
    });
  }

  function playSfxObj(sfx, name) {
    if (!sfx || !actx) return;
    if (name === 'move') playBlip(sfx.move);
    else if (name === 'eat') playBlip(sfx.eat);
    else if (name === 'win') playArp(sfx.win);
    else if (name === 'lose') playArp(sfx.lose);
  }

  function playSfxByName(name) {
    if (!state || !state.music || !actx) return;
    playSfxObj(state.music.sfx, name);
  }

  function previewSfxCandidate(cand) {
    ensureAudio();
    if (!actx) {
      toast('当前浏览器不支持 WebAudio', 'err');
      return;
    }
    playSfxObj(cand, 'move');
    setTimeout(function () { playSfxObj(cand, 'win'); }, 180);
  }

  /* ------------------------------- BGM 调度 ------------------------------- */

  function startTrack(track, isPreview) {
    stopTrack();
    if (!track) return;
    if (!isPreview && !bgmOn) return;
    if (!ensureAudio()) return;
    if (!masterGain) return;
    var bpm = Number(track.bpm) || 90;
    var steps = Number(track.steps) || 32;
    var stepDur = 60 / bpm / 2;
    var loopDur = steps * stepDur;
    var sched = {
      track: track,
      preview: !!isPreview,
      id: isPreview ? track.id : (state && state.music.bgm ? state.music.bgm.id : track.id),
      nodes: [],
      nextTime: actx.currentTime + 0.09,
      stepDur: stepDur,
      loopDur: loopDur,
      iv: null,
    };
    var scheduleLoop = function (base) {
      var list = [];
      (track.notes || []).forEach(function (n) {
        list.push({ step: n.step, len: n.len, freq: n.freq, vel: n.vel, type: track.waveform, gainScale: 1 });
      });
      (track.bass || []).forEach(function (n) {
        list.push({ step: n.step, len: n.len, freq: n.freq, vel: n.vel, type: track.bassWaveform || 'sine', gainScale: 0.8 });
      });
      list.forEach(function (n) {
        var start = base + n.step * stepDur;
        var dur = Math.max(0.06, n.len * stepDur * 0.92);
        var osc = actx.createOscillator();
        var g = actx.createGain();
        osc.type = n.type || 'sine';
        osc.frequency.setValueAtTime(Math.max(30, n.freq), start);
        var vol = Math.max(0.005, (Number(n.vel) || 0.6) * 0.17 * (n.gainScale || 1));
        g.gain.setValueAtTime(0.0001, start);
        g.gain.linearRampToValueAtTime(vol, start + 0.025);
        g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        osc.connect(g);
        g.connect(masterGain);
        osc.start(start);
        osc.stop(start + dur + 0.04);
        sched.nodes.push(osc);
      });
    };
    var pump = function () {
      if (!actx || playing !== sched) return;
      var guard = 0;
      while (sched.nextTime < actx.currentTime + 0.75 && guard < 3) {
        scheduleLoop(sched.nextTime);
        sched.nextTime += loopDur;
        guard++;
      }
    };
    sched.iv = setInterval(pump, 220);
    pump();
    playing = sched;
    updatePlayingUI();
  }

  function stopTrack() {
    if (!playing) return;
    clearInterval(playing.iv);
    (playing.nodes || []).forEach(function (osc) {
      try { osc.stop(); } catch (e) {}
      try { osc.disconnect(); } catch (e) {}
    });
    playing = null;
    updatePlayingUI();
  }

  function maybeStartBgm() {
    if (!bgmOn || !state || !state.music || !state.music.bgm) return;
    if (!actx) return; // 等待首次用户手势后再启动
    if (playing && !playing.preview) {
      if (playing.id === state.music.bgm.id) return;
    }
    if (playing && playing.preview) return;
    startTrack(state.music.bgm, false);
  }

  function toggleMusic() {
    bgmOn = !bgmOn;
    localStorage.setItem('wb_music', bgmOn ? '1' : '0');
    updateMusicButton();
    if (!bgmOn) {
      stopTrack();
    } else {
      ensureAudio();
      if (state && state.music.bgm && actx) startTrack(state.music.bgm, false);
    }
  }

  function updateMusicButton() {
    var b = $('musicToggle');
    if (b) b.textContent = '♪ 音乐 ' + (bgmOn ? '开' : '关');
  }

  function updatePlayingUI() {
    var cards = document.querySelectorAll('#bgmCandidates .cand-card');
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var id = card.getAttribute('data-id');
      var isPlaying = !!(playing && playing.preview && playing.id === id);
      card.classList.toggle('playing', isPlaying);
      var btn = card.querySelector('[data-act="preview"]');
      if (btn) btn.textContent = isPlaying ? '停止' : '试听';
    }
  }

  function hashHue(str) {
    var h = 0;
    for (var i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return h % 360;
  }

  function renderBgmCards() {
    var host = $('bgmCandidates');
    if (!host) return;
    host.textContent = '';
    if (!drafts.music.length) {
      host.appendChild(el('div', 'hint', '还没有候选：点击「生成候选」生成 3 首生成式编曲；试听后点击「采用」切换全站配乐。'));
      return;
    }
    var curId = state && state.music.bgm ? state.music.bgm.id : '';
    drafts.music.forEach(function (c) {
      var card = el('div', 'cand-card' + (c.id === curId ? ' selected' : ''));
      card.setAttribute('data-id', c.id);
      var hue = hashHue(c.name + c.seed);
      var prev = el('div', 'cand-preview');
      prev.style.background = 'linear-gradient(135deg, hsl(' + hue + ' 45% 22%), hsl(' + ((hue + 70) % 360) + ' 55% 38%))';
      prev.style.display = 'flex';
      prev.style.alignItems = 'center';
      prev.style.justifyContent = 'center';
      prev.style.color = 'rgba(255,255,255,.86)';
      prev.style.fontFamily = 'ui-monospace, monospace';
      prev.style.fontSize = '20px';
      prev.textContent = '♪ ' + c.bpm + ' BPM';
      var body = el('div', 'cand-body');
      body.appendChild(el('div', 'cand-name', c.name));
      body.appendChild(el('div', 'cand-meta', c.mood + ' · ' + (c.notes || []).length + ' 音符循环'));
      var dots = el('div', 'cand-audio-dots');
      for (var k = 0; k < 7; k++) {
        var bar = document.createElement('i');
        bar.style.height = (6 + ((k * 5 + (c.notes || []).length) % 13)) + 'px';
        dots.appendChild(bar);
      }
      body.appendChild(dots);
      var actions = el('div', 'cand-actions');
      var pbtn = el('button', 'btn', '试听');
      pbtn.type = 'button';
      pbtn.setAttribute('data-act', 'preview');
      pbtn.addEventListener('click', function () {
        if (playing && playing.preview && playing.id === c.id) {
          stopTrack();
          if (bgmOn) {
            ensureAudio();
            if (state && actx) startTrack(state.music.bgm, false);
          }
        } else {
          startTrack(c, true);
        }
      });
      var abtn = el('button', 'btn btn-primary', c.id === curId ? '已采用' : '采用');
      abtn.type = 'button';
      abtn.disabled = c.id === curId;
      abtn.addEventListener('click', function () {
        applyCandidate('music', c.id, '已采用配乐：' + c.name);
      });
      actions.appendChild(pbtn);
      actions.appendChild(abtn);
      body.appendChild(actions);
      card.appendChild(prev);
      card.appendChild(body);
      host.appendChild(card);
    });
    updatePlayingUI();
  }

  function renderSfxCards() {
    var host = $('sfxCandidates');
    if (!host) return;
    host.textContent = '';
    if (!drafts.sfx.length) {
      host.appendChild(el('div', 'hint', '还没有候选：点击「生成候选」生成 4 套音效方案（落子/进食/取胜），可逐个试听。'));
      return;
    }
    var curId = state && state.music.sfx ? state.music.sfx.id : '';
    drafts.sfx.forEach(function (c) {
      var row = el('div', 'cand-row' + (c.id === curId ? ' selected' : ''));
      var info = el('div', 'cand-info');
      info.appendChild(el('div', 'cand-name', c.name + (c.id === curId ? '（当前）' : '')));
      info.appendChild(el('div', 'cand-meta', '音色：' + c.tone + ' · 落子 ' + c.move.f0 + '→' + c.move.f1 + 'Hz · 取胜 ' + (c.win.notes || []).length + ' 连音'));
      row.appendChild(info);
      var actions = el('div', 'cand-actions');
      actions.style.flex = '0 0 auto';
      var pbtn = el('button', 'btn btn-small', '试听');
      pbtn.type = 'button';
      pbtn.addEventListener('click', function () {
        previewSfxCandidate(c);
        toast('试听：' + c.name, 'ok');
      });
      var abtn = el('button', 'btn btn-primary btn-small', c.id === curId ? '已采用' : '采用');
      abtn.type = 'button';
      abtn.disabled = c.id === curId;
      abtn.addEventListener('click', function () {
        applyCandidate('sfx', c.id, '已采用音效：' + c.name);
      });
      actions.appendChild(pbtn);
      actions.appendChild(abtn);
      row.appendChild(actions);
      host.appendChild(row);
    });
  }

  /* ================================ 特效氛围 ================================ */

  function renderFxCards() {
    var host = $('fxCandidates');
    if (!host) return;
    host.textContent = '';
    if (!drafts.fx.length) {
      host.appendChild(el('div', 'hint', '还没有候选：点击「生成候选」生成 4 套特效方案，采用后落子/取胜立即触发新特效。'));
      return;
    }
    var curId = state && state.fx.scheme ? state.fx.scheme.id : '';
    drafts.fx.forEach(function (c) {
      var scheme = c.scheme || {};
      var card = el('div', 'cand-card' + (c.id === curId ? ' selected' : ''));
      var prev = el('div', 'cand-preview');
      prev.style.background = 'radial-gradient(circle at 35% 35%, ' + (scheme.colors ? scheme.colors[0] : '#8fc7ff') + ', ' + (scheme.colors ? scheme.colors[1] : '#4e8cff') + ' 45%, #141a2a 100%)';
      prev.style.display = 'flex';
      prev.style.alignItems = 'center';
      prev.style.justifyContent = 'center';
      prev.style.gap = '6px';
      for (var k = 0; k < 5; k++) {
        var dot = document.createElement('span');
        dot.style.width = (6 + ((k * 3) % 7)) + 'px';
        dot.style.height = dot.style.width;
        dot.style.borderRadius = '50%';
        dot.style.background = scheme.colors ? scheme.colors[k % scheme.colors.length] : '#fff';
        dot.style.boxShadow = '0 0 8px ' + (scheme.colors ? scheme.colors[k % scheme.colors.length] : '#fff');
        prev.appendChild(dot);
      }
      var body = el('div', 'cand-body');
      body.appendChild(el('div', 'cand-name', c.name));
      body.appendChild(el('div', 'cand-meta', '落子 ' + scheme.move.count + ' 粒 · 取胜 ' + scheme.win.count + ' 粒 · 震动 ' + scheme.shake.intensity + 'px/' + scheme.shake.ms + 'ms'));
      body.appendChild(el('div', 'cand-meta', '光环：' + (scheme.ring.enabled ? '开' : '关') + ' · 闪光 α' + scheme.flash.alpha + ' · 形状 ' + scheme.move.shape + '/' + scheme.win.shape));
      var sw = el('div', 'swatch-row');
      (scheme.colors || []).forEach(function (col) {
        var s = el('span', 'swatch');
        s.style.backgroundColor = col;
        sw.appendChild(s);
      });
      body.appendChild(sw);
      var actions = el('div', 'cand-actions');
      var pbtn = el('button', 'btn', '试放');
      pbtn.type = 'button';
      pbtn.addEventListener('click', function () {
        previewFx(c);
      });
      var abtn = el('button', 'btn btn-primary', c.id === curId ? '已采用' : '采用');
      abtn.type = 'button';
      abtn.disabled = c.id === curId;
      abtn.addEventListener('click', function () {
        applyCandidate('fx', c.id, '已采用特效：' + c.name);
      });
      actions.appendChild(pbtn);
      actions.appendChild(abtn);
      body.appendChild(actions);
      card.appendChild(prev);
      card.appendChild(body);
      host.appendChild(card);
    });
  }

  function previewFx(c) {
    ensureAudio();
    var scheme = c.scheme || {};
    var cx = window.innerWidth / 2;
    var cy = window.innerHeight * 0.45;
    spawnBurst('move', cx, cy, scheme);
    spawnBurst('eat', cx, cy, scheme);
    setTimeout(function () { spawnBurst('win', cx, cy, scheme); }, 260);
    if (scheme.shake) triggerShake(scheme);
    toast('试放特效：' + c.name, 'ok');
  }

  /* ------------------------------- 粒子与光环 ------------------------------- */

  function fxCanvas() {
    return $('fxCanvas');
  }

  function resizeFx() {
    var cv = fxCanvas();
    if (!cv) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    fxW = window.innerWidth;
    fxH = window.innerHeight;
    cv.width = Math.round(fxW * dpr);
    cv.height = Math.round(fxH * dpr);
    var ctx = cv.getContext('2d');
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function spawnBurst(type, x, y, overrideScheme) {
    var fxObj = state && state.fx ? state.fx.scheme : null;
    var scheme = overrideScheme || (fxObj ? fxObj.scheme : null);
    if (!scheme) return;
    var cfg = scheme[type];
    if (!cfg) return;
    var colors = scheme.colors && scheme.colors.length ? scheme.colors : ['#ffffff'];
    var count = Math.min(180, Math.max(1, Number(cfg.count) || 8));
    for (var i = 0; i < count; i++) {
      var angle;
      var speed;
      if (type === 'win') {
        angle = Math.random() * Math.PI * 2;
        speed = (Number(cfg.speed) || 2) * (0.35 + Math.random() * 0.85) * 0.32;
      } else {
        angle = Math.random() * Math.PI * 2;
        speed = (Number(cfg.speed) || 1) * (0.25 + Math.random() * 0.9) * 0.26;
      }
      particles.push({
        x: x,
        y: y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - (type === 'win' ? 0.25 * Math.random() : 0.05 * Math.random()),
        size: (Number(cfg.size) || 5) * (0.55 + Math.random() * 0.8),
        color: colors[i % colors.length],
        age: 0,
        life: (Number(cfg.life) || 500) * (0.7 + Math.random() * 0.5),
        gravity: Number(cfg.gravity) || 0.0002,
        shape: cfg.shape || 'dot',
        rot: Math.random() * Math.PI,
        rotSpeed: (Math.random() - 0.5) * 0.012,
      });
    }
    if (type === 'win' && scheme.ring && scheme.ring.enabled) {
      rings.push({ x: x, y: y, age: 0, life: 720, maxR: 150 + (scheme.ring.width || 3) * 34, color: colors[0], width: scheme.ring.width || 3 });
      rings.push({ x: x, y: y, age: 0, life: 900, maxR: 220 + (scheme.ring.width || 3) * 42, color: colors[1] || colors[0], width: Math.max(1.5, (scheme.ring.width || 3) * 0.6) });
    }
    if (type === 'win') triggerFlash(scheme);
    startFxLoop();
  }

  function triggerFlash(scheme) {
    var f = scheme && scheme.flash;
    var layer = $('flashLayer');
    if (!f || !layer) return;
    layer.style.transition = 'none';
    layer.style.backgroundColor = f.color || '#ffffff';
    layer.style.opacity = String(Number(f.alpha) || 0.2);
    requestAnimationFrame(function () {
      layer.style.transition = 'opacity ' + (Number(f.ms) || 220) + 'ms ease-out';
      layer.style.opacity = '0';
    });
  }

  function triggerShake(scheme) {
    var wrap = $('boardWrap');
    var s = scheme && scheme.shake;
    if (!wrap || !s) return;
    var intensity = Math.min(14, Number(s.intensity) || 4);
    wrap.style.setProperty('--shake-x', intensity + 'px');
    wrap.style.setProperty('--shake-y', (-intensity * 0.7).toFixed(1) + 'px');
    wrap.classList.remove('shake');
    void wrap.offsetWidth;
    wrap.classList.add('shake');
    if (shakeTO) clearTimeout(shakeTO);
    shakeTO = setTimeout(function () {
      wrap.classList.remove('shake');
    }, Math.max(120, Number(s.ms) || 280) + 40);
  }

  function startFxLoop() {
    if (rafFx) return;
    fxLast = performance.now();
    rafFx = requestAnimationFrame(fxStep);
  }

  function fxStep(now) {
    var cv = fxCanvas();
    if (!cv) { rafFx = null; return; }
    var ctx = cv.getContext('2d');
    var dt = Math.min(48, Math.max(1, now - fxLast));
    fxLast = now;
    ctx.clearRect(0, 0, fxW, fxH);
    var i;
    for (i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      p.age += dt;
      if (p.age >= p.life || p.y > fxH + 60) {
        particles.splice(i, 1);
        continue;
      }
      p.vy += p.gravity * 1200 * dt * 0.01 + 0.00035 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.rotSpeed * dt;
      var alpha = Math.max(0, 1 - p.age / p.life);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.strokeStyle = p.color;
      if (p.shape === 'confetti') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillRect(-p.size, -p.size * 0.5, p.size * 2, p.size);
        ctx.restore();
      } else if (p.shape === 'spark') {
        ctx.lineWidth = Math.max(1, p.size * 0.35);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 14, p.y - p.vy * 14);
        ctx.stroke();
      } else if (p.shape === 'star') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.beginPath();
        for (var k = 0; k < 4; k++) {
          var a = (k * Math.PI) / 2;
          ctx.lineTo(Math.cos(a) * p.size * 1.6, Math.sin(a) * p.size * 1.6);
          ctx.lineTo(Math.cos(a + Math.PI / 4) * p.size * 0.55, Math.sin(a + Math.PI / 4) * p.size * 0.55);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.55, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (i = rings.length - 1; i >= 0; i--) {
      var r = rings[i];
      r.age += dt;
      if (r.age >= r.life) {
        rings.splice(i, 1);
        continue;
      }
      var t = r.age / r.life;
      var radius = r.maxR * (1 - Math.pow(1 - t, 2.2));
      ctx.globalAlpha = Math.max(0, 1 - t) * 0.75;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = Math.max(1, r.width * (1 - t * 0.6));
      ctx.beginPath();
      ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (particles.length || rings.length) {
      rafFx = requestAnimationFrame(fxStep);
    } else {
      rafFx = null;
      ctx.clearRect(0, 0, fxW, fxH);
    }
  }

  /* ================================ 生成 / 重置 / 采用 ================================ */

  function setMsg(id, text) {
    var m = $(id);
    if (m) m.textContent = text || '';
  }

  function handleGenerate(kind, btn, msgId, renderFn) {
    if (btn) btn.disabled = true;
    setMsg(msgId, '生成中…');
    apiPost('/api/studio/generate', { kind: kind })
      .then(function (data) {
        drafts[kind] = data.candidates || [];
        renderFn();
        setMsg(msgId, '已生成 ' + drafts[kind].length + ' 个候选，可预览/试听后点击「采用」');
        toast('已生成 ' + drafts[kind].length + ' 个候选', 'ok');
      })
      .catch(function (e) {
        setMsg(msgId, '生成失败：' + e.message);
        toast(e.message, 'err');
      })
      .then(function () {
        if (btn) btn.disabled = false;
      });
  }

  function handleReset(category, game, okMsg) {
    var body = { category: category };
    if (game) body.game = game;
    apiPost('/api/studio/reset', body)
      .then(function (data) {
        if (data.state) applyState(data.state);
        toast(okMsg || '已重置', 'ok');
      })
      .catch(function (e) {
        toast(e.message, 'err');
      });
  }

  /* ================================ 标签页与事件绑定 ================================ */

  function switchTab(tab) {
    var map = { logic: 'logic', art: 'art', music: 'music', musicfx: 'music', sfx: 'music', fx: 'fx', requests: 'requests', req: 'requests', desks: 'requests' };
    var t = map[String(tab || '').toLowerCase()] || 'logic';
    activeTab = t;
    var tabs = document.querySelectorAll('#studioTabs .studio-tab');
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle('active', tabs[i].getAttribute('data-tab') === t);
    var panels = document.querySelectorAll('.studio-panel');
    for (var k = 0; k < panels.length; k++) panels[k].classList.toggle('active', panels[k].id === 'panel-' + t);
  }

  function bindEvents() {
    if (initialized) return;
    initialized = true;

    // 标签页
    var tabs = document.querySelectorAll('#studioTabs .studio-tab');
    for (var i = 0; i < tabs.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () { switchTab(btn.getAttribute('data-tab')); });
      })(tabs[i]);
    }

    // 音乐开关
    var mt = $('musicToggle');
    if (mt) mt.addEventListener('click', function () { toggleMusic(); });

    // 底层逻辑
    var lr = $('logicResetBtn');
    if (lr) lr.addEventListener('click', function () {
      handleReset('logic', logicGame, '已重置 ' + findDef(logicGame).name + ' 的规则参数');
    });

    // 美术
    var artGen = $('artGenBtn');
    if (artGen) artGen.addEventListener('click', function () { handleGenerate('art', artGen, 'artMsg', renderArtCards); });
    var artReset = $('artResetBtn');
    if (artReset) artReset.addEventListener('click', function () { handleReset('art', null, '已重置背景为默认'); });

    // 配乐
    var bgmGen = $('bgmGenBtn');
    if (bgmGen) bgmGen.addEventListener('click', function () { handleGenerate('music', bgmGen, 'bgmMsg', renderBgmCards); });
    var bgmReset = $('bgmResetBtn');
    if (bgmReset) bgmReset.addEventListener('click', function () { handleReset('music', null, '已重置配乐为默认'); });
    var bgmStop = $('bgmStopBtn');
    if (bgmStop) bgmStop.addEventListener('click', function () {
      stopTrack();
      if (bgmOn) {
        ensureAudio();
        if (state && state.music.bgm) startTrack(state.music.bgm, false);
      }
      toast('已停止试听', 'ok');
    });

    // 音效
    var sfxGen = $('sfxGenBtn');
    if (sfxGen) sfxGen.addEventListener('click', function () { handleGenerate('sfx', sfxGen, 'sfxMsg', renderSfxCards); });
    var sfxReset = $('sfxResetBtn');
    if (sfxReset) sfxReset.addEventListener('click', function () { handleReset('sfx', null, '已重置音效为默认'); });

    // 特效
    var fxGen = $('fxGenBtn');
    if (fxGen) fxGen.addEventListener('click', function () { handleGenerate('fx', fxGen, 'fxMsg', renderFxCards); });
    var fxReset = $('fxResetBtn');
    if (fxReset) fxReset.addEventListener('click', function () { handleReset('fx', null, '已重置特效为默认'); });

    // 全部重置
    var allReset = $('resetAllStudio');
    if (allReset) allReset.addEventListener('click', function () {
      if (window.confirm('确定把底层逻辑、美术资源、音乐音效、特效氛围全部恢复默认吗？')) {
        handleReset('all', 'all', '已重置全部创作配置');
      }
    });

    // 首次用户手势后启动音频
    document.addEventListener('pointerdown', function onFirstGesture() {
      ensureAudio();
      maybeStartBgm();
    });

    window.addEventListener('resize', resizeFx);
  }

  /* ================================ 初始化与对外接口 ================================ */

  function init(opts) {
    socket = opts && opts.socket;
    catalog = (opts && opts.catalog) || [];
    if (!logicGame || !findDef(logicGame)) logicGame = catalog.length ? catalog[0].id : 'gomoku';
    if (opts && opts.initialTab) switchTab(opts.initialTab);
    bindEvents();
    resizeFx();
    if (socket) {
      socket.on('studio-update', function (s) {
        applyState(s);
      });
    }
    return apiGet('/api/studio').then(function (data) {
      if (data && data.state) applyState(data.state);
      updateMusicButton();
      return data.state;
    }).catch(function (e) {
      toast('读取创作区配置失败：' + e.message, 'err');
    });
  }

  function refresh() {
    return apiGet('/api/studio').then(function (data) {
      if (data && data.state) applyState(data.state);
    }).catch(function () {});
  }

  window.Studio = {
    init: init,
    refresh: refresh,
    switchTab: switchTab,
    selectLogicGame: selectLogicGame,
    handleUpdate: applyState,
    playSfx: playSfxByName,
    burst: function (type, info) {
      var x = info && typeof info.clientX === 'number' ? info.clientX : window.innerWidth / 2;
      var y = info && typeof info.clientY === 'number' ? info.clientY : window.innerHeight * 0.45;
      spawnBurst(type, x, y, null);
    },
    shake: function () {
      if (state && state.fx && state.fx.scheme) triggerShake(state.fx.scheme);
    },
    getPalette: function () {
      return state && state.art && state.art.current && state.art.current.palette ? state.art.current.palette : ['#0b1424', '#17304f', '#5e93c9', '#bfe0ff', '#ffffff'];
    },
    getFxScheme: function () {
      return state && state.fx ? state.fx.scheme.scheme : null;
    },
    getAccent: function () { return currentAccent; },
    getState: function () { return state; },
    currentLogicGame: function () { return logicGame; },
    isMusicOn: function () { return bgmOn; },
  };
})();
