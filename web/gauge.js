// The fuel gauge (half-dial) used for trades: Combat station > Ops and Copy trading > Open copies / Copy history.
// A position: the needle is the live price between its stop loss (left end) and take profit (right end), the white tick is the entry. A pending order is the same gauge on standby.
// A closed trade ("his"): the needle is locked on its result, red half = loss, green half = profit. The odometer under the dial shows the profit / loss.
// Uses esc() from app.js. Styles: style.css (.st-dial, .nd, .mi-*, .dl-*).
const Gauge = (() => {
  const gU = (d) => Math.pow(10, -(d > 1 ? d - 1 : 1));
  const GC = { up: '#8FD14F', down: '#E8745A', gold: '#E3C16A', hint: '#A0A78A' };
  // where the needle sits (0 = stop loss end, 1 = take profit end) and where the entry tick sits
  function gexe(o, kind) {
    const en = kind === 'ord' ? o.price : o.entry, now = kind === 'ord' || o.price === null ? en : o.price, d = o.side === 'BUY' ? 1 : -1, u = gU(o.digits), df = Math.max(Math.abs(now - en) * 3, u * 20);
    const sl = o.sl ? o.sl : (o.tp ? en - d * Math.abs(o.tp - en) * .5 : en - d * df), tp = o.tp ? o.tp : (o.sl ? en + d * Math.abs(en - o.sl) * 2 : en + d * df), tr = (v) => (v - sl) / (tp - sl);
    return { te: tr(en), t: kind === 'ord' ? tr(en) : Math.max(.02, Math.min(.98, tr(now))) };
  }
  // MILOMETER: an odometer counter centred right below the dial (under the needle hub, outside the arc), showing the trade's current profit / loss: "$" first, at least 3 digit cells
  // (a 4th, 5th... only when the amount needs them) and the cents in two small cells. Green = in profit, red = losing (a red "-" sits before the "$").
  // Open position: live P/L, ticking with the gauge. Closed trade: the final P/L. A pending order has no P/L yet, so it gets no counter (an empty placeholder).
  function milo(o, kind, big, cx, cy) {
    const at = `data-mi="1" data-cx="${cx}" data-cy="${cy}" data-big="${big ? 1 : 0}"`, v = o.pnl;
    if (kind === 'ord' || v === null || v === undefined || !isFinite(v)) return `<g class="mi" ${at}></g>`;
    const k = big ? 1.75 : 1, w = 8 * k, h = 13 * k, fs = 10.5 * k, dw = 6 * k, dh = 10 * k, sw = 7 * k, gp = 1.2 * k, base = cy + 8 + 4 * k + h;
    const col = v > 0 ? GC.up : v < 0 ? GC.down : GC.hint, parts = [], [ip, dc] = Math.abs(v).toFixed(2).split('.');
    if (v < 0) parts.push({ t: '-', w: sw, c: GC.down, k: 's' });
    parts.push({ t: '$', w: sw, c: col, k: 's' });
    ip.padStart(3, '0').split('').forEach((c) => parts.push({ t: c, w, c: '#EDEBD8', k: 'd' }));
    parts.push({ t: '.', w: 4 * k, c: col, k: 'p' });
    dc.split('').forEach((c) => parts.push({ t: c, w: dw, c: '#BFC4A8', k: 'c' }));
    const tot = parts.reduce((a, q) => a + q.w + gp, -gp), x0 = cx - tot / 2; let x = x0, out = '';
    parts.forEach((q) => { const hh = q.k === 'c' ? dh : h, cell = q.k === 'd' || q.k === 'c';
      if (cell) out += `<rect x="${x.toFixed(1)}" y="${(base - hh).toFixed(1)}" width="${q.w.toFixed(1)}" height="${hh.toFixed(1)}" rx="${(1.2 * k).toFixed(1)}" class="mi-c${q.k === 'c' ? ' mi-cs' : ''}"/>`;
      out += `<text class="mi-d" x="${(x + q.w / 2).toFixed(1)}" y="${(base - hh / 2 + fs * (q.k === 'c' ? .3 : .36)).toFixed(1)}" font-size="${(q.k === 'c' ? fs * .85 : fs).toFixed(1)}" fill="${q.c}">${q.t}</text>`; x += q.w + gp; });
    return `<g class="mi" ${at}><rect x="${(x0 - 5 * k).toFixed(1)}" y="${(base - h - 4 * k).toFixed(1)}" width="${(tot + 10 * k).toFixed(1)}" height="${(h + 8 * k).toFixed(1)}" rx="${(3 * k).toFixed(1)}" class="mi-box"/>${out}</g>`;
  }
  function gauge(o, kind, big, mx, still) {   // still: draw the needle already in place (no sweep), for pages that redraw every few seconds
    const r = big ? 118 : 62, cx = big ? 180 : 90, cy = big ? 150 : 80, bw = r * .13, rb = r - bw / 2 - 3, vb = big ? '0 0 360 204' : '0 0 180 114';
    const pt = (t, q) => [cx + q * Math.cos(Math.PI * (1 - t)), cy - q * Math.sin(Math.PI * (1 - t))], f1 = (n) => n.toFixed(1);
    const ar = (a, b, q) => { const m = pt(a, q), n = pt(b, q); return `M${f1(m[0])} ${f1(m[1])} A${q} ${q} 0 0 1 ${f1(n[0])} ${f1(n[1])}`; };
    let te = .5, t, col, bands, ends = '';
    if (kind === 'his') { t = .5 + .5 * Math.max(-.97, Math.min(.97, o.pnl / (mx || 1))); col = o.pnl >= 0 ? GC.up : GC.down; bands = `<path d="${ar(0, .5, rb)}" stroke="${GC.down}" stroke-opacity=".75" stroke-width="${bw}" fill="none"/><path d="${ar(.5, 1, rb)}" stroke="${GC.up}" stroke-opacity=".75" stroke-width="${bw}" fill="none"/>`; ends = `<text class="dl-t" x="${cx - r + 4}" y="${cy + 13}">-</text><text class="dl-t" x="${cx + r - 4}" y="${cy + 13}">+</text>`; }
    else { const e = gexe(o, kind); te = e.te; t = e.t; col = kind === 'ord' ? GC.gold : (o.pnl >= 0 ? GC.up : GC.down);
      bands = `<path d="${ar(0, te, rb)}" stroke="${GC.down}" stroke-opacity="${o.sl ? .8 : .28}" stroke-width="${bw}" fill="none"/><path d="${ar(te, 1, rb)}" stroke="${GC.up}" stroke-opacity="${o.tp ? .8 : .28}" stroke-width="${bw}" fill="none"/>`;
      ends = `<text class="dl-t" x="${cx - r + 4}" y="${cy + (big ? 16 : 13)}" fill="${GC.down}">SL</text><text class="dl-t" x="${cx + r - 4}" y="${cy + (big ? 16 : 13)}" fill="${GC.up}">TP</text>`; }
    const ticks = [...Array(11).keys()].map((k) => { const a = pt(k / 10, r - bw - 6), b = pt(k / 10, r - bw - (k % 5 ? 9 : 12)); return `<line x1="${f1(a[0])}" y1="${f1(a[1])}" x2="${f1(b[0])}" y2="${f1(b[1])}" stroke="${GC.hint}" stroke-opacity=".5"/>`; }).join('');
    const ea = pt(te, r - 1), eb = pt(te, rb - bw / 2 - 3);
    return `<svg class="st-dial" viewBox="${vb}" data-g="${o.id === undefined ? '' : o.id}" data-k="${kind}" role="img" aria-label="${esc(o.symbol)} gauge"><path d="M${cx - r - 8} ${cy} A${r + 8} ${r + 8} 0 0 1 ${cx + r + 8} ${cy} Z" class="dl-plate"/>${bands}${ticks}<line x1="${f1(ea[0])}" y1="${f1(ea[1])}" x2="${f1(eb[0])}" y2="${f1(eb[1])}" stroke="#EDEBD8" stroke-width="2.5"/>${ends}
      <g class="nd" data-n="1" data-deg="${(t * 180).toFixed(1)}" style="transform-origin:${cx}px ${cy}px;transform:rotate(${still ? (t * 180).toFixed(1) : 0}deg)"><line x1="${cx}" y1="${cy}" x2="${cx - (r - bw - 10)}" y2="${cy}" stroke="${col}" stroke-width="3" stroke-linecap="round"/></g>${milo(o, kind, big, cx, cy)}<circle cx="${cx}" cy="${cy}" r="5" fill="#EDEBD8"/>
      ${big && kind === 'ord' ? `<text class="dl-big" x="${cx}" y="${cy - 40}" fill="${GC.gold}">STANDBY</text>` : ''}</svg>`;
  }
  const swing = () => requestAnimationFrame(() => requestAnimationFrame(() => document.querySelectorAll('svg.st-dial [data-n]').forEach((n) => { n.style.transform = `rotate(${n.dataset.deg}deg)`; })));
  return { GC, gexe, milo, gauge, swing };
})();
