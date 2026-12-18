// ============================================================
// CAMELIAS FC — Game session & main loop
// ------------------------------------------------------------
// Offline: the browser runs shared/engine.js itself at a FIXED
// 60 steps per second (so physics behaves the same on every PC)
// and draws as fast as the screen allows.
// Online: the server runs the match; js/net.js sends our controls
// and gives us a smooth snapshot to draw every frame.
// ============================================================
const Game = (function () {
  'use strict';
  const Engine = Shared.Engine;
  const Maps = Shared.Maps;
  const { MATCH, CHARACTERS } = Shared;
  const $ = id => document.getElementById(id);

  let match = null;
  let localId = null;
  let roster = null;
  let running = false;
  let paused = false;
  let lastTs = null;
  let acc = 0;
  let snap = null;
  let frame = 0;
  let scorers = [];
  let myStats = null;
  let lastOpts = null;
  let mode = 'offline';   // 'offline' | 'online'
  let active = false;     // a match screen (or its result) is showing
  let session = 0;        // changes every match, so old timers can tell they're stale
  let netInfoT = 0;
  let info = null;        // venue, game mode and pitch size of this match

  // "random" or a fixed choice from the menus → a real venue
  function resolveVenue(pitch, time) {
    const v = Maps.pickVenue();
    if (pitch && pitch !== 'random') { const [map, variant] = pitch.split('/'); v.map = map; v.variant = variant; }
    if (time && time !== 'random') v.time = time;
    return Maps.cleanVenue(v);
  }

  // ── START / STOP ──────────────────────────────────────────
  function startOffline(charId, opts = {}) {
    lastOpts = { charId, ...opts };
    mode = 'offline';
    match = Engine.createMatch({
      humans: [{ key: 'local', name: 'You', charId, team: 0 }],
      halfDuration: opts.halfDuration || MATCH.defaultHalf,
      botSkill: opts.botSkill || 0.96,
      mode: opts.mode || '5v5',
      venue: resolveVenue(opts.pitch, opts.time),   // re-rolled every match when "Random"
      fillBots: true
    });
    info = Engine.matchInfo(match);
    const me = Engine.playerByKey(match, 'local');
    localId = me.id;
    roster = Engine.roster(match);
    snap = Engine.snapshot(match);
    // First a short visit to the locker room (you're the captain), then kick-off.
    const s = ++session;
    active = true;
    UI.showScreen('game');
    requestAnimationFrame(() => {
      if (s !== session) return;
      Locker.open({
        team: roster[localId].team, solo: true, duration: Shared.Locker.TIME.solo,
        people: roster.filter(p => p.team === roster[localId].team).map(p => ({
          id: p.id, name: p.name, charId: p.charId, role: p.role, human: p.human, isMe: p.id === localId
        })),
        modes: null, send: null,
        onDone: () => { if (s !== session) return; Locker.close(); beginSession(roster[localId]); }
      });
    });
  }

  // Online: the server opened the locker room (m = { team, you, people, bots, left, choices, def })
  function startLocker(m) {
    if (active) stop();
    mode = 'online';
    match = null;
    info = null;
    active = true;
    const s = ++session;
    UI.showScreen('game');
    requestAnimationFrame(() => {
      if (s !== session) return;
      Locker.open({
        team: m.team, solo: false, duration: m.left,
        people: m.people.map(p => ({ ...p, isMe: p.id === m.you }))
          .concat((m.bots || []).map((charId, i) => ({ id: 'bot' + i, name: 'Bot', charId, human: false }))),
        modes: m.choices ? { choices: m.choices, def: m.def } : null,
        send: msg => Net.send(msg)
      });
    });
  }

  // m = the server's start message { roster, you, opts, code, info }
  function startOnline(m) {
    if (Locker.isOpen) Locker.close();
    if (active) stop();
    mode = 'online';
    match = null;
    info = m.info;
    roster = m.roster;
    localId = m.you;
    snap = null;
    lastOpts = null;
    beginSession(roster[localId]);
  }

  function beginSession(me) {
    session++;
    active = true;
    scorers = [];
    myStats = Engine.charById(me.charId).stats;
    $('pause-note').hidden = mode !== 'online';
    $('btn-resume').textContent = mode === 'online' ? 'Back to the match' : 'Resume';
    $('btn-quit').textContent = mode === 'online' ? 'Leave room' : 'Quit match';
    $('btn-play-again').textContent = mode === 'online' ? 'Back to lobby' : 'Play again';
    $('btn-main-menu').textContent = mode === 'online' ? 'Leave room' : 'Main menu';
    $('net-info').hidden = mode !== 'online';

    UI.showScreen('game');
    UI.setupHud(me);
    UI.setMatch(info, me.team);
    Input.reset(Engine.attackDir(info, me.team) > 0 ? Math.PI / 2 : -Math.PI / 2);
    // Wait one frame so the game screen has its real size before WebGL starts.
    requestAnimationFrame(() => {
      Render3D.init($('game-canvas-container'));
      Render3D.setQuality(Input.settings.hq !== false);
      Render3D.setMatch(info);
      Render3D.setRoster(roster);
      running = true;
      paused = false;
      lastTs = null;
      acc = 0;
      const ritual = snap && snap.phase === 'ritual';
      UI.showBanner(ritual ? 'THE CAPTAINS' : 'KICK-OFF!', ritual ? 1500 : undefined);
      const gm = Maps.MODES[info.mode];
      UI.feed(`📍 <b>${Maps.venueName(info.venue)}</b>${gm ? ' · ' + gm.name : ''}`, 'gold');
      if (info.oneNet) UI.feed('One net: take the ball back past the big area\'s line before you shoot.', 'gold');
      if (ritual) {
        const caps = roster.filter(p => p.captain && p.team < 2).map(p => `<b>${p.nick || p.name}</b>`);
        UI.feed(`🤝 Captains ${caps.join(' and ')} meet in the middle${mode === 'offline' ? ' · Enter skips' : ''}`, 'gold');
      }
      Sfx.unlock();
      Sfx.startAmbience();
      Sfx.whistle(1);
      Input.requestLock();
      requestAnimationFrame(loop);
    });
  }

  function stop() {
    if (Locker.isOpen) Locker.close();
    running = false;
    paused = false;
    active = false;
    match = null;
    session++;
    UI.overlay('pause-overlay', false);
    Input.releaseLock();
    Render3D.reset();
    Sfx.stopAmbience();
  }

  function pause() {
    if (!running || paused) return;
    paused = true;
    Input.releaseLock();   // give the mouse back so menu buttons can be clicked
    UI.overlay('pause-overlay', true);
    if (mode === 'online') Net.tick(0, idleInput(), [], true); // stop running while we're in the menu
  }
  function resume() {
    if (!running) return;
    paused = false;
    lastTs = null;
    UI.overlay('pause-overlay', false);
    UI.overlay('settings-overlay', false);
    UI.overlay('help-overlay', false);
    Input.requestLock();
  }

  // ── MAIN LOOP ─────────────────────────────────────────────
  function loop(ts) {
    if (!running) return;
    requestAnimationFrame(loop);
    if (lastTs === null) lastTs = ts;
    const frameDt = Math.min(0.1, (ts - lastTs) / 1000);
    lastTs = ts;
    if (mode === 'online') return onlineFrame(frameDt);
    if (paused) return;
    frame++;

    const meSnap = snap.players[localId];
    const { input, actions } = Input.update(frameDt, { me: meSnap, ball: snap.ball });
    Engine.setInput(match, localId, input);
    actions.forEach(a => Engine.queueAction(match, localId, a));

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
    draw(frameDt);
  }

  // Online: the server plays the match; we send controls and draw its snapshots.
  function onlineFrame(frameDt) {
    frame++;
    if (!snap) snap = Net.view(0);
    if (!snap) return;                       // waiting for the first snapshot
    let input = idleInput(), actions = [];
    if (!paused) ({ input, actions } = Input.update(frameDt, { me: snap.players[localId], ball: snap.ball }));
    Net.tick(frameDt, input, actions);
    snap = Net.view(frameDt) || snap;
    handleEvents(Net.drainEvents());
    draw(frameDt);
    if ((netInfoT -= frameDt) <= 0) {
      netInfoT = 0.5;
      const p = Net.ping;
      $('net-info').textContent = `ROOM ${Online.code}` + (p !== null ? ` · ${p} ms` : '');
      $('net-info').classList.toggle('slow', p !== null && p > 150);
    }
  }
  function idleInput() {
    return { mx: 0, mz: 0, sprint: false, charging: false, aimYaw: Input.camera.yaw, aimElev: 0.1 };
  }

  function draw(frameDt) {
    const me = snap.players[localId];
    const cam = Input.camera;
    Render3D.update(snap, frameDt, {
      localId,
      camYaw: cam.yaw,
      camPitch: cam.pitch,
      camMode: cam.mode,
      camDist: cam.dist,
      aim: Input.aimPreview(myStats),
      charging: Input.charging ? Input.chargeLevel : 0,
      alphaFor
    });
    Render3D.render();
    UI.updateHud(snap, me, {
      crosshair: running && (Input.locked || document.body.classList.contains('touch')),
      charge: Input.charging ? Math.max(0.02, Input.chargeLevel) : 0
    });
    if (frame % 3 === 0) UI.drawMinimap(snap, roster, localId, cam.yaw);
    $('lock-msg').classList.toggle('show', running && !paused && !Input.locked && !Input.fallbackMouse);
  }

  // Invisible players (Fantasma): faint for teammates, almost gone for enemies
  function alphaFor(s) {
    if (!s.fx || !s.fx.includes('ghost')) return 1;
    return roster[s.id].team === roster[localId].team ? 0.4 : 0.07;
  }

  // ── EVENTS → HUD ──────────────────────────────────────────
  const OUT_LABEL = { kickin: 'KICK-IN', corner: 'CORNER', goalkick: 'GOAL KICK', keeper: "KEEPER'S BALL" };
  const TEAM_WORD = ['Camelias', 'Rivals', 'Keeper'];
  let noGoalUntil = 0;
  const nameOf = id => (roster && roster[id] ? roster[id].name : '?');
  const teamOf = id => (roster && roster[id] ? roster[id].team : 0);
  const kind = id => (teamOf(id) === 0 ? '' : 'away');

  function handleEvents(events) {
    for (const ev of events) {
      switch (ev.t) {
        case 'goal': {
          const who = ev.scorer !== null ? nameOf(ev.scorer) : '';
          UI.showGoal(ev.team, (ev.ownGoal ? 'Own goal · ' : '') + who);
          UI.feed(`⚽ <b>${ev.ownGoal ? 'Own goal' : who}</b>${ev.assist !== null && ev.assist !== undefined ? ' · assist ' + nameOf(ev.assist) : ''}`, ev.team === 0 ? '' : 'away');
          scorers.push(`${who}${ev.ownGoal ? ' (own goal)' : ''} — ${ev.team === 0 ? 'Camelias' : 'Rivals'} · ${snap && snap.half === 2 ? '2nd' : '1st'} half`);
          Render3D.shake(0.6);
          Render3D.cheer(ev.team);
          Sfx.roar(true);
          // The captain leads the party with their signature celebration
          const cap = roster.find(p => p.captain && p.team === ev.team);
          const sig = cap && Humans.SIGNATURES[cap.charId];
          if (sig) UI.feed(`🎖️ Captain <b>${cap.nick || cap.name}</b>: ${sig[0]}`, ev.team === 0 ? '' : 'away');
          break;
        }
        case 'coin': {
          const mine = ev.team === roster[localId].team;
          UI.showBanner(`${TEAM_WORD[ev.team].toUpperCase()} KICK OFF`, 1500, mine);
          UI.feed(`🪙 Coin toss: <b>${TEAM_WORD[ev.team]}</b> win it and kick off`, ev.team === 0 ? '' : 'away');
          Sfx.click();
          break;
        }
        case 'save': UI.feed(`🧤 ${ev.caught ? 'Caught' : 'Saved'} by <b>${nameOf(ev.id)}</b>`, kind(ev.id)); Sfx.save(); break;
        case 'foul': UI.feed(`🟨 Foul by <b>${nameOf(ev.by)}</b> on ${nameOf(ev.on)}`, 'gold'); UI.showBanner('FREE KICK', 1100); Sfx.whistle(1); break;
        case 'tackle': if (ev.ok && (ev.id === localId || ev.on === localId)) UI.feed(`<b>${nameOf(ev.id)}</b> wins the ball`, kind(ev.id)); break;
        case 'post': UI.feed('🥅 Off the woodwork!', 'gold'); Render3D.shake(0.3); Sfx.post(); Sfx.groan(); break;
        case 'kick': Sfx.kick(ev.power); break;
        case 'pass': Sfx.pass(); break;
        case 'header': Sfx.pass(); break;
        case 'block': Sfx.save(); break;
        case 'bounce': Sfx.bounce(ev.v); break;
        case 'slide': Sfx.slide(); break;
        case 'ability': {
          const ult = ev.kind === 'ultimate';
          UI.feed(`${ult ? '🌟' : '⚡'} <b>${nameOf(ev.id)}</b> · ${ev.name}`, ult ? 'gold' : kind(ev.id));
          if (ev.id === localId) UI.showBanner(ev.name.toUpperCase(), 1300, ult);
          Sfx.power(ev.kind);
          break;
        }
        case 'abilityFail':
          if (ev.id === localId) { UI.feed(`⛔ ${ev.reason}`, 'gold'); Sfx.denied(); }
          break;
        case 'note': UI.feed(ev.text, ev.team === 0 ? '' : 'away'); break;
        case 'return': if (ev.id === localId) UI.showBanner('BACK ON THE PITCH', 1200); break;
        case 'kickoff':
          UI.showBanner('KICK-OFF!');
          Input.centerCamera();
          Sfx.whistle(1);
          break;
        case 'out': {
          if (performance.now() < noGoalUntil) break;   // "NO GOAL" is still showing
          const label = OUT_LABEL[ev.kind] || 'OUT';
          const mine = ev.team === roster[localId].team;
          UI.showBanner(label, 900, mine);
          Sfx.whistle(1);
          break;
        }
        case 'nogoal':
          noGoalUntil = performance.now() + 1300;
          UI.showBanner('NO GOAL', 1300);
          UI.feed(`🚫 No goal · ${ev.team === null || ev.team === undefined ? 'nobody had the ball' : TEAM_WORD[ev.team] + ' did not go back past the line'}`, 'gold');
          Sfx.whistle(2);
          break;
        case 'cleared':
          // Only when the ball was won in front of the line (behind it you can score straight away)
          if (ev.ahead && ev.team === roster[localId].team) UI.feed('✓ Back past the line, now you can score!', kind(ev.id));
          break;
        case 'halftime': UI.showBanner('HALF TIME', 2600); Sfx.whistle(2); break;
        case 'secondHalf': UI.showBanner('2ND HALF'); Input.centerCamera(); Sfx.whistle(1); break;
        case 'fulltime': {
          UI.showBanner('FULL TIME', 1800);
          Sfx.whistle(3);
          Sfx.roar(false);
          const s = session;
          // Somebody won: watch their captain lift the cup first
          const w = ev.score[0] > ev.score[1] ? 0 : ev.score[1] > ev.score[0] ? 1 : -1;
          if (w >= 0) {
            setTimeout(() => {
              if (s !== session) return;
              UI.showBanner(`${TEAM_WORD[w].toUpperCase()} WIN!`, 2600, w === roster[localId].team);
              Render3D.cheer(w);
              Sfx.roar(true);
            }, 2600);
          }
          setTimeout(() => {
            if (s !== session) return;   // the player already left this match
            running = false;
            Input.releaseLock();
            UI.showResult(ev.score, scorers, roster[localId].team);
          }, w >= 0 ? MATCH.ceremony * 1000 : 2200);
          break;
        }
      }
    }
  }

  // ── BOOT ──────────────────────────────────────────────────
  function boot() {
    if (Input.isTouchDevice()) document.body.classList.add('touch');

    Input.init($('game-canvas-container'), {
      // The locker room also uses the mouse and keys (but has no pause menu)
      isRunning: () => (running && !paused) || Locker.isOpen,
      onPause: () => { if (!Locker.isOpen) pause(); },
      onHelp: () => { if (Locker.isOpen) return; pause(); UI.overlay('help-overlay', true); },
      onView: mode => UI.showBanner(mode === 'first' ? '1ST PERSON' : '3RD PERSON', 700)
    });

    // 3D portraits on the cards and a rotating model in the details panel
    UI.setPortraitProvider(c => Humans.portrait(c));
    UI.onPreview = (el, c) => Humans.preview(el, c);
    UI.buildCharGrid(() => { $('btn-start').disabled = false; });
    Sfx.setEnabled(Input.settings.sound !== false);
    UI.bindSettings(Input.settings, () => {
      Input.saveSettings();
      Render3D.setQuality(Input.settings.hq !== false);
      Sfx.setEnabled(Input.settings.sound !== false);
      if (Input.settings.sound !== false) { Sfx.unlock(); if (running) Sfx.startAmbience(); }
    });
    // Browsers only allow sound after a click
    document.addEventListener('pointerdown', () => Sfx.unlock());
    document.addEventListener('click', e => { if (e.target.closest('.btn, .char-card')) Sfx.click(); });

    const on = (id, fn) => $(id).addEventListener('click', fn);
    Online.bind();
    on('btn-play', () => UI.showScreen('select'));
    on('btn-chars', () => UI.showScreen('select'));
    on('btn-online', () => Online.open());
    on('btn-settings', () => UI.overlay('settings-overlay', true));
    on('btn-back', () => {
      if (Online.picking) return Online.endPick();
      UI.clearSelection(); $('btn-start').disabled = true; UI.showScreen('menu');
    });
    on('btn-start', () => {
      if (!UI.selectedCharId) return;
      if (Online.picking) return Online.endPick(UI.selectedCharId);
      startOffline(UI.selectedCharId, {
        halfDuration: +$('opt-half').value, botSkill: +$('opt-diff').value,
        mode: $('opt-mode').value, pitch: $('opt-venue').value, time: $('opt-time').value
      });
    });
    on('btn-play-again', () => {
      const wasOnline = mode === 'online';
      stop();
      if (wasOnline) Online.backToLobby();
      else if (lastOpts) startOffline(lastOpts.charId, lastOpts);
    });
    on('btn-main-menu', () => { const wasOnline = mode === 'online'; stop(); if (wasOnline) Online.leave(); UI.showScreen('menu'); });
    on('btn-resume', resume);
    on('btn-pause-settings', () => UI.overlay('settings-overlay', true));
    on('btn-pause-help', () => UI.overlay('help-overlay', true));
    on('btn-settings-close', () => UI.overlay('settings-overlay', false));
    on('btn-help-close', () => UI.overlay('help-overlay', false));
    on('btn-quit', () => {
      const wasOnline = mode === 'online';
      stop();
      if (wasOnline) { Online.leave(); Online.open(); } else UI.showScreen('menu');
    });
    on('lock-msg', () => Input.requestLock());
    on('btn-locker-ready', () => Locker.ready());
    $('touch-pause-btn').addEventListener('touchstart', e => { e.preventDefault(); paused ? resume() : pause(); }, { passive: false });

    window.addEventListener('keydown', e => {
      if (Locker.isOpen && (e.code === 'Enter' || e.code === 'NumpadEnter')) { Locker.ready(); return; }
      // Offline: Enter skips the captains' kick-off ritual
      if (mode === 'offline' && match && match.phase === 'ritual' && running && !paused && (e.code === 'Enter' || e.code === 'NumpadEnter')) Engine.skipRitual(match);
      if (e.code === 'Escape' && paused) {
        if ($('settings-overlay').classList.contains('show')) UI.overlay('settings-overlay', false);
        else if ($('help-overlay').classList.contains('show')) UI.overlay('help-overlay', false);
        else resume();
      }
    });
    window.addEventListener('resize', () => Render3D.resize());
    document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
    UI.showScreen('menu');
  }

  window.addEventListener('load', boot);

  return {
    startOffline, startOnline, startLocker, stop, pause, resume,
    get isOnline() { return active && mode === 'online'; },
    get match() { return match; },
    get info() { return info; },
    get localId() { return localId; },
    get snap() { return snap; }
  };
})();
