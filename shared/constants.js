// ============================================================
// CAMELIAS FC — Shared constants
// ------------------------------------------------------------
// This file is loaded by BOTH the browser (as a normal <script>)
// and the Node.js server (with require). The little wrapper at
// the bottom decides how to "export" the values.
//
// UNITS: everything is in real-world units.
//   distance = metres, time = seconds, speed = metres/second.
//
// AXES (same as Three.js):
//   x = along the pitch (home team attacks towards +x)
//   y = up (height above the grass)
//   z = across the pitch (touchline to touchline)
// ============================================================
(function (root) {
  'use strict';

  // ── PITCH ────────────────────────────────────────────────
  // The pitches (sizes, lines, goals) live in shared/maps.js: every
  // match is played on one of the real Campo das Camélias pitches.

  // ── PHYSICS ──────────────────────────────────────────────
  const PHYS = {
    // Ball
    gravity: 9.81,          // real gravity for the ball
    ballRadius: 0.12,
    ballBounce: 0.6,        // how much vertical speed survives a bounce (0..1)
    ballBounceFriction: 0.86, // horizontal speed kept on each bounce
    wallBounce: 0.7,
    fenceBounce: 0.35,      // the mesh fence around the ground soaks up most of the speed
    postBounce: 0.75,
    rollDecel: 1.6,         // m/s² lost every second while rolling
    rollDamping: 0.22,      // extra slowdown that grows with speed
    airDrag: 0.010,         // air resistance (quadratic)
    magnus: 0.016,          // how strongly spin curves the ball
    spinDecay: 0.5,         // spin fades by this rate per second (in the air)
    maxBallSpeed: 38,

    // Players
    playerRadius: 0.38,
    playerHeight: 1.8,
    runSpeedBase: 4.6,      // run speed = base + (speedStat/100) * statRange
    runSpeedStat: 2.6,
    sprintMult: 1.3,
    dribbleMult: 0.92,      // you run a bit slower with the ball at your feet
    accel: 30,              // how fast players reach top speed (m/s²)
    airControl: 3,          // tiny steering while in the air
    turnRate: 14,           // radians per second
    playerGravity: 20,      // players use "game gravity" so jumps feel snappy
    jumpSpeed: 6.0,         // ≈ 0.9 m jump

    // Ball control
    controlRadius: 0.8,     // you take the ball if it comes this close...
    trapMaxSpeed: 15,       // ...and is slower than this (relative to you)
    dribbleDist: 0.62,      // how far in front of you the ball sits
    kickReach: 1.15,        // you can volley a ball this close to you
    headReach: 0.55,
    kickCooldown: 0.3,
    pickupBlock: 0.3,       // after kicking you can't instantly re-take the ball

    // Shooting & passing
    shotMin: 12,
    shotMax: 31,
    chargeTime: 1.0,        // seconds to fully charge a shot
    passMin: 7,
    passMax: 24,

    // Tackling
    tackleSpeed: 10,
    tackleTime: 0.42,
    tackleRecover: 0.45,
    tackleCooldown: 1.2,
    stealRate: 1.4,         // chance per second to win the ball by pressing

    // Goalkeepers
    gkReach: 1.05,
    gkDiveReach: 1.75,
    gkCatchSpeed: 24,       // faster shots get parried instead of caught
    gkHoldMax: 5,
    diveSpeed: 6.5,
    diveTime: 0.75,

    // Stamina
    staminaMax: 100,
    sprintDrain: 20,
    staminaRegen: 12,
    sprintMinStamina: 8
  };

  // ── MATCH FLOW ───────────────────────────────────────────
  const MATCH = {
    tick: 1 / 60,               // the simulation always runs at 60 steps/second
    halfOptions: [180, 300, 600, 900],
    defaultHalf: 300,           // 5 minutes per half
    goalPause: 3.2,
    kickoffPause: 1.6,
    halftimePause: 3,
    freekickPause: 1.2,
    outPause: 0.9,              // ball over a line: play stops this long...
    restartPause: 1.1,          // ...then the taker waits this long on the spot
    restartGap: 5,              // opponents keep this far from a kick-in / corner
    snapshotRate: 20,           // online: state updates sent per second
    // The captains' kick-off ritual (seconds from its start): they meet in the
    // middle, shake hands, toss a coin (the winner kicks off) and each does
    // their signature gesture.
    ritual: { total: 8, shake: 1.1, toss: 2.9, land: 4.5, sig: 5.0 },
    // Full time: the winners gather round their captain, who lifts the cup.
    ceremony: 7.5               // seconds before the result screen (when somebody won)
  };

  // Formations and game modes are in shared/maps.js too.

  const TEAM_NAMES = ['CAMELIAS', 'RIVALS', 'KEEPER'];

  const api = { PHYS, MATCH, TEAM_NAMES };

  // Export for Node (require) or attach to window.Shared for the browser.
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Shared = Object.assign(root.Shared || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
