// ============================================================
// CHARACTER ROSTER - Camelias FC
// ------------------------------------------------------------
// Shared by the browser and the Node server (see constants.js
// for how the wrapper at the bottom works).
// ============================================================
(function (root) {
  'use strict';

const ROLES = {
  GK:  { label: "Goalkeeper", abbr: "GK",  color: "#FFD700", ultimateTrigger: "block"   },
  DEF: { label: "Defender",   abbr: "DEF", color: "#4da6ff", ultimateTrigger: "tackle"  },
  MID: { label: "Midfielder", abbr: "MID", color: "#bb77ff", ultimateTrigger: "dribble" },
  ATK: { label: "Attacker",   abbr: "ATK", color: "#ff7733", ultimateTrigger: "dribble" }
};

// Abilities by role. Every character shares their role's SPECIAL (Q);
// the ULTIMATE (E) is usually the character's own (ultimateOverride).
// Numbers are multipliers: 1.3 = +30%. Durations are in seconds.
// The code that makes each effect work lives in shared/abilities.js.
const ROLE_ABILITIES = {
  GK: {
    special: {
      name: "Iron Grip",
      description: "For 6 s your catch range grows 60% and you can hold much harder shots.",
      duration: 6,
      effect: "gk_save_radius"
    },
    ultimate: {
      name: "Legendary Walls",
      description: "For 12 s you automatically catch the next 2 shots you can reach.",
      duration: 12,
      effect: "gk_auto_save"
    }
  },
  DEF: {
    special: {
      name: "Slide Tackle",
      description: "A long, fast slide that wins the ball from anyone in its path — never a foul.",
      duration: 0.7,
      effect: "def_slide"
    },
    ultimate: {
      name: "Iron Wall",
      description: "For 7 s: +30% speed and you win the ball twice as often.",
      duration: 7,
      effect: "def_iron_wall"
    }
  },
  MID: {
    special: {
      name: "Vision Pass",
      description: "Your next pass (within 8 s) finds the best-placed teammate and goes straight through enemies.",
      duration: 8,
      effect: "mid_vision_pass"
    },
    ultimate: {
      name: "Playmaker",
      description: "All teammates run 25% faster for 7 s.",
      duration: 7,
      effect: "mid_playmaker"
    }
  },
  ATK: {
    special: {
      name: "Speed Burst",
      description: "Run 45% faster for 3.5 s without using any stamina.",
      duration: 3.5,
      effect: "atk_sprint"
    },
    ultimate: {
      name: "Power Shot",
      description: "Your next shot (within 10 s) can't be caught or parried by the keeper.",
      duration: 10,
      effect: "atk_power_shot"
    }
  }
};

// How the ULTIMATE charges (per role), besides a slow charge over time:
//   GK  +35 per save · DEF +25 per tackle/steal won
//   MID +14 per completed pass · ATK +14 per shot, +3/s dribbling, +30 per goal
const ULT_TRIGGER = { GK: 35, DEF: 25, MID: 14, ATK: 14 };

function makeAbilities(role, ultimateOverride) {
  const base = ROLE_ABILITIES[role];
  return {
    special: {
      ...base.special,
      charge: 0,
      maxCharge: 100,
      chargeRate: 8,    // % per second (fills in ~12 s)
      active: false,
      activeTimer: 0,
      cooldown: 0,
      cooldownMax: 1
    },
    ultimate: {
      ...base.ultimate,
      ...(ultimateOverride || {}),
      chargePerTrigger: ULT_TRIGGER[role],
      charge: 0,
      maxCharge: 100,
      active: false,
      activeTimer: 0
    }
  };
}

const CHARACTERS = [
  // ── UNLOCKED ──────────────────────────────────────────────
  {
    id: 1, name: "Duarte", role: "GK", unlocked: true,
    stats: { speed: 62, shooting: 52, defense: 92, passing: 70 },
    skinColor: "#f4c88a", hairColor: "#3d2b1f", shirtColor: "#FFD700",
    ultimateOverride: {
      name: "Campo Dois Toques",
      description: "Two-touch duel for 10 s: any enemy who keeps the ball longer than 1.5 s loses it, and Duarte's team gets +25% to all stats for 10 s. If the enemy passes it on in time, THEY get +10% for 8 s instead.",
      duration: 10,
      effect: "gk_campo_dois_toques",
      params: { holdLimit: 1.5, win: 1.25, winTime: 10, lose: 1.10, loseTime: 8 }
    }
  },
  {
    id: 2, name: "Jari", role: "GK", unlocked: true,
    stats: { speed: 78, shooting: 65, defense: 88, passing: 74 },
    skinColor: "#d4956a", hairColor: "#1a1a1a", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Deus Tenta",
      description: "For 10 s Jari catches every shot he can reach, his reach grows 40%, and enemies inside his box are 20% slower and weaker. His first foul doesn't count — the victim's abilities are locked for 90 s and their stats drop 15% for 90 s.",
      duration: 10,
      effect: "gk_deus_tenta",
      params: { reach: 1.4, area: 0.8, curseLock: 90, curse: 0.85, curseTime: 90 }
    }
  },
  {
    id: 3, name: "Diego", role: "ATK", unlocked: true,
    stats: { speed: 75, shooting: 68, defense: 85, passing: 72 },
    skinColor: "#e8b89a", hairColor: "#5c3d2e", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Fator Sorte",
      description: "For 8 s Diego is 4× harder to rob, and if someone still takes the ball there's a 35% chance he steals it straight back.",
      duration: 8,
      effect: "atk_fator_sorte",
      params: { resist: 4, stealBack: 0.35 }
    }
  },
  {
    id: 4, name: "Vitor", role: "ATK", unlocked: true,
    stats: { speed: 77, shooting: 64, defense: 87, passing: 70 },
    skinColor: "#c48b6a", hairColor: "#2c1810", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Cacete",
      description: "Only works when stamina is below 60%. Recovers 30 stamina and gives +35% speed, shot power, passing, accuracy and dribbling for 8 s.",
      duration: 8,
      effect: "atk_cacete",
      params: { staminaBelow: 60, mult: 1.35, restore: 30 }
    }
  },
  {
    id: 5, name: "Vieira", role: "ATK", unlocked: true,
    stats: { speed: 80, shooting: 70, defense: 84, passing: 78 },
    skinColor: "#a06040", hairColor: "#1a1a1a", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Fantasma",
      description: "Vanishes for 6 s: enemies barely see him (bots can't see him at all), he runs straight through defenders and is 67% harder to rob.",
      duration: 6,
      effect: "atk_fantasma",
      params: { resist: 1.67 }
    }
  },
  {
    id: 6, name: "Guilherme", role: "MID", unlocked: true,
    stats: { speed: 82, shooting: 74, defense: 70, passing: 88 },
    skinColor: "#e8c9a8", hairColor: "#8b6914", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Predalva Orgulhosa",
      description: "For 8 s Guilherme is 30% faster and stronger, and the ball bends towards the enemy goal whenever it's moving.",
      duration: 8,
      effect: "mid_predalva_orgulhosa",
      params: { mult: 1.3, turn: 2.4 }
    }
  },
  {
    id: 7, name: "Sendas", role: "MID", unlocked: true,
    stats: { speed: 80, shooting: 76, defense: 72, passing: 86 },
    skinColor: "#d4956a", hairColor: "#3d2b1f", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Rage Bait",
      description: "Taunts the nearest enemy (not the keeper) within 10 m: for 3.5 s they're pulled toward Sendas (they can fight it). If they charge into him it's a free kick and they're benched for 30 s.",
      duration: 3.5,
      effect: "mid_rage_bait",
      params: { range: 10, bench: 30 }
    }
  },
  {
    id: 8, name: "Martim", role: "DEF", unlocked: true,
    stats: { speed: 83, shooting: 78, defense: 68, passing: 85 },
    skinColor: "#f0d0b0", hairColor: "#6b4c1e", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Pass God",
      description: "For 10 s Martim's passes are perfect. Every completed pass makes him 12% faster (up to +48%) and gives the receiver +25% speed and shot power for 5 s.",
      duration: 10,
      effect: "def_pass_god",
      params: { pass: 3, stack: 0.12, maxStacks: 4, recv: 1.25, recvTime: 5 }
    }
  },
  {
    id: 9, name: "Vinícius", role: "DEF", unlocked: true,
    stats: { speed: 94, shooting: 86, defense: 55, passing: 82 },
    skinColor: "#8b5e3c", hairColor: "#1a1a1a", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Hunt Dog",
      description: "Hunts the ball for 8 s: +35% speed, wins tackles twice as often, +30% accuracy — and his tackles are never fouls.",
      duration: 8,
      effect: "def_hunt_dog",
      params: { speed: 1.35, tackle: 2, accuracy: 1.3 }
    }
  },
  {
    id: 10, name: "Helio", role: "MID", unlocked: true,
    stats: { speed: 78, shooting: 75, defense: 74, passing: 84 },
    skinColor: "#c8935a", hairColor: "#2c2c2c", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Daqui É Caixa",
      description: "For 6 s Helio is a tank: +45% speed, can't be pushed, twice as hard to rob and +20% shot power.",
      duration: 6,
      effect: "mid_daqui_caixa",
      params: { speed: 1.45, resist: 2, kick: 1.2 }
    }
  },
  {
    id: 11, name: "Mohammed", role: "ATK", unlocked: true,
    stats: { speed: 88, shooting: 88, defense: 52, passing: 80 },
    skinColor: "#7a4f2d", hairColor: "#1a1a1a", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Meu Pezinho",
      description: "Costs half his stamina. For 6 s he's 25% faster and ANY contact from an enemy — even a clean tackle — is a foul.",
      duration: 6,
      effect: "atk_meu_pezinho",
      params: { staminaCost: 50, speed: 1.25 }
    }
  },
  {
    id: 12, name: "Breno", role: "DEF", unlocked: true,
    stats: { speed: 90, shooting: 84, defense: 50, passing: 76 },
    skinColor: "#6b3d1e", hairColor: "#1a1a1a", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Na Balisa Não",
      description: "For 10 s Breno never shoots (shots become passes), but passing, tackling and dribbling are +60%, he's 25% faster and sprints for half the stamina.",
      duration: 10,
      effect: "def_na_balisa_nao",
      params: { mult: 1.6, speed: 1.25, stamina: 0.5 }
    }
  },
  {
    id: 13, name: "Rafael", role: "MID", unlocked: true,
    stats: { speed: 85, shooting: 82, defense: 58, passing: 78 },
    skinColor: "#d4956a", hairColor: "#4a3020", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Aura",
      description: "Rafael shouts 'AURA!' — every teammate gets +15% to all stats for 10 s.",
      duration: 10,
      effect: "mid_aura",
      params: { mult: 1.15 }
    }
  },
  {
    id: 14, name: "Rogerio", role: "MID", unlocked: true,
    stats: { speed: 82, shooting: 78, defense: 76, passing: 87 },
    skinColor: "#b87c50", hairColor: "#2c1810", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Bancada",
      description: "Starts a fight with the nearest enemy (not the keeper, within 10 m): both go to the bench — Rogerio for 20 s, the enemy for 45 s.",
      duration: 0,
      effect: "mid_bancada",
      params: { range: 10, self: 20, enemy: 45 }
    }
  },
  {
    id: 15, name: "Gustavo", role: "MID", unlocked: true,
    stats: { speed: 87, shooting: 85, defense: 54, passing: 77 },
    skinColor: "#e0b090", hairColor: "#5c3d2e", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Força Total",
      description: "For 10 s: +35% shot power and +20% accuracy. Every pass he completes gives the receiver +25% power and accuracy on their next kick.",
      duration: 10,
      effect: "mid_forca_total",
      params: { kick: 1.35, accuracy: 1.2, recv: 1.25 }
    }
  },
  {
    id: 16, name: "Enzo", role: "DEF", unlocked: true,
    stats: { speed: 92, shooting: 90, defense: 48, passing: 80 },
    skinColor: "#f0c8a0", hairColor: "#8b7355", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Wall",
      description: "For 8 s enemies within 5 m of Enzo are 30% slower, and he wins the ball 20% more often.",
      duration: 8,
      effect: "def_wall",
      params: { radius: 5, slow: 0.7, tackle: 1.2 }
    }
  },
  // ── BLOCKED ───────────────────────────────────────────────
  {
    id: 17, name: "Luís", role: "ATK", unlocked: false,
    stats: { speed: 0, shooting: 0, defense: 0, passing: 0 },
    skinColor: "#555", hairColor: "#222", shirtColor: "#333",
    ultimateOverride: {
      name: "Raio",
      description: "For 6 s: +25% shot power and +35% speed.",
      duration: 6,
      effect: "atk_raio",
      params: { kick: 1.25, speed: 1.35 }
    }
  },
  {
    id: 18, name: "Miranda", role: "MID", unlocked: false,
    stats: { speed: 0, shooting: 0, defense: 0, passing: 0 },
    skinColor: "#555", hairColor: "#222", shirtColor: "#333",
    ultimateOverride: {
      name: "Canhão",
      description: "For 8 s: +45% shot power and +25% accuracy.",
      duration: 8,
      effect: "mid_canhao",
      params: { kick: 1.45, accuracy: 1.25 }
    }
  },
  {
    id: 19, name: "Leonardo Martins", role: "ATK", unlocked: false,
    stats: { speed: 0, shooting: 0, defense: 0, passing: 0 },
    skinColor: "#555", hairColor: "#222", shirtColor: "#333",
    ultimateOverride: {
      name: "Cobra",
      description: "For 6 s: 50% harder to rob and +35% speed.",
      duration: 6,
      effect: "atk_cobra",
      params: { resist: 1.5, speed: 1.35 }
    }
  },
  // Santiago can play GK or MID — each position has its own ultimate
  {
    id: 20, name: "Santiago", role: "GK", dualRole: "MID", unlocked: false,
    stats: { speed: 95, shooting: 95, defense: 60, passing: 88 },
    skinColor: "#d4956a", hairColor: "#2c1810", shirtColor: "#1a4fff",
    ultimateOverride: {
      name: "Perfect Defense",
      description: "For 10 s Santiago's catch range grows 60% (sideways and upwards) and he can hold harder shots.",
      duration: 10,
      effect: "gk_perfect_defense",
      params: { reach: 1.6, catch: 1.4 }
    },
    dualUltimateOverride: {
      name: "Perfect Player",
      description: "For 8 s: wins tackles twice as often, 50% chance to steal straight back a ball taken from him, +30% shot power and accuracy.",
      duration: 8,
      effect: "mid_perfect_player",
      params: { tackle: 2, stealBack: 0.5, mult: 1.3 }
    }
  }
];

// ── LOOKS ─────────────────────────────────────────────────
// How each player looks in 3D. Edit these to match your friends!
//   hair:   short, buzz, fade, curly, afro, long, mohawk, spiky,
//           slick, fringe, bun, bald
//   facial: none, stubble, beard, moustache
//   height: 0.94 – 1.08 (1 = 1.80 m)   build: 0.9 (slim) – 1.12 (strong)
//   boots:  boot colour           foot: 'R' or 'L' (kicking foot)
const LOOKS = {
  1:  { hair: 'short',  facial: 'stubble',   height: 1.04, build: 1.08, boots: '#ffc83d', foot: 'R' },
  2:  { hair: 'fade',   facial: 'none',      height: 1.06, build: 1.00, boots: '#2f6bff', foot: 'R' },
  3:  { hair: 'slick',  facial: 'none',      height: 1.00, build: 0.98, boots: '#f4f6ff', foot: 'R' },
  4:  { hair: 'curly',  facial: 'stubble',   height: 1.00, build: 1.00, boots: '#ff7a1a', foot: 'L' },
  5:  { hair: 'buzz',   facial: 'beard',     height: 1.02, build: 1.06, boots: '#15151a', foot: 'R' },
  6:  { hair: 'long',   facial: 'none',      height: 0.98, build: 0.95, boots: '#ffc83d', foot: 'R' },
  7:  { hair: 'fringe', facial: 'none',      height: 0.97, build: 0.94, boots: '#f4f6ff', foot: 'R' },
  8:  { hair: 'spiky',  facial: 'none',      height: 1.02, build: 1.00, boots: '#e5392b', foot: 'R' },
  9:  { hair: 'afro',   facial: 'none',      height: 1.00, build: 1.02, boots: '#3ddc84', foot: 'R' },
  10: { hair: 'bun',    facial: 'beard',     height: 1.00, build: 1.03, boots: '#15151a', foot: 'R' },
  11: { hair: 'curly',  facial: 'beard',     height: 1.03, build: 1.04, boots: '#f4f6ff', foot: 'R' },
  12: { hair: 'buzz',   facial: 'none',      height: 1.05, build: 1.10, boots: '#15151a', foot: 'R' },
  13: { hair: 'short',  facial: 'moustache', height: 0.99, build: 1.00, boots: '#2f6bff', foot: 'L' },
  14: { hair: 'mohawk', facial: 'stubble',   height: 1.00, build: 1.03, boots: '#ff4fa3', foot: 'R' },
  15: { hair: 'fringe', facial: 'stubble',   height: 1.01, build: 0.98, boots: '#2fd8ff', foot: 'L' },
  16: { hair: 'slick',  facial: 'none',      height: 1.03, build: 1.02, boots: '#f4f6ff', foot: 'R' },
  17: { hair: 'short',  facial: 'none',      height: 1.00, build: 1.00, boots: '#15151a', foot: 'R' },
  18: { hair: 'long',   facial: 'none',      height: 0.98, build: 0.96, boots: '#f4f6ff', foot: 'R' },
  19: { hair: 'spiky',  facial: 'stubble',   height: 1.01, build: 1.00, boots: '#ffc83d', foot: 'R' },
  20: { hair: 'fade',   facial: 'beard',     height: 1.04, build: 1.05, boots: '#2f6bff', foot: 'R' }
};
const DEFAULT_LOOK = { hair: 'short', facial: 'none', height: 1, build: 1, boots: '#15151a', foot: 'R' };
CHARACTERS.forEach(c => { c.look = Object.assign({}, DEFAULT_LOOK, LOOKS[c.id]); });

// Attach generated abilities to each character
CHARACTERS.forEach(c => {
  if (c.unlocked) {
    c.abilities = makeAbilities(c.role, c.ultimateOverride);
    // Dual-role characters get a second ability set for their alt position
    if (c.dualRole) {
      c.altAbilities = makeAbilities(c.dualRole, c.dualUltimateOverride);
    }
  }
});

  const api = { ROLES, ROLE_ABILITIES, CHARACTERS, makeAbilities };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Shared = Object.assign(root.Shared || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
