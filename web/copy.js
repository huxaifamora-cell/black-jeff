// Copy tab: find masters (stats, risk, reviews), follow them with your own safety rules, watch your copies, and run your own master page.
// Uses api(), esc() and tg from app.js (called later, so load order does not matter). Everything user-written goes through esc().
const CopyTab = (() => {
  let host = null, sub = 'discover', me = null, list = null, msg = '', pollT = null, profId = null, prof = null, win = 'd30', pending = null;
  const F = { q: '', sort: 'followers', days: 30, risk: '', style: '', fav: false, verified: false };      // Discover filters
  const stopPoll = () => { clearInterval(pollT); pollT = null; };
  const money = (n) => (n >= 0 ? '+' : '') + Number(n).toFixed(2);
  const engineNote = (m) => m === 'live' ? '' : `<p class="small">${m === 'demo' ? 'Copying is in demo-only mode: copies are placed on demo accounts only.' : 'Trade copying is not switched on yet. You can follow masters and choose your settings now, and nothing is traded for you.'}</p>`;
  const ctOnly = (arr) => (arr || []).filter((x) => x.platform !== 'deriv');      // Deriv Options is hidden: only cTrader masters, follows and trades are shown
  const flash = (m) => { msg = m || ''; const el = document.getElementById('cmsg'); if (el) { el.textContent = msg; if (msg && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } };
  const ask = (text, yes) => tg && tg.showConfirm ? tg.showConfirm(text, (ok) => ok && yes()) : (confirm(text) && yes());
  const call = async (path, body) => { try { const r = await api(path, { method: 'POST', body: JSON.stringify(body || {}) }); flash(''); return r; } catch (e) { flash(e.message); return null; } };
  const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage may be blocked */ } } };
  const sec = (ms) => (ms === null || ms === undefined ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
  const pill = (items, cur, attr) => `<div class="pills" style="flex-wrap:wrap">${items.map(([v, n]) => `<button ${attr}="${esc(String(v))}" class="${String(cur) === String(v) ? 'on' : ''}">${esc(n)}</button>`).join('')}</div>`;
  // Optional risk rules: every field is off (0 / Off) until the person sets it. attr names the data attribute the save button reads.
  const nf = (label, attr, key, val, hint, w = 110, step = '0.01') => `<p class="small">${label}</p><div class="row"><input ${attr}="${key}" type="number" inputmode="decimal" min="0" step="${step}" value="${esc(String(val ?? 0))}" style="width:${w}px"></div>${hint ? `<p class="small mut">${hint}</p>` : ''}`;
  const sf = (label, attr, key, val, opts, hint) => `<p class="small">${label}</p><div class="row"><select ${attr}="${key}">${opts.map(([v, n]) => `<option value="${esc(String(v))}" ${String(val) === String(v) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>${hint ? `<p class="small mut">${hint}</p>` : ''}`;
  const tf = (label, attr, key, val, ph, hint) => `<p class="small">${label}</p><div class="row"><input ${attr}="${key}" placeholder="${esc(ph || '')}" value="${esc(String(val ?? ''))}" style="flex:1;min-width:0"></div>${hint ? `<p class="small mut">${hint}</p>` : ''}`;
  const readBox = (root, attr) => { const o = {}; root.querySelectorAll(`[${attr}]`).forEach((el) => { const k = el.getAttribute(attr); o[k] = el.type === 'number' ? (el.value === '' ? 0 : Number(el.value)) : el.value; }); return o; };
  const OFFON = [['0', 'Off'], ['1', 'On']];
  const exitsOf = (r) => ({ mode: r[0], value: r[1], override: r[2] === '1' });
  const stars = (n) => n === null || n === undefined ? '' : `&#9733; ${Number(n).toFixed(1)}`;
  const riskTag = (r) => r && r.score ? `<span class="${r.level === 'high' ? 'down' : r.level === 'low' ? 'up' : ''}">Risk ${r.score}/10 (${esc(r.level)})</span>` : '<span class="mut">Risk: not enough trades</span>';
  const STYLES = { scalping: 'Scalping', day: 'Day trading', swing: 'Swing', position: 'Position' };
  const share = (url, name) => {
    if (!url) return flash('Sharing needs the app link to be set up by the owner.');
    const text = `Copy ${name} on Black Jeff`;
    if (tg && tg.openTelegramLink) tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`);
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => flash('Link copied.'), () => flash(url));
    else flash(url);
  };

  async function load() {
    if (!host || !host.isConnected) return;
    try { me = await api('/api/copy/me'); } catch (e) { host.innerHTML = `<p class="down">${esc(e.message)}</p>`; return; }
    if (profId !== null) { try { prof = await api('/api/copy/master?id=' + profId); } catch (e) { flash(e.message); profId = null; prof = null; } }
    if (profId === null && sub === 'discover') {
      const p = new URLSearchParams({ q: F.q, sort: F.sort, days: F.days, risk: F.risk, style: F.style, fav: F.fav ? '1' : '0', verified: F.verified ? '1' : '0' });
      try { list = await api('/api/copy/masters?' + p); } catch { list = { masters: [], total: 0 }; }
    }
    draw();
  }

  function draw() {
    const tabs = [['discover', 'Discover'], ['following', `Following${ctOnly(me.following).length ? ' ' + ctOnly(me.following).length : ''}`], ['activity', `Activity${me.pendingOffers ? ' (' + me.pendingOffers + ')' : ''}`], ['me', `Me${me.master && me.master.requests.length ? ' (' + me.master.requests.length + ')' : ''}`]];
    host.innerHTML = `<div class="pills">${tabs.map(([k, n]) => `<button data-s="${k}" class="${sub === k && profId === null ? 'on' : ''}">${n}</button>`).join('')}</div>
      ${engineNote(me.engine)}
      <p class="down small" id="cmsg">${esc(msg)}</p><div id="cbody"></div>`;
    host.querySelectorAll('.pills [data-s]').forEach((b) => b.onclick = () => { sub = b.dataset.s; profId = null; prof = null; flash(''); load(); });
    stopPoll();
    if (profId !== null && prof) return drawProfile();
    ({ discover: drawDiscover, following: drawFollowing, activity: drawActivity, me: drawMe })[sub]();
  }

  // ---- shared: one tap on Follow, from a list or from a master's page
  let busy = false;
  const doFollow = async (m) => {
    if (busy) return; busy = true;
    try {
      if (!me.follower && !(await call('/api/copy/role', { role: 'follower', active: true }))) return;
      const r = await call('/api/copy/follow', { master: m });
      if (r) { if (r.pending) flash('Request sent. You will get a message when they answer.'); load(); }
    } finally { busy = false; }
  };
  const followBtn = (m) => m.you ? '' : m.following ? `<button class="btn" data-unfollow="${m.id}">Following &#10003;</button>`
    : m.requested ? `<button class="btn" data-unfollow="${m.id}">Requested (cancel)</button>`
    : !m.open ? '<button class="btn" disabled>Closed to new followers</button>' : m.full ? '<button class="btn" disabled>Follower limit reached</button>'
    : `<button class="btn" data-follow="${m.id}">${m.approval ? 'Ask to follow' : 'Follow'}</button>`;
  const wireFollow = (root) => {
    root.querySelectorAll('[data-follow]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); doFollow(Number(b.dataset.follow)); });
    root.querySelectorAll('[data-unfollow]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); ask('Unfollow this master?', async () => { if (await call('/api/copy/unfollow', { master: Number(b.dataset.unfollow) })) load(); }); });
    root.querySelectorAll('[data-fav]').forEach((b) => b.onclick = async (e) => { e.stopPropagation(); if (await call('/api/copy/fav', { master: Number(b.dataset.fav), on: b.dataset.on !== '1' })) load(); });
  };

  // ---- first-time setup: a short checklist for new people, hidden once done or dismissed
  function setupCard() {
    if (ls.get('cpySetupHide') === '1') return '';
    const dm = me.demoFirst || { need: 0, done: 0 };
    const steps = [['Link your cTrader account with the trading permission (Me)', me.ctLinked && me.ctScope === 'trading'], ['Switch on the follower role', me.follower], ['Follow a master (start with a demo account)', ctOnly(me.following).length > 0],
      [dm.need ? `Let ${dm.need} copies close on demo (${Math.min(dm.done, dm.need)}/${dm.need}) before going live` : 'Watch a few copies close on demo before going live', dm.need ? dm.done >= dm.need : dm.done >= 1]];
    if (steps.every((s) => s[1])) return '';
    return `<div class="card"><h4>Get started</h4>${steps.map(([t, ok]) => `<p class="small">${ok ? '&#10003;' : '&#9675;'} ${esc(t)}</p>`).join('')}
      <p class="small">Tip: manual mode shows you each trade first; automatic copies by itself. Both start on your demo account.</p><div class="row"><button class="btn" data-hidesetup>Hide</button></div></div>`;
  }

  // ---- Discover: masters with figures, filters and sorting
  function drawDiscover() {
    const body = document.getElementById('cbody'), masters = ctOnly(list.masters);
    body.innerHTML = setupCard() + `<div class="wlsearch"><input id="cq" type="search" placeholder="Search name, style or symbol" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(F.q)}"></div>
      <p class="small">Sort by</p>${pill([['followers', 'Followers'], ['profit', 'Profit'], ['winrate', 'Win rate'], ['risk', 'Calmest'], ['rating', 'Rating'], ['new', 'Newest']], F.sort, 'data-sort')}
      <p class="small">Figures over</p>${pill([[7, '7 days'], [30, '30 days'], [90, '90 days']], F.days, 'data-days')}
      <p class="small">Risk</p>${pill([['', 'Any'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], F.risk, 'data-risk')}
      <div class="pills" style="flex-wrap:wrap"><button data-tog="verified" class="${F.verified ? 'on' : ''}">Verified only</button><button data-tog="fav" class="${F.fav ? 'on' : ''}">&#9733; Starred</button>
        ${['scalping', 'day', 'swing', 'position'].map((s) => `<button data-style="${s}" class="${F.style === s ? 'on' : ''}">${STYLES[s]}</button>`).join('')}</div>` +
      (masters.length ? masters.map((m) => { const st = m.stats || {};
        return `<div class="card" data-open="${m.id}" style="cursor:pointer"><h4>${esc(m.name)}${m.you ? ' <span class="small">(you)</span>' : ''}${st.verified ? ' <span class="up" title="Every trade here was recorded by the app itself">&#10003; verified</span>' : ''}
          <span data-fav="${m.id}" data-on="${m.fav ? '1' : '0'}" style="float:right;cursor:pointer" title="Star">${m.fav ? '&#9733;' : '&#9734;'}</span></h4>
          ${m.headline ? `<p class="small">${esc(m.headline)}</p>` : ''}
          <p class="small">${st.trades ? `<span class="${st.profit >= 0 ? 'up' : 'down'}">${money(st.profit)} USD</span> in ${F.days} days &middot; ${st.winRate}% wins &middot; ${st.trades} trades` : `No closed trades in ${F.days} days`}</p>
          <p class="small">${riskTag(st.riskScore ? { score: st.riskScore, level: st.riskLevel } : null)}${m.rating !== null ? ` &middot; ${stars(m.rating)} (${m.reviews})` : ''}${m.style ? ` &middot; ${STYLES[m.style]}` : ''}</p>
          <p class="small">${m.followers} follower${m.followers === 1 ? '' : 's'} &middot; ${m.feed === 'live' ? 'live' : 'demo'} trades${st.avgLagMs !== null && st.avgLagMs !== undefined ? ` &middot; copied in ~${sec(st.avgLagMs)}` : ''}</p>
          <div class="row">${followBtn(m)}</div></div>`; }).join('') + (list.next ? '<p class="small">Showing the first 25. Narrow the search to see others.</p>' : '')
        : '<p class="mut">No masters match. Change the filters, or be the first: activate the master role under Me.</p>');
    const hide = body.querySelector('[data-hidesetup]'); if (hide) hide.onclick = () => { ls.set('cpySetupHide', '1'); load(); };
    const inp = document.getElementById('cq');
    inp.onkeydown = (e) => { if (e.key === 'Enter') { F.q = inp.value; load(); } };
    inp.onsearch = () => { F.q = inp.value; load(); };
    body.querySelectorAll('[data-sort]').forEach((b) => b.onclick = () => { F.sort = b.dataset.sort; load(); });
    body.querySelectorAll('[data-days]').forEach((b) => b.onclick = () => { F.days = Number(b.dataset.days); load(); });
    body.querySelectorAll('[data-risk]').forEach((b) => b.onclick = () => { F.risk = b.dataset.risk; load(); });
    body.querySelectorAll('[data-tog]').forEach((b) => b.onclick = () => { F[b.dataset.tog] = !F[b.dataset.tog]; load(); });
    body.querySelectorAll('[data-style]').forEach((b) => b.onclick = () => { F.style = F.style === b.dataset.style ? '' : b.dataset.style; load(); });
    body.querySelectorAll('[data-open]').forEach((c) => c.onclick = () => { profId = Number(c.dataset.open); win = 'd' + F.days; load(); });
    wireFollow(body);
  }

  // ---- a master's page
  function curveSvg(pts) {
    if (!pts || pts.length < 2) return '<p class="mut small">The curve appears after a few closed trades.</p>';
    const W = 300, H = 80, vs = pts.map((p) => p.v), lo = Math.min(0, ...vs), hi = Math.max(0, ...vs), span = hi - lo || 1, y = (v) => (H - 6 - ((v - lo) / span) * (H - 12)).toFixed(1);
    const line = pts.map((p, i) => `${((i / (pts.length - 1)) * W).toFixed(1)},${y(p.v)}`).join(' '), up = vs[vs.length - 1] >= 0;
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:80px" role="img" aria-label="Equity curve"><line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="var(--edge)" stroke-dasharray="3 3"/><polyline points="${line}" fill="none" stroke="${up ? 'var(--up)' : 'var(--down)'}" stroke-width="2"/></svg>`;
  }
  function drawProfile() {
    const body = document.getElementById('cbody'), p = prof, st = p.stats ? p.stats[win] : null, i = p.info || {}, r = p.risk || {};
    const wins = [['d7', '7 days'], ['d30', '30 days'], ['d90', '90 days'], ['all', 'All time']];
    body.innerHTML = `<div class="row"><button class="btn" id="pback">&#8592; Back</button><button class="btn" id="pshare">Share</button><button class="btn" data-fav="${p.id}" data-on="${p.fav ? '1' : '0'}">${p.fav ? '&#9733; Starred' : '&#9734; Star'}</button></div>
      <div class="card"><h4>${esc(p.name)}${i.verified ? ' <span class="up">&#10003; verified</span>' : ''}</h4>
        ${p.headline ? `<p class="small">${esc(p.headline)}</p>` : ''}${p.bio ? `<p>${esc(p.bio)}</p>` : ''}
        <p class="small">${p.style ? esc(STYLES[p.style]) + ' &middot; ' : ''}${p.symbols ? esc(p.symbols) + ' &middot; ' : ''}${p.followers} follower${p.followers === 1 ? '' : 's'}${p.maxFollowers ? ` (limit ${p.maxFollowers})` : ''} &middot; shares ${p.feed === 'live' ? 'live' : 'demo'} trades${p.approval ? ' &middot; approves each follower' : ''}</p>
        ${p.rating !== null ? `<p class="small">${stars(p.rating)} from ${p.reviews} review${p.reviews === 1 ? '' : 's'}</p>` : ''}
        <div class="row">${followBtn(p)}${p.following ? `<button class="btn" id="ppause">${p.paused ? 'Resume copying' : 'Pause copying'}</button>` : ''}</div></div>
      <div class="card"><h4>Results</h4>${pill(wins, win, 'data-win')}
        ${st && st.trades ? `<p><span class="${st.profit >= 0 ? 'up' : 'down'}">${money(st.profit)} USD</span> from ${st.trades} closed trade${st.trades === 1 ? '' : 's'}</p>
          <p class="small">Win rate ${st.winRate}% (${st.wins} won, ${st.losses} lost) &middot; average win ${st.avgWin === null ? '-' : money(st.avgWin)} &middot; average loss ${st.avgLoss === null ? '-' : money(st.avgLoss)}</p>
          <p class="small">Best ${money(st.best)} &middot; worst ${money(st.worst)} &middot; deepest dip ${st.maxDrawdown.toFixed(2)} USD &middot; longest losing run ${st.losingStreak}</p>` : '<p class="mut small">No closed trades in this period yet.</p>'}
        ${curveSvg((p.curves || {})[win])}</div>
      <div class="card"><h4>Risk</h4><p>${riskTag(r)}</p>
        <p class="small">${r.score ? `Deepest dip ${r.drawdownPct}% of their balance, worst single loss ${r.worstLossPct}%, longest losing run ${r.losingStreak}. ` : r.needs ? `${r.needs} more closed trade${r.needs === 1 ? '' : 's'} needed. ` : ''}Worked out from the deepest dip of their running total, their worst single loss and their longest losing run. Calm 1 to 3, medium 4 to 6, high 7 to 10.</p>
        <p class="small">${i.verified ? 'Verified: every number here comes from trades this app saw open and close on their account.' : `Not verified yet: ${i.tradesRecorded || 0} of ${i.verifiedAfter || 10} recorded trades. Figures are still real, there are just few of them.`}</p></div>
      ${(() => { const ru = p.rules || {}, any = ru.requireSl !== 'off' || ru.minBalance || ru.recLeverage || ru.maxOpen || ru.maxLot || ru.declaredDdPct || ru.autoPauseDdPct || p.sharingPaused;
        if (!any && !(ru.sharingPaused)) return '';
        const real = r && r.score ? r.drawdownPct : null, kept = ru.declaredDdPct > 0 && real !== null ? (real <= ru.declaredDdPct ? `<span class="up">within it</span>` : `<span class="down">over it</span>`) : '';
        return `<div class="card"><h4>Their promises and rules</h4>${ru.sharingPaused ? `<p class="down">Sharing is paused${ru.sharingWhy ? `: ${esc(ru.sharingWhy)}` : ''}. New trades are not copied until they resume.</p>` : ''}
          ${ru.declaredDdPct ? `<p class="small">Promised drawdown up to ${ru.declaredDdPct}% &middot; so far ${real === null ? 'not enough closed trades to say' : real + '% (' + kept + ')'}</p>` : ''}
          ${ru.minBalance ? `<p class="small">Recommended balance: at least ${ru.minBalance}${me.balance && me.balance < ru.minBalance ? ` <span class="down">(your last known balance, ${Math.round(me.balance)}, is below it)</span>` : ''}</p>` : ''}${ru.recLeverage ? `<p class="small">Recommended leverage: 1:${ru.recLeverage}</p>` : ''}
          ${ru.requireSl !== 'off' ? `<p class="small">Stop loss: ${ru.requireSl === 'block' ? 'every shared trade has one' : 'trades without one are flagged'}</p>` : ''}${ru.maxOpen ? `<p class="small">Shares at most ${ru.maxOpen} open trade${ru.maxOpen === 1 ? '' : 's'}</p>` : ''}${ru.maxLot ? `<p class="small">Shares trades up to ${ru.maxLot} lot</p>` : ''}${ru.autoPauseDdPct ? `<p class="small">Pauses sharing if their balance falls ${ru.autoPauseDdPct}% from its peak</p>` : ''}</div>`; })()}
      <div class=\"card\"><h4>Copying them</h4><p class="small">${i.copiedTrades || 0} copies placed from their trades${i.copiedVolume ? ` &middot; ${i.copiedVolume} units copied in total` : ''}${i.avgLagMs !== null && i.avgLagMs !== undefined ? ` &middot; automatic copies land about ${sec(i.avgLagMs)} after them` : ''}</p>
        ${p.preview ? `<p class="small">${esc(p.preview.text)}</p>` : '<p class="small">Follow them to see what a copy of their usual trade would look like for you.</p>'}</div>
      <div class="card"><h4>Recent trades</h4>${(p.recent || []).length ? p.recent.map((t) => `<p class="small">${esc(t.side)} ${esc(t.symbol)} ${t.open ? '<span class="mut">(open)</span>' : t.profit === null ? '' : `<span class="${t.profit >= 0 ? 'up' : 'down'}">${money(t.profit)}</span>`} &middot; ${t.copies} cop${t.copies === 1 ? 'y' : 'ies'}${t.noSl ? ' <span class="down">(no stop loss)</span>' : ''}${t.note ? `<br><i>&ldquo;${esc(t.note)}&rdquo;</i>` : ''}</p>`).join('') : '<p class="mut small">No trades recorded yet.</p>'}</div>
      <div class="card"><h4>Reviews</h4>${(p.reviewList || []).length ? p.reviewList.map((v) => `<p class="small">${stars(v.stars)} ${esc(v.name)}${v.text ? `: ${esc(v.text)}` : ''}</p>`).join('') : '<p class="mut small">No reviews yet.</p>'}
        ${p.canReview ? `<p class="small">Your review (you have copied this master)</p><div class="pills">${[1, 2, 3, 4, 5].map((n) => `<button data-star="${n}" class="${p.myReview && p.myReview.stars === n ? 'on' : ''}">${n}&#9733;</button>`).join('')}</div>
          <div class="row"><input id="rvt" maxlength="200" placeholder="Say how it went (optional)" value="${esc(p.myReview ? p.myReview.text : '')}" style="flex:1;min-width:0"></div>` : '<p class="small">You can review a master after one of your copies of them has closed.</p>'}</div>`;
    body.querySelector('#pback').onclick = () => { profId = null; prof = null; load(); };
    body.querySelector('#pshare').onclick = () => share(p.shareUrl, p.name);
    body.querySelectorAll('[data-win]').forEach((b) => b.onclick = () => { win = b.dataset.win; drawProfile(); });
    const pb = body.querySelector('#ppause'); if (pb) pb.onclick = async () => { if (await call('/api/copy/pause', { master: p.id, paused: !p.paused })) load(); };
    let stars_ = p.myReview ? p.myReview.stars : 0;
    body.querySelectorAll('[data-star]').forEach((b) => b.onclick = async () => { stars_ = Number(b.dataset.star); const t = body.querySelector('#rvt'); if (await call('/api/copy/review', { master: p.id, stars: stars_, text: t ? t.value : '' })) { flash('Thanks, your review is saved.'); load(); } });
    wireFollow(body);
  }

  // ---- Following: copy settings and safety rules per master
  function drawFollowing() {
    const body = document.getElementById('cbody'), dm = me.demoFirst || { need: 0, done: 0, exempt: false }, liveLocked = !dm.exempt && dm.need > dm.done;
    const fl = ctOnly(me.following);
    const g = me.guard || {}, SES = [['sydney', 'Sydney'], ['tokyo', 'Tokyo'], ['london', 'London'], ['newyork', 'New York']];
    const guardCard = me.follower ? `<div class="card" id="guardcard"><h4>My account protection</h4><p class="small">Applies to every master you copy. All optional and off until you set them.</p>
      <details><summary>Open the protection rules</summary>
        <p class="small"><b>Size and exposure</b></p>
        ${nf('Max total lots per symbol, across all copies (0 = off)', 'data-gk', 'maxLotSymbol', g.maxLotSymbol, '', 110, '0.01')}${nf('Max total lots across all copies (0 = off)', 'data-gk', 'maxTotalLots', g.maxTotalLots, '', 110, '0.01')}${nf('Most open copies on one symbol (0 = off)', 'data-gk', 'maxPerSymbol', g.maxPerSymbol, '', 110, '1')}
        <p class="small"><b>Price</b></p>
        ${nf('Entry-price guard: skip if the market is more than this many pips from the master\'s entry (0 = off)', 'data-gk', 'maxSlipPips', g.maxSlipPips, 'Copies land a moment after the master. Needs a price reading at the time of the copy; if none arrives the trade is skipped.', 110, '0.1')}${nf('Spread filter: skip if the spread is wider than this many pips (0 = off)', 'data-gk', 'maxSpreadPips', g.maxSpreadPips, '', 110, '0.1')}
        <p class="small"><b>Equity and margin</b></p>
        ${nf('Equity drawdown stop: when equity falls this % from its peak (0 = off)', 'data-gk', 'equityStopPct', g.equityStopPct, 'Checked about every 30 seconds while you have copies open. Uses your floating result when your broker reports it; otherwise your balance.', 110, '0.5')}${sf('When it triggers', 'data-gk', 'equityStopAction', g.equityStopAction, [['pause', 'Pause all my follows (open copies stay open)'], ['close', 'Close all my copies and pause']])}
        ${nf('Margin guard: skip new copies when margin level is below this % (0 = off)', 'data-gk', 'minMarginLevel', g.minMarginLevel, 'Margin level = equity / used margin. If your broker\'s margin cannot be read, the copy is skipped.', 110, '1')}${nf('Margin guard: skip when free margin is below this % of equity (0 = off)', 'data-gk', 'minFreeMarginPct', g.minFreeMarginPct, '', 110, '1')}
        ${nf('Leverage cap: skip new copies once your open positions reach this many times your equity (0 = off)', 'data-gk', 'maxLeverage', g.maxLeverage, 'This is effective leverage (position size compared with equity), not the leverage setting of your account.', 110, '0.5')}
        <p class="small"><b>Daily limits</b> (the day is UTC)</p>
        ${nf('Daily loss limit, account money (0 = off)', 'data-gk', 'dailyLoss', g.dailyLoss, 'Stops new copies for the rest of the day. Open copies stay open.')}${nf('Daily profit limit, account money (0 = off)', 'data-gk', 'dailyProfit', g.dailyProfit)}${nf('Most copies opened per day (0 = off)', 'data-gk', 'maxTradesDay', g.maxTradesDay, '', 110, '1')}
        ${nf('Cooldown: after this many losses in a row (0 = off)', 'data-gk', 'cooldownLosses', g.cooldownLosses, '', 110, '1')}${nf('Cooldown length, minutes', 'data-gk', 'cooldownMin', g.cooldownMin, '', 110, '1')}
        <p class="small"><b>Hours</b> (UTC; clock changes are ignored)</p>
        <p class="small">Only copy during these sessions (none selected = any time)</p><div class="pills" style="flex-wrap:wrap">${SES.map(([k, n]) => `<button data-ses="${k}" class="${(g.sessions || []).includes(k) ? 'on' : ''}">${n}</button>`).join('')}</div>
        ${sf('Skip weekends (Friday 21:00 to Sunday 22:00 UTC)', 'data-gk', 'skipWeekends', g.skipWeekends ? '1' : '0', OFFON)}${sf('Close my copies before the weekend', 'data-gk', 'closeBeforeWeekend', g.closeBeforeWeekend ? '1' : '0', OFFON)}${tf('Friday close time (UTC)', 'data-gk', 'weekendCloseUtc', g.weekendCloseUtc, '20:30')}
        ${tf('News times to stay out of (UTC, comma separated)', 'data-gk', 'newsTimes', (g.newsTimes || []).join(', '), '2027-01-15 13:30, 2027-02-05 13:30')}${nf('Minutes either side of a news time', 'data-gk', 'newsBufferMin', g.newsBufferMin, '', 110, '1')}${sf('Close open copies when a news window starts', 'data-gk', 'newsClose', g.newsClose ? '1' : '0', OFFON)}
        <div class="row"><button class="btn" id="gsave">Save protection rules</button></div></details></div>` : '';
    body.innerHTML = guardCard + (fl.length ? `<div class=\"row\"><button class=\"btn\" id=\"pauseall\">${fl.every((f) => f.paused) ? 'Resume all' : 'Pause all'}</button></div>` : '') + (fl.length ? fl.map((f) => `<div class="card" data-m="${f.master}"><h4>${esc(f.name)}${f.paused ? ' <span class="down">(paused)</span>' : ''}</h4>
      <p class="small">${esc(f.headline)}${f.masterActive ? '' : ' (this master is not active right now)'}</p>
      <p class="small">${f.copied ? `${f.copied} closed cop${f.copied === 1 ? 'y' : 'ies'}, net <span class="${f.net >= 0 ? 'up' : 'down'}">${money(f.net)} USD</span>` : 'No closed copies yet.'}</p>
      <div class="row"><button class="btn" data-pause="${f.paused ? 0 : 1}">${f.paused ? 'Resume copying' : 'Pause copying'}</button><button class="btn" data-page>See their page</button></div>
      <p class="small">Copy mode</p><div class="pills"><button data-mode="manual" class="${f.mode === 'manual' ? 'on' : ''}">Manual</button><button data-mode="auto" class="${f.mode === 'auto' ? 'on' : ''}">Automatic</button></div>
      <p class="small">${f.mode === 'auto' ? 'Their trades are copied to your account by themselves. Needs cTrader linked with the trading permission (Me).' : 'You get each trade and choose whether to copy it.'}</p>
      <p class="small">Account</p><div class="pills"><button data-acct="demo" class="${f.account === 'demo' ? 'on' : ''}">Demo</button><button data-acct="live" class="${f.account === 'live' ? 'on' : ''}" ${me.engine === 'live' && !liveLocked ? '' : 'disabled'}>Live</button></div>
      <p class="small">${liveLocked ? `Live unlocks after ${dm.need} closed copies on demo (you have ${dm.done}).` : me.engine === 'live' ? `This master shares ${f.feed} trades.${f.account === 'live' && f.feed !== 'live' ? ' Nothing is copied to your live account until they share live trades.' : ''}` : 'Live copying is not switched on yet, so copies go to your demo account.'}</p>
      <p class="small">Trade size (cTrader)</p><div class="pills"><button data-sizing="proportional" class="${f.sizing === 'proportional' ? 'on' : ''}">Match my account to theirs</button><button data-sizing="multiple" class="${f.sizing === 'multiple' ? 'on' : ''}">Fixed multiple</button></div>
      <p class="small">${f.sizing === 'multiple' ? 'Your size = their size x this multiple.' : 'Your size = their size x (your balance / their balance) x this scale. 1 keeps it exactly proportional.'}</p>
      <div class="row"><input data-scale type="number" inputmode="decimal" min="0.01" max="10" step="0.01" value="${f.scale}" style="width:110px"></div>
      <p class="small">Most copied trades open at once</p><div class="row"><input data-open type="number" inputmode="numeric" min="1" max="20" step="1" value="${f.maxOpen}" style="width:110px"></div>
      <p class="small">Which symbols</p><div class="pills"><button data-symmode="all" class="${f.symbolMode === 'all' ? 'on' : ''}">All</button><button data-symmode="only" class="${f.symbolMode === 'only' ? 'on' : ''}">Only these</button><button data-symmode="skip" class="${f.symbolMode === 'skip' ? 'on' : ''}">Skip these</button></div>
      <div class="row"><input data-symbols placeholder="e.g. EURUSD, XAUUSD" value="${esc((f.symbols || []).join(', '))}" style="flex:1;min-width:0" ${f.symbolMode === 'all' ? 'disabled' : ''}></div>
      <p class="small">Skip their trades bigger than (units, 0 = no limit)</p><div class="row"><input data-skip type="number" inputmode="numeric" min="0" step="1" value="${f.skipAbove}" style="width:140px"></div>
      <p class="small">Stop copying them if my net result with them falls to (USD loss, 0 = off)</p><div class="row"><input data-stoptotal type="number" inputmode="decimal" min="0" step="0.01" value="${f.stopTotal}" style="width:140px"></div>
      <p class="small">Your own choice. When it is reached this follow pauses and you get a message. Resuming starts a fresh count.</p>
      <p class="small">Reverse copy</p><div class="pills"><button data-rev="0" class="${!f.reverse ? 'on' : ''}">Off</button><button data-rev="1" class="${f.reverse ? 'on' : ''}">Reverse</button></div>
      <p class="small">${f.reverse ? 'You take the OPPOSITE side of every trade (they buy, you sell). Their stop loss and take profit are not copied onto it.' : 'Off: you take the same side as them.'}</p>
      <details><summary>Trade size rules (all optional, off unless you set them)</summary>
        ${tf('Fixed lot per symbol (instead of scaling from the master)', 'data-rk', 'fixedLots', Object.entries(f.risk.fixedLots || {}).map(([k, v]) => `${k}=${v}`).join(', '), 'EURUSD=0.05, XAUUSD=0.01', 'A symbol listed here always gets exactly this lot. Other symbols are sized as above.')}
        ${nf('Max lot per trade (0 = off)', 'data-rk', 'maxLot', f.risk.maxLot, 'A hard cap, whatever the scale works out to.', 110, '0.01')}
        ${nf('Risk per trade, % of balance (0 = off)', 'data-rk', 'riskPct', f.risk.riskPct, 'Size is worked out from the stop loss distance, so every trade risks the same amount. Needs a stop loss (theirs or your own below). Works when the pair\'s quote or base currency is your account currency (for example EURUSD or USDJPY on a USD account); other pairs are skipped with a message, so give those a fixed lot.', 110, '0.1')}
        ${sf('If my share is below the smallest size', 'data-rk', 'smallShare', f.risk.smallShare, [['skip', 'Skip the trade'], ['min', 'Round up to the smallest size']])}</details>
      <details><summary>Exit rules (all optional, off unless you set them)</summary>
        ${sf('My stop loss', 'data-rk', 'slMode', f.risk.ownSl.mode, [['off', 'Off'], ['pips', 'Pips'], ['pct', '% of price']])}${nf('Stop loss distance (pips or %)', 'data-rk', 'slValue', f.risk.ownSl.value)}${sf('Replace the master\'s stop loss with mine', 'data-rk', 'slOver', f.risk.ownSl.override ? '1' : '0', OFFON, 'Off: mine is only used when the master has none.')}
        ${sf('My take profit', 'data-rk', 'tpMode', f.risk.ownTp.mode, [['off', 'Off'], ['pips', 'Pips'], ['pct', '% of price'], ['rr', 'Risk:reward ratio']])}${nf('Take profit distance (pips, %, or ratio such as 2)', 'data-rk', 'tpValue', f.risk.ownTp.value)}${sf('Replace the master\'s take profit with mine', 'data-rk', 'tpOver', f.risk.ownTp.override ? '1' : '0', OFFON)}
        ${nf('Trailing stop, pips behind price (0 = off)', 'data-rk', 'trailPips', f.risk.trailPips, 'cTrader trails it on the position itself. While it is on, the master\'s stop loss changes and break-even do not move your stop.', 110, '0.1')}
        ${nf('Break-even: move the stop to entry once this many pips in profit (0 = off)', 'data-rk', 'beAt', f.risk.beAt, 'Needs a live price connection while the trade is open.', 110, '0.1')}${nf('Break-even: pips to lock in past entry', 'data-rk', 'beOffset', f.risk.beOffset, '', 110, '0.1')}
        ${nf('Partial take profit: close part once this many pips in profit (0 = off)', 'data-rk', 'partialPips', f.risk.partialPips, '', 110, '0.1')}${nf('Partial take profit: percent of the trade to close', 'data-rk', 'partialPct', f.risk.partialPct, 'The rest keeps running. If closing that share would leave less than the smallest size, nothing is closed.', 110, '1')}
        ${nf('Close a copy after this many hours (0 = off)', 'data-rk', 'closeAfterHours', f.risk.closeAfterHours, '', 110, '0.5')}
        ${sf('Follow the master\'s stop loss / take profit and their changes', 'data-rk', 'copySlTp', f.risk.copySlTp ? '1' : '0', OFFON)}${sf('Follow the master\'s partial closes', 'data-rk', 'mirrorPartial', f.risk.mirrorPartial ? '1' : '0', OFFON, 'Off: you only close when they close all of it.')}</details>
      <div class=\"row\"><button class=\"btn\" data-save>Save</button><button class=\"btn\" data-unf>Unfollow</button></div></div>`).join('') : '<p class="mut">You are not following anyone yet. Find masters under Discover.</p>');
    const gc = document.getElementById('guardcard');
    if (gc) {
      let ses = [...(g.sessions || [])];
      gc.querySelectorAll('[data-ses]').forEach((b) => b.onclick = () => { const k = b.dataset.ses; ses = ses.includes(k) ? ses.filter((x) => x !== k) : [...ses, k]; b.classList.toggle('on', ses.includes(k)); });
      gc.querySelector('#gsave').onclick = async () => {
        const v = readBox(gc, 'data-gk'); for (const k of ['skipWeekends', 'closeBeforeWeekend', 'newsClose']) v[k] = v[k] === '1';
        if (await call('/api/copy/guard', { guard: { ...v, sessions: ses } })) { flash('Protection rules saved.'); load(); }
      };
    }
    const pa = document.getElementById('pauseall'); if (pa) pa.onclick = async () => { if (await call('/api/copy/pause', { paused: !fl.every((f) => f.paused) })) load(); };
    body.querySelectorAll('.card[data-m]').forEach((card) => {
      const m = Number(card.dataset.m), f = fl.find((x) => x.master === m), save = async (patch, ok) => { if (await call('/api/copy/settings', { master: m, ...patch })) { if (ok) flash(ok); await load(); } };
      card.querySelector('[data-pause]').onclick = async (e) => { if (await call('/api/copy/pause', { master: m, paused: e.target.dataset.pause === '1' })) load(); };
      card.querySelector('[data-page]').onclick = () => { profId = m; sub = 'discover'; load(); };
      card.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => b.dataset.mode === 'auto'
        ? ask('Automatic copying places this master\'s trades on your account without asking. Continue?', () => save({ mode: 'auto' })) : save({ mode: 'manual' }));
      card.querySelectorAll('[data-acct]').forEach((b) => b.onclick = () => b.dataset.acct === 'live'
        ? ask('Live uses real money. Switch this follow to your live account?', () => save({ account: 'live' })) : save({ account: 'demo' }));
      card.querySelectorAll('[data-sizing]').forEach((b) => b.onclick = () => save({ sizing: b.dataset.sizing }));
      card.querySelectorAll('[data-symmode]').forEach((b) => b.onclick = () => save({ symbolMode: b.dataset.symmode }));
      card.querySelectorAll('[data-rev]').forEach((b) => b.onclick = () => b.dataset.rev === '1'
        ? ask('Reverse copy takes the OPPOSITE side of every trade this master makes. If they win you lose, and the other way round. Turn it on?', () => save({ reverse: true })) : save({ reverse: false }));
      card.querySelector('[data-save]').onclick = () => save({ scale: Number(card.querySelector('[data-scale]').value), maxOpen: Number(card.querySelector('[data-open]').value), symbols: card.querySelector('[data-symbols]').value,
        skipAbove: Number(card.querySelector('[data-skip]').value), stopTotal: Number(card.querySelector('[data-stoptotal]').value),
        risk: (() => { const v = readBox(card, 'data-rk'); return { fixedLots: v.fixedLots, maxLot: v.maxLot, riskPct: v.riskPct, smallShare: v.smallShare, ownSl: exitsOf([v.slMode, v.slValue, v.slOver]), ownTp: exitsOf([v.tpMode, v.tpValue, v.tpOver]),
          trailPips: v.trailPips, beAt: v.beAt, beOffset: v.beOffset, partialPips: v.partialPips, partialPct: v.partialPct || 50, closeAfterHours: v.closeAfterHours, copySlTp: v.copySlTp === '1', mirrorPartial: v.mirrorPartial === '1' }; })() }, 'Saved.');
      card.querySelector('[data-unf]').onclick = () => ask('Unfollow this master?', async () => { if (await call('/api/copy/unfollow', { master: m })) load(); });
    });
  }

  // ---- Activity: offers, open copies (with lag and the master's note), recent results with reasons. Refreshes every 5 seconds while open.
  async function drawActivity() {
    const body = document.getElementById('cbody');
    const paint = (a) => {
      if (!body.isConnected) return stopPoll();
      body.innerHTML = `<p class="small">Today's losses on copied trades: ${a.lostToday.toFixed(2)} USD &middot; closed copies: ${a.closed.demo} demo, ${a.closed.live} live</p>
        ${ctOnly(a.open).length || ctOnly(a.offers).length ? '<div class="row"><button class="btn" id="panic">Close all my copies now</button><button class="btn" id="panicp">Close all and pause everything</button></div>' : ''}
        <h4>Offers to copy</h4>${ctOnly(a.offers).length ? ctOnly(a.offers).map((o) => `<div class="card"><h4>${esc(o.masterName)}: ${esc(o.type)} ${esc(o.symbol)}, volume ${o.volume / 100}</h4>
          <p class="small">Ends in ${o.secondsLeft}s</p><div class="row"><button class="btn" data-copy="${esc(o.id)}">Copy</button><button class="btn" data-skip="${esc(o.id)}">Skip</button></div></div>`).join('') : '<p class="mut">No offers right now. Masters you follow in manual mode appear here when they trade.</p>'}
        <h4>Open copied trades</h4>${ctOnly(a.open).length ? ctOnly(a.open).map((c) => `<div class="card"><h4>${esc(c.masterName)}: ${esc(c.type)} ${esc(c.symbol)}${c.reversed ? ' <span class="small">(reversed)</span>' : ''}</h4>
          <p class="small">Volume ${c.volume / 100}, ${esc(c.account)} account${c.lagMs !== null && c.lagMs !== undefined ? `, copied ${sec(c.lagMs)} after them` : ''}${c.state === 'close_failed' ? ' (could not close yet, retrying)' : ''}</p>
          ${c.note ? `<p class="small"><i>${esc(c.masterName)}: &ldquo;${esc(c.note)}&rdquo;</i></p>` : ''}<div class="row"><button class="btn" data-close="${esc(c.key)}">Close now</button></div></div>`).join('') : '<p class="mut">Nothing open.</p>'}
        <h4>Recent</h4>${a.recent.length ? a.recent.map((r) => `<p class="small">${r.state === 'closed' ? `${esc(r.masterName)} ${esc(r.symbol)}: <span class="${r.profit !== null && r.profit < 0 ? 'down' : 'up'}">${r.profit === null ? 'closed' : money(r.profit) + ' USD'}</span> (${esc(r.account)})${r.lagMs !== null && r.lagMs !== undefined ? ` &middot; copied ${sec(r.lagMs)} after them` : ''}`
          : `${esc(r.state === 'failed' ? 'Could not copy' : 'Skipped')} ${esc(r.masterName)} ${esc(r.symbol || '')}: ${esc(r.reason || '')}`}</p>`).join('') : '<p class="mut">No results yet.</p>'}`;
      body.querySelectorAll('[data-copy]').forEach((b) => b.onclick = async () => { b.disabled = true; await call('/api/copy/offer', { offer: b.dataset.copy }); refresh(); });
      body.querySelectorAll('[data-skip]').forEach((b) => b.onclick = async () => { await call('/api/copy/offer', { offer: b.dataset.skip, action: 'skip' }); refresh(); });
      body.querySelectorAll('[data-close]').forEach((b) => b.onclick = async () => { b.disabled = true; await call('/api/copy/close', { copy: b.dataset.close }); refresh(); });
      const panic = (pause) => ask(pause ? 'Close every copied trade now and pause all your follows so nothing new is copied?' : 'Close every copied trade you have open now? Your follows stay active.', async () => {
        const r = await call('/api/copy/closeall', { pause }); if (r) flash(`Closed ${r.closed}${r.failed ? `, ${r.failed} would not close yet (retrying)` : ''}.`); refresh(); });
      const p1 = body.querySelector('#panic'); if (p1) p1.onclick = () => panic(false);
      const p2 = body.querySelector('#panicp'); if (p2) p2.onclick = () => panic(true);
    };
    const refresh = async () => { try { paint(await api('/api/copy/activity')); } catch (e) { if (body.isConnected) body.innerHTML = `<p class="down">${esc(e.message)}</p>`; } };
    await refresh(); stopPoll(); pollT = setInterval(refresh, 5000);
  }

  // ---- Me: accounts, roles, master profile, follow requests, notes on trades, Telegram messages, admin
  function drawMe() {
    const body = document.getElementById('cbody'), mm = me.master;
    const sw = (k, n, on) => `<button data-nt="${k}" class="${on ? 'on' : ''}">${n}: ${on ? 'on' : 'off'}</button>`;
    body.innerHTML = `<div id="ctacct"></div><div id="dacct"></div>
      <div class="card"><h4>Follower</h4>
        <p class="small">${me.follower ? 'Active. You can follow masters and copy their trades.' : 'Switch this on to follow masters and copy their trades.'}</p>
        <div class="row"><button class="btn" id="rf">${me.follower ? 'Switch off' : 'Activate follower role'}</button></div>
        <p class="small">You can be a follower and a master at the same time. Trades this app copies onto your account for you are never copied on to your own followers, so only the trades you place yourself are passed on.</p></div>
      <div class="card"><h4>Master</h4>
        <p class="small">${mm ? `Active. ${mm.followers} follower${mm.followers === 1 ? '' : 's'}. Others can find and follow you.` : 'Switch this on so others can follow you and copy your trades.'}</p>
        <p class="small">Headline shown to others</p><div class="row"><input id="mh" maxlength="80" placeholder="e.g. gold scalper, tight stops" value="${esc(mm ? mm.headline : '')}" style="flex:1;min-width:0"></div>
        <p class="small">About your trading (strategy, hours, risk habits)</p><div class="row"><textarea id="mb" maxlength="200" rows="3" style="flex:1;min-width:0;background:var(--inner);color:var(--fg);border:1px solid var(--edge)">${esc(mm ? mm.bio : '')}</textarea></div>
        <p class="small">Style</p>${pill([['', 'Not set'], ['scalping', 'Scalping'], ['day', 'Day'], ['swing', 'Swing'], ['position', 'Position']], mm ? mm.style : '', 'data-mstyle')}
        <p class="small">Symbols you trade</p><div class="row"><input id="ms" maxlength="60" placeholder="e.g. XAUUSD EURUSD US30" value="${esc(mm ? mm.symbols : '')}" style="flex:1;min-width:0"></div>
        <p class="small">Which of your accounts followers copy</p><div class="pills"><button data-feed="demo" class="${!mm || mm.feed === 'demo' ? 'on' : ''}">Demo trades</button><button data-feed="live" class="${mm && mm.feed === 'live' ? 'on' : ''}">Live trades</button></div>
        <p class="small">Followers</p><div class="pills" style="flex-wrap:wrap"><button data-mopen="1" class="${!mm || mm.open ? 'on' : ''}">Taking new followers</button><button data-mopen="0" class="${mm && !mm.open ? 'on' : ''}">Closed</button>
          <button data-mappr="0" class="${!mm || !mm.approval ? 'on' : ''}">Anyone can follow</button><button data-mappr="1" class="${mm && mm.approval ? 'on' : ''}">I approve each one</button></div>
        <p class="small">Follower limit (0 = no limit)</p><div class="row"><input id="mmax" type="number" inputmode="numeric" min="0" max="10000" step="1" value="${mm ? mm.maxFollowers : 0}" style="width:110px"></div>
        <div class="row"><button class="btn" id="rm">${mm ? 'Save profile' : 'Activate master role'}</button>${mm ? '<button class="btn" id="rmo">Switch off</button>' : ''}${mm ? '<button class="btn" id="rmshare">Share my page</button>' : ''}</div></div>
      ${mm ? `<div class="card" id="rulescard"><h4>My promises and limits</h4>
        ${mm.sharingPaused ? `<p class="down">Sharing is paused${mm.sharingWhy ? `: ${esc(mm.sharingWhy)}` : ''}. Followers are not copying your new trades.</p><div class="row"><button class="btn" id="resume">Resume sharing</button></div>` : '<p class="small">All optional. These are shown on your page so followers can compare what you promised with what happened.</p>'}
        ${sf('Stop loss required', 'data-rl', 'requireSl', mm.rules.requireSl, [['off', 'Off'], ['flag', 'Share it, but tell followers there is no stop loss'], ['block', 'Do not share trades without a stop loss']], 'The stop loss is often set a moment after the trade opens, so the app waits a few seconds before deciding.')}
        ${nf('Smallest follower balance you recommend (0 = not shown)', 'data-rl', 'minBalance', mm.rules.minBalance, 'Shown on your page. It does not block anyone.', 130, '1')}${nf('Leverage you recommend, 1:N (0 = not shown)', 'data-rl', 'recLeverage', mm.rules.recLeverage, '', 110, '1')}
        ${nf('Auto-pause: stop sharing when your balance falls this % from its peak (0 = off)', 'data-rl', 'autoPauseDdPct', mm.rules.autoPauseDdPct, 'Measured on your balance (closed trades). You resume it yourself.', 110, '0.5')}
        ${nf('Most open trades you share (0 = no limit)', 'data-rl', 'maxOpen', mm.rules.maxOpen, 'Trades past this are not shared.', 110, '1')}${nf('Biggest lot you share (0 = no limit)', 'data-rl', 'maxLot', mm.rules.maxLot, '', 110, '0.01')}
        ${nf('Drawdown you promise to stay within, % (0 = not shown)', 'data-rl', 'declaredDdPct', mm.rules.declaredDdPct, 'Shown next to your real deepest dip.', 110, '0.5')}
        <div class="row"><button class="btn" id="rlsave">Save</button></div></div>` : ''}
      ${mm && mm.requests.length ? `<div class="card"><h4>Follow requests</h4>${mm.requests.map((r) => `<div class="row"><span style="flex:1">${esc(r.name)}</span><button class="btn" data-approve="${r.follower}">Approve</button><button class="btn" data-decline="${r.follower}">Decline</button></div>`).join('')}</div>` : ''}
      ${mm ? '<div class="card" id="notesbox"><h4>Notes on my trades</h4><p class="mut small">Loading...</p></div>' : ''}
      <div class="card"><h4>Telegram messages</h4><p class="small">Choose what the bot sends you about copy trading.</p><div class="pills" style="flex-wrap:wrap">
        ${sw('opened', 'Copies opened', me.notify.opened)}${sw('closed', 'Copies closed', me.notify.closed)}${sw('skipped', 'Skipped trades', me.notify.skipped)}${sw('errors', 'Problems', me.notify.errors)}${sw('notes', 'Master notes', me.notify.notes)}${sw('master', 'Followers and requests', me.notify.master)}</div></div>
      ${me.admin ? '<div class="card" id="adminbox"><h4>Admin</h4><p class="mut small">Loading...</p></div>' : ''}`;
    let feed = mm ? mm.feed : 'demo', platform = 'ctrader', style = mm ? mm.style : '', open = mm ? mm.open : true, approval = mm ? mm.approval : false;
    const fields = () => ({ headline: document.getElementById('mh').value, bio: document.getElementById('mb').value, symbols: document.getElementById('ms').value, style, feed, platform, open, approval, maxFollowers: Number(document.getElementById('mmax').value) || 0 });
    body.querySelectorAll('[data-feed]').forEach((b) => b.onclick = () => {
      const pick = () => { feed = b.dataset.feed; body.querySelectorAll('[data-feed]').forEach((x) => x.classList.toggle('on', x === b)); if (mm) role('master', true, fields()); };
      b.dataset.feed === 'live' ? ask('Followers with live accounts will copy the trades you make on your LIVE cTrader account. Continue?', pick) : pick();
    });
    body.querySelectorAll('[data-mstyle]').forEach((b) => b.onclick = () => { style = b.dataset.mstyle; body.querySelectorAll('[data-mstyle]').forEach((x) => x.classList.toggle('on', x === b)); });
    body.querySelectorAll('[data-mopen]').forEach((b) => b.onclick = () => { open = b.dataset.mopen === '1'; body.querySelectorAll('[data-mopen]').forEach((x) => x.classList.toggle('on', x === b)); });
    body.querySelectorAll('[data-mappr]').forEach((b) => b.onclick = () => { approval = b.dataset.mappr === '1'; body.querySelectorAll('[data-mappr]').forEach((x) => x.classList.toggle('on', x === b)); });
    CTraderAcct.mount(document.getElementById('ctacct'));         // cTrader account card (web/ctraderacct.js); hidden when cTrader linking is off
    DerivAcct.mount(document.getElementById('dacct'));            // Deriv account card (web/derivacct.js); hidden when linking is off
    const role = async (r, active, extra) => { if (await call('/api/copy/role', { role: r, active, ...extra })) load(); };
    document.getElementById('rf').onclick = () => me.follower ? ask('Switch off the follower role? Your follows are kept but stop working.', () => role('follower', false)) : role('follower', true);
    document.getElementById('rm').onclick = () => role('master', true, fields());
    const off = document.getElementById('rmo'); if (off) off.onclick = () => ask('Switch off the master role? Followers stay linked but nothing is copied from you.', () => role('master', false));
    const sh = document.getElementById('rmshare'); if (sh) sh.onclick = async () => { try { const p = await api('/api/copy/master?id=' + me.id); share(p.shareUrl, me.name); } catch (e) { flash(e.message); } };
    const rs = document.getElementById('rlsave'); if (rs) rs.onclick = async () => { if (await call('/api/copy/rules', { rules: readBox(document.getElementById('rulescard'), 'data-rl') })) { flash('Saved.'); load(); } };
    const rsm = document.getElementById('resume'); if (rsm) rsm.onclick = async () => { if (await call('/api/copy/rules', { paused: false })) { flash('Sharing resumed.'); load(); } };
    body.querySelectorAll('[data-approve]').forEach((b) => b.onclick = async () => { if (await call('/api/copy/approve', { follower: Number(b.dataset.approve) })) load(); });
    body.querySelectorAll('[data-decline]').forEach((b) => b.onclick = async () => { if (await call('/api/copy/decline', { follower: Number(b.dataset.decline) })) load(); });
    body.querySelectorAll('[data-nt]').forEach((b) => b.onclick = async () => { if (await call('/api/copy/notify', { [b.dataset.nt]: !me.notify[b.dataset.nt] })) load(); });
    if (mm) loadNotes(); if (me.admin) loadAdmin();
  }
  async function loadNotes() {
    const box = document.getElementById('notesbox'); if (!box) return;
    try {
      const p = await api('/api/copy/master?id=' + me.id);
      box.innerHTML = `<h4>Notes on my trades</h4><p class="small">Tell followers why you took a trade. People copying it are sent your note.</p>` + (p.recent.length ? p.recent.slice(0, 5).map((t) => `<div class="row"><span class="small" style="flex:1">${esc(t.side)} ${esc(t.symbol)} ${t.open ? '(open)' : t.profit === null ? '' : money(t.profit)}</span></div>
        <div class="row"><input data-note="${esc(t.id)}" maxlength="140" placeholder="Why this trade?" value="${esc(t.note)}" style="flex:1;min-width:0"><button class="btn" data-savenote="${esc(t.id)}">Post</button></div>`).join('') : '<p class="mut small">Your trades appear here once the app has seen you place one.</p>');
      box.querySelectorAll('[data-savenote]').forEach((b) => b.onclick = async () => { const i = box.querySelector(`[data-note="${b.dataset.savenote}"]`); if (await call('/api/copy/note', { trade: b.dataset.savenote, text: i.value })) flash('Note posted.'); });
    } catch (e) { box.innerHTML = `<h4>Notes on my trades</h4><p class="down small">${esc(e.message)}</p>`; }
  }
  async function loadAdmin() {
    const box = document.getElementById('adminbox'); if (!box) return;
    try {
      const a = await api('/api/copy/admin'), side = (n, v) => `<p class="small"><b>${n}</b>: ${esc(v.mode)} &middot; watching ${v.watchers.length} master${v.watchers.length === 1 ? '' : 's'} (${v.watchers.map((w) => `${esc(w.name)} ${w.connected ? 'connected' : 'NOT connected'}, ${w.open} open`).join('; ') || 'none'}) &middot; ${v.open.length} open cop${v.open.length === 1 ? 'y' : 'ies'} &middot; ${v.pendingOffers} offer(s) waiting</p>`;
      box.innerHTML = `<h4>Admin</h4><p class="small">${a.masters} masters, ${a.followers} followers, ${a.follows} follows (${a.pausedFollows} paused), ${a.pendingRequests} request(s) waiting. Average copy lag ${a.avgLagMs === null ? 'unknown' : sec(a.avgLagMs)}.</p>${side('cTrader', a.ctrader)}${side('Options', a.deriv)}
        ${[...a.ctrader.open, ...a.deriv.open].slice(0, 15).map((c) => `<p class="small">${esc(c.followerName)} copying ${esc(c.masterName)}: ${esc(c.symbol)} (${esc(c.account)}, ${c.ageSec}s${c.state === 'close_failed' ? ', CLOSE FAILED' : ''})</p>`).join('')}
        <h4>Recent problems</h4>${[...a.ctrader.errors, ...a.deriv.errors].sort((x, y) => y.at - x.at).slice(0, 10).map((e) => `<p class="small down">${new Date(e.at).toLocaleTimeString()} ${esc(e.symbol || '')}: ${esc(e.reason || '')}</p>`).join('') || '<p class="mut small">None.</p>'}
        <div class="row"><button class="btn" id="admr">Refresh</button></div>`;
      box.querySelector('#admr').onclick = loadAdmin;
    } catch (e) { box.innerHTML = `<h4>Admin</h4><p class="down small">${esc(e.message)}</p>`; }
  }

  return {
    mount(h) { stopPoll(); host = h; sub = 'discover'; msg = ''; prof = null; profId = pending; pending = null; host.innerHTML = '<p class="mut">Loading...</p>'; load(); },
    openMaster(id) { pending = Number.isInteger(id) ? id : null; },       // a shared link: the next mount opens that master's page
  };
})();
