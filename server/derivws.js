// One Deriv WebSocket conversation that stays open: ask() sends a request and resolves with its first answer (matched by req_id);
// later messages of a subscription (same req_id) and anything unsolicited go to onEvent. Used by the demo engine test and, later, the copy engine.
export class WsSession {
  constructor(WS, url, { onEvent } = {}) {
    Object.assign(this, { WS, url, onEvent, ws: null, seq: 0, closed: false });
    this.pending = new Map();
  }
  connect(ms = 10000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { reject(new Error('connection timeout')); this.close(); }, ms);
      try { this.ws = new this.WS(this.url); } catch (e) { clearTimeout(t); return reject(e); }
      this.ws.onopen = () => { clearTimeout(t); resolve(); };
      this.ws.onerror = () => { clearTimeout(t); reject(new Error('connection error')); };
      this.ws.onmessage = (ev) => this.#message(ev);
      this.ws.onclose = () => {
        this.closed = true;
        for (const p of this.pending.values()) { clearTimeout(p.t); p.reject(new Error('connection closed')); }
        this.pending.clear();
      };
    });
  }
  #message(ev) {
    let d; try { d = JSON.parse(String(ev.data)); } catch { return; }
    const p = d && d.req_id != null ? this.pending.get(d.req_id) : null;
    if (p) { this.pending.delete(d.req_id); clearTimeout(p.t); p.resolve(d); }
    else if (this.onEvent) { try { this.onEvent(d); } catch { /* a listener must not break the connection */ } }
  }
  ask(payload, ms = 15000) {
    return new Promise((resolve, reject) => {
      if (this.closed || !this.ws) return reject(new Error('connection closed'));
      const id = ++this.seq;
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error('no answer in time')); }, ms);
      this.pending.set(id, { resolve, reject, t });
      try { this.ws.send(JSON.stringify({ ...payload, req_id: id })); } catch (e) { clearTimeout(t); this.pending.delete(id); reject(e); }
    });
  }
  close() { this.closed = true; try { this.ws && this.ws.close(); } catch { /* already closed */ } }
}
