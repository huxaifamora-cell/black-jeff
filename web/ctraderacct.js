// cTrader account card, in Barracks > Copy > Me. Link cTrader with just the permission you need: read-only to be copied (a master is only watched), or
// with the trading permission to copy others (copies are placed on your account). Hides itself when the server has cTrader linking switched off.
// Uses api(), esc() and tg from app.js (called later, so load order does not matter).
const CTraderAcct = (() => {
  let el = null, pending = false, poll = null, want = null, compact = false;      // compact: the short version inside the rank page (CONQUEST), read-only link only
  const money = (n) => Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const stopPoll = () => { clearInterval(poll); poll = null; };

  function draw(rep) {
    if (!el) return;
    if (!rep || rep.enabled === false) { el.innerHTML = ''; return; }
    if (!rep.linked && compact) {
      el.innerHTML = `<p class="small">Your cTrader account is not linked yet. Link it instead of Deriv, or as well: the app only reads your balance.</p>
        <div class="row"><button class="btn" id="ctro">Link cTrader (read-only)</button></div>
        ${pending ? '<p class="small">Log in on the cTrader page, then come back here. Your balance loads by itself.</p>' : ''}`;
      el.querySelector('#ctro').onclick = () => start('accounts');
      return;
    }
    if (!rep.linked) {
      el.innerHTML = `<div class="card"><h4>cTrader account</h4>
        <p class="small">Link your cTrader account (Deriv cTrader or another cTrader broker). You sign in on cTrader's own page, so this app never sees your password.</p>
        <p class="small"><b>To be copied (a master):</b> link read-only. The app can only look, never trade.<br><b>To copy others (a follower):</b> link with the trading permission. Copies are placed on your account.<br><b>Both?</b> Link with the trading permission: it covers both.</p>
        <div class="row"><button class="btn" id="ctro">Link read-only (be copied)</button><button class="btn" id="cttr">Link with trading (copy others)</button></div>
        ${pending ? '<p class="small">Log in on the cTrader page, then come back here. Your accounts load by themselves.</p>' : ''}</div>`;
      el.querySelector('#ctro').onclick = () => start('accounts');
      el.querySelector('#cttr').onclick = () => start('trading');
      return;
    }
    const rows = (rep.accounts || []).slice().sort((a, b) => Number(b.live) - Number(a.live))
      .map((a) => `<p><b>${a.live ? 'Live' : 'Demo'}</b> <span class="px">${a.balance === undefined ? '-' : money(a.balance) + (a.currency ? ' ' + esc(a.currency) : '')}</span> <span class="small">login ${esc(a.login)}${a.hedged === false ? ' (netting account: cannot copy)' : ''}${a.error ? ' ' + esc(a.error) : ''}</span></p>`).join('');
    const trading = rep.scope === 'trading';
    if (compact) {
      el.innerHTML = `${rep.error ? `<p class="down">${esc(rep.error)}</p>` : ''}${rows || '<p class="small">No cTrader accounts were found on this login.</p>'}
        <div class="row"><button class="btn" id="ctrefresh">Refresh</button><button class="btn" id="ctun">Unlink</button></div>
        <p class="small">Only live accounts in USD count towards your rank. Unlinking here forgets the login; also remove the app in your cTrader ID settings.</p>`;
      el.querySelector('#ctrefresh').onclick = load;
      el.querySelector('#ctun').onclick = () => {
        const go = async () => { try { await api('/api/ctrader/unlink', { method: 'POST', body: '{}' }); } catch { /* shown by load */ } pending = false; load(); };
        tg && tg.showConfirm ? tg.showConfirm('Unlink your cTrader account from this app?', (ok) => ok && go()) : go();
      };
      return;
    }
    el.innerHTML = `<div class="card"><h4>cTrader account</h4>
      ${rep.error ? `<p class="down">${esc(rep.error)}</p>` : ''}${rows || '<p class="small">No cTrader accounts were found on this login.</p>'}
      <p class="small">${trading ? 'Linked with the trading permission: you can copy others, and others can copy you.' : 'Linked read-only: others can copy you. To copy others, link again with the trading permission.'}</p>
      <div class="row"><button class="btn" id="ctrefresh">Refresh</button>${trading ? '' : '<button class="btn" id="cttr">Allow trading (copy others)</button>'}<button class="btn" id="ctun">Unlink</button></div>
      <p class="small">Unlinking here forgets the login. Also remove the app in your cTrader ID settings.</p></div>`;
    el.querySelector('#ctrefresh').onclick = load;
    const up = el.querySelector('#cttr'); if (up) up.onclick = () => start('trading');
    el.querySelector('#ctun').onclick = () => {
      const go = async () => { try { await api('/api/ctrader/unlink', { method: 'POST', body: '{}' }); } catch { /* shown by load */ } pending = false; load(); };
      tg && tg.showConfirm ? tg.showConfirm('Unlink your cTrader account from this app?', (ok) => ok && go()) : go();
    };
  }

  async function load() {
    if (!el || !el.isConnected) return stopPoll();
    try { const rep = await api('/api/ctrader/balances'); if (rep.linked && (!want || rep.scope === want)) { pending = false; want = null; stopPoll(); } if (rep.linked && compact && typeof syncFloor === 'function') syncFloor(); draw(rep); }
    catch { if (el) el.innerHTML = ''; stopPoll(); }
  }

  // cTrader's login opens in the phone's browser. While we wait, look every 5 seconds (for at most 3 minutes) so the card fills in on its own.
  async function start(scope) {
    try {
      const { url } = await api('/api/ctrader/start?scope=' + encodeURIComponent(scope));
      tg && tg.openLink ? tg.openLink(url) : window.open(url, '_blank');
      pending = true; want = scope; stopPoll();
      const until = Date.now() + 180000;
      poll = setInterval(() => { if (Date.now() > until) { pending = false; want = null; stopPoll(); return; } load(); }, 5000);
      load();
    } catch (e) { if (el) el.insertAdjacentHTML('beforeend', `<p class="down">${esc(e.message)}</p>`); }
  }

  return { mount(host, short = false) { stopPoll(); el = host; compact = !!short; pending = false; want = null; el.innerHTML = ''; load(); } };
})();
