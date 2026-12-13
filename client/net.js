// Network links: WebSocket (multiplayer) or Local (in-browser world, single player).
import { World } from '../shared/sim.js';
import { NET } from '../shared/constants.js';

export class NetLink {
  constructor(url, name, onMsg, onClose) {
    this.online = true;
    this.ws = new WebSocket(url);
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = () => { this.ws.send(JSON.stringify({ type: 'hello', name })); res(); };
      this.ws.onerror = () => rej(new Error('connection failed'));
      setTimeout(() => rej(new Error('timeout')), 4000);
    });
    this.ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
    this.ws.onclose = () => onClose && onClose();
  }
  send(m) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  update() {}
}

export class LocalLink {
  constructor(map, name, onMsg) {
    this.online = false;
    this.queue = [];
    this.world = new World(map, { seed: (Math.random() * 1e9) | 0, bots: 3, fragLimit: 10, send: (pid, m) => { if (pid === 1) this.queue.push(m); } });
    this.world.addPlayer(1, name);
    this.acc = 0; this.tickN = 0;
    this.onMsg = onMsg;
    this.ready = Promise.resolve();
  }
  send(m) { this.world.handle(1, JSON.parse(JSON.stringify(m))); }
  update(dt) {
    this.acc += Math.min(dt, 0.2);
    while (this.acc >= NET.TICK) {
      this.acc -= NET.TICK; this.tickN++;
      this.world.tick(NET.TICK);
      if (this.tickN % NET.SNAP_EVERY === 0) { const s = this.world.snapshotFor(1); if (s) this.queue.push(s); }
      this.world.flushEvents();
    }
    const q = this.queue; this.queue = [];
    for (const m of q) this.onMsg(m);
  }
}
