// ============================================================
// CAMELIAS FC — Locker room rules (shared by browser and server)
// ------------------------------------------------------------
// Before a match each team spends a little time in its locker
// room. There they choose a CAPTAIN by clicking a teammate's
// picture on the whiteboard, and everybody votes for the GAME
// MODE (3v3 … 10v10).
//
//   - 30 seconds when there are other people to vote with,
//     8 seconds for a solo visit (and it can be skipped).
//   - A team with only one person: that person is the captain.
//   - A tie: whoever got their first vote earliest wins.
//   - No votes at all: the captain is picked at random.
//
// The ROOM numbers describe the floor plan (metres). The browser
// builds the 3D room from them, and the server uses them to keep
// everybody's position inside the walls.
// ============================================================
(function (root) {
  'use strict';
  const Maps = typeof module !== 'undefined' && module.exports ? require('./maps.js') : root.Shared.Maps;

  const TIME = { vote: 30, solo: 8, reveal: 3.5 };

  // Floor plan, seen from above (x to the right, z down the page):
  //
  //   ┌────────────────────────────┐
  //   │▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓            ╞═══ corridor ═══▶ showers
  //   │▓                           │
  //   │▓                         board
  //   │▓                           │
  //   │▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓            ╞═══ corridor ═══▶ toilets
  //   └────────────────────────────┘
  //   ▓ = open cubbies (a hanger, shoe space) with a floating bench in front
  const ROOM = {
    halfX: 6, halfZ: 5, height: 3.2, corner: 1.0,
    lockerDepth: 0.55,           // cubbies in the wall
    benchDepth: 0.42,            // the floating bench in front of them
    lockerEndX: 2.3,             // top and bottom strips run from the left wall to here
    unit: 0.9,                   // width of one cubby
    corridor: { len: 4, w: 1.5, z: 3.15 },     // centre at z = ±3.15 on the right wall
    endRoom: { len: 3.6, w: 4.2 },              // showers (−z) and toilets (+z)
    board: { z: 0, w: 3.2, h: 1.7, y: 0.85 },   // whiteboard on the right wall
    eye: 1.62
  };

  // Where people can walk: a few rectangles (with a margin for the body).
  function walkRects(r = 0.3) {
    const R = ROOM, d = R.lockerDepth + R.benchDepth;
    const c = R.corridor, e = R.endRoom;
    const cx1 = R.halfX + c.len;
    return [
      { x0: -R.halfX + d + r, x1: R.lockerEndX + 0.2, z0: -R.halfZ + d + r, z1: R.halfZ - d - r },
      { x0: R.lockerEndX + 0.2, x1: R.halfX - r, z0: -R.halfZ + r, z1: R.halfZ - r },
      { x0: R.halfX - r - 0.01, x1: cx1, z0: -c.z - c.w / 2 + r, z1: -c.z + c.w / 2 - r },
      { x0: R.halfX - r - 0.01, x1: cx1, z0: c.z - c.w / 2 + r, z1: c.z + c.w / 2 - r },
      { x0: cx1 - 0.01, x1: cx1 + e.len - r, z0: -c.z - e.w / 2 + r, z1: -c.z + e.w / 2 - r },
      { x0: cx1 - 0.01, x1: cx1 + e.len - r, z0: c.z - e.w / 2 + r, z1: c.z + e.w / 2 - r }
    ];
  }
  const RECTS = walkRects();

  // Keep a walker inside the walls: if they're outside every rectangle,
  // move them to the closest point of the closest one (so they slide along walls).
  function clampWalker(x, z) {
    let best = null, bestD = Infinity;
    for (const q of RECTS) {
      const cx = Math.min(q.x1, Math.max(q.x0, x)), cz = Math.min(q.z1, Math.max(q.z0, z));
      const d = (cx - x) * (cx - x) + (cz - z) * (cz - z);
      if (d === 0) return { x, z };
      if (d < bestD) { bestD = d; best = { x: cx, z: cz }; }
    }
    return best;
  }

  // Where a person appears: spread out in the middle, looking at the board.
  function spawn(i) {
    const row = Math.floor(i / 4), col = i % 4;
    return { x: -1.6 + row * 1.1, z: -1.8 + col * 1.2, yaw: Math.PI / 2 };
  }

  // votes = { voterId: { cand, t } } (t = when the vote was given)
  function tally(votes) {
    const n = {};
    for (const k in votes) { const v = votes[k]; if (v && v.cand !== undefined && v.cand !== null) n[v.cand] = (n[v.cand] || 0) + 1; }
    return n;
  }

  // Most votes wins; a tie goes to whoever was voted for first.
  // No votes: random (or `fallback` when it's one of the candidates).
  function pickWinner(votes, candidates, rand = Math.random, fallback) {
    if (!candidates.length) return null;
    if (candidates.length === 1) return candidates[0];
    const count = {}, first = {};
    for (const k in votes) {
      const v = votes[k];
      if (!v || !candidates.includes(v.cand)) continue;
      count[v.cand] = (count[v.cand] || 0) + 1;
      first[v.cand] = Math.min(first[v.cand] === undefined ? Infinity : first[v.cand], v.t);
    }
    let best = null;
    for (const c of candidates) {
      if (!count[c]) continue;
      if (best === null || count[c] > count[best] || (count[c] === count[best] && first[c] < first[best])) best = c;
    }
    if (best !== null) return best;
    if (fallback !== undefined && candidates.includes(fallback)) return fallback;
    return candidates[Math.floor(rand() * candidates.length)];
  }

  // Game modes that fit everybody: the bigger team must fit in the mode.
  // (Smaller teams just play with a player missing, or with bots.)
  function modeChoices(n0, n1) {
    const need = Math.max(n0 || 0, n1 || 0, 1);
    return Maps.MODE_ORDER.filter(id => Maps.MODES[id].size >= need);
  }

  const api = { TIME, ROOM, walkRects, clampWalker, spawn, tally, pickWinner, modeChoices };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Shared = Object.assign(root.Shared || {}, { Locker: api });
})(typeof globalThis !== 'undefined' ? globalThis : this);
