// ============================================================
// CAMELIAS FC — The venue: the real Campo das Camélias in 3D
// ------------------------------------------------------------
// Builds everything that never moves: the pitch and its lines,
// the goals, the stands, fences, trees, buildings, the city and
// the sky, plus the light for the time of day.
//
//   const v = Venue.build(scene, info)   // info = Engine.matchInfo(m)
//   v.update(dt, focus)                  // every frame (moves the sun's shadow)
//   v.dispose()                          // before building another one
//
// Three looks, made from the photos:
//   campo1 · renovado — black seats under a flat grey roof, light
//            concrete terraces, white wall with the club sign, poplars,
//            flats and a crane behind, slim floodlight masts.
//   campo1 · antigo   — worn concrete terraces with a metal roof, lattice
//            floodlight towers, blue-and-white dugouts, a concrete wall
//            around the pitch, wooden benches on a grassy slope.
//   campo2            — a smaller fenced pitch on the hillside, red/white
//            dugouts, a path with a railing, grassy slopes, a lattice pole
//            and the city below.
//
// To keep the frame rate high, most static parts are MERGED into a few
// meshes (one draw call each) that colour themselves per vertex.
// ============================================================
const Venue = (function () {
  'use strict';
  const TAU = Math.PI * 2;
  const lin = hex => new THREE.Color(hex).convertSRGBToLinear();

  // Seeded random numbers: every player sees the same trees and houses.
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const hashStr = s => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };

  function canvasTex(w, h, draw, srgb = true) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    if (srgb) t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 8;
    return t;
  }

  // ── TIME OF DAY ──────────────────────────────────────────
  const TIMES = {
    day: {
      skyTop: '#3d7fd6', skyHorizon: '#c4dcf2', sunGlow: '#fff4d6',
      sunColor: '#fff3e0', sunI: 1.25, sunEl: 0.95, sunAz: -0.6,
      hemiSky: '#d6e6ff', hemiGround: '#4d6a3c', hemiI: 0.62,
      fog: '#c9dcef', fogNear: 170, fogFar: 760, exposure: 1.0,
      clouds: 1, stars: 0, flood: 0, windows: 0.04
    },
    sunset: {
      skyTop: '#2b3a78', skyHorizon: '#ff9b5e', sunGlow: '#ffd08a',
      sunColor: '#ffb070', sunI: 1.05, sunEl: 0.12, sunAz: 2.5,
      hemiSky: '#ffc7a2', hemiGround: '#3a3046', hemiI: 0.5,
      fog: '#e7a07c', fogNear: 150, fogFar: 680, exposure: 1.05,
      clouds: 0.7, stars: 0, flood: 0.55, windows: 0.3
    },
    night: {
      skyTop: '#01030b', skyHorizon: '#0e1a3a', sunGlow: '#1d3168',
      sunColor: '#c9d6ff', sunI: 0.3, sunEl: 1.25, sunAz: 0.3,      // moonlight (soft shadows); the pitch is lit by spotlights
      hemiSky: '#33406e', hemiGround: '#0a120c', hemiI: 0.24,
      fog: '#0a1124', fogNear: 120, fogFar: 600, exposure: 1.08,
      clouds: 0, stars: 1, flood: 1, windows: 0.55
    }
  };

  // ── GEOMETRY BUILDER ─────────────────────────────────────
  // Collect lots of simple shapes, then merge them into ONE mesh with
  // a colour per vertex. Much faster than hundreds of separate meshes.
  function Builder() {
    const list = [];
    const tmp = new THREE.Object3D();
    function add(geo, color, x, y, z, ry = 0, rx = 0, rz = 0) {
      tmp.position.set(x, y, z);
      tmp.rotation.set(rx, ry, rz);
      tmp.updateMatrix();
      const g = geo.index ? geo.toNonIndexed() : geo.clone();
      g.applyMatrix4(tmp.matrix);
      list.push({ g, c: color instanceof THREE.Color ? color : lin(color) });
      geo.dispose();
    }
    return {
      add,
      box(w, h, d, color, x, y, z, ry = 0, rx = 0, rz = 0) { add(new THREE.BoxGeometry(w, h, d), color, x, y, z, ry, rx, rz); },
      cyl(rt, rb, h, seg, color, x, y, z, rx = 0, rz = 0, ry = 0) { add(new THREE.CylinderGeometry(rt, rb, h, seg), color, x, y, z, ry, rx, rz); },
      // A thin bar between two points (railings, lattice braces)
      bar(a, b, r, color, seg = 4) {
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
        const len = Math.hypot(dx, dy, dz);
        const g = new THREE.CylinderGeometry(r, r, len, seg);
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
        g.applyQuaternion(q);
        add(g, color, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
      },
      build(material, shadows = true) {
        if (!list.length) return null;
        let count = 0;
        list.forEach(({ g }) => { count += g.attributes.position.count; });
        const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), rgb = new Float32Array(count * 3);
        let off = 0;
        list.forEach(({ g, c }) => {
          const n = g.attributes.position.count;
          pos.set(g.attributes.position.array, off * 3);
          nor.set(g.attributes.normal.array, off * 3);
          for (let i = off; i < off + n; i++) { rgb[i * 3] = c.r; rgb[i * 3 + 1] = c.g; rgb[i * 3 + 2] = c.b; }
          off += n;
          g.dispose();
        });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, material);
        mesh.castShadow = shadows;
        mesh.receiveShadow = true;
        list.length = 0;
        return mesh;
      }
    };
  }

  // A staircase (terrace) profile pulled along its length.
  function stepsGeo(rows, depth, rise, len, base = 0) {
    const s = new THREE.Shape();
    s.moveTo(0, 0);
    s.lineTo(0, base);
    for (let i = 0; i < rows; i++) {
      s.lineTo(i * depth, base + (i + 1) * rise);
      s.lineTo((i + 1) * depth, base + (i + 1) * rise);
    }
    s.lineTo(rows * depth, 0);
    s.lineTo(0, 0);
    const g = new THREE.ExtrudeGeometry(s, { depth: len, bevelEnabled: false });
    g.translate(0, 0, -len / 2);
    return g;
  }

  // ── TEXTURES (made once, shared) ─────────────────────────
  let TEX = null;
  function textures() {
    if (TEX) return TEX;
    TEX = {};
    // Fence mesh: diamond wire pattern on a transparent background
    TEX.mesh = canvasTex(64, 64, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      g.strokeStyle = 'rgba(40,70,45,0.9)';
      g.lineWidth = 3;
      g.beginPath(); g.moveTo(0, 0); g.lineTo(w, h); g.moveTo(w, 0); g.lineTo(0, h); g.stroke();
    });
    TEX.mesh.wrapS = TEX.mesh.wrapT = THREE.RepeatWrapping;
    // Ball-stop netting (finer, black)
    TEX.net = canvasTex(32, 32, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      g.strokeStyle = 'rgba(20,22,26,0.85)';
      g.lineWidth = 2;
      g.strokeRect(0, 0, w, h);
    });
    TEX.net.wrapS = TEX.net.wrapT = THREE.RepeatWrapping;
    // Flats facade: 8×8 windows, some lit at night (emissive map)
    const facade = (lit) => canvasTex(256, 256, (g, w, h) => {
      const r = rng(lit ? 99 : 7);
      g.fillStyle = lit ? '#000000' : '#f2efe8';
      g.fillRect(0, 0, w, h);
      for (let fy = 0; fy < 8; fy++) for (let fx = 0; fx < 8; fx++) {
        const x = fx * 32, y = fy * 32;
        if (lit) {
          if (r() < 0.42) { g.fillStyle = r() < 0.75 ? '#ffd9a0' : '#cfe2ff'; g.fillRect(x + 7, y + 8, 18, 15); }
        } else {
          g.fillStyle = '#d9d4ca'; g.fillRect(x, y + 27, 32, 3);           // floor slab line
          g.fillStyle = r() < 0.2 ? '#5c6a78' : '#3b4652'; g.fillRect(x + 7, y + 8, 18, 15);
          g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(x + 7, y + 8, 18, 2);
          if (r() < 0.35) { g.fillStyle = '#c9c3b6'; g.fillRect(x + 4, y + 21, 24, 4); }   // balcony
        }
      }
    });
    TEX.facade = facade(false);
    TEX.facadeLit = facade(true);
    TEX.facadeLit.encoding = THREE.sRGBEncoding;
    [TEX.facade, TEX.facadeLit].forEach(t => { t.wrapS = t.wrapT = THREE.RepeatWrapping; });
    // Soft round glow (floodlights, sun)
    TEX.glow = canvasTex(128, 128, (g, w, h) => {
      const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      gr.addColorStop(0, 'rgba(255,255,255,1)');
      gr.addColorStop(0.22, 'rgba(255,255,255,0.5)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, w, h);
    });
    // Cloud puff
    TEX.cloud = canvasTex(256, 128, (g, w, h) => {
      const r = rng(3);
      for (let i = 0; i < 26; i++) {
        const x = w * (0.18 + r() * 0.64), y = h * (0.45 + r() * 0.25), rad = 18 + r() * 34;
        const gr = g.createRadialGradient(x, y, 0, x, y, rad);
        gr.addColorStop(0, 'rgba(255,255,255,0.55)');
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = gr; g.beginPath(); g.arc(x, y, rad, 0, TAU); g.fill();
      }
    });
    // Floodlight lamp panel
    TEX.lamp = canvasTex(128, 64, (g, w, h) => {
      g.fillStyle = '#20242c'; g.fillRect(0, 0, w, h);
      for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) {
        g.fillStyle = '#f4f7ff'; g.fillRect(6 + c * 30, 6 + r * 29, 26, 24);
      }
    });
    return TEX;
  }

  // ── PITCH (turf + lines) ─────────────────────────────────
  function pitchTexture(F, variant) {
    const runX = F.runoffEnd, runZ = F.runoffSide;
    const L = F.length + runX * 2, W = F.width + runZ * 2;
    const px = Math.min(24, 4096 / L);           // texture pixels per metre
    const worn = variant === 'antigo';
    return canvasTex(Math.round(L * px), Math.round(W * px), (g, w, h) => {
      const M = v => v * px;
      const X = x => M(x + F.halfL + runX);
      const Y = z => M(z + F.halfW + runZ);
      // Synthetic turf: two shades in stripes across the pitch
      const A = worn ? '#3f7a3a' : '#2f8a3c', B = worn ? '#467f3e' : '#37973f';
      g.fillStyle = A; g.fillRect(0, 0, w, h);
      const stripes = Math.round(F.length / 5);
      for (let i = 0; i < stripes; i++) {
        if (i % 2) continue;
        g.fillStyle = B;
        g.fillRect(X(-F.halfL + (i * F.length) / stripes), 0, M(F.length / stripes) + 1, h);
      }
      // Grain so it doesn't look like plastic (and wear patches on the old pitch)
      const r = rng(worn ? 11 : 5);
      for (let i = 0; i < w * h / 90; i++) {
        g.fillStyle = r() < 0.5 ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.035)';
        g.fillRect(r() * w, r() * h, 2, 4);
      }
      if (worn) {
        for (let i = 0; i < 16; i++) {
          const x = X((r() - 0.5) * F.length * 0.9), y = Y((r() - 0.5) * F.width * 0.5), rad = M(2 + r() * 5);
          const gr = g.createRadialGradient(x, y, 0, x, y, rad);
          gr.addColorStop(0, 'rgba(120,120,70,0.22)'); gr.addColorStop(1, 'rgba(120,120,70,0)');
          g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
        }
      }
      // Extra 7-a-side pitches painted across the big one (yellow/orange), like the photos
      if (variant === 'renovado') {
        g.strokeStyle = 'rgba(244,182,40,0.9)';
        g.lineWidth = M(0.1);
        for (const s of [-1, 1]) {
          const x0 = s < 0 ? -F.halfL + 2.5 : 2.5, x1 = s < 0 ? -2.5 : F.halfL - 2.5, xm = (x0 + x1) / 2;
          const z0 = -F.halfW + 1.2, z1 = F.halfW - 1.2;
          g.strokeRect(X(x0), Y(z0), M(x1 - x0), M(z1 - z0));
          g.beginPath(); g.moveTo(X(x0), Y(0)); g.lineTo(X(x1), Y(0)); g.stroke();
          g.beginPath(); g.arc(X(xm), Y(0), M(6), 0, TAU); g.stroke();
          for (const e of [-1, 1]) {
            const ze = e < 0 ? z0 : z1;
            g.strokeRect(X(xm - 13), e < 0 ? Y(ze) : Y(ze - 13), M(26), M(13));
            g.strokeRect(X(xm - 6), e < 0 ? Y(ze) : Y(ze - 4), M(12), M(4));
          }
        }
      }
      // The real lines (white)
      g.strokeStyle = worn ? 'rgba(236,236,226,0.82)' : 'rgba(255,255,255,0.95)';
      g.fillStyle = g.strokeStyle;
      g.lineWidth = M(0.12);
      g.strokeRect(X(-F.halfL), Y(-F.halfW), M(F.length), M(F.width));
      g.beginPath(); g.moveTo(X(0), Y(-F.halfW)); g.lineTo(X(0), Y(F.halfW)); g.stroke();
      g.beginPath(); g.arc(X(0), Y(0), M(F.centerRadius), 0, TAU); g.stroke();
      g.beginPath(); g.arc(X(0), Y(0), M(0.2), 0, TAU); g.fill();
      for (const s of [-1, 1]) {
        const gx = s * F.halfL;
        const box = (depth, width) => {
          const x0 = s < 0 ? X(gx) : X(gx - depth);
          g.strokeRect(x0, Y(-width / 2), M(depth), M(width));
        };
        box(F.boxDepth, F.boxWidth);
        box(F.smallBoxDepth, F.smallBoxWidth);
        const spot = gx - s * F.penaltySpot;
        g.beginPath(); g.arc(X(spot), Y(0), M(0.18), 0, TAU); g.fill();
        // The "D": the part of the circle around the spot that sits outside the box
        const reach = F.boxDepth - F.penaltySpot;
        if (F.arcRadius > reach) {
          const a = Math.acos(reach / F.arcRadius);
          const c0 = s > 0 ? Math.PI : 0;
          g.beginPath(); g.arc(X(spot), Y(0), M(F.arcRadius), c0 - a, c0 + a); g.stroke();
        }
        // Corner arcs
        for (const e of [-1, 1]) {
          const a0 = Math.atan2(-e, -s);
          g.beginPath(); g.arc(X(gx), Y(e * F.halfW), M(F.cornerRadius), a0 - Math.PI / 4, a0 + Math.PI / 4); g.stroke();
        }
      }
    });
  }

  function buildPitch(group, F, variant) {
    const L = F.length + F.runoffEnd * 2, W = F.width + F.runoffSide * 2;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(L, W),
      new THREE.MeshStandardMaterial({ map: pitchTexture(F, variant), roughness: 0.92, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  // ── GOALS ────────────────────────────────────────────────
  function buildGoals(group, F) {
    const gw = F.goalWidth, gh = F.goalHeight, gd = F.goalDepth, pr = F.postRadius;
    const postMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 0.2 });
    const netMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4 });
    const frameMat = new THREE.MeshStandardMaterial({ color: lin('#c9ced6'), roughness: 0.5, metalness: 0.3 });
    for (const s of [-1, 1]) {
      const g = new THREE.Group();
      const post = new THREE.CylinderGeometry(pr, pr, gh, 12);
      [-gw / 2, gw / 2].forEach(z => {
        const m = new THREE.Mesh(post, postMat);
        m.position.set(0, gh / 2, z);
        m.castShadow = true;
        g.add(m);
        // The frame at the back that holds the net
        const back = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, Math.hypot(gd, gh), 6), frameMat);
        back.position.set(s * gd / 2, gh / 2, z);
        back.rotation.z = s * Math.atan2(gd, gh);
        g.add(back);
      });
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(pr, pr, gw + pr * 2, 12), postMat);
      bar.rotation.x = Math.PI / 2;
      bar.position.set(0, gh, 0);
      bar.castShadow = true;
      g.add(bar);
      // Net: a sloping back from the crossbar to the ground, plus the sides
      const pts = [];
      const step = 0.2;
      const backX = y => s * gd * (1 - y / gh) + s * 0.25 * (y / gh);   // the net bulges back at the bottom
      for (let z = -gw / 2; z <= gw / 2 + 1e-6; z += step) {
        pts.push(0, gh, z, backX(gh), gh, z);
        for (let y = gh; y > 0; y -= 0.25) pts.push(backX(y), y, z, backX(Math.max(0, y - 0.25)), Math.max(0, y - 0.25), z);
      }
      for (let y = 0; y <= gh + 1e-6; y += step) {
        pts.push(backX(y), y, -gw / 2, backX(y), y, gw / 2);
        pts.push(0, y, -gw / 2, backX(y), y, -gw / 2);
        pts.push(0, y, gw / 2, backX(y), y, gw / 2);
      }
      for (let i = 0; i <= 10; i++) {
        const x = (s * gd * i) / 10;
        pts.push(x, gh, -gw / 2, x, gh, gw / 2);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      g.add(new THREE.LineSegments(geo, netMat));
      g.position.x = s * F.halfL;
      group.add(g);
    }
  }

  // ── SHARED PROPS ─────────────────────────────────────────
  // A fence: posts merged into `B`, the mesh is a transparent plane.
  function fence(group, B, a, b, height, opts = {}) {
    const T = textures();
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    const ry = Math.atan2(dx, dz) - Math.PI / 2;
    const base = opts.base || 0;
    const tex = (opts.net ? T.net : T.mesh).clone();
    tex.needsUpdate = true;
    const cell = opts.net ? 0.25 : 0.12;
    tex.repeat.set(len / (cell * 4), height / (cell * 4));
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(len, height),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false, alphaTest: 0.05, color: opts.tint ? lin(opts.tint) : 0xffffff })
    );
    plane.position.set((a[0] + b[0]) / 2, base + height / 2, (a[1] + b[1]) / 2);
    plane.rotation.y = ry;
    group.add(plane);
    const n = Math.max(1, Math.round(len / (opts.every || 3)));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      B.cyl(0.04, 0.04, height + 0.1, 5, opts.post || '#1f3a28', a[0] + dx * t, base + height / 2, a[1] + dz * t);
    }
    B.bar([a[0], base + height, a[1]], [b[0], base + height, b[1]], 0.03, opts.post || '#1f3a28');
  }

  function railing(B, a, b, y, height, color, every = 2) {
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const n = Math.max(1, Math.round(Math.hypot(dx, dz) / every));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      B.cyl(0.03, 0.03, height, 5, color, a[0] + dx * t, y + height / 2, a[1] + dz * t);
    }
    B.bar([a[0], y + height, a[1]], [b[0], y + height, b[1]], 0.035, color);
    B.bar([a[0], y + height * 0.5, a[1]], [b[0], y + height * 0.5, b[1]], 0.02, color);
  }

  // Trees: two instanced meshes (trunks + crowns) per kind.
  function Trees() {
    const list = [];
    return {
      // kind: 'poplar' (tall and narrow), 'round', 'pine'
      add(kind, x, y, z, h, color) { list.push({ kind, x, y, z, h, color }); },
      build(group, r) {
        const kinds = {
          poplar: new THREE.ConeGeometry(1, 1, 7, 1).translate(0, 0.5, 0),
          round: new THREE.IcosahedronGeometry(1, 1),
          pine: new THREE.ConeGeometry(1, 1, 8, 1).translate(0, 0.5, 0)
        };
        const trunkGeo = new THREE.CylinderGeometry(0.5, 0.7, 1, 6).translate(0, 0.5, 0);
        const trunkMat = new THREE.MeshStandardMaterial({ color: lin('#5a4634'), roughness: 1 });
        const crownMat = new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true });
        const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, list.length);
        const o = new THREE.Object3D(), c = new THREE.Color();
        list.forEach((t, i) => {
          const tr = t.kind === 'poplar' ? t.h * 0.12 : t.h * 0.35;
          o.position.set(t.x, t.y, t.z); o.rotation.set(0, 0, 0);
          o.scale.set(t.h * 0.018 + 0.12, tr + 0.4, t.h * 0.018 + 0.12);
          o.updateMatrix(); trunks.setMatrixAt(i, o.matrix);
        });
        trunks.castShadow = true;
        group.add(trunks);
        for (const kind of Object.keys(kinds)) {
          const mine = list.filter(t => t.kind === kind);
          if (!mine.length) continue;
          const crowns = new THREE.InstancedMesh(kinds[kind], crownMat, mine.length);
          mine.forEach((t, i) => {
            o.rotation.set(0, r() * TAU, 0);
            if (kind === 'poplar') { o.position.set(t.x, t.y + t.h * 0.1, t.z); o.scale.set(t.h * 0.13, t.h * 0.92, t.h * 0.13); }
            else if (kind === 'pine') { o.position.set(t.x, t.y + t.h * 0.3, t.z); o.scale.set(t.h * 0.22, t.h * 0.75, t.h * 0.22); }
            else { o.position.set(t.x, t.y + t.h * 0.62, t.z); o.scale.set(t.h * 0.36, t.h * 0.32, t.h * 0.36); }
            o.updateMatrix();
            crowns.setMatrixAt(i, o.matrix);
            crowns.setColorAt(i, c.copy(lin(t.color)));
          });
          crowns.castShadow = true;
          crowns.receiveShadow = true;
          group.add(crowns);
        }
      }
    };
  }
  const GREENS = ['#2f5a2c', '#3a6b31', '#2a4f2a', '#46733a', '#335f2f'];
  const DARK_GREENS = ['#22401f', '#1f3a1d', '#284a24'];

  // Blocks of flats with a window texture (one merged mesh).
  function Flats() {
    const list = [];
    return {
      add(x, z, w, d, h, color, ry = 0, y = 0) { list.push({ x, z, w, d, h, color, ry, y }); },
      build(group, T, time) {
        if (!list.length) return;
        const parts = [];
        const o = new THREE.Object3D();
        list.forEach(b => {
          const g = new THREE.BoxGeometry(b.w, b.h, b.d).toNonIndexed();
          // UVs in metres / 24 so one texture tile = 8 windows × 3 m
          const uv = g.attributes.uv, pos = g.attributes.position, nor = g.attributes.normal;
          for (let i = 0; i < uv.count; i++) {
            const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i));
            const u = nx > 0.5 ? pos.getZ(i) : pos.getX(i);
            uv.setXY(i, ny > 0.5 ? 0.02 : (u + 50) / 24, ny > 0.5 ? 0.02 : (pos.getY(i) + b.h / 2) / 24);
          }
          const col = lin(b.color);
          const rgb = new Float32Array(pos.count * 3);
          for (let i = 0; i < pos.count; i++) { rgb[i * 3] = col.r; rgb[i * 3 + 1] = col.g; rgb[i * 3 + 2] = col.b; }
          g.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
          o.position.set(b.x, b.y + b.h / 2, b.z); o.rotation.set(0, b.ry, 0); o.updateMatrix();
          g.applyMatrix4(o.matrix);
          parts.push(g);
        });
        let count = 0; parts.forEach(g => { count += g.attributes.position.count; });
        const P = new Float32Array(count * 3), N = new Float32Array(count * 3), C = new Float32Array(count * 3), U = new Float32Array(count * 2);
        let off = 0;
        parts.forEach(g => {
          const n = g.attributes.position.count;
          P.set(g.attributes.position.array, off * 3); N.set(g.attributes.normal.array, off * 3);
          C.set(g.attributes.color.array, off * 3); U.set(g.attributes.uv.array, off * 2);
          off += n; g.dispose();
        });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(N, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(C, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(U, 2));
        const mat = new THREE.MeshStandardMaterial({
          map: T.facade, vertexColors: true, roughness: 0.9,
          emissive: time.windows > 0 ? 0xffffff : 0x000000, emissiveMap: time.windows > 0 ? T.facadeLit : null,
          emissiveIntensity: time.windows
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
      }
    };
  }

  // Far away: little houses with terracotta roofs, and green hills.
  function cityAndHills(group, r, opts) {
    const n = opts.houses || 260;
    const walls = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ roughness: 1 }), n);
    const roofs = new THREE.InstancedMesh(new THREE.ConeGeometry(0.75, 1, 4, 1).rotateY(Math.PI / 4).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true }), n);
    const o = new THREE.Object3D(), c = new THREE.Color();
    const wallCols = ['#f1ede4', '#ebe3d3', '#f5f3ee', '#e3d8c5', '#d9d2c4', '#efe0cf'];
    const roofCols = ['#b4583a', '#a24b31', '#c0673f', '#8f4a36'];
    let placed = 0;
    for (let i = 0; i < n * 3 && placed < n; i++) {
      const a = opts.arc ? opts.arc[0] + r() * (opts.arc[1] - opts.arc[0]) : r() * TAU;
      const d = opts.r0 + Math.pow(r(), 0.7) * (opts.r1 - opts.r0);
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      if (opts.avoid && opts.avoid(x, z)) continue;
      const w = 6 + r() * 10, dd = 6 + r() * 8, h = 5 + r() * (r() < 0.15 ? 22 : 7);
      const y = (opts.ground ? opts.ground(x, z) : 0);
      o.position.set(x, y, z); o.rotation.set(0, r() * TAU, 0); o.scale.set(w, h, dd); o.updateMatrix();
      walls.setMatrixAt(placed, o.matrix);
      walls.setColorAt(placed, c.copy(lin(wallCols[(r() * wallCols.length) | 0])));
      o.position.y = y + h; o.scale.set(w * 1.05, 2 + r() * 1.5, dd * 1.05); o.updateMatrix();
      roofs.setMatrixAt(placed, o.matrix);
      roofs.setColorAt(placed, c.copy(lin(h > 14 ? '#9a9a96' : roofCols[(r() * roofCols.length) | 0])));
      placed++;
    }
    walls.count = roofs.count = placed;
    group.add(walls, roofs);
    // Hills: big flattened rocks of green on the horizon
    const hillMat = new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true, vertexColors: false, color: lin(opts.hill || '#4a6b45') });
    const hills = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), hillMat, 22);
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * TAU + r() * 0.2, d = 520 + r() * 160;
      o.position.set(Math.cos(a) * d, -10, Math.sin(a) * d);
      o.rotation.set(0, r() * TAU, 0);
      o.scale.set(120 + r() * 120, 30 + r() * 55, 90 + r() * 80);
      o.updateMatrix();
      hills.setMatrixAt(i, o.matrix);
    }
    group.add(hills);
  }

  // A sloping grass bank (a big tilted plane). y0 is the height of its
  // local −z edge and y1 of its +z edge (with ry = 0: y0 is the edge further towards −z).
  function bank(group, x, z, w, d, y0, y1, ry, color) {
    const g = new THREE.PlaneGeometry(w, d, 1, 1);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setY(i, pos.getZ(i) < 0 ? y0 : y1);   // near edge y0, far edge y1
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: lin(color || '#4f7a3a'), roughness: 1 }));
    mesh.position.set(x, 0, z);
    mesh.rotation.y = ry;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  }

  // Floodlights: slim mast or lattice tower, lamps face the centre spot.
  function floodlight(B, group, lights, x, z, h, kind, T, time, lampW = 3.2) {
    if (kind === 'lattice') {
      const w0 = 1.6, w1 = 0.7;
      const corners = (y, w) => [[-w, -w], [w, -w], [w, w], [-w, w]].map(([a, b]) => [x + a / 2, y, z + b / 2]);
      const levels = 8;
      for (let i = 0; i < levels; i++) {
        const y0 = (h * i) / levels, y1 = (h * (i + 1)) / levels;
        const c0 = corners(y0, w0 + (w1 - w0) * (i / levels)), c1 = corners(y1, w0 + (w1 - w0) * ((i + 1) / levels));
        for (let k = 0; k < 4; k++) {
          B.bar(c0[k], c1[k], 0.06, '#7d838a');
          B.bar(c0[k], c1[(k + 1) % 4], 0.025, '#7d838a');
          B.bar(c1[k], c1[(k + 1) % 4], 0.025, '#7d838a');
        }
      }
    } else {
      B.cyl(0.16, 0.3, h, 8, '#9aa1a8', x, h / 2, z);
    }
    // The head: a frame with lamps, turned to the middle of the pitch
    const head = new THREE.Group();
    head.position.set(x, h + 0.6, z);
    head.lookAt(0, -6, 0);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(lampW + 0.3, 1.4, 0.35), new THREE.MeshStandardMaterial({ color: lin('#2a2e35'), roughness: 0.6, metalness: 0.4 }));
    head.add(frame);
    const on = time.flood > 0;
    const lamp = new THREE.Mesh(new THREE.PlaneGeometry(lampW, 1.2),
      new THREE.MeshBasicMaterial({ map: T.lamp, color: on ? 0xffffff : 0x8a8f99, toneMapped: !on }));
    lamp.position.z = 0.19;
    head.add(lamp);
    group.add(head);
    if (on) {
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: T.glow, color: 0xe6eeff, transparent: true, opacity: 0.85 * time.flood, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      glow.scale.set(lampW * 4.5, lampW * 4.5, 1);
      glow.position.set(x - x * 0.02, h + 0.6, z - z * 0.02);
      group.add(glow);
      lights.push([x, h, z]);
    }
  }

  // Seats: one instanced mesh of glossy black seats (seat + backrest)
  function seatsMesh(list, color) {
    const seat = new THREE.BoxGeometry(0.44, 0.08, 0.4).translate(0, 0.42, 0.02);
    const back = new THREE.BoxGeometry(0.44, 0.38, 0.06).translate(0, 0.62, -0.19);
    const geo = mergeSimple([seat, back]);
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: lin(color), roughness: 0.35, metalness: 0.15 }), list.length);
    const o = new THREE.Object3D();
    list.forEach((s, i) => { o.position.set(s.x, s.y, s.z); o.rotation.set(0, s.ry, 0); o.updateMatrix(); mesh.setMatrixAt(i, o.matrix); });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }
  function mergeSimple(geos) {
    const parts = geos.map(g => (g.index ? g.toNonIndexed() : g));
    let count = 0; parts.forEach(g => { count += g.attributes.position.count; });
    const P = new Float32Array(count * 3), N = new Float32Array(count * 3);
    let off = 0;
    parts.forEach(g => { P.set(g.attributes.position.array, off * 3); N.set(g.attributes.normal.array, off * 3); off += g.attributes.position.count; });
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(P, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    return out;
  }

  // A sign with text on it (canvas texture)
  function sign(group, text, w, h, x, y, z, ry, opts = {}) {
    const tex = canvasTex(1024, Math.round(1024 * h / w), (g, cw, ch) => {
      g.fillStyle = opts.bg || '#101114'; g.fillRect(0, 0, cw, ch);
      g.fillStyle = opts.fg || '#f4f4f2';
      g.font = `800 ${Math.round(ch * 0.52)}px Arial, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      let size = Math.round(ch * 0.52);
      while (g.measureText(text).width > cw * 0.92 && size > 8) { size -= 2; g.font = `800 ${size}px Arial, sans-serif`; }
      g.fillText(text, cw / 2, ch / 2 + 2);
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }));
    m.position.set(x, y, z);
    m.rotation.y = ry;
    group.add(m);
    return m;
  }

  // Dugout shell: back, sides, roof and a bench. colors = { body, roof, seat }
  function dugout(B, x, z, facing, w, colors) {
    // facing = +1: opens towards +z (we stand on the -z side)
    const d = 1.4, h = 2.1, f = facing;
    B.box(w, h, 0.08, colors.body, x, h / 2, z - f * d / 2);                 // back
    B.box(0.08, h, d, colors.body, x - w / 2, h / 2, z);                     // sides
    B.box(0.08, h, d, colors.body, x + w / 2, h / 2, z);
    B.box(w + 0.2, 0.1, d + 0.25, colors.roof, x, h + 0.05, z + f * 0.1);    // roof
    B.box(w + 0.2, 0.3, 0.06, colors.roof, x, h - 0.15, z + f * (d / 2 + 0.22));  // roof front strip
    B.box(w - 0.3, 0.42, 0.45, colors.seat, x, 0.21, z - f * d / 2 + f * 0.3);   // bench
    B.box(w - 0.3, 0.45, 0.06, colors.seat, x, 0.7, z - f * d / 2 + f * 0.08);
  }

  // ============================================================
  // THE THREE VENUES
  // ============================================================
  // Each returns { spots } — where a few spectators can stand or sit.

  // 1º CAMPO · RENOVADO
  function campo1Renovado(group, F, T, time, r, B, Bshiny, trees, flats, lights) {
    const spots = [];
    const zw = -(F.halfW + F.runoffSide) - 0.1;     // front of the stand's base wall
    const baseH = 1.6, rows = 9, depth = 0.85, rise = 0.42;
    const standL = 88, roofL = 46;
    const white = '#f1f1ee', concrete = '#c9cbc8', concreteDark = '#b5b8b6', roofGrey = '#8d9398';
    // Base wall with the club sign and a tunnel door
    B.box(standL, baseH, 0.45, white, 0, baseH / 2, zw - 0.22);
    sign(group, 'COMPLEXO DESPORTIVO DAS CAMÉLIAS', 8.5, 0.55, -13, 0.95, zw + 0.01, 0);
    B.box(5.5, 1.35, 0.05, '#7e8386', 8, 0.72, zw + 0.02);
    B.box(5.5, 0.08, 0.06, '#5d6164', 8, 1.42, zw + 0.03);
    // Terraces: light concrete steps behind the wall
    const steps = new THREE.Mesh(stepsGeo(rows, depth, rise, standL, 0), new THREE.MeshStandardMaterial({ color: lin(concrete), roughness: 0.95 }));
    steps.rotation.y = Math.PI / 2;      // the profile runs towards -z
    steps.position.set(0, baseH, zw - 0.45);
    steps.castShadow = steps.receiveShadow = true;
    group.add(steps);
    const backZ = zw - 0.45 - rows * depth, topY = baseH + rows * rise;
    B.box(standL, topY + 0.6, 0.35, white, 0, (topY + 0.6) / 2, backZ - 0.18);   // back wall
    B.box(0.35, topY, rows * depth, white, -standL / 2, topY / 2, zw - 0.45 - rows * depth / 2);   // end walls
    B.box(0.35, topY, rows * depth, white, standL / 2, topY / 2, zw - 0.45 - rows * depth / 2);
    // Aisles (stairs) as darker strips, and black seats in the covered middle
    const seats = [];
    const aisles = [-22, -11, 0, 11, 22];
    for (const ax of [-38, -30, ...aisles, 30, 38]) {
      for (let i = 0; i < rows; i++) B.box(1.1, 0.04, depth, concreteDark, ax, baseH + (i + 1) * rise + 0.02, zw - 0.45 - i * depth - depth / 2);
    }
    for (let bi = 0; bi < 4; bi++) {
      const x0 = aisles[bi] + 0.8, x1 = aisles[bi + 1] - 0.8;
      for (let i = 0; i < rows; i++) {
        for (let x = x0; x <= x1 + 1e-6; x += 0.5) {
          const s = { x, y: baseH + (i + 1) * rise, z: zw - 0.45 - i * depth - depth * 0.55, ry: 0 };
          seats.push(s);
          if (r() < 0.04) spots.push({ x, y: s.y + 0.28, z: s.z, ry: 0, sit: true });
        }
      }
    }
    group.add(seatsMesh(seats, '#16171a'));
    // Spectators standing on the open terraces too
    for (let i = 0; i < 14; i++) {
      const row = (r() * rows) | 0, x = (r() < 0.5 ? -1 : 1) * (24 + r() * 19);
      spots.push({ x, y: baseH + (row + 1) * rise, z: zw - 0.45 - row * depth - depth * 0.5, ry: 0 });
    }
    // The flat grey roof on thin columns over the seats
    const roofY = topY + 3.6;
    B.box(roofL, 0.28, rows * depth + 2.2, roofGrey, 0, roofY, zw - 0.45 - rows * depth / 2 + 0.6);
    B.box(roofL, 0.5, 0.12, '#a7adb2', 0, roofY - 0.1, zw + 0.7);
    for (const x of [-22.5, -11, 0, 11, 22.5]) {
      B.cyl(0.11, 0.11, roofY - baseH, 8, '#6f757a', x, baseH + (roofY - baseH) / 2, zw - 0.7);
      B.cyl(0.13, 0.13, roofY, 8, '#6f757a', x, roofY / 2, backZ - 0.1);
    }
    // White railing along the front of the stand
    railing(B, [-standL / 2, zw - 0.25], [standL / 2, zw - 0.25], baseH, 1.0, '#d7dadd', 2.2);
    // Small white blocks at the left end
    B.box(3.6, 3.2, 3.6, white, -standL / 2 - 4, 1.6, zw - 4);
    B.box(3.6, 3.2, 3.6, white, -standL / 2 - 8.5, 1.6, zw - 4.5);
    // Grass bank behind the stand rising to the trees and the flats
    bank(group, 0, backZ - 18, 260, 36, topY + 6, topY - 1, 0, '#5d8a44');
    for (let i = 0; i < 11; i++) {
      trees.add('poplar', -50 + i * 9.5 + r() * 3, topY + 1.5, backZ - 6 - r() * 6, 17 + r() * 7, DARK_GREENS[i % 3]);
    }
    for (let i = 0; i < 16; i++) trees.add('round', -70 + r() * 140, topY + 2, backZ - 14 - r() * 16, 7 + r() * 5, GREENS[i % 5]);
    flats.add(-62, -98, 46, 14, 21, '#efece6', 0.05, topY);
    flats.add(-12, -112, 38, 13, 18, '#e9e2d6', -0.04, topY);
    flats.add(40, -96, 44, 14, 16, '#f3f1ec', 0.08, topY);
    flats.add(95, -80, 30, 14, 15, '#e6dccd', 0.5, topY);
    // Construction crane (yellow-orange) behind the flats on the right
    crane(B, 70, -110, topY, 42);
    // Floodlight masts (slim)
    [[-50, zw + 1.6], [50, zw + 1.6], [-30, F.halfW + F.runoffSide + 1.5], [30, F.halfW + F.runoffSide + 1.5], [0, F.halfW + F.runoffSide + 1.5]]
      .forEach(([x, z]) => floodlight(B, group, lights, x, z, 21, 'mast', T, time));
    // Far side and ends: low white wall + green fence, ball-stop nets behind the goals
    const fz = F.halfW + F.runoffSide + 0.3, fx = F.halfL + F.runoffEnd + 0.3;
    B.box(2 * fx, 0.9, 0.25, white, 0, 0.45, fz);
    fence(group, B, [-fx, fz], [fx, fz], 3.2, { base: 0.9 });
    for (const s of [-1, 1]) {
      B.box(0.25, 0.9, fz - zw, white, s * fx, 0.45, (fz + zw) / 2);
      fence(group, B, [s * fx, zw], [s * fx, fz], 3.2, { base: 0.9 });
      // between the end of the stand and the corner
      B.box(fx - standL / 2, 0.9, 0.25, white, s * (standL / 2 + (fx - standL / 2) / 2), 0.45, zw - 0.1);
      fence(group, B, [s * standL / 2, zw - 0.1], [s * fx, zw - 0.1], 3.2, { base: 0.9 });
      fence(group, B, [s * (fx + 0.6), -20], [s * (fx + 0.6), 20], 8, { net: true, post: '#111318', every: 6 });
    }
    // Sponsor banners on the far fence
    for (let i = -2; i <= 2; i++) {
      if (i === 0) continue;
      sign(group, i % 2 ? 'CAMÉLIAS FC' : 'FORÇA CAMÉLIAS', 9, 1.0, i * 16, 1.6, fz - 0.15, Math.PI, { bg: i % 2 ? '#c8202a' : '#ffffff', fg: i % 2 ? '#ffffff' : '#c8202a' });
    }
    // Concrete path around the outside
    B.box(2 * fx + 6, 0.06, 3, '#b9b6ae', 0, 0.03, fz + 1.8);
    // The second pitch behind the far side (that's campo 2!)
    const p2 = new THREE.Mesh(new THREE.PlaneGeometry(66, 46), new THREE.MeshStandardMaterial({ color: lin('#3a8a42'), roughness: 0.95 }));
    p2.rotation.x = -Math.PI / 2; p2.position.set(-14, 0.015, fz + 32);
    p2.receiveShadow = true;
    group.add(p2);
    fence(group, B, [-47, fz + 8.5], [19, fz + 8.5], 4);
    fence(group, B, [-47, fz + 55], [19, fz + 55], 4);
    for (let i = 0; i < 14; i++) trees.add(r() < 0.3 ? 'pine' : 'round', -90 + r() * 180, 0, fz + 62 + r() * 30, 8 + r() * 6, GREENS[i % 5]);
    // A clubhouse with white skylights on the roof, past the right end (photo 5)
    B.box(20, 4.2, 18, '#e9e9e4', F.halfL + 17, 2.1, -F.halfW - 4);
    for (let i = 0; i < 4; i++) B.box(3, 0.9, 1.6, '#f8f8f6', F.halfL + 10 + i * 4.5, 4.6, -F.halfW - 6, 0, -0.5);
    // Far away: a long white industrial building, the hills, the city
    B.box(80, 9, 22, '#eceff0', -150, 4.5, 190);
    B.box(80, 1, 22, '#c6cbcf', -150, 9.2, 190);
    return spots;
  }

  // A simple tower crane
  function crane(B, x, z, y0, h) {
    const col = '#f0a61c';
    for (let i = 0; i < 4; i++) {
      const [a, b] = [[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]][i];
      B.bar([x + a, y0, z + b], [x + a, y0 + h, z + b], 0.08, col);
    }
    for (let k = 0; k < h; k += 3) {
      B.bar([x - 0.9, y0 + k, z - 0.9], [x + 0.9, y0 + k + 3, z - 0.9], 0.04, col);
      B.bar([x - 0.9, y0 + k, z + 0.9], [x + 0.9, y0 + k + 3, z + 0.9], 0.04, col);
    }
    B.box(42, 1.2, 1.2, col, x - 12, y0 + h + 0.6, z);           // jib
    B.box(4, 2.2, 3, '#d9d9d9', x + 6, y0 + h + 1.4, z);          // counterweight / cab
    B.bar([x, y0 + h + 6, z], [x - 32, y0 + h + 1.2, z], 0.05, '#555555');
    B.bar([x, y0 + h + 6, z], [x + 8, y0 + h + 1.2, z], 0.05, '#555555');
    B.cyl(0.6, 0.6, 6, 4, col, x, y0 + h + 3.4, z);
  }

  // 1º CAMPO · ANTIGO
  function campo1Antigo(group, F, T, time, r, B, Bshiny, trees, flats, lights) {
    const spots = [];
    const wallH = 1.25;
    const fz = F.halfW + F.runoffSide + 0.2, fx = F.halfL + F.runoffEnd + 0.2;
    const grey = '#9a9b95', stain = ['#8c8d87', '#a3a49e', '#959690', '#86877f', '#9fa098'];
    // The concrete wall around the whole pitch (stained)
    for (let x = -fx; x < fx - 0.01; x += 5) {
      B.box(5, wallH, 0.3, stain[(r() * 5) | 0], x + 2.5, wallH / 2, -fz);
      B.box(5, wallH, 0.3, stain[(r() * 5) | 0], x + 2.5, wallH / 2, fz);
    }
    for (const s of [-1, 1]) for (let z = -fz; z < fz - 0.01; z += 5) B.box(0.3, wallH, Math.min(5, fz - z), stain[(r() * 5) | 0], s * fx, wallH / 2, z + Math.min(5, fz - z) / 2);
    // Terraces on the slope (near side), worn concrete steps
    const rows = 12, depth = 0.7, rise = 0.45, len = 84;
    for (let i = 0; i < rows; i++) {
      for (let x = -len / 2; x < len / 2 - 0.01; x += 6) {
        B.box(6, wallH + (i + 1) * rise, depth, stain[(r() * 5) | 0], x + 3, (wallH + (i + 1) * rise) / 2, -fz - 0.15 - depth * (i + 0.5));
      }
    }
    const backZ = -fz - 0.15 - rows * depth, topY = wallH + rows * rise;
    for (let i = 0; i < 26; i++) {
      const row = (r() * rows) | 0;
      spots.push({ x: -40 + r() * 80, y: wallH + (row + 1) * rise, z: -fz - 0.15 - depth * (row + 0.5), ry: 0, sit: r() < 0.6 });
    }
    // Metal roof over the middle, on thin columns (photo 6)
    const roofY = topY + 3.4;
    B.box(30, 0.16, rows * depth + 1.6, '#a9aeb3', 0, roofY, (backZ - fz) / 2 + 0.3, 0, -0.05);
    B.box(30.2, 0.45, 0.1, '#e8eaec', 0, roofY - 0.05 + 0.2, -fz + 0.5);
    for (const x of [-14.5, -5, 5, 14.5]) {
      B.cyl(0.09, 0.09, roofY - wallH - 1, 6, '#5d6166', x, wallH + 1 + (roofY - wallH - 1) / 2, -fz - 1.2);
      B.cyl(0.1, 0.1, roofY, 6, '#5d6166', x, roofY / 2, backZ + 0.3);
    }
    // Grass slope behind the terraces up to the flats
    bank(group, 0, backZ - 14, 240, 28, topY + 3, topY - 0.5, 0, '#577d3f');
    // Blue-and-white dugouts in front of the terraces
    for (const x of [-8, 8]) dugout(B, x, -F.halfW - 2.6, 1, 5.2, { body: '#f2f4f7', roof: '#1f4fb4', seat: '#2a63d6' });
    // Lattice floodlight towers
    [[-34, -fz - 1.8], [34, -fz - 1.8], [-34, fz + 1.8], [34, fz + 1.8]].forEach(([x, z]) => floodlight(B, group, lights, x, z, 26, 'lattice', T, time, 4.2));
    // Far side: a grassy slope with long wooden benches (photo 8)
    bank(group, 0, fz + 11, 130, 22, 0, 6.5, 0, '#4f7a3b');
    for (let i = 0; i < 4; i++) {
      const z = fz + 2.5 + i * 4.2, y = (z - fz) / 22 * 6.5 + 0.02;
      for (let x = -44; x < 44; x += 8) {
        B.box(7.6, 0.08, 0.38, '#7a5a3c', x + 4, y + 0.45, z);
        for (const px of [x + 0.6, x + 7]) B.box(0.18, 0.45, 0.3, '#8f8f88', px, y + 0.22, z);
      }
      for (let k = 0; k < 4; k++) if (r() < 0.8) spots.push({ x: -40 + r() * 80, y: y + 0.5, z: z, ry: Math.PI, sit: true });
    }
    // Green netting at the ends (photo 3)
    for (const s of [-1, 1]) fence(group, B, [s * fx, -fz], [s * fx, fz], 5, { base: wallH });
    fence(group, B, [-fx, fz], [fx, fz], 2.2, { base: wallH });
    // Flats behind both sides, the city towards the far end
    flats.add(-50, -88, 40, 13, 24, '#e8e1d4', 0.1, topY);
    flats.add(10, -96, 34, 13, 19, '#f0ece4', 0, topY);
    flats.add(64, -84, 36, 13, 22, '#ded6c8', -0.15, topY);
    flats.add(-30, 74, 42, 13, 20, '#eee8dc', 0.05, 6);
    flats.add(36, 80, 30, 12, 17, '#e4ddd0', -0.08, 6);
    for (let i = 0; i < 18; i++) trees.add(r() < 0.6 ? 'round' : 'poplar', -80 + r() * 160, r() < 0.5 ? topY + 1 : 6.5, r() < 0.5 ? backZ - 6 - r() * 12 : fz + 23 + r() * 10, 8 + r() * 8, GREENS[i % 5]);
    return spots;
  }

  // 2º CAMPO
  function campo2(group, F, T, time, r, B, Bshiny, trees, flats, lights) {
    const spots = [];
    const fz = F.halfW + F.runoffSide + 0.2, fx = F.halfL + F.runoffEnd + 0.2;
    // Green mesh fence all around (photo 2)
    fence(group, B, [-fx, -fz], [fx, -fz], 4.5, { every: 3 });
    fence(group, B, [-fx, fz], [fx, fz], 4.5, { every: 3 });
    fence(group, B, [-fx, -fz], [-fx, fz], 4.5, { every: 3 });
    fence(group, B, [fx, -fz], [fx, fz], 4.5, { every: 3 });
    // Red-and-white dugouts on the near touchline
    for (const x of [-6, 6]) dugout(B, x, -F.halfW - 2.2, 1, 3.6, { body: '#f4f4f4', roof: '#cf2a2a', seat: '#d33a3a' });
    // Near side: a concrete path with a railing, then the bank falls away
    B.box(2 * fx, 0.12, 2.2, '#b8b4aa', 0, 0.06, fz + 1.3);
    B.box(2 * fx, 0.5, 0.25, '#a9a59b', 0, 0.25, fz + 2.5);
    railing(B, [-fx, fz + 2.5], [fx, fz + 2.5], 0.5, 1.0, '#5d646a', 2.5);
    bank(group, 0, fz + 14, 160, 22, 0, -5, 0, '#4f8a3c');
    for (let i = 0; i < 8; i++) spots.push({ x: -25 + r() * 50, y: 0.12, z: fz + 1.2, ry: Math.PI, sit: false });
    // Far side: the grass slope goes up, with trees and a building on top
    bank(group, 0, -fz - 12, 160, 24, 9, 0, 0, '#4d7f39');
    bank(group, fx + 12, 0, 2 * fz + 30, 24, 8, 0, -Math.PI / 2, '#4a7b37');
    for (let i = 0; i < 26; i++) {
      if (r() < 0.6) {
        const z = -fz - 8 - r() * 14;
        trees.add('round', -60 + r() * 120, ((-fz - z) / 24) * 9 - 0.3, z, 9 + r() * 6, GREENS[i % 5]);
      } else {
        const x = fx + 6 + r() * 14;
        trees.add(r() < 0.5 ? 'round' : 'pine', x, ((x - fx) / 24) * 8 - 0.3, -30 + r() * 60, 9 + r() * 5, GREENS[i % 5]);
      }
    }
    B.box(16, 12, 12, '#c9a888', fx + 18, 9, -fz - 6);     // brick-coloured building top right
    B.box(16.4, 0.4, 12.4, '#9a8a7a', fx + 18, 15.2, -fz - 6);
    // A tall lattice pole on the corner, and slim light poles
    floodlight(B, group, lights, fx + 1.2, fz + 1.5, 19, 'lattice', T, time, 2.4);
    [[-fx - 0.8, -fz - 0.8], [fx + 0.8, -fz - 0.8], [-fx - 0.8, fz + 0.8]].forEach(([x, z]) => floodlight(B, group, lights, x, z, 15, 'mast', T, time, 2.2));
    // Flats on the hillside above the trees
    flats.add(-10, -78, 36, 12, 18, '#efe9de', 0.1, 9);
    flats.add(48, -70, 26, 12, 15, '#e6ddcf', -0.3, 9);
    return spots;
  }

  // ── SKY ──────────────────────────────────────────────────
  function buildSky(group, time, r, T, sunDir) {
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(900, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: {
          top: { value: lin(time.skyTop) },
          horizon: { value: lin(time.skyHorizon) },
          glow: { value: lin(time.sunGlow) },
          sunDir: { value: sunDir.clone() }
        },
        vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform vec3 top; uniform vec3 horizon; uniform vec3 glow; uniform vec3 sunDir; varying vec3 vP;' +
          'void main(){ float h = clamp(vP.y, 0.0, 1.0); vec3 c = mix(horizon, top, pow(h, 0.55));' +
          'float s = max(dot(normalize(vP), normalize(sunDir)), 0.0);' +
          'c += glow * (pow(s, 24.0) * 0.8 + pow(s, 3.0) * 0.18) * (1.0 - h * 0.5);' +
          'gl_FragColor = vec4(c, 1.0); }'
      })
    );
    sky.renderOrder = -10;
    group.add(sky);
    if (time.stars) {
      const pts = [];
      for (let i = 0; i < 900; i++) {
        const lon = r() * TAU, lat = 0.12 + Math.asin(r()) * 0.95;
        pts.push(Math.cos(lat) * Math.cos(lon) * 850, Math.sin(lat) * 850, Math.cos(lat) * Math.sin(lon) * 850);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      group.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xd6deff, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.8, fog: false, depthWrite: false })));
    }
    if (time.clouds) {
      const mat = new THREE.SpriteMaterial({ map: T.cloud, transparent: true, depthWrite: false, fog: false, opacity: 0.85 * time.clouds, color: time === TIMES.sunset ? lin('#ffc9a8') : 0xffffff });
      for (let i = 0; i < 26; i++) {
        const a = r() * TAU, d = 380 + r() * 380;
        const s = new THREE.Sprite(mat);
        s.position.set(Math.cos(a) * d, 110 + r() * 160, Math.sin(a) * d);
        s.scale.set(180 + r() * 160, 70 + r() * 50, 1);
        group.add(s);
      }
    }
    if (time !== TIMES.night) {
      const sun = new THREE.Sprite(new THREE.SpriteMaterial({ map: T.glow, color: lin(time.sunGlow), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      sun.position.copy(sunDir).multiplyScalar(800);
      sun.scale.set(140, 140, 1);
      group.add(sun);
    }
  }

  // ============================================================
  // BUILD
  // ============================================================
  function build(scene, info) {
    const T = textures();
    const F = info.field;
    const v = info.venue || { map: 'campo1', variant: 'renovado', time: 'day' };
    const time = TIMES[v.time] || TIMES.day;
    const r = rng(hashStr(v.map + '/' + v.variant));
    const group = new THREE.Group();
    group.name = 'venue';

    // Light: hemisphere + one "sun" (at night: the floodlights' combined light)
    const sunDir = new THREE.Vector3(Math.cos(time.sunAz) * Math.cos(time.sunEl), Math.sin(time.sunEl), Math.sin(time.sunAz) * Math.cos(time.sunEl)).normalize();
    const hemi = new THREE.HemisphereLight(lin(time.hemiSky), lin(time.hemiGround), time.hemiI);
    group.add(hemi);
    const sun = new THREE.DirectionalLight(lin(time.sunColor), time.sunI);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera;
    sc.left = -34; sc.right = 34; sc.top = 34; sc.bottom = -34; sc.near = 1; sc.far = 220;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    group.add(sun, sun.target);

    // The ground far around (grass) and the pitch
    // The grass around has a HOLE where the pitch is (two flat surfaces on top
    // of each other flicker from far away), and is cut into tiles so no
    // triangle is huge.
    const groundShape = new THREE.Shape();
    groundShape.moveTo(-900, -900); groundShape.lineTo(900, -900); groundShape.lineTo(900, 900); groundShape.lineTo(-900, 900); groundShape.lineTo(-900, -900);
    const pl = F.halfL + F.runoffEnd - 0.05, pw = F.halfW + F.runoffSide - 0.05;
    const hole = new THREE.Path();
    hole.moveTo(-pl, -pw); hole.lineTo(-pl, pw); hole.lineTo(pl, pw); hole.lineTo(pl, -pw); hole.lineTo(-pl, -pw);
    groundShape.holes.push(hole);
    const ground = new THREE.Mesh(new THREE.ShapeGeometry(groundShape), new THREE.MeshStandardMaterial({ color: lin(v.map === 'campo2' ? '#4c7f3a' : '#557f40'), roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;   // the shape's +y becomes −z: the hole is symmetric, so that's fine
    ground.position.y = -0.03;
    ground.receiveShadow = true;
    group.add(ground);
    buildPitch(group, F, v.variant);
    buildGoals(group, F);

    // Venue-specific parts
    const solid = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05 });
    const B = Builder(), Bshiny = Builder(), trees = Trees(), flats = Flats();
    const lights = [];
    let spots;
    if (v.map === 'campo2') spots = campo2(group, F, T, time, r, B, Bshiny, trees, flats, lights);
    else if (v.variant === 'antigo') spots = campo1Antigo(group, F, T, time, r, B, Bshiny, trees, flats, lights);
    else spots = campo1Renovado(group, F, T, time, r, B, Bshiny, trees, flats, lights);
    const merged = B.build(solid);
    if (merged) group.add(merged);
    const shiny = Bshiny.build(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.3 }));
    if (shiny) group.add(shiny);
    trees.build(group, r);
    flats.build(group, T, time);
    // City and hills (towards the far side and the ends, never on top of the venue)
    const near = Math.max(F.halfL, F.halfW) + 40;
    cityAndHills(group, r, {
      r0: near + 90, r1: 480, houses: 320,
      avoid: (x, z) => Math.abs(x) < F.halfL + 60 && Math.abs(z) < F.halfW + 70,
      hill: time === TIMES.night ? '#1b2a22' : time === TIMES.sunset ? '#5a5a52' : '#5d7d58'
    });
    buildSky(group, time, r, T, sunDir);
    // Floodlights: real beams (spotlights, no shadows) aimed at the pitch,
    // so at night the pitch is bright and everything around it stays dark.
    if (time.flood > 0 && lights.length) {
      const each = (2.3 / lights.length) * time.flood;
      lights.slice(0, 6).forEach(([x, h, z]) => {
        const l = new THREE.SpotLight(0xeef3ff, each, 0, 0.66, 0.55, 1);
        l.position.set(x, h, z);
        l.target.position.set(x * 0.35, 0, -z * 0.15);
        group.add(l, l.target);
      });
    }
    scene.add(group);

    // Fog and exposure for the time of day
    scene.fog = new THREE.Fog(lin(time.fog), time.fogNear, time.fogFar);
    scene.background = lin(time.skyHorizon);

    const focus = new THREE.Vector3();
    return {
      group, spots, time: v.time, exposure: time.exposure,
      // Keep the sun's shadow box centred on the action (sharp shadows on a big pitch)
      update(dt, at) {
        if (at) focus.set(at.x, 0, at.z);
        sun.target.position.copy(focus);
        sun.position.copy(focus).addScaledVector(sunDir, 120);
        if (time === TIMES.night) sun.position.copy(focus).add(new THREE.Vector3(-30, 110, 40));
        sun.target.updateMatrixWorld();
      },
      dispose() {
        scene.remove(group);
        group.traverse(o => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) [].concat(o.material).forEach(m => {
            if (m.map && !Object.values(TEX).includes(m.map)) m.map.dispose();
            m.dispose();
          });
        });
      }
    };
  }

  return { build, TIMES };
})();
