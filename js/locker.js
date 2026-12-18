// ============================================================
// CAMELIAS FC — The locker room (3D)
// ------------------------------------------------------------
// Before a match the team waits here. Walk around with WASD and
// the mouse, then click a teammate's picture on the whiteboard to
// vote for the CAPTAIN (online, click a game mode to vote for it).
//
//   Locker.open(opts)   build the room and start
//   Locker.state(s)     online: what the server says (votes, people)
//   Locker.reveal(r)    time's up: turn to the board, show the winner
//   Locker.close()      leave (the match starts)
//
// Look: white glazed bricks with beige grout, a light resin floor,
// and open cubbies of glossy black lacquer (a hanger, a shelf and
// space for shoes) with FLOATING benches in front: they only touch
// the floor at their ends. The lacquer reflects the room (a
// reflection map made from the room itself), like a black mirror.
//
// It uses the match's WebGL renderer (Render3D.renderer) with its
// own scene and camera, and the same mouse/keyboard code (Input).
// ============================================================
const Locker = (function () {
  'use strict';
  const LK = Shared.Locker, R = LK.ROOM, Maps = Shared.Maps;
  const $ = id => document.getElementById(id);
  const lin = c => new THREE.Color(c).convertSRGBToLinear();
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const WALK = 2.4, JOG = 4.0;      // m/s
  const BW = 1024, BH = 544;        // whiteboard canvas (same shape as the 3.2 × 1.7 m board)

  let S = null;                     // the open locker room (null when closed)

  // ── TEXTURES ─────────────────────────────────────────────
  function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  function tex(c, repeat) {
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 4;
    if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
    return t;
  }
  // A copy of a texture with its own tiling (they share the picture)
  function tiled(t, u, v) {
    const c = t.clone();
    c.needsUpdate = true;
    c.repeat.set(u, v);
    return c;
  }

  // White glazed bricks, light beige grout, running bond.
  // The picture is 0.96 m × 0.48 m: 4 bricks of 24 cm across, 6 rows of 8 cm.
  const BRICK_W = 0.96, BRICK_H = 0.48;
  function brickTexture() {
    const c = canvas(512, 256), g = c.getContext('2d');
    g.fillStyle = '#d9ccb2';
    g.fillRect(0, 0, 512, 256);
    const bw = 128, bh = 256 / 6, gap = 5;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let r = 0; r < 6; r++) {
      const off = r % 2 ? bw / 2 : 0;
      for (let x = -bw; x < 512 + bw; x += bw) {
        const X = x + off + gap / 2, Y = r * bh + gap / 2, W = bw - gap, H = bh - gap;
        const v = 236 + Math.floor(rnd() * 14);
        g.fillStyle = `rgb(${v},${v - 1},${v - 5})`;
        g.fillRect(X, Y, W, H);
        // Glaze: a soft shine along the top, a little shade at the bottom
        const gr = g.createLinearGradient(0, Y, 0, Y + H);
        gr.addColorStop(0, 'rgba(255,255,255,0.55)');
        gr.addColorStop(0.35, 'rgba(255,255,255,0)');
        gr.addColorStop(1, 'rgba(120,110,95,0.16)');
        g.fillStyle = gr;
        g.fillRect(X, Y, W, H);
      }
    }
    return tex(c, true);
  }
  // Light grey resin floor with fine speckles (one picture = 2 m)
  function floorTexture() {
    const c = canvas(512, 512), g = c.getContext('2d');
    g.fillStyle = '#c4c1ba';
    g.fillRect(0, 0, 512, 512);
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 9000; i++) {
      const v = Math.floor(rnd() * 3);
      g.fillStyle = ['rgba(90,88,84,0.35)', 'rgba(255,255,255,0.45)', 'rgba(150,140,125,0.35)'][v];
      g.fillRect(rnd() * 512, rnd() * 512, 1 + rnd() * 1.6, 1 + rnd() * 1.6);
    }
    return tex(c, true);
  }
  // A sign over a corridor: a pictogram and a word
  function signTexture(word, icon) {
    const c = canvas(512, 128), g = c.getContext('2d');
    g.fillStyle = '#10151c';
    g.fillRect(0, 0, 512, 128);
    g.fillStyle = '#f4f6ff';
    g.font = '800 64px Inter, system-ui, sans-serif';
    g.textBaseline = 'middle';
    g.fillText(word, 150, 68);
    g.strokeStyle = '#f4f6ff'; g.lineWidth = 7; g.lineCap = 'round';
    if (icon === 'shower') {
      g.beginPath(); g.moveTo(40, 30); g.lineTo(100, 30); g.lineTo(100, 44); g.stroke();
      g.beginPath(); g.arc(100, 52, 14, Math.PI, 0); g.stroke();
      for (let i = -2; i <= 2; i++) { g.beginPath(); g.moveTo(100 + i * 7, 74); g.lineTo(100 + i * 9, 100); g.stroke(); }
    } else {
      // Two little people
      for (const [x, skirt] of [[62, false], [112, true]]) {
        g.beginPath(); g.arc(x, 30, 10, 0, Math.PI * 2); g.fill();
        if (skirt) { g.beginPath(); g.moveTo(x - 16, 88); g.lineTo(x + 16, 88); g.lineTo(x, 46); g.fill(); }
        else g.fillRect(x - 11, 46, 22, 42);
        g.fillRect(x - 9, 88, 7, 26); g.fillRect(x + 2, 88, 7, 26);
      }
    }
    return tex(c);
  }

  // ── ROOM ─────────────────────────────────────────────────
  function buildRoom(team) {
    const scene = new THREE.Scene();
    scene.background = lin('#1a1d22');
    const T = { brick: brickTexture(), floor: floorTexture() };
    const kit = Humans.kitFor(team, 'MID');

    const M = {
      floor: new THREE.MeshStandardMaterial({ map: tiled(T.floor, 1, 1), roughness: 0.32, metalness: 0, envMapIntensity: 0.55 }),
      ceiling: new THREE.MeshStandardMaterial({ color: lin('#efeee9'), roughness: 0.92 }),
      // Black lacquer with a hint of green, polished like glass
      lacquer: new THREE.MeshPhysicalMaterial({ color: lin('#050907'), roughness: 0.08, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 0.95 }),
      chrome: new THREE.MeshStandardMaterial({ color: lin('#eef1f4'), roughness: 0.1, metalness: 1, envMapIntensity: 1.4 }),
      alu: new THREE.MeshStandardMaterial({ color: lin('#c9ced6'), roughness: 0.32, metalness: 0.85, envMapIntensity: 1 }),
      led: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
      shirt: new THREE.MeshStandardMaterial({ color: lin(kit.shirt), roughness: 0.75 }),
      towel: new THREE.MeshStandardMaterial({ color: lin('#f2f2ee'), roughness: 0.95 }),
      bag: new THREE.MeshStandardMaterial({ color: lin('#1b1f2a'), roughness: 0.6 }),
      shoe: new THREE.MeshStandardMaterial({ color: lin('#20242c'), roughness: 0.5 }),
      sole: new THREE.MeshStandardMaterial({ color: lin('#f4f6ff'), roughness: 0.6 }),
      dark: new THREE.MeshStandardMaterial({ color: lin('#262a31'), roughness: 0.4, metalness: 0.2 }),
      tile: new THREE.MeshStandardMaterial({ color: lin('#e9edf0'), roughness: 0.25, envMapIntensity: 0.6 }),
      mirror: new THREE.MeshStandardMaterial({ color: lin('#c8d3dc'), roughness: 0.02, metalness: 1, envMapIntensity: 1.6 })
    };
    const brick = (u, v) => new THREE.MeshStandardMaterial({ map: tiled(T.brick, u / BRICK_W, v / BRICK_H), roughness: 0.24, metalness: 0, envMapIntensity: 0.45 });
    const box = (w, h, d, mat, x, y, z, ry = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z); m.rotation.y = ry;
      scene.add(m);
      return m;
    };
    // A wall seen from inside: a plane of bricks facing direction `ry`
    const wall = (len, h, x, y, z, ry) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(len, h), brick(len, h));
      m.position.set(x, y, z); m.rotation.y = ry;
      scene.add(m);
      return m;
    };

    const X = R.halfX, Z = R.halfZ, H = R.height, rc = R.corner;
    const C = R.corridor, E = R.endRoom;

    // Floor and ceiling of the main room: a square with the two right corners rounded
    const shape = new THREE.Shape();
    shape.moveTo(-X, -Z); shape.lineTo(X - rc, -Z);
    shape.absarc(X - rc, -Z + rc, rc, -Math.PI / 2, 0, false);
    shape.lineTo(X, Z - rc);
    shape.absarc(X - rc, Z - rc, rc, 0, Math.PI / 2, false);
    shape.lineTo(-X, Z); shape.lineTo(-X, -Z);
    const fg = new THREE.ShapeGeometry(shape);
    fg.rotateX(Math.PI / 2);                 // shape y → +z (so z stays z)
    const uv = fg.attributes.uv;             // tile the floor every 2 m
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 2, uv.getY(i) / 2);
    const floorGeo = fg.clone();
    floorGeo.index && floorGeo.index.array.reverse();   // turn the faces up
    floorGeo.computeVertexNormals();
    const floor = new THREE.Mesh(floorGeo, M.floor);
    scene.add(floor);
    const ceil = new THREE.Mesh(fg, M.ceiling);
    ceil.position.y = H;
    scene.add(ceil);

    // Walls
    wall(2 * Z, H, -X, H / 2, 0, Math.PI / 2);                     // left
    wall(2 * X - rc, H, -rc / 2, H / 2, -Z, 0);                     // top (back)
    wall(2 * X - rc, H, -rc / 2, H / 2, Z, Math.PI);                // bottom (front)
    // Right wall: the board wall in the middle, two corridor openings
    const o0 = C.z - C.w / 2, o1 = C.z + C.w / 2;                   // opening from |z| = o0 to o1
    wall(2 * o0, H, X, H / 2, 0, -Math.PI / 2);
    for (const s of [-1, 1]) {
      const seg = (Z - rc) - o1;
      if (seg > 0.01) wall(seg, H, X, H / 2, s * (o1 + seg / 2), -Math.PI / 2);
      wall(C.w, H - 2.3, X, 2.3 + (H - 2.3) / 2, s * C.z, -Math.PI / 2);   // above the opening
      // Rounded corner (a quarter of a cylinder, seen from inside)
      const arc = new THREE.Mesh(
        new THREE.CylinderGeometry(rc, rc, H, 16, 1, true, s < 0 ? Math.PI / 2 : 0, Math.PI / 2),
        new THREE.MeshStandardMaterial({ map: tiled(T.brick, (Math.PI * rc / 2) / BRICK_W, H / BRICK_H), roughness: 0.24, envMapIntensity: 0.45, side: THREE.BackSide })
      );
      arc.position.set(X - rc, H / 2, s * (Z - rc));
      scene.add(arc);
    }

    // Corridors (to the showers at −z and the toilets at +z) and their rooms
    const CH = 2.3, EH = 2.7;
    for (const s of [-1, 1]) {
      const cz = s * C.z, x0 = X, x1 = X + C.len;
      box(C.len, 0.02, C.w, M.floor, (x0 + x1) / 2, 0.0, cz);
      box(C.len, 0.02, C.w, M.ceiling, (x0 + x1) / 2, CH, cz);
      wall(C.len, CH, (x0 + x1) / 2, CH / 2, cz - C.w / 2, 0);
      wall(C.len, CH, (x0 + x1) / 2, CH / 2, cz + C.w / 2, Math.PI);
      const lamp = box(0.8, 0.02, 0.3, M.led, (x0 + x1) / 2, CH - 0.02, cz);
      lamp.userData.light = true;
      // The room at the end
      const ex0 = x1, ex1 = x1 + E.len, ez0 = cz - E.w / 2, ez1 = cz + E.w / 2;
      box(E.len, 0.02, E.w, M.tile, (ex0 + ex1) / 2, 0.0, cz);
      box(E.len, 0.02, E.w, M.ceiling, (ex0 + ex1) / 2, EH, cz);
      wall(E.w, EH, ex1, EH / 2, cz, -Math.PI / 2);
      wall(E.len, EH, (ex0 + ex1) / 2, EH / 2, ez0, 0);
      wall(E.len, EH, (ex0 + ex1) / 2, EH / 2, ez1, Math.PI);
      const side = (E.w - C.w) / 2;
      wall(side, EH, ex0, EH / 2, ez0 + side / 2, Math.PI / 2);
      wall(side, EH, ex0, EH / 2, ez1 - side / 2, Math.PI / 2);
      wall(C.w, EH - CH, ex0, CH + (EH - CH) / 2, cz, Math.PI / 2);
      box(1.0, 0.02, 0.3, M.led, (ex0 + ex1) / 2, EH - 0.02, cz).userData.light = true;
      if (s < 0) {
        // Showers: chrome pipes and heads along the far wall, a drain
        for (const k of [-1, 0, 1]) {
          const z = cz + k * 1.2;
          box(0.04, 1.2, 0.04, M.chrome, ex1 - 0.06, 1.5, z);
          box(0.32, 0.04, 0.04, M.chrome, ex1 - 0.2, 2.1, z);
          const head = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.06, 0.05, 16), M.chrome);
          head.position.set(ex1 - 0.36, 2.06, z);
          scene.add(head);
          box(0.06, 0.06, 0.12, M.chrome, ex1 - 0.06, 1.1, z);
        }
        box(0.3, 0.01, 0.3, M.dark, (ex0 + ex1) / 2, 0.012, cz);
      } else {
        // Toilets: two stalls of black lacquer against the far wall
        // (doors a little open), two basins and a mirror on the outer wall.
        for (const k of [-1, 0, 1]) box(1.4, 2.0, 0.04, M.lacquer, ex1 - 0.7, 1.05, cz + k * 1.05);
        for (const k of [-1, 1]) {
          const z = cz + k * 0.525;
          box(0.42, 0.42, 0.55, M.tile, ex1 - 0.32, 0.21, z);
          box(0.04, 2.0, 0.8, M.lacquer, ex1 - 1.55, 1.05, z + k * 0.12, k * 0.5);
        }
        const wz = ez1 - 0.02;
        box(1.7, 0.8, 0.02, M.mirror, ex0 + 1.2, 1.55, wz);
        for (const k of [0.75, 1.65]) {
          box(0.5, 0.12, 0.42, M.tile, ex0 + k, 0.85, wz - 0.22);
          box(0.03, 0.2, 0.03, M.chrome, ex0 + k, 1.0, wz - 0.05);
        }
      }
      // A sign over the opening, inside the main room
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.3),
        new THREE.MeshBasicMaterial({ map: signTexture(s < 0 ? 'SHOWERS' : 'WC', s < 0 ? 'shower' : 'wc'), toneMapped: false }));
      sign.position.set(X - 0.02, 2.55, cz);
      sign.rotation.y = -Math.PI / 2;
      scene.add(sign);
    }

    // Ceiling LED panels (the room's light; they also shine in the lacquer)
    const panels = [[-3.4, -2.4], [-3.4, 2.4], [0.4, -2.4], [0.4, 2.4], [3.8, 0]];
    for (const [x, z] of panels) {
      const p = box(1.2, 0.02, 0.6, M.led, x, H - 0.012, z);
      p.userData.light = true;
    }

    // ── LOCKERS ──
    const lockers = buildLockers(scene, M);

    // ── WHITEBOARD ──
    const B = R.board;
    const boardCanvas = canvas(BW, BH);
    const boardTex = tex(boardCanvas);
    const board = new THREE.Mesh(new THREE.PlaneGeometry(B.w, B.h), new THREE.MeshBasicMaterial({ map: boardTex, toneMapped: false }));
    board.position.set(X - 0.035, B.y + B.h / 2, B.z);
    board.rotation.y = -Math.PI / 2;
    scene.add(board);
    // Aluminium frame and a marker tray
    const fr = 0.035;
    box(fr, fr, B.w + 2 * fr, M.alu, X - 0.03, B.y - fr / 2, B.z);
    box(fr, fr, B.w + 2 * fr, M.alu, X - 0.03, B.y + B.h + fr / 2, B.z);
    box(fr, B.h, fr, M.alu, X - 0.03, B.y + B.h / 2, B.z - B.w / 2 - fr / 2);
    box(fr, B.h, fr, M.alu, X - 0.03, B.y + B.h / 2, B.z + B.w / 2 + fr / 2);
    box(0.08, 0.02, 0.8, M.alu, X - 0.06, B.y - 0.05, B.z + 0.6);
    for (const [k, col] of [[0, '#1d3a8a'], [1, '#c8202a'], [2, '#14161f']]) {
      const pen = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.13, 8), new THREE.MeshStandardMaterial({ color: lin(col), roughness: 0.5 }));
      pen.rotation.x = Math.PI / 2;
      pen.position.set(X - 0.06, B.y - 0.03, B.z + 0.4 + k * 0.08);
      scene.add(pen);
    }

    // ── LIGHT ──
    scene.add(new THREE.HemisphereLight(lin('#ffffff'), lin('#9a958d'), 0.55));
    for (const [x, z] of panels) {
      const l = new THREE.PointLight(lin('#fff8ee'), 0.42, 11, 1.2);
      l.position.set(x, H - 0.25, z);
      scene.add(l);
    }
    for (const s of [-1, 1]) {
      const l = new THREE.PointLight(lin('#fff8ee'), 0.5, 7, 1.2);
      l.position.set(X + C.len + E.len / 2, 2.3, s * C.z);
      scene.add(l);
    }

    return { scene, board, boardCanvas, boardTex, lockers, M, T };
  }

  // The cubbies along the left wall (vertical strip) and the top and bottom
  // walls (2/3 of the width), with the floating benches in front.
  function buildLockers(scene, M) {
    const X = R.halfX, Z = R.halfZ, D = R.lockerDepth, BD = R.benchDepth;
    const TALL = 2.3, SEAT = 0.45, SLAB = 0.05;
    // Each strip: start point, direction along it (t) and out of the wall (n)
    const strips = [
      { name: 'left', ox: -X, oz: -Z + D, tx: 0, tz: 1, nx: 1, nz: 0, len: 2 * Z - 2 * D },
      { name: 'top', ox: -X, oz: -Z, tx: 1, tz: 0, nx: 0, nz: 1, len: R.lockerEndX + X },
      { name: 'bottom', ox: -X, oz: Z, tx: 1, tz: 0, nx: 0, nz: -1, len: R.lockerEndX + X }
    ];
    const parts = { divider: [], shelf: [], back: [], top: [], rail: [], shoeBar: [], cross: [] };
    const seats = [], hooks = [];
    const at = (s, along, out) => ({ x: s.ox + s.tx * along + s.nx * out, z: s.oz + s.tz * along + s.nz * out });
    const yawOf = s => Math.atan2(s.nx, s.nz);   // facing out of the wall
    for (const s of strips) {
      const n = Math.max(1, Math.round(s.len / R.unit));
      const uw = s.len / n;
      const ry = Math.atan2(s.tx, s.tz) - Math.PI / 2;   // box x-axis along the strip
      const put = (list, along, out, y, w, h, d) => { const p = at(s, along, out); list.push({ x: p.x, y, z: p.z, ry, w, h, d }); };
      put(parts.back, s.len / 2, 0.015, TALL / 2, s.len, TALL, 0.03);
      put(parts.top, s.len / 2, D / 2, TALL + 0.015, s.len, 0.03, D);
      for (let i = 0; i <= n; i++) put(parts.divider, i * uw, D / 2, TALL / 2, 0.025, TALL, D);
      for (let i = 0; i < n; i++) {
        const mid = (i + 0.5) * uw;
        put(parts.shelf, mid, D / 2, 1.98, uw - 0.025, 0.025, D);
        put(parts.rail, mid, D * 0.5, 1.8, uw - 0.04, 0.022, 0.022);
        // Shoe space: a few chrome bars low down, under the bench
        for (const k of [0.18, 0.3, 0.42]) put(parts.shoeBar, mid, k, 0.1 + k * 0.08, uw - 0.04, 0.016, 0.016);
        const hp = at(s, mid, D * 0.5);
        hooks.push({ x: hp.x, z: hp.z, ry: yawOf(s), strip: s.name, i });
      }
      // The floating bench in front (a glossy slab) with chrome bars under it
      // (the top and bottom benches start where the left one ends, so they don't overlap)
      const benchStart = s.name === 'left' ? 0 : D + BD, benchLen = s.len - benchStart;
      put(parts.back, benchStart + benchLen / 2, D + BD / 2, SEAT, benchLen, SLAB, BD);
      for (let a = benchStart + 0.3; a < s.len - 0.1; a += 0.6) put(parts.cross, a, D + BD / 2, SEAT - SLAB / 2 - 0.02, 0.03, 0.03, BD - 0.04);
      // Seats for people sitting on it
      for (let a = benchStart + 0.6; a < s.len - 0.4; a += 0.95) {
        const p = at(s, a, D + BD * 0.5 + 0.3);
        seats.push({ x: p.x, z: p.z, face: yawOf(s), strip: s.name });
      }
    }
    // Legs only at the bench ends (where the benches meet, and the free ends)
    const legs = [];
    for (const sz of [-1, 1]) {
      legs.push({ x: -X + D + BD / 2, z: sz * (Z - D - BD / 2) });                 // the corner where two benches meet
      legs.push({ x: R.lockerEndX - 0.05, z: sz * (Z - D - BD / 2) });            // the free end
    }
    // Build: one InstancedMesh per kind of part (few draw calls)
    const inst = (list, mat) => {
      if (!list.length) return;
      const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, list.length);
      const o = new THREE.Object3D();
      list.forEach((q, i) => {
        o.position.set(q.x, q.y, q.z); o.rotation.set(0, q.ry, 0); o.scale.set(q.w, q.h, q.d); o.updateMatrix();
        mesh.setMatrixAt(i, o.matrix);
      });
      scene.add(mesh);
    };
    inst(parts.back, M.lacquer);
    inst(parts.top, M.lacquer);
    inst(parts.divider, M.lacquer);
    inst(parts.shelf, M.lacquer);
    inst(parts.rail, M.chrome);
    inst(parts.shoeBar, M.chrome);
    inst(parts.cross, M.chrome);
    inst(legs.map(l => ({ x: l.x, y: (SEAT - SLAB / 2) / 2, z: l.z, ry: 0, w: 0.06, h: SEAT - SLAB / 2, d: 0.06 })), M.lacquer);

    // Things people left: shirts on hangers, towels, bags and boots
    let seed = 5;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const shirtGeo = new THREE.BoxGeometry(0.46, 0.58, 0.05);
    const sleeveGeo = new THREE.BoxGeometry(0.16, 0.18, 0.05);
    const bootGeo = new THREE.BoxGeometry(0.09, 0.09, 0.27), soleGeo = new THREE.BoxGeometry(0.095, 0.02, 0.28);
    hooks.forEach(h => {
      const r = rnd();
      if (r < 0.55) {
        const g = new THREE.Group();
        const body = new THREE.Mesh(shirtGeo, r < 0.4 ? M.shirt : M.towel);
        body.position.y = -0.33;
        g.add(body);
        if (r < 0.4) for (const k of [-1, 1]) { const sl = new THREE.Mesh(sleeveGeo, M.shirt); sl.position.set(k * 0.27, -0.12, 0); sl.rotation.z = k * 0.5; g.add(sl); }
        const hanger = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.008, 4, 12, Math.PI), M.chrome);
        hanger.rotation.z = 0; hanger.position.y = -0.04; hanger.scale.y = 0.25;
        g.add(hanger);
        g.position.set(h.x, 1.8, h.z);
        g.rotation.y = h.ry;
        scene.add(g);
      }
      if (rnd() < 0.5) {
        // A pair of boots on the shoe bars
        const pair = new THREE.Group();
        for (const k of [-0.07, 0.07]) {
          const boot = new THREE.Mesh(bootGeo, M.shoe);
          boot.position.set(k, 0.18, 0);
          const sole = new THREE.Mesh(soleGeo, M.sole);
          sole.position.set(k, 0.13, 0);
          pair.add(boot, sole);
        }
        pair.position.set(h.x, 0, h.z);
        pair.rotation.y = h.ry;
        scene.add(pair);
      }
    });
    // Bags on the benches
    seats.filter(() => rnd() < 0.22).forEach(s => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.28, 0.3), M.bag);
      b.position.set(s.x - Math.sin(s.face) * 0.42, 0.62, s.z - Math.cos(s.face) * 0.42);   // on the seat
      b.rotation.y = s.face + (rnd() - 0.5) * 0.5;
      scene.add(b);
      s.taken = true;
    });
    return { seats, hooks };
  }

  // The room reflects itself: render it once into a blurred cube map
  // (PMREM) and use that for every shiny surface.
  function makeReflections(renderer, room) {
    const pm = new THREE.PMREMGenerator(renderer);
    room.scene.position.y = -1.4;              // the cube camera sits at 1.4 m above the floor
    room.scene.updateMatrixWorld(true);
    const rt = pm.fromScene(room.scene, 0.02, 0.1, 40);
    room.scene.position.y = 0;
    room.scene.updateMatrixWorld(true);
    room.scene.environment = rt.texture;
    pm.dispose();
    return rt;
  }

  // ── WHITEBOARD ───────────────────────────────────────────
  const imgs = {};
  function portraitImg(charId, team) {
    const key = charId + ':' + team;
    if (!imgs[key]) {
      const c = Shared.CHARACTERS.find(x => x.id === charId);
      imgs[key] = (c && Humans.portrait(c, team)) || null;
      if (imgs[key]) imgs[key].onload = () => { if (S) S.boardDirty = true; };
    }
    return imgs[key];
  }

  // 75 → "1:15"
  function clock(s) { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

  function rr(g, x, y, w, h, r) { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); }

  function drawBoard() {
    const g = S.room.boardCanvas.getContext('2d');
    const hits = [];
    // White board with a faint marker haze
    g.fillStyle = '#fbfcfd';
    g.fillRect(0, 0, BW, BH);
    const haze = g.createLinearGradient(0, 0, BW, BH);
    haze.addColorStop(0, 'rgba(180,195,215,0.10)'); haze.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = haze; g.fillRect(0, 0, BW, BH);

    const blue = '#1d3a8a', red = '#c8202a', ink = '#14161f', gold = '#d99a00';
    const cands = S.people.filter(p => p.human);
    const solo = cands.length <= 1;
    const left = Math.max(0, Math.ceil(S.left));
    g.textBaseline = 'top';
    g.fillStyle = blue;
    g.font = '800 46px "Segoe Print", "Comic Sans MS", "Marker Felt", Inter, sans-serif';
    g.fillText(S.result ? 'OUR CAPTAIN' : 'CAPTAIN VOTE', 34, 22);
    g.fillStyle = left <= 5 && !S.result ? red : ink;
    g.font = '800 46px Inter, system-ui, sans-serif';
    g.textAlign = 'right';
    g.fillText(S.result ? '✓' : clock(left), BW - 34, 22);
    g.textAlign = 'left';
    g.fillStyle = '#56607a';
    g.font = '600 22px Inter, system-ui, sans-serif';
    g.fillText(S.result ? '' : solo ? 'Only you on this team, so you are the captain!' : 'Click a teammate\'s picture to vote', 36, 78);

    // Cards
    const modes = S.modes && S.modes.choices.length > 1 ? S.modes : null;
    const areaY = 116, areaH = (modes ? 300 : 400);
    const n = Math.max(1, cands.length);
    const cols = Math.min(n, 5), rows = Math.ceil(n / 5);
    const cw = Math.min(n <= 2 ? 230 : 176, (BW - 60) / cols - 18), chh = Math.min(areaH / rows - 12, n <= 2 ? 330 : 300);
    const pic = Math.min(cw - 16, chh - 74);
    const startX = (BW - (cols * (cw + 18) - 18)) / 2;
    const winner = S.result ? S.result.captain : (solo && cands[0] ? cands[0].id : null);
    cands.forEach((p, i) => {
      const r = Math.floor(i / 5), c = i % 5;
      const rowN = Math.min(5, n - r * 5);
      const rx = (BW - (rowN * (cw + 18) - 18)) / 2;
      const x = (rows > 1 ? rx : startX) + c * (cw + 18), y = areaY + r * (chh + 12);
      const isWin = winner === p.id, mine = S.myVote === p.id, hover = S.hover && S.hover.kind === 'cand' && S.hover.id === p.id;
      if (isWin) { g.shadowColor = 'rgba(255,190,0,0.9)'; g.shadowBlur = 26; }
      g.fillStyle = isWin ? '#fff6d8' : '#ffffff';
      rr(g, x, y, cw, chh, 14); g.fill();
      g.shadowBlur = 0;
      g.lineWidth = isWin ? 7 : mine ? 6 : hover ? 5 : 2.5;
      g.strokeStyle = isWin ? gold : mine ? '#2f6bff' : hover ? '#f0b400' : '#c5cbd6';
      rr(g, x, y, cw, chh, 14); g.stroke();
      const im = portraitImg(p.charId, S.team);
      const px = x + (cw - pic) / 2, py = y + 8;
      g.fillStyle = S.team === 0 ? '#e7eeff' : '#ffe9e7';
      rr(g, px, py, pic, pic, 10); g.fill();
      if (im && im.complete && im.naturalWidth) { g.save(); rr(g, px, py, pic, pic, 10); g.clip(); g.drawImage(im, px, py, pic, pic); g.restore(); }
      g.fillStyle = ink;
      g.font = `800 ${cw < 130 ? 18 : 22}px Inter, system-ui, sans-serif`;
      g.textAlign = 'center';
      const label = p.name.length > 12 ? p.name.slice(0, 11) + '…' : p.name;
      g.fillText(label + (p.isMe ? ' (you)' : ''), x + cw / 2, py + pic + 8);
      // Votes: a number and tally marks
      const v = (S.tallies && S.tallies[p.id]) || 0;
      g.fillStyle = v ? blue : '#9aa3b5';
      g.font = '800 24px Inter, system-ui, sans-serif';
      g.fillText(solo ? 'C' : `${v} vote${v === 1 ? '' : 's'}`, x + cw / 2, py + pic + 36);
      g.textAlign = 'left';
      if (isWin) {
        // Captain's armband badge
        g.fillStyle = gold; g.beginPath(); g.arc(x + cw - 16, y + 16, 22, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#fff'; g.font = '900 28px Inter, sans-serif'; g.textAlign = 'center'; g.fillText('C', x + cw - 16, y + 2); g.textAlign = 'left';
      }
      if (!p.isMe && !solo) hits.push({ kind: 'cand', id: p.id, x, y, w: cw, h: chh });
    });

    // Game modes (online, when there is a choice)
    if (modes) {
      const y = BH - 112;
      g.strokeStyle = '#d5dae3'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(30, y - 14); g.lineTo(BW - 30, y - 14); g.stroke();
      g.fillStyle = blue;
      g.font = '800 26px "Segoe Print", "Comic Sans MS", Inter, sans-serif';
      g.fillText('GAME MODE', 34, y + 4);
      const ch = modes.choices, bw = Math.min(150, (BW - 250) / ch.length - 10), bx0 = 230;
      ch.forEach((id, i) => {
        const x = bx0 + i * (bw + 10), mode = Maps.MODES[id];
        const win = S.result && S.result.mode === id, mine = S.myMode === id, hover = S.hover && S.hover.kind === 'mode' && S.hover.id === id;
        g.fillStyle = win ? '#fff6d8' : mine ? '#e6eeff' : '#ffffff';
        rr(g, x, y - 6, bw, 84, 12); g.fill();
        g.lineWidth = win ? 6 : mine ? 5 : hover ? 4 : 2;
        g.strokeStyle = win ? gold : mine ? '#2f6bff' : hover ? '#f0b400' : '#c5cbd6';
        rr(g, x, y - 6, bw, 84, 12); g.stroke();
        g.fillStyle = ink; g.textAlign = 'center';
        g.font = '800 22px Inter, system-ui, sans-serif';
        g.fillText(mode.size + ' v ' + mode.size, x + bw / 2, y + 4);
        g.font = '600 14px Inter, system-ui, sans-serif'; g.fillStyle = '#56607a';
        g.fillText(mode.oneNet ? 'one net' : 'full pitch', x + bw / 2, y + 30);
        const mv = (S.modeTallies && S.modeTallies[id]) || 0;
        g.fillStyle = mv ? blue : '#9aa3b5'; g.font = '800 16px Inter, system-ui, sans-serif';
        g.fillText(`${mv} vote${mv === 1 ? '' : 's'}${id === modes.def && !S.result ? ' · ★' : ''}`, x + bw / 2, y + 52);
        g.textAlign = 'left';
        if (!S.result) hits.push({ kind: 'mode', id, x, y: y - 6, w: bw, h: 84 });
      });
    }
    S.hits = hits;
    S.room.boardTex.needsUpdate = true;
    S.boardDirty = false;
  }

  // Which board item is under a screen point (ndc −1..1)?
  const ray = new THREE.Raycaster();
  function boardHit(ndcX, ndcY) {
    ray.setFromCamera({ x: ndcX, y: ndcY }, S.camera);
    const hit = ray.intersectObject(S.room.board)[0];
    if (!hit || hit.distance > 9 || !hit.uv) return null;
    const px = hit.uv.x * BW, py = (1 - hit.uv.y) * BH;
    return S.hits.find(h => px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h) || null;
  }

  // ── PEOPLE ───────────────────────────────────────────────
  function addPerson(p) {
    const view = Humans.build({ id: p.id, team: S.team, role: p.role || 'MID', charId: p.charId, name: p.name, nick: p.human ? p.name : null });
    S.room.scene.add(view.group);
    const sp = LK.spawn(S.views.size);
    const v = { view, p, x: sp.x, z: sp.z, yaw: sp.yaw, tx: sp.x, tz: sp.z, tyaw: sp.yaw, vx: 0, vz: 0, seat: null, t: 0 };
    if (!p.human) {
      const free = S.room.lockers.seats.filter(s => !s.taken);
      const seat = free[Math.floor(Math.random() * free.length)];
      if (seat) { seat.taken = true; v.seat = seat; v.x = seat.x; v.z = seat.z; }
    }
    S.views.set(p.id, v);
  }

  // ── OPEN / UPDATE / CLOSE ────────────────────────────────
  // opts = {
  //   team, people: [{ id, name, charId, role, human, isMe }],
  //   duration (s), solo, modes: { choices, def } | null,
  //   send(msg) (online) | null, onDone(result) (offline: when the visit ends)
  // }
  function open(opts) {
    if (S) close();
    Render3D.init($('game-canvas-container'));
    const renderer = Render3D.renderer;
    const room = buildRoom(opts.team);
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 60);
    S = {
      opts, room, camera, renderer, team: opts.team,
      people: opts.people, views: new Map(),
      me: opts.people.find(p => p.isMe) || null,
      left: opts.duration, endsAt: performance.now() + opts.duration * 1000,
      tallies: {}, myVote: null, modeTallies: {}, myMode: null, modes: opts.modes || null,
      hits: [], hover: null, boardDirty: true, result: null, reveal: null,
      x: 0, z: 0, yaw: Math.PI / 2, basePitch: 0, sendT: 0, last: null, raf: 0, readySent: false
    };
    S.envRT = makeReflections(renderer, room);
    for (const p of S.people) if (!p.isMe) addPerson(p);
    const sp = LK.spawn(S.people.findIndex(p => p.isMe));
    S.x = sp.x; S.z = sp.z;
    Input.reset(Math.PI / 2);
    S.basePitch = Input.camera.pitch;
    renderer.toneMappingExposure = 1.0;
    // Show the locker HUD instead of the match HUD
    document.body.classList.add('in-locker');
    $('locker-ui').hidden = false;
    $('locker-team').textContent = S.team === 0 ? 'CAMELIAS' : 'RIVALS';
    $('btn-locker-ready').textContent = opts.solo ? 'Skip →' : 'I\'m ready';
    $('btn-locker-ready').disabled = false;
    $('locker-hint').textContent = opts.solo
      ? 'Have a look around (WASD + mouse). Your team is waiting outside!'
      : 'Walk with WASD, look with the mouse. Click a teammate\'s picture on the board to vote for captain' + (S.modes && S.modes.choices.length > 1 ? ', and click a game mode.' : '.');
    $('locker-status').textContent = '';
    $('game-canvas-container').addEventListener('mousedown', onClick);
    $('game-canvas-container').addEventListener('mousemove', onMouse);
    resize();
    S.raf = requestAnimationFrame(loop);
  }

  let mouseNdc = null;
  function onMouse(e) {
    const r = S && S.renderer.domElement.getBoundingClientRect();
    if (!r) return;
    mouseNdc = { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1 };
  }
  // With the mouse captured (or turning the camera), you aim with the crosshair;
  // before that, the normal mouse pointer works too.
  function aimWithCross() { return Input.locked || Input.fallbackMouse; }
  function pointNdc() { return aimWithCross() ? { x: 0, y: 0 } : mouseNdc; }

  function onClick(e) {
    if (!S || S.result || e.button !== 0) return;
    onMouse(e);
    const at = pointNdc();
    if (!at) return;
    const h = boardHit(at.x, at.y);
    if (!h) return;
    S.clickedAt = performance.now();
    if (h.kind === 'cand') {
      S.myVote = h.id;
      if (S.opts.send) S.opts.send({ t: 'vote', pid: h.id });
      Sfx.click();
    } else if (h.kind === 'mode') {
      S.myMode = h.id;
      if (S.opts.send) S.opts.send({ t: 'mvote', mode: h.id });
      Sfx.click();
    }
    S.boardDirty = true;
  }

  function ready() {
    if (!S || S.result) return;
    if (S.opts.solo) { finishSolo(); return; }
    if (S.readySent) return;
    S.readySent = true;
    if (S.opts.send) S.opts.send({ t: 'lkready' });
    $('btn-locker-ready').disabled = true;
    $('btn-locker-ready').textContent = 'Ready ✓';
  }

  function finishSolo() {
    const me = S.people.find(p => p.isMe);
    reveal({ captain: me ? me.id : null, mode: null }).then(() => { if (S && S.opts.onDone) S.opts.onDone(); });
  }

  // Online: the server's view of the room
  function state(s) {
    if (!S) return;
    S.left = s.left;
    S.endsAt = performance.now() + s.left * 1000;
    S.tallies = s.v || {};
    S.modeTallies = s.mv || {};
    // (just after a click the server may not have my vote yet: keep mine)
    const fresh = performance.now() - (S.clickedAt || 0) > 500;
    if (fresh && s.my !== undefined) S.myVote = s.my;
    if (fresh && s.mm !== undefined) S.myMode = s.mm;
    for (const [id, x, z, yaw] of s.pos || []) {
      const v = S.views.get(id);
      if (v && !v.seat) { v.tx = x; v.tz = z; v.tyaw = yaw; }
    }
    $('locker-status').textContent = s.tot > 1 ? `${s.rdy || 0} / ${s.tot} ready` : '';
    S.boardDirty = true;
  }

  // Time's up: the camera turns to the board and the winner lights up.
  function reveal(r) {
    return new Promise(done => {
      if (!S) return done();
      S.result = r;
      S.reveal = { t: 0, from: { x: S.x, z: S.z, yaw: S.yaw, pitch: Input.camera.pitch - S.basePitch }, done };
      S.boardDirty = true;
      Input.releaseLock();
      const cap = S.people.find(p => p.id === r.captain);
      UI.showBanner(!cap ? 'TO THE PITCH!' : cap.isMe ? 'YOU ARE THE CAPTAIN!' : `CAPTAIN: ${cap.name.toUpperCase()}`, 2600, true);
      $('btn-locker-ready').disabled = true;
      $('locker-timer').textContent = '✓';
      const gm = r.mode && Shared.Maps.MODES[r.mode];
      $('locker-hint').textContent = (gm ? `${gm.name} · ${gm.desc}. ` : '') + 'To the pitch!';
      Sfx.whistle(2);
    });
  }

  function loop(ts) {
    if (!S) return;
    S.raf = requestAnimationFrame(loop);
    const dt = S.last === null ? 0.016 : Math.min(0.1, (ts - S.last) / 1000);
    S.last = ts;
    S.left = Math.max(0, (S.endsAt - performance.now()) / 1000);
    const prevSec = Math.ceil(S.left + dt);
    if (Math.ceil(S.left) !== prevSec) S.boardDirty = true;
    if (S.opts.solo && S.left <= 0 && !S.result) finishSolo();

    // Me: walk (first person)
    const cam = S.camera;
    if (S.reveal) {
      // Glide to a spot in front of the board, looking at it
      const rv = S.reveal;
      rv.t += dt;
      const k = Math.min(1, rv.t / 1.2), e = k * k * (3 - 2 * k);
      const tx = R.halfX - 3.4, tz = 0, tyaw = Math.PI / 2, tp = 0.02;
      S.x = rv.from.x + (tx - rv.from.x) * e;
      S.z = rv.from.z + (tz - rv.from.z) * e;
      const dy = Math.atan2(Math.sin(tyaw - rv.from.yaw), Math.cos(tyaw - rv.from.yaw));
      S.yaw = rv.from.yaw + dy * e;
      const pitch = rv.from.pitch + (tp - rv.from.pitch) * e;
      cam.position.set(S.x, R.eye, S.z);
      cam.lookAt(S.x + Math.sin(S.yaw) * Math.cos(pitch), R.eye + Math.sin(pitch), S.z + Math.cos(S.yaw) * Math.cos(pitch));
      if (rv.t > LK.TIME.reveal && rv.done) { const d = rv.done; rv.done = null; d(); }
    } else {
      const { input } = Input.update(dt, { me: null, ball: null });
      const speed = input.sprint ? JOG : WALK;
      const nx = S.x + input.mx * speed * dt, nz = S.z + input.mz * speed * dt;
      const c = LK.clampWalker(nx, nz);
      S.x = c.x; S.z = c.z;
      S.yaw = Input.camera.yaw;
      const pitch = clamp((Input.camera.pitch - S.basePitch) * 1.1, -1.2, 1.1);
      const bob = Math.hypot(input.mx, input.mz) > 0.1 ? Math.sin(ts / 1000 * (input.sprint ? 13 : 9)) * 0.025 : 0;
      cam.position.set(S.x, R.eye + bob, S.z);
      cam.lookAt(S.x + Math.sin(S.yaw) * Math.cos(pitch), R.eye + bob + Math.sin(pitch), S.z + Math.cos(S.yaw) * Math.cos(pitch));
      // Online: tell the others where I am (10 times a second)
      if (S.opts.send && (S.sendT -= dt) <= 0) {
        S.sendT = 0.1;
        S.opts.send({ t: 'lk', x: +S.x.toFixed(2), z: +S.z.toFixed(2), yaw: +S.yaw.toFixed(2) });
      }
      // What's under the crosshair (or the mouse)?
      const at = pointNdc();
      const h = at ? boardHit(at.x, at.y) : null;
      const key = h ? h.kind + h.id : '';
      if (key !== (S.hover ? S.hover.kind + S.hover.id : '')) { S.hover = h; S.boardDirty = true; }
      $('locker-cross').classList.toggle('on', aimWithCross());
      $('locker-cross').classList.toggle('hot', !!h);
    }

    // The others: walking people glide to where the server says; bots sit
    S.views.forEach(v => {
      let anim = 'idle';
      if (v.seat) {
        v.view.update({ x: v.seat.x, y: 0, z: v.seat.z, vx: 0, vy: 0, vz: 0, facing: v.seat.face, benchFace: v.seat.face, anim: 'bench', animT: 0, sentOff: 0, state: 'normal' }, dt, { clock: ts / 1000, noRing: true });
        return;
      }
      const ox = v.x, oz = v.z;
      const k = 1 - Math.exp(-10 * dt);
      v.x += (v.tx - v.x) * k; v.z += (v.tz - v.z) * k;
      v.yaw += Math.atan2(Math.sin(v.tyaw - v.yaw), Math.cos(v.tyaw - v.yaw)) * k;
      v.vx = (v.x - ox) / Math.max(dt, 1e-3); v.vz = (v.z - oz) / Math.max(dt, 1e-3);
      const sp = Math.hypot(v.vx, v.vz);
      const facing = sp > 0.3 ? Math.atan2(v.vx, v.vz) : v.yaw;
      v.view.update({ x: v.x, y: 0, z: v.z, vx: v.vx, vy: 0, vz: v.vz, facing, anim, animT: 0, sentOff: 0, state: 'normal' }, dt, { clock: ts / 1000, noRing: true });
    });

    if (S.boardDirty) drawBoard();
    if (!S.result) $('locker-timer').textContent = clock(Math.ceil(S.left));
    S.renderer.render(S.room.scene, cam);
  }

  function resize() {
    if (!S) return;
    const el = $('game-canvas-container');
    const w = el.clientWidth || window.innerWidth, h = el.clientHeight || window.innerHeight;
    S.camera.aspect = w / h;
    S.camera.updateProjectionMatrix();
    Render3D.resize();
  }

  function close() {
    if (!S) return;
    cancelAnimationFrame(S.raf);
    $('game-canvas-container').removeEventListener('mousedown', onClick);
    $('game-canvas-container').removeEventListener('mousemove', onMouse);
    S.views.forEach(v => { if (v.view.dispose) v.view.dispose(); });
    S.room.scene.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) [].concat(o.material).forEach(m => { if (m.map) m.map.dispose(); m.dispose(); });
    });
    if (S.envRT) S.envRT.dispose();
    document.body.classList.remove('in-locker');
    $('locker-ui').hidden = true;
    S = null;
  }

  window.addEventListener('resize', resize);

  return {
    open, state, reveal, close, ready,
    get isOpen() { return !!S; },
    get debug() { return S; }
  };
})();
