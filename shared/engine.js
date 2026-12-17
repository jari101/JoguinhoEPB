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
    ? Object.assign({}, require('./constants.js'), require('./characters.js'))
    : root.Shared;
  const { FIELD, PHYS, MATCH, FORMATION, CHARACTERS } = S;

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

  // Team 0 (home) attacks +x, team 1 attacks -x.
  const attackDir = team => (team === 0 ? 1 : -1);
  const ownGoalX = team => -attackDir(team) * FIELD.halfL;
  const enemyGoalX = team => attackDir(team) * FIELD.halfL;

  function inOwnBox(team, x, z, margin = 0) {
    const gx = ownGoalX(team);
    return Math.abs(x - gx) < FIELD.boxDepth + margin && Math.abs(z) < FIELD.boxWidth / 2 + margin;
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

  function makePlayer(id, team, slot, charId, human, botSpeed) {
    const ch = charById(charId);
    const facing = team === 0 ? Math.PI / 2 : -Math.PI / 2;
    return {
      id, team, slot,
      role: FORMATION[slot].role,           // the position on the pitch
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
   * opts.humans: [{ key, name, charId, team }]
   * opts.halfDuration: seconds per half
   * opts.botSkill: 0.85 (easy) .. 1.05 (hard)
   */
  function createMatch(opts = {}) {
    const m = {
      halfDuration: opts.halfDuration || MATCH.defaultHalf,
      half: 1,
      time: 0,
      score: [0, 0],
      phase: 'kickoff',
      phaseTimer: MATCH.kickoffPause,
      kickoffTeam: 0,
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

    // 1) Put humans into the slot that matches their character's role.
    const slots = [[null, null, null, null, null], [null, null, null, null, null]];
    (opts.humans || []).forEach(h => {
      const team = h.team === 1 ? 1 : 0;
      const ch = charById(h.charId);
      const want = ch ? ch.role : 'ATK';
      let slot = FORMATION.findIndex((f, i) => f.role === want && !slots[team][i]);
      if (slot < 0) slot = [4, 3, 1, 2, 0].find(i => !slots[team][i]);
      if (slot === undefined || slot < 0) return; // team is full
      slots[team][slot] = h;
    });

    // 2) Everyone else is a bot, using a real character from the roster.
    const used = new Set((opts.humans || []).map(h => h.charId));
    for (let team = 0; team < 2; team++) {
      for (let slot = 0; slot < 5; slot++) {
        const h = slots[team][slot];
        const id = team * 5 + slot;
        const charId = h ? h.charId : pickBotChar(FORMATION[slot].role, used);
        used.add(charId);
        m.players.push(makePlayer(id, team, slot, charId, h, m.botSkill));
      }
    }

    resetPositions(m, 0);
    return m;
  }

  function formationPos(team, slot) {
    const f = FORMATION[slot];
    const d = attackDir(team);
    return { x: f.x * FIELD.halfL * d, z: f.z * FIELD.halfW * d };
  }

  function benchPos(p) {
    return { x: (p.team === 0 ? -9 : 5) + p.slot * 0.9, z: -(FIELD.halfW + 1.8) };
  }

  function resetPositions(m, kickoffTeam) {
    m.kickoffTeam = kickoffTeam;
    const b = m.ball;
    Object.assign(b, makeBall());
    m.lastShot = null;
    m.pendingPass = null;
    m.players.forEach(p => {
      const pos = formationPos(p.team, p.slot);
      const d = attackDir(p.team);
      if (p.role === 'ATK') {
        pos.x = p.team === kickoffTeam ? -d * 0.6 : -d * (FIELD.centerRadius + 0.6);
        pos.z = 0;
      }
      if (p.sentOff > 0) Object.assign(pos, benchPos(p));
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
    if (live) {
      for (const p of m.players) if (!p.human) aiThink(m, p, dt);
      for (const p of m.players) processActions(m, p);
      for (const p of m.players) movePlayer(m, p, dt);
      separatePlayers(m);
      updatePossession(m, dt);
      updateBall(m, dt);
      if (m.phase === 'play') {
        checkGoal(m);
        m.time -= dt;
        if (m.time <= 0 && m.phase === 'play') endHalf(m);
      }
    } else {
      for (const p of m.players) {
        p.actions.length = 0;
        p.vx = p.vz = 0;
        if (m.phase === 'fulltime') p.anim = p.team === winner(m) ? 'celebrate' : 'idle';
        else if (p.anim !== 'celebrate') p.anim = 'idle';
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
          const pos = formationPos(p.team, p.slot);
          p.x = pos.x; p.z = clamp(pos.z, -FIELD.halfW + 1, FIELD.halfW - 1);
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
      case 'kickoff':
      case 'freekick':
        m.phase = 'play';
        emit(m, { t: 'whistle' });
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
        resetPositions(m, 1);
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
      const tx = clamp(target.x + target.vx * lead, -FIELD.halfL + 0.5, FIELD.halfL - 0.5);
      const tz = clamp(target.z + target.vz * lead, -FIELD.halfW + 0.5, FIELD.halfW - 0.5);
      const d = hyp(tx - b.x, tz - b.z);
      yaw = yawOf(tx - b.x, tz - b.z);
      if (lob || p.holding) {
        elev = p.holding && !lob ? 0.3 : 0.66;
        speed = solveLob(d * (lob ? 0.92 : 0.8), elev);
      } else {
        elev = 0;
        speed = Math.sqrt(4.5 * 4.5 + 2 * (PHYS.rollDecel + PHYS.rollDamping * 7) * d);
      }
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
    if (p.role === 'GK' && inOwnBox(p.team, p.x, p.z) && (a.dive || mv > 0.4)) {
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
      const bp = benchPos(p);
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
    clampPlayer(p);
  }

  function clampPlayer(p) {
    const r = PHYS.playerRadius;
    p.x = clamp(p.x, -FIELD.halfL + r, FIELD.halfL - r);
    p.z = clamp(p.z, -FIELD.halfW + r, FIELD.halfW - r);
    if (p.holding) {
      // A keeper holding the ball must stay in the box.
      const gx = ownGoalX(p.team), d = attackDir(p.team);
      p.x = d > 0 ? clamp(p.x, gx, gx + FIELD.boxDepth) : clamp(p.x, gx - FIELD.boxDepth, gx);
      p.z = clamp(p.z, -FIELD.boxWidth / 2, FIELD.boxWidth / 2);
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
    for (const p of ps) if (p.sentOff <= 0) clampPlayer(p);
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
    // Opponents must stand 4 m away.
    for (const p of m.players) {
      p.vx = p.vz = 0;
      if (p.team === victim.team || p.sentOff > 0) continue;
      const dx = p.x - victim.x, dz = p.z - victim.z, d = hyp(dx, dz);
      if (d < 4) {
        const nx = d > 0.01 ? dx / d : -attackDir(victim.team), nz = d > 0.01 ? dz / d : 0;
        p.x = victim.x + nx * 4; p.z = victim.z + nz * 4;
        clampPlayer(p);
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
      constrainOwnedBall(b);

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

  // A dribbled ball can't go through walls (but can be walked into the goal).
  function constrainOwnedBall(b) {
    const r = PHYS.ballRadius;
    b.z = clamp(b.z, -FIELD.halfW + r, FIELD.halfW - r);
    if (Math.abs(b.z) > FIELD.goalWidth / 2 - r) b.x = clamp(b.x, -FIELD.halfL + r, FIELD.halfL - r);
  }

  function tryCatch(m, gk) {
    const b = m.ball;
    const H = hooks();
    if (gk.state === 'slide') return;
    if (b.pickupBlock.id === gk.id && m.clock < b.pickupBlock.until) return;
    if (!inOwnBox(gk.team, b.x, b.z, 0.5)) return;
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
      if (wasShot) { emit(m, { t: 'save', id: gk.id, caught: true }); if (H.onSave) H.onSave(m, gk, api); }
      m.lastShot = null;
    } else {
      // Too hot to hold: parry it away from goal.
      const away = attackDir(gk.team);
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
  function updateBall(m, dt) {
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
      collideBallPlayers(m);
      if (b.owner !== null) return; // a header/keeper took it
    }
  }

  function collideWorld(m, b, prevX) {
    const r = PHYS.ballRadius;
    const hl = FIELD.halfL, hw = FIELD.halfW;
    const gw2 = FIELD.goalWidth / 2, gh = FIELD.goalHeight;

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

    // Side walls
    if (b.z > hw - r) { b.z = hw - r; b.vz = -Math.abs(b.vz) * PHYS.wallBounce; wallHit(m, b); }
    else if (b.z < -hw + r) { b.z = -hw + r; b.vz = Math.abs(b.vz) * PHYS.wallBounce; wallHit(m, b); }

    // End walls, goal mouths and nets
    for (const s of [-1, 1]) {
      if (s * b.x <= hl - r) continue;
      const inMouth = Math.abs(b.z) < gw2 - r * 0.2 && b.y < gh - r * 0.2;
      if (s * prevX > hl || inMouth) {
        if (s * b.x > hl) netConstraints(b, s);
      } else {
        b.x = s * (hl - r);
        b.vx = -s * Math.abs(b.vx) * PHYS.wallBounce;
        wallHit(m, b);
      }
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
  function netConstraints(b, s) {
    const r = PHYS.ballRadius;
    const hl = FIELD.halfL, gw2 = FIELD.goalWidth / 2, gh = FIELD.goalHeight;
    if (s * b.x > hl + FIELD.goalDepth - r) {
      b.x = s * (hl + FIELD.goalDepth - r);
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
    const rad = PHYS.ballRadius + FIELD.postRadius;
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
      const gx = enemyGoalX(p.team);
      if (Math.abs(gx - p.x) < 22) {
        yaw = yawOf(gx - p.x, (Math.random() - 0.5) * FIELD.goalWidth * 0.8 - p.z);
        elev = -0.08;
        m.lastShot = { team: p.team, by: p.id, t: m.clock };
      } else {
        yaw = yawOf(attackDir(p.team), -p.z * 0.03);
        elev = 0.35;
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
    const b = m.ball;
    const r = PHYS.ballRadius;
    for (const s of [-1, 1]) {
      if (s * b.x > FIELD.halfL + r && Math.abs(b.z) < FIELD.goalWidth / 2 && b.y < FIELD.goalHeight) {
        const team = s === 1 ? 0 : 1;
        scoreGoal(m, team);
        return;
      }
    }
  }

  function scoreGoal(m, team) {
    const H = hooks();
    m.score[team]++;
    const last = m.touches[m.touches.length - 1];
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
    for (const p of m.players) if (p.team === team && p.sentOff <= 0) { p.anim = 'celebrate'; p.animT = 0; }
    emit(m, { t: 'goal', team, scorer, assist, ownGoal, score: m.score.slice() });
    if (H.onGoal) H.onGoal(m, team, scorer, api);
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
    const d = attackDir(p.team);
    const base = formationPos(p.team, p.slot);
    const b = m.ball;
    const teamHasBall = owner && owner.team === p.team;
    let x = base.x + b.x * 0.55;
    let z = base.z * 0.85 + b.z * 0.3;
    if (teamHasBall) {
      x += d * ({ DEF: 3, MID: 6, ATK: 9 }[p.role] || 4);
      if (p.role !== 'DEF') z += (b.z > 0 ? -1 : 1) * (p.role === 'ATK' ? 4 : 2.5);
    } else {
      x -= d * 2.5;
      if (p.role === 'DEF') {
        const goalSide = b.x - d * 3.5;
        if (d * x > d * goalSide) x = goalSide;
        z = z * 0.6 + b.z * 0.25;
      }
    }
    if (p.role === 'DEF') x = d > 0 ? Math.min(x, FIELD.halfL * 0.35) : Math.max(x, -FIELD.halfL * 0.35);
    if (p.role === 'ATK') x = d > 0 ? Math.max(x, -FIELD.halfL * 0.3) : Math.min(x, FIELD.halfL * 0.3);
    z += Math.sin(m.clock * 0.5 + p.id * 1.7) * 0.8;
    return { x: clamp(x, -FIELD.halfL + 2, FIELD.halfL - 2), z: clamp(z, -FIELD.halfW + 1.5, FIELD.halfW - 1.5) };
  }

  function bestPassOption(m, p) {
    const d = attackDir(p.team);
    let best = null, bestScore = -Infinity;
    for (const t of m.players) {
      if (t.team !== p.team || t === p || t.sentOff > 0 || t.role === 'GK') continue;
      const dist = hyp(t.x - p.x, t.z - p.z);
      if (dist < 4 || dist > 30) continue;
      let open = Infinity;
      for (const e of m.players) if (e.team !== p.team && e.sentOff <= 0) open = Math.min(open, hyp(e.x - t.x, e.z - t.z));
      if (open < 1.8) continue;
      const progress = (t.x - p.x) * d;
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
      const gx = enemyGoalX(p.team);
      const near = Math.abs(gx - p.x) < 16;
      queueAction(m, p.id, {
        type: 'primary', charge: near ? 0.8 : 0.6,
        aimYaw: near ? yawOf(gx - p.x, -p.z) : yawOf(attackDir(p.team), -p.z * 0.05),
        aimElev: near ? 0.05 : 0.35
      });
    }
  }

  function aiWithBall(m, p) {
    const inp = p.input;
    const d = attackDir(p.team);
    const gx = enemyGoalX(p.team);
    const toGX = gx - p.x, toGZ = -p.z;
    const distGoal = hyp(toGX, toGZ);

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
      if (distGoal < 17 * (0.9 + p.stats.shooting / 500) && Math.abs(toGZ) < distGoal * 0.85 && p.ai.withBallT > 0.25 && !p.flags.noShoot) {
        const gk = m.players.find(e => e.team !== p.team && e.role === 'GK' && e.sentOff <= 0);
        const side = gk ? (gk.z > p.z * 0.3 ? -1 : 1) : Math.random() < 0.5 ? -1 : 1;
        const tz = side * (FIELD.goalWidth / 2 - 0.55) + gauss() * 0.3;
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
      // Otherwise dribble towards goal, steering around defenders.
      let dx, dz;
      if (distGoal > 14) { dx = d; dz = -p.z * 0.04; }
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
      if (Math.abs(p.z) > FIELD.halfW - 3) dz -= Math.sign(p.z) * 0.6;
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
    p.facing = turnToward(p.facing, yawOf(attackDir(p.team), 0), 0.2);
    if (p.holdT > 1.0 + (p.id % 3) * 0.25) {
      const t = bestPassOption(m, p);
      if (t && hyp(t.x - p.x, t.z - p.z) < 24) queueAction(m, p.id, { type: 'secondary', targetId: t.id, lob: hyp(t.x - p.x, t.z - p.z) > 12 });
      else queueAction(m, p.id, { type: 'primary', charge: 0.75, aimYaw: yawOf(attackDir(p.team), gauss() * 0.3), aimElev: 0.55 });
    }
  }

  function aiKeeper(m, p) {
    const b = m.ball;
    const d = attackDir(p.team);
    const gx = ownGoalX(p.team);
    const gw2 = FIELD.goalWidth / 2;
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
        if (Math.abs(zc) < gw2 + 0.6 && yc < FIELD.goalHeight + 0.5) {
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
    if ((!owner || owner.team !== p.team) && inOwnBox(p.team, b.x, b.z) && hyp(b.vx, b.vz) < 10) {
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
    for (const p of m.players) {
      if (p.sentOff > 0) { p.anim = 'bench'; continue; }
      if (p.state === 'slide') { p.anim = 'slide'; continue; }
      if (p.state === 'dive') { p.anim = 'dive'; continue; }
      const busy = { kick: 0.4, volley: 0.45, pass: 0.35, header: 0.45, jump: 9, celebrate: 9, fall: 0.8 }[p.anim];
      if (busy !== undefined && p.animT < busy) {
        if (p.anim === 'jump' && p.onGround && p.animT > 0.15) { /* landed */ }
        else continue;
      }
      if (p.anim === 'celebrate' && m.phase === 'goal') continue;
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
      name: p.name, nick: p.nick, human: p.human, key: p.key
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

  function drainEvents(m) {
    const ev = m.events;
    m.events = [];
    return ev;
  }

  const api = {
    createMatch, step, setInput, queueAction, snapshot, roster, drainEvents,
    playerByKey, movePlayer, runSpeed, statMult, addBuff, emit, foul, giveBall,
    poke, launchBall, resetPositions, formationPos, benchPos, canKick, tackle, pass,
    attackDir, ownGoalX, enemyGoalX, inOwnBox, yawOf, wrapAngle, clamp, gauss, charById,
    laneOpen, findPassTarget
  };

  if (isNode) module.exports = api;
  else root.Shared = Object.assign(root.Shared || {}, { Engine: api });
})(typeof globalThis !== 'undefined' ? globalThis : this);
