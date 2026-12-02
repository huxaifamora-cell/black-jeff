'use strict';
/* CONQUEST map (v0.59.0): ONE operation on screen at a time, drawn as a floating war-zone island in a cel-shaded, high-budget anime style (ink outlines, hard two-tone shadows,
   rim light, dramatic sky, haze, drifting cloud and smoke, a military HUD). The four operations are Falcon, Cobra, Raven and Titan, taken in that order; swipe sideways,
   tap a tab, or use the arrow keys to move between them. All territories of the operation shown are in view at once.
   - An operation stays padlocked until every territory of the one before it is conquered. A padlocked island still shows its land, roads and territories, darkened, with a padlock on it.
   - Each operation has its own landscape, base and sky (airfield meadow at dawn / river delta at dusk / mountain fortress in the cold / lake harbour under a red sky). The layout is random per seed.
   - Inside an operation a dirt road winds from each territory to the next, in the order they are taken.
   - A conquered territory flies a waving war banner; the contested one (next to take) pulses behind targeting brackets; a territory not yet open carries a small padlock.
   Public API: CQ.mount(canvas, { total, names, usd, cleared, nx, sel, onPick(k), onLocked(op) }), CQ.goto(k), CQ.reroll(), CQ.destroy(), CQ.remember(k),
   CQ.SESSIONS (the operations: [{ name }]), CQ.sessionOf(k, total) (the operation of territory k), CQ.isOpen(op, total, cleared), CQ.opRange(op, total). */
const CQ = (() => {
  const TAU = Math.PI * 2, imul = Math.imul;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const SEED_KEY = 'bj_cq_seed';
  // code names, in the order they are taken; "biome" picks the landscape. Nothing on screen says what the names stand for.
  const OPS = [
    { name: 'Falcon', biome: 'meadow', sky: { a: '#1d2b57', b: '#b0606e', c: '#ffb870', sun: [.74, .3], sunc: '255,205,140' } },   // dawn
    { name: 'Cobra', biome: 'delta', sky: { a: '#0e2c36', b: '#2f7478', c: '#d3df92', sun: [.28, .3], sunc: '225,255,175' } },   // humid dusk
    { name: 'Raven', biome: 'peaks', sky: { a: '#0d1730', b: '#38567f', c: '#a6bfdc', sun: [.8, .26], sunc: '205,228,255', stars: true } },   // cold night
    { name: 'Titan', biome: 'lakes', sky: { a: '#290e22', b: '#962d38', c: '#ff8c4c', sun: [.24, .36], sunc: '255,150,95' } },   // red sunset
  ];
  const SESSIONS = OPS, NOPS = OPS.length;
  const FR = [.2, .47, .73];   // 15 territories: operation 1 = 1-3, 2 = 4-7, 3 = 8-11, 4 = 12-15
  const sessionOf = (k, total) => FR.map(f => Math.round(total * f)).filter(c => k >= c).length;
  const opRange = (op, total) => { const c = [0].concat(FR.map(f => Math.round(total * f)), [total]); return [c[op], c[op + 1]]; };
  const isOpen = (op, total, cleared) => opRange(op, total)[0] <= cleared;   // padlocked until every territory of the operation before it is conquered
  const MONO = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace', HEAD = 'Rajdhani, "Arial Narrow", sans-serif';
  const INK = '#12170f';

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
    meadow: { lakes: [[.13, .09]], rivers: 0, mts: [.8], fields: 4, base: ['hangar', 'barracks', 'barracks', 'helipad', 'tank', 'truck'], pines: 2, trees: 15 },    // an airfield camp on rolling ground
    delta: { lakes: [[.07, .05]], rivers: 2, mts: [], fields: 6, base: ['barracks', 'tower', 'truck', 'tank'], pines: 0, trees: 9, paddy: true },    // two rivers crossing flooded land
    peaks: { lakes: [[.10, .07]], rivers: 1, mts: [1.25, 1, 1.1, .85], fields: 1, base: ['tower', 'radar', 'bunker', 'bunker', 'tank'], pines: 18, trees: 4 },    // a mountain fortress and a pine forest
    lakes: { lakes: [[.20, .15]], rivers: 0, mts: [.9], fields: 2, base: ['barracks', 'hangar', 'fuel', 'fuel', 'tower', 'radar', 'truck', 'tank', 'bunker'], pines: 8, trees: 16, island: true },    // a big lake with a fortified island, a harbour base and woods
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
    for (let att = 0; att < 10 && bio.base.length; att++) {
      placed.length = mark; houses.length = 0;
      const vc = put(.12); if (vc) placed.pop();   // the centre is only reserved while the houses are looked for
      for (let i = 0; i < bio.base.length; i++) { const p = put(.035, vc ? (u, v) => Math.hypot(u - vc.u, v - vc.v) < .17 : null); if (p) houses.push({ u: p.u, v: p.v, c: bio.base[i] }); }
      if (!best || houses.length > best.h.length) best = { h: houses.slice(), p: placed.slice(mark) };
      if (houses.length >= bio.base.length - 1) break;
    }
    if (best) { placed.length = mark; best.p.forEach(q => placed.push(q)); houses.length = 0; best.h.forEach(h => houses.push(h)); }
    for (let i = 0; i < bio.pines; i++) { const p = put(.025); if (p) pines.push({ u: p.u, v: p.v, s: .85 + R() * .4 }); }
    for (let i = 0; i < bio.trees; i++) { const p = put(.03); if (p) trees.push({ u: p.u, v: p.v, s: .85 + R() * .5, k: Math.floor(R() * 2) }); }
    const smoke = houses.filter(h => h.c === 'tank' || h.c === 'fuel').slice(0, 2).map(h => ({ u: h.u, v: h.v }));   // columns of smoke rise from these
    const patches = []; for (let i = 0; i < 7; i++) patches.push({ u: .15 + R() * .7, v: .15 + R() * .7, rx: .08 + R() * .12, ry: .05 + R() * .08 });
    // where the big padlock sits when the operation is locked: the open spot farthest from every territory
    let lockAt = [.5, .5], bd = -1;
    for (const u of [.25, .375, .5, .625, .75]) for (const v of [.28, .4, .5, .6, .72]) { const d = Math.min(...nodes.map(p => Math.hypot(p.u - u, p.v - v))); if (d > bd) { bd = d; lockAt = [u, v]; } }
    return { op, name: OPS[op].name, biome: OPS[op].biome, first, n, poly, nodes, legs, road, lakes, rivers, mts, fields, houses, pines, trees, patches, smoke, lockAt };
  }
  const makeScenes = (seed, total) => OPS.map((_, op) => makeScene(seed, op, total));

  // ---------- painting (cel shading: flat colours, hard shadow shapes, ink outlines, light from the upper left)
  function smooth(g, pts) {
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) g.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    g.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  }
  function oval(g, x, y, rx, ry) { g.beginPath(); g.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), 0, 0, TAU); }
  const inkLine = (g, s) => { g.strokeStyle = INK; g.lineWidth = Math.max(1, 1.15 * s); g.lineJoin = 'round'; g.stroke(); };
  const shadow = (g, x, y, rx, ry) => { g.fillStyle = 'rgba(12,22,8,.38)'; oval(g, x + rx * .35, y, rx, ry); g.fill(); };   // the hard cast shadow falls to the right
  function polyPath(g, pts) { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); }
  function puff(g, x, y, r, col, a) { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, `rgba(${col},${a})`); gr.addColorStop(1, `rgba(${col},0)`); g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2); }

  function drawField(g, f, X, Y, sw, sh, s) {
    const w = f.w * sw, h = f.h * sh, cols = f.pal ? ['#5d8a4e', '#7aa65c', '#4d7a58', '#6c9a5a'] : ['#a28c55', '#7f6c40', '#b09b62', '#8d7a49'], st = w / f.n;
    g.save(); g.translate(X(f.u), Y(f.v)); g.rotate(f.a); g.transform(1, 0, -.38, .8, 0, 0);
    for (let i = 0; i < f.n; i++) { g.fillStyle = cols[(i + f.c) % 4]; g.fillRect(-w / 2 + i * st, -h / 2, st + .6, h); }
    g.strokeStyle = INK; g.lineWidth = Math.max(1, s); g.strokeRect(-w / 2, -h / 2, w, h); g.restore();
  }
  // military buildings and vehicles; (x, y) is the middle of the base on the ground, s the scale
  const BUILD = {
    bunker(g, x, y, s) { shadow(g, x, y, 11 * s, 3 * s); g.fillStyle = '#9a9684'; polyPath(g, [[x - 10 * s, y], [x - 7 * s, y - 8 * s], [x + 7 * s, y - 8 * s], [x + 10 * s, y]]); g.fill(); g.fillStyle = '#6f6c5f'; polyPath(g, [[x + 2 * s, y - 8 * s], [x + 7 * s, y - 8 * s], [x + 10 * s, y], [x + 2 * s, y]]); g.fill(); polyPath(g, [[x - 10 * s, y], [x - 7 * s, y - 8 * s], [x + 7 * s, y - 8 * s], [x + 10 * s, y]]); inkLine(g, s); g.fillStyle = '#10150f'; g.fillRect(x - 5 * s, y - 5.5 * s, 8 * s, 2 * s); },
    barracks(g, x, y, s) { shadow(g, x, y, 14 * s, 3.2 * s); g.fillStyle = '#7f8c68'; g.fillRect(x - 12 * s, y - 8 * s, 24 * s, 8 * s); g.fillStyle = '#5c6a4c'; g.fillRect(x + 3 * s, y - 8 * s, 9 * s, 8 * s); g.fillStyle = '#a8b48c'; polyPath(g, [[x - 13 * s, y - 8 * s], [x - 9 * s, y - 12 * s], [x + 15 * s, y - 12 * s], [x + 12 * s, y - 8 * s]]); g.fill(); g.strokeStyle = INK; g.lineWidth = Math.max(1, 1.15 * s); g.strokeRect(x - 12 * s, y - 8 * s, 24 * s, 8 * s); polyPath(g, [[x - 13 * s, y - 8 * s], [x - 9 * s, y - 12 * s], [x + 15 * s, y - 12 * s], [x + 12 * s, y - 8 * s]]); g.stroke(); g.fillStyle = '#e9d27a'; for (let i = 0; i < 3; i++) g.fillRect(x - 9 * s + i * 6 * s, y - 6 * s, 3 * s, 2.2 * s); },
    hangar(g, x, y, s) { shadow(g, x, y, 15 * s, 3.4 * s); g.beginPath(); g.moveTo(x - 12 * s, y); g.lineTo(x - 12 * s, y - 6 * s); g.quadraticCurveTo(x, y - 22 * s, x + 12 * s, y - 6 * s); g.lineTo(x + 12 * s, y); g.closePath(); g.fillStyle = '#8c949b'; g.fill(); g.save(); g.clip(); g.fillStyle = '#5f6970'; g.fillRect(x + 2 * s, y - 20 * s, 12 * s, 21 * s); g.strokeStyle = 'rgba(18,23,15,.45)'; g.lineWidth = 1; for (let i = -3; i <= 3; i++) { g.beginPath(); g.moveTo(x + i * 3.6 * s, y - 20 * s); g.lineTo(x + i * 3.6 * s, y); g.stroke(); } g.restore(); g.beginPath(); g.moveTo(x - 12 * s, y); g.lineTo(x - 12 * s, y - 6 * s); g.quadraticCurveTo(x, y - 22 * s, x + 12 * s, y - 6 * s); g.lineTo(x + 12 * s, y); g.closePath(); inkLine(g, s); g.fillStyle = '#10150f'; g.fillRect(x - 6 * s, y - 7 * s, 9 * s, 7 * s); },
    tower(g, x, y, s) { shadow(g, x, y, 8 * s, 2.4 * s); g.strokeStyle = INK; g.lineWidth = 2.4 * s; g.beginPath(); g.moveTo(x - 5 * s, y); g.lineTo(x - 3 * s, y - 15 * s); g.moveTo(x + 5 * s, y); g.lineTo(x + 3 * s, y - 15 * s); g.stroke(); g.strokeStyle = '#8b8f7c'; g.lineWidth = 1.2 * s; g.beginPath(); g.moveTo(x - 5 * s, y); g.lineTo(x - 3 * s, y - 15 * s); g.moveTo(x + 5 * s, y); g.lineTo(x + 3 * s, y - 15 * s); g.moveTo(x - 4.4 * s, y - 5 * s); g.lineTo(x + 4.4 * s, y - 9 * s); g.stroke(); g.fillStyle = '#6a7458'; g.fillRect(x - 6 * s, y - 21 * s, 12 * s, 6.5 * s); g.strokeStyle = INK; g.lineWidth = Math.max(1, 1.15 * s); g.strokeRect(x - 6 * s, y - 21 * s, 12 * s, 6.5 * s); g.fillStyle = '#3b4533'; polyPath(g, [[x - 8 * s, y - 21 * s], [x, y - 26 * s], [x + 8 * s, y - 21 * s]]); g.fill(); g.stroke(); g.fillStyle = '#ffe58a'; g.fillRect(x - 4 * s, y - 19.5 * s, 8 * s, 2 * s); },
    radar(g, x, y, s) { shadow(g, x, y, 8 * s, 2.4 * s); g.fillStyle = '#7b8470'; g.fillRect(x - 5 * s, y - 5 * s, 10 * s, 5 * s); g.strokeStyle = INK; g.lineWidth = Math.max(1, 1.15 * s); g.strokeRect(x - 5 * s, y - 5 * s, 10 * s, 5 * s); g.lineWidth = 2 * s; g.beginPath(); g.moveTo(x, y - 5 * s); g.lineTo(x, y - 14 * s); g.stroke(); g.save(); g.translate(x, y - 15 * s); g.rotate(-.5); g.fillStyle = '#d3d8dc'; oval(g, 0, 0, 9 * s, 4.5 * s); g.fill(); inkLine(g, s); g.fillStyle = '#8f98a0'; oval(g, 1.5 * s, 0, 5 * s, 2.4 * s); g.fill(); g.restore(); },
    tank(g, x, y, s) { shadow(g, x, y, 12 * s, 2.8 * s); g.fillStyle = '#242a1c'; g.fillRect(x - 10 * s, y - 3.2 * s, 20 * s, 3.4 * s); g.fillStyle = '#6f7e4e'; polyPath(g, [[x - 9 * s, y - 3 * s], [x - 7 * s, y - 8 * s], [x + 8 * s, y - 8 * s], [x + 10 * s, y - 3 * s]]); g.fill(); g.fillStyle = '#566338'; polyPath(g, [[x + 1 * s, y - 8 * s], [x + 8 * s, y - 8 * s], [x + 10 * s, y - 3 * s], [x + 1 * s, y - 3 * s]]); g.fill(); polyPath(g, [[x - 9 * s, y - 3 * s], [x - 7 * s, y - 8 * s], [x + 8 * s, y - 8 * s], [x + 10 * s, y - 3 * s]]); inkLine(g, s); g.strokeStyle = INK; g.strokeRect(x - 10 * s, y - 3.2 * s, 20 * s, 3.4 * s); g.fillStyle = '#7f9058'; oval(g, x - 1 * s, y - 9.5 * s, 5.5 * s, 3.2 * s); g.fill(); inkLine(g, s); g.lineWidth = 2.4 * s; g.strokeStyle = INK; g.beginPath(); g.moveTo(x + 3 * s, y - 10 * s); g.lineTo(x + 15 * s, y - 12 * s); g.stroke(); g.lineWidth = 1.2 * s; g.strokeStyle = '#4a5436'; g.stroke(); },
    truck(g, x, y, s) { shadow(g, x, y, 10 * s, 2.4 * s); g.fillStyle = '#6f7e4e'; g.fillRect(x - 9 * s, y - 8 * s, 12 * s, 6 * s); g.fillStyle = '#566338'; g.fillRect(x + 3 * s, y - 7 * s, 6 * s, 5 * s); g.strokeStyle = INK; g.lineWidth = Math.max(1, 1.15 * s); g.strokeRect(x - 9 * s, y - 8 * s, 12 * s, 6 * s); g.strokeRect(x + 3 * s, y - 7 * s, 6 * s, 5 * s); g.fillStyle = '#10150f'; [-6, 1, 6].forEach(d => { g.beginPath(); g.arc(x + d * s, y - 1.4 * s, 1.9 * s, 0, TAU); g.fill(); }); g.fillStyle = '#9dd2e6'; g.fillRect(x + 6 * s, y - 6 * s, 2.4 * s, 2 * s); },
    fuel(g, x, y, s) { shadow(g, x, y, 11 * s, 2.8 * s); [-5, 5].forEach(d => { const cx = x + d * s; g.fillStyle = '#a6adb3'; g.fillRect(cx - 4.4 * s, y - 10 * s, 8.8 * s, 10 * s); g.fillStyle = '#6f777e'; g.fillRect(cx + 1 * s, y - 10 * s, 3.4 * s, 10 * s); g.fillStyle = '#c0453a'; g.fillRect(cx - 4.4 * s, y - 6 * s, 8.8 * s, 2 * s); g.fillStyle = '#d5dade'; oval(g, cx, y - 10 * s, 4.4 * s, 1.8 * s); g.fill(); g.strokeStyle = INK; g.lineWidth = Math.max(1, 1.15 * s); g.strokeRect(cx - 4.4 * s, y - 10 * s, 8.8 * s, 10 * s); g.stroke(); }); },
    helipad(g, x, y, s) { g.fillStyle = 'rgba(12,22,8,.3)'; oval(g, x + 1.5 * s, y + 1.5 * s, 13 * s, 5 * s); g.fill(); g.fillStyle = '#6a6f76'; oval(g, x, y, 12 * s, 4.8 * s); g.fill(); inkLine(g, s); g.strokeStyle = '#e8ecef'; g.lineWidth = 1.3 * s; oval(g, x, y, 9.4 * s, 3.6 * s); g.stroke(); g.fillStyle = '#e8ecef'; g.font = `700 ${Math.round(7.5 * s)}px ${MONO}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('H', x, y + .5); g.textBaseline = 'alphabetic'; g.textAlign = 'left'; },
  };
  function drawTree(g, x, y, s, k) {
    const r = (5.4 + k * 1.4) * s; shadow(g, x, y, r * .95, r * .3);
    g.fillStyle = '#4a3322'; g.fillRect(x - s, y - 4.5 * s, 2 * s, 4.8 * s);
    g.fillStyle = '#365c32'; g.beginPath(); g.arc(x, y - 4.5 * s - r * .7, r, 0, TAU); g.fill(); g.fillStyle = '#26442a'; g.beginPath(); g.arc(x + r * .25, y - 4.5 * s - r * .55, r * .85, -.9, 1.9); g.lineTo(x + r * .25, y - 4.5 * s - r * .55); g.fill();
    g.fillStyle = '#7aa752'; g.beginPath(); g.arc(x - r * .3, y - 4.5 * s - r * .95, r * .5, 0, TAU); g.fill(); g.beginPath(); g.arc(x, y - 4.5 * s - r * .7, r, 0, TAU); inkLine(g, s);
  }
  function drawPine(g, x, y, s) {
    shadow(g, x, y, 5.5 * s, 1.8 * s); g.fillStyle = '#4a3322'; g.fillRect(x - .9 * s, y - 4 * s, 1.8 * s, 4.4 * s);
    for (let i = 0; i < 3; i++) {
      const by = y - 3 * s - i * 4.6 * s, hw = (6 - i * 1.4) * s;
      g.fillStyle = '#24533a'; polyPath(g, [[x - hw, by], [x, by - 7.5 * s], [x + hw, by]]); g.fill(); g.fillStyle = '#183c2a'; polyPath(g, [[x, by - 7.5 * s], [x + hw, by], [x + hw * .1, by]]); g.fill();
      g.fillStyle = 'rgba(190,235,160,.35)'; polyPath(g, [[x - hw, by], [x, by - 7.5 * s], [x - hw * .45, by]]); g.fill(); polyPath(g, [[x - hw, by], [x, by - 7.5 * s], [x + hw, by]]); inkLine(g, s * .9);
    }
  }
  function drawMt(g, x, y, s, m) {
    const w = 42 * s * m, h = 38 * s * m;
    g.fillStyle = 'rgba(12,22,8,.35)'; oval(g, x + w * .12, y, w * .62, h * .12); g.fill();
    const peak = (px, pw, ph, snow) => {
      g.fillStyle = '#a39a86'; polyPath(g, [[px - pw / 2, y], [px - pw * .08, y - ph * .86], [px, y - ph], [px + pw * .06, y]]); g.fill();
      g.fillStyle = '#4f4a40'; polyPath(g, [[px, y - ph], [px + pw * .5, y], [px + pw * .06, y]]); g.fill();
      g.fillStyle = 'rgba(230,222,200,.45)'; polyPath(g, [[px - pw * .5, y], [px - pw * .08, y - ph * .86], [px - pw * .22, y - ph * .4]]); g.fill();
      if (snow) { g.fillStyle = '#e8f0f6'; polyPath(g, [[px - pw * .14, y - ph * .72], [px, y - ph], [px + pw * .1, y - ph * .78], [px + pw * .03, y - ph * .66], [px - pw * .05, y - ph * .74]]); g.fill(); }
      polyPath(g, [[px - pw / 2, y], [px, y - ph], [px + pw / 2, y]]); inkLine(g, s);
      g.strokeStyle = 'rgba(18,23,15,.6)'; g.lineWidth = Math.max(1, s); g.beginPath(); g.moveTo(px, y - ph); g.lineTo(px + pw * .08, y - ph * .5); g.lineTo(px - pw * .02, y - ph * .22); g.stroke();
    };
    peak(x + w * .3, w * .6, h * .62, false); peak(x, w, h, m >= 1);
  }

  function paintScene(g, sc, L, W, H, seed) {
    const X = u => L.sx + u * L.sw, Y = v => L.sy + v * L.sh, s = L.s, sky = OPS[sc.op].sky, P = sc.poly.map(p => [X(p[0]), Y(p[1])]);
    // sky
    const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, sky.a); gr.addColorStop(.42, sky.b); gr.addColorStop(.78, sky.c); gr.addColorStop(1, sky.b); g.fillStyle = gr; g.fillRect(0, 0, W, H);
    if (sky.stars) for (let i = 0; i < 46; i++) { g.fillStyle = `rgba(255,255,255,${.3 + hash(i, 5, seed) * .6})`; g.fillRect(hash(i, 1, seed) * W, hash(i, 2, seed) * H * .34, 1.4, 1.4); }
    const sx = sky.sun[0] * W, sy = sky.sun[1] * H * .55;
    puff(g, sx, sy, W * .7, sky.sunc, .55); g.fillStyle = `rgba(${sky.sunc},.95)`; g.beginPath(); g.arc(sx, sy, 20, 0, TAU); g.fill();
    [[.66, 'rgba(18,22,44,.42)', .9], [.74, 'rgba(10,14,30,.55)', 1.5]].forEach(([yy, col, ph], li) => {   // far mountain ridges
      g.fillStyle = col; g.beginPath(); g.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) g.lineTo(x, H * yy - (hash(x / 20, li + 7, seed) * .5 + .5 * Math.abs(Math.sin(x / (60 * ph) + li))) * H * .09); g.lineTo(W, H); g.fill();
    });
    // the floating island: the rock underneath, then the soil lip, then the top
    const left = Math.min(...P.map(p => p[0])), right = Math.max(...P.map(p => p[0]));
    const lowerY = x => { let m = -1e9; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; if (x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0]) && a[0] !== b[0]) m = Math.max(m, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])); } return m; };
    const base = [], under = [], M = 24;
    for (let i = 0; i <= M; i++) { const t = i / M, x = left + 1 + t * (right - left - 2), y0 = lowerY(x); const yy = y0 > -1e8 ? y0 + L.th : Y(.9); base.push([x, yy]); under.push([x, yy + L.depth * Math.pow(Math.sin(Math.PI * t), .85) * (.5 + .5 * hash(i, sc.op, 5)) * (i === 0 || i === M ? 0 : 1)]); }
    const rg = g.createLinearGradient(0, L.sy + L.sh, 0, L.sy + L.sh + L.depth); rg.addColorStop(0, '#6d5b49'); rg.addColorStop(1, '#241c18');
    g.beginPath(); base.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); for (let i = M; i >= 0; i--) g.lineTo(under[i][0], under[i][1]); g.closePath(); g.fillStyle = rg; g.fill();
    g.save(); g.clip(); for (let i = 1; i < M; i += 2) { g.fillStyle = 'rgba(8,6,4,.28)'; polyPath(g, [base[i], base[i + 1], under[i + 1], under[i]]); g.fill(); }   // darker facets of rock
    g.strokeStyle = 'rgba(10,8,6,.55)'; g.lineWidth = Math.max(1, s); for (let k = 1; k <= 3; k++) { g.beginPath(); under.forEach((p, i) => { const yy = base[i][1] + (p[1] - base[i][1]) * k / 4 + Math.sin(i * 1.7 + k) * 3; i ? g.lineTo(p[0], yy) : g.moveTo(p[0], yy); }); g.stroke(); }
    g.fillStyle = 'rgba(255,214,160,.2)'; polyPath(g, [base[1], base[4], under[4], under[1]]); g.fill(); g.restore();   // rim light on the left-hand rock
    g.beginPath(); under.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); inkLine(g, s * 1.3);
    for (let i = 0; i < 7; i++) { const dx = left + (right - left) * (.08 + .84 * hash(i, 11, seed)), dy = L.sy + L.sh + L.depth * (.2 + .75 * hash(i, 12, seed)), r = (2 + 4 * hash(i, 13, seed)) * s; if (under[Math.round((dx - left) / (right - left) * M)] && dy > under[Math.round((dx - left) / (right - left) * M)][1] + 4) { g.fillStyle = '#3a2f27'; polyPath(g, [[dx - r, dy], [dx - r * .2, dy - r], [dx + r, dy - r * .3], [dx + r * .5, dy + r]]); g.fill(); inkLine(g, s * .8); } }   // loose rubble floating below
    const path = () => { polyPath(g, P); };
    for (let d = L.th; d >= 1; d--) { g.save(); g.translate(0, d); path(); g.fillStyle = d > L.th * .5 ? '#3c3224' : '#5b4c36'; g.fill(); g.restore(); }
    path(); g.fillStyle = '#6f8a46'; g.fill();
    g.save(); path(); g.clip();
    const lg = g.createLinearGradient(L.sx, L.sy, L.sx + L.sw, L.sy + L.sh); lg.addColorStop(0, 'rgba(255,236,170,.30)'); lg.addColorStop(.5, 'rgba(255,236,170,0)'); lg.addColorStop(1, 'rgba(8,16,10,.38)'); g.fillStyle = lg; g.fillRect(L.sx, L.sy, L.sw, L.sh);
    sc.patches.forEach((p, i) => { g.fillStyle = i % 2 ? 'rgba(160,190,90,.30)' : 'rgba(30,48,22,.22)'; oval(g, X(p.u), Y(p.v), p.rx * L.sw, p.ry * L.sh); g.fill(); });
    g.strokeStyle = 'rgba(220,255,200,.07)'; g.lineWidth = 1; for (let x = L.sx; x < L.sx + L.sw; x += 38) { g.beginPath(); g.moveTo(x, L.sy); g.lineTo(x, L.sy + L.sh); g.stroke(); } for (let y = L.sy; y < L.sy + L.sh; y += 38) { g.beginPath(); g.moveTo(L.sx, y); g.lineTo(L.sx + L.sw, y); g.stroke(); }   // tactical grid
    sc.lakes.forEach(l => {
      g.fillStyle = '#8a7e54'; oval(g, X(l.u), Y(l.v), l.rx * L.sw + 4 * s, l.ry * L.sh + 3.4 * s); g.fill(); inkLine(g, s);
      g.fillStyle = '#1d5a72'; oval(g, X(l.u), Y(l.v), l.rx * L.sw, l.ry * L.sh); g.fill(); g.fillStyle = '#12405a'; g.beginPath(); g.ellipse(X(l.u) + 1.5 * s, Y(l.v) + l.ry * L.sh * .2, l.rx * L.sw * .92, l.ry * L.sh * .72, 0, 0, Math.PI); g.fill();
      g.fillStyle = '#6cb7c9'; g.beginPath(); g.ellipse(X(l.u) - l.rx * L.sw * .2, Y(l.v) - l.ry * L.sh * .3, l.rx * L.sw * .45, l.ry * L.sh * .16, -.2, 0, TAU); g.fill(); inkLine(g, s * .7);
    });
    sc.rivers.forEach(r => {
      const pts = r.pts.map(p => [X(p[0]), Y(p[1])]); g.lineCap = g.lineJoin = 'round';
      [[INK, 12.5 * r.w], ['#8a7e54', 10.5 * r.w], ['#1d5a72', 7 * r.w], ['#5aa8bc', 1.8 * r.w]].forEach(([c, w], i) => { g.beginPath(); smooth(g, pts); g.strokeStyle = c; g.lineWidth = w * s; if (i === 3) g.setLineDash([7 * s, 9 * s]); g.stroke(); g.setLineDash([]); });
    });
    sc.fields.forEach(f => drawField(g, f, X, Y, L.sw, L.sh, s));
    g.lineCap = g.lineJoin = 'round';
    [['#3a2e1c', 8.4 * s], ['#b9a36e', 5.8 * s]].forEach(([c, w]) => { g.strokeStyle = c; g.lineWidth = w; sc.legs.forEach(leg => { g.beginPath(); leg.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); g.stroke(); }); });   // dirt roads
    g.strokeStyle = 'rgba(70,52,28,.55)'; g.lineWidth = Math.max(1, s * .9); g.setLineDash([6 * s, 5 * s]); sc.legs.forEach(leg => { g.beginPath(); leg.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); g.stroke(); }); g.setLineDash([]);   // tyre tracks
    sc.nodes.forEach(nd => {   // a concrete pad with a ring of sandbags under every territory
      const x = X(nd.u), y = Y(nd.v); g.fillStyle = 'rgba(12,22,8,.35)'; oval(g, x + 3 * s, y + 4 * s, 22 * s, 11 * s); g.fill();
      g.fillStyle = '#8f8878'; oval(g, x, y + 2 * s, 21 * s, 10 * s); g.fill(); inkLine(g, s); g.fillStyle = '#6f695b'; oval(g, x, y + 3 * s, 21 * s, 10 * s); g.beginPath(); g.ellipse(x, y + 3 * s, 21 * s, 10 * s, 0, 0, Math.PI); g.fill();
      g.fillStyle = '#a39c8a'; oval(g, x, y + 1 * s, 16 * s, 7.4 * s); g.fill(); g.strokeStyle = '#c9a54a'; g.lineWidth = Math.max(1, s); g.setLineDash([4 * s, 4 * s]); g.stroke(); g.setLineDash([]);
    });
    const items = [];
    sc.mts.forEach(m => items.push([m.v, () => drawMt(g, X(m.u), Y(m.v), s, m.s)]));
    sc.pines.forEach(p => items.push([p.v, () => drawPine(g, X(p.u), Y(p.v), s * p.s)]));
    sc.trees.forEach(p => items.push([p.v, () => drawTree(g, X(p.u), Y(p.v), s * p.s, p.k)]));
    sc.houses.forEach(p => items.push([p.v + (p.c === 'helipad' ? -.2 : 0), () => BUILD[p.c](g, X(p.u), Y(p.v), s * 1.05)]));
    items.sort((a, b) => a[0] - b[0]).forEach(it => it[1]());   // lower ones in front
    g.restore();
    path(); g.strokeStyle = INK; g.lineWidth = 2.2; g.lineJoin = 'round'; g.stroke();
    g.save(); path(); g.clip(); g.strokeStyle = 'rgba(255,238,180,.55)'; g.lineWidth = 2.6; path(); g.stroke(); g.restore();   // rim light along the top edge
    for (let i = 0; i < 6; i++) puff(g, W * (.05 + .18 * i + hash(i, 21, seed) * .08), H * (.9 + .05 * hash(i, 22, seed)), W * .32, '255,236,222', .55);   // low cloud in front of the island
  }

  // ---------- the live map
  function tileLayout(W, H) {
    const top = Math.round(H * .14), sh = Math.round(H * .56), th = clamp(H * .014, 6, 10), depth = Math.round(H * .2), sx = 14, sw = W - 28;
    return { sx, sy: top, sw, sh, th, depth, s: clamp(Math.min(sw / 300, sh / 250), .85, 1.6) };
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
  function banner(g, x, y, t, rgb, z, still) {   // a war banner on a pole planted at (x, y); the cloth waves in the wind and has a dark band across it
    const Hh = 34 * z, Wd = 24 * z, Hd = 14 * z, N = 12;
    g.strokeStyle = INK; g.lineWidth = 3.4; g.lineCap = 'round'; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - Hh - 2); g.stroke(); g.strokeStyle = '#c9ced2'; g.lineWidth = 1.6; g.stroke();
    g.fillStyle = '#ffd34d'; g.beginPath(); g.moveTo(x, y - Hh - 8); g.lineTo(x + 2.6, y - Hh - 2); g.lineTo(x - 2.6, y - Hh - 2); g.closePath(); g.fill();
    const top = [], bot = [];
    for (let i = 0; i <= N; i++) {
      const u = i / N, wv = (still ? Math.sin(u * 2.4) * 1.4 * u : Math.sin(t * 5.2 - u * 5.4) * (1.4 + 4.6 * u) + Math.sin(t * 9.1 - u * 9.5) * u) * z;
      top.push([x + 1.5 + u * Wd, y - Hh + wv + u]); bot.push([x + 1.5 + u * Wd * .96, y - Hh + Hd + wv + u * .5 - u * 3]);
    }
    for (let i = 0; i < N; i++) {
      const u = i / N, band = u > .36 && u < .56, f = clamp(.88 + (top[i + 1][1] - top[i][1]) * .14, .6, 1.2) * (band ? .42 : 1);
      g.fillStyle = `rgb(${Math.min(255, rgb[0] * f) | 0},${Math.min(255, rgb[1] * f) | 0},${Math.min(255, rgb[2] * f) | 0})`;
      g.beginPath(); g.moveTo(top[i][0], top[i][1]); g.lineTo(top[i + 1][0], top[i + 1][1]); g.lineTo(bot[i + 1][0], bot[i + 1][1]); g.lineTo(bot[i][0], bot[i][1]); g.closePath(); g.fill(); g.strokeStyle = g.fillStyle; g.lineWidth = .6; g.stroke();
    }
    g.strokeStyle = INK; g.lineWidth = 1.3; g.beginPath(); top.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); for (let i = N; i >= 0; i--) g.lineTo(bot[i][0], bot[i][1]); g.closePath(); g.stroke();
  }
  const CRIMSON = [176, 32, 44], GOLD = [255, 201, 40], DIM = [120, 128, 140];
  function tracked(g, px) { if ('letterSpacing' in g) g.letterSpacing = px + 'px'; }
  const oct = (g, x, y, r) => { g.beginPath(); for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + i * Math.PI / 4; i ? g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r) : g.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } g.closePath(); };
  const slant = (g, x, y, w, h, k) => { g.beginPath(); g.moveTo(x + k, y); g.lineTo(x + w, y); g.lineTo(x + w - k, y + h); g.lineTo(x, y + h); g.closePath(); };

  // one operation drawn at the current translation: the painted island, then what changes (road progress, smoke, padlock, territories)
  function drawOp(S, op, dx, t) {
    const { ctx, W, H, V, scenes, lay: L, opts: o } = S, sc = scenes[op], total = o.total, last = total - 1, open = isOpen(op, total, o.cleared), [a, b] = opRange(op, total);
    if (!S.bmp[op]) { const c = document.createElement('canvas'); c.width = Math.round(W * V.dpr); c.height = Math.round(H * V.dpr); const g = c.getContext('2d'); g.scale(V.dpr, V.dpr); paintScene(g, sc, L, W, H, S.seed); S.bmp[op] = c; }
    ctx.drawImage(S.bmp[op], 0, 0, W, H);
    const PX = p => [L.sx + p[0] * L.sw, L.sy + p[1] * L.sh], z = clamp(L.s, .85, 1.25), active = Math.abs(dx) < W * .5;
    sc.legs.forEach((leg, i) => {   // road progress: a bright line over the stretches already taken, a marching amber line to the contested territory
      const k1 = a + i + 1; if (k1 > o.cleared) return;
      ctx.beginPath(); leg.forEach((p, j) => { const q = PX(p); j ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (k1 < o.cleared) { ctx.setLineDash([]); ctx.strokeStyle = 'rgba(120,255,170,.85)'; ctx.lineWidth = 2.2 * z; } else { ctx.setLineDash([6, 6]); ctx.lineDashOffset = -t * 16; ctx.strokeStyle = '#ffb02e'; ctx.lineWidth = 2.6 * z; }
      ctx.stroke();
    });
    ctx.setLineDash([]); ctx.lineDashOffset = 0;
    sc.smoke.forEach((sm, i) => {   // smoke columns rising and thinning
      const x = L.sx + sm.u * L.sw, y = L.sy + sm.v * L.sh - 10 * z;
      for (let j = 0; j < 7; j++) { const ph = ((t * .22 + j / 7 + i * .37) % 1), r = (3 + ph * 11) * z; puff(ctx, x + Math.sin(ph * 5 + j) * 4 * z + ph * 10 * z, y - ph * 44 * z, r * 1.6, '48,48,54', .7 * (1 - ph)); }
    });
    if (!open) { ctx.save(); polyPath(ctx, sc.poly.map(PX)); ctx.clip(); ctx.fillStyle = 'rgba(8,14,32,.44)'; ctx.fillRect(0, 0, W, H); ctx.restore(); }
    if (!open) {
      const q = PX(sc.lockAt), sz = clamp(L.sw * .2, 34, 54); if (active) S.locks.push({ op });
      puff(ctx, q[0], q[1], sz * 1.5, '255,176,46', .35); ctx.fillStyle = 'rgba(0,0,0,.3)'; oval(ctx, q[0] + 2, q[1] + sz * .55, sz * .62, sz * .17); ctx.fill();
      padlock(ctx, q[0], q[1], sz, '#9aa4b0', '#1a212a', '#ffb02e');
    }
    // territories
    const nodes = sc.nodes.map(nd => { const q = PX([nd.u, nd.v]); return { k: nd.k, x: q[0], y: q[1] }; }).sort((p, q) => p.y - q.y);
    nodes.forEach(nd => {
      const { k, x, y } = nd, st = k < o.cleared ? 'done' : k === o.cleared ? 'open' : 'lock', r = (k === last ? 15 : 13) * z, ring = st === 'done' ? '#6fe39a' : st === 'open' ? '#ffb02e' : '#7d8794';
      if (active) S.hits.push({ k, x: x + dx, y });
      if (st === 'done') puff(ctx, x, y, r * 2.4, '90,255,160', .28);
      if (st === 'open') {
        const p = (t * .8) % 1, R = r + 5 + p * 9; puff(ctx, x, y, r * 2.8, '255,176,46', .3 + .15 * Math.sin(t * 5));
        ctx.strokeStyle = `rgba(255,190,70,${.95 - p * .6})`; ctx.lineWidth = 2.2; ctx.lineCap = 'butt'; const cl = 6 * z;   // targeting brackets that close in
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sy]) => { ctx.beginPath(); ctx.moveTo(x + sx * R, y + sy * (R - cl)); ctx.lineTo(x + sx * R, y + sy * R); ctx.lineTo(x + sx * (R - cl), y + sy * R); ctx.stroke(); });
      }
      if (k === o.sel) { ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.2; ctx.setLineDash([3, 3]); oct(ctx, x, y, r + 7); ctx.stroke(); ctx.setLineDash([]); }
      if (S.focus === k && S.focused) { ctx.strokeStyle = '#7fe0ff'; ctx.lineWidth = 2; oct(ctx, x, y, r + 10); ctx.stroke(); }
      ctx.fillStyle = 'rgba(0,0,0,.35)'; oct(ctx, x + 2, y + 3, r); ctx.fill();
      ctx.fillStyle = st === 'lock' ? '#3a424c' : '#202833'; oct(ctx, x, y, r); ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 2.6; ctx.stroke();
      ctx.fillStyle = st === 'lock' ? '#505a66' : '#2f3c4c'; oct(ctx, x, y, r - 3.2); ctx.fill(); ctx.strokeStyle = ring; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,.14)'; ctx.beginPath(); ctx.arc(x - r * .3, y - r * .45, r * .3, 0, TAU); ctx.fill();
      ctx.fillStyle = st === 'done' ? '#a8ffc8' : st === 'open' ? '#ffd27a' : '#98a4b2'; ctx.font = `700 ${Math.round(13.5 * z)}px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; tracked(ctx, 0); ctx.fillText(String(k + 1), x, y + 1);
      if (st === 'done') banner(ctx, x - r * .55, y - r, t + k * 1.7, k === last ? GOLD : CRIMSON, z, !S.anim);
      else if (k === last) banner(ctx, x - r * .55, y - r, 0, DIM, z, true);   // the target banner hangs grey until the target is taken
      if (st === 'lock') padlock(ctx, x + r * .95, y - r * .95, 11 * z, '#c3ccd6', '#1a212a', '#ffb02e');
      // name plate
      const nm = String(o.names[k] || 'Territory').toUpperCase(), usd = o.usd && o.usd[k] != null ? '$' + Number(o.usd[k]).toLocaleString('en-US') : '';
      ctx.font = `700 11.5px ${HEAD}`; tracked(ctx, 1.2); ctx.textBaseline = 'alphabetic'; const wd = Math.max(ctx.measureText(nm).width, 40) + 18, ph = usd ? 27 : 17;
      const px = clamp(x - wd / 2, 8, W - 8 - wd), py = y + r + 9 + ph > L.sy + L.sh + 10 ? y - r - 12 - ph : y + r + 9;
      ctx.fillStyle = 'rgba(8,12,18,.82)'; slant(ctx, px, py, wd, ph, 6); ctx.fill(); ctx.strokeStyle = ring; ctx.lineWidth = 1.3; ctx.stroke();
      ctx.textAlign = 'center'; ctx.fillStyle = st === 'lock' ? '#a2adba' : '#eef4fa'; ctx.fillText(nm, px + wd / 2, py + 12.5);
      if (usd) { tracked(ctx, 0); ctx.font = `500 9.5px ${MONO}`; ctx.fillStyle = st === 'lock' ? '#8b97a4' : '#ffc860'; ctx.fillText(usd, px + wd / 2, py + 23.5); }
    });
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; tracked(ctx, 0);
  }

  function render(S, ts) {
    const { ctx, W, H, V, opts: o } = S, t = S.anim ? ts / 1000 : 0, total = o.total, pos = S.pos;
    ctx.setTransform(V.dpr, 0, 0, V.dpr, 0, 0); ctx.fillStyle = '#080b12'; ctx.fillRect(0, 0, W, H);
    S.hits = []; S.locks = [];
    for (let op = 0; op < NOPS; op++) { const dx = (op - pos) * W; if (Math.abs(dx) >= W) continue; ctx.save(); ctx.translate(dx, 0); drawOp(S, op, dx, t); ctx.restore(); }
    const cur = clamp(Math.round(pos), 0, NOPS - 1), sky = OPS[cur].sky;
    if (S.anim) for (let i = 0; i < 3; i++) { const cx = ((t * (9 + i * 4) + i * W * .45) % (W + 360)) - 180, cy = H * (.56 + i * .13); puff(ctx, cx, cy, 150, '255,245,235', .16); puff(ctx, cx + 70, cy + 8, 110, '255,245,235', .12); }   // drifting cloud
    ctx.save(); ctx.globalCompositeOperation = 'lighter'; const sx = sky.sun[0] * W, sy = sky.sun[1] * H * .55;   // light shafts from the sun
    for (let i = 0; i < 4; i++) { const a = 1.2 + i * .28 + .04 * Math.sin(t * .6 + i), w = .05; ctx.fillStyle = `rgba(${sky.sunc},${.05 + .02 * Math.sin(t + i)})`; ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + Math.cos(a - w) * H * 1.3, sy + Math.sin(a - w) * H * 1.3); ctx.lineTo(sx + Math.cos(a + w) * H * 1.3, sy + Math.sin(a + w) * H * 1.3); ctx.fill(); }
    ctx.restore();
    const vg = ctx.createRadialGradient(W / 2, H * .5, Math.min(W, H) * .35, W / 2, H * .5, Math.max(W, H) * .78); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.4)'); ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);   // vignette
    // HUD: operation tabs along the top
    S.tabs = []; const gap = 4, tw = (W - 24 - gap * (NOPS - 1)) / NOPS;
    ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'miter';
    OPS.forEach((op, i) => {
      const x = 12 + i * (tw + gap), y = 8, h = 25, on = i === cur, open = isOpen(i, total, o.cleared), [a, b] = opRange(i, total), got = Math.max(0, Math.min(b, o.cleared) - a);
      S.tabs.push({ op: i, x1: x, y1: y, x2: x + tw, y2: y + h });
      ctx.fillStyle = on ? '#ffb02e' : 'rgba(8,12,18,.78)'; slant(ctx, x, y, tw, h, 7); ctx.fill(); ctx.strokeStyle = on ? '#fff0c0' : open ? '#6a7c90' : '#3d4652'; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.font = `700 11px ${HEAD}`; tracked(ctx, 1); ctx.textAlign = 'center'; ctx.fillStyle = on ? '#10151c' : open ? '#c9d6e4' : '#6f7c8a'; ctx.fillText(op.name.toUpperCase(), x + tw / 2 - (open ? 0 : 5), y + 12);
      tracked(ctx, 0); ctx.font = `500 8px ${MONO}`; ctx.fillStyle = on ? '#3a2a08' : open ? (got === b - a ? '#8fffb4' : '#ffc860') : '#6f7c8a'; ctx.fillText(open ? (got === b - a ? 'SECURED' : `${got}/${b - a}`) : 'LOCKED', x + tw / 2, y + 22);
      if (!open) padlock(ctx, x + tw - 14, y + 10, 8, '#8f9aa6', '#10151c', '#ffb02e');
    });
    ctx.textAlign = 'left';
    const act = scenesInfo(o, cur), ys = H - 12;   // bottom line
    ctx.fillStyle = 'rgba(6,9,14,.7)'; ctx.fillRect(0, H - 26, W, 26); ctx.strokeStyle = 'rgba(255,176,46,.55)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, H - 26.5); ctx.lineTo(W, H - 26.5); ctx.stroke();
    ctx.font = `500 9.5px ${MONO}`; ctx.fillStyle = act.open ? '#dfe9f3' : '#ffc860'; ctx.fillText(act.line.slice(0, Math.floor((W - 90) / 5.6)), 12, ys); ctx.textAlign = 'right'; ctx.fillStyle = '#ffc860'; ctx.fillText(`${o.cleared}/${total} TAKEN`, W - 12, ys); ctx.textAlign = 'left';
    ctx.strokeStyle = 'rgba(255,176,46,.8)'; ctx.lineWidth = 2; [[8, 40, 1, 1], [W - 8, 40, -1, 1], [8, H - 32, 1, -1], [W - 8, H - 32, -1, -1]].forEach(([x, y, sx2, sy2]) => { ctx.beginPath(); ctx.moveTo(x, y + sy2 * 14); ctx.lineTo(x, y); ctx.lineTo(x + sx2 * 14, y); ctx.stroke(); });   // corner brackets
    if (S.flash && performance.now() - S.flash.t0 < 900) { ctx.fillStyle = `rgba(255,255,255,${.18 * (1 - (performance.now() - S.flash.t0) / 900)})`; ctx.fillRect(0, 0, W, H); }
  }
  function scenesInfo(o, cur) {
    const total = o.total, open = isOpen(cur, total, o.cleared), prev = OPS[cur - 1] ? OPS[cur - 1].name.toUpperCase() : '';
    return { open, line: !open ? `OPERATION ${OPS[cur].name.toUpperCase()} LOCKED \u00b7 TAKE OPERATION ${prev} FIRST` : o.cleared < total ? `NEXT WAYPOINT: ${o.cleared + 1} \u00b7 ${String(o.names[o.cleared] || '').toUpperCase()}` : 'ALL TERRITORIES CONQUERED' };
  }

  let scenes = null, sceneTotal = 0, live = null, pendingOp = null, lastOp = null, lastSel = null;
  function loadSeed() {
    let s = null; try { s = parseInt(localStorage.getItem(SEED_KEY), 10); } catch (e) { /* storage blocked */ }
    if (!Number.isFinite(s) || !s) { s = (Math.random() * 2147483000 | 0) + 1; try { localStorage.setItem(SEED_KEY, String(s)); } catch (e) { /* storage blocked */ } }
    return s;
  }
  function getScenes(total) { if (!scenes || sceneTotal !== total) { scenes = makeScenes(loadSeed(), total); sceneTotal = total; } return scenes; }
  function destroy() { if (!live) return; const S = live; live = null; S.dead = true; cancelAnimationFrame(S.raf); if (S.ro) S.ro.disconnect(); if (S.io) S.io.disconnect(); }
  function showOp(S, op, instant) { S.cur = clamp(op, 0, NOPS - 1); lastOp = S.cur; if (instant) S.pos = S.cur; S.flash = instant ? null : { t0: performance.now() }; S.dirty = true; }
  function mount(canvas, opts) {
    destroy();
    const ctx = canvas.getContext('2d'), sc = getScenes(opts.total), reduce = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    const S = { canvas, ctx, scenes: sc, seed: loadSeed(), opts, W: 0, H: 0, V: { dpr: 1 }, lay: null, bmp: [], hits: [], locks: [], tabs: [], dirty: true, lastDraw: 0, anim: !reduce, onscreen: true, dead: false, cur: 0, pos: 0, drag: null, focus: clamp(opts.sel == null ? 0 : opts.sel, 0, opts.total - 1), focused: false, flash: null };
    live = S;
    const want = pendingOp != null ? pendingOp : (lastSel === opts.sel && lastOp != null ? lastOp : sessionOf(clamp(opts.sel == null ? opts.cleared : opts.sel, 0, opts.total - 1), opts.total));
    pendingOp = null; lastSel = opts.sel; showOp(S, want, true);
    const fit = () => {
      const r = canvas.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1); S.W = Math.max(240, r.width); S.H = Math.max(360, r.height);
      canvas.width = Math.round(S.W * dpr); canvas.height = Math.round(S.H * dpr); S.V = { dpr }; S.lay = tileLayout(S.W, S.H); S.bmp = []; S.dirty = true;
    };
    fit(); if (window.ResizeObserver) { S.ro = new ResizeObserver(fit); S.ro.observe(canvas); }
    if (window.IntersectionObserver) { S.io = new IntersectionObserver(es => { S.onscreen = es[es.length - 1].isIntersecting; S.dirty = true; }); S.io.observe(canvas); }
    const pos = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const tap = (x, y) => {   // a tab, then the nearest territory under the finger, then a padlocked island
      const tb = S.tabs.find(q => x >= q.x1 && x <= q.x2 && y >= q.y1 && y <= q.y2); if (tb) { showOp(S, tb.op, false); return; }
      let best = null, bd = 1e9; for (const h of S.hits) { const d = Math.max(Math.abs(x - h.x), Math.abs(y - h.y)); if (d <= 30 && d < bd) { bd = d; best = h; } }
      if (best) { S.focus = best.k; if (S.opts.onPick) S.opts.onPick(best.k); return; }
      if (S.locks.length && S.opts.onLocked) S.opts.onLocked(S.locks[0].op);
    };
    canvas.addEventListener('pointerdown', e => {
      if (e.button > 0 || S.drag) return; try { canvas.setPointerCapture(e.pointerId); } catch (er) { /* synthetic pointer */ }
      const [x, y] = pos(e); S.drag = { id: e.pointerId, x0: x, y0: y, p0: S.pos, t0: performance.now(), moved: false }; canvas.focus({ preventScroll: true });
    });
    canvas.addEventListener('pointermove', e => {   // swiping sideways drags the islands with the finger
      const d = S.drag; if (!d || d.id !== e.pointerId) return; const [x] = pos(e);
      if (!d.moved && Math.abs(x - d.x0) < 8) return; d.moved = true; S.pos = clamp(d.p0 - (x - d.x0) / S.W, 0, NOPS - 1); S.dirty = true;
    });
    const up = e => {
      const d = S.drag; if (!d || d.id !== e.pointerId) return; S.drag = null;
      if (e.type === 'pointercancel') { showOp(S, Math.round(S.pos), false); return; }
      if (!d.moved) { const [x, y] = pos(e); if (performance.now() - d.t0 < 700) tap(x, y); return; }
      const dp = S.pos - d.p0; showOp(S, dp > .16 ? Math.ceil(d.p0 + .01) : dp < -.16 ? Math.floor(d.p0 - .01) : Math.round(d.p0), false);
    };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('focus', () => { S.focused = true; S.dirty = true; }); canvas.addEventListener('blur', () => { S.focused = false; S.dirty = true; });
    canvas.addEventListener('keydown', e => {   // left / right change operation, up / down move between territories, Enter picks one
      const n = S.opts.total;
      if (e.key === 'ArrowRight') { e.preventDefault(); showOp(S, S.cur + 1, false); S.focus = opRange(S.cur, n)[0]; }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); showOp(S, S.cur - 1, false); S.focus = opRange(S.cur, n)[0]; }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const [a, b] = opRange(S.cur, n); S.focus = clamp(S.focus, a, b - 1) + (e.key === 'ArrowDown' ? 1 : -1); if (S.focus >= b) S.focus = a; if (S.focus < a) S.focus = b - 1; S.dirty = true; }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (S.opts.onPick) S.opts.onPick(clamp(S.focus, ...opRange(S.cur, n).map((v, i) => v - i))); }
    });
    let lastTs = 0;
    const loop = ts => {
      if (S.dead) return;
      if (!canvas.isConnected) { destroy(); return; }
      S.raf = requestAnimationFrame(loop);
      if (document.hidden || !S.onscreen) return;
      const dt = Math.min(.05, (ts - (lastTs || ts)) / 1000); lastTs = ts; let moving = false;
      if (!S.drag && Math.abs(S.cur - S.pos) > .001) { S.pos += (S.cur - S.pos) * Math.min(1, dt * 11); if (Math.abs(S.cur - S.pos) < .002) S.pos = S.cur; moving = true; }
      if (moving || S.dirty || (S.anim && ts - S.lastDraw > 30)) { render(S, ts); S.lastDraw = ts; S.dirty = false; }
    };
    S.raf = requestAnimationFrame(loop);
    return { destroy, focus: k => showOp(S, sessionOf(k, S.opts.total), false) };
  }
  function goto(k) { if (live) showOp(live, sessionOf(clamp(k, 0, live.opts.total - 1), live.opts.total), false); else pendingOp = sessionOf(k, sceneTotal || 15); }
  function reroll() { let s; do { s = (Math.random() * 2147483000 | 0) + 1; } while (!s); try { localStorage.setItem(SEED_KEY, String(s)); } catch (e) { /* storage blocked */ } scenes = null; pendingOp = null; lastOp = null; destroy(); }
  function remember(k) { pendingOp = sessionOf(k, sceneTotal || 15); }   // the next mount shows the operation of this territory first
  // for tests and previews: draw one frame of operation `cur` onto any 2d context, with no timers or events
  function snapshot(ctx, W, H, opts, seed, dpr = 1, cur = 0) {
    const S = { ctx, W, H, V: { dpr }, seed, scenes: makeScenes(seed, opts.total), lay: tileLayout(W, H), bmp: [], hits: [], locks: [], tabs: [], anim: false, opts, focus: 0, focused: false, flash: null, cur, pos: cur };
    render(S, 0); return S;
  }
  return { mount, goto, reroll, destroy, remember, SESSIONS, sessionOf, isOpen, opRange, test: { makeScene, makeScenes, tileLayout, snapshot, pip, BIOME, OPS } };
})();
