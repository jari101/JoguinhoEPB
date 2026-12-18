// ============================================================
// CAMELIAS FC — Athletic low-poly players
// ------------------------------------------------------------
// Every player is a little puppet made of simple shapes joined at
// real joints (hips, knees, ankles, shoulders, elbows, spine, neck).
// Each frame we work out a TARGET POSE (angles for every joint) from
// what the engine says the player is doing, then smoothly blend the
// current pose towards it. That blending is what makes the movement
// look natural instead of snapping.
//
//   const v = Humans.build(rosterInfo)   → { group, update, dispose }
//   v.update(snapshotPlayer, dt, ctx)    ← every frame
//   Humans.portrait(character)           → <img> head & shoulders
//   Humans.preview(element, character)   → rotating 3D model
//
// Axes: the model faces +z, its LEFT is +x, y is up (metres).
// Joint signs:  hip/shoulder x < 0 = swing forward,
//               knee x > 0 = bend, elbow x < 0 = bend,
//               spine/neck x > 0 = lean forward / nod.
// ============================================================
const Humans = (function () {
  'use strict';
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = t => t * t * (3 - 2 * t);
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

  // Body measurements (metres, for a 1.80 m player)
  const L_THIGH = 0.44, L_SHIN = 0.42, FOOT = 0.08;
  const HIP_H = L_THIGH + L_SHIN + FOOT;   // 0.94
  const L_UPPER = 0.29, L_FORE = 0.25;
  const SKULL = { a: 0.101, b: 0.121, c: 0.112 };  // head half-sizes (x, y, z)

  // ── KITS (refined black & blue) ───────────────────────────
  const KITS = {
    home:   { shirt: '#2d63ff', trim: '#ffffff', shorts: '#0d1640', socks: '#2d63ff', band: '#ffffff', num: '#ffffff', edge: '#0a1a66', pattern: 'pin' },
    away:   { shirt: '#d8322a', trim: '#16161c', shorts: '#16161c', socks: '#d8322a', band: '#16161c', num: '#ffffff', edge: '#4a0d0a', pattern: 'band' },
    homeGK: { shirt: '#ffc83d', trim: '#14161f', shorts: '#14161f', socks: '#ffc83d', band: '#14161f', num: '#14161f', edge: '#fff0b8', pattern: 'diag', gloves: '#f4f6ff', cuff: '#2d63ff' },
    awayGK: { shirt: '#18b892', trim: '#0b2a22', shorts: '#0b2a22', socks: '#18b892', band: '#ffffff', num: '#ffffff', edge: '#0b2a22', pattern: 'diag', gloves: '#f4f6ff', cuff: '#d8322a' },
    // The neutral keeper in one-net games: plays for nobody
    keeper: { shirt: '#b8e23a', trim: '#14161f', shorts: '#14161f', socks: '#b8e23a', band: '#14161f', num: '#14161f', edge: '#e9ffb0', pattern: 'diag', gloves: '#f4f6ff', cuff: '#14161f' }
  };
  const TEAM_RING = ['#2f6bff', '#e5392b', '#b8e23a'];

  function kitFor(team, role) {
    if (team === 2) return KITS.keeper;
    if (role === 'GK') return team === 0 ? KITS.homeGK : KITS.awayGK;
    return team === 0 ? KITS.home : KITS.away;
  }

  // Colours: our hex codes are sRGB, the renderer works in linear light.
  const col = hex => new THREE.Color(hex).convertSRGBToLinear();
  const mixHex = (a, b, t) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();

  function mat(hex, extra) {
    return new THREE.MeshStandardMaterial(Object.assign({ color: col(hex), roughness: 0.72, metalness: 0.02, flatShading: true }, extra));
  }

  // ── SHARED GEOMETRY (built once, reused by every player) ──
  const GEO = {};
  const geo = (key, make) => GEO[key] || (GEO[key] = make());
  // A limb segment that hangs DOWN from its joint (top at y = 0).
  const limb = (rt, rb, h, seg = 8) => geo(`limb${rt}|${rb}|${h}|${seg}`, () => {
    const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1);
    g.translate(0, -h / 2, 0);
    return g;
  });
  const ball = (r, w = 8, h = 6) => geo(`ball${r}|${w}|${h}`, () => new THREE.SphereGeometry(r, w, h));
  const box = (x, y, z) => geo(`box${x}|${y}|${z}`, () => new THREE.BoxGeometry(x, y, z));

  // ── MERGING (fewer draw calls = faster on slow computers) ──
  // All the little meshes attached to ONE joint (e.g. the boot and its
  // sole) are glued into a single mesh. Each vertex remembers the colour
  // of the piece it came from, so one material can draw them all.
  function mergeJoint(group, vcMat, skip) {
    const parts = group.children.filter(o => o.isMesh && !skip.includes(o.material) && !o.material.map);
    if (parts.length < 2) return;
    let count = 0;
    const list = parts.map(o => {
      o.updateMatrix();
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      g.applyMatrix4(o.matrix);
      count += g.attributes.position.count;
      return { g, c: o.material.color, shadow: o.castShadow };
    });
    const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), rgb = new Float32Array(count * 3);
    let off = 0, shadow = false;
    list.forEach(({ g, c, shadow: s }) => {
      const n = g.attributes.position.count;
      pos.set(g.attributes.position.array, off * 3);
      nor.set(g.attributes.normal.array, off * 3);
      for (let i = off; i < off + n; i++) { rgb[i * 3] = c.r; rgb[i * 3 + 1] = c.g; rgb[i * 3 + 2] = c.b; }
      off += n;
      shadow = shadow || s;
      g.dispose();
    });
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    merged.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
    const mesh = new THREE.Mesh(merged, vcMat);
    mesh.castShadow = shadow;
    parts.forEach(o => group.remove(o));
    group.add(mesh);
    return mesh;
  }

  // ── SHIRT TEXTURE (name + number on the back) ─────────────
  // The torso is a cylinder whose texture wraps around it:
  // canvas x=128 is the middle of the BACK, x=384 the middle of the FRONT.
  function shirtTexture(kit, name, number) {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = kit.shirt;
    g.fillRect(0, 0, 512, 256);
    // Pattern
    g.save();
    if (kit.pattern === 'pin') {
      g.fillStyle = 'rgba(255,255,255,0.07)';
      for (let x = 0; x < 512; x += 22) g.fillRect(x, 0, 6, 256);
    } else if (kit.pattern === 'band') {
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.fillRect(256, 80, 256, 46);               // chest band on the front
    } else {
      g.strokeStyle = 'rgba(0,0,0,0.12)';
      g.lineWidth = 10;
      for (let x = -256; x < 512; x += 40) { g.beginPath(); g.moveTo(x, 256); g.lineTo(x + 256, 0); g.stroke(); }
    }
    g.restore();
    // Side panels + collar + hem in the trim colour
    g.fillStyle = kit.trim;
    g.globalAlpha = 0.9;
    g.fillRect(0, 0, 512, 12);
    g.fillRect(0, 248, 512, 8);
    g.fillRect(250, 30, 12, 226);                 // wearer's right side seam
    g.fillRect(0, 30, 6, 226); g.fillRect(506, 30, 6, 226); // left side seam (wraps)
    g.globalAlpha = 1;

    const txt = (s, x, y, size, fill, stroke) => {
      g.font = `900 ${size}px Arial Black, Arial, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      if (stroke) { g.lineWidth = Math.max(3, size * 0.09); g.strokeStyle = stroke; g.strokeText(s, x, y); }
      g.fillStyle = fill;
      g.fillText(s, x, y);
    };
    // BACK: name arched over a big number
    const nm = String(name || '').toUpperCase();
    let size = 30;
    g.font = `900 ${size}px Arial Black, Arial, sans-serif`;
    while (size > 14 && g.measureText(nm).width > 200) { size -= 2; g.font = `900 ${size}px Arial Black, Arial, sans-serif`; }
    txt(nm, 128, 48, size, kit.num, kit.edge);
    txt(String(number), 128, 140, 112, kit.num, kit.edge);
    // FRONT: crest on the left chest, small number on the right chest
    g.save();
    g.translate(432, 62);
    g.fillStyle = '#0a1240';
    g.beginPath(); g.arc(0, 0, 17, 0, TAU); g.fill();
    g.strokeStyle = '#ffc83d'; g.lineWidth = 3; g.stroke();
    g.fillStyle = '#ffc83d';
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 4.5 : 11, a = -Math.PI / 2 + (i * Math.PI) / 5;
      g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    g.fill();
    g.restore();
    txt(String(number), 336, 62, 30, kit.num, kit.edge);
    txt('CAMELIAS', 384, 150, 26, kit.num === '#14161f' ? 'rgba(20,22,31,0.75)' : 'rgba(255,255,255,0.85)');

    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 4;
    return t;
  }

  // Floating name tag above the head
  function labelTexture(text, team) {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(5,8,22,0.72)';
    if (g.roundRect) { g.beginPath(); g.roundRect(4, 8, 248, 48, 12); g.fill(); } else g.fillRect(4, 8, 248, 48);
    g.fillStyle = TEAM_RING[team] || '#888';
    g.fillRect(14, 20, 6, 24);
    g.font = '800 28px Inter, Arial, sans-serif';
    g.textBaseline = 'middle';
    g.fillStyle = '#f4f6ff';
    let s = String(text);
    while (s.length > 3 && g.measureText(s).width > 210) s = s.slice(0, -1);
    g.fillText(s === String(text) ? s : s + '…', 30, 33);
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }

  // ── HAIR ──────────────────────────────────────────────────
  // A "cap" is the top part of a sphere sitting on the skull. Tilting
  // it backwards keeps the forehead free and covers the back of the head.
  function addHair(head, style, M) {
    const { a, b, c } = SKULL;
    const cap = (theta, t, tilt, m = M.hair) => {
      const mesh = new THREE.Mesh(geo('cap' + theta, () => new THREE.SphereGeometry(1, 12, 7, 0, TAU, 0, theta)), m);
      mesh.scale.set(a + t, b + t, c + t);
      mesh.rotation.x = tilt;
      head.add(mesh);
      return mesh;
    };
    const add = (g, m, x, y, z) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); head.add(o); return o; };
    // A point on the skull surface (for placing curls / spikes)
    const onSkull = (lat, lon, out = 0) => new THREE.Vector3(
      Math.cos(lat) * Math.sin(lon) * (a + out), Math.sin(lat) * (b + out), Math.cos(lat) * Math.cos(lon) * (c + out));

    switch (style) {
      case 'bald': break;
      case 'buzz': cap(1.6, 0.004, -0.5, M.buzz); break;
      case 'fade': cap(1.65, 0.003, -0.5, M.buzz); cap(0.95, 0.03, -0.25); break;
      case 'curly': {
        cap(1.5, 0.012, -0.45);
        for (let i = 0; i < 14; i++) {
          const lat = 0.35 + (i % 3) * 0.38, lon = (i / 14) * TAU * 1.0 + (i % 2) * 0.3;
          const p = onSkull(lat, lon, 0.012);
          if (p.z > 0.06 && p.y < 0.08) continue;               // keep the forehead clear
          add(geo('curl', () => new THREE.IcosahedronGeometry(0.034, 0)), M.hair, p.x, p.y, p.z);
        }
        add(geo('curl', () => new THREE.IcosahedronGeometry(0.034, 0)), M.hair, 0, b + 0.012, -0.01);
        break;
      }
      case 'afro': {
        cap(1.6, 0.01, -0.5);
        const o = add(ball(0.165, 10, 8), M.hair, 0, 0.055, -0.025);
        o.scale.set(1, 0.86, 0.96);
        break;
      }
      case 'long': {
        cap(1.65, 0.016, -0.42);
        add(box(0.2, 0.2, 0.045), M.hair, 0, -0.07, -c * 0.82);
        add(box(0.03, 0.17, 0.08), M.hair, a + 0.008, -0.04, -0.035);
        add(box(0.03, 0.17, 0.08), M.hair, -a - 0.008, -0.04, -0.035);
        break;
      }
      case 'mohawk': {
        cap(1.6, 0.003, -0.5, M.buzz);
        const o = add(box(0.032, 0.075, 0.21), M.hair, 0, b + 0.012, -0.012);
        o.rotation.x = -0.18;
        break;
      }
      case 'spiky': {
        cap(1.45, 0.012, -0.45);
        const up = new THREE.Vector3(0, 1, 0);
        for (let i = 0; i < 9; i++) {
          const lat = i === 0 ? 1.45 : 0.75 + (i % 2) * 0.3, lon = (i / 8) * TAU;
          const n = onSkull(lat, lon, 0).normalize();
          if (n.z > 0.55) continue;
          const p = onSkull(lat, lon, 0.02);
          const s = add(geo('spike', () => new THREE.ConeGeometry(0.028, 0.08, 4)), M.hair, p.x, p.y, p.z);
          s.quaternion.setFromUnitVectors(up, n);
        }
        break;
      }
      case 'slick': {
        cap(1.5, 0.014, -0.35);
        const q = add(ball(0.05, 8, 6), M.hair, 0, b * 0.8, c * 0.5);
        q.scale.set(1.6, 0.7, 1.15);
        break;
      }
      case 'fringe': {
        cap(1.6, 0.016, -0.28);
        const f = add(box(0.18, 0.035, 0.04), M.hair, 0, b * 0.52, c * 0.84);
        f.rotation.x = 0.45;
        break;
      }
      case 'bun': {
        cap(1.55, 0.008, -0.45);
        add(ball(0.046, 8, 6), M.hair, 0, b * 0.78, -c * 0.72);
        break;
      }
      default: cap(1.55, 0.012, -0.42);  // 'short'
    }
  }

  function addFacialHair(head, style, M) {
    const { a, b, c } = SKULL;
    // Jaw shell: lower-front part of a sphere around the chin
    const jaw = m => {
      const o = new THREE.Mesh(geo('jaw', () => new THREE.SphereGeometry(1, 10, 5, 0.2, Math.PI - 0.4, 1.75, 1.05)), m);
      o.scale.set(a + 0.011, b + 0.01, c + 0.012);
      head.add(o);
    };
    const tache = () => {
      const o = new THREE.Mesh(box(0.056, 0.012, 0.016), M.hair);
      o.position.set(0, -0.034, surfZ(0, -0.034) + 0.004);
      head.add(o);
    };
    if (style === 'beard') { jaw(M.hair); tache(); }
    else if (style === 'stubble') jaw(M.stubble);
    else if (style === 'moustache') tache();
  }

  // z of the skull surface in front of (x, y)
  function surfZ(x, y) {
    const { a, b, c } = SKULL;
    return c * Math.sqrt(Math.max(0, 1 - (x / a) ** 2 - (y / b) ** 2));
  }

  function addFace(head, M) {
    const put = (g, m, x, y, dz = 0) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, surfZ(x, y) + dz);
      head.add(o);
      return o;
    };
    for (const s of [1, -1]) {
      put(box(0.021, 0.014, 0.01), M.eye, s * 0.037, 0.008, -0.001);
      const brow = put(box(0.036, 0.009, 0.012), M.brow, s * 0.038, 0.037, -0.002);
      brow.rotation.z = -s * 0.12;
      const ear = new THREE.Mesh(ball(0.026, 6, 4), M.skin);
      ear.scale.set(0.45, 1, 0.75);
      ear.position.set(s * SKULL.a, -0.006, -0.008);
      head.add(ear);
    }
    const nose = put(box(0.022, 0.038, 0.026), M.skinDark, 0, -0.012, 0.002);
    nose.rotation.x = -0.18;
    put(box(0.036, 0.007, 0.008), M.mouth, 0, -0.054, -0.001);
  }

  // ── ABILITY EFFECT TEXTURES (shared) ──────────────────────
  let pillarTex = null;
  function getPillarTex() {
    if (pillarTex) return pillarTex;
    const c = document.createElement('canvas');
    c.width = 4; c.height = 128;
    const g = c.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 0, 128);
    gr.addColorStop(0, 'rgba(255,255,255,0)');
    gr.addColorStop(0.6, 'rgba(255,255,255,0.35)');
    gr.addColorStop(1, 'rgba(255,255,255,0.9)');
    g.fillStyle = gr; g.fillRect(0, 0, 4, 128);
    pillarTex = new THREE.CanvasTexture(c);
    return pillarTex;
  }
  const FX_COL = { ult: '#ffc83d', sp: '#4d8bff', taunt: '#ff3b30', lock: '#a259ff' };

  // ── BUILD ONE PLAYER ──────────────────────────────────────
  // info = roster entry { id, team, role, charId, name, nick, human }
  // opts = { bare: true } for portraits (no ring / name tag)
  function build(info, opts = {}) {
    const ch = Shared.Engine.charById(info.charId) || {};
    const look = ch.look || { hair: 'short', facial: 'none', height: 1, build: 1, boots: '#15151a', foot: 'R' };
    const kit = kitFor(info.team, info.role);
    const isGK = info.role === 'GK';
    const skinHex = ch.skinColor || '#d4956a';
    const hairHex = ch.hairColor || '#1a1a1a';
    const bw = look.build || 1;
    const thick = 0.92 + 0.08 * bw;

    const shirtTex = shirtTexture(kit, info.name || ch.name || '', ch.id || info.id);
    const M = {
      skin: mat(skinHex),
      skinDark: mat(mixHex(skinHex, '#000000', 0.12)),
      hair: mat(hairHex, { roughness: 0.9 }),
      buzz: mat(mixHex(hairHex, skinHex, 0.35), { roughness: 0.95 }),
      stubble: mat(hairHex, { transparent: true, opacity: 0.26, roughness: 1, depthWrite: false }),
      brow: mat(mixHex(hairHex, '#000000', 0.2)),
      eye: mat('#140e0b', { roughness: 0.3 }),
      mouth: mat(mixHex(skinHex, '#5a1a18', 0.55)),
      torso: new THREE.MeshStandardMaterial({ map: shirtTex, roughness: 0.68, metalness: 0.02, flatShading: true }),
      shirt: mat(kit.shirt, { roughness: 0.68 }),
      trim: mat(kit.trim),
      shorts: mat(kit.shorts, { roughness: 0.65 }),
      socks: mat(kit.socks, { roughness: 0.8 }),
      band: mat(kit.band),
      boots: mat(look.boots, { roughness: 0.35, metalness: 0.15 }),
      sole: mat('#e9ecf5'),
      gloves: mat(kit.gloves || '#f4f6ff', { roughness: 0.5 }),
      cuff: mat(kit.cuff || kit.trim),
      vc: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.03, flatShading: true })
    };

    const group = new THREE.Group();      // added to the scene
    const root = new THREE.Group();       // feet on the ground, turns with facing
    root.scale.setScalar(look.height || 1);
    group.add(root);

    const mesh = (g, m, parent, x = 0, y = 0, z = 0, shadow = true) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, z);
      o.castShadow = shadow;
      parent.add(o);
      return o;
    };
    const joint = (parent, x, y, z, order) => {
      const j = new THREE.Group();
      j.position.set(x, y, z);
      if (order) j.rotation.order = order;
      parent.add(j);
      return j;
    };

    // Body → pelvis → (legs, spine → (arms, neck → head))
    const body = joint(root, 0, HIP_H, 0);
    const pelvis = joint(body, 0, 0, 0);
    const shorts = mesh(geo('hips', () => new THREE.CylinderGeometry(0.17, 0.165, 0.22, 10)), M.shorts, pelvis, 0, 0.035, 0);
    shorts.scale.set(bw, 1, 0.68 * bw);

    const spine = joint(pelvis, 0, 0.06, 0);
    const torso = mesh(geo('torso', () => {
      const g = new THREE.CylinderGeometry(0.2, 0.155, 0.5, 10, 2, false, Math.PI / 2, TAU);
      g.translate(0, 0.25, 0);
      return g;
    }), M.torso, spine);
    torso.scale.set(bw, 1, 0.62 * (0.95 + 0.05 * bw));
    const collar = mesh(geo('collar', () => new THREE.TorusGeometry(0.056, 0.014, 5, 12)), M.trim, spine, 0, 0.5, 0, false);
    collar.rotation.x = Math.PI / 2;

    // Arms
    const shX = 0.205 * bw;
    const arm = side => {
      const sh = joint(spine, side * shX, 0.45, -0.005);
      mesh(ball(0.072, 8, 6), M.shirt, sh);
      mesh(limb(0.068, 0.06, 0.14), M.shirt, sh).scale.set(thick, 1, thick);
      mesh(limb(0.052, 0.042, L_UPPER), isGK ? M.shirt : M.skin, sh).scale.set(thick, 1, thick);
      const el = joint(sh, 0, -L_UPPER, 0);
      mesh(ball(0.043, 6, 5), isGK ? M.shirt : M.skin, el, 0, 0, 0, false);
      mesh(limb(0.043, 0.032, L_FORE), isGK ? M.shirt : M.skin, el).scale.set(thick, 1, thick);
      const hand = joint(el, 0, -L_FORE, 0);
      if (isGK) {
        mesh(box(0.06, 0.035, 0.06), M.cuff, hand, 0, -0.01, 0, false);
        mesh(box(0.085, 0.125, 0.05), M.gloves, hand, 0, -0.075, 0.005);
      } else {
        mesh(box(0.058, 0.092, 0.034), M.skin, hand, 0, -0.046, 0);
      }
      return { sh, el, hand };
    };
    const armL = arm(1), armR = arm(-1);

    // Neck & head
    const neck = joint(spine, 0, 0.5, 0, 'YXZ');
    mesh(geo('neck', () => { const g = new THREE.CylinderGeometry(0.048, 0.054, 0.12, 8); g.translate(0, 0.05, 0); return g; }), M.skin, neck);
    const head = joint(neck, 0, 0.17, 0.012);
    const skull = mesh(ball(0.112, 10, 8), M.skin, head);
    skull.scale.set(SKULL.a / 0.112, SKULL.b / 0.112, SKULL.c / 0.112);
    addFace(head, M);
    addHair(head, look.hair, M);
    addFacialHair(head, look.facial, M);

    // Legs
    const leg = side => {
      const hip = joint(pelvis, side * 0.095 * bw, 0, 0);
      mesh(limb(0.088, 0.082, 0.2), M.shorts, hip).scale.set(thick, 1, thick);
      mesh(limb(0.074, 0.056, L_THIGH), M.skin, hip).scale.set(thick, 1, thick);
      const knee = joint(hip, 0, -L_THIGH, 0);
      mesh(ball(0.056, 6, 5), M.skin, knee, 0, 0, 0, false);
      mesh(limb(0.06, 0.059, 0.05), M.band, knee, 0, -0.03, 0, false);
      mesh(limb(0.058, 0.04, 0.37), M.socks, knee, 0, -0.05, 0).scale.set(thick, 1, thick);
      const ank = joint(knee, 0, -L_SHIN, 0);
      mesh(box(0.095, 0.075, 0.25), M.boots, ank, 0, -0.035, 0.05);
      mesh(box(0.1, 0.018, 0.26), M.sole, ank, 0, -0.071, 0.05, false);
      return { hip, knee, ank };
    };
    const legL = leg(1), legR = leg(-1);

    // Glue the small pieces on each joint together (see mergeJoint)
    const ownGeo = [];
    [pelvis, spine, neck, head, armL.sh, armL.el, armL.hand, armR.sh, armR.el, armR.hand,
      legL.hip, legL.knee, legL.ank, legR.hip, legR.knee, legR.ank].forEach(j => {
      const m = mergeJoint(j, M.vc, [M.stubble]);
      if (m) ownGeo.push(m.geometry);
    });

    // Ground ring + name tag
    let ring = null, label = null;
    if (!opts.bare) {
      ring = new THREE.Mesh(
        geo('ring', () => new THREE.RingGeometry(0.4, 0.48, 32)),
        new THREE.MeshBasicMaterial({ color: col(TEAM_RING[info.team] || '#888'), transparent: true, opacity: 0.4, depthWrite: false })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.renderOrder = 1;
      group.add(ring);
      const tag = info.human && info.nick ? info.nick : (info.name || ch.name || '');
      label = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTexture(tag, info.team), transparent: true, depthWrite: false }));
      label.scale.set(0.72, 0.18, 1);
      label.renderOrder = 2;
      group.add(label);
    }

    // Ability effects: glowing ring, light pillar (ultimate), Wall circle
    let aura = null, pillar = null, wallRing = null;
    if (!opts.bare) {
      const add = { transparent: true, depthWrite: false, side: THREE.DoubleSide };
      aura = new THREE.Mesh(geo('aura', () => new THREE.RingGeometry(0.5, 0.95, 40)), new THREE.MeshBasicMaterial(Object.assign({ opacity: 0.7 }, add)));
      aura.rotation.x = -Math.PI / 2;
      aura.visible = false;
      group.add(aura);
      pillar = new THREE.Mesh(geo('pillar', () => { const g = new THREE.CylinderGeometry(0.55, 0.62, 2.4, 24, 1, true); g.translate(0, 1.2, 0); return g; }),
        new THREE.MeshBasicMaterial(Object.assign({ map: getPillarTex(), color: col(FX_COL.ult), opacity: 0.55 }, add)));
      pillar.visible = false;
      group.add(pillar);
      wallRing = new THREE.Mesh(geo('wallRing', () => new THREE.RingGeometry(4.75, 5, 72)), new THREE.MeshBasicMaterial(Object.assign({ color: col('#4d8bff'), opacity: 0.55 }, add)));
      wallRing.rotation.x = -Math.PI / 2;
      wallRing.visible = false;
      group.add(wallRing);
    }

    // ── POSE STATE ──
    const KEYS = ['bodyY', 'bodyOz', 'bodyX', 'bodyZ', 'pelY', 'spX', 'spY', 'spZ', 'nkX', 'nkY',
      'hipLx', 'hipLz', 'hipRx', 'hipRz', 'kneeL', 'kneeR', 'ankL', 'ankR',
      'shLx', 'shLz', 'shRx', 'shRz', 'elL', 'elR'];
    const T = {}, C = {};
    KEYS.forEach(k => { T[k] = 0; C[k] = 0; });
    C.bodyY = HIP_H;
    const st = { face: 0, anim: '', t: 0, lastT: 0, phase: Math.random(), bob: 0, auto: true, first: true };
    const seed = (info.id || 0) * 1.7 + (ch.id || 0);
    const rightFooted = look.foot !== 'L';
    // Helpers to write "kicking side" / "other side" values
    const KL = rightFooted ? 'R' : 'L', OL = rightFooted ? 'L' : 'R';
    const sideSign = rightFooted ? 1 : -1;

    function neutral() {
      for (const k of KEYS) T[k] = 0;
      T.bodyY = HIP_H;
      T.shLz = 0.12; T.shRz = -0.12;
      T.elL = T.elR = -0.2;
      T.kneeL = T.kneeR = 0.08;
      st.bob = 0;
      st.auto = true;
    }

    function poseIdle(s, ctx) {
      const br = Math.sin((ctx.clock || 0) * 2.1 + seed) * 0.016;
      T.spX = 0.05 + br; T.nkX = -0.03;
      T.hipLx = T.hipRx = -0.1; T.kneeL = T.kneeR = 0.17;
      T.hipLz = 0.065; T.hipRz = -0.065;
      T.shLz = 0.13 + br; T.shRz = -0.13 - br; T.shLx = T.shRx = 0.03; T.elL = T.elR = -0.3;
      // Goalkeeper "ready" stance when the ball is close
      const b = ctx.snap && ctx.snap.ball;
      if (isGK && b && Math.hypot(b.x - s.x, b.z - s.z) < 16) {
        T.hipLx = T.hipRx = -0.55; T.kneeL = T.kneeR = 0.95;
        T.hipLz = 0.2; T.hipRz = -0.2;
        T.spX = 0.42; T.nkX = -0.38;
        T.shLx = T.shRx = -0.55; T.shLz = 0.48; T.shRz = -0.48; T.elL = T.elR = -0.7;
      }
      T.ankL = -(T.hipLx + T.kneeL); T.ankR = -(T.hipRx + T.kneeR);  // feet flat
    }

    function poseRun(sp, fwd, side, dt) {
      st.phase += dt * (1.1 + sp * 0.2);
      const t = st.phase * TAU, s1 = Math.sin(t), c1 = Math.cos(t);
      const amp = clamp(sp * 0.125, 0.22, 0.95);
      // Hips turn towards where we run; chest keeps facing forwards.
      let ang = Math.atan2(side, fwd), dir = 1;
      if (Math.abs(ang) > 1.95) { dir = -1; ang = wrap(ang - Math.PI); }   // running backwards
      T.pelY = clamp(ang, -1, 1);
      T.spY = -T.pelY * 0.85 + s1 * 0.12 * amp;
      const a1 = amp * dir;
      T.hipLx = -s1 * a1 - 0.1 * amp;
      T.hipRx = s1 * a1 - 0.1 * amp;
      T.kneeL = 0.12 + Math.max(0, c1) * amp * 1.7;
      T.kneeR = 0.12 + Math.max(0, -c1) * amp * 1.7;
      T.ankL = -(T.hipLx + T.kneeL) * 0.5 + Math.max(0, c1) * 0.3;
      T.ankR = -(T.hipRx + T.kneeR) * 0.5 + Math.max(0, -c1) * 0.3;
      T.hipLz = 0.03; T.hipRz = -0.03;
      T.shLx = s1 * a1 * 0.95; T.shRx = -s1 * a1 * 0.95;
      T.shLz = 0.12; T.shRz = -0.12;
      T.elL = T.elR = -(0.5 + amp * 0.95);
      T.spX = dir > 0 ? 0.04 + sp * 0.03 : -0.04;
      T.nkX = -T.spX * 0.6;
      st.bob = Math.abs(s1) * 0.05 * amp - 0.012 * amp;
    }

    function poseAir(s) {
      const up = s.vy > 0.5;
      T.hipLx = up ? -0.75 : -0.3; T.kneeL = up ? 1.1 : 0.45;
      T.hipRx = up ? -0.2 : -0.05; T.kneeR = up ? 0.55 : 0.25;
      T.ankL = T.ankR = 0.35;
      T.shLx = T.shRx = up ? -2.1 : -1.1; T.shLz = 0.4; T.shRz = -0.4; T.elL = T.elR = -0.35;
      T.spX = 0.05;
      st.auto = false;
      T.bodyY = HIP_H;
    }

    // Shot (pw = 1), pass (pw ≈ 0.6), volley (pw = 1.25)
    function poseKick(t, pw, volley) {
      let hip, knee, ank, tw;
      if (t < 0.06) { const u = t / 0.06; hip = lerp(0.3, 0.8 * pw, u); knee = lerp(0.6, 1.5 * Math.min(pw, 1), u); ank = 0.2; tw = -0.3 * u; }
      else if (t < 0.15) { const u = ease((t - 0.06) / 0.09); hip = lerp(0.8 * pw, -1.2 * pw, u); knee = lerp(1.5 * Math.min(pw, 1), 0.08, u); ank = 0.55; tw = lerp(-0.3, 0.3, u); }
      else { const u = Math.min(1, (t - 0.15) / 0.25); hip = lerp(-1.2 * pw, -0.2, u * u); knee = lerp(0.08, 0.3, u); ank = 0.4; tw = 0.3 * (1 - u); }
      T['hip' + KL + 'x'] = hip; T['knee' + KL] = knee; T['ank' + KL] = ank;
      T['hip' + OL + 'x'] = -0.15; T['knee' + OL] = 0.32; T['ank' + OL] = -0.17;
      if (pw < 0.9) T['hip' + KL + 'z'] = 0.22 * sideSign;           // inside of the foot
      // Opposite arm out for balance, same-side arm back
      T['sh' + OL + 'z'] = OL === 'L' ? 1.0 : -1.0;
      T['sh' + OL + 'x'] = -0.5; T['el' + OL] = -0.3;
      T['sh' + KL + 'x'] = 0.5; T['sh' + KL + 'z'] = KL === 'L' ? 0.5 : -0.5; T['el' + KL] = -0.4;
      T.spY = tw * sideSign;
      T.spX = t > 0.15 ? -0.08 : 0.1;
      if (volley) {
        T.spX = -0.32;
        T.shLz = 1.25; T.shRz = -1.25; T.shLx = T.shRx = -0.3;
      }
      st.bob = 0;
    }

    function poseHeader(t) {
      T.spX = t < 0.12 ? -0.3 * (t / 0.12)
        : t < 0.28 ? lerp(-0.3, 0.48, ease((t - 0.12) / 0.16))
          : 0.48 * Math.max(0, 1 - (t - 0.28) / 0.17);
      T.nkX = T.spX * 0.8;
      T.shLz = 0.9; T.shRz = -0.9; T.shLx = T.shRx = -0.55; T.elL = T.elR = -0.5;
    }

    function poseHold() {
      T.shLx = T.shRx = -1.0; T.shLz = -0.22; T.shRz = 0.22; T.elL = T.elR = -1.3;
    }

    function poseCelebrate(clock) {
      const v = (ch.id || info.id || 0) % 4;
      if (v === 0) {        // both arms up, pumping
        T.shLx = T.shRx = -2.8 + Math.sin(clock * 9) * 0.25; T.shLz = 0.35; T.shRz = -0.35; T.elL = T.elR = -0.2;
      } else if (v === 1) { // aeroplane
        T.shLz = 1.45; T.shRz = -1.45; T.shLx = T.shRx = 0.1; T.elL = T.elR = 0; T.spZ = Math.sin(clock * 3) * 0.25;
      } else if (v === 2) { // fist pump
        T.shRx = -1.5 + Math.sin(clock * 10) * 0.45; T.shRz = -0.25; T.elR = -1.9;
        T.shLz = 0.55; T.shLx = 0.2; T.elL = -0.5;
      } else {              // "I can't hear you!" — hands to ears
        T.shLx = T.shRx = -0.9; T.shLz = 1.3; T.shRz = -1.3; T.elL = T.elR = -2.3; T.spX = -0.12;
      }
      st.bob += Math.abs(Math.sin(clock * 6 + seed)) * 0.06;
    }

    function poseFall(t) {
      const u = t < 0.22 ? ease(t / 0.22) : Math.max(0, 1 - (t - 0.22) / 0.58);
      T.bodyX = 0.42 * u;
      T.hipLx -= 0.42 * u + 0.2 * u; T.hipRx -= 0.42 * u;
      T.kneeL += 0.5 * u; T.kneeR += 0.25 * u;
      T.spX += 0.25 * u;
      T.shLx = T.shRx = -1.25 * u; T.shLz = 0.5; T.shRz = -0.5; T.elL = T.elR = -0.3;
    }

    function poseSlide(t) {
      const u = Math.min(1, t / 0.12);
      st.auto = false;
      T.bodyX = -1.1 * u;
      T.bodyY = lerp(HIP_H, 0.3, u);
      T['hip' + KL + 'x'] = -0.25; T['knee' + KL] = 0.05; T['ank' + KL] = 0.45;
      T['hip' + OL + 'x'] = 0.45; T['knee' + OL] = 1.6; T['ank' + OL] = 0;
      T.spX = 0.45 * u; T.nkX = 0.35;
      T['sh' + KL + 'x'] = -1.1; T['sh' + KL + 'z'] = KL === 'L' ? 0.4 : -0.4; T['el' + KL] = -0.6;
      T['sh' + OL + 'x'] = 0.55; T['sh' + OL + 'z'] = OL === 'L' ? 0.9 : -0.9; T['el' + OL] = -0.1;
    }

    function poseDive(t, s) {
      const u = Math.min(1, t / 0.2);
      const side = s.diveSide || 1;          // +1 = diving to his left (+x)
      st.auto = false;
      T.bodyZ = -side * 1.4 * u;
      T.bodyY = s.y > 0.04 || t < 0.25 ? 0.8 : 0.27;
      T.shLx = T.shRx = -2.95; T.shLz = 0.2; T.shRz = -0.2; T.elL = T.elR = -0.1;
      T.hipLx = T.hipRx = -0.12; T.kneeL = 0.25; T.kneeR = 0.1; T.hipLz = 0.12; T.hipRz = -0.12;
      T.spZ = -side * 0.1;
    }

    function poseBench() {
      st.auto = false;
      T.bodyY = 0.5; T.bodyOz = -0.42;
      T.hipLx = T.hipRx = -1.45; T.kneeL = T.kneeR = 1.45; T.ankL = T.ankR = 0;
      T.hipLz = 0.1; T.hipRz = -0.1;
      T.spX = 0.18; T.nkX = -0.12;
      T.shLx = T.shRx = -0.55; T.shLz = 0.05; T.shRz = -0.05; T.elL = T.elR = -0.85;
    }

    // Holding a charged shot: leg drawn back
    function poseCharge(c) {
      const u = Math.min(1, c * 2.2);
      T['hip' + KL + 'x'] = lerp(T['hip' + KL + 'x'], 0.6, u);
      T['knee' + KL] = lerp(T['knee' + KL], 1.3, u);
      T['sh' + OL + 'z'] = (OL === 'L' ? 1 : -1) * 0.85 * u;
      T['sh' + OL + 'x'] = -0.35 * u;
      T.spY += -0.28 * u * sideSign;
    }

    // Height of the hip above the sole for one leg
    const legV = (hx, hz, k) => Math.cos(hz) * (L_THIGH * Math.cos(hx) + L_SHIN * Math.cos(hx + k) + FOOT * Math.cos(hx + k) * 0.9);

    function apply() {
      body.position.set(0, C.bodyY + st.bob, C.bodyOz);
      body.rotation.set(C.bodyX, 0, C.bodyZ);
      pelvis.rotation.y = C.pelY;
      spine.rotation.set(C.spX, C.spY, C.spZ);
      neck.rotation.set(C.nkX, C.nkY, 0);
      legL.hip.rotation.set(C.hipLx, 0, C.hipLz);
      legR.hip.rotation.set(C.hipRx, 0, C.hipRz);
      legL.knee.rotation.x = C.kneeL; legR.knee.rotation.x = C.kneeR;
      legL.ank.rotation.x = C.ankL; legR.ank.rotation.x = C.ankR;
      armL.sh.rotation.set(C.shLx, 0, C.shLz);
      armR.sh.rotation.set(C.shRx, 0, C.shRz);
      armL.el.rotation.x = C.elL; armR.el.rotation.x = C.elR;
    }

    // ── PER-FRAME UPDATE ──
    // s = snapshot player; ctx = { clock, isLocal, snap, camPos, firstPerson, charging }
    function update(s, dt, ctx = {}) {
      dt = Math.min(dt || 0, 0.1);
      root.position.set(s.x, s.y, s.z);
      const benched = s.anim === 'bench';
      const face = benched ? (s.benchFace || 0) : s.facing;   // on a bench: facing out from it
      if (st.first) { st.face = face; }
      st.face += wrap(face - st.face) * (1 - Math.exp(-18 * dt));
      st.face = wrap(st.face);
      root.rotation.y = st.face;

      // Animation clock (re-syncs with the engine, keeps running smoothly between snapshots)
      if (s.anim !== st.anim || s.animT < st.lastT - 0.05) { st.anim = s.anim; st.t = s.animT || 0; }
      else { st.t += dt; if (Math.abs(st.t - (s.animT || 0)) > 0.2) st.t = s.animT || 0; }
      st.lastT = s.animT || 0;

      const sp = Math.hypot(s.vx, s.vz);
      const sf = Math.sin(st.face), cf = Math.cos(st.face);
      const fwd = s.vx * sf + s.vz * cf, side = s.vx * cf - s.vz * sf;
      const grounded = s.y < 0.03;
      const A = s.anim, t = st.t;
      let rate = 14;

      neutral();
      if (benched) { poseBench(); rate = 8; }
      else if (A === 'slide' || s.state === 'slide') { poseSlide(t); rate = 18; }
      else if (A === 'dive' || s.state === 'dive') { poseDive(t, s); rate = 14; }
      else {
        if (!grounded && A !== 'fall') poseAir(s);
        else if (sp > 0.35) poseRun(sp, fwd, side, dt);
        else poseIdle(s, ctx);
        switch (A) {
          case 'kick': poseKick(t, 1, false); rate = 30; break;
          case 'pass': poseKick(t, 0.6, false); rate = 28; break;
          case 'volley': poseKick(t, 1.25, true); rate = 28; break;
          case 'header': poseHeader(t); rate = 26; break;
          case 'hold': poseHold(); break;
          case 'celebrate': poseCelebrate(ctx.clock || 0); break;
          case 'fall': poseFall(t); rate = 16; break;
        }
        if (ctx.charging && A !== 'kick') poseCharge(ctx.charging);
      }

      // Look at the ball
      const b = ctx.snap && ctx.snap.ball;
      if (b && A !== 'dive' && A !== 'slide') {
        const dx = b.x - s.x, dz = b.z - s.z, d = Math.hypot(dx, dz);
        if (d > 0.6) {
          const rel = wrap(Math.atan2(dx, dz) - st.face);
          T.nkY = clamp(rel - (T.pelY + T.spY), -1.05, 1.05) * 0.85;
          T.nkX += clamp(((1.5 - b.y) / Math.max(d, 1.5)) * 0.45, -0.35, 0.35);
        }
      }

      // Blend current pose → target pose
      const k = st.first ? 1 : 1 - Math.exp(-rate * dt);
      for (const key of KEYS) if (key !== 'bodyY') C[key] += (T[key] - C[key]) * k;
      // Feet stay on the ground: hip height comes from the (blended) leg angles
      const wantY = st.auto && grounded
        ? Math.max(legV(C.hipLx, C.hipLz, C.kneeL), legV(C.hipRx, C.hipRz, C.kneeR))
        : T.bodyY;
      C.bodyY += (wantY - C.bodyY) * (st.first ? 1 : 1 - Math.exp(-(st.auto ? 30 : rate) * dt));
      st.first = false;
      apply();

      head.visible = !ctx.firstPerson;

      // Ghost (Fantasma) and other see-through effects
      const alphaNow = ctx.alpha !== undefined ? ctx.alpha : 1;
      setAlpha(alphaNow);
      const hidden = alphaNow < 0.3;

      // Ability effects
      const fx = s.fx || [];
      if (aura) {
        const c = fx.includes('taunted') ? FX_COL.taunt : fx.includes('ultOn') ? FX_COL.ult
          : fx.includes('spOn') ? FX_COL.sp : fx.includes('abilityLock') ? FX_COL.lock : null;
        aura.visible = !!c && !hidden && !benched;
        if (aura.visible) {
          aura.material.color.copy(col(c));
          aura.position.set(s.x, 0.02, s.z);
          aura.scale.setScalar(1 + Math.sin((ctx.clock || 0) * 6) * 0.1);
          aura.material.opacity = c === FX_COL.lock ? 0.4 : 0.62;
        }
        pillar.visible = fx.includes('ultOn') && !hidden && !benched;
        if (pillar.visible) {
          pillar.position.set(s.x, 0, s.z);
          pillar.material.opacity = 0.26 + Math.sin((ctx.clock || 0) * 4) * 0.08;
          pillar.rotation.y += dt * 1.5;
        }
        wallRing.visible = fx.includes('wallAura') && !benched;
        if (wallRing.visible) {
          wallRing.position.set(s.x, 0.025, s.z);
          wallRing.material.opacity = 0.45 + Math.sin((ctx.clock || 0) * 3) * 0.12;
        }
      }

      // Ring & name tag
      if (ring) {
        ring.visible = !benched && !hidden && !ctx.noRing;
        ring.position.set(s.x, 0.016, s.z);
        if (ctx.isLocal) {
          ring.material.color.copy(col('#ffc83d'));
          ring.material.opacity = 0.75 + Math.sin((ctx.clock || 0) * 5) * 0.15;
        } else {
          const owner = b && b.owner === s.id;
          ring.material.opacity = owner ? 0.75 : 0.38;
        }
      }
      if (label) {
        const h = look.height || 1;
        label.position.set(s.x, s.y + 2.12 * h, s.z);
        let a = 0.92;
        if (ctx.camPos) {
          const d = ctx.camPos.distanceTo(label.position);
          a = clamp((d - 6) / 4, 0, 0.9);
        }
        label.material.opacity = a;
        label.visible = !ctx.isLocal && !benched && !hidden && a > 0.02;
      }
    }

    // Snap straight into a resting pose (used for portraits)
    function settle(anim = 'idle') {
      st.first = true;
      update({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, facing: 0, anim, animT: 0, sentOff: 0, state: 'normal' }, 0.016, { clock: 0 });
    }

    // Fade the whole player (used by abilities in phase 4)
    let alpha = 1;
    function setAlpha(a) {
      if (Math.abs(a - alpha) < 0.01) return;
      alpha = a;
      Object.values(M).forEach(m => {
        if (m === M.stubble) { m.opacity = 0.26 * a; return; }
        m.transparent = a < 0.99;
        m.opacity = a;
        m.depthWrite = a > 0.6;
        m.needsUpdate = true;
      });
    }

    // Dark silhouette for locked characters
    function silhouette() {
      Object.values(M).forEach(m => {
        m.map = null;
        m.vertexColors = false;
        m.color.copy(col('#10173d'));
        m.emissive && m.emissive.copy(col('#050816'));
        m.needsUpdate = true;
      });
    }

    function dispose() {
      Object.values(M).forEach(m => { if (m.map) m.map.dispose(); m.dispose(); });
      shirtTex.dispose();
      ownGeo.forEach(g => g.dispose());
      if (ring) ring.material.dispose();
      if (label) { label.material.map.dispose(); label.material.dispose(); }
      if (aura) { aura.material.dispose(); pillar.material.dispose(); wallRing.material.dispose(); }
    }

    return { group, root, head, update, settle, setAlpha, silhouette, dispose, look };
  }

  // ── PORTRAITS (character select cards) ─────────────────────
  let stage = null;
  function portraitStage() {
    if (stage) return stage;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(184, 184, false);
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    addStudioLights(scene);
    const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 30);
    stage = { renderer, scene, camera };
    return stage;
  }

  function addStudioLights(scene) {
    scene.add(new THREE.HemisphereLight(0xcfdcff, 0x1c2440, 0.85));
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(1.6, 3, 2.6);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x5b8cff, 1.3);
    rim.position.set(-2.2, 2.2, -2.6);
    scene.add(rim);
  }

  const portraitCache = {};
  // team: which kit to wear in the picture (0 = blue, 1 = red)
  function portrait(c, team = 0) {
    const key = c.id + ':' + team;
    try {
      if (!portraitCache[key]) {
        const P = portraitStage();
        const v = build({ id: 0, team, role: c.role, charId: c.id, name: c.name }, { bare: true });
        v.settle();
        v.root.rotation.y = 0.32;
        P.scene.add(v.group);
        const h = (c.look && c.look.height) || 1;
        P.camera.position.set(0.05, 1.62 * h, 1.2);
        P.camera.lookAt(0, 1.53 * h, 0);
        P.renderer.render(P.scene, P.camera);
        portraitCache[key] = P.renderer.domElement.toDataURL('image/png');
        P.scene.remove(v.group);
        v.dispose();
      }
      const img = new Image();
      img.src = portraitCache[key];
      img.alt = c.name;
      img.draggable = false;
      return img;
    } catch (e) {
      return null;   // no WebGL → the UI falls back to a 2D drawing
    }
  }

  // ── ROTATING PREVIEW (character details panel) ─────────────
  let pv = null;
  function preview(el, c) {
    try {
      if (!pv) {
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.outputEncoding = THREE.sRGBEncoding;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.setClearColor(0x000000, 0);
        const scene = new THREE.Scene();
        addStudioLights(scene);
        const disc = new THREE.Mesh(new THREE.CircleGeometry(0.75, 40), new THREE.MeshBasicMaterial({ color: col('#0d1a4d'), transparent: true, opacity: 0.85 }));
        disc.rotation.x = -Math.PI / 2;
        scene.add(disc);
        const glow = new THREE.Mesh(new THREE.RingGeometry(0.72, 0.78, 48), new THREE.MeshBasicMaterial({ color: col('#2f6bff'), transparent: true, opacity: 0.8 }));
        glow.rotation.x = -Math.PI / 2;
        glow.position.y = 0.002;
        scene.add(glow);
        const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 30);
        pv = { renderer, scene, camera, model: null, charId: null, running: false, t: 0, last: 0 };
      }
      if (pv.renderer.domElement.parentNode !== el) el.appendChild(pv.renderer.domElement);
      if (pv.charId !== c.id) {
        if (pv.model) { pv.scene.remove(pv.model.group); pv.model.dispose(); }
        pv.model = build({ id: 0, team: 0, role: c.role, charId: c.id, name: c.name }, { bare: true });
        if (!c.unlocked) pv.model.silhouette();
        pv.model.settle();
        pv.scene.add(pv.model.group);
        pv.charId = c.id;
        pv.t = 0;
      }
      if (!pv.running) { pv.running = true; pv.last = performance.now(); requestAnimationFrame(previewLoop); }
    } catch (e) { /* no WebGL: nothing to show */ }
  }

  function previewLoop(now) {
    const canvas = pv.renderer.domElement;
    // Stop when the panel is hidden or gone
    if (!canvas.isConnected || canvas.parentNode.offsetParent === null) { pv.running = false; return; }
    requestAnimationFrame(previewLoop);
    const dt = Math.min(0.05, (now - pv.last) / 1000);
    pv.last = now;
    pv.t += dt;
    const w = canvas.parentNode.clientWidth, h = canvas.parentNode.clientHeight;
    if (w > 0 && h > 0 && (canvas.width !== Math.round(w * pv.renderer.getPixelRatio()) || canvas.height !== Math.round(h * pv.renderer.getPixelRatio()))) {
      pv.renderer.setSize(w, h, false);
      pv.camera.aspect = w / h;
      pv.camera.updateProjectionMatrix();
    }
    // Cycle: stand for a while, then celebrate
    const cyc = pv.t % 7;
    const anim = cyc > 5 ? 'celebrate' : 'idle';
    pv.model.update({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, facing: 0, anim, animT: cyc > 5 ? cyc - 5 : cyc, sentOff: 0, state: 'normal' },
      dt, { clock: pv.t });
    pv.model.root.rotation.y = 0.5 + Math.sin(pv.t * 0.45) * 0.75;
    const ht = (pv.model.look && pv.model.look.height) || 1;
    pv.camera.position.set(0, 1.05 * ht, 3.9);
    pv.camera.lookAt(0, 0.93 * ht, 0);
    pv.renderer.render(pv.scene, pv.camera);
  }

  return { build, portrait, preview, kitFor, KITS };
})();
