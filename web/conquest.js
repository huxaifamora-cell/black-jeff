'use strict';
/* CONQUEST map (v0.62.0, LIBERATION): every territory is a fenced military base held by a foreign occupier; reaching its target LIBERATES it (the occupier's dark banners come down, the home banner goes up, the gate opens).
   The camera is low and oblique (the island is seen in perspective, near edge wide and tall, far edge narrow, so walls, towers and keeps are seen from the front like a strategy game), not a flat top-down view.
   ONE operation on screen at a time, drawn as a floating war-zone island in a realistic but anime-lit style (hill-shaded terrain, rendered rock, water and metal, volumetric cloud,
   warm rim light, bloom and lens flare, a dramatic sky per operation, drifting cloud and smoke, a military HUD with progress bars). The four operations are Winter Fell, Lima, Titan and Monarch, taken in that order; swipe sideways,
   tap a tab, or use the arrow keys to move between them. All territories of the operation shown are in view at once.
   - An operation stays padlocked until every territory of the one before it is conquered. A padlocked island still shows its land and bases, darkened, with a padlock on it.
   - Each operation has its own landscape, camp and sky (airfield meadow at dawn / wetland ponds at dusk / mountain pines in the cold / lake shore under a red sky). The layout is random per seed.
   - The bases of an operation are spread wide apart across open country, with no roads or rivers between them: each one sits on its own cleared ground.
   - A conquered territory flies a waving war banner; the contested one (next to take) pulses behind targeting brackets; a territory not yet open carries a small padlock.
   Public API: CQ.mount(canvas, { total, names, usd (each territory's USD target), bal (live USD balance or null), cleared, nx, sel, onPick(k), onLocked(op) }), CQ.setBalance(usd), CQ.goto(k), CQ.reroll(), CQ.destroy(), CQ.remember(k),
   CQ.SESSIONS (the operations: [{ name }]), CQ.sessionOf(k, total) (the operation of territory k), CQ.isOpen(op, total, cleared), CQ.opRange(op, total). */
const CQ = (() => {
  const TAU = Math.PI * 2, imul = Math.imul;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const SEED_KEY = 'bj_cq_seed';
  // code names, in the order they are taken; "biome" picks the landscape. Nothing on screen says what the names stand for.
  const OPS = [
    { name: 'Winter Fell', biome: 'meadow', sky: { a: '#1d2b57', b: '#b0606e', c: '#ffb870', sun: [.74, .3], sunc: '255,205,140' } },   // dawn
    { name: 'Lima', biome: 'delta', sky: { a: '#0e2c36', b: '#2f7478', c: '#d3df92', sun: [.28, .3], sunc: '225,255,175' } },   // humid dusk
    { name: 'Titan', biome: 'peaks', sky: { a: '#0d1730', b: '#38567f', c: '#a6bfdc', sun: [.8, .26], sunc: '205,228,255', stars: true } },   // cold night
    { name: 'Monarch', biome: 'lakes', sky: { a: '#290e22', b: '#962d38', c: '#ff8c4c', sun: [.24, .36], sunc: '255,150,95' } },   // red sunset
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
  function blob(R) { R(); return [[0, 0], [1, 0], [1, 1], [0, 1]]; }   // the map is the whole page: a plain rectangle, no floating island
  // what each landscape holds: lakes [rx, ry], mountain sizes, farm blocks, a few scattered outbuildings, pines, trees (no rivers, no roads)
  const BIOME = {
    meadow: { lakes: [[.12, .08]], mts: [.8], fields: 4, base: ['helipad', 'truck'], pines: 2, trees: 15 },    // rolling airfield country
    delta: { lakes: [[.09, .06], [.06, .045]], mts: [], fields: 6, base: ['tower', 'truck'], pines: 0, trees: 9, paddy: true },    // flooded paddies and ponds
    peaks: { lakes: [[.10, .07]], mts: [1.25, 1, 1.1, .85], fields: 1, base: ['radar', 'bunker'], pines: 18, trees: 4 },    // mountains and a pine forest
    lakes: { lakes: [[.19, .13]], mts: [.9], fields: 2, base: ['fuel', 'truck', 'tower'], pines: 8, trees: 16, island: true },    // a big lake with a small island, and woods
  };

  function makeScene(seed, op, total) {
    const R = rng((hash(op + 11, total, seed) * 4294967296) | 0), [first, end] = opRange(op, total), n = end - first, bio = BIOME[OPS[op].biome];
    const poly = blob(R), inner = poly.map(p => [.5 + (p[0] - .5) * .86, .5 + (p[1] - .5) * .86]), flip = Math.floor(R() * 4);
    // territories: the bases are scattered with a wide gap between any two of them (never in a tidy zig-zag), taken left to right (or right to left)
    const gap = ps => { let m = 9; for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) m = Math.min(m, Math.hypot(ps[i][0] - ps[j][0], (ps[i][1] - ps[j][1]) * .85)); return m; };
    let pts = [], bestGap = -1;
    for (let at = 0; at < 24; at++) {   // 24 random layouts: keep the one whose two closest bases are farthest apart
      const cand = []; while (cand.length < n) cand.push([.17 + R() * .66, .3 + R() * .5]);
      for (let it = 0; it < 30 && n > 1; it++) {   // nudge the closest pair apart
        let bi = 0, bj = 1, bm = 9; for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const d = Math.hypot(cand[i][0] - cand[j][0], (cand[i][1] - cand[j][1]) * .85); if (d < bm) { bm = d; bi = i; bj = j; } }
        const dx = cand[bj][0] - cand[bi][0], dy = (cand[bj][1] - cand[bi][1]) * .85, L = Math.hypot(dx, dy) || 1, st = .02;
        cand[bi][0] = clamp(cand[bi][0] - dx / L * st, .17, .83); cand[bi][1] = clamp(cand[bi][1] - dy / L * st / .85, .3, .8); cand[bj][0] = clamp(cand[bj][0] + dx / L * st, .17, .83); cand[bj][1] = clamp(cand[bj][1] + dy / L * st / .85, .3, .8);
      }
      const gp = gap(cand); if (gp > bestGap) { bestGap = gp; pts = cand; }
    }
    pts.sort((p, q) => p[0] - q[0]); if (flip & 1) pts.reverse();
    const nodes = pts.map((q, i) => ({ k: first + i, u: q[0], v: clamp(q[1], .3, .82) }));
    // everything else is placed where it does not touch a territory or something already placed
    const placed = nodes.map(p => ({ u: p.u, v: p.v, r: .095 }));
    const free = (u, v, r) => pip(inner, u, v) && !placed.some(p => Math.hypot(p.u - u, p.v - v) < p.r + r);
    const put = (r, ok) => { for (let t = 0; t < 80; t++) { const u = .06 + R() * .88, v = .08 + R() * .84; if (free(u, v, r) && (!ok || ok(u, v))) { placed.push({ u, v, r }); return { u, v, r }; } } return null; };
    const ell = (u, v, rx, ry, m, pts) => pts.every(p => ((p[0] - u) / (rx + m)) ** 2 + ((p[1] - v) / (ry + m)) ** 2 > 1);
    const lakes = [], mts = [], fields = [], houses = [], pines = [], trees = [];
    for (const [rx0, ry0] of bio.lakes) {
      for (const f of [1, .85, .7, .55, .42]) {
        let ok = null; const rx = rx0 * f, ry = ry0 * f;
        for (let t = 0; t < 60 && !ok; t++) {
          const u = .22 + R() * .56, v = .24 + R() * .52;
          if ([[rx, 0], [-rx, 0], [0, ry], [0, -ry]].every(d => pip(inner, u + d[0], v + d[1])) && ell(u, v, rx * 1.25, ry * 1.25, .045, nodes.map(p => [p.u, p.v]))) ok = { u, v, rx, ry };
        }
        if (ok) { lakes.push(ok); for (let x = -ok.rx + ok.ry; x <= ok.rx - ok.ry + 1e-9; x += ok.ry) placed.push({ u: ok.u + x, v: ok.v, r: ok.ry + .01 }); if (ok.rx <= ok.ry) placed.push({ u: ok.u, v: ok.v, r: ok.ry + .01 }); break; }
      }
    }
    if (bio.island && lakes[0]) trees.push({ u: lakes[0].u, v: lakes[0].v + .004, s: .9, k: 0 });   // a tree on the island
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
    return { op, name: OPS[op].name, biome: OPS[op].biome, island: !!(bio.island && lakes[0]), first, n, poly, nodes, lakes, mts, fields, houses, pines, trees, patches, smoke, lockAt };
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
  // the ground: a height field (noise, foothills under every mountain, bowls for lakes) hill-shaded from the upper left and coloured by height
  function terrainTex(sc, L, seed) {
    const r = .6, bw = Math.max(16, Math.ceil(L.sw * r)), bh = Math.max(16, Math.ceil(L.sh * r)), asp = L.sh / L.sw, gc = GROUND[sc.biome], sd = seed + sc.op * 131;
    const c = document.createElement('canvas'); c.width = bw; c.height = bh; const tg = c.getContext('2d'), img = tg.createImageData ? tg.createImageData(bw, bh) : null;
    if (!img || !img.data) return null;
    const hs = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const u = x / bw, v = y / bh; let h = .38 * fbm(u * 4, v * 4 * asp, sd) + .08;
      for (const m of sc.mts) { const du = (u - m.u) / (.11 * m.s), dv = (v - m.v) / (.11 * m.s / asp); h += .5 * m.s * Math.exp(-(du * du + dv * dv)); }
      for (const l of sc.lakes) { const du = (u - l.u) / (l.rx * 1.2), dv = (v - l.v) / (l.ry * 1.2); h -= .26 * Math.exp(-(du * du + dv * dv) * 1.1); }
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
  // a lake is not an ellipse: its shore wanders (a closed smooth curve of 28 points whose radius follows noise), the same for the same seed
  function lakePts(sd) { const out = []; for (let i = 0; i < 28; i++) { const a = i / 28 * TAU, f = 1 + .3 * (fbm(Math.cos(a) * 1.4 + 7, Math.sin(a) * 1.4 + 7, sd) - .5) + .05 * Math.sin(a * 3 + sd); out.push([Math.cos(a) * f, Math.sin(a) * f]); } return out; }
  function lakePath(g, cx, cy, rx, ry, pts) {
    const q = pts.map(p => [cx + p[0] * rx, cy + p[1] * ry]), n = q.length, mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], m0 = mid(q[n - 1], q[0]);
    g.beginPath(); g.moveTo(m0[0], m0[1]); for (let i = 0; i < n; i++) { const m = mid(q[i], q[(i + 1) % n]); g.quadraticCurveTo(q[i][0], q[i][1], m[0], m[1]); } g.closePath();
  }
  function paintScene(g, sc, L, W, H, seed) {
    const X = (u, v) => L.X(u, v), Y = v => L.Y(v), kk = L.k, s = L.s, sky = OPS[sc.op].sky, P = sc.poly.map(p => [X(p[0], p[1]), Y(p[1])]), sx = sky.sun[0] * W, sy = sky.sun[1] * H * .55, sv = [Math.sign(sx - W / 2) || -1, -.5];
    g.fillStyle = '#5f7f3f'; g.fillRect(0, 0, W, H);
    const path = () => polyPath(g, P);
    g.save(); path(); g.clip();
    const tex = terrainTex(sc, L, seed); if (tex) { const y0 = 0, y1 = Math.ceil(H); for (let y = y0; y <= y1; y++) { const v = L.invY(y + .5); g.drawImage(tex, 0, clamp(v * tex.height - .5, 0, tex.height - 1), tex.width, 1.4, 0, y, W, 1.6); } } else { g.fillStyle = '#6f8b46'; g.fillRect(L.sx, L.sy, L.sw, L.sh); }
    const bl = [[], [], []], cols = ['rgba(210,226,120,.30)', 'rgba(26,46,22,.16)', 'rgba(150,170,80,.22)'];
    for (let i = 0; i < Math.floor(L.sw * L.sh / 22); i++) { const x = L.sx + hash(i, 41, seed) * L.sw, y = L.sy + hash(i, 42, seed) * L.sh, k = i % 3, a = -.5 + hash(i, 43, seed) * 1; bl[k].push([x, y, x + Math.sin(a) * 3.6 * s, y - Math.cos(a) * 4.6 * s]); }
    bl.forEach((arr, k) => { g.strokeStyle = cols[k]; g.lineWidth = 1; g.beginPath(); arr.forEach(q => { g.moveTo(q[0], q[1]); g.lineTo(q[2], q[3]); }); g.stroke(); });   // blades of grass
    g.strokeStyle = 'rgba(230,255,220,.07)'; g.lineWidth = 1; for (let i = 0; i <= 8; i++) { const u = i / 8, w = i / 8; g.beginPath(); g.moveTo(X(u, 0), Y(0)); g.lineTo(X(u, 1), Y(1)); g.stroke(); g.beginPath(); g.moveTo(X(0, w), Y(w)); g.lineTo(X(1, w), Y(w)); g.stroke(); }   // tactical grid
    sc.lakes.forEach((l, li) => {
      const cx = X(l.u, l.v), cy = Y(l.v), rx = l.rx * L.sw, ry = l.ry * L.ky(l.v), shore = lakePts(seed + sc.op * 17 + li * 5);
      lakePath(g, cx, cy, rx + 6 * s, ry + 5 * s, shore); g.fillStyle = 'rgba(70,56,34,.5)'; g.fill();   // wet mud
      lakePath(g, cx, cy, rx + 3 * s, ry + 2.6 * s, shore); g.fillStyle = 'rgba(190,178,128,.8)'; g.fill();   // sand
      lakePath(g, cx, cy, rx, ry, shore); g.fillStyle = lin(g, 0, cy - ry, 0, cy + ry, [[0, '#7cc0cc'], [.45, '#2f84a0'], [1, '#12405c']]); g.fill();
      g.save(); lakePath(g, cx, cy, rx, ry, shore); g.clip(); puff(g, cx + (sx > W / 2 ? rx * .4 : -rx * .4), cy - ry * .3, rx * .8, sky.sunc, .45); g.strokeStyle = 'rgba(255,255,255,.4)'; g.lineWidth = 1; for (let i = 0; i < 9; i++) { const rx2 = cx - rx * .8 + hash(i, 51, seed) * rx * 1.6, ry2 = cy - ry * .7 + hash(i, 52, seed) * ry * 1.4; g.beginPath(); g.moveTo(rx2, ry2); g.lineTo(rx2 + (3 + hash(i, 53, seed) * 6) * s, ry2); g.stroke(); }
      if (sc.island && li === 0) { g.fillStyle = 'rgba(190,178,128,.9)'; oval(g, cx, cy + ry * .1, rx * .15 + 3 * s, ry * .15 + 2 * s); g.fill(); g.fillStyle = '#5f8a40'; oval(g, cx, cy + ry * .08, rx * .15, ry * .15); g.fill(); }   // the island
      g.restore();
      g.strokeStyle = 'rgba(255,255,255,.4)'; g.lineWidth = 1.2; lakePath(g, cx, cy, rx, ry, shore); g.stroke();
    });
    sc.fields.forEach(f => drawField(g, f, X(f.u, f.v), Y(f.v), f.w * L.sw, f.h * L.ky(f.v), s * kk(f.v)));
    g.lineCap = g.lineJoin = 'round';
    sc.nodes.forEach(nd => {   // cleared, bulldozed ground under each base (painted into the island; the base itself is drawn live so it can change hands)
      const x = X(nd.u, nd.v), y = Y(nd.v), z = s * kk(nd.v) * 1.05; softShadow(g, x + 3 * z, y + 3 * z, 40 * z, 13 * z, .4);
      g.fillStyle = 'rgba(70,56,34,.42)'; oval(g, x, y + 2 * z, 40 * z, 15 * z); g.fill(); g.fillStyle = lin(g, 0, y - 12 * z, 0, y + 16 * z, [[0, '#a79468'], [1, '#7a6a46']]); oval(g, x, y + 2 * z, 36 * z, 12.4 * z); g.fill(); thin(g, z, .3);
    });
    const items = [];
    sc.mts.forEach((m, i) => items.push([m.v, () => drawMt(g, X(m.u, m.v), Y(m.v), s * kk(m.v) * 1.1, m.s, i)]));
    sc.pines.forEach((p, i) => items.push([p.v, () => drawPine(g, X(p.u, p.v), Y(p.v), s * p.s * kk(p.v) * 1.1)]));
    sc.trees.forEach((p, i) => items.push([p.v, () => drawTree(g, X(p.u, p.v), Y(p.v), s * p.s * kk(p.v) * 1.1, p.k, i)]));
    sc.houses.forEach(p => items.push([p.v + (p.c === 'helipad' ? -.2 : 0), () => BUILD[p.c](g, X(p.u, p.v), Y(p.v), s * 1.05 * kk(p.v) * 1.1)]));
    items.sort((a, b) => a[0] - b[0]).forEach(it => it[1]());   // lower ones in front
    g.fillStyle = lin(g, 0, L.sy, 0, L.sy + L.sh * .5, [[0, `rgba(${sky.sunc},.16)`], [1, `rgba(${sky.sunc},0)`]]); g.fillRect(L.sx, L.sy, L.sw, L.sh * .5);   // haze toward the far edge
    g.restore();
    // ----- cloud sea in front of the island, then the grade
    g.save(); g.globalCompositeOperation = 'soft-light'; g.fillStyle = lin(g, 0, 0, 0, H, [[0, sky.a], [.5, 'rgba(255,255,255,0)'], [1, sky.c]]); g.globalAlpha = .55; g.fillRect(0, 0, W, H); g.restore();   // colour grade
  }

  // ---------- the live map
  // Low oblique camera: u runs across the island, v from the far edge (0) to the near edge (1). The far edge is KF times as wide as the near edge, and rows
  // near the camera are taller on screen. X(u, v) / Y(v) project a point, k(v) is the size of things at depth v, ky(v) how tall one unit of v is on screen.
  function tileLayout(W, H) {
    const KF = .74, KN = 1, av = (KF + KN) / 2, k = v => KF + (KN - KF) * v, f = v => (KF * v + (KN - KF) * v * v / 2) / av;
    return {
      sx: 0, sy: 0, sw: W, sh: H, th: 0, depth: 0, s: clamp(Math.min(W / 300, H / 380), .9, 2), KF, KN, k,
      X: (u, v) => u * W, Y: v => H * f(v), ky: v => H * k(v) / av,
      invY: y => { const t = clamp(y / H, 0, 1); return (-KF + Math.sqrt(KF * KF + (KN * KN - KF * KF) * t)) / (KN - KF); },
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


  // ---------- the bases: every territory is a fenced military base seen from the front at a low angle. Held by the occupier (dark pad, dark red flag, red warning lights, closed gate, garrison)
  // until its target is reached; then it is LIBERATED (light pad, the home flag flies, the barrier is raised, green and warm lights). (x, y) = middle of the footprint on the ground, z = scale.
  const ENEMY = [138, 24, 36], HOME = [40, 172, 104];
  const BASE_OCC = { pad: ['#77756c', '#4c4b45'], mesh: 'rgba(120,130,125,.14)', link: 'rgba(205,210,200,.26)', post: '#262420', wire: '#3a3835', roof: '#8c2a30', glass: '#ff9a5a', hq: ['#a3a193', '#6f6d62'], hqSide: '#4c4a42', hqTop: '#8d8b80', lamp: '255,70,50' };
  const BASE_FREE = { pad: ['#b6b39d', '#8b8971'], mesh: 'rgba(235,245,240,.16)', link: 'rgba(245,250,248,.4)', post: '#4f6670', wire: '#e6ecee', roof: '#2f8a5a', glass: '#fff2b0', hq: ['#e7e1c9', '#bdb599'], hqSide: '#8e8668', hqTop: '#f1ecd8', lamp: '120,255,170' };
  function soldier(g, x, y, z, col) {
    g.fillStyle = 'rgba(10,12,8,.5)'; oval(g, x, y + .3 * z, 2 * z, .8 * z); g.fill();
    g.fillStyle = col; g.fillRect(x - 1.2 * z, y - 3.8 * z, 2.4 * z, 3.8 * z); g.fillStyle = '#e9d3b1'; g.beginPath(); g.arc(x, y - 4.9 * z, 1.25 * z, 0, TAU); g.fill();
    g.fillStyle = '#c9ced2'; g.fillRect(x + 1.5 * z, y - 7 * z, .55 * z, 6 * z);   // rifle
  }
  function fence(g, a, b, fh, t0, t1, pal, z) {   // a chain-link fence with posts and a wire along the top, on the ground line a-b, between fractions t0 and t1
    const P = t => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], p0 = P(t0), p1 = P(t1), len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]); if (len < 1) return;
    g.save(); polyPath(g, [p0, p1, [p1[0], p1[1] - fh], [p0[0], p0[1] - fh]]); g.fillStyle = pal.mesh; g.fill(); g.clip();
    const n = Math.max(4, Math.round(len / (2.6 * z))), dt = (t1 - t0) * 2 / n; g.strokeStyle = pal.link; g.lineWidth = Math.max(.5, .55 * z); g.beginPath();
    for (let i = 0; i <= n; i++) { const t = t0 + (t1 - t0) * i / n, q0 = P(t), q1 = P(Math.min(1, t + dt)); g.moveTo(q0[0], q0[1]); g.lineTo(q1[0], q1[1] - fh); g.moveTo(q0[0], q0[1] - fh); g.lineTo(q1[0], q1[1]); }
    g.stroke(); g.restore();
    g.strokeStyle = pal.wire; g.lineWidth = Math.max(.8, .8 * z); g.beginPath(); g.moveTo(p0[0], p0[1] - fh); g.lineTo(p1[0], p1[1] - fh); g.stroke();
    g.setLineDash([1.1 * z, 1.5 * z]); g.beginPath(); g.moveTo(p0[0], p0[1] - fh - z); g.lineTo(p1[0], p1[1] - fh - z); g.stroke(); g.setLineDash([]);   // barbed wire
    g.strokeStyle = pal.post; g.lineWidth = Math.max(1, .9 * z); g.beginPath(); const m = Math.max(1, Math.round(len / (8 * z)));
    for (let i = 0; i <= m; i++) { const q = P(t0 + (t1 - t0) * i / m); g.moveTo(q[0], q[1]); g.lineTo(q[0], q[1] - fh - .8 * z); } g.stroke();
  }
  function base(g, x, y, z, st, fin, t, seed) {
    const free = st === 'done', hot = st === 'open', pal = free ? BASE_FREE : BASE_OCC, flag = free ? (fin ? GOLD : HOME) : ENEMY, soldiers = free ? '#4fd488' : '#b8333a';
    const W = 56 * z, Wb = W * .86, D = 22 * z, fh = 4.4 * z, s = .7 * z, v = seed % 3, blink = Math.sin(t * 6 + seed) > 0;
    const FL = [x - W / 2, y + D / 2], FR = [x + W / 2, y + D / 2], BL = [x - Wb / 2, y - D / 2], BR = [x + Wb / 2, y - D / 2];
    softShadow(g, x + 4 * z, y + D / 2 + z, W * .78, 7 * z, .5);
    polyPath(g, [[FL[0] - 2 * z, FL[1] + 1.5 * z], [FR[0] + 2 * z, FR[1] + 1.5 * z], [BR[0] + 2 * z, BR[1] - 1.5 * z], [BL[0] - 2 * z, BL[1] - 1.5 * z]]);
    g.fillStyle = lin(g, 0, y - D / 2, 0, y + D / 2, [[0, pal.pad[0]], [1, pal.pad[1]]]); g.fill(); thin(g, z, .5);   // the hardstanding
    fence(g, BL, BR, fh, 0, 1, pal, z); fence(g, FL, BL, fh, 0, 1, pal, z); fence(g, FR, BR, fh, 0, 1, pal, z);
    // what is inside, back to front
    const hw = (fin ? 18 : 13) * z, hh = (fin ? 11 : 7) * z, hy = y + D * .04, it = [];
    it.push([y - D * .3, () => BUILD.radar(g, x - W * .03, y - D * .3, s * .85)]);
    if (fin) it.push([y - D * .34, () => BUILD.radar(g, x + W * .17, y - D * .34, s * .65)]);
    it.push([y - D * .1, () => BUILD.barracks(g, x - W * .3, y - D * .1, s)]);
    it.push([y - D * .08, () => BUILD.hangar(g, x + W * .3, y - D * .08, s * .95)]);
    it.push([hy, () => {   // the command building with its mast and blinking light
      box(g, x, hy, hw, hh, 6 * z, lin(g, 0, hy - hh, 0, hy, [[0, pal.hq[0]], [1, pal.hq[1]]]), pal.hqSide, pal.hqTop);
      g.fillStyle = pal.glass; for (let i = 0; i < (fin ? 4 : 3); i++) g.fillRect(x - hw * .36 + i * (hw * .72 / ((fin ? 4 : 3) - 1 || 1)) - .9 * z, hy - hh * .68, 1.8 * z, 1.9 * z);
      glow(g, x, hy - hh * .5, 10 * z, free ? '255,230,150' : '255,120,70', .22);
      g.strokeStyle = '#2d3128'; g.lineWidth = Math.max(.9, .9 * z); g.beginPath(); g.moveTo(x + hw * .28, hy - hh); g.lineTo(x + hw * .28, hy - hh - 8 * z); g.stroke();
      if (blink) glow(g, x + hw * .28, hy - hh - 8 * z, 4 * z, pal.lamp, .9);
    }]);
    if (v === 0) { it.push([y + D * .3, () => BUILD.tank(g, x - W * .27, y + D * .3, s * .8)]); it.push([y + D * .28, () => BUILD.truck(g, x + W * .27, y + D * .28, s * .75)]); }
    else if (v === 1) { it.push([y + D * .28, () => BUILD.fuel(g, x - W * .28, y + D * .28, s * .7)]); it.push([y + D * .28, () => BUILD.truck(g, x + W * .27, y + D * .28, s * .75)]); }
    else { it.push([y + D * .26, () => BUILD.helipad(g, x + W * .26, y + D * .26, s * .75)]); it.push([y + D * .3, () => BUILD.tank(g, x - W * .27, y + D * .3, s * .8)]); }
    [BL, BR].forEach(c => it.push([c[1], () => BUILD.tower(g, c[0], c[1], s * .75)]));
    it.sort((a, b) => a[0] - b[0]).forEach(q => q[1]());
    banner(g, x + hw / 2 + 3 * z, hy + 1.5 * z, t + seed * 1.3, flag, .38 * z, !t);   // the flag, by the command building
    if (hot) {   // the assault: a vehicle burns inside the fence and smoke climbs from the base
      for (let j = 0; j < 4; j++) { const fx = x - W * .3 + j * 3 * z, fy = y + D * .3, fl = (4.6 + 2.4 * Math.sin(t * 9 + j * 2.1 + seed)) * z; g.fillStyle = '#ff7a1a'; polyPath(g, [[fx - 1.8 * z, fy], [fx + Math.sin(t * 5 + j) * z, fy - fl], [fx + 1.8 * z, fy]]); g.fill(); g.fillStyle = '#ffd860'; polyPath(g, [[fx - .8 * z, fy], [fx, fy - fl * .55], [fx + .8 * z, fy]]); g.fill(); }
      glow(g, x - W * .22, y + D * .25, 18 * z, '255,130,40', .5);
      for (let j = 0; j < 6; j++) { const ph = (t * .2 + j / 6) % 1; puff(g, x - W * .2 + Math.sin(ph * 6 + j) * 3 * z + ph * 8 * z, y + D * .2 - 6 * z - ph * 30 * z, (2.6 + ph * 8) * z, '50,48,52', .6 * (1 - ph)); }
    }
    // the front fence with the gate in the middle: a closed barrier while occupied, raised once freed
    const gh = 6 * z, g0 = .5 - 6 * z / W, g1 = .5 + 6 * z / W, gy = y + D / 2;
    fence(g, FL, FR, fh, 0, g0, pal, z); fence(g, FL, FR, fh, g1, 1, pal, z);
    if (!free) fence(g, FL, FR, fh * .8, g0, g1, pal, z);
    [x - 6 * z, x + 6 * z].forEach(px => { g.fillStyle = pal.post; g.fillRect(px - .9 * z, gy - gh, 1.8 * z, gh); g.strokeStyle = 'rgba(16,14,10,.6)'; g.lineWidth = .8; g.strokeRect(px - .9 * z, gy - gh, 1.8 * z, gh); glow(g, px, gy - gh, 3.4 * z, pal.lamp, blink || free ? .9 : .35); });
    const ax = x - 6 * z, ay = gy - 3 * z, bx = free ? ax + 1.2 * z : x + 6 * z, by = free ? ay - 8 * z : ay;   // the barrier arm
    g.lineCap = 'butt'; g.lineWidth = Math.max(1.4, 1.5 * z); g.strokeStyle = '#f2f2f2'; g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke(); g.setLineDash([2 * z, 2 * z]); g.strokeStyle = '#c0392b'; g.stroke(); g.setLineDash([]); g.lineCap = 'round';
    box(g, x + 11 * z, gy + .6 * z, 5.4 * z, 4.6 * z, 3.4 * z, '#8a8f80', '#5d6254', '#a9ae9c'); g.fillStyle = pal.glass; g.fillRect(x + 9.8 * z, gy - 3.4 * z, 2.2 * z, 1.5 * z);   // the guardhouse
    for (let i = 0; i < 3; i++) soldier(g, [x - 3.6 * z, x + 3.4 * z, x - 14 * z][i], gy + (i === 2 ? -3 : 1.6) * z, z * .85, soldiers);
    [FL, FR].forEach(c => BUILD.tower(g, c[0], c[1] + .6 * z, s * .8));   // the two front corner towers
    if (free) glow(g, x, gy - 2 * z, 14 * z, '255,226,150', .3);
  }
  function ensureBmp(S, op) {   // the painted island of an operation, made once per size
    if (S.bmp[op]) return; const { W, H, V } = S, c = document.createElement('canvas'); c.width = Math.round(W * V.dpr); c.height = Math.round(H * V.dpr);
    const g = c.getContext('2d'); g.scale(V.dpr, V.dpr); paintScene(g, S.scenes[op], S.lay, W, H, S.seed); S.bmp[op] = c;
  }
  // one operation drawn at the current translation: the painted island, then what changes (smoke, padlock, bases)
  function drawOp(S, op, dx, t) {
    const { ctx, W, H, V, scenes, lay: L, opts: o } = S, sc = scenes[op], total = o.total, last = total - 1, open = isOpen(op, total, o.cleared), [a, b] = opRange(op, total);
    ensureBmp(S, op); ctx.drawImage(S.bmp[op], 0, 0, W, H);
    const PX = p => [L.X(p[0], p[1]), L.Y(p[1])], z = clamp(L.s, .9, 1.9), active = Math.abs(dx) < W * .5;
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
    // territories: the bases
    const nodes = sc.nodes.map(nd => { const q = PX([nd.u, nd.v]); return { k: nd.k, x: q[0], y: q[1], kv: L.k(nd.v) }; }).sort((p, q) => p.y - q.y);
    nodes.forEach(nd => {
      const { k, x, y } = nd, st = k < o.cleared ? 'done' : k === o.cleared ? 'open' : 'lock', fin = k === last, zf = z * nd.kv * 1.05 * (fin ? 1.2 : 1), cy0 = y - 9 * zf, ring = st === 'done' ? (fin ? '#ffd34d' : '#6fe39a') : st === 'open' ? '#ffb02e' : '#7d8794';
      if (active) S.hits.push({ k, x: x + dx, y: cy0, rx: Math.max(30, 34 * zf), ry: Math.max(28, 30 * zf) });
      if (st === 'done') puff(ctx, x, y, zf * 56, '90,255,160', .24);
      if (st === 'open') {
        const p = (t * .8) % 1, R = 36 * zf + p * 9; puff(ctx, x, y, zf * 60, '255,176,46', .26 + .12 * Math.sin(t * 5));
        ctx.strokeStyle = `rgba(255,190,70,${.95 - p * .6})`; ctx.lineWidth = 2.2; ctx.lineCap = 'butt'; const cl = 7 * zf;   // targeting brackets that close in on the base
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sy]) => { ctx.beginPath(); ctx.moveTo(x + sx * R, cy0 + sy * (R - cl)); ctx.lineTo(x + sx * R, cy0 + sy * R); ctx.lineTo(x + sx * (R - cl), cy0 + sy * R); ctx.stroke(); });
      }
      if (k === o.sel) { ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.2; ctx.setLineDash([3, 3]); oct(ctx, x, cy0, 40 * zf); ctx.stroke(); ctx.setLineDash([]); }
      if (S.focus === k && S.focused) { ctx.strokeStyle = '#7fe0ff'; ctx.lineWidth = 2; oct(ctx, x, cy0, 44 * zf); ctx.stroke(); }
      base(ctx, x, y, zf, st, fin, t, k);
      if (st === 'open' && active) {   // the liberators' arrows arcing into the base
        for (let m = 0; m < 3; m++) { const p = (t * .8 + m / 3) % 1, sx0 = x - 64 * zf, sy0 = y + 32 * zf, ex = x - 8 * zf, ey = y - 2 * zf, ax = sx0 + (ex - sx0) * p, ay = sy0 + (ey - sy0) * p - Math.sin(Math.PI * p) * 26 * zf, bx = sx0 + (ex - sx0) * (p - .05), by2 = sy0 + (ey - sy0) * (p - .05) - Math.sin(Math.PI * (p - .05)) * 26 * zf; if (p > .06) { ctx.strokeStyle = 'rgba(250,240,205,.9)'; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.moveTo(bx, by2); ctx.lineTo(ax, ay); ctx.stroke(); } }
      }
      if (st === 'lock') padlock(ctx, x, y + 4 * zf, Math.max(11, 13 * zf), '#c3ccd6', '#1a212a', '#ffb02e');   // padlocked on the gate
      // number badge floating over the base
      const br = Math.max(9, 10.5 * zf), bx = x, by = y - 44 * zf;
      ctx.strokeStyle = 'rgba(16,18,12,.7)'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(bx, by + br); ctx.lineTo(bx, y - 24 * zf); ctx.stroke();
      ctx.fillStyle = 'rgba(0,0,0,.35)'; oct(ctx, bx + 1.5, by + 2.5, br); ctx.fill();
      ctx.fillStyle = st === 'lock' ? '#3a424c' : '#202833'; oct(ctx, bx, by, br); ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 2.4; ctx.stroke();
      ctx.fillStyle = st === 'lock' ? '#505a66' : '#2f3c4c'; oct(ctx, bx, by, br - 3); ctx.fill(); ctx.strokeStyle = ring; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = st === 'done' ? '#a8ffc8' : st === 'open' ? '#ffd27a' : '#98a4b2'; ctx.font = `700 ${Math.round(Math.max(11, 12.5 * zf))}px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; tracked(ctx, 0); ctx.fillText(String(k + 1), bx, by + 1);
      // name plate with this mission's progress bar: full when freed, live balance / target for the contested one, empty while occupied
      const nm = String(o.names[k] || 'Base').toUpperCase(), tgt = o.usd && o.usd[k] != null ? Number(o.usd[k]) : null, money = n => '$' + Math.round(n).toLocaleString('en-US');
      const frac = st === 'done' ? 1 : st === 'open' && o.bal != null && tgt ? clamp(o.bal / tgt, 0, 1) : 0;
      const txt = tgt == null ? '' : st === 'done' ? `FREED \u00b7 ${money(tgt)} \u2713` : st === 'open' ? (o.bal != null ? `${money(o.bal)} / ${money(tgt)}` : `${money(tgt)} \u00b7 NOT LINKED`) : `OCCUPIED \u00b7 ${money(tgt)}`;
      ctx.font = `700 10.5px ${HEAD}`; tracked(ctx, .8); ctx.textBaseline = 'alphabetic'; let nw = ctx.measureText(nm).width; const nf = nw > 96 ? 10.5 * 96 / nw : 10.5; if (nf < 10.5) { ctx.font = `700 ${nf.toFixed(1)}px ${HEAD}`; nw = ctx.measureText(nm).width; } ctx.font = `500 9px ${MONO}`; tracked(ctx, 0); const tw2 = ctx.measureText(txt).width;
      const wd = Math.max(nw, tw2, 60) + 16, ph = 36, px = clamp(x - wd / 2, 8, W - 8 - wd), py = y + 14 * zf + 4;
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
    const vg = ctx.createRadialGradient(W / 2, H * .5, Math.min(W, H) * .35, W / 2, H * .5, Math.max(W, H) * .78); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.4)'); ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);   // vignette
    // HUD: operation tabs along the top
    S.tabs = []; const gap = 4, tw = (W - 24 - gap * (NOPS - 1)) / NOPS;
    ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'miter';
    OPS.forEach((op, i) => {
      const x = 12 + i * (tw + gap), y = 8, h = 25, on = i === cur, open = isOpen(i, total, o.cleared), [a, b] = opRange(i, total), got = Math.max(0, Math.min(b, o.cleared) - a);
      S.tabs.push({ op: i, x1: x, y1: y, x2: x + tw, y2: y + h });
      ctx.fillStyle = on ? '#ffb02e' : 'rgba(8,12,18,.78)'; slant(ctx, x, y, tw, h, 7); ctx.fill(); ctx.strokeStyle = on ? '#fff0c0' : open ? '#6a7c90' : '#3d4652'; ctx.lineWidth = 1.2; ctx.stroke();
      const nmU = op.name.toUpperCase(); let nfs = 11; tracked(ctx, 1); ctx.font = `700 ${nfs}px ${HEAD}`;
      while (nfs > 7 && ctx.measureText(nmU).width > tw - 22) { nfs -= .5; ctx.font = `700 ${nfs}px ${HEAD}`; }   // a long name such as WINTER FELL shrinks to fit its tab
      ctx.textAlign = 'center'; ctx.fillStyle = on ? '#10151c' : open ? '#c9d6e4' : '#6f7c8a'; ctx.fillText(nmU, x + tw / 2 - (open ? 0 : 5), y + 12);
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
    return { open, line: !open ? `${OPS[cur].name.toUpperCase()} LOCKED \u00b7 LIBERATE ${prev} FIRST` : o.cleared < total ? `NEXT: ${o.cleared + 1} \u00b7 ${String(o.names[o.cleared] || '').toUpperCase()}` : 'INDEPENDENCE RESTORED' };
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
