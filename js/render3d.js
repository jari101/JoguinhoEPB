// ============================================================
// CAMELIAS FC — 3D renderer (Three.js)
// ------------------------------------------------------------
// Draws whatever the engine says is happening. It never changes
// the game state: it only reads snapshots.
//
//   Render3D.init(containerElement)
//   Render3D.setRoster(roster)          // who is who (once per match)
//   Render3D.update(snapshot, dt, view) // every frame
//   Render3D.render()
//
// World units are metres (same as shared/constants.js).
// ============================================================
const Render3D = (function () {
  'use strict';
  const { FIELD, PHYS } = Shared;

  let scene, camera, renderer, container;
  let ready = false;
  let ballGroup, ballMesh, ballShadow, ballGlow, landingRing, aimLine, aimDot;
  let GLOW_HOME = null, GLOW_AWAY = null;
  const players = new Map();   // id → { view, info, label }
  let roster = [];
  let clock = 0;

  // Camera state (the input layer tells us yaw/pitch/mode).
  const cam = { mode: 'third', yaw: Math.PI / 2, pitch: -0.32, dist: 5.6, shake: 0 };
  const camPos = new THREE.Vector3(-10, 4, 0);
  const camLook = new THREE.Vector3();

  // Hex colours are sRGB; the renderer works in linear light.
  const lin = hex => new THREE.Color(hex).convertSRGBToLinear();

  // Stadium extras
  let crowd = null;            // { bodies, heads, n, x, y, z, phase, team }
  let cheerT = 0, cheerTeam = -1, crowdDirty = false;
  let screenTex = null, screenKey = '';

  // Colour palette (matches css/style.css)
  const COLORS = {
    sky: 0x050a1c,
    grassA: '#1d6b33',
    grassB: '#237a3c',
    runoff: 0x0d2a18,
    home: 0x1f5cff,
    away: 0xd42a1e,
    gold: 0xffc83d
  };

  // ── INIT ─────────────────────────────────────────────────
  function init(el) {
    container = el;
    if (!ready) {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;

      scene = new THREE.Scene();
      scene.background = new THREE.Color(COLORS.sky);
      scene.fog = new THREE.Fog(0x08122e, 55, 140);

      camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.05, 300);

      buildLights();
      buildPitch();
      buildGoals();
      buildWalls();
      buildSky();
      buildStands();
      buildFloodlights();
      buildDugouts();
      buildScreens();
      buildBall();
      buildAimHelpers();
      ready = true;
    }
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    if (renderer.domElement.parentNode !== container) container.appendChild(renderer.domElement);
    resize();
  }

  // ── LIGHTS ───────────────────────────────────────────────
  function buildLights() {
    scene.add(new THREE.HemisphereLight(0xbcd2ff, 0x1a3020, 0.55));
    const sun = new THREE.DirectionalLight(0xffffff, 1.15);
    sun.position.set(-12, 30, 14);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera;
    sc.left = -28; sc.right = 28; sc.top = 20; sc.bottom = -20; sc.near = 5; sc.far = 80;
    sun.shadow.bias = -0.0005;
    scene.add(sun);
  }

  // ── PITCH ────────────────────────────────────────────────
  function canvasTex(w, h, draw) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 8;
    return t;
  }

  function buildPitch() {
    const L = FIELD.length, W = FIELD.width;
    const px = 40; // texture pixels per metre
    const tex = canvasTex(L * px, W * px, (g, w, h) => {
      // Mowing stripes
      const stripes = 16;
      for (let i = 0; i < stripes; i++) {
        g.fillStyle = i % 2 ? COLORS.grassA : COLORS.grassB;
        g.fillRect((i * w) / stripes, 0, w / stripes + 1, h);
      }
      // Grass noise so it doesn't look like plastic
      for (let i = 0; i < 9000; i++) {
        g.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.035)';
        g.fillRect(Math.random() * w, Math.random() * h, 2, 6);
      }
      // Lines
      const M = v => v * px;                  // metres → pixels
      const X = x => M(x + FIELD.halfL);      // world x → texture x
      const Y = z => M(z + FIELD.halfW);      // world z → texture y
      g.strokeStyle = 'rgba(255,255,255,0.9)';
      g.fillStyle = 'rgba(255,255,255,0.9)';
      g.lineWidth = M(0.1);
      g.strokeRect(M(0.06), M(0.06), w - M(0.12), h - M(0.12));
      g.beginPath(); g.moveTo(X(0), 0); g.lineTo(X(0), h); g.stroke();
      g.beginPath(); g.arc(X(0), Y(0), M(FIELD.centerRadius), 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.arc(X(0), Y(0), M(0.18), 0, Math.PI * 2); g.fill();
      for (const s of [-1, 1]) {
        const gx = s * FIELD.halfL;
        const box = (depth, width) => {
          const x0 = s < 0 ? X(gx) : X(gx - depth);
          g.strokeRect(x0, Y(-width / 2), M(depth), M(width));
        };
        box(FIELD.boxDepth, FIELD.boxWidth);
        box(FIELD.smallBoxDepth, FIELD.smallBoxWidth);
        g.beginPath(); g.arc(X(gx - s * 6), Y(0), M(0.15), 0, Math.PI * 2); g.fill();
        // Box arc ("D")
        g.beginPath();
        const a0 = s < 0 ? -0.9 : Math.PI - 0.9;
        g.arc(X(gx - s * 6), Y(0), M(3.2), a0, a0 + 1.8);
        g.stroke();
      }
      // Corner arcs
      [[0, 0, 0], [w, 0, Math.PI / 2], [w, h, Math.PI], [0, h, -Math.PI / 2]].forEach(([cx, cy, a]) => {
        g.beginPath(); g.arc(cx, cy, M(0.7), a, a + Math.PI / 2); g.stroke();
      });
      // Club name in the centre circle
      g.fillStyle = 'rgba(255,255,255,0.06)';
      g.font = `900 ${M(1.6)}px Arial`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('CAMELIAS', X(0), Y(0));
    });
    const pitch = new THREE.Mesh(
      new THREE.PlaneGeometry(L, W),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95, metalness: 0 })
    );
    pitch.rotation.x = -Math.PI / 2;
    pitch.receiveShadow = true;
    scene.add(pitch);

    // Run-off area around the cage (benches stand here)
    const outer = new THREE.Mesh(
      new THREE.PlaneGeometry(L + 30, W + 24),
      new THREE.MeshStandardMaterial({ color: lin('#0a1d14'), roughness: 1 })
    );
    outer.rotation.x = -Math.PI / 2;
    outer.position.y = -0.01;
    outer.receiveShadow = true;
    scene.add(outer);
  }

  // ── GOALS ────────────────────────────────────────────────
  function buildGoals() {
    const gw = FIELD.goalWidth, gh = FIELD.goalHeight, gd = FIELD.goalDepth, pr = FIELD.postRadius;
    const postMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 0.2 });
    const netMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.32 });

    for (const s of [-1, 1]) {
      const g = new THREE.Group();
      const post = new THREE.CylinderGeometry(pr, pr, gh, 12);
      [-gw / 2, gw / 2].forEach(z => {
        const m = new THREE.Mesh(post, postMat);
        m.position.set(0, gh / 2, z);
        m.castShadow = true;
        g.add(m);
      });
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(pr, pr, gw + pr * 2, 12), postMat);
      bar.rotation.x = Math.PI / 2;
      bar.position.set(0, gh, 0);
      bar.castShadow = true;
      g.add(bar);

      // Net: a grid of thin lines on the back, top and sides.
      const pts = [];
      const step = 0.22;
      const back = s * gd;
      for (let z = -gw / 2; z <= gw / 2 + 1e-6; z += step) { pts.push(back, 0, z, back, gh, z); pts.push(0, gh, z, back, gh, z); }
      for (let y = 0; y <= gh + 1e-6; y += step) {
        pts.push(back, y, -gw / 2, back, y, gw / 2);
        pts.push(0, y, -gw / 2, back, y, -gw / 2);
        pts.push(0, y, gw / 2, back, y, gw / 2);
      }
      for (let x = 0; Math.abs(x) <= gd + 1e-6; x += s * step) {
        pts.push(x, gh, -gw / 2, x, gh, gw / 2);
        pts.push(x, 0, -gw / 2, x, gh, -gw / 2);
        pts.push(x, 0, gw / 2, x, gh, gw / 2);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      g.add(new THREE.LineSegments(geo, netMat));

      g.position.x = s * FIELD.halfL;
      scene.add(g);
    }
  }

  // ── WALLS / BOARDS ───────────────────────────────────────
  function buildWalls() {
    const boardTex = canvasTex(1024, 64, (g, w, h) => {
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#0a1a5c'); grad.addColorStop(1, '#050c2e');
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
      g.font = '900 40px Arial';
      g.textBaseline = 'middle';
      for (let i = 0; i < 4; i++) {
        g.fillStyle = i % 2 ? '#ffc83d' : '#4d80ff';
        g.fillText(i % 2 ? '★ CAMELIAS FC' : 'FOOTBALL LEGENDS', 20 + i * 256, h / 2);
      }
    });
    boardTex.wrapS = THREE.RepeatWrapping;
    const mkBoard = (len, x, z, rotY) => {
      const t = boardTex.clone();
      t.needsUpdate = true;
      t.repeat.set(len / 10, 1);
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(len, FIELD.boardHeight, 0.12),
        new THREE.MeshStandardMaterial({ map: t, emissive: 0x223377, emissiveMap: t, emissiveIntensity: 0.9, roughness: 0.6 })
      );
      m.position.set(x, FIELD.boardHeight / 2, z);
      m.rotation.y = rotY;
      m.receiveShadow = true;
      scene.add(m);
    };
    const hl = FIELD.halfL, hw = FIELD.halfW, gw2 = FIELD.goalWidth / 2;
    mkBoard(FIELD.length, 0, -hw - 0.06, 0);
    mkBoard(FIELD.length, 0, hw + 0.06, Math.PI);
    for (const s of [-1, 1]) {
      const len = hw - gw2;
      mkBoard(len, s * (hl + 0.06), -(gw2 + len / 2), s * Math.PI / 2);
      mkBoard(len, s * (hl + 0.06), gw2 + len / 2, s * Math.PI / 2);
    }

    // See-through cage netting above the boards.
    const fenceTex = canvasTex(64, 64, (g, w, h) => {
      g.strokeStyle = 'rgba(200,215,255,0.5)';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, 0); g.lineTo(w, h); g.moveTo(w, 0); g.lineTo(0, h); g.stroke();
    });
    fenceTex.wrapS = fenceTex.wrapT = THREE.RepeatWrapping;
    const fenceH = 4;
    const mkFence = (len, x, z, rotY) => {
      const t = fenceTex.clone(); t.needsUpdate = true; t.repeat.set(len * 2, fenceH * 2);
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(len, fenceH),
        new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false })
      );
      m.position.set(x, FIELD.boardHeight + fenceH / 2, z);
      m.rotation.y = rotY;
      scene.add(m);
    };
    mkFence(FIELD.length, 0, -hw - 0.06, 0);
    mkFence(FIELD.length, 0, hw + 0.06, 0);
    mkFence(FIELD.width, -hl - 0.06, 0, Math.PI / 2);
    mkFence(FIELD.width, hl + 0.06, 0, Math.PI / 2);

    // Posts holding the fence
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x3a4466, metalness: 0.6, roughness: 0.4 });
    const poleGeo = new THREE.CylinderGeometry(0.06, 0.06, FIELD.boardHeight + fenceH, 6);
    for (let x = -hl; x <= hl + 0.01; x += 5.5) {
      for (const z of [-hw - 0.15, hw + 0.15]) {
        const p = new THREE.Mesh(poleGeo, poleMat);
        p.position.set(x, (FIELD.boardHeight + fenceH) / 2, z);
        scene.add(p);
      }
    }
  }

  // ── NIGHT SKY ────────────────────────────────────────────
  function buildSky() {
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(200, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: {
          top: { value: new THREE.Color('#01030a') },
          horizon: { value: new THREE.Color('#0b1840') },
          glow: { value: new THREE.Color('#1c3590') }
        },
        vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform vec3 top; uniform vec3 horizon; uniform vec3 glow; varying vec3 vP;' +
          'void main(){ float h = clamp(vP.y, 0.0, 1.0); vec3 c = mix(horizon, top, pow(h, 0.5));' +
          'c += glow * pow(1.0 - h, 8.0) * 0.5; gl_FragColor = vec4(c, 1.0); }'
      })
    );
    sky.renderOrder = -10;
    scene.add(sky);
    // Stars
    const pts = [];
    for (let i = 0; i < 700; i++) {
      const lon = Math.random() * Math.PI * 2, lat = 0.15 + Math.asin(Math.random()) * 0.9;
      pts.push(Math.cos(lat) * Math.cos(lon) * 190, Math.sin(lat) * 190, Math.cos(lat) * Math.sin(lon) * 190);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xcfd8ff, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.75, fog: false, depthWrite: false })));
  }

  // ── STANDS + CROWD ───────────────────────────────────────
  // Each stand is a staircase shape pulled out along its length
  // (ExtrudeGeometry). The fans are two InstancedMeshes (bodies and
  // heads): thousands of people in just two draw calls.
  function buildStands() {
    const rows = 10, rise = 0.42, depth = 0.85, base = 0.6;
    const hl = FIELD.halfL, hw = FIELD.halfW;
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.lineTo(0, base);
    for (let i = 0; i < rows; i++) {
      shape.lineTo(i * depth, base + (i + 1) * rise);
      shape.lineTo((i + 1) * depth, base + (i + 1) * rise);
    }
    shape.lineTo(rows * depth, 0);
    shape.lineTo(0, 0);
    const standMat = new THREE.MeshStandardMaterial({ color: lin('#141c38'), roughness: 0.9 });
    const trimMat = new THREE.MeshStandardMaterial({ color: lin('#2f6bff'), emissive: lin('#1d3fb0'), emissiveIntensity: 0.8 });

    // [inner distance, outward rotation, length, fan team, axis]
    const stands = [
      { dist: hw + 4.6, rot: -Math.PI / 2, len: FIELD.length + 4, team: 0, out: [0, 1] },   // far side  (+z)
      { dist: hw + 4.6, rot: Math.PI / 2, len: FIELD.length + 4, team: 0, out: [0, -1] },   // near side (-z)
      { dist: hl + 4, rot: 0, len: FIELD.width + 4, team: 0, out: [1, 0] },                // +x end
      { dist: hl + 4, rot: Math.PI, len: FIELD.width + 4, team: 1, out: [-1, 0] }          // -x end (away fans)
    ];
    const seats = [];
    stands.forEach(S => {
      const g = new THREE.ExtrudeGeometry(shape, { depth: S.len, bevelEnabled: false });
      g.translate(0, 0, -S.len / 2);
      const m = new THREE.Mesh(g, standMat);
      m.rotation.y = S.rot;
      m.position.set(S.out[0] * S.dist, 0, S.out[1] * S.dist);
      scene.add(m);
      // Glowing strip along the front edge
      const strip = new THREE.Mesh(new THREE.BoxGeometry(S.len, 0.08, 0.05), trimMat);
      strip.rotation.y = S.rot + Math.PI / 2;
      strip.position.set(S.out[0] * (S.dist - 0.03), base - 0.05, S.out[1] * (S.dist - 0.03));
      scene.add(strip);
      // Seats for fans
      const along = [-S.out[1], S.out[0]];
      for (let r = 0; r < rows; r++) {
        for (let w = -S.len / 2 + 0.4; w < S.len / 2 - 0.3; w += 0.55) {
          if (Math.random() > 0.8) continue;
          const u = S.dist + r * depth + depth * 0.45;
          seats.push({
            x: S.out[0] * u + along[0] * (w + (Math.random() - 0.5) * 0.12),
            y: base + (r + 1) * rise,
            z: S.out[1] * u + along[1] * (w + (Math.random() - 0.5) * 0.12),
            team: S.team
          });
        }
      }
    });

    const n = seats.length;
    const bodies = new THREE.InstancedMesh(new THREE.BoxGeometry(0.44, 0.6, 0.32), new THREE.MeshLambertMaterial(), n);
    const heads = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.13, 0), new THREE.MeshLambertMaterial(), n);
    const homeCols = ['#2f6bff', '#2f6bff', '#2f6bff', '#1a3aa8', '#0d1640', '#f4f6ff', '#ffc83d', '#5b8cff'];
    const awayCols = ['#e5392b', '#e5392b', '#b3241a', '#16161c', '#f4f6ff'];
    const skins = ['#f4c88a', '#e8b89a', '#d4956a', '#c48b6a', '#a06040', '#7a4f2d', '#f0d0b0'];
    const c = new THREE.Color();
    crowd = { bodies, heads, n, x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), phase: new Float32Array(n), team: new Uint8Array(n), dummy: new THREE.Object3D() };
    seats.forEach((p, i) => {
      crowd.x[i] = p.x; crowd.y[i] = p.y; crowd.z[i] = p.z;
      crowd.phase[i] = Math.random() * Math.PI * 2;
      crowd.team[i] = p.team;
      const pal = p.team === 0 ? homeCols : awayCols;
      bodies.setColorAt(i, c.set(pal[(Math.random() * pal.length) | 0]).convertSRGBToLinear());
      heads.setColorAt(i, c.set(skins[(Math.random() * skins.length) | 0]).convertSRGBToLinear());
    });
    placeCrowd(0);
    scene.add(bodies, heads);
  }

  function placeCrowd(dt) {
    if (!crowd) return;
    const { bodies, heads, n, dummy } = crowd;
    const live = cheerT > 0;
    const energy = Math.min(1, cheerT / 1.2);
    for (let i = 0; i < n; i++) {
      let lift = 0;
      if (live && crowd.team[i] === cheerTeam) lift = 0.18 + Math.max(0, Math.sin(clock * 11 + crowd.phase[i])) * 0.3 * energy;
      dummy.position.set(crowd.x[i], crowd.y[i] + 0.3 + lift, crowd.z[i]);
      dummy.updateMatrix();
      bodies.setMatrixAt(i, dummy.matrix);
      dummy.position.y += 0.43;
      dummy.updateMatrix();
      heads.setMatrixAt(i, dummy.matrix);
    }
    bodies.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
  }

  // Fans of `team` jump up for a few seconds (call on a goal)
  function cheer(team) {
    cheerT = 4.5;
    cheerTeam = team;
    crowdDirty = true;
  }

  // ── FLOODLIGHT TOWERS ────────────────────────────────────
  function buildFloodlights() {
    const glowTex = canvasTex(128, 128, (g, w, h) => {
      const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      gr.addColorStop(0, 'rgba(235,242,255,1)');
      gr.addColorStop(0.25, 'rgba(190,210,255,0.45)');
      gr.addColorStop(1, 'rgba(120,150,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, w, h);
    });
    const lampTex = canvasTex(256, 128, (g, w, h) => {
      g.fillStyle = '#1a2036'; g.fillRect(0, 0, w, h);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 6; c++) {
        g.fillStyle = '#f2f6ff';
        g.fillRect(10 + c * 41, 10 + r * 39, 33, 30);
      }
    });
    const poleMat = new THREE.MeshStandardMaterial({ color: lin('#2a3350'), metalness: 0.5, roughness: 0.5 });
    const frameMat = new THREE.MeshStandardMaterial({ color: lin('#1a2036'), metalness: 0.4, roughness: 0.6 });
    const lampMat = new THREE.MeshBasicMaterial({ map: lampTex, toneMapped: false });
    const H = 26;
    const tx = FIELD.halfL + 9, tz = FIELD.halfW + 9;
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.6, H, 8), poleMat);
      pole.position.set(sx * tx, H / 2, sz * tz);
      scene.add(pole);
      const head = new THREE.Group();
      head.position.set(sx * tx, H + 1, sz * tz);
      head.lookAt(0, 0, 0);
      const frame = new THREE.Mesh(new THREE.BoxGeometry(6, 3, 0.5), frameMat);
      head.add(frame);
      const lamp = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 2.7), lampMat);
      lamp.position.z = 0.26;
      head.add(lamp);
      scene.add(head);
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xdfe8ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      glow.scale.set(18, 18, 1);
      glow.position.set(sx * (tx - 1), H + 0.6, sz * (tz - 1));
      scene.add(glow);
      const l = new THREE.PointLight(0xdfe8ff, 0.42, 95);
      l.position.set(sx * (tx - 2), H - 2, sz * (tz - 2));
      scene.add(l);
    });
  }

  // ── DUGOUTS (team benches with a proper shelter) ─────────
  function buildDugouts() {
    const hw = FIELD.halfW;
    const shell = new THREE.MeshStandardMaterial({ color: lin('#10172e'), roughness: 0.6, metalness: 0.2 });
    const seatMat = new THREE.MeshStandardMaterial({ color: lin('#1a2242'), roughness: 0.7 });
    [[-7.2, '#2f6bff'], [6.8, '#e5392b']].forEach(([x, hex]) => {
      const teamMat = new THREE.MeshStandardMaterial({ color: lin(hex), roughness: 0.5 });
      const add = (geo, m, px, py, pz) => { const o = new THREE.Mesh(geo, m); o.position.set(px, py, pz); o.castShadow = o.receiveShadow = true; scene.add(o); return o; };
      add(new THREE.BoxGeometry(6, 0.45, 0.6), seatMat, x, 0.225, -(hw + 2.4));          // seats
      add(new THREE.BoxGeometry(6, 0.55, 0.08), teamMat, x, 0.72, -(hw + 2.68));          // seat backs
      add(new THREE.BoxGeometry(6.4, 2.2, 0.08), shell, x, 1.1, -(hw + 2.95));            // back wall
      add(new THREE.BoxGeometry(0.08, 2.2, 1.5), shell, x - 3.2, 1.1, -(hw + 2.25));      // side walls
      add(new THREE.BoxGeometry(0.08, 2.2, 1.5), shell, x + 3.2, 1.1, -(hw + 2.25));
      const roof = add(new THREE.BoxGeometry(6.5, 0.07, 1.55),
        new THREE.MeshStandardMaterial({ color: lin(hex), transparent: true, opacity: 0.6, roughness: 0.3 }), x, 2.22, -(hw + 2.22));
      roof.rotation.x = -0.08;
    });
  }

  // ── BIG SCORE SCREENS behind both goals ──────────────────
  function buildScreens() {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 256;
    screenTex = new THREE.CanvasTexture(c);
    screenTex.encoding = THREE.sRGBEncoding;
    drawScreen({ score: [0, 0], time: 0, half: 1, phase: 'kickoff' });
    const scrMat = new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false });
    const frameMat = new THREE.MeshStandardMaterial({ color: lin('#141a2e'), metalness: 0.4, roughness: 0.5 });
    for (const s of [1, -1]) {
      const x = s * (FIELD.halfL + 14);
      const frame = new THREE.Mesh(new THREE.BoxGeometry(0.5, 4.8, 9.2), frameMat);
      frame.position.set(x, 8, 0);
      scene.add(frame);
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(8.6, 4.3), scrMat);
      scr.rotation.y = s > 0 ? -Math.PI / 2 : Math.PI / 2;
      scr.position.set(x - s * 0.26, 8, 0);
      scene.add(scr);
      for (const z of [-3, 3]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 5.6, 6), frameMat);
        leg.position.set(x + s * 0.2, 2.8, z);
        scene.add(leg);
      }
    }
  }

  function drawScreen(snap) {
    const g = screenTex.image.getContext('2d');
    const W = 512, H = 256;
    const bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0a1440'); bg.addColorStop(1, '#03061a');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#ffc83d'; g.lineWidth = 4; g.strokeRect(6, 6, W - 12, H - 12);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#ffc83d';
    g.font = '900 26px Arial Black, Arial, sans-serif';
    g.fillText('★ CAMELIAS FC ★', W / 2, 36);
    g.font = '900 30px Arial Black, Arial, sans-serif';
    g.fillStyle = '#5b8cff'; g.fillText('CAMELIAS', 110, 118);
    g.fillStyle = '#ff6a5c'; g.fillText('RIVALS', 402, 118);
    g.fillStyle = '#ffffff';
    g.font = '900 72px Arial Black, Arial, sans-serif';
    g.fillText(`${snap.score[0]} - ${snap.score[1]}`, W / 2, 120);
    const t = Math.max(0, Math.ceil(snap.time || 0));
    const mm = String(Math.floor(t / 60)).padStart(2, '0'), ss = String(t % 60).padStart(2, '0');
    g.font = '800 28px Arial, sans-serif';
    g.fillStyle = '#cfd8ff';
    const tag = snap.phase === 'goal' ? 'GOAL!' : snap.phase === 'halftime' ? 'HALF TIME' : snap.phase === 'fulltime' ? 'FULL TIME' : (snap.half === 1 ? '1ST HALF' : '2ND HALF');
    g.fillText(`${mm}:${ss}  ·  ${tag}`, W / 2, 200);
    screenTex.needsUpdate = true;
  }

  // ── BALL ─────────────────────────────────────────────────
  function ballTexture() {
    // Classic black-and-white ball: black pentagons centred on the
    // 12 corners of an icosahedron, drawn onto a sphere texture.
    const phi = (1 + Math.sqrt(5)) / 2;
    const verts = [[0, 1, phi], [0, 1, -phi], [0, -1, phi], [0, -1, -phi], [1, phi, 0], [1, -phi, 0], [-1, phi, 0], [-1, -phi, 0], [phi, 0, 1], [phi, 0, -1], [-phi, 0, 1], [-phi, 0, -1]]
      .map(v => { const l = Math.hypot(...v); return v.map(c => c / l); });
    return canvasTex(512, 256, (g, w, h) => {
      const img = g.createImageData(w, h);
      for (let y = 0; y < h; y++) {
        const lat = Math.PI / 2 - (y / h) * Math.PI;
        for (let x = 0; x < w; x++) {
          const lon = (x / w) * Math.PI * 2;
          const dx = Math.cos(lat) * Math.sin(lon), dy = Math.sin(lat), dz = Math.cos(lat) * Math.cos(lon);
          let best = -1;
          for (const v of verts) best = Math.max(best, dx * v[0] + dy * v[1] + dz * v[2]);
          const ang = Math.acos(Math.min(1, best));
          let c = 242;
          if (ang < 0.3) c = 22;
          else if (ang < 0.33) c = 120;          // soft edge
          else if (Math.abs(ang - 0.58) < 0.012) c = 190; // seams
          const i = (y * w + x) * 4;
          img.data[i] = img.data[i + 1] = img.data[i + 2] = c;
          img.data[i + 3] = 255;
        }
      }
      g.putImageData(img, 0, 0);
    });
  }

  function buildBall() {
    ballGroup = new THREE.Group();
    ballMesh = new THREE.Mesh(
      new THREE.SphereGeometry(PHYS.ballRadius, 28, 20),
      new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.45 })
    );
    ballMesh.castShadow = true;
    ballGroup.add(ballMesh);
    // Glow when an ability is bending the ball towards goal (white, tinted by team colour)
    const glowTex = canvasTex(64, 64, (g, w, h) => {
      const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      gr.addColorStop(0, 'rgba(255,255,255,0.95)'); gr.addColorStop(0.4, 'rgba(255,255,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, w, h);
    });
    ballGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, opacity: 0.85, depthWrite: false }));
    ballGlow.scale.set(0.9, 0.9, 1);
    GLOW_HOME = lin('#2d63ff'); GLOW_AWAY = lin('#ff3b30');
    ballGlow.visible = false;
    ballGroup.add(ballGlow);
    scene.add(ballGroup);

    // Blob shadow under the ball: shrinks and fades as the ball goes higher,
    // which is how your eyes judge the ball's height.
    ballShadow = new THREE.Mesh(
      new THREE.CircleGeometry(PHYS.ballRadius * 1.4, 20),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.45, depthWrite: false })
    );
    ballShadow.rotation.x = -Math.PI / 2;
    ballShadow.position.y = 0.012;
    scene.add(ballShadow);

    // Ring that shows where a high ball will land.
    landingRing = new THREE.Mesh(
      new THREE.RingGeometry(0.32, 0.42, 32),
      new THREE.MeshBasicMaterial({ color: COLORS.gold, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false })
    );
    landingRing.rotation.x = -Math.PI / 2;
    landingRing.position.y = 0.02;
    landingRing.visible = false;
    scene.add(landingRing);
  }

  // Shot preview line (used by the controls in phase 2).
  function buildAimHelpers() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(64 * 3), 3));
    aimLine = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: COLORS.gold, dashSize: 0.3, gapSize: 0.2, transparent: true, opacity: 0.85 }));
    aimLine.frustumCulled = false;
    aimLine.visible = false;
    scene.add(aimLine);
    aimDot = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.26, 24),
      new THREE.MeshBasicMaterial({ color: COLORS.gold, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false })
    );
    aimDot.rotation.x = -Math.PI / 2;
    aimDot.visible = false;
    scene.add(aimDot);
  }

  // Predict a ball's path with the same gravity & drag as the engine.
  function predictFlight(b, maxT = 3, out) {
    const h = 1 / 60, r = PHYS.ballRadius;
    let x = b.x, y = b.y, z = b.z, vx = b.vx, vy = b.vy, vz = b.vz;
    const sy = b.sy || 0;
    for (let t = 0; t < maxT; t += h) {
      const sp = Math.hypot(vx, vy, vz);
      const d = PHYS.airDrag * sp;
      vx += (PHYS.magnus * sy * vz - vx * d) * h;
      vz += (-PHYS.magnus * sy * vx - vz * d) * h;
      vy += (-vy * d - PHYS.gravity) * h;
      x += vx * h; y += vy * h; z += vz * h;
      if (out) out.push(x, Math.max(y, r), z);
      if (y <= r && vy < 0) return { x, z, t };
      if (Math.abs(z) > FIELD.halfW || Math.abs(x) > FIELD.halfL + FIELD.goalDepth) return { x, z, t, wall: true };
    }
    return null;
  }

  // ── PLAYERS ──────────────────────────────────────────────
  function setRoster(list) {
    roster = list;
    players.forEach(v => { scene.remove(v.view.group); if (v.view.dispose) v.view.dispose(); });
    players.clear();
    list.forEach(info => {
      const view = Humans.build(info);
      scene.add(view.group);
      players.set(info.id, { view, info });
    });
  }

  // ── PER-FRAME UPDATE ─────────────────────────────────────
  // view = { localId, camYaw, camPitch, camMode, aim: { yaw, elev, power } | null, hideIds }
  function update(snap, dt, view = {}) {
    if (!ready || !snap) return;
    clock += dt;

    // Players
    snap.players.forEach(s => {
      const pv = players.get(s.id);
      if (!pv) return;
      const isLocal = s.id === view.localId;
      pv.view.update(s, dt, {
        clock, isLocal, snap,
        camPos: camera.position,
        firstPerson: isLocal && cam.mode === 'first',
        charging: isLocal ? view.charging || 0 : 0,
        alpha: view.alphaFor ? view.alphaFor(s) : 1
      });
      if (view.hideIds) pv.view.group.visible = !view.hideIds.has(s.id);
    });

    // Crowd & big screen
    if (cheerT > 0 || crowdDirty) {
      cheerT -= dt;
      placeCrowd(dt);
      crowdDirty = cheerT > 0;
    }
    const key = `${snap.score[0]}-${snap.score[1]}-${Math.ceil(snap.time || 0)}-${snap.half}-${snap.phase}`;
    if (key !== screenKey && screenTex) { screenKey = key; drawScreen(snap); }

    // Ball
    const b = snap.ball;
    ballGroup.position.set(b.x, b.y, b.z);
    const sp = Math.hypot(b.vx, b.vz);
    if (sp > 0.05) {
      // Roll: rotate around the axis perpendicular to movement.
      const axis = new THREE.Vector3(b.vz, 0, -b.vx).normalize();
      ballMesh.rotateOnWorldAxis(axis, (sp * dt) / PHYS.ballRadius);
    }
    // Magnetic ball (Predalva Orgulhosa): glows in the team colour that pulls it
    ballGlow.visible = b.mag !== null && b.mag !== undefined;
    if (ballGlow.visible) {
      ballGlow.material.color.copy(b.mag === 0 ? GLOW_HOME : GLOW_AWAY);
      ballGlow.scale.setScalar(1.3 + Math.sin(clock * 12) * 0.18);
    }
    const hgt = Math.max(0, b.y - PHYS.ballRadius);
    const k = 1 / (1 + hgt * 0.6);
    ballShadow.position.set(b.x, 0.012, b.z);
    ballShadow.scale.setScalar(0.7 + k * 0.5);
    ballShadow.material.opacity = 0.45 * k;

    // Landing ring for balls in the air
    landingRing.visible = false;
    if (b.owner === null && b.y > 0.9) {
      const land = predictFlight(b, 4);
      if (land && !land.wall) {
        landingRing.visible = true;
        landingRing.position.set(land.x, 0.02, land.z);
        const pulse = 1 + Math.sin(clock * 10) * 0.08;
        landingRing.scale.setScalar(pulse * (0.8 + Math.min(1, land.t) * 0.6));
      }
    }

    // Shot preview
    updateAim(snap, view);

    // Camera
    const me = snap.players.find(p => p.id === view.localId);
    if (view.camYaw !== undefined) cam.yaw = view.camYaw;
    if (view.camPitch !== undefined) cam.pitch = view.camPitch;
    if (view.camMode) cam.mode = view.camMode;
    if (view.camDist) cam.dist = view.camDist;
    updateCamera(me, b, dt);
  }

  const aimPts = [];
  function updateAim(snap, view) {
    const a = view.aim;
    const me = snap.players.find(p => p.id === view.localId);
    if (!a || !me) { aimLine.visible = aimDot.visible = false; return; }
    aimPts.length = 0;
    const b = snap.ball;
    const h = Math.cos(a.elev) * a.power;
    const start = { x: b.x, y: Math.max(b.y, PHYS.ballRadius), z: b.z,
      vx: Math.sin(a.yaw) * h, vy: Math.sin(a.elev) * a.power, vz: Math.cos(a.yaw) * h, sy: a.spin || 0 };
    aimPts.push(start.x, start.y, start.z);
    const land = predictFlight(start, 1.6, aimPts);
    const pos = aimLine.geometry.attributes.position;
    const n = Math.min(64, aimPts.length / 3);
    for (let i = 0; i < 64; i++) {
      const j = Math.min(i, n - 1) * 3;
      pos.setXYZ(i, aimPts[j], aimPts[j + 1], aimPts[j + 2]);
    }
    pos.needsUpdate = true;
    aimLine.geometry.setDrawRange(0, n);
    aimLine.computeLineDistances();
    aimLine.visible = true;
    aimDot.visible = !!land;
    if (land) aimDot.position.set(land.x, 0.03, land.z);
  }

  function updateCamera(me, ball, dt) {
    if (!me || me.sentOff > 0) {
      // Spectator: wide view of the ball
      camLook.set(ball.x * 0.6, 0, ball.z * 0.4);
      camPos.lerp(new THREE.Vector3(ball.x * 0.5, 18, -FIELD.halfW - 14), 1 - Math.exp(-2 * dt));
      camera.position.copy(camPos);
      camera.lookAt(camLook);
      return;
    }
    const fy = Math.sin(cam.yaw), fz = Math.cos(cam.yaw);
    const cp = Math.cos(cam.pitch), spch = Math.sin(cam.pitch);
    if (cam.mode === 'first') {
      const eye = new THREE.Vector3(me.x + fy * 0.12, me.y + 1.66, me.z + fz * 0.12);
      camera.position.copy(eye);
      camera.lookAt(eye.x + fy * cp * 10, eye.y + spch * 10, eye.z + fz * cp * 10);
      camPos.copy(eye);
      return;
    }
    // Third person: orbit behind the player at (yaw, pitch).
    const target = new THREE.Vector3(me.x, me.y + 1.45, me.z);
    const want = new THREE.Vector3(
      target.x - fy * cp * cam.dist,
      target.y - spch * cam.dist,
      target.z - fz * cp * cam.dist
    );
    want.y = Math.max(0.35, want.y);
    const a = 1 - Math.exp(-14 * dt);
    camPos.lerp(want, a);
    camera.position.copy(camPos);
    if (cam.shake > 0) {
      cam.shake = Math.max(0, cam.shake - dt * 2);
      camera.position.x += (Math.random() - 0.5) * cam.shake * 0.3;
      camera.position.y += (Math.random() - 0.5) * cam.shake * 0.3;
    }
    camera.lookAt(target.x + fy * 2, target.y - 0.2, target.z + fz * 2);
  }

  function shake(amount) { cam.shake = Math.max(cam.shake, amount); }

  // Low quality = no shadows and fewer pixels (for slower computers).
  function setQuality(high) {
    if (!ready) return;
    renderer.setPixelRatio(high ? Math.min(window.devicePixelRatio || 1, 2) : 1);
    if (renderer.shadowMap.enabled !== high) {
      renderer.shadowMap.enabled = high;
      scene.traverse(o => { if (o.material) [].concat(o.material).forEach(m => { m.needsUpdate = true; }); });
    }
    resize();
  }

  // Camera's flat forward direction (the input uses this for WASD).
  function cameraYaw() { return cam.yaw; }

  function render() {
    if (ready) renderer.render(scene, camera);
  }

  function resize() {
    if (!ready || !container) return;
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    if (w > 0 && h > 0) {
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    }
  }

  function reset() {
    players.forEach(v => { if (scene) scene.remove(v.view.group); if (v.view.dispose) v.view.dispose(); });
    players.clear();
    cam.mode = 'third';
    cheerT = 0;
    crowdDirty = !!crowd;
  }

  return {
    init, setRoster, update, render, resize, reset, shake, cheer, cameraYaw, predictFlight, setQuality,
    get scene() { return scene; }, get camera() { return camera; }, get renderer() { return renderer; }
  };
})();
