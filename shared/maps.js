// ============================================================
// CAMELIAS FC — Maps (the real Campo das Camélias) & game modes
// ------------------------------------------------------------
// Shared by the browser and the Node server, like constants.js.
//
// A MATCH is described by three random/chosen things:
//   map     → which pitch:   'campo1' (the big one) or 'campo2'
//   variant → which version: campo1 is 'renovado' (new stand) or
//             'antigo' (old terraces) — a 50/50 spin on the server
//   time    → 'day' | 'sunset' | 'night'
// and one thing the players choose:
//   mode    → '3v3' | '5v5' | '7v7' | '7v7n' | '10v10'
//
// UNITS: metres. AXES: x along the pitch, z across, y up.
// ============================================================
(function (root) {
  'use strict';

  // ── THE PITCHES ──────────────────────────────────────────
  // Lines follow the Laws of the Game (IFAB): penalty area 16.5 m
  // from the goal line and 40.32 m wide, goal area 5.5 m × 18.32 m,
  // centre circle 9.15 m, penalty spot 11 m, goal 7.32 m × 2.44 m.
  // runoffSide / runoffEnd = grass between the lines and the fence.
  const MAPS = {
    campo1: {
      id: 'campo1',
      name: '1º Campo',
      field: {
        length: 100, width: 64,
        goalWidth: 7.32, goalHeight: 2.44, goalDepth: 2.0, postRadius: 0.06,
        boxDepth: 16.5, boxWidth: 40.32,
        smallBoxDepth: 5.5, smallBoxWidth: 18.32,
        centerRadius: 9.15, penaltySpot: 11, arcRadius: 9.15, cornerRadius: 1,
        runoffSide: 4.5, runoffEnd: 4.5
      },
      variants: {
        renovado: { name: 'Renovado', desc: 'New covered stand with black seats' },
        antigo: { name: 'Antigo', desc: 'Old concrete terraces and lattice towers' }
      }
    },
    // The smaller pitch next door (one photo). Its size is an estimate:
    // change these numbers if you measure it.
    campo2: {
      id: 'campo2',
      name: '2º Campo',
      field: {
        length: 60, width: 40,
        goalWidth: 6, goalHeight: 2, goalDepth: 1.5, postRadius: 0.05,
        boxDepth: 13, boxWidth: 26,
        smallBoxDepth: 4, smallBoxWidth: 12,
        centerRadius: 6, penaltySpot: 9, arcRadius: 6, cornerRadius: 1,
        runoffSide: 3, runoffEnd: 3
      },
      variants: {
        standard: { name: 'Sintético', desc: 'Fenced synthetic pitch on the hillside' }
      }
    }
  };

  const TIMES = {
    day: { name: 'Day' },
    sunset: { name: 'Sunset' },
    night: { name: 'Night' }
  };

  // ── GAME MODES ───────────────────────────────────────────
  // size   = players per team (the most; a team can be short)
  // oneNet = both teams attack ONE goal on half the pitch, with a
  //          neutral keeper. You must take the ball back past the
  //          big area's line (16.5 m) before you can score.
  const MODES = {
    '3v3':  { id: '3v3',  size: 3,  oneNet: true,  name: '3 vs 3',  desc: 'Half pitch · one goal + keeper' },
    '5v5':  { id: '5v5',  size: 5,  oneNet: true,  name: '5 vs 5',  desc: 'Half pitch · one goal + keeper' },
    '7v7':  { id: '7v7',  size: 7,  oneNet: false, name: '7 vs 7',  desc: 'Full pitch · two goals' },
    '7v7n': { id: '7v7n', size: 7,  oneNet: true,  name: '7 vs 7 · one net', desc: 'Half pitch · one goal + keeper' },
    '10v10': { id: '10v10', size: 10, oneNet: false, name: '10 vs 10', desc: 'Full pitch · two goals' }
  };
  const MODE_ORDER = ['3v3', '5v5', '7v7', '7v7n', '10v10'];
  const MAX_PLAYERS = 20;

  // ── FORMATIONS ───────────────────────────────────────────
  // FULL pitch: x = fraction of half the length (−1 = own goal line),
  //   z = fraction of half the width, written for the HOME team.
  // ONE NET: x = fraction of half the length measured from the
  //   halfway line (0) towards the goal (1); z for team 0, mirrored
  //   for team 1. Everybody lines up near the top at kick-off.
  const P = (role, x, z) => ({ role, x, z });
  const FORMATIONS = {
    full: {
      5:  [P('GK', -0.92, 0), P('DEF', -0.58, -0.42), P('DEF', -0.58, 0.42), P('MID', -0.30, 0), P('ATK', -0.08, 0.05)],
      7:  [P('GK', -0.94, 0), P('DEF', -0.64, -0.38), P('DEF', -0.64, 0.38),
           P('MID', -0.38, -0.62), P('MID', -0.42, 0), P('MID', -0.38, 0.62), P('ATK', -0.10, 0.04)],
      10: [P('GK', -0.95, 0), P('DEF', -0.68, -0.52), P('DEF', -0.72, 0), P('DEF', -0.68, 0.52),
           P('MID', -0.44, -0.72), P('MID', -0.47, -0.22), P('MID', -0.47, 0.22), P('MID', -0.44, 0.72),
           P('ATK', -0.12, -0.2), P('ATK', -0.16, 0.26)]
    },
    oneNet: {
      3: [P('ATK', 0.05, -0.14), P('MID', 0.18, -0.48), P('DEF', 0.30, -0.22)],
      5: [P('ATK', 0.05, -0.14), P('MID', 0.16, -0.52), P('MID', 0.24, -0.2), P('DEF', 0.34, -0.62), P('DEF', 0.40, -0.26)],
      7: [P('ATK', 0.05, -0.14), P('ATK', 0.12, -0.62), P('MID', 0.20, -0.34), P('MID', 0.26, -0.84),
          P('MID', 0.32, -0.08), P('DEF', 0.40, -0.52), P('DEF', 0.46, -0.22)]
    },
    keeper: P('GK', 0.965, 0)   // the neutral keeper in one-net games
  };

  function formation(modeId) {
    const mode = MODES[modeId] || MODES['5v5'];
    const list = mode.oneNet ? FORMATIONS.oneNet[mode.size] : FORMATIONS.full[mode.size];
    return list || FORMATIONS.full[5];
  }

  // ── GEOMETRY OF ONE MATCH ────────────────────────────────
  // field  = the whole pitch (lines, goals)
  // area   = where the ball is "in play" along x (one-net uses half)
  // bounds = the fence: how far players and the ball can physically go
  function geometry(mapId, modeId) {
    const map = MAPS[mapId] || MAPS.campo1;
    const mode = MODES[modeId] || MODES['5v5'];
    const F = Object.assign({}, map.field);
    F.halfL = F.length / 2;
    F.halfW = F.width / 2;
    return {
      field: F,
      oneNet: mode.oneNet,
      area: mode.oneNet ? { x0: 0, x1: F.halfL } : { x0: -F.halfL, x1: F.halfL },
      bounds: { x: F.halfL + F.runoffEnd, z: F.halfW + F.runoffSide }
    };
  }

  // ── RANDOM VENUE ─────────────────────────────────────────
  // First the pitch, then (for campo 1) a 50/50 wheel spin between the
  // renovated and the old version, then the time of day.
  function pickVenue(rand = Math.random) {
    const map = rand() < 0.5 ? 'campo1' : 'campo2';
    const variant = map === 'campo1' ? (rand() < 0.5 ? 'renovado' : 'antigo') : 'standard';
    const times = Object.keys(TIMES);
    const time = times[Math.min(times.length - 1, Math.floor(rand() * times.length))];
    return { map, variant, time };
  }

  // Make sure a venue someone sent us is a real one.
  function cleanVenue(v) {
    v = v || {};
    const map = MAPS[v.map] ? v.map : 'campo1';
    const variant = MAPS[map].variants[v.variant] ? v.variant : Object.keys(MAPS[map].variants)[0];
    const time = TIMES[v.time] ? v.time : 'day';
    return { map, variant, time };
  }

  function venueName(v) {
    const map = MAPS[v.map];
    if (!map) return '';
    const vr = map.variants[v.variant];
    const t = TIMES[v.time];
    return `${map.name}${Object.keys(map.variants).length > 1 && vr ? ' · ' + vr.name : ''}${t ? ' · ' + t.name : ''}`;
  }

  const api = { MAPS, TIMES, MODES, MODE_ORDER, MAX_PLAYERS, FORMATIONS, formation, geometry, pickVenue, cleanVenue, venueName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Shared = Object.assign(root.Shared || {}, { Maps: api });
})(typeof globalThis !== 'undefined' ? globalThis : this);
