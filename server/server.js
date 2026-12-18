// ============================================================
// CAMELIAS FC — Online server
// ------------------------------------------------------------
//   npm install
//   npm start                 → http://localhost:8080
//
// One Node process does two jobs:
//   1. Serves the game files (index.html, css/, js/, shared/).
//   2. Runs online matches over WebSocket (path /ws).
//
// The server is AUTHORITATIVE: it runs the real match with the
// same shared/engine.js the browser uses offline. Players only
// send their controls ("I'm pressing W and aiming here"); the
// server decides what actually happens and sends everybody a
// snapshot 20 times a second. Nobody can cheat by editing their
// own browser, and empty slots are filled with bots.
//
// Environment variables (all optional):
//   PORT=8080                 port to listen on
//   HOST=0.0.0.0              network interface
//   ALLOWED_ORIGINS=https://my-game.vercel.app,https://other.site
//                             only accept sockets from these pages
// ============================================================
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const Engine = require('../shared/engine.js');
const Maps = require('../shared/maps.js');
const LK = require('../shared/locker.js');
const { MATCH } = require('../shared/constants.js');
const { CHARACTERS: CHARS } = require('../shared/characters.js');

const PORT = +process.env.PORT || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const ROOT = path.resolve(__dirname, '..');

const LIMITS = {
  rooms: 100,            // rooms on this server
  perRoom: Maps.MAX_PLAYERS,   // humans per room (up to 10 a side)
  perTeam: Maps.MAX_PLAYERS / 2,
  msgPerSec: 120,        // a client sends ~60 inputs per second
  maxPayload: 4096,      // bytes per message
  emptyGameGrace: 60000  // keep a match alive this long after everyone left (to reconnect)
};
const SNAPSHOT_EVERY = 3;              // 60 steps/s ÷ 3 = 20 snapshots/s
const HALF_OPTIONS = [180, 300, 600, 900];
const SKILL_OPTIONS = [0.86, 0.96, 1.05];

// ============================================================
// 1) STATIC FILES
// ============================================================
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};
// Only these folders are public: never server/, node_modules/ or .git/
const PUBLIC_DIRS = ['css', 'js', 'shared', 'assets'];
// Local copy of Three.js, used when the CDN can't be reached (LAN party without internet)
const THREE_FILE = (() => {
  try { return require.resolve('three/build/three.min.js'); } catch (e) { return null; }
})();

function serveStatic(req, res) {
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
  catch (e) { return send(res, 400, 'Bad request'); }

  if (urlPath === '/health') {
    return send(res, 200, JSON.stringify({ ok: true, rooms: rooms.size, players: countPlayers() }), MIME['.json']);
  }
  if (urlPath === '/vendor/three.min.js') {
    if (!THREE_FILE) return send(res, 404, 'Run npm install to get the local copy of three.js');
    return streamFile(res, THREE_FILE, MIME['.js']);
  }
  if (urlPath === '/' || urlPath === '/index.html') return streamFile(res, path.join(ROOT, 'index.html'), MIME['.html']);

  const file = path.resolve(ROOT, '.' + path.posix.normalize(urlPath));
  const rel = path.relative(ROOT, file);
  const top = rel.split(path.sep)[0];
  const ext = path.extname(file).toLowerCase();
  // Stay inside the project, inside a public folder, and only known file types.
  if (rel.startsWith('..') || path.isAbsolute(rel) || !PUBLIC_DIRS.includes(top) || !MIME[ext]) {
    return send(res, 404, 'Not found');
  }
  streamFile(res, file, MIME[ext]);
}

function streamFile(res, file, type) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found');
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(file).pipe(res);
  });
}

function send(res, code, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}

// ============================================================
// 2) ROOMS
// ============================================================
const rooms = new Map();            // code → Room
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O (look like 1 and 0)

function newCode() {
  for (let tries = 0; tries < 50; tries++) {
    let code = '';
    for (let i = 0; i < 4; i++) code += CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)];
    if (!rooms.has(code)) return code;
  }
  return null;
}

function cleanName(name) {
  const s = String(name || '').replace(/[\u0000-\u001f\u007f<>&"'`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
  return s || 'Player';
}

function countPlayers() {
  let n = 0;
  for (const r of rooms.values()) n += r.clients.size;
  return n;
}

class Room {
  constructor(code) {
    this.code = code;
    this.clients = new Map();   // pid → Client
    this.nextPid = 1;
    this.hostPid = null;
    this.state = 'lobby';       // lobby | locker | game
    this.locker = null;         // the vote before the match (state 'locker')
    this.opts = { halfDuration: 300, botSkill: 0.96, mode: '5v5', fillBots: true };
    this.match = null;
    this.timer = null;
    this.emptySince = null;
  }

  // ── Lobby ────────────────────────────────────────────────
  add(client, name) {
    client.pid = this.nextPid++;
    client.room = this;
    client.name = cleanName(name);
    // Join the team with fewer humans
    const n0 = this.teamCount(0), n1 = this.teamCount(1);
    client.team = n0 <= n1 ? 0 : 1;
    client.charId = null;
    client.ready = false;
    client.playerId = null;     // id inside the running match (if playing)
    client.lastSeq = 0;
    this.clients.set(client.pid, client);
    if (this.hostPid === null) this.hostPid = client.pid;
    this.emptySince = null;
  }

  // keepSeat = the connection dropped (they may come back); false = they left on purpose.
  remove(client, keepSeat) {
    const playing = this.state === 'game' && client.playerId !== null && this.match;
    const inLocker = this.state === 'locker' && client.inLocker;
    if (playing) this.toBot(client);            // a bot takes over their player
    if ((playing || inLocker) && keepSeat) client.ws = null;  // seat stays theirs until the match ends
    else {
      this.clients.delete(client.pid);
      if (inLocker) this.lockerForget(client);
    }
    if (this.state === 'lobby' && !this.clients.size) return this.close();
    if (this.hostPid === client.pid || !this.clients.has(this.hostPid) || !this.isConnected(this.hostPid)) {
      const next = [...this.clients.values()].find(c => c.ws);
      this.hostPid = next ? next.pid : null;
    }
    if (!this.connectedCount()) this.emptySince = Date.now();
    this.broadcastLobby();
  }

  isConnected(pid) { const c = this.clients.get(pid); return !!(c && c.ws); }
  connectedCount() { let n = 0; for (const c of this.clients.values()) if (c.ws) n++; return n; }
  teamCount(team) { let n = 0; for (const c of this.clients.values()) if (c.team === team) n++; return n; }
  charTaken(charId, team, exceptPid) {
    for (const c of this.clients.values()) if (c.pid !== exceptPid && c.team === team && c.charId === charId) return true;
    return false;
  }

  lobbyState(forClient) {
    return {
      t: 'lobby',
      code: this.code,
      you: forClient.pid,
      host: this.hostPid,
      state: this.state,
      opts: this.opts,
      players: [...this.clients.values()].map(c => ({
        pid: c.pid, name: c.name, team: c.team, charId: c.charId, ready: c.ready,
        online: !!c.ws, playing: c.playerId !== null || !!c.inLocker
      }))
    };
  }

  broadcastLobby() {
    for (const c of this.clients.values()) if (c.ws) sendJson(c.ws, this.lobbyState(c));
  }

  // ── Locker room ──────────────────────────────────────────
  // The host pressed Start: both teams go to their locker rooms
  // (30 s, or 8 s if you're alone) to vote for a captain and a
  // game mode. Then the result is shown and the match starts.
  start() {
    if (this.state !== 'lobby') return 'The match already started';
    const players = [...this.clients.values()].filter(c => c.ws);
    if (!players.length) return 'Nobody to play';
    // Anyone who didn't pick gets a free character.
    for (const c of players) {
      if (c.charId) continue;
      const free = CHARS.filter(ch => ch.unlocked && !this.charTaken(ch.id, c.team, c.pid));
      c.charId = (free[Math.floor(Math.random() * free.length)] || CHARS[0]).id;
    }
    const n = [0, 1].map(t => players.filter(c => c.team === t).length);
    const choices = LK.modeChoices(n[0], n[1]);
    const def = choices.includes(this.opts.mode) ? this.opts.mode : choices[0];
    const solo = players.length === 1;
    const duration = solo ? LK.TIME.solo : LK.TIME.vote;
    this.locker = {
      endsAt: Date.now() + duration * 1000, solo, choices, def,
      votes: [{}, {}],          // per team: voterPid → { cand: pid, t }
      modeVotes: {},            // voterPid → { cand: modeId, t }
      pos: new Map(),           // pid → [x, z, yaw]
      ready: new Set(),
      bots: [0, 1].map(t => this.lockerBots(t, players, def)),
      done: false
    };
    players.forEach(c => {
      c.inLocker = true;
      const mates = players.filter(o => o.team === c.team);
      const sp = LK.spawn(mates.indexOf(c));
      this.locker.pos.set(c.pid, [sp.x, sp.z, sp.yaw]);
    });
    this.state = 'locker';
    for (const c of players) this.sendLocker(c);
    this.timer = setInterval(() => this.lockerTick(), 100);
    this.broadcastLobby();
    log(`room ${this.code}: locker room (${players.length} human${players.length > 1 ? 's' : ''}, modes ${choices.join('/')})`);
    return null;
  }

  // Characters for the bots sitting on the benches (just decoration)
  lockerBots(team, players, mode) {
    const humans = players.filter(c => c.team === team);
    const gm = Maps.MODES[mode];
    const want = Math.max(0, Math.min(6, (gm ? gm.size : 5) - humans.length));
    if (!this.opts.fillBots) return [];
    const free = CHARS.filter(ch => ch.unlocked && !humans.some(c => c.charId === ch.id));
    return free.sort(() => Math.random() - 0.5).slice(0, want).map(ch => ch.id);
  }

  lockerPeople(team) {
    return [...this.clients.values()].filter(c => c.inLocker && c.team === team).map(c => {
      const ch = CHARS.find(x => x.id === c.charId);
      return { id: c.pid, name: c.name, charId: c.charId, role: ch ? ch.role : 'MID', human: true };
    });
  }

  sendLocker(c) {
    const L = this.locker;
    sendJson(c.ws, {
      t: 'locker', team: c.team, you: c.pid, people: this.lockerPeople(c.team), bots: L.bots[c.team],
      left: Math.max(0, (L.endsAt - Date.now()) / 1000), solo: L.solo,
      choices: L.choices.length > 1 ? L.choices : null, def: L.def
    });
  }

  // Somebody left the locker room for good: their votes go with them.
  lockerForget(client) {
    const L = this.locker;
    if (!L) return;
    for (const v of L.votes) {
      delete v[client.pid];
      for (const k in v) if (v[k].cand === client.pid) delete v[k];
    }
    delete L.modeVotes[client.pid];
    L.pos.delete(client.pid);
    L.ready.delete(client.pid);
  }

  lockerHumans() { return [...this.clients.values()].filter(c => c.inLocker && c.ws); }

  lockerTick() {
    const L = this.locker;
    if (!L || L.done) return;
    const left = Math.max(0, (L.endsAt - Date.now()) / 1000);
    const here = this.lockerHumans();
    if (!here.length) {
      if (this.emptySince && Date.now() - this.emptySince > LIMITS.emptyGameGrace) return this.close();
      if (left > 0) return;
    }
    const mv = LK.tally(L.modeVotes);
    for (const c of here) {
      const team = c.team;
      const pos = [];
      for (const o of here) if (o.team === team && o.pid !== c.pid && L.pos.has(o.pid)) pos.push([o.pid, ...L.pos.get(o.pid)]);
      const my = L.votes[team][c.pid], mm = L.modeVotes[c.pid];
      sendJson(c.ws, {
        t: 'lk', left: +left.toFixed(2), v: LK.tally(L.votes[team]), mv,
        my: my ? my.cand : null, mm: mm ? mm.cand : null, pos,
        rdy: here.filter(o => L.ready.has(o.pid)).length, tot: here.length
      });
    }
    const allReady = here.length > 0 && here.every(c => L.ready.has(c.pid));
    if (left <= 0 || allReady) this.lockerEnd();
  }

  lockerEnd() {
    const L = this.locker;
    L.done = true;
    clearInterval(this.timer);
    this.timer = null;
    const captains = {}, capPid = {};
    for (const team of [0, 1]) {
      const cands = [...this.clients.values()].filter(c => c.inLocker && c.ws && c.team === team).map(c => c.pid);
      const pid = LK.pickWinner(L.votes[team], cands, Math.random);
      if (pid !== null) { captains[team] = 'p' + pid; capPid[team] = pid; }
    }
    const mode = LK.pickWinner(L.modeVotes, L.choices, Math.random, L.def);
    for (const c of this.lockerHumans()) {
      sendJson(c.ws, { t: 'lkend', captain: capPid[c.team] === undefined ? null : capPid[c.team], mode });
    }
    log(`room ${this.code}: captains ${JSON.stringify(capPid)}, mode ${mode}`);
    // Let everybody watch the board for a moment, then kick off.
    this.revealTimer = setTimeout(() => {
      this.revealTimer = null;
      if (this.state === 'locker') this.startMatch(mode, captains);
    }, LK.TIME.reveal * 1000 + 300);
  }

  // ── Match ────────────────────────────────────────────────
  startMatch(mode, captains) {
    const players = [...this.clients.values()].filter(c => c.ws && c.inLocker);
    for (const c of this.clients.values()) c.inLocker = false;
    this.locker = null;
    if (!players.length) { this.state = 'lobby'; return this.backToLobby(); }
    // The server spins the wheel: which pitch (and for the 1º campo, the
    // renovated or the old one) and what time of day.
    this.match = Engine.createMatch({
      humans: players.map(c => ({ key: 'p' + c.pid, name: c.name, charId: c.charId, team: c.team })),
      halfDuration: this.opts.halfDuration,
      botSkill: this.opts.botSkill,
      mode,
      fillBots: this.opts.fillBots,
      captains,
      venue: Maps.pickVenue(Math.random)
    });
    this.info = Engine.matchInfo(this.match);
    for (const c of players) {
      const p = Engine.playerByKey(this.match, 'p' + c.pid);
      c.playerId = p ? p.id : null;   // null = didn't fit (team full): watches as a spectator
      c.lastSeq = 0;
    }
    this.state = 'game';
    this.endAt = null;
    this.events = [];
    this.steps = 0;
    const roster = Engine.roster(this.match);
    for (const c of players) {
      sendJson(c.ws, { t: 'start', roster, you: c.playerId, opts: this.opts, code: this.code, info: this.info });
    }
    this.last = performance.now();
    this.acc = 0;
    this.timer = setInterval(() => this.tick(), 1000 / 60);
    this.broadcastLobby();
    log(`room ${this.code}: ${mode} at ${Maps.venueName(this.info.venue)} (${players.length} human${players.length > 1 ? 's' : ''})`);
  }

  tick() {
    const m = this.match;
    if (!m) return;
    const now = performance.now();
    this.acc += Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    let steps = 0;
    while (this.acc >= MATCH.tick && steps < 8) {
      Engine.step(m, MATCH.tick);
      this.acc -= MATCH.tick;
      steps++;
      this.steps++;
      const ev = Engine.drainEvents(m);
      if (ev.length) this.events.push(...ev);
      if (this.steps % SNAPSHOT_EVERY === 0) this.broadcastSnapshot();
    }
    // Someone's controls stopped arriving (tab in background, bad Wi-Fi): stop their player.
    if (this.steps % 30 === 0) {
      const wall = Date.now();
      for (const c of this.clients.values()) {
        if (c.ws && c.playerId !== null && wall - (c.lastInputAt || 0) > 1500) {
          Engine.setInput(m, c.playerId, { mx: 0, mz: 0, sprint: false, charging: false });
        }
      }
    }
    // Full time: the trophy ceremony, then the result screen, then back to the lobby
    if (m.phase === 'fulltime' && !this.endAt) this.endAt = now + (MATCH.ceremony + 6) * 1000;
    if (this.endAt && now > this.endAt) this.backToLobby();
    else if (this.emptySince && Date.now() - this.emptySince > LIMITS.emptyGameGrace) this.close();
  }

  broadcastSnapshot() {
    // Serialise once, then wrap per client with the last input it acknowledged.
    const body = JSON.stringify(Engine.snapshot(this.match));
    const ev = JSON.stringify(this.events);
    this.events = [];
    for (const c of this.clients.values()) {
      if (!c.ws || c.ws.readyState !== 1) continue;
      if (c.ws.bufferedAmount > 256 * 1024) continue; // slow connection: skip a frame instead of piling up
      c.ws.send(`{"t":"s","ack":${c.lastSeq},"d":${body},"e":${ev}}`);
    }
  }

  toBot(client) {
    const p = this.match && this.match.players[client.playerId];
    if (!p) return;
    p.human = false;
    p.speedMult = this.match.botSkill;
    p.input.mx = p.input.mz = 0;
    p.input.sprint = p.input.charging = false;
    p.actions.length = 0;
  }
  toHuman(client) {
    const p = this.match && this.match.players[client.playerId];
    if (!p) return;
    p.human = true;
    p.speedMult = 1;
  }

  backToLobby() {
    clearInterval(this.timer);
    this.timer = null;
    this.match = null;
    this.locker = null;
    this.state = 'lobby';
    // People who left during the match are gone now.
    for (const c of [...this.clients.values()]) {
      if (!c.ws) this.clients.delete(c.pid);
      else { c.playerId = null; c.ready = false; c.inLocker = false; }
    }
    if (!this.clients.has(this.hostPid)) {
      const next = this.clients.values().next().value;
      this.hostPid = next ? next.pid : null;
    }
    if (!this.clients.size) return this.close();
    this.broadcastLobby();
  }

  close() {
    clearInterval(this.timer);
    this.timer = null;
    clearTimeout(this.revealTimer);
    for (const c of this.clients.values()) if (c.ws) sendJson(c.ws, { t: 'left', reason: 'Room closed' });
    rooms.delete(this.code);
    log(`room ${this.code}: closed`);
  }
}

// ============================================================
// 3) WEBSOCKET
// ============================================================
const server = http.createServer(serveStatic);
const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: LIMITS.maxPayload,
  perMessageDeflate: { threshold: 512, zlibDeflateOptions: { level: 3 } },
  verifyClient: info => !ORIGINS.length || ORIGINS.includes(info.origin)
});

function sendJson(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function fail(client, msg) { sendJson(client.ws, { t: 'error', msg }); }

wss.on('connection', ws => {
  let client = { ws, room: null, pid: null, alive: true, msgs: 0, msgWindow: Date.now(), secret: null };
  ws._client = client;
  ws.on('pong', () => { if (ws._client) ws._client.alive = true; });

  ws.on('message', (data, isBinary) => {
    // Flood protection: count messages per second.
    const now = Date.now();
    if (now - client.msgWindow > 1000) { client.msgWindow = now; client.msgs = 0; }
    if (++client.msgs > LIMITS.msgPerSec) {
      if (client.msgs > LIMITS.msgPerSec * 5) ws.terminate();
      return;
    }
    if (isBinary) return;
    let msg;
    try { msg = JSON.parse(data.toString()); } catch (e) { return; }
    if (!msg || typeof msg.t !== 'string') return;
    try { client = handle(client, msg) || client; }
    catch (e) { log('error handling message:', e && e.stack || e); }
  });

  ws.on('close', () => {
    if (client.room && client.ws === ws) client.room.remove(client, true);
  });
  ws.on('error', () => {});
});

// Drop connections that stopped answering (closed laptop, lost Wi-Fi…)
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    const c = ws._client;
    if (c && !c.alive) { ws.terminate(); continue; }
    if (c) c.alive = false;
    try { ws.ping(); } catch (e) { /* already closed */ }
  }
}, 10000);

function handle(client, msg) {
  const room = client.room;
  switch (msg.t) {
    case 'ping':
      sendJson(client.ws, { t: 'pong', c: msg.c });
      return;

    case 'create': {
      if (room) return fail(client, 'You are already in a room');
      if (rooms.size >= LIMITS.rooms) return fail(client, 'The server is full, try again later');
      const code = newCode();
      if (!code) return fail(client, 'Could not create a room, try again');
      const r = new Room(code);
      rooms.set(code, r);
      r.add(client, msg.name);
      client.secret = crypto.randomBytes(12).toString('hex');
      sendJson(client.ws, { t: 'joined', code, pid: client.pid, secret: client.secret });
      r.broadcastLobby();
      log(`room ${code}: created`);
      return;
    }

    case 'join': {
      if (room) return fail(client, 'You are already in a room');
      const code = String(msg.code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
      const r = rooms.get(code);
      if (!r) return fail(client, `No room called ${code || '????'}`);

      // Reconnecting to a seat you had (same secret)?
      const secret = typeof msg.secret === 'string' ? msg.secret : '';
      const old = secret && [...r.clients.values()].find(c => c.secret === secret && msg.pid === c.pid);
      if (old) {
        const prevWs = old.ws;
        old.ws = client.ws;          // this socket now drives the old seat
        old.alive = true;
        old.msgs = client.msgs; old.msgWindow = client.msgWindow;
        old.lastSeq = 0;             // a reloaded page counts its inputs from 0 again
        client.ws._client = old;
        if (prevWs && prevWs !== old.ws) { try { prevWs.close(4000, 'Replaced by a new connection'); } catch (e) {} }
        r.emptySince = null;
        if (r.hostPid === null || !r.isConnected(r.hostPid)) r.hostPid = old.pid;
        sendJson(old.ws, { t: 'joined', code, pid: old.pid, secret: old.secret, rejoined: true });
        if (r.state === 'game' && old.playerId !== null) {
          r.toHuman(old);
          sendJson(old.ws, { t: 'start', roster: Engine.roster(r.match), you: old.playerId, opts: r.opts, code, info: r.info });
        } else if (r.state === 'locker' && old.inLocker && r.locker && !r.locker.done) {
          r.sendLocker(old);
        }
        r.broadcastLobby();
        return old;
      }

      if (r.clients.size >= LIMITS.perRoom) return fail(client, `Room ${code} is full`);
      r.add(client, msg.name);
      client.secret = crypto.randomBytes(12).toString('hex');
      sendJson(client.ws, { t: 'joined', code, pid: client.pid, secret: client.secret });
      r.broadcastLobby();
      return;
    }
  }

  // Everything below needs a room.
  if (!room) return;
  const isHost = room.hostPid === client.pid;

  switch (msg.t) {
    case 'leave':
      room.remove(client, false);
      client.room = null;
      client.pid = null;
      sendJson(client.ws, { t: 'left', reason: 'You left the room' });
      return;

    case 'pick': {
      if (room.state !== 'lobby') return;
      const ch = CHARS.find(c => c.id === +msg.charId && c.unlocked);
      if (!ch) return fail(client, 'That player is locked');
      if (room.charTaken(ch.id, client.team, client.pid)) return fail(client, `${ch.name} is already taken in your team`);
      client.charId = ch.id;
      room.broadcastLobby();
      return;
    }

    case 'team': {
      if (room.state !== 'lobby') return;
      const team = msg.team === 1 ? 1 : 0;
      if (team === client.team) return;
      if (room.teamCount(team) >= LIMITS.perTeam) return fail(client, 'That team is full');
      client.team = team;
      if (client.charId && room.charTaken(client.charId, team, client.pid)) client.charId = null;
      client.ready = false;
      room.broadcastLobby();
      return;
    }

    case 'ready':
      if (room.state !== 'lobby') return;
      client.ready = !!msg.on;
      room.broadcastLobby();
      return;

    case 'opts':
      if (!isHost || room.state !== 'lobby') return;
      if (HALF_OPTIONS.includes(+msg.halfDuration)) room.opts.halfDuration = +msg.halfDuration;
      if (SKILL_OPTIONS.includes(+msg.botSkill)) room.opts.botSkill = +msg.botSkill;
      if (typeof msg.mode === 'string' && Maps.MODES[msg.mode]) room.opts.mode = msg.mode;
      if (typeof msg.fillBots === 'boolean') room.opts.fillBots = msg.fillBots;
      room.broadcastLobby();
      return;

    case 'start': {
      if (!isHost) return fail(client, 'Only the host can start');
      if (room.state !== 'lobby') return;
      const notReady = [...room.clients.values()].filter(c => c.ws && c.pid !== room.hostPid && !c.ready);
      if (notReady.length) return fail(client, `Waiting for ${notReady.map(c => c.name).join(', ')} to be ready`);
      const err = room.start();
      if (err) fail(client, err);
      return;
    }

    // ── Locker room ──
    case 'lk': {
      // Where I'm standing: { x, z, yaw } (kept inside the walls)
      const L = room.locker;
      if (room.state !== 'locker' || !L || !client.inLocker) return;
      const x = +msg.x, z = +msg.z, yaw = +msg.yaw;
      if (![x, z, yaw].every(Number.isFinite)) return;
      const p = LK.clampWalker(x, z);
      L.pos.set(client.pid, [+p.x.toFixed(2), +p.z.toFixed(2), +Math.atan2(Math.sin(yaw), Math.cos(yaw)).toFixed(2)]);
      return;
    }
    case 'vote': {
      // Captain vote: a teammate (not yourself)
      const L = room.locker;
      if (room.state !== 'locker' || !L || L.done || !client.inLocker) return;
      const cand = room.clients.get(msg.pid | 0);
      if (!cand || cand === client || !cand.inLocker || cand.team !== client.team) return;
      L.votes[client.team][client.pid] = { cand: cand.pid, t: Date.now() };
      return;
    }
    case 'mvote': {
      const L = room.locker;
      if (room.state !== 'locker' || !L || L.done || !client.inLocker) return;
      if (!L.choices.includes(msg.mode)) return;
      L.modeVotes[client.pid] = { cand: msg.mode, t: Date.now() };
      return;
    }
    case 'lkready': {
      const L = room.locker;
      if (room.state !== 'locker' || !L || L.done || !client.inLocker) return;
      L.ready.add(client.pid);
      return;
    }

    case 'in': {
      // Controls for this frame: { q: sequence number, i: input, a: [actions] }
      if (room.state !== 'game' || client.playerId === null || !room.match) return;
      const q = msg.q | 0;
      if (q <= client.lastSeq) return; // old or repeated packet
      client.lastSeq = q;
      client.lastInputAt = Date.now();
      if (msg.i && typeof msg.i === 'object') Engine.setInput(room.match, client.playerId, msg.i);
      if (Array.isArray(msg.a)) {
        for (const a of msg.a.slice(0, 4)) {
          if (a && typeof a === 'object') Engine.queueAction(room.match, client.playerId, a);
        }
      }
      return;
    }
  }
}

// ============================================================
// 4) START
// ============================================================
function log(...args) { console.log(new Date().toISOString().slice(11, 19), ...args); }

server.listen(PORT, HOST, () => {
  const nets = require('os').networkInterfaces();
  const lan = Object.values(nets).flat().filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
  console.log('');
  console.log('  ⚽ Camelias FC server running');
  console.log(`     This computer:  http://localhost:${PORT}`);
  lan.forEach(ip => console.log(`     Same Wi-Fi:     http://${ip}:${PORT}`));
  if (!THREE_FILE) console.log('     (run "npm install" so the game also works without internet)');
  console.log('');
});

function shutdown() {
  clearInterval(heartbeat);
  for (const r of rooms.values()) r.close();
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { server, rooms };
