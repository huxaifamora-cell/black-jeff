// COMBAT STATION (Terminal > Combat Station): place buy / sell trades on your own linked cTrader account, from the bot's setups or by hand.
// Four tabs, named like the rest of the app:  ARSENAL (instruments + live prices + the order ticket)  ·  INTEL (chart + a small market analysis, the SORK page for symbols the bot reads)
// ·  OPERATIONS (open positions, pending orders, history)  ·  SERVICE PROFILE (your cTrader account figures and link).
// Everything real happens on the server (server/ctraderdesk.js): this file only draws screens and asks. Uses api(), esc(), chart(), openSymbol(), setTab(), tg and CTraderAcct from the other files (called later, so load order does not matter).
const Station = (() => {
  const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* blocked */ } } };
  const IC = {
    arsenal: '<path d="M3 8l9-4 9 4v10l-9 4-9-4zM3 8l9 4 9-4M12 12v10"/>',
    intel: '<circle cx="10" cy="10" r="6.5"/><path d="M15 15l6 6M7 12l2-3 2 2 2-3"/>',
    operations: '<path d="M12 2v5M12 17v5M2 12h5M17 12h5"/><circle cx="12" cy="12" r="3.5"/>',
    profile: '<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="9.5" r="2.4"/><path d="M8 17a4 4 0 018 0M9 6h6"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
  };
  const TABS = [['arsenal', 'Arsenal'], ['intel', 'Intel'], ['operations', 'Operations'], ['profile', 'Service profile']];
  const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[k]}</svg>`;
  const TFS = ['m1', 'm5', 'm15', 'm30', 'h1', 'h4', 'd1'];

  // ---- state (kept while the person moves between tabs and to the SORK page and back)
  let host = null, st = null, tabk = 'arsenal', scr = null, env = ls.get('bj_stn_env') === 'live' ? 'live' : 'demo', acct = '';
  let list = null, listKey = '', ins = null, tk = null, ops = null, opsTab = 'positions', hist = null, ed = null, prof = null, intel = null, itf = ls.get('bj_stn_tf') || 'h1';
  let q = '', grp = 'all', sub = 'all', quotes = {}, timer = null, seq = 0, queue = null, flashMsg = '', picking = false;
  let favs = []; try { favs = JSON.parse(ls.get('bj_stn_fav') || '[]').filter(Number.isInteger); } catch { favs = []; }

  // ---- small helpers
  const body = () => document.getElementById('stBody');
  const alive = () => host && host.isConnected;
  const qs = (o) => new URLSearchParams({ env, ...(acct ? { acct } : {}), ...o }).toString();
  const get = (p, o = {}) => api('/api/station/' + p + '?' + qs(o));
  const post = (p, b = {}) => api('/api/station/' + p, { method: 'POST', body: JSON.stringify({ env, acct, ...b }) });
  const num = (v) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
  const dp = (p) => (p >= 1000 ? 2 : p >= 100 ? 3 : 5);
  const fx = (p, d) => (p === null || p === undefined ? '-' : Number(p).toFixed(d ?? dp(p)));
  const money = (n) => (n === null || n === undefined ? '-' : (n >= 0 ? '+' : '') + Number(n).toFixed(2));
  const plain = (n) => (n === null || n === undefined ? '-' : Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : 'mut');
  const sq = (t) => String(t).replace(/[\s()]/g, '').toLowerCase();
  const token = () => 't' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  const stopTimer = () => { clearInterval(timer); timer = null; };
  const every = (fn, ms) => { stopTimer(); timer = setInterval(() => { if (!alive()) return stopTimer(); fn(); }, ms); };
  const saveFavs = () => ls.set('bj_stn_fav', JSON.stringify(favs));
  const ask = (text, yes) => (tg && tg.showConfirm ? tg.showConfirm(text, (ok) => ok && yes()) : (confirm(text) && yes()));
  const tell = (t) => { flashMsg = t; const el = document.getElementById('stMsg'); if (el) { el.textContent = t; el.style.display = t ? '' : 'none'; } };
  const acctRow = () => { const a = ((st && st.accounts) || []).filter((x) => x.live === (env === 'live')); return a.find((x) => String(x.id) === String(acct)) || a[0] || null; };
  const canTrade = () => !!(st && st.canTrade);
  const unlinked = () => `<div class="card st-empty"><h4>Not linked</h4><p class="small">Link your cTrader account to use the Combat Station. You sign in on cTrader's own page. To place trades, link with the trading permission.</p><div class="row"><button class="btn" data-go="profile">OPEN SERVICE PROFILE</button></div></div>`;
  const wireGo = (root) => root.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => go(b.dataset.go));

  // ---- Telegram's back button: only while the order ticket (or the instrument picker) is open
  const backH = () => { if (alive() && (scr || picking)) back(); };
  const bindBack = () => { if (tg && tg.BackButton) { tg.BackButton.offClick(backH); tg.BackButton.onClick(backH); tg.BackButton.show(); } };
  const unbindBack = () => { if (tg && tg.BackButton) { tg.BackButton.offClick(backH); tg.BackButton.hide(); } };
  function back() { scr = null; picking = false; unbindBack(); tell(''); go(tabk); }

  // ---------------------------------------------------------------- frame
  function frame() {
    host.innerHTML = `<div class="st"><div class="st-acct" id="stAcct"></div>
      <p class="st-msg" id="stMsg" style="display:none"></p><div id="stBody"><p class="mut">Loading...</p></div></div>`;
    PageNav.set(TABS.map(([k, n]) => [k, n, IC[k]]), tabk, (k) => { scr = null; picking = false; unbindBack(); go(k); }, { label: 'Terminal', go: () => { termSub = 'copy'; Station.unmount(); renderCopyOps(); } });   // the four tabs take the place of the main menu
  }
  function drawAcct() {
    const el = document.getElementById('stAcct'); if (!el) return;
    const a = acctRow(), many = ((st && st.accounts) || []).filter((x) => x.live === (env === 'live'));
    const live = env === 'live';
    el.className = 'st-acct' + (live ? ' live' : '');
    el.innerHTML = `<span class="st-env${live ? ' live' : ''}">${live ? 'LIVE' : 'DEMO'}</span>
      <div class="st-who">${st && st.linked ? (a ? `<b>${esc(a.broker || 'cTrader')} &middot; ${esc(a.login)}</b><span class="px">${a.balance === undefined ? '' : plain(a.balance) + (a.currency ? ' ' + esc(a.currency) : '')}</span>` : `<span class="mut">no ${env} account on this login</span>`) : '<span class="mut">not linked</span>'}</div>
      ${many.length > 1 ? `<select id="stAcctSel" aria-label="Account">${many.map((x) => `<option value="${x.id}"${String(x.id) === String(acct || (a && a.id)) ? ' selected' : ''}>${esc(x.login)}</option>`).join('')}</select>` : ''}
      ${live ? `<p class="st-warn">${st && st.mode === 'live' ? 'LIVE ACCOUNT: orders use real money.' : 'LIVE is view-only here: this server only allows trading on demo.'}</p>` : ''}`;
    const sel = el.querySelector('#stAcctSel'); if (sel) sel.onchange = () => { acct = sel.value; list = null; ops = null; hist = null; prof = null; intel = null; quotes = {}; go(tabk); };
  }
  function setEnv(e) { if (env === e) return; env = e; acct = ''; ls.set('bj_stn_env', env); list = null; ops = null; hist = null; prof = null; intel = null; quotes = {}; go(tabk); }
  async function loadState() { try { st = await api('/api/station/state'); } catch (e) { st = { linked: false, error: e.message }; } }

  async function go(k) {
    if (!alive()) return;
    stopTimer(); tabk = k; const my = ++seq;
    PageNav.active(k);
    drawAcct(); tell(flashMsg && !scr ? flashMsg : ''); flashMsg = '';                 // a result message shows once
    if (!st) { await loadState(); if (my !== seq || !alive()) return; drawAcct(); }
    if (!st.linked && k !== 'profile') { body().innerHTML = unlinked(); wireGo(body()); return; }
    try {
      if (scr === 'settings') return openSettings();
      if (scr === 'ticket') return await drawTicket(my);
      if (picking) return await drawArsenal(my);
      ({ arsenal: drawArsenal, intel: drawIntel, operations: drawOps, profile: drawProfile })[k](my);
    } catch (e) { if (my === seq && alive()) body().innerHTML = `<p class="down">${esc(e.message)}</p>`; }
  }

  // ---------------------------------------------------------------- ARSENAL
  async function ensureList() {
    const key = env + '|' + acct;
    if (list && listKey === key) return list;
    list = await get('arsenal'); listKey = key;
    if (!acct && list.account) acct = ''; return list;
  }
  const rowsOf = () => {
    const bot = list.bot || {}, needle = sq(q);
    let rows = list.symbols;
    if (grp === 'fav') rows = rows.filter((s) => favs.includes(s.id)); else if (grp !== 'all') rows = rows.filter((s) => (s.group || 'Other') === grp && (sub === 'all' || (s.sub || 'Other') === sub));
    if (needle) rows = rows.filter((s) => sq(s.name + '|' + s.description).includes(needle));
    rows = rows.slice().sort((a, b) => (favs.includes(b.id) - favs.includes(a.id)) || ((bot[b.id] && bot[b.id].status === 'ready') - (bot[a.id] && bot[a.id].status === 'ready')));
    return rows;
  };
  // The second chip row: the sub-categories of the chosen group (e.g. Cryptocurrencies > Majors, Altcoins), shown only where the group has more than one.
  const subsOf = () => { if (grp === 'all' || grp === 'fav') return []; const m = new Map(); for (const s of list.symbols) if ((s.group || 'Other') === grp) m.set(s.sub || 'Other', (m.get(s.sub || 'Other') || 0) + 1); return m.size > 1 ? [...m].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })) : []; };
  const subChips = () => { const subs = subsOf(), n = list.symbols.filter((s) => (s.group || 'Other') === grp).length; return subs.length ? `<button class="${sub === 'all' ? 'on' : ''}" data-s="all"><span>ALL</span><span>${n}</span></button>` + subs.map(([k, c]) => `<button class="${sub === k ? 'on' : ''}" data-s="${esc(k)}"><span>${esc(k.toUpperCase())}</span><span>${c}</span></button>`).join('') : ''; };
  const rowHtml = (s) => { const b = (list.bot || {})[s.id], fav = favs.includes(s.id), pq = quotes[s.id];
    return `<div class="st-row" role="button" tabindex="0" data-id="${s.id}"><button class="st-star${fav ? ' on' : ''}" data-fav="${s.id}" aria-label="Favourite">${fav ? '&#9733;' : '&#9734;'}</button>
      <span class="st-nm"><b>${esc(s.name)}</b><small>${esc(s.description && s.description !== s.name ? s.description : s.sub || s.group)}</small></span>
      <span class="st-pq"><i data-b>${pq ? fx(pq.bid) : '-'}</i><i data-a>${pq ? fx(pq.ask) : '-'}</i></span></div>`; };
  async function drawArsenal(my) {
    await ensureList(); if (my !== seq || !alive()) return;
    const groups = [...new Set(list.symbols.map((s) => s.group || 'Other'))].sort();
    const chip = (k, t) => `<button class="${grp === k ? 'on' : ''}" data-g="${esc(k)}">${t}</button>`;
    body().innerHTML = `${picking ? `<div class="st-bar"><button class="st-back" id="stBk" aria-label="Back">${svg('back')}</button><b>PICK AN INSTRUMENT</b></div>` : ''}
      ${(!canTrade() && !picking) ? '<p class="small st-ro">Read-only link: you can look at prices, but not trade. Allow trading in Service profile.</p>' : ''}
      <div class="wlsearch"><input id="stQ" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Search ${list.symbols.length} instruments (EURUSD, gold, V75)" value="${esc(q)}"></div>
      <div class="pills st-chips" id="stGroups">${chip('all', 'ALL')}${chip('fav', '&#9733;')}${groups.map((g) => chip(g, esc(g.toUpperCase()))).join('')}</div><div class="st-subs2" id="stSubs"></div><div id="stList"></div>`;
    const drawSubs = () => {
      const el = document.getElementById('stSubs'); if (!el) return;
      el.innerHTML = subChips(); el.style.display = el.innerHTML ? '' : 'none';
      el.querySelectorAll('button').forEach((b) => b.onclick = () => { sub = b.dataset.s; drawSubs(); draw(); poll(); });
    };
    const draw = () => {
      const rows = rowsOf(), el = document.getElementById('stList'); if (!el) return;
      el.innerHTML = rows.slice(0, 50).map(rowHtml).join('') + (rows.length > 50 ? `<p class="small">${rows.length - 50} more. Type in the search box to narrow it down.</p>` : '') + (rows.length ? '' : `<p class="mut">${grp === 'fav' && !q ? 'No favourites yet: tap the star on an instrument.' : 'No instrument matches.'}</p>`);
      el.querySelectorAll('.st-row').forEach((r) => { r.onclick = () => pick(Number(r.dataset.id)); r.onkeydown = (e) => { if (e.key === 'Enter') pick(Number(r.dataset.id)); }; });
      el.querySelectorAll('.st-star').forEach((b) => b.onclick = (e) => { e.stopPropagation(); const id = Number(b.dataset.fav); favs = favs.includes(id) ? favs.filter((x) => x !== id) : [...favs, id]; saveFavs(); draw(); poll(); });
    };
    drawSubs(); draw();
    document.getElementById('stQ').oninput = (e) => { q = e.target.value; draw(); poll(); };
    body().querySelectorAll('#stGroups button').forEach((b) => b.onclick = () => { grp = b.dataset.g; sub = 'all'; body().querySelectorAll('#stGroups button').forEach((x) => x.classList.toggle('on', x === b)); drawSubs(); draw(); poll(); });
    const bk = document.getElementById('stBk'); if (bk) bk.onclick = back;
    const poll = async () => {
      if (!alive() || scr || tabk !== 'arsenal') return;
      const ids = [...new Set([...favs, ...rowsOf().slice(0, 14).map((s) => s.id)])].slice(0, 30); if (!ids.length) return;
      try {
        const r = await get('quotes', { ids: ids.join(',') });
        for (const [id, p] of Object.entries(r.quotes || {})) {
          const old = quotes[id]; quotes[id] = p;
          const row = document.querySelector(`.st-row[data-id="${id}"]`); if (!row) continue;
          const b = row.querySelector('[data-b]'), a = row.querySelector('[data-a]'); b.textContent = fx(p.bid); a.textContent = fx(p.ask);
          if (old) { b.className = p.bid > old.bid ? 'up' : p.bid < old.bid ? 'down' : b.className; a.className = p.ask > old.ask ? 'up' : p.ask < old.ask ? 'down' : a.className; }
        }
      } catch { /* the next tick tries again */ }
    };
    poll(); every(poll, 3000);
  }
  function pick(id) {
    const s = list.symbols.find((x) => x.id === id); if (!s) return;
    if (picking) { picking = false; ins = s; intel = null; unbindBack(); go('intel'); return; }
    openTicket(s, {});
  }

  // ---------------------------------------------------------------- ORDER TICKET
  async function openTicket(s, pre) {
    ins = s; scr = 'ticket'; bindBack(); stopTimer();
    const lots = num(ls.get('bj_stn_lots')); tk = { side: pre.side || '', type: 'market', price: pre.price ?? null, sl: pre.sl ?? null, tp: pre.tp ?? null, tsl: null, tslAt: null, ttp: null, ttpAt: null, lots, token: token(), d: null, busy: false };
    go('arsenal');
  }
  async function drawTicket(my) {
    body().innerHTML = '<p class="mut">Loading...</p>';
    const d = await get('instrument', { id: ins.id }); if (my !== seq || !alive()) return;
    tk.d = d; if (tk.lots === null || !(tk.lots > 0)) tk.lots = d.minLots; tk.lots = Math.max(d.minLots, Math.min(d.maxLots, tk.lots));
    if (d.quote) quotes[ins.id] = d.quote;
    const fmt = (p) => fx(p, d.digits), fav = favs.includes(ins.id), stepP = Math.pow(10, -(d.digits > 1 ? d.digits - 1 : 1));
    body().innerHTML = `<div class="st-bar"><button class="st-back" id="tkBk" aria-label="Back">${svg('back')}</button><span class="st-ttl"><b>${esc(d.name)}</b><small>${esc(d.description || '')}</small></span>
        <button class="st-star${fav ? ' on' : ''}" id="tkFav" aria-label="Favourite">${fav ? '&#9733;' : '&#9734;'}</button><button class="pills-btn" id="tkIntel">INTEL</button></div>
      <div class="st-px2"><button class="st-sell${tk.side === 'SELL' ? ' on' : ''}" data-side="SELL"><small>SELL</small><b id="tkBid">${d.quote ? fmt(d.quote.bid) : '-'}</b></button>
        <button class="st-buy${tk.side === 'BUY' ? ' on' : ''}" data-side="BUY"><small>BUY</small><b id="tkAsk">${d.quote ? fmt(d.quote.ask) : '-'}</b></button></div>
      <div class="small st-spr" id="tkSpr"></div>
      <div class="st-form"><div class="pills st-type" role="group" aria-label="Order type">${['market', 'limit', 'stop'].map((t) => `<button data-ty="${t}" class="${tk.type === t ? 'on' : ''}">${t.toUpperCase()}</button>`).join('')}</div>
        <label class="st-f" id="tkPriceRow"${tk.type === 'market' ? ' hidden' : ''}><span>PRICE<small>where the order waits</small></span><input id="tkPrice" type="number" inputmode="decimal" step="${stepP}" value="${tk.price ?? ''}"></label>
        <label class="st-f"><span>VOLUME (LOTS)<small id="tkUnits"></small></span><span class="st-stp"><button type="button" data-l="-1" aria-label="Less">&minus;</button><input id="tkLots" type="number" inputmode="decimal" step="${d.stepLots}" value="${tk.lots}"><button type="button" data-l="1" aria-label="More">+</button></span></label>
        <label class="st-f"><span>STOP LOSS<small>where you admit you are wrong</small></span><input id="tkSl" type="number" inputmode="decimal" step="${stepP}" value="${tk.sl ?? ''}" placeholder="none"></label>
        <label class="st-f"><span>TAKE PROFIT<small>where you cash out</small></span><input id="tkTp" type="number" inputmode="decimal" step="${stepP}" value="${tk.tp ?? ''}" placeholder="none"></label>
        <div id="tkTrail"${tk.type === 'market' ? '' : ' hidden'}>
          <label class="st-f"><span>TRAILING STOP LOSS %<small>keeps the stop x% behind the best price, once the trigger below is reached</small></span><input id="tkTsl" type="number" inputmode="decimal" step="0.01" min="0.01" max="50" value="${tk.tsl ?? ''}" placeholder="none"></label>
          <label class="st-f"><span>TRAILING SL STARTS AT PROFIT<small>money, e.g. 10. Empty = trails from the start</small></span><input id="tkTslAt" type="number" inputmode="decimal" step="any" min="0" value="${tk.tslAt ?? ''}" placeholder="from the start"></label>
          <label class="st-f"><span>TRAILING TAKE PROFIT %<small>closes the trade when the price falls x% from its best, once the trigger below is reached</small></span><input id="tkTtp" type="number" inputmode="decimal" step="0.01" min="0.01" max="50" value="${tk.ttp ?? ''}" placeholder="none"></label>
          <label class="st-f"><span>TRAILING TP STARTS AT PROFIT<small>money, e.g. 10. Needed for a trailing take profit</small></span><input id="tkTtpAt" type="number" inputmode="decimal" step="any" min="0" value="${tk.ttpAt ?? ''}" placeholder="required"></label>
          <p class="small">Kept by the server and watched every few seconds, even with the app closed. Market orders only: a limit / stop order has no trade yet.</p></div>
        <p class="small" id="tkInfo"></p></div>
      <button class="btn st-send" id="tkSend"></button>
      <p class="small">Trades from here carry the label <span class="px">bjeff-station</span> in cTrader.</p>`;
    const refresh = () => {
      const lots = num(document.getElementById('tkLots').value) ?? 0, units = lots * d.unitsPerLot;
      document.getElementById('tkUnits').textContent = `${Number(units.toPrecision(6))} units`;
      const q0 = quotes[ins.id], ref = tk.type !== 'market' ? num(document.getElementById('tkPrice').value) : q0 ? (tk.side === 'SELL' ? q0.bid : q0.ask) : null;
      const sl = num(document.getElementById('tkSl').value), tp = num(document.getElementById('tkTp').value);
      let info = ''; if (ref && sl) { const r = Math.abs(ref - sl); info += `Risk ${fmt(r)} price units`; if (tp) info += ` &middot; reward ${fmt(Math.abs(tp - ref))} &middot; <b>1 : ${(Math.abs(tp - ref) / r).toFixed(2)}</b>`; }
      const tsl = num(document.getElementById('tkTsl').value), ttp = num(document.getElementById('tkTtp').value), tslAt = num(document.getElementById('tkTslAt').value), ttpAt = num(document.getElementById('tkTtpAt').value);
      if (tk.type === 'market') { if (tsl) info += `${info ? ' &middot; ' : ''}Trailing SL ${tsl}%${tslAt ? ' after ' + tslAt + ' profit' : ' from the start'}`; if (ttp) info += `${info ? ' &middot; ' : ''}Trailing TP ${ttp}% after ${ttpAt || '?'} profit`; }
      document.getElementById('tkInfo').innerHTML = info;
      if (q0) document.getElementById('tkSpr').textContent = `Spread ${fmt(q0.ask - q0.bid)}`;
      const btn = document.getElementById('tkSend'), side = tk.side;
      btn.className = 'btn st-send' + (side === 'BUY' ? ' buy' : side === 'SELL' ? ' sell' : '');
      btn.disabled = !side || !canTrade() || tk.busy;
      btn.textContent = !canTrade() ? 'READ-ONLY LINK: TRADING NOT ALLOWED' : !side ? 'PICK BUY OR SELL' : `SEND ${side} ${tk.type.toUpperCase()} ${lots} ${d.name}`;
    };
    const read = () => { tk.lots = num(document.getElementById('tkLots').value); tk.price = num(document.getElementById('tkPrice').value); tk.sl = num(document.getElementById('tkSl').value); tk.tp = num(document.getElementById('tkTp').value); tk.tsl = num(document.getElementById('tkTsl').value); tk.tslAt = num(document.getElementById('tkTslAt').value); tk.ttp = num(document.getElementById('tkTtp').value); tk.ttpAt = num(document.getElementById('tkTtpAt').value); };
    body().querySelectorAll('[data-side]').forEach((b) => b.onclick = () => { tk.side = b.dataset.side; body().querySelectorAll('[data-side]').forEach((x) => x.classList.toggle('on', x === b)); refresh(); });
    body().querySelectorAll('[data-ty]').forEach((b) => b.onclick = () => { tk.type = b.dataset.ty; body().querySelectorAll('[data-ty]').forEach((x) => x.classList.toggle('on', x === b)); document.getElementById('tkPriceRow').hidden = tk.type === 'market'; document.getElementById('tkTrail').hidden = tk.type !== 'market'; refresh(); });
    body().querySelectorAll('[data-l]').forEach((b) => b.onclick = () => { const i = document.getElementById('tkLots'), v = (num(i.value) ?? d.minLots) + Number(b.dataset.l) * d.stepLots; i.value = Number(Math.max(d.minLots, Math.min(d.maxLots, v)).toFixed(6)); read(); refresh(); });
    body().querySelectorAll('input').forEach((i) => i.oninput = () => { read(); refresh(); });
    document.getElementById('tkBk').onclick = back;
    document.getElementById('tkFav').onclick = () => { favs = favs.includes(ins.id) ? favs.filter((x) => x !== ins.id) : [...favs, ins.id]; saveFavs(); drawTicket(++seq); };
    document.getElementById('tkIntel').onclick = () => { scr = null; intel = null; unbindBack(); go('intel'); };
    document.getElementById('tkSend').onclick = () => send(d);
    refresh();
    every(async () => {                                                               // live price on the two big buttons
      try { const r = await get('quotes', { ids: String(ins.id) }), p = (r.quotes || {})[ins.id]; if (!p || !alive() || scr !== 'ticket') return;
        quotes[ins.id] = p; const b = document.getElementById('tkBid'), a = document.getElementById('tkAsk'); if (b) { b.textContent = fmt(p.bid); a.textContent = fmt(p.ask); refresh(); } } catch { /* next tick */ }
    }, 2000);
  }
  function send(d) {
    if (tk.busy) return;
    const lots = num(document.getElementById('tkLots').value), price = num(document.getElementById('tkPrice').value), sl = num(document.getElementById('tkSl').value), tp = num(document.getElementById('tkTp').value);
    if (!tk.side) return tell('Pick buy or sell.');
    if (!(lots > 0)) return tell('Enter the volume in lots.');
    if (tk.type !== 'market' && !price) return tell('Enter the order price.');
    const m = tk.type === 'market', tsl = m ? num(document.getElementById('tkTsl').value) : null, tslAt = m ? num(document.getElementById('tkTslAt').value) : null, ttp = m ? num(document.getElementById('tkTtp').value) : null, ttpAt = m ? num(document.getElementById('tkTtpAt').value) : null;
    for (const [v, n] of [[tsl, 'trailing stop loss'], [ttp, 'trailing take profit']]) if (v !== null && !(v >= 0.01 && v <= 50)) return tell(`The ${n} percentage must be between 0.01 and 50.`);
    if ((tslAt !== null && tslAt < 0) || (ttpAt !== null && ttpAt < 0)) return tell('A profit trigger is an amount of money, 0 or more.');
    if (ttp && !(ttpAt > 0)) return tell('A trailing take profit needs its profit trigger (an amount above 0).');
    const where = env === 'live' ? 'LIVE ACCOUNT (real money)' : 'DEMO account';
    ask(`${tk.side} ${tk.type.toUpperCase()} ${lots} lot ${d.name}${price && tk.type !== 'market' ? ' at ' + price : ''}\nStop loss ${sl || 'none'}, take profit ${tp || 'none'}${tsl ? `\nTrailing stop loss ${tsl}%${tslAt ? ' after ' + tslAt + ' profit' : ' from the start'} (kept by the server)` : ''}${ttp ? `\nTrailing take profit ${ttp}% after ${ttpAt} profit (kept by the server)` : ''}\n${where}`, async () => {
      tk.busy = true; tell(''); document.getElementById('tkSend').disabled = true; document.getElementById('tkSend').textContent = 'SENDING...';
      try {
        const r = await post('order', { symbolId: ins.id, side: tk.side, type: tk.type, lots, price, sl, tp, token: tk.token, ...(tsl || ttp ? { trail: { tsl: tsl || null, tslAt: tsl ? (tslAt || 0) : 0, ttp: ttp || null, ttpAt: ttp ? ttpAt : 0 } } : {}) });
        ls.set('bj_stn_lots', String(lots)); ops = null; tk.token = token(); tk.busy = false;
        flashMsg = (r.message || 'Order sent.') + ((tsl || ttp) ? (r.guard ? ' Trailing guard set: the server is watching it.' : ' The trade was sent but the trailing guard was not set; add it from the chart.') : ''); scr = null; unbindBack(); tabk = 'operations'; opsTab = tk.type === 'market' ? 'positions' : 'orders'; go('operations');
      } catch (e) { tk.busy = false; tell(e.message); const b = document.getElementById('tkSend'); if (b) { b.disabled = false; b.textContent = 'SEND AGAIN'; } }
    });
  }

  // ---------------------------------------------------------------- INTEL
  async function drawIntel(my) {
    if (!ins) {
      body().innerHTML = `<div class="card st-empty"><h4>No target selected</h4><p class="small">Pick an instrument to see its chart and a short market read.</p><div class="row"><button class="btn" id="stPick">PICK AN INSTRUMENT</button></div></div>`;
      document.getElementById('stPick').onclick = () => { picking = true; bindBack(); go('arsenal'); }; return;
    }
    body().innerHTML = `<div class="st-bar"><span class="st-ttl"><b>${esc(ins.name)}</b><small>${esc(ins.description || '')}</small></span><button class="pills-btn" id="inChange">CHANGE</button></div>
      <div class="pills st-tfs" role="group" aria-label="Timeframe">${TFS.map((t) => `<button data-tf="${t}" class="${t === itf ? 'on' : ''}">${t.toUpperCase()}</button>`).join('')}</div>
      <canvas id="stChart"></canvas><div class="small"><span class="livedot"></span>cTrader prices &middot; <span id="inUp"></span> &middot; drag to pan, pinch to zoom</div><div id="inCards"></div>`;
    document.getElementById('inChange').onclick = () => { picking = true; bindBack(); go('arsenal'); };
    body().querySelectorAll('[data-tf]').forEach((b) => b.onclick = () => { itf = b.dataset.tf; ls.set('bj_stn_tf', itf); intel = null; drawIntel(++seq); });
    const load = async (first) => {
      try {
        const r = await get('intel', { id: ins.id, tf: itf }); if (!alive() || tabk !== 'intel' || scr || picking) return;
        const had = intel && intel.id === ins.id && intel.tf === itf; intel = r;
        if (!had) ZOOM = {};
        const cv = document.getElementById('stChart'); if (cv) chart(cv, { candles: { [itf]: r.candles }, overlays: [], price: r.price, digits: r.digits }, itf, r.name);
        document.getElementById('inUp').textContent = new Date().toLocaleTimeString();
        if (first || !document.getElementById('inCards').innerHTML) drawCards(r);
      } catch (e) { if (first && alive()) document.getElementById('inCards').innerHTML = `<p class="down">${esc(e.message)}</p>`; }
    };
    const my2 = my; await load(true); if (my2 !== seq) return; every(() => load(false), 8000);
  }
  function drawCards(r) {
    const f = (p) => fx(p, r.digits), el = document.getElementById('inCards'); if (!el) return;
    el.innerHTML = `<div class="row st-go"><button class="st-sell" data-q="SELL"><small>SELL</small><b>${r.quote ? f(r.quote.bid) : '-'}</b></button><button class="st-buy" data-q="BUY"><small>BUY</small><b>${r.quote ? f(r.quote.ask) : '-'}</b></button></div>`;
    el.querySelectorAll('[data-q]').forEach((b) => b.onclick = () => { stopTimer(); openTicket(ins, { side: b.dataset.q }); });
  }

  // ---------------------------------------------------------------- OPERATIONS
  // Copied trades and personal trades are kept in two separate sections (Positions and History): who was copied is shown on every copied trade.
  const fromHtml = (name) => `<div class="st-from small">Copied from <b>${name ? esc(name) : 'a master trader'}</b></div>`;
  const secHtml = (title, rows, pl, empty) => `<div class="st-sec"><b>${title} <span>${rows.length}</span></b>${pl === null || pl === undefined ? '' : `<em class="${cls(pl)}">${money(pl)}</em>`}</div>${rows.length ? rows.join('') : `<p class="mut st-secnone">${empty}</p>`}`;
  const sumPl = (xs) => xs.reduce((a, x) => a + (Number(x.pnl) || 0), 0);
  const histRow = (t) => `<div class="st-pos ${t.side === 'BUY' ? 'b' : 's'}"><div class="st-ph"><b>${esc(t.symbol)}</b><em class="st-side ${t.side === 'BUY' ? 'b' : 's'}">${t.side} ${t.lots}</em>${t.copied ? '<em class="st-bot st-copy">COPY</em>' : ''}<span class="st-pl ${cls(t.pnl)}">${money(t.pnl)}</span></div>${t.copied ? fromHtml(t.master) : ''}<div class="st-pr small">${fx(t.entry, t.digits)} &rarr; ${fx(t.exit, t.digits)} &middot; ${t.time ? new Date(t.time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</div></div>`;
  const posHtml = (p) => `<div class="st-pos ${p.side === 'BUY' ? 'b' : 's'}" data-pid="${p.id}"><div class="st-ph"><b>${esc(p.symbol)}</b><em class="st-side ${p.side === 'BUY' ? 'b' : 's'}">${p.side} ${p.lots}</em>${p.mine ? '<em class="st-bot">STATION</em>' : ''}${p.copied ? '<em class="st-bot st-copy">COPY</em>' : ''}<span class="st-pl ${cls(p.pnl)}" data-pl>${p.pnl === null ? '-' : money(p.pnl)}</span></div>
      ${p.copied ? fromHtml(p.master) : ''}
      <div class="st-pr small">entry <span class="px">${fx(p.entry, p.digits)}</span> &rarr; now <span class="px" data-now>${p.price === null ? '-' : fx(p.price, p.digits)}</span> &middot; SL <span class="px">${p.sl ? fx(p.sl, p.digits) : 'none'}</span> &middot; TP <span class="px">${p.tp ? fx(p.tp, p.digits) : 'none'}</span></div>
      ${ed && ed.kind === 'pos' && ed.id === p.id ? edHtml(p) : `<div class="row"><button class="btn sm" data-act="mod" data-id="${p.id}">MODIFY</button><button class="btn sm danger" data-act="close" data-id="${p.id}">CLOSE</button></div>`}</div>`;
  const edHtml = (p) => ed.mode === 'close'
    ? `<div class="st-ed"><label class="st-f"><span>CLOSE LOTS<small>of ${p.lots}</small></span><input id="edLots" type="number" inputmode="decimal" step="any" value="${p.lots}"></label><div class="row"><button class="btn sm danger" id="edGo">CLOSE NOW</button><button class="btn sm ghost" id="edNo">CANCEL</button></div></div>`
    : `<div class="st-ed"><label class="st-f"><span>STOP LOSS<small>empty = none</small></span><input id="edSl" type="number" inputmode="decimal" step="any" value="${p.sl ?? ''}"></label><label class="st-f"><span>TAKE PROFIT<small>empty = none</small></span><input id="edTp" type="number" inputmode="decimal" step="any" value="${p.tp ?? ''}"></label><div class="row"><button class="btn sm" id="edGo">SAVE</button><button class="btn sm ghost" id="edNo">CANCEL</button></div></div>`;
  const ordHtml = (o) => `<div class="st-pos ${o.side === 'BUY' ? 'b' : 's'}"><div class="st-ph"><b>${esc(o.symbol)}</b><em class="st-side ${o.side === 'BUY' ? 'b' : 's'}">${o.type} ${o.side} ${o.lots}</em><span class="px st-pl">${fx(o.price, o.digits)}</span></div>
      <div class="st-pr small">SL <span class="px">${o.sl ? fx(o.sl, o.digits) : 'none'}</span> &middot; TP <span class="px">${o.tp ? fx(o.tp, o.digits) : 'none'}</span></div>
      ${ed && ed.kind === 'ord' && ed.id === o.id ? `<div class="st-ed"><label class="st-f"><span>PRICE</span><input id="edPx" type="number" inputmode="decimal" step="any" value="${o.price ?? ''}"></label><label class="st-f"><span>STOP LOSS</span><input id="edSl" type="number" inputmode="decimal" step="any" value="${o.sl ?? ''}"></label><label class="st-f"><span>TAKE PROFIT</span><input id="edTp" type="number" inputmode="decimal" step="any" value="${o.tp ?? ''}"></label><div class="row"><button class="btn sm" id="edGo">SAVE</button><button class="btn sm ghost" id="edNo">CANCEL</button></div></div>`
        : `<div class="row"><button class="btn sm" data-act="omod" data-id="${o.id}">EDIT</button><button class="btn sm danger" data-act="ocancel" data-id="${o.id}">CANCEL ORDER</button></div>`}</div>`;
  async function drawOps(my) {
    const sub = (k, t, n) => `<button data-os="${k}" class="${opsTab === k ? 'on' : ''}">${t}${n === undefined ? '' : ` <span>${n}</span>`}</button>`;
    if (!ops) { body().innerHTML = '<p class="mut">Loading...</p>'; ops = await get('operations'); if (my !== seq || !alive()) return; }
    const paint = () => {
      if (!alive() || tabk !== 'operations') return;
      const o = ops;
      let inner = '';
      if (opsTab === 'positions') inner = (o.positions.length ? (() => { const cp = o.positions.filter((p) => p.copied), me = o.positions.filter((p) => !p.copied); return secHtml('COPIED TRADES', cp.map(posHtml), cp.some((p) => p.pnl !== null) ? sumPl(cp) : null, 'No copied trades open.') + secHtml('MY TRADES', me.map(posHtml), me.some((p) => p.pnl !== null) ? sumPl(me) : null, 'No personal trades open.'); })() + (o.positions.length > 1 ? '<div class="row"><button class="btn sm danger" id="opAll">CLOSE ALL POSITIONS</button></div>' : '') : '<p class="mut">No open positions.</p>');
      else if (opsTab === 'orders') inner = o.orders.length ? o.orders.map(ordHtml).join('') : '<p class="mut">No pending orders.</p>';
      else inner = hist ? (hist.trades.length ? (() => { const cp = hist.trades.filter((t) => t.copied), me = hist.trades.filter((t) => !t.copied); return `<p class="small">Last 7 days &middot; result <b class="${cls(hist.total)}">${money(hist.total)}</b></p>` + secHtml('COPIED TRADES', cp.map(histRow), sumPl(cp), 'No copied trades closed in the last 7 days.') + secHtml('MY TRADES', me.map(histRow), sumPl(me), 'No personal trades closed in the last 7 days.'); })() : '<p class="mut">No closed trades in the last 7 days.</p>') : '<p class="mut">Loading...</p>';
      body().innerHTML = `<div class="st-sum"><div><small>FLOATING P/L</small><b class="${cls(o.pnl)}" id="opPl">${money(o.pnl)}</b></div><div><small>MARGIN USED</small><b>${plain(o.margin)}</b></div><div><small>OPEN</small><b>${o.positions.length}</b></div></div>
        <div class="pills st-subs">${sub('positions', 'POSITIONS', o.positions.length)}${sub('orders', 'ORDERS', o.orders.length)}${sub('history', 'HISTORY')}</div>${inner}`;
      sigOf = ops.positions.map((p) => p.id + '|' + p.sl + '|' + p.tp + '|' + p.lots).join(',') + '#' + ops.orders.map((x) => x.id + '|' + x.price + '|' + x.sl + '|' + x.tp).join(',');
      wireOps(paint);
    };
    let sigOf = '';
    const wireOps = (repaint) => {
      body().querySelectorAll('[data-os]').forEach((b) => b.onclick = async () => { opsTab = b.dataset.os; ed = null; repaint(); if (opsTab === 'history' && !hist) { try { hist = await get('history'); } catch (e) { hist = { trades: [], total: 0 }; tell(e.message); } repaint(); } });
      body().querySelectorAll('[data-act]').forEach((b) => b.onclick = () => {
        const id = b.dataset.id, a = b.dataset.act;
        if (a === 'mod') { ed = { kind: 'pos', mode: 'mod', id: Number(id) }; repaint(); }
        else if (a === 'close') { ed = { kind: 'pos', mode: 'close', id: Number(id) }; repaint(); }
        else if (a === 'omod') { ed = { kind: 'ord', id: Number(id) }; repaint(); }
        else if (a === 'ocancel') ask('Cancel this pending order?', () => act('cancel', { orderId: id }, 'Order cancelled.', repaint));
      });
      const no = document.getElementById('edNo'); if (no) no.onclick = () => { ed = null; repaint(); };
      const go2 = document.getElementById('edGo');
      if (go2) go2.onclick = () => {
        const v = (id) => { const el = document.getElementById(id); return el ? (el.value.trim() === '' ? null : num(el.value)) : undefined; };
        if (ed.kind === 'pos' && ed.mode === 'close') { const lots = v('edLots'), p = ops.positions.find((x) => x.id === ed.id); ask(`Close ${lots || p.lots} lot ${p.symbol}?${env === 'live' ? '\nLIVE ACCOUNT (real money)' : ''}`, () => act('close', { positionId: ed.id, lots }, 'Closed.', repaint)); }
        else if (ed.kind === 'pos') act('amend', { positionId: ed.id, sl: v('edSl'), tp: v('edTp') }, 'Stop loss and take profit updated.', repaint);
        else act('amend-order', { orderId: ed.id, price: v('edPx'), sl: v('edSl'), tp: v('edTp') }, 'Order updated.', repaint);
      };
      const all = document.getElementById('opAll'); if (all) all.onclick = () => ask(`Close ALL ${ops.positions.length} positions?${env === 'live' ? '\nLIVE ACCOUNT (real money)' : ''}`, () => act('close-all', {}, 'Closed.', repaint));
    };
    const act = async (path, b, okMsg, repaint) => {
      tell(''); stopTimer();
      try { const r = await post(path, b); ed = null; flashMsg = r.message || okMsg; ops = await get('operations'); hist = null; tell(flashMsg); repaint(); }
      catch (e) { tell(e.message); }
      every(refreshOps, 3000);
    };
    const refreshOps = async () => {
      if (!alive() || tabk !== 'operations' || scr) return;
      try {
        const n = await get('operations'); if (tabk !== 'operations') return;
        const sig = n.positions.map((p) => p.id + '|' + p.sl + '|' + p.tp + '|' + p.lots).join(',') + '#' + n.orders.map((x) => x.id + '|' + x.price + '|' + x.sl + '|' + x.tp).join(','); ops = n;
        if (sig !== sigOf && !ed) return paint();
        for (const p of n.positions) { const row = body().querySelector(`[data-pid="${p.id}"]`); if (!row) continue; const pl = row.querySelector('[data-pl]'); pl.textContent = p.pnl === null ? '-' : money(p.pnl); pl.className = 'st-pl ' + cls(p.pnl); row.querySelector('[data-now]').textContent = p.price === null ? '-' : fx(p.price, p.digits); }
        const t = document.getElementById('opPl'); if (t) { t.textContent = money(n.pnl); t.className = cls(n.pnl); }
      } catch { /* next tick */ }
    };
    paint(); every(refreshOps, 3000);
  }

  // ---------------------------------------------------------------- SERVICE PROFILE
  async function drawProfile(my) {
    if (!st.linked) { body().innerHTML = `<div class="card st-empty"><h4>Not linked</h4><p class="small">Link your cTrader account to trade from the Combat Station.</p><div class="row"><button class="btn" id="prSet">LINK CTRADER</button></div></div>`; document.getElementById('prSet').onclick = openSettings; return; }
    const a = acctRow(), live = env === 'live';
    body().innerHTML = `<div class="card st-id"><small class="st-lab">BALANCE</small><div class="st-bal" id="prBal">${a && a.balance !== undefined ? plain(a.balance) : '-'}${a && a.currency ? ' <span>' + esc(a.currency) + '</span>' : ''}</div>
        <p class="small">${a ? esc(a.broker || 'cTrader') + ' &middot; login <span class="px">' + esc(a.login) + '</span>' : 'No ' + env + ' account on this login.'}</p></div>
      <div class="st-sw" role="group" aria-label="Demo or live"><button data-e="demo" class="${live ? '' : 'on'}">DEMO</button><button data-e="live" class="${live ? 'on' : ''}">LIVE</button></div>
      ${live ? `<p class="st-warn">${st.mode === 'live' ? 'LIVE ACCOUNT: orders use real money.' : 'LIVE is view-only here: this server only allows trading on demo.'}</p>` : ''}
      <div class="row"><button class="btn ghost" id="prSet">SETTINGS</button></div>`;
    body().querySelectorAll('[data-e]').forEach((b) => b.onclick = () => setEnv(b.dataset.e));
    document.getElementById('prSet').onclick = openSettings;
    every(async () => { if (!alive() || tabk !== 'profile' || scr) return; await loadState(); const x = acctRow(), el = document.getElementById('prBal'); if (el && x && x.balance !== undefined) el.firstChild.textContent = plain(x.balance); drawAcct(); }, 10000);
  }
  // Settings: the cTrader link card (link, allow trading, unlink), one tap behind Service profile.
  function openSettings() {
    stopTimer(); scr = 'settings'; bindBack();
    body().innerHTML = `<div class="st-bar"><button class="st-back" id="stSetBk" aria-label="Back">${svg('back')}</button><b>SETTINGS</b></div><h3>Linked cTrader</h3><div id="stAcctCard"></div>`;
    document.getElementById('stSetBk').onclick = () => { loadState().then(() => back()); };
    CTraderAcct.mount(document.getElementById('stAcctCard'));
  }

  return {
    // opts.onDepth is not needed here: the station always shows its own tab bar
    async mount(h) {
      host = h; stopTimer(); frame(); drawAcct(); await loadState();
      if (!alive()) return;
      if (queue) {                                                                   // sent here from the symbol page: open that instrument's ticket with the bot's plan
        const qn = queue; queue = null; tabk = 'arsenal';
        try { await ensureList(); const s = list.symbols.find((x) => sq(x.name) === sq(qn.name)); if (s) return openTicket(s, qn.pre || {}); tell(`${qn.name} is not offered on your ${env} account.`); } catch (e) { tell(e.message); }
      }
      go(scr ? 'arsenal' : tabk);
    },
    unmount() { stopTimer(); unbindBack(); PageNav.clear(); host = null; },
    // Called from the SORK symbol page: open the order ticket for that symbol (by its Deriv / cTrader name)
    queue(name, pre) { queue = { name, pre: pre || {} }; scr = null; picking = false; },
  };
})();
