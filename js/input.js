// ============================================================
// CAMELIAS FC — Controls (keyboard + mouse, touch, gamepad)
// ------------------------------------------------------------
// Turns what the player presses into two things the engine
// understands:
//   input   = held state every frame  { mx, mz, sprint, aimYaw, aimElev, charging }
//   actions = one-shot presses         { type: 'primary' | 'secondary' | 'jump' | 'special' | 'ultimate', ... }
//
// The CAMERA is controlled by the mouse (pointer lock) and is the
// reference for movement: W always runs "into the screen".
//
// Default controls
//   Mouse ........ look / aim          WASD ...... move
//   Left click ... hold = charge shot  (no ball: slide tackle)
//   Right click .. pass  (hold = lob)  (no ball: call for the ball)
//   Shift ........ sprint              Space ..... jump / keeper dive
//   Q / E ........ special / ultimate  V ......... 1st / 3rd person
//   Wheel ........ zoom                C ......... camera behind player
//   H ............ controls help       Esc ....... pause
// ============================================================
const Input = (function () {
  'use strict';
  const { PHYS } = Shared;

  const DEFAULT_PITCH = -0.3;
  const settings = Object.assign(
    { sensitivity: 1, invertY: false, showAim: true, hq: true, sound: true },
    JSON.parse(localStorage.getItem('camelias.settings') || '{}')
  );
  function saveSettings() { localStorage.setItem('camelias.settings', JSON.stringify(settings)); }

  const camera = { yaw: Math.PI / 2, pitch: DEFAULT_PITCH, mode: 'third', dist: 5.6 };
  const keys = {};
  const queue = [];
  const state = {
    charging: false, chargeStart: 0,
    passing: false, passStart: 0,
    lastCtx: null
  };
  const touch = {
    joyId: null, joyX: 0, joyY: 0, joyOX: 0, joyOY: 0,
    lookId: null, lookX: 0, lookY: 0,
    sprint: false
  };
  const pad = { prev: [], active: false };

  let el = null;
  let cb = {};
  let locked = false;
  let fallbackMouse = false;   // browser refused pointer lock → plain mouse movement turns the camera

  // ── SETUP ────────────────────────────────────────────────
  function init(canvasContainer, callbacks) {
    el = canvasContainer;
    cb = callbacks || {};

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', e => { keys[e.code] = false; });
    window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

    el.addEventListener('contextmenu', e => e.preventDefault());
    el.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('mousemove', onMouseMove);
    el.addEventListener('wheel', e => {
      camera.dist = Math.max(3, Math.min(10, camera.dist + Math.sign(e.deltaY) * 0.5));
      e.preventDefault();
    }, { passive: false });

    document.addEventListener('pointerlockerror', () => { fallbackMouse = true; });
    document.addEventListener('pointerlockchange', () => {
      const was = locked;
      locked = document.pointerLockElement === el;
      if (cb.onLockChange) cb.onLockChange(locked);
      // Pressing Esc releases the mouse: treat that as "pause".
      if (was && !locked && cb.isRunning && cb.isRunning() && cb.onPause) cb.onPause();
    });

    setupTouch();
  }

  function requestLock() {
    if (!el || isTouchDevice()) return;
    try {
      const p = el.requestPointerLock && el.requestPointerLock();
      if (p && p.catch) p.catch(() => {});
    } catch (e) { /* some browsers/iframes refuse: mouse buttons still work */ }
  }
  function releaseLock() { if (document.pointerLockElement) document.exitPointerLock(); }

  function isTouchDevice() { return window.matchMedia && window.matchMedia('(pointer: coarse)').matches; }

  // ── KEYBOARD ─────────────────────────────────────────────
  function onKeyDown(e) {
    if (e.repeat) { keys[e.code] = true; return; }
    keys[e.code] = true;
    if (!cb.isRunning || !cb.isRunning()) return;
    switch (e.code) {
      case 'Escape': if (!locked && cb.onPause) cb.onPause(); break;
      case 'Space': press({ type: 'jump' }); e.preventDefault(); break;
      case 'KeyQ': press({ type: 'special' }); break;
      case 'KeyE': press({ type: 'ultimate' }); break;
      case 'KeyV': toggleView(); break;
      case 'KeyC': centerCamera(); break;
      case 'KeyH': if (cb.onHelp) cb.onHelp(); break;
      case 'Tab': e.preventDefault(); break;
    }
  }

  function toggleView() {
    camera.mode = camera.mode === 'third' ? 'first' : 'third';
    if (cb.onView) cb.onView(camera.mode);
  }

  function centerCamera() {
    const me = state.lastCtx && state.lastCtx.me;
    if (me) camera.yaw = me.facing;
    camera.pitch = DEFAULT_PITCH;
  }

  // ── MOUSE ────────────────────────────────────────────────
  function onMouseDown(e) {
    if (!cb.isRunning || !cb.isRunning()) return;
    if (!locked && !fallbackMouse) {
      requestLock();
      // The first click only grabs the mouse (so you don't shoot by accident).
      if (!isTouchDevice()) return;
    }
    if (e.button === 0) primaryDown();
    if (e.button === 2) secondaryDown();
  }
  function onMouseUp(e) {
    if (e.button === 0) primaryUp();
    if (e.button === 2) secondaryUp();
  }
  function onMouseMove(e) {
    if (!locked && !(fallbackMouse && cb.isRunning && cb.isRunning())) return;
    // Some browsers send one giant jump just after the mouse is captured: skip it.
    if (Math.abs(e.movementX) > 350 || Math.abs(e.movementY) > 350) return;
    rotateCamera(e.movementX, e.movementY, 0.0022);
  }

  function rotateCamera(dx, dy, base) {
    const s = base * settings.sensitivity;
    camera.yaw -= dx * s;
    camera.pitch += (settings.invertY ? dy : -dy) * s;
    camera.pitch = Math.max(-1.25, Math.min(0.5, camera.pitch));
  }

  // ── SHOOT / PASS LOGIC ───────────────────────────────────
  // Can I kick the ball right now? (client-side guess, the engine decides for real)
  function canKickLocal() {
    const c = state.lastCtx;
    if (!c || !c.me) return false;
    const b = c.ball;
    if (b.owner === c.me.id) return true;
    if (b.owner !== null) return false;
    return Math.hypot(b.x - c.me.x, b.z - c.me.z) < PHYS.kickReach + 0.3 && b.y < c.me.y + 1.3;
  }

  function primaryDown() {
    if (canKickLocal()) {
      state.charging = true;
      state.chargeStart = performance.now();
    } else {
      press({ type: 'primary', charge: 0, ...aim() }); // → slide tackle
    }
  }
  function primaryUp() {
    if (!state.charging) return;
    const c = charge();        // read the charge BEFORE we stop charging
    state.charging = false;
    press({ type: 'primary', charge: c, ...aim(), curl: strafe() });
  }
  function secondaryDown() {
    if (canKickLocal()) { state.passing = true; state.passStart = performance.now(); }
    else press({ type: 'secondary', ...aim() }); // → call for the ball
  }
  function secondaryUp() {
    if (!state.passing) return;
    state.passing = false;
    const held = (performance.now() - state.passStart) / 1000;
    press({ type: 'secondary', lob: held > 0.28, ...aim() });
  }

  function charge() {
    if (!state.charging) return 0;
    return Math.min(1, (performance.now() - state.chargeStart) / 1000 / PHYS.chargeTime);
  }

  // Aim = where the camera looks. Looking up lifts the ball.
  function aim() {
    const elev = Math.max(-0.05, Math.min(0.95, 0.1 + (camera.pitch - DEFAULT_PITCH) * 1.05));
    return { aimYaw: camera.yaw, aimElev: elev };
  }

  function strafe() {
    let r = 0;
    if (keys.KeyD || keys.ArrowRight) r += 1;
    if (keys.KeyA || keys.ArrowLeft) r -= 1;
    if (touch.joyId !== null) r += touch.joyX;
    return Math.max(-1, Math.min(1, r));
  }

  function press(a) { queue.push(a); }

  // ── TOUCH ────────────────────────────────────────────────
  function setupTouch() {
    const zone = document.getElementById('touch-look-zone');
    const joyZone = document.getElementById('joystick-zone');
    const base = document.getElementById('joystick-base');
    const knob = document.getElementById('joystick-knob');
    if (!zone || !joyZone) return;

    // Floating joystick: appears where your left thumb lands.
    joyZone.addEventListener('touchstart', e => {
      e.preventDefault();
      const t = e.changedTouches[0];
      touch.joyId = t.identifier;
      touch.joyOX = t.clientX; touch.joyOY = t.clientY;
      touch.joyX = touch.joyY = 0;
      base.style.left = t.clientX + 'px';
      base.style.top = t.clientY + 'px';
      base.classList.add('active');
      knob.style.transform = 'translate(-50%,-50%)';
    }, { passive: false });
    joyZone.addEventListener('touchmove', e => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.identifier !== touch.joyId) continue;
        const max = 48;
        let dx = t.clientX - touch.joyOX, dy = t.clientY - touch.joyOY;
        const d = Math.hypot(dx, dy);
        if (d > max) { dx = (dx / d) * max; dy = (dy / d) * max; }
        knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
        const n = Math.min(1, d / max);
        touch.joyX = n > 0.15 ? dx / max : 0;
        touch.joyY = n > 0.15 ? dy / max : 0;
        touch.sprintAuto = n > 0.95;
      }
    }, { passive: false });
    const endJoy = e => {
      for (const t of e.changedTouches) {
        if (t.identifier !== touch.joyId) continue;
        touch.joyId = null; touch.joyX = touch.joyY = 0; touch.sprintAuto = false;
        base.classList.remove('active');
      }
    };
    joyZone.addEventListener('touchend', endJoy);
    joyZone.addEventListener('touchcancel', endJoy);

    // Drag on the right half to look around.
    zone.addEventListener('touchstart', e => {
      e.preventDefault();
      const t = e.changedTouches[0];
      touch.lookId = t.identifier; touch.lookX = t.clientX; touch.lookY = t.clientY;
    }, { passive: false });
    zone.addEventListener('touchmove', e => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.identifier !== touch.lookId) continue;
        rotateCamera(t.clientX - touch.lookX, t.clientY - touch.lookY, 0.006);
        touch.lookX = t.clientX; touch.lookY = t.clientY;
      }
    }, { passive: false });
    const endLook = e => { for (const t of e.changedTouches) if (t.identifier === touch.lookId) touch.lookId = null; };
    zone.addEventListener('touchend', endLook);
    zone.addEventListener('touchcancel', endLook);

    const btn = (id, down, up) => {
      const b = document.getElementById(id);
      if (!b) return;
      b.addEventListener('touchstart', e => { e.preventDefault(); b.classList.add('pressing'); down(); }, { passive: false });
      const end = e => { e.preventDefault(); b.classList.remove('pressing'); if (up) up(); };
      b.addEventListener('touchend', end, { passive: false });
      b.addEventListener('touchcancel', end, { passive: false });
    };
    btn('touch-btn-shoot', primaryDown, primaryUp);
    btn('touch-btn-pass', secondaryDown, secondaryUp);
    btn('touch-btn-jump', () => press({ type: 'jump' }));
    btn('touch-btn-sprint', () => { touch.sprint = true; }, () => { touch.sprint = false; });
    btn('touch-btn-special', () => press({ type: 'special' }));
    btn('touch-btn-ultimate', () => press({ type: 'ultimate' }));
    btn('touch-btn-view', toggleView);
  }

  // ── GAMEPAD ──────────────────────────────────────────────
  // LS move · RS camera · RT shoot (hold) · A pass · Y lob · B jump
  // LT sprint · LB special · RB ultimate · Start pause · R3 view
  function pollGamepad(dt) {
    const gp = navigator.getGamepads ? [...navigator.getGamepads()].find(g => g && g.connected) : null;
    if (!gp) { pad.active = false; return null; }
    const btn = i => !!(gp.buttons[i] && (gp.buttons[i].pressed || gp.buttons[i].value > 0.4));
    const was = i => !!pad.prev[i];
    const dz = v => (Math.abs(v) < 0.18 ? 0 : v);
    const res = { mx: dz(gp.axes[0] || 0), my: dz(gp.axes[1] || 0), sprint: btn(6) };
    const rx = dz(gp.axes[2] || 0), ry = dz(gp.axes[3] || 0);
    if (rx || ry) rotateCamera(rx * 900 * dt, ry * 600 * dt, 0.0022);
    if (res.mx || res.my || gp.buttons.some(b => b.pressed)) pad.active = true;

    if (btn(7) && !was(7)) primaryDown();
    if (!btn(7) && was(7)) primaryUp();
    if (btn(0) && !was(0)) press({ type: 'secondary', ...aim() });
    if (btn(3) && !was(3)) press({ type: 'secondary', lob: true, ...aim() });
    if (btn(1) && !was(1)) press({ type: 'jump' });
    if (btn(4) && !was(4)) press({ type: 'special' });
    if (btn(5) && !was(5)) press({ type: 'ultimate' });
    if (btn(11) && !was(11)) toggleView();
    if (btn(9) && !was(9) && cb.onPause) cb.onPause();
    pad.prev = gp.buttons.map((b, i) => btn(i));
    return res;
  }

  // ── PER-FRAME ────────────────────────────────────────────
  // ctx = { me, ball } from the latest snapshot
  function update(dt, ctx) {
    state.lastCtx = ctx;
    const gp = pollGamepad(dt);

    // Cancel a charge if the ball has gone.
    if (state.charging && !canKickLocal()) state.charging = false;
    if (state.passing && !canKickLocal()) state.passing = false;

    let f = 0, r = 0;
    if (keys.KeyW || keys.ArrowUp) f += 1;
    if (keys.KeyS || keys.ArrowDown) f -= 1;
    if (keys.KeyD || keys.ArrowRight) r += 1;
    if (keys.KeyA || keys.ArrowLeft) r -= 1;
    if (touch.joyId !== null) { r += touch.joyX; f -= touch.joyY; }
    if (gp) { r += gp.mx; f -= gp.my; }

    // Rotate "forward/right" from camera space into world space.
    const yaw = camera.yaw;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = -fz, rz = fx;
    let mx = f * fx + r * rx, mz = f * fz + r * rz;
    const n = Math.hypot(mx, mz);
    if (n > 1) { mx /= n; mz /= n; }

    const sprint = !!(keys.ShiftLeft || keys.ShiftRight || touch.sprint || touch.sprintAuto || (gp && gp.sprint));
    const input = { mx, mz, sprint, charging: state.charging, ...aim() };
    const actions = queue.splice(0, queue.length);
    return { input, actions };
  }

  // What the HUD / renderer need to show the shot preview.
  function aimPreview(myStats) {
    if (!state.charging || !settings.showAim) return null;
    const c = charge();
    const a = aim();
    const power = PHYS.shotMin + (PHYS.shotMax * (0.75 + myStats.shooting / 330) - PHYS.shotMin) * c;
    const curl = strafe();
    return { yaw: a.aimYaw, elev: a.aimElev + 0.05 * c, power, charge: c, spin: -curl * 10 * (0.4 + 0.6 * c) };
  }

  function reset(yaw) {
    camera.yaw = yaw;
    camera.pitch = DEFAULT_PITCH;
    camera.mode = 'third';
    state.charging = state.passing = false;
    queue.length = 0;
  }

  return {
    init, update, reset, requestLock, releaseLock, aimPreview, toggleView, centerCamera,
    camera, settings, saveSettings,
    get locked() { return locked; },
    get fallbackMouse() { return fallbackMouse; },
    get chargeLevel() { return charge(); },
    get charging() { return state.charging; },
    get usingPad() { return pad.active; },
    isTouchDevice
  };
})();
