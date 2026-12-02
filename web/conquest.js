'use strict';
/* CONQUEST map (v0.61.0, LIBERATION): every territory is a walled, fortified fortress held by a foreign occupier; reaching its target LIBERATES it (the occupier's dark banners come down, the home banner goes up, the gate opens).
   The camera is low and oblique (the island is seen in perspective, near edge wide and tall, far edge narrow, so walls, towers and keeps are seen from the front like a strategy game), not a flat top-down view.
   ONE operation on screen at a time, drawn as a floating war-zone island in a realistic but anime-lit style (hill-shaded terrain, rendered rock, water and metal, volumetric cloud,
   warm rim light, bloom and lens flare, a dramatic sky per operation, drifting cloud and smoke, a military HUD with progress bars). The four operations are Falcon, Cobra, Raven and Titan, taken in that order; swipe sideways,
   tap a tab, or use the arrow keys to move between them. All territories of the operation shown are in view at once.
   - An operation stays padlocked until every territory of the one before it is conquered. A padlocked island still shows its land, roads and territories, darkened, with a padlock on it.
   - Each operation has its own landscape, base and sky (airfield meadow at dawn / river delta at dusk / mountain fortress in the cold / lake harbour under a red sky). The layout is random per seed.
   - Inside an operation a dirt road winds from each territory to the next, in the order they are taken.
   - A conquered territory flies a waving war banner; the contested one (next to take) pulses behind targeting brackets; a territory not yet open carries a small padlock.
   Public API: CQ.mount(canvas, { total, names, usd (each territory's USD target), bal (live USD balance or null), cleared, nx, sel, onPick(k), onLocked(op) }), CQ.setBalance(usd), CQ.goto(k), CQ.reroll(), CQ.destroy(), CQ.remember(k),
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
  const INK = '#12170f';   // used for the thin edge of markers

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
      let u = .18 + .64 * t + (R() - .5) * .05, v = (i % 2 ? .76 : .35) + (R() - .5) * .06;
      if (flip & 1) u = 1 - u; if (flip & 2) v = 1.06 - v;
      nodes.push({ k: first + i, u, v: clamp(v, .32, .8) });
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
    const placed = nodes.map(p => ({ u: p.u, v: p.v, r: .105 }));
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

  // ---------- painting: painterly realism with anime lighting (hill-shaded terrain, rendered rock and water, volumetric cloud, warm rim light, bloom)
  const sstep = t => t * t * (3 - 2 * t);
  function vnoise(x, y, sd) { const xi = Math.floor(x), yi = Math.floor(y), xf = sstep(x - xi), yf = sstep(y - yi), a = hash(xi, yi, sd), b = hash(xi + 1, yi, sd), c = hash(xi, yi + 1, sd), d = hash(xi + 1, yi + 1, sd); return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf; }
  const fbm = (x, y, sd) => vnoise(x, y, sd) * .5 + vnoise(x * 2.1, y * 2.1, sd + 1) * .27 + vnoise(x * 4.3, y * 4.3, sd + 2) * .15 + vnoise(x * 8.7, y * 8.7, sd + 3) * .08;
  const mix = (a, b, t) => a + (b - a) * t;
  function smooth(g, pts) {
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) g.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    g.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  }
  function oval(g, x, y, rx, ry) { g.beginPath(); g.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), 0, 0, TAU); }
  function polyPath(g, pts) { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); }
  function puff(g, x, y, r, col, a) { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, `rgba(${col},${a})`); gr.addColorStop(1, `rgba(${col},0)`); g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2); }
  const lin = (g, x0, y0, x1, y1, stops) => { const gr = g.createLinearGradient(x0, y0, x1, y1); stops.forEach(([o, c]) => gr.addColorStop(o, c)); return gr; };
  const thin = (g, s, a = .5) => { g.strokeStyle = `rgba(16,18,12,${a})`; g.lineWidth = Math.max(.8, .9 * s); g.lineJoin = 'round'; g.stroke(); };   // a soft dark edge line: the anime outline, kept light
  function softShadow(g, x, y, rx, ry, a = .4) {   // a soft cast shadow falling to the lower right
    g.save(); g.translate(x + rx * .3, y); g.scale(1, ry / rx); const gr = g.createRadialGradient(0, 0, 0, 0, 0, rx); gr.addColorStop(0, `rgba(10,16,8,${a})`); gr.addColorStop(.6, `rgba(10,16,8,${a * .6})`); gr.addColorStop(1, 'rgba(10,16,8,0)'); g.fillStyle = gr; g.beginPath(); g.arc(0, 0, rx, 0, TAU); g.fill(); g.restore();
  }
  const shadow = softShadow;
  // a block seen from the front and above, lit from the left: front face, shaded right face, light top face
  function box(g, x, y, w, h, d, front, side, top) {
    const dx = d * .75, dy = -d * .45, l = x - w / 2, r = x + w / 2;
    g.fillStyle = top; polyPath(g, [[l, y - h], [r, y - h], [r + dx, y - h + dy], [l + dx, y - h + dy]]); g.fill();
    g.fillStyle = side; polyPath(g, [[r, y], [r + dx, y + dy], [r + dx, y - h + dy], [r, y - h]]); g.fill();
    g.fillStyle = front; g.fillRect(l, y - h, w, h);
    g.strokeStyle = 'rgba(16,18,12,.5)'; g.lineWidth = 1; g.strokeRect(l, y - h, w, h); polyPath(g, [[r, y], [r + dx, y + dy], [r + dx, y - h + dy], [r, y - h]]); g.stroke();
  }
  function glow(g, x, y, r, col = '255,226,150', a = .5) { g.save(); g.globalCompositeOperation = 'lighter'; puff(g, x, y, r, col, a); g.restore(); }

  function drawField(g, f, fx, fy, w, h, s) {
    const cols = f.pal ? [['#4f8a48', '#6aa456'], ['#7fae5a', '#97bf68'], ['#3f7a50', '#5a9462']] : [['#b49a58', '#c8b06c'], ['#8c7a46', '#a08c56'], ['#6f9a48', '#86b055']], st = w / f.n;
    g.save(); g.translate(fx, fy); g.rotate(f.a); g.transform(1, 0, -.38, .8, 0, 0);
    for (let i = 0; i < f.n; i++) { const c = cols[(i + f.c) % 3]; g.fillStyle = lin(g, 0, -h / 2, 0, h / 2, [[0, c[1]], [1, c[0]]]); g.fillRect(-w / 2 + i * st, -h / 2, st + .6, h); }
    g.strokeStyle = 'rgba(20,24,10,.22)'; g.lineWidth = .7; g.beginPath(); for (let x = -w / 2; x < w / 2; x += 2.6) { g.moveTo(x, -h / 2); g.lineTo(x, h / 2); } g.stroke();   // crop rows
    g.strokeStyle = 'rgba(30,34,16,.55)'; g.lineWidth = 1; g.strokeRect(-w / 2, -h / 2, w, h); g.restore();
  }
  // military buildings and vehicles; (x, y) is the middle of the base on the ground, s the scale
  const BUILD = {
    bunker(g, x, y, s) {
      shadow(g, x, y, 15 * s, 4 * s, .5);
      box(g, x, y, 17 * s, 8 * s, 8 * s, lin(g, 0, y - 8 * s, 0, y, [[0, '#b0ad9e'], [1, '#8a877a']]), '#6b685d', '#c4c1b2');
      g.fillStyle = '#0c100c'; g.fillRect(x - 6 * s, y - 5.8 * s, 9 * s, 2.2 * s); g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(x - 6 * s, y - 3.8 * s, 9 * s, .8 * s);
      g.fillStyle = '#b3a477'; for (let i = 0; i < 5; i++) { oval(g, x - 12 * s + i * 3 * s, y + .5 * s - (i % 2) * s, 2.4 * s, 1.5 * s); g.fill(); thin(g, s * .7, .4); }   // sandbags
    },
    barracks(g, x, y, s) {
      shadow(g, x, y, 20 * s, 4.4 * s, .5);
      box(g, x, y, 26 * s, 9 * s, 9 * s, lin(g, x - 13 * s, 0, x + 13 * s, 0, [[0, '#8e9a74'], [1, '#6f7c5c']]), '#556048', '#a2ac8a');
      g.fillStyle = '#ffe9a3'; for (let i = 0; i < 4; i++) g.fillRect(x - 10.5 * s + i * 5.6 * s, y - 6.4 * s, 3 * s, 2.6 * s); glow(g, x - 1 * s, y - 5 * s, 20 * s, '255,214,120', .22);
      g.fillStyle = '#4a3a28'; g.fillRect(x + 8.5 * s, y - 5.2 * s, 3 * s, 5.2 * s); g.fillStyle = '#c8cdd0'; g.fillRect(x + 12 * s, y - 15 * s, .9 * s, 6 * s);
    },
    hangar(g, x, y, s) {
      shadow(g, x, y, 22 * s, 4.8 * s, .5);
      const arch = () => { g.beginPath(); g.moveTo(x - 14 * s, y); g.lineTo(x - 14 * s, y - 6 * s); g.quadraticCurveTo(x, y - 25 * s, x + 14 * s, y - 6 * s); g.lineTo(x + 14 * s, y); g.closePath(); };
      arch(); g.fillStyle = lin(g, x - 14 * s, 0, x + 14 * s, 0, [[0, '#b7bdc2'], [.55, '#8f979e'], [1, '#575f67']]); g.fill();
      g.save(); arch(); g.clip(); g.strokeStyle = 'rgba(20,26,32,.35)'; g.lineWidth = .9; for (let i = -6; i <= 6; i++) { g.beginPath(); g.moveTo(x + i * 2.3 * s, y - 24 * s); g.lineTo(x + i * 2.3 * s, y); g.stroke(); } g.restore();
      arch(); thin(g, s, .55); g.fillStyle = lin(g, 0, y - 9 * s, 0, y, [[0, '#0e1210'], [1, '#2c3328']]); g.fillRect(x - 7 * s, y - 9 * s, 12 * s, 9 * s); glow(g, x - 1 * s, y - 3 * s, 12 * s, '255,214,130', .22);
    },
    tower(g, x, y, s) {
      shadow(g, x, y, 10 * s, 2.8 * s, .45);
      g.strokeStyle = '#2d3128'; g.lineWidth = 2.2 * s; g.beginPath(); g.moveTo(x - 5.5 * s, y); g.lineTo(x - 3.4 * s, y - 15 * s); g.moveTo(x + 5.5 * s, y); g.lineTo(x + 3.4 * s, y - 15 * s); g.stroke();
      g.strokeStyle = '#9a9e8c'; g.lineWidth = 1 * s; g.beginPath(); g.moveTo(x - 5.5 * s, y); g.lineTo(x - 3.4 * s, y - 15 * s); g.moveTo(x + 5.5 * s, y); g.lineTo(x + 3.4 * s, y - 15 * s); g.moveTo(x - 4.9 * s, y - 5 * s); g.lineTo(x + 4.6 * s, y - 10 * s); g.moveTo(x + 4.9 * s, y - 5 * s); g.lineTo(x - 4.6 * s, y - 10 * s); g.stroke();
      box(g, x, y - 15 * s, 12 * s, 6 * s, 5 * s, '#707a5e', '#4a5340', '#8a9474'); g.fillStyle = '#ffeaa0'; g.fillRect(x - 4.6 * s, y - 19.6 * s, 9 * s, 2.4 * s);
      g.fillStyle = '#394132'; polyPath(g, [[x - 8 * s, y - 21 * s], [x + 1 * s, y - 26.5 * s], [x + 9 * s, y - 21 * s]]); g.fill(); thin(g, s);
      g.save(); g.globalCompositeOperation = 'lighter'; g.fillStyle = 'rgba(255,238,170,.16)'; polyPath(g, [[x + 4 * s, y - 18 * s], [x + 30 * s, y - 4 * s], [x + 26 * s, y + 3 * s]]); g.fill(); g.restore(); glow(g, x + 4 * s, y - 18 * s, 9 * s, '255,236,170', .6);   // searchlight beam
    },
    radar(g, x, y, s) {
      shadow(g, x, y, 11 * s, 3 * s, .45);
      box(g, x, y, 11 * s, 5 * s, 5 * s, '#7e8574', '#59604f', '#98a08a'); g.fillStyle = '#2d3128'; g.fillRect(x - .9 * s, y - 14 * s, 1.8 * s, 9 * s);
      g.save(); g.translate(x, y - 15 * s); g.rotate(-.55); const dish = lin(g, -9 * s, 0, 9 * s, 0, [[0, '#f0f3f4'], [.6, '#aab2b8'], [1, '#6f787f']]); g.fillStyle = dish; oval(g, 0, 0, 9.5 * s, 5 * s); g.fill(); thin(g, s, .5); g.strokeStyle = 'rgba(40,50,60,.35)'; g.lineWidth = .8; oval(g, 0, 0, 5.8 * s, 3 * s); g.stroke(); g.fillStyle = '#586068'; oval(g, 0, 0, 1.4 * s, .9 * s); g.fill(); g.restore();
      glow(g, x, y - 20 * s, 7 * s, '255,70,60', .55);
    },
    tank(g, x, y, s) {
      shadow(g, x, y, 17 * s, 3.6 * s, .55);
      g.fillStyle = '#1f241a'; g.fillRect(x - 11 * s, y - 3.6 * s, 22 * s, 3.8 * s); g.fillStyle = '#3a4130'; for (let i = 0; i < 6; i++) { g.beginPath(); g.arc(x - 8.5 * s + i * 3.4 * s, y - 1.7 * s, 1.5 * s, 0, TAU); g.fill(); }
      box(g, x, y - 3 * s, 19 * s, 4.6 * s, 6 * s, lin(g, 0, y - 8 * s, 0, y - 3 * s, [[0, '#7f8f58'], [1, '#5d6c40']]), '#44512f', '#93a46a');
      g.save(); g.beginPath(); g.rect(x - 10 * s, y - 8 * s, 20 * s, 6 * s); g.clip(); g.fillStyle = 'rgba(40,52,24,.55)'; oval(g, x - 5 * s, y - 5 * s, 4 * s, 1.5 * s); g.fill(); oval(g, x + 6 * s, y - 4 * s, 3 * s, 1.2 * s); g.fill(); g.restore();
      g.fillStyle = lin(g, x - 6 * s, 0, x + 6 * s, 0, [[0, '#a2b374'], [1, '#5c6b3e']]); oval(g, x - 1 * s, y - 10.5 * s, 6.4 * s, 3.8 * s); g.fill(); thin(g, s, .55);
      g.save(); g.translate(x + 4 * s, y - 11.5 * s); g.rotate(-.12); g.fillStyle = lin(g, 0, -1.4 * s, 0, 1.4 * s, [[0, '#8a9a64'], [1, '#3e4a2a']]); g.fillRect(0, -1.3 * s, 15 * s, 2.6 * s); g.fillStyle = '#20241a'; g.fillRect(13.6 * s, -1.7 * s, 2.2 * s, 3.4 * s); g.restore();
      g.fillStyle = '#4a5636'; oval(g, x - 3 * s, y - 12.4 * s, 1.8 * s, 1 * s); g.fill();
    },
    truck(g, x, y, s) {
      shadow(g, x, y, 14 * s, 3 * s, .5);
      box(g, x - 3 * s, y - 1.6 * s, 14 * s, 6 * s, 5 * s, '#6a7a4c', '#475431', '#8c9c6a'); g.fillStyle = 'rgba(210,205,170,.85)'; g.beginPath(); g.moveTo(x - 10 * s, y - 7.6 * s); g.quadraticCurveTo(x - 3 * s, y - 13 * s, x + 4 * s, y - 7.6 * s); g.closePath(); g.fill(); thin(g, s, .5);   // canvas cover
      box(g, x + 8 * s, y - 1.6 * s, 6.5 * s, 5.5 * s, 5 * s, '#58683c', '#3c4828', '#7a8a58'); g.fillStyle = 'rgba(160,210,230,.9)'; g.fillRect(x + 9.6 * s, y - 6.4 * s, 3.4 * s, 2.4 * s);
      g.fillStyle = '#14160f'; [-8, 0, 9].forEach(d => { g.beginPath(); g.arc(x + d * s, y - 1 * s, 2.1 * s, 0, TAU); g.fill(); });
    },
    fuel(g, x, y, s) {
      shadow(g, x, y, 15 * s, 3.4 * s, .5);
      [-6, 6].forEach(d => { const cx = x + d * s; g.fillStyle = lin(g, cx - 5 * s, 0, cx + 5 * s, 0, [[0, '#dfe3e6'], [.45, '#a4acb2'], [1, '#5b636b']]); g.fillRect(cx - 5 * s, y - 11 * s, 10 * s, 11 * s); g.fillStyle = 'rgba(190,60,48,.9)'; g.fillRect(cx - 5 * s, y - 6.4 * s, 10 * s, 2 * s); g.fillStyle = '#d5dade'; oval(g, cx, y - 11 * s, 5 * s, 2 * s); g.fill(); g.fillStyle = '#6a737b'; oval(g, cx, y, 5 * s, 2 * s); g.fill(); g.strokeStyle = 'rgba(16,18,12,.5)'; g.lineWidth = 1; g.strokeRect(cx - 5 * s, y - 11 * s, 10 * s, 11 * s); });
      g.strokeStyle = '#555c52'; g.lineWidth = 1.4 * s; g.beginPath(); g.moveTo(x - 6 * s, y - 2 * s); g.lineTo(x + 6 * s, y - 2 * s); g.stroke();
    },
    helipad(g, x, y, s) {
      softShadow(g, x + 2 * s, y + 1.5 * s, 16 * s, 6 * s, .4);
      g.fillStyle = lin(g, x - 14 * s, y, x + 14 * s, y, [[0, '#b6b4aa'], [1, '#7f7d74']]); oval(g, x, y, 14 * s, 5.8 * s); g.fill(); thin(g, s, .5);
      g.strokeStyle = 'rgba(245,247,248,.85)'; g.lineWidth = 1.2 * s; oval(g, x, y, 11 * s, 4.5 * s); g.stroke(); g.fillStyle = 'rgba(245,247,248,.9)'; g.font = `700 ${Math.round(8 * s)}px ${MONO}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('H', x, y + .5); g.textBaseline = 'alphabetic'; g.textAlign = 'left';
      g.fillStyle = lin(g, 0, y - 9 * s, 0, y - 2 * s, [[0, '#6c7a58'], [1, '#3e4834']]); oval(g, x, y - 5 * s, 6.4 * s, 3 * s); g.fill(); thin(g, s, .5); g.fillRect(x + 5 * s, y - 6 * s, 9 * s, 1.4 * s); g.fillStyle = 'rgba(235,240,244,.3)'; oval(g, x, y - 9 * s, 14 * s, 2.2 * s); g.fill();   // a helicopter, rotor blurred
    },
  };
  function drawTree(g, x, y, s, k, sd) {
    const r = (5.6 + k * 1.6) * s; softShadow(g, x, y, r * 1.15, r * .36, .45);
    g.fillStyle = '#4a3322'; g.fillRect(x - s, y - 4.6 * s, 2 * s, 5 * s);
    [[0, -.9, 1], [-.62, -.5, .74], [.64, -.5, .72], [.05, -1.6, .74]].forEach(([bx, by, sc]) => {
      const cx = x + bx * r, cy = y - 4.6 * s + by * r, rr = r * sc, gr = g.createRadialGradient(cx - rr * .35, cy - rr * .4, rr * .1, cx, cy, rr);
      gr.addColorStop(0, '#b4d26e'); gr.addColorStop(.45, '#5f9440'); gr.addColorStop(1, '#223e26'); g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, rr, 0, TAU); g.fill();
    });
    g.fillStyle = 'rgba(226,240,160,.5)'; for (let i = 0; i < 5; i++) g.fillRect(x - r * .8 + hash(i, sd, 4) * r * 1.2, y - 4.6 * s - r * (.4 + hash(i, sd, 5) * 1.3), 1.2, 1.2);
  }
  function drawPine(g, x, y, s) {
    softShadow(g, x, y, 7 * s, 2.2 * s, .45); g.fillStyle = '#41301f'; g.fillRect(x - .9 * s, y - 4 * s, 1.8 * s, 4.4 * s);
    for (let i = 0; i < 4; i++) {
      const by = y - 2.6 * s - i * 4.1 * s, hw = (6.6 - i * 1.2) * s, ht = 7.4 * s;
      g.fillStyle = lin(g, x - hw, 0, x + hw, 0, [[0, '#62a066'], [.45, '#2e6a46'], [1, '#0f2e1f']]); polyPath(g, [[x - hw, by], [x - hw * .42, by - ht * .34], [x - hw * .68, by - ht * .36], [x, by - ht], [x + hw * .68, by - ht * .36], [x + hw * .42, by - ht * .34], [x + hw, by]]); g.fill();
      g.strokeStyle = 'rgba(210,240,170,.35)'; g.lineWidth = .8; g.beginPath(); g.moveTo(x - hw, by); g.lineTo(x - hw * .68, by - ht * .36); g.lineTo(x, by - ht); g.stroke();
    }
  }
  function drawMt(g, x, y, s, m, sd) {
    const w = 46 * s * m, h = 42 * s * m; softShadow(g, x + w * .15, y, w * .7, h * .12, .5);
    const peak = (px, pw, ph, off, snow) => {
      const N = 10, lp = [], rp = [], j = (i, k) => (hash(i, off + k, Math.round(px)) - .5) * pw * .09 * (i > 0 && i < N ? 1 : 0);
      for (let i = 0; i <= N; i++) { const t = i / N; lp.push([px - pw / 2 * (1 - t) + j(i, 1), y - ph * Math.pow(t, .85)]); rp.push([px + pw / 2 * (1 - t) + j(i, 2) * .7, y - ph * Math.pow(t, .85)]); }
      const poly = lp.concat(rp.reverse());
      g.save(); polyPath(g, poly); g.clip();
      g.fillStyle = lin(g, px - pw / 2, 0, px + pw / 2, 0, [[0, '#c2b8a2'], [.42, '#938a78'], [.5, '#5c564c'], [1, '#34312c']]); g.fillRect(px - pw, y - ph - 4, pw * 2, ph + 8);
      for (let i = 0; i < 46; i++) { const sx2 = px - pw / 2 + hash(i, off, 7) * pw, sy2 = y - hash(i, off, 8) * ph, len = (3 + hash(i, off, 9) * 8) * s; g.strokeStyle = i % 3 ? 'rgba(24,20,16,.28)' : 'rgba(255,238,208,.2)'; g.lineWidth = Math.max(.8, s * .8); g.beginPath(); g.moveTo(sx2, sy2); g.lineTo(sx2 + (sx2 < px ? 1 : -1) * len * .35, sy2 + len * .6); g.stroke(); }   // rock strata and crags
      if (snow) { const top = y - ph, sl = ph * .5, sp = [[px - pw * .5, top + sl]]; for (let i = 0; i <= 8; i++) sp.push([px - pw * .26 + i * pw * .065, top + sl * (.55 + .45 * hash(i, off, 3))]); sp.push([px + pw * .5, top + sl]); sp.push([px, top - 2]);
        g.fillStyle = lin(g, px - pw / 2, 0, px + pw / 2, 0, [[0, '#ffffff'], [.5, '#dce8f2'], [1, '#8fa4be']]); polyPath(g, sp); g.fill(); }
      const hz = g.createLinearGradient(0, y - ph * .35, 0, y); hz.addColorStop(0, 'rgba(120,150,110,0)'); hz.addColorStop(1, 'rgba(100,130,92,.55)'); g.fillStyle = hz; g.fillRect(px - pw, y - ph * .35, pw * 2, ph * .35 + 2);
      g.restore();
      g.strokeStyle = 'rgba(255,236,190,.75)'; g.lineWidth = 1.3 * s; g.beginPath(); lp.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.stroke();   // warm rim light on the sunny ridge
      polyPath(g, poly); thin(g, s, .5);
    };
    peak(x + w * .3, w * .62, h * .66, 40, false); peak(x, w, h, 10, m >= 1);
  }

  const GROUND = { meadow: [[84, 120, 50], [126, 152, 68], [172, 170, 96]], delta: [[52, 108, 62], [84, 142, 72], [140, 160, 90]], peaks: [[58, 90, 64], [94, 118, 82], [130, 136, 114]], lakes: [[66, 104, 54], [104, 136, 64], [150, 158, 90]] };
  // the ground: a height field (noise, foothills under every mountain, bowls for lakes, channels for rivers) hill-shaded from the upper left and coloured by height
  function terrainTex(sc, L, seed) {
    const r = .6, bw = Math.max(16, Math.ceil(L.sw * r)), bh = Math.max(16, Math.ceil(L.sh * r)), asp = L.sh / L.sw, gc = GROUND[sc.biome], sd = seed + sc.op * 131;
    const c = document.createElement('canvas'); c.width = bw; c.height = bh; const tg = c.getContext('2d'), img = tg.createImageData ? tg.createImageData(bw, bh) : null;
    if (!img || !img.data) return null;
    const hs = new Float32Array(bw * bh), samples = [];
    sc.rivers.forEach(rv => rv.pts.forEach((p, i) => { if (i % 2 === 0 || i === rv.pts.length - 1) samples.push(p); }));
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const u = x / bw, v = y / bh; let h = .38 * fbm(u * 4, v * 4 * asp, sd) + .08;
      for (const m of sc.mts) { const du = (u - m.u) / (.11 * m.s), dv = (v - m.v) / (.11 * m.s / asp); h += .5 * m.s * Math.exp(-(du * du + dv * dv)); }
      for (const l of sc.lakes) { const du = (u - l.u) / (l.rx * 1.2), dv = (v - l.v) / (l.ry * 1.2); h -= .26 * Math.exp(-(du * du + dv * dv) * 1.1); }
      if (samples.length) { let d = 9; for (const p of samples) { const dd = Math.abs(p[0] - u) + Math.abs(p[1] - v) * asp; if (dd < d) d = dd; } h -= .13 * Math.exp(-(d / .03) * (d / .03)); }
      hs[y * bw + x] = h;
    }
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const i = y * bw + x, u = x / bw, v = y / bh, h = hs[i], x1 = Math.min(bw - 1, x + 1), x0 = Math.max(0, x - 1), y1 = Math.min(bh - 1, y + 1), y0 = Math.max(0, y - 1);
      const gx = (hs[y * bw + x1] - hs[y * bw + x0]) * bw * .5, gy = (hs[y1 * bw + x] - hs[y0 * bw + x]) * bh * .5 / asp;
      const sh = clamp(.92 + (.55 * gx + .6 * gy) * .18, .45, 1.6), t = clamp(h * 1.25, 0, 1), n = fbm(u * 11, v * 11 * asp, sd + 9), dry = clamp((fbm(u * 5, v * 5 * asp, sd + 20) - .55) * 3, 0, 1);
      let R = t < .5 ? mix(gc[0][0], gc[1][0], t * 2) : mix(gc[1][0], gc[2][0], (t - .5) * 2), G = t < .5 ? mix(gc[0][1], gc[1][1], t * 2) : mix(gc[1][1], gc[2][1], (t - .5) * 2), B = t < .5 ? mix(gc[0][2], gc[1][2], t * 2) : mix(gc[1][2], gc[2][2], (t - .5) * 2);
      R = mix(R, 188, dry * .3); G = mix(G, 170, dry * .3); B = mix(B, 96, dry * .3); const dk = .95 + n * .26; R *= dk; G *= dk; B *= dk;
      const rk = clamp((h + (n - .5) * .12 - .62) * 7, 0, 1); R = mix(R, 128, rk); G = mix(G, 120, rk); B = mix(B, 106, rk);
      const lit = clamp((sh - .7) * 1.6, -1, 1); R = R * sh * (1 + lit * .06); G = G * sh; B = B * sh * (1 - lit * .08);
      const o = i * 4; img.data[o] = clamp(R, 0, 255); img.data[o + 1] = clamp(G, 0, 255); img.data[o + 2] = clamp(B, 0, 255); img.data[o + 3] = 255;
    }
    tg.putImageData(img, 0, 0); return c;
  }
  function cloudBank(g, cx, cy, w, h, sd, sun, a) {   // a volumetric cloud: cool shadowed body, warm lit side facing the sun
    for (let i = 0; i < 18; i++) {
      const px = cx + (hash(i, sd, 1) - .5) * w, py = cy + (hash(i, sd, 2) - .5) * h * .7, r = h * (.45 + hash(i, sd, 3) * .6);
      puff(g, px, py + r * .15, r, '120,128,160', a * .75); puff(g, px + sun[0] * r * .28, py + sun[1] * r * .28 - r * .08, r * .72, '255,226,196', a * .85); puff(g, px + sun[0] * r * .4, py + sun[1] * r * .4, r * .38, '255,248,235', a * .8);
    }
  }
  function paintScene(g, sc, L, W, H, seed) {
    const X = (u, v) => L.X(u, v), Y = v => L.Y(v), kk = L.k, s = L.s, sky = OPS[sc.op].sky, P = sc.poly.map(p => [X(p[0], p[1]), Y(p[1])]), sx = sky.sun[0] * W, sy = sky.sun[1] * H * .55, sv = [Math.sign(sx - W / 2) || -1, -.5];
    // ----- sky
    g.fillStyle = lin(g, 0, 0, 0, H, [[0, sky.a], [.42, sky.b], [.78, sky.c], [1, sky.b]]); g.fillRect(0, 0, W, H);
    if (sky.stars) for (let i = 0; i < 70; i++) { g.fillStyle = `rgba(255,255,255,${.25 + hash(i, 5, seed) * .7})`; const q = 1 + hash(i, 6, seed) * 1.2; g.fillRect(hash(i, 1, seed) * W, hash(i, 2, seed) * H * .36, q, q); }
    puff(g, sx, sy, W * .8, sky.sunc, .6); puff(g, sx, sy, W * .26, sky.sunc, .9); g.fillStyle = `rgba(${sky.sunc},1)`; g.beginPath(); g.arc(sx, sy, 17, 0, TAU); g.fill();
    cloudBank(g, W * .2, H * .2, W * .5, 40, 3 + sc.op, [(sx - W * .2) / W, -.3], .5); cloudBank(g, W * .82, H * .27, W * .5, 36, 9 + sc.op, [(sx - W * .8) / W, -.3], .45);
    [[.64, '42,52,86', .45, .8], [.72, '24,32,58', .6, 1.4]].forEach(([yy, col, al, ph], li) => {   // far mountain ridges lost in haze
      g.fillStyle = `rgba(${col},${al})`; g.beginPath(); g.moveTo(0, H); for (let x = 0; x <= W + 16; x += 16) g.lineTo(x, H * yy - (hash(x / 16, li + 7, seed) * .5 + .5 * Math.abs(Math.sin(x / (55 * ph) + li))) * H * .1); g.lineTo(W, H); g.fill();
    });
    g.fillStyle = lin(g, 0, H * .52, 0, H * .78, [[0, `rgba(${sky.sunc},0)`], [1, `rgba(${sky.sunc},.22)`]]); g.fillRect(0, H * .52, W, H * .26);   // aerial haze
    // ----- the rock underneath
    const left = Math.min(...P.map(p => p[0])), right = Math.max(...P.map(p => p[0]));
    const lowerY = x => { let m = -1e9; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; if (a[0] !== b[0] && x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0])) m = Math.max(m, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])); } return m; };
    const base = [], under = [], M = 26;
    for (let i = 0; i <= M; i++) { const t = i / M, x = left + 1 + t * (right - left - 2), y0 = lowerY(x), yy = y0 > -1e8 ? y0 + L.th : Y(.9); base.push([x, yy]); under.push([x, yy + L.depth * Math.pow(Math.sin(Math.PI * t), .85) * (.45 + .55 * hash(i, sc.op, 5)) * (i === 0 || i === M ? 0 : 1)]); }
    const cliff = () => { g.beginPath(); base.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); for (let i = M; i >= 0; i--) g.lineTo(under[i][0], under[i][1]); g.closePath(); };
    cliff(); g.fillStyle = lin(g, left, 0, right, 0, [[0, '#8a7a66'], [.45, '#5e5144'], [1, '#2c241f']]); g.fill();
    g.save(); cliff(); g.clip();
    g.fillStyle = lin(g, 0, L.sy + L.sh, 0, L.sy + L.sh + L.depth, [[0, 'rgba(0,0,0,0)'], [1, 'rgba(10,8,10,.6)']]); g.fillRect(left, L.sy + L.sh - 10, right - left, L.depth + 20);
    for (let i = 1; i < M; i += 2) { g.fillStyle = 'rgba(8,6,4,.3)'; polyPath(g, [base[i], base[i + 1], under[i + 1], under[i]]); g.fill(); }
    for (let i = 0; i < 260; i++) { const x = left + hash(i, 31, seed) * (right - left), y = L.sy + L.sh + hash(i, 32, seed) * L.depth, len = (4 + hash(i, 33, seed) * 12) * s; g.strokeStyle = i % 4 ? 'rgba(14,10,8,.3)' : 'rgba(255,232,200,.16)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(x + (hash(i, 34, seed) - .5) * 3, y + len); g.stroke(); }   // rock grain
    g.fillStyle = 'rgba(255,214,160,.18)'; polyPath(g, [base[1], base[5], under[5], under[1]]); g.fill();
    for (let i = 0; i < M; i++) { const dr = 3 + hash(i, 35, seed) * 11 * s; g.fillStyle = '#4c6c34'; polyPath(g, [[base[i][0], base[i][1] - 4], [base[i + 1][0], base[i + 1][1] - 4], [base[i + 1][0] - 1, base[i + 1][1] + dr * hash(i, 36, seed)], [(base[i][0] + base[i + 1][0]) / 2, base[i][1] + dr], [base[i][0] + 1, base[i][1] + dr * .4]]); g.fill(); }   // moss hanging over the edge
    g.restore(); cliff(); thin(g, s, .6);
    for (let i = 0; i < 8; i++) { const dx = left + (right - left) * (.08 + .84 * hash(i, 11, seed)), k = clamp(Math.round((dx - left) / (right - left) * M), 0, M), dy = L.sy + L.sh + L.depth * (.25 + .7 * hash(i, 12, seed)), r = (2 + 5 * hash(i, 13, seed)) * s; if (dy > under[k][1] + 5) { g.fillStyle = lin(g, dx - r, 0, dx + r, 0, [[0, '#7a6a58'], [1, '#2c241f']]); polyPath(g, [[dx - r, dy], [dx - r * .2, dy - r], [dx + r, dy - r * .3], [dx + r * .5, dy + r]]); g.fill(); thin(g, s * .8, .4); } }   // loose rubble drifting below
    sc.rivers.forEach(r => { const last = r.pts[r.pts.length - 1]; if (last[1] > 1) {   // a river that runs off the island falls as a waterfall
      let ex = null; for (let i = r.pts.length - 1; i >= 0; i--) if (pip(sc.poly, r.pts[i][0], r.pts[i][1])) { ex = X(r.pts[i][0], r.pts[i][1]); break; }
      if (ex != null) { const y0 = lowerY(ex), len = L.depth * .85; if (y0 > -1e8) { const w = 6.5 * s; g.fillStyle = lin(g, 0, y0, 0, y0 + len, [[0, 'rgba(236,248,255,.95)'], [.6, 'rgba(200,226,240,.5)'], [1, 'rgba(200,226,240,0)']]); g.fillRect(ex - w / 2, y0, w, len); g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1; for (let i = -2; i <= 2; i++) { g.beginPath(); g.moveTo(ex + i * w * .18, y0); g.lineTo(ex + i * w * .22, y0 + len * (.5 + hash(i + 9, 3, seed) * .4)); g.stroke(); } puff(g, ex, y0 + len * .9, 22 * s, '240,248,255', .5); } } } });
    // ----- the soil lip and the ground
    const path = () => polyPath(g, P);
    for (let d = L.th; d >= 1; d--) { g.save(); g.translate(0, d); path(); g.fillStyle = d > L.th * .55 ? '#33291d' : '#5a4a34'; g.fill(); g.restore(); }
    g.save(); path(); g.clip();
    const tex = terrainTex(sc, L, seed); if (tex) { const y0 = Math.floor(Y(0)), y1 = Math.ceil(Y(1)); for (let y = y0; y <= y1; y++) { const v = L.invY(y + .5), w = L.sw * kk(v); g.drawImage(tex, 0, clamp(v * tex.height - .5, 0, tex.height - 1), tex.width, 1.4, L.sx + L.sw / 2 - w / 2, y, w, 1.6); } } else { g.fillStyle = '#6f8b46'; g.fillRect(L.sx, L.sy, L.sw, L.sh); }
    const bl = [[], [], []], cols = ['rgba(210,226,120,.30)', 'rgba(26,46,22,.16)', 'rgba(150,170,80,.22)'];
    for (let i = 0; i < Math.floor(L.sw * L.sh / 22); i++) { const x = L.sx + hash(i, 41, seed) * L.sw, y = L.sy + hash(i, 42, seed) * L.sh, k = i % 3, a = -.5 + hash(i, 43, seed) * 1; bl[k].push([x, y, x + Math.sin(a) * 3.6 * s, y - Math.cos(a) * 4.6 * s]); }
    bl.forEach((arr, k) => { g.strokeStyle = cols[k]; g.lineWidth = 1; g.beginPath(); arr.forEach(q => { g.moveTo(q[0], q[1]); g.lineTo(q[2], q[3]); }); g.stroke(); });   // blades of grass
    g.strokeStyle = 'rgba(230,255,220,.07)'; g.lineWidth = 1; for (let i = 0; i <= 8; i++) { const u = i / 8, w = i / 8; g.beginPath(); g.moveTo(X(u, 0), Y(0)); g.lineTo(X(u, 1), Y(1)); g.stroke(); g.beginPath(); g.moveTo(X(0, w), Y(w)); g.lineTo(X(1, w), Y(w)); g.stroke(); }   // tactical grid
    sc.lakes.forEach(l => {
      const cx = X(l.u, l.v), cy = Y(l.v), rx = l.rx * L.sw * kk(l.v), ry = l.ry * L.ky(l.v);
      g.fillStyle = 'rgba(70,56,34,.6)'; oval(g, cx, cy, rx + 6 * s, ry + 5 * s); g.fill(); g.fillStyle = 'rgba(190,178,128,.85)'; oval(g, cx, cy, rx + 3 * s, ry + 2.6 * s); g.fill();
      g.fillStyle = lin(g, 0, cy - ry, 0, cy + ry, [[0, '#7cc0cc'], [.45, '#2f84a0'], [1, '#12405c']]); oval(g, cx, cy, rx, ry); g.fill();
      g.save(); oval(g, cx, cy, rx, ry); g.clip(); puff(g, cx + (sx > W / 2 ? rx * .4 : -rx * .4), cy - ry * .3, rx * .8, sky.sunc, .45); g.strokeStyle = 'rgba(255,255,255,.4)'; g.lineWidth = 1; for (let i = 0; i < 9; i++) { const rx2 = cx - rx * .8 + hash(i, 51, seed) * rx * 1.6, ry2 = cy - ry * .7 + hash(i, 52, seed) * ry * 1.4; g.beginPath(); g.moveTo(rx2, ry2); g.lineTo(rx2 + (3 + hash(i, 53, seed) * 6) * s, ry2); g.stroke(); } g.restore();
      g.strokeStyle = 'rgba(255,255,255,.4)'; g.lineWidth = 1.2; oval(g, cx, cy, rx, ry); g.stroke();
    });
    sc.rivers.forEach(r => {
      const pts = r.pts.map(p => [X(p[0], p[1]), Y(p[1])]); g.lineCap = g.lineJoin = 'round';
      [['rgba(50,40,24,.55)', 13 * r.w, 0], ['#a79e6c', 10.4 * r.w, 0], ['#2b7a96', 7.4 * r.w, 0], ['#64b4c8', 3.4 * r.w, 0], ['rgba(255,255,255,.55)', 1.2 * r.w, 1]].forEach(([c, w, dash]) => { g.beginPath(); smooth(g, pts); g.strokeStyle = c; g.lineWidth = w * s * kk(.6); if (dash) g.setLineDash([6 * s, 10 * s]); g.stroke(); g.setLineDash([]); });
    });
    sc.fields.forEach(f => drawField(g, f, X(f.u, f.v), Y(f.v), f.w * L.sw * kk(f.v), f.h * L.ky(f.v), s * kk(f.v)));
    g.lineCap = g.lineJoin = 'round';
    const road = (c, w, dy = 0) => { g.strokeStyle = c; g.lineWidth = w; sc.legs.forEach(leg => { g.beginPath(); leg.forEach((p, i) => (i ? g.lineTo(X(p[0], p[1]), Y(p[1]) + dy) : g.moveTo(X(p[0], p[1]), Y(p[1]) + dy))); g.stroke(); }); };
    const rs = s * kk(.55); road('rgba(60,70,30,.45)', 12 * rs); road('#8e7a54', 8 * rs); road('#b9a478', 5.6 * rs); road('#cdb98c', 2.6 * rs); road('rgba(86,66,38,.7)', 1 * rs, -1.4 * rs); road('rgba(86,66,38,.7)', 1 * rs, 1.4 * rs);   // verge, dirt, worn centre and two tyre ruts
    sc.nodes.forEach(nd => {   // a cleared, trampled plot with a dry ditch and spiked stakes round it: the fortress stands on it (drawn live, so it can change hands)
      const x = X(nd.u, nd.v), y = Y(nd.v), z = s * kk(nd.v) * 1.15; softShadow(g, x + 4 * z, y + 4 * z, 46 * z, 15 * z, .55);
      g.fillStyle = '#3d3226'; oval(g, x, y + 4 * z, 44 * z, 17 * z); g.fill(); g.fillStyle = lin(g, 0, y - 14 * z, 0, y + 18 * z, [[0, '#9b8660'], [1, '#6e5d3e']]); oval(g, x, y + 3 * z, 40 * z, 14.6 * z); g.fill(); thin(g, z, .5);
      g.strokeStyle = 'rgba(40,28,16,.55)'; g.lineWidth = Math.max(1, z * .9); for (let i = 0; i < 26; i++) { const a = i / 26 * TAU; if (Math.sin(a) < -.15) continue; const px = x + Math.cos(a) * 44 * z, py = y + 4 * z + Math.sin(a) * 17 * z; g.beginPath(); g.moveTo(px, py); g.lineTo(px + Math.cos(a) * 1.6 * z, py - 5 * z); g.stroke(); }   // spiked stakes
    });
    const items = [];
    sc.mts.forEach((m, i) => items.push([m.v, () => drawMt(g, X(m.u, m.v), Y(m.v), s * kk(m.v) * 1.1, m.s, i)]));
    sc.pines.forEach((p, i) => items.push([p.v, () => drawPine(g, X(p.u, p.v), Y(p.v), s * p.s * kk(p.v) * 1.1)]));
    sc.trees.forEach((p, i) => items.push([p.v, () => drawTree(g, X(p.u, p.v), Y(p.v), s * p.s * kk(p.v) * 1.1, p.k, i)]));
    sc.houses.forEach(p => items.push([p.v + (p.c === 'helipad' ? -.2 : 0), () => BUILD[p.c](g, X(p.u, p.v), Y(p.v), s * 1.05 * kk(p.v) * 1.1)]));
    items.sort((a, b) => a[0] - b[0]).forEach(it => it[1]());   // lower ones in front
    g.fillStyle = lin(g, 0, L.sy, 0, L.sy + L.sh * .5, [[0, `rgba(${sky.sunc},.16)`], [1, `rgba(${sky.sunc},0)`]]); g.fillRect(L.sx, L.sy, L.sw, L.sh * .5);   // haze toward the far edge
    g.restore();
    path(); g.strokeStyle = 'rgba(14,16,10,.7)'; g.lineWidth = 1.8; g.lineJoin = 'round'; g.stroke();
    g.save(); path(); g.clip(); g.strokeStyle = 'rgba(255,238,184,.6)'; g.lineWidth = 2.6; path(); g.stroke(); g.restore();   // warm rim light along the top edge
    // ----- cloud sea in front of the island, then the grade
    for (let i = 0; i < 5; i++) cloudBank(g, W * (.08 + .22 * i), H * (.9 + .04 * hash(i, 22, seed)), W * .34, 42, 60 + i + sc.op * 7, [(sx - W * (.08 + .22 * i)) / W, -.4], .55);
    g.save(); g.globalCompositeOperation = 'soft-light'; g.fillStyle = lin(g, 0, 0, 0, H, [[0, sky.a], [.5, 'rgba(255,255,255,0)'], [1, sky.c]]); g.globalAlpha = .55; g.fillRect(0, 0, W, H); g.restore();   // colour grade
  }

  // ---------- the live map
  // Low oblique camera: u runs across the island, v from the far edge (0) to the near edge (1). The far edge is KF times as wide as the near edge, and rows
  // near the camera are taller on screen. X(u, v) / Y(v) project a point, k(v) is the size of things at depth v, ky(v) how tall one unit of v is on screen.
  function tileLayout(W, H) {
    const top = Math.round(H * .2), sh = Math.round(H * .5), th = clamp(H * .02, 9, 15), depth = Math.round(H * .21), sx = 14, sw = W - 28, KF = .56, KN = 1, av = (KF + KN) / 2;
    const k = v => KF + (KN - KF) * v, f = v => (KF * v + (KN - KF) * v * v / 2) / av;
    return {
      sx, sy: top, sw, sh, th, depth, s: clamp(Math.min(sw / 300, sh / 230), .85, 1.6), KF, KN, k,
      X: (u, v) => sx + sw / 2 + (u - .5) * sw * k(v), Y: v => top + sh * f(v), ky: v => sh * k(v) / av,
      invY: y => { const t = clamp((y - top) / sh, 0, 1); return (-KF + Math.sqrt(KF * KF + (KN * KN - KF * KF) * t)) / (KN - KF); },
    };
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


  // ---------- the fortresses: every territory is a walled fortress seen from the front at a low angle. Held by the occupier (dark stone, dark red banners, garrison, closed portcullis)
  // until its target is reached; then it is LIBERATED (warm stone, the home banner flies, the gate stands open and lit). (x, y) = middle of the footprint on the ground, z = scale.
  const ENEMY = [138, 24, 36], HOME = [40, 172, 104];
  const PAL_OCC = { lit: '#8d8782', mid: '#645f5b', dark: '#37332f', top: '#a39d95', roof: '#5b2225', glass: '#ff8a52', floor: ['#6b5c45', '#3f352a'] };
  const PAL_FREE = { lit: '#eadfc2', mid: '#c7ba95', dark: '#8d8062', top: '#f3ead2', roof: '#2e8a57', glass: '#fff2b0', floor: ['#b9a874', '#8f7e52'] };
  function soldier(g, x, y, z, col) {
    g.fillStyle = 'rgba(10,12,8,.5)'; oval(g, x, y + .3 * z, 2 * z, .8 * z); g.fill();
    g.fillStyle = col; g.fillRect(x - 1.2 * z, y - 3.8 * z, 2.4 * z, 3.8 * z); g.fillStyle = '#e9d3b1'; g.beginPath(); g.arc(x, y - 4.9 * z, 1.25 * z, 0, TAU); g.fill();
    g.fillStyle = '#c9ced2'; g.fillRect(x + 1.5 * z, y - 7 * z, .55 * z, 6 * z);   // spear
  }
  function wallFace(g, a, b, ha, hb, c0, c1, z, lines) {   // a wall face standing on the ground line a-b, ha / hb tall at each end
    g.fillStyle = lin(g, 0, Math.min(a[1] - ha, b[1] - hb), 0, Math.max(a[1], b[1]), [[0, c0], [1, c1]]);
    polyPath(g, [a, b, [b[0], b[1] - hb], [a[0], a[1] - ha]]); g.fill();
    g.save(); polyPath(g, [a, b, [b[0], b[1] - hb], [a[0], a[1] - ha]]); g.clip(); g.strokeStyle = 'rgba(20,16,12,.25)'; g.lineWidth = Math.max(.6, .7 * z);
    for (let r = 1; r < lines; r++) { const f = r / lines; g.beginPath(); g.moveTo(a[0], a[1] - ha * f); g.lineTo(b[0], b[1] - hb * f); g.stroke(); }
    const n = Math.max(3, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / (4.4 * z)));
    for (let i = 1; i < n; i++) { const f = i / n; for (let r = 0; r < lines; r++) { if ((i + r) % 2) continue; const y0 = a[1] + (b[1] - a[1]) * f - (ha + (hb - ha) * f) * r / lines; g.beginPath(); g.moveTo(a[0] + (b[0] - a[0]) * f, y0); g.lineTo(a[0] + (b[0] - a[0]) * f, y0 - (ha + (hb - ha) * f) / lines); g.stroke(); } }
    g.restore();
    g.strokeStyle = 'rgba(16,14,10,.55)'; g.lineWidth = Math.max(.8, .9 * z); polyPath(g, [a, b, [b[0], b[1] - hb], [a[0], a[1] - ha]]); g.stroke();
  }
  function crenels(g, a, b, ha, hb, n, ch, col, z) {   // the stone teeth along the top of a wall
    for (let i = 0; i < n; i++) {
      const f = (i + .5) / n, cx = a[0] + (b[0] - a[0]) * f, cy = a[1] + (b[1] - a[1]) * f - (ha + (hb - ha) * f), w = Math.hypot(b[0] - a[0], b[1] - a[1]) / n * .5;
      g.fillStyle = col; g.fillRect(cx - w / 2, cy - ch, w, ch + .6); g.strokeStyle = 'rgba(16,14,10,.5)'; g.lineWidth = Math.max(.6, .7 * z); g.strokeRect(cx - w / 2, cy - ch, w, ch + .6);
    }
  }
  function tower(g, cx, by, r, hh, pal, z) {   // a round tower with a crenelled top
    softShadow(g, cx + r * .4, by + r * .1, r * 1.5, r * .5, .45);
    g.fillStyle = lin(g, cx - r, 0, cx + r, 0, [[0, pal.lit], [.45, pal.mid], [1, pal.dark]]); g.fillRect(cx - r, by - hh, r * 2, hh); oval(g, cx, by, r, r * .42); g.fill();
    g.save(); g.beginPath(); g.rect(cx - r, by - hh, r * 2, hh); g.clip(); g.strokeStyle = 'rgba(20,16,12,.22)'; g.lineWidth = Math.max(.6, .7 * z); for (let i = 1; i < 6; i++) { g.beginPath(); g.ellipse(cx, by - hh * i / 6, r, r * .42, 0, 0, Math.PI); g.stroke(); } g.restore();
    g.fillStyle = '#0c0a08'; g.fillRect(cx - r * .13, by - hh * .62, r * .26, hh * .22);   // arrow slit
    for (let i = 0; i < 7; i++) { const a = Math.PI * (i + .5) / 7, px = cx + Math.cos(a) * r * .94, py = by - hh + Math.sin(a) * r * .4; g.fillStyle = a < Math.PI * .5 ? pal.mid : pal.lit; g.fillRect(px - r * .15, py - r * .38, r * .3, r * .38 + .6); }
    g.fillStyle = pal.top; oval(g, cx, by - hh, r * .8, r * .32); g.fill(); g.fillStyle = 'rgba(0,0,0,.28)'; oval(g, cx, by - hh + r * .02, r * .6, r * .22); g.fill();
    g.strokeStyle = 'rgba(16,14,10,.6)'; g.lineWidth = Math.max(.8, .9 * z); g.beginPath(); g.moveTo(cx - r, by - hh); g.lineTo(cx - r, by); g.ellipse(cx, by, r, r * .42, 0, Math.PI, 0, true); g.lineTo(cx + r, by - hh); g.stroke();
  }
  function fortress(g, x, y, z, st, fin, t, seed) {
    const free = st === 'done', hot = st === 'open', pal = free ? PAL_FREE : PAL_OCC, flag = free ? (fin ? GOLD : HOME) : ENEMY, soldiers = free ? '#4fd488' : '#b8333a';
    const W = 56 * z, Wb = W * .82, D = 20 * z, h = 12.5 * z, hb = h * .92, FL = [x - W / 2, y + D / 2], FR = [x + W / 2, y + D / 2], BL = [x - Wb / 2, y - D / 2], BR = [x + Wb / 2, y - D / 2];
    softShadow(g, x + 6 * z, y + D / 2 + 2 * z, W * .82, 8 * z, .55);
    polyPath(g, [FL, FR, BR, BL]); g.fillStyle = lin(g, 0, y - D / 2, 0, y + D / 2, [[0, pal.floor[0]], [1, pal.floor[1]]]); g.fill();   // the courtyard
    // inner faces of the back and side walls
    wallFace(g, BL, BR, hb, hb, pal.mid, pal.dark, z, 3); crenels(g, BL, BR, hb, hb, 10, 2.6 * z, pal.mid, z);
    wallFace(g, FL, BL, h, hb, pal.mid, pal.dark, z, 3); crenels(g, FL, BL, h, hb, 4, 2.6 * z, pal.dark, z);
    wallFace(g, FR, BR, h, hb, pal.lit, pal.mid, z, 3); crenels(g, FR, BR, h, hb, 4, 2.6 * z, pal.lit, z);
    tower(g, BL[0], BL[1], 4.6 * z, hb + 5 * z, pal, z); tower(g, BR[0], BR[1], 4.6 * z, hb + 5 * z, pal, z);
    // the buildings inside: two halls and the keep
    const hall = (hx, hy, w, ht) => { box(g, hx, hy, w, ht, 5 * z, lin(g, 0, hy - ht, 0, hy, [[0, pal.lit], [1, pal.mid]]), pal.dark, pal.top); const dx = 3.8 * z, dy = -2.2 * z, ty = hy - ht; g.fillStyle = pal.roof; polyPath(g, [[hx - w / 2 - z, ty], [hx + w / 2 + z, ty], [hx + w / 2 + dx + z, ty + dy], [hx + w / 2 + dx * .6, ty + dy - 4 * z], [hx - w / 2 + dx * .4, ty + dy - 4 * z]]); g.fill(); thin(g, z * .8, .5); };
    hall(x - W * .3, y - D * .02, 11 * z, 6.5 * z); hall(x + W * .3, y - D * .06, 10 * z, 7.5 * z);
    const kw = (fin ? 20 : 16) * z, kh = (fin ? 26 : 19) * z, ky = y - D * .14, kd = 9 * z, kdx = kd * .75, kdy = -kd * .45, kt = ky - kh;
    box(g, x, ky, kw, kh, kd, lin(g, x - kw / 2, 0, x + kw / 2, 0, [[0, pal.lit], [1, pal.mid]]), pal.dark, pal.top);
    g.fillStyle = pal.glass; [-.28, .28].forEach(d => g.fillRect(x + d * kw - 1.3 * z, kt + kh * .3, 2.6 * z, 4.4 * z)); glow(g, x, kt + kh * .45, 13 * z, free ? '255,230,150' : '255,120,70', free ? .3 : .24);
    g.fillStyle = pal.roof; polyPath(g, [[x - kw / 2 - z, kt], [x + kw / 2 + kdx + z, kt + kdy], [x + kdx * .5, kt - 11 * z]]); g.fill(); thin(g, z * .8, .5);
    g.fillStyle = lin(g, x - kw / 2, 0, x + kw / 2, 0, [[0, free ? '#43a76e' : '#7a3236'], [1, pal.roof]]); polyPath(g, [[x - kw / 2 - z, kt], [x + kw / 2 + z, kt], [x + kdx * .5, kt - 11 * z]]); g.fill(); thin(g, z * .8, .5);
    if (fin) { g.fillStyle = '#ffd34d'; g.beginPath(); g.arc(x + kdx * .5, kt - 12.5 * z, 2.2 * z, 0, TAU); g.fill(); thin(g, z * .7, .5); }
    banner(g, x + kdx * .5, kt - 11 * z, t + seed * 1.3, flag, .5 * z, !t);
    // the garrison on the back wall: the occupier's spearmen, or the home guard once freed
    for (let i = 0; i < 4; i++) soldier(g, x - Wb * .36 + i * Wb * .24 + (i % 2) * z, y - D / 2 - hb - .5 * z, z * .9, soldiers);
    // the front wall with its gatehouse
    wallFace(g, FL, FR, h, h, pal.lit, pal.mid, z, 3); crenels(g, FL, FR, h, h, 12, 2.8 * z, pal.lit, z);
    const gx = x, gy = y + D / 2, gw = 17 * z, gh = h + 6 * z;
    g.fillStyle = lin(g, 0, gy - gh, 0, gy, [[0, pal.lit], [1, pal.mid]]); g.fillRect(gx - gw / 2, gy - gh, gw, gh); g.strokeStyle = 'rgba(16,14,10,.6)'; g.lineWidth = Math.max(.8, .9 * z); g.strokeRect(gx - gw / 2, gy - gh, gw, gh);
    crenels(g, [gx - gw / 2, gy], [gx + gw / 2, gy], gh, gh, 4, 2.8 * z, pal.lit, z);
    const ar = 4.6 * z, ay = gy - 6.4 * z, arch = () => { g.beginPath(); g.moveTo(gx - ar, gy); g.lineTo(gx - ar, ay); g.arc(gx, ay, ar, Math.PI, 0); g.lineTo(gx + ar, gy); g.closePath(); };
    arch(); g.fillStyle = free ? lin(g, 0, ay - ar, 0, gy, [[0, '#fff0b8'], [1, '#d99a42']]) : '#0c0807'; g.fill();
    if (!free) { g.save(); arch(); g.clip(); g.strokeStyle = '#6a625a'; g.lineWidth = Math.max(.8, .9 * z); for (let i = -2; i <= 2; i++) { g.beginPath(); g.moveTo(gx + i * ar * .42, ay - ar); g.lineTo(gx + i * ar * .42, gy); g.stroke(); } for (let r = 0; r < 4; r++) { g.beginPath(); g.moveTo(gx - ar, gy - r * 3.4 * z); g.lineTo(gx + ar, gy - r * 3.4 * z); g.stroke(); } if (hot) { g.fillStyle = 'rgba(255,90,40,.4)'; g.fillRect(gx - ar, ay - ar, ar * 2, ar + 7 * z); } g.restore(); }
    arch(); g.strokeStyle = '#17120e'; g.lineWidth = Math.max(1, 1.2 * z); g.stroke();
    if (free) { glow(g, gx, gy - 3 * z, 17 * z, '255,226,150', .5); soldier(g, gx - 1.8 * z, gy + .5 * z, z, soldiers); soldier(g, gx + 2.4 * z, gy + .8 * z, z, soldiers); }
    [-1, 1].forEach(d => { const tx = gx + d * (gw / 2 + 2.4 * z), ty = gy - 8 * z; g.fillStyle = '#3b2a1a'; g.fillRect(tx - .5 * z, ty, z, 4 * z); const fl = 2.2 * z + Math.sin(t * 11 + d * 2 + seed) * .7 * z; g.fillStyle = free ? '#ffd45a' : '#ff6a2a'; polyPath(g, [[tx - 1.5 * z, ty], [tx, ty - fl * 1.9], [tx + 1.5 * z, ty]]); g.fill(); glow(g, tx, ty - z, 8 * z, free ? '255,210,110' : '255,110,60', .35); });   // gate torches
    tower(g, FL[0], FL[1], 5.6 * z, h + 8 * z, pal, z); tower(g, FR[0], FR[1], 5.6 * z, h + 8 * z, pal, z);
    banner(g, FL[0], FL[1] - h - 8 * z, t + seed * 1.7, flag, .5 * z, !t); banner(g, FR[0], FR[1] - h - 8 * z, t + seed * 2.1 + 1, flag, .5 * z, !t);
    if (hot) {   // the siege: the breach burns and smoke climbs from the keep
      for (let j = 0; j < 4; j++) { const fx = x - W * .3 + j * 3.4 * z, fy = y + D / 2 - h * .45, fl = (6 + 3 * Math.sin(t * 9 + j * 2.1 + seed)) * z; g.fillStyle = '#ff7a1a'; polyPath(g, [[fx - 2.2 * z, fy], [fx + Math.sin(t * 5 + j) * z, fy - fl], [fx + 2.2 * z, fy]]); g.fill(); g.fillStyle = '#ffd860'; polyPath(g, [[fx - z, fy], [fx, fy - fl * .55], [fx + z, fy]]); g.fill(); }
      glow(g, x - W * .22, y + D / 2 - h * .6, 22 * z, '255,130,40', .5);
      for (let j = 0; j < 6; j++) { const ph = (t * .2 + j / 6) % 1; puff(g, x + kdx * .5 + Math.sin(ph * 6 + j) * 3 * z + ph * 9 * z, kt - 10 * z - ph * 34 * z, (3 + ph * 9) * z, '50,48,52', .6 * (1 - ph)); }
    }
  }
  function ensureBmp(S, op) {   // the painted island of an operation, made once per size
    if (S.bmp[op]) return; const { W, H, V } = S, c = document.createElement('canvas'); c.width = Math.round(W * V.dpr); c.height = Math.round(H * V.dpr);
    const g = c.getContext('2d'); g.scale(V.dpr, V.dpr); paintScene(g, S.scenes[op], S.lay, W, H, S.seed); S.bmp[op] = c;
  }
  // one operation drawn at the current translation: the painted island, then what changes (road progress, smoke, padlock, territories)
  function drawOp(S, op, dx, t) {
    const { ctx, W, H, V, scenes, lay: L, opts: o } = S, sc = scenes[op], total = o.total, last = total - 1, open = isOpen(op, total, o.cleared), [a, b] = opRange(op, total);
    ensureBmp(S, op); ctx.drawImage(S.bmp[op], 0, 0, W, H);
    const PX = p => [L.X(p[0], p[1]), L.Y(p[1])], z = clamp(L.s, .85, 1.25), active = Math.abs(dx) < W * .5;
    sc.legs.forEach((leg, i) => {   // road progress: a bright line over the stretches already taken, a marching amber line to the contested territory
      const k1 = a + i + 1; if (k1 > o.cleared) return;
      ctx.beginPath(); leg.forEach((p, j) => { const q = PX(p); j ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (k1 < o.cleared) { ctx.setLineDash([]); ctx.strokeStyle = 'rgba(120,255,170,.85)'; ctx.lineWidth = 2.2 * z; } else { ctx.setLineDash([6, 6]); ctx.lineDashOffset = -t * 16; ctx.strokeStyle = '#ffb02e'; ctx.lineWidth = 2.6 * z; }
      ctx.stroke();
    });
    ctx.setLineDash([]); ctx.lineDashOffset = 0;
    sc.smoke.forEach((sm, i) => {   // smoke columns rising and thinning
      const q0 = PX([sm.u, sm.v]), zk = z * L.k(sm.v), x = q0[0], y = q0[1] - 10 * zk;
      for (let j = 0; j < 7; j++) { const ph = ((t * .22 + j / 7 + i * .37) % 1), r = (3 + ph * 11) * zk; puff(ctx, x + Math.sin(ph * 5 + j) * 4 * zk + ph * 10 * zk, y - ph * 44 * zk, r * 1.6, '48,48,54', .7 * (1 - ph)); }
    });
    if (!open) { ctx.save(); polyPath(ctx, sc.poly.map(PX)); ctx.clip(); ctx.fillStyle = 'rgba(8,14,32,.44)'; ctx.fillRect(0, 0, W, H); ctx.restore(); }
    if (!open) {
      const q = PX(sc.lockAt), sz = clamp(L.sw * .2, 34, 54); if (active) S.locks.push({ op });
      puff(ctx, q[0], q[1], sz * 1.5, '255,176,46', .35); ctx.fillStyle = 'rgba(0,0,0,.3)'; oval(ctx, q[0] + 2, q[1] + sz * .55, sz * .62, sz * .17); ctx.fill();
      padlock(ctx, q[0], q[1], sz, '#9aa4b0', '#1a212a', '#ffb02e');
    }
    // columns on the road: the occupier's troops hold every stretch not yet taken, the liberators march on the stretches already freed
    sc.legs.forEach((leg, i) => {
      const k1 = a + i + 1, freed = k1 < o.cleared, nn = freed ? 2 : 4;
      for (let j = 0; j < nn; j++) { const ph = (t * .035 + j / nn + i * .21) % 1, f = ph * (leg.length - 1), i0 = Math.floor(f), p0 = leg[i0], p1 = leg[Math.min(leg.length - 1, i0 + 1)], pt = [p0[0] + (p1[0] - p0[0]) * (f - i0), p0[1] + (p1[1] - p0[1]) * (f - i0)], q = PX(pt); soldier(ctx, q[0], q[1], z * L.k(pt[1]) * .95, freed ? '#4fd488' : '#b8333a'); }
    });
    // territories: the fortresses
    const nodes = sc.nodes.map(nd => { const q = PX([nd.u, nd.v]); return { k: nd.k, x: q[0], y: q[1], kv: L.k(nd.v) }; }).sort((p, q) => p.y - q.y);
    nodes.forEach(nd => {
      const { k, x, y } = nd, st = k < o.cleared ? 'done' : k === o.cleared ? 'open' : 'lock', fin = k === last, zf = z * nd.kv * 1.15 * (fin ? 1.28 : 1), cy0 = y - 9 * zf, ring = st === 'done' ? (fin ? '#ffd34d' : '#6fe39a') : st === 'open' ? '#ffb02e' : '#7d8794';
      if (active) S.hits.push({ k, x: x + dx, y: cy0, rx: 36 * zf, ry: 34 * zf });
      if (st === 'done') puff(ctx, x, y, zf * 56, '90,255,160', .24);
      if (st === 'open') {
        const p = (t * .8) % 1, R = 36 * zf + p * 9; puff(ctx, x, y, zf * 60, '255,176,46', .26 + .12 * Math.sin(t * 5));
        ctx.strokeStyle = `rgba(255,190,70,${.95 - p * .6})`; ctx.lineWidth = 2.2; ctx.lineCap = 'butt'; const cl = 7 * zf;   // targeting brackets that close in on the fortress
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sy]) => { ctx.beginPath(); ctx.moveTo(x + sx * R, cy0 + sy * (R - cl)); ctx.lineTo(x + sx * R, cy0 + sy * R); ctx.lineTo(x + sx * (R - cl), cy0 + sy * R); ctx.stroke(); });
      }
      if (k === o.sel) { ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.2; ctx.setLineDash([3, 3]); oct(ctx, x, cy0, 40 * zf); ctx.stroke(); ctx.setLineDash([]); }
      if (S.focus === k && S.focused) { ctx.strokeStyle = '#7fe0ff'; ctx.lineWidth = 2; oct(ctx, x, cy0, 44 * zf); ctx.stroke(); }
      fortress(ctx, x, y, zf, st, fin, t, k);
      if (st === 'open' && active) {   // the liberators' arrows arcing over the road into the fortress
        for (let m = 0; m < 3; m++) { const p = (t * .8 + m / 3) % 1, sx0 = x - 74 * zf, sy0 = y + 34 * zf, ex = x - 8 * zf, ey = y - 6 * zf, ax = sx0 + (ex - sx0) * p, ay = sy0 + (ey - sy0) * p - Math.sin(Math.PI * p) * 26 * zf, bx = sx0 + (ex - sx0) * (p - .05), by2 = sy0 + (ey - sy0) * (p - .05) - Math.sin(Math.PI * (p - .05)) * 26 * zf; if (p > .06) { ctx.strokeStyle = 'rgba(250,240,205,.9)'; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.moveTo(bx, by2); ctx.lineTo(ax, ay); ctx.stroke(); } }
      }
      if (st === 'lock') padlock(ctx, x, y + 10 * zf - 7 * zf, 11 * zf, '#c3ccd6', '#1a212a', '#ffb02e');   // padlocked on the gate
      // number badge floating over the fortress
      const br = Math.max(9, 10.5 * zf), bx = x, by = y - 58 * zf;
      ctx.strokeStyle = 'rgba(16,18,12,.7)'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(bx, by + br); ctx.lineTo(bx, y - 36 * zf); ctx.stroke();
      ctx.fillStyle = 'rgba(0,0,0,.35)'; oct(ctx, bx + 1.5, by + 2.5, br); ctx.fill();
      ctx.fillStyle = st === 'lock' ? '#3a424c' : '#202833'; oct(ctx, bx, by, br); ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 2.4; ctx.stroke();
      ctx.fillStyle = st === 'lock' ? '#505a66' : '#2f3c4c'; oct(ctx, bx, by, br - 3); ctx.fill(); ctx.strokeStyle = ring; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = st === 'done' ? '#a8ffc8' : st === 'open' ? '#ffd27a' : '#98a4b2'; ctx.font = `700 ${Math.round(Math.max(11, 12.5 * zf))}px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; tracked(ctx, 0); ctx.fillText(String(k + 1), bx, by + 1);
      // name plate with this mission's progress bar: full when freed, live balance / target for the contested one, empty while occupied
      const nm = String(o.names[k] || 'Fortress').toUpperCase(), tgt = o.usd && o.usd[k] != null ? Number(o.usd[k]) : null, money = n => '$' + Math.round(n).toLocaleString('en-US');
      const frac = st === 'done' ? 1 : st === 'open' && o.bal != null && tgt ? clamp(o.bal / tgt, 0, 1) : 0;
      const txt = tgt == null ? '' : st === 'done' ? `FREE \u00b7 ${money(tgt)} \u2713` : st === 'open' ? (o.bal != null ? `${money(o.bal)} / ${money(tgt)}` : `${money(tgt)} \u00b7 NOT LINKED`) : `OCCUPIED \u00b7 ${money(tgt)}`;
      ctx.font = `700 10.5px ${HEAD}`; tracked(ctx, .8); ctx.textBaseline = 'alphabetic'; let nw = ctx.measureText(nm).width; const nf = nw > 96 ? 10.5 * 96 / nw : 10.5; if (nf < 10.5) { ctx.font = `700 ${nf.toFixed(1)}px ${HEAD}`; nw = ctx.measureText(nm).width; } ctx.font = `500 9px ${MONO}`; tracked(ctx, 0); const tw2 = ctx.measureText(txt).width;
      const wd = Math.max(nw, tw2, 60) + 16, ph = 36, px = clamp(x - wd / 2, 8, W - 8 - wd), py = y + 15 * zf;
      ctx.fillStyle = 'rgba(8,12,18,.84)'; slant(ctx, px, py, wd, ph, 6); ctx.fill(); ctx.strokeStyle = ring; ctx.lineWidth = 1.3; ctx.stroke();
      ctx.font = `700 ${nf.toFixed(1)}px ${HEAD}`; tracked(ctx, .8); ctx.textAlign = 'center'; ctx.fillStyle = st === 'lock' ? '#a2adba' : '#eef4fa'; ctx.fillText(nm, px + wd / 2, py + 12.5);
      const bx2 = px + 8, bw = wd - 16; ctx.fillStyle = '#0a0f15'; ctx.fillRect(bx2, py + 18, bw, 6); if (frac > 0) { ctx.fillStyle = lin(ctx, bx2, 0, bx2 + bw, 0, st === 'done' ? [[0, '#3f9a5a'], [1, '#8fffb4']] : [[0, '#c77a10'], [1, '#ffd070']]); ctx.fillRect(bx2, py + 18, Math.max(2, bw * frac), 6); }
      ctx.strokeStyle = 'rgba(255,255,255,.28)'; ctx.lineWidth = 1; ctx.strokeRect(bx2 + .5, py + 18.5, bw - 1, 5);
      tracked(ctx, 0); ctx.font = `500 9px ${MONO}`; ctx.fillStyle = st === 'done' ? '#8fffb4' : st === 'open' ? '#ffc860' : '#c98a8a'; ctx.fillText(txt, px + wd / 2, py + 32);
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
    ctx.save(); ctx.globalCompositeOperation = 'lighter';   // lens flare ghosts strung along the line from the sun through the middle of the picture
    [[.4, 14, .10], [.7, 22, .07], [1.0, 9, .12], [1.35, 30, .06]].forEach(([k, r, a]) => puff(ctx, sx + (W / 2 - sx) * k, sy + (H * .5 - sy) * k, r * 2.4, sky.sunc, a * 2)); puff(ctx, sx, sy, 70, sky.sunc, .35 + .08 * Math.sin(t * .8)); ctx.restore();
    const vg = ctx.createRadialGradient(W / 2, H * .5, Math.min(W, H) * .35, W / 2, H * .5, Math.max(W, H) * .78); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.4)'); ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);   // vignette
    // HUD: operation tabs along the top
    S.tabs = []; const gap = 4, tw = (W - 24 - gap * (NOPS - 1)) / NOPS;
    ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'miter';
    OPS.forEach((op, i) => {
      const x = 12 + i * (tw + gap), y = 8, h = 25, on = i === cur, open = isOpen(i, total, o.cleared), [a, b] = opRange(i, total), got = Math.max(0, Math.min(b, o.cleared) - a);
      S.tabs.push({ op: i, x1: x, y1: y, x2: x + tw, y2: y + h });
      ctx.fillStyle = on ? '#ffb02e' : 'rgba(8,12,18,.78)'; slant(ctx, x, y, tw, h, 7); ctx.fill(); ctx.strokeStyle = on ? '#fff0c0' : open ? '#6a7c90' : '#3d4652'; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.font = `700 11px ${HEAD}`; tracked(ctx, 1); ctx.textAlign = 'center'; ctx.fillStyle = on ? '#10151c' : open ? '#c9d6e4' : '#6f7c8a'; ctx.fillText(op.name.toUpperCase(), x + tw / 2 - (open ? 0 : 5), y + 12);
      tracked(ctx, 0); ctx.font = `500 8px ${MONO}`; ctx.fillStyle = on ? '#3a2a08' : open ? (got === b - a ? '#8fffb4' : '#ffc860') : '#6f7c8a'; ctx.fillText(open ? (got === b - a ? 'FREE' : `${got}/${b - a}`) : 'LOCKED', x + tw / 2, y + 22);
      ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(x + 9, y + h - 3, tw - 18, 2.4); if (got > 0) { ctx.fillStyle = got === b - a ? '#8fffb4' : on ? '#3a2a08' : '#ffc860'; ctx.fillRect(x + 9, y + h - 3, (tw - 18) * got / (b - a), 2.4); }
      if (!open) padlock(ctx, x + tw - 14, y + 10, 8, '#8f9aa6', '#10151c', '#ffb02e');
    });
    ctx.textAlign = 'left';
    const act = scenesInfo(o, cur), ys = H - 12;   // bottom line
    ctx.fillStyle = 'rgba(6,9,14,.7)'; ctx.fillRect(0, H - 26, W, 26); ctx.strokeStyle = 'rgba(255,176,46,.55)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, H - 26.5); ctx.lineTo(W, H - 26.5); ctx.stroke();
    ctx.font = `500 9.5px ${MONO}`; ctx.fillStyle = act.open ? '#dfe9f3' : '#ffc860'; ctx.fillText(act.line.slice(0, Math.floor((W - 190) / 5.6)), 12, ys); ctx.textAlign = 'right'; ctx.fillStyle = '#ffc860'; ctx.fillText(`${o.cleared}/${total}`, W - 12, ys);
    const pw = 86, px0 = W - 12 - 30 - pw - 6; ctx.fillStyle = '#0a0f15'; ctx.fillRect(px0, H - 19, pw, 7); ctx.fillStyle = lin(ctx, px0, 0, px0 + pw, 0, [[0, '#3f9a5a'], [1, '#8fffb4']]); ctx.fillRect(px0, H - 19, pw * o.cleared / total, 7); ctx.strokeStyle = 'rgba(255,255,255,.3)'; ctx.lineWidth = 1; ctx.strokeRect(px0 + .5, H - 18.5, pw - 1, 6);
    for (let i = 1; i < total; i++) { ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fillRect(px0 + pw * i / total, H - 19, 1, 7); }
    ctx.textAlign = 'left';
    ctx.strokeStyle = 'rgba(255,176,46,.8)'; ctx.lineWidth = 2; [[8, 40, 1, 1], [W - 8, 40, -1, 1], [8, H - 32, 1, -1], [W - 8, H - 32, -1, -1]].forEach(([x, y, sx2, sy2]) => { ctx.beginPath(); ctx.moveTo(x, y + sy2 * 14); ctx.lineTo(x, y); ctx.lineTo(x + sx2 * 14, y); ctx.stroke(); });   // corner brackets
    if (S.flash && performance.now() - S.flash.t0 < 900) { ctx.fillStyle = `rgba(255,255,255,${.18 * (1 - (performance.now() - S.flash.t0) / 900)})`; ctx.fillRect(0, 0, W, H); }
  }
  function scenesInfo(o, cur) {
    const total = o.total, open = isOpen(cur, total, o.cleared), prev = OPS[cur - 1] ? OPS[cur - 1].name.toUpperCase() : '';
    return { open, line: !open ? `OPERATION ${OPS[cur].name.toUpperCase()} LOCKED \u00b7 LIBERATE OPERATION ${prev} FIRST` : o.cleared < total ? `NEXT TO LIBERATE: ${o.cleared + 1} \u00b7 ${String(o.names[o.cleared] || '').toUpperCase()}` : 'ALL FORTRESSES LIBERATED \u00b7 INDEPENDENCE RESTORED' };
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
      let best = null, bd = 1e9; for (const h of S.hits) { const d = Math.hypot((x - h.x) / (h.rx || 30), (y - h.y) / (h.ry || 30)); if (d <= 1 && d < bd) { bd = d; best = h; } }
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
      if (ts - (S.warmAt || 0) > 500 && !S.drag && !moving) { S.warmAt = ts; const nxt = [S.cur + 1, S.cur - 1, S.cur + 2, S.cur - 2].find(o => o >= 0 && o < NOPS && !S.bmp[o]); if (nxt != null) ensureBmp(S, nxt); }   // paint the neighbouring operations while idle so a swipe is instant
    };
    S.raf = requestAnimationFrame(loop);
    return { destroy, focus: k => showOp(S, sessionOf(k, S.opts.total), false) };
  }
  function setBalance(v) { if (live) { live.opts.bal = v; live.dirty = true; } }   // the live USD balance changed (or arrived late)
  function goto(k) { if (live) showOp(live, sessionOf(clamp(k, 0, live.opts.total - 1), live.opts.total), false); else pendingOp = sessionOf(k, sceneTotal || 15); }
  function reroll() { let s; do { s = (Math.random() * 2147483000 | 0) + 1; } while (!s); try { localStorage.setItem(SEED_KEY, String(s)); } catch (e) { /* storage blocked */ } scenes = null; pendingOp = null; lastOp = null; destroy(); }
  function remember(k) { pendingOp = sessionOf(k, sceneTotal || 15); }   // the next mount shows the operation of this territory first
  // for tests and previews: draw one frame of operation `cur` onto any 2d context, with no timers or events
  function snapshot(ctx, W, H, opts, seed, dpr = 1, cur = 0) {
    const S = { ctx, W, H, V: { dpr }, seed, scenes: makeScenes(seed, opts.total), lay: tileLayout(W, H), bmp: [], hits: [], locks: [], tabs: [], anim: false, opts, focus: 0, focused: false, flash: null, cur, pos: cur };
    render(S, 0); return S;
  }
  return { mount, goto, reroll, destroy, remember, setBalance, SESSIONS, sessionOf, isOpen, opRange, test: { makeScene, makeScenes, tileLayout, snapshot, pip, BIOME, OPS } };
})();
