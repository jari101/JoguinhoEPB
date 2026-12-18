// ============================================================
// CAMELIAS FC — Abilities (specials Q and ultimates E)
// ------------------------------------------------------------
// The engine (shared/engine.js) calls these "hooks" at key moments:
// a save, a tackle, a pass arriving, a body contact, every tick...
// Each ability is one entry in EFFECTS with up to five parts:
//
//   can(m, p, A, api)        → a reason string if it can't be used now
//   start(m, p, A, api)      → switch the effect on (string = failed)
//   tick(m, p, A, dt, api)   → runs every step while active
//   end(m, p, A, api)        → clean up when the time runs out
//   bot(m, p, A, api)        → true when a bot should use it now
//
// A = the ability's data from shared/characters.js (name, duration,
// params...). Buffs are multipliers: addBuff(p, id, 'speed', 1.3, 8)
// means +30% speed for 8 seconds.
// Same code runs in the browser and on the Node server.
// ============================================================
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;
  const S = isNode ? require('./constants.js') : root.Shared;
  const { PHYS } = S;

  const ALL = ['speed', 'kick', 'accuracy', 'pass', 'tackle', 'tackleResist', 'reach', 'catch', 'control'];
  const PASSIVE_ULT = 0.6;   // ultimate % per second, just for being on the pitch
  const hyp = Math.hypot;

  // ── HELPERS ──────────────────────────────────────────────
  const prm = A => A.params || {};
  const buffAll = (api, p, id, mult, time, keys = ALL) => keys.forEach(k => api.addBuff(p, id, k, mult, time));
  const removeBuff = (p, id) => { p.buffs = p.buffs.filter(b => b.id !== id); };
  const note = (m, api, text, team, id) => api.emit(m, { t: 'note', text, team, id });
  const onPitch = p => p.sentOff <= 0;
  const enemiesOf = (m, p) => m.players.filter(o => o.team !== p.team && onPitch(o));
  const matesOf = (m, p, withSelf = true) => m.players.filter(o => o.team === p.team && onPitch(o) && (withSelf || o !== p));
  const owner = m => (m.ball.owner !== null ? m.players[m.ball.owner] : null);
  const hasBall = (m, p) => m.ball.owner === p.id;
  const dist = (a, b) => hyp(a.x - b.x, a.z - b.z);
  const active = (p, effect) => {
    const ab = p.abilities;
    if (!ab) return null;
    if (ab.ultimate.active && ab.ultimate.effect === effect) return ab.ultimate;
    if (ab.special.active && ab.special.effect === effect) return ab.special;
    return null;
  };
  // Find whoever on the pitch currently has `effect` running
  const anyActive = (m, effect, filter) => m.players.filter(p => onPitch(p) && active(p, effect) && (!filter || filter(p)));

  function nearestEnemy(m, p, range, skipGK) {
    let best = null, bd = range;
    for (const o of enemiesOf(m, p)) {
      if (skipGK && o.role === 'GK') continue;
      const d = dist(o, p);
      if (d < bd) { bd = d; best = o; }
    }
    return best;
  }

  function chargeUlt(p, amount) {
    const ab = p.abilities;
    if (!ab || ab.ultimate.active) return;
    ab.ultimate.charge = Math.min(100, ab.ultimate.charge + amount);
  }
  const trigger = p => (p.abilities ? p.abilities.ultimate.chargePerTrigger || 20 : 0);

  function distToGoal(m, p, api, own) {
    const gx = own ? api.ownGoalX(m, p.team) : api.enemyGoalX(m, p.team);
    return hyp(gx - p.x, p.z);
  }

  function sendToBench(m, api, p, seconds) {
    if (m.ball.owner === p.id) { m.ball.owner = null; p.holding = false; }
    p.sentOff = Math.max(p.sentOff, seconds);
    p.state = 'normal';
    p.flags.forcedMove = null;
  }

  // ============================================================
  // EFFECTS
  // ============================================================
  const EFFECTS = {
    // ── SPECIALS (Q) ────────────────────────────────────────
    gk_save_radius: {   // Iron Grip
      start(m, p, A, api) { api.addBuff(p, 'ironGrip', 'reach', 1.6, A.duration); api.addBuff(p, 'ironGrip', 'catch', 1.5, A.duration); },
      bot(m, p, A, api) {
        const o = owner(m);
        return (o && o.team !== p.team && distToGoal(m, o, api, false) < 15) ||
          (m.lastShot && m.lastShot.team !== p.team && m.clock - m.lastShot.t < 0.6);
      }
    },
    def_slide: {        // Slide Tackle (power slide)
      can(m, p) { return p.state !== 'normal' || !p.onGround || p.holding ? "Can't slide right now" : null; },
      start(m, p, A, api) {
        p.tackleCd = 0; p.lock = 0;
        api.tackle(m, p);
        if (p.state !== 'slide') return "Can't slide right now";
        p.stateT = PHYS.tackleTime * 1.6;
        p.lock = p.stateT + 0.3;
        api.addBuff(p, 'powerSlide', 'speed', 1.5, p.stateT);
        api.addBuff(p, 'powerSlide', 'tackle', 4, p.stateT + 0.1);
        p.flags._cleanSlide = p.stateT + 0.3;
      },
      bot(m, p) {
        const o = owner(m);
        if (!o || o.team === p.team || o.holding) return false;
        const d = dist(o, p);
        const ang = Math.abs(Math.atan2(Math.sin(Math.atan2(o.x - p.x, o.z - p.z) - p.facing), Math.cos(Math.atan2(o.x - p.x, o.z - p.z) - p.facing)));
        return d < 3.2 && d > 0.9 && ang < 0.5;
      }
    },
    mid_vision_pass: {  // Vision Pass
      start(m, p) { p.flags._vision = true; },
      end(m, p) { delete p.flags._vision; },
      bot(m, p) { return hasBall(m, p); }
    },
    atk_sprint: {       // Speed Burst
      start(m, p, A, api) { api.addBuff(p, 'burst', 'speed', 1.45, A.duration); api.addBuff(p, 'burst', 'staminaUse', 0, A.duration); },
      bot(m, p, A, api) {
        const b = m.ball;
        return (hasBall(m, p) && distToGoal(m, p, api) < 30) || (b.owner === null && hyp(b.x - p.x, b.z - p.z) > 7 && hyp(b.x - p.x, b.z - p.z) < 16);
      }
    },

    // ── ROLE ULTIMATES (fallbacks) ──────────────────────────
    gk_auto_save: {
      start(m, p) { p.flags._autoSaves = 2; },
      end(m, p) { delete p.flags._autoSaves; },
      bot(m, p, A, api) { const o = owner(m); return o && o.team !== p.team && distToGoal(m, o, api, false) < 18; }
    },
    def_iron_wall: {
      start(m, p, A, api) { api.addBuff(p, 'ironWall', 'speed', 1.3, A.duration); api.addBuff(p, 'ironWall', 'tackle', 2, A.duration); },
      bot(m, p) { const o = owner(m); return o && o.team !== p.team && dist(o, p) < 9; }
    },
    mid_playmaker: {
      start(m, p, A, api) { matesOf(m, p).forEach(t => api.addBuff(t, 'playmaker', 'speed', 1.25, A.duration)); },
      bot(m, p) { const o = owner(m); return o && o.team === p.team; }
    },
    atk_power_shot: {
      start(m, p) { p.flags._powerShot = true; },
      end(m, p) { delete p.flags._powerShot; },
      bot(m, p, A, api) { return hasBall(m, p) && distToGoal(m, p, api) < 20; }
    },

    // ── CHARACTER ULTIMATES ─────────────────────────────────
    // Duarte — two-touch duel
    gk_campo_dois_toques: {
      start(m, p, A) { A._holdId = null; A._holdT = 0; },
      tick(m, p, A, dt, api) {
        const P = prm(A), o = owner(m);
        if (!o || o.team === p.team || o.holding) { A._holdId = null; A._holdT = 0; return; }
        if (A._holdId !== o.id) { A._holdId = o.id; A._holdT = 0; }
        A._holdT += dt;
        if (A._holdT > P.holdLimit) {
          // Too slow! The ball pops loose towards Duarte's nearest teammate.
          let near = null, nd = Infinity;
          for (const t of matesOf(m, p)) { const d = dist(t, o); if (d < nd) { nd = d; near = t; } }
          const yaw = near ? Math.atan2(near.x - o.x, near.z - o.z) : api.attackDir(m, p.team) > 0 ? Math.PI / 2 : -Math.PI / 2;
          api.poke(m, o, yaw, 8);
          matesOf(m, p).forEach(t => buffAll(api, t, 'duelWin', P.win, P.winTime));
          note(m, api, `Duel won! ${o.name} held it too long — ${p.team === 0 ? 'Camelias' : 'Rivals'} +25%`, p.team, p.id);
          stop(m, p, 'ultimate', api);
        }
      },
      bot(m, p) { const o = owner(m); return o && o.team !== p.team && !o.holding; }
    },
    // Jari — catches everything, curse on first foul
    gk_deus_tenta: {
      start(m, p, A, api) { api.addBuff(p, 'deus', 'reach', prm(A).reach, A.duration); A._cursed = false; },
      tick(m, p, A, dt, api) {
        const P = prm(A);
        for (const e of enemiesOf(m, p)) {
          if (api.inOwnBox(m, p.team, e.x, e.z)) { api.addBuff(e, 'deusArea', 'speed', P.area, 0.15); api.addBuff(e, 'deusArea', 'kick', P.area, 0.15); }
        }
      },
      bot(m, p, A, api) { const o = owner(m); return o && o.team !== p.team && distToGoal(m, o, api, false) < 20; }
    },
    // Diego — hard to rob, steals back
    atk_fator_sorte: {
      start(m, p, A, api) { api.addBuff(p, 'sorte', 'tackleResist', prm(A).resist, A.duration); },
      bot(m, p, A, api) { return hasBall(m, p) && enemiesOf(m, p).some(e => dist(e, p) < 4); }
    },
    // Vitor — only when tired
    atk_cacete: {
      can(m, p, A) { return p.stamina >= prm(A).staminaBelow ? `Stamina must be below ${prm(A).staminaBelow}%` : null; },
      start(m, p, A, api) {
        const P = prm(A);
        p.stamina = Math.min(PHYS.staminaMax, p.stamina + P.restore);
        ['speed', 'kick', 'pass', 'accuracy', 'tackleResist'].forEach(k => api.addBuff(p, 'cacete', k, P.mult, A.duration));
      },
      bot(m, p, A, api) { return p.stamina < prm(A).staminaBelow && (hasBall(m, p) || dist(m.ball, p) < 8); }
    },
    // Vieira — invisible
    atk_fantasma: {
      start(m, p, A, api) { p.flags.ghost = true; p.flags.phase = true; api.addBuff(p, 'fantasma', 'tackleResist', prm(A).resist, A.duration); },
      end(m, p) { delete p.flags.ghost; delete p.flags.phase; },
      bot(m, p, A, api) { return hasBall(m, p) && distToGoal(m, p, api) < 30; }
    },
    // Guilherme — the ball bends to goal
    mid_predalva_orgulhosa: {
      start(m, p, A, api) {
        const P = prm(A);
        api.addBuff(p, 'predalva', 'speed', P.mult, A.duration);
        api.addBuff(p, 'predalva', 'kick', P.mult, A.duration);
        m._magnet = { team: p.team, turn: P.turn, by: p.id };
      },
      end(m, p) { if (m._magnet && m._magnet.by === p.id) m._magnet = null; },
      bot(m, p, A, api) { return hasBall(m, p) && distToGoal(m, p, api) < 24; }
    },
    // Sendas — taunt
    mid_rage_bait: {
      can(m, p, A) { return nearestEnemy(m, p, prm(A).range, true) ? null : 'No enemy close enough'; },
      start(m, p, A, api) {
        const t = nearestEnemy(m, p, prm(A).range, true);
        if (!t) return 'No enemy close enough';
        A._target = t.id;
        t.flags.taunted = true;
        t.flags._tauntBy = p.id;
        note(m, api, `${p.name} taunts ${t.name}! 😤`, p.team, p.id);
      },
      tick(m, p, A) {
        const t = m.players[A._target];
        if (!t || !onPitch(t) || !t.flags.taunted) return;
        const dx = p.x - t.x, dz = p.z - t.z, d = hyp(dx, dz) || 1;
        t.flags.forcedMove = { x: dx / d, z: dz / d, k: 0.45 };
      },
      end(m, p, A) {
        const t = m.players[A._target];
        if (t) { delete t.flags.taunted; delete t.flags._tauntBy; t.flags.forcedMove = null; }
      },
      bot(m, p, A) { const t = nearestEnemy(m, p, 9, true); return !!t && (hasBall(m, t) || Math.random() < 0.3); }
    },
    // Martim — perfect passes
    def_pass_god: {
      start(m, p, A, api) { api.addBuff(p, 'passGod', 'pass', prm(A).pass, A.duration); A._stacks = 0; },
      end(m, p) { removeBuff(p, 'passGodSpd'); },
      bot(m, p) { const o = owner(m); return o && o.team === p.team; }
    },
    // Vinícius — hunts the ball, never fouls
    def_hunt_dog: {
      start(m, p, A, api) {
        const P = prm(A);
        api.addBuff(p, 'hunt', 'speed', P.speed, A.duration);
        api.addBuff(p, 'hunt', 'tackle', P.tackle, A.duration);
        api.addBuff(p, 'hunt', 'accuracy', P.accuracy, A.duration);
      },
      bot(m, p) { const o = owner(m); return o && o.team !== p.team && dist(o, p) < 10; }
    },
    // Helio — tank
    mid_daqui_caixa: {
      start(m, p, A, api) {
        const P = prm(A);
        api.addBuff(p, 'caixa', 'speed', P.speed, A.duration);
        api.addBuff(p, 'caixa', 'tackleResist', P.resist, A.duration);
        api.addBuff(p, 'caixa', 'kick', P.kick, A.duration);
        p.flags.heavy = true;
      },
      end(m, p) { delete p.flags.heavy; },
      bot(m, p, A, api) { return hasBall(m, p) || (owner(m) && owner(m).team !== p.team && dist(owner(m), p) < 6); }
    },
    // Mohammed — every touch is a foul
    atk_meu_pezinho: {
      can(m, p, A) { return p.stamina < prm(A).staminaCost * 0.5 ? 'Too tired' : null; },
      start(m, p, A, api) {
        p.stamina = Math.max(0, p.stamina - prm(A).staminaCost);
        api.addBuff(p, 'pezinho', 'speed', prm(A).speed, A.duration);
      },
      bot(m, p) { return hasBall(m, p) && enemiesOf(m, p).some(e => dist(e, p) < 5); }
    },
    // Breno — never shoots, great at everything else
    def_na_balisa_nao: {
      start(m, p, A, api) {
        const P = prm(A);
        ['pass', 'tackle', 'tackleResist'].forEach(k => api.addBuff(p, 'balisa', k, P.mult, A.duration));
        api.addBuff(p, 'balisa', 'speed', P.speed, A.duration);
        api.addBuff(p, 'balisa', 'staminaUse', P.stamina, A.duration);
        p.flags.noShoot = true;
      },
      end(m, p) { delete p.flags.noShoot; },
      bot(m, p) { const o = owner(m); return !!o && (o === p || o.team !== p.team && dist(o, p) < 8); }
    },
    // Rafael — team aura
    mid_aura: {
      start(m, p, A, api) {
        matesOf(m, p).forEach(t => buffAll(api, t, 'aura', prm(A).mult, A.duration));
        note(m, api, `${p.name}: "AURA!" ✨`, p.team, p.id);
      },
      bot(m, p) { const o = owner(m); return !!o; }
    },
    // Rogerio — bench fight (instant)
    mid_bancada: {
      can(m, p, A) { return nearestEnemy(m, p, prm(A).range, true) ? null : 'No enemy close enough'; },
      start(m, p, A, api) {
        const P = prm(A);
        const t = nearestEnemy(m, p, P.range, true);
        if (!t) return 'No enemy close enough';
        sendToBench(m, api, t, P.enemy);
        sendToBench(m, api, p, P.self);
        note(m, api, `${p.name} starts a fight with ${t.name}! Both to the bench (${P.self}s / ${P.enemy}s)`, p.team, p.id);
      },
      bot(m, p) { const t = nearestEnemy(m, p, 6, true); return !!t && hasBall(m, t); }
    },
    // Gustavo — power for himself and his receivers
    mid_forca_total: {
      start(m, p, A, api) { api.addBuff(p, 'forcaT', 'kick', prm(A).kick, A.duration); api.addBuff(p, 'forcaT', 'accuracy', prm(A).accuracy, A.duration); },
      bot(m, p) { return hasBall(m, p); }
    },
    // Enzo — slowing aura
    def_wall: {
      start(m, p, A, api) { api.addBuff(p, 'wall', 'tackle', prm(A).tackle, A.duration); p.flags.wallAura = true; },
      end(m, p) { delete p.flags.wallAura; },
      bot(m, p) { const o = owner(m); return o && o.team !== p.team && dist(o, p) < 8; }
    },

    // ── LOCKED CHARACTERS ───────────────────────────────────
    atk_raio: {
      start(m, p, A, api) { api.addBuff(p, 'raio', 'kick', prm(A).kick, A.duration); api.addBuff(p, 'raio', 'speed', prm(A).speed, A.duration); },
      bot(m, p) { return hasBall(m, p); }
    },
    mid_canhao: {
      start(m, p, A, api) { api.addBuff(p, 'canhao', 'kick', prm(A).kick, A.duration); api.addBuff(p, 'canhao', 'accuracy', prm(A).accuracy, A.duration); },
      bot(m, p, A, api) { return hasBall(m, p) && distToGoal(m, p, api) < 26; }
    },
    atk_cobra: {
      start(m, p, A, api) { api.addBuff(p, 'cobra', 'tackleResist', prm(A).resist, A.duration); api.addBuff(p, 'cobra', 'speed', prm(A).speed, A.duration); },
      bot(m, p) { return hasBall(m, p); }
    },
    gk_perfect_defense: {
      start(m, p, A, api) { api.addBuff(p, 'perfectD', 'reach', prm(A).reach, A.duration); api.addBuff(p, 'perfectD', 'catch', prm(A).catch, A.duration); },
      bot(m, p, A, api) { const o = owner(m); return o && o.team !== p.team && distToGoal(m, o, api, false) < 18; }
    },
    mid_perfect_player: {
      start(m, p, A, api) {
        const P = prm(A);
        api.addBuff(p, 'perfectP', 'tackle', P.tackle, A.duration);
        api.addBuff(p, 'perfectP', 'kick', P.mult, A.duration);
        api.addBuff(p, 'perfectP', 'accuracy', P.mult, A.duration);
      },
      bot(m, p) { return !!owner(m); }
    }
  };

  // ============================================================
  // ACTIVATE / STOP
  // ============================================================
  function fail(m, p, api, reason) {
    if (p.human) api.emit(m, { t: 'abilityFail', id: p.id, reason });
  }

  function activate(m, p, type, api) {
    const ab = p.abilities;
    if (!ab || !onPitch(p)) return;
    const A = ab[type];
    if (!A) return;
    if (m.phase !== 'play') return fail(m, p, api, 'Wait for play to restart');
    if (p.flags.abilityLock > 0) return fail(m, p, api, `Abilities locked (${Math.ceil(p.flags.abilityLock)}s)`);
    if (A.active) return;
    if (A.charge < 100) return fail(m, p, api, `${A.name} is not charged yet`);
    if (type === 'special' && A.cooldown > 0) return;
    const E = EFFECTS[A.effect];
    if (!E) return;
    const why = (E.can && E.can(m, p, A, api)) || null;
    if (why) return fail(m, p, api, why);
    const r = E.start(m, p, A, api);
    if (typeof r === 'string') return fail(m, p, api, r);
    A.charge = 0;
    if (type === 'special') A.cooldown = A.cooldownMax || 1;
    if (A.duration > 0) {
      A.active = true;
      A.activeTimer = A.duration;
      p.flags[type === 'special' ? 'spOn' : 'ultOn'] = true;
    }
    api.emit(m, { t: 'ability', id: p.id, kind: type, name: A.name });
  }

  function stop(m, p, type, api) {
    const A = p.abilities[type];
    if (!A.active) return;
    A.active = false;
    A.activeTimer = 0;
    delete p.flags[type === 'special' ? 'spOn' : 'ultOn'];
    const E = EFFECTS[A.effect];
    if (E && E.end) E.end(m, p, A, api);
  }

  // Bots decide whether to use an ability (a few times per second)
  function botAbilities(m, p, dt, api) {
    p._abT = (p._abT || 0) - dt;
    if (p._abT > 0) return;
    p._abT = 0.35 + Math.random() * 0.5;
    for (const type of ['ultimate', 'special']) {
      const A = p.abilities[type];
      if (A.active || A.charge < 100 || (type === 'special' && A.cooldown > 0)) continue;
      const E = EFFECTS[A.effect];
      if (!E || !E.bot || !E.bot(m, p, A, api)) continue;
      if (E.can && E.can(m, p, A, api)) continue;
      if (Math.random() > 0.75 * (m.botSkill || 1)) continue;   // a little hesitation
      activate(m, p, type, api);
      return;
    }
  }

  // ============================================================
  // HOOKS (called by the engine)
  // ============================================================
  const hooks = {
    activate,

    update(m, dt, api) {
      const live = m.phase === 'play';
      for (const p of m.players) {
        const ab = p.abilities;
        // Short-lived internal flags
        if (p.flags.abilityLock > 0) { p.flags.abilityLock -= dt; if (p.flags.abilityLock <= 0) delete p.flags.abilityLock; }
        if (p.flags._cleanSlide > 0) { p.flags._cleanSlide -= dt; if (p.flags._cleanSlide <= 0) delete p.flags._cleanSlide; }
        if (p.flags._ghostT > 0) {
          p.flags._ghostT -= dt;
          if (p.flags._ghostT <= 0) { delete p.flags._ghostT; delete p.flags.ghostBall; delete p.flags.noControl; }
        }
        if (p.flags._pezT > 0) p.flags._pezT -= dt;
        if (!ab) continue;
        for (const type of ['special', 'ultimate']) {
          const A = ab[type];
          if (A.cooldown > 0) A.cooldown = Math.max(0, A.cooldown - dt);
          if (!A.active) continue;
          A.activeTimer -= dt;
          const E = EFFECTS[A.effect];
          if (E && E.tick && onPitch(p)) E.tick(m, p, A, dt, api);
          if (A.active && (A.activeTimer <= 0 || (!onPitch(p) && A.effect !== 'mid_bancada'))) stop(m, p, type, api);
        }
        if (!live || !onPitch(p)) continue;
        if (!ab.special.active) ab.special.charge = Math.min(100, ab.special.charge + (ab.special.chargeRate || 8) * dt);
        chargeUlt(p, PASSIVE_ULT * dt);
        // Attackers charge by dribbling forward
        if (p.role === 'ATK' && hasBall(m, p) && hyp(p.vx, p.vz) > 2) chargeUlt(p, 3 * dt);
        if (!p.human) botAbilities(m, p, dt, api);
      }
      // Magnet ends with Guilherme's ultimate
      if (m._magnet && !m.players[m._magnet.by].abilities.ultimate.active) m._magnet = null;
      // A Power Shot stops being "unstoppable" once someone controls it or it slows down
      const b = m.ball;
      if (b._unstoppable != null && (b.owner !== null || hyp(b.vx, b.vz) < 8)) b._unstoppable = null;
    },

    // ── Kicks ──
    beforeShoot(m, p, a, api) {
      if (p.flags.noShoot && active(p, 'def_na_balisa_nao')) {
        api.pass(m, p, Object.assign({}, a, { type: 'secondary', lob: (a.aimElev || 0) > 0.25 }));
        return false;
      }
    },

    afterKick(m, p, kind, api) {
      if (kind === 'shot') {
        if (p.role === 'ATK') chargeUlt(p, trigger(p));
        if (p.flags._powerShot) {
          m.ball._unstoppable = p.team;
          stop(m, p, 'ultimate', api);
        }
      }
      if (kind === 'shot' || kind === 'pass') removeBuff(p, 'forcaRecv');   // Força Total gift is used up
      // Vision Pass: the ball passes through enemies for a moment
      if (kind === 'pass' && p.flags._vision) {
        for (const e of enemiesOf(m, p)) { e.flags.ghostBall = true; e.flags.noControl = true; e.flags._ghostT = 1.1; }
        api.addBuff(p, 'vision', 'pass', 3, 0.1);
        stop(m, p, 'special', api);
      }
    },

    passTarget(m, p, target) {
      if (!p.flags._vision) return target;
      // Best-placed teammate: furthest forward, not too close
      const dir = p.team === 0 ? 1 : -1;
      let best = target, bs = -Infinity;
      for (const t of m.players) {
        if (t.team !== p.team || t === p || t.sentOff > 0 || t.role === 'GK') continue;
        const d = dist(t, p);
        if (d < 4 || d > 26) continue;
        const score = (t.x - p.x) * dir - Math.abs(t.z) * 0.15;
        if (score > bs) { bs = score; best = t; }
      }
      return best;
    },

    // ── Movement ──
    speedFactor(m, p) {
      let f = 1;
      for (const w of anyActive(m, 'def_wall', o => o.team !== p.team)) {
        if (dist(w, p) < prm(active(w, 'def_wall')).radius) f *= prm(active(w, 'def_wall')).slow;
      }
      return f;
    },

    onContact(m, a, b, api) {
      for (const [x, y] of [[a, b], [b, a]]) {
        // Rage Bait: the taunted player touched Sendas
        // Only counts if the taunted player is the one charging in (Sendas can't just walk into them)
        const tdx = y.x - x.x, tdz = y.z - x.z, td = hyp(tdx, tdz) || 1;
        if (x.flags.taunted && x.flags._tauntBy === y.id && (x.vx * tdx + x.vz * tdz) / td > 1.5) {
          const A = active(y, 'mid_rage_bait');
          const secs = A ? prm(A).bench : 30;
          api.foul(m, x, y);
          sendToBench(m, api, x, secs);
          note(m, api, `${x.name} took the bait — off to the bench for ${secs}s!`, y.team, y.id);
          if (A) stop(m, y, 'ultimate', api);
          return;
        }
        // Meu Pezinho: any touch on Mohammed is a foul
        if (active(y, 'atk_meu_pezinho') && !(y.flags._pezT > 0) && (hasBall(m, y) || dist(m.ball, y) < 2)) {
          y.flags._pezT = 1.5;
          api.foul(m, x, y);
          return;
        }
      }
    },

    // ── Ball changing hands ──
    onPassComplete(m, from, to, api) {
      if (from.role === 'MID') chargeUlt(from, trigger(from));
      const pg = active(from, 'def_pass_god');
      if (pg) {
        const P = prm(pg);
        pg._stacks = Math.min(P.maxStacks, (pg._stacks || 0) + 1);
        api.addBuff(from, 'passGodSpd', 'speed', 1 + P.stack * pg._stacks, Math.max(0.1, pg.activeTimer));
        api.addBuff(to, 'passGodRecv', 'speed', P.recv, P.recvTime);
        api.addBuff(to, 'passGodRecv', 'kick', P.recv, P.recvTime);
      }
      const ft = active(from, 'mid_forca_total');
      if (ft) {
        api.addBuff(to, 'forcaRecv', 'kick', prm(ft).recv, 8);
        api.addBuff(to, 'forcaRecv', 'accuracy', prm(ft).recv, 8);
      }
      // Duarte's duel: the enemy passed in time
      for (const d of anyActive(m, 'gk_campo_dois_toques', o => o.team !== from.team)) {
        const P = prm(active(d, 'gk_campo_dois_toques'));
        matesOf(m, from).forEach(t => buffAll(api, t, 'duelLose', P.lose, P.loseTime));
        note(m, api, `${from.name} beat the duel with a quick pass — ${from.team === 0 ? 'Camelias' : 'Rivals'} +10%`, from.team, from.id);
        stop(m, d, 'ultimate', api);
      }
    },

    onTackle(m, p, o, api) { wonBall(m, p, o, api); },
    onSteal(m, e, o, api) { wonBall(m, e, o, api); },

    onFoul(m, offender, victim, api) {
      if (offender.flags._cleanSlide > 0) return false;                 // power slide never fouls
      if (active(offender, 'def_hunt_dog')) return false;               // Hunt Dog never fouls
      const deus = active(offender, 'gk_deus_tenta');
      if (deus && !deus._cursed) {                                      // Jari's free foul + curse
        deus._cursed = true;
        const P = prm(deus);
        victim.flags.abilityLock = P.curseLock;
        buffAll(api, victim, 'curse', P.curse, P.curseTime, ['speed', 'kick', 'pass', 'accuracy', 'tackle']);
        note(m, api, `${offender.name} curses ${victim.name}: abilities locked ${P.curseLock}s!`, offender.team, offender.id);
        return false;
      }
    },

    // ── Goalkeepers ──
    autoSave(m, gk, api) {
      if (active(gk, 'gk_deus_tenta')) return true;
      if (gk.flags._autoSaves > 0 && m.lastShot && m.lastShot.team !== gk.team) {
        gk.flags._autoSaves--;
        if (gk.flags._autoSaves <= 0) stop(m, gk, 'ultimate', api);
        return true;
      }
      return false;
    },
    canCatch(m, gk) {
      const b = m.ball;
      if (b._unstoppable !== undefined && b._unstoppable !== null && b._unstoppable !== gk.team) {
        if (hyp(b.vx, b.vz) > 6) return false;
        b._unstoppable = null;
      }
      return true;
    },
    onSave(m, gk) { chargeUlt(gk, trigger(gk)); },

    // ── Ball flight ──
    ballForce(m, b, h, api) {
      const mg = m._magnet;
      if (!mg || b.owner !== null) return;
      const sp = hyp(b.vx, b.vz);
      if (sp < 3) return;
      // Turn the ball's direction towards the goal mouth, a little each sub-step
      const gx = api.enemyGoalX(m, mg.team);
      const gw = m.field.goalWidth;
      const tz = Math.max(-gw * 0.35, Math.min(gw * 0.35, b.z));
      const want = Math.atan2(gx - b.x, tz - b.z);
      const cur = Math.atan2(b.vx, b.vz);
      let d = want - cur;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      if (Math.abs(d) > 2.2) return;   // don't U-turn balls going the other way
      const turn = Math.max(-mg.turn * h, Math.min(mg.turn * h, d));
      const na = cur + turn;
      b.vx = Math.sin(na) * sp;
      b.vz = Math.cos(na) * sp;
    },

    onGoal(m, team, scorer) {
      const s = scorer !== null && scorer !== undefined ? m.players[scorer] : null;
      if (s && s.team === team && s.role === 'ATK') chargeUlt(s, 30);
      m.ball._unstoppable = null;
    }
  };

  // Someone won the ball from `o` (tackle or steal)
  function wonBall(m, p, o, api) {
    if (p.role === 'DEF') chargeUlt(p, trigger(p));
    // Meu Pezinho: even a clean tackle is a foul
    if (active(o, 'atk_meu_pezinho')) { api.foul(m, p, o); return; }
    // Fator Sorte / Perfect Player: chance to steal it straight back
    const fs = active(o, 'atk_fator_sorte') || active(o, 'mid_perfect_player');
    if (fs && Math.random() < prm(fs).stealBack) {
      api.giveBall(m, o);
      o.stealImmune = 0.8;
      note(m, api, `${o.name} steals it straight back! 🍀`, o.team, o.id);
    }
  }

  const api = { EFFECTS, hooks, activate, stop };
  if (isNode) module.exports = api;
  else root.Shared = Object.assign(root.Shared || {}, { Abilities: api });
})(typeof globalThis !== 'undefined' ? globalThis : this);
