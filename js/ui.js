// ============================================================
// CAMELIAS FC — Menus, character select and HUD
// ------------------------------------------------------------
// Only touches the HTML. Game logic lives in shared/engine.js,
// drawing in js/render3d.js, the session/loop in js/game.js.
// ============================================================
const UI = (function () {
  'use strict';
  const { CHARACTERS, ROLES } = Shared;
  const $ = id => document.getElementById(id);
  let selectedCharId = null;
  let onCharSelected = null;

  // ── SCREENS ──────────────────────────────────────────────
  function showScreen(name) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const el = $('screen-' + name);
    if (el) el.classList.add('active');
  }

  // ── CHARACTER SELECT ─────────────────────────────────────
  function buildCharGrid(onSelect) {
    onCharSelected = onSelect;
    const grid = $('char-grid');
    grid.innerHTML = '';
    CHARACTERS.forEach(c => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'char-card' + (c.unlocked ? '' : ' locked');
      card.dataset.id = c.id;
      card.disabled = !c.unlocked;
      card.setAttribute('aria-label', c.unlocked ? `${c.name}, ${ROLES[c.role].label}` : 'Locked character');

      const avatarWrap = document.createElement('div');
      avatarWrap.className = 'char-avatar';
      const avatar = document.createElement('canvas');
      avatar.width = avatar.height = 70;
      avatar.className = 'char-avatar-canvas';
      drawAvatar(avatar.getContext('2d'), c, 35, 35, 30, c.unlocked);
      avatarWrap.appendChild(avatar);
      const num = document.createElement('div');
      num.className = 'char-number';
      num.textContent = c.id;
      avatarWrap.appendChild(num);

      const name = document.createElement('div');
      name.className = 'char-name';
      name.textContent = c.unlocked ? c.name : '???';
      const role = document.createElement('div');
      role.className = 'char-role-badge';
      role.textContent = c.unlocked ? ROLES[c.role].abbr : '???';
      if (c.unlocked) role.style.color = ROLES[c.role].color;

      card.append(avatarWrap, name, role);
      if (!c.unlocked) {
        const lock = document.createElement('div');
        lock.className = 'lock-overlay';
        lock.textContent = '🔒';
        card.appendChild(lock);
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

  function refreshDetail(c) {
    const panel = $('detail-panel');
    if (!c) {
      panel.innerHTML = '<div class="detail-empty">Select a character<br>to see details</div>';
      return;
    }
    const role = ROLES[c.role];
    const ab = c.abilities;
    panel.innerHTML = `
      <div>
        <div class="detail-name">${c.name}</div>
        <div class="detail-role" style="color:${role.color}">${role.label} · #${c.id}</div>
      </div>
      <div class="stats-section">
        <div class="section-title">Stats</div>
        ${statRow('Speed', c.stats.speed)}
        ${statRow('Shoot', c.stats.shooting)}
        ${statRow('Defense', c.stats.defense)}
        ${statRow('Pass', c.stats.passing)}
      </div>
      <div>
        <div class="section-title">Abilities</div>
        <div class="ability-card" style="margin-bottom:0.6rem">
          <div class="ability-type special">Special · Q · charges over time</div>
          <div class="ability-card-name">${ab.special.name}</div>
          <div class="ability-card-desc">${ab.special.description}</div>
        </div>
        <div class="ability-card">
          <div class="ability-type ultimate">Ultimate · E · charges by ${role.ultimateTrigger}s</div>
          <div class="ability-card-name">${ab.ultimate.name}</div>
          <div class="ability-card-desc">${ab.ultimate.description}</div>
        </div>
      </div>`;
  }

  function statRow(label, val) {
    return `<div class="stat-row"><div class="stat-label">${label}</div>
      <div class="stat-track"><div class="stat-fill" style="width:${val}%"></div></div>
      <div class="stat-val">${val}</div></div>`;
  }

  function drawAvatar(g, c, cx, cy, r, colored) {
    const skin = colored ? c.skinColor : '#3a3a55';
    const hair = colored ? c.hairColor : '#1a1a2e';
    const shirt = colored ? (c.role === 'GK' ? '#ffc83d' : '#1f5cff') : '#222233';
    g.beginPath(); g.arc(cx, cy + r * 0.6, r * 0.85, Math.PI, 0, false); g.fillStyle = shirt; g.fill();
    g.beginPath(); g.arc(cx, cy - r * 0.08, r * 0.52, 0, Math.PI * 2); g.fillStyle = skin; g.fill();
    g.beginPath(); g.arc(cx, cy - r * 0.08, r * 0.52, Math.PI, 0, false); g.fillStyle = hair; g.fill();
    if (colored) {
      g.beginPath();
      g.arc(cx - r * 0.16, cy - r * 0.04, r * 0.07, 0, Math.PI * 2);
      g.arc(cx + r * 0.16, cy - r * 0.04, r * 0.07, 0, Math.PI * 2);
      g.fillStyle = '#222'; g.fill();
    }
  }

  // ── HUD ──────────────────────────────────────────────────
  function setupHud(info) {
    const c = CHARACTERS.find(x => x.id === info.charId);
    $('p-hud-num').textContent = '#' + c.id;
    $('p-hud-name').textContent = c.name;
    $('p-hud-role').textContent = ROLES[c.role].label;
    $('special-name').textContent = c.abilities.special.name;
    $('ultimate-name').textContent = c.abilities.ultimate.name;
    $('ctrl-special-name').textContent = c.abilities.special.name;
    $('ctrl-ultimate-name').textContent = c.abilities.ultimate.name;
  }

  function fmtTime(t) {
    t = Math.max(0, Math.ceil(t));
    return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  }

  function updateHud(snap, me) {
    $('timer-display').textContent = fmtTime(snap.time);
    $('half-label').textContent = snap.half === 1 ? '1ST HALF' : '2ND HALF';
    $('score-home').textContent = snap.score[0];
    $('score-away').textContent = snap.score[1];
    if (!me || !me.ab) return;
    $('special-bar').style.width = me.ab.sp + '%';
    $('ultimate-bar').style.width = me.ab.ul + '%';
    $('special-bar').classList.toggle('full', me.ab.sp >= 100);
    $('ultimate-bar').classList.toggle('full', me.ab.ul >= 100);
    $('special-active').classList.toggle('visible', me.ab.spOn);
    $('ultimate-active').classList.toggle('visible', me.ab.ulOn);
  }

  // ── OVERLAYS ─────────────────────────────────────────────
  let kickoffTimer = null;
  function showBanner(text, ms = 1600) {
    const el = $('kickoff-overlay');
    $('kickoff-text').textContent = text;
    el.style.display = 'flex';
    clearTimeout(kickoffTimer);
    kickoffTimer = setTimeout(() => { el.style.display = 'none'; }, ms);
  }

  let goalTimer = null;
  function showGoal(team, scorerName) {
    const el = $('goal-flash');
    const t = $('goal-flash-text');
    t.textContent = 'GOAL!';
    t.className = 'goal-flash-text ' + (team === 0 ? 'home' : 'away');
    $('goal-flash-scorer').textContent = scorerName || '';
    el.classList.add('show');
    clearTimeout(goalTimer);
    goalTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function showResult(score) {
    const [h, a] = score;
    const el = $('result-text');
    el.textContent = h > a ? 'VICTORY!' : h < a ? 'DEFEAT' : 'DRAW';
    el.className = 'gameover-result ' + (h > a ? 'win' : h < a ? 'lose' : 'draw');
    $('final-score').textContent = h + ' – ' + a;
    showScreen('gameover');
  }

  return {
    showScreen, buildCharGrid, selectChar, refreshDetail, setupHud, updateHud,
    showBanner, showGoal, showResult, fmtTime,
    get selectedCharId() { return selectedCharId; },
    clearSelection() { selectedCharId = null; refreshDetail(null); document.querySelectorAll('.char-card').forEach(el => el.classList.remove('selected')); }
  };
})();
