// TRADE ON THE CHART: buy / sell the symbol you are looking at, with draggable stop loss and take profit lines, and your open trades drawn on the chart.
//
//  Uses the same cTrader link and server routes as the Combat Station (/api/station/*), so nothing new is needed on the server.
//  1. Tap BUY or SELL under the chart. A draft appears: the live price, a red STOP LOSS line and a green TAKE PROFIT line. Drag the lines (tag on the line, or the price tag on the right edge).
//  2. Tap PLACE. The trade opens at market with those stops (you confirm first, the account is shown: DEMO or LIVE).
//  3. An open trade stays on the chart: a triangle on the candle where it was opened, a blue entry line with the profit / loss, and its SL / TP lines. Drag SL or TP and the change is sent to cTrader when you let go.
//     Pending orders (limit / stop placed in the Combat Station) show too; drag their price, SL or TP. A trade without a stop shows +SL / +TP: tap it, then drag the line.
//  Trades closed in the last 7 days stay as markers: a triangle where it opened, a dot where it closed, a dotted line between and the result.
//  Closing a trade or cancelling an order: the buttons in the list under the chart.
//
//  STOPS ARE IN PERCENT and are set in two steps. SL always shows as a negative % (the loss side), TP as a positive %. A new or touched line is in EDIT mode: drag it, then tap the tiny tick to SET it (the trade
//  is only changed at cTrader now) or the tiny X to cancel it and take it off the chart. Once set, the tick and X are gone and the line is locked: double tap its tag to edit it again.
//  TRAILING: +TSL is a trailing stop loss (cTrader keeps it the same % behind the live price). +TTP is a trailing take profit: the TP level stays as the trigger and the dotted line below it is the % the price may give back.
//  When the price touches the TP, the trade is not closed: a trailing stop that % behind takes over. The TP trigger is kept in this browser and is watched while this symbol's chart is open (see ttpGet / checkTtp).
//
// app.js calls: open() when a symbol opens, barHtml() + bind() when its page is drawn, extent() and draw() from chart(), and down() / move() / up() / hover() / near() from the chart's pointer handlers.
const Trade = (() => {
  const GREEN = '#089981', RED = '#F23645', BLUE = '#4A7CFF', GREY = '#9598A1', UPTXT = '#26A69A', DNTXT = '#EF5350';
  const num = Number.isFinite, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ls = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* blocked */ } } };
  const sq = t => String(t).replace(/[\s()]/g, '').toLowerCase();
  const token = () => 't' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  const money = n => (n === null || n === undefined || !num(n) ? '-' : (n >= 0 ? '+' : '') + Number(n).toFixed(2));
  const ask = (text, yes) => (typeof tg !== 'undefined' && tg && tg.showConfirm ? tg.showConfirm(text, ok => ok && yes()) : (confirm(text) && yes()));

  let sym = null, name = '', started = false, onStation = null, seq = 0, tq = null, tb = null;
  let env = ls.get('bj_stn_env') === 'live' ? 'live' : 'demo';
  let closed = [], closedAt = 0, st = null, list = null, ins = null, quote = null, status = 'loading', book = { positions: [], orders: [] }, sig = '';
  let editing = {}, lastTap = null, ttpBusy = false;
  let draft = null, drag = null, ovr = {}, lots = null, note = '', busy = false, amending = 0, rr = parseFloat(ls.get('bj_tr_rr')) > 0 ? parseFloat(ls.get('bj_tr_rr')) : 1;

  const canvas = () => document.getElementById('chart');
  const E_ = () => { const cv = canvas(); return cv && cv._tr && cv._tr.env; };
  const redraw = () => { const cv = canvas(), c = cv && cv._ctx; if (c) chart(cv, c.s, c.tf, c.name); };
  const alive = my => my === seq && !!canvas();
  const url = (p, o = {}) => '/api/station/' + p + '?' + new URLSearchParams({ env, ...o }).toString();
  const post = (p, b) => api('/api/station/' + p, { method: 'POST', body: JSON.stringify({ env, acct: '', ...b }) });
  const digits = () => (ins ? ins.digits : 2);
  const fmt = v => (num(v) ? Number(v).toFixed(digits()) : '-');
  const live = () => st && st.mode === 'live';
  const readOnly = () => !(st && st.canTrade && list && list.canTrade) || (env === 'live' && !live());
  const acctRow = () => ((st && st.accounts) || []).filter(x => x.live === (env === 'live'))[0] || null;
  // the price a stop or target is judged against: the side that closes the trade (a buy closes at the bid, a sell at the ask), same as the server check
  const closeRef = p => { const q = quote && (p.side === 'BUY' ? quote.bid : quote.ask); return num(q) && q > 0 ? q : (num(p.price) && p.price > 0 ? p.price : p.entry); };
  // percent helpers: a stop's % is its distance from a base price, signed so that the losing side is always negative (a sell's stop above the entry is negative too)
  const pctOf = (price, base, dir) => dir * (price - base) / base * 100;
  const pct = v => (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(2) + '%';
  const keyOf = (t, k) => `${t.kind}:${t.id ?? ''}:${k}`;
  // trailing take profit triggers: { tp, pct } per position, kept in this browser (cTrader has no such order)
  const TTP_KEY = 'bj_ttp_v1';
  const ttpAll = () => { try { return JSON.parse(ls.get(TTP_KEY) || '{}') || {}; } catch { return {}; } };
  const ttpGet = id => ttpAll()[env + ':' + id] || null;
  const ttpSet = (id, v) => { const a = ttpAll(), k = env + ':' + id; if (v) a[k] = v; else delete a[k]; ls.set(TTP_KEY, JSON.stringify(a)); };
  // a refresh from cTrader keeps the lines you are still editing
  const pruneOvr = () => { for (const k of Object.keys(ovr)) { const [kind, id, f] = k.split(':'), live = f === 'trail' ? editing[`${kind}:${id}:sl`] : editing[k]; if (!live) delete ovr[k]; } };
  const refOf = side => (quote ? (side === 'BUY' ? quote.ask : quote.bid) : (E_() ? (E_().price ?? E_().last) : NaN));

  // ---------------------------------------------------------------- lifecycle
  function open(id) {
    sym = id; started = false; seq++; stopTimers(); status = 'loading'; ins = null; quote = null; book = { positions: [], orders: [] }; sig = '';
    draft = null; drag = null; ovr = {}; note = ''; busy = false; amending = 0; editing = {}; lastTap = null;
  }
  function stopTimers() { clearInterval(tq); clearInterval(tb); tq = tb = null; }
  async function resolve(my) {
    status = 'loading'; render();
    try {
      st = await api('/api/station/state'); if (my !== seq) return;
      if (!st.linked) { status = 'unlinked'; return render(); }
      if (!list || list.env !== env || Date.now() - list.at > 300000) { const l = await api(url('arsenal')); if (my !== seq) return; list = { ...l, env, at: Date.now() }; }
      const s = list.symbols.find(x => sq(x.name) === sq(name));
      if (!s) { status = 'missing'; return render(); }
      const d = await api(url('instrument', { id: s.id })); if (my !== seq) return;
      ins = d; quote = d.quote || null;
      const saved = parseFloat(ls.get('bj_stn_lots'));
      lots = clamp(num(saved) && saved > 0 ? saved : d.minLots, d.minLots, d.maxLots);
      status = 'ready'; render(); await fetchBook(true); if (my !== seq) return; loadClosed(my);
      tq = setInterval(() => pollQuote(my), 2000); tb = setInterval(() => fetchBook(false, my), 3000);
    } catch (e) { if (my !== seq) return; status = 'error'; note = e.message; render(); }
  }
  async function pollQuote(my) {
    if (!alive(my)) return stopTimers();
    try {
      const r = await api(url('quotes', { ids: String(ins.id) })), q = (r.quotes || {})[ins.id]; if (!q || !alive(my)) return;
      quote = q; const b = document.getElementById('trBid'), a = document.getElementById('trAsk'); if (b) b.textContent = fmt(q.bid); if (a) a.textContent = fmt(q.ask);
      if (draft && !drag) redraw(); checkTtp();
    } catch { /* next tick */ }
  }
  // trades closed in the last 7 days on this symbol: they stay on the chart as a marker where they opened and where they closed
  async function loadClosed(my = seq) {
    closedAt = Date.now();
    try { const r = await api(url('history', { days: 7 })); if (!alive(my)) return; closed = (r.trades || []).filter(t => t.symbolId === ins.id && num(t.entry) && num(t.exit)); redraw(); } catch { /* next time */ }
  }
  async function fetchBook(force, my = seq) {
    if (!alive(my) || (!force && (drag || amending))) return;
    try {
      const r = await api(url('operations')); if (!alive(my) || drag || amending) return;
      const before = book.positions.length, allIds = new Set((r.positions || []).map(p => String(p.id)));
      const ta = ttpAll(); let tchg = false; for (const k of Object.keys(ta)) if (k.startsWith(env + ':') && !allIds.has(k.slice(env.length + 1))) { delete ta[k]; tchg = true; }          // a closed trade's trailing take profit is forgotten
      if (tchg) ls.set(TTP_KEY, JSON.stringify(ta));
      book = { positions: (r.positions || []).filter(p => p.symbolId === ins.id), orders: (r.orders || []).filter(o => o.symbolId === ins.id) };
      const s2 = JSON.stringify([book.positions.map(p => [p.id, p.lots, p.sl, p.tp, p.entry, p.trailing, JSON.stringify(ttpGet(p.id))]), book.orders.map(o => [o.id, o.lots, o.sl, o.tp, o.price])]);
      if (s2 !== sig) { sig = s2; pruneOvr(); render(); } else book.positions.forEach(p => { const el = document.querySelector(`[data-tpl="${p.id}"]`); if (el) { el.textContent = money(p.pnl); el.className = 'st-pl ' + (p.pnl > 0 ? 'up' : p.pnl < 0 ? 'down' : 'mut'); } });
      if (book.positions.length < before || Date.now() - closedAt > 30000) loadClosed(my);          // a trade just closed (or 30 s passed): refresh the closed markers
      redraw(); checkTtp();
    } catch { /* next tick */ }
  }
  // trailing take profit: when the price touches the TP trigger, the trade is not closed: the TP is dropped and a trailing stop loss, `pct` % behind the price, takes over (cTrader trails it from then on)
  async function checkTtp() {
    if (ttpBusy || drag || amending || readOnly() || !ins) return;
    for (const p of book.positions) {
      const t = ttpGet(p.id); if (!t || editing[`pos:${p.id}:tp`] || editing[`pos:${p.id}:ttp`]) continue;
      const dir = p.side === 'BUY' ? 1 : -1, ref = closeRef(p); if (!(dir > 0 ? ref >= t.tp : ref <= t.tp)) continue;
      ttpBusy = true; const sl = Number((ref * (1 - dir * t.pct / 100)).toFixed(digits()));
      try { await post('amend', { positionId: p.id, sl, tp: null, trailing: true }); ttpSet(p.id, null); note = `Trailing take profit reached on ${p.side} ${p.lots}: a trailing stop ${t.pct}% behind the price now runs the trade.`; }
      catch (e) { note = 'Trailing take profit reached but the stop could not be set: ' + e.message; }
      ttpBusy = false; await fetchBook(true); render(); redraw(); return;
    }
  }

  // ---------------------------------------------------------------- the bar under the chart
  const barHtml = () => '<div class="tr" id="trBar"></div>';
  function bind(opts = {}) {
    onStation = opts.openStation || null;
    if (!started) { started = true; name = opts.name || name; resolve(seq); } else render();
  }
  function html() {
    if (status === 'loading') return '<p class="small tr-line">Trading: connecting to your cTrader account...</p>';
    if (status === 'unlinked') return `<div class="tr-box"><p class="small">Link your cTrader account to buy and sell right on the chart.</p><button class="btn sm" data-t="station">OPEN COMBAT STATION</button></div>`;
    if (status === 'missing') return `<p class="small tr-line">${esc(name)} is not offered on your ${env} cTrader account, so it cannot be traded from here.</p>`;
    if (status === 'error') return `<p class="small down tr-line">${esc(note || 'Trading is not available right now.')}</p>`;
    const a = acctRow(), ro = readOnly(), d = ins, side = draft && draft.side, liveEnv = env === 'live';
    let h = `<div class="tr-head"><span class="st-env${liveEnv ? ' live' : ''}">${liveEnv ? 'LIVE' : 'DEMO'}</span><span class="small">${a ? esc(a.broker || 'cTrader') + ' &middot; ' + esc(a.login) + (a.balance !== undefined ? ' &middot; ' + Number(a.balance).toFixed(2) + (a.currency ? ' ' + esc(a.currency) : '') : '') : 'no ' + env + ' account'}</span></div>`;
    if (liveEnv) h += `<p class="st-warn tr-line">${live() ? 'LIVE ACCOUNT: orders use real money.' : 'LIVE is view-only here: this server only allows trading on demo.'}</p>`;
    else if (ro) h += '<p class="small tr-line">Read-only link: you can see prices and trades, but not trade. Allow trading in the Combat Station (Service profile).</p>';
    h += `<div class="st-px2 tr-px"><button class="st-sell${side === 'SELL' ? ' on' : ''}" data-t="SELL"${ro ? ' disabled' : ''}><small>SELL</small><b id="trBid">${quote ? fmt(quote.bid) : '-'}</b></button>
      <label class="tr-lots"><small>LOTS</small><span class="st-stp"><button type="button" data-l="-1" aria-label="Less">&minus;</button><input id="trLots" type="number" inputmode="decimal" step="${d.stepLots}" value="${lots}"><button type="button" data-l="1" aria-label="More">+</button></span></label>
      <button class="st-buy${side === 'BUY' ? ' on' : ''}" data-t="BUY"${ro ? ' disabled' : ''}><small>BUY</small><b id="trAsk">${quote ? fmt(quote.ask) : '-'}</b></button></div>`;
    if (draft) {
      h += `<div class="tr-draft"><div class="tr-tog"><button data-t="usl" class="${draft.useSl ? 'on' : ''}">${draft.trail ? 'TRAILING ' : ''}STOP LOSS ${draft.useSl ? dpct('sl') : 'OFF'}</button><button data-t="utp" class="${draft.useTp ? 'on' : ''}">TAKE PROFIT ${draft.useTp ? dpct('tp') : 'OFF'}</button></div>
        <p class="small" id="trInfo">${draftInfo()}</p>
        <div class="row"><button class="btn tr-go ${side === 'BUY' ? 'buy' : 'sell'}" data-t="place"${busy ? ' disabled' : ''}>${busy ? 'SENDING...' : `PLACE ${side} ${lots} ${esc(d.name)}`}</button><button class="btn ghost" data-t="cancel">CANCEL</button></div>
        <p class="small">Drag the red and green lines on the chart, then tap the tiny tick on a line to set it (X removes it). +TSL and +TTP add a trailing stop loss and a trailing take profit. Double tap a set line to change it.</p></div>`;
    } else h += '<p class="small tr-line">Tap BUY or SELL, then drag the stop loss and take profit lines on the chart (in %). Tap the tiny tick on a line to set it; double tap a set line to change it.</p>';
    if (note) h += `<p class="st-msg tr-note">${esc(note)}</p>`;
    if (book.positions.length) h += '<div class="tr-sec">OPEN ON THIS SYMBOL</div>' + book.positions.map(p => `<div class="st-pos ${p.side === 'BUY' ? 'b' : 's'}"><div class="st-ph"><em class="st-side ${p.side === 'BUY' ? 'b' : 's'}">${p.side} ${p.lots}</em><span class="small">entry <span class="px">${fmt(p.entry)}</span> &middot; ${p.trailing ? 'trailing ' : ''}SL <span class="px">${p.sl ? fmt(p.sl) : 'none'}</span> &middot; ${ttpGet(p.id) ? `trailing TP <span class="px">${fmt(ttpGet(p.id).tp)}</span> (${ttpGet(p.id).pct}% give-back)` : `TP <span class="px">${p.tp ? fmt(p.tp) : 'none'}</span>`}</span><span class="st-pl ${p.pnl > 0 ? 'up' : p.pnl < 0 ? 'down' : 'mut'}" data-tpl="${p.id}">${money(p.pnl)}</span></div>
      <div class="row"><button class="btn sm danger" data-t="close" data-id="${p.id}"${ro ? ' disabled' : ''}>CLOSE</button></div></div>`).join('');
    if (book.orders.length) h += '<div class="tr-sec">PENDING ORDERS</div>' + book.orders.map(o => `<div class="st-pos ${o.side === 'BUY' ? 'b' : 's'}"><div class="st-ph"><em class="st-side ${o.side === 'BUY' ? 'b' : 's'}">${esc(o.type)} ${o.side} ${o.lots}</em><span class="small">at <span class="px">${fmt(o.price)}</span> &middot; SL <span class="px">${o.sl ? fmt(o.sl) : 'none'}</span> &middot; TP <span class="px">${o.tp ? fmt(o.tp) : 'none'}</span></span></div>
      <div class="row"><button class="btn sm danger" data-t="ocancel" data-id="${o.id}"${ro ? ' disabled' : ''}>CANCEL ORDER</button></div></div>`).join('');
    return h;
  }
  const dpct = k => { const ref = refOf(draft.side); return num(ref) ? pct(pctOf(draft[k], ref, draft.dir)) : fmt(draft[k]); };
  function draftInfo() {
    if (!draft) return '';
    const ref = refOf(draft.side); if (!num(ref)) return '';
    const risk = draft.useSl ? Math.abs(ref - draft.sl) : null, reward = draft.useTp ? Math.abs(draft.tp - ref) : null;
    let s = `${draft.side} at market (about ${fmt(ref)})`;
    if (risk !== null) s += ` &middot; ${draft.trail ? 'trailing ' : ''}SL ${pct(pctOf(draft.sl, ref, draft.dir))}`;
    if (reward !== null) s += ` &middot; TP ${pct(pctOf(draft.tp, ref, draft.dir))}${draft.ttp ? ` (trailing, ${draft.ttp.toFixed(2)}% give-back)` : ''}`;
    if (risk && reward) s += ` &middot; <b>1 : ${(reward / risk).toFixed(2)}</b>`;
    return s;
  }
  function render() {
    const el = document.getElementById('trBar'); if (!el) return;
    const f = document.activeElement; if (f && f.tagName === 'INPUT' && el.contains(f)) return;      // do not pull the keyboard away while the lots are typed
    el.innerHTML = html();
    el.onclick = e => { const b = e.target.closest('button'); if (!b || b.disabled) return; if (b.dataset.l) return stepLots(Number(b.dataset.l)); if (b.dataset.t) act(b.dataset.t, b.dataset.id); };
    const li = el.querySelector('#trLots'); if (li) li.oninput = () => { const v = parseFloat(li.value); if (num(v) && v > 0) { lots = v; const p = el.querySelector('[data-t=place]'); if (p && draft) p.textContent = `PLACE ${draft.side} ${lots} ${ins.name}`; } };
  }
  function stepLots(dir) {
    const li = document.getElementById('trLots'), v = clamp((num(parseFloat(li.value)) ? parseFloat(li.value) : ins.minLots) + dir * ins.stepLots, ins.minLots, ins.maxLots);
    lots = Number(v.toFixed(6)); li.value = lots; const p = document.querySelector('#trBar [data-t=place]'); if (p && draft) p.textContent = `PLACE ${draft.side} ${lots} ${ins.name}`;
  }
  function act(a, id) {
    if (a === 'station') return onStation && onStation();
    if (a === 'BUY' || a === 'SELL') return arm(a);
    if (a === 'cancel') { draft = null; dropDraftEditing(); note = ''; render(); return redraw(); }
    if (a === 'usl' || a === 'utp') { const u = a === 'usl' ? 'useSl' : 'useTp'; draft[u] = !draft[u]; if (draft[u]) editing[a === 'usl' ? 'draft::sl' : 'draft::tp'] = true; else if (a === 'usl') draft.trail = false; else { draft.ttp = null; editing['draft::ttp'] = false; } render(); return redraw(); }
    if (a === 'place') return place();
    if (a === 'close') { const p = book.positions.find(x => String(x.id) === String(id)); if (!p) return; return ask(`Close ${p.lots} lot ${p.symbol}?${env === 'live' ? '\nLIVE ACCOUNT (real money)' : ''}`, () => run(() => post('close', { positionId: p.id }), 'Closed.')); }
    if (a === 'ocancel') return ask('Cancel this pending order?', () => run(() => post('cancel', { orderId: id }), 'Order cancelled.'));
  }
  const dropDraftEditing = () => { for (const k of Object.keys(editing)) if (k.startsWith('draft:')) delete editing[k]; };
  async function run(fn, okMsg) {
    amending++; note = '';
    try { const r = await fn(); note = r.message || okMsg; } catch (e) { note = e.message; }
    amending--; await fetchBook(true); render(); redraw();
  }

  // a draft: the live price as entry, one ATR of stop (never less than two label heights on screen), the target at the ratio you used last
  function arm(side) {
    const E = E_(); if (!E) { note = 'The chart is not ready yet.'; return render(); }
    const dir = side === 'BUY' ? 1 : -1, ref = refOf(side), ppx = (E.hi - E.lo) / (E.Hh - 14 - E.TOP), risk = riskGuess(E, ppx);
    if (!num(ref) || !num(risk)) { note = 'No live price yet.'; return render(); }
    draft = { side, dir, sl: ref - dir * risk, tp: ref + dir * risk * rr, useSl: true, useTp: true, trail: false, ttp: null }; dropDraftEditing(); editing['draft::sl'] = editing['draft::tp'] = true; note = ''; render(); redraw();   // both lines start in edit mode: drag, then tick to set
  }
  const riskGuess = (E, ppx) => Math.max((E.atr && E.atr[E.tf]) || 0, (ppx || (E.hi - E.lo) / (E.Hh - 14 - E.TOP)) * E.LH * 2);
  function place() {
    if (busy || !draft) return;
    const d = draft, l = parseFloat(document.getElementById('trLots').value);
    if (!(l > 0)) { note = 'Enter the volume in lots.'; return render(); }
    lots = l; const sl = d.useSl ? Number(d.sl.toFixed(digits())) : null, tp = d.useTp ? Number(d.tp.toFixed(digits())) : null, trailing = !!(sl && d.trail), ttp = tp && d.ttp > 0 ? Number(d.ttp.toFixed(2)) : null;
    ask(`${d.side} MARKET ${lots} lot ${ins.name}\n${trailing ? 'Trailing stop loss' : 'Stop loss'} ${sl ?? 'none'}, ${ttp ? 'trailing take profit ' + tp + ' (' + ttp + '% give-back, watched in this app)' : 'take profit ' + (tp ?? 'none')}\n${env === 'live' ? 'LIVE ACCOUNT (real money)' : 'DEMO account'}`, async () => {
      busy = true; note = ''; render();
      try {
        const r = await post('order', { symbolId: ins.id, side: d.side, type: 'market', lots, sl, tp: ttp ? null : tp, trailing, token: token() });
        if (ttp) { if (r.positionId) ttpSet(r.positionId, { tp, pct: ttp }); else note = 'The trailing take profit was not set: the order has no fill yet.'; }
        ls.set('bj_stn_lots', String(lots)); if (sl && tp) { rr = Math.abs(tp - (r.price || refOf(d.side))) / Math.abs((r.price || refOf(d.side)) - sl); if (num(rr) && rr > 0) ls.set('bj_tr_rr', String(Math.round(rr * 100) / 100)); else rr = 1; }
        note = note || r.message || 'Order sent.'; draft = null; dropDraftEditing();
      } catch (e) { note = e.message; }
      busy = false; await fetchBook(true); render(); redraw();
    });
  }

  // ---------------------------------------------------------------- chart hooks
  // price range the draft and the trades need, so chart() keeps them on screen
  function extent() {
    if (status !== 'ready') return null; let lo = Infinity, hi = -Infinity; const add = v => { if (num(v) && v > 0) { lo = Math.min(lo, v); hi = Math.max(hi, v); } };
    book.positions.forEach(p => { add(p.entry); add(p.sl); add(p.tp); const t = ttpGet(p.id), dr = p.side === 'BUY' ? 1 : -1; if (t) { add(t.tp); add(t.tp * (1 - dr * t.pct / 100)); } }); book.orders.forEach(o => { add(o.price); add(o.sl); add(o.tp); });
    if (draft) { add(refOf(draft.side)); if (draft.useSl) add(draft.sl); if (draft.useTp) { add(draft.tp); if (draft.ttp) add(draft.tp * (1 - draft.dir * draft.ttp / 100)); } }
    return lo <= hi ? [lo, hi] : null;
  }
  const val = (kind, id, k, orig) => (ovr[`${kind}:${id}:${k}`] ?? orig);

  function draw(g, cv, E) {
    const geo = cv._tr = { env: E, hits: [] };
    if (status !== 'ready' || !ins) return;
    const { W, Hh, FS, LH, MONO, Y, taken, plotW, step, ivl, cs0 } = E, d = ins.digits;
    const X = t => (t - cs0) / ivl * step + step / 2, f = v => Number(v).toFixed(d), H = LH + 2;
    g.font = `${FS}px ${MONO}`; g.textBaseline = 'middle'; g.textAlign = 'left'; g.setLineDash([]);
    const line = (y, x0, col, dash, w = 1.5) => { g.strokeStyle = col; g.lineWidth = w; g.setLineDash(dash); g.beginPath(); g.moveTo(x0, y); g.lineTo(W, y); g.stroke(); g.setLineDash([]); g.lineWidth = 1; };
    const axisTag = (price, y, bg) => { const t = f(price), w = E.tw(t), top = clamp(y - H / 2, 1, Hh - H - 1), x = W - w - 2; g.fillStyle = bg; g.fillRect(x, top, w, H); g.fillStyle = '#fff'; g.fillText(t, x + 5, top + H / 2 + .5); taken.push({ x, y: top, w, h: H }); };
    const pill = (text, x, y, col, fg) => {
      const w = E.tw(text) + 2, top = clamp(y - H / 2, 1, Hh - H - 1), left = clamp(x, 2, Math.max(2, plotW - w - 2)), r = { x: left, y: top, w, h: H };
      g.fillStyle = 'rgba(0,0,0,.88)'; g.fillRect(r.x, r.y, r.w, r.h); g.strokeStyle = col; g.lineWidth = 1.2; g.strokeRect(r.x + .5, r.y + .5, r.w - 1, r.h - 1); g.lineWidth = 1;
      g.fillStyle = fg || col; g.font = `700 ${FS}px ${MONO}`; g.fillText(text, r.x + 6, r.y + r.h / 2 + .5); g.font = `${FS}px ${MONO}`; taken.push(r); return r;
    };
    // tiny buttons next to a line's tag while it is in edit mode: the tick sets it, the X cancels it and takes it off the chart
    const small = (x, y, sz, col, glyph) => {
      const r = { x, y, w: sz, h: sz }; g.fillStyle = glyph === 'ok' ? 'rgba(8,153,129,.95)' : 'rgba(0,0,0,.88)'; g.fillRect(r.x, r.y, r.w, r.h); g.strokeStyle = glyph === 'ok' ? '#fff' : col; g.lineWidth = 1; g.strokeRect(r.x + .5, r.y + .5, r.w - 1, r.h - 1);
      g.lineWidth = 1.7; const m = Math.max(3, Math.round(sz / 4)), cx = r.x + sz / 2, cy = r.y + sz / 2; g.beginPath();
      if (glyph === 'ok') { g.moveTo(cx - m, cy); g.lineTo(cx - m / 3, cy + m * .75); g.lineTo(cx + m, cy - m * .75); } else { g.moveTo(cx - m + 1, cy - m + 1); g.lineTo(cx + m - 1, cy + m - 1); g.moveTo(cx + m - 1, cy - m + 1); g.lineTo(cx - m + 1, cy + m - 1); }
      g.stroke(); g.lineWidth = 1; taken.push(r); return r;
    };
    const buttons = (r, key, t, stopName, col) => {
      const sz = Math.max(13, r.h - 3), y0 = r.y + (r.h - sz) / 2, ok = small(r.x + r.w + 4, y0, sz, col, 'ok'), no = small(ok.x + ok.w + 4, y0, sz, col, 'x');
      geo.hits.push({ k: 'ok', key, stop: stopName, target: t, pill: ok, y: ok.y + sz / 2 }); geo.hits.push({ k: 'del', key, stop: stopName, target: t, pill: no, y: no.y + sz / 2 });
    };
    // one stop line (SL or TP) with its tag, in percent from `base` (a trailing stop: from the live price). A line being edited can be dragged and has the tick / X; a set line is locked until its tag is double tapped.
    // o: trail (this SL trails), live (live price), ttp (trailing take profit give-back %), canAdd, noTrail (no trailing here: pending orders)
    const stop = (k, price, base, dir, t, o = {}) => {
      const col = k === 'sl' ? RED : GREEN, key = keyOf(t, k), ed = !!editing[key], trail = k === 'sl' && !!o.trail;
      if (!num(price)) {                                                                  // no stop set: "+SL" (and "+TSL") sit on the losing side of the entry, "+TP" on the winning side
        if (!o.canAdd) return; const y0 = Y(base) + (k === 'sl' ? dir : -dir) * (H + 4), a = pill('+' + k.toUpperCase(), 2, y0, col); geo.hits.push({ k: 'add', stop: k, target: t, pill: a, y: a.y + a.h / 2 });
        if (k === 'sl' && !o.noTrail) { const b = pill('+TSL', a.x + a.w + 6, y0, col); geo.hits.push({ k: 'add', stop: 'tsl', target: t, pill: b, y: b.y + b.h / 2 }); }
        return; }
      const y = Y(price); g.fillStyle = k === 'sl' ? 'rgba(242,54,69,.08)' : 'rgba(8,153,129,.08)'; g.fillRect(0, Math.min(y, Y(base)), W, Math.abs(y - Y(base)));
      line(y, 0, col, trail ? [10, 3, 2, 3] : [6, 4]);
      const r = pill(`${trail ? 'T' : ''}${k.toUpperCase()} ${pct(pctOf(price, trail && num(o.live) ? o.live : base, dir))}`, 2, y, col); axisTag(price, y, col);
      geo.hits.push({ k, key, target: t, pill: r, y, locked: !ed });
      if (ed) buttons(r, key, t, k, col);
      else if (!o.noTrail && !(k === 'tp' && num(o.ttp)) && !trail && (k === 'tp' || k === 'sl')) { const b = pill(k === 'sl' ? '+TSL' : '+TTP', r.x + r.w + 6, y, col); geo.hits.push({ k: 'add', stop: k === 'sl' ? 'tsl' : 'ttp', target: t, pill: b, y: b.y + b.h / 2 }); }
      if (k === 'tp' && !o.noTrail && num(o.ttp) && o.ttp > 0) {                      // trailing take profit: a dotted line the give-back % behind the TP
        const tp2 = price * (1 - dir * o.ttp / 100), ty = Y(tp2), tk = keyOf(t, 'ttp'), te = !!editing[tk];
        line(ty, 0, GREEN, [1, 4]); const tr = pill(`TTP -${Number(o.ttp).toFixed(2)}%`, 2, ty, GREEN); axisTag(tp2, ty, GREEN);
        geo.hits.push({ k: 'ttp', key: tk, target: t, pill: tr, y: ty, locked: !te, tp: price }); if (te) buttons(tr, tk, t, 'ttp', GREEN);
      }
    };
    // closed trades (last 7 days): dim triangle where it opened, dot where it closed, a thin line between, and the result
    for (const t of closed) {
      const dir = t.side === 'BUY' ? 1 : -1, te = Math.floor(t.time / 1000), xe = X(te), win = t.pnl >= 0, col = win ? GREEN : RED, ye = Y(t.exit), yo = Y(t.entry), to = t.opened ? Math.floor(t.opened / 1000) : null, xo = to ? X(to) : null;
      if ((xo === null ? xe : Math.max(xo, xe)) < 0 || (xo === null ? xe : Math.min(xo, xe)) > plotW) continue;
      g.save(); g.globalAlpha = .85; g.strokeStyle = col; g.fillStyle = col;
      if (xo !== null) { g.setLineDash([3, 3]); g.beginPath(); g.moveTo(xo, yo); g.lineTo(xe, ye); g.stroke(); g.setLineDash([]);
        if (xo >= 0 && xo <= plotW) { g.strokeStyle = '#fff'; g.lineWidth = 1; g.beginPath(); if (dir > 0) { g.moveTo(xo, yo - 3); g.lineTo(xo - 6, yo + 8); g.lineTo(xo + 6, yo + 8); } else { g.moveTo(xo, yo + 3); g.lineTo(xo - 6, yo - 8); g.lineTo(xo + 6, yo - 8); } g.closePath(); g.fill(); g.stroke(); } }
      if (xe >= 0 && xe <= plotW) { g.beginPath(); g.arc(xe, ye, 4, 0, Math.PI * 2); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1; g.stroke();
        const lab = money(t.pnl), lw = E.tw(lab); g.font = `700 ${FS}px ${MONO}`; g.fillStyle = win ? UPTXT : DNTXT; g.fillText(lab, clamp(xe - lw / 2 + 5, 2, plotW - lw), clamp(ye + (dir > 0 ? -12 : 14), 8, Hh - 8)); g.font = `${FS}px ${MONO}`; }
      g.restore();
    }
    // open trades
    for (const p of book.positions) {
      const dir = p.side === 'BUY' ? 1 : -1, tOpen = p.opened ? Math.floor(p.opened / 1000) : null, xo = tOpen ? X(tOpen) : 0, L = 0, yE = Y(p.entry), tgt = { kind: 'pos', id: p.id, dir, base: p.entry };
      line(yE, L, BLUE, [], 1.5);
      if (tOpen && xo >= 0 && xo <= plotW) {                                          // where it was opened: a triangle on that candle, pointing the way of the trade
        g.fillStyle = dir > 0 ? GREEN : RED; g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.beginPath();
        if (dir > 0) { g.moveTo(xo, yE - 3); g.lineTo(xo - 7, yE + 10); g.lineTo(xo + 7, yE + 10); } else { g.moveTo(xo, yE + 3); g.lineTo(xo - 7, yE - 10); g.lineTo(xo + 7, yE - 10); }
        g.closePath(); g.fill(); g.stroke(); g.lineWidth = 1;
      }
      const pl = num(p.pnl) ? p.pnl : null, er = pill(`${p.side} ${p.lots}${pl === null ? '' : '  ' + money(pl)}`, 2, yE, BLUE, pl === null ? '#fff' : pl >= 0 ? UPTXT : DNTXT);
      axisTag(p.entry, yE, BLUE);
      const pk = f => `pos:${p.id}:${f}`, ts = ttpGet(p.id), tpct = ovr[pk('ttp')] !== undefined ? ovr[pk('ttp')] : (ts ? ts.pct : null);
      const tpV = tpct !== null ? (ovr[pk('tp')] ?? (ts ? ts.tp : p.tp)) : val('pos', p.id, 'tp', p.tp);
      stop('sl', val('pos', p.id, 'sl', p.sl), p.entry, dir, tgt, { trail: ovr[pk('trail')] ?? p.trailing, live: closeRef(p), canAdd: true });
      stop('tp', tpV, p.entry, dir, tgt, { ttp: tpct, canAdd: true });
      void er;
    }
    // pending orders
    for (const o of book.orders) {
      const dir = o.side === 'BUY' ? 1 : -1, px = val('ord', o.id, 'px', o.price), tC = o.created ? Math.floor(o.created / 1000) : null, L = 0, y = Y(px), tgt = { kind: 'ord', id: o.id, dir, base: px };
      line(y, L, BLUE, [3, 4], 1.5); const r = pill(`${o.type} ${o.side} ${o.lots}`, 2, y, BLUE, '#fff'); axisTag(px, y, BLUE);
      geo.hits.push({ k: 'px', target: { ...tgt, base: o.price }, pill: r, y, locked: false });
      stop('sl', val('ord', o.id, 'sl', o.sl), px, dir, tgt, { canAdd: true, noTrail: true }); stop('tp', val('ord', o.id, 'tp', o.tp), px, dir, tgt, { canAdd: true, noTrail: true });
    }
    // the draft (not sent yet)
    if (draft) {
      const ref = refOf(draft.side); if (num(ref)) {
        const y = Y(ref), tgt = { kind: 'draft', dir: draft.dir, base: ref };
        line(y, 0, GREY, [2, 4], 1.2); pill(`${draft.side} ${lots} (market)`, 2, y, GREY, '#fff'); axisTag(ref, y, '#5a5e6a');
        stop('sl', draft.useSl ? draft.sl : null, ref, draft.dir, tgt, { trail: draft.trail, live: ref, canAdd: true }); stop('tp', draft.useTp ? draft.tp : null, ref, draft.dir, tgt, { ttp: draft.ttp, canAdd: true });
      }
    }
    g.lineWidth = 1; g.textBaseline = 'alphabetic'; g.font = `${FS}px ${MONO}`;
  }

  // ---------------------------------------------------------------- pointer handling
  function local(cv, e) { const E = cv._tr.env, r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left - cv.clientLeft) * E.W / cv.clientWidth, y: (e.clientY - r.top - cv.clientTop) * E.Hh / cv.clientHeight }; }
  const inRect = (pt, r, m) => pt.x >= r.x - m && pt.x <= r.x + r.w + m && pt.y >= r.y - m && pt.y <= r.y + r.h + m;
  const reachFor = e => (e.pointerType === 'mouse' || e.type === 'mousemove' ? 11 : 22);
  const isBtn = h => h.k === 'add' || h.k === 'del' || h.k === 'ok';
  function pick(cv, pt, reach) {
    const geo = cv._tr; if (!geo || status !== 'ready') return null; let best = null, bd = Infinity;
    for (const h of geo.hits) if (isBtn(h) && inRect(pt, h.pill, h.k === 'add' ? 6 : (reach > 12 ? 4 : 2))) {   // buttons first; the nearest one wins, so the tick and the X next to each other do not get mixed up
      const dd = Math.hypot(pt.x - (h.pill.x + h.pill.w / 2), pt.y - (h.pill.y + h.pill.h / 2)); if (dd < bd) { bd = dd; best = h; } }
    if (best) return best;
    for (const h of geo.hits) {
      if (isBtn(h)) continue;
      const hit = inRect(pt, h.pill, Math.max(0, reach - 12)) || (!h.locked && pt.x >= geo.env.plotW - 6 && Math.abs(pt.y - h.y) <= reach);   // a locked line only answers on its tag, so dragging the chart past it still pans
      if (hit) { const dd = Math.abs(pt.y - h.y); if (dd < bd) { bd = dd; best = h; } }
    }
    return best;
  }
  const near = (cv, t) => { if (!cv._tr) return false; return !!pick(cv, local(cv, t), 24); };
  function down(cv, e) {
    if (!cv._tr || status !== 'ready') return false;
    const h = pick(cv, local(cv, e), reachFor(e)); if (!h) return false;
    if (h.k === 'add') { addStop(h); return true; }
    if (h.k === 'ok') { okStop(h); return true; }
    if (h.k === 'del') { delStop(h); return true; }
    if (h.locked) { dblTap(h); return true; }                                         // a set line: only a double tap on its tag opens it for editing
    if (h.target.kind !== 'draft' && readOnly()) { note = 'Read-only: trading is not allowed on this account.'; render(); return true; }
    const E = cv._tr.env; drag = { h, pid: e.pointerId, val: null }; cv._freeze = { lo: E.lo, hi: E.hi }; return true;
  }
  function dblTap(h) {
    const now = Date.now();
    if (lastTap && lastTap.key === h.key && now - lastTap.t < 400) {
      lastTap = null;
      if (h.target.kind !== 'draft' && readOnly()) { note = 'Read-only: trading is not allowed on this account.'; return render(); }
      editing[h.key] = true; return redraw();
    }
    lastTap = { key: h.key, t: now };
  }
  function move(cv, e) {
    if (!drag || e.pointerId !== drag.pid) return false;
    const E = cv._tr && cv._tr.env; if (!E) { drag = null; return true; }
    const { h } = drag, t = h.target, gap = Math.max(Math.pow(10, -E.digits), (E.hi - E.lo) * .002);
    let v = E.toPrice(local(cv, e).y); v = Number(Math.max(v, Math.pow(10, -E.digits)).toFixed(E.digits));
    const P = t.kind === 'pos' ? book.positions.find(x => x.id === t.id) : null;
    const base = t.kind === 'draft' ? refOf(draft.side) : P ? closeRef(P) : t.kind === 'ord' && h.k !== 'px' ? val('ord', t.id, 'px', t.base) : t.base;   // open trade: the live price (a buy's stop can sit above its entry once in profit, never above the price)
    if (h.k === 'ttp') v = Number(clamp(t.dir * (h.tp - v) / h.tp * 100, 0.01, 50).toFixed(2));         // the give-back line: its distance behind the TP, in percent
    else if (h.k === 'sl') v = t.dir > 0 ? Math.min(v, base - gap) : Math.max(v, base + gap);
    else if (h.k === 'tp') v = t.dir > 0 ? Math.max(v, base + gap) : Math.min(v, base - gap);
    drag.val = v;
    if (t.kind === 'draft') draft[h.k] = v; else ovr[`${t.kind}:${t.id}:${h.k}`] = v;
    const inf = document.getElementById('trInfo'); if (inf && t.kind === 'draft') inf.innerHTML = draftInfo();
    redraw(); return true;
  }
  function up(cv, e) {
    if (!drag || e.pointerId !== drag.pid) return;
    const d = drag; drag = null; cv._freeze = null;
    if (d.h.k === 'px' && d.val !== null && d.h.target.kind === 'ord') { const v = Number(d.val.toFixed(digits())); return run(() => post('amend-order', { orderId: d.h.target.id, price: v }), 'Order updated.'); }   // a pending order's price still moves when you let go
    if (d.h.target.kind === 'draft') render();
    redraw();                                                                          // SL / TP / trailing lines only move on the chart: the tick sends them
  }
  function hover(cv, e) {                                                          // mouse only: true when a trade line is under the pointer
    if (!cv._tr || drag || status !== 'ready') return false;
    const h = pick(cv, local(cv, e), 11); if (!h) return false;
    cv.style.cursor = isBtn(h) || h.locked ? 'pointer' : 'ns-resize'; return true;
  }
  // "+SL" / "+TSL" / "+TP" / "+TTP": put a line one stop-distance away on the correct side of the live price in EDIT mode (SL on the negative side, TP on the positive side); nothing is sent until you tap the tick
  function addStop(h) {
    const E = E_(), t = h.target; if (!E) return;
    const risk = riskGuess(E), P = t.kind === 'pos' ? book.positions.find(x => x.id === t.id) : null, ref = t.kind === 'draft' ? refOf(draft.side) : P ? closeRef(P) : t.base;
    const nm = h.stop, f = nm === 'tsl' ? 'sl' : nm, tr = nm === 'tsl';
    const v = Number((ref - (f === 'sl' ? 1 : -1) * t.dir * risk * (f === 'sl' ? 1 : rr)).toFixed(digits()));
    const give = Number(clamp(Math.round(risk / ref * 50 * 100) / 100, 0.05, 50).toFixed(2));          // first give-back: half the stop distance, in percent
    if (nm === 'ttp') {
      if (t.kind === 'draft') draft.ttp = give; else ovr[keyOf(t, 'ttp')] = give; editing[keyOf(t, 'ttp')] = true; if (t.kind === 'draft') render(); return redraw();
    }
    if (t.kind === 'draft') { draft[f] = v; draft[f === 'sl' ? 'useSl' : 'useTp'] = true; if (f === 'sl') draft.trail = tr; editing[keyOf(t, f)] = true; render(); return redraw(); }
    ovr[keyOf(t, f)] = v; if (f === 'sl') ovr[keyOf(t, 'trail')] = tr; editing[keyOf(t, f)] = true; redraw();
  }
  // the tiny tick: set the line. A draft just locks it; an open trade or order is amended at cTrader now (a trailing take profit is kept in this browser and the broker TP is dropped)
  function okStop(h) {
    const t = h.target, k = h.stop; editing[h.key] = false;
    if (t.kind === 'draft') { render(); return redraw(); }
    if (readOnly()) { note = 'Read-only: trading is not allowed on this account.'; delete ovr[h.key]; render(); return redraw(); }
    const P = t.kind === 'pos' ? book.positions.find(x => x.id === t.id) : null, O = t.kind === 'ord' ? book.orders.find(x => x.id === t.id) : null, dg = digits();
    if (!P && !O) return redraw();
    const g2 = f => ovr[keyOf(t, f)], clr = f => { delete ovr[keyOf(t, f)]; };
    if (O) { const v = g2(k); clr(k); if (v === undefined) return redraw(); return run(() => post('amend-order', { orderId: t.id, [k]: Number(v.toFixed(dg)) }), 'Order updated.'); }
    if (k === 'sl') {
      const v = g2('sl'), tr = g2('trail'); clr('sl'); clr('trail'); if (v === undefined && tr === undefined) return redraw();
      const trailing = tr ?? !!P.trailing; return run(() => post('amend', { positionId: t.id, sl: Number((v ?? P.sl).toFixed(dg)), trailing }), trailing ? 'Trailing stop loss set.' : 'Stop loss updated.');
    }
    const ts = ttpGet(t.id), pc = g2('ttp'), tpv = g2('tp'); clr('tp'); clr('ttp'); editing[keyOf(t, 'tp')] = false; editing[keyOf(t, 'ttp')] = false;
    const tpNew = tpv ?? (ts ? ts.tp : P.tp), pcNew = pc !== undefined ? pc : (ts ? ts.pct : null);
    if (num(pcNew) && num(tpNew)) {                                                    // trailing take profit: the trigger lives here, cTrader keeps no TP that would close the trade early
      ttpSet(t.id, { tp: Number(tpNew.toFixed(dg)), pct: pcNew }); note = 'Trailing take profit set. It is watched while this symbol is open in the app.';
      if (P.tp) return run(() => post('amend', { positionId: t.id, tp: null }), note); render(); return redraw();
    }
    if (tpv === undefined) return redraw();
    return run(() => post('amend', { positionId: t.id, tp: Number(tpNew.toFixed(dg)) }), 'Take profit updated.');
  }
  // the tiny X: cancel the line and take it off the chart (a draft just drops it; an open trade or order is amended at cTrader; a trailing take profit is dropped from here)
  function delStop(h) {
    const t = h.target, k = h.stop; editing[h.key] = false;
    if (t.kind === 'draft') {
      if (k === 'sl') { draft.useSl = false; draft.trail = false; } else if (k === 'tp') { draft.useTp = false; draft.ttp = null; editing['draft::ttp'] = false; } else draft.ttp = null;
      render(); return redraw();
    }
    const P = t.kind === 'pos' ? book.positions.find(x => x.id === t.id) : null, O = t.kind === 'ord' ? book.orders.find(x => x.id === t.id) : null, ts = P ? ttpGet(t.id) : null;
    const clr = f => { delete ovr[keyOf(t, f)]; };
    const sent = (kindLabel, fn, msg) => { if (readOnly()) { note = 'Read-only: trading is not allowed on this account.'; render(); return; }
      if (env === 'live') ask(`Remove the ${kindLabel}?\nLIVE ACCOUNT (real money)`, () => run(fn, msg)); else run(fn, msg); };           // demo: one tap; live: confirm first
    if (k === 'ttp') { clr('ttp'); if (ts) { ttpSet(t.id, null); const tp = ts.tp; return sent('trailing take profit', () => post('amend', { positionId: t.id, tp }), 'Trailing take profit removed: it is a normal take profit again.'); } return redraw(); }
    if (k === 'tp' && ts) { clr('tp'); clr('ttp'); editing[keyOf(t, 'ttp')] = false; ttpSet(t.id, null); note = 'Take profit removed.'; if (P.tp) return sent('take profit', () => post('amend', { positionId: t.id, tp: null }), 'Take profit removed.'); render(); return redraw(); }
    clr(k); if (k === 'sl') clr('trail'); if (k === 'tp') { clr('ttp'); editing[keyOf(t, 'ttp')] = false; }
    const cur = (P || O)[k]; if (!cur) return redraw();                               // it was only drawn here, never sent
    const label = k === 'sl' ? (P && P.trailing ? 'trailing stop loss' : 'stop loss') : 'take profit';
    if (P) return sent(label, () => post('amend', { positionId: t.id, [k]: null }), `${label[0].toUpperCase() + label.slice(1)} removed.`);
    return sent(label, () => post('amend-order', { orderId: t.id, [k]: null }), `${label[0].toUpperCase() + label.slice(1)} removed.`);
  }

  return { open, barHtml, bind, extent, draw, down, move, up, hover, near };
})();
