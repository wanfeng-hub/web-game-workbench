'use strict';

/**
 * 创作区资源生成器（纯本地确定性生成，不依赖外部素材与 API Key）
 * 种类：art（程序化 SVG 壁纸）/ music（生成式配乐）/ sfx（音效参数）/ fx（特效方案）
 * 同 seed 必得同结果，便于复现与测试。
 */

function hashStr(s) {
  let h = 2166136261 >>> 0;
  const str = String(s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seed) {
  const rng = mulberry32(hashStr(String(seed)));
  rng.range = (a, b) => a + rng() * (b - a);
  rng.int = (a, b) => Math.floor(rng.range(a, b + 1));
  rng.pick = (arr) => arr[Math.floor(rng() * arr.length)];
  rng.chance = (p) => rng() < p;
  return rng;
}

function idFor(kind, seed, i) {
  return `${kind}-${hashStr(seed + '#' + i).toString(36)}`;
}

/* ------------------------------- 美术资源 ------------------------------- */

const ART_PALETTES = [
  { name: '水墨', colors: ['#0d1214', '#1d2b2e', '#5e7d78', '#d8d2c1', '#a8c0b4'] },
  { name: '极光', colors: ['#050b1f', '#0d2b45', '#2ad6b8', '#7b6cf6', '#e8f7ff'] },
  { name: '落日', colors: ['#2a1230', '#7a2b4a', '#f0675a', '#f7b267', '#ffe8c2'] },
  { name: '月夜', colors: ['#070b1c', '#1a2550', '#5266c9', '#cfd6ff', '#f7e9b0'] },
  { name: '樱雾', colors: ['#2a1522', '#6b2f4a', '#f2a0bd', '#ffd9e4', '#fff4f7'] },
  { name: '竹影', colors: ['#07140f', '#16382b', '#3f7a5a', '#b7d9b1', '#f1e9c9'] },
  { name: '赛博', colors: ['#07001a', '#1b0b3a', '#ff2e88', '#34f5ff', '#f6ff6b'] },
  { name: '沙丘', colors: ['#1b120b', '#4b2d16', '#c07c3f', '#eccb8c', '#fff3dc'] },
  { name: '霜蓝', colors: ['#0b1424', '#17304f', '#5e93c9', '#bfe0ff', '#ffffff'] },
];

const ART_STYLES = [
  { key: 'hills', name: '远山' },
  { key: 'aurora', name: '极光' },
  { key: 'orbit', name: '星轨' },
  { key: 'grid', name: '地平线' },
  { key: 'blossom', name: '花信' },
  { key: 'bamboo', name: '竹影' },
  { key: 'stars', name: '星河' },
];

const ART_SUFFIX = ['薄雾', '晨曦', '暮色', '月夜', '流萤', '微光', '长空', '归鸟'];

function svgFrame(c, inner) {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900">` +
    `<defs>` +
    `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="${c[0]}"/><stop offset="0.55" stop-color="${c[1]}"/><stop offset="1" stop-color="${c[2]}"/>` +
    `</linearGradient>` +
    `<radialGradient id="glow" cx="0.5" cy="0.5" r="0.5">` +
    `<stop offset="0" stop-color="${c[4]}" stop-opacity="0.85"/><stop offset="1" stop-color="${c[2]}" stop-opacity="0"/>` +
    `</radialGradient>` +
    `<filter id="blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="38"/></filter>` +
    `<filter id="soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="12"/></filter>` +
    `</defs>` +
    `<rect width="1600" height="900" fill="url(#bg)"/>` +
    inner +
    `</svg>`
  );
}

function artHills(rng, c) {
  let s = '';
  s += `<circle cx="${rng.int(200, 1400)}" cy="${rng.int(140, 320)}" r="${rng.int(70, 130)}" fill="${c[4]}" opacity="0.16" filter="url(#blur)"/>`;
  for (let layer = 0; layer < 4; layer++) {
    const baseY = 520 + layer * 95 + rng.int(-25, 25);
    const amp = 120 - layer * 22;
    const pts = [];
    const segs = 6;
    for (let i = 0; i <= segs; i++) {
      const x = (1600 / segs) * i;
      const y = baseY + Math.sin((i + layer) * 1.25 + rng.range(-0.5, 0.5)) * amp + rng.int(-15, 15);
      pts.push(`${Math.round(x)},${Math.round(y)}`);
    }
    const poly = `0,900 ${pts.join(' ')} 1600,900`;
    s += `<polygon points="${poly}" fill="${c[layer === 0 ? 3 : layer === 1 ? 2 : layer === 2 ? 1 : 0]}" opacity="${0.34 + layer * 0.16}"/>`;
  }
  s += `<ellipse cx="800" cy="720" rx="760" ry="120" fill="${c[4]}" opacity="0.08" filter="url(#blur)"/>`;
  return s;
}

function artAurora(rng, c) {
  let s = `<ellipse cx="${rng.int(300, 1200)}" cy="${rng.int(120, 520)}" rx="${rng.int(260, 520)}" ry="${rng.int(90, 180)}" fill="${c[4]}" opacity="0.35" filter="url(#blur)" transform="rotate(${rng.int(-30, 20)} 800 450)"/>`;
  s += `<ellipse cx="${rng.int(400, 1300)}" cy="${rng.int(200, 620)}" rx="${rng.int(240, 460)}" ry="${rng.int(70, 150)}" fill="${c[3]}" opacity="0.4" filter="url(#blur)" transform="rotate(${rng.int(-25, 25)} 800 450)"/>`;
  s += `<ellipse cx="${rng.int(500, 1100)}" cy="${rng.int(280, 700)}" rx="360" ry="90" fill="${c[2]}" opacity="0.4" filter="url(#blur)"/>`;
  for (let i = 0; i < 16; i++) {
    s += `<path d="M${rng.int(100, 1500)} ${rng.int(560, 880)} q${rng.int(40, 120)} -${rng.int(250, 460)} ${rng.int(160, 320)} -${rng.int(240, 420)}" stroke="${c[4]}" stroke-width="2" fill="none" opacity="${(rng.range(0.12, 0.5)).toFixed(2)}" filter="url(#soft)"/>`;
  }
  for (let i = 0; i < 46; i++) {
    s += `<circle cx="${rng.int(0, 1600)}" cy="${rng.int(0, 500)}" r="${rng.range(0.8, 2.4).toFixed(1)}" fill="${c[4]}" opacity="${rng.range(0.25, 0.9).toFixed(2)}"/>`;
  }
  return s;
}

function artOrbit(rng, c) {
  const cx = rng.int(600, 1000);
  const cy = rng.int(360, 520);
  let s = `<circle cx="${cx}" cy="${cy}" r="330" fill="url(#glow)" opacity="0.5"/>`;
  for (let i = 0; i < 7; i++) {
    const rx = 110 + i * 78;
    const ry = rx * rng.range(0.32, 0.62);
    const rot = rng.int(-40, 40);
    s += `<ellipse cx="${cx}" cy="${cy}" rx="${Math.round(rx)}" ry="${Math.round(ry)}" fill="none" stroke="${i % 2 ? c[3] : c[4]}" stroke-width="${(i === 0 ? 2.6 : 1.2).toFixed(1)}" opacity="${(0.55 - i * 0.06).toFixed(2)}" transform="rotate(${rot} ${cx} ${cy})"/>`;
    const ang = rng.range(0, Math.PI * 2);
    const px = cx + Math.cos(ang) * rx * Math.cos((rot * Math.PI) / 180);
    const py = cy + Math.sin(ang) * ry;
    s += `<circle cx="${Math.round(px)}" cy="${Math.round(py)}" r="${rng.int(4, 11)}" fill="${c[i % 2 ? 2 : 4]}" opacity="0.92"/>`;
  }
  s += `<circle cx="${cx}" cy="${cy}" r="${rng.int(46, 78)}" fill="${c[4]}" opacity="0.9" filter="url(#soft)"/>`;
  return s;
}

function artGrid(rng, c) {
  const horizon = rng.int(520, 640);
  const vx = rng.int(600, 1000);
  let s = `<circle cx="${vx}" cy="${rng.int(horizon - 220, horizon - 110)}" r="${rng.int(60, 110)}" fill="${c[4]}" opacity="0.55" filter="url(#soft)"/>`;
  s += `<rect x="0" y="${horizon}" width="1600" height="${900 - horizon}" fill="${c[1]}" opacity="0.55"/>`;
  for (let i = -14; i <= 14; i++) {
    s += `<line x1="${vx}" y1="${horizon}" x2="${vx + i * 150}" y2="900" stroke="${c[3]}" stroke-width="1.1" opacity="0.28"/>`;
  }
  for (let i = 1; i <= 8; i++) {
    const y = horizon + Math.pow(i / 8, 2) * (900 - horizon);
    s += `<line x1="0" y1="${Math.round(y)}" x2="1600" y2="${Math.round(y)}" stroke="${c[4]}" stroke-width="1" opacity="${(0.12 + i * 0.03).toFixed(2)}"/>`;
  }
  s += `<line x1="0" y1="${horizon}" x2="1600" y2="${horizon}" stroke="${c[4]}" stroke-width="2" opacity="0.55"/>`;
  return s;
}

function artBlossom(rng, c) {
  let s = '';
  s += `<path d="M-40 ${rng.int(120, 300)} Q 420 ${rng.int(200, 380)} 760 ${rng.int(360, 520)} T 1500 ${rng.int(240, 500)}" stroke="${c[1]}" stroke-width="${rng.int(14, 24)}" fill="none" opacity="0.85" stroke-linecap="round"/>`;
  s += `<circle cx="${rng.int(500, 1100)}" cy="${rng.int(300, 620)}" r="300" fill="url(#glow)" opacity="0.32"/>`;
  for (let i = 0; i < 24; i++) {
    const x = rng.int(40, 1560);
    const y = rng.int(60, 760);
    const r = rng.range(10, 30);
    const rot = rng.int(0, 360);
    let petals = '';
    for (let k = 0; k < 5; k++) {
      const a = (k * 72 * Math.PI) / 180;
      petals += `<ellipse cx="${(Math.cos(a) * r * 0.7).toFixed(1)}" cy="${(Math.sin(a) * r * 0.7).toFixed(1)}" rx="${(r * 0.62).toFixed(1)}" ry="${(r * 0.4).toFixed(1)}" fill="${i % 3 ? c[3] : c[4]}" opacity="${rng.range(0.55, 0.92).toFixed(2)}"/>`;
    }
    s += `<g transform="translate(${x} ${y}) rotate(${rot})">${petals}<circle r="${(r * 0.22).toFixed(1)}" fill="${c[2]}" opacity="0.9"/></g>`;
  }
  return s;
}

function artBamboo(rng, c) {
  let s = '';
  for (let i = 0; i < 10; i++) {
    const x = rng.int(60, 1540);
    const w = rng.int(14, 34);
    const tilt = rng.int(-30, 30);
    const alpha = rng.range(0.28, 0.72).toFixed(2);
    s += `<g transform="rotate(${tilt} ${x} 900)" opacity="${alpha}">`;
    s += `<rect x="${x}" y="${rng.int(-80, 60)}" width="${w}" height="920" rx="${w / 2}" fill="${i % 2 ? c[3] : c[2]}"/>`;
    for (let k = 0; k < 5; k++) {
      const ly = rng.int(120, 860);
      s += `<rect x="${x - 4}" y="${ly}" width="${w + 8}" height="4" fill="${c[1]}" opacity="0.7"/>`;
      const side = rng.chance(0.5) ? 1 : -1;
      s += `<ellipse cx="${x + side * (w + 36)}" cy="${ly}" rx="42" ry="8" fill="${c[4]}" opacity="0.5" transform="rotate(${side * rng.int(-28, 28)} ${x + side * (w + 36)} ${ly})"/>`;
    }
    s += `</g>`;
  }
  s += `<ellipse cx="800" cy="870" rx="900" ry="140" fill="${c[0]}" opacity="0.55" filter="url(#blur)"/>`;
  return s;
}

function artStars(rng, c) {
  let s = `<ellipse cx="${rng.int(300, 1300)}" cy="${rng.int(150, 550)}" rx="560" ry="260" fill="url(#glow)" opacity="0.3"/>`;
  const pts = [];
  for (let i = 0; i < 6; i++) pts.push({ x: rng.int(80, 1520), y: rng.int(80, 760) });
  s += `<polyline points="${pts.map((p) => p.x + ',' + p.y).join(' ')}" fill="none" stroke="${c[3]}" stroke-width="1.6" opacity="0.35"/>`;
  for (const p of pts) s += `<circle cx="${p.x}" cy="${p.y}" r="5" fill="${c[4]}" opacity="0.95"/>`;
  for (let i = 0; i < 120; i++) {
    s += `<circle cx="${rng.int(0, 1600)}" cy="${rng.int(0, 900)}" r="${rng.range(0.6, 2.6).toFixed(1)}" fill="${c[4]}" opacity="${rng.range(0.2, 0.95).toFixed(2)}"/>`;
  }
  s += `<ellipse cx="800" cy="830" rx="900" ry="160" fill="${c[0]}" opacity="0.7" filter="url(#blur)"/>`;
  return s;
}

const MOTIF_FN = {
  hills: artHills,
  aurora: artAurora,
  orbit: artOrbit,
  grid: artGrid,
  blossom: artBlossom,
  bamboo: artBamboo,
  stars: artStars,
};

function makeArt(seed, i, rng) {
  const pal = rng.pick(ART_PALETTES);
  const style = rng.pick(ART_STYLES);
  const suffix = rng.pick(ART_SUFFIX);
  const inner = MOTIF_FN[style.key](rng, pal.colors);
  const svg = svgFrame(pal.colors, inner);
  return {
    id: idFor('art', seed, i),
    kind: 'art',
    seed: String(seed),
    name: `${pal.name} · ${style.name}${suffix}`,
    style: style.key,
    paletteName: pal.name,
    palette: pal.colors.slice(),
    width: 1600,
    height: 900,
    svg: 'data:image/svg+xml,' + encodeURIComponent(svg),
  };
}

/* ------------------------------- 音乐资源 ------------------------------- */

const SCALES = [
  { name: '宫调五声', steps: [0, 2, 4, 7, 9, 12] },
  { name: '羽调五声', steps: [0, 3, 5, 7, 10, 12] },
  { name: '小调夜曲', steps: [0, 2, 3, 5, 7, 8, 10, 12] },
  { name: '清角五声', steps: [0, 2, 5, 7, 9, 12] },
];

const MUSIC_NAMES = ['竹影', '月泊', '雾屿', '松风', '流萤', '夜航', '云栖', '雨砚', '星澜', '霜叶', '潮汐', '青岚'];

function makeMusic(seed, i, rng) {
  const name = rng.pick(MUSIC_NAMES);
  const bpm = rng.pick([72, 76, 84, 92, 96, 104, 108, 116]);
  const scale = rng.pick(SCALES);
  const rootSemis = rng.pick([0, 2, 3, 5, 7, 9]);
  const rootFreq = +(196 * Math.pow(2, rootSemis / 12)).toFixed(2);
  const waveform = rng.pick(['sine', 'triangle', 'triangle', 'sine', 'sawtooth']);
  const steps = 32;
  const notes = [];
  let step = 0;
  let guard = 0;
  while (step < steps && guard < 200) {
    guard++;
    if (step > 0 && rng.chance(0.16)) {
      step += 1;
      continue;
    }
    const deg = rng.pick(scale.steps);
    const octave = rng.chance(0.22) ? 12 : 0;
    const len = rng.chance(0.3) ? 2 : 1;
    const freq = +(rootFreq * Math.pow(2, (deg + octave) / 12)).toFixed(2);
    notes.push({
      step,
      len: Math.min(len, steps - step),
      freq,
      vel: +rng.range(0.45, 0.85).toFixed(2),
    });
    step += len;
  }
  // 每 4 步补一个低八度铺底
  const bass = [];
  for (let s = 0; s < steps; s += 4) {
    const deg = rng.pick(scale.steps);
    bass.push({ step: s, len: 4, freq: +(rootFreq * 0.5 * Math.pow(2, deg / 12)).toFixed(2), vel: 0.32 });
  }
  return {
    id: idFor('music', seed, i),
    kind: 'music',
    seed: String(seed),
    name: `${name} · ${scale.name}`,
    bpm,
    scaleName: scale.name,
    rootFreq,
    waveform,
    steps,
    bassWaveform: 'sine',
    notes,
    bass,
    mood: `${bpm} BPM · ${scale.name} · ${waveform}`,
  };
}

/* ------------------------------- 音效资源 ------------------------------- */

const SFX_TONES = [
  { name: '清泉', type: 'sine', base: 520 },
  { name: '木鱼', type: 'triangle', base: 330 },
  { name: '琉璃', type: 'sine', base: 660 },
  { name: '电子', type: 'square', base: 440 },
  { name: '古钟', type: 'sawtooth', base: 262 },
  { name: '风铃', type: 'triangle', base: 740 },
  { name: '陶笛', type: 'sine', base: 587 },
  { name: '星屑', type: 'triangle', base: 880 },
];

const SFX_SUFFIX = ['轻响', '回声', '脆音', '暖调', '亮音', '余韵'];

function makeSfx(seed, i, rng) {
  const tone = rng.pick(SFX_TONES);
  const suffix = rng.pick(SFX_SUFFIX);
  const base = tone.base * (rng.chance(0.4) ? 1.5 : 1);
  const scale = rng.pick([[1, 1.25, 1.5, 2], [1, 1.2, 1.5, 1.8], [1, 1.335, 1.5, 2], [1, 1.125, 1.5, 1.75]]);
  return {
    id: idFor('sfx', seed, i),
    kind: 'sfx',
    seed: String(seed),
    name: `${tone.name}·${suffix}`,
    tone: tone.name,
    move: { type: tone.type, f0: Math.round(base), f1: Math.round(base * 1.5), dur: 0.09, gain: 0.16, decay: 0.07 },
    eat: { type: 'sine', f0: Math.round(base * 1.25), f1: Math.round(base * 1.9), dur: 0.07, gain: 0.13 },
    win: {
      type: tone.type,
      notes: scale.map((m) => Math.round(base * m)),
      gap: 0.085,
      dur: 0.22,
      gain: 0.17,
    },
    lose: { type: 'sine', notes: [Math.round(base), Math.round(base * 0.75)], gap: 0.12, dur: 0.26, gain: 0.14 },
  };
}

/* ------------------------------- 特效方案 ------------------------------- */

const FX_PALETTES = [
  { name: '星火金', colors: ['#ffe08a', '#ffb347', '#ff8a5c', '#fff6d8'] },
  { name: '极光青', colors: ['#7df9ff', '#3ad6b8', '#7b6cf6', '#e8fff9'] },
  { name: '霓虹粉', colors: ['#ff5fa2', '#ff9ad5', '#7b6cf6', '#fff0f7'] },
  { name: '水墨白', colors: ['#f4f1e8', '#c9d6cf', '#8aa39b', '#ffffff'] },
  { name: '霜蓝', colors: ['#8fc7ff', '#4e8cff', '#b9e2ff', '#ffffff'] },
  { name: '绯樱', colors: ['#ffb3c7', '#ff7a9c', '#ffd9e4', '#fff4f7'] },
  { name: '薄荷', colors: ['#9cf5c8', '#4fd1a1', '#d9fff0', '#ffffff'] },
  { name: '落日橙', colors: ['#ffb45e', '#ff7b54', '#ffd28a', '#fff0d8'] },
];

const FX_NAMES = ['星火', '墨爆', '彩纸', '涟漪', '流萤', '霜花', '焰尾', '银河', '霓虹', '锦簇'];
const FX_SHAPES = ['dot', 'spark', 'confetti', 'star'];

function makeFx(seed, i, rng) {
  const pal = rng.pick(FX_PALETTES);
  const name = rng.pick(FX_NAMES);
  const shape = rng.pick(FX_SHAPES);
  const density = rng.range(0.7, 1.5);
  const scheme = {
    colors: pal.colors.slice(),
    paletteName: pal.name,
    move: {
      count: Math.round(8 * density),
      size: +rng.range(3.5, 6.5).toFixed(1),
      speed: +rng.range(0.8, 1.5).toFixed(2),
      life: rng.int(360, 620),
      gravity: +rng.range(0.00005, 0.0003).toFixed(5),
      shape,
    },
    eat: {
      count: Math.round(14 * density),
      size: +rng.range(4, 7.5).toFixed(1),
      speed: +rng.range(1.1, 2.0).toFixed(2),
      life: rng.int(420, 720),
      gravity: +rng.range(0.00002, 0.0002).toFixed(5),
      shape: 'spark',
    },
    win: {
      count: Math.round(80 * density),
      size: +rng.range(5.5, 9.5).toFixed(1),
      speed: +rng.range(1.6, 2.8).toFixed(2),
      life: rng.int(1100, 1700),
      gravity: +rng.range(0.0002, 0.0005).toFixed(5),
      shape: rng.pick(['confetti', 'star', 'spark']),
    },
    ring: { enabled: rng.chance(0.8), width: +rng.range(2, 5).toFixed(1) },
    shake: { intensity: +rng.range(2, 7).toFixed(1), ms: rng.int(160, 380) },
    flash: { color: pal.colors[3], alpha: +rng.range(0.12, 0.38).toFixed(2), ms: rng.int(140, 320) },
    trail: { width: +rng.range(2, 4.5).toFixed(1), alpha: +rng.range(0.18, 0.45).toFixed(2) },
  };
  return {
    id: idFor('fx', seed, i),
    kind: 'fx',
    seed: String(seed),
    name: `${name} · ${pal.name}`,
    tags: [FX_SHAPES.includes(shape) ? `粒子:${shape}` : '粒子', scheme.ring.enabled ? '光环' : '无光环', scheme.shake.ms + 'ms 震动'],
    scheme,
  };
}

/* ------------------------------- 对外接口 ------------------------------- */

const KINDS = ['art', 'music', 'sfx', 'fx'];
const COUNTS = { art: 4, music: 3, sfx: 4, fx: 4 };
const DEFAULT_SEEDS = { art: 'default-art-1101', music: 'default-music-2202', sfx: 'default-sfx-3303', fx: 'default-fx-4404' };

function generate(kind, seed, count) {
  if (!KINDS.includes(kind)) throw new Error(`未知的生成类型：${kind}`);
  const n = Math.max(1, Math.min(8, Number(count) || COUNTS[kind]));
  const out = [];
  for (let i = 0; i < n; i++) {
    const rng = makeRng(`${seed}#${i}`);
    if (kind === 'art') out.push(makeArt(seed, i, rng));
    else if (kind === 'music') out.push(makeMusic(seed, i, rng));
    else if (kind === 'sfx') out.push(makeSfx(seed, i, rng));
    else out.push(makeFx(seed, i, rng));
  }
  return out;
}

function defaultCandidate(kind) {
  if (!KINDS.includes(kind)) throw new Error(`未知的生成类型：${kind}`);
  const c = generate(kind, DEFAULT_SEEDS[kind], 1)[0];
  return { ...c, name: `默认 · ${c.name}`, id: `${kind}-default` };
}

module.exports = {
  KINDS,
  COUNTS,
  DEFAULT_SEEDS,
  generate,
  defaultCandidate,
  makeRng,
  hashStr,
};
