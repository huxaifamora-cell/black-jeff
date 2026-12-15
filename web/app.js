const tg = window.Telegram && Telegram.WebApp;
if (tg) { tg.ready(); tg.expand(); }
const view = document.getElementById('view');
// a real toggle switch (.sct-tg): tap it, or drag the knob across; it lands on whichever side the knob is nearer to when you let go
(() => {
  let d = null, swallow = false;
  document.addEventListener('pointerdown', (e) => {
    const t = e.target.closest && e.target.closest('.sct-tg'); if (!t || e.button > 0) return;
    const r = t.getBoundingClientRect(), k = t.querySelector('.sct-knob'), kw = k.offsetWidth, span = r.width - kw - 6;
    d = { t, k, r, span, on: t.classList.contains('on'), x0: e.clientX, moved: false, id: e.pointerId };
    try { t.setPointerCapture(e.pointerId); } catch { /* not supported */ }
  });
  document.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return; if (!d.moved && Math.abs(e.clientX - d.x0) < 4) return;
    d.moved = true; d.t.classList.add('drag');
    d.pos = Math.max(0, Math.min(d.span, (d.on ? d.span : 0) + e.clientX - d.x0)); d.k.style.transform = `translateX(${d.pos}px)`;
  });
  const end = (e) => {
    if (!d || e.pointerId !== d.id) return; const s = d; d = null; s.t.classList.remove('drag'); s.k.style.transform = '';
    if (!s.moved) return;                                                          // a plain tap: the button's own click does the flip
    swallow = true; setTimeout(() => { swallow = false; }, 0);                     // a drag: no flip from the click that follows, only if the knob ended on the other side
    if ((s.pos > s.span / 2) !== s.on) { swallow = false; s.t.click(); swallow = true; }   // our own click goes through, the browser's one after it does not
  };
  document.addEventListener('pointerup', end); document.addEventListener('pointercancel', end);
  document.addEventListener('click', (e) => { if (swallow && e.target.closest && e.target.closest('.sct-tg')) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
})();
let tab = 'symbols', termSub = null, symReturn = null, current = null, timer = null, tf = 'h1', concept = '', symConcept = '', kSub = 'K';

async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json',
    'X-Telegram-Init-Data': tg ? tg.initData : '' } });
  if (!r.ok) {
    const m = (await r.json().catch(() => ({}))).error || r.status;
    if (typeof CTLink !== 'undefined' && !path.startsWith('/api/ctrader/')) CTLink.offer(m);       // 'Link your cTrader account first' and the like: a LINK CTRADER button right there
    throw new Error(m);
  }
  return r.json();
}
const T = t => new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const N = (x, d = 3) => x == null ? '-' : Number(x).toFixed(d);
const P = (x, d) => `<span class="px">${N(x, d)}</span>`;     // price or level, styled
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const arrow = t => t === 1 ? '<span class="arr up" title="Uptrend">&#9650;</span>' : t === -1 ? '<span class="arr down" title="Downtrend">&#9660;</span>' : '<span class="arr mut">-</span>';

document.getElementById('tabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.pg) return PageNav.click(b.dataset.pg);
  if (b.dataset.tab === 'symbols') { radarSub = 'radar'; wlOpen = false; }   // tapping Radar always opens the radar scope (the Watchlist is opened from the tab under it)
  if (b.dataset.tab === 'rank') rkSub = null;   // tapping Rank always opens the four dog tags first
  if (b.dataset.tab === 'alerts') alTab = null;   // tapping Alerts always opens the two dog tags first
  if (b.dataset.tab === 'copy') termSub = null;   // tapping Terminal always opens the Terminal page first; no sub-menu opens until one is picked
  setTab(b.dataset.tab);
});
// PAGE NAV: a page (the Cockpit is the first) puts ITS OWN menu on the bottom bar, in the place of the main menu, while it is open.
// PageNav.set(items [key, label, svg paths], activeKey, pick(key), exit {label, go}) draws it; PageNav.clear() brings the main menu back (setTab and every unmount do this).
const PageNav = (() => {
  const nav = document.getElementById('tabs'), main = nav.innerHTML; let h = null;
  const ARROW = '<path d="M15 5l-7 7 7 7"/>';
  return {
    set(items, active, pick, exit) {
      h = { pick, exit }; nav.dataset.page = '1';
      nav.innerHTML = (exit ? `<button data-pg="__exit" aria-label="Back to the main menu"><svg viewBox="0 0 24 24" aria-hidden="true">${ARROW}</svg>${exit.label}</button>` : '')
        + items.map(([k, label, ic]) => `<button data-pg="${k}" class="${k === active ? 'on' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true">${ic}</svg>${label}</button>`).join('');
    },
    active(k) { nav.querySelectorAll('[data-pg]').forEach(b => b.classList.toggle('on', b.dataset.pg === k)); },
    click(k) { if (h) (k === '__exit' ? h.exit.go() : h.pick(k)); },
    clear() { if (!h) return; h = null; delete nav.dataset.page; nav.innerHTML = main; nav.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.tab === (tab === 'guide' ? 'barracks' : tab))); },
  };
})();
// A page's own sub-menu on the bottom bar. 'Main' brings the primary menu back without leaving the page.
const subNav = (items, active, pick) => PageNav.set(items, active, pick, { label: 'Main', go: () => PageNav.clear() });
// BACK on the Terminal tab: Cockpit -> Terminal page -> main menu (Radar). Telegram's Back button and the browser / phone Back both follow this path.
// Copy trading and the Cockpit steer their own sub-screens; this only covers the Terminal page itself and the browser history.
let termShownAt = 0;
const termBackH = () => { if (tab === 'copy' && !termSub && Date.now() - termShownAt > 400) setTab('symbols'); };   // the 400 ms guard: the same tap that just came back from the Cockpit must not also leave the Terminal page   // Terminal page: Back leaves for the main menu
let termHist = false, skipPop = 0;
function termHistSync(t) {   // one history entry while the Terminal tab is open, so the browser / phone Back stays inside the app
  if (t === 'copy' && !termHist) { history.pushState({ bj: 'term' }, ''); termHist = true; }
  else if (t !== 'copy' && termHist) { termHist = false; skipPop++; history.back(); }
}
window.addEventListener('popstate', () => {
  if (skipPop) { skipPop--; return; }
  if (!termHist) return;
  termHist = false;                                                       // that entry is used up
  if (!termSub) setTab('symbols');                                        // Terminal page -> main menu
  else if (termSub === 'station') Station.goBack();                       // Cockpit -> its previous screen, or the Terminal page
  else CopyTab.goBack();                                                  // Copy trading -> its previous screen, or the Terminal page
  if (tab === 'copy') { history.pushState({ bj: 'term' }, ''); termHist = true; }
});
function setTab(t) {
  termHistSync(t);
  PageNav.clear(); tab = t; current = null; liveCtx = null; clearInterval(timer); symReturn = null; Station.unmount();
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === (t === 'guide' ? 'barracks' : t)));
  if (tg) { tg.BackButton.offClick(wlBackH); tg.BackButton.offClick(symBack); tg.BackButton.offClick(alBackH); tg.BackButton.offClick(rkBackH); tg.BackButton.offClick(termBackH); tg.BackButton.hide(); }   // symBack must come off too, or it stays on the Back button after a symbol page and fires on every later Back
  Radar.unmount();
  ({ symbols: renderSymbols, alerts: renderAlerts, guide: renderGuide, copy: renderCopyOps, barracks: renderBarracks, rank: renderRank })[t]();
}

// ------------------------------------------------------------ symbols
// Radar status tab icons: ready = target lock, building = sandbag wall going up, quiet = camp tent
const RT_ICON = {
  ready: '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1" fill="currentColor"/><path d="M12 5v3M12 16v3M5 12h3M16 12h3"/>',
  building: '<rect x="3" y="16" width="8.5" height="4.5" rx="2"/><rect x="12.5" y="16" width="8.5" height="4.5" rx="2"/><rect x="7.5" y="10.5" width="9" height="4.5" rx="2"/><path d="M10 7l2-3 2 3"/>',
  quiet: '<path d="M2 20.5L12 4l10 16.5z"/><path d="M12 20.5l-3-6.5h6z"/><path d="M12 4V2"/>',
};
// ---- tactical radar: a live sweeping scope (web/radar.js); only ready symbols are shown as targets
let radarTab = 'ready', radarSub = 'radar', wlOpen = false, wlQuery = '', alQuery = '';   // wlOpen: a Watchlist list (Ready to trade, Building or Quiet) is open
// The Watchlist is a tab under the tactical radar (not on the bottom bar): tapping it opens the Watchlist page, and Back (or the Radar button below) returns to the radar.
const WL_ICON = '<path d="M3 6.5h6.5l2 2.5H21v11H3z"/><path d="M12 12.2l1 2 2.2.3-1.6 1.5.4 2.2-2-1.1-2 1.1.4-2.2-1.6-1.5 2.2-.3z"/>';   // dossier folder with star
function wlBackH() { if (tab !== 'symbols' || radarSub === 'radar') return; if (wlOpen) { wlOpen = false; wlQuery = ''; } else radarSub = 'radar'; renderSymbols(); }   // Back: list -> Watchlist tags -> radar
// ---- symbol search, shared by Radar, Watchlist and Alerts. Ignores spaces and brackets and matches the code (V75s), the short name (V75 (1s)) or the full Deriv name.
const sq = t => String(t).replace(/[\s()]/g, '').toLowerCase();
const symHit = (q, ...parts) => { q = sq(q); return !q || sq(parts.join('|')).includes(q); };
const searchBox = (id, val, ph) => `<div class="wlsearch"><input id="${id}" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(ph)}" aria-label="${esc(ph)}" value="${esc(val)}"></div>`;
async function renderSymbols() {
  Radar.unmount(); view.innerHTML = '<p class="mut">Loading...</p>';
  try {
    const { symbols } = await api('/api/symbols'); if (tab !== 'symbols') return;   // the user moved on while this loaded
    const G = { ready: symbols.filter(s => s.status === 'ready'), building: symbols.filter(s => s.status === 'building'), quiet: symbols.filter(s => s.status === 'quiet') }, ready = G.ready;
    const row = s => {
      const buy = s.plan && s.plan.dir === 1, cls = s.status === 'ready' ? (buy ? 'buy' : 'sell') : s.status === 'building' ? 'build' : '';
      const label = s.status === 'ready' ? `${buy ? 'BUY' : 'SELL'} SETUP READY` : s.status === 'building' ? 'BUILDING' : 'QUIET';
      const sub = !s.available ? 'not on Deriv' : s.price == null ? 'waiting for data'
        : s.status === 'ready' ? `${s.plan && s.plan.type === 'reclamation' ? 'reclamation' : 'key level'} &middot; entry ${N(s.plan.entry, s.digits)}` : (s.next ? esc(s.next) : 'No setup');
      return `<button class="rrow ${cls}" data-id="${s.id}"><span class="mid"><b>${esc(s.short)}</b><span class="st ${cls || 'quiet'}">${label}</span>${s.qml ? '<span class="tag alt">QML</span>' : ''}<br><span class="small">${sub}</span></span>
        <span><span class="px">${s.price != null ? N(s.price, s.digits) : ''}</span>${arrow(s.trend)}</span></button>`;
    };
    // Watchlist lists: every symbol is a dog tag on a chain (same design as General alerts). Tap a tag to open the symbol.
    const trow = s => {
      const buy = s.plan && s.plan.dir === 1, st = s.status, cls = st === 'ready' ? (buy ? 'buy' : 'sell') : st === 'building' ? 'build' : 'quiet', bd = st === 'ready' ? (buy ? 'BUY' : 'SELL') : st === 'building' ? 'BUILD' : 'QUIET';
      const sub = !s.available ? 'not on Deriv' : s.price == null ? 'waiting for data'
        : st === 'ready' ? `${s.plan && s.plan.type === 'reclamation' ? 'reclamation' : 'key level'} &middot; entry ${N(s.plan.entry, s.digits)}` : (s.next ? esc(s.next) : 'No setup');
      return `<button type="button" class="arow wlt ${cls}" data-id="${s.id}"><span class="bdg">${bd}</span><span class="at"><b>${esc(s.short)}${s.qml ? ' <span class="tag alt">QML</span>' : ''}</b><span class="m">${sub}</span></span><span class="wlp"><span class="px">${s.price != null ? N(s.price, s.digits) : ''}</span>${arrow(s.trend)}</span></button>`;
    };
    const found = () => [...G.ready, ...G.building, ...G.quiet].filter(s => symHit(wlQuery, s.id, s.short, s.name));
    const foundHtml = (tags) => { if (!wlQuery.trim()) return ''; const hit = found(); return `<p class="small wlcount">${hit.length} of ${symbols.length} symbols match</p>` + (hit.length ? (tags ? `<div class="alist dtl">${hit.map(trow).join('')}</div>` : hit.map(row).join('')) : `<p class="mut">No symbol matches "${esc(wlQuery.trim())}".</p>`); };
    const symPh = `Search all ${symbols.length} symbols (e.g. V75, 100 1s)`;
    const map = `<div class="scope"><canvas id="radar" tabindex="0" role="img" aria-label="Live radar: ${ready.length} symbol(s) ready to trade"></canvas>
      <div class="scopeinfo"><span id="rdBrg">BRG 000&deg;</span><span class="blink">TARGETS <b id="rdN">${ready.length}</b></span><span id="rdClk"></span></div></div>`;
    const subs = '';
    if (tg) { tg.BackButton.offClick(wlBackH); tg.BackButton.offClick(symBack); if (radarSub === 'watchlist') { tg.BackButton.onClick(wlBackH); tg.BackButton.show(); } else tg.BackButton.hide(); }   // Telegram's Back leaves the Watchlist for the radar
    if (radarSub === 'radar') {
      view.innerHTML = subs + `<h3 class="ctr" style="margin-top:0">Tactical radar</h3>${searchBox('rdSearch', wlQuery, symPh)}<div id="rdList">${foundHtml()}</div>${map}
        <div class="legend"><span><i style="background:#5AFF64"></i>BUY READY</span><span><i style="background:#FF6955"></i>SELL READY</span></div>
        <button type="button" class="wlgo" id="wlGo"><svg viewBox="0 0 24 24" aria-hidden="true">${WL_ICON}</svg><span>Watchlist</span><em>${symbols.length}</em><i aria-hidden="true">&#8250;</i></button>` +
        '<p class="small">Only symbols that are ready to trade appear on the radar. Bearing is fixed per symbol. Tap a target to open it. The full list is under Watchlist.</p>';
      document.getElementById('wlGo').onclick = () => { radarSub = 'watchlist'; renderSymbols(); };
      document.getElementById('rdSearch').oninput = e => {           // only the results are redrawn, so the keyboard stays open
        wlQuery = e.target.value; const l = document.getElementById('rdList'); l.innerHTML = foundHtml();
        l.querySelectorAll('.rrow').forEach(b => b.onclick = () => openSymbol(b.dataset.id));
      };
    } else {
      const KIND = { ready: ['Ready to trade', 'Symbols with a valid setup right now, buy or sell. Tap a tag to open the symbol.', 'No symbols are ready to trade.'], building: ['Building', 'Setups that are still forming, with what is missing. Tap a tag to open the symbol.', 'Nothing is building right now.'], quiet: ['Quiet', 'Symbols with no setup forming yet. Tap a tag to open the symbol.', 'No quiet symbols.'] };
      const tagsHtml = `<div class="cs-tgs pa-tgs wl-tgs${wlQuery.trim() ? ' off' : ''}" role="menu">${[['ready', '#8FD14F'], ['building', '#E3C16A'], ['quiet', '#8DC3FF']].map(([k, col]) => `<button type="button" role="menuitem" class="cs-tg${G[k].length ? ' has' : ''}" style="--c:${col}" data-rt="${k}"><i class="cs-tg-hole"></i><em class="cs-tg-bdg">${G[k].length}</em><span class="cs-tg-in"><span class="cs-tg-ic"><svg class="cs-i" viewBox="0 0 24 24" aria-hidden="true">${RT_ICON[k]}</svg></span><b>${KIND[k][0]}</b><small>${G[k].length} symbol${G[k].length === 1 ? '' : 's'}</small></span></button>`).join('')}</div>`;   // the three Watchlist doors are dog tags on chains
      const wlBind = () => view.querySelectorAll('#wlList .wlt').forEach(b => b.onclick = () => openSymbol(b.dataset.id));
      if (!wlOpen) {
        // Watchlist menu: the three tags. The search box covers ALL symbols (every status) and lists the matches below as tags.
        view.innerHTML = subs + `<div class="row"><button class="back" id="wlBack">&#8249; Radar</button></div><h3 class="ctr" style="margin-top:0">Watchlist</h3>` + searchBox('wlSearch', wlQuery, symPh) + tagsHtml + `<div id="wlList">${foundHtml(true)}</div>`;
        document.getElementById('wlSearch').oninput = e => {          // only the list is redrawn, so the keyboard stays open
          wlQuery = e.target.value; document.getElementById('wlList').innerHTML = foundHtml(true); wlBind();
          view.querySelector('.wl-tgs').classList.toggle('off', !!wlQuery.trim());
        };
        view.querySelectorAll('.wl-tgs button').forEach(b => b.onclick = () => { radarTab = b.dataset.rt; wlOpen = true; wlQuery = ''; renderSymbols(); });
      } else {
        // One list page, built like General alerts: heading with the count, a line of help, a search box, then the dog tags on one chain.
        const [title, blurb, none] = KIND[radarTab], items = G[radarTab];
        const pageRows = () => { const q = wlQuery.trim(), list = q ? items.filter(s => symHit(wlQuery, s.id, s.short, s.name)) : items;
          return { n: list.length, html: list.length ? `<div class="alist dtl">${list.map(trow).join('')}</div>` : `<p class="mut">${q ? `No symbol matches "${esc(q)}" here.` : none}</p>` }; };
        const first = pageRows();
        view.innerHTML = subs + `<div class="row"><button class="back" id="wlBack">&#8249; Watchlist</button></div><h3 style="margin-top:0">${title}<span id="wlN"> &middot; ${first.n}</span></h3><p class="small">${blurb}</p>` + searchBox('wlSearch', wlQuery, `Search ${title.toLowerCase()} (e.g. V75, 100 1s)`) + `<div id="wlList">${first.html}</div>`;
        document.getElementById('wlSearch').oninput = e => {
          wlQuery = e.target.value; const r = pageRows(); document.getElementById('wlList').innerHTML = r.html; document.getElementById('wlN').textContent = ' \u00B7 ' + r.n; wlBind();
        };
      }
      document.getElementById('wlBack').onclick = wlBackH; wlBind();
    }
    view.querySelectorAll('.rrow').forEach(b => b.onclick = () => openSymbol(b.dataset.id));
    if (radarSub !== 'radar') return;
    const brg = document.getElementById('rdBrg'), clk = document.getElementById('rdClk');
    // clock shows the user's own local time (24h), formatted like 09:19:24Z
    const two = n => String(n).padStart(2, '0');
    const localClock = () => { const d = new Date(); return two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()) + 'Z'; };
    Radar.mount(document.getElementById('radar'), b => { brg.textContent = 'BRG ' + String(Math.round(b * 180 / Math.PI) % 360).padStart(3, '0') + '\u00B0'; clk.textContent = localClock(); }, symbols, openSymbol);
  } catch (e) { view.innerHTML = `<p class="down">${esc(e.message)}</p>`; }
}

// ------------------------------------------------------------ symbol page
function openSymbol(id) {
  Radar.unmount(); current = id; tf = 'h1'; ZOOM = {}; liveCtx = null; showAlerts = showDetails = false; clearInterval(timer); Pos.open(id); Trade.open(id); PA.open(id); Snipe.open(id); SMC.open(id);
  if (tg) { tg.BackButton.offClick(wlBackH); tg.BackButton.offClick(alBackH); tg.BackButton.offClick(symBack); tg.BackButton.show(); tg.BackButton.onClick(symBack); }
  liveDock = null; loadSymbol(); timer = setInterval(() => loadSymbol(), 3000);   // live: the chart refreshes every 3 s
}
// Back from a symbol page: to the Alerts / Radar tab, or to wherever it was opened from (the Cockpit sets symReturn).
function symBack() {
  if (symReturn) { const f = symReturn; symReturn = null; clearInterval(timer); current = null; liveCtx = null; if (tg) { tg.BackButton.offClick(symBack); tg.BackButton.hide(); } f(); return; }
  setTab(tab === 'alerts' ? 'alerts' : 'symbols');
}
// TRADE on a symbol page: open this instrument's cockpit chart (Intel) in the Cockpit.
function symTrade(v) {   // the cockpit opens, no ticket and nothing pre-filled
  Station.queue(v.name); termSub = 'station'; symReturn = null; clearInterval(timer); current = null; liveCtx = null; setTab('copy');
}
let showAlerts = false, showDetails = false;          // which sections of the mini menu are open
let liveCtx = null;                                   // {id, tf, sig} of the page that is currently drawn
async function loadSymbol() {
  if (!current || loadSymbol.busy === current) return;               // busy is the id being loaded: a tick for the same symbol waits, but a NEW symbol never has to wait for the old one
  const id = current;
  const live = !!(liveCtx && liveCtx.id === id && document.getElementById('chart'));
  loadSymbol.busy = id;
  try {
    // First paint of a symbol: ask WITHOUT live=1, so the server answers from its cache straight away (live=1 waits for a fresh Deriv fetch + alert checks first).
    // The alerts load in parallel, not after it. The 3 s ticks that follow use live=1 and keep the chart fresh.
    const [v, al] = await Promise.all([api('/api/symbol/' + id + (live ? '?live=1' : '')), live ? null : api('/api/alerts?symbol=' + id + '&limit=40').catch(() => ({ alerts: [] }))]);
    if (id !== current) return;                                     // switched symbol while this loaded: never draw (or trade) the old one
    if (live && v.state && liveUpdate(v)) return;                  // nothing but price and candles changed
    const alerts = al ? al.alerts : (await api('/api/alerts?symbol=' + id + '&limit=40').catch(() => ({ alerts: [] }))).alerts;
    if (id !== current) return;
    drawSymbol(v, alerts);
    if (!live) setTimeout(() => { if (current === id) loadSymbol(); }, 0);   // the page is up: now fetch the fresh live data straight away
  } catch (e) { if (!live && id === current) view.innerHTML = `<p class="down">${esc(e.message)}</p>`; }
  finally { if (loadSymbol.busy === id) loadSymbol.busy = null; }
}
// Live tick: only the price, the clock and the chart change. A full redraw happens only when the setup itself changed.
function liveUpdate(v) {
  const s = v.state, sig = v.status + '|' + v.steps.map(x => x.state).join('');
  if (sig !== liveCtx.sig) return false;                           // the setup changed: full redraw
  const px = document.getElementById('lvPx'); if (px && s.price != null) px.textContent = N(s.price, s.digits ?? 3);
  const up = document.getElementById('lvUp'); if (up) up.textContent = T(s.updated);
  liveCtx.s = s; chart(document.getElementById('chart'), s, tf, liveCtx.name); return true;
}
// Alerts for one symbol: one navigation menu per SORK concept (structure, order flow, reclamation, key level), each with a military icon.
const SNAV = [
  ['S', 'Structure', 'M4 21V7h3v3h2V7h6v3h2V7h3v14zM10 21v-5h4v5'],                                   // fortress wall
  ['O', 'Order flow', 'M3 15h18l-2 4H5zM8 15v-3h6v3M14 13.5h7'],                                      // armoured tank
  ['R', 'Reclamation', 'M6 21V3M6 4h12l-3 4 3 4H6M3 21h6'],                                           // flag planted on retaken ground
  ['K', 'Key level', 'M12 2v5M12 17v5M2 12h5M17 12h5M12 8.5a3.5 3.5 0 100 7 3.5 3.5 0 000-7z'],    // crosshair
];
const KSUB = [['K', 'Key level'], ['QML', 'QML'], ['ADV', 'ADV']];             // QML and ADV live under the Key level menu
const inMenu = (a, c) => c === 'K' ? KSUB.some(x => x[0] === a.concept) : a.concept === c;
const inView = (a, c) => c === 'K' ? a.concept === kSub : a.concept === c;
// Alerts page: a menu button made as a dog tag (hole, chain, stamp line), the same metal as the Combat Station tags. Badge = number of alerts (or of switches on).
const TAG_COL = ['#8FD14F', '#E3C16A', '#8DC3FF', '#E08A6A', '#B9A3E3'];
const alTag = (attr, val, on, ic, name, n, sub, i) => `<button type="button" class="cs-tg${on ? ' on' : ''}${n ? ' has' : ''}" style="--c:${TAG_COL[i % TAG_COL.length]}" ${attr}="${esc(val)}"><i class="cs-tg-hole"></i><em class="cs-tg-bdg">${n}</em><span class="cs-tg-in"><span class="cs-tg-ic"><svg class="cs-i" viewBox="0 0 24 24" aria-hidden="true"><path d="${ic}"/></svg></span><b>${name}</b><small>${sub}</small></span></button>`;
const snavHtml = (list, cur, tags) => (tags ? `<div class="cs-tgs pa-tgs">${SNAV.map(([c, name, ic], i) => { const n = list.filter(a => inMenu(a, c)).length; return alTag('data-sc', c, c === cur, ic, name, n, `${n} alert${n === 1 ? '' : 's'}`, i); }).join('')}</div>` : `<div class="snav">${SNAV.map(([c, name, ic]) => `<button data-sc="${c}" class="${c === cur ? 'on' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ic}"/></svg><span>${name}</span><em>${list.filter(a => inMenu(a, c)).length}</em></button>`).join('')}</div>`)
  + (cur === 'K' ? `<div class="pills ksub">${KSUB.map(([c, name]) => `<button data-ks="${c}" class="${c === kSub ? 'on' : ''}">${name} <span>${list.filter(a => a.concept === c).length}</span></button>`).join('')}</div>` : '');
function symAlerts(alerts) {
  const cur = symConcept || (SNAV.find(x => alerts.some(a => inMenu(a, x[0])))?.[0]) || 'S';
  const list = alerts.filter(a => inView(a, cur));
  const name = cur === 'K' ? KSUB.find(x => x[0] === kSub)[1] : SNAV.find(x => x[0] === cur)[1];
  return snavHtml(alerts, cur) + (list.length ? list.map(a => alertHtml(a)).join('') : `<p class="mut">No ${name.toLowerCase()} alerts yet.</p>`);
}
function drawSymbol(v, alerts) {
  const s = v.state, d = s ? s.digits : 3;
  let h = '';
  if (!v.available) h += '<p class="down">This symbol was not found on Deriv, so it is not monitored.</p>';
  const goBack = symBack;
  if (!s) { view.innerHTML = h + '<p class="mut">Waiting for the first data...</p>'; return; }
  const NAME = { S: 'STRUCTURE', O: 'ORDER FLOW', R: 'RECLAMATION', K: 'KEY LEVEL' }, COL = { done: '#5AFF64', now: '#E3C16A', todo: '#3A4A2A' };
  const done = v.steps.filter(x => x.state === 'done').length, nextWp = v.steps.find(x => x.state !== 'done');
  const stp = v.steps.map(x => `<div class="rt ${x.state}"><i>${x.state === 'done' ? '&#10003;' : x.state === 'now' ? '&#9679;' : '&#9675;'}</i><b>${x.k}</b> ${esc(x.text)}</div>`).join('');
  const ic = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  const MENU = [
    ['alerts', 'Symbol alerts', 'M12 3l10 17H2zM12 10v4.5M12 17.2v.3', showAlerts],                                      // warning triangle
    ['details', 'View details', 'M6 3h12v18H6zM9 7h6M9 11h6M9 15h4', showDetails],                                        // field dossier
  ];
  const menu = `<div class="tmenu" role="group" aria-label="Symbol tools">${MENU.map(([k, name, d, on]) => `<button data-m="${k}" class="${on ? 'on' : ''}" aria-expanded="${on}">${ic(d)}<span>${name}</span></button>`).join('')}</div>`;
  const cp = { name: () => v.short, tf: () => tf, tfs: ['m5', 'h1', 'h4'], pickTf: (t) => { tf = t; drawSymbol(v, alerts); }, symbols: liveSymRows, pickSym: livePickSym, more: { label: 'All symbols', go: goBack } };
  liveSetTf = cp.pickTf;
  h += `${SMC.barHtml()}<canvas id="chart"></canvas>${Trade.barHtml()}` +
    (showDetails ? `<div class="dtl"><div class="small">${done} of 4 steps cleared. ${nextWp ? `Next: <span class="px">${nextWp.k}</span> &middot; ${esc(nextWp.text)}` : 'All steps cleared.'}</div><div class="rts">${stp}</div>` + cards(s, d) + `</div>` : '') +
    (showAlerts ? `<h3>Alerts for this symbol</h3>` + symAlerts(alerts) + `<div class="row"><button class="btn" id="mute">Mute alerts for this symbol</button></div>` : '');
  view.innerHTML = h; liveDock = null; document.getElementById('chart')._cp = cp; document.getElementById('chart')._fsui = (box) => liveDockBuild(box, v); Pos.bind(); Trade.bind({ name: v.name, openStation: () => symTrade(v) }); PA.bind(); Snipe.bind(); SMC.bind();
  const redraw = () => chart(document.getElementById('chart'), s, tf, v.short);
  view.querySelectorAll('.snav button').forEach(b => b.onclick = () => { symConcept = b.dataset.sc; drawSymbol(v, alerts); });
  view.querySelectorAll('.ksub button').forEach(b => b.onclick = () => { kSub = b.dataset.ks; drawSymbol(v, alerts); });
  view.querySelectorAll('.tmenu button[data-m]').forEach(b => b.onclick = () => { if (b.dataset.m === 'alerts') { showAlerts = !showAlerts; showDetails = false; } else { showDetails = !showDetails; showAlerts = false; } drawSymbol(v, alerts); });   // one section open at a time
  const pb = view.querySelector('.tmenu .planbtn'); if (pb) pb.addEventListener('click', () => { if (showAlerts || showDetails) { showAlerts = showDetails = false; drawSymbol(v, alerts); } });   // opening the plan closes the other two
  const mute = document.getElementById('mute'); if (mute) mute.onclick = async () => {
    const { me } = await api('/api/me'); const m = new Set(me.muted); m.add(current);
    await api('/api/me/settings', { method: 'POST', body: JSON.stringify({ muted: [...m] }) });
    if (tg) tg.showAlert('Muted. You can unmute in Alerts, then Private.'); else alert('Muted.');
  };
  liveCtx = { id: current, name: v.short, sig: v.status + '|' + v.steps.map(x => x.state).join(''), s };
  redraw();
}
function box(b, d) { return `${P(b.lo, d)} to ${P(b.hi, d)}`; }
function cards(s, d) {
  let h = '';
  const S = s.s;
  h += `<div class="card"><h4>S &middot; Trend (H1 order flow)</h4>` + (S ? (S.trend_invalidated
    ? `<p><b class="${S.trend === 1 ? 'up' : 'down'}">${S.trend === 1 ? 'Uptrend' : 'Downtrend'}</b> <span class="small">(old ${S.trend_invalidated.old_dir === 1 ? 'uptrend' : 'downtrend'} invalidated)</span></p>
       <p class="small">An H1 body closed beyond the disruption POI ${T(S.trend_invalidated.t)}. The new order flow is mapped. If price returns past the disruption POI first, the old order flow is restored.</p>`
    : S.valid
    ? `<p><b class="${S.trend === 1 ? 'up' : 'down'}">${S.trend === 1 ? 'Uptrend' : 'Downtrend'} is valid</b>${S.official ? ' <span class="small">(official)</span>' : ''}</p>
       <p class="small">${S.anchor_t ? `Valid BOS ${T(S.anchor_t)} at ${P(S.level, d)}. ` : ''}Liquidity (SLQ) present.</p>`
    : '<p class="mut">No valid structure yet.</p>') : '<p class="mut">No data.</p>') + '</div>';
  const O = s.o;
  h += `<div class="card"><h4>O &middot; Order flow (H1)</h4>` + (O && O.pois.some(p => p.role !== 'plq') ? O.pois.filter(p => p.role !== 'plq').map(p =>
    `<p><b>${p.role === 'plq' ? 'Point of liquidity' : p.role}</b> (${p.dir === 1 ? 'bullish' : 'bearish'}) POI ${box(p, d)}</p>`).join('')
    : '<p class="mut">Nothing mapped yet.</p>') +
    (O && O.recovered ? `<p class="small">${O.recovered.kind === 'reclamation' ? 'The disruption was invalidated and then reclaimed: the trend and its order flow are kept.' : 'Break out: the disruption was invalidated, then price returned and carried on. Skip the first valid key level and trade from the second.' + (O.recovered.waiting ? ' <b>Waiting for the 2nd key level.</b>' : '')}</p>` : '') + (O && O.pending_flip ? `<p class="down small">The disruption POI was broken ${T(O.invalidated.t)}; the new order flow is mapped.</p>` : O && O.official ? `<p class="small">The flip is official: a wick invalidated the next point of liquidity ${T(O.official.t)}.</p>` : '') + (O && O.pullback ? `<p class="small">Pullback at the inducement ${T(O.pullback.t)}. ${O.pullback.resume_t ? 'The trend resumed. Skip the first valid key level and trade from the second.' + (s.pullback && s.pullback.waiting ? ' <b>Waiting for the 2nd key level.</b>' : '') : '<b>Waiting for the trend to resume.</b> The trend direction is unchanged.'}</p>` : '') + '</div>';
  h += `<div class="card"><h4>R &middot; Reclamation (H1)</h4>` + (s.r.some(r => r.role !== 'plq') ? s.r.filter(r => r.role !== 'plq').map(r =>
    `<p>${r.role === 'plq' ? 'Point of liquidity' : r.role}: ${r.state ? 'in progress, step ' + r.state + ' of 5' : 'waiting'}${r.last_complete ? ` <span class="small">last complete ${T(r.last_complete)}</span>` : ''}</p>`).join('')
    : '<p class="mut">No POI to watch.</p>') + '<p class="small">A reclamation is a confirmation, not an entry.</p></div>';
  const K = s.k, a = K && K.active;
  h += `<div class="card"><h4>K &middot; Key level (H1)</h4>` + (a ? `<p><b>Key level</b> (${a.dir === 1 ? 'buy' : 'sell'}) POI ${box(a, d)}
    ${a.invalidated ? `<span class="down"> invalidated ${T(a.invalidated.t)}</span>` : (a.high_prob ? '<span class="up"> valid, high probability</span>' : '<span class="down"> valid but low probability, not traded</span>')}</p>
    <p class="small">${a.wicks} wick(s) inside the POI between the key level and its BOS.</p>` +
    (!a.invalidated && a.high_prob ? `<p class="small">${a.dir === 1 ? 'Buy' : 'Sell'} limit ${P(a.plan.entry, d)} &middot; <span class="down">SL ${P(a.plan.sl, d)}</span> &middot; <span class="up">TP (1:${a.plan.rr}) ${P(a.plan.tp, d)}</span></p>` : '')
    : '<p class="mut">No valid key level yet.</p>') +
    '</div>';
  if (s.qml) h += `<div class="card"><h4>QML (H1)</h4><p><b>${s.qml.dir === 1 ? 'Buy' : 'Sell'}</b> POI ${box(s.qml, d)} ${s.qml.invalidated_t ? '<span class="down">invalidated</span>' : ''}</p>
    <p class="small">${s.qml.at_liquidity ? `Reversal ${s.qml.plq.inside ? 'at' : 'close to'} an H1 point of liquidity (POI ${box(s.qml.plq, d)}).` : 'Reversal is not at or close to a point of liquidity, so it is not alerted.'}</p></div>`;
  if (s.adv) h += `<div class="card"><h4>Advanced key level and bjeff zone</h4><p>50% POI ${box({ lo: s.adv.half[0], hi: s.adv.half[1] }, d)} ${s.adv.entered_t ? `<span class="small">price entered ${T(s.adv.entered_t)}</span>` : ''}</p>` +
    (s.adv.zones.length ? s.adv.zones.map(z => `<p class="small">bjeff zone ${box(z, d)} ${z.active_t ? 'active ' + T(z.active_t) : 'waiting for a body close inside'}</p>`).join('') : '<p class="small">No bjeff zone yet.</p>') + '</div>';
  return h;
}
// Zone colours avoid the candle colours (green up, red-orange down) and the cyan live-price line.
// TradingView look: dark navy canvas, faint grid, teal / red candles with wicks in the body colour, muted axis text.
const TV = { bg: '#000000', grid: '#2A2E39', text: '#B2B5BE', dim: '#787B86', up: '#089981', dn: '#F23645', panel: '#1D3E32', panelBg: 'rgba(8,17,12,.45)', tick: '#45967A', scale: '#8FA399', tag: '#5DCAA5', tagTxt: '#0B1F17', upTxt: '#26A69A', dnTxt: '#EF5350' };
const TONE = { s: '#8A94A6', o: '#FFFFFF', k: '#8DC3FF', qml: '#A9B1BD', pending: '#5d6875', dead: '#FFFFFF', adv: '#E3C16A', adv2: '#4A7CFF', dis: '#F5D547', bos: '#9AA3B2', rcl: '#69F0AE' };   // dis = disruption POI, yellowish
// Which overlays each timeframe shows (everything else is hidden, not deleted: the engine still computes and alerts on it).
//  H4: BOS lines.  H1: inducement, disruption, key level POI, QML POI.  M5: key level POI with its 50% POI, the QML POI, and the bjeff zone.
const SMC_ONLY = true;                                      // true: the chart shows only the SMC overlay (web/smc.js); the old engine's boxes, lines, swing tags and H1 badge are hidden. false: bring them back.
const SHOW = {
  h4: o => o.type === 'line' && /BOS$/.test(o.label),
  h1: o => o.grp === 'o' || o.grp === 'k' || o.grp === 'r1' || o.label === 'QML',
  m5: o => o.grp === 'k5' || o.grp === 'r5' || o.label === 'QML' || o.tone === 'adv' || o.tone === 'adv2',
};
// ---- zoom and pan. Per timeframe: n = candles on screen, off = candles hidden on the right (0 = the live edge). Kept across the 3 s refreshes.
const ZOOM_DEF = 80, ZOOM_MIN = 12;
let ZOOM = {};
const zoomOf = tf => ZOOM[tf] || (ZOOM[tf] = { n: ZOOM_DEF, off: 0 });
function zoomSet(tf, total, n, off) {
  const z = zoomOf(tf); n = Math.round(Math.max(Math.min(ZOOM_MIN, total), Math.min(total, n)));
  z.n = n; z.off = Math.round(Math.max(0, Math.min(total - n, off)));
}
// scale the number of visible candles by `k` (k < 1 zooms in), keeping the candle at screen fraction `f` (0..1) where it is
function zoomBy(cv, k, f = 1) {
  const c = cv._ctx; if (!c) return; const total = (c.s.candles[c.tf] || []).length, z = zoomOf(c.tf);
  const idx = total - z.n - z.off + f * z.n, n = z.n * k;
  zoomSet(c.tf, total, n, total - n - (idx - f * n)); chart(cv, c.s, c.tf, c.name);
}
function panBy(cv, dCandles) {
  const c = cv._ctx; if (!c) return; const total = (c.s.candles[c.tf] || []).length, z = zoomOf(c.tf);
  zoomSet(c.tf, total, z.n, z.off + dCandles); chart(cv, c.s, c.tf, c.name);
}
function zoomReset(cv) { const c = cv._ctx; if (!c) return; ZOOM[c.tf] = { n: ZOOM_DEF, off: 0 }; if (cv._panY) cv._panY[c.tf] = 0; chart(cv, c.s, c.tf, c.name); }
// FULL SCREEN: the live symbol chart and the cockpit chart get a button that makes the chart fill the whole screen; tap it again (or press Escape) to go back.
// The chart is laid over the page with CSS (works in every browser and in Telegram); Telegram 8.0+ is also asked to hide its own header.
let fsId = null, fsWatch = null, fsTg = false;
const FS_ICON = on => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="${on ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'}"/></svg>`;
function fsRedraw() { const cv = fsId && document.getElementById(fsId), c = cv && cv._ctx; if (c) chart(cv, c.s, c.tf, c.name); }
function fsMark(box, on) {
  box.classList.toggle('on', on);
  const b = box.querySelector('.fsbtn'); b.innerHTML = FS_ICON(on); b.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen'); b.setAttribute('aria-pressed', String(on));
}
function fsExit() {
  const cv = fsId && document.getElementById(fsId), c = cv && cv._ctx;
  fsId = null; if (fsWatch) { fsWatch.disconnect(); fsWatch = null; }
  document.body.style.overflow = '';
  if (tg && tg.enableVerticalSwipes) tg.enableVerticalSwipes();
  if (fsTg) { fsTg = false; tg.exitFullscreen(); }
  if (cv && cv.parentElement.classList.contains('chartbox')) { fsMark(cv.parentElement, false); if (c) chart(cv, c.s, c.tf, c.name); }
}
function fsEnter(cv) {
  fsId = cv.id; fsMark(cv.parentElement, true); document.body.style.overflow = 'hidden';
  if (tg && tg.disableVerticalSwipes) tg.disableVerticalSwipes();                 // dragging the chart down must not close the app
  if (tg && tg.requestFullscreen && tg.isVersionAtLeast && tg.isVersionAtLeast('8.0') && !tg.isFullscreen) { fsTg = true; tg.requestFullscreen(); }
  // the page can rebuild the chart (new setup, other timeframe) or leave it (Back): stay full screen on the new canvas, or leave full screen
  fsWatch = new MutationObserver(() => { const n = document.getElementById(fsId); if (!n) return fsExit();
    if (n.parentElement.classList.contains('chartbox') && !n.parentElement.classList.contains('on')) { fsMark(n.parentElement, true); fsRedraw(); } });
  fsWatch.observe(document.body, { childList: true, subtree: true });
  fsRedraw();
}
function bindFull(cv) {
  if ((cv.id !== 'chart' && cv.id !== 'stChart') || !cv.parentNode) return;
  const box = document.createElement('div'), b = document.createElement('button');
  box.className = 'chartbox'; b.type = 'button'; b.className = 'fsbtn';
  cv.parentNode.insertBefore(box, cv); box.appendChild(cv); box.appendChild(b); fsMark(box, fsId === cv.id);
  if (cv._cp) ctlOverlay(box, cv._cp);                                                // the symbol and timeframe pills sit on the chart itself, top left
  if (cv._fsui) cv._fsui(box);                                                       // the screen that owns the chart can add its own full screen controls (a .fsdock under it)
  b.onclick = () => (box.classList.contains('on') ? fsExit() : fsEnter(cv));
}
// FULL SCREEN CONTROLS, shared by the live symbol page and the Cockpit: a symbol pill (favourites), a timeframe pill, and SELL / BUY buzzers that can be shown or hidden.
// o = { name(), tf(), tfs, pickTf(t), symbols() -> rows [key, name, current], pickSym(key), quote() -> { bid, ask } as text, or { msg }, trade(side), sct() }. Returns draw(), to refresh the controls.
// sct() (optional) = { on, lots, step(dir), toggle(), note }: single click trading. With it ON a buzzer sends the order at once and stays in full screen; the lots stepper and the ON / OFF pill sit in the dock.
let fsBuzz = (() => { try { return localStorage.getItem('bj_stn_fsbz') !== '0'; } catch { return true; } })();
function fsDockBuild(box, o) {
  const dock = document.createElement('div'); dock.className = 'fsdock'; box.appendChild(dock);
  function draw() {
    const ae = document.activeElement; if (ae && ae.classList && ae.classList.contains('fsl') && dock.contains(ae)) return;   // the lots are being typed: do not rebuild the dock under the keyboard
    const h = dock.offsetHeight, q = o.quote(), sc = o.sct ? o.sct() : null;
    dock.innerHTML = `<div class="fspills"><button type="button" class="fspill" data-fs="bz" aria-pressed="${fsBuzz}">${fsBuzz ? 'Hide' : 'Show'} buy / sell</button>`
      + (sc ? `<span class="fspill fssw">1-click<button type="button" class="sct-tg${sc.on ? ' on' : ''}" role="switch" aria-checked="${!!sc.on}" aria-label="1-click trading" data-fs="sct"><span class="sct-knob"></span><i class="sct-on-t">ON</i><i class="sct-off-t">OFF</i></button></span>` : '')
      + (sc && sc.on && sc.lots ? `<span class="fspill fsstep"><button type="button" data-fsl="-1" aria-label="Fewer lots">&minus;</button><input class="fsl" type="number" inputmode="decimal" step="any" min="0" value="${esc(sc.lots)}" aria-label="Lots"><button type="button" data-fsl="1" aria-label="More lots">+</button></span>` : '') + '</div>'
      + (sc && sc.note ? `<p class="small st-ro">${esc(sc.note)}</p>` : '')
      + (!fsBuzz ? '' : q.msg ? `<p class="small st-ro">${esc(q.msg)}${/Link your cTrader/.test(q.msg) ? ' <button class="btn sm ghost" data-ctlink>LINK CTRADER</button>' : ''}</p>`
        : `<div class="ck-fly"><button type="button" class="bz sell" data-fsq="SELL" aria-label="Sell"><span class="bz-dome"></span><span class="bz-t"><small>SELL</small><b id="fsBid">${q.bid}</b></span></button><button type="button" class="bz buy" data-fsq="BUY" aria-label="Buy"><span class="bz-t"><small>BUY</small><b id="fsAsk">${q.ask}</b></span><span class="bz-dome"></span></button></div>`);
    dock.querySelector('[data-fs="bz"]').onclick = () => { fsBuzz = !fsBuzz; try { localStorage.setItem('bj_stn_fsbz', fsBuzz ? '1' : '0'); } catch { /* blocked */ } draw(); };
    const sb = dock.querySelector('[data-fs="sct"]'); if (sb) sb.onclick = () => { sc.toggle(!sc.on); draw(); };
    const fl = dock.querySelector('input.fsl');   // typed lots: saved as you type, tidied (kept within the symbol's limits) when you leave the field; the dock is not rebuilt, so a tap on BUY / SELL right after typing still lands
    if (fl) { fl.oninput = () => { const v = parseFloat(fl.value); if (v > 0) sc.set(v); }; fl.onchange = () => { fl.value = sc.set(parseFloat(fl.value)); }; }
    dock.querySelectorAll('[data-fsl]').forEach((b) => b.onclick = () => { sc.step(Number(b.dataset.fsl)); draw(); });
    // a buzzer leaves full screen for the order controls under the chart. Nothing is sent without the send button and the confirmation.
    dock.querySelectorAll('[data-fsq]').forEach((b) => b.onclick = () => { try { window.Telegram.WebApp.HapticFeedback.impactOccurred('heavy'); } catch { /* not in Telegram */ } const one = o.sct && o.sct(); if (!(one && one.on)) fsExit(); o.trade(b.dataset.fsq); });   // single click trading: the order goes at once and the chart stays full screen
    if (dock.offsetHeight !== h) fsRedraw();                        // the dock grew or shrank: the chart takes the rest
  }
  draw(); return draw;
}

// CHART CONTROL PILLS: the symbol dropdown and the timeframe dropdown shown above a chart (the same pills as the full screen dock, as a page row).
// o = { name(), tf(), tfs, pickTf(t), symbols() -> rows [key, name, current], pickSym(key), more: { label, go } (optional last row of the symbol list) }.
// ctlPillsHtml() gives the row, ctlPillsWire(root, o) makes it work; the lists open as a bottom sheet over the page.
function ctlPillsHtml(o) { return `<div class="cpills" role="group" aria-label="Symbol and timeframe"><button type="button" class="cpill" data-cp="sym" aria-haspopup="listbox"><span>${esc(o.name())}</span> &rsaquo;</button><button type="button" class="cpill" data-cp="tf" aria-haspopup="listbox">${esc(o.tf())}</button></div>`; }
function ctlSheet(rows, pick, more, empty) {
  const old = document.querySelector('.csheet'); if (old) old.remove();
  const el = document.createElement('div'); el.className = 'csheet';
  el.innerHTML = `<div class="fslist" role="listbox">${rows.map(([k, n, on]) => `<button type="button" role="option" aria-selected="${!!on}" data-k="${esc(k)}"><i>${on ? '&#10003;' : ''}</i>${esc(n)}</button>`).join('') || (empty ? `<p>${esc(empty)}</p>` : '')}${more ? `<button type="button" class="csmore" data-more="1"><i>+</i>${esc(more.label)}</button>` : ''}</div>`;
  el.onclick = (e) => { const b = e.target.closest('[data-k],[data-more]'); if (!b && e.target !== el) return; el.remove(); if (b && b.dataset.more) more.go(); else if (b) pick(b.dataset.k); };   // tap outside the list to close
  document.body.appendChild(el);
  return el;
}
function ctlOverlay(box, o) {
  const row = document.createElement('div'); row.className = 'cpov'; row.innerHTML = ctlPillsHtml(o); box.appendChild(row);
  for (const t of ['pointerdown', 'pointerup', 'touchstart', 'mousedown', 'wheel']) row.addEventListener(t, (e) => e.stopPropagation());   // a tap on a pill must not pan or draw on the chart
  ctlPillsWire(row, o);
}
function ctlPillsWire(root, o) {
  const sym = root.querySelector('[data-cp="sym"]'), tfb = root.querySelector('[data-cp="tf"]');
  if (tfb) tfb.onclick = () => ctlSheet(o.tfs.map((t) => [t, t.toUpperCase(), t === o.tf()]), o.pickTf);
  if (sym) sym.onclick = async () => {
    try { ctlSheet(await o.symbols(), o.pickSym, o.more, 'No favourites to show here. Star a symbol in the Cockpit to add it.'); }
    catch (e) { ctlSheet([], () => {}, o.more, e.message); }
  };
}

// the live symbol page's controls. Favourites are the ones starred in the Cockpit, limited to the symbols this page can show.
let liveDock = null, liveSetTf = null;
const liveDockDraw = () => { if (liveDock) liveDock(); };
async function liveSymRows() {
  const sq = (t) => String(t).replace(/[\s()]/g, '').toLowerCase();
  let favs = [], env = 'demo'; try { favs = JSON.parse(localStorage.getItem('bj_stn_fav') || '[]'); env = localStorage.getItem('bj_stn_env') === 'live' ? 'live' : 'demo'; } catch { /* blocked */ }
  if (!favs.length) return [];
  const [mine, all] = await Promise.all([api('/api/station/arsenal?env=' + env), api('/api/symbols')]);
  return favs.map((id) => mine.symbols.find((x) => x.id === id)).filter(Boolean)
    .map((f) => all.symbols.find((x) => sq(x.name) === sq(f.name))).filter(Boolean).map((x) => [x.id, x.name, x.id === current]);
}
function livePickSym(id) { if (String(id) === String(current)) return; const keep = tf; openSymbol(id); tf = keep; }
function liveDockBuild(box, v) {
  liveDock = fsDockBuild(box, {
    name: () => v.short, tf: () => tf, tfs: ['m5', 'h1', 'h4'],
    pickTf: (t) => { if (liveSetTf) liveSetTf(t); },
    symbols: liveSymRows,
    pickSym: livePickSym,
    quote: () => Trade.quote(),
    trade: (side) => { if (Trade.sct().on) return Trade.quick(side); Trade.arm(side); const el = document.getElementById('trBar'); if (el) el.scrollIntoView({ block: 'nearest' }); },
    sct: () => Trade.sct(),
  });
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('resize', fsRedraw);
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && fsId) fsExit(); });
  if (tg && tg.onEvent) tg.onEvent('viewportChanged', fsRedraw);
}
function bindZoom(cv) {                                   // once per canvas element: wheel, drag to pan, pinch, double tap to reset
  if (cv._zoomBound) return; cv._zoomBound = true; bindFull(cv); cv.style.touchAction = 'none'; cv.style.cursor = 'grab'; cv.addEventListener('contextmenu', e => e.preventDefault());     // holding the chart starts a price alert / position box / draw, not a phone menu
  const geo = () => cv._geom || { plotW: cv.clientWidth, step: 6 };
  const frac = x => Math.max(0, Math.min(1, x / Math.max(1, geo().plotW)));
  const pts = new Map(); let lastX = 0, lastY = 0, pinch = 0, acc = 0, lastTap = 0, tapRec = null;
  const candleAt = (e) => { const g0 = cv._geom, r = cv.getBoundingClientRect(); if (!g0 || !g0.cs || !g0.cs.length) return null;
    const x = e.clientX - r.left - cv.clientLeft, y = e.clientY - r.top - cv.clientTop;
    const i = Math.round((x - g0.step / 2) / g0.step); if (i < 0 || i >= g0.cs.length || x > g0.plotW) return null; return { t: g0.cs[i][0], y }; };
  const showXh = (v) => { const c = cv._ctx; cv._xh = v; if (c) chart(cv, c.s, c.tf, c.name); };
  cv.addEventListener('wheel', e => { e.preventDefault(); const r = cv.getBoundingClientRect(); zoomBy(cv, e.deltaY > 0 ? 1.15 : 1 / 1.15, frac(e.clientX - r.left)); }, { passive: false });
  cv.addEventListener('touchstart', e => { if (e.touches.length === 1 && (Trade.near(cv, e.touches[0]) || Pos.near(cv, e.touches[0]) || PA.near(cv, e.touches[0]) || Snipe.near(cv, e.touches[0]))) e.preventDefault(); }, { passive: false });   // finger on a handle: do not scroll the page
  cv.addEventListener('pointerdown', e => {
    const grabbed = Trade.down(cv, e) || Pos.down(cv, e) || PA.down(cv, e) || Snipe.down(cv, e);                                                          // grabbed a position box handle or a price alert tag
    if (grabbed) { try { cv.setPointerCapture(e.pointerId); } catch { /* ignore */ } return; }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); try { cv.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    tapRec = pts.size === 1 ? { x: e.clientX, y: e.clientY, t: Date.now(), pid: e.pointerId } : null;
    lastX = e.clientX; lastY = e.clientY; acc = 0; if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
    const now = Date.now(); if (pts.size === 1 && now - lastTap < 300) zoomReset(cv); if (pts.size === 1) lastTap = now;
  });
  cv.addEventListener('pointermove', e => {
    if (Trade.move(cv, e) || Pos.move(cv, e) || PA.move(cv, e) || Snipe.move(cv, e)) return; if (e.pointerType === 'mouse' && !e.buttons) { if (!Trade.hover(cv, e)) Pos.hover(cv, e); if (!cv._xhPinned) { const h = candleAt(e); if (h && (!cv._xh || cv._xh.t !== h.t || Math.abs((cv._xh.y || 0) - h.y) > 1)) showXh(h); } }
    if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {                                   // pinch: fingers apart = zoom in
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y), r = cv.getBoundingClientRect();
      if (pinch > 0 && d > 0) zoomBy(cv, pinch / d, frac((a.x + b.x) / 2 - r.left)); pinch = d; return;
    }
    // vertical (price) pan works in full screen only
    const dy = e.clientY - lastY; lastY = e.clientY;        // drag down = the chart follows your finger down (look at higher prices); the price window moves with it
    if (dy && cv._ppx && cv._ctx && cv.parentElement.classList.contains('on')) { const tfk = cv._ctx.tf; cv._panY = cv._panY || {}; cv._panY[tfk] = (cv._panY[tfk] || 0) + dy * cv._ppx; chart(cv, cv._ctx.s, tfk, cv._ctx.name); }
    acc += lastX - e.clientX; lastX = e.clientX;            // drag right = look at older candles
    const stepPx = geo().step || 6, whole = Math.trunc(-acc / stepPx);
    if (whole) { acc += whole * stepPx; panBy(cv, whole); }
  });
  const up = e => {
    Trade.up(cv, e); Pos.up(cv, e); PA.up(cv, e); Snipe.up(cv, e); pts.delete(e.pointerId); pinch = 0; acc = 0;
    if (e.type === 'pointerup' && tapRec && tapRec.pid === e.pointerId && Date.now() - tapRec.t < 350 && Math.hypot(e.clientX - tapRec.x, e.clientY - tapRec.y) < 6) {   // a tap (not a pan, not a hold): pin / move / hide the crosshair
      const h = candleAt(e), same = cv._xhPinned && cv._xh && h && cv._xh.t === h.t;
      if (!h || same) { cv._xhPinned = false; showXh(null); } else { cv._xhPinned = true; showXh(h); }
    }
    tapRec = null;
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up); cv.addEventListener('pointerleave', e => { up(e); if (e.pointerType === 'mouse' && !cv._xhPinned && cv._xh) showXh(null); });
}
const fsHeight = box => {
  const c = getComputedStyle(box), d = box.querySelector('.fsdock'), dock = d ? d.offsetHeight : 0;   // the full screen button sits top right, in the pills' row, so the dock never moves it
  return Math.max(200, box.clientHeight - parseFloat(c.paddingTop) - parseFloat(c.paddingBottom) - dock);
};
// The chart on screen: the live symbol chart, or the Cockpit chart. The on-chart tools (Pos, PA, Snipe) find their canvas through this.
const chartCv = () => document.getElementById('chart') || document.getElementById('stChart');
function chart(cv, s, tf, name) {
  if (cv.id === 'stChart' || cv.id === 'chart') bindZoom(cv);
  const box = cv.parentElement, full = !!(box && box.classList && box.classList.contains('on'));
  cv.style.touchAction = full ? 'none' : 'pan-y';                                   // full screen: the chart owns every touch. Otherwise an up / down swipe scrolls the page; sideways drags and pinch still go to the chart
  const W = cv.clientWidth, wide = W >= 600;                                        // desktop: bigger text and a taller chart
  const dpr = Math.max(window.devicePixelRatio || 1, 2), Hh = full ? fsHeight(box) : wide ? 440 : 340;   // always draw at 2x or more, so a normal desktop screen is as sharp as a phone
  const FS = wide ? 13 : 11, MONO = '"JetBrains Mono", ui-monospace, monospace';
  cv.style.height = Hh + 'px'; cv.width = W * dpr; cv.height = Hh * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, W, Hh);   // no background fill: the chart is see-through like the radar scope, the dark plate behind it (CSS) shows
  const all = s.candles[tf] || []; if (!all.length) return;
  cv._ctx = { s, tf, name }; bindZoom(cv);
  const zm = zoomOf(tf); zoomSet(tf, all.length, zm.n, zm.off);                 // clamp to what exists
  const cs = all.slice(Math.max(0, all.length - zm.n - zm.off), all.length - zm.off);
  const main = cv.id === 'chart', ovl = main || cv.id === 'stChart', ivl = { m5: 300, h1: 3600, h4: 14400 }[tf] || (cs.length > 1 ? cs[1][0] - cs[0][0] : 3600);   // main = the live symbol chart (not a training drill)
  let lo = Math.min(...cs.map(c => c[3])), hi = Math.max(...cs.map(c => c[2]));
  const shown = SMC_ONLY ? [] : (s.overlays || []).filter(SHOW[tf] || (() => true));
  const span = hi - lo || 1, ov = shown.filter(o => o.type === 'box' ? (o.hi >= lo - span * .3 && o.lo <= hi + span * .3)
    : (o.tf === tf && o.y >= lo - span * .3 && o.y <= hi + span * .3));
  ov.forEach(o => { lo = Math.min(lo, o.lo ?? o.y); hi = Math.max(hi, o.hi ?? o.y); });
  if (ovl) { const pe = Pos.extent(cs[0][0] - ivl, cs[cs.length - 1][0] + ivl * 4); if (pe) { lo = Math.min(lo, pe[0]); hi = Math.max(hi, pe[1]); } const te = ovl ? Trade.extent() : null; if (te) { lo = Math.min(lo, te[0]); hi = Math.max(hi, te[1]); } }
  const pad = (hi - lo) * .06; lo -= pad; hi += pad;
  { const off = (cv._panY || {})[tf] || 0; lo += off; hi += off; }              // dragged up / down: the price window moves by this much (double tap resets)
  if (ovl && cv._freeze) { lo = cv._freeze.lo; hi = cv._freeze.hi; }          // a position handle is being dragged: keep the price scale still
  if (cv._extent) { const ex = cv._extent(); if (ex) { lo = Math.min(lo, ex[0] - (hi - lo) * .04); hi = Math.max(hi, ex[1] + (hi - lo) * .04); } }   // Cockpit: keep the order lines (SL / TP / entry) inside the chart
  if (cv._frz) { lo = cv._frz.lo; hi = cv._frz.hi; }                              // Cockpit: a line is being dragged, keep the price scale still
  const LH = FS + 4, GAP = 1, TH = FS + 7;
  g.font = `${FS}px ${MONO}`;
  const tw = t => Math.ceil(g.measureText(t).width) + 10;
  // Labels: zone labels live in an empty band above the candles; line labels and the live price sit in a gutter on the right.
  const boxes = ov.filter(o => o.type === 'box'), lines = ov.filter(o => o.type !== 'box' && o.type !== 'mark'), marks = ov.filter(o => o.type === 'mark');
  const priceTxt = s.price != null ? Number(s.price).toFixed(s.digits ?? 3) : '';
  // The price box on the right: a slim column with a tick beside each number, in a slightly smaller font, as narrow as the widest one allows. A little space stays between the live candle and the scale for zone names.
  const AF = Math.max(8, FS - 1), dgt = Math.max(0, Math.min(8, s.digits ?? 3));
  g.font = `${AF}px ${MONO}`; const listW = Math.ceil(Math.max(g.measureText(hi.toFixed(dgt)).width, g.measureText(lo.toFixed(dgt)).width, priceTxt ? g.measureText(priceTxt).width : 0)) + 15, axisX = W - listW;
  g.font = `${FS}px ${MONO}`;
  const gutter = Math.min(Math.ceil(W * .4), Math.max(listW + 24, ...lines.map(o => tw(o.label) + listW), ...boxes.map(o => tw(o.label) + 6 + listW)));
  const titleTxt = (name ? name + '  ' : '') + tf.toUpperCase();
  // the symbol / timeframe pills sit on the chart (top left, see ctlOverlay): measure them so the title tag is dropped, the trend badge goes under them and no candle starts beneath them
  const cpEl = cv._cp && box && box.querySelector ? box.querySelector('.cpills') : null;
  let hdr = null;
  // every timeframe shows the H1 trend (internal order flow); H4 is never shown as a bias
  const sm = SMC.trend(tf), tr = sm.tr, showTr = main && sm.state !== 'off';              // the SMC trend (H1), in the spot of the old Black Jeff trend badge
  const trTxt = `${cpEl ? 'H1' : 'H1 TREND'} ${tr === 1 ? '\u25B2 BULL' : tr === -1 ? '\u25BC BEAR' : '\u25CF FLAT'}${sm.state === 'live' ? '' : ' \u2026'}`, trCol = tr === 1 ? TV.upTxt : tr === -1 ? TV.dnTxt : TV.dim;
  g.font = `700 ${FS + 1}px ${MONO}`; const titleW = cpEl ? 0 : Math.ceil(g.measureText(titleTxt).width) + 14, trW = !showTr ? 0 : Math.ceil(g.measureText(trTxt).width) + 14, trRowW = 0;
  // the trend badge shares the pills' row, to their right: leave it room (the symbol pill shortens if it must), then measure where the pills end
  if (cpEl) { cpEl.parentElement.style.right = (showTr ? trW + 54 : 56) + 'px'; const a = cpEl.getBoundingClientRect(), z = cpEl.lastElementChild.getBoundingClientRect(), b = cv.getBoundingClientRect(); hdr = { top: a.top - b.top - cv.clientTop, bot: a.bottom - b.top - cv.clientTop, right: z.right - b.left - cv.clientLeft }; /* canvas coordinates start inside its border */ }
  g.font = `${FS}px ${MONO}`;
  const bandW = Math.max(40, W - 14 - titleW - trRowW), need = boxes.reduce((n, o) => n + tw(o.label) + 3, 0);
  const rows = Math.min(3, Math.max(1, Math.ceil(need / bandW)));
  const TOP = Math.max(8 + TH + (rows > 1 ? (rows - 1) * (LH + GAP) : 0) + 6, hdr ? hdr.bot + 8 : 0);            // empty headroom above the highest candle (below the pills and the trend badge when they are on the chart)
  const Y = v => Hh - 14 - (v - lo) / (hi - lo) * (Hh - 14 - TOP), plotW = W - gutter, step = (plotW - 6) / cs.length;
  const X = t => { const i = cs.findIndex(c => c[0] >= t); return i < 0 ? plotW : i === 0 ? 0 : i * step; };
  // A box starts at the LEFT EDGE of the first candle that formed it (the candle body is drawn 60% of a slot wide, centred).
  const XL = t => { const i = cs.findIndex(c => c[0] >= t); return i < 0 ? plotW : i === 0 && cs[0][0] > t ? 0 : i * step + step * .2; };
  // grid (horizontal at round prices, vertical at round times) and the time axis along the bottom, like TradingView
  const pxPerP = (Hh - 14 - TOP) / (hi - lo), tickP = [], tickT = [];
  { [.12, .31, .5, .69, .88].forEach(f => tickP.push(hi - f * (hi - lo)));                      // the price list: 5 numbers, evenly spaced down the column
    const offS = -new Date(cs[0][0] * 1000).getTimezoneOffset() * 60, need = Math.max(1, Math.ceil(78 / step)) * ivl;
    const iv = [300, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400, 172800, 604800].find(v => v >= need) || 604800;
    cs.forEach((c, i) => { if ((c[0] + offS) % iv === 0) tickT.push({ i, t: c[0] }); });
    g.lineWidth = 1; g.strokeStyle = TV.grid;
    g.beginPath();                                                                  // (no horizontal line at the price numbers: they sit in the price list only)
    tickT.forEach(k => { const x = Math.round(k.i * step + step / 2) + .5; g.moveTo(x, TOP - 6); g.lineTo(x, Hh - 14); }); g.stroke();
    g.fillStyle = TV.text; g.font = `${FS}px ${MONO}`; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    tickT.forEach(k => { const d = new Date(k.t * 1000), mid = d.getHours() === 0 && d.getMinutes() === 0, x = k.i * step + step / 2;
      const txt = mid ? (d.getDate() === 1 ? d.toLocaleDateString([], { month: 'short' }) : String(d.getDate())) : String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      g.font = `${mid ? 700 : 400} ${FS}px ${MONO}`; if (x > 14 && x < plotW - 14) g.fillText(txt, x, Hh - 3); });
    g.textAlign = 'left'; g.font = `${FS}px ${MONO}`; }
  // PRICE BOX: a square-cornered column with a thin teal border and a darker fill. It is painted FIRST, under the zones, lines and labels, so it can never cover them.
  const px0 = axisX, pw = listW - 2, py0 = Math.max(2, TOP - 6), ph = Hh - 14 - py0;
  g.fillStyle = TV.panelBg; g.fillRect(px0, py0, pw, ph);
  g.strokeStyle = TV.panel; g.lineWidth = 1; g.strokeRect(px0 + .5, py0 + .5, pw - 1, ph - 1);
  const labels = [];
  ov.forEach(o => {
    const col = TONE[o.tone] || '#888';
    if (o.type === 'mark') return;                                                // HH / HL / LL / LH tags are drawn on top of the candles below
    if (o.type === 'box') {
      const x = XL(o.t0), x1 = W;
      if (o.tone === 'adv') { g.strokeStyle = col; g.lineWidth = 1.5; g.setLineDash([6, 4]); g.strokeRect(x, Y(o.hi), x1 - x, Y(o.lo) - Y(o.hi)); g.setLineDash([]); g.lineWidth = 1; }   // 50% POI: dashed
      else { g.fillStyle = col + '40'; g.fillRect(x, Y(o.hi), x1 - x, Y(o.lo) - Y(o.hi)); g.strokeStyle = col; g.strokeRect(x, Y(o.hi), x1 - x, Y(o.lo) - Y(o.hi)); }
      labels.push({ text: o.label, col, kind: 'box', x: Math.max(2, x + 2), bx: x, top: Y(o.hi), bot: Y(o.lo) });
    } else {
      const x = X(o.t0); g.strokeStyle = col; g.setLineDash(o.dotted ? [1.5, 4] : [4, 3]); g.beginPath(); g.moveTo(x, Y(o.y)); g.lineTo(W, Y(o.y)); g.stroke(); g.setLineDash([]);
      labels.push({ text: o.label, col, kind: 'line', y: Y(o.y) - LH / 2 });
    }
  });
  if (s.price != null && s.price >= lo && s.price <= hi) {                         // live price line
    const y = Y(s.price), col = '#FFFFFF'; g.strokeStyle = col; g.lineWidth = 1; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.setLineDash([]);
    labels.unshift({ text: priceTxt, col, kind: 'line', y: y - LH / 2, live: true });
  }
  // candles, and a list of the space they occupy (labels must stay off it)
  const solid = [];
  cs.forEach((c, i) => {
    const x = i * step + step / 2, up = c[4] >= c[1], col = up ? TV.up : TV.dn;
    g.strokeStyle = col; g.fillStyle = col; g.beginPath(); g.moveTo(x, Y(c[2])); g.lineTo(x, Y(c[3])); g.stroke();
    const y1 = Y(Math.max(c[1], c[4])), y2 = Y(Math.min(c[1], c[4])); g.fillRect(x - step * .3, y1, step * .6, Math.max(1, y2 - y1));
    solid.push({ x: x - step * .3 - 1, w: step * .6 + 2, y: Y(c[2]) - 1, h: Y(c[3]) - Y(c[2]) + 2 });
  });
  // swing tags: HH / LH sit above their candle, HL / LL below it
  g.font = `700 ${FS}px ${MONO}`; g.textAlign = 'center';
  // (swing labels removed from the chart on purpose: the `marks` are no longer drawn)
  if (false) marks.forEach(o => {
    const i = cs.findIndex(c => c[0] === o.t); if (i < 0) return;
    const above = o.label === 'HH' || o.label === 'LH', x = i * step + step / 2, y = above ? Y(o.y) - 4 : Y(o.y) + FS + 3;
    g.fillStyle = '#0B0F14'; g.fillRect(x - tw(o.label) / 2 + 1, y - FS, tw(o.label) - 2, FS + 3); g.fillStyle = '#FFFFFF'; g.fillText(o.label, x, y);
  });
  g.textAlign = 'left'; g.font = `${FS}px ${MONO}`;
  const hit = (a, r) => a.x < r.x + r.w && a.x + a.w > r.x && a.y < r.y + r.h && a.y + a.h > r.y;
  const taken = [];
  // title tag: symbol name and timeframe, top left
  if (hdr) taken.push({ x: 0, y: 0, w: hdr.right + 8 + (showTr ? trW + 6 : 0), h: hdr.bot + 2 });
  { const r = { x: 4, y: 4, w: titleW, h: TH }; if (!hdr) taken.push(r);
    if (!hdr) { g.fillStyle = 'rgba(0,0,0,.92)'; g.strokeStyle = TV.grid; g.beginPath(); g.roundRect ? g.roundRect(r.x, r.y, r.w, r.h, 3) : g.rect(r.x, r.y, r.w, r.h); g.fill(); g.stroke();
    g.fillStyle = '#D1D4DC'; g.font = `700 ${FS + 1}px ${MONO}`; g.textBaseline = 'middle'; g.fillText(titleTxt, r.x + 7, r.y + r.h / 2 + .5); }
    g.font = `700 ${FS + 1}px ${MONO}`; g.textBaseline = 'middle';
    // H1 trend badge (SMC), right after the title tag: green = uptrend, red = downtrend, grey = no valid trend yet
    if (showTr) { const t = hdr ? { x: hdr.right + 6, y: hdr.top + (hdr.bot - hdr.top - TH) / 2, w: trW, h: TH } : { x: r.x + r.w + 6, y: 4, w: trW, h: TH }; taken.push(t);
    g.fillStyle = 'rgba(0,0,0,.92)'; g.strokeStyle = trCol; g.lineWidth = 1.5; g.beginPath(); g.roundRect ? g.roundRect(t.x, t.y, t.w, t.h, 3) : g.rect(t.x, t.y, t.w, t.h); g.fill(); g.stroke(); g.lineWidth = 1;
    g.fillStyle = trCol; g.fillText(trTxt, t.x + 7, t.y + t.h / 2 + .5); }
    g.textBaseline = 'alphabetic'; g.font = `${FS}px ${MONO}`; }
  if (ovl) { const E = { marks: new Set(marks.map(o => o.t + '|' + o.label)), W, Hh, FS, LH, TH, MONO, plotW, axisX, step, ivl, cs0: cs[0][0], lo, hi, TOP, tf, taken, tw, Y, digits: s.digits ?? 3, price: s.price, last: cs[cs.length - 1][4], atr: s.atr,
    rrPlan: s.k && s.k.active && s.k.active.plan && s.k.active.plan.rr, toPrice: y => lo + (Hh - 14 - y) / (Hh - 14 - TOP) * (hi - lo), toTime: x => Math.round(cs[0][0] + (x - step / 2) / step * ivl) }; if (main) SMC.draw(g, cv, E); Pos.draw(g, cv, E); Trade.draw(g, cv, E); Snipe.draw(g, cv, E); PA.draw(g, cv, E); }   // the Cockpit chart gets the position box, price alert and drawing tools (its own order lines are drawn by station.js)
  const free = r => !taken.some(t => hit(r, t)) && !solid.some(t => hit(r, t));
  const place = (l, w) => {
    const bandTop = 4, ys = [];
    for (let y = bandTop; y + LH <= Hh - 2; y += LH + GAP) ys.push(y);
    if (l.kind === 'line') {                                                      // gutter first (nearest free slot to its price), then the top band
      const x = axisX - w - 2, base = Math.max(1, Math.min(l.y, Hh - LH - 1));
      for (let d = 0; d < Hh; d += LH + GAP) for (const y of [base + d, base - d]) { const r = { x, y, w, h: LH }; if (y >= 1 && y + LH <= Hh - 1 && free(r)) return r; }
    }
    if (l.kind === 'box') {                                                       // zone label: INSIDE its own box, in the space after the live candle
      const rx = plotW + 8, xs = [];                                              // (the box runs on to the right edge, past the live candle)
      if (rx + w <= axisX - 2) xs.push(rx);
      for (let x = l.x; x + w <= axisX - 2; x += 6) xs.push(x);                       // fallback: wherever the candles leave room
      for (const x of xs) for (let y = l.top + 1; y + LH <= l.bot - 1; y += 3) { const r = { x, y, w, h: LH, inside: true }; if (y >= 1 && y + LH <= Hh - 1 && free(r)) return r; }
      const ysB = []; for (let k = 0; k < 4; k++) ysB.push(l.bot + 1 + k * (LH + 1), l.top - LH - 1 - k * (LH + 1));   // box too thin: just below or above it, nearest first (a leader line points back to the box)
      for (const x of xs) for (const y of ysB) { const r = { x, y, w, h: LH }; if (y >= 1 && y + LH <= Hh - 1 && free(r)) return r; }
    }
    const want = l.x ?? W, order = []; for (let x = 2; x + w <= W - 2; x += 6) order.push(x); order.sort((a, b) => Math.abs(a - want) - Math.abs(b - want));
    for (const y of ys) for (const x of order) { const r = { x, y, w, h: LH }; if (free(r)) return r; }      // empty space, top rows first
    const x = l.kind === 'line' ? W - w - 2 : Math.min(l.x ?? 2, W - w - 2); let y = l.kind === 'line' ? l.y : ys[0];      // no empty space left: overlap as little as possible
    for (let n = 0; n < 30 && taken.some(t => hit({ x, y, w, h: LH }, t)); n++) y += LH + GAP;
    return { x, y: Math.max(1, Math.min(y, Hh - LH - 1)), w, h: LH };
  };
  // The live price is a mint arrow tag whose tip sticks out of the box's left edge, on the dotted price line.
  labels.sort((a, b) => (b.live ? 1 : 0) - (a.live ? 1 : 0));
  labels.forEach(l => {
    const w = tw(l.text), r = l.live ? { x: axisX - 5, y: l.y, w: listW + 5, h: LH } : place(l, w); taken.push(r);     // the live price tag always sits ON its dotted line
    if (l.kind === 'box' && !r.inside) {                                           // leader line: label -> its box
      const cx = r.x + r.w / 2, ax = Math.min(Math.max(cx, l.bx + 2), W - 2);
      const above = r.y + LH <= l.top, below = r.y >= l.bot;
      const sy = above ? r.y + LH : below ? r.y : r.y + LH / 2, ay = above ? l.top : below ? l.bot : Math.min(Math.max(r.y + LH / 2, l.top), l.bot);
      g.strokeStyle = l.col; g.lineWidth = 1.5; g.beginPath(); g.moveTo(cx, sy); g.lineTo(ax, ay); g.stroke(); g.lineWidth = 1;
      g.fillStyle = l.col; g.beginPath(); g.arc(ax, ay, 2.5, 0, Math.PI * 2); g.fill();
    }
    if (r.inside) {                                                               // a label inside its own box: no background, just text in the zone colour
      g.fillStyle = l.col; g.font = `600 ${FS}px ${MONO}`; g.textBaseline = 'middle'; g.fillText(l.text, r.x + 5, r.y + r.h / 2 + .5); g.textBaseline = 'alphabetic'; g.font = `${FS}px ${MONO}`;
      return;
    }
    if (l.live) {                                                                // last price: mint arrow tag, tip out of the column, body to its right border
      const mint = true, ar = 5, cyy = r.y + r.h / 2;                           // always the same tag: white, dark text (it no longer follows the candle colour)
      g.fillStyle = '#FFFFFF'; g.beginPath(); g.moveTo(r.x, cyy); g.lineTo(r.x + ar, r.y); g.lineTo(W, r.y); g.lineTo(W, r.y + r.h); g.lineTo(r.x + ar, r.y + r.h); g.closePath(); g.fill();
      g.fillStyle = TV.tagTxt; g.font = `600 ${AF}px ${MONO}`; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText(l.text, W - 3, cyy + .5); g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.font = `${FS}px ${MONO}`; return; }
    // labels have no background: just text in the colour of what they name
    g.fillStyle = l.col; g.font = `600 ${FS}px ${MONO}`; g.textBaseline = 'middle'; g.fillText(l.text, r.x + 5, r.y + r.h / 2 + .5); g.textBaseline = 'alphabetic'; g.font = `${FS}px ${MONO}`;
  });
  // price box numbers, only where nothing else sits (the labels and tags win): a short tick on the box's left, the number on its right
  g.font = `${AF}px ${MONO}`; g.textAlign = 'right'; g.textBaseline = 'middle';
  tickP.forEach(v => { const y = Y(v), txt = v.toFixed(dgt), r = { x: px0, y: y - LH / 2, w: pw, h: LH };
    if (y > py0 + 6 && y < py0 + ph - 6 && !taken.some(t => hit(r, t))) {
      const ty = Math.round(y) + .5; g.strokeStyle = TV.tick; g.lineWidth = 1; g.beginPath(); g.moveTo(px0 + 1, ty); g.lineTo(px0 + 6, ty); g.stroke();
      g.fillStyle = TV.scale; g.fillText(txt, W - 5, y + .5); } });
  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  // MT5-style crosshair: tap a candle (or hover with a mouse) for its time on the time axis, its prices on the right edge and an O H L C line
  const xh = cv._xh;
  if (xh) { const i = cs.findIndex(c => c[0] === xh.t);
    if (i >= 0) {
      const c = cs[i], x = i * step + step / 2, y = xh.y, f2 = v => Number(v).toFixed(s.digits ?? 3), d = new Date(c[0] * 1000), p2 = n => String(n).padStart(2, '0');
      const full = `${d.getFullYear()}.${p2(d.getMonth() + 1)}.${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
      g.save(); g.lineWidth = 1; g.strokeStyle = '#9598A1'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(Math.round(x) + .5, TOP - 6); g.lineTo(Math.round(x) + .5, Hh - 14);
      const hy = y != null && y >= TOP - 6 && y <= Hh - 14; if (hy) { g.moveTo(0, Math.round(y) + .5); g.lineTo(W, Math.round(y) + .5); } g.stroke(); g.restore();
      g.font = `700 ${FS}px ${MONO}`; g.textBaseline = 'middle'; g.textAlign = 'left';
      const tag = (txt, tx, ty, bg, fg) => { const w = g.measureText(txt).width + 10; g.fillStyle = bg; g.fillRect(tx, ty, w, FS + 6); g.fillStyle = fg; g.fillText(txt, tx + 5, ty + (FS + 6) / 2 + .5); return w; };
      const tw0 = g.measureText(full).width + 10; tag(full, Math.max(1, Math.min(W - tw0 - 1, x - tw0 / 2)), Hh - FS - 8, '#363A45', '#FFFFFF');     // time of the candle (its open time), on the time axis
      if (hy) { const ptxt = f2(lo + (Hh - 14 - y) / (Hh - 14 - TOP) * (hi - lo)), w = g.measureText(ptxt).width + 10; tag(ptxt, W - w - 1, y - (FS + 6) / 2, '#363A45', '#FFFFFF'); }
      const up = c[4] >= c[1], txt = `O ${f2(c[1])}  H ${f2(c[2])}  L ${f2(c[3])}  C ${f2(c[4])}`; g.font = `${FS}px ${MONO}`;
      const ow = g.measureText(txt).width + 10; g.fillStyle = 'rgba(0,0,0,.85)'; g.fillRect(2, Hh - 14 - FS - 9, ow, FS + 6); g.fillStyle = up ? TV.upTxt : TV.dnTxt; g.fillText(txt, 7, Hh - 14 - FS / 2 - 6 + .5);
      g.textBaseline = 'alphabetic';
    } }
  cv._geom = { plotW, step, cs }; cv._ppx = (hi - lo) / Math.max(1, Hh - 14 - TOP);   // price per pixel, for the vertical drag
  cv._map = { lo, hi, top: TOP, bot: Hh - 14, W, Hh, plotW, step, ivl, cs0: cs[0][0] }; if (cv._after) cv._after(g, cv._map);   // Cockpit: price <-> pixel map, and a hook to draw its order lines on top
  return { toPrice: y => lo + (Hh - 14 - y) / (Hh - 14 - TOP) * (hi - lo), xOf: X, step, lo, hi };
}

// ------------------------------------------------------------ alerts
// One compact row per alert: concept badge, short title, symbol and time. Tap a row to read the details.
const dayLabel = ts => { const d = new Date(ts * 1000), n = new Date(), ymd = x => x.toDateString();
  return ymd(d) === ymd(n) ? 'Today' : ymd(d) === ymd(new Date(n - 864e5)) ? 'Yesterday' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
const clock = ts => new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const alertHtml = (a, withOpen, xpb = {}) => `<details class="arow"><summary><span class="bdg">${esc(a.concept || '')}</span><span class="at"><b>${esc(a.title.replace(/^[A-Z]+: /, ''))}</b><span class="m">${esc(a.symbol_name.replace('Volatility ', 'V').replace(' Index', ''))}</span>${xpb[a.oid] || ''}</span><span class="tm">${clock(a.ts)}</span></summary>
  <div class="ab">${esc(a.body)}${withOpen ? `<div><button class="btn" data-open="${esc(a.symbol)}">Open chart</button></div>` : ''}</div></details>`;
// ALERTS menu: General = what the bot posts to the Telegram channel and group, Private = what you switch on for your own private messages from the bot.
let alTab = null;   // null = the Alerts page with its two dog tags; 'general' or 'private' = that page is open
const AL_ICON = {   // General = loudspeaker (broadcast to the channel and group), Private = padlock (sealed dispatch, for you only)
  general: '<path d="M3 10v4h4l7 4V6L7 10z"/><path d="M17 9a4 4 0 010 6M19.5 6.5a8 8 0 010 11"/>',
  private: '<path d="M6 11h12v9H6z"/><path d="M8.5 11V8a3.5 3.5 0 017 0v3"/><path d="M12 15v2"/>',
};
// Alerts opens on two dog tags (General alerts, Private alerts). Each opens its page; Back (on screen or Telegram's) returns to the two tags.
function alBackH() { if (tab !== 'alerts' || !alTab) return; alTab = null; renderAlerts(); }
const alTabs = () => '<div class="row"><button class="back" id="alBack">&#8249; Alerts</button></div>';
const bindAlTabs = () => { const b = document.getElementById('alBack'); if (b) b.onclick = alBackH; };
const alHome = () => {
  const tag = (k, name, sub, col) => `<button type="button" class="cs-tg" style="--c:${col}" data-at="${k}"><i class="cs-tg-hole"></i><span class="cs-tg-in"><span class="cs-tg-ic"><svg class="cs-i" viewBox="0 0 24 24" aria-hidden="true">${AL_ICON[k]}</svg></span><b>${name}</b><small>${sub}</small></span></button>`;
  view.innerHTML = `<h3 class="ctr" style="margin-top:0">Alerts</h3><p class="small">Pick which alerts to open.</p><div class="cs-tgs pa-tgs">${tag('general', 'General alerts', 'Channel and group, same for everyone', '#8FD14F')}${tag('private', 'Private alerts', 'Only to you, you choose', '#E3C16A')}</div>`;
  view.querySelectorAll('[data-at]').forEach(b => b.onclick = () => { alTab = b.dataset.at; renderAlerts(); });
};
const PA_NAME = { S: 'Structure', O: 'Order flow', R1: 'H1 reclamation', R5: 'M5 reclamation', K: 'Key level and QML' };
const PA_SNAV = SNAV.flatMap(x => x[0] === 'R' ? [['R1', 'H1 Reclaim', x[2]], ['R5', 'M5 Reclaim', x[2]]] : [x]);   // Alerts > Private: H1 and M5 reclamation each get their own submenu and switches   // the submenu buttons are one letter; the card below spells it out
let paGroup = '';   // the open submenu under Alerts > Private
async function renderPrivateAlerts(me, types) {
  let symbols = []; try { symbols = (await api('/api/symbols')).symbols; } catch { /* the symbol list is optional: without it the alerts stay on for every symbol */ }
  const on = new Set(me.private_alerts || []), off = new Set(me.private_symbols_off || []), pick = symbols.filter(s => s.available !== false), groups = [...new Set(types.map(t => t.group))];
  if (!groups.includes(paGroup)) paGroup = groups[0];
  const save = async () => { await api('/api/me/settings', { method: 'POST', body: JSON.stringify({ private_alerts: [...on] }) }); };
  const saveSym = async () => { await api('/api/me/settings', { method: 'POST', body: JSON.stringify({ private_symbols_off: [...off] }) }); };
  const inG = g => types.filter(t => t.group === g), nOn = g => inG(g).filter(t => on.has(t.id)).length;
  const count = () => {
    const n = document.getElementById('paN'); if (n) n.textContent = on.size ? ` \u00B7 ${on.size} on` : ' \u00B7 all off';
    view.querySelectorAll('#paNav button').forEach(b => { const g = b.dataset.pg, c = nOn(g); b.querySelector('em').textContent = c; b.querySelector('small').textContent = `${c} of ${inG(g).length} on`; b.classList.toggle('has', c > 0); });
  };
  const symCount = () => { const n = document.getElementById('psN'); if (n) n.textContent = `${pick.filter(s => !off.has(s.id)).length} of ${pick.length} on`; };
  const symRows = q => pick.filter(s => symHit(q, s.id, s.short, s.name))
    .map(s => `<label class="prow"><input type="checkbox" class="ps" value="${esc(s.id)}" ${off.has(s.id) ? '' : 'checked'}><span>${esc(s.short)}</span></label>`).join('') || '<p class="mut small">No symbol found.</p>';
  const body = () => `<div class="cs-dt pa-dt"><i class="cs-dt-hole"></i><div class="cs-dt-in"><span class="cs-dt-rb tr">${esc(PA_NAME[paGroup] || paGroup)}</span><div class="row"><button class="chip" data-g="${esc(paGroup)}" data-v="1">All on</button><button class="chip" data-g="${esc(paGroup)}" data-v="0">All off</button></div>` +
    `<div class="lockgrid">${inG(paGroup).map(t => `<label class="tbox"><span class="lbl">${esc(t.label)}</span><input type="checkbox" class="pa" value="${esc(t.id)}" ${on.has(t.id) ? 'checked' : ''}><span class="lsw" aria-hidden="true"><i></i></span></label>`).join('')}</div></div></div>`;   // same switch boxes as ALERTS > General, but these can be turned on and off
  view.innerHTML = alTabs() + `<h3 style="margin-top:0">Private alerts<span id="paN"></span></h3>` +
    `<p class="small">Switch on the alerts you want as private messages from the bot. They are all off until you turn them on. General alerts (channel and group) are not affected.</p>` +
    `<div class="row"><button class="btn" id="paOff">Turn all off</button></div>` +
    `<div class="cs-tgs pa-tgs" id="paNav">${PA_SNAV.filter(x => groups.includes(x[0])).map(([c, name, ic], i) => alTag('data-pg', c, c === paGroup, ic, name, nOn(c), `${nOn(c)} of ${inG(c).length} on`, i)).join('')}</div>` +
    `<div id="paBody">${body()}</div>` +
    (pick.length ? `<div class="cs-dt pa-dt"><i class="cs-dt-hole"></i><div class="cs-dt-in"><span class="cs-dt-rb ro">Symbols &middot; <span id="psN"></span></span><p class="small">All symbols are on by default. Switch off the symbols you do not want private alerts for. Your switched-on alerts above apply to the symbols that stay on.</p>` +
      `<div class="row"><button class="chip" id="psOn">All on</button><button class="chip" id="psOff">All off</button></div>${searchBox('psSearch', '', 'Search symbols (e.g. V75, 100 1s)')}<div class="plist" id="psList">${symRows('')}</div></div></div>` : '') +
    (me.muted.length ? `<p class="small">Muted symbols: ${me.muted.map(esc).join(', ')} <button class="chip" id="unmute">Unmute all</button></p>` : '');
  const bindBody = () => {
    view.querySelectorAll('.pa').forEach(cb => cb.onchange = async () => { cb.checked ? on.add(cb.value) : on.delete(cb.value); count(); await save(); });
    view.querySelectorAll('[data-g]').forEach(b => b.onclick = async () => {
      inG(b.dataset.g).forEach(t => b.dataset.v === '1' ? on.add(t.id) : on.delete(t.id));
      view.querySelectorAll('.pa').forEach(cb => { cb.checked = on.has(cb.value); }); count(); await save();
    });
  };
  const bindSym = () => view.querySelectorAll('.ps').forEach(cb => cb.onchange = async () => { cb.checked ? off.delete(cb.value) : off.add(cb.value); symCount(); await saveSym(); });
  symCount(); bindSym();
  const ps = document.getElementById('psSearch'); if (ps) ps.oninput = () => { document.getElementById('psList').innerHTML = symRows(ps.value); bindSym(); };   // only the list is redrawn, so the keyboard stays open
  const allSym = v => async () => { off.clear(); if (!v) pick.forEach(s => off.add(s.id)); document.getElementById('psList').innerHTML = symRows(ps.value); bindSym(); symCount(); await saveSym(); };
  const pOn = document.getElementById('psOn'); if (pOn) { pOn.onclick = allSym(true); document.getElementById('psOff').onclick = allSym(false); }
  count(); bindAlTabs(); bindBody();
  view.querySelectorAll('#paNav button').forEach(b => b.onclick = () => {   // switching submenu only redraws the list below it
    paGroup = b.dataset.pg; document.getElementById('paBody').innerHTML = body(); bindBody();
    view.querySelectorAll('#paNav button').forEach(x => x.classList.toggle('on', x === b));
  });
  document.getElementById('paOff').onclick = async () => { on.clear(); view.querySelectorAll('.pa').forEach(cb => { cb.checked = false; }); count(); await save(); };
  const um = document.getElementById('unmute'); if (um) um.onclick = async () => { await api('/api/me/settings', { method: 'POST', body: JSON.stringify({ muted: [] }) }); renderAlerts(); };
}
// General alerts: the fixed list as switches that are always ON and cannot be changed (nothing to tap), at the bottom of the page.
const generalTypesHtml = types => types.length ? `<div class="cs-dt pa-dt"><i class="cs-dt-hole"></i><div class="cs-dt-in"><span class="cs-dt-rb tr">Sent to channel and group</span><p class="small">These always go out and cannot be switched off.</p><div class="lockgrid">${types.map(t => `<div class="lockbox" role="switch" aria-checked="true" aria-disabled="true" title="Always on"><span class="lbl">${esc(t.label)}</span><span class="lsw" aria-hidden="true"><i></i></span></div>`).join('')}</div></div></div>` : '';
async function renderAlerts() {
  const SHOWN = 40;
  if (tg) { tg.BackButton.offClick(alBackH); tg.BackButton.offClick(symBack); tg.BackButton.offClick(wlBackH); if (alTab) { tg.BackButton.onClick(alBackH); tg.BackButton.show(); } else tg.BackButton.hide(); }
  if (!alTab) return alHome();
  view.innerHTML = '<p class="mut">Loading...</p>';
  try {
    const [{ alerts }, { me, private_types, general_types }] = await Promise.all([api('/api/alerts?limit=100'), api('/api/me')]);
    if (alTab === 'private') return renderPrivateAlerts(me, private_types);
    // the list is built from the symbol search box (alQuery) and the open concept menu; searching looks through the latest 100 alerts
    const build = async () => {
      const a2 = alerts.filter(a => (!concept || inView(a, concept)) && symHit(alQuery, a.symbol, a.symbol_name)).slice(0, SHOWN);
      const xp = await alertBadges(a2);   // opened / XP earned / XP to claim, shown on each alert row
      let html = '', day = '';
      a2.forEach(a => { const d = dayLabel(a.ts); if (d !== day) { day = d; html += `<div class="grp">${d}</div>`; } html += alertHtml(a, true, xp); });
      return { n: a2.length, html: a2.length ? `<div class="alist dtl">${html}</div>` : `<p class="mut">${alQuery.trim() ? `No alerts for "${esc(alQuery.trim())}"${concept ? ' in this menu' : ''}.` : 'No alerts yet. They appear when a SORK concept becomes valid.'}</p>` };
    };
    const first = await build();
    const last = alerts[0], lastHtml = last ? `<div class="latest"><span>LATEST</span><span style="flex:1">${esc(last.title)}</span><span class="mut">${T(last.ts)}</span></div>` : '';
    view.innerHTML = `${alTabs()}<h3 style="margin-top:0">General alerts<span id="alN">${first.n ? ` &middot; ${first.n}` : ''}</span></h3><p class="small">These are the public alerts the bot posts to the Telegram channel and group, the same for everyone there. For alerts sent only to you, open Private alerts.</p>${lastHtml}${searchBox('alSearch', alQuery, 'Search alerts by symbol (e.g. V75, 100 1s)')}${snavHtml(alerts, concept, true)}` +
      `<div id="alList">${first.html}</div>` + generalTypesHtml(general_types || []);   // the fixed General list sits at the bottom of the page
    view.querySelectorAll('.snav button, .pa-tgs button[data-sc]').forEach(b => b.onclick = () => { concept = concept === b.dataset.sc ? '' : b.dataset.sc; renderAlerts(); });
    view.querySelectorAll('.ksub button').forEach(b => b.onclick = () => { kSub = b.dataset.ks; renderAlerts(); });   // tap the active menu again to see every alert
    view.querySelectorAll('[data-open]').forEach(b => b.onclick = () => openSymbol(b.dataset.open));
    let alT; document.getElementById('alSearch').oninput = e => {   // only the alert list is redrawn, so the keyboard stays open
      alQuery = e.target.value; clearTimeout(alT);
      alT = setTimeout(async () => {
        const r = await build(), l = document.getElementById('alList'); if (!l) return;
        l.innerHTML = r.html; document.getElementById('alN').textContent = r.n ? ' \u00B7 ' + r.n : '';
        l.querySelectorAll('[data-open]').forEach(b => b.onclick = () => openSymbol(b.dataset.open));
      }, 120);
    };
    bindAlTabs();
  } catch (e) { view.innerHTML = `<p class="down">${esc(e.message)}</p>`; }
}

// ------------------------------------------------------------ barracks: links to the Telegram channel and group
// Command Post = the channel (broadcasts), Mess Hall = the group (where the troops talk). Links come from BARRACKS_CHANNEL_URL / BARRACKS_GROUP_URL.
const BARRACKS_ICON = {
  channel: '<path d="M12 21V9M8 21h8M12 9l-3 12M12 9l3 12"/><circle cx="12" cy="6.5" r="1.8"/><path d="M7.6 4.2a6 6 0 000 4.6M16.4 4.2a6 6 0 010 4.6M4.9 2.4a9.5 9.5 0 000 8.2M19.1 2.4a9.5 9.5 0 010 8.2"/>',
  group: '<path d="M5 11a4 4 0 018 0v1H5zM4 12h10M9 7V5.5"/><path d="M13.5 18v-1a3.2 3.2 0 013.2-3.2h.6A3.2 3.2 0 0120.5 17v1"/><path d="M15.3 10.5a2.2 2.2 0 014.4 0v.8h-4.4z"/><path d="M3 19.5h8"/>',
};
const BAR_TAB_ICON = {   // Posts = field radio mast (orders broadcast from command), Copy = sergeant stripes (follow the ranks)
  posts: '<path d="M12 11v10M8 21h8"/><circle cx="12" cy="9" r="2"/><path d="M7.5 5.5a6.5 6.5 0 019 0M4.5 2.5a11 11 0 0115 0"/>',
  copy: '<path d="M5 8l7-5 7 5M5 14l7-5 7 5M5 20l7-5 7 5"/>',
};
let bLinks = null;   // the channel / group links (fetched once)
const BAR_GUIDE_ICON = '<path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2zM4 21V5"/>';
// The Terminal tab (web/copy.js and web/station.js) opens on its own page first, then has exactly two sub-menus: Cockpit (your own trades from the bot) and Copy Trading. Going back from either one returns to the Terminal page.
// The sub-menu is only shown on the Copy home (not inside a Copy flow, where the screen has its own back button).
const TERM_SUBS = [
  ['station', 'Cockpit', '<path d="M12 2v5M12 17v5M2 12h5M17 12h5"/><circle cx="12" cy="12" r="3.5"/><path d="M6 6l2 2M18 6l-2 2M6 18l2-2M18 18l-2-2"/>'],
  ['copy', 'Copy trading', '<circle cx="12" cy="12" r="1.6"/><path d="M7.25 3.77A9.5 9.5 0 0116.75 3.77L14 8.54A4 4 0 0010 8.54z"/><path transform="rotate(120 12 12)" d="M7.25 3.77A9.5 9.5 0 0116.75 3.77L14 8.54A4 4 0 0010 8.54z"/><path transform="rotate(240 12 12)" d="M7.25 3.77A9.5 9.5 0 0116.75 3.77L14 8.54A4 4 0 0010 8.54z"/>'],
];
function renderCopyOps() {
  // The Terminal page comes first: two doors, Cockpit and Copy trading. Nothing opens until the person picks one (termSub is null here).
  if (!termSub) {
    CopyTab.unmount(); Station.unmount(); PageNav.clear();
    const door = ([k, name, ic], desc, col) => `<button type="button" class="cs-tg" style="--c:${col}" data-k="${k}"><i class="cs-tg-hole"></i><span class="cs-tg-in"><span class="cs-tg-ic"><svg class="cs-i" viewBox="0 0 24 24" aria-hidden="true">${ic}</svg></span><b>${name}</b><small>${desc}</small></span></button>`;      // one dog tag per menu, the same metal as the Copy Trading tags
    view.innerHTML = `<div class="cs-wrap"><div class="cs"><h2 class="cs-t1">Terminal</h2><p class="cs-t2">Pick your post.</p><div class="cs-tgs">${door(TERM_SUBS[0], 'Your own trades from the bot', '#8FD14F')}${door(TERM_SUBS[1], 'Masters and followers', '#E3C16A')}</div></div></div>`;
    view.querySelectorAll('.cs-tg').forEach(b => b.onclick = () => { termSub = b.dataset.k; renderCopyOps(); });
    termShownAt = Date.now(); if (tg) { tg.BackButton.offClick(termBackH); tg.BackButton.onClick(termBackH); tg.BackButton.show(); }   // Back on the Terminal page returns to the main menu
    return;
  }
  if (tg) tg.BackButton.offClick(termBackH);   // a sub-menu is open: it steers Back itself
  // Copy trading / Cockpit sit on the bottom bar. Inside the station, its own four tabs take over (its first button comes back to the Terminal page).
  subNav(TERM_SUBS, termSub, k => { if (termSub === k) return; termSub = k; CopyTab.unmount(); Station.unmount(); renderCopyOps(); });
  view.innerHTML = '<div id="chost"></div>';
  const host = document.getElementById('chost');
  if (termSub === 'station') Station.mount(host);
  else CopyTab.mount(host, { onExit: () => { termSub = null; renderCopyOps(); } });   // going back from the Copy home returns to the Terminal page
}
// Barracks opens on three dog tags (Command Post and Mess Hall open Telegram, Field Guide is a page here). The Field Guide has an on-screen Back to the tags; the bottom bar keeps the main menu.
async function renderBarracks() {
  view.innerHTML = '<p class="mut">Loading...</p>';
  if (!bLinks) { try { bLinks = (await api('/api/me')).links || {}; } catch { bLinks = {}; } }
  const links = bLinks, ico = (d) => `<svg class="cs-i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const tile = (k, icon, name, desc, col, badge = '') => `<button type="button" class="cs-tg" style="--c:${col}" data-k="${k}"><i class="cs-tg-hole"></i>${badge ? `<em class="cs-tg-bdg" data-bdg="${k}">${badge}</em>` : ''}<span class="cs-tg-in"><span class="cs-tg-ic">${ico(icon)}</span><b>${name}</b><small>${desc}</small></span></button>`;      // one dog tag per door, the same metal as the Terminal and Copy Trading tags
  view.innerHTML = `<div class="cs-wrap"><div class="cs"><h2 class="cs-t1">Barracks</h2><p class="cs-t2">Where to, soldier?</p>
    <div class="cs-tgs">${links.channel ? tile('channel', BARRACKS_ICON.channel, 'Command Post', 'Orders from HQ', '#8FD14F', 'LIVE') : ''}${links.group ? tile('group', BARRACKS_ICON.group, 'Mess Hall', 'Talk with the troops', '#E3C16A') : ''}${tile('guide', BAR_GUIDE_ICON, 'Field Guide', 'Chapters, PDF and exams', '#6FA8DC')}</div></div></div>`;
  view.querySelectorAll('.cs-tg').forEach(b => b.onclick = () => {
    const k = b.dataset.k;
    if (k === 'guide') { setTab('guide'); return; }
    const u = links[k]; tg && tg.openTelegramLink ? tg.openTelegramLink(u) : window.open(u, '_blank');
  });
}
// ------------------------------------------------------------ study guide
function renderGuide() {
  view.innerHTML = `<div class="row"><button class="back" id="barBack">&#8249; Barracks</button></div><div class="row"><button class="btn" id="pdf">Download the PDF</button><button class="btn" id="qz">Proficiency Exam</button></div><div id="gprog" class="gprog"></div><iframe src="/static/guide.html" title="SORK study guide" style="height:calc(100vh - 300px)"></iframe>`;
  document.getElementById('barBack').onclick = () => setTab('barracks');
  document.getElementById('pdf').onclick = () => {
    const u = location.origin + '/static/SORK_Trading_Concept_Study_Guide.pdf';
    tg ? tg.openLink(u) : window.open(u, '_blank');
  };
  document.getElementById('qz').onclick = renderQuizMenu;
  rkGuideBar();
  const fr = view.querySelector('iframe'); fr.addEventListener('load', () => rkGuideHook(fr));
}

// Start link: ?p= / start_param is "<symbol>_<concept>" (page link) or "<symbol>_<concept>_<ts>_<id>_<sig>" (alert button from a
// group or channel); the old forms "?sym=V10" and a bare "V10" still work.
const link = new URLSearchParams(location.search).get('p') || new URLSearchParams(location.search).get('sym') || (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || '';
const [q, lc] = link.split('_');
// A shared master link (?copy=12 or the Telegram start parameter copy_12) opens that master's page in the Copy Ops tab.
const copyLink = new URLSearchParams(location.search).get('copy') || (/^copy_(\d+)$/.exec(link) || [])[1];
if (copyLink && Number.isInteger(Number(copyLink))) { CopyTab.openMaster(Number(copyLink)); termSub = 'copy'; setTab('copy'); }
else if (q) {
  if (lc === 'QML' || lc === 'ADV') { symConcept = 'K'; kSub = lc; } else if (['S', 'O', 'R', 'K'].includes(lc)) symConcept = lc;
  openSymbol(q);
} else renderSymbols();
rkCheckIn().then(() => { if (link.split('_').length === 5) rkAlertOpen(link); });
