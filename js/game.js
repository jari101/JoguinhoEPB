// ============================================================
// CAMELIAS FC — Game session & main loop
// ------------------------------------------------------------
// Offline: the browser runs shared/engine.js itself at a FIXED
// 60 steps per second (so physics behaves the same on every PC),
// and draws as fast as the screen allows.
// ============================================================
const Game = (function () {
  'use strict';
  const Engine = Shared.Engine;
  const { MATCH, FIELD } = Shared;

  let match = null;
  let localId = null;
  let roster = null;
  let running = false;
  let paused = false;
  let lastTs = null;
  let acc = 0;
  let snap = null;

  // ── TEMPORARY INPUT (replaced by js/input.js in phase 2) ──
  const keys = {};
  const mouse = { charging: false, chargeStart: 0 };
  let camMode = 'third';

  function setupInput() {
    window.addEventListener('keydown', e => {
      keys[e.code] = true;
      if (!running) return;
      if (e.code === 'Escape') togglePause();
      if (paused) return;
      if (e.code === 'Space') { action({ type: 'jump' }); e.preventDefault(); }
      if (e.code === 'KeyQ') action({ type: 'special' });
      if (e.code === 'KeyE') action({ type: 'ultimate' });
      if (e.code === 'KeyV') camMode = camMode === 'third' ? 'first' : 'third';
    });
    window.addEventListener('keyup', e => { keys[e.code] = false; });
    const area = document.getElementById('game-canvas-container');
    area.addEventListener('contextmenu', e => e.preventDefault());
    area.addEventListener('mousedown', e => {
      if (!running || paused) return;
      if (e.button === 0) { mouse.charging = true; mouse.chargeStart = performance.now(); }
      if (e.button === 2) action({ type: 'secondary', aimYaw: myFacing(), lob: e.shiftKey });
    });
    window.addEventListener('mouseup', e => {
      if (e.button === 0 && mouse.charging) {
        mouse.charging = false;
        action({ type: 'primary', charge: chargeAmount(), aimYaw: myFacing(), aimElev: 0.12 });
      }
    });
  }

  function chargeAmount() {
    return Math.min(1, (performance.now() - mouse.chargeStart) / 1000 / Shared.PHYS.chargeTime);
  }
  function myFacing() {
    const me = match && match.players[localId];
    return me ? me.facing : 0;
  }
  function action(a) { if (match && localId !== null) Engine.queueAction(match, localId, a); }

  function readInput() {
    // Camera looks along the home team's attacking direction (+x).
    // W = forward (+x), D = right (-z when looking along +x).
    let f = 0, r = 0;
    if (keys.KeyW || keys.ArrowUp) f += 1;
    if (keys.KeyS || keys.ArrowDown) f -= 1;
    if (keys.KeyD || keys.ArrowRight) r += 1;
    if (keys.KeyA || keys.ArrowLeft) r -= 1;
    const yaw = Render3D.cameraYaw();
    const fx = Math.sin(yaw), fz = Math.cos(yaw);   // forward
    const rx = -fz, rz = fx;                         // right
    let mx = f * fx + r * rx, mz = f * fz + r * rz;
    const n = Math.hypot(mx, mz);
    if (n > 1) { mx /= n; mz /= n; }
    return { mx, mz, sprint: !!(keys.ShiftLeft || keys.ShiftRight), aimYaw: myFacing(), aimElev: 0.12, charging: mouse.charging };
  }

  // ── START / STOP ──────────────────────────────────────────
  function startOffline(charId, opts = {}) {
    match = Engine.createMatch({
      humans: [{ key: 'local', name: 'You', charId, team: 0 }],
      halfDuration: opts.halfDuration || MATCH.defaultHalf
    });
    const me = Engine.playerByKey(match, 'local');
    localId = me.id;
    roster = Engine.roster(match);
    snap = Engine.snapshot(match);

    UI.showScreen('game');
    UI.setupHud(me);
    // Wait one frame so the game screen has its real size before creating WebGL.
    requestAnimationFrame(() => {
      Render3D.init(document.getElementById('game-canvas-container'));
      Render3D.setRoster(roster);
      running = true;
      paused = false;
      lastTs = null;
      acc = 0;
      UI.showBanner('KICK-OFF!');
      requestAnimationFrame(loop);
    });
  }

  function stop() {
    running = false;
    paused = false;
    match = null;
    Render3D.reset();
  }

  function togglePause() {
    if (!running) return;
    paused = !paused;
    UI.showScreen(paused ? 'pause' : 'game');
    lastTs = null;
  }

  // ── MAIN LOOP ─────────────────────────────────────────────
  function loop(ts) {
    if (!running) return;
    requestAnimationFrame(loop);
    if (lastTs === null) lastTs = ts;
    const frameDt = Math.min(0.1, (ts - lastTs) / 1000);
    lastTs = ts;
    if (paused) return;

    Engine.setInput(match, localId, readInput());
    acc += frameDt;
    let steps = 0;
    while (acc >= MATCH.tick && steps < 6) {
      Engine.step(match, MATCH.tick);
      acc -= MATCH.tick;
      steps++;
    }
    if (steps) {
      snap = Engine.snapshot(match);
      handleEvents(Engine.drainEvents(match));
    }

    const me = snap.players[localId];
    Render3D.update(snap, frameDt, {
      localId,
      camYaw: Math.PI / 2,
      camPitch: -0.32,
      camMode,
      aim: mouse.charging && match.ball.owner === localId
        ? { yaw: myFacing(), elev: 0.17, power: Shared.PHYS.shotMin + (Shared.PHYS.shotMax - Shared.PHYS.shotMin) * chargeAmount() }
        : null
    });
    Render3D.render();
    UI.updateHud(snap, me);
  }

  function nameOf(id) {
    const r = roster && roster[id];
    return r ? r.name : '';
  }

  function handleEvents(events) {
    for (const ev of events) {
      switch (ev.t) {
        case 'goal':
          UI.showGoal(ev.team, (ev.ownGoal ? 'Own goal · ' : '') + nameOf(ev.scorer));
          Render3D.shake(0.6);
          break;
        case 'kickoff': UI.showBanner('KICK-OFF!'); break;
        case 'halftime': UI.showBanner('HALF TIME', 2600); break;
        case 'secondHalf': UI.showBanner('2ND HALF'); break;
        case 'foul': UI.showBanner('FOUL!', 1000); break;
        case 'post': Render3D.shake(0.25); break;
        case 'fulltime':
          setTimeout(() => { if (match) UI.showResult(ev.score); running = false; }, 1500);
          break;
      }
    }
  }

  // ── BOOT ──────────────────────────────────────────────────
  function boot() {
    setupInput();
    UI.buildCharGrid(() => { document.getElementById('btn-start').disabled = false; });
    const on = (id, fn) => document.getElementById(id).addEventListener('click', fn);
    on('btn-play', () => UI.showScreen('select'));
    on('btn-chars', () => UI.showScreen('select'));
    on('btn-back', () => { UI.clearSelection(); document.getElementById('btn-start').disabled = true; UI.showScreen('menu'); });
    on('btn-start', () => { if (UI.selectedCharId) startOffline(UI.selectedCharId); });
    on('btn-play-again', () => { stop(); UI.showScreen('select'); });
    on('btn-main-menu', () => { stop(); UI.showScreen('menu'); });
    on('btn-resume', () => togglePause());
    on('btn-quit', () => { stop(); UI.showScreen('menu'); });
    window.addEventListener('resize', () => Render3D.resize());
    UI.showScreen('menu');
  }

  window.addEventListener('load', boot);

  return { startOffline, stop, get match() { return match; }, get localId() { return localId; } };
})();
