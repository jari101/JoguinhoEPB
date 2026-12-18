// ============================================================
// CAMELIAS FC — Match engine (shared by browser and server)
// ------------------------------------------------------------
// This file knows NOTHING about drawing or the keyboard. It only
// simulates a football match:
//
//   const m = Engine.createMatch({ humans: [...] });
//   Engine.setInput(m, playerId, input);    // what a human is pressing
//   Engine.queueAction(m, playerId, action); // one-shot things: shoot, pass...
//   Engine.step(m, 1/60);                    // advance the world 1/60 s
//   Engine.snapshot(m);                      // plain data to draw / send
//
// Offline, the browser runs this directly. Online, the Node server
// runs it and sends snapshots to every player. Same rules for all.
//
// Angles: a "yaw" of 0 points along +z, PI/2 along +x
// (direction = (sin(yaw), cos(yaw))). Same as Three.js rotation.y.
// ============================================================
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const S = isNode
    ? Object.assign({}, require('./constants.js'), require('./characters.js'), { Maps: require('./maps.js') })
    : root.Shared;
  const { PHYS, MATCH, CHARACTERS, Maps } = S;

  // Abilities are plugged in from shared/abilities.js (if loaded).
  let nodeHooks = null;
  function hooks() {
    if (isNode) {
      if (!nodeHooks) { const A = safeRequire('./abilities.js'); nodeHooks = (A && A.hooks) || {}; }
      return nodeHooks;
    }
    const A = root.Shared && root.Shared.Abilities;
    return (A && A.hooks) || {};
  }
  function safeRequire(p) { try { return require(p); } catch (e) { return null; } }

  // ── SMALL MATH HELPERS ─────────────────────────────────────
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const hyp = Math.hypot;
  const yawOf = (dx, dz) => Math.atan2(dx, dz);
  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }
  function turnToward(cur, target, maxStep) {
    const d = wrapAngle(target - cur);
    if (Math.abs(d) <= maxStep) return target;
    return wrapAngle(cur + Math.sign(d) * maxStep);
  }
  // Random number with a bell-curve shape, mostly between -2 and 2.
  function gauss() { return (Math.random() + Math.random() + Math.random() - 1.5) / 0.5; }
  const r2 = v => Math.round(v * 100) / 100;
  const r3 = v => Math.round(v * 1000) / 1000;

  // Every match has its own pitch (m.field, m.area, m.bounds — see
  // shared/maps.js), so these helpers all take the match first.
  // Full pitch: team 0 (home) attacks +x, team 1 attacks -x.
  // One net: teams 0 and 1 both attack the goal at +x, and the
  // neutral keeper (team 2) defends it, facing -x.
  const attackDir = (m, team) => (m.oneNet ? (team === 2 ? -1 : 1) : (team === 0 ? 1 : -1));
  const ownGoalX = (m, team) => -attackDir(m, team) * m.field.halfL;
  const enemyGoalX = (m, team) => attackDir(m, team) * m.field.halfL;

  function inOwnBox(m, team, x, z, margin = 0) {
    const F = m.field, gx = ownGoalX(m, team);
    return Math.abs(x - gx) < F.boxDepth + margin && Math.abs(z) < F.boxWidth / 2 + margin;
  }

  function charById(id) { return CHARACTERS.find(c => c.id === id) || null; }

  // ── BUFFS (temporary stat changes, used by abilities) ──────
  // A buff is { id, key, mult, time }. statMult multiplies all buffs
  // with the same key together, e.g. two +20% speed buffs → 1.44.
  function statMult(p, key) {
    let m = 1;
    for (const b of p.buffs) if (b.key === key) m *= b.mult;
    return m;
  }
  function addBuff(p, id, key, mult, time) {
    // Same id + key refreshes instead of stacking.
    const old = p.buffs.find(b => b.id === id && b.key === key);
    if (old) { old.mult = mult; old.time = Math.max(old.time, time); return; }
    p.buffs.push({ id, key, mult, time });
  }

  function runSpeed(p) {
    return (PHYS.runSpeedBase + (p.stats.speed / 100) * PHYS.runSpeedStat) * p.speedMult * statMult(p, 'speed');
  }

  // ============================================================
  // MATCH CREATION
  // ============================================================
  function makeBall() {
    return {
      x: 0, y: PHYS.ballRadius, z: 0,
      vx: 0, vy: 0, vz: 0,
      sx: 0, sy: 0, sz: 0,         // spin (radians/second around each axis)
      owner: null,                 // id of the player dribbling/holding it
      lastTouch: null,
      inNet: 0,                    // ±1 once the ball went in between the posts at that end
      pickupBlock: { id: null, until: 0 },
      magnetTeam: null             // used by an ability (ball curves to goal)
    };
  }

  function cloneAbilities(ab) {
    if (!ab) return null;
    return {
      special: { ...ab.special, charge: 0, active: false, activeTimer: 0, cooldown: 0 },
      ultimate: { ...ab.ultimate, charge: 0, active: false, activeTimer: 0 }
    };
  }

  function makePlayer(id, team, slot, role, charId, human, botSpeed, facing) {
    const ch = charById(charId);
    return {
      id, team, slot,
      role,                                 // the position on the pitch
      charId: ch ? ch.id : 0,
      name: ch ? ch.name : 'Bot',           // printed on the shirt
      nick: human ? human.name || ch.name : null, // the human's nickname
      key: human ? human.key : null,        // who controls this player
      human: !!human,
      stats: ch ? { ...ch.stats } : { speed: 75, shooting: 70, defense: 70, passing: 70 },
      speedMult: human ? 1 : botSpeed,
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
      facing,
      onGround: true,
      stamina: PHYS.staminaMax,
      sprinting: false,
      input: { mx: 0, mz: 0, sprint: false, aimYaw: facing, aimElev: 0.1, charging: false },
      actions: [],
      kickCd: 0, tackleCd: 0, lock: 0,
      state: 'normal', stateT: 0,           // normal | slide | dive
      slideDir: 0, slideTouched: false, slideFouled: false,
      diveDir: 0, diveSide: 0,
      holding: false, holdT: 0,             // goalkeeper holding the ball
      stealImmune: 0,
      anim: 'idle', animT: 0,
      buffs: [],
      flags: {},
      sentOff: 0,                           // seconds left on the bench
      callPassT: -10,
      ai: { t: Math.random() * 0.2, target: null, sprint: false, dribble: null, withBallT: 0 },
      abilities: cloneAbilities(ch && ch.abilities),
      flash: 0
    };
  }

  // Pick a character for a bot: same role first, never a duplicate if possible.
  function pickBotChar(role, used) {
    const free = CHARACTERS.filter(c => c.unlocked && !used.has(c.id));
    const sameRole = free.filter(c => c.role === role);
    const pool = sameRole.length ? sameRole : free.length ? free : CHARACTERS.filter(c => c.unlocked);
    return pool[Math.floor(Math.random() * pool.length)].id;
  }

  /**
   * opts.humans: [{ key, name, charId, team }]   (team 2 = the neutral keeper in one-net games)
   * opts.halfDuration: seconds per half
   * opts.botSkill: 0.85 (easy) .. 1.05 (hard)
   * opts.venue: { map, variant, time }  (random if missing — see shared/maps.js)
   * opts.mode: '3v3' | '5v5' | '7v7' | '7v7n' | '10v10'
   * opts.fillBots: fill empty places with bots (default true). Keepers are always filled.
   * opts.keepers: false = no keepers at all (only used by test tools)
   */
  function createMatch(opts = {}) {
    const venue = Maps.cleanVenue(opts.venue || Maps.pickVenue());
    const modeId = Maps.MODES[opts.mode] ? opts.mode : '5v5';
    const geo = Maps.geometry(venue.map, modeId);
    const m = {
      venue,
      mode: modeId,
      size: Maps.MODES[modeId].size,
      oneNet: geo.oneNet,
      field: geo.field,
      area: geo.area,
      bounds: geo.bounds,
      formation: Maps.formation(modeId),
      fillBots: opts.fillBots !== false,
      poss: { team: null, cleared: false },   // one-net: who has the ball, and have they been back past the line?
      restart: null,                          // the pending kick-in / corner / goal kick
      halfDuration: opts.halfDuration || MATCH.defaultHalf,
      half: 1,
      time: 0,
      score: [0, 0],
      phase: 'kickoff',
      phaseTimer: MATCH.kickoffPause,
      kickoffTeam: 0,
      firstKick: 0,          // who kicked off the 1st half (the other team starts the 2nd)
      coin: null,            // the coin toss winner (kick-off ritual)
      ftT: 0,                // time since full time (for the trophy ceremony)
      cupSpot: null,         // where the winning captain lifts the cup
      clock: 0,
      tick: 0,
      players: [],
      ball: makeBall(),
      events: [],
      botSkill: opts.botSkill || 0.96,
      lastShot: null,
      pendingPass: null,
      touches: [],
      _chasers: [null, null],
      _chaseTick: -1
    };
    m.time = m.halfDuration;
    const F = m.field, form = m.formation, n = form.length;

    // 1) Put humans into the slot that matches their character's role.
    const slots = [new Array(n).fill(null), new Array(n).fill(null)];
    let keeperHuman = null;
    const order = ['ATK', 'MID', 'DEF', 'GK'];
    (opts.humans || []).forEach(h => {
      if (h.team === 2 && m.oneNet && !keeperHuman) { keeperHuman = h; return; }
      const team = h.team === 1 ? 1 : 0;
      const ch = charById(h.charId);
      const want = ch ? ch.role : 'ATK';
      let slot = form.findIndex((f, i) => f.role === want && !slots[team][i]);
      // No free slot for that role: take the closest other role (outfield first)
      for (const r of order) if (slot < 0) slot = form.findIndex((f, i) => f.role === r && !slots[team][i]);
      if (slot < 0) return; // team is full
      slots[team][slot] = h;
    });

    // 2) Empty places get a bot with a real character (no repeats inside a team).
    //    Keepers are always there, even when "fill with bots" is off.
    for (let team = 0; team < 2; team++) {
      const used = new Set(slots[team].filter(Boolean).map(h => h.charId));
      for (let slot = 0; slot < n; slot++) {
        const h = slots[team][slot];
        const role = form[slot].role;
        if (!h) {
          if (role === 'GK' ? opts.keepers === false : !m.fillBots) continue;
        }
        const charId = h ? h.charId : pickBotChar(role, used);
        used.add(charId);
        m.players.push(makePlayer(m.players.length, team, slot, role, charId, h, m.botSkill, 0));
      }
    }
    // 3) One-net games: a neutral keeper (team 2) guards the only goal.
    if (m.oneNet && opts.keepers !== false) {
      const charId = keeperHuman ? keeperHuman.charId : pickBotChar('GK', new Set());
      m.players.push(makePlayer(m.players.length, 2, 0, 'GK', charId, keeperHuman, m.botSkill, 0));
    }
    m.scale = clamp(F.halfL / 22, 1, 2.3);   // AI distances were tuned on a 44 m pitch

    // 4) One captain per team: the one voted in the locker room (opts.captains =
    //    { 0: key, 1: key }), else the first human, else the keeper, else anybody.
    for (const team of [0, 1]) {
      const mates = m.players.filter(p => p.team === team);
      if (!mates.length) continue;
      const key = opts.captains && opts.captains[team];
      const cap = (key && mates.find(p => p.key === key)) || mates.find(p => p.human) || mates.find(p => p.role === 'GK') || mates[0];
      cap.captain = true;
    }

    resetPositions(m, 0);
    // 5) The captains' kick-off ritual: handshake, coin toss, signature gestures.
    const caps = m.players.filter(p => p.captain);
    if (opts.ritual !== false && caps.length === 2) {
      m.coin = Math.random() < 0.5 ? 0 : 1;
      m.phase = 'ritual';
      m.phaseTimer = MATCH.ritual.total;
      setupRitual(m);
    }
    return m;
  }

  // ============================================================
  // CAPTAINS: kick-off ritual, full-time trophy ceremony
  // ============================================================
  function setAnim(p, a) { if (p.anim !== a) { p.anim = a; p.animT = 0; } }

  // The two captains meet on the centre spot (the ball between their feet),
  // everybody else waits at their place, out of the circle, looking at them.
  function setupRitual(m) {
    const ko = kickoffSpot(m);
    const keep = Math.max(4.5, m.oneNet ? 5 : m.field.centerRadius);
    for (const p of m.players) {
      if (p.captain) {
        const s = p.team === 0 ? -1 : 1;
        p.x = ko.x + s * 0.52; p.z = ko.z;
        p.facing = s < 0 ? Math.PI / 2 : -Math.PI / 2;
        continue;
      }
      if (p.sentOff > 0) continue;
      const pos = formationPos(m, p.team, p.slot);
      const dx = pos.x - ko.x, dz = pos.z - ko.z, d = hyp(dx, dz);
      if (d < keep) {
        const nx = d > 0.01 ? dx / d : (p.team === 0 ? -1 : 1), nz = d > 0.01 ? dz / d : 0;
        pos.x = ko.x + nx * keep; pos.z = ko.z + nz * keep;
      }
      p.x = pos.x; p.z = pos.z;
      p.facing = yawOf(ko.x - p.x, ko.z - p.z);
    }
  }

  function ritualStep(m) {
    const R = MATCH.ritual;
    const t = R.total - m.phaseTimer;
    for (const p of m.players) {
      p.actions.length = 0;
      p.vx = p.vz = 0;
      if (p.sentOff > 0) continue;
      if (p.captain) setAnim(p, t < R.shake ? 'idle' : t < R.toss ? 'shake' : t < R.sig ? (p.team === 0 ? 'toss' : 'coin') : 'sig');
      else setAnim(p, t >= R.shake && t < R.toss ? 'clap' : 'idle');
    }
    if (t >= R.land && !m.coinShown) { m.coinShown = true; emit(m, { t: 'coin', team: m.coin }); }
  }

  // Offline: Enter skips the ceremony
  function skipRitual(m) {
    if (m.phase !== 'ritual') return;
    if (!m.coinShown) { m.coinShown = true; emit(m, { t: 'coin', team: m.coin }); }
    m.phaseTimer = 0;
  }

  // Full time: the winning captain walks a few steps towards the centre and lifts
  // the cup facing the main stand; teammates run over and jump around behind.
  // Losers hang their heads.
  function ceremony(m, dt) {
    const w = winner(m);
    m.ftT += dt;
    if (w >= 0 && !m.cupSpot) {
      const cap = m.players.find(p => p.team === w && p.captain && p.sentOff <= 0) || m.players.find(p => p.team === w);
      const ko = kickoffSpot(m);
      const dx = ko.x - cap.x, dz = ko.z - cap.z, d = hyp(dx, dz), go = Math.min(d, 8);
      const F = m.field;
      m.cupSpot = {
        x: clamp(cap.x + (d > 0.01 ? dx / d * go : 0), -F.halfL + 4, F.halfL - 4),
        z: clamp(cap.z + (d > 0.01 ? dz / d * go : 0), -F.halfW + 5, F.halfW - 4)
      };
    }
    const ko = m.cupSpot || kickoffSpot(m);
    const mates = w < 0 ? [] : m.players.filter(p => p.team === w && !p.captain && p.sentOff <= 0);
    for (const p of m.players) {
      p.actions.length = 0;
      if (p.sentOff > 0 || w < 0 || p.team !== w) {
        p.vx = p.vz = 0;
        if (p.sentOff > 0) continue;
        // Losers walk out of the way of the trophy (so they don't block the picture)
        const ax = p.x - ko.x, az = p.z - ko.z, ad = hyp(ax, az);
        if (w >= 0 && p.team !== 2 && ad < 4.2) {
          const ux = ad > 0.01 ? ax / ad : 0, uz = ad > 0.01 ? az / ad : -1;
          p.vx = ux * 2.2; p.vz = uz * 2.2;
          p.x += p.vx * dt; p.z += p.vz * dt;
          p.facing = yawOf(ux, uz);
          setAnim(p, 'idle');
        } else setAnim(p, w < 0 || p.team === 2 ? 'idle' : 'sad');
        continue;
      }
      let tx = ko.x, tz = ko.z;
      if (!p.captain) {
        const i = mates.indexOf(p), n = Math.max(1, mates.length - 1);
        const a = Math.PI * (0.12 + 0.76 * (n ? i / n : 0.5));
        const r = 2.0 + (i % 2) * 0.9;
        tx = ko.x + Math.cos(a) * r; tz = ko.z + Math.sin(a) * r;
      }
      const dx = tx - p.x, dz = tz - p.z, d = hyp(dx, dz);
      if (d > 0.12) {
        const sp = Math.min(p.captain ? 4.5 : 8, d * 2.2 + 0.6);
        p.vx = dx / d * sp; p.vz = dz / d * sp;
        p.x += p.vx * dt; p.z += p.vz * dt;
        p.facing = yawOf(dx, dz);
        setAnim(p, p.captain ? 'run' : 'celebrate');
      } else {
        p.vx = p.vz = 0;
        p.facing = Math.PI;            // towards the main stand (and the TV camera)
        setAnim(p, p.captain ? 'trophy' : 'celebrate');
      }
    }
  }

  // Where a player stands at kick-off (and the base of the AI's positioning).
  function formationPos(m, team, slot) {
    const F = m.field;
    if (team === 2) return { x: Maps.FORMATIONS.keeper.x * F.halfL, z: 0 };
    const f = m.formation[slot] || { x: -0.3, z: 0 };
    if (m.oneNet) return { x: f.x * F.halfL, z: f.z * F.halfW * (team === 1 ? -1 : 1) };
    const d = attackDir(m, team);
    return { x: f.x * F.halfL * d, z: f.z * F.halfW * d };
  }

  // The bench (by the near touchline) where benched players wait.
  function benchPos(m, p) {
    const F = m.field;
    return { x: (p.team === 0 ? -10 : p.team === 1 ? 4 : 15) + p.slot * 0.9, z: -(F.halfW + Math.min(2.5, F.runoffSide - 0.8)) };
  }

  // Where the ball sits at kick-off: centre spot, or the top of the half in one-net games.
  function kickoffSpot(m) { return m.oneNet ? { x: 3, z: 0 } : { x: 0, z: 0 }; }

  function resetPositions(m, kickoffTeam) {
    m.kickoffTeam = kickoffTeam;
    const F = m.field;
    const b = m.ball;
    Object.assign(b, makeBall());
    const ko = kickoffSpot(m);
    b.x = ko.x; b.z = ko.z;
    m.lastShot = null;
    m.pendingPass = null;
    m.restart = null;
    m.poss = { team: null, cleared: false };
    // The kick-off taker: the first attacker (or the most forward player) of that team.
    const mates = m.players.filter(p => p.team === kickoffTeam && p.role !== 'GK');
    const kicker = mates.find(p => p.role === 'ATK') || mates.find(p => p.role === 'MID') || mates[0] || null;
    const keepOut = m.oneNet ? 8 : F.centerRadius + 0.6;   // opponents wait outside the circle
    m.players.forEach(p => {
      const pos = formationPos(m, p.team, p.slot);
      const d = attackDir(m, p.team);
      if (p === kicker) { pos.x = ko.x - d * 0.6; pos.z = ko.z; }
      else if (p.team !== kickoffTeam && p.team !== 2) {
        const dx = pos.x - ko.x, dz = pos.z - ko.z, dd = hyp(dx, dz);
        if (dd < keepOut) {
          const nx = dd > 0.01 ? dx / dd : -d, nz = dd > 0.01 ? dz / dd : 0;
          pos.x = ko.x + nx * keepOut; pos.z = ko.z + nz * keepOut;
        }
      }
      if (p.sentOff > 0) Object.assign(pos, benchPos(m, p));
      p.x = pos.x; p.z = pos.z; p.y = 0;
      p.vx = p.vy = p.vz = 0;
      p.onGround = true;
      p.facing = d > 0 ? Math.PI / 2 : -Math.PI / 2;
      p.state = 'normal'; p.stateT = 0; p.lock = 0;
      p.holding = false; p.holdT = 0;
      p.actions.length = 0;
      p.anim = 'idle'; p.animT = 0;
    });
  }

  // ============================================================
  // INPUT FROM HUMANS
  // ============================================================
  function playerByKey(m, key) { return m.players.find(p => p.key === key) || null; }

  function setInput(m, id, input) {
    const p = m.players[id];
    if (!p || !input) return;
    const i = p.input;
    i.mx = clamp(+input.mx || 0, -1, 1);
    i.mz = clamp(+input.mz || 0, -1, 1);
    i.sprint = !!input.sprint;
    if (Number.isFinite(input.aimYaw)) i.aimYaw = input.aimYaw;
    if (Number.isFinite(input.aimElev)) i.aimElev = clamp(input.aimElev, -0.4, 1.2);
    i.charging = !!input.charging;
  }

  const ACTIONS = ['primary', 'secondary', 'jump', 'special', 'ultimate'];
  function queueAction(m, id, a) {
    const p = m.players[id];
    if (!p || !a || !ACTIONS.includes(a.type)) return;
    if (p.actions.length < 8) p.actions.push(a);
  }

  // ============================================================
  // MAIN STEP
  // ============================================================
  function step(m, dt = MATCH.tick) {
    m.clock += dt;
    m.tick++;
    const H = hooks();

    updateTimers(m, dt);
    updatePhase(m, dt);

    const live = m.phase === 'play' || m.phase === 'goal';
    if (m.phase === 'ritual') ritualStep(m);
    else if (m.phase === 'fulltime') ceremony(m, dt);
    else if (live) {
      for (const p of m.players) if (!p.human) aiThink(m, p, dt);
      for (const p of m.players) processActions(m, p);
      for (const p of m.players) movePlayer(m, p, dt);
      separatePlayers(m);
      updatePossession(m, dt);
      updateBall(m, dt);
      if (m.phase === 'play') {
        checkGoal(m);
        checkBounds(m);
        updateOneNet(m);
        m.time -= dt;
        if (m.time <= 0 && m.phase === 'play') endHalf(m);
      }
    } else {
      if (m.phase === 'out') updateBall(m, dt, true);   // the ball rolls on while play is stopped
      for (const p of m.players) {
        p.actions.length = 0;
        p.vx = p.vz = 0;
        if (p.anim !== 'celebrate' && p.anim !== 'sig') p.anim = 'idle';
      }
    }
    if (H.update) H.update(m, dt, api);
    updateAnims(m);
  }

  function winner(m) { return m.score[0] > m.score[1] ? 0 : m.score[1] > m.score[0] ? 1 : -1; }

  function updateTimers(m, dt) {
    for (const p of m.players) {
      p.kickCd = Math.max(0, p.kickCd - dt);
      p.tackleCd = Math.max(0, p.tackleCd - dt);
      p.lock = Math.max(0, p.lock - dt);
      p.stealImmune = Math.max(0, p.stealImmune - dt);
      p.flash = Math.max(0, p.flash - dt);
      p.animT += dt;
      for (let i = p.buffs.length - 1; i >= 0; i--) {
        p.buffs[i].time -= dt;
        if (p.buffs[i].time <= 0) p.buffs.splice(i, 1);
      }
      if (p.sentOff > 0) {
        p.sentOff -= dt;
        if (p.sentOff <= 0) {
          p.sentOff = 0;
          const pos = formationPos(m, p.team, p.slot);
          p.x = pos.x; p.z = clamp(pos.z, -m.field.halfW + 1, m.field.halfW - 1);
          emit(m, { t: 'return', id: p.id });
        }
      }
    }
  }

  function updatePhase(m, dt) {
    if (m.phase === 'play' || m.phase === 'fulltime') return;
    m.phaseTimer -= dt;
    if (m.phaseTimer > 0) return;
    switch (m.phase) {
      case 'ritual':
        // The coin toss winner kicks off the 1st half
        m.firstKick = m.coin === null ? 0 : m.coin;
        resetPositions(m, m.firstKick);
        m.phase = 'kickoff';
        m.phaseTimer = MATCH.kickoffPause;
        emit(m, { t: 'kickoff' });
        break;
      case 'kickoff':
      case 'freekick':
        m.phase = 'play';
        emit(m, { t: 'whistle' });
        break;
      case 'out':
        placeRestart(m);
        break;
      case 'goal':
        resetPositions(m, m.kickoffTeam);
        m.phase = 'kickoff';
        m.phaseTimer = MATCH.kickoffPause;
        emit(m, { t: 'kickoff' });
        break;
      case 'halftime':
        m.half = 2;
        m.time = m.halfDuration;
        resetPositions(m, 1 - m.firstKick);
        m.phase = 'kickoff';
        m.phaseTimer = MATCH.kickoffPause;
        emit(m, { t: 'secondHalf' });
        break;
    }
  }

  function endHalf(m) {
    m.time = 0;
    if (m.half === 1) {
      m.phase = 'halftime';
      m.phaseTimer = MATCH.halftimePause;
      emit(m, { t: 'halftime' });
    } else {
      m.phase = 'fulltime';
      emit(m, { t: 'fulltime', score: m.score.slice() });
    }
  }

  function emit(m, ev) {
    ev.at = r2(m.clock);
    m.events.push(ev);
    if (m.events.length > 200) m.events.splice(0, m.events.length - 200);
  }

  // ============================================================
  // ACTIONS: shoot, pass, tackle, jump, abilities
  // ============================================================
  function processActions(m, p) {
    if (p.sentOff > 0) { p.actions.length = 0; return; }
    const H = hooks();
    for (const a of p.actions) {
      switch (a.type) {
        case 'primary':
          if (canKick(m, p)) shoot(m, p, a);
          else if (!p.holding) tackle(m, p);
          break;
        case 'secondary':
          if (canKick(m, p)) pass(m, p, a);
          else if (p.human) { p.callPassT = m.clock; emit(m, { t: 'call', id: p.id }); }
          break;
        case 'jump':
          jump(m, p, a);
          break;
        case 'special':
        case 'ultimate':
          if (H.activate) H.activate(m, p, a.type, api);
          break;
      }
    }
    p.actions.length = 0;
  }

  function canKick(m, p) {
    if (p.state !== 'normal' || p.lock > 0 || p.kickCd > 0) return false;
    const b = m.ball;
    if (b.owner === p.id) return true;
    if (b.owner !== null) return false; // someone else has it → you tackle instead
    return hyp(b.x - p.x, b.z - p.z) < PHYS.kickReach && b.y < p.y + 1.3;
  }

  // Send the ball flying. yaw = direction, elev = angle above the ground.
  function launchBall(m, p, yaw, elev, speed, spin, fromFeet) {
    const b = m.ball;
    speed = Math.min(speed, PHYS.maxBallSpeed);
    if (fromFeet) {
      const off = p.holding ? 0.45 : PHYS.dribbleDist * 0.8;
      b.x = p.x + Math.sin(yaw) * off;
      b.z = p.z + Math.cos(yaw) * off;
      b.y = p.holding ? p.y + 0.6 : Math.max(b.y, PHYS.ballRadius);
    }
    p.holding = false;
    b.owner = null;
    const h = Math.cos(elev) * speed;
    b.vx = Math.sin(yaw) * h;
    b.vz = Math.cos(yaw) * h;
    b.vy = Math.sin(elev) * speed;
    b.sx = (spin && spin.x) || 0;
    b.sy = (spin && spin.y) || 0;
    b.sz = (spin && spin.z) || 0;
    b.pickupBlock = { id: p.id, until: m.clock + PHYS.pickupBlock };
    p.kickCd = PHYS.kickCooldown;
    touch(m, p);
  }

  function shoot(m, p, a) {
    const b = m.ball;
    const H = hooks();
    const charge = clamp(Number.isFinite(a.charge) ? a.charge : 0.5, 0, 1);
    const volley = b.owner !== p.id;
    if (H.beforeShoot && H.beforeShoot(m, p, a, api) === false) return;

    let power = PHYS.shotMin + (PHYS.shotMax * (0.75 + p.stats.shooting / 330) - PHYS.shotMin) * charge;
    power *= statMult(p, 'kick');
    let yaw = Number.isFinite(a.aimYaw) ? a.aimYaw : p.facing;
    let elev = clamp(Number.isFinite(a.aimElev) ? a.aimElev : 0.1, -0.1, 1.1) + 0.05 * charge;
    if (p.holding) { power = Math.max(power, 19); elev = Math.max(elev, 0.42); }

    // Accuracy: worse shooters (and harder shots) spray a bit more.
    const acc = clamp((p.stats.shooting / 100) * statMult(p, 'accuracy'), 0.3, 0.995);
    let err = (1 - acc) * 0.2 * (0.4 + charge);
    if (volley) { power *= 0.85; err *= 1.6; }
    yaw += gauss() * err;
    elev += gauss() * err * 0.4;

    // Curl: moving sideways while shooting bends the ball (Magnus effect).
    const curl = clamp(+a.curl || 0, -1, 1);
    const spin = { x: 0, y: -curl * 10 * (0.4 + 0.6 * charge), z: 0 };

    launchBall(m, p, yaw, elev, power, spin, !volley);
    p.anim = volley && b.y > 0.9 ? 'volley' : 'kick';
    p.animT = 0;
    m.lastShot = { team: p.team, by: p.id, t: m.clock };
    emit(m, { t: 'kick', id: p.id, power: r2(power), kind: 'shot' });
    if (H.afterKick) H.afterKick(m, p, 'shot', api);
  }

  // Quick physics flight to find the launch speed that lands at distance d.
  function solveLob(d, elev) {
    let lo = 4, hi = 36;
    for (let i = 0; i < 14; i++) {
      const v = (lo + hi) / 2;
      let x = 0, y = 0, vx = Math.cos(elev) * v, vy = Math.sin(elev) * v;
      const h = 1 / 60;
      for (let s = 0; s < 400; s++) {
        const sp = Math.hypot(vx, vy);
        vx -= vx * sp * PHYS.airDrag * h;
        vy -= (vy * sp * PHYS.airDrag + PHYS.gravity) * h;
        x += vx * h; y += vy * h;
        if (y < 0 && vy < 0) break;
      }
      if (x < d) lo = v; else hi = v;
    }
    return (lo + hi) / 2;
  }

  function pass(m, p, a) {
    const b = m.ball;
    const H = hooks();
    const lob = !!a.lob;
    const aim = Number.isFinite(a.aimYaw) ? a.aimYaw : p.facing;
    let target = a.targetId != null ? m.players[a.targetId] : null;
    if (target && (target.team !== p.team || target.sentOff > 0 || target === p)) target = null;
    if (!target) target = findPassTarget(m, p, aim);
    if (H.passTarget) target = H.passTarget(m, p, target, aim, api) || target;

    let yaw, elev, speed;
    if (target) {
      // Aim where the receiver WILL be, not where they are.
      const d0 = hyp(target.x - b.x, target.z - b.z);
      const lead = Math.min(1.1, d0 / (lob ? 13 : 14)) * 0.85;
      const tx = clamp(target.x + target.vx * lead, m.area.x0 + 0.5, m.area.x1 - 0.5);
      const tz = clamp(target.z + target.vz * lead, -m.field.halfW + 0.5, m.field.halfW - 0.5);
      const d = hyp(tx - b.x, tz - b.z);
      yaw = yawOf(tx - b.x, tz - b.z);
      if (lob || p.holding) {
        elev = p.holding && !lob ? 0.3 : 0.66;
        speed = solveLob(d * (lob ? 0.92 : 0.8), elev);
      } else {
        elev = 0;
        speed = Math.sqrt(4.5 * 4.5 + 2 * (PHYS.rollDecel + PHYS.rollDamping * 7) * d);
      }
    } else if (Number.isFinite(a.dist)) {
      // Into space, at a chosen distance (bots: keeper throws, one-net knock-backs)
      yaw = aim;
      elev = lob ? 0.62 : 0;
      speed = lob ? solveLob(a.dist * 0.85, elev) : Math.sqrt(4.5 * 4.5 + 2 * (PHYS.rollDecel + PHYS.rollDamping * 7) * a.dist);
    } else {
      yaw = aim;
      elev = lob ? 0.6 : 0;
      speed = lob ? 15 : 13;
    }
    speed = clamp(speed, PHYS.passMin, PHYS.passMax);

    const acc = clamp((p.stats.passing / 100) * statMult(p, 'pass'), 0.3, 0.998);
    yaw += gauss() * (1 - acc) * 0.09;

    const spin = lob ? { x: Math.cos(yaw) * -4, y: 0, z: Math.sin(yaw) * 4 } : null; // backspin floats lobs
    launchBall(m, p, yaw, elev, speed, spin, true);
    p.anim = 'pass';
    p.animT = 0;
    m.pendingPass = { from: p.id, to: target ? target.id : null, team: p.team, t: m.clock };
    emit(m, { t: 'pass', id: p.id, to: target ? target.id : null, lob });
    if (H.afterKick) H.afterKick(m, p, 'pass', api);
  }

  // Best teammate roughly in the direction you are aiming.
  function findPassTarget(m, p, yaw) {
    let best = null, bestScore = Infinity;
    for (const t of m.players) {
      if (t.team !== p.team || t === p || t.sentOff > 0) continue;
      const dx = t.x - p.x, dz = t.z - p.z, d = hyp(dx, dz);
      if (d < 2.5) continue;
      const ang = Math.abs(wrapAngle(yawOf(dx, dz) - yaw));
      if (ang > 0.75) continue;
      let score = ang * 10 + d * 0.12;
      if (!laneOpen(m, p, t)) score += 4;
      if (score < bestScore) { bestScore = score; best = t; }
    }
    return best;
  }

  function distToSegment(px, pz, ax, az, bx, bz) {
    const vx = bx - ax, vz = bz - az;
    const len2 = vx * vx + vz * vz || 1;
    const t = clamp(((px - ax) * vx + (pz - az) * vz) / len2, 0, 1);
    return hyp(px - (ax + vx * t), pz - (az + vz * t));
  }

  function laneOpen(m, a, t) {
    for (const e of m.players) {
      if (e.team === a.team || e.sentOff > 0) continue;
      if (distToSegment(e.x, e.z, a.x, a.z, t.x, t.z) < 1.3) return false;
    }
    return true;
  }

  function tackle(m, p) {
    if (p.tackleCd > 0 || !p.onGround || p.lock > 0 || p.state !== 'normal') return;
    let yaw = p.facing;
    // Small aim assist: slide at the ball if it's close and roughly ahead.
    const b = m.ball;
    const dx = b.x - p.x, dz = b.z - p.z;
    if (hyp(dx, dz) < 4.5) {
      const ay = yawOf(dx, dz);
      if (Math.abs(wrapAngle(ay - yaw)) < 1.0) yaw = ay;
    }
    p.state = 'slide';
    p.stateT = PHYS.tackleTime;
    p.slideDir = yaw;
    p.facing = yaw;
    p.slideTouched = false;
    p.slideFouled = false;
    p.tackleCd = PHYS.tackleCooldown;
    p.lock = PHYS.tackleTime + PHYS.tackleRecover;
    p.anim = 'slide';
    p.animT = 0;
    emit(m, { t: 'slide', id: p.id });
  }

  function jump(m, p, a) {
    if (!p.onGround || p.lock > 0 || p.state !== 'normal' || p.holding) return;
    const mv = hyp(p.input.mx, p.input.mz);
    if (p.role === 'GK' && inOwnBox(m, p.team, p.x, p.z) && (a.dive || mv > 0.4)) {
      // Goalkeeper dive in the direction you are moving.
      const dir = Number.isFinite(a.diveYaw) ? a.diveYaw : yawOf(p.input.mx, p.input.mz);
      const sp = PHYS.diveSpeed * Math.sqrt(statMult(p, 'reach'));
      p.state = 'dive';
      p.stateT = PHYS.diveTime;
      p.diveDir = dir;
      p.diveSide = Math.sign(wrapAngle(dir - p.facing)) || 1;
      p.vx = Math.sin(dir) * sp;
      p.vz = Math.cos(dir) * sp;
      p.vy = 3.4;
      p.onGround = false;
      p.lock = PHYS.diveTime + 0.35;
      p.anim = 'dive';
      p.animT = 0;
      emit(m, { t: 'dive', id: p.id });
      return;
    }
    p.vy = PHYS.jumpSpeed * Math.sqrt(statMult(p, 'jump'));
    p.onGround = false;
    p.anim = 'jump';
    p.animT = 0;
  }

  // ============================================================
  // MOVEMENT
  // ============================================================
  function approach(p, tvx, tvz, maxStep) {
    const dx = tvx - p.vx, dz = tvz - p.vz;
    const d = hyp(dx, dz);
    if (d <= maxStep) { p.vx = tvx; p.vz = tvz; }
    else { p.vx += (dx / d) * maxStep; p.vz += (dz / d) * maxStep; }
  }

  function movePlayer(m, p, dt) {
    if (p.sentOff > 0) {
      const bp = benchPos(m, p);
      p.x = bp.x; p.z = bp.z; p.y = 0; p.vx = p.vz = p.vy = 0;
      return;
    }
    const inp = p.input;
    const H = hooks();

    if (p.state === 'slide') {
      p.stateT -= dt;
      const k = Math.max(0, p.stateT / PHYS.tackleTime);
      const sp = PHYS.tackleSpeed * Math.sqrt(k) * Math.sqrt(statMult(p, 'speed'));
      p.vx = Math.sin(p.slideDir) * sp;
      p.vz = Math.cos(p.slideDir) * sp;
      if (p.stateT <= 0) { p.state = 'normal'; p.vx *= 0.3; p.vz *= 0.3; }
    } else if (p.state === 'dive') {
      p.stateT -= dt;
      if (p.onGround) { p.vx *= Math.exp(-6 * dt); p.vz *= Math.exp(-6 * dt); }
      if (p.stateT <= 0 && p.onGround) p.state = 'normal';
    } else {
      let mx = inp.mx || 0, mz = inp.mz || 0;
      let mag = hyp(mx, mz);
      if (mag > 1) { mx /= mag; mz /= mag; mag = 1; }
      if (p.lock > 0 || p.flags.frozen) { mx = mz = 0; mag = 0; }
      if (p.flags.forcedMove) {
        // Pulled (e.g. taunted): the pull wins, but the player keeps some of their own steering
        const f = p.flags.forcedMove, k = f.k || 0.6;
        mx = f.x * k + mx * (1 - k); mz = f.z * k + mz * (1 - k);
        const h = hyp(mx, mz) || 1;
        mag = Math.min(1, Math.max(0.5, h)); mx /= h; mz /= h;
      }

      const owner = m.ball.owner === p.id;
      let speed = runSpeed(p) * mag;
      const wantSprint = inp.sprint && mag > 0.2 && !p.holding;
      if (wantSprint && p.stamina > PHYS.sprintMinStamina) {
        speed *= PHYS.sprintMult;
        p.stamina = Math.max(0, p.stamina - PHYS.sprintDrain * statMult(p, 'staminaUse') * dt);
        p.sprinting = true;
      } else {
        p.sprinting = false;
        p.stamina = Math.min(PHYS.staminaMax, p.stamina + PHYS.staminaRegen * (mag > 0.2 ? 0.6 : 1) * dt);
      }
      if (owner && !p.holding) speed *= PHYS.dribbleMult;
      if (p.holding) speed *= 0.7;
      if (H.speedFactor) speed *= H.speedFactor(m, p, api);

      const tvx = mag > 0 ? (mx / mag) * speed : 0;
      const tvz = mag > 0 ? (mz / mag) * speed : 0;
      approach(p, tvx, tvz, (p.onGround ? PHYS.accel : PHYS.airControl) * dt);

      // Facing: towards where you aim while charging a shot, else where you run.
      let want = null;
      if (inp.charging && p.human) want = inp.aimYaw;
      else if (mag > 0.15) want = yawOf(mx, mz);
      if (want !== null) p.facing = turnToward(p.facing, want, PHYS.turnRate * dt);
    }

    if (!p.onGround) {
      p.vy -= PHYS.playerGravity * dt;
      p.y += p.vy * dt;
      if (p.y <= 0) { p.y = 0; p.vy = 0; p.onGround = true; }
    }
    p.x += p.vx * dt;
    p.z += p.vz * dt;
    clampPlayer(m, p);
  }

  // Players can run off the lines onto the run-off grass, but not
  // through the fence, and not into the goal frames.
  function clampPlayer(m, p) {
    const F = m.field, B = m.bounds, r = PHYS.playerRadius;
    const xMin = m.oneNet ? m.area.x0 - 6 : -B.x + r;   // one net: just a few steps over halfway
    p.x = clamp(p.x, xMin, B.x - r);
    p.z = clamp(p.z, -B.z + r, B.z - r);
    if (Math.abs(p.z) < F.goalWidth / 2 + r && Math.abs(p.x) > F.halfL - r) p.x = Math.sign(p.x) * (F.halfL - r);
    if (p.holding) {
      // A keeper holding the ball must stay in the box.
      const gx = ownGoalX(m, p.team), d = attackDir(m, p.team);
      p.x = d > 0 ? clamp(p.x, gx + 0.6, gx + F.boxDepth) : clamp(p.x, gx - F.boxDepth, gx - 0.6);
      p.z = clamp(p.z, -F.boxWidth / 2, F.boxWidth / 2);
    }
  }

  // Players are solid: push overlapping players apart (a few passes for crowds).
  function separatePlayers(m) {
    const minD = PHYS.playerRadius * 2;
    const ps = m.players;
    for (let iter = 0; iter < 3; iter++) {
      for (let i = 0; i < ps.length; i++) {
        const a = ps[i];
        if (a.sentOff > 0) continue;
        for (let j = i + 1; j < ps.length; j++) {
          const b = ps[j];
          if (b.sentOff > 0) continue;
          if (Math.abs(a.y - b.y) > 1.2) continue;
          let dx = b.x - a.x, dz = b.z - a.z;
          let d = hyp(dx, dz);
          if (d >= minD) continue;
          // "Phasing" players (an ability) walk straight through opponents.
          if (a.team !== b.team && (a.flags.phase || b.flags.phase)) continue;
          if (d < 1e-4) { dx = 1; dz = 0; d = 1; }
          const push = (minD - d) / 2;
          const nx = dx / d, nz = dz / d;
          // "Heavy" players (abilities) don't get pushed.
          const wa = a.flags.heavy ? 0 : 1, wb = b.flags.heavy ? 0 : 1;
          const tot = wa + wb || 1;
          a.x -= nx * push * 2 * (wa / tot); a.z -= nz * push * 2 * (wa / tot);
          b.x += nx * push * 2 * (wb / tot); b.z += nz * push * 2 * (wb / tot);
          if (iter === 0 && a.team !== b.team) {
            const H = hooks();
            if (H.onContact) H.onContact(m, a, b, api);
          }
        }
      }
    }
    for (const p of ps) if (p.sentOff <= 0) clampPlayer(m, p);
  }

  // ============================================================
  // POSSESSION: dribbling, stealing, trapping, keeper catches
  // ============================================================
  function touch(m, p) {
    const b = m.ball;
    b.lastTouch = p.id;
    m.touches.push({ id: p.id, team: p.team, t: m.clock });
    if (m.touches.length > 6) m.touches.shift();
    // A pass is "complete" when a teammate touches the ball next.
    const pp = m.pendingPass;
    if (pp && p.id !== pp.from) {
      const H = hooks();
      if (p.team === pp.team) {
        emit(m, { t: 'passDone', from: pp.from, to: p.id });
        if (H.onPassComplete) H.onPassComplete(m, m.players[pp.from], p, api);
      }
      m.pendingPass = null;
    }
    if (m.lastShot && p.team !== m.lastShot.team && p.role !== 'GK') m.lastShot = null;
  }

  function giveBall(m, p) {
    const b = m.ball;
    b.owner = p.id;
    b.vy = 0;
    b.sx = b.sy = b.sz = 0;
    touch(m, p);
    onControl(m, p);
  }

  function poke(m, p, dir, speed) {
    const b = m.ball;
    const prev = b.owner;
    b.owner = null;
    if (prev !== null) m.players[prev].holding = false;
    b.vx = Math.sin(dir) * speed + p.vx * 0.2;
    b.vz = Math.cos(dir) * speed + p.vz * 0.2;
    b.vy = 1.2;
    b.y = Math.max(b.y, PHYS.ballRadius);
    b.pickupBlock = { id: prev, until: m.clock + 0.5 };
    touch(m, p);
  }

  function resolveSlides(m) {
    const b = m.ball;
    const H = hooks();
    for (const p of m.players) {
      if (p.state !== 'slide' || p.sentOff > 0) continue;
      const fx = p.x + Math.sin(p.slideDir) * 0.75;
      const fz = p.z + Math.cos(p.slideDir) * 0.75;
      if (!p.slideTouched && b.y < 0.7 && hyp(b.x - fx, b.z - fz) < 0.85) {
        const o = b.owner !== null ? m.players[b.owner] : null;
        if (o && o.team !== p.team) {
          p.slideTouched = true;
          if (o.holding) continue;
          const chance = clamp(0.82 * (0.6 + p.stats.defense / 250) * statMult(p, 'tackle') / statMult(o, 'tackleResist'), 0.03, 0.98);
          if (Math.random() < chance) {
            poke(m, p, p.slideDir, 7 + Math.random() * 2);
            emit(m, { t: 'tackle', id: p.id, on: o.id, ok: true });
            if (o.onGround && o.state === 'normal') { o.anim = 'fall'; o.animT = 0; } // stumble (visual only)
            if (H.onTackle) H.onTackle(m, p, o, api);
          } else {
            emit(m, { t: 'tackle', id: p.id, on: o.id, ok: false });
            if (H.onTackleFail) H.onTackleFail(m, p, o, api);
          }
        } else if (!o) {
          p.slideTouched = true;
          poke(m, p, p.slideDir, 6.5);
        }
      }
      // Hitting the player before the ball is a foul.
      if (!p.slideTouched && !p.slideFouled) {
        for (const o of m.players) {
          if (o.team === p.team || o.sentOff > 0 || !o.onGround) continue;
          if (hyp(o.x - p.x, o.z - p.z) < 0.86) {
            p.slideFouled = true;
            foul(m, p, o);
            break;
          }
        }
      }
    }
  }

  function foul(m, offender, victim) {
    const H = hooks();
    if (H.onFoul && H.onFoul(m, offender, victim, api) === false) return; // e.g. foul-immune
    if (m.phase !== 'play') return;
    emit(m, { t: 'foul', by: offender.id, on: victim.id });
    if (victim.state === 'normal') { victim.anim = 'fall'; victim.animT = 0; }
    m.phase = 'freekick';
    m.phaseTimer = MATCH.freekickPause;
    const b = m.ball;
    b.vx = b.vy = b.vz = 0;
    if (b.owner !== null) m.players[b.owner].holding = false;
    b.owner = victim.id;
    b.y = PHYS.ballRadius;
    victim.stealImmune = 1.5;
    onControl(m, victim);
    // Opponents must stand 4 m away.
    for (const p of m.players) {
      p.vx = p.vz = 0;
      if (p.team === victim.team || p.sentOff > 0) continue;
      const dx = p.x - victim.x, dz = p.z - victim.z, d = hyp(dx, dz);
      if (d < 4) {
        const nx = d > 0.01 ? dx / d : -attackDir(m, victim.team), nz = d > 0.01 ? dz / d : 0;
        p.x = victim.x + nx * 4; p.z = victim.z + nz * 4;
        clampPlayer(m, p);
      }
    }
  }

  function updatePossession(m, dt) {
    const b = m.ball;
    const H = hooks();
    resolveSlides(m);

    if (b.owner !== null) {
      const o = m.players[b.owner];
      if (!o || o.sentOff > 0 || o.state === 'dive') {
        b.owner = null;
        if (o) o.holding = false;
        return;
      }
      if (o.holding) {
        o.holdT += dt;
        b.x = o.x + Math.sin(o.facing) * 0.32;
        b.z = o.z + Math.cos(o.facing) * 0.32;
        b.y = o.y + 1.05;
        b.vx = o.vx; b.vy = o.vy; b.vz = o.vz;
        if (o.holdT > PHYS.gkHoldMax) { o.holding = false; b.y = PHYS.ballRadius; }
        return;
      }
      // Dribble: the ball rolls just in front of your feet, with little touches.
      const run = hyp(o.vx, o.vz);
      const touchOff = PHYS.dribbleDist + 0.14 * Math.sin(m.clock * (5 + run * 1.3)) * Math.min(1, run / 3);
      const tx = o.x + Math.sin(o.facing) * touchOff;
      const tz = o.z + Math.cos(o.facing) * touchOff;
      const k = Math.min(1, dt * 18);
      b.x += (tx - b.x) * k;
      b.z += (tz - b.z) * k;
      b.y = PHYS.ballRadius;
      b.vx = o.vx; b.vz = o.vz; b.vy = 0;
      constrainOwnedBall(m, b);

      // Opponents pressing you can win the ball.
      if (o.stealImmune <= 0) {
        for (const e of m.players) {
          if (e.team === o.team || e.sentOff > 0 || !e.onGround || e.state !== 'normal' || e.lock > 0) continue;
          if (hyp(e.x - b.x, e.z - b.z) > PHYS.controlRadius * 0.95) continue;
          if (e.flags.noSteal) continue;
          if (o.flags.ghost && !e.human) continue;   // bots can't see an invisible player
          const dribble = (o.stats.speed + o.stats.passing) / 200;
          const rate = PHYS.stealRate * (0.5 + e.stats.defense / 100) / (0.5 + dribble) *
            statMult(e, 'tackle') / statMult(o, 'tackleResist');
          if (Math.random() < rate * dt) {
            giveBall(m, e);
            e.stealImmune = 0.6;
            emit(m, { t: 'steal', id: e.id, from: o.id });
            if (H.onSteal) H.onSteal(m, e, o, api);
          }
          break;
        }
      }
      return;
    }

    // Loose ball: can a goalkeeper catch it?
    for (const gk of m.players) {
      if (gk.role === 'GK' && gk.sentOff <= 0) tryCatch(m, gk);
      if (b.owner !== null) return;
    }

    // Loose ball low enough to control?
    if (b.y > 0.6) return;
    let best = null, bd = Infinity;
    for (const p of m.players) {
      if (p.sentOff > 0 || p.state !== 'normal' || p.lock > 0 || p.flags.noControl) continue;
      if (b.pickupBlock.id === p.id && m.clock < b.pickupBlock.until) continue;
      if (p.y > 0.3) continue;
      const d = hyp(b.x - p.x, b.z - p.z);
      if (d > PHYS.controlRadius) continue;
      const rel = hyp(b.vx - p.vx, b.vz - p.vz);
      if (rel > PHYS.trapMaxSpeed * statMult(p, 'control')) continue;
      if (d < bd) { bd = d; best = p; }
    }
    if (best) {
      giveBall(m, best);
      b.y = PHYS.ballRadius;
      emit(m, { t: 'control', id: best.id });
    }
  }

  // A dribbled ball can't go through the fence. (Dribbling it over a
  // line is allowed — that's out of play, see checkBounds.)
  function constrainOwnedBall(m, b) {
    const r = PHYS.ballRadius, B = m.bounds;
    b.x = clamp(b.x, -B.x + r, B.x - r);
    b.z = clamp(b.z, -B.z + r, B.z - r);
  }

  function tryCatch(m, gk) {
    const b = m.ball;
    const H = hooks();
    if (gk.state === 'slide') return;
    if (b.pickupBlock.id === gk.id && m.clock < b.pickupBlock.until) return;
    if (!inOwnBox(m, gk.team, b.x, b.z, 0.5)) return;
    if (H.canCatch && H.canCatch(m, gk, api) === false) return;

    const diving = gk.state === 'dive';
    const reach = (diving ? PHYS.gkDiveReach : PHYS.gkReach) * statMult(gk, 'reach');
    const hy = gk.y + (diving ? 0.5 : 1.0);
    const vReach = (diving ? 0.9 : 1.3) * Math.sqrt(statMult(gk, 'reach'));
    const dh = hyp(b.x - gk.x, b.z - gk.z);
    const dy = b.y - hy;
    if ((dh / reach) ** 2 + (dy / vReach) ** 2 > 1) return;

    const sp = hyp(b.vx, b.vy, b.vz);
    const wasShot = m.lastShot && m.lastShot.team !== gk.team && m.clock - m.lastShot.t < 3;
    const forced = H.autoSave && H.autoSave(m, gk, api);
    if (sp < PHYS.gkCatchSpeed * statMult(gk, 'catch') || forced) {
      b.owner = gk.id;
      gk.holding = true;
      gk.holdT = 0;
      b.vx = b.vy = b.vz = 0;
      b.sx = b.sy = b.sz = 0;
      touch(m, gk);
      onControl(m, gk);
      if (wasShot) { emit(m, { t: 'save', id: gk.id, caught: true }); if (H.onSave) H.onSave(m, gk, api); }
      m.lastShot = null;
    } else {
      // Too hot to hold: parry it away from goal.
      const away = attackDir(m, gk.team);
      b.vx = away * Math.abs(b.vx) * 0.35 + away * 2;
      b.vz = b.vz * 0.4 + gauss() * 3;
      b.vy = Math.abs(b.vy) * 0.3 + 2.5;
      b.sx = b.sy = b.sz = 0;
      b.pickupBlock = { id: gk.id, until: m.clock + 0.4 };
      touch(m, gk);
      if (wasShot) { emit(m, { t: 'save', id: gk.id, caught: false }); if (H.onSave) H.onSave(m, gk, api); }
      m.lastShot = null;
    }
  }

  // ============================================================
  // BALL PHYSICS (gravity, bounce, drag, spin, walls, posts, nets)
  // ============================================================
  // noPlayers = true while play is stopped (the ball just rolls out)
  function updateBall(m, dt, noPlayers) {
    const b = m.ball;
    if (b.owner !== null) return;
    const H = hooks();
    const SUB = 3;                 // small sub-steps so fast shots don't skip through posts
    const h = dt / SUB;
    const r = PHYS.ballRadius;
    for (let s = 0; s < SUB; s++) {
      const prevX = b.x;
      const airborne = b.y > r + 0.005 || b.vy > 0.01;
      if (airborne) {
        const sp = hyp(b.vx, b.vy, b.vz);
        const drag = PHYS.airDrag * sp;
        // Magnus force: a = k * (spin × velocity) — this is what makes the ball curve.
        const ax = PHYS.magnus * (b.sy * b.vz - b.sz * b.vy);
        const ay = PHYS.magnus * (b.sz * b.vx - b.sx * b.vz);
        const az = PHYS.magnus * (b.sx * b.vy - b.sy * b.vx);
        b.vx += (ax - b.vx * drag) * h;
        b.vy += (ay - b.vy * drag - PHYS.gravity) * h;
        b.vz += (az - b.vz * drag) * h;
        const decay = Math.exp(-PHYS.spinDecay * h);
        b.sx *= decay; b.sy *= decay; b.sz *= decay;
      } else {
        // Rolling on the grass: friction slows it down.
        b.y = r;
        b.vy = 0;
        const hs = hyp(b.vx, b.vz);
        if (hs > 0) {
          const dec = (PHYS.rollDecel + PHYS.rollDamping * hs) * h;
          const f = Math.max(0, hs - dec) / hs;
          b.vx *= f; b.vz *= f;
        }
        const decay = Math.exp(-3 * h);
        b.sx *= decay; b.sy *= decay; b.sz *= decay;
      }
      if (H.ballForce) H.ballForce(m, b, h, api);

      b.x += b.vx * h;
      b.y += b.vy * h;
      b.z += b.vz * h;

      collideWorld(m, b, prevX);
      if (noPlayers) continue;
      collideBallPlayers(m);
      if (b.owner !== null) return; // a header/keeper took it
    }
  }

  function collideWorld(m, b, prevX) {
    const r = PHYS.ballRadius;
    const F = m.field, B = m.bounds;
    const hl = F.halfL;
    const gw2 = F.goalWidth / 2, gh = F.goalHeight;

    // Ground bounce
    if (b.y < r) {
      b.y = r;
      if (b.vy < -1.0) {
        b.vy = -b.vy * PHYS.ballBounce;
        b.vx *= PHYS.ballBounceFriction;
        b.vz *= PHYS.ballBounceFriction;
        b.sx *= 0.7; b.sy *= 0.7; b.sz *= 0.7;
        if (b.vy > 2.5) emit(m, { t: 'bounce', v: r2(b.vy) });
      } else b.vy = 0;
    }

    // The fence around the whole ground (the lines are NOT walls any more:
    // crossing one is "out of play", see checkBounds).
    if (b.z > B.z - r) { b.z = B.z - r; b.vz = -Math.abs(b.vz) * PHYS.fenceBounce; wallHit(m, b); }
    else if (b.z < -B.z + r) { b.z = -B.z + r; b.vz = Math.abs(b.vz) * PHYS.fenceBounce; wallHit(m, b); }
    if (b.x > B.x - r) { b.x = B.x - r; b.vx = -Math.abs(b.vx) * PHYS.fenceBounce; wallHit(m, b); }
    else if (b.x < -B.x + r) { b.x = -B.x + r; b.vx = Math.abs(b.vx) * PHYS.fenceBounce; wallHit(m, b); }

    // Goal mouths and nets: a ball that crosses the goal line between the
    // posts and under the bar is caught by the net.
    for (const s of [-1, 1]) {
      if (s * b.x <= hl) { if (b.inNet === s) b.inNet = 0; continue; }
      if (s * prevX <= hl) {
        const inMouth = Math.abs(b.z) < gw2 - r * 0.2 && b.y < gh - r * 0.2;
        b.inNet = inMouth ? s : 0;
      }
      if (b.inNet === s) netConstraints(m, b, s);
    }

    // Posts and crossbars
    for (const s of [-1, 1]) {
      const px = s * hl;
      collideSegment(m, b, px, 0, -gw2, px, gh, -gw2);
      collideSegment(m, b, px, 0, gw2, px, gh, gw2);
      collideSegment(m, b, px, gh, -gw2, px, gh, gw2);
    }
  }

  function wallHit(m, b) {
    if (hyp(b.vx, b.vz) > 8) emit(m, { t: 'wall' });
  }

  // Inside the goal the net soaks up the ball's speed.
  function netConstraints(m, b, s) {
    const r = PHYS.ballRadius, F = m.field;
    const hl = F.halfL, gw2 = F.goalWidth / 2, gh = F.goalHeight;
    if (s * b.x > hl + F.goalDepth - r) {
      b.x = s * (hl + F.goalDepth - r);
      b.vx = -b.vx * 0.12; b.vy *= 0.6; b.vz *= 0.6;
    }
    if (Math.abs(b.z) > gw2 - r) {
      b.z = Math.sign(b.z) * (gw2 - r);
      b.vz = -b.vz * 0.2; b.vx *= 0.7;
    }
    if (b.y > gh - r) {
      b.y = gh - r;
      b.vy = -Math.abs(b.vy) * 0.2;
    }
  }

  // Sphere vs. cylinder (post / crossbar) collision.
  function collideSegment(m, b, ax, ay, az, bx, by, bz) {
    const rad = PHYS.ballRadius + m.field.postRadius;
    const vx = bx - ax, vy = by - ay, vz = bz - az;
    const len2 = vx * vx + vy * vy + vz * vz;
    const t = clamp(((b.x - ax) * vx + (b.y - ay) * vy + (b.z - az) * vz) / len2, 0, 1);
    const cx = ax + vx * t, cy = ay + vy * t, cz = az + vz * t;
    let nx = b.x - cx, ny = b.y - cy, nz = b.z - cz;
    const d = hyp(nx, ny, nz);
    if (d >= rad || d < 1e-6) return;
    nx /= d; ny /= d; nz /= d;
    b.x = cx + nx * rad; b.y = cy + ny * rad; b.z = cz + nz * rad;
    const vn = b.vx * nx + b.vy * ny + b.vz * nz;
    if (vn < 0) {
      const k = (1 + PHYS.postBounce) * vn;
      b.vx -= k * nx; b.vy -= k * ny; b.vz -= k * nz;
      if (-vn > 4) emit(m, { t: 'post', v: r2(-vn) });
    }
  }

  function collideBallPlayers(m) {
    const b = m.ball;
    const r = PHYS.ballRadius, pr = PHYS.playerRadius;
    for (const p of m.players) {
      if (p.sentOff > 0 || p.flags.ghostBall) continue;
      if (b.pickupBlock.id === p.id && m.clock < b.pickupBlock.until) continue;
      const dx = b.x - p.x, dz = b.z - p.z;
      const dh = hyp(dx, dz);
      if (dh > pr + r + 0.2) continue;
      if (b.y > p.y + PHYS.playerHeight + r || b.y < p.y - r) continue;

      // Jumping players head the ball.
      const headY = p.y + 1.66;
      if (!p.onGround && p.state === 'normal' && Math.abs(b.y - headY) < 0.42 && dh < PHYS.headReach) {
        header(m, p);
        continue;
      }
      if (dh >= pr + r) continue;
      // Otherwise it bounces off the body.
      const nx = dh > 1e-4 ? dx / dh : Math.sin(p.facing);
      const nz = dh > 1e-4 ? dz / dh : Math.cos(p.facing);
      b.x = p.x + nx * (pr + r);
      b.z = p.z + nz * (pr + r);
      const rvx = b.vx - p.vx, rvz = b.vz - p.vz;
      const vn = rvx * nx + rvz * nz;
      if (vn < 0) {
        b.vx -= 1.35 * vn * nx;
        b.vz -= 1.35 * vn * nz;
        b.sx *= 0.5; b.sy *= 0.5; b.sz *= 0.5;
        touch(m, p);
        if (-vn > 10) emit(m, { t: 'block', id: p.id });
      }
    }
  }

  function header(m, p) {
    const b = m.ball;
    const H = hooks();
    const incoming = hyp(b.vx, b.vy, b.vz);
    let power = clamp(7 + 0.35 * incoming, 8, 19) * Math.sqrt(statMult(p, 'kick'));
    let yaw, elev;
    if (p.human) {
      yaw = p.input.aimYaw;
      elev = clamp((p.input.aimElev || 0.1) - 0.05, -0.35, 0.55);
    } else {
      const gx = enemyGoalX(m, p.team);
      const canScore = !m.oneNet || p.team === 2 || (m.poss.team === p.team && m.poss.cleared);
      if (Math.abs(gx - p.x) < 22 && canScore) {
        yaw = yawOf(gx - p.x, (Math.random() - 0.5) * m.field.goalWidth * 0.8 - p.z);
        elev = -0.08;
        m.lastShot = { team: p.team, by: p.id, t: m.clock };
      } else {
        yaw = yawOf(m.oneNet && p.team !== 2 ? -1 : attackDir(m, p.team), -p.z * 0.03);
        elev = 0.35;
        if (m.oneNet) power = Math.min(power, 10);   // a soft knock-down, not over the halfway line
      }
    }
    launchBall(m, p, yaw, elev, power, null, false);
    p.anim = 'header';
    p.animT = 0;
    emit(m, { t: 'header', id: p.id });
    if (H.afterKick) H.afterKick(m, p, 'header', api);
  }

  // ============================================================
  // GOALS
  // ============================================================
  function checkGoal(m) {
    const b = m.ball, F = m.field;
    const r = PHYS.ballRadius;
    for (const s of [-1, 1]) {
      if (m.oneNet && s < 0) continue;           // one net: only the goal at +x is in play
      if (s * b.x > F.halfL + r && Math.abs(b.z) < F.goalWidth / 2 && b.y < F.goalHeight) {
        if (!m.oneNet) { scoreGoal(m, s === 1 ? 0 : 1); return; }
        // One net: it only counts for the team in possession, and only
        // after they took the ball back past the big area's line.
        const t = m.poss.team;
        if (t !== null && m.poss.cleared) scoreGoal(m, t, lastToucherOf(m, t));
        else {
          emit(m, { t: 'nogoal', team: t });
          outOfPlay(m, 'keeper', 2, s * (F.halfL - 2.5), 0);
        }
        return;
      }
    }
  }

  // The last player of `team` to touch the ball (for one-net scorers).
  function lastToucherOf(m, team) {
    for (let i = m.touches.length - 1; i >= 0; i--) if (m.touches[i].team === team) return m.touches[i].id;
    return null;
  }

  function scoreGoal(m, team, forcedScorer) {
    const H = hooks();
    m.score[team]++;
    let last = m.touches[m.touches.length - 1];
    if (forcedScorer !== undefined && forcedScorer !== null) last = { id: forcedScorer, team };
    let scorer = last ? last.id : null;
    const ownGoal = last ? last.team !== team : false;
    // Assist = the teammate who touched it just before the scorer.
    let assist = null;
    if (!ownGoal && last) {
      for (let i = m.touches.length - 2; i >= 0; i--) {
        const t = m.touches[i];
        if (t.id === last.id) continue;
        if (t.team === team && m.clock - t.t < 10) assist = t.id;
        break;
      }
    }
    if (m.ball.owner !== null) m.players[m.ball.owner].holding = false;
    m.ball.owner = null;
    m.phase = 'goal';
    m.phaseTimer = MATCH.goalPause;
    m.kickoffTeam = 1 - team;
    m.lastShot = null;
    for (const p of m.players) if (p.team === team && p.sentOff <= 0) { p.anim = p.captain ? 'sig' : 'celebrate'; p.animT = 0; }
    emit(m, { t: 'goal', team, scorer, assist, ownGoal, score: m.score.slice() });
    if (H.onGoal) H.onGoal(m, team, scorer, api);
  }

  // ============================================================
  // OUT OF PLAY & RESTARTS (kick-ins, corners, goal kicks)
  // ------------------------------------------------------------
  // The real pitch has lines, not walls. When the whole ball is over
  // a line, play stops for a moment (phase 'out'), then the right
  // team restarts from the right spot (phase 'freekick').
  // ============================================================
  function lastTouchTeam(m) {
    const t = m.touches[m.touches.length - 1];
    return t ? t.team : null;
  }
  // The team that gets the ball when `t` put it out.
  function otherTeam(m, t) {
    if (t === 0 || t === 1) return 1 - t;
    if (m.oneNet && m.poss.team !== null) return 1 - m.poss.team;
    return Math.random() < 0.5 ? 0 : 1;
  }

  function checkBounds(m) {
    if (m.phase !== 'play') return;
    const b = m.ball, F = m.field, A = m.area, r = PHYS.ballRadius;
    const lastTeam = lastTouchTeam(m);
    // Over a touchline → kick-in
    if (Math.abs(b.z) > F.halfW + r) {
      return outOfPlay(m, 'kickin', otherTeam(m, lastTeam), clamp(b.x, A.x0 + 1, A.x1 - 1), Math.sign(b.z) * F.halfW);
    }
    // One net: over the halfway line → kick-in from that line
    if (m.oneNet && b.x < A.x0 - r) {
      return outOfPlay(m, 'kickin', otherTeam(m, lastTeam), A.x0, clamp(b.z, -F.halfW + 1, F.halfW - 1));
    }
    // Over a goal line, but not in the goal
    for (const s of [-1, 1]) {
      if (s * b.x <= F.halfL + r || b.inNet === s) continue;
      if (m.oneNet) return outOfPlay(m, 'keeper', 2, s * (F.halfL - 2.5), 0);
      const defending = s === 1 ? 1 : 0;           // whose goal is at this end
      const side = b.z >= 0 ? 1 : -1;
      if (lastTeam === defending) return outOfPlay(m, 'corner', 1 - defending, s * F.halfL, side * F.halfW);
      return outOfPlay(m, 'goalkick', defending, s * (F.halfL - F.smallBoxDepth), side * F.smallBoxWidth * 0.25);
    }
  }

  function outOfPlay(m, kind, team, x, z) {
    const b = m.ball;
    if (b.owner !== null) { m.players[b.owner].holding = false; b.owner = null; }
    m.restart = { kind, team, x, z };
    m.phase = 'out';
    m.phaseTimer = MATCH.outPause;
    m.pendingPass = null;
    m.lastShot = null;
    emit(m, { t: 'out', kind, team });
  }

  // Put the ball and the taker on the spot, and push opponents back.
  function placeRestart(m) {
    const R = m.restart;
    m.restart = null;
    m.phase = 'freekick';
    m.phaseTimer = MATCH.restartPause;
    if (!R) return;
    const b = m.ball, F = m.field;
    const onPitch = p => p.sentOff <= 0;
    const team = m.players.filter(p => p.team === R.team && onPitch(p));
    // Who takes it? Keepers take goal kicks; otherwise the nearest outfield player.
    let taker = null;
    if (R.kind === 'goalkick' || R.kind === 'keeper') taker = team.find(p => p.role === 'GK') || null;
    if (!taker) {
      let bd = Infinity;
      for (const p of team) {
        if (p.role === 'GK' && team.length > 1) continue;
        const d = hyp(p.x - R.x, p.z - R.z);
        if (d < bd) { bd = d; taker = p; }
      }
    }
    if (!taker) {   // that team has nobody on the pitch: give it to the other side
      const o = m.players.find(p => onPitch(p) && p.team !== R.team && p.team !== 2);
      if (!o) { resetPositions(m, m.kickoffTeam); m.phase = 'kickoff'; m.phaseTimer = MATCH.kickoffPause; return; }
      taker = o;
    }
    // Direction into the pitch from the restart spot
    let ix, iz;
    if (R.kind === 'kickin') {
      if (m.oneNet && R.x <= m.area.x0 + 0.01 && Math.abs(R.z) < F.halfW - 0.01) { ix = 1; iz = 0; }
      else { ix = 0; iz = -Math.sign(R.z) || 1; }
    } else {
      const tx = Math.sign(R.x) * (F.halfL - F.penaltySpot);
      const d = hyp(tx - R.x, -R.z) || 1;
      ix = (tx - R.x) / d; iz = -R.z / d;
      if (R.kind !== 'corner') { ix = Math.sign(ix) || -1; iz = 0; }
    }
    Object.assign(b, makeBall());
    b.x = R.x; b.z = R.z;
    taker.x = R.x - ix * 0.7; taker.z = R.z - iz * 0.7;
    taker.vx = taker.vz = 0;
    taker.facing = yawOf(ix, iz);
    taker.state = 'normal'; taker.lock = 0;
    if (R.kind === 'goalkick' || R.kind === 'keeper') {
      if (taker.role === 'GK') {
        taker.x = R.x; taker.z = R.z;
        b.owner = taker.id; taker.holding = true; taker.holdT = 0;
        touch(m, taker); onControl(m, taker);
      } else giveBall(m, taker);
    } else giveBall(m, taker);
    taker.stealImmune = MATCH.restartPause + 1.2;
    // Everyone else: goal kicks clear the penalty area, other restarts keep 5 m away.
    const boxClear = R.kind === 'goalkick' || R.kind === 'keeper';
    const gx = Math.sign(R.x) * F.halfL;
    for (const p of m.players) {
      if (p === taker || !onPitch(p)) continue;
      p.vx = p.vz = 0;
      if (boxClear) {
        if (p.team === taker.team && !m.oneNet) continue;
        if (Math.abs(p.x - gx) < F.boxDepth + 0.5 && Math.abs(p.z) < F.boxWidth / 2 + 0.5) {
          p.x = gx - Math.sign(gx) * (F.boxDepth + 1 + Math.random() * 2);
        }
      } else if (p.team !== taker.team) {
        const dx = p.x - b.x, dz = p.z - b.z, d = hyp(dx, dz);
        if (d < MATCH.restartGap) {
          const nx = d > 0.01 ? dx / d : ix, nz = d > 0.01 ? dz / d : iz;
          p.x = b.x + nx * MATCH.restartGap; p.z = b.z + nz * MATCH.restartGap;
        }
      }
      clampPlayer(m, p);
    }
    emit(m, { t: 'restart', kind: R.kind, team: R.team, id: taker.id });
  }

  // ── ONE-NET RULES ──────────────────────────────────────────
  // Possession only changes when a player really takes CONTROL of the
  // ball (a steal, a trap, a catch) — a touch or a block doesn't count.
  // The team that wins it must take it back past the line before it can score.
  function onControl(m, p) {
    if (!m.oneNet) return;
    if (p.team === 2) { m.poss.team = null; m.poss.cleared = false; return; }
    if (m.poss.team !== p.team) {
      m.poss.team = p.team;
      m.poss.cleared = false;
      // Won in front of the line? Then the team really has to go back (worth telling them).
      m.poss.ahead = m.ball.x >= lineX(m) - 0.2;
      emit(m, { t: 'poss', team: p.team, id: p.id });
    }
  }
  // The "line" is the front of the big area (16.5 m from the goal line),
  // carried across the whole pitch.
  function lineX(m) { return m.field.halfL - m.field.boxDepth; }
  function updateOneNet(m) {
    if (!m.oneNet || m.phase !== 'play' || m.poss.team === null || m.poss.cleared) return;
    const b = m.ball;
    const o = b.owner !== null ? m.players[b.owner] : null;
    if (!o || o.team !== m.poss.team) return;
    if (b.x < lineX(m) - 0.2) {
      m.poss.cleared = true;
      emit(m, { t: 'cleared', team: o.team, id: o.id, ahead: !!m.poss.ahead });
    }
  }

  // ============================================================
  // AI (bots)
  // ============================================================
  function teamChaser(m, team) {
    if (m._chaseTick !== m.tick) {
      m._chaseTick = m.tick;
      const b = m.ball;
      const owner = b.owner !== null ? m.players[b.owner] : null;
      for (let t = 0; t < 2; t++) {
        let best = null, bt = Infinity, humanBest = Infinity;
        for (const p of m.players) {
          if (p.team !== t || p.sentOff > 0 || p.role === 'GK') continue;
          const tt = hyp(b.x - p.x, b.z - p.z) / Math.max(3, runSpeed(p));
          if (p.human) humanBest = Math.min(humanBest, tt);
          else if (tt < bt) { bt = tt; best = p; }
        }
        const pp = m.pendingPass;
        if (owner && owner.team === t) best = null;          // we have it: nobody chases
        else if (pp && pp.team === t && pp.to !== null && !m.players[pp.to].human &&
                 m.players[pp.to].role !== 'GK' && m.clock - pp.t < 3) best = m.players[pp.to]; // receiver meets the pass
        else if (pp && pp.team === t && pp.to !== null && m.players[pp.to].human) best = null; // a human is receiving
        else if (humanBest < bt - 0.35) best = null;          // a human is closer: let them
        m._chasers[t] = best;
      }
    }
    return m._chasers[team];
  }

  function moveToward(p, target, arrive) {
    const inp = p.input;
    const dx = target.x - p.x, dz = target.z - p.z, d = hyp(dx, dz);
    if (d < arrive) { inp.mx = inp.mz = 0; inp.sprint = false; return; }
    const k = d < 2 ? Math.max(0.35, d / 2) : 1;
    inp.mx = (dx / d) * k;
    inp.mz = (dz / d) * k;
    inp.sprint = p.ai.sprint && p.stamina > 30 && d > 3;
  }

  function supportSpot(m, p, owner) {
    if (m.oneNet) return supportSpotOneNet(m, p, owner);
    const F = m.field, k = m.scale;
    const d = attackDir(m, p.team);
    const base = formationPos(m, p.team, p.slot);
    const b = m.ball;
    const teamHasBall = owner && owner.team === p.team;
    let x = base.x + b.x * 0.55;
    let z = base.z * 0.85 + b.z * 0.3;
    if (teamHasBall) {
      x += d * ({ DEF: 3, MID: 6, ATK: 9 }[p.role] || 4) * k;
      if (p.role !== 'DEF') z += (b.z > 0 ? -1 : 1) * (p.role === 'ATK' ? 4 : 2.5) * k;
    } else {
      x -= d * 2.5 * k;
      if (p.role === 'DEF') {
        const goalSide = b.x - d * 3.5 * k;
        if (d * x > d * goalSide) x = goalSide;
        z = z * 0.6 + b.z * 0.25;
      }
    }
    if (p.role === 'DEF') x = d > 0 ? Math.min(x, F.halfL * 0.35) : Math.max(x, -F.halfL * 0.35);
    if (p.role === 'ATK') x = d > 0 ? Math.max(x, -F.halfL * 0.3) : Math.min(x, F.halfL * 0.3);
    z += Math.sin(m.clock * 0.5 + p.id * 1.7) * 0.8;
    return { x: clamp(x, -F.halfL + 2, F.halfL - 2), z: clamp(z, -F.halfW + 1.5, F.halfW - 1.5) };
  }

  // One net: the team with the ball spreads out (outside the line until it
  // has been cleared, then around the box); the other team marks goal-side.
  function supportSpotOneNet(m, p, owner) {
    const F = m.field, b = m.ball;
    const gx = F.halfL, line = lineX(m);
    const mine = m.poss.team === p.team;
    const mates = m.players.filter(t => t.team === p.team && t.sentOff <= 0 && t.role !== 'GK');
    const idx = Math.max(0, mates.indexOf(p)), n = Math.max(1, mates.length);
    const lane = n > 1 ? idx / (n - 1) - 0.5 : 0;                 // -0.5 .. 0.5 across the pitch
    const wob = Math.sin(m.clock * 0.6 + p.id * 1.9) * 1.2;
    if (mine && owner && owner.team === p.team) {
      if (!m.poss.cleared) {
        // Offer a pass just past the line
        return { x: clamp(line - 4 - (idx % 2) * 5 + wob, 3, line - 2), z: clamp(lane * F.width * 0.8 + wob, -F.halfW + 2, F.halfW - 2) };
      }
      // Cleared: attack the box
      const depth = { ATK: 9, MID: 14, DEF: 19 }[p.role] || 13;
      return { x: clamp(gx - depth + wob, line - 10, gx - 5), z: clamp(lane * F.boxWidth * 0.9 + wob, -F.halfW + 2, F.halfW - 2) };
    }
    // Defending (or loose ball): pick the opponent in my lane and stand between them and the goal.
    const foes = m.players.filter(t => t.team !== p.team && t.team !== 2 && t.sentOff <= 0);
    let mark = null, md = Infinity;
    for (const f of foes) {
      if (owner && f === owner) continue;
      const dd = hyp(f.x - p.x, f.z - p.z) + Math.abs(f.z - lane * F.width * 0.7) * 0.3;
      if (dd < md) { md = dd; mark = f; }
    }
    if (mark) {
      const dx = gx - mark.x, dz = -mark.z, dd = hyp(dx, dz) || 1;
      return { x: clamp(mark.x + (dx / dd) * 2.2, 3, gx - 3), z: clamp(mark.z + (dz / dd) * 2.2, -F.halfW + 1.5, F.halfW - 1.5) };
    }
    return { x: clamp((b.x + gx) / 2, 3, gx - 4), z: clamp(b.z * 0.5 + lane * 10, -F.halfW + 1.5, F.halfW - 1.5) };
  }

  function bestPassOption(m, p) {
    const d = attackDir(m, p.team);
    const maxD = 30 * Math.min(1.5, m.scale);
    // One net, not cleared yet: "progress" means getting AWAY from goal, past the line.
    const back = m.oneNet && !(m.poss.team === p.team && m.poss.cleared);
    let best = null, bestScore = -Infinity;
    for (const t of m.players) {
      if (t.team !== p.team || t === p || t.sentOff > 0 || t.role === 'GK') continue;
      const dist = hyp(t.x - p.x, t.z - p.z);
      if (dist < 4 || dist > maxD) continue;
      let open = Infinity;
      for (const e of m.players) if (e.team !== p.team && e.sentOff <= 0) open = Math.min(open, hyp(e.x - t.x, e.z - t.z));
      if (open < 1.8) continue;
      const progress = back ? (t.x < lineX(m) ? 6 : -4) + (p.x - t.x) * 0.2 : (t.x - p.x) * d;
      const score = progress * 0.6 + Math.min(open, 6) * 1.2 + (laneOpen(m, p, t) ? 4 : -3) - dist * 0.1 + (t.human ? 3 : 0);
      if (score > bestScore) { bestScore = score; best = t; }
    }
    return best;
  }

  function aiThink(m, p, dt) {
    if (p.sentOff > 0) return;
    const b = m.ball;
    const inp = p.input;
    inp.charging = false;
    p.ai.t -= dt;
    const owner = b.owner !== null ? m.players[b.owner] : null;

    if (owner === p) {
      p.ai.withBallT += dt;
      if (p.holding) return aiKeeperHolding(m, p);
      return aiWithBall(m, p);
    }
    p.ai.withBallT = 0;
    if (p.role === 'GK') return aiKeeper(m, p);

    if (p.ai.t <= 0) {
      p.ai.t = 0.1 + Math.random() * 0.08;
      const chaser = teamChaser(m, p.team);
      if (chaser === p) {
        const d = hyp(b.x - p.x, b.z - p.z);
        const t = Math.min(1.2, d / Math.max(4, runSpeed(p)));
        p.ai.target = { x: b.x + b.vx * t, z: b.z + b.vz * t };
        p.ai.sprint = !owner || d > 6;
        p.ai.mode = 'chase';
      } else {
        p.ai.target = supportSpot(m, p, owner);
        p.ai.sprint = hyp(p.ai.target.x - p.x, p.ai.target.z - p.z) > 9;
        p.ai.mode = 'support';
      }
    }
    if (p.ai.target) moveToward(p, p.ai.target, p.ai.mode === 'chase' ? 0.1 : 0.6);

    // Slide in when chasing an opponent who has the ball.
    if (p.ai.mode === 'chase' && owner && owner.team !== p.team && !owner.flags.ghost && p.tackleCd <= 0 && p.state === 'normal') {
      const d = hyp(b.x - p.x, b.z - p.z);
      const ang = Math.abs(wrapAngle(yawOf(b.x - p.x, b.z - p.z) - p.facing));
      if (d < 2.4 && d > 1.0 && ang < 0.6 && Math.random() < dt * 0.8 * m.botSkill) queueAction(m, p.id, { type: 'primary' });
    }
    // Jump for high balls dropping nearby (headers).
    if (!owner && b.y > 1.3 && b.y < 2.7 && b.vy < 1.5 && hyp(b.x - p.x, b.z - p.z) < 1.4 && p.onGround && Math.random() < 0.25) {
      queueAction(m, p.id, { type: 'jump' });
    }
    // Volley/clear a bouncing ball that's in reach.
    if (!owner && b.y > 0.55 && canKick(m, p) && Math.random() < 0.5) {
      const gx = enemyGoalX(m, p.team);
      const near = Math.abs(gx - p.x) < 16 && !(m.oneNet && !(m.poss.team === p.team && m.poss.cleared));
      if (m.oneNet && !near) {
        // One net: don't blast it over the halfway line — knock it to a mate, or a short lob back.
        const t = bestPassOption(m, p);
        queueAction(m, p.id, { type: 'secondary', targetId: t ? t.id : null, lob: true, aimYaw: yawOf(-1, -p.z * 0.02),
          dist: clamp(p.x - (lineX(m) - 6), 6, 20) });
        return;
      }
      queueAction(m, p.id, {
        type: 'primary', charge: near ? 0.8 : 0.6,
        aimYaw: near ? yawOf(gx - p.x, -p.z) : yawOf(m.oneNet ? -1 : attackDir(m, p.team), -p.z * 0.05),
        aimElev: near ? 0.05 : 0.35
      });
    }
  }

  function aiWithBall(m, p) {
    const inp = p.input;
    const F = m.field;
    const d = attackDir(m, p.team);
    const gx = enemyGoalX(m, p.team);
    const toGX = gx - p.x, toGZ = -p.z;
    const distGoal = hyp(toGX, toGZ);
    // One net: until we've been back past the line, we can't score.
    const mustClear = m.oneNet && !(m.poss.team === p.team && m.poss.cleared);

    if (p.ai.t <= 0 || !p.ai.dribble) {
      p.ai.t = 0.12 + Math.random() * 0.1;
      let press = Infinity;
      for (const e of m.players) if (e.team !== p.team && e.sentOff <= 0) press = Math.min(press, hyp(e.x - p.x, e.z - p.z));

      // A human teammate asked for the ball (right-click without the ball).
      const caller = m.players.find(t => t.team === p.team && t.human && t !== p && t.sentOff <= 0 && m.clock - t.callPassT < 1.5);
      if (caller && p.ai.withBallT > 0.2) {
        const far = hyp(caller.x - p.x, caller.z - p.z) > 14;
        queueAction(m, p.id, { type: 'secondary', targetId: caller.id, lob: far && !laneOpen(m, p, caller) });
        caller.callPassT = -10;
        return;
      }
      // Shoot when close enough with a decent angle.
      if (!mustClear && distGoal < 17 * (0.9 + p.stats.shooting / 500) && Math.abs(toGZ) < distGoal * 0.85 && p.ai.withBallT > 0.25 && !p.flags.noShoot) {
        const gk = m.players.find(e => e.team !== p.team && e.role === 'GK' && e.sentOff <= 0);
        const side = gk ? (gk.z > p.z * 0.3 ? -1 : 1) : Math.random() < 0.5 ? -1 : 1;
        const tz = side * (F.goalWidth / 2 - 0.55) + gauss() * 0.3;
        queueAction(m, p.id, {
          type: 'primary',
          charge: clamp(0.45 + distGoal / 28 + Math.random() * 0.1, 0.4, 1),
          aimYaw: yawOf(gx - p.x, tz - p.z),
          aimElev: clamp(0.03 + distGoal * 0.0065 + Math.random() * 0.04, 0.02, 0.2),
          curl: 0
        });
        return;
      }
      // Pass when pressed (or after holding it a while).
      if ((press < 2.4 && Math.random() < 0.55) || (p.ai.withBallT > 2.5 && Math.random() < 0.35)) {
        const t = bestPassOption(m, p);
        if (t) {
          const far = hyp(t.x - p.x, t.z - p.z);
          queueAction(m, p.id, { type: 'secondary', targetId: t.id, lob: far > 10 && !laneOpen(m, p, t) });
          return;
        }
      }
      // Otherwise dribble towards goal (or back past the line), steering around defenders.
      let dx, dz;
      if (mustClear) { dx = -1; dz = -p.z * 0.02; }
      else if (distGoal > 14) { dx = d; dz = -p.z * 0.04; }
      else { dx = toGX / distGoal; dz = toGZ / distGoal; }
      let n = hyp(dx, dz); dx /= n; dz /= n;
      for (const e of m.players) {
        if (e.team === p.team || e.sentOff > 0) continue;
        const ex = e.x - p.x, ez = e.z - p.z, ed = hyp(ex, ez);
        if (ed > 5 || ex * dx + ez * dz <= 0) continue;
        let px = dz, pz = -dx;                       // a perpendicular direction
        if (px * ex + pz * ez > 0) { px = -px; pz = -pz; } // ...pointing away from the defender
        const w = ((5 - ed) / 5) * 1.4;
        dx += px * w; dz += pz * w;
      }
      if (Math.abs(p.z) > F.halfW - 3) dz -= Math.sign(p.z) * 0.9;
      if (!m.oneNet && Math.abs(p.x) > F.halfL - 3 && Math.abs(p.z) > F.goalWidth) dx -= Math.sign(p.x) * 0.9;
      if (m.oneNet && p.x < m.area.x0 + 3) dx += 0.9;
      n = hyp(dx, dz) || 1;
      p.ai.dribble = { x: dx / n, z: dz / n };
      p.ai.sprint = press > 4 && p.stamina > 35;
    }
    inp.mx = p.ai.dribble.x;
    inp.mz = p.ai.dribble.z;
    inp.sprint = p.ai.sprint;
  }

  function aiKeeperHolding(m, p) {
    const inp = p.input;
    inp.mx = inp.mz = 0;
    p.facing = turnToward(p.facing, yawOf(attackDir(m, p.team), 0), 0.2);
    if (p.holdT > 1.0 + (p.id % 3) * 0.25) {
      if (p.team === 2) {
        // Neutral keeper: throw it out past the line for both teams to chase.
        const to = lineX(m) - 4 + gauss() * 2;          // land it a few metres past the line
        queueAction(m, p.id, { type: 'secondary', lob: true, aimYaw: yawOf(-1, gauss() * 0.3), dist: clamp(p.x - to, 8, 30) });
        return;
      }
      const t = bestPassOption(m, p);
      if (t && hyp(t.x - p.x, t.z - p.z) < 24) queueAction(m, p.id, { type: 'secondary', targetId: t.id, lob: hyp(t.x - p.x, t.z - p.z) > 12 });
      else queueAction(m, p.id, { type: 'primary', charge: 0.75, aimYaw: yawOf(attackDir(m, p.team), gauss() * 0.3), aimElev: 0.55 });
    }
  }

  function aiKeeper(m, p) {
    const b = m.ball;
    const d = attackDir(m, p.team);
    const gx = ownGoalX(m, p.team);
    const gw2 = m.field.goalWidth / 2;
    const bx = b.x - gx, bz = b.z;
    const dist = hyp(bx, bz) || 1;
    const off = clamp(1.0 + (dist - 5) * 0.08, 0.8, 3.0);
    let tx = gx + (bx / dist) * off;
    let tz = clamp((bz / dist) * off * 1.6, -gw2 + 0.3, gw2 - 0.3);
    if (d * (tx - gx) < 0.5) tx = gx + d * 0.5;
    p.ai.sprint = false;

    // Shot coming? Get in line, dive if it's out of reach.
    const toward = -d * b.vx;
    if (b.owner === null && toward > 5) {
      const tLine = (Math.abs(b.x - gx) - 0.4) / toward;
      if (tLine > 0 && tLine < 1.4) {
        const zc = b.z + b.vz * tLine;
        const yc = b.y + b.vy * tLine - 0.5 * PHYS.gravity * tLine * tLine;
        if (Math.abs(zc) < gw2 + 0.6 && yc < m.field.goalHeight + 0.5) {
          tx = gx + d * 0.6;
          tz = clamp(zc, -gw2, gw2);
          p.ai.sprint = true;
          const lateral = tz - p.z;
          const canRun = runSpeed(p) * PHYS.sprintMult * tLine + PHYS.gkReach;
          if (Math.abs(lateral) > canRun * 0.75 && tLine < 0.65 && p.onGround && p.state === 'normal' && !p.ai.dived) {
            p.ai.dived = true;
            if (Math.random() < 0.55 + 0.35 * m.botSkill) {
              queueAction(m, p.id, { type: 'jump', dive: true, diveYaw: lateral > 0 ? 0 : Math.PI });
            }
          } else if (yc > 2.0 && Math.abs(lateral) < 1.0 && tLine < 0.35 && p.onGround) {
            queueAction(m, p.id, { type: 'jump' });
          }
        }
      }
    } else {
      p.ai.dived = false;
    }

    // Rush out for a loose ball in the box if nobody is closer.
    const owner = b.owner !== null ? m.players[b.owner] : null;
    if ((!owner || owner.team !== p.team) && inOwnBox(m, p.team, b.x, b.z) && hyp(b.vx, b.vz) < 10) {
      const myD = hyp(b.x - p.x, b.z - p.z);
      let closest = true;
      for (const o of m.players) if (o !== p && o.sentOff <= 0 && hyp(b.x - o.x, b.z - o.z) < myD - 0.5) { closest = false; break; }
      if (closest && myD < 7) { tx = b.x; tz = b.z; p.ai.sprint = true; }
    }
    moveToward(p, { x: tx, z: tz }, 0.15);
  }

  // ============================================================
  // ANIMATION STATE (what the renderer should show)
  // ============================================================
  function updateAnims(m) {
    if (m.phase === 'ritual' || m.phase === 'fulltime') return;   // set by ritualStep / ceremony
    for (const p of m.players) {
      if (p.sentOff > 0) { p.anim = 'bench'; continue; }
      if (p.state === 'slide') { p.anim = 'slide'; continue; }
      if (p.state === 'dive') { p.anim = 'dive'; continue; }
      const busy = { kick: 0.4, volley: 0.45, pass: 0.35, header: 0.45, jump: 9, celebrate: 9, sig: 9, fall: 0.8 }[p.anim];
      if (busy !== undefined && p.animT < busy) {
        if (p.anim === 'jump' && p.onGround && p.animT > 0.15) { /* landed */ }
        else continue;
      }
      if ((p.anim === 'celebrate' || p.anim === 'sig') && m.phase === 'goal') continue;
      if (p.holding) { p.anim = 'hold'; continue; }
      const sp = hyp(p.vx, p.vz);
      const next = !p.onGround ? 'jump' : sp > 0.4 ? (p.sprinting ? 'sprint' : 'run') : 'idle';
      if (next !== p.anim) { p.anim = next; p.animT = 0; }
    }
  }

  // ============================================================
  // SNAPSHOTS & EVENTS (what we send to the screen / network)
  // ============================================================
  // Static info: changes rarely (who is who).
  function roster(m) {
    return m.players.map(p => ({
      id: p.id, team: p.team, slot: p.slot, role: p.role, charId: p.charId,
      name: p.name, nick: p.nick, human: p.human, key: p.key, captain: !!p.captain
    }));
  }

  // Dynamic info: changes every frame.
  function snapshot(m) {
    const b = m.ball;
    const H = hooks();
    return {
      clock: r3(m.clock),
      phase: m.phase,
      phaseTimer: r2(m.phaseTimer),
      time: r2(Math.max(0, m.time)),
      half: m.half,
      halfDuration: m.halfDuration,
      score: m.score.slice(),
      poss: m.oneNet ? [m.poss.team, m.poss.cleared ? 1 : 0] : null,
      ball: {
        x: r3(b.x), y: r3(b.y), z: r3(b.z),
        vx: r2(b.vx), vy: r2(b.vy), vz: r2(b.vz),
        sy: r2(b.sy), owner: b.owner,
        held: b.owner !== null && m.players[b.owner].holding,
        mag: m._magnet ? m._magnet.team : null
      },
      players: m.players.map(p => {
        const ab = p.abilities;
        return {
          id: p.id,
          x: r3(p.x), y: r3(p.y), z: r3(p.z),
          vx: r2(p.vx), vy: r2(p.vy), vz: r2(p.vz),
          facing: r3(p.facing),
          anim: p.anim, animT: r2(p.animT),
          stamina: Math.round(p.stamina),
          sprinting: p.sprinting,
          og: p.onGround,
          lock: r2(p.lock),
          // Final speed multiplier (buffs + abilities): lets an online client predict its own movement
          spd: r2(p.speedMult * statMult(p, 'speed') * (H.speedFactor ? H.speedFactor(m, p, api) : 1)),
          sentOff: Math.ceil(p.sentOff),
          state: p.state,
          diveSide: p.diveSide,
          fx: Object.keys(p.flags).filter(k => p.flags[k] && k[0] !== '_'),
          buffs: [...new Set(p.buffs.map(x => x.id))],
          ab: ab ? {
            sp: Math.round(ab.special.charge), spOn: ab.special.active, spCd: r2(ab.special.cooldown || 0),
            ul: Math.round(ab.ultimate.charge), ulOn: ab.ultimate.active, ulT: r2(ab.ultimate.activeTimer || 0),
            locked: r2(p.flags.abilityLock || 0)
          } : null
        };
      })
    };
  }

  // What a client needs to know once per match: the venue, the mode and the pitch.
  function matchInfo(m) {
    return {
      venue: Object.assign({}, m.venue), mode: m.mode, size: m.size, oneNet: m.oneNet,
      fillBots: m.fillBots, field: Object.assign({}, m.field),
      area: Object.assign({}, m.area), bounds: Object.assign({}, m.bounds)
    };
  }

  function drainEvents(m) {
    const ev = m.events;
    m.events = [];
    return ev;
  }

  const api = {
    createMatch, step, setInput, queueAction, snapshot, roster, drainEvents, matchInfo,
    playerByKey, movePlayer, runSpeed, statMult, addBuff, emit, foul, giveBall,
    poke, launchBall, resetPositions, formationPos, benchPos, canKick, tackle, pass,
    attackDir, ownGoalX, enemyGoalX, inOwnBox, yawOf, wrapAngle, clamp, gauss, charById,
    laneOpen, findPassTarget, onControl, skipRitual, kickoffSpot, winner
  };

  if (isNode) module.exports = api;
  else root.Shared = Object.assign(root.Shared || {}, { Engine: api });
})(typeof globalThis !== 'undefined' ? globalThis : this);
