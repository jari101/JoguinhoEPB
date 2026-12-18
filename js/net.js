// ============================================================
// CAMELIAS FC — Online client (talks to server/server.js)
// ------------------------------------------------------------
// During an online match the SERVER runs the real game. It sends
// a snapshot 20 times a second and we send our controls ~60 times
// a second. Two tricks hide the delay of the internet:
//
//  1. Interpolation (everyone else): we draw the world ~0.1 s in
//     the past and blend between the two snapshots around that
//     moment, so players glide instead of jumping 20 times a second.
//
//  2. Prediction (you): waiting for the server would make your own
//     player feel laggy, so we move it straight away with the SAME
//     movement code the server uses (Engine.movePlayer). When the
//     server's answer arrives we start again from the server's
//     position, replay the controls it hasn't seen yet, and smooth
//     out any small difference (reconciliation).
// ============================================================
const Net = (function () {
  'use strict';
  const Engine = Shared.Engine;
  const { MATCH } = Shared;
  const STORE = 'camelias-online';
  const DELAY = 0.1;             // how far in the past we draw other players (s)
  const SEND_EVERY = 1 / 75;     // controls are sent at most ~75 times a second

  // ── Saved preferences: name, server address, last seat ───
  const prefs = (() => {
    try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; }
  })();
  function savePrefs() {
    try { localStorage.setItem(STORE, JSON.stringify(prefs)); } catch (e) { /* private mode */ }
  }

  // Where is the server? If this page came from our Node server, it's the same address.
  function defaultServer() {
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
    }
    return 'ws://localhost:8080/ws';
  }
  // Accepts "192.168.1.20:8080", "http://host:8080", "wss://host/ws"…
  function normalizeUrl(u) {
    u = String(u || '').trim();
    if (!u) return defaultServer();
    if (/^https?:\/\//i.test(u)) u = u.replace(/^http/i, 'ws');
    if (!/^wss?:\/\//i.test(u)) u = (location.protocol === 'https:' ? 'wss://' : 'ws://') + u;
    if (!/^wss?:\/\/[^/]+\/./i.test(u)) u = u.replace(/\/?$/, '/ws');
    return u;
  }

  // ── Connection ───────────────────────────────────────────
  let ws = null;
  const handlers = {};
  let pingTimer = null;
  let ping = null;

  function on(type, fn) { handlers[type] = fn; }
  function emit(type, msg) { if (handlers[type]) handlers[type](msg); }

  function connect(url) {
    return new Promise((resolve, reject) => {
      if (ws && ws.readyState === 1 && ws._url === url) return resolve();
      close();
      let sock;
      try { sock = new WebSocket(url); } catch (e) { return reject(new Error('That server address is not valid')); }
      sock._url = url;
      const timer = setTimeout(() => { try { sock.close(); } catch (e) {} reject(new Error('The server did not answer')); }, 6000);
      sock.onopen = () => {
        clearTimeout(timer);
        ws = sock;
        ping = null;
        pingTimer = setInterval(() => send({ t: 'ping', c: performance.now() }), 2000);
        send({ t: 'ping', c: performance.now() });
        resolve();
      };
      sock.onerror = () => { clearTimeout(timer); reject(new Error('Could not reach the server')); };
      sock.onclose = ev => {
        clearTimeout(timer);
        if (ws !== sock) return;
        ws = null;
        clearInterval(pingTimer);
        emit('close', ev);
      };
      sock.onmessage = e => {
        let m;
        try { m = JSON.parse(e.data); } catch (err) { return; }
        onMessage(m);
      };
    });
  }

  function close() {
    clearInterval(pingTimer);
    if (ws) { const s = ws; ws = null; try { s.close(); } catch (e) {} }
  }
  function send(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  function onMessage(m) {
    switch (m.t) {
      case 's': receiveSnapshot(m); break;
      case 'pong': ping = Math.round(performance.now() - m.c); break;
      case 'joined':
        prefs.seat = { code: m.code, pid: m.pid, secret: m.secret };
        savePrefs();
        emit('joined', m);
        break;
      case 'start': beginMatch(m); emit('start', m); break;
      case 'left':
        prefs.seat = null;
        savePrefs();
        endMatch();
        emit('left', m);
        break;
      default: emit(m.t, m);
    }
  }

  // ── Match state ──────────────────────────────────────────
  let roster = null, localId = null;
  let buf = [];            // recent snapshots, oldest first
  let latest = null;       // newest snapshot
  let events = [];
  let renderClock = null;  // the (past) moment we are drawing
  let seq = 0, pending = [], sinceSend = 0, unsentDt = 0, queued = [], lastInput = null;
  let pred = null, predOn = false;
  const off = { x: 0, y: 0, z: 0 };   // visual correction, fades out
  let shown = null;                   // where we last drew our own player
  const fakeMatch = { ball: { owner: null }, players: [], clock: 0 };

  function beginMatch(m) {
    roster = m.roster;
    localId = m.you;                 // null = watching only
    buf = []; latest = null; events = []; renderClock = null;
    seq = 0; pending = []; sinceSend = 0; unsentDt = 0; queued = []; lastInput = null;
    pred = null; predOn = false; shown = null;
    off.x = off.y = off.z = 0;
    // The pitch of this match, so our own moves stop at the same fences as on the server
    const g = m.info || Shared.Maps.geometry('campo1', '5v5');
    Object.assign(fakeMatch, { field: g.field, area: g.area, bounds: g.bounds, oneNet: g.oneNet });
    if (localId !== null) {
      const info = roster[localId];
      const ch = Engine.charById(info.charId);
      // A light copy of our player, enough for Engine.movePlayer
      pred = {
        id: localId, team: info.team, slot: info.slot, role: info.role, human: true,
        stats: { ...ch.stats }, speedMult: 1,
        buffs: [{ id: 'net', key: 'speed', mult: 1, time: 1e9 }],
        flags: {}, input: { mx: 0, mz: 0, sprint: false, aimYaw: 0, aimElev: 0.1, charging: false },
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, facing: 0, onGround: true,
        stamina: 100, sprinting: false, state: 'normal', stateT: 0, sentOff: 0, lock: 0, holding: false
      };
    }
  }
  function endMatch() { roster = null; localId = null; buf = []; latest = null; pred = null; }

  function receiveSnapshot(m) {
    const s = m.d;
    if (!s || (latest && s.clock <= latest.clock)) return; // late or repeated
    buf.push(s);
    if (buf.length > 60) buf.shift();
    latest = s;
    if (Array.isArray(m.e)) events.push(...m.e);
    if (pred) reconcile(s, m.ack | 0);
  }

  // Start again from the server's version of us, then replay what it hasn't seen yet.
  function reconcile(s, ack) {
    const sp = s.players[localId];
    if (!sp) return;
    while (pending.length && pending[0].q <= ack) pending.shift();
    Object.assign(pred, {
      x: sp.x, y: sp.y, z: sp.z, vx: sp.vx, vy: sp.vy, vz: sp.vz,
      facing: sp.facing, onGround: sp.og !== false, stamina: sp.stamina,
      state: sp.state, sentOff: sp.sentOff, lock: sp.lock || 0
    });
    pred.buffs[0].mult = sp.spd || 1;
    pred.holding = s.ball.owner === localId && s.ball.held;
    fakeMatch.ball.owner = s.ball.owner;
    // Sliding, diving, on the bench or pulled by an ability: just trust the server.
    const wasOn = predOn;
    predOn = s.phase === 'play' || s.phase === 'goal'
      ? sp.state === 'normal' && sp.sentOff <= 0 && !sp.fx.includes('forcedMove') && !sp.fx.includes('frozen')
      : false;
    if (predOn) {
      for (const p of pending) simulate(p.i, p.dt);
      if (unsentDt > 0 && lastInput) simulate(lastInput, unsentDt);
    }
    if (wasOn && predOn && shown) rebase(pred);
  }

  function simulate(inp, dt) {
    const i = pred.input;
    i.mx = inp.mx; i.mz = inp.mz; i.sprint = inp.sprint;
    i.aimYaw = inp.aimYaw; i.aimElev = inp.aimElev; i.charging = inp.charging;
    let t = dt;
    while (t > 1e-6) {
      const h = Math.min(MATCH.tick, t);
      if (pred.lock > 0) pred.lock = Math.max(0, pred.lock - h);
      Engine.movePlayer(fakeMatch, pred, h);
      t -= h;
    }
  }

  // Keep drawing where we were and let the difference fade away (no visible snap).
  function rebase(base) {
    off.x = shown.x - base.x; off.y = shown.y - base.y; off.z = shown.z - base.z;
    if (Math.hypot(off.x, off.z) > 2.5) off.x = off.y = off.z = 0; // too far: just jump
  }

  // Called every frame with the local controls (force = send right now).
  function tick(dt, input, actions, force) {
    if (localId === null || !latest) return;
    const i = {
      mx: r3(input.mx), mz: r3(input.mz), sprint: !!input.sprint,
      aimYaw: r3(input.aimYaw), aimElev: r3(input.aimElev), charging: !!input.charging
    };
    lastInput = i;
    for (const a of actions) queued.push(a);
    sinceSend += dt;
    unsentDt += dt;
    if (sinceSend >= SEND_EVERY || queued.length || force) {
      sinceSend = 0;
      seq++;
      send({ t: 'in', q: seq, i, a: queued.splice(0, 4) });
      pending.push({ q: seq, i, dt: unsentDt });
      unsentDt = 0;
      if (pending.length > 240) pending.shift();
    }
    if (predOn) simulate(i, dt);
    const k = Math.exp(-10 * dt);
    off.x *= k; off.y *= k; off.z *= k;
  }

  // The snapshot to draw this frame.
  function view(dt) {
    if (!latest) return null;
    const target = latest.clock - DELAY;
    if (renderClock === null || Math.abs(target - renderClock) > 0.5) renderClock = target;
    else renderClock += dt + (target - renderClock) * Math.min(1, dt * 3);

    let a = buf[0], b = buf[buf.length - 1];
    for (let i = buf.length - 1; i > 0; i--) {
      if (buf[i - 1].clock <= renderClock) { a = buf[i - 1]; b = buf[i]; break; }
    }
    const t = b.clock > a.clock ? clamp01((renderClock - a.clock) / (b.clock - a.clock)) : 1;
    const out = Object.assign({}, b);
    out.clock = a.clock + (b.clock - a.clock) * t;
    out.ball = lerpBody(a.ball, b.ball, t, 5);
    out.players = b.players.map((pb, i) => {
      const p = lerpBody(a.players[i], pb, t, 3);
      if (p !== pb) p.facing = lerpAngle(a.players[i].facing, pb.facing, t);
      return p;
    });

    if (localId !== null && pred) {
      // Our own player: newest info, predicted position
      const lp = latest.players[localId];
      const me = Object.assign({}, lp);
      const base = predOn ? pred : out.players[localId];
      if (shown && predOn !== shown.predOn) rebase(base);  // switching modes: no snap
      me.x = base.x + off.x; me.y = Math.max(0, base.y + off.y); me.z = base.z + off.z;
      if (predOn) { me.vx = pred.vx; me.vz = pred.vz; me.vy = pred.vy; me.facing = pred.facing; me.sprinting = pred.sprinting; }
      out.players[localId] = me;
      shown = { x: me.x, y: me.y, z: me.z, predOn };
      // The ball stays at our feet while we dribble
      const lb = latest.ball;
      if (lb.owner === localId) {
        out.ball = Object.assign({}, lb, { x: me.x + (lb.x - lp.x), y: lb.y + (me.y - lp.y), z: me.z + (lb.z - lp.z) });
      }
    }
    while (buf.length > 3 && buf[1].clock < renderClock - 0.25) buf.shift();
    return out;
  }

  function drainEvents() { const e = events; events = []; return e; }

  // ── helpers ──────────────────────────────────────────────
  function r3(v) { return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0; }
  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function lerpBody(a, b, t, maxJump) {
    if (!a || Math.hypot(b.x - a.x, b.z - a.z) > maxJump) return b; // teleport (kick-off, bench…)
    return Object.assign({}, b, {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t
    });
  }
  function lerpAngle(a, b, t) {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return a + d * t;
  }

  return {
    prefs, savePrefs, defaultServer, normalizeUrl,
    connect, close, send, on, tick, view, drainEvents,
    get connected() { return !!(ws && ws.readyState === 1); },
    get ping() { return ping; },
    get roster() { return roster; },
    get localId() { return localId; },
    get hasSnapshot() { return !!latest; }
  };
})();
