// ============================================================
// CAMELIAS FC — Sound effects (made with code, no audio files)
// ------------------------------------------------------------
// Every sound is built from two ingredients of the Web Audio API:
//   • oscillators (pure tones: whistles, thumps, metal "clang")
//   • noise (random samples: crowd, swish, ball impact)
// shaped by a volume envelope (quick attack, then fade out).
// Browsers only allow sound after the player clicks something,
// so Sfx.unlock() is called from the first button press.
// ============================================================
const Sfx = (function () {
  'use strict';
  let ctx = null, master = null, noiseBuf = null;
  let enabled = true;
  let ambience = null;

  function unlock() {
    if (!enabled) return;
    try {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = 0.55;
        master.connect(ctx.destination);
        // 2 seconds of white noise we can reuse for every noisy sound
        noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const d = noiseBuf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      if (ctx.state === 'suspended') ctx.resume();
    } catch (e) { ctx = null; }
  }

  const ready = () => enabled && ctx && ctx.state === 'running';

  // Volume envelope: 0 → peak in `a` seconds, then fade over `d` seconds
  function env(node, t, peak, a, d) {
    node.gain.setValueAtTime(0.0001, t);
    node.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
    node.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }

  function tone(type, f0, f1, peak, a, d, when = 0) {
    const t = ctx.currentTime + when;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + a + d);
    env(g, t, peak, a, d);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + a + d + 0.05);
  }

  function noise(filterType, freq, q, peak, a, d, when = 0, sweepTo) {
    const t = ctx.currentTime + when;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = filterType;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + a + d);
    f.Q.value = q;
    const g = ctx.createGain();
    env(g, t, peak, a, d);
    src.connect(f).connect(g).connect(master);
    src.start(t, Math.random());
    src.stop(t + a + d + 0.05);
  }

  // ── The sounds ───────────────────────────────────────────
  function kick(power = 20) {
    if (!ready()) return;
    const p = Math.min(1, power / 30);
    tone('sine', 150, 48, 0.55 + p * 0.45, 0.004, 0.13);     // body "thump"
    noise('bandpass', 1800, 1.2, 0.25 + p * 0.3, 0.002, 0.045); // leather "slap"
  }
  function pass() {
    if (!ready()) return;
    tone('sine', 170, 70, 0.4, 0.004, 0.09);
    noise('bandpass', 2200, 1.4, 0.16, 0.002, 0.03);
  }
  function bounce(v = 4) {
    if (!ready()) return;
    tone('sine', 120, 60, Math.min(0.35, v * 0.04), 0.003, 0.08);
  }
  function whistle(times = 1) {
    if (!ready()) return;
    for (let i = 0; i < times; i++) {
      const t = ctx.currentTime + i * 0.42;
      const len = i === times - 1 && times > 1 ? 0.7 : 0.32;
      const o = ctx.createOscillator(), lfo = ctx.createOscillator(), lg = ctx.createGain(), g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = 2950;
      lfo.frequency.value = 28;           // the "trill" of the pea inside
      lg.gain.value = 140;
      lfo.connect(lg).connect(o.frequency);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
      g.gain.setValueAtTime(0.16, t + len - 0.06);
      g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      o.connect(g).connect(master);
      o.start(t); lfo.start(t);
      o.stop(t + len + 0.05); lfo.stop(t + len + 0.05);
    }
  }
  function post() {
    if (!ready()) return;
    [523, 1247, 2213, 3301].forEach((f, i) => tone('sine', f, f * 0.995, 0.22 / (i + 1), 0.002, 0.7 - i * 0.12));
  }
  function save() {
    if (!ready()) return;
    noise('lowpass', 900, 0.8, 0.6, 0.003, 0.12);
    tone('sine', 110, 60, 0.35, 0.003, 0.1);
  }
  function slide() {
    if (!ready()) return;
    noise('highpass', 900, 0.7, 0.22, 0.04, 0.35, 0, 3500);
  }
  function roar(big = true) {
    if (!ready()) return;
    noise('bandpass', 700, 0.6, big ? 0.55 : 0.25, 0.35, big ? 3.2 : 1.4, 0, 1100);
    noise('bandpass', 1600, 0.9, big ? 0.3 : 0.12, 0.25, big ? 2.6 : 1.0);
  }
  function groan() {
    if (!ready()) return;
    noise('bandpass', 500, 0.8, 0.22, 0.15, 1.1, 0, 260);
  }
  // Ability activated: whoosh (special) or rising power-up (ultimate)
  function power(kind) {
    if (!ready()) return;
    if (kind === 'ultimate') {
      tone('sawtooth', 160, 720, 0.12, 0.05, 0.55);
      tone('triangle', 900, 2200, 0.1, 0.05, 0.5, 0.08);
      noise('bandpass', 800, 0.8, 0.18, 0.05, 0.5, 0, 4000);
    } else {
      noise('bandpass', 600, 1.2, 0.28, 0.02, 0.28, 0, 3200);
      tone('sine', 420, 880, 0.08, 0.01, 0.2);
    }
  }
  function denied() {
    if (!ready()) return;
    tone('square', 220, 160, 0.06, 0.005, 0.16);
  }
  function click() {
    if (!ready()) return;
    tone('triangle', 880, 660, 0.08, 0.002, 0.05);
  }

  // Low murmur of the crowd during a match
  function startAmbience() {
    if (!ready() || ambience) return;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = 520; f.Q.value = 0.5;
    const g = ctx.createGain();
    g.gain.value = 0.0001;
    g.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + 1.5);
    src.connect(f).connect(g).connect(master);
    src.start();
    ambience = { src, g };
  }
  function stopAmbience() {
    if (!ambience || !ctx) return;
    const a = ambience;
    ambience = null;
    a.g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.3);
    a.src.stop(ctx.currentTime + 1.2);
  }

  function setEnabled(on) {
    enabled = !!on;
    if (!enabled) stopAmbience();
    if (ctx) master.gain.value = enabled ? 0.55 : 0;
  }

  return {
    unlock, setEnabled, kick, pass, bounce, whistle, post, save, slide, roar, groan, click, power, denied,
    startAmbience, stopAmbience,
    get enabled() { return enabled; }
  };
})();
