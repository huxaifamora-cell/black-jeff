'use strict';
/* CONQUEST world: an endless, randomly generated terrain seen from a low aerial angle (a tilted perspective camera, north up).
   - The ground is generated on the fly from a seed: water, rivers, sand, grass, forest, dirt and rock, plus mountains, trees, random road
     networks (with bridges over water), villages, farms, camps and ruins. Nothing is stored; the same seed always gives the same world.
   - The mission territories (one per live balance target) are placed at random in that world, each one a walled or open compound with a flag,
     joined by a winding road in the order they are taken. The seed is kept in the browser (bj_cq_seed), so a person's map stays theirs.
   - The camera drags in every direction (finger or mouse, with momentum), pinch or wheel zooms, arrow keys pan.
   Public API: CQ.mount(canvas, { total, names, usd, cleared, nx, sel, onPick(k) }), CQ.goto(k), CQ.reroll(), CQ.destroy(). */
const CQ = (() => {
  const TAU = Math.PI * 2, imul = Math.imul;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = t => t * t * (3 - 2 * t);
  const CH = 520;                              // chunk size in world units (roads, settlements, trees and mountains are generated per chunk)
  const TH = 29 * Math.PI / 180;               // camera pitch below the horizon: low, so the horizon and the haze show
  const sinT = Math.sin(TH), cosT = Math.cos(TH), tanT = Math.tan(TH);
  const D = 620;                               // camera distance to the point it looks at
  const FMAX = 2100;                           // ground further than this is lost in the haze
  const HAZE = [58, 74, 48];
  const ZOOM0 = 1.2;                           // the default zoom: a close aerial view
  const SEED_KEY = 'bj_cq_seed';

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
  const fbm = (x, y, s) => vnoise(x, y, s) * .6 + vnoise(x * 2.1 + 7.3, y * 2.1 - 3.1, s + 11) * .28 + vnoise(x * 4.3 - 5.7, y * 4.3 + 9.2, s + 23) * .12;
  function rng(seed) {
    let a = seed | 0;
    return () => { a = (a + 0x6D2B79F5) | 0; let t = imul(a ^ (a >>> 15), 1 | a); t = (t + imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  // ---------- terrain
  const T = { WATER: 0, SAND: 1, GRASS: 2, FOREST: 3, DIRT: 4, ROCK: 5 };
  const WATER_MAX = .35, SAND_MAX = .38, ROCK_MIN = .70, RIVER_W = .012;
  const PAL = [[36, 84, 112], [158, 141, 98], [76, 106, 52], [46, 76, 36], [120, 104, 68], [112, 114, 104]];
  function terr(w, x, y) {
    const n = fbm(x / 950, y / 950, w.seed);
    if (n < WATER_MAX) return T.WATER;
    if (n < ROCK_MIN && Math.abs(fbm(x / 760 + 31, y / 760 - 17, w.seed + 31) - .5) < RIVER_W) return T.WATER;
    if (n < SAND_MAX) return T.SAND;
    if (n > ROCK_MIN) return T.ROCK;
    const m = fbm(x / 380, y / 380, w.seed + 7);
    return m > .56 ? T.FOREST : m < .36 ? T.DIRT : T.GRASS;
  }
  const isLand = k => k === T.GRASS || k === T.FOREST || k === T.DIRT;

  // ---------- 3D pieces: a face is { p: [[x, y, z]...], n: unit normal, c: [r, g, b] }; buildings are lists of faces
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  function mkFace(pts, col, cen) {
    const u = sub(pts[1], pts[0]), v = sub(pts[2], pts[0]);
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1; n = [n[0] / l, n[1] / l, n[2] / l];
    const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length, my = pts.reduce((s, p) => s + p[1], 0) / pts.length, mz = pts.reduce((s, p) => s + p[2], 0) / pts.length;
    if (n[0] * (mx - cen[0]) + n[1] * (my - cen[1]) + n[2] * (mz - cen[2]) < 0) n = [-n[0], -n[1], -n[2]];
    return { p: pts, n, c: col };
  }
  const rotXY = (cx, cy, rot, lx, ly, z) => { const c = Math.cos(rot), s = Math.sin(rot); return [cx + lx * c - ly * s, cy + lx * s + ly * c, z]; };
  function boxFaces(cx, cy, w, d, h, rot, wall, roof, z0 = 0) {
    const hw = w / 2, hd = d / 2, cen = [cx, cy, z0 + h / 2], L = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
    const b = L.map(q => rotXY(cx, cy, rot, q[0], q[1], z0)), t = L.map(q => rotXY(cx, cy, rot, q[0], q[1], z0 + h));
    const f = [0, 1, 2, 3].map(i => mkFace([b[i], b[(i + 1) % 4], t[(i + 1) % 4], t[i]], wall, cen));
    f.push(mkFace(t, roof, cen)); return f;
  }
  function gableFaces(cx, cy, w, d, h, rh, rot, wall, roof, z0 = 0) {
    const hw = w / 2, hd = d / 2, cen = [cx, cy, z0 + h / 2], P = (lx, ly, z) => rotXY(cx, cy, rot, lx, ly, z0 + z);
    const f = [
      mkFace([P(-hw, -hd, 0), P(hw, -hd, 0), P(hw, -hd, h), P(-hw, -hd, h)], wall, cen), mkFace([P(hw, hd, 0), P(-hw, hd, 0), P(-hw, hd, h), P(hw, hd, h)], wall, cen),
      mkFace([P(hw, -hd, 0), P(hw, hd, 0), P(hw, hd, h), P(hw, 0, h + rh), P(hw, -hd, h)], wall, cen), mkFace([P(-hw, hd, 0), P(-hw, -hd, 0), P(-hw, -hd, h), P(-hw, 0, h + rh), P(-hw, hd, h)], wall, cen),
      mkFace([P(-hw, -hd, h), P(hw, -hd, h), P(hw, 0, h + rh), P(-hw, 0, h + rh)], roof, cen), mkFace([P(hw, hd, h), P(-hw, hd, h), P(-hw, 0, h + rh), P(hw, 0, h + rh)], roof, cen)];
    return f;
  }
  function peakFaces(cx, cy, r, ht, R) {
    const n = 7, ring = [], mid = [], a0 = R() * TAU, cen = [cx, cy, ht / 3], snow = ht > 70;
    for (let i = 0; i < n; i++) { const a = a0 + i / n * TAU, rr = r * (.8 + R() * .4); ring.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 0]); }
    ring.forEach(p => mid.push([cx + (p[0] - cx) * .42, cy + (p[1] - cy) * .42, ht * .66]));
    const rock = [96 + R() * 16, 98 + R() * 14, 90 + R() * 12], f = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      f.push(mkFace([ring[i], ring[j], mid[j], mid[i]], rock, cen), mkFace([mid[i], mid[j], [cx, cy, ht]], snow ? [226, 230, 230] : rock, cen));
    }
    return f;
  }
  const WALLS = [[196, 186, 160], [172, 160, 130], [150, 150, 140], [205, 198, 180], [128, 132, 116]];
  const ROOFS = [[150, 72, 52], [112, 62, 46], [72, 82, 92], [98, 104, 72], [82, 62, 52]];
  const pick = (R, a) => a[Math.floor(R() * a.length)];

  // ---------- the world
  function makeWorld(seed, total) {
    const w = { seed, total, sites: [], routes: [], extraRoads: [], chunks: new Map(), tiles: new Map() };
    const ringOK = (x, y, r, sand) => {
      const ok = k => isLand(k) || (sand && k === T.SAND);
      if (!ok(terr(w, x, y))) return false;
      for (let i = 0; i < 8; i++) if (!ok(terr(w, x + Math.cos(i * TAU / 8) * r, y + Math.sin(i * TAU / 8) * r))) return false;
      return true;
    };
    const shoreDir = (x, y) => { for (let i = 0; i < 16; i++) { const a = i / 16 * TAU; for (const d of [150, 210]) if (terr(w, x + Math.cos(a) * d, y + Math.sin(a) * d) === T.WATER) return a; } return null; };
    const R0 = rng(seed ^ 0x5bd1e995);
    for (let k = 0; k < total; k++) {
      const r = siteRadius(k, total), prev = w.sites[k - 1], needShore = k === 0 || k === 7;
      let best = null, soft = null;
      for (let tr = 0; tr < 160 && !best; tr++) {
        let x, y;
        if (!prev) { const a = R0() * TAU, d = Math.sqrt(R0()) * 700; x = Math.cos(a) * d; y = Math.sin(a) * d; }
        else { const a = R0() * TAU, d = 440 + R0() * 380; x = prev.x + Math.cos(a) * d; y = prev.y + Math.sin(a) * d; }
        if (w.sites.some(s => Math.hypot(s.x - x, s.y - y) < s.r + r + 230)) continue;
        if (!ringOK(x, y, r, k === 0)) continue;
        soft = soft || { x, y };
        if (needShore && shoreDir(x, y) === null) continue;
        best = { x, y };
      }
      if (!best) best = soft || (() => { const a = R0() * TAU, d = 500; return { x: (prev ? prev.x : 0) + Math.cos(a) * d, y: (prev ? prev.y : 0) + Math.sin(a) * d }; })();
      w.sites.push(buildSite(w, k, total, best.x, best.y, r, shoreDir(best.x, best.y)));
    }
    for (let k = 1; k < total; k++) w.routes.push(buildRoute(w, w.sites[k - 1], w.sites[k], rng(seed * 31 + k * 7919)));
    w.sites.forEach(s => { if (s.cross) w.extraRoads.push(...s.cross.map(pts => roadObj(w, pts, 12, 1))); });
    return w;
  }
  const siteRadius = (k, total) => (k === total - 1 ? 104 : 68 + k / (total - 1) * 24);
  function roadObj(w, ctl, width, kind) {   // ctl: control points of a cubic bezier (4 points) or a ready polyline
    let pts;
    if (ctl.length === 4) {
      const [p0, p1, p2, p3] = ctl, len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + Math.hypot(p3[0] - p2[0], p3[1] - p2[1]), n = Math.max(6, Math.ceil(len / 15));
      pts = [];
      for (let i = 0; i <= n; i++) { const t = i / n, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t; pts.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]); }
    } else pts = ctl.map(p => p.slice());
    pts.forEach(p => { p[2] = !w.sites.some(s => Math.hypot(s.x - p[0], s.y - p[1]) < s.r * 1.05) && terr(w, (Math.floor(p[0] / 30) + .5) * 30, (Math.floor(p[1] / 30) + .5) * 30) === T.WATER ? 1 : 0; });   // a bridge only over a water tile that is really drawn (the near ground is drawn in 30 unit tiles)
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return { pts, w: width, kind, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  }
  function buildRoute(w, a, b, R) {
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
    const P0 = [a.x + ux * a.r * .9, a.y + uy * a.r * .9], P3 = [b.x - ux * b.r * .9, b.y - uy * b.r * .9];
    const o1 = (R() - .5) * L * .7, o2 = (R() - .5) * L * .7;
    const P1 = [a.x + dx * .3 + nx * o1, a.y + dy * .3 + ny * o1], P2 = [a.x + dx * .7 + nx * o2, a.y + dy * .7 + ny * o2];
    const road = roadObj(w, [P0, P1, P2, P3], 13, 2), ph = R() * TAU;
    road.pts.forEach((p, i, arr) => { const t = i / (arr.length - 1), wob = Math.sin(t * TAU * 3 + ph) * 7 * Math.sin(t * Math.PI); p[0] += nx * wob; p[1] += ny * wob; });
    return road;
  }
  // a territory: ground outline, walls, buildings, tents, towers; some have a theme (the names are in the same order as the balance targets)
  function buildSite(w, k, total, x, y, r, shore) {
    const R = rng(w.seed * 131 + k * 4099 + 17), tier = k / (total - 1), hq = k === total - 1;
    const props = [], decals = [], sd = R() * 10, blob = [];
    for (let i = 0; i < 18; i++) { const a = i / 18 * TAU, ww = 1 + .16 * Math.sin(3 * a + sd) + .08 * Math.sin(5 * a + sd * 2.3); blob.push([x + Math.cos(a) * r * ww * 1.12, y + Math.sin(a) * r * ww * .95]); }
    const add = faces => props.push({ x: faces[0].p[0][0], y: faces[0].p[0][1], rad: 70, faces });
    const placed = [], free = (px, py, m) => placed.every(q => Math.hypot(q[0] - px, q[1] - py) > m);
    const walled = [1, 5, 6, 10, 11, 12, 13, 14].includes(k), airfield = k === 8, harbor = k === 7 && shore !== null, camp = k === 0 || k === 1 || k === 5;
    const inner = r * (walled ? .62 : .72);
    if (airfield) {   // a runway through the compound and two big hangars
      const ra = R() * Math.PI, L = 150, W2 = 15, P = (lx, ly) => rotXY(x, y, ra, lx, ly, 0).slice(0, 2);
      decals.push({ pts: [P(-L, -W2), P(L, -W2), P(L, W2), P(-L, W2)], col: [64, 66, 62] });
      for (let s = -L + 20; s < L - 20; s += 34) decals.push({ pts: [P(s, -1.2), P(s + 16, -1.2), P(s + 16, 1.2), P(s, 1.2)], col: [214, 210, 190] });
      for (const sg of [-1, 1]) { const q = rotXY(x, y, ra, sg * 40, 46, 0); add(boxFaces(q[0], q[1], 46, 28, 20, ra, [150, 156, 146], [92, 100, 96])); placed.push([q[0], q[1]]); }
      placed.push([x, y]);
    }
    if (walled) {   // a wall ring with a gate and corner towers
      const N = 20, gate = Math.floor(R() * N), wr = r * .82, seg = 2 * wr * Math.sin(Math.PI / N) + 2, wh = 9 + tier * 9;
      for (let i = 0; i < N; i++) {
        const a = i / N * TAU, px = x + Math.cos(a) * wr, py = y + Math.sin(a) * wr;
        if (i !== gate && i !== (gate + 1) % N) add(boxFaces(px, py, seg, 5, wh, a + Math.PI / 2, [150, 146, 130], [118, 114, 100]));
        if (i % 5 === 0) add(boxFaces(px, py, 12, 12, wh + 15, a, [140, 138, 124], [86, 88, 76]));
      }
    }
    const nb = airfield ? 2 : 5 + Math.floor(tier * 8) + (hq ? 4 : 0);
    if (hq) { add(boxFaces(x, y, 38, 38, 86, R() * .3, [190, 192, 186], [72, 78, 84])); placed.push([x, y]); }
    for (let i = 0, g = 0; i < nb && g < 200; g++) {
      const a = R() * TAU, d = Math.sqrt(R()) * inner, px = x + Math.cos(a) * d, py = y + Math.sin(a) * d;
      if (!free(px, py, hq ? 38 : 31)) continue;
      const rot = (R() < .5 ? 0 : Math.PI / 2) + (R() - .5) * .16, w0 = 16 + R() * 14, d0 = 14 + R() * 9, h0 = 10 + R() * 10 + tier * R() * 36;
      add(R() < .6 ? gableFaces(px, py, w0, d0, h0, 6 + R() * 6, rot, pick(R, WALLS), pick(R, ROOFS)) : boxFaces(px, py, w0, d0, h0, rot, pick(R, WALLS), [88, 92, 90]));
      placed.push([px, py]); i++;
    }
    if (camp) for (let i = 0, g = 0; i < 6 && g < 100; g++) {
      const a = R() * TAU, d = Math.sqrt(R()) * inner, px = x + Math.cos(a) * d, py = y + Math.sin(a) * d;
      if (!free(px, py, 24)) continue;
      add(gableFaces(px, py, 15, 11, 5, 6, R() * Math.PI, [118, 126, 82], [128, 136, 88])); placed.push([px, py]); i++;
    }
    if (harbor) {   // a pier running out into the water and moored boats
      const pa = shore, sx0 = x + Math.cos(pa) * r * .7, sy0 = y + Math.sin(pa) * r * .7, Lp = 150;
      add(boxFaces(sx0 + Math.cos(pa) * Lp / 2, sy0 + Math.sin(pa) * Lp / 2, Lp, 11, 3, pa, [128, 98, 62], [140, 108, 70], 1));
      for (let i = 0; i < 3; i++) { const q = rotXY(sx0, sy0, pa, 40 + i * 38, i % 2 ? 22 : -22, 0); add(boxFaces(q[0], q[1], 26, 8, 6, pa, [170, 170, 160], [140, 60, 50])); }
      const q = rotXY(sx0, sy0, pa, 12, 12, 0); add(boxFaces(q[0], q[1], 8, 8, 40, pa, [200, 170, 70], [150, 120, 40]));
    }
    if (k === 2 || k === 10) for (let i = 0; i < 6; i++) { const a = R() * TAU, d = r * (1.5 + R() * 1.4), rr = 42 + R() * 40; add(peakFaces(x + Math.cos(a) * d, y + Math.sin(a) * d, rr, rr * (1 + R() * .9), R)); }
    const site = { k, x, y, r, tier, hq, blob, props, decals, hMark: 70 + tier * 36 + (hq ? 24 : 0), fogSeed: R() * 10, cross: null };
    if (k === 3) { const a = R() * Math.PI; site.cross = [0, 1].map(i => { const aa = a + i * Math.PI / 2, c = Math.cos(aa), s = Math.sin(aa); return [[x - c * 300, y - s * 300], [x - c * 100 - s * 30, y - s * 100 + c * 30], [x + c * 100 + s * 30, y + s * 100 - c * 30], [x + c * 300, y + s * 300]]; }); }
    return site;
  }

  // chunk: random road network + settlements + trees + mountains, all from the chunk's coordinates (neighbours agree on where roads cross the border)
  const edgeH = (w, i, j) => (hash(i, j, w.seed + 3) > .62 ? null : { x: i * CH + (.18 + .64 * hash(i, j, w.seed + 5)) * CH, y: j * CH, wide: hash(i, j, w.seed + 9) < .3 });
  const edgeV = (w, i, j) => (hash(i, j, w.seed + 13) > .62 ? null : { x: i * CH, y: j * CH + (.18 + .64 * hash(i, j, w.seed + 15)) * CH, wide: hash(i, j, w.seed + 19) < .3 });
  function genChunk(w, cx, cy) {
    const x0 = cx * CH, y0 = cy * CH, R = rng(imul(cx, 73856093) ^ imul(cy, 19349663) ^ w.seed), ch = { roads: [], props: [], decals: [], sets: [] };
    const E = [[edgeH(w, cx, cy), 0, 1], [edgeH(w, cx, cy + 1), 0, -1], [edgeV(w, cx, cy), 1, 0], [edgeV(w, cx + 1, cy), -1, 0]].filter(e => e[0]);   // [point, inward x, inward y]
    const cen = [x0 + CH * (.32 + R() * .36), y0 + CH * (.32 + R() * .36)], deadEnd = E.length === 1;
    const wOf = e => (e[0].wide ? 15 : 9), kOf = e => (e[0].wide ? 1 : 0);
    if (E.length === 2) {
      const [a, b] = E, ka = CH * (.4 + R() * .3), kb = CH * (.4 + R() * .3);
      ch.roads.push(roadObj(w, [[a[0].x, a[0].y], [a[0].x + a[1] * ka, a[0].y + a[2] * ka], [b[0].x + b[1] * kb, b[0].y + b[2] * kb], [b[0].x, b[0].y]], Math.max(wOf(a), wOf(b)), Math.max(kOf(a), kOf(b))));
    } else if (E.length >= 1) {
      for (const e of E) {
        const p = e[0], dx = cen[0] - p.x, dy = cen[1] - p.y, l = Math.hypot(dx, dy) || 1;
        ch.roads.push(roadObj(w, [[p.x, p.y], [p.x + e[1] * l * .45, p.y + e[2] * l * .45], [cen[0] - dx / l * l * .35, cen[1] - dy / l * l * .35], cen], wOf(e), kOf(e)));
      }
    }
    const nearSite = (x, y, m) => w.sites.some(s => Math.hypot(s.x - x, s.y - y) < s.r + m);
    const nSet = deadEnd ? 1 : R() < .55 ? 1 + (R() < .25 ? 1 : 0) : 0;
    for (let si = 0; si < nSet; si++) {
      let ax, ay, rot = R() * TAU;
      if (ch.roads.length) {
        const rd = ch.roads[Math.floor(R() * ch.roads.length)], i = deadEnd ? rd.pts.length - 1 : Math.floor(rd.pts.length * (.25 + R() * .5)), p = rd.pts[i], q = rd.pts[Math.max(0, i - 1)], tx = p[0] - q[0], ty = p[1] - q[1], l = Math.hypot(tx, ty) || 1, off = deadEnd ? 0 : (R() < .5 ? -1 : 1) * (rd.w / 2 + 34 + R() * 30);
        ax = p[0] - ty / l * off; ay = p[1] + tx / l * off; rot = Math.atan2(ty, tx);
      } else { ax = x0 + CH * (.25 + R() * .5); ay = y0 + CH * (.25 + R() * .5); }
      if (!isLand(terr(w, ax, ay)) || nearSite(ax, ay, 150)) continue;
      const kind = R(), rad = 78;
      ch.sets.push({ x: ax, y: ay, rad });
      const spots = [], fr = (px, py, m) => spots.every(q => Math.hypot(q[0] - px, q[1] - py) > m);
      const place = (n, m, fn) => { for (let i = 0, g = 0; i < n && g < 60; g++) { const a = R() * TAU, d = 12 + Math.sqrt(R()) * 54, px = ax + Math.cos(a) * d, py = ay + Math.sin(a) * d; if (!isLand(terr(w, px, py)) || !fr(px, py, m)) continue; spots.push([px, py]); fn(px, py); i++; } };
      const addp = (faces, pr = 60) => ch.props.push({ x: faces[0].p[0][0], y: faces[0].p[0][1], rad: pr, faces });
      if (kind < .45) place(4 + Math.floor(R() * 7), 25, (px, py) => addp(R() < .8 ? gableFaces(px, py, 14 + R() * 8, 11 + R() * 6, 7 + R() * 5, 5 + R() * 4, rot + (R() < .3 ? Math.PI / 2 : 0) + (R() - .5) * .25, pick(R, WALLS), pick(R, ROOFS)) : boxFaces(px, py, 12, 12, 16 + R() * 10, rot, pick(R, WALLS), [90, 94, 92])));
      else if (kind < .7) {   // farm: crop fields around one or two barns
        place(1 + Math.floor(R() * 2), 36, (px, py) => addp(gableFaces(px, py, 26, 16, 9, 8, rot, [160, 66, 54], [92, 64, 56])));
        const fc = [[118, 128, 62], [150, 134, 66], [92, 112, 54], [130, 114, 62]];
        for (let i = 0; i < 4; i++) {
          const a = R() * TAU, d = 52 + R() * 36, fx = ax + Math.cos(a) * d, fy = ay + Math.sin(a) * d, fw = 36 + R() * 30, fh = 24 + R() * 20, fa = rot + (R() < .5 ? 0 : Math.PI / 2), c0 = pick(R, fc);
          if (!isLand(terr(w, fx, fy))) continue;
          for (let s = 0; s < 3; s++) { const q = (lx, ly) => rotXY(fx, fy, fa, lx, ly, 0).slice(0, 2), y1 = -fh / 2 + s * fh / 3, y2 = y1 + fh / 3; ch.decals.push({ pts: [q(-fw / 2, y1), q(fw / 2, y1), q(fw / 2, y2), q(-fw / 2, y2)], col: s % 2 ? c0.map(v => v * .88) : c0 }); }
        }
      } else if (kind < .85) {   // camp
        place(4 + Math.floor(R() * 4), 22, (px, py) => addp(gableFaces(px, py, 14, 10, 5, 6, R() * Math.PI, [112, 122, 80], [126, 134, 88]), 40));
        ch.decals.push({ pts: [[ax - 4, ay - 4], [ax + 4, ay - 4], [ax + 4, ay + 4], [ax - 4, ay + 4]], col: [214, 120, 40] });
      } else if (kind < .95) {   // ruins
        place(5 + Math.floor(R() * 4), 18, (px, py) => addp(boxFaces(px, py, 8 + R() * 14, 4, 4 + R() * 9, R() * Math.PI, [124, 120, 108], [104, 100, 90]), 40));
      } else {                   // a lone watch tower
        addp(boxFaces(ax, ay, 11, 11, 44, rot, [140, 138, 124], [84, 86, 76]), 40); ch.sets[ch.sets.length - 1].rad = 30;
      }
    }
    // mountains on the rocky ground
    for (let i = 0, g = 0; i < 4 && g < 30; g++) {
      const px = x0 + R() * CH, py = y0 + R() * CH, rr = 36 + R() * 46;
      if (terr(w, px, py) !== T.ROCK || nearSite(px, py, rr + 20)) continue;
      if (ch.roads.some(rd => rd.pts.some(p => Math.hypot(p[0] - px, p[1] - py) < rr + 12))) continue;
      ch.props.push({ x: px, y: py, rad: rr * 1.6, faces: peakFaces(px, py, rr, rr * (.8 + R() * .9), R) }); i++;
    }
    // trees
    const S = 34, roadPts = ch.roads.flatMap(rd => rd.pts.map(p => [p[0], p[1], rd.w / 2 + 10]));
    for (const e of E) roadPts.push([e[0].x, e[0].y, 22]);
    for (let gx = 0; gx < CH / S; gx++) for (let gy = 0; gy < CH / S; gy++) {
      const px = x0 + (gx + R()) * S, py = y0 + (gy + R()) * S, r1 = R(), r2 = R(), kind = terr(w, px, py);
      const dens = kind === T.FOREST ? .86 : kind === T.GRASS ? .07 : kind === T.DIRT ? .03 : kind === T.SAND ? .025 : 0;
      if (r1 > dens) continue;
      if (roadPts.some(p => Math.abs(p[0] - px) < p[2] && Math.abs(p[1] - py) < p[2] && Math.hypot(p[0] - px, p[1] - py) < p[2])) continue;
      if (ch.sets.some(s => Math.hypot(s.x - px, s.y - py) < s.rad) || nearSite(px, py, 14)) continue;
      const pine = kind === T.FOREST ? r2 < .62 : r2 < .3;
      ch.props.push({ x: px, y: py, tree: pine ? 1 : 2, h: 22 + r2 * 20, r: 7 + r2 * 5, shade: .85 + r2 * .3 });
    }
    return ch;
  }
  function getChunk(w, cx, cy) {
    const key = cx + ',' + cy; let c = w.chunks.get(key);
    if (!c) { c = genChunk(w, cx, cy); w.chunks.set(key, c); }
    return c;
  }

  // ---------- camera and projection (screen y grows down, world y grows south, the camera looks north)
  function makeView(cam, W, H) {
    const F = cam.zoom * clamp(W * 1.3, 460, 780), cx = W / 2, cy = H * .7;
    const V = { cam, W, H, F, cx, cy, camX: cam.x, camY: cam.y + D * cosT, camZ: D * sinT, hy: cy - F * tanT, sx: 0, sy: 0, k: 0 };
    V.pr = (x, y, e) => { const f = cam.y - y, z = D + f * cosT - e * sinT, k = F / z; V.sx = cx + (x - cam.x) * k; V.sy = cy - (f * sinT + e * cosT) * k; V.k = k; };
    V.off = (sx, sy) => {   // the ground point under a screen point, as an offset from the focus (above the horizon it is clamped to far ground)
      const yMin = cy - F * 900 * sinT / (D + 900 * cosT), n = (cy - Math.max(sy, yMin)) / F, f = n * D / (sinT - n * cosT), z = D + f * cosT;
      return [(sx - cx) / F * z, -f];
    };
    V.hw = f => (W / 2) / F * (D + f * cosT);
    V.fBottom = ((cy - H) / F) * D / (sinT - ((cy - H) / F) * cosT);
    return V;
  }
  const fogT = f => { const t = clamp((f - 380) / (FMAX - 380), 0, 1); return t * t * (3 - 2 * t); };
  const mixc = (c, sh, t) => `rgb(${(c[0] * sh * (1 - t) + HAZE[0] * t) | 0},${(c[1] * sh * (1 - t) + HAZE[1] * t) | 0},${(c[2] * sh * (1 - t) + HAZE[2] * t) | 0})`;
  const LX = -.45, LY = .5, LZ = .74, LL = Math.hypot(LX, LY, LZ);

  // ---------- drawing
  function tileInfo(w, sz, tx, ty) {
    const key = sz + ':' + tx + ':' + ty; let t = w.tiles.get(key);
    if (t) return t;
    if (w.tiles.size > 40000) w.tiles.clear();
    const x = (tx + .5) * sz, y = (ty + .5) * sz;
    let kind = terr(w, x, y), pad = false;
    for (const s of w.sites) { const dx = x - s.x, dy = y - s.y; if (dx * dx + dy * dy < s.r * s.r * .9) { pad = true; if (kind === T.WATER || kind === T.ROCK) kind = T.DIRT; break; } }
    const jit = hash(tx, ty, sz + w.seed) - .5, slope = kind === T.WATER ? 0 : fbm(x / 240, y / 240, w.seed + 5) - fbm((x + sz * 1.5) / 240, (y + sz * 1.5) / 240, w.seed + 5);
    const base = PAL[kind], sh = (kind === T.WATER ? .92 + jit * .1 : 1 + clamp(slope * 1.6, -.14, .14) + jit * .07) * (pad ? .94 : 1);
    const rgb = pad ? [PAL[T.DIRT][0] * sh, PAL[T.DIRT][1] * sh, PAL[T.DIRT][2] * sh] : [base[0] * sh, base[1] * sh, base[2] * sh];
    t = { kind, rgb, ph: hash(tx, ty, 99) * TAU }; w.tiles.set(key, t); return t;
  }
  function drawSky(ctx, V) {
    const { W, H, hy } = V, g = ctx.createLinearGradient(0, 0, 0, hy + 1);
    g.addColorStop(0, 'rgb(14,20,11)'); g.addColorStop(.62, 'rgb(34,48,29)'); g.addColorStop(1, `rgb(${HAZE})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, Math.max(hy, 0) + 1);
    ctx.fillStyle = `rgb(${HAZE})`; ctx.fillRect(0, Math.max(hy, 0), W, H - Math.max(hy, 0));   // the haze that swallows the far ground
    const gl = ctx.createRadialGradient(W * .7, hy, 4, W * .7, hy, W * .6); gl.addColorStop(0, 'rgba(227,193,106,.22)'); gl.addColorStop(1, 'rgba(227,193,106,0)');
    ctx.fillStyle = gl; ctx.fillRect(0, 0, W, hy + 1);
    for (const [amp, col, par, sc] of [[34, 'rgb(30,42,27)', .05, 1], [20, 'rgb(36,50,31)', .09, 2.2]]) {
      ctx.beginPath(); ctx.moveTo(0, hy + 1);
      for (let x = 0; x <= W; x += 8) ctx.lineTo(x, hy - 3 - amp * Math.pow(vnoise((x + V.cam.x * par) / (120 / sc), sc * 3, 5), 1.4));
      ctx.lineTo(W, hy + 1); ctx.closePath(); ctx.fillStyle = col; ctx.fill();
    }
  }
  function drawGround(ctx, V, w, now) {
    const bands = [[1050, FMAX, 150], [450, 1100, 75], [-9999, 500, 30]], cam = V.cam;
    for (const [f0, f1, sz] of bands) {
      const fa = Math.max(f0 - sz, V.fBottom - sz), fb = Math.min(f1, FMAX);
      if (fb <= fa) continue;
      const ty0 = Math.floor((cam.y - fb) / sz), ty1 = Math.ceil((cam.y - fa) / sz);
      let prev = null, prevX = 0;
      for (let ty = ty0; ty <= ty1; ty++) {   // rows from far (north) to near (south)
        const wyF = ty * sz, wyN = wyF + sz, fF = cam.y - wyF, fN = cam.y - wyN, hw = V.hw(Math.max(fF, fN)) + sz;
        const tx0 = Math.floor((cam.x - hw) / sz), tx1 = Math.ceil((cam.x + hw) / sz), n = tx1 - tx0 + 1, top = [], bot = [];
        for (let i = 0; i <= n; i++) { V.pr((tx0 + i) * sz, wyF, 0); top.push(V.sx, V.sy); V.pr((tx0 + i) * sz, wyN, 0); bot.push(V.sx, V.sy); }
        const fc = (fF + fN) / 2, ft = fogT(fc);
        for (let i = 0; i < n; i++) {
          const a = i * 2, b = a + 2, ya = Math.min(top[a + 1], top[b + 1]), yb = Math.max(bot[a + 1], bot[b + 1]);
          if (yb < 0 || ya > V.H || Math.max(top[b], bot[b]) < 0 || Math.min(top[a], bot[a]) > V.W) continue;
          const t = tileInfo(w, sz, tx0 + i, ty);
          let sh = 1;
          if (t.kind === T.WATER) sh = 1 + Math.sin(now * 1.6 + t.ph) * .06;
          const col = mixc(t.rgb, sh, ft);
          ctx.fillStyle = col; ctx.strokeStyle = col;
          ctx.beginPath(); ctx.moveTo(top[a], top[a + 1]); ctx.lineTo(top[b], top[b + 1]); ctx.lineTo(bot[b], bot[b + 1]); ctx.lineTo(bot[a], bot[a + 1]); ctx.closePath(); ctx.fill(); ctx.stroke();
        }
      }
    }
  }
  function polyPath(ctx, V, pts, e) {
    pts.forEach((p, i) => { V.pr(p[0], p[1], e); i ? ctx.lineTo(V.sx, V.sy) : ctx.moveTo(V.sx, V.sy); }); ctx.closePath();
  }
  function drawDecals(ctx, V, list) {
    for (const d of list) {
      const f = V.cam.y - d.pts[0][1]; if (f > FMAX * .95 || f < V.fBottom - 100) continue;
      ctx.beginPath(); polyPath(ctx, V, d.pts, .2); ctx.fillStyle = mixc(d.col, 1, fogT(f)); ctx.fill();
    }
  }
  // a road: a ribbon of quads in world space, split into runs so bridges, dashes and the haze can change along it
  const ROAD = [[[52, 44, 30], [128, 110, 76]], [[38, 38, 36], [116, 116, 108]], [[34, 30, 20], [150, 126, 82]]];
  function drawRoad(ctx, V, rd, cs) {   // cs: undefined (an ordinary road) or { state } for a mission route
    const pts = rd.pts, n = pts.length, cam = V.cam;
    if (rd.y1 < cam.y - FMAX * .95 || rd.y0 > cam.y - V.fBottom + 60) return;
    const side = (i, hw) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty) || 1;
      return [pts[i][0] - ty / l * hw, pts[i][1] + tx / l * hw, pts[i][0] + ty / l * hw, pts[i][1] - tx / l * hw];
    };
    for (const pass of [0, 1]) {
      const wd = rd.w + (pass === 0 ? 4 : 0);
      for (let i0 = 0; i0 < n - 1; i0 += 5) {
        const i1 = Math.min(n - 1, i0 + 5), bridge = pts[i0][2] || pts[i1][2], f = cam.y - (pts[i0][1] + pts[i1][1]) / 2;
        if (f > FMAX * .96) continue;
        let colr = bridge ? ROAD[2][pass] : ROAD[rd.kind === 1 ? 1 : 0][pass], alpha = 1;
        if (cs && !bridge) {
          const st = cs.state;
          colr = pass === 0 ? [20, 24, 16] : st === 'done' ? [143, 209, 79] : st === 'now' ? [227, 193, 106] : [194, 160, 106];
          if (st !== 'done' && Math.floor(i0 / 5) % 2) continue;   // dashed: the way not yet taken
          if (st === 'todo') alpha = .6;
        }
        ctx.beginPath();
        let lastL = null;
        for (let i = i0; i <= i1; i++) {
          const s = side(i, wd / 2); V.pr(s[0], s[1], .3); const lx = V.sx, ly = V.sy; V.pr(s[2], s[3], .3);
          if (lastL) { ctx.moveTo(lastL[0], lastL[1]); ctx.lineTo(lx, ly); ctx.lineTo(V.sx, V.sy); ctx.lineTo(lastL[2], lastL[3]); ctx.closePath(); }
          lastL = [lx, ly, V.sx, V.sy];
        }
        ctx.globalAlpha = alpha; ctx.fillStyle = ctx.strokeStyle = mixc(colr, 1, fogT(f)); ctx.fill(); ctx.stroke(); ctx.globalAlpha = 1;
      }
    }
  }
  function drawFaces(ctx, V, faces, ft) {
    for (const f of faces) {
      const n = f.n, p0 = f.p[0];
      if (n[0] * (V.camX - p0[0]) + n[1] * (V.camY - p0[1]) + n[2] * (V.camZ - p0[2]) <= 0) continue;
      const sh = .5 + .6 * Math.max(0, (n[0] * LX + n[1] * LY + n[2] * LZ) / LL);
      ctx.beginPath();
      f.p.forEach((p, i) => { V.pr(p[0], p[1], p[2]); i ? ctx.lineTo(V.sx, V.sy) : ctx.moveTo(V.sx, V.sy); });
      ctx.closePath(); ctx.fillStyle = mixc(f.c, sh, ft); ctx.fill(); ctx.strokeStyle = 'rgba(8,12,6,.38)'; ctx.lineWidth = .7; ctx.stroke();
    }
  }
  function drawTree(ctx, V, p, ft) {
    V.pr(p.x, p.y, 0); const x = V.sx, y = V.sy, k = V.k, r = p.r * k, h = p.h * k, s = p.shade;
    ctx.fillStyle = mixc([70, 50, 32], 1, ft); ctx.fillRect(x - r * .12, y - h * .3, r * .24, h * .3);
    if (p.tree === 1) {   // pine: two tiers, light and dark halves
      for (const [b, t, w2] of [[.22, .7, 1], [.5, 1, .66]]) {
        ctx.fillStyle = mixc([34, 74, 40], .78 * s, ft); ctx.beginPath(); ctx.moveTo(x, y - h * t); ctx.lineTo(x - r * w2, y - h * b); ctx.lineTo(x, y - h * b + r * .15); ctx.closePath(); ctx.fill();
        ctx.fillStyle = mixc([34, 74, 40], 1.12 * s, ft); ctx.beginPath(); ctx.moveTo(x, y - h * t); ctx.lineTo(x + r * w2, y - h * b); ctx.lineTo(x, y - h * b + r * .15); ctx.closePath(); ctx.fill();
        if (k < .3) break;
      }
    } else {              // round crown
      ctx.fillStyle = mixc([62, 98, 44], .84 * s, ft); ctx.beginPath(); ctx.ellipse(x, y - h * .62, r * .95, h * .38, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = mixc([86, 124, 56], s, ft); ctx.beginPath(); ctx.ellipse(x - r * .22, y - h * .7, r * .55, h * .24, 0, 0, TAU); ctx.fill();
    }
  }
  function drawFlag(ctx, V, s, state, now) {
    const col = state === 'done' ? [143, 209, 79] : [227, 193, 106], hp = s.hMark - 16, ft = fogT(V.cam.y - s.y);
    V.pr(s.x, s.y, 0); const x0 = V.sx, y0 = V.sy; V.pr(s.x, s.y, hp); const x1 = V.sx, y1 = V.sy, k = V.k;
    ctx.strokeStyle = mixc([210, 206, 190], 1, ft); ctx.lineWidth = Math.max(1, 2 * k); ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    const fw = 24 * k, fh = 14 * k, wv = Math.sin(now * 3 + s.k) * 2.2 * k;
    ctx.fillStyle = mixc(col, state === 'done' ? 1 : .8, ft); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 + fw, y1 + fh * .3 + wv); ctx.lineTo(x1 + fw * .7, y1 + fh * .55 + wv * .5); ctx.lineTo(x1 + fw, y1 + fh * .9 + wv); ctx.lineTo(x1, y1 + fh); ctx.closePath(); ctx.fill();
  }
  const SC = { done: [143, 209, 79], open: [227, 193, 106], lock: [93, 106, 76] };
  function stateOf(o, k) { return k < o.cleared ? 'done' : k === o.nx ? 'open' : 'lock'; }

  function render(S, now) {
    const { ctx, W, H, world: w, opts: o } = S, cam = S.cam, V = makeView(cam, W, H), t = now / 1000;
    S.V = V;
    drawSky(ctx, V);
    drawGround(ctx, V, w, t);
    // visible chunks
    const hwM = V.hw(1500), cx0 = Math.floor((cam.x - hwM) / CH), cx1 = Math.floor((cam.x + hwM) / CH), cy0 = Math.floor((cam.y - FMAX) / CH), cy1 = Math.floor((cam.y - V.fBottom + 120) / CH);
    const chunks = [];
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) chunks.push(getChunk(w, cx, cy));
    if (w.chunks.size > 160) for (const key of w.chunks.keys()) { const [a, b] = key.split(',').map(Number); if (Math.abs(a - cam.x / CH) > 6 || Math.abs(b - cam.y / CH) > 6) w.chunks.delete(key); }
    for (const c of chunks) drawDecals(ctx, V, c.decals);
    w.sites.forEach(s => drawDecals(ctx, V, s.decals));
    // territory ground
    w.sites.forEach(s => {
      const st = stateOf(o, s.k), c = SC[st], f = cam.y - s.y;
      if (f > FMAX || f < V.fBottom - 200) return;
      ctx.beginPath(); polyPath(ctx, V, s.blob, .4);
      ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},${st === 'lock' ? .1 : st === 'open' ? .17 : .2})`; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = `rgba(${c[0]},${c[1]},${c[2]},${st === 'lock' ? .55 : .95})`; ctx.setLineDash(st === 'done' ? [] : st === 'open' ? [8, 5] : [3, 6]); ctx.stroke(); ctx.setLineDash([]);
      if (st === 'open') {   // the contested territory pulses
        const ph = (t % 1.8) / 1.8, rr = s.r * (.55 + ph * .9);
        ctx.beginPath(); for (let i = 0; i < 28; i++) { V.pr(s.x + Math.cos(i / 28 * TAU) * rr, s.y + Math.sin(i / 28 * TAU) * rr, .4); i ? ctx.lineTo(V.sx, V.sy) : ctx.moveTo(V.sx, V.sy); }
        ctx.closePath(); ctx.strokeStyle = `rgba(227,193,106,${.8 * (1 - ph)})`; ctx.lineWidth = 2; ctx.stroke();
      }
    });
    // roads: the endless network, the crossroads, and the route that joins the territories in order
    chunks.forEach(c => c.roads.forEach(rd => drawRoad(ctx, V, rd)));
    w.extraRoads.forEach(rd => drawRoad(ctx, V, rd));
    w.routes.forEach((rd, i) => drawRoad(ctx, V, rd, { state: i + 1 < o.cleared ? 'done' : i + 1 === o.nx ? 'now' : 'todo' }));
    // everything that stands up, far to near
    const list = [];
    const take = p => {
      const f = cam.y - p.y; if (f > (p.tree ? 1250 : 1750) || f < V.fBottom - 60) return;
      V.pr(p.x, p.y, 0); const m = (p.tree ? 30 : (p.rad || 60) + 90) * V.k + 30;
      if (V.sx < -m || V.sx > W + m || V.sy < -m - 60 * V.k || V.sy > H + m) return;
      list.push(p);
    };
    chunks.forEach(c => c.props.forEach(take)); w.sites.forEach(s => s.props.forEach(take));
    w.sites.forEach(s => { const f = cam.y - s.y; if (f < FMAX && f > V.fBottom - 100) list.push({ y: s.y, flag: s }); });
    list.sort((a, b) => a.y - b.y);
    for (const p of list) {
      if (p.flag) { const st = stateOf(o, p.flag.k); if (st !== 'lock') drawFlag(ctx, V, p.flag, st, t); continue; }
      const ft = fogT(cam.y - p.y);
      if (p.tree) drawTree(ctx, V, p, ft); else drawFaces(ctx, V, p.faces, ft);
    }
    // fog of war over the territories still held by the enemy
    w.sites.forEach(s => {
      if (stateOf(o, s.k) !== 'lock') return;
      const f = cam.y - s.y; if (f > FMAX * .9 || f < V.fBottom - 100) return;
      for (let i = 0; i < 4; i++) {
        const a = s.fogSeed + i * 1.7, ox = Math.cos(a) * s.r * .45 + Math.sin(t * .25 + i) * 6, oy = Math.sin(a * 1.3) * s.r * .4;
        V.pr(s.x + ox, s.y + oy, 26); const rx = s.r * (1.0 + i * .08) * V.k, ry = rx * .62, g = ctx.createRadialGradient(V.sx, V.sy, 0, V.sx, V.sy, rx);
        g.addColorStop(0, 'rgba(44,58,38,.9)'); g.addColorStop(.6, 'rgba(44,58,38,.62)'); g.addColorStop(1, 'rgba(44,58,38,0)');
        ctx.save(); ctx.translate(V.sx, V.sy); ctx.scale(1, ry / rx); ctx.translate(-V.sx, -V.sy); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(V.sx, V.sy, rx, 0, TAU); ctx.fill(); ctx.restore();
      }
    });
    drawLabels(ctx, V, S, t);
    drawHud(ctx, V, S, t);
  }
  function drawLabels(ctx, V, S, t) {
    const { W, H, world: w, opts: o } = S, cam = S.cam, hits = [];
    const order = w.sites.slice().sort((a, b) => a.y - b.y);
    for (const s of order) {
      const f = cam.y - s.y; if (f > FMAX * .94 || f < V.fBottom - 150) continue;
      const st = stateOf(o, s.k), col = SC[st], sc = clamp(V.F / D / (1 + f * cosT / D) * 1.15, .62, 1.18), fade = 1 - clamp((f - 1300) / 700, 0, 1);
      V.pr(s.x, s.y, s.hMark); const bx = V.sx, by = V.sy; V.pr(s.x, s.y, 0); const gx = V.sx, gy = V.sy, gk = V.k;
      hits.push({ k: s.k, bx, by, gx, gy, a: s.r * gk * 1.05, b: s.r * gk * 1.05 * sinT * 1.1, z: gy, bs: 17 * sc });
      if (bx < 14 || bx > W - 14 || by < 30 || by > H - 20) continue;
      ctx.globalAlpha = (st === 'lock' ? .78 : 1) * fade;
      const q = 22 * sc, rightSide = bx < W * .56, tx = rightSide ? bx + q / 2 + 7 : bx - q / 2 - 7;
      ctx.fillStyle = '#0C1109'; ctx.strokeStyle = `rgb(${col})`; ctx.lineWidth = 2; ctx.fillRect(bx - q / 2, by - q / 2, q, q); ctx.strokeRect(bx - q / 2, by - q / 2, q, q);
      if (st === 'lock') {   // padlock
        ctx.fillStyle = `rgb(${col})`; ctx.fillRect(bx - 4.5 * sc, by - .5 * sc, 9 * sc, 6.5 * sc); ctx.lineWidth = 1.8 * sc; ctx.beginPath(); ctx.arc(bx, by - 1 * sc, 3.2 * sc, Math.PI, 0); ctx.stroke();
      } else { ctx.fillStyle = `rgb(${col})`; ctx.font = `700 ${11.5 * sc}px JetBrains Mono, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(s.k + 1), bx, by + .5); }
      if (s.k === o.sel) {   // selection brackets
        const m = q / 2 + 5, c = 6; ctx.strokeStyle = '#F4F2E2'; ctx.lineWidth = 1.5; ctx.beginPath();
        for (const [ax, ay, dx, dy] of [[-m, -m, 1, 1], [m, -m, -1, 1], [m, m, -1, -1], [-m, m, 1, -1]]) { ctx.moveTo(bx + ax, by + ay + dy * c); ctx.lineTo(bx + ax, by + ay); ctx.lineTo(bx + ax + dx * c, by + ay); }
        ctx.stroke();
      }
      ctx.textAlign = rightSide ? 'left' : 'right'; ctx.textBaseline = 'alphabetic';
      ctx.font = `700 ${12 * sc}px Rajdhani, Arial Narrow, sans-serif`; ctx.lineJoin = 'round'; ctx.lineWidth = 3.2; ctx.strokeStyle = '#0C1109'; ctx.fillStyle = '#EDEBD8';
      const nm = String(o.names[s.k] || '').toUpperCase(); ctx.strokeText(nm, tx, by - 1); ctx.fillText(nm, tx, by - 1);
      ctx.font = `500 ${9.5 * sc}px JetBrains Mono, monospace`; ctx.fillStyle = '#C9CDB6'; const us = '$' + Number(o.usd[s.k]).toLocaleString('en-US'); ctx.strokeText(us, tx, by + 11 * sc); ctx.fillText(us, tx, by + 11 * sc);
      ctx.globalAlpha = 1;
    }
    S.hits = hits;
    // an arrow at the edge of the map pointing to the territory to take next, when it is out of view
    const ob = hits.find(h => h.k === o.nx), obj = w.sites[o.nx];
    if (obj && (!ob || ob.bx < 10 || ob.bx > W - 10 || ob.by < 24 || ob.by > H - 10)) {
      const a = Math.atan2(-(obj.y - cam.y) * sinT * .8 + (obj.y > cam.y ? 0 : 0), obj.x - cam.x), dx = Math.cos(a), dy = Math.sin(a);
      const ex = clamp(W / 2 + dx * W, 26, W - 26), ey = clamp(V.cy + dy * H, 54, H - 40);
      ctx.save(); ctx.translate(ex, ey); ctx.rotate(Math.atan2(ey - V.cy, ex - W / 2)); ctx.fillStyle = 'rgba(227,193,106,.95)'; ctx.strokeStyle = '#0C1109'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(10, 0); ctx.lineTo(-7, -8); ctx.lineTo(-3, 0); ctx.lineTo(-7, 8); ctx.closePath(); ctx.stroke(); ctx.fill(); ctx.restore();
      ctx.font = '700 10px Rajdhani, sans-serif'; ctx.textAlign = ex > W / 2 ? 'right' : 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#E3C16A'; ctx.fillText('OBJECTIVE', ex > W / 2 ? ex - 16 : ex + 16, ey);
    }
  }
  function drawHud(ctx, V, S, t) {
    const { W, H, opts: o } = S;
    const vg = ctx.createLinearGradient(0, H - 70, 0, H); vg.addColorStop(0, 'rgba(8,12,6,0)'); vg.addColorStop(1, 'rgba(8,12,6,.72)'); ctx.fillStyle = vg; ctx.fillRect(0, H - 70, W, 70);
    const tg = ctx.createLinearGradient(0, 0, 0, 50); tg.addColorStop(0, 'rgba(8,12,6,.7)'); tg.addColorStop(1, 'rgba(8,12,6,0)'); ctx.fillStyle = tg; ctx.fillRect(0, 0, W, 50);
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left'; ctx.fillStyle = '#EDEBD8'; ctx.font = '700 13px Rajdhani, sans-serif';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '2px';
    ctx.fillText(`CONQUEST · ${o.cleared} OF ${o.total} TAKEN`, 12, 22);
    ctx.font = '500 8.5px JetBrains Mono, monospace'; ctx.fillStyle = '#A0A78A'; if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    const e = Math.round(S.cam.x / 100), n = Math.round(-S.cam.y / 100);
    ctx.fillText(`POS ${Math.abs(e)}${e < 0 ? 'W' : 'E'} · ${Math.abs(n)}${n < 0 ? 'S' : 'N'}`, 12, 35);
    ctx.save(); ctx.translate(W - 20, 22); ctx.strokeStyle = '#E3C16A'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(0, 9); ctx.lineTo(0, -5); ctx.moveTo(-4, -1); ctx.lineTo(0, -7); ctx.lineTo(4, -1); ctx.stroke();
    ctx.fillStyle = '#E3C16A'; ctx.font = '500 8px JetBrains Mono, monospace'; ctx.textAlign = 'center'; ctx.fillText('N', 0, 21); ctx.restore();
    ctx.textAlign = 'left';
    [['CONQUERED', SC.done, 12], ['CONTESTED', SC.open, 92], ['FOGGED', SC.lock, 174]].forEach(([tx, c, x]) => { ctx.fillStyle = `rgb(${c})`; ctx.fillRect(x, H - 17, 8, 8); ctx.fillStyle = '#C9CDB6'; ctx.font = '500 8.5px JetBrains Mono, monospace'; ctx.fillText(tx, x + 12, H - 10); });
    if (S.hint) { ctx.textAlign = 'center'; ctx.fillStyle = `rgba(237,235,216,${.55 + .25 * Math.sin(t * 3)})`; ctx.font = '500 8.5px JetBrains Mono, monospace'; ctx.fillText('DRAG TO SCOUT · PINCH TO ZOOM', W / 2, H - 30); }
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
    cancelAnimationFrame(S.raf); if (S.ro) S.ro.disconnect();
    try { window.Telegram && Telegram.WebApp && Telegram.WebApp.enableVerticalSwipes && Telegram.WebApp.enableVerticalSwipes(); } catch (e) { /* not in Telegram */ }
  }
  function flyTo(S, k, dur) {
    const s = S.world.sites[k]; if (!s) return;
    S.inertia = false; S.fly = { x0: S.cam.x, y0: S.cam.y, x1: s.x, y1: s.y, z0: S.cam.zoom, t0: performance.now(), dur: dur || clamp(500 + Math.hypot(s.x - S.cam.x, s.y - S.cam.y) * .6, 600, 1800) };
  }
  function mount(canvas, opts) {
    destroy();
    const ctx = canvas.getContext('2d'), w = getWorld(opts.total);
    if (!cam) { const s = w.sites[opts.sel] || w.sites[0]; cam = { x: s.x, y: s.y, zoom: ZOOM0 }; }
    const S = { canvas, ctx, world: w, opts, cam, W: 0, H: 0, dirty: true, lastDraw: 0, ts: 0, fly: null, inertia: false, vx: 0, vy: 0, ptr: new Map(), drag: null, hint: true, hits: [], V: null, dead: false };
    live = S;
    const fit = () => { const r = canvas.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1); S.W = Math.max(50, r.width); S.H = Math.max(50, r.height); canvas.width = Math.round(S.W * dpr); canvas.height = Math.round(S.H * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); S.dirty = true; };
    fit(); if (window.ResizeObserver) { S.ro = new ResizeObserver(fit); S.ro.observe(canvas); }
    try { window.Telegram && Telegram.WebApp && Telegram.WebApp.disableVerticalSwipes && Telegram.WebApp.disableVerticalSwipes(); } catch (e) { /* not in Telegram */ }
    if (pendingFly != null) { flyTo(S, pendingFly); pendingFly = null; }
    const pos = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const view = () => makeView(S.cam, S.W, S.H);
    const beginDrag = (id, x, y) => {
      S.fly = null; S.inertia = false; S.vx = S.vy = 0;
      const o = view().off(x, y); S.drag = { id, grab: [S.cam.x + o[0], S.cam.y + o[1]], x0: x, y0: y, t0: performance.now(), moved: false, lt: performance.now() };
    };
    canvas.addEventListener('pointerdown', e => {
      if (e.button > 0) return; try { canvas.setPointerCapture(e.pointerId); } catch (er) { /* synthetic pointer */ }
      const [x, y] = pos(e); S.ptr.set(e.pointerId, { x, y });
      if (S.ptr.size === 1) beginDrag(e.pointerId, x, y);
      else if (S.ptr.size === 2) { const [a, b] = [...S.ptr.values()]; S.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: S.cam.zoom }; S.drag = null; }
      canvas.focus({ preventScroll: true });
    });
    canvas.addEventListener('pointermove', e => {
      if (!S.ptr.has(e.pointerId)) return; const [x, y] = pos(e); S.ptr.set(e.pointerId, { x, y });
      if (S.pinch && S.ptr.size >= 2) { const [a, b] = [...S.ptr.values()]; S.cam.zoom = clamp(S.pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / S.pinch.d, .75, 1.8); S.hint = false; S.dirty = true; return; }
      const d = S.drag; if (!d || d.id !== e.pointerId) return;
      if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 6) return;
      d.moved = true; S.hint = false;
      const o = view().off(x, y), nx = d.grab[0] - o[0], ny = d.grab[1] - o[1], now = performance.now(), dt = Math.max(1, now - d.lt) / 1000;
      S.vx = .6 * S.vx + .4 * (nx - S.cam.x) / dt; S.vy = .6 * S.vy + .4 * (ny - S.cam.y) / dt; d.lt = now;
      S.cam.x = nx; S.cam.y = ny; S.dirty = true;
    });
    const up = e => {
      const had = S.ptr.delete(e.pointerId); if (!had) return;
      if (S.pinch) { if (S.ptr.size < 2) { S.pinch = null; const rest = [...S.ptr.entries()][0]; if (rest) beginDrag(rest[0], rest[1].x, rest[1].y); } return; }
      const d = S.drag; S.drag = null; if (!d || e.type === 'pointercancel') return;
      if (!d.moved && performance.now() - d.t0 < 500) { const [x, y] = pos(e); tap(S, x, y); return; }
      if (performance.now() - d.lt > 90) { S.vx = S.vy = 0; return; }
      const sp = Math.hypot(S.vx, S.vy); if (sp > 30) { const m = Math.min(1, 3200 / sp); S.vx *= m; S.vy *= m; S.inertia = true; }
    };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', e => { e.preventDefault(); S.cam.zoom = clamp(S.cam.zoom * Math.exp(-e.deltaY * .0012), .75, 1.8); S.hint = false; S.dirty = true; }, { passive: false });
    canvas.addEventListener('keydown', e => {
      const st = 140 / S.cam.zoom, mv = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key];
      if (mv) { e.preventDefault(); S.cam.x += mv[0]; S.cam.y += mv[1]; S.hint = false; S.dirty = true; }
      else if (e.key === '+' || e.key === '=') { S.cam.zoom = clamp(S.cam.zoom * 1.15, .75, 1.8); S.dirty = true; } else if (e.key === '-') { S.cam.zoom = clamp(S.cam.zoom / 1.15, .75, 1.8); S.dirty = true; }
    });
    const loop = ts => {
      if (S.dead) return;
      if (!canvas.isConnected) { destroy(); return; }
      S.raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      const dt = Math.min(.05, (ts - (S.ts || ts)) / 1000); S.ts = ts; let moving = false;
      if (S.fly) {
        const f = S.fly, u = clamp((performance.now() - f.t0) / f.dur, 0, 1), e = u < .5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
        S.cam.x = f.x0 + (f.x1 - f.x0) * e; S.cam.y = f.y0 + (f.y1 - f.y0) * e; S.cam.zoom += (ZOOM0 - S.cam.zoom) * Math.min(1, dt * 4); moving = true; if (u >= 1) S.fly = null;
      } else if (S.inertia) {
        S.cam.x += S.vx * dt; S.cam.y += S.vy * dt; const dec = Math.exp(-3.4 * dt); S.vx *= dec; S.vy *= dec; moving = true;
        if (Math.hypot(S.vx, S.vy) < 10) S.inertia = false;
      }
      if (moving || S.dirty || ts - S.lastDraw > 50) { render(S, ts); S.lastDraw = ts; S.dirty = false; }
    };
    S.raf = requestAnimationFrame(loop);
    return { destroy, focus: k => flyTo(S, k) };
  }
  function tap(S, x, y) {   // the nearest territory under the finger (its flag badge, or its ground)
    let best = null;
    for (const h of S.hits) {
      const onBadge = Math.abs(x - h.bx) <= h.bs && Math.abs(y - h.by) <= h.bs, dx = (x - h.gx) / h.a, dy = (y - h.gy) / h.b, onGround = dx * dx + dy * dy <= 1;
      if ((onBadge || onGround) && (!best || h.z > best.z || onBadge)) best = h;
    }
    if (best && S.opts.onPick) S.opts.onPick(best.k);
  }
  function goto(k) { if (live) flyTo(live, k); else pendingFly = k; }
  function reroll() { let s; do { s = (Math.random() * 2147483000 | 0) + 1; } while (!s); try { localStorage.setItem(SEED_KEY, String(s)); } catch (e) { /* storage blocked */ } world = null; cam = null; pendingFly = null; destroy(); }
  function remember(k) { pendingFly = k; }   // the next mount flies to this territory first
  return { mount, goto, reroll, destroy, remember, test: { cam: () => cam, makeWorld, terr, hash, fbm, makeView, rng, T, genChunk, getChunk } };
})();
