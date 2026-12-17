/* 贪吃蛇 · 五行元素美术引擎（2.0：元素造型蛇身，不再使用朴素方块）
 * 金(metal) = 鎏金刃甲：切面锭甲片 + 后掠刃翼 + 扫光星芒
 * 木(wood)  = 青藤叶灵：藤蔓脊 + 双生叶片 + 花苞叶首 + 卷须尾
 * 水(water) = 沧澜水灵：起伏水带 + 表层高光 + 气泡水珠 + 水滴首
 * 火(fire)  = 赤焰炎灵：多层焰带 + 逆卷火舌 + 焰冠首 + 余烬
 * 土(earth) = 磐岩晶兽：咬合砾岩 + 矿脉裂纹 + 晶簇首 + 浮尘
 * 统一叠加：尾部拖尾残影 + 沿蛇身流动的流光彗星 + 元素粒子
 * 同时服务房间内棋盘（client.js）与创作区待检验预览卡片（requests.js）。
 */
(function (global) {
  'use strict';

  /* ------------------------------ 基础工具 ------------------------------ */

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function hash(n) {
    var x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  function col(c) {
    if (Array.isArray(c)) return c;
    var s = String(c === undefined || c === null ? '' : c).trim();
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

  function rgba(c, a) {
    var x = col(c);
    return 'rgba(' + x[0] + ',' + x[1] + ',' + x[2] + ',' + clamp01(a).toFixed(3) + ')';
  }

  function mix(a, b, t) {
    var x = col(a), y = col(b), k = clamp01(t);
    return 'rgb(' + Math.round(lerp(x[0], y[0], k)) + ',' + Math.round(lerp(x[1], y[1], k)) + ',' + Math.round(lerp(x[2], y[2], k)) + ')';
  }

  function star4(ctx, x, y, r, rot, alpha) {
    if (!(r > 0.3)) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot || 0);
    ctx.globalAlpha *= clamp01(alpha === undefined ? 1 : alpha);
    ctx.beginPath();
    for (var i = 0; i < 8; i++) {
      var a = (i * Math.PI) / 4;
      var rr = i % 2 ? r * 0.24 : r;
      var px = Math.cos(a) * rr, py = Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    var rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  /* ------------------------------ 路径工具 ------------------------------ */

  // 把一串格子中心点（像素坐标）变成圆滑、等参数化的路径采样点
  function buildPath(points) {
    var pts = [];
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      if (!pts.length || Math.abs(pts[pts.length - 1].x - p.x) + Math.abs(pts[pts.length - 1].y - p.y) > 0.01) pts.push({ x: p.x, y: p.y });
    }
    if (!pts.length) return [];
    if (pts.length === 1) return [{ x: pts[0].x, y: pts[0].y, tx: 1, ty: 0, nx: 0, ny: 1, len: 0, t: 1, total: 0 }];
    var cur = pts;
    for (var pass = 0; pass < 2; pass++) {
      var next = [cur[0]];
      for (var j = 0; j < cur.length - 1; j++) {
        var a = cur[j], b = cur[j + 1];
        next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
        next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
      }
      next.push(cur[cur.length - 1]);
      cur = next;
    }
    var out = [], total = 0;
    for (var k = 0; k < cur.length; k++) {
      var q = cur[k];
      var prev = cur[Math.max(0, k - 1)], nx = cur[Math.min(cur.length - 1, k + 1)];
      var dx = nx.x - prev.x, dy = nx.y - prev.y;
      var dl = Math.sqrt(dx * dx + dy * dy);
      if (dl < 1e-6) { dx = 1; dy = 0; dl = 1; }
      if (k > 0) total += Math.sqrt((q.x - cur[k - 1].x) * (q.x - cur[k - 1].x) + (q.y - cur[k - 1].y) * (q.y - cur[k - 1].y));
      out.push({ x: q.x, y: q.y, tx: dx / dl, ty: dy / dl, nx: -dy / dl, ny: dx / dl, len: total, t: 0, total: 0 });
    }
    var T = out[out.length - 1].len || 1;
    for (var m = 0; m < out.length; m++) { out[m].t = out[m].len / T; out[m].total = T; }
    return out;
  }

  function sampleAt(path, dist) {
    if (!path || !path.length) return null;
    var last = path[path.length - 1];
    var d = clamp(dist, 0, last.len);
    if (path.length === 1) return path[0];
    var i = 1;
    while (i < path.length - 1 && path[i].len < d) i++;
    var a = path[i - 1], b = path[i];
    var seg = b.len - a.len || 1;
    var f = clamp01((d - a.len) / seg);
    var tx = lerp(a.tx, b.tx, f), ty = lerp(a.ty, b.ty, f);
    var tl = Math.sqrt(tx * tx + ty * ty) || 1;
    tx /= tl; ty /= tl;
    return { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f), tx: tx, ty: ty, nx: -ty, ny: tx, t: lerp(a.t, b.t, f) };
  }

  // 指向屏幕上方的法线，用于表现受光面
  function lightNormal(p) {
    var x = p.nx, y = p.ny;
    if (y > 0) { x = -x; y = -y; }
    return { x: x, y: y };
  }

  function strokePoly(ctx, pts) {
    if (!pts || !pts.length) return;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  }

  // 带宽度的带状轮廓（按路径逐点取半宽）
  function ribbonPath(ctx, path, widthFn, offsetFn) {
    var left = [], right = [];
    for (var i = 0; i < path.length; i++) {
      var p = path[i];
      var off = offsetFn ? offsetFn(p) : 0;
      var w = widthFn(p.t) * 0.5;
      var cx = p.x + p.nx * off, cy = p.y + p.ny * off;
      left.push({ x: cx + p.nx * w, y: cy + p.ny * w });
      right.push({ x: cx - p.nx * w, y: cy - p.ny * w });
    }
    ctx.beginPath();
    ctx.moveTo(left[0].x, left[0].y);
    for (var a = 1; a < left.length; a++) ctx.lineTo(left[a].x, left[a].y);
    for (var b = right.length - 1; b >= 0; b--) ctx.lineTo(right[b].x, right[b].y);
    ctx.closePath();
  }

  /* ------------------------------ 元素基础形状 ------------------------------ */

  function leafShape(ctx, len, wid) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(len * 0.42, -wid, len, 0);
    ctx.quadraticCurveTo(len * 0.42, wid, 0, 0);
    ctx.closePath();
  }

  function blossom(ctx, r, petal, now) {
    if (!(r > 0.5)) return;
    ctx.save();
    ctx.rotate(now || 0);
    for (var i = 0; i < 5; i++) {
      ctx.rotate((Math.PI * 2) / 5);
      ctx.fillStyle = rgba(petal, 0.92);
      ctx.beginPath();
      ctx.ellipse(r * 0.55, 0, r * 0.5, r * 0.28, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.26, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 火焰舌：以 (bx,by) 为根部朝 (ux,uy) 伸出
  function flameTongue(ctx, bx, by, ux, uy, len, wid, c0, c1, alpha) {
    var px = -uy, py = ux;
    var tipX = bx + ux * len, tipY = by + uy * len;
    ctx.beginPath();
    ctx.moveTo(bx - px * wid * 0.5, by - py * wid * 0.5);
    ctx.quadraticCurveTo(bx + ux * len * 0.42 - px * wid * 0.95, by + uy * len * 0.42 - py * wid * 0.95, tipX, tipY);
    ctx.quadraticCurveTo(bx + ux * len * 0.42 + px * wid * 0.95, by + uy * len * 0.42 + py * wid * 0.95, bx + px * wid * 0.5, by + py * wid * 0.5);
    ctx.closePath();
    var g = ctx.createLinearGradient(bx, by, tipX, tipY);
    g.addColorStop(0, rgba(c0, alpha));
    g.addColorStop(0.55, rgba(c1, alpha * 0.85));
    g.addColorStop(1, rgba(c1, alpha * 0.15));
    ctx.fillStyle = g;
    ctx.fill();
  }

  function rockPoly(ctx, r, seed, sides) {
    var n = sides || 7;
    for (var i = 0; i < n; i++) {
      var a = (i / n) * Math.PI * 2 + seed * 1.7;
      var rr = r * (0.7 + 0.45 * hash(seed * 13.7 + i * 4.3));
      var x = Math.cos(a) * rr, y = Math.sin(a) * rr * 0.92;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  /* ------------------------------ 场景入口 ------------------------------ */

  function drawScene(ctx, x, y, w, h, opts) {
    opts = opts || {};
    var cols = Math.max(2, opts.cols || 19), rows = Math.max(2, opts.rows || 19);
    var pad = opts.pad === undefined ? 8 : opts.pad;
    var cellW = (w - pad * 2) / cols, cellH = (h - pad * 2) / rows;
    var cs = Math.min(cellW, cellH);
    var now = opts.now || Date.now();
    var skin = opts.skin || {};
    var bgc = skin.bg || (opts.pal ? [opts.pal[0] || '#0b1424', opts.pal[1] || '#17304f'] : ['#0b1424', '#17304f']);

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();

    // 元素氛围底色
    var bg = ctx.createLinearGradient(x, y, x + w, y + h);
    bg.addColorStop(0, bgc[0]);
    bg.addColorStop(1, bgc[1]);
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);

    var aura = ctx.createRadialGradient(x + w / 2, y + h * 0.5, cs * 0.3, x + w / 2, y + h * 0.5, Math.max(w, h) * 0.62);
    aura.addColorStop(0, skin.aura || rgba(skin.glow || '#ffffff', 0.16));
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.fillRect(x, y, w, h);

    var bx = x + pad, by = y + pad, bw = cols * cellW, bh = rows * cellH;

    // 棋盘格
    ctx.fillStyle = skin.grid || 'rgba(255,255,255,0.04)';
    for (var gy = 0; gy < rows; gy++) {
      for (var gx = 0; gx < cols; gx++) {
        if ((gx + gy) % 2 === 0) ctx.fillRect(bx + gx * cellW, by + gy * cellH, cellW + 0.5, cellH + 0.5);
      }
    }

    // 场地边框 + 四角符纹
    ctx.strokeStyle = rgba(skin.glow || '#ffffff', 0.24);
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(bx) + 0.5, Math.round(by) + 0.5, Math.round(bw) - 1, Math.round(bh) - 1);
    drawCornerMarks(ctx, bx, by, bw, bh, cs, skin);

    var F = { cs: cs, cellW: cellW, cellH: cellH, cols: cols, rows: rows, now: now, skin: skin, compact: !!opts.compact };
    var center = function (c) { return { x: bx + (c.x + 0.5) * cellW, y: by + (c.y + 0.5) * cellH }; };

    // 食物
    if (opts.food) {
      var fc = center(opts.food);
      paintFood(ctx, fc.x, fc.y, cs, skin, now);
    }

    var snakes = opts.snakes || [];
    // 拖尾在蛇身之下
    for (var si = 0; si < snakes.length; si++) paintTrail(ctx, snakes[si], si, skin, F, center);
    // 蛇身
    for (var sj = 0; sj < snakes.length; sj++) paintSnake(ctx, snakes[sj], sj, skin, F, center);

    ctx.restore();
    return { kind: 'snake', cssW: w, cssH: h, pad: pad, cellW: cellW, cellH: cellH, cols: cols, rows: rows };
  }

  function drawCornerMarks(ctx, bx, by, bw, bh, cs, skin) {
    var glow = skin.glow || '#ffffff';
    var len = Math.min(cs * 0.7, Math.min(bw, bh) * 0.12);
    var o = Math.max(2, cs * 0.12);
    ctx.save();
    ctx.strokeStyle = rgba(glow, 0.5);
    ctx.lineWidth = Math.max(1, cs * 0.05);
    ctx.lineCap = 'round';
    var corners = [
      [bx + o, by + o, 1, 1],
      [bx + bw - o, by + o, -1, 1],
      [bx + o, by + bh - o, 1, -1],
      [bx + bw - o, by + bh - o, -1, -1],
    ];
    for (var i = 0; i < corners.length; i++) {
      var c = corners[i];
      ctx.beginPath();
      ctx.moveTo(c[0] + c[2] * len, c[1]);
      ctx.lineTo(c[0], c[1]);
      ctx.lineTo(c[0], c[1] + c[3] * len);
      ctx.stroke();
    }
    ctx.restore();
  }

  /* ------------------------------ 食物（按元素造型） ------------------------------ */

  function paintFood(ctx, cx, cy, cs, skin, now) {
    var el = skin.element || 'metal';
    var pulse = 0.5 + 0.5 * Math.sin(now / 260);
    var glow = skin.glow || '#ffcf4d';
    var fc = skin.food || ['#fffbe0', '#fbbf24', '#92400e'];
    ctx.save();
    // 光晕
    var halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, cs * (0.62 + 0.1 * pulse));
    halo.addColorStop(0, rgba(glow, 0.42 + 0.18 * pulse));
    halo.addColorStop(0.55, rgba(glow, 0.16));
    halo.addColorStop(1, rgba(glow, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, cs * 0.72, 0, Math.PI * 2);
    ctx.fill();

    if (el === 'metal') {
      // 旋转金晶（八面体宝石）
      var R = cs * (0.30 + 0.03 * pulse);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.shadowColor = glow;
      ctx.shadowBlur = 14 + 8 * pulse;
      ctx.fillStyle = fc[1];
      ctx.beginPath();
      ctx.moveTo(0, -R * 1.28); ctx.lineTo(R * 0.82, 0); ctx.lineTo(0, R * 1.28); ctx.lineTo(-R * 0.82, 0);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      var g1 = ctx.createLinearGradient(-R * 0.82, -R, R * 0.82, R);
      g1.addColorStop(0, '#ffffff'); g1.addColorStop(0.45, fc[0]); g1.addColorStop(1, fc[1]);
      ctx.fillStyle = g1;
      ctx.beginPath(); ctx.moveTo(0, -R * 1.28); ctx.lineTo(R * 0.82, 0); ctx.lineTo(0, 0); ctx.closePath(); ctx.fill();
      ctx.fillStyle = rgba(fc[2], 0.55);
      ctx.beginPath(); ctx.moveTo(0, R * 1.28); ctx.lineTo(R * 0.82, 0); ctx.lineTo(0, 0); ctx.closePath(); ctx.fill();
      ctx.fillStyle = rgba(fc[2], 0.3);
      ctx.beginPath(); ctx.moveTo(0, R * 1.28); ctx.lineTo(-R * 0.82, 0); ctx.lineTo(0, 0); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = rgba('#ffffff', 0.85);
      ctx.lineWidth = Math.max(1, cs * 0.03);
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(0, -R * 1.28); ctx.lineTo(R * 0.82, 0); ctx.lineTo(0, R * 1.28); ctx.lineTo(-R * 0.82, 0);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = rgba('#ffffff', 0.9 * (0.5 + 0.5 * pulse));
      ctx.beginPath();
      ctx.ellipse(-R * 0.18, -R * 0.5, R * 0.14, R * 0.34, -0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      for (var k = 0; k < 3; k++) {
        var a = now / 1400 + k * 2.094;
        star4(ctx, Math.cos(a) * cs * 0.44, Math.sin(a) * cs * 0.3, cs * 0.09, a, 0.55 + 0.45 * Math.sin(now / 300 + k));
      }
      ctx.restore();
    } else if (el === 'wood') {
      // 灵果：粉桃 + 双叶 + 飘落花瓣
      var R2 = cs * (0.28 + 0.025 * pulse);
      var sway = Math.sin(now / 700) * 0.16;
      ctx.save();
      ctx.translate(cx, cy + cs * 0.05);
      var gf = ctx.createRadialGradient(-R2 * 0.35, -R2 * 0.4, R2 * 0.12, 0, 0, R2 * 1.15);
      gf.addColorStop(0, '#fff1f2'); gf.addColorStop(0.35, fc[1]); gf.addColorStop(1, fc[2]);
      ctx.fillStyle = gf;
      ctx.beginPath();
      ctx.moveTo(0, -R2 * 0.82);
      ctx.bezierCurveTo(R2 * 0.55, -R2 * 1.05, R2 * 1.12, -R2 * 0.4, R2 * 0.86, R2 * 0.35);
      ctx.bezierCurveTo(R2 * 0.62, R2 * 0.98, -R2 * 0.62, R2 * 0.98, -R2 * 0.86, R2 * 0.35);
      ctx.bezierCurveTo(-R2 * 1.12, -R2 * 0.4, -R2 * 0.55, -R2 * 1.05, 0, -R2 * 0.82);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = rgba('#ffffff', 0.55 + 0.25 * pulse);
      ctx.beginPath();
      ctx.ellipse(-R2 * 0.32, -R2 * 0.3, R2 * 0.16, R2 * 0.28, -0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.translate(0, -R2 * 0.78);
      ctx.rotate(-0.85 + sway);
      leafShape(ctx, R2 * 1.05, R2 * 0.42);
      var gl = ctx.createLinearGradient(0, 0, R2 * 1.05, 0);
      gl.addColorStop(0, '#bbf7d0'); gl.addColorStop(1, '#15803d');
      ctx.fillStyle = gl; ctx.fill();
      ctx.rotate(1.7 - sway * 2);
      leafShape(ctx, R2 * 0.9, R2 * 0.36);
      ctx.fillStyle = gl; ctx.fill();
      ctx.restore();
      ctx.restore();
      for (var p = 0; p < 3; p++) {
        var ph = ((now / 1900 + p * 0.37) % 1);
        var px = cx + Math.cos(p * 2.1 + now / 900) * cs * 0.52;
        var py = cy + cs * 0.42 - ph * cs * 1.05;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(now / 500 + p);
        ctx.fillStyle = rgba(skin.accent || '#f9a8d4', (1 - ph) * 0.8);
        ctx.beginPath();
        ctx.ellipse(0, 0, cs * 0.09, cs * 0.045, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (el === 'water') {
      // 露珠 + 涟漪
      var R3 = cs * (0.27 + 0.03 * pulse);
      ctx.save();
      ctx.translate(cx, cy + cs * 0.02);
      for (var r = 0; r < 2; r++) {
        var rp = ((now / 1700 + r * 0.5) % 1);
        ctx.strokeStyle = rgba(fc[1], (1 - rp) * 0.65);
        ctx.lineWidth = Math.max(1, cs * 0.035);
        ctx.beginPath();
        ctx.ellipse(0, R3 * 0.95, R3 * (0.5 + rp * 1.2), R3 * (0.2 + rp * 0.5), 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      var gd = ctx.createRadialGradient(-R3 * 0.3, -R3 * 0.35, R3 * 0.1, 0, 0, R3 * 1.15);
      gd.addColorStop(0, '#ffffff'); gd.addColorStop(0.4, fc[1]); gd.addColorStop(1, fc[2]);
      ctx.fillStyle = gd;
      ctx.shadowColor = glow;
      ctx.shadowBlur = 12 + 6 * pulse;
      ctx.beginPath();
      ctx.moveTo(0, -R3 * 1.2);
      ctx.bezierCurveTo(R3 * 0.5, -R3 * 0.5, R3 * 1.05, -R3 * 0.05, R3 * 0.98, R3 * 0.36);
      ctx.bezierCurveTo(R3 * 0.86, R3 * 0.95, -R3 * 0.86, R3 * 0.95, -R3 * 0.98, R3 * 0.36);
      ctx.bezierCurveTo(-R3 * 1.05, -R3 * 0.05, -R3 * 0.5, -R3 * 0.5, 0, -R3 * 1.2);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = rgba('#ffffff', 0.85);
      ctx.beginPath();
      ctx.ellipse(-R3 * 0.3, R3 * 0.1, R3 * 0.15, R3 * 0.26, 0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (el === 'fire') {
      // 炎珠：跳动焰滴 + 火星
      ctx.save();
      ctx.translate(cx, cy + cs * 0.06);
      var R4 = cs * 0.3;
      var flick = 0.5 + 0.5 * Math.sin(now / 95);
      ctx.shadowColor = glow;
      ctx.shadowBlur = 16 + 8 * flick;
      var gfire = ctx.createRadialGradient(0, R4 * 0.2, R4 * 0.08, 0, -R4 * 0.1, R4 * 1.35);
      gfire.addColorStop(0, '#ffffff'); gfire.addColorStop(0.3, fc[0]); gfire.addColorStop(0.65, fc[1]); gfire.addColorStop(1, fc[2]);
      ctx.fillStyle = gfire;
      ctx.beginPath();
      ctx.moveTo(Math.sin(now / 130) * R4 * 0.16, -R4 * (1.55 + 0.22 * flick));
      ctx.bezierCurveTo(R4 * 0.35, -R4 * 0.95, R4 * 1.05, -R4 * 0.35, R4 * 0.92, R4 * 0.3);
      ctx.bezierCurveTo(R4 * 0.82, R4 * 0.95, -R4 * 0.82, R4 * 0.95, -R4 * 0.92, R4 * 0.3);
      ctx.bezierCurveTo(-R4 * 1.05, -R4 * 0.35, -R4 * 0.35, -R4 * 0.95, Math.sin(now / 130) * R4 * 0.16, -R4 * (1.55 + 0.22 * flick));
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      // 内焰
      ctx.fillStyle = rgba('#fffbe6', 0.85);
      ctx.beginPath();
      ctx.moveTo(0, -R4 * 0.5);
      ctx.bezierCurveTo(R4 * 0.3, -R4 * 0.1, R4 * 0.26, R4 * 0.4, 0, R4 * 0.48);
      ctx.bezierCurveTo(-R4 * 0.26, R4 * 0.4, -R4 * 0.3, -R4 * 0.1, 0, -R4 * 0.5);
      ctx.closePath();
      ctx.fill();
      for (var s = 0; s < 4; s++) {
        var sp = ((now / (700 + s * 130) + s * 0.27) % 1);
        ctx.fillStyle = rgba(s === 1 ? '#fff7cc' : fc[1], (1 - sp) * 0.9);
        ctx.beginPath();
        ctx.arc(Math.sin(s * 2.4 + now / 400) * R4 * 0.8, -R4 * 0.6 - sp * cs * 0.6, cs * 0.045 * (1 - sp * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else {
      // 土：琥珀晶簇 + 浮尘
      ctx.save();
      ctx.translate(cx, cy + cs * 0.05);
      var R5 = cs * 0.28;
      var sway5 = Math.sin(now / 800) * 0.08;
      var crystals = [
        { x: -R5 * 0.55, y: 0, w: R5 * 0.56, h: R5 * 1.15, rot: -0.5 + sway5, c: fc[2] },
        { x: R5 * 0.55, y: R5 * 0.08, w: R5 * 0.5, h: R5 * 1.0, rot: 0.45 + sway5, c: fc[1] },
        { x: 0, y: -R5 * 0.1, w: R5 * 0.72, h: R5 * 1.75, rot: sway5 * 0.6, c: fc[1] },
      ];
      crystals.forEach(function (cr, ci) {
        ctx.save();
        ctx.translate(cr.x, cr.y + R5 * 0.45);
        ctx.rotate(cr.rot);
        ctx.shadowColor = glow;
        ctx.shadowBlur = 12 + 5 * pulse;
        var g = ctx.createLinearGradient(-cr.w / 2, -cr.h, cr.w / 2, 0);
        g.addColorStop(0, '#ffffff'); g.addColorStop(0.35, fc[0]); g.addColorStop(0.8, cr.c); g.addColorStop(1, fc[2]);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(0, -cr.h); ctx.lineTo(cr.w * 0.5, -cr.h * 0.62); ctx.lineTo(cr.w * 0.44, 0); ctx.lineTo(-cr.w * 0.44, 0); ctx.lineTo(-cr.w * 0.5, -cr.h * 0.62);
        ctx.closePath();
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = rgba('#ffffff', 0.45);
        ctx.lineWidth = Math.max(1, cs * 0.022);
        ctx.stroke();
        ctx.strokeStyle = rgba(fc[2], 0.5);
        ctx.beginPath(); ctx.moveTo(0, -cr.h); ctx.lineTo(0, 0); ctx.stroke();
        ctx.restore();
      });
      ctx.restore();
      for (var d = 0; d < 5; d++) {
        var dp = ((now / 1800 + d * 0.23) % 1);
        ctx.fillStyle = rgba(fc[0], (1 - dp) * 0.55);
        ctx.beginPath();
        ctx.arc(cx + Math.sin(d * 1.9 + now / 700) * cs * 0.45, cy + cs * 0.42 - dp * cs * 0.85, cs * 0.035, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /* ------------------------------ 拖尾残影 ------------------------------ */

  function paintTrail(ctx, snake, idx, skin, F, center) {
    var body = snake.body || [], n = body.length;
    if (n < 2 || !center) return;
    var cs = F.cs, now = F.now, el = skin.element || 'metal';
    var tail = center(body[n - 1]), prev = center(body[n - 2]);
    var dx = tail.x - prev.x, dy = tail.y - prev.y;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (len < cs * 0.2 || len > Math.max(F.cellW, F.cellH) * 1.45) return;
    var ux = dx / len, uy = dy / len;
    var px = -uy, py = ux;
    var alive = snake.alive !== false;
    var base = (skin.snakes || ['#ffcf4d'])[idx] || '#ffcf4d';
    var trailCol = (skin.trail || [base])[idx] || base;
    var glow = skin.glow || base;
    var accent = skin.accent || glow;
    var core = skin.core || '#ffffff';
    var count = 7;
    var phase = (now / (el === 'fire' ? 300 : 420)) % 1;
    ctx.save();
    ctx.globalAlpha = alive ? 1 : 0.25;
    for (var g = 0; g < count; g++) {
      var f = (g + phase) / count;
      var d = cs * (0.35 + f * 1.5);
      var jx = (hash(g * 3.7 + idx * 11) - 0.5) * cs * 0.35 * f;
      var x = tail.x + ux * d + px * jx, y = tail.y + uy * d + py * jx;
      var a = (1 - f) * 0.6;
      if (el === 'fire') {
        y -= f * cs * 0.45;
        ctx.fillStyle = rgba(g % 2 ? accent : base, a);
        ctx.beginPath();
        ctx.arc(x, y, cs * (0.12 - f * 0.07), 0, Math.PI * 2);
        ctx.fill();
        if (g % 2 === 0) {
          ctx.fillStyle = rgba(accent, a);
          star4(ctx, x, y, cs * (0.16 - f * 0.09), now / 300 + g, a * 1.4);
        }
      } else if (el === 'water') {
        y += f * f * cs * 0.3;
        ctx.fillStyle = rgba(g % 2 ? core : trailCol, a * 0.9);
        ctx.beginPath();
        ctx.arc(x, y, cs * (0.11 - f * 0.06), 0, Math.PI * 2);
        ctx.fill();
      } else if (el === 'wood') {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(g * 1.3 + (now / 500) * (g % 2 ? 1 : -1));
        ctx.fillStyle = rgba(g % 3 === 0 ? accent : trailCol, a * 0.85);
        ctx.beginPath();
        ctx.ellipse(0, 0, cs * (0.16 - f * 0.07), cs * (0.075 - f * 0.03), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (el === 'metal') {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.atan2(uy, ux) + g * 0.6);
        var sr = cs * (0.2 - f * 0.1);
        ctx.fillStyle = rgba(g % 2 ? core : trailCol, a);
        ctx.beginPath();
        ctx.moveTo(sr, 0); ctx.lineTo(0, -sr * 0.42); ctx.lineTo(-sr, 0); ctx.lineTo(0, sr * 0.42);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else {
        var rr = cs * (0.17 - f * 0.08);
        ctx.fillStyle = rgba(core, a * 0.22);
        ctx.beginPath();
        ctx.arc(x + px * jx, y - f * cs * 0.25, rr * 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = rgba(g % 2 ? trailCol : base, a * 0.8);
        ctx.beginPath();
        ctx.arc(x, y, rr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /* ------------------------------ 蛇身总控 ------------------------------ */

  function paintSnake(ctx, snake, idx, skin, F, center) {
    var body = snake.body || [];
    if (!body.length || !center) return;
    var cs = F.cs, now = F.now, el = skin.element || 'metal';
    var alive = snake.alive !== false;
    var stepLimit = Math.max(F.cellW, F.cellH) * 1.45;
    // 连续段（穿墙瞬移处断开，避免拉出横跨全盘的连线）
    var runs = [], cur = [];
    for (var i = 0; i < body.length; i++) {
      var c = center(body[i]);
      if (cur.length && Math.abs(c.x - cur[cur.length - 1].x) + Math.abs(c.y - cur[cur.length - 1].y) > stepLimit) {
        runs.push(cur);
        cur = [];
      }
      cur.push(c);
    }
    if (cur.length) runs.push(cur);

    var base = (skin.snakes || ['#ffcf4d'])[idx] || '#ffcf4d';
    var info = {
      cs: cs, now: now, skin: skin, el: el, idx: idx, alive: alive,
      base: base,
      tail: (skin.trail || [base])[idx] || base,
      glow: skin.glow || base,
      core: skin.core || mix(base, '#ffffff', 0.65),
      shade: skin.shade || mix(base, '#000000', 0.55),
      accent: skin.accent || skin.glow || base,
      headCol: skin.head || '#ffffff',
    };

    ctx.save();
    ctx.globalAlpha = alive ? 1 : 0.28;
    var headPath = null;
    for (var r = runs.length - 1; r >= 0; r--) {
      var runPts = runs[r];
      if (runPts.length === 1) {
        var only = runPts[0];
        ctx.fillStyle = rgba(base, 0.85);
        ctx.beginPath();
        ctx.arc(only.x, only.y, cs * 0.26, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      var path = buildPath(runPts);
      if (!path.length) continue;
      var isHead = r === 0;
      var isTail = r === runs.length - 1;
      var dio = {};
      for (var kk in info) if (Object.prototype.hasOwnProperty.call(info, kk)) dio[kk] = info[kk];
      dio.isHead = isHead;
      dio.isTail = isTail;
      if (el === 'metal') paintMetal(ctx, path, dio);
      else if (el === 'wood') paintWood(ctx, path, dio);
      else if (el === 'water') paintWater(ctx, path, dio);
      else if (el === 'fire') paintFire(ctx, path, dio);
      else paintEarth(ctx, path, dio);
      if (isHead) headPath = path;
    }

    if (headPath && headPath.length > 2) {
      if (alive) paintFlow(ctx, headPath, info, idx);
      var hp = headPath[headPath.length - 1];
      var dir = snake.dir && (snake.dir.x || snake.dir.y) ? snake.dir : { x: hp.tx, y: hp.ty };
      var ang = Math.atan2(dir.y, dir.x);
      if (el === 'metal') headMetal(ctx, hp.x, hp.y, ang, info);
      else if (el === 'wood') headWood(ctx, hp.x, hp.y, ang, info);
      else if (el === 'water') headWater(ctx, hp.x, hp.y, ang, info);
      else if (el === 'fire') headFire(ctx, hp.x, hp.y, ang, info);
      else headEarth(ctx, hp.x, hp.y, ang, info);
    }
    ctx.restore();
  }

  // 流光彗星：从蛇头沿身体流向蛇尾，带光尾与十字星芒
  function paintFlow(ctx, path, info, idx) {
    var cs = info.cs, now = info.now, total = path[path.length - 1].len;
    if (total < cs) return;
    var tOrb = 1 - ((now / 1500 + idx * 0.37) % 1);
    var d = tOrb * total;
    ctx.save();
    var trailLen = cs * 1.9;
    for (var k = 0; k < 10; k++) {
      var f = k / 9;
      var sp = sampleAt(path, Math.min(total, d + f * trailLen));
      if (!sp) break;
      var rad = cs * (0.42 - f * 0.26);
      var g = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, rad);
      g.addColorStop(0, rgba('#ffffff', (1 - f) * 0.55));
      g.addColorStop(0.4, rgba(info.glow, (1 - f) * 0.45));
      g.addColorStop(1, rgba(info.glow, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    var sm = sampleAt(path, d);
    if (sm) {
      var orb = ctx.createRadialGradient(sm.x, sm.y, 0, sm.x, sm.y, cs * 0.62);
      orb.addColorStop(0, 'rgba(255,255,255,0.98)');
      orb.addColorStop(0.3, rgba(info.core, 0.85));
      orb.addColorStop(0.6, rgba(info.glow, 0.45));
      orb.addColorStop(1, rgba(info.glow, 0));
      ctx.fillStyle = orb;
      ctx.beginPath();
      ctx.arc(sm.x, sm.y, cs * 0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      star4(ctx, sm.x, sm.y, cs * 0.5, now / 600, 0.85);
      star4(ctx, sm.x, sm.y, cs * 0.28, -now / 450, 0.6);
    }
    ctx.restore();
  }

  /* ------------------------------ 金 · 鎏金刃甲 ------------------------------ */

  function metalHalfW(t, cs) { return cs * (0.22 + 0.15 * Math.pow(clamp01(t), 0.6)); }

  function paintMetal(ctx, path, o) {
    var cs = o.cs, now = o.now, total = path[path.length - 1].len;
    var base = o.base, core = o.core, shade = o.shade, glow = o.glow;
    // 1) 脊梁：暗槽 + 亮芯
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokePoly(ctx, path);
    ctx.strokeStyle = rgba(shade, 0.9);
    ctx.lineWidth = cs * 0.3;
    ctx.stroke();
    ctx.shadowColor = glow;
    ctx.shadowBlur = 10;
    ctx.strokeStyle = rgba(mix(base, core, 0.55), 0.95);
    ctx.lineWidth = Math.max(1.2, cs * 0.09);
    ctx.stroke();
    ctx.restore();

    // 2) 切面锭甲片：沿身叠压
    var step = cs * 0.52;
    var count = Math.max(1, Math.floor(total / step));
    var sweep = (now / 1500) % 1;
    for (var k = 0; k <= count; k++) {
      var t = count ? k / count : 1;
      var sm = sampleAt(path, t * total);
      if (!sm) continue;
      var even = k % 2 === 0;
      var hw = metalHalfW(t, cs) * (even ? 1 : 0.84);
      var L = step * (even ? 1.5 : 1.36);
      var sw = Math.max(0, 1 - Math.abs(sweep - t) * 7);
      ctx.save();
      ctx.translate(sm.x, sm.y);
      ctx.rotate(Math.atan2(sm.ty, sm.tx));
      ctx.shadowColor = glow;
      ctx.shadowBlur = 8 + 10 * sw;
      ctx.beginPath();
      ctx.moveTo(L * 0.5, 0);
      ctx.lineTo(L * 0.2, -hw);
      ctx.lineTo(-L * 0.3, -hw * 0.92);
      ctx.lineTo(-L * 0.52, 0);
      ctx.lineTo(-L * 0.3, hw * 0.92);
      ctx.lineTo(L * 0.2, hw);
      ctx.closePath();
      var g = ctx.createLinearGradient(0, -hw, 0, hw);
      g.addColorStop(0, mix(base, core, 0.65 + 0.25 * sw));
      g.addColorStop(0.42, base);
      g.addColorStop(1, mix(base, shade, 0.62));
      ctx.fillStyle = g;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = rgba(shade, 0.85);
      ctx.lineWidth = Math.max(1, cs * 0.035);
      ctx.lineJoin = 'round';
      ctx.stroke();
      // 上缘高光棱线
      ctx.strokeStyle = rgba('#ffffff', 0.5 + 0.45 * sw);
      ctx.lineWidth = Math.max(1, cs * 0.04);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-L * 0.34, -hw * 0.62);
      ctx.lineTo(L * 0.24, -hw * 0.58);
      ctx.stroke();
      // 中脊线
      ctx.strokeStyle = rgba(core, 0.5);
      ctx.lineWidth = Math.max(1, cs * 0.03);
      ctx.beginPath();
      ctx.moveTo(-L * 0.4, 0);
      ctx.lineTo(L * 0.44, 0);
      ctx.stroke();
      // 下缘反光
      ctx.strokeStyle = rgba(glow, 0.35);
      ctx.lineWidth = Math.max(1, cs * 0.03);
      ctx.beginPath();
      ctx.moveTo(-L * 0.2, hw * 0.68);
      ctx.lineTo(L * 0.22, hw * 0.62);
      ctx.stroke();
      ctx.restore();
    }

    // 3) 扫光星芒 + 环绕星屑
    if (o.alive) {
      var st = sampleAt(path, sweep * total);
      if (st) {
        var tw = Math.sin(Math.PI * sweep);
        ctx.save();
        ctx.shadowColor = glow;
        ctx.shadowBlur = 14;
        ctx.fillStyle = '#ffffff';
        star4(ctx, st.x, st.y, cs * (0.2 + 0.5 * tw), now / 500, 0.5 + 0.5 * tw);
        ctx.restore();
      }
      var nSpark = Math.max(5, Math.round(total / (cs * 0.9)));
      for (var s = 0; s < nSpark; s++) {
        var ts = (s + 0.5) / nSpark;
        var ss = sampleAt(path, ts * total);
        if (!ss) continue;
        var tw2 = 0.5 + 0.5 * Math.sin(now / 260 + s * 1.9 + o.idx);
        if (tw2 < 0.45) continue;
        var side = s % 2 ? 1 : -1;
        var dist = cs * (0.62 + 0.3 * hash(s * 5.3 + o.idx));
        ctx.fillStyle = s % 3 === 0 ? core : '#ffffff';
        star4(ctx, ss.x + ss.nx * side * dist, ss.y + ss.ny * side * dist, cs * (0.07 + 0.1 * tw2), now / 900 + s, (tw2 - 0.45) * 1.6);
      }
    }

    // 4) 尾刃
    if (o.isTail) {
      var tail = path[0];
      var bang = Math.atan2(-tail.ty, -tail.tx);
      ctx.save();
      ctx.translate(tail.x, tail.y);
      ctx.rotate(bang);
      ctx.shadowColor = glow;
      ctx.shadowBlur = 10;
      var tg = ctx.createLinearGradient(0, 0, cs * 0.66, 0);
      tg.addColorStop(0, mix(base, core, 0.5));
      tg.addColorStop(1, rgba(glow, 0.15));
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.moveTo(-cs * 0.08, -cs * 0.2);
      ctx.lineTo(cs * 0.66, 0);
      ctx.lineTo(-cs * 0.08, cs * 0.2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  function headMetal(ctx, hx, hy, ang, o) {
    var cs = o.cs, base = o.base, core = o.core, shade = o.shade, glow = o.glow, now = o.now;
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(ang);
    // 后掠刃翼
    for (var sgn = -1; sgn <= 1; sgn += 2) {
      ctx.save();
      ctx.shadowColor = glow;
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.moveTo(-cs * 0.08, sgn * cs * 0.26);
      ctx.lineTo(-cs * 0.74, sgn * cs * 0.62);
      ctx.lineTo(-cs * 0.26, sgn * cs * 0.12);
      ctx.closePath();
      var wg = ctx.createLinearGradient(0, 0, -cs * 0.74, sgn * cs * 0.62);
      wg.addColorStop(0, mix(base, core, 0.45));
      wg.addColorStop(1, mix(base, shade, 0.5));
      ctx.fillStyle = wg;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = rgba(shade, 0.8);
      ctx.lineWidth = Math.max(1, cs * 0.035);
      ctx.stroke();
      ctx.restore();
    }
    // 矛尖头盔
    ctx.shadowColor = glow;
    ctx.shadowBlur = 18;
    ctx.beginPath();
    ctx.moveTo(cs * 0.58, 0);
    ctx.lineTo(cs * 0.2, -cs * 0.3);
    ctx.lineTo(-cs * 0.12, -cs * 0.42);
    ctx.lineTo(-cs * 0.3, -cs * 0.22);
    ctx.lineTo(-cs * 0.38, 0);
    ctx.lineTo(-cs * 0.3, cs * 0.22);
    ctx.lineTo(-cs * 0.12, cs * 0.42);
    ctx.lineTo(cs * 0.2, cs * 0.3);
    ctx.closePath();
    var hg = ctx.createLinearGradient(0, -cs * 0.42, 0, cs * 0.42);
    hg.addColorStop(0, '#ffffff');
    hg.addColorStop(0.28, mix(base, core, 0.5));
    hg.addColorStop(0.62, base);
    hg.addColorStop(1, mix(base, shade, 0.62));
    ctx.fillStyle = hg;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = rgba(shade, 0.9);
    ctx.lineWidth = Math.max(1.2, cs * 0.045);
    ctx.lineJoin = 'round';
    ctx.stroke();
    // 中脊棱线
    ctx.strokeStyle = rgba('#ffffff', 0.75);
    ctx.lineWidth = Math.max(1, cs * 0.045);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cs * 0.5, 0);
    ctx.lineTo(-cs * 0.3, 0);
    ctx.stroke();
    // 额头宝石
    var gp = 0.5 + 0.5 * Math.sin(now / 300 + o.idx);
    ctx.save();
    ctx.shadowColor = glow;
    ctx.shadowBlur = 10 + 8 * gp;
    ctx.fillStyle = rgba(core, 0.95);
    ctx.beginPath();
    ctx.moveTo(cs * 0.1, -cs * 0.085);
    ctx.lineTo(cs * 0.22, 0);
    ctx.lineTo(cs * 0.1, cs * 0.085);
    ctx.lineTo(-cs * 0.02, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    // 眼部窄缝
    for (var e = -1; e <= 1; e += 2) {
      ctx.save();
      ctx.translate(cs * 0.22, e * cs * 0.17);
      ctx.rotate(e * 0.35);
      ctx.fillStyle = rgba(shade, 0.95);
      ctx.beginPath();
      ctx.ellipse(0, 0, cs * 0.085, cs * 0.04, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = rgba('#ffffff', 0.7 + 0.3 * gp);
      ctx.beginPath();
      ctx.arc(cs * 0.03, -cs * 0.012, cs * 0.022, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  /* ------------------------------ 木 · 青藤叶灵 ------------------------------ */

  function paintWood(ctx, path, o) {
    var cs = o.cs, now = o.now, total = path[path.length - 1].len;
    var base = o.base, core = o.core, shade = o.shade, glow = o.glow, accent = o.accent;
    // 1) 藤蔓脊
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokePoly(ctx, path);
    ctx.shadowColor = glow;
    ctx.shadowBlur = 12;
    ctx.strokeStyle = mix(shade, base, 0.45);
    ctx.lineWidth = cs * 0.32;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = mix(base, core, 0.15);
    ctx.lineWidth = cs * 0.19;
    ctx.stroke();
    ctx.strokeStyle = rgba(core, 0.55);
    ctx.lineWidth = Math.max(1, cs * 0.05);
    ctx.stroke();
    ctx.restore();

    // 2) 双生叶片（左右交替）+ 花苞
    var step = cs * 0.42;
    var count = Math.max(1, Math.floor(total / step));
    for (var k = 0; k <= count; k++) {
      var t = (k + 0.35) / (count + 0.7);
      var sm = sampleAt(path, t * total);
      if (!sm) continue;
      var side = k % 2 ? 1 : -1;
      var sway = 0.22 * Math.sin(now / 520 + k * 0.9 + o.idx * 1.3);
      var leafLen = cs * (0.5 + 0.14 * hash(k * 3.1 + o.idx)) * (0.72 + 0.34 * t);
      var leafWid = leafLen * 0.5;
      var a = Math.atan2(sm.ty, sm.tx) + side * (1.02 + sway);
      ctx.save();
      ctx.translate(sm.x + sm.nx * side * cs * 0.08, sm.y + sm.ny * side * cs * 0.08);
      ctx.rotate(a);
      var lg = ctx.createLinearGradient(0, 0, leafLen, 0);
      lg.addColorStop(0, mix(base, shade, 0.3));
      lg.addColorStop(0.55, mix(base, core, 0.18));
      lg.addColorStop(1, mix(base, core, 0.62));
      ctx.fillStyle = lg;
      leafShape(ctx, leafLen, leafWid);
      ctx.fill();
      ctx.strokeStyle = rgba(shade, 0.6);
      ctx.lineWidth = Math.max(1, cs * 0.025);
      ctx.stroke();
      ctx.strokeStyle = rgba(core, 0.6);
      ctx.lineWidth = Math.max(1, cs * 0.028);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(leafLen * 0.06, 0);
      ctx.lineTo(leafLen * 0.86, 0);
      ctx.stroke();
      ctx.restore();
      if (k % 6 === 2) {
        var ang2 = Math.atan2(sm.ty, sm.tx) - side * (1.15 + sway);
        ctx.save();
        ctx.translate(sm.x + sm.nx * side * cs * 0.12, sm.y + sm.ny * side * cs * 0.12);
        ctx.rotate(ang2);
        blossom(ctx, cs * 0.2, accent, now / 700 + k);
        ctx.restore();
      }
    }

    // 3) 飘飞花瓣
    if (o.alive) {
      var np = Math.max(3, Math.round(total / (cs * 1.6)));
      for (var p = 0; p < np; p++) {
        var tp = (p + 0.5) / np;
        var sp = sampleAt(path, tp * total);
        if (!sp) continue;
        var ph = ((now / 2100 + p * 0.37 + o.idx * 0.2) % 1);
        var fx = sp.x + Math.cos(p * 2.3 + now / 800) * cs * 0.55;
        var fy = sp.y - cs * 0.2 + ph * cs * 0.9;
        ctx.save();
        ctx.translate(fx, fy);
        ctx.rotate(now / 600 + p);
        ctx.fillStyle = rgba(p % 2 ? accent : mix(base, core, 0.6), (1 - ph) * 0.75);
        ctx.beginPath();
        ctx.ellipse(0, 0, cs * 0.1, cs * 0.05, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // 4) 卷须尾
    if (o.isTail) {
      var tail = path[0];
      var ta = Math.atan2(tail.ty, tail.tx) + Math.PI;
      ctx.save();
      ctx.translate(tail.x, tail.y);
      ctx.rotate(ta);
      ctx.strokeStyle = mix(shade, base, 0.5);
      ctx.lineWidth = Math.max(1.2, cs * 0.075);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      var curl = Math.sin(now / 500 + o.idx) * 0.3;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(cs * 0.3, -cs * 0.25, cs * 0.62, cs * 0.1, cs * 0.48, cs * (0.28 + curl * 0.2));
      ctx.bezierCurveTo(cs * 0.38, cs * 0.48, cs * 0.14, cs * 0.3, cs * 0.26, cs * 0.14);
      ctx.stroke();
      ctx.translate(cs * 0.26, cs * 0.14);
      ctx.rotate(0.6 + curl);
      ctx.fillStyle = mix(base, core, 0.3);
      leafShape(ctx, cs * 0.32, cs * 0.14);
      ctx.fill();
      ctx.restore();
    }
  }

  function headWood(ctx, hx, hy, ang, o) {
    var cs = o.cs, base = o.base, core = o.core, shade = o.shade, glow = o.glow, now = o.now;
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(ang);
    // 头顶两片后掠嫩叶
    for (var sgn = -1; sgn <= 1; sgn += 2) {
      var sway = 0.18 * Math.sin(now / 480 + o.idx + sgn);
      ctx.save();
      ctx.translate(-cs * 0.26, sgn * cs * 0.16);
      ctx.rotate(Math.PI + sgn * (0.62 + sway));
      var lg = ctx.createLinearGradient(0, 0, cs * 0.52, 0);
      lg.addColorStop(0, mix(base, shade, 0.25));
      lg.addColorStop(1, mix(base, core, 0.55));
      ctx.fillStyle = lg;
      leafShape(ctx, cs * 0.52, cs * 0.22);
      ctx.fill();
      ctx.restore();
    }
    // 叶苞蛇首
    ctx.shadowColor = glow;
    ctx.shadowBlur = 16;
    ctx.beginPath();
    ctx.moveTo(cs * 0.56, 0);
    ctx.bezierCurveTo(cs * 0.34, -cs * 0.36, -cs * 0.1, -cs * 0.46, -cs * 0.4, -cs * 0.24);
    ctx.quadraticCurveTo(-cs * 0.52, 0, -cs * 0.4, cs * 0.24);
    ctx.bezierCurveTo(-cs * 0.1, cs * 0.46, cs * 0.34, cs * 0.36, cs * 0.56, 0);
    ctx.closePath();
    var hg = ctx.createLinearGradient(0, -cs * 0.44, 0, cs * 0.44);
    hg.addColorStop(0, mix(base, core, 0.55));
    hg.addColorStop(0.5, base);
    hg.addColorStop(1, mix(base, shade, 0.45));
    ctx.fillStyle = hg;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = rgba(shade, 0.85);
    ctx.lineWidth = Math.max(1.2, cs * 0.045);
    ctx.stroke();
    // 主叶脉 + 侧脉
    ctx.strokeStyle = rgba(core, 0.7);
    ctx.lineWidth = Math.max(1, cs * 0.045);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cs * 0.46, 0);
    ctx.lineTo(-cs * 0.32, 0);
    ctx.stroke();
    ctx.lineWidth = Math.max(1, cs * 0.028);
    for (var v = 0; v < 3; v++) {
      var vx = cs * (0.26 - v * 0.2);
      ctx.beginPath();
      ctx.moveTo(vx, 0);
      ctx.lineTo(vx - cs * 0.12, -cs * 0.2);
      ctx.moveTo(vx, 0);
      ctx.lineTo(vx - cs * 0.12, cs * 0.2);
      ctx.stroke();
    }
    // 眼睛
    for (var e = -1; e <= 1; e += 2) {
      ctx.fillStyle = mix(core, '#ffffff', 0.4);
      ctx.beginPath();
      ctx.arc(cs * 0.2, e * cs * 0.17, cs * 0.085, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = rgba(shade, 0.95);
      ctx.beginPath();
      ctx.arc(cs * 0.22, e * cs * 0.17, cs * 0.055, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cs * 0.24, e * cs * 0.17 - cs * 0.025, cs * 0.022, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /* ------------------------------ 水 · 沧澜水灵 ------------------------------ */

  function paintWater(ctx, path, o) {
    var cs = o.cs, now = o.now, total = path[path.length - 1].len;
    var base = o.base, deep = o.shade, core = o.core, glow = o.glow, tailCol = o.tail;
    // 水波摆动：沿身体横向起伏
    var wcount = Math.max(2.2, total / (cs * 2.4));
    var wp = [];
    for (var wi = 0; wi < path.length; wi++) {
      var p0 = path[wi];
      var env = Math.sin(Math.PI * clamp01(p0.t));
      var off = Math.sin(p0.t * wcount * Math.PI * 1.5 - now / 290 + o.idx * 1.4) * cs * 0.14 * env;
      wp.push({ x: p0.x + p0.nx * off, y: p0.y + p0.ny * off, tx: p0.tx, ty: p0.ty, nx: p0.nx, ny: p0.ny, t: p0.t, len: p0.len });
    }
    var widthAt = function (t) { return cs * (0.26 + 0.42 * Math.pow(clamp01(t), 0.55)); };

    // 1) 水体主带
    ctx.save();
    ctx.shadowColor = glow;
    ctx.shadowBlur = 22;
    ribbonPath(ctx, wp, widthAt);
    var g = ctx.createLinearGradient(wp[0].x, wp[0].y, wp[wp.length - 1].x, wp[wp.length - 1].y);
    g.addColorStop(0, rgba(tailCol, 0.62));
    g.addColorStop(0.45, rgba(base, 0.9));
    g.addColorStop(1, rgba(mix(base, core, 0.35), 0.97));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = rgba(tailCol, 0.6);
    ctx.beginPath();
    ctx.arc(wp[0].x, wp[0].y, widthAt(0) * 0.5, 0, Math.PI * 2);
    ctx.fill();

    // 2) 深水层
    ctx.save();
    ribbonPath(ctx, wp, function (t) { return widthAt(t) * 0.6; }, function () { return cs * 0.09; });
    ctx.fillStyle = rgba(deep, 0.42);
    ctx.fill();
    ctx.restore();

    // 3) 表层高光（受光侧）
    var hiPts = [];
    for (var i = 0; i < wp.length; i++) {
      var pp = wp[i], ln = lightNormal(pp);
      var w = widthAt(pp.t) * 0.24;
      hiPts.push({ x: pp.x + ln.x * w, y: pp.y + ln.y * w });
    }
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokePoly(ctx, hiPts);
    ctx.shadowColor = core;
    ctx.shadowBlur = 8;
    ctx.strokeStyle = rgba(core, 0.72);
    ctx.lineWidth = Math.max(1.2, cs * 0.095);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = rgba('#ffffff', 0.72);
    ctx.lineWidth = Math.max(1, cs * 0.04);
    ctx.stroke();
    // 细波光
    ctx.strokeStyle = rgba(core, 0.35);
    ctx.lineWidth = Math.max(1, cs * 0.03);
    for (var k = 1; k < wp.length; k += 7) {
      var a = wp[k], ln2 = lightNormal(a);
      var w2 = widthAt(a.t) * 0.42;
      ctx.beginPath();
      ctx.moveTo(a.x + ln2.x * w2, a.y + ln2.y * w2);
      ctx.lineTo(a.x + ln2.x * w2 * 0.6 + a.tx * cs * 0.12, a.y + ln2.y * w2 * 0.6 + a.ty * cs * 0.12);
      ctx.stroke();
    }
    ctx.restore();

    // 4) 泡沫与上浮气泡
    if (o.alive) {
      var steps = Math.max(4, Math.round(total / (cs * 0.5)));
      for (var s = 0; s < steps; s++) {
        var tt = (s + 0.5) / steps;
        var sm = sampleAt(wp, tt * total);
        if (!sm) continue;
        var bw = widthAt(tt) * 0.5;
        var side = s % 2 ? 1 : -1;
        var bx = sm.x + sm.nx * side * bw * 0.72, by = sm.y + sm.ny * side * bw * 0.72;
        ctx.fillStyle = rgba('#ffffff', 0.45 + 0.3 * Math.sin(now / 220 + s * 1.3));
        ctx.beginPath();
        ctx.arc(bx, by, cs * 0.05, 0, Math.PI * 2);
        ctx.fill();
        if (s % 2 === 0) {
          var ph = ((now / 1100 + s * 0.33) % 1);
          var rx = bx + Math.sin(s * 2.7 + now / 650) * cs * 0.09;
          var ry = by - ph * cs * 0.62;
          ctx.strokeStyle = rgba(core, (1 - ph) * 0.8);
          ctx.lineWidth = Math.max(1, cs * 0.032);
          ctx.beginPath();
          ctx.arc(rx, ry, cs * (0.045 + 0.07 * ph), 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // 5) 尾部水滴飞溅
    if (o.isTail) {
      var tail = wp[0];
      var bxu = -tail.tx, byu = -tail.ty;
      var bpx = -byu, bpy = bxu;
      var phase = (now / 360) % 1;
      for (var d = 0; d < 6; d++) {
        var f = (d + phase) / 6;
        var dist = cs * (0.2 + f * 1.25);
        var jit = (hash(d * 4.3 + o.idx * 9) - 0.5) * cs * 0.6 * f;
        var ddx = tail.x + bxu * dist + bpx * jit, ddy = tail.y + byu * dist + bpy * jit + f * f * cs * 0.35;
        var rad = cs * (0.12 - 0.07 * f);
        if (rad <= 0.4) continue;
        var dg = ctx.createRadialGradient(ddx - rad * 0.3, ddy - rad * 0.3, 0, ddx, ddy, rad);
        dg.addColorStop(0, rgba('#ffffff', (1 - f) * 0.9));
        dg.addColorStop(1, rgba(tailCol, (1 - f) * 0.35));
        ctx.fillStyle = dg;
        ctx.beginPath();
        ctx.arc(ddx, ddy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function headWater(ctx, hx, hy, ang, o) {
    var cs = o.cs, base = o.base, deep = o.shade, core = o.core, glow = o.glow, now = o.now;
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(ang);
    // 后侧浪花水珠
    for (var k = 0; k < 3; k++) {
      var ph = ((now / 900 + k * 0.33) % 1);
      ctx.fillStyle = rgba(k === 0 ? core : base, (1 - ph) * 0.7);
      ctx.beginPath();
      ctx.arc(-cs * (0.5 + ph * 0.35), (k - 1) * cs * 0.28 + Math.sin(now / 300 + k) * cs * 0.05, cs * (0.085 - ph * 0.045), 0, Math.PI * 2);
      ctx.fill();
    }
    // 水滴形蛇首
    ctx.shadowColor = glow;
    ctx.shadowBlur = 20;
    ctx.beginPath();
    ctx.moveTo(cs * 0.6, 0);
    ctx.bezierCurveTo(cs * 0.46, -cs * 0.14, cs * 0.38, -cs * 0.44, cs * 0.02, -cs * 0.44);
    ctx.bezierCurveTo(-cs * 0.32, -cs * 0.46, -cs * 0.5, -cs * 0.24, -cs * 0.46, 0);
    ctx.bezierCurveTo(-cs * 0.5, cs * 0.24, -cs * 0.32, cs * 0.46, cs * 0.02, cs * 0.44);
    ctx.bezierCurveTo(cs * 0.38, cs * 0.44, cs * 0.46, cs * 0.14, cs * 0.6, 0);
    ctx.closePath();
    var hg = ctx.createRadialGradient(-cs * 0.06, -cs * 0.16, cs * 0.05, 0, 0, cs * 0.58);
    hg.addColorStop(0, '#ffffff');
    hg.addColorStop(0.32, core);
    hg.addColorStop(0.66, mix(base, core, 0.25));
    hg.addColorStop(1, mix(base, deep, 0.42));
    ctx.fillStyle = hg;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = rgba(core, 0.75);
    ctx.lineWidth = Math.max(1.2, cs * 0.045);
    ctx.stroke();
    // 顶部浪卷高光
    var cg = 0.5 + 0.5 * Math.sin(now / 420 + o.idx);
    ctx.strokeStyle = rgba('#ffffff', 0.7 + 0.25 * cg);
    ctx.lineWidth = Math.max(1.2, cs * 0.065);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-cs * 0.3, -cs * 0.2);
    ctx.quadraticCurveTo(-cs * 0.06, -cs * 0.34, cs * 0.14, -cs * 0.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-cs * 0.3, cs * 0.24);
    ctx.quadraticCurveTo(-cs * 0.1, cs * 0.32, cs * 0.08, cs * 0.24);
    ctx.stroke();
    // 眼睛
    for (var e = -1; e <= 1; e += 2) {
      ctx.fillStyle = rgba('#06263b', 0.95);
      ctx.beginPath();
      ctx.arc(cs * 0.2, e * cs * 0.18, cs * 0.085, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cs * 0.225, e * cs * 0.18 - cs * 0.03, cs * 0.03, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /* ------------------------------ 火 · 赤焰炎灵 ------------------------------ */

  function paintFire(ctx, path, o) {
    var cs = o.cs, now = o.now, total = path[path.length - 1].len;
    var base = o.base, core = o.core, shade = o.shade, glow = o.glow, accent = o.accent;
    var widthAt = function (t) { return cs * (0.26 + 0.42 * Math.pow(clamp01(t), 0.55)); };

    // 1) 外焰光晕
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokePoly(ctx, path);
    ctx.shadowColor = glow;
    ctx.shadowBlur = 26;
    ctx.strokeStyle = rgba(base, 0.28);
    ctx.lineWidth = cs * 0.82;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = rgba(base, 0.5);
    ctx.lineWidth = cs * 0.6;
    ctx.stroke();
    ctx.restore();

    // 2) 外焰带（宽度随时间抖动）
    ctx.save();
    ribbonPath(ctx, path, function (t) { return widthAt(t) * (1 + 0.1 * Math.sin(now / 90 + t * 20 + o.idx)); });
    var og = ctx.createLinearGradient(path[0].x, path[0].y, path[path.length - 1].x, path[path.length - 1].y);
    og.addColorStop(0, rgba(shade, 0.75));
    og.addColorStop(0.5, rgba(base, 0.92));
    og.addColorStop(1, rgba(mix(base, core, 0.3), 0.98));
    ctx.fillStyle = og;
    ctx.fill();
    ctx.restore();

    // 3) 内焰带
    ctx.save();
    ribbonPath(ctx, path, function (t) { return widthAt(t) * 0.62; });
    var ig = ctx.createLinearGradient(path[0].x, path[0].y, path[path.length - 1].x, path[path.length - 1].y);
    ig.addColorStop(0, rgba('#f97316', 0.85));
    ig.addColorStop(0.5, rgba(accent, 0.9));
    ig.addColorStop(1, rgba(core, 0.95));
    ctx.fillStyle = ig;
    ctx.fill();
    ctx.restore();

    // 4) 焰心亮线
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokePoly(ctx, path);
    ctx.shadowColor = core;
    ctx.shadowBlur = 12;
    ctx.strokeStyle = rgba('#fffdf5', 0.85);
    ctx.lineWidth = Math.max(1.2, cs * 0.14 * (0.85 + 0.15 * Math.sin(now / 120)));
    ctx.stroke();
    ctx.restore();

    // 5) 逆卷火舌：沿身两侧交替舔向后上方
    var step = cs * 0.36;
    var count = Math.max(2, Math.floor(total / step));
    for (var k = 0; k <= count; k++) {
      var t = (k + 0.5) / (count + 1);
      var sm = sampleAt(path, t * total);
      if (!sm) continue;
      var side = k % 2 ? 1 : -1;
      var flick = 0.5 + 0.5 * Math.sin(now / 100 + k * 1.7 + o.idx * 2.1);
      var back = Math.atan2(-sm.ty, -sm.tx);
      var aa = back + side * (0.5 + 0.2 * Math.sin(now / 210 + k * 1.3));
      var ux = Math.cos(aa), uy = Math.sin(aa) - 0.45;
      var nl = Math.sqrt(ux * ux + uy * uy) || 1;
      ux /= nl; uy /= nl;
      var off = widthAt(t) * 0.34 * side;
      var bx = sm.x + sm.nx * off, by = sm.y + sm.ny * off;
      var flen = cs * (0.5 + 0.4 * flick) * (0.72 + 0.4 * t);
      flameTongue(ctx, bx, by, ux, uy, flen, cs * 0.28, base, accent, 0.82);
      flameTongue(ctx, bx, by, ux, uy, flen * 0.64, cs * 0.16, accent, core, 0.88);
    }

    // 6) 上升余烬
    if (o.alive) {
      var ne = Math.max(6, Math.min(30, Math.round(total / (cs * 0.55))));
      for (var e = 0; e < ne; e++) {
        var te = (e + 0.5) / ne;
        var se = sampleAt(path, te * total);
        if (!se) continue;
        var ph = ((now / (900 + (e % 4) * 180) + e * 0.37 + o.idx * 0.2) % 1);
        var ex = se.x + (hash(e * 5.1 + o.idx) - 0.5) * cs * 0.9 + Math.sin(now / 380 + e) * cs * 0.14;
        var ey = se.y - cs * 0.1 - ph * cs * 1.5;
        var er = Math.max(0.6, cs * (0.085 - 0.05 * ph));
        ctx.save();
        ctx.shadowColor = glow;
        ctx.shadowBlur = 8;
        ctx.fillStyle = e % 3 === 0 ? rgba('#ffffff', (1 - ph) * 0.9) : rgba(e % 2 ? accent : base, (1 - ph) * 0.9);
        ctx.beginPath();
        ctx.arc(ex, ey, er, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  function headFire(ctx, hx, hy, ang, o) {
    var cs = o.cs, now = o.now, base = o.base, core = o.core, accent = o.accent, glow = o.glow, shade = o.shade;
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(ang);
    // 后方焰冠
    var n = 5;
    for (var k = 0; k < n; k++) {
      var f = (k - (n - 1) / 2) / ((n - 1) / 2);
      var flick = 0.5 + 0.5 * Math.sin(now / 95 + k * 1.9 + o.idx * 1.7);
      var aa = Math.PI + f * 0.95;
      var ux = Math.cos(aa), uy = Math.sin(aa) * 0.8 - 0.5;
      var nl = Math.sqrt(ux * ux + uy * uy) || 1;
      ux /= nl; uy /= nl;
      var len = cs * (0.72 - 0.22 * Math.abs(f)) * (0.9 + 0.35 * flick);
      flameTongue(ctx, -cs * 0.06, f * cs * 0.1, ux, uy, len, cs * 0.32, base, accent, 0.9);
      flameTongue(ctx, -cs * 0.04, f * cs * 0.08, ux, uy, len * 0.68, cs * 0.2, accent, core, 0.92);
    }
    // 头部火球
    ctx.shadowColor = glow;
    ctx.shadowBlur = 22;
    var hg = ctx.createRadialGradient(cs * 0.06, -cs * 0.08, cs * 0.04, cs * 0.04, 0, cs * 0.48);
    hg.addColorStop(0, '#ffffff');
    hg.addColorStop(0.3, core);
    hg.addColorStop(0.62, accent);
    hg.addColorStop(0.9, base);
    hg.addColorStop(1, rgba(shade, 0.9));
    ctx.fillStyle = hg;
    ctx.beginPath();
    ctx.moveTo(cs * 0.56, 0);
    ctx.bezierCurveTo(cs * 0.36, -cs * 0.26, cs * 0.26, -cs * 0.44, -cs * 0.02, -cs * 0.42);
    ctx.bezierCurveTo(-cs * 0.32, -cs * 0.42, -cs * 0.46, -cs * 0.2, -cs * 0.42, 0);
    ctx.bezierCurveTo(-cs * 0.46, cs * 0.2, -cs * 0.32, cs * 0.42, -cs * 0.02, cs * 0.42);
    ctx.bezierCurveTo(cs * 0.26, cs * 0.44, cs * 0.36, cs * 0.26, cs * 0.56, 0);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    // 头顶摇曳小焰
    var tf = 0.5 + 0.5 * Math.sin(now / 110 + o.idx);
    flameTongue(ctx, cs * 0.08, -cs * 0.3, 0.12, -1, cs * (0.42 + 0.18 * tf), cs * 0.22, accent, core, 0.95);
    // 炽亮斜眼
    for (var e = -1; e <= 1; e += 2) {
      ctx.save();
      ctx.translate(cs * 0.18, e * cs * 0.17);
      ctx.rotate(e * 0.5);
      ctx.shadowColor = glow;
      ctx.shadowBlur = 8;
      ctx.fillStyle = '#fffef0';
      ctx.beginPath();
      ctx.ellipse(0, 0, cs * 0.1, cs * 0.05, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = rgba(shade, 0.9);
      ctx.beginPath();
      ctx.ellipse(cs * 0.025, 0, cs * 0.036, cs * 0.04, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  /* ------------------------------ 土 · 磐岩晶兽 ------------------------------ */

  function paintEarth(ctx, path, o) {
    var cs = o.cs, now = o.now, total = path[path.length - 1].len;
    var base = o.base, core = o.core, shade = o.shade, glow = o.glow, accent = o.accent, tailCol = o.tail;
    // 1) 岩脉底衬：让砾石咬合成一体
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokePoly(ctx, path);
    ctx.strokeStyle = rgba(shade, 0.82);
    ctx.lineWidth = cs * 0.68;
    ctx.stroke();
    ctx.strokeStyle = rgba(mix(shade, base, 0.35), 0.65);
    ctx.lineWidth = cs * 0.44;
    ctx.stroke();
    ctx.restore();

    // 2) 磐岩巨块：沿身交错咬合
    var step = cs * 0.5;
    var count = Math.max(1, Math.floor(total / step));
    for (var k = 0; k <= count; k++) {
      var t = (k + 0.5) / (count + 1);
      var sm = sampleAt(path, t * total);
      if (!sm) continue;
      var even = k % 2 === 0;
      var r = cs * (even ? 0.44 : 0.36) * (0.74 + 0.3 * t);
      var seed = k * 3.71 + o.idx * 17.3;
      var rot = Math.atan2(sm.ty, sm.tx) + (hash(seed) - 0.5) * 0.9;
      var vp = 0.45 + 0.45 * Math.sin(now / 700 + k * 1.1 + o.idx);
      ctx.save();
      ctx.translate(sm.x, sm.y);
      ctx.rotate(rot);
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = cs * 0.05;
      ctx.beginPath();
      rockPoly(ctx, r, seed, 7);
      var rg = ctx.createLinearGradient(-r, -r, r, r);
      rg.addColorStop(0, mix(base, core, 0.68));
      rg.addColorStop(0.42, base);
      rg.addColorStop(1, mix(base, shade, 0.72));
      ctx.fillStyle = rg;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.strokeStyle = rgba(shade, 0.9);
      ctx.lineWidth = Math.max(1, cs * 0.04);
      ctx.lineJoin = 'round';
      ctx.stroke();
      // 顶面受光
      ctx.strokeStyle = rgba(core, 0.5);
      ctx.lineWidth = Math.max(1, cs * 0.035);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.66, Math.PI * 1.05, Math.PI * 1.55);
      ctx.stroke();
      // 底部背光面
      ctx.strokeStyle = rgba(shade, 0.45);
      ctx.lineWidth = Math.max(1, cs * 0.06);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.62, Math.PI * 0.2, Math.PI * 0.8);
      ctx.stroke();
      // 裂纹
      ctx.strokeStyle = rgba(shade, 0.65);
      ctx.lineWidth = Math.max(1, cs * 0.028);
      ctx.beginPath();
      ctx.moveTo(-r * 0.34, -r * 0.2 + hash(seed + 1) * r * 0.3);
      ctx.lineTo(-r * 0.02, r * 0.04);
      ctx.lineTo(r * 0.22, -r * 0.18);
      ctx.moveTo(-r * 0.02, r * 0.04);
      ctx.lineTo(r * 0.1, r * 0.4);
      ctx.stroke();
      // 矿脉金纹（呼吸发光）
      ctx.save();
      ctx.shadowColor = accent;
      ctx.shadowBlur = 6 + 8 * vp;
      ctx.strokeStyle = rgba(accent, 0.45 + 0.55 * vp);
      ctx.lineWidth = Math.max(1, cs * 0.045);
      ctx.beginPath();
      ctx.moveTo(-r * 0.44, r * 0.12);
      ctx.lineTo(-r * 0.16, -r * 0.06);
      ctx.lineTo(r * 0.08, r * 0.14);
      ctx.lineTo(r * 0.34, -r * 0.02);
      ctx.stroke();
      ctx.restore();
      ctx.restore();
      // 晶石碎片
      if (k % 3 === 1) {
        var ca = Math.atan2(sm.ty, sm.tx) + (k % 2 ? 1.05 : -1.05);
        ctx.save();
        ctx.translate(sm.x + Math.cos(ca) * r * 1.02, sm.y + Math.sin(ca) * r * 1.02);
        ctx.rotate(ca + 0.4);
        ctx.shadowColor = glow;
        ctx.shadowBlur = 8 + 6 * vp;
        ctx.fillStyle = rgba(accent, 0.85);
        ctx.beginPath();
        ctx.moveTo(0, -cs * 0.14);
        ctx.lineTo(cs * 0.07, 0);
        ctx.lineTo(0, cs * 0.1);
        ctx.lineTo(-cs * 0.07, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // 3) 浮尘与砂砾
    if (o.alive) {
      var nd = Math.max(4, Math.round(total / (cs * 1.2)));
      for (var d = 0; d < nd; d++) {
        var td = (d + 0.5) / nd;
        var sd = sampleAt(path, td * total);
        if (!sd) continue;
        var ph = ((now / 2000 + d * 0.31 + o.idx * 0.17) % 1);
        var dx = sd.x + Math.sin(now / 900 + d * 2.1) * cs * 0.34 + (hash(d + o.idx * 3) - 0.5) * cs * 0.8;
        var dy = sd.y + cs * 0.25 - ph * cs * 0.9;
        ctx.fillStyle = rgba(d % 3 === 0 ? accent : core, (1 - ph) * 0.5);
        ctx.beginPath();
        ctx.arc(dx, dy, cs * (0.04 + 0.03 * hash(d * 1.7)), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4) 尾部滚落碎石
    if (o.isTail) {
      var tail = path[0];
      var bxu = -tail.tx, byu = -tail.ty;
      var bpx = -byu, bpy = bxu;
      var phase = (now / 700) % 1;
      for (var q = 0; q < 5; q++) {
        var f = (q + phase) / 5;
        var dist = cs * (0.15 + f * 1.05);
        var jit = (hash(q * 6.1 + o.idx * 5) - 0.5) * cs * 0.7 * f;
        var qx = tail.x + bxu * dist + bpx * jit, qy = tail.y + byu * dist + bpy * jit + f * f * cs * 0.25;
        var pr = cs * (0.13 - 0.075 * f);
        if (pr <= 0.4) continue;
        ctx.save();
        ctx.translate(qx, qy);
        ctx.rotate(q + f * 2);
        ctx.fillStyle = rgba(q % 2 ? base : tailCol, (1 - f) * 0.8);
        ctx.beginPath();
        rockPoly(ctx, pr, q * 2.3 + o.idx, 5);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  function headEarth(ctx, hx, hy, ang, o) {
    var cs = o.cs, now = o.now, base = o.base, core = o.core, shade = o.shade, glow = o.glow, accent = o.accent;
    var pulse = 0.5 + 0.5 * Math.sin(now / 600 + o.idx);
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(ang);
    // 头顶后掠晶簇
    for (var c = -1; c <= 1; c += 2) {
      ctx.save();
      ctx.translate(-cs * 0.1, c * cs * 0.26);
      ctx.rotate(Math.PI + c * 0.55);
      ctx.shadowColor = glow;
      ctx.shadowBlur = 12 + 6 * pulse;
      var cg = ctx.createLinearGradient(0, 0, cs * 0.56, 0);
      cg.addColorStop(0, mix(accent, base, 0.35));
      cg.addColorStop(1, rgba(accent, 0.25));
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.moveTo(0, -cs * 0.12);
      ctx.lineTo(cs * 0.44, -cs * 0.07);
      ctx.lineTo(cs * 0.62, 0);
      ctx.lineTo(cs * 0.44, cs * 0.07);
      ctx.lineTo(0, cs * 0.12);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = rgba(shade, 0.7);
      ctx.lineWidth = Math.max(1, cs * 0.03);
      ctx.stroke();
      ctx.restore();
    }
    // 巨岩头颅
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = cs * 0.06;
    var pts = [[0.56, 0], [0.34, -0.3], [0.04, -0.42], [-0.3, -0.34], [-0.46, -0.08], [-0.44, 0.14], [-0.26, 0.38], [0.1, 0.4], [0.4, 0.26]];
    ctx.beginPath();
    for (var i = 0; i < pts.length; i++) {
      var x = pts[i][0] * cs, y = pts[i][1] * cs;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    var hg = ctx.createLinearGradient(-cs * 0.2, -cs * 0.44, cs * 0.2, cs * 0.44);
    hg.addColorStop(0, mix(base, core, 0.6));
    hg.addColorStop(0.4, base);
    hg.addColorStop(1, mix(base, shade, 0.66));
    ctx.fillStyle = hg;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = rgba(shade, 0.95);
    ctx.lineWidth = Math.max(1.4, cs * 0.05);
    ctx.lineJoin = 'round';
    ctx.stroke();
    // 受光面
    ctx.fillStyle = rgba(core, 0.22);
    ctx.beginPath();
    ctx.moveTo(cs * 0.5, 0);
    ctx.lineTo(cs * 0.06, -cs * 0.4);
    ctx.lineTo(-cs * 0.04, 0);
    ctx.lineTo(cs * 0.06, cs * 0.38);
    ctx.closePath();
    ctx.fill();
    // 石刻符文（呼吸发光）
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 8 + 10 * pulse;
    ctx.strokeStyle = rgba(accent, 0.55 + 0.45 * pulse);
    ctx.lineWidth = Math.max(1.2, cs * 0.045);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cs * 0.08, -cs * 0.15);
    ctx.lineTo(cs * 0.23, 0);
    ctx.lineTo(cs * 0.08, cs * 0.15);
    ctx.lineTo(-cs * 0.07, 0);
    ctx.closePath();
    ctx.moveTo(cs * 0.08, -cs * 0.15);
    ctx.lineTo(cs * 0.08, cs * 0.15);
    ctx.stroke();
    ctx.restore();
    // 琥珀发光眼
    for (var e = -1; e <= 1; e += 2) {
      ctx.save();
      ctx.shadowColor = accent;
      ctx.shadowBlur = 10 + 6 * pulse;
      ctx.fillStyle = rgba('#fff3c4', 0.95);
      ctx.beginPath();
      ctx.ellipse(cs * 0.2, e * cs * 0.19, cs * 0.1, cs * 0.075, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = rgba('#3b1d05', 0.95);
      ctx.beginPath();
      ctx.ellipse(cs * 0.22, e * cs * 0.19, cs * 0.04, cs * 0.065, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cs * 0.2, e * cs * 0.19 - cs * 0.025, cs * 0.022, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  /* ------------------------------ 待检验预览缩略图 ------------------------------ */

  // 合成一条摆尾游动中的蛇（头部→尾部，局部网格坐标）
  function previewSnake(now, idx) {
    var pts = [
      { x: 8.15, y: 4.4 }, { x: 7.5, y: 4.4 }, { x: 6.8, y: 4.4 }, { x: 5.9, y: 4.4 },
      { x: 5.9, y: 3.4 }, { x: 5.9, y: 2.4 },
      { x: 4.9, y: 2.3 }, { x: 3.9, y: 2.3 }, { x: 2.9, y: 2.3 }, { x: 1.9, y: 2.3 }, { x: 1.0, y: 2.3 },
    ];
    var out = [];
    for (var i = 0; i < pts.length; i++) {
      var a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      var tx = b.x - a.x, ty = b.y - a.y;
      var l = Math.sqrt(tx * tx + ty * ty) || 1;
      var nx = -ty / l, ny = tx / l;
      var wave = Math.sin(now / 340 - i * 0.72 + idx * 1.1) * 0.18 * (i === 0 ? 0.15 : 1);
      out.push({ x: pts[i].x + nx * wave, y: pts[i].y + ny * wave });
    }
    return out;
  }

  function drawTile(ctx, x, y, w, h, skin, now, opts) {
    opts = opts || {};
    var rows = 9;
    var cell = h / rows;
    var cols = Math.max(5, Math.round(w / cell));
    var snakes = [{ body: previewSnake(now, 0), dir: { x: 1, y: 0 }, alive: true, score: 2 }];
    var food = { x: cols - 2.2, y: 1.4 + 0.14 * Math.sin(now / 600) };
    ctx.save();
    if (opts.radius) roundRectPath(ctx, x, y, w, h, opts.radius); else ctx.rect(x, y, w, h);
    ctx.clip();
    drawScene(ctx, x, y, w, h, { cols: cols, rows: rows, pad: 0, skin: skin, snakes: snakes, food: food, now: now, compact: true });
    // 底部名称带
    var lh = Math.min(36, h * 0.17);
    var lg = ctx.createLinearGradient(0, y + h - lh * 1.7, 0, y + h);
    lg.addColorStop(0, 'rgba(0,0,0,0)');
    lg.addColorStop(1, 'rgba(4,8,16,0.86)');
    ctx.fillStyle = lg;
    ctx.fillRect(x, y + h - lh * 1.7, w, lh * 1.7);
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    ctx.font = 'bold ' + Math.max(12, Math.round(Math.min(15, w / 13))) + 'px system-ui, -apple-system, "Microsoft YaHei", sans-serif';
    ctx.fillText(skin.name || skin.id || '', x + w / 2, y + h - (skin.epithet ? lh * 0.66 : lh * 0.32));
    if (skin.epithet) {
      ctx.fillStyle = 'rgba(255,255,255,0.74)';
      ctx.font = Math.round(Math.max(10, Math.min(12, w / 17))) + 'px system-ui, -apple-system, "Microsoft YaHei", sans-serif';
      ctx.fillText(skin.epithet, x + w / 2, y + h - lh * 0.24);
    }
    ctx.restore();
  }

  global.SnakeArt = {
    version: '2.0',
    drawScene: drawScene,
    drawTile: drawTile,
    // 供单测 / 调试使用
    _buildPath: buildPath,
    _sampleAt: sampleAt,
  };
})(typeof window !== 'undefined' ? window : globalThis);
