// TRADE ON THE CHART: buy / sell the symbol you are looking at, with draggable stop loss and take profit lines, and your open trades drawn on the chart.
//
//  Uses the same cTrader link and server routes as the Cockpit (/api/station/*), so nothing new is needed on the server.
//  1. Tap BUY or SELL under the chart. A draft appears: the live price, a red STOP LOSS line and a green TAKE PROFIT line. Drag the lines (tag on the line, or the price tag on the right edge).
//  2. Tap PLACE. The trade opens at market with those stops (you confirm first, the account is shown: DEMO or LIVE).
//  3. An open trade stays on the chart: a triangle on the candle where it was opened, a blue entry line with the profit / loss, and its SL / TP lines. Drag SL or TP and the change is sent to cTrader when you let go.
//     Pending orders (limit / stop placed in the Cockpit) show too; drag their price, SL or TP. A trade without a stop shows +SL / +TP: tap it, then drag the line.
//  Trades closed in the last 7 days stay as markers: a triangle where it opened, a dot where it closed, a dotted line between and the result.
//  Closing a trade or cancelling an order: the buttons in the list under the chart.
//
//  EVERY STOP LINE IS SET IN TWO STEPS. A new or touched line is in EDIT mode: drag it, then tap the tiny tick to SET it (the trade is only changed now) or the tiny X to cancel it and take it off the chart.
//  Once set, the tick and X are gone and the line is locked: double tap its tag to edit it again. SL shows as a negative distance (the loss side), TP as a positive one: plain price distance, not percent.
//  TRAILING lines are kept by the SERVER (server/trailguard.js), so they work with the app closed. Each one has TWO lines on the chart:
//    the TRIGGER line (an amount of profit, in money): the trailing only starts once the trade is that much in profit; it is drawn at the price where that profit is reached. Drag it to change the amount.
//    the PERCENT line: how closely it then trails the best price (x% behind it). Before it starts it is drawn where it would begin; once on it follows the trade. Drag it to change the %.
//    +TSL  trailing stop loss: once triggered, the stop is kept x% behind the best price (only ever tightens).
//    +TTP  trailing take profit: once triggered, the trade is closed when the price falls x% back from its best price. The normal TP works independently next to it.
//  The tick and X sit on the percent line; double tap either line's tag to edit the pair again.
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
  // COCKPIT MODE (Terminal > Cockpit > Intel): the same pending order and trailing lines on the Cockpit chart (#stChart), for the account the Cockpit is on. Nothing else of this page is drawn there
  // (the Cockpit draws the open and closed trade markers itself); notes (results, errors) go to the Cockpit's message line.
  let cockpit = false, acct = '', cbTell = null;
  let env = ls.get('bj_stn_env') === 'live' ? 'live' : 'demo';
  let closed = [], closedAt = 0, st = null, list = null, ins = null, quote = null, status = 'loading', book = { positions: [], orders: [] }, sig = '';
  let editing = {}, lastTap = null;
  let draft = null, drag = null, ovr = {}, lots = null, note = '', busy = false, amending = 0, rr = parseFloat(ls.get('bj_tr_rr')) > 0 ? parseFloat(ls.get('bj_tr_rr')) : 1;

  // SINGLE CLICK TRADING (its own switch on this page): with it ON, BUY / SELL send a market order at once, with the lots chosen here (the symbol's minimum until you change it), no stops and no confirmation.
  let sctOn = ls.get('bj_tr_sct') === '1', sctNote = '', sctTimer = null;
  const sctStore = () => { try { return JSON.parse(ls.get('bj_tr_sctlots') || '{}') || {}; } catch { return {}; } };
  const sctLot = () => { if (!ins) return null; const v = sctStore()[sq(name)]; return clamp(num(v) && v > 0 ? v : ins.minLots, ins.minLots, ins.maxLots); };
  const sctSave = v => { const m = sctStore(); m[sq(name)] = v; ls.set('bj_tr_sctlots', JSON.stringify(m)); };
  const baseLots = () => { const saved = parseFloat(ls.get('bj_stn_lots')); return clamp(num(saved) && saved > 0 ? saved : ins.minLots, ins.minLots, ins.maxLots); };
  const sctFlash = t => { sctNote = t; clearTimeout(sctTimer); sctTimer = setTimeout(() => { sctNote = ''; if (typeof liveDockDraw === 'function') liveDockDraw(); }, 6000); };
  function sctToggle(want) {                                                       // want: true = ON, false = OFF, nothing = flip
    const nx = want === undefined ? !sctOn : !!want; if (nx === sctOn) return;
    sctOn = nx; ls.set('bj_tr_sct', sctOn ? '1' : '0'); sctNote = '';
    if (ins) lots = sctOn ? sctLot() : baseLots();
    if (sctOn) { draft = null; dropDraftEditing(); note = ''; }
    render(); redraw();
  }
  function sctBump(dir) {
    if (!ins) return; const v = Number(clamp(sctLot() + dir * ins.stepLots, ins.minLots, ins.maxLots).toFixed(6));
    sctSave(v); lots = v; const li = document.getElementById('trLots'); if (li) li.value = v; render();
  }
  function sctSet(v) {                                                              // typed lots (from the full screen controls): kept; returns what will really be used (within the symbol's limits)
    if (ins && num(v) && v > 0) { sctSave(v); lots = sctLot(); const li = document.getElementById('trLots'); if (li && li !== document.activeElement) li.value = lots; }
    return ins ? sctLot() : v;
  }
  const sctApi = () => ({ on: sctOn, lots: sctOn && ins && status === 'ready' ? String(sctLot()) : '', step: sctBump, set: sctSet, toggle: sctToggle, note: sctNote });
  async function quick(side) {                                                      // the one tap: a market order at once
    if (busy) return;
    if (status !== 'ready' || !ins) { sctFlash('Trading is not ready yet.'); return render(); }
    if (readOnly()) { sctFlash(env === 'live' && !live() ? 'LIVE is view-only here.' : 'Read-only link: trading is not allowed.'); return render(); }
    const li = document.getElementById('trLots'), typed = li ? parseFloat(li.value) : NaN, l = num(typed) && typed > 0 ? typed : sctLot();
    if (!(l > 0)) { sctFlash('Enter the volume in lots.'); return render(); }
    lots = l; sctSave(l); busy = true; note = ''; sctFlash('Sending ' + side + ' ' + l + ' ' + ins.name + '...'); render();
    try {
      const r = await post('order', { symbolId: ins.id, side, type: 'market', lots: l, sl: null, tp: null, trail: { tsl: null, tslAt: 0, ttp: null, ttpAt: 0 }, token: token() });
      note = r.message || 'Order sent.'; sctFlash(note);
    } catch (e) { note = e.message; sctFlash(e.message); }
    busy = false; await fetchBook(true); render(); redraw();
  }

  const canvas = () => document.getElementById(cockpit ? 'stChart' : 'chart');
  const E_ = () => { const cv = canvas(); return cv && cv._tr && cv._tr.env; };
  const redraw = () => { const cv = canvas(), c = cv && cv._ctx; if (c) chart(cv, c.s, c.tf, c.name); };
  const alive = my => my === seq && !!canvas();
  const url = (p, o = {}) => '/api/station/' + p + '?' + new URLSearchParams({ env, ...(acct ? { acct } : {}), ...o }).toString();
  const post = (p, b) => api('/api/station/' + p, { method: 'POST', body: JSON.stringify({ env, acct, ...b }) });
  const digits = () => (ins ? ins.digits : 2);
  const fmt = v => (num(v) ? Number(v).toFixed(digits()) : '-');
  const live = () => st && st.mode === 'live';
  const readOnly = () => !(st && st.canTrade && list && list.canTrade) || (env === 'live' && !live());
  const acctRow = () => ((st && st.accounts) || []).filter(x => x.live === (env === 'live'))[0] || null;
  // the price a stop or target is judged against: the side that closes the trade (a buy closes at the bid, a sell at the ask), same as the server check
  const closeRef = p => { const q = quote && (p.side === 'BUY' ? quote.bid : quote.ask); return num(q) && q > 0 ? q : (num(p.price) && p.price > 0 ? p.price : p.entry); };
  // percent helpers: a stop's % is its distance from a base price, signed so that the losing side is always negative (a sell's stop above the entry is negative too)
  const keyOf = (t, k) => `${t.kind}:${t.id ?? ''}:${k}`;
  // trailing guards of this account, from the server: positionId -> { tsl, ttp, peak } (percent, percent, best price so far)
  let guards = {};
  const gOf = id => guards[String(id)] || {};
  const money2 = v => (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(2);
  const usd = v => (v >= 0 ? '+$' : '-$') + Math.abs(v).toFixed(2);                                              // a profit trigger: +$3.44
  const pcTxt = v => String(Number(Number(v).toFixed(2)));                                                      // a trailing percent: whole numbers (an older fractional one still shows as it is)
  // money per 1.00 of price for this trade: its own profit divided by how far the price has moved, or lots x units per lot before it has moved (account money; a quote currency other than the account's is only approximate)
  const vpuOf = (P, dir) => {
    const upl = (ins && ins.unitsPerLot) || 1;
    if (P) { const d = dir * (closeRef(P) - P.entry); if (num(P.pnl) && d > Math.pow(10, -digits()) * 5 && P.pnl / d > 0) return P.pnl / d; return P.lots * upl; }
    return (lots || 1) * upl;
  };
  // where a trailing pair sits: atP = the price at which the profit trigger is reached; ref = the price its % is measured from (the best price once on, else the trigger price); lvl = the trailing stop / close level
  const tlev = o => { const atP = o.base + o.dir * o.at / o.vpu, ref = o.on && o.peak > 0 ? o.peak : atP; return { atP, ref, lvl: ref * (1 - o.dir * o.pct / 100) }; };
  const fieldOf = k => ({ tslat: 'tslAt', ttpat: 'ttpAt' }[k] || k);
  const sd = (price, base, dir) => { const v = dir * (price - base); return (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(digits()); };      // plain price distance from the base, the loss side negative
  // a refresh from cTrader keeps the lines you are still editing
  const pruneOvr = () => { for (const k of Object.keys(ovr)) { const [kind, id, f] = k.split(':'), live = editing[(f === 'tslat' || f === 'ttpat') ? `${kind}:${id}:${f.slice(0, 3)}` : k]; if (!live) delete ovr[k]; } };
  const refOf = side => (quote ? (side === 'BUY' ? quote.ask : quote.bid) : (E_() ? (E_().price ?? E_().last) : NaN));

  // ---------------------------------------------------------------- lifecycle
  function open(id) {
    cockpit = false; acct = ''; cbTell = null; env = ls.get('bj_stn_env') === 'live' ? 'live' : 'demo';
    sym = id; started = false; seq++; stopTimers(); status = 'loading'; ins = null; quote = null; book = { positions: [], orders: [] }; sig = '';
    draft = null; drag = null; ovr = {}; note = ''; busy = false; amending = 0; editing = {}; lastTap = null; sctNote = '';
  }
  function stopTimers() { clearInterval(tq); clearInterval(tb); tq = tb = null; }
  // The Cockpit asks for the lines of its current instrument. Calling it again for the same instrument, environment and account changes nothing (Intel redraws often).
  function cockpitOpen(nm, o = {}) {
    const e = o.env === 'live' ? 'live' : 'demo', a = o.acct || '';
    cbTell = o.tell || null;
    if (cockpit && started && name === nm && env === e && acct === a) return;
    if (acct !== a || env !== e) list = null;
    open(nm); cockpit = true; env = e; acct = a; cbTell = o.tell || null; name = nm; started = true; resolve(seq);
  }
  function release() {                                                               // the Cockpit left Intel (or the instrument): drop its lines and stop polling
    if (!cockpit) return;
    cockpit = false; acct = ''; cbTell = null; seq++; stopTimers(); status = 'loading'; started = false; ins = null; quote = null; book = { positions: [], orders: [] }; guards = {}; ovr = {}; editing = {}; drag = null; sig = '';
  }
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
      lots = clamp(num(saved) && saved > 0 ? saved : d.minLots, d.minLots, d.maxLots); if (sctOn) lots = sctLot();
      status = 'ready'; render(); await fetchBook(true); if (my !== seq) return; loadClosed(my);
      tq = setInterval(() => pollQuote(my), 2000); tb = setInterval(() => fetchBook(false, my), 3000);
    } catch (e) { if (my !== seq) return; status = 'error'; note = e.message; render(); }
  }
  async function pollQuote(my) {
    if (!alive(my)) return stopTimers();
    try {
      const r = await api(url('quotes', { ids: String(ins.id) })), q = (r.quotes || {})[ins.id]; if (!q || !alive(my)) return;
      quote = q; const b = document.getElementById('trBid'), a = document.getElementById('trAsk'); if (b) b.textContent = fmt(q.bid); if (a) a.textContent = fmt(q.ask);
      const fb = document.getElementById('fsBid'), fa = document.getElementById('fsAsk'); if (fb) fb.textContent = fmt(q.bid); if (fa) fa.textContent = fmt(q.ask);
      if (draft && !drag) redraw();
    } catch { /* next tick */ }
  }
  // trades closed in the last 7 days on this symbol: they stay on the chart as a marker where they opened and where they closed
  async function loadClosed(my = seq) {
    if (cockpit) return;
    closedAt = Date.now();
    try { const r = await api(url('history', { days: 7 })); if (!alive(my)) return; closed = (r.trades || []).filter(t => t.symbolId === ins.id && num(t.entry) && num(t.exit)); redraw(); } catch { /* next time */ }
  }
  async function fetchBook(force, my = seq) {
    if (!alive(my) || (!force && (drag || amending))) return;
    try {
      const r = await api(url('operations')); if (!alive(my) || drag || amending) return;
      const before = book.positions.length;
      try { const gr = await api(url('guards')); guards = {}; for (const x of gr.guards || []) guards[String(x.positionId)] = x; } catch { /* keep the last ones */ }
      book = { positions: (r.positions || []).filter(p => p.symbolId === ins.id), orders: (r.orders || []).filter(o => o.symbolId === ins.id) };
      const s2 = JSON.stringify([book.positions.map(p => [p.id, p.lots, p.sl, p.tp, p.entry, JSON.stringify(gOf(p.id))]), book.orders.map(o => [o.id, o.lots, o.sl, o.tp, o.price])]);
      if (s2 !== sig) { sig = s2; pruneOvr(); render(); } else book.positions.forEach(p => { const el = document.querySelector(`[data-tpl="${p.id}"]`); if (el) { el.textContent = money(p.pnl); el.className = 'st-pl ' + (p.pnl > 0 ? 'up' : p.pnl < 0 ? 'down' : 'mut'); } });
      if (book.positions.length < before || Date.now() - closedAt > 30000) loadClosed(my);          // a trade just closed (or 30 s passed): refresh the closed markers
      redraw();
    } catch { /* next tick */ }
  }
  // ---------------------------------------------------------------- the bar under the chart
  const barHtml = () => '<div class="tr" id="trBar"></div>';
  function bind(opts = {}) {
    onStation = opts.openStation || null;
    if (!started) { started = true; name = opts.name || name; resolve(seq); } else render();
  }
  function html() {
    if (status === 'loading') return '<p class="small tr-line">Trading: connecting to your cTrader account...</p>';
    if (status === 'unlinked') return `<div class="tr-box"><p class="small">Link your cTrader account to buy and sell right on the chart.</p><button class="btn sm" data-ctlink>LINK CTRADER</button></div>`;
    if (status === 'missing') return `<p class="small tr-line">${esc(name)} is not offered on your ${env} cTrader account, so it cannot be traded from here.</p>`;
    if (status === 'error') return `<p class="small down tr-line">${esc(note || 'Trading is not available right now.')}</p>`;
    const a = acctRow(), ro = readOnly(), d = ins, side = draft && draft.side, liveEnv = env === 'live';
    let h = '';
    if (liveEnv) h += `<p class="st-warn tr-line">${live() ? 'LIVE ACCOUNT: orders use real money.' : 'LIVE is view-only here: this server only allows trading on demo.'}</p>`;
    else if (ro) h += '<p class="small tr-line">Read-only link: you can see prices and trades, but not trade. Allow trading in the Cockpit (Service profile).</p>';
    const lotsBox = `<span class="sct-step"><button type="button" data-l="-1" aria-label="Fewer lots">&minus;</button><input id="trLots" type="number" inputmode="decimal" step="${d.stepLots}" value="${lots}" placeholder="..." aria-label="Lots"><button type="button" data-l="1" aria-label="More lots">+</button></span>`;
    // the same buzzer section as the Cockpit chart (single click trading switch, lots, the red SELL and green BUY buzzers)
    h += `<div class="tr-sct"><span class="sct-lab">SINGLE CLICK TRADING</span><button type="button" class="sct-tg${sctOn ? ' on' : ''}" role="switch" aria-checked="${sctOn}" aria-label="Single click trading" data-t="sct"><span class="sct-knob"></span><i class="sct-on-t">ON</i><i class="sct-off-t">OFF</i></button>${sctOn ? `${lotsBox}<small>${liveEnv ? 'LIVE: ' : ''}a tap on SELL or BUY sends a market order at once.</small>` : ''}<small class="sct-note">${esc(sctNote)}</small></div>
      <div class="ck-fly"><button class="bz sell" data-t="SELL" aria-label="Sell"${ro ? ' disabled' : ''}><span class="bz-dome"></span><span class="bz-t"><small>SELL</small><b id="trBid">${quote ? fmt(quote.bid) : '-'}</b></span></button><button class="bz buy" data-t="BUY" aria-label="Buy"${ro ? ' disabled' : ''}><span class="bz-t"><small>BUY</small><b id="trAsk">${quote ? fmt(quote.ask) : '-'}</b></span><span class="bz-dome"></span></button></div>`;
    if (draft) {
      h += `<div class="tr-draft"><div class="tr-sct"><small style="flex:none">LOTS</small>${lotsBox}<button type="button" class="tr-x" data-t="cancel" aria-label="Close without trading" title="Close without trading">&times;</button></div><div class="tr-tog"><button data-t="usl" class="${draft.useSl ? 'on' : ''}">STOP LOSS ${draft.useSl ? dsd('sl') : 'OFF'}</button><button data-t="utp" class="${draft.useTp ? 'on' : ''}">TAKE PROFIT ${draft.useTp ? dsd('tp') : 'OFF'}</button><button data-t="utsl" class="${draft.tsl ? 'on' : ''}">TRAILING SL ${draft.tsl ? draft.tsl.toFixed(2) + '%' : 'OFF'}</button><button data-t="uttp" class="${draft.ttp ? 'on' : ''}">TRAILING TP ${draft.ttp ? draft.ttp.toFixed(2) + '%' : 'OFF'}</button></div>
        <p class="small" id="trInfo">${draftInfo()}</p>
        <div class="row"><button class="btn tr-go ${side === 'BUY' ? 'buy' : 'sell'}" data-t="place"${busy ? ' disabled' : ''}>${busy ? 'SENDING...' : `PLACE ${side} ${lots} ${esc(d.name)}`}</button><button class="btn ghost" data-t="cancel">CANCEL</button></div>
        <p class="small">Drag the red and green lines on the chart, then tap the tiny tick on a line to set it (X removes it). TRAILING SL / TP add a trailing stop loss and take profit (a profit trigger in money, then a %), kept by the server. Double tap a set line to change it.</p></div>`;
    }
    if (note) h += `<p class="st-msg tr-note">${esc(note)}</p>`;
    if (book.positions.length) h += '<div class="tr-sec">OPEN ON THIS SYMBOL</div>' + book.positions.map(p => `<div class="st-pos ${p.side === 'BUY' ? 'b' : 's'}"><div class="st-ph"><em class="st-side ${p.side === 'BUY' ? 'b' : 's'}">${p.side} ${p.lots}</em><span class="small">entry <span class="px">${fmt(p.entry)}</span> &middot; SL <span class="px">${p.sl ? fmt(p.sl) : 'none'}</span> &middot; TP <span class="px">${p.tp ? fmt(p.tp) : 'none'}</span>${gOf(p.id).tsl ? ` &middot; trailing SL ${gOf(p.id).tsl}%${gOf(p.id).tslAt > 0 ? ' after ' + money2(gOf(p.id).tslAt) : ''}${gOf(p.id).tslOn ? ' (on)' : ''}` : ''}${gOf(p.id).ttp ? ` &middot; trailing TP ${gOf(p.id).ttp}% after ${money2(gOf(p.id).ttpAt)}${gOf(p.id).ttpOn ? ' (on)' : ''}` : ''}</span><span class="st-pl ${p.pnl > 0 ? 'up' : p.pnl < 0 ? 'down' : 'mut'}" data-tpl="${p.id}">${money(p.pnl)}</span></div>
      ${addButtons('pos', p, ro)}<div class="row"><button class="btn sm danger" data-t="close" data-id="${p.id}"${ro ? ' disabled' : ''}>CLOSE</button></div></div>`).join('');
    if (book.orders.length) h += '<div class="tr-sec">PENDING ORDERS</div>' + book.orders.map(o => `<div class="st-pos ${o.side === 'BUY' ? 'b' : 's'}"><div class="st-ph"><em class="st-side ${o.side === 'BUY' ? 'b' : 's'}">${esc(o.type)} ${o.side} ${o.lots}</em><span class="small">at <span class="px">${fmt(o.price)}</span> &middot; SL <span class="px">${o.sl ? fmt(o.sl) : 'none'}</span> &middot; TP <span class="px">${o.tp ? fmt(o.tp) : 'none'}</span></span></div>
      ${addButtons('ord', o, ro)}<div class="row"><button class="btn sm danger" data-t="ocancel" data-id="${o.id}"${ro ? ' disabled' : ''}>CANCEL ORDER</button></div></div>`).join('');
    return h;
  }
  // the buttons that add a line which is not set yet (SL, TP, trailing SL, trailing TP); they sit under the chart, so an unset line has no label on it
  function addButtons(kind, x, ro) {
    const set = f => (kind === 'pos' ? (f === 'sl' || f === 'tp' ? !!x[f] : !!gOf(x.id)[f]) : !!x[f]) || ovr[`${kind}:${x.id}:${f}`] !== undefined;
    const list = (kind === 'pos' ? ['sl', 'tp', 'tsl', 'ttp'] : ['sl', 'tp']).filter(f => !set(f));
    return list.length ? `<div class="row tr-add">${list.map(f => `<button class="btn sm ghost" data-t="add" data-k="${kind}" data-s="${f}" data-id="${x.id}"${ro ? ' disabled' : ''}>+ ${f === 'sl' ? 'SL' : f === 'tp' ? 'TP' : f === 'tsl' ? 'TRAILING SL' : 'TRAILING TP'}</button>`).join('')}</div>` : '';
  }
  const dsd = k => { const ref = refOf(draft.side); return num(ref) ? sd(draft[k], ref, draft.dir) : fmt(draft[k]); };
  function draftInfo() {
    if (!draft) return '';
    const ref = refOf(draft.side); if (!num(ref)) return '';
    const risk = draft.useSl ? Math.abs(ref - draft.sl) : null, reward = draft.useTp ? Math.abs(draft.tp - ref) : null;
    let s = `${draft.side} at market (about ${fmt(ref)})`;
    if (risk !== null) s += ` &middot; SL ${sd(draft.sl, ref, draft.dir)}`;
    if (reward !== null) s += ` &middot; TP ${sd(draft.tp, ref, draft.dir)}`;
    if (risk && reward) s += ` &middot; <b>1 : ${(reward / risk).toFixed(2)}</b>`;
    if (draft.tsl) s += ` &middot; trailing SL ${pcTxt(draft.tsl)}% after ${usd(draft.tslAt || 0)}`;
    if (draft.ttp) s += ` &middot; trailing TP ${pcTxt(draft.ttp)}% after ${usd(draft.ttpAt || 0)}`;
    return s;
  }
  // for the full screen chart's buzzers: the live prices, or why this symbol cannot be traded right now
  function quoteText() {
    if (status !== 'ready') return { msg: status === 'unlinked' ? 'Link your cTrader account to trade.' : status === 'missing' ? `${name} is not offered on your ${env} cTrader account.` : status === 'error' ? note || 'Trading is not available right now.' : 'Connecting to cTrader...' };
    return readOnly() ? { msg: env === 'live' && !live() ? 'LIVE is view-only here.' : 'Read-only link: trading is not allowed.' } : { bid: quote ? fmt(quote.bid) : '-', ask: quote ? fmt(quote.ask) : '-' };
  }
  function render() {
    if (cockpit) { if (note && cbTell) { const n = note; note = ''; cbTell(n); } return; }
    if (typeof liveDockDraw === 'function') liveDockDraw();
    const el = document.getElementById('trBar'); if (!el) return;
    const f = document.activeElement; if (f && f.tagName === 'INPUT' && el.contains(f)) return;      // do not pull the keyboard away while the lots are typed
    el.innerHTML = html();
    el.onclick = e => { const b = e.target.closest('button'); if (!b || b.disabled) return; if (b.dataset.l) return stepLots(Number(b.dataset.l)); if (b.dataset.t) act(b.dataset.t, b.dataset.id, b.dataset); };
    const li = el.querySelector('#trLots'); if (li) li.oninput = () => { const v = parseFloat(li.value); if (num(v) && v > 0) { lots = v; if (sctOn) sctSave(v); const p = el.querySelector('[data-t=place]'); if (p && draft) p.textContent = `PLACE ${draft.side} ${lots} ${ins.name}`; } };
  }
  function stepLots(dir) {
    const li = document.getElementById('trLots'), v = clamp((num(parseFloat(li.value)) ? parseFloat(li.value) : ins.minLots) + dir * ins.stepLots, ins.minLots, ins.maxLots);
    lots = Number(v.toFixed(6)); li.value = lots; if (sctOn) { sctSave(lots); if (typeof liveDockDraw === 'function') liveDockDraw(); } const p = document.querySelector('#trBar [data-t=place]'); if (p && draft) p.textContent = `PLACE ${draft.side} ${lots} ${ins.name}`;
  }
  function act(a, id, ds) {
    if (a === 'add') {                                                                // add a line that is not set yet, from the buttons under the chart
      const kind = ds.k, x = (kind === 'pos' ? book.positions : book.orders).find(r => String(r.id) === String(id)); if (!x) return;
      const dir = x.side === 'BUY' ? 1 : -1; return addStop({ stop: ds.s, target: { kind, id: x.id, dir, base: kind === 'pos' ? x.entry : x.price } });
    }
    if (a === 'station') return onStation && onStation();
    if (a === 'sct') return sctToggle(undefined);
    if (a === 'BUY' || a === 'SELL') return sctOn ? quick(a) : arm(a);
    if (a === 'cancel') { draft = null; dropDraftEditing(); note = ''; render(); return redraw(); }
    if (a === 'utsl' || a === 'uttp') {
      const nm = a === 'utsl' ? 'tsl' : 'ttp';
      if (draft[nm]) { draft[nm] = null; draft[nm + 'At'] = 0; editing['draft::' + nm] = false; render(); return redraw(); }
      return addStop({ stop: nm, target: { kind: 'draft', dir: draft.dir, base: refOf(draft.side) } });
    }
    if (a === 'usl' || a === 'utp') { const u = a === 'usl' ? 'useSl' : 'useTp'; draft[u] = !draft[u]; if (draft[u]) editing[a === 'usl' ? 'draft::sl' : 'draft::tp'] = true; render(); return redraw(); }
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
    draft = { side, dir, sl: ref - dir * risk, tp: ref + dir * risk * rr, useSl: false, useTp: false, tsl: null, tslAt: 0, ttp: null, ttpAt: 0 }; dropDraftEditing(); note = ''; render(); redraw();   // no stop loss or take profit is filled in: the STOP LOSS / TAKE PROFIT buttons add a line only when you ask for one
  }
  const riskGuess = (E, ppx) => Math.max((E.atr && E.atr[E.tf]) || 0, (ppx || (E.hi - E.lo) / (E.Hh - 14 - E.TOP)) * E.LH * 2);
  function place() {
    if (busy || !draft) return;
    const d = draft, l = parseFloat(document.getElementById('trLots').value);
    if (!(l > 0)) { note = 'Enter the volume in lots.'; return render(); }
    lots = l; const sl = d.useSl ? Number(d.sl.toFixed(digits())) : null, tp = d.useTp ? Number(d.tp.toFixed(digits())) : null, tsl = d.tsl > 0 ? Math.round(d.tsl) : null, ttp = d.ttp > 0 ? Math.round(d.ttp) : null, tslAt = tsl ? Number((d.tslAt || 0).toFixed(2)) : 0, ttpAt = ttp ? Number((d.ttpAt || 0).toFixed(2)) : 0;
    ask(`${d.side} MARKET ${lots} lot ${ins.name}\nStop loss ${sl ?? 'none'}, take profit ${tp ?? 'none'}${tsl ? '\nTrailing stop loss ' + tsl + '% after ' + money2(tslAt) + ' profit (kept by the server)' : ''}${ttp ? '\nTrailing take profit ' + ttp + '% after ' + money2(ttpAt) + ' profit (kept by the server)' : ''}\n${env === 'live' ? 'LIVE ACCOUNT (real money)' : 'DEMO account'}`, async () => {
      busy = true; note = ''; render();
      try {
        const r = await post('order', { symbolId: ins.id, side: d.side, type: 'market', lots, sl, tp, trail: { tsl, tslAt, ttp, ttpAt }, token: token() });
        if ((tsl || ttp) && !r.guard) note = 'The trade opened but the trailing stop / take profit was not set (no fill yet, or too many guards).';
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
    book.positions.forEach(p => { if (!cockpit) { add(p.entry); add(p.sl); add(p.tp); } const gg = gOf(p.id), dr = p.side === 'BUY' ? 1 : -1, vp = vpuOf(p, dr); for (const k of ['tsl', 'ttp']) if (gg[k] > 0) { const L = tlev({ base: p.entry, dir: dr, at: gg[k + 'At'] || 0, vpu: vp, pct: gg[k], on: gg[k + 'On'], peak: gg[k + 'Peak'] }); add(L.atP); add(L.lvl); } }); book.orders.forEach(o => { add(o.price); add(o.sl); add(o.tp); });
    if (draft) { add(refOf(draft.side)); if (draft.useSl) add(draft.sl); if (draft.useTp) add(draft.tp); const rf = refOf(draft.side), vp = vpuOf(null, draft.dir); for (const k of ['tsl', 'ttp']) if (draft[k] > 0) { const L = tlev({ base: rf, dir: draft.dir, at: draft[k + 'At'] || 0, vpu: vp, pct: draft[k], on: false }); add(L.atP); add(L.lvl); } }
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
    let pend = null;
    // a line that is not set has no label on the chart: it is added with the buttons under the chart (addButtons)
    const flushAdd = () => { pend = null; };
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
    // one stop line (SL or TP) with its tag: its plain price distance from `base` (SL negative, TP positive). A line being edited can be dragged and has the tick / X; a set line is locked until its tag is double tapped.
    const stop = (k, price, base, dir, t, o = {}) => {
      const col = k === 'sl' ? RED : GREEN, key = keyOf(t, k), ed = !!editing[key];
      if (!num(price)) return;
      const y = Y(price); g.fillStyle = k === 'sl' ? 'rgba(242,54,69,.08)' : 'rgba(8,153,129,.08)'; g.fillRect(0, Math.min(y, Y(base)), W, Math.abs(y - Y(base)));
      line(y, 0, col, [6, 4]);
      const r = pill(`${k.toUpperCase()} ${sd(price, base, dir)}`, 2, y, col); axisTag(price, y, col);
      geo.hits.push({ k, key, target: t, pill: r, y, locked: !ed });
      if (ed) buttons(r, key, t, k, col);
    };
    // a trailing pair: the TRIGGER line (profit in money, at the price where that profit is reached) and the PERCENT line (x% behind the best price once on; before that, where it would begin).
    // o: { pct, at, on, peak, base (the price the profit is measured from), dir, vpu (money per 1.00 of price) }. The tick / X sit on the percent line.
    const trailPair = (k, t, o) => {
      const col = k === 'tsl' ? RED : GREEN, key = keyOf(t, k), ed = !!editing[key], K = k.toUpperCase(), L = tlev(o);
      const ya = Y(L.atP); g.save(); g.globalAlpha = o.on ? .45 : 1; line(ya, 0, col, [2, 4], 1.2); g.restore();
      const ra = pill(o.at > 0 ? `${K} trigger: ${usd(o.at)}` : `${K} trigger: from start`, 2, ya, col);
      geo.hits.push({ k: k + 'at', key, target: t, pill: ra, y: ya, locked: !ed, base: o.base, dir: o.dir, vpu: o.vpu });
      const y = Y(L.lvl); line(y, 0, col, k === 'tsl' ? [10, 3, 2, 3] : [1, 4], 1.8);
      const r = pill(`${K} -${pcTxt(o.pct)}%${o.on ? ' ON' : ''}`, 2, y, col); axisTag(L.lvl, y, col);
      geo.hits.push({ k, key, target: t, pill: r, y, locked: !ed, pref: L.ref, dir: o.dir }); if (ed) buttons(r, key, t, k, col);
    };
    // closed trades (last 7 days): dim triangle where it opened, dot where it closed, a thin line between, and the result
    for (const t of (cockpit ? [] : closed)) {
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
      if (!cockpit) line(yE, L, BLUE, [], 1.5);
      if (!cockpit && tOpen && xo >= 0 && xo <= plotW) {                                          // where it was opened: a triangle on that candle, pointing the way of the trade
        g.fillStyle = dir > 0 ? GREEN : RED; g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.beginPath();
        if (dir > 0) { g.moveTo(xo, yE - 3); g.lineTo(xo - 7, yE + 10); g.lineTo(xo + 7, yE + 10); } else { g.moveTo(xo, yE + 3); g.lineTo(xo - 7, yE - 10); g.lineTo(xo + 7, yE - 10); }
        g.closePath(); g.fill(); g.stroke(); g.lineWidth = 1;
      }
      const pl = num(p.pnl) ? p.pnl : null, er = cockpit ? null : pill(`${p.side} ${p.lots}${pl === null ? '' : '  ' + money(pl)}`, 2, yE, BLUE, pl === null ? '#fff' : pl >= 0 ? UPTXT : DNTXT);
      if (!cockpit) axisTag(p.entry, yE, BLUE);
      const pk = f => `pos:${p.id}:${f}`, gg = gOf(p.id), vp = vpuOf(p, dir);
      const T = k => { const pc = ovr[pk(k)] !== undefined ? ovr[pk(k)] : (gg[k] || null); if (pc === null) return null; return { pct: pc, at: ovr[pk(k + 'at')] !== undefined ? ovr[pk(k + 'at')] : (gg[k + 'At'] || 0), on: !!gg[k + 'On'] && !editing[pk(k)], peak: gg[k + 'Peak'] || 0, base: p.entry, dir, vpu: vp }; };
      const tsl = T('tsl'), ttp = T('ttp');
      pend = { t: tgt, base: p.entry, dir, has: { sl: num(val('pos', p.id, 'sl', p.sl)), tp: num(val('pos', p.id, 'tp', p.tp)), tsl: tsl !== null, ttp: ttp !== null }, trail: true };
      if (!cockpit) { stop('sl', val('pos', p.id, 'sl', p.sl), p.entry, dir, tgt); stop('tp', val('pos', p.id, 'tp', p.tp), p.entry, dir, tgt); }
      if (tsl) trailPair('tsl', tgt, tsl); if (ttp) trailPair('ttp', tgt, ttp);
      flushAdd();
      void er;
    }
    // pending orders
    for (const o of book.orders) {
      const dir = o.side === 'BUY' ? 1 : -1, px = val('ord', o.id, 'px', o.price), tC = o.created ? Math.floor(o.created / 1000) : null, L = 0, y = Y(px), tgt = { kind: 'ord', id: o.id, dir, base: px };
      line(y, L, BLUE, [3, 4], 1.5); const r = pill(`${o.type} ${o.side} ${o.lots}`, 2, y, BLUE, '#fff'); axisTag(px, y, BLUE);
      geo.hits.push({ k: 'px', target: { ...tgt, base: o.price }, pill: r, y, locked: false });
      pend = { t: tgt, base: px, dir, has: { sl: num(val('ord', o.id, 'sl', o.sl)), tp: num(val('ord', o.id, 'tp', o.tp)) }, trail: false };
      stop('sl', val('ord', o.id, 'sl', o.sl), px, dir, tgt); stop('tp', val('ord', o.id, 'tp', o.tp), px, dir, tgt); flushAdd();
    }
    // the draft (not sent yet)
    if (draft && !cockpit) {
      const ref = refOf(draft.side); if (num(ref)) {
        const y = Y(ref), tgt = { kind: 'draft', dir: draft.dir, base: ref };
        line(y, 0, GREY, [2, 4], 1.2); pill(`${draft.side} ${lots} (market)`, 2, y, GREY, '#fff'); axisTag(ref, y, '#5a5e6a');
        pend = { t: tgt, base: ref, dir: draft.dir, has: { sl: draft.useSl, tp: draft.useTp, tsl: !!draft.tsl, ttp: !!draft.ttp }, trail: true };
        stop('sl', draft.useSl ? draft.sl : null, ref, draft.dir, tgt); stop('tp', draft.useTp ? draft.tp : null, ref, draft.dir, tgt);
        const dvp = vpuOf(null, draft.dir);
        for (const k of ['tsl', 'ttp']) if (draft[k] > 0) trailPair(k, tgt, { pct: draft[k], at: draft[k + 'At'] || 0, on: false, peak: 0, base: ref, dir: draft.dir, vpu: dvp });
        flushAdd();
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
    if (h.k === 'tsl' || h.k === 'ttp') v = Math.max(1, Math.round(h.dir * (h.pref - v) / h.pref * 100));          // the percent line: how far behind the best price (or behind the trigger price, before it starts)
    else if (h.k === 'tslat' || h.k === 'ttpat') v = Number(clamp(h.dir * (v - h.base) * h.vpu, 0.01, 1e9).toFixed(2));        // the trigger line: the profit, in money, at that price
    else if (h.k === 'sl') v = t.dir > 0 ? Math.min(v, base - gap) : Math.max(v, base + gap);
    else if (h.k === 'tp') v = t.dir > 0 ? Math.max(v, base + gap) : Math.min(v, base - gap);
    drag.val = v;
    if (t.kind === 'draft') draft[fieldOf(h.k)] = v; else ovr[`${t.kind}:${t.id}:${h.k}`] = v;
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
  // "+SL" / "+TSL" / "+TP" / "+TTP": put a line on the correct side of the live price in EDIT mode (SL on the negative side, TP on the positive side); nothing is sent until you tap the tick
  const refresh = () => { render(); redraw(); };                                    // the lines and the buttons under the chart change together
  function addStop(h) {
    const E = E_(), t = h.target; if (!E) return;
    const risk = riskGuess(E), P = t.kind === 'pos' ? book.positions.find(x => x.id === t.id) : null, live = t.kind === 'draft' ? refOf(draft.side) : P ? closeRef(P) : t.base, b0 = P ? P.entry : live, nm = h.stop, dir = t.dir;
    const gap = Math.max(Math.pow(10, -digits()), risk * .1), vp = vpuOf(P, dir);
    if (nm === 'tsl' || nm === 'ttp') {
      // trigger = one stop distance of profit (a take profit: the target ratio), measured from the entry. The first % puts the trailing stop on the NEGATIVE side (as far below the entry as the stop line starts, 1 stop distance),
      // and the first trailing take profit % puts its close level on the POSITIVE side (half a stop distance below the trigger price)
      const k = nm === 'tsl' ? 1 : Math.max(rr, 1), at = Number(Math.max(0.01, risk * vp * k).toFixed(2)), atP = b0 + dir * at / vp;
      const pc = Math.max(1, Math.round((nm === 'tsl' ? 2 : 0.5) * risk / atP * 100));
      if (t.kind === 'draft') { draft[nm] = pc; draft[nm + 'At'] = at; render(); } else { ovr[keyOf(t, nm)] = pc; ovr[keyOf(t, nm + 'at')] = at; }
      editing[keyOf(t, nm)] = true; return refresh();
    }
    // SL starts below the entry for a buy (above for a sell) = a NEGATIVE distance; TP starts on the winning side. Never on the wrong side of the live price.
    const v = Number((nm === 'sl' ? (dir > 0 ? Math.min(b0 - risk, live - gap) : Math.max(b0 + risk, live + gap)) : (dir > 0 ? Math.max(b0 + risk * rr, live + gap) : Math.min(b0 - risk * rr, live - gap))).toFixed(digits()));
    if (t.kind === 'draft') { draft[nm] = v; draft[nm === 'sl' ? 'useSl' : 'useTp'] = true; editing[keyOf(t, nm)] = true; return refresh(); }
    ovr[keyOf(t, nm)] = v; editing[keyOf(t, nm)] = true; refresh();
  }
  // the tiny tick: set the line. A draft just locks it; an open trade or order is amended at cTrader now; a trailing line is saved on the server, which then watches it
  function okStop(h) {
    const t = h.target, k = h.stop; editing[h.key] = false;
    if (t.kind === 'draft') { return refresh(); }
    if (readOnly()) { note = 'Read-only: trading is not allowed on this account.'; delete ovr[h.key]; return refresh(); }
    const P = t.kind === 'pos' ? book.positions.find(x => x.id === t.id) : null, O = t.kind === 'ord' ? book.orders.find(x => x.id === t.id) : null, dg = digits();
    if (!P && !O) return refresh();
    const g2 = f => ovr[keyOf(t, f)], clr = f => { delete ovr[keyOf(t, f)]; };
    if (k === 'tsl' || k === 'ttp') {
      const gg = gOf(t.id), pc = g2(k) !== undefined ? g2(k) : gg[k], at = g2(k + 'at') !== undefined ? g2(k + 'at') : gg[k + 'At']; clr(k); clr(k + 'at');
      if (!P || !(pc > 0)) return refresh();
      return run(() => post('guard', { positionId: t.id, [k]: pc, [k + 'At']: at || 0 }), `${k === 'tsl' ? 'Trailing stop loss' : 'Trailing take profit'} ${pcTxt(pc)}% set, trigger ${usd(at || 0)} profit. The server keeps it, even with the app closed.`);
    }
    const v = g2(k); clr(k); if (v === undefined) return refresh();
    if (O) return run(() => post('amend-order', { orderId: t.id, [k]: Number(v.toFixed(dg)) }), 'Order updated.');
    return run(() => post('amend', { positionId: t.id, [k]: Number(v.toFixed(dg)) }), k === 'sl' ? 'Stop loss updated.' : 'Take profit updated.');
  }
  // the tiny X: cancel the line and take it off the chart (a draft just drops it; an open trade or order is amended at cTrader; a trailing line is removed from the server)
  function delStop(h) {
    const t = h.target, k = h.stop; editing[h.key] = false;
    if (t.kind === 'draft') {
      if (k === 'sl') draft.useSl = false; else if (k === 'tp') draft.useTp = false; else { draft[k] = null; draft[k + 'At'] = 0; }
      return refresh();
    }
    const P = t.kind === 'pos' ? book.positions.find(x => x.id === t.id) : null, O = t.kind === 'ord' ? book.orders.find(x => x.id === t.id) : null;
    delete ovr[keyOf(t, k)]; delete ovr[keyOf(t, k + 'at')];
    const sent = (kindLabel, fn, msg) => { if (readOnly()) { note = 'Read-only: trading is not allowed on this account.'; render(); return; }
      if (env === 'live') ask(`Remove the ${kindLabel}?\nLIVE ACCOUNT (real money)`, () => run(fn, msg)); else run(fn, msg); };           // demo: one tap; live: confirm first
    if (k === 'tsl' || k === 'ttp') { if (!(P && gOf(P.id)[k])) return refresh(); const lab = k === 'tsl' ? 'trailing stop loss' : 'trailing take profit'; return sent(lab, () => post('guard', { positionId: t.id, [k]: null }), `${lab[0].toUpperCase() + lab.slice(1)} removed.`); }
    const cur = (P || O) && (P || O)[k]; if (!cur) return refresh();                  // it was only drawn here, never sent
    const label = k === 'sl' ? 'stop loss' : 'take profit';
    if (P) return sent(label, () => post('amend', { positionId: t.id, [k]: null }), `${label[0].toUpperCase() + label.slice(1)} removed.`);
    return sent(label, () => post('amend-order', { orderId: t.id, [k]: null }), `${label[0].toUpperCase() + label.slice(1)} removed.`);
  }

  window.addEventListener('ctrader-linked', () => { if (started && status === 'unlinked') { list = null; resolve(seq); } });   // linked from the chart: connect straight away
  return { open, cockpit: cockpitOpen, release, quote: quoteText, arm, quick, sct: sctApi, barHtml, bind, extent, draw, down, move, up, hover, near };
})();
