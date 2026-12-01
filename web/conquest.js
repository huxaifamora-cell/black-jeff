'use strict';
/* CONQUEST map (v0.58.0): four floating terrain slabs on one canvas, drawn like a cartoon strategy map (bright grass, brown slab edge, mountains, lakes, rivers,
   pale roads, farm strips, little houses). Each slab is one OPERATION and all four are always on screen at once.
   - The operations have code names (Falcon, Cobra, Raven, Titan) and are taken in that order. An operation stays padlocked until every territory of the one before it is conquered.
     A padlocked slab still shows its land, roads and territories, tinted, with a padlock on it.
   - Each operation has its own landscape (meadow and pond / river delta with paddies / mountain peaks / big lake and forest) but the same look. The layout is random per seed.
   - Inside an operation the territories are joined to each other, in the order they are taken, by a winding road.
   - A conquered territory flies a waving flag; the contested one (next to take) pulses; a territory not yet open carries a small padlock.
   Public API: CQ.mount(canvas, { total, names, usd, cleared, nx, sel, onPick(k), onLocked(op) }), CQ.goto(k), CQ.reroll(), CQ.destroy(), CQ.remember(k),
   CQ.SESSIONS (the operations: [{ name }]), CQ.sessionOf(k, total) (the operation of territory k), CQ.isOpen(op, total, cleared), CQ.opRange(op, total). */
const CQ = (() => {
  const TAU = Math.PI * 2, imul = Math.imul;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const SEED_KEY = 'bj_cq_seed';
  // code names, in the order they are taken; "biome" picks the landscape. Nothing on screen says what the names stand for.
  const OPS = [{ name: 'Falcon', biome: 'meadow' }, { name: 'Cobra', biome: 'delta' }, { name: 'Raven', biome: 'peaks' }, { name: 'Titan', biome: 'lakes' }];
  const SESSIONS = OPS, NOPS = OPS.length;
  const FR = [.2, .47, .73];   // 15 territories: operation 1 = 1-3, 2 = 4-7, 3 = 8-11, 4 = 12-15
  const sessionOf = (k, total) => FR.map(f => Math.round(total * f)).filter(c => k >= c).length;
  const opRange = (op, total) => { const c = [0].concat(FR.map(f => Math.round(total * f)), [total]); return [c[op], c[op + 1]]; };
  const isOpen = (op, total, cleared) => opRange(op, total)[0] <= cleared;   // padlocked until every territory of the operation before it is conquered
  const MONO = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace', HEAD = 'Rajdhani, "Arial Narrow", sans-serif';
  const COL = { grass: '#8ccb3f', rim: '#68a82c', water: '#52aee8', water2: '#80c6f3', shore: '#d5e86c', road: '#f2eeaa', roadEdge: '#cdc673' };

  // ---------- deterministic randomness
  function hash(x, y, s) {
    let h = imul(x | 0, 374761393) ^ imul(y | 0, 668265263) ^ imul(s | 0, 1274126177);
    h = imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function rng(seed) {
    let a = seed | 0;
    return () => { a = (a + 0x6D2B79F5) | 0; let t = imul(a ^ (a >>> 15), 1 | a); t = (t + imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  // ---------- the scene of one operation, in unit coordinates (0..1 across the slab). Pure: no canvas, so it can be tested.
  function pip(poly, x, y) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; }
  function blob(R) {   // the outline of the slab: a rounded square with a wobbly edge
    const n = 18, ph = R() * TAU, ph2 = R() * TAU, pts = [];
    for (let i = 0; i < n; i++) {
      const a = i / n * TAU, c = Math.cos(a), s = Math.sin(a), p = 3.4, r = 1 / Math.pow(Math.pow(Math.abs(c), p) + Math.pow(Math.abs(s), p), 1 / p);
      const w = .93 + .045 * Math.sin(a * 2 + ph) + .03 * Math.sin(a * 5 + ph2) + (R() - .5) * .035;
      pts.push([.5 + .5 * c * r * w * .97, .5 + .5 * s * r * w * .97]);
    }
    return pts;
  }
  const catmull = (p0, p1, p2, p3, t) => [0, 1].map(i => .5 * (2 * p1[i] + (p2[i] - p0[i]) * t + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t * t + (3 * p1[i] - p0[i] - 3 * p2[i] + p3[i]) * t * t * t));
  // what each landscape holds: lakes [rx, ry], rivers, mountain sizes, farm blocks, houses, pines, trees
  const BIOME = {
    meadow: { lakes: [[.13, .09]], rivers: 0, mts: [.8], fields: 4, houses: 6, pines: 2, trees: 15 },    // a pond, farm land and a village on gentle hills
    delta: { lakes: [[.07, .05]], rivers: 2, mts: [], fields: 6, houses: 4, pines: 0, trees: 9, paddy: true },    // two rivers crossing the land, small paddy fields
    peaks: { lakes: [[.10, .07]], rivers: 1, mts: [1.25, 1, 1.1, .85], fields: 1, houses: 3, pines: 18, trees: 4 },    // a mountain range, pine forest, a mountain stream
    lakes: { lakes: [[.20, .15]], rivers: 0, mts: [.9], fields: 2, houses: 9, pines: 8, trees: 16, island: true },    // one big lake with an island, a town and woods
  };
  function makeScene(seed, op, total) {
    const R = rng((hash(op + 11, total, seed) * 4294967296) | 0), [first, end] = opRange(op, total), n = end - first, bio = BIOME[OPS[op].biome];
    const poly = blob(R), inner = poly.map(p => [.5 + (p[0] - .5) * .86, .5 + (p[1] - .5) * .86]), flip = Math.floor(R() * 4);
    // territories, zig-zagging across the slab in the order they are taken (the order of the road)
    const nodes = [];
    for (let i = 0; i < n; i++) {
      const t = n > 1 ? i / (n - 1) : .5;
      let u = .18 + .64 * t + (R() - .5) * .05, v = (i % 2 ? .70 : .40) + (R() - .5) * .12;
      if (flip & 1) u = 1 - u; if (flip & 2) v = 1.06 - v;
      nodes.push({ k: first + i, u, v: clamp(v, .34, .72) });
    }
    // the road: a smooth winding curve through every territory in turn, one leg per pair
    const ctrl = [];
    nodes.forEach((p, i) => { ctrl.push([p.u, p.v]); if (i < n - 1) { const q = nodes[i + 1], dx = q.u - p.u, dy = q.v - p.v, L = Math.hypot(dx, dy) || 1, o = (R() - .5) * .16; ctrl.push([(p.u + q.u) / 2 - dy / L * o, (p.v + q.v) / 2 + dx / L * o]); } });
    const P = j => ctrl[clamp(j, 0, ctrl.length - 1)], legs = [], road = [];
    for (let i = 0; i < n - 1; i++) {
      const leg = [];
      for (let sg = 2 * i; sg < 2 * i + 2; sg++) for (let q = 0; q < 8; q++) leg.push(catmull(P(sg - 1), P(sg), P(sg + 1), P(sg + 2), q / 8));
      leg.push(ctrl[2 * i + 2]); legs.push(leg); leg.forEach(p => road.push(p));
    }
    // everything else is placed where it does not touch a territory, the road or something already placed
    const placed = nodes.map(p => ({ u: p.u, v: p.v, r: .075 }));
    road.forEach((p, i) => { if (i % 2 === 0) placed.push({ u: p[0], v: p[1], r: .02 }); });
    const free = (u, v, r) => pip(inner, u, v) && !placed.some(p => Math.hypot(p.u - u, p.v - v) < p.r + r);
    const put = (r, ok) => { for (let t = 0; t < 80; t++) { const u = .06 + R() * .88, v = .08 + R() * .84; if (free(u, v, r) && (!ok || ok(u, v))) { placed.push({ u, v, r }); return { u, v, r }; } } return null; };
    const ell = (u, v, rx, ry, m, pts) => pts.every(p => ((p[0] - u) / (rx + m)) ** 2 + ((p[1] - v) / (ry + m)) ** 2 > 1);
    const lakes = [], rivers = [], mts = [], fields = [], houses = [], pines = [], trees = [];
    for (const [rx0, ry0] of bio.lakes) {
      for (const f of [1, .85, .7, .55]) {
        let ok = null; const rx = rx0 * f, ry = ry0 * f;
        for (let t = 0; t < 60 && !ok; t++) {
          const u = .22 + R() * .56, v = .24 + R() * .52;
          if ([[rx, 0], [-rx, 0], [0, ry], [0, -ry]].every(d => pip(inner, u + d[0], v + d[1])) && ell(u, v, rx, ry, .05, nodes.map(p => [p.u, p.v])) && ell(u, v, rx, ry, .02, road)) ok = { u, v, rx, ry };
        }
        if (ok) { lakes.push(ok); for (let x = -ok.rx + ok.ry; x <= ok.rx - ok.ry + 1e-9; x += ok.ry) placed.push({ u: ok.u + x, v: ok.v, r: ok.ry + .01 }); if (ok.rx <= ok.ry) placed.push({ u: ok.u, v: ok.v, r: ok.ry + .01 }); break; }
      }
    }
    if (bio.island && lakes[0]) trees.push({ u: lakes[0].u, v: lakes[0].v, s: 1.3, k: 0 });   // a tree on the island
    for (let ri = 0; ri < bio.rivers; ri++) {
      for (let t = 0; t < 70; t++) {
        const horiz = (ri % 2 === 1) !== (R() < .2), a0 = .2 + R() * .6, a1 = .2 + R() * .6, amp = .05 + R() * .07, ph = R() * TAU, fr = 1 + R() * 1.2, pts = [];
        for (let i = 0; i <= 16; i++) { const q = i / 16, c = -.06 + 1.12 * q, d = a0 + (a1 - a0) * q + amp * Math.sin(ph + q * TAU * fr); pts.push(horiz ? [c, d] : [d, c]); }
        if (pts.some(p => nodes.some(nd => Math.hypot(nd.u - p[0], nd.v - p[1]) < .1))) continue;
        if (lakes.some(l => !ell(l.u, l.v, l.rx, l.ry, .01, pts))) continue;
        rivers.push({ pts, w: ri ? .8 : 1 }); pts.forEach((p, i) => { if (i % 2 === 0) placed.push({ u: p[0], v: p[1], r: .03 }); }); break;
      }
    }
    for (const m of bio.mts) { const p = put(.09 * m); if (p) mts.push({ u: p.u, v: p.v, s: m }); }
    for (let i = 0; i < bio.fields; i++) { const p = put(bio.paddy ? .07 : .085); if (p) fields.push({ u: p.u, v: p.v, w: bio.paddy ? .09 : .13, h: bio.paddy ? .06 : .08, a: (R() - .5) * .5, n: bio.paddy ? 3 : 4, c: Math.floor(R() * 4), pal: bio.paddy ? 1 : 0 }); }
    // the village: a cluster of houses round a centre; if too few fit round one centre, another is tried and the best attempt is kept
    let best = null; const mark = placed.length;
    for (let att = 0; att < 10 && bio.houses; att++) {
      placed.length = mark; houses.length = 0;
      const vc = put(.12); if (vc) placed.pop();   // the centre is only reserved while the houses are looked for
      for (let i = 0; i < bio.houses; i++) { const p = put(.03, vc ? (u, v) => Math.hypot(u - vc.u, v - vc.v) < .15 : null); if (p) houses.push({ u: p.u, v: p.v, c: Math.floor(R() * 3) }); }
      if (!best || houses.length > best.h.length) best = { h: houses.slice(), p: placed.slice(mark) };
      if (houses.length >= bio.houses - 1) break;
    }
    if (best) { placed.length = mark; best.p.forEach(q => placed.push(q)); houses.length = 0; best.h.forEach(h => houses.push(h)); }
    for (let i = 0; i < bio.pines; i++) { const p = put(.025); if (p) pines.push({ u: p.u, v: p.v, s: .85 + R() * .4 }); }
    for (let i = 0; i < bio.trees; i++) { const p = put(.03); if (p) trees.push({ u: p.u, v: p.v, s: .85 + R() * .5, k: Math.floor(R() * 2) }); }
    const patches = []; for (let i = 0; i < 7; i++) patches.push({ u: .15 + R() * .7, v: .15 + R() * .7, rx: .08 + R() * .12, ry: .05 + R() * .08 });
    // where the big padlock sits when the operation is locked: the open spot farthest from every territory
    let lockAt = [.5, .5], bd = -1;
    for (const u of [.25, .375, .5, .625, .75]) for (const v of [.28, .4, .5, .6, .72]) { const d = Math.min(...nodes.map(p => Math.hypot(p.u - u, p.v - v))); if (d > bd) { bd = d; lockAt = [u, v]; } }
    return { op, name: OPS[op].name, biome: OPS[op].biome, first, n, poly, nodes, legs, road, lakes, rivers, mts, fields, houses, pines, trees, patches, lockAt };
  }
  const makeScenes = (seed, total) => OPS.map((_, op) => makeScene(seed, op, total));

  // ---------- painting one slab (done once per size, then cached as a bitmap)
  function smooth(g, pts) {
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) g.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    g.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  }
  function oval(g, x, y, rx, ry) { g.beginPath(); g.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), 0, 0, TAU); }
  function drawField(g, f, X, Y, sw, sh) {
    const w = f.w * sw, h = f.h * sh, cols = f.pal ? ['#b9d84a', '#e9d65a', '#8fc93f', '#d6e05a'] : ['#f1ae42', '#e8d45c', '#7cc23a', '#f4c460'], st = w / f.n;
    g.save(); g.translate(X(f.u), Y(f.v)); g.rotate(f.a); g.transform(1, 0, -.38, .8, 0, 0);
    for (let i = 0; i < f.n; i++) { g.fillStyle = cols[(i + f.c) % 4]; g.fillRect(-w / 2 + i * st, -h / 2, st + .6, h); }
    g.strokeStyle = 'rgba(70,100,20,.5)'; g.lineWidth = 1; g.strokeRect(-w / 2, -h / 2, w, h); g.restore();
  }
  function drawHouse(g, x, y, s, ci) {
    const [wall, roof] = [['#8a6bd6', '#5b3fa8'], ['#e2594a', '#a63428'], ['#4f86e6', '#2c58b0']][ci % 3], w = 11 * s, h = 8 * s;
    g.fillStyle = 'rgba(30,70,10,.22)'; oval(g, x + 2 * s, y + s, w * .7, 2.6 * s); g.fill();
    g.fillStyle = wall; g.fillRect(x - w / 2, y - h, w, h); g.fillStyle = 'rgba(0,0,0,.18)'; g.fillRect(x + w * .1, y - h, w * .4, h);
    g.fillStyle = roof; g.beginPath(); g.moveTo(x - w / 2 - 1.6 * s, y - h); g.lineTo(x, y - h - 6.5 * s); g.lineTo(x + w / 2 + 1.6 * s, y - h); g.closePath(); g.fill();
    g.fillStyle = '#6f4326'; g.fillRect(x - 1.3 * s, y - 4.2 * s, 2.6 * s, 4.2 * s);
  }
  function drawTree(g, x, y, s, k) {
    const r = (5.2 + k * 1.4) * s;
    g.fillStyle = 'rgba(30,70,10,.25)'; oval(g, x + 2 * s, y + .5 * s, r * .95, r * .32); g.fill();
    g.fillStyle = '#7b4b2b'; g.fillRect(x - s, y - 4.5 * s, 2 * s, 4.8 * s);
    g.fillStyle = '#3d9a3a'; g.beginPath(); g.arc(x, y - 4.5 * s - r * .7, r, 0, TAU); g.fill();
    g.fillStyle = '#62bb4c'; g.beginPath(); g.arc(x - r * .3, y - 4.5 * s - r * .95, r * .55, 0, TAU); g.fill();
  }
  function drawPine(g, x, y, s) {
    g.fillStyle = 'rgba(30,70,10,.25)'; oval(g, x + 2 * s, y + .5 * s, 5.5 * s, 1.8 * s); g.fill();
    g.fillStyle = '#6e4326'; g.fillRect(x - .9 * s, y - 4 * s, 1.8 * s, 4.4 * s);
    for (let i = 0; i < 3; i++) {
      const by = y - 3 * s - i * 4.6 * s, hw = (6 - i * 1.4) * s;
      g.fillStyle = i % 2 ? '#2f8a3e' : '#277a35'; g.beginPath(); g.moveTo(x - hw, by); g.lineTo(x, by - 7.5 * s); g.lineTo(x + hw, by); g.closePath(); g.fill();
      g.fillStyle = 'rgba(255,255,255,.12)'; g.beginPath(); g.moveTo(x - hw, by); g.lineTo(x, by - 7.5 * s); g.lineTo(x - hw * .1, by); g.closePath(); g.fill();
    }
  }
  function drawMt(g, x, y, s, m) {
    const w = 40 * s * m, h = 36 * s * m;
    g.fillStyle = 'rgba(50,100,20,.35)'; oval(g, x, y, w * .62, h * .13); g.fill();
    const peak = (px, pw, ph) => {
      g.fillStyle = '#c28c5a'; g.beginPath(); g.moveTo(px - pw / 2, y); g.lineTo(px, y - ph); g.lineTo(px + pw * .05, y); g.closePath(); g.fill();
      g.fillStyle = '#8e5b38'; g.beginPath(); g.moveTo(px, y - ph); g.lineTo(px + pw / 2, y); g.lineTo(px + pw * .05, y); g.closePath(); g.fill();
      g.strokeStyle = 'rgba(70,40,20,.4)'; g.lineWidth = Math.max(1, s * .9); g.beginPath(); g.moveTo(px, y - ph); g.lineTo(px + pw * .1, y - ph * .55); g.lineTo(px + pw * .02, y - ph * .3); g.stroke();
    };
    peak(x + w * .3, w * .6, h * .62); peak(x, w, h);
  }
  function paintTile(g, sc, L) {
    const X = u => L.sx + u * L.sw, Y = v => L.sy + v * L.sh, s = L.s, path = () => { g.beginPath(); sc.poly.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); g.closePath(); };
    g.save(); g.translate(0, L.th + 7 * s); path(); g.fillStyle = 'rgba(14,60,120,.28)'; g.fill(); g.restore();   // shadow on the sea
    for (let d = L.th; d >= 1; d--) { g.save(); g.translate(0, d); path(); g.fillStyle = d > L.th * .55 ? '#5f3c28' : '#8d5c3a'; g.fill(); g.restore(); }   // the soil edge of the slab
    path(); g.fillStyle = COL.grass; g.fill();
    g.save(); path(); g.clip();
    sc.patches.forEach(p => { g.fillStyle = 'rgba(190,235,90,.5)'; oval(g, X(p.u), Y(p.v), p.rx * L.sw, p.ry * L.sh); g.fill(); });
    sc.lakes.forEach(l => {
      g.fillStyle = COL.shore; oval(g, X(l.u), Y(l.v), l.rx * L.sw + 3.5 * s, l.ry * L.sh + 3 * s); g.fill();
      g.fillStyle = COL.water; oval(g, X(l.u), Y(l.v), l.rx * L.sw, l.ry * L.sh); g.fill();
      g.fillStyle = COL.water2; oval(g, X(l.u) - l.rx * L.sw * .15, Y(l.v) - l.ry * L.sh * .22, l.rx * L.sw * .55, l.ry * L.sh * .32); g.fill();
    });
    sc.rivers.forEach(r => {
      const pts = r.pts.map(p => [X(p[0]), Y(p[1])]); g.lineCap = g.lineJoin = 'round';
      g.beginPath(); smooth(g, pts); g.strokeStyle = COL.shore; g.lineWidth = 9 * s * r.w; g.stroke();
      g.beginPath(); smooth(g, pts); g.strokeStyle = COL.water; g.lineWidth = 6 * s * r.w; g.stroke();
      g.beginPath(); smooth(g, pts); g.strokeStyle = COL.water2; g.lineWidth = 2 * s * r.w; g.stroke();
    });
    sc.fields.forEach(f => drawField(g, f, X, Y, L.sw, L.sh));
    g.lineCap = g.lineJoin = 'round';
    [[COL.roadEdge, 7 * s], [COL.road, 4.8 * s]].forEach(([c, w]) => { g.strokeStyle = c; g.lineWidth = w; sc.legs.forEach(leg => { g.beginPath(); leg.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); g.stroke(); }); });   // the roads
    const items = [];
    sc.mts.forEach(m => items.push([m.v, () => drawMt(g, X(m.u), Y(m.v), s, m.s)]));
    sc.pines.forEach(p => items.push([p.v, () => drawPine(g, X(p.u), Y(p.v), s * p.s)]));
    sc.trees.forEach(p => items.push([p.v, () => drawTree(g, X(p.u), Y(p.v), s * p.s, p.k)]));
    sc.houses.forEach(p => items.push([p.v, () => drawHouse(g, X(p.u), Y(p.v), s, p.c)]));
    items.sort((a, b) => a[0] - b[0]).forEach(it => it[1]());   // lower ones in front
    g.restore();
    path(); g.strokeStyle = COL.rim; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
  }

  // ---------- the live map
  function tileLayout(W, H) {
    const hud = 26, pad = 8, gap = 8, cols = W / Math.max(1, H - hud - pad * 2) > 2.3 ? 4 : 2, rows = NOPS / cols;
    const tw = (W - pad * 2 - (cols - 1) * gap) / cols, th = (H - hud - pad * 2 - (rows - 1) * gap) / rows;
    return OPS.map((_, i) => {
      const x = pad + (i % cols) * (tw + gap), y = pad + Math.floor(i / cols) * (th + gap), top = 20, thick = clamp(Math.min(tw, th) * .05, 6, 14);
      const sx = 4, sy = top, sw = tw - 8, sh = th - top - thick - 8;
      return { x, y, w: tw, h: th, sx, sy, sw, sh, th: thick, s: clamp(Math.min(sw, sh) / 170, .6, 1.6) };
    });
  }
  function padlock(g, x, y, sz, body, edge, glyph) {   // (x, y) is the middle of the lock body
    const bw = sz, bh = sz * .8, r = sz * .16, l = x - bw / 2, t = y - bh / 2;
    g.lineCap = 'round'; g.lineWidth = Math.max(1.8, sz * .15); g.strokeStyle = edge;
    g.beginPath(); g.moveTo(x - bw * .27, t); g.lineTo(x - bw * .27, t - sz * .2); g.arc(x, t - sz * .2, bw * .27, Math.PI, 0); g.lineTo(x + bw * .27, t); g.stroke();
    g.beginPath(); g.moveTo(l + r, t); g.lineTo(l + bw - r, t); g.quadraticCurveTo(l + bw, t, l + bw, t + r); g.lineTo(l + bw, t + bh - r); g.quadraticCurveTo(l + bw, t + bh, l + bw - r, t + bh);
    g.lineTo(l + r, t + bh); g.quadraticCurveTo(l, t + bh, l, t + bh - r); g.lineTo(l, t + r); g.quadraticCurveTo(l, t, l + r, t); g.closePath();
    g.fillStyle = body; g.fill(); g.lineWidth = Math.max(1, sz * .07); g.stroke();
    g.fillStyle = glyph; g.beginPath(); g.arc(x, y - bh * .06, sz * .1, 0, TAU); g.fill(); g.fillRect(x - sz * .035, y, sz * .07, sz * .2);
  }
  function flag(g, x, y, t, rgb, z, still) {   // a flag pole planted at (x, y); the cloth waves in the wind
    const Hh = 30 * z, Wd = 20 * z, Hd = 12 * z, N = 10;
    g.strokeStyle = '#f4f0dc'; g.lineWidth = 2; g.lineCap = 'round'; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - Hh - 2); g.stroke();
    g.fillStyle = '#ffd34d'; g.beginPath(); g.arc(x, y - Hh - 3, 2.2, 0, TAU); g.fill();
    const top = [], bot = [];
    for (let i = 0; i <= N; i++) {
      const u = i / N, wv = (still ? Math.sin(u * 2.4) * 1.4 * u : Math.sin(t * 5.2 - u * 5.4) * (1.4 + 4.6 * u) + Math.sin(t * 9.1 - u * 9.5) * u) * z;
      top.push([x + 1.5 + u * Wd, y - Hh + wv + u]); bot.push([x + 1.5 + u * Wd, y - Hh + Hd + wv + u * .5]);
    }
    for (let i = 0; i < N; i++) {
      const f = clamp(.88 + (top[i + 1][1] - top[i][1]) * .14, .6, 1.2);
      g.fillStyle = `rgb(${Math.min(255, rgb[0] * f) | 0},${Math.min(255, rgb[1] * f) | 0},${Math.min(255, rgb[2] * f) | 0})`;
      g.beginPath(); g.moveTo(top[i][0], top[i][1]); g.lineTo(top[i + 1][0], top[i + 1][1]); g.lineTo(bot[i + 1][0], bot[i + 1][1]); g.lineTo(bot[i][0], bot[i][1]); g.closePath(); g.fill(); g.strokeStyle = g.fillStyle; g.lineWidth = .6; g.stroke();
    }
  }
  const RED = [226, 74, 62], GOLD = [255, 201, 40], DIM = [150, 150, 160];
  function tracked(g, px) { if ('letterSpacing' in g) g.letterSpacing = px + 'px'; }

  function render(S, ts) {
    const { ctx, W, H, V, scenes, lay, opts: o } = S, t = S.anim ? ts / 1000 : 0, total = o.total, last = total - 1;
    ctx.setTransform(V.dpr, 0, 0, V.dpr, 0, 0);
    const sea = ctx.createLinearGradient(0, 0, 0, H); sea.addColorStop(0, '#5cb6f2'); sea.addColorStop(1, '#3f97e0'); ctx.fillStyle = sea; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255,255,255,.14)'; ctx.lineWidth = 1.2; ctx.lineCap = 'round';   // a few wave marks on the sea
    for (let i = 0; i < 26; i++) { const wx = hash(i, 3, S.seed) * W, wy = hash(i, 9, S.seed) * (H - 30); ctx.beginPath(); ctx.moveTo(wx, wy); ctx.quadraticCurveTo(wx + 5, wy - 3, wx + 10, wy); ctx.quadraticCurveTo(wx + 15, wy + 3, wx + 20, wy); ctx.stroke(); }
    S.hits = []; S.locks = []; const nodes = [];
    const wide = OPS.reduce((m, p) => (p.name.length > m.length ? p.name : m), ''), minW = Math.min(...lay.map(l => l.w)); ctx.font = `700 10px ${MONO}`; tracked(ctx, 0);
    const tagW = ctx.measureText('SECURED').width; let fs = 12;   // one title size for all four slabs, small enough that the longest title and a tag fit the narrowest slab
    for (; fs > 8; fs--) { ctx.font = `700 ${fs}px ${HEAD}`; tracked(ctx, fs > 10 ? 1.2 : .4); if (ctx.measureText(`OPERATION ${wide.toUpperCase()}`).width + tagW + 14 <= minW) break; }
    scenes.forEach((sc, op) => {
      const L = lay[op], open = isOpen(op, total, o.cleared), [a, b] = opRange(op, total), got = Math.max(0, Math.min(b, o.cleared) - a), z = clamp(L.s, .75, 1);
      if (!S.bmp[op]) { const c = document.createElement('canvas'); c.width = Math.max(8, Math.round(L.w * V.dpr)); c.height = Math.max(8, Math.round(L.h * V.dpr)); const g = c.getContext('2d'); g.scale(V.dpr, V.dpr); paintTile(g, sc, L); S.bmp[op] = c; }
      ctx.drawImage(S.bmp[op], L.x, L.y, L.w, L.h);
      const PX = p => [L.x + L.sx + p[0] * L.sw, L.y + L.sy + p[1] * L.sh];
      // the road between territories: green line over the stretches already taken, a marching gold line to the contested territory
      sc.legs.forEach((leg, i) => {
        const k1 = a + i + 1; if (k1 > o.cleared) return;
        ctx.beginPath(); leg.forEach((p, j) => { const q = PX(p); j ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        if (k1 < o.cleared) { ctx.setLineDash([]); ctx.strokeStyle = '#4fae3c'; ctx.lineWidth = 2 * z; } else { ctx.setLineDash([5, 5]); ctx.lineDashOffset = -t * 14; ctx.strokeStyle = '#f09a00'; ctx.lineWidth = 2.2 * z; }
        ctx.stroke();
      });
      ctx.setLineDash([]); ctx.lineDashOffset = 0;
      if (!open) {   // locked: the land stays visible under a cool tint
        ctx.save(); ctx.beginPath(); sc.poly.forEach((p, i) => { const q = PX(p); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.closePath(); ctx.clip(); ctx.fillStyle = 'rgba(22,38,74,.36)'; ctx.fillRect(L.x, L.y, L.w, L.h); ctx.restore();
      }
      // title above the slab
      const title = `OPERATION ${sc.name.toUpperCase()}`, tag = !open ? 'LOCKED' : got === b - a ? 'SECURED' : `${got}/${b - a}`;
      ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(14,60,120,.85)'; ctx.lineWidth = 3.5;
      ctx.font = `700 ${fs}px ${HEAD}`; tracked(ctx, fs > 10 ? 1.2 : .4); ctx.textAlign = 'left'; ctx.strokeText(title, L.x + 5, L.y + 14); ctx.fillStyle = open ? '#fff' : '#cfe3f7'; ctx.fillText(title, L.x + 5, L.y + 14);
      ctx.font = `700 10px ${MONO}`; tracked(ctx, 0); ctx.textAlign = 'right'; ctx.strokeText(tag, L.x + L.w - 5, L.y + 14); ctx.fillStyle = !open ? '#cfe3f7' : got === b - a ? '#d6ff7a' : '#ffe07a'; ctx.fillText(tag, L.x + L.w - 5, L.y + 14); ctx.textAlign = 'left';
      sc.nodes.forEach(nd => { const q = PX([nd.u, nd.v]); nodes.push({ k: nd.k, x: q[0], y: q[1], op, L, z }); });
      if (!open) {
        const q = PX(sc.lockAt), sz = clamp(L.sw * .17, 22, 38); S.locks.push({ op, x1: L.x, y1: L.y, x2: L.x + L.w, y2: L.y + L.h });
        ctx.fillStyle = 'rgba(0,0,0,.25)'; oval(ctx, q[0] + 1.5, q[1] + sz * .5, sz * .62, sz * .18); ctx.fill();
        padlock(ctx, q[0], q[1], sz, '#f0b429', '#7a5200', '#5a3b00');
      }
    });
    // territories, lower ones in front
    nodes.sort((p, q) => p.y - q.y).forEach(nd => {
      const { k, x, y, L, z } = nd, st = k < o.cleared ? 'done' : k === o.cleared ? 'open' : 'lock', half = Math.round((k === last ? 12.5 : 11) * z), unlocked = isOpen(nd.op, total, o.cleared);
      S.hits.push({ k, x, y });
      if (st === 'open') { const p = (t * .9) % 1, r = half + 2 + p * 14; ctx.strokeStyle = `rgba(255,214,90,${(1 - p) * .85})`; ctx.lineWidth = 2.2; ctx.strokeRect(x - r, y - r, r * 2, r * 2); }
      if (k === o.sel) { ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.lineWidth = 1.4; ctx.setLineDash([3, 3]); ctx.strokeRect(x - half - 5, y - half - 5, (half + 5) * 2, (half + 5) * 2); ctx.setLineDash([]); }
      if (S.focus === k && S.focused) { ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 2; ctx.strokeRect(x - half - 8, y - half - 8, (half + 8) * 2, (half + 8) * 2); }
      ctx.fillStyle = 'rgba(30,60,10,.3)'; ctx.fillRect(x - half + 2, y - half + 3, half * 2, half * 2);   // the plate casts a shadow on the grass
      ctx.fillStyle = st === 'lock' ? '#d9dde3' : '#fff6dc'; ctx.fillRect(x - half, y - half, half * 2, half * 2);
      ctx.strokeStyle = st === 'done' ? '#3f9a2a' : st === 'open' ? '#f2a900' : '#7d8794'; ctx.lineWidth = 2.4; ctx.strokeRect(x - half, y - half, half * 2, half * 2);
      ctx.fillStyle = st === 'lock' ? '#7d8794' : '#3a2a14'; ctx.font = `700 ${Math.round(12 * z + .5)}px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; tracked(ctx, 0); ctx.fillText(String(k + 1), x, y + 1);
      if (st === 'done') flag(ctx, x - half + 4, y - half, t + k * 1.7, k === last ? GOLD : RED, z, !S.anim);
      else if (k === last) flag(ctx, x - half + 4, y - half, 0, DIM, z, true);   // the target flag stands still, grey, until the target is taken
      if (st === 'lock' && unlocked) padlock(ctx, x + half, y - half, 11 * z, '#f0b429', '#7a5200', '#5a3b00');   // a territory of an open operation that cannot be taken yet
      else if (st === 'lock') padlock(ctx, x + half, y - half, 9 * z, '#d8b04a', '#6b5018', '#4a3810');
      if (k === o.sel || L.w >= 300) {
        const nm = String(o.names[k] || 'Territory').toUpperCase(); ctx.font = `700 10.5px ${HEAD}`; tracked(ctx, 1.2); ctx.textBaseline = 'alphabetic';
        const wd = ctx.measureText(nm).width, tx = clamp(x, L.x + 4 + wd / 2, L.x + L.w - 4 - wd / 2); ctx.textAlign = 'center'; ctx.lineJoin = 'round'; ctx.lineWidth = 3.2; ctx.strokeStyle = 'rgba(20,50,10,.85)';
        ctx.strokeText(nm, tx, y + half + 12); ctx.fillStyle = '#fff'; ctx.fillText(nm, tx, y + half + 12);
      }
    });
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; tracked(ctx, 0);
    if (S.flash && performance.now() - S.flash.t0 < 1400) {   // goto(): the operation of that territory is outlined for a moment
      const L = lay[S.flash.op], a = 1 - (performance.now() - S.flash.t0) / 1400; ctx.strokeStyle = `rgba(255,255,255,${a})`; ctx.lineWidth = 3; ctx.strokeRect(L.x - 2, L.y - 2, L.w + 4, L.h + 4);
    }
    // bottom line: the next waypoint and the count
    ctx.font = `500 9.5px ${MONO}`; ctx.fillStyle = '#fff'; ctx.strokeStyle = 'rgba(14,60,120,.8)'; ctx.lineWidth = 3;
    const nxt = o.cleared < total ? `NEXT WAYPOINT: ${o.cleared + 1} \u00b7 ${String(o.names[o.cleared] || '').toUpperCase()}` : 'ALL TERRITORIES CONQUERED';
    ctx.strokeText(nxt, 10, H - 9); ctx.fillText(nxt, 10, H - 9); ctx.textAlign = 'right'; const cnt = `${o.cleared}/${total} TAKEN`; ctx.strokeText(cnt, W - 10, H - 9); ctx.fillText(cnt, W - 10, H - 9); ctx.textAlign = 'left';
  }

  let scenes = null, sceneTotal = 0, live = null, pendingFly = null;
  function loadSeed() {
    let s = null; try { s = parseInt(localStorage.getItem(SEED_KEY), 10); } catch (e) { /* storage blocked */ }
    if (!Number.isFinite(s) || !s) { s = (Math.random() * 2147483000 | 0) + 1; try { localStorage.setItem(SEED_KEY, String(s)); } catch (e) { /* storage blocked */ } }
    return s;
  }
  function getScenes(total) { if (!scenes || sceneTotal !== total) { scenes = makeScenes(loadSeed(), total); sceneTotal = total; } return scenes; }
  function destroy() { if (!live) return; const S = live; live = null; S.dead = true; cancelAnimationFrame(S.raf); if (S.ro) S.ro.disconnect(); if (S.io) S.io.disconnect(); }
  function flyTo(S, k) { S.flash = { op: sessionOf(clamp(k, 0, S.opts.total - 1), S.opts.total), t0: performance.now() }; S.dirty = true; }
  function mount(canvas, opts) {
    destroy();
    const ctx = canvas.getContext('2d'), sc = getScenes(opts.total), reduce = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    const S = { canvas, ctx, scenes: sc, seed: loadSeed(), opts, W: 0, H: 0, V: { dpr: 1 }, lay: [], bmp: [], hits: [], locks: [], dirty: true, lastDraw: 0, anim: !reduce, onscreen: true, dead: false, focus: clamp(opts.sel == null ? 0 : opts.sel, 0, opts.total - 1), focused: false, flash: null };
    live = S;
    const fit = () => {
      const r = canvas.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1); S.W = Math.max(200, r.width); S.H = Math.max(260, r.height);
      canvas.width = Math.round(S.W * dpr); canvas.height = Math.round(S.H * dpr); S.V = { dpr }; S.lay = tileLayout(S.W, S.H); S.bmp = []; S.dirty = true;
    };
    fit(); if (window.ResizeObserver) { S.ro = new ResizeObserver(fit); S.ro.observe(canvas); }
    if (window.IntersectionObserver) { S.io = new IntersectionObserver(es => { S.onscreen = es[es.length - 1].isIntersecting; S.dirty = true; }); S.io.observe(canvas); }
    if (pendingFly != null) { flyTo(S, pendingFly); pendingFly = null; }
    canvas.addEventListener('click', e => {   // a territory (the nearest one under the finger), else a padlocked operation
      const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; let best = null, bd = 1e9;
      for (const h of S.hits) { const d = Math.max(Math.abs(x - h.x), Math.abs(y - h.y)); if (d <= 26 && d < bd) { bd = d; best = h; } }
      if (best) { S.focus = best.k; if (S.opts.onPick) S.opts.onPick(best.k); return; }
      const lk = S.locks.find(l => x >= l.x1 && x <= l.x2 && y >= l.y1 && y <= l.y2); if (lk && S.opts.onLocked) S.opts.onLocked(lk.op);
    });
    canvas.addEventListener('focus', () => { S.focused = true; S.dirty = true; }); canvas.addEventListener('blur', () => { S.focused = false; S.dirty = true; });
    canvas.addEventListener('keydown', e => {   // arrows move between territories, Enter picks one
      const n = S.opts.total;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); S.focus = (S.focus + 1) % n; S.dirty = true; }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); S.focus = (S.focus + n - 1) % n; S.dirty = true; }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (S.opts.onPick) S.opts.onPick(S.focus); }
    });
    const loop = ts => {
      if (S.dead) return;
      if (!canvas.isConnected) { destroy(); return; }
      S.raf = requestAnimationFrame(loop);
      if (document.hidden || !S.onscreen) return;
      const flashing = S.flash && performance.now() - S.flash.t0 < 1400;
      if (S.dirty || flashing || (S.anim && ts - S.lastDraw > 30)) { render(S, ts); S.lastDraw = ts; S.dirty = false; }
    };
    S.raf = requestAnimationFrame(loop);
    return { destroy, focus: k => flyTo(S, k) };
  }
  function goto(k) { if (live) flyTo(live, k); else pendingFly = k; }
  function reroll() { let s; do { s = (Math.random() * 2147483000 | 0) + 1; } while (!s); try { localStorage.setItem(SEED_KEY, String(s)); } catch (e) { /* storage blocked */ } scenes = null; pendingFly = null; destroy(); }
  function remember(k) { pendingFly = k; }   // the next mount outlines the operation of this territory first
  // for tests and previews: draw one frame onto any 2d context, with no timers or events
  function snapshot(ctx, W, H, opts, seed, dpr = 1) {
    const S = { ctx, W, H, V: { dpr }, seed, scenes: makeScenes(seed, opts.total), lay: tileLayout(W, H), bmp: [], hits: [], locks: [], anim: false, opts, focus: 0, focused: false, flash: null };
    render(S, 0); return S;
  }
  return { mount, goto, reroll, destroy, remember, SESSIONS, sessionOf, isOpen, opRange, test: { makeScene, makeScenes, tileLayout, snapshot, pip, BIOME, OPS } };
})();
