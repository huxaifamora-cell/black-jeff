// cTrader account card, in Barracks > Copy > Me. One kind of link only: everyone links with the trading permission (to be copied or to copy others).
// A link saved earlier as read-only shows a button to link again with the trading permission. Hides itself when the server has cTrader linking switched off.
// Uses api(), esc() and tg from app.js (called later, so load order does not matter).
const CTraderAcct = (() => {
  let el = null, pending = false, poll = null, want = null, compact = false;      // compact: the short version inside the rank page (CONQUEST)
  const money = (n) => Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const stopPoll = () => { clearInterval(poll); poll = null; };

  function draw(rep) {
    if (!el) return;
    if (!rep || rep.enabled === false) { el.innerHTML = ''; return; }
    const lost = rep.needsRelink ? '<p class="down">cTrader stopped this login (the app may have been removed in your cTrader ID settings). Link again.</p>' : '';
    if (!rep.linked && compact) {
      el.innerHTML = `${lost}<p class="small">Your cTrader account is not linked yet. Link it instead of Deriv, or as well. You sign in on cTrader's own page and give the trading permission.</p>
        <div class="row"><button class="btn" id="ctlink">Link cTrader</button></div>
        ${pending ? '<p class="small">Log in on the cTrader page, then come back here. Your balance loads by itself.</p>' : ''}`;
      el.querySelector('#ctlink').onclick = start;
      return;
    }
    if (!rep.linked) {
      el.innerHTML = `<div class="card"><h4>cTrader account</h4>${lost}
        <p class="small">Link your cTrader account (Deriv cTrader or another cTrader broker). You sign in on cTrader's own page, so this app never sees your password.</p>
        <p class="small">Everyone links with the trading permission, whether you are copied (master) or copy others (follower). It covers both roles.</p>
        <div class="row"><button class="btn" id="ctlink">Link cTrader</button></div>
        ${pending ? '<p class="small">Log in on the cTrader page, then come back here. Your accounts load by themselves.</p>' : ''}</div>`;
      el.querySelector('#ctlink').onclick = start;
      return;
    }
    const rows = (rep.accounts || []).slice().sort((a, b) => Number(b.live) - Number(a.live))
      .map((a) => `<p><b>${a.live ? 'Live' : 'Demo'}</b> <span class="px">${a.balance === undefined ? '-' : money(a.balance) + (a.currency ? ' ' + esc(a.currency) : '')}</span> <span class="small">login ${esc(a.login)}${a.hedged === false ? ' (netting account: cannot copy)' : ''}${a.error ? ' ' + esc(a.error) : ''}</span></p>`).join('');
    const trading = rep.scope === 'trading';
    if (compact) {
      el.innerHTML = `${rep.error ? `<p class="down">${esc(rep.error)}</p>` : ''}${rows || '<p class="small">No cTrader accounts were found on this login.</p>'}
        ${trading ? '' : '<p class="small">This link is an old read-only one. Link again with the trading permission.</p>'}
        <div class="row"><button class="btn" id="ctrefresh">Refresh</button>${trading ? '' : '<button class="btn" id="cttr">Link with trading permission</button>'}<button class="btn" id="ctun">Unlink</button></div>
        <p class="small">Only live accounts in USD count towards your rank. Unlinking here forgets the login; also remove the app in your cTrader ID settings.</p>`;
      el.querySelector('#ctrefresh').onclick = load;
      const upc = el.querySelector('#cttr'); if (upc) upc.onclick = start;
      el.querySelector('#ctun').onclick = () => {
        const go = async () => { try { await api('/api/ctrader/unlink', { method: 'POST', body: '{}' }); } catch { /* shown by load */ } pending = false; load(); };
        tg && tg.showConfirm ? tg.showConfirm('Unlink your cTrader account from this app?', (ok) => ok && go()) : go();
      };
      return;
    }
    el.innerHTML = `<div class="card"><h4>cTrader account</h4>
      ${rep.error ? `<p class="down">${esc(rep.error)}</p>` : ''}${rows || '<p class="small">No cTrader accounts were found on this login.</p>'}
      <p class="small">${trading ? 'Linked with the trading permission: you can copy others, and others can copy you.' : 'This is an old read-only link. Link again with the trading permission to copy others.'}</p>
      <div class="row"><button class="btn" id="ctrefresh">Refresh</button>${trading ? '' : '<button class="btn" id="cttr">Link with trading permission</button>'}<button class="btn" id="ctun">Unlink</button></div>
      <p class="small">Unlinking here forgets the login. Also remove the app in your cTrader ID settings.</p></div>`;
    el.querySelector('#ctrefresh').onclick = load;
    const up = el.querySelector('#cttr'); if (up) up.onclick = start;
    el.querySelector('#ctun').onclick = () => {
      const go = async () => { try { await api('/api/ctrader/unlink', { method: 'POST', body: '{}' }); } catch { /* shown by load */ } pending = false; load(); };
      tg && tg.showConfirm ? tg.showConfirm('Unlink your cTrader account from this app?', (ok) => ok && go()) : go();
    };
  }

  async function load() {
    if (!el || !el.isConnected) return stopPoll();
    try { const rep = await api('/api/ctrader/balances'); if (rep.linked && (!want || rep.scope === 'trading')) { pending = false; want = null; stopPoll(); } if (rep.linked && compact && typeof syncFloor === 'function') syncFloor(); draw(rep); }
    catch { if (el) el.innerHTML = ''; stopPoll(); }
  }

  // cTrader's login opens in the phone's browser. While we wait, look every 5 seconds (for at most 3 minutes) so the card fills in on its own.
  async function start() {
    try {
      const { url } = await api('/api/ctrader/start');
      tg && tg.openLink ? tg.openLink(url) : window.open(url, '_blank');
      pending = true; want = 'trading'; stopPoll();
      const until = Date.now() + 180000;
      poll = setInterval(() => { if (Date.now() > until) { pending = false; want = null; stopPoll(); return; } load(); }, 5000);
      load();
    } catch (e) { if (el) el.insertAdjacentHTML('beforeend', `<p class="down">${esc(e.message)}</p>`); }
  }

  return { mount(host, short = false) { stopPoll(); el = host; compact = !!short; pending = false; want = null; el.innerHTML = ''; load(); } };
})();

// ---------------------------------------------------------------------------------------------------------------------------------------------
// CTLink: link cTrader straight from a warning, without leaving the page.
//  - Any element with the attribute data-ctlink starts the link when tapped (works on every page, also on pages drawn later).
//  - CTLink.offer(message) shows a small bar at the bottom with the warning and a LINK CTRADER button (used by api() in app.js
//    whenever the server says cTrader is not linked / the login ended / the link is read-only).
//  - When the link is done the bar goes away and the window gets a 'ctrader-linked' event, so the open page can load again by itself.
const CTLink = (() => {
  let poll = null, bar = null, waiting = false;
  const needs = (m) => /ctrader/i.test(m) && /\blink/i.test(String(m)) && !/not set up|CTRADER_DATA/i.test(String(m));
  const labelAll = (txt) => document.querySelectorAll('[data-ctlink]').forEach((b) => { b.textContent = txt; });
  const stop = () => { clearInterval(poll); poll = null; waiting = false; labelAll('LINK CTRADER'); };
  const hide = () => { if (bar) { bar.remove(); bar = null; } };

  async function done() {
    stop(); hide();
    const m = 'cTrader linked.';
    if (typeof tg !== 'undefined' && tg && tg.showAlert) tg.showAlert(m);
    window.dispatchEvent(new Event('ctrader-linked'));
  }

  async function start() {
    if (waiting) return;
    try {
      const { url } = await api('/api/ctrader/start');
      tg && tg.openLink ? tg.openLink(url) : window.open(url, '_blank');
    } catch (e) { const m = e.message || 'Could not start the link.'; tg && tg.showAlert ? tg.showAlert(m) : alert(m); return; }
    waiting = true; labelAll('WAITING FOR CTRADER...');
    const until = Date.now() + 180000;
    poll = setInterval(async () => {
      if (Date.now() > until) return stop();
      try { const r = await api('/api/ctrader/balances'); if (r.linked && r.scope === 'trading') done(); } catch { /* keep looking until the time is up */ }
    }, 4000);
  }

  // The bar (one at a time). Not shown for cTrader errors that linking cannot fix.
  function offer(message) {
    if (!needs(message)) return;
    hide();
    bar = document.createElement('div'); bar.className = 'ct-bar'; bar.setAttribute('role', 'alert');
    bar.innerHTML = `<span></span><button class="btn sm" data-ctlink>${waiting ? 'WAITING FOR CTRADER...' : 'LINK CTRADER'}</button><button class="ct-x" aria-label="Close">&times;</button>`;
    bar.firstChild.textContent = message;
    bar.querySelector('.ct-x').onclick = hide;
    document.body.appendChild(bar);
  }

  document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('[data-ctlink]'); if (b) { e.preventDefault(); e.stopPropagation(); start(); } }, true);
  return { start, offer, needs };
})();
