// ============================================================
// CAMELIAS FC — Menus, character select and HUD
// ------------------------------------------------------------
// Only touches the HTML. Game logic lives in shared/engine.js,
// drawing in js/render3d.js, controls in js/input.js and the
// session/loop in js/game.js.
// ============================================================
const UI = (function () {
  'use strict';
  const { CHARACTERS, ROLES, Maps } = Shared;
  const $ = id => document.getElementById(id);
  let MI = null;            // this match's info: venue, mode and pitch (Engine.matchInfo)
  let selectedCharId = null;
  let onCharSelected = null;
  let portraitFor = null;   // set by phase 3 (3D portraits)

  // ── SCREENS & OVERLAYS ───────────────────────────────────
  function showScreen(name) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const el = $('screen-' + name);
    if (el) el.classList.add('active');
  }
  function overlay(id, show) {
    const el = $(id);
    if (el) el.classList.toggle('show', show);
  }

  // ── CHARACTER SELECT ─────────────────────────────────────
  function buildCharGrid(onSelect) {
    onCharSelected = onSelect;
    const grid = $('char-grid');
    grid.innerHTML = '';
    CHARACTERS.forEach(c => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'char-card';
      card.dataset.id = c.id;
      card.disabled = !c.unlocked;
      card.setAttribute('aria-label', c.unlocked ? `${c.name}, ${ROLES[c.role].label}` : 'Locked character');
      card.innerHTML = `
        <span class="char-num">${c.id}</span>
        ${c.unlocked ? '' : '<span class="char-lock" aria-hidden="true">🔒</span>'}
        <div class="char-portrait"></div>
        <div class="char-name">${c.unlocked ? c.name : '???'}</div>
        <div class="role-badge role-${c.role}">${c.unlocked ? ROLES[c.role].abbr : '???'}</div>`;
      const portrait = card.querySelector('.char-portrait');
      const img = portraitFor && c.unlocked ? portraitFor(c) : null;
      if (img) portrait.appendChild(img);
      else {
        const cv = document.createElement('canvas');
        cv.width = cv.height = 92;
        drawAvatar(cv.getContext('2d'), c, 46, 50, 40, c.unlocked);
        portrait.appendChild(cv);
      }
      card.addEventListener('click', () => selectChar(c.id));
      grid.appendChild(card);
    });
  }

  function selectChar(id) {
    const c = CHARACTERS.find(x => x.id === id);
    if (!c || !c.unlocked) return;
    selectedCharId = id;
    document.querySelectorAll('.char-card').forEach(el => el.classList.toggle('selected', +el.dataset.id === id));
    refreshDetail(c);
    if (onCharSelected) onCharSelected(c);
  }

  const TRIGGERS = {
    GK: 'Charges with saves',
    DEF: 'Charges with tackles & steals',
    MID: 'Charges with completed passes',
    ATK: 'Charges with shots, dribbling & goals'
  };

  function refreshDetail(c) {
    const panel = $('detail-panel');
    if (!c) {
      panel.innerHTML = '<div class="detail-empty">Pick a player<br>to see their stats and abilities</div>';
      return;
    }
    const role = ROLES[c.role];
    const ab = c.abilities;
    panel.innerHTML = `
      <div class="detail-preview" id="detail-preview"></div>
      <div>
        <div class="detail-name">${c.name}</div>
        <div class="detail-role role-${c.role}">${role.label} · #${c.id}</div>
      </div>
      <div>
        <div class="section-title">Stats</div>
        ${statRow('Speed', c.stats.speed)}
        ${statRow('Shoot', c.stats.shooting)}
        ${statRow('Defense', c.stats.defense)}
        ${statRow('Pass', c.stats.passing)}
      </div>
      <div>
        <div class="section-title">Abilities</div>
        <div class="ability-card">
          <div class="kind special">Special · Q</div>
          <div class="nm">${ab.special.name}</div>
          <div class="ds">${ab.special.description}</div>
          <div class="how">Charges over time (~12 s)</div>
        </div>
        <div class="ability-card">
          <div class="kind ultimate">Ultimate · E</div>
          <div class="nm">${ab.ultimate.name}</div>
          <div class="ds">${ab.ultimate.description}</div>
          <div class="how">${TRIGGERS[c.role]}</div>
        </div>
      </div>`;
    if (UI.onPreview) UI.onPreview($('detail-preview'), c);
  }

  function statRow(label, val) {
    return `<div class="stat-row"><div class="stat-label">${label}</div>
      <div class="stat-track"><div class="stat-fill" style="width:${val}%"></div></div>
      <div class="stat-val">${val}</div></div>`;
  }

  // Simple 2D avatar (used until the 3D portraits are ready).
  function drawAvatar(g, c, cx, cy, r, colored) {
    const skin = colored ? c.skinColor : '#2a3366';
    const hair = colored ? c.hairColor : '#161c3d';
    const shirt = colored ? (c.role === 'GK' ? '#ffc83d' : '#2f6bff') : '#1a2148';
    g.beginPath(); g.arc(cx, cy + r * 0.95, r * 0.85, Math.PI, 0, false); g.fillStyle = shirt; g.fill();
    g.beginPath(); g.arc(cx, cy - r * 0.08, r * 0.5, 0, Math.PI * 2); g.fillStyle = skin; g.fill();
    g.beginPath(); g.arc(cx, cy - r * 0.12, r * 0.52, Math.PI, 0, false); g.fillStyle = hair; g.fill();
  }

  // ── HUD ──────────────────────────────────────────────────
  const RING_ORB = 2 * Math.PI * 27;
  const RING_POWER = 2 * Math.PI * 22;

  function setupHud(info) {
    const c = CHARACTERS.find(x => x.id === info.charId);
    $('p-hud-num').textContent = '#' + c.id;
    $('p-hud-name').textContent = c.name;
    $('p-hud-role').textContent = ROLES[info.role].label + (info.captain ? ' · Captain' : '');
    $('p-hud-name').classList.toggle('captain', !!info.captain);
    $('special-name').textContent = c.abilities.special.name;
    $('ultimate-name').textContent = c.abilities.ultimate.name;
    $('feed').innerHTML = '';
    lastScore = [0, 0];
    lastPoss = '';
  }

  // The venue and mode of this match (shown under the clock)
  function setMatch(info, myTeam) {
    MI = info;
    myTeamNow = myTeam;
    const mode = Maps.MODES[info.mode];
    $('venue-label').textContent = `${Maps.venueName(info.venue)} · ${mode ? mode.name : ''}`;
    $('onenet-status').hidden = !info.oneNet;
  }
  let myTeamNow = 0;

  function fmtTime(t) {
    t = Math.max(0, Math.ceil(t));
    return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  }

  let lastScore = [0, 0];
  let lastPoss = '';
  const PHASE_LABEL = { halftime: 'HALF TIME', fulltime: 'FULL TIME' };
  const TEAM_LABEL = ['CAMELIAS', 'RIVALS'];

  // One net: who has the ball, and can they score yet?
  function updatePoss(snap) {
    if (!snap.poss) return;
    const [team, cleared] = snap.poss;
    const key = team + ':' + cleared;
    if (key === lastPoss) return;
    lastPoss = key;
    const el = $('onenet-status');
    el.className = 'onenet' + (team === null ? ' keeper' : (team === 0 ? ' home' : ' away') + (cleared ? ' cleared' : ' mustclear'));
    if (team === null) el.textContent = "Keeper's ball";
    else {
      const who = team === myTeamNow ? 'YOU' : TEAM_LABEL[team];
      el.textContent = cleared ? `${who} can score ✓` : `${who}: back past the line ↩`;
    }
  }

  function updateHud(snap, me, extra = {}) {
    $('timer-display').textContent = fmtTime(snap.time);
    $('half-label').textContent = PHASE_LABEL[snap.phase] || (snap.half === 1 ? '1ST HALF' : '2ND HALF');
    ['score-home', 'score-away'].forEach((id, i) => {
      if (snap.score[i] !== lastScore[i]) {
        const el = $(id);
        el.textContent = snap.score[i];
        el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
      }
    });
    lastScore = snap.score.slice();
    updatePoss(snap);

    // Crosshair + shot power ring
    const ch = $('crosshair');
    ch.classList.toggle('on', !!extra.crosshair);
    ch.classList.toggle('charging', !!extra.charge);
    if (extra.charge) {
      const pf = $('power-fill');
      pf.style.strokeDashoffset = RING_POWER * (1 - extra.charge);
      pf.style.stroke = extra.charge > 0.85 ? '#ff6b4a' : extra.charge > 0.5 ? '#ffc83d' : '#5b8cff';
    }

    if (!me) return;
    // Stamina
    const st = $('stamina-fill');
    st.style.width = me.stamina + '%';
    st.className = 'stamina-fill' + (me.stamina < 25 ? ' low' : me.stamina < 55 ? ' mid' : '');

    // Ability orbs
    if (me.ab) {
      orb('ab-special', 'special-state', me.ab.sp, me.ab.spOn, me.ab.spCd, me.ab.locked, 'touch-btn-special');
      orb('ab-ultimate', 'ultimate-state', me.ab.ul, me.ab.ulOn, 0, me.ab.locked, 'touch-btn-ultimate', me.ab.ulT);
    }
  }

  function orb(id, stateId, charge, active, cooldown, locked, touchId, activeT) {
    const el = $(id);
    const ready = charge >= 100 && !active && !(cooldown > 0) && !(locked > 0);
    el.classList.toggle('ready', ready);
    el.classList.toggle('active', !!active);
    el.classList.toggle('locked', locked > 0);
    el.querySelector('.orb-fill').style.strokeDashoffset = RING_ORB * (1 - Math.min(100, charge) / 100);
    $(stateId).textContent = locked > 0 ? `Locked ${Math.ceil(locked)}s`
      : active ? (activeT > 0 ? `Active ${Math.ceil(activeT)}s` : 'Active!')
      : cooldown > 0 ? `Cooldown ${Math.ceil(cooldown)}s`
      : ready ? 'READY' : Math.floor(charge) + '%';
    const tb = $(touchId);
    if (tb) tb.classList.toggle('ready', ready);
  }

  // ── MINIMAP ──────────────────────────────────────────────
  // Shows the whole pitch, or only the half in play in one-net games.
  function drawMinimap(snap, roster, localId, camYaw) {
    const cv = $('minimap');
    if (!cv || !snap || !MI) return;
    const F = MI.field;
    const g = cv.getContext('2d');
    const W = cv.width, H = cv.height, pad = 8;
    const x0 = MI.oneNet ? MI.area.x0 : -F.halfL, x1 = F.halfL;
    const k = Math.min((W - pad * 2) / (x1 - x0), (H - pad * 2) / F.width);   // keep the real shape
    const ox = (W - (x1 - x0) * k) / 2, oy = (H - F.width * k) / 2;
    const X = x => ox + (x - x0) * k;
    const Y = z => oy + (z + F.halfW) * k;
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(29,107,51,0.55)';
    g.fillRect(X(x0), Y(-F.halfW), (x1 - x0) * k, F.width * k);
    g.strokeStyle = 'rgba(255,255,255,0.45)';
    g.lineWidth = 1;
    g.strokeRect(X(x0), Y(-F.halfW), (x1 - x0) * k, F.width * k);
    if (!MI.oneNet) {
      g.beginPath(); g.moveTo(X(0), Y(-F.halfW)); g.lineTo(X(0), Y(F.halfW)); g.stroke();
      g.beginPath(); g.arc(X(0), Y(0), F.centerRadius * k, 0, Math.PI * 2); g.stroke();
    }
    for (const s of MI.oneNet ? [1] : [-1, 1]) {
      const bx = s < 0 ? X(-F.halfL) : X(F.halfL - F.boxDepth);
      g.strokeRect(bx, Y(-F.boxWidth / 2), F.boxDepth * k, F.boxWidth * k);
      g.fillStyle = '#fff';
      g.fillRect(s < 0 ? X(-F.halfL) - 3 : X(F.halfL), Y(-F.goalWidth / 2), 3, F.goalWidth * k);
    }
    if (MI.oneNet) {
      // "The line": you must bring the ball back past it before you can score
      const lx = X(F.halfL - F.boxDepth);
      g.save();
      g.setLineDash([4, 3]);
      g.strokeStyle = snap.poss && snap.poss[1] ? 'rgba(120,255,160,0.8)' : 'rgba(255,200,61,0.85)';
      g.beginPath(); g.moveTo(lx, Y(-F.halfW)); g.lineTo(lx, Y(F.halfW)); g.stroke();
      g.restore();
    }
    snap.players.forEach(p => {
      const info = roster[p.id];
      if (p.sentOff > 0) return;
      // Invisible enemies (Fantasma) don't show up on your map
      if (p.fx.includes('ghost') && info.team !== roster[localId].team) return;
      const me = p.id === localId;
      const r = me ? 5 : info.captain ? 5 : 3.6;
      g.beginPath();
      g.arc(X(p.x), Y(p.z), r, 0, Math.PI * 2);
      g.fillStyle = me ? '#ffc83d' : info.team === 0 ? '#5b8cff' : info.team === 1 ? '#ff5a4a' : '#b8e23a';
      g.fill();
      if (info.human && !me) { g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke(); }
      if (info.captain) {
        // The captain's C
        g.fillStyle = me ? '#0b1020' : '#ffffff';
        g.font = '900 8px Inter, Arial, sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('C', X(p.x), Y(p.z) + 0.5);
        g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      }
      if (me) {
        // Camera direction wedge
        g.beginPath();
        g.moveTo(X(p.x), Y(p.z));
        g.arc(X(p.x), Y(p.z), 16, Math.atan2(Math.cos(camYaw), Math.sin(camYaw)) - 0.4, Math.atan2(Math.cos(camYaw), Math.sin(camYaw)) + 0.4);
        g.closePath();
        g.fillStyle = 'rgba(255,200,61,0.25)';
        g.fill();
      }
    });
    const b = snap.ball;
    g.beginPath();
    g.arc(X(b.x), Y(b.z), 2.6 + Math.min(3, b.y * 0.6), 0, Math.PI * 2);
    g.fillStyle = '#fff';
    g.fill();
  }

  // ── EVENT FEED ───────────────────────────────────────────
  function feed(html, kind) {
    const f = $('feed');
    const item = document.createElement('div');
    item.className = 'feed-item' + (kind ? ' ' + kind : '');
    item.innerHTML = html;
    f.prepend(item);
    while (f.children.length > 5) f.lastChild.remove();
    setTimeout(() => item.remove(), 5200);
  }

  // ── BANNERS ──────────────────────────────────────────────
  let bannerTimer = null;
  function showBanner(text, ms = 1600, gold = false) {
    const el = $('banner');
    $('banner-text').textContent = text;
    el.classList.toggle('gold', gold);
    el.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => el.classList.remove('show'), ms);
  }

  function showGoal(team, scorerName) {
    const el = $('goal-flash');
    $('goal-flash-text').className = 'goal-text ' + (team === 0 ? 'home' : 'away');
    $('goal-flash-scorer').textContent = scorerName || '';
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  }

  function showResult(score, scorers, myTeam = 0) {
    const [h, a] = score;
    const mine = myTeam === 0 ? h - a : a - h;
    const el = $('result-text');
    el.textContent = mine > 0 ? 'VICTORY!' : mine < 0 ? 'DEFEAT' : 'DRAW';
    el.className = 'result ' + (mine > 0 ? 'win' : mine < 0 ? 'lose' : 'draw');
    $('final-score').textContent = h + ' – ' + a;
    $('scorers').innerHTML = (scorers || []).map(s => `<li>⚽ ${s}</li>`).join('');
    showScreen('gameover');
  }

  // Online: characters a teammate already picked can't be chosen
  function setTaken(ids) {
    document.querySelectorAll('.char-card').forEach(el => {
      const c = CHARACTERS.find(x => x.id === +el.dataset.id);
      const taken = ids.includes(c.id);
      el.classList.toggle('taken', taken);
      el.disabled = !c.unlocked || taken;
    });
  }

  // ── SETTINGS ─────────────────────────────────────────────
  function bindSettings(settings, onChange) {
    const sens = $('set-sens'), inv = $('set-invert'), aim = $('set-aim'), hq = $('set-hq'), snd = $('set-sound');
    sens.value = settings.sensitivity;
    inv.checked = !!settings.invertY;
    aim.checked = settings.showAim !== false;
    hq.checked = settings.hq !== false;
    snd.checked = settings.sound !== false;
    const out = () => { $('sens-val').textContent = (+sens.value).toFixed(1) + '×'; };
    out();
    sens.addEventListener('input', () => { settings.sensitivity = +sens.value; out(); onChange(); });
    inv.addEventListener('change', () => { settings.invertY = inv.checked; onChange(); });
    aim.addEventListener('change', () => { settings.showAim = aim.checked; onChange(); });
    hq.addEventListener('change', () => { settings.hq = hq.checked; onChange(); });
    snd.addEventListener('change', () => { settings.sound = snd.checked; onChange(); });
  }

  return {
    showScreen, overlay, buildCharGrid, selectChar, refreshDetail, setupHud, updateHud, setMatch,
    drawMinimap, feed, showBanner, showGoal, showResult, fmtTime, bindSettings, setTaken,
    onPreview: null,
    setPortraitProvider(fn) { portraitFor = fn; },
    get selectedCharId() { return selectedCharId; },
    clearSelection() {
      selectedCharId = null;
      refreshDetail(null);
      document.querySelectorAll('.char-card').forEach(el => el.classList.remove('selected'));
    }
  };
})();
