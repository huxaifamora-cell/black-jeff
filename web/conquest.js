'use strict';
/* CONQUEST map: a flat topographic "route to target" map (dark green sheet, survey grid, tan contour lines, square waypoints joined by a route).
   - The sheet is endless and generated from a seed (kept in the browser as bj_cq_seed): contour hills, spot heights and the grid are drawn per tile and cached.
   - The territories (one per live balance target) are placed at RANDOM spots on the sheet, joined by a winding route in the order they are taken. They are split
     into four forex sessions, the order of the trading day: SYDNEY, TOKYO, LONDON, NEW YORK.
   - The view always spans at most SPAN x SPAN world units (no zoom), and the placement guarantees that no such window holds more than MAXVIS territories,
     so at most 4 are ever on screen. The rest are found by dragging in any direction (finger or mouse, with momentum), arrow keys, the wheel, or the jump buttons.
   - A conquered territory flies a waving flag; the contested one (next to take) pulses; the rest sit in fog.
   Public API: CQ.mount(canvas, { total, names, usd, cleared, nx, sel, onPick(k) }), CQ.goto(k), CQ.reroll(), CQ.destroy(), CQ.remember(k), CQ.SESSIONS, CQ.sessionOf(k, total). */
const CQ = (() => {
  const TAU = Math.PI * 2, imul = Math.imul;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = t => t * t * (3 - 2 * t);
  const SEED_KEY = 'bj_cq_seed';
  const SPAN = 1000;                 // the view never shows more than SPAN x SPAN world units
  const MAXVIS = 4;                  // never more than this many territories visible at once
  const MIND = 380;                  // minimum distance between two territories
  const HALO = 190;                  // how far outside the view part of a territory (its flag, its label) can still show, in world units at the smallest scale
  const TS = 512, STEP = 8;          // contour tile size and sampling step, in world units
  const GRID = 100;                  // survey grid spacing
  const MIN_SCALE = .42;             // screen px per world unit, at least (the canvas is never shorter than ~420px)
  const SESSIONS = [{ name: 'Sydney', open: '22:00' }, { name: 'Tokyo', open: '00:00' }, { name: 'London', open: '08:00' }, { name: 'New York', open: '13:00' }];   // forex session names and opening times (UTC)
  const sessionOf = (k, total) => [.2, .47, .73].map(f => Math.round(total * f)).filter(c => k >= c).length;   // 15 territories: Sydney 1-3, Tokyo 4-7, London 8-11, New York 12-15
  const MONO = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace', HEAD = 'Rajdhani, "Arial Narrow", sans-serif';
  const COL = { bg: '#1a2418', grid: 'rgba(120,150,100,.13)', gridMajor: 'rgba(120,150,100,.24)', contour: 'rgba(194,160,106,.30)', index: 'rgba(194,160,106,.5)', done: '#8FD14F', open: '#E3C16A', lock: '#5d6a4c', txt: '#EDEBD8', hint: '#A0A78A', node: '#0f160d' };

  // ---------- deterministic randomness
  function hash(x, y, s) {
    let h = imul(x | 0, 374761393) ^ imul(y | 0, 668265263) ^ imul(s | 0, 1274126177);
    h = imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function vnoise(x, y, s) {
    const xi = Math.floor(x), yi = Math.floor(y), fx = smooth(x - xi), fy = smooth(y - yi);
    const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }
  function rng(seed) {
    let a = seed | 0;
    return () => { a = (a + 0x6D2B79F5) | 0; let t = imul(a ^ (a >>> 15), 1 | a); t = (t + imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  // ground height, 0..1: a domain-warped blend of three noise scales, so the hills are blobs and ridges of every size
  function elev(seed, x, y) {
    const wx = x + 220 * (vnoise(x / 900 + 5, y / 900, seed + 3) - .5), wy = y + 220 * (vnoise(x / 900, y / 900 - 9, seed + 5) - .5);
    return (vnoise(wx / 780, wy / 780, seed) * .62 + vnoise(wx / 310 + 7.3, wy / 310 - 3.1, seed + 11) * .28 + vnoise(wx / 130 - 5.7, wy / 130 + 9.2, seed + 23) * .10 - .5) * 1.55 + .5;
  }

  // ---------- placing the territories at random
  const ccw = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const segCross = (a, b, c, d) => ccw(a, b, c) * ccw(a, b, d) < 0 && ccw(c, d, a) * ccw(c, d, b) < 0;
  function segDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1, t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2, 0, 1);
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  }
  // the most territories any (SPAN + 2 HALO) square window can hold: the extreme windows start at some territory's x and some territory's y
  function maxInWindow(pts) {
    const S = SPAN + 2 * HALO; let m = 0;
    for (const a of pts) for (const b of pts) {
      let c = 0; for (const p of pts) if (p.x >= a.x && p.x <= a.x + S && p.y >= b.y && p.y <= b.y + S) c++;
      if (c > m) m = c;
    }
    return m;
  }
  function layout(seed, total) {
    const R = rng(seed ^ 0x5bd1e995), pts = [];
    for (let k = 0; k < total; k++) {
      const prev = pts[k - 1], jump = k > 0 && sessionOf(k, total) !== sessionOf(k - 1, total);
      let put = null;
      for (let tr = 0; tr < 900 && !put; tr++) {
        if (k === 0) { put = { x: 0, y: 0 }; break; }
        const f = tr > 400 ? 1.3 : 1, g = (jump ? 640 + R() * 380 : 400 + R() * 360) * f, a = R() * TAU, c = { x: prev.x + Math.cos(a) * g, y: prev.y + Math.sin(a) * g };
        if (pts.some(p => Math.hypot(p.x - c.x, p.y - c.y) < MIND)) continue;
        const A = [prev.x, prev.y], B = [c.x, c.y];
        if (pts.some((p, i) => i < k - 1 && segDist([p.x, p.y], A, B) < 140)) continue;                              // the route must not run through another territory
        let bad = false; for (let i = 1; i < k - 1 && !bad; i++) bad = segCross(A, B, [pts[i - 1].x, pts[i - 1].y], [pts[i].x, pts[i].y]);   // nor cross an earlier part of the route
        if (bad) continue;
        if (maxInWindow(pts.concat(c)) > MAXVIS) continue;
        put = c;
      }
      if (!put) put = { x: prev.x + 1500 * (R() < .5 ? -1 : 1), y: prev.y + (R() - .5) * 600 };   // last resort: far away, so the limit still holds
      pts.push(put);
    }
    return pts;
  }
  function makeWorld(seed, total) {
    const w = { seed, total, sites: [], routes: [], tiles: new Map() }, R = rng(seed * 31 + 7);
    layout(seed, total).forEach((p, k) => w.sites.push({ k, x: p.x, y: p.y, s: sessionOf(k, total) }));
    for (let k = 1; k < total; k++) {
      const a = w.sites[k - 1], b = w.sites[k], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy), o = (R() - .5) * L * .55;
      w.routes.push({ a, b, cx: (a.x + b.x) / 2 - dy / L * o, cy: (a.y + b.y) / 2 + dx / L * o });   // a quadratic bend: the winding route
    }
    return w;
  }
  // the territories whose graphics can show in a view centred on (cx, cy): this is the "visible" set that never exceeds MAXVIS
  function visibleSites(w, cx, cy, W, H) {
    const sc = Math.max(W / SPAN, H / SPAN, MIN_SCALE), hw = W / 2 / sc + 24 / sc, hh = H / 2 / sc + 24 / sc;
    return w.sites.filter(s => Math.abs(s.x - cx) <= hw && Math.abs(s.y - cy) <= hh);
  }

  // ---------- the sheet: grid and contour tiles
  function contourTile(w, V, tx, ty) {
    const px = Math.max(8, Math.round(TS * V.scale * V.dpr)), c = document.createElement('canvas'); c.width = c.height = px;
    const g = c.getContext('2d'), k = px / TS, n = TS / STEP + 1, vals = new Float32Array(n * n), x0 = tx * TS, y0 = ty * TS;
    g.scale(k, k); g.lineCap = 'round'; g.lineJoin = 'round';
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) vals[j * n + i] = elev(w.seed, x0 + i * STEP, y0 + j * STEP);
    const levels = []; for (let L = .44; L < 1.05; L += .04) levels.push(L);
    levels.forEach((L, li) => {
      g.beginPath();
      for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
        const a = vals[j * n + i], b = vals[j * n + i + 1], cc = vals[(j + 1) * n + i + 1], d = vals[(j + 1) * n + i];
        const m = (a >= L ? 8 : 0) | (b >= L ? 4 : 0) | (cc >= L ? 2 : 0) | (d >= L ? 1 : 0);
        if (m === 0 || m === 15) continue;
        const x = i * STEP, y = j * STEP, lr = (p, q) => (L - p) / (q - p);
        const T = [x + lr(a, b) * STEP, y], Rt = [x + STEP, y + lr(b, cc) * STEP], B = [x + lr(d, cc) * STEP, y + STEP], Lf = [x, y + lr(a, d) * STEP];
        const seg = (p, q) => { g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); };
        switch (m) {
          case 1: case 14: seg(Lf, B); break; case 2: case 13: seg(B, Rt); break; case 3: case 12: seg(Lf, Rt); break;
          case 4: case 11: seg(T, Rt); break; case 5: seg(T, Lf); seg(B, Rt); break; case 6: case 9: seg(T, B); break;
          case 7: case 8: seg(T, Lf); break; case 10: seg(T, Rt); seg(Lf, B); break;
        }
      }
      const idx = li % 4 === 0; g.strokeStyle = idx ? COL.index : COL.contour; g.lineWidth = (idx ? 1.5 : .95) * V.dpr / k; g.stroke();
    });
    // survey marks: a few spot heights and crosses, placed at random on each tile
    const R = rng(hash(tx, ty, w.seed)), cnt = 2 + Math.floor(R() * 3);
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = 'rgba(194,160,106,.45)'; g.strokeStyle = 'rgba(194,160,106,.4)'; g.lineWidth = V.dpr; g.font = `500 ${Math.round(8 * V.dpr)}px ${MONO}`;
    for (let q = 0; q < cnt; q++) {
      const lx = 30 + R() * (TS - 60), ly = 30 + R() * (TS - 60), sx = lx * k, sy = ly * k, e = Math.round(elev(w.seed, x0 + lx, y0 + ly) * 900);
      g.beginPath(); g.moveTo(sx - 3 * V.dpr, sy); g.lineTo(sx + 3 * V.dpr, sy); g.moveTo(sx, sy - 3 * V.dpr); g.lineTo(sx, sy + 3 * V.dpr); g.stroke(); g.fillText(String(e), sx + 5 * V.dpr, sy - 3 * V.dpr);
    }
    return c;
  }
  function tileAt(S, tx, ty) {
    const key = tx + ',' + ty, T = S.tiles; let c = T.get(key);
    if (c) { T.delete(key); T.set(key, c); return c; }   // refresh its place: least recently used goes first
    c = contourTile(S.world, S.V, tx, ty); T.set(key, c);
    if (T.size > 40) T.delete(T.keys().next().value);
    return c;
  }

  // ---------- drawing
  function tracked(ctx, px) { if ('letterSpacing' in ctx) ctx.letterSpacing = px + 'px'; }
  function flag(ctx, x, y, t, rgb, big, still) {   // a flag pole planted at (x, y), the cloth waves in the wind
    const Hh = big ? 56 : 46, Wd = big ? 36 : 29, Hd = big ? 23 : 18, N = 12;
    ctx.strokeStyle = '#C2A06A'; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - Hh - 3); ctx.stroke();
    ctx.fillStyle = '#E3C16A'; ctx.beginPath(); ctx.arc(x, y - Hh - 4, 2.2, 0, TAU); ctx.fill();
    const top = [], bot = [];
    for (let i = 0; i <= N; i++) {
      const u = i / N, wv = still ? Math.sin(u * 2.4) * 1.6 * u : (Math.sin(t * 5.2 - u * 5.4) * (1.5 + 5.2 * u) + Math.sin(t * 9.1 - u * 9.5) * 1.1 * u) * (big ? 1.2 : 1);
      top.push([x + 1.5 + u * Wd, y - Hh + wv + u * 1.2]); bot.push([x + 1.5 + u * Wd, y - Hh + Hd + wv + u * 1.2 - u * 1.6]);
    }
    for (let i = 0; i < N; i++) {
      const f = clamp(.86 + (top[i + 1][1] - top[i][1]) * .13, .55, 1.2);   // the cloth catches light where it tilts toward the viewer
      ctx.fillStyle = `rgb(${Math.min(255, rgb[0] * f) | 0},${Math.min(255, rgb[1] * f) | 0},${Math.min(255, rgb[2] * f) | 0})`;
      ctx.beginPath(); ctx.moveTo(top[i][0], top[i][1]); ctx.lineTo(top[i + 1][0], top[i + 1][1]); ctx.lineTo(bot[i + 1][0], bot[i + 1][1]); ctx.lineTo(bot[i][0], bot[i][1]); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = .6; ctx.stroke();   // closes the hairline gaps between the strips
    }
    ctx.strokeStyle = 'rgba(8,12,6,.55)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(top[0][0], top[0][1]); top.forEach(p => ctx.lineTo(p[0], p[1])); for (let i = N; i >= 0; i--) ctx.lineTo(bot[i][0], bot[i][1]); ctx.closePath(); ctx.stroke();
  }
  const rgbOf = hex => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  const FLAG_RGB = rgbOf(COL.done), GOLD_RGB = rgbOf('#E3C16A'), DIM_RGB = [130, 112, 80];

  function render(S, ts) {
    const { ctx, W, H, V, world: w, opts: o } = S, t = S.anim ? ts / 1000 : 0, sc = V.scale, cam = S.cam;
    const X = x => (x - cam.x) * sc + W / 2, Y = y => (y - cam.y) * sc + H / 2;
    ctx.setTransform(V.dpr, 0, 0, V.dpr, 0, 0);
    ctx.fillStyle = COL.bg; ctx.fillRect(0, 0, W, H);
    // contour tiles
    const left = cam.x - W / 2 / sc, right = cam.x + W / 2 / sc, top = cam.y - H / 2 / sc, bottom = cam.y + H / 2 / sc;
    for (let ty = Math.floor(top / TS); ty <= Math.floor(bottom / TS); ty++) for (let tx = Math.floor(left / TS); tx <= Math.floor(right / TS); tx++) {
      ctx.drawImage(tileAt(S, tx, ty), X(tx * TS), Y(ty * TS), TS * sc + .4, TS * sc + .4);   // exact positions, so the lines run on across the tile edges
    }
    // survey grid; every fifth line is heavier
    for (let gx = Math.ceil(left / GRID); gx * GRID <= right; gx++) { const px = Math.round(X(gx * GRID)) + .5; ctx.strokeStyle = gx % 5 ? COL.grid : COL.gridMajor; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke(); }
    for (let gy = Math.ceil(top / GRID); gy * GRID <= bottom; gy++) { const py = Math.round(Y(gy * GRID)) + .5; ctx.strokeStyle = gy % 5 ? COL.grid : COL.gridMajor; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(W, py); ctx.stroke(); }
    // the route: solid green between two conquered territories, dashed tan to the one being contested, dashed dim beyond
    w.routes.forEach((r, i) => {
      const done = i + 1 < o.cleared, lead = i + 1 === o.cleared;
      ctx.beginPath(); ctx.moveTo(X(r.a.x), Y(r.a.y)); ctx.quadraticCurveTo(X(r.cx), Y(r.cy), X(r.b.x), Y(r.b.y));
      if (done) { ctx.setLineDash([]); ctx.strokeStyle = COL.done; ctx.lineWidth = 2.6; }
      else { ctx.setLineDash([7, 6]); ctx.lineDashOffset = lead ? -t * 14 : 0; ctx.strokeStyle = lead ? '#C2A06A' : 'rgba(194,160,106,.4)'; ctx.lineWidth = lead ? 2.2 : 1.8; }
      ctx.stroke();
    });
    ctx.setLineDash([]); ctx.lineDashOffset = 0;
    // territories (only the ones on screen are drawn; the placement keeps them to MAXVIS or fewer)
    S.hits = []; const shown = [];
    const order = w.sites.map(s => s).sort((a, b) => a.y - b.y);   // lower ones in front
    for (const s of order) {
      const sx = X(s.x), sy = Y(s.y), k = s.k;
      if (sx < -40 || sx > W + 40 || sy < -70 || sy > H + 40) continue;
      shown.push(s); S.hits.push({ k, x: sx, y: sy });
      const st = k < o.cleared ? 'done' : k === o.cleared ? 'open' : 'lock', last = k === w.total - 1, half = last ? 17 : 15;
      if (st === 'lock') { const gr = ctx.createRadialGradient(sx, sy, 6, sx, sy, 62); gr.addColorStop(0, 'rgba(14,20,11,.78)'); gr.addColorStop(1, 'rgba(14,20,11,0)'); ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(sx, sy, 62, 0, TAU); ctx.fill(); }   // fog over the ground
      if (st === 'open') {
        const p = (t * .9) % 1; ctx.strokeStyle = `rgba(227,193,106,${(1 - p) * .7})`; ctx.lineWidth = 2; ctx.strokeRect(sx - half - 2 - p * 16, sy - half - 2 - p * 16, (half + 2 + p * 16) * 2, (half + 2 + p * 16) * 2);
      }
      if (k === o.sel) { ctx.strokeStyle = 'rgba(244,242,226,.85)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]); ctx.strokeRect(sx - half - 6, sy - half - 6, (half + 6) * 2, (half + 6) * 2); ctx.setLineDash([]); }
      const c = COL[st];
      ctx.fillStyle = COL.node; ctx.fillRect(sx - half, sy - half, half * 2, half * 2);
      ctx.strokeStyle = c; ctx.lineWidth = 2.2; ctx.strokeRect(sx - half, sy - half, half * 2, half * 2);
      ctx.fillStyle = st === 'lock' ? '#7b8768' : c; ctx.font = `700 ${last ? 14 : 13}px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; tracked(ctx, 0); ctx.fillText(String(k + 1), sx, sy + 1);
      if (st === 'done') flag(ctx, sx - half + 5, sy - half, t + k * 1.7, last ? GOLD_RGB : FLAG_RGB, last, !S.anim);
      else if (last) flag(ctx, sx - half + 5, sy - half, 0, DIM_RGB, true, true);   // the target flag stands still until the target is taken
      // label, on the side with room
      const right = sx <= W * .55, lx = right ? sx + half + 9 : sx - half - 9, sess = SESSIONS[s.s];
      ctx.textAlign = right ? 'left' : 'right'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(14,20,11,.9)'; ctx.lineWidth = 3.5;
      ctx.fillStyle = st === 'lock' ? '#8a947a' : COL.txt; ctx.font = `700 12px ${HEAD}`; tracked(ctx, 1.4); const nm = String(o.names[k] || 'Territory').toUpperCase(); ctx.strokeText(nm, lx, sy - 1); ctx.fillText(nm, lx, sy - 1);
      ctx.fillStyle = st === 'done' ? COL.done : st === 'open' ? COL.open : '#6f7a5e'; ctx.font = `500 9px ${MONO}`; tracked(ctx, 0);
      const l2 = `${st === 'lock' ? 'FOGGED' : st === 'open' ? 'CONTESTED' : 'CONQUERED'} \u00b7 ${sess.name.toUpperCase()}`; ctx.strokeText(l2, lx, sy + 12); ctx.fillText(l2, lx, sy + 12);
      const l3 = o.usd ? '$' + o.usd[k].toLocaleString('en-US') : ''; ctx.fillStyle = '#8a947a'; ctx.strokeText(l3, lx, sy + 24); ctx.fillText(l3, lx, sy + 24);
    }
    S.shown = shown.length; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    // pointer at the screen edge toward the objective, when it is off screen
    S.ptrHit = null; const obj = w.sites[Math.min(o.cleared, w.total - 1)];
    if (obj) {
      const ox = X(obj.x), oy = Y(obj.y);
      if (ox < -30 || ox > W + 30 || oy < -50 || oy > H + 30) {
        const dx = ox - W / 2, dy = oy - H / 2, m = 30, kx = dx ? (W / 2 - m) / Math.abs(dx) : 1e9, ky = dy ? (H / 2 - m - 18) / Math.abs(dy) : 1e9, kk = Math.min(kx, ky), ex = W / 2 + dx * kk, ey = H / 2 + dy * kk, ang = Math.atan2(dy, dx);
        ctx.save(); ctx.translate(ex, ey); ctx.rotate(ang); ctx.fillStyle = 'rgba(12,17,9,.9)'; ctx.strokeStyle = COL.open; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(14, 0); ctx.lineTo(-9, -11); ctx.lineTo(-5, 0); ctx.lineTo(-9, 11); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
        ctx.fillStyle = COL.open; ctx.font = `700 10px ${MONO}`; ctx.textAlign = 'center'; ctx.fillText(String(obj.k + 1), ex - Math.cos(ang) * 20, ey - Math.sin(ang) * 20 + 4); ctx.textAlign = 'left';
        S.ptrHit = { x: ex, y: ey, k: obj.k };
      }
    }
    // HUD: the session being looked at, and the next waypoint
    let near = null, nd = 1e18; w.sites.forEach(s => { const d = Math.hypot(s.x - cam.x, s.y - cam.y); if (d < nd) { nd = d; near = s; } });
    const hb = ctx.createLinearGradient(0, 0, 0, 46); hb.addColorStop(0, 'rgba(10,15,8,.92)'); hb.addColorStop(1, 'rgba(10,15,8,0)'); ctx.fillStyle = hb; ctx.fillRect(0, 0, W, 46);
    const fb = ctx.createLinearGradient(0, H - 40, 0, H); fb.addColorStop(0, 'rgba(10,15,8,0)'); fb.addColorStop(1, 'rgba(10,15,8,.92)'); ctx.fillStyle = fb; ctx.fillRect(0, H - 40, W, 40);
    if (near) {
      const sess = SESSIONS[near.s], mine = w.sites.filter(s => s.s === near.s), got = mine.filter(s => s.k < o.cleared).length;
      ctx.fillStyle = COL.txt; ctx.font = `700 13px ${HEAD}`; tracked(ctx, 2); ctx.fillText(`${sess.name.toUpperCase()} SESSION \u00b7 ${got} OF ${mine.length} CLEARED`, 12, 21);
      tracked(ctx, 0); ctx.fillStyle = COL.hint; ctx.font = `500 8.5px ${MONO}`; ctx.fillText(`OPENS ${sess.open} UTC \u00b7 TERRITORIES ${mine[0].k + 1}-${mine[mine.length - 1].k + 1}`, 12, 35);
    }
    ctx.textAlign = 'right'; ctx.fillStyle = COL.open; ctx.font = `700 12px ${MONO}`; ctx.fillText(`${o.cleared}/${w.total}`, W - 12, 21);
    ctx.fillStyle = COL.hint; ctx.font = `500 8.5px ${MONO}`; ctx.fillText('TAKEN', W - 12, 35);
    ctx.textAlign = 'left'; ctx.fillStyle = COL.hint; ctx.font = `500 9px ${MONO}`; tracked(ctx, 0);
    const nxt = w.sites[o.cleared];
    ctx.fillText(nxt ? `NEXT WAYPOINT: ${nxt.k + 1} \u00b7 ${String(o.names[nxt.k] || '').toUpperCase()}` : 'ALL TERRITORIES CONQUERED', 12, H - 11);
    if (S.hint) { ctx.textAlign = 'right'; ctx.fillStyle = `rgba(237,235,216,${.6 + .25 * Math.sin(t * 3)})`; ctx.fillText('DRAG ANY DIRECTION TO SCOUT', W - 12, H - 11); ctx.textAlign = 'left'; }
    ctx.strokeStyle = 'rgba(194,160,106,.6)'; ctx.lineWidth = 1; ctx.strokeRect(.5, .5, W - 1, H - 1);
  }

  // ---------- the live map: input, camera motion, the draw loop
  let world = null, cam = null, pendingFly = null, live = null;
  function loadSeed() {
    let s = null; try { s = parseInt(localStorage.getItem(SEED_KEY), 10); } catch (e) { /* storage blocked */ }
    if (!Number.isFinite(s) || !s) { s = (Math.random() * 2147483000 | 0) + 1; try { localStorage.setItem(SEED_KEY, String(s)); } catch (e) { /* storage blocked */ } }
    return s;
  }
  function getWorld(total) { if (!world || world.total !== total) world = makeWorld(loadSeed(), total); return world; }
  function destroy() {
    if (!live) return; const S = live; live = null; S.dead = true;
    cancelAnimationFrame(S.raf); if (S.ro) S.ro.disconnect(); if (S.io) S.io.disconnect();
    try { window.Telegram && Telegram.WebApp && Telegram.WebApp.enableVerticalSwipes && Telegram.WebApp.enableVerticalSwipes(); } catch (e) { /* not in Telegram */ }
  }
  function flyTo(S, k) {
    const s = S.world.sites[k]; if (!s) return;
    S.inertia = false; S.fly = { x0: S.cam.x, y0: S.cam.y, x1: s.x, y1: s.y, t0: performance.now(), dur: clamp(450 + Math.hypot(s.x - S.cam.x, s.y - S.cam.y) * .55, 500, 1700) };
  }
  function mount(canvas, opts) {
    destroy();
    const ctx = canvas.getContext('2d'), w = getWorld(opts.total);
    if (!cam) { const s = w.sites[opts.sel] || w.sites[0]; cam = { x: s.x, y: s.y }; }
    const reduce = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    const S = { canvas, ctx, world: w, opts, cam, W: 0, H: 0, V: { scale: 1, dpr: 1 }, tiles: new Map(), dirty: true, lastDraw: 0, fly: null, inertia: false, vx: 0, vy: 0, drag: null, hint: true, hits: [], ptrHit: null, shown: 0, anim: !reduce, onscreen: true, dead: false };
    live = S;
    const fit = () => {
      const r = canvas.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1); S.W = Math.max(120, r.width); S.H = Math.max(120, r.height);
      canvas.width = Math.round(S.W * dpr); canvas.height = Math.round(S.H * dpr);
      S.V = { dpr, scale: Math.max(S.W / SPAN, S.H / SPAN, MIN_SCALE) }; S.tiles.clear(); S.dirty = true;   // the view never spans more than SPAN world units either way
    };
    fit(); if (window.ResizeObserver) { S.ro = new ResizeObserver(fit); S.ro.observe(canvas); }
    if (window.IntersectionObserver) { S.io = new IntersectionObserver(es => { S.onscreen = es[es.length - 1].isIntersecting; S.dirty = true; }); S.io.observe(canvas); }
    try { window.Telegram && Telegram.WebApp && Telegram.WebApp.disableVerticalSwipes && Telegram.WebApp.disableVerticalSwipes(); } catch (e) { /* not in Telegram */ }
    if (pendingFly != null) { flyTo(S, pendingFly); pendingFly = null; }
    const pos = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.addEventListener('pointerdown', e => {
      if (e.button > 0 || S.drag) return; try { canvas.setPointerCapture(e.pointerId); } catch (er) { /* synthetic pointer */ }
      const [x, y] = pos(e); S.fly = null; S.inertia = false; S.vx = S.vy = 0;
      S.drag = { id: e.pointerId, px: x, py: y, x0: x, y0: y, t0: performance.now(), moved: false, lt: performance.now() };
      canvas.focus({ preventScroll: true });
    });
    canvas.addEventListener('pointermove', e => {
      const d = S.drag; if (!d || d.id !== e.pointerId) return; const [x, y] = pos(e);
      if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 6) return;
      d.moved = true; S.hint = false;
      const sc = S.V.scale, ddx = -(x - d.px) / sc, ddy = -(y - d.py) / sc, now = performance.now(), dt = Math.max(1, now - d.lt) / 1000;
      S.vx = .6 * S.vx + .4 * ddx / dt; S.vy = .6 * S.vy + .4 * ddy / dt; d.lt = now; d.px = x; d.py = y;
      S.cam.x += ddx; S.cam.y += ddy; S.dirty = true;
    });
    const up = e => {
      const d = S.drag; if (!d || d.id !== e.pointerId) return; S.drag = null; if (e.type === 'pointercancel') return;
      if (!d.moved && performance.now() - d.t0 < 600) { const [x, y] = pos(e); tap(S, x, y); return; }
      if (performance.now() - d.lt > 90) { S.vx = S.vy = 0; return; }
      const sp = Math.hypot(S.vx, S.vy); if (sp > 30) { const m = Math.min(1, 2600 / sp); S.vx *= m; S.vy *= m; S.inertia = true; }
    };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', e => {   // the wheel pans too (shift + wheel goes sideways)
      e.preventDefault(); const sc = S.V.scale, dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX, dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      S.fly = null; S.cam.x += dx / sc; S.cam.y += dy / sc; S.hint = false; S.dirty = true;
    }, { passive: false });
    canvas.addEventListener('keydown', e => {
      const st = 130, mv = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key];
      if (mv) { e.preventDefault(); S.fly = null; S.cam.x += mv[0]; S.cam.y += mv[1]; S.hint = false; S.dirty = true; }
    });
    const loop = ts => {
      if (S.dead) return;
      if (!canvas.isConnected) { destroy(); return; }
      S.raf = requestAnimationFrame(loop);
      if (document.hidden || !S.onscreen) return;
      const dt = Math.min(.05, (ts - (S.ts || ts)) / 1000); S.ts = ts; let moving = false;
      if (S.fly) {
        const f = S.fly, u = clamp((performance.now() - f.t0) / f.dur, 0, 1), e = u < .5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
        S.cam.x = f.x0 + (f.x1 - f.x0) * e; S.cam.y = f.y0 + (f.y1 - f.y0) * e; moving = true; if (u >= 1) S.fly = null;
      } else if (S.inertia) {
        S.cam.x += S.vx * dt; S.cam.y += S.vy * dt; const dec = Math.exp(-3.6 * dt); S.vx *= dec; S.vy *= dec; moving = true;
        if (Math.hypot(S.vx, S.vy) < 12) S.inertia = false;
      }
      if (moving || S.dirty || (S.anim && ts - S.lastDraw > 30)) { render(S, ts); S.lastDraw = ts; S.dirty = false; }
    };
    S.raf = requestAnimationFrame(loop);
    return { destroy, focus: k => flyTo(S, k) };
  }
  function tap(S, x, y) {   // the nearest territory under the finger, or the edge pointer (it flies to the objective)
    if (S.ptrHit && Math.hypot(x - S.ptrHit.x, y - S.ptrHit.y) < 28) { flyTo(S, S.ptrHit.k); return; }
    let best = null, bd = 1e9;
    for (const h of S.hits) { const d = Math.max(Math.abs(x - h.x), Math.abs(y - h.y)); if (d <= 30 && d < bd) { bd = d; best = h; } }
    if (best && S.opts.onPick) S.opts.onPick(best.k);
  }
  function goto(k) { if (live) flyTo(live, k); else pendingFly = k; }
  function reroll() { let s; do { s = (Math.random() * 2147483000 | 0) + 1; } while (!s); try { localStorage.setItem(SEED_KEY, String(s)); } catch (e) { /* storage blocked */ } world = null; cam = null; pendingFly = null; destroy(); }
  function remember(k) { pendingFly = k; }   // the next mount flies to this territory first
  return { mount, goto, reroll, destroy, remember, SESSIONS, sessionOf, test: { cam: () => cam, shown: () => (live ? live.shown : 0), makeWorld, layout, maxInWindow, visibleSites, elev, rng, SPAN, MAXVIS, MIND, HALO } };
})();
