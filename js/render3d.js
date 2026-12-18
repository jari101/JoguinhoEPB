// ============================================================
// CAMELIAS FC — 3D renderer (Three.js)
// ------------------------------------------------------------
// Draws whatever the engine says is happening. It never changes
// the game state: it only reads snapshots.
//
//   Render3D.init(containerElement)
//   Render3D.setMatch(info)             // the venue (once per match, see js/venue.js)
//   Render3D.setRoster(roster)          // who is who (once per match)
//   Render3D.update(snapshot, dt, view) // every frame
//   Render3D.render()
//
// World units are metres (same as shared/constants.js).
// ============================================================
const Render3D = (function () {
  'use strict';
  const { PHYS, MATCH } = Shared;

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
  // Cinematic camera for the captains' ritual and the trophy lift
  const cine = { on: false, pos: new THREE.Vector3(), look: new THREE.Vector3(), ftT: 0 };
  let coin = null;

  // Hex colours are sRGB; the renderer works in linear light.
  const lin = hex => new THREE.Color(hex).convertSRGBToLinear();

  // The venue (pitch, stands, sky, light) and a few spectators
  let venue = null, matchInfo = null;
  let F = null;                // the pitch of this match (lines, goals, size)
  let crowd = null;            // { bodies, heads, n, x, y, z, phase, ry }
  let cheerT = 0, crowdDirty = false;

  // Colour palette (matches css/style.css)
  const COLORS = { gold: 0xffc83d };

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
      scene.background = new THREE.Color(0x0b1430);

      // near 0.15 (not 0.05): far more depth precision for the big venue, so
      // flat surfaces far away don't flicker through each other
      camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.15, 1100);

      buildBall();
      buildCoin();
      buildAimHelpers();
      ready = true;
    }
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    if (renderer.domElement.parentNode !== container) container.appendChild(renderer.domElement);
    resize();
  }

  // ── THE VENUE (one per match) ────────────────────────────
  // info = Engine.matchInfo(match): which pitch, which version, what time.
  function setMatch(info) {
    if (!ready) return;
    if (venue) { venue.dispose(); venue = null; }
    if (crowd) { scene.remove(crowd.bodies, crowd.heads); crowd.bodies.geometry.dispose(); crowd.heads.geometry.dispose(); crowd = null; }
    matchInfo = info;
    F = info.field;
    venue = Venue.build(scene, info);
    renderer.toneMappingExposure = venue.exposure || 1;
    buildCrowd(venue.spots || []);
  }

  // ── SPECTATORS ───────────────────────────────────────────
  // A few people on the terraces and benches (local fans, not a stadium
  // crowd). Two InstancedMeshes: everybody in just two draw calls.
  function buildCrowd(spots) {
    const n = spots.length;
    if (!n) return;
    const bodies = new THREE.InstancedMesh(new THREE.BoxGeometry(0.44, 0.6, 0.3), new THREE.MeshLambertMaterial(), n);
    const heads = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.13, 0), new THREE.MeshLambertMaterial(), n);
    const clothes = ['#2f6bff', '#2f6bff', '#1a3aa8', '#16161c', '#f4f6ff', '#6b7280', '#3f5f3a', '#8a3b2e', '#d9c7a1', '#334155'];
    const skins = ['#f4c88a', '#e8b89a', '#d4956a', '#c48b6a', '#a06040', '#7a4f2d', '#f0d0b0'];
    const c = new THREE.Color();
    crowd = { bodies, heads, n, x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), phase: new Float32Array(n), ry: new Float32Array(n), dummy: new THREE.Object3D() };
    spots.forEach((p, i) => {
      crowd.x[i] = p.x; crowd.y[i] = p.y + (p.sit ? -0.12 : 0.12); crowd.z[i] = p.z;
      crowd.ry[i] = p.ry || 0;
      crowd.phase[i] = Math.random() * Math.PI * 2;
      bodies.setColorAt(i, c.set(clothes[(Math.random() * clothes.length) | 0]).convertSRGBToLinear());
      heads.setColorAt(i, c.set(skins[(Math.random() * skins.length) | 0]).convertSRGBToLinear());
    });
    bodies.castShadow = true;
    placeCrowd();
    scene.add(bodies, heads);
  }

  function placeCrowd() {
    if (!crowd) return;
    const { bodies, heads, n, dummy } = crowd;
    const energy = Math.min(1, cheerT / 1.2);
    for (let i = 0; i < n; i++) {
      let lift = 0;
      if (cheerT > 0) lift = 0.12 + Math.max(0, Math.sin(clock * 11 + crowd.phase[i])) * 0.28 * energy;
      dummy.position.set(crowd.x[i], crowd.y[i] + 0.3 + lift, crowd.z[i]);
      dummy.rotation.set(0, crowd.ry[i], 0);
      dummy.updateMatrix();
      bodies.setMatrixAt(i, dummy.matrix);
      dummy.position.y += 0.43;
      dummy.updateMatrix();
      heads.setMatrixAt(i, dummy.matrix);
    }
    bodies.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
  }

  // Everybody jumps for a few seconds (call on a goal)
  function cheer() {
    cheerT = 4.5;
    crowdDirty = true;
  }

  function canvasTex(w, h, draw) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 8;
    return t;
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

  // The coin for the kick-off toss (gold, a little bigger than real so you can see it)
  function buildCoin() {
    coin = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.045, 0.007, 24),
      new THREE.MeshStandardMaterial({ color: lin('#f2c14e'), metalness: 0.8, roughness: 0.3, emissive: lin('#3a2600'), emissiveIntensity: 0.5 })
    );
    coin.castShadow = true;
    coin.visible = false;
    scene.add(coin);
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
      if (F && (Math.abs(z) > F.halfW + F.runoffSide || Math.abs(x) > F.halfL + F.runoffEnd)) return { x, z, t, wall: true };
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

    // Spectators
    if (cheerT > 0 || crowdDirty) {
      cheerT -= dt;
      placeCrowd();
      crowdDirty = cheerT > 0;
    }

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
    updateCoin(snap);
    if (cam.mode === 'tv' || !cinematic(snap, dt)) updateCamera(me, b, dt, view);
    // The sun's shadow follows the action
    if (venue) venue.update(dt, me && me.sentOff <= 0 ? me : b);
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

  function updateCamera(me, ball, dt, view = {}) {
    const hw = F ? F.halfW : 20;
    const fov = cam.mode === 'tv' ? view.tvFov || 62 : 62;
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    if (cam.mode === 'tv' && me) {
      // TV camera: from the side, following the player (used by the speed videos).
      // tvSide −1 = the main stand's side, +1 = the other side.
      const side = view.tvSide || -1;
      const want = new THREE.Vector3(me.x, view.tvHeight || 9, side * (hw + (view.tvDist || 22)));
      camPos.lerp(want, view.tvSnap ? 1 : 1 - Math.exp(-4 * dt));
      camera.position.copy(camPos);
      camera.lookAt(me.x, 1.0, me.z);
      return;
    }
    if (!me || me.sentOff > 0) {
      // Spectator: wide view of the ball from the side
      camLook.set(ball.x * 0.85, 0, ball.z * 0.5);
      camPos.lerp(new THREE.Vector3(ball.x * 0.8, 20, -hw - 18), 1 - Math.exp(-2 * dt));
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

  // ── CAPTAINS: coin toss & cinematic cameras ─────────────
  function captainsIn(snap) {
    const out = {};
    for (const r of roster) if (r.captain && (r.team === 0 || r.team === 1)) out[r.team] = snap.players.find(p => p.id === r.id);
    return out;
  }

  // The coin: flicked up by the home captain, spins, lands between the captains.
  function updateCoin(snap) {
    if (!coin) return;
    const R = MATCH.ritual;
    const c = snap.phase === 'ritual' ? captainsIn(snap) : {};
    if (!c[0] || !c[1]) { coin.visible = false; return; }
    const t = R.total - snap.phaseTimer;
    const t0 = R.toss + 0.25, k = (t - t0) / (R.land - t0);
    coin.visible = k >= 0;
    if (k < 0) return;
    const sx = c[0].x + (c[1].x - c[0].x) * 0.3, sz = c[0].z + 0.18;
    const ex = (c[0].x + c[1].x) / 2, ez = (c[0].z + c[1].z) / 2 + 0.32;
    if (k < 1) {
      coin.position.set(sx + (ex - sx) * k, 1.32 + (0.004 - 1.32) * k + 4 * 2.3 * k * (1 - k), sz + (ez - sz) * k);
      coin.rotation.set(k * 26, 0, 0.3);
    } else {
      coin.position.set(ex, 0.004, ez);
      coin.rotation.set(0, 0, 0);
    }
  }

  // Returns true when it moved the camera (ritual, or the winners' trophy lift).
  function cinematic(snap, dt) {
    const caps = captainsIn(snap);
    let pos = null, look = null;
    if (snap.phase === 'ritual' && caps[0] && caps[1]) {
      const R = MATCH.ritual;
      const t = R.total - snap.phaseTimer;
      const mx = (caps[0].x + caps[1].x) / 2, mz = (caps[0].z + caps[1].z) / 2;
      // Wide → close for the handshake → pull back for the coin → slow orbit for the gestures
      const k1 = Math.min(1, t / R.shake);
      let dist = 7.5 - 3.6 * k1, h = 2.8 - 1.1 * k1, lookY = 1.2, ang = -0.55 + 0.35 * k1;
      if (t > R.toss) { const k2 = Math.min(1, (t - R.toss) / 0.6); dist += 1.8 * k2; h += 0.4 * k2; lookY += 0.7 * k2 * (t < R.land ? 1 : Math.max(0, 1 - (t - R.land) * 2)); }
      if (t > R.sig) { const k3 = Math.min(1, (t - R.sig) / 0.8); dist = 4.8; h = 1.9; lookY = 1.25; ang = -0.2 + 0.18 * (t - R.sig) * k3; }
      pos = new THREE.Vector3(mx + Math.sin(ang) * dist, h, mz - Math.cos(ang) * dist);
      look = new THREE.Vector3(mx, lookY, mz);
    } else if (snap.phase === 'fulltime') {
      const w = snap.score[0] > snap.score[1] ? 0 : snap.score[1] > snap.score[0] ? 1 : -1;
      const c = w >= 0 ? caps[w] : null;
      cine.ftT += dt;
      if (c && cine.ftT > 0.6) {
        const lifting = c.anim === 'trophy';
        const ang = -0.65 + cine.ftT * 0.16;
        const dist = lifting ? 4.6 : 7;
        pos = new THREE.Vector3(c.x + Math.sin(ang) * dist, lifting ? 1.9 : 3, c.z - Math.cos(ang) * dist);
        look = new THREE.Vector3(c.x, lifting ? 1.75 : 1.2, c.z);
      }
    }
    if (snap.phase !== 'fulltime') cine.ftT = 0;
    if (!pos) { cine.on = false; return false; }
    if (!cine.on) { cine.pos.copy(camera.position); cine.look.copy(camLook.lengthSq() ? camLook : look); cine.on = true; }
    const a = 1 - Math.exp(-3 * dt);
    cine.pos.lerp(pos, a); cine.look.lerp(look, a);
    if (camera.fov !== 50) { camera.fov = 50; camera.updateProjectionMatrix(); }
    camera.position.copy(cine.pos);
    camera.lookAt(cine.look);
    camPos.copy(cine.pos);
    return true;
  }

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
    init, setMatch, setRoster, update, render, resize, reset, shake, cheer, cameraYaw, predictFlight, setQuality,
    get info() { return matchInfo; },
    get scene() { return scene; }, get camera() { return camera; }, get renderer() { return renderer; }
  };
})();
