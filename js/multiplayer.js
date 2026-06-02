// ============================================================
// CAMELIAS FC — Multiplayer Engine (PeerJS WebRTC)
// ============================================================

const MP_PREFIX = 'CAMFC-';

const MP = {
  peer: null,
  isHost: false,
  code: '',
  localPeerId: '',
  localName: '',
  conns: {},           // peerId -> DataConnection (host stores all)
  hostConn: null,      // DataConnection to host (client only)
  players: [],         // [{peerId, name, charId}]
  phase: 'lobby',      // lobby | rps | draft | game
  draftMode: null,     // random | captain
  captainIds: [],      // [peerId, peerId]
  rpsChoices: {},      // peerId -> 'rock'|'paper'|'scissors'
  rpsWinner: null,
  currentPicker: null,
  availableChars: [],
  assignments: {},     // peerId -> charId
  syncTimer: null,
  active: false,
};

// ── Helpers ───────────────────────────────────────────────────

function mpGenCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

function mpNameOf(peerId) {
  return MP.players.find(p => p.peerId === peerId)?.name || '???';
}

function mpBroadcast(msg, skipId) {
  Object.entries(MP.conns).forEach(([id, c]) => {
    if (id !== skipId && c.open) try { c.send(msg); } catch (_) {}
  });
}

function mpSendToHost(msg) {
  if (MP.isHost) {
    mpHostReceive(msg, MP.localPeerId);
  } else if (MP.hostConn?.open) {
    try { MP.hostConn.send(msg); } catch (_) {}
  }
}

// ── Create / Join ─────────────────────────────────────────────

function mpCreate(name) {
  const code = mpGenCode();
  MP.code = code;
  MP.localName = name;
  MP.isHost = true;
  MP.active = true;
  MP.players = [];
  MP.phase = 'lobby';
  MP.conns = {};
  MP.assignments = {};
  MP.rpsChoices = {};
  MP.captainIds = [];

  mpSetLobbyStatus('Creating lobby...');

  const peer = new Peer(MP_PREFIX + code, { debug: 0 });
  MP.peer = peer;

  peer.on('open', id => {
    MP.localPeerId = id;
    MP.players = [{ peerId: id, name }];
    mpRenderLobby();
  });

  peer.on('connection', conn => mpSetupConn(conn, true));

  peer.on('error', err => {
    if (err.type === 'unavailable-id') {
      mpShowLobbyError('That lobby code is in use. Please try again.');
    } else {
      mpShowLobbyError('Error: ' + err.type);
    }
  });
}

function mpJoin(name, code) {
  MP.code = code.toUpperCase().trim();
  MP.localName = name;
  MP.isHost = false;
  MP.active = true;
  MP.phase = 'lobby';
  MP.players = [];
  MP.conns = {};
  MP.assignments = {};
  MP.rpsChoices = {};
  MP.captainIds = [];

  showScreen('lobby');
  mpSetLobbyStatus('Connecting...');

  const peer = new Peer({ debug: 0 });
  MP.peer = peer;

  peer.on('open', id => {
    MP.localPeerId = id;
    const conn = peer.connect(MP_PREFIX + MP.code, { reliable: true, serialization: 'json' });
    MP.hostConn = conn;
    mpSetupConn(conn, false);
  });

  peer.on('error', err => {
    const msg = err.type === 'peer-unavailable'
      ? `Lobby "${MP.code}" not found. Check the code.`
      : 'Connection error: ' + err.type;
    mpShowMpError(msg);
    mpLeave();
    showScreen('multiplayer');
  });
}

// ── Connection Management ─────────────────────────────────────

function mpSetupConn(conn, incoming) {
  conn.on('open', () => {
    if (incoming) {
      MP.conns[conn.peer] = conn;
      conn.send({ type: 'lobby_sync', players: MP.players, phase: MP.phase });
    } else {
      conn.send({ type: 'join', peerId: MP.localPeerId, name: MP.localName });
    }
  });

  conn.on('data', data => {
    if (MP.isHost) mpHostReceive(data, conn.peer);
    else mpClientReceive(data);
  });

  conn.on('close', () => {
    if (MP.isHost) {
      MP.players = MP.players.filter(p => p.peerId !== conn.peer);
      delete MP.conns[conn.peer];
      if (MP.phase === 'lobby') {
        mpRenderLobby();
        mpBroadcast({ type: 'lobby_update', players: MP.players });
      }
    } else {
      if (MP.phase !== 'game') {
        mpShowLobbyError('Disconnected from host.');
      }
    }
  });

  conn.on('error', err => console.error('[MP] conn error', err));
}

// ── Host Message Handler ──────────────────────────────────────

function mpHostReceive(data, fromId) {
  switch (data.type) {

    case 'join': {
      if (MP.phase !== 'lobby') return;
      if (MP.players.length >= 5) { MP.conns[fromId]?.send({ type: 'error', msg: 'Lobby is full (max 5).' }); return; }
      if (MP.players.some(p => p.peerId === data.peerId)) return;
      MP.players.push({ peerId: data.peerId, name: data.name, charId: null });
      mpRenderLobby();
      mpBroadcast({ type: 'lobby_update', players: MP.players });
      break;
    }

    case 'rps_choice': {
      if (MP.phase !== 'rps') return;
      if (!MP.captainIds.includes(fromId)) return;
      MP.rpsChoices[fromId] = data.choice;
      mpBroadcast({ type: 'rps_chosen', peerId: fromId }, fromId);
      mpRenderRPS();
      const [c1, c2] = MP.captainIds;
      if (MP.rpsChoices[c1] && MP.rpsChoices[c2]) mpResolveRPS();
      break;
    }

    case 'char_pick': {
      if (MP.phase !== 'draft') return;
      if (fromId !== MP.currentPicker) return;
      mpDoCharPick(data.targetId, data.charId);
      break;
    }

    case 'player_pos': {
      mpBroadcast(data, fromId);
      if (G) mpApplyRemotePos(data);
      break;
    }

  }
}

// ── Client Message Handler ────────────────────────────────────

function mpClientReceive(data) {
  switch (data.type) {

    case 'lobby_sync':
    case 'lobby_update': {
      MP.players = data.players;
      if (data.phase) MP.phase = data.phase;
      mpRenderLobby();
      break;
    }

    case 'draft_start': {
      MP.draftMode = data.mode;
      MP.captainIds = data.captains || [];
      MP.availableChars = [...data.availableChars];
      MP.assignments = {};
      MP.rpsChoices = {};
      MP.rpsWinner = null;
      if (data.mode === 'random') {
        MP.assignments = { ...data.assignments };
        MP.phase = 'draft';
        mpShowDraftPhase();
        setTimeout(() => { MP.phase = 'game'; mpLaunchGame(); }, 2200);
      } else {
        MP.phase = 'rps';
        mpShowRPSPhase();
      }
      break;
    }

    case 'rps_chosen': {
      if (data.peerId !== 'tie') MP.rpsChoices[data.peerId] = '__chosen__';
      else { MP.rpsChoices = {}; }
      mpRenderRPS();
      break;
    }

    case 'rps_result': {
      MP.rpsWinner = data.winner;
      MP.rpsChoices = { ...data.choices };
      MP.currentPicker = data.winner;
      MP.phase = 'draft';
      mpShowRPSResult(data);
      break;
    }

    case 'draft_update': {
      MP.assignments = { ...data.assignments };
      MP.currentPicker = data.currentPicker;
      MP.availableChars = [...data.availableChars];
      MP.players = data.players;
      mpRenderDraft();
      break;
    }

    case 'game_start': {
      MP.assignments = { ...data.assignments };
      MP.phase = 'game';
      mpLaunchGame();
      break;
    }

    case 'player_pos': {
      if (G) mpApplyRemotePos(data);
      break;
    }

    case 'ball_sync': {
      if (G && !MP.isHost) {
        G.ball.x = data.x;
        G.ball.y = data.y;
        G.ball.vx = data.vx;
        G.ball.vy = data.vy;
      }
      break;
    }

    case 'score_update': {
      if (G) {
        G.score[0] = data.score[0];
        G.score[1] = data.score[1];
        if (els) {
          els.scoreHome.textContent = G.score[0];
          els.scoreAway.textContent = G.score[1];
        }
      }
      break;
    }

    case 'error': {
      mpShowLobbyError(data.msg);
      break;
    }

  }
}

// ── Draft Logic ───────────────────────────────────────────────

function mpHostStartDraft(mode) {
  if (!MP.isHost || MP.players.length < 2) return;
  MP.draftMode = mode;
  const unlocked = CHARACTERS.filter(c => c.unlocked).map(c => c.id);
  MP.availableChars = [...unlocked];
  MP.assignments = {};

  if (mode === 'random') {
    const shuffled = [...unlocked].sort(() => Math.random() - 0.5);
    MP.players.forEach((p, i) => {
      MP.assignments[p.peerId] = shuffled[i % shuffled.length];
    });
    const msg = { type: 'draft_start', mode: 'random', captains: [], availableChars: unlocked, assignments: { ...MP.assignments } };
    mpBroadcast(msg);
    mpClientReceive(msg);
  } else {
    MP.captainIds = [MP.players[0].peerId, MP.players[1].peerId];
    MP.rpsChoices = {};
    const msg = { type: 'draft_start', mode: 'captain', captains: MP.captainIds, availableChars: unlocked };
    mpBroadcast(msg);
    mpClientReceive(msg);
  }
}

function mpResolveRPS() {
  const [c1, c2] = MP.captainIds;
  const ch1 = MP.rpsChoices[c1];
  const ch2 = MP.rpsChoices[c2];
  const beats = { rock: 'scissors', scissors: 'paper', paper: 'rock' };

  if (ch1 === ch2) {
    MP.rpsChoices = {};
    const tieMsg = { type: 'rps_chosen', peerId: 'tie' };
    mpBroadcast(tieMsg);
    mpClientReceive(tieMsg);
    return;
  }

  const winner = beats[ch1] === ch2 ? c1 : c2;
  MP.rpsWinner = winner;
  MP.currentPicker = winner;
  MP.phase = 'draft';

  const result = { type: 'rps_result', winner, choices: { [c1]: ch1, [c2]: ch2 } };
  mpBroadcast(result);
  mpClientReceive(result);
}

function mpDoCharPick(targetId, charId) {
  if (!MP.availableChars.includes(charId)) return;
  MP.assignments[targetId] = charId;
  MP.availableChars = MP.availableChars.filter(id => id !== charId);
  const p = MP.players.find(pl => pl.peerId === targetId);
  if (p) p.charId = charId;

  const unassigned = MP.players.filter(p => !MP.assignments[p.peerId]);
  if (unassigned.length === 0) {
    const msg = { type: 'game_start', assignments: { ...MP.assignments } };
    mpBroadcast(msg);
    mpClientReceive(msg);
    return;
  }

  const [c1, c2] = MP.captainIds;
  MP.currentPicker = MP.currentPicker === c1 ? c2 : c1;
  const update = {
    type: 'draft_update',
    assignments: { ...MP.assignments },
    currentPicker: MP.currentPicker,
    availableChars: [...MP.availableChars],
    players: MP.players.map(p => ({ ...p }))
  };
  mpBroadcast(update);
  mpClientReceive(update);
}

// ── Game Launch ───────────────────────────────────────────────

function mpLaunchGame() {
  const myCharId = MP.assignments[MP.localPeerId];
  if (!myCharId) { mpShowLobbyError('No character assigned!'); return; }
  startGame(myCharId, {
    multiplayer: true,
    assignments: { ...MP.assignments },
    players: MP.players.map(p => ({ ...p })),
    localPeerId: MP.localPeerId
  });
}

// ── In-Game Sync ─────────────────────────────────────────────

function mpStartSync() {
  if (MP.syncTimer) clearInterval(MP.syncTimer);
  MP.syncTimer = setInterval(() => {
    if (!G || !MP.active) return;
    const p = G.playerObj;
    if (p) {
      const msg = { type: 'player_pos', peerId: MP.localPeerId, x: p.x, y: p.y };
      if (MP.isHost) mpBroadcast(msg);
      else mpSendToHost(msg);
    }
    if (MP.isHost && G.ball) {
      mpBroadcast({ type: 'ball_sync', x: G.ball.x, y: G.ball.y, vx: G.ball.vx, vy: G.ball.vy });
    }
  }, 50);
}

function mpStopSync() {
  if (MP.syncTimer) { clearInterval(MP.syncTimer); MP.syncTimer = null; }
}

function mpApplyRemotePos(data) {
  if (!G) return;
  const p = G.allPlayers.find(pl => pl.mpPeerId === data.peerId);
  if (p && !p.isPlayer) { p.x = data.x; p.y = data.y; }
}

function mpBroadcastScore() {
  if (G && MP.isHost) {
    mpBroadcast({ type: 'score_update', score: [G.score[0], G.score[1]] });
  }
}

// ── Disconnect / Leave ────────────────────────────────────────

function mpLeave() {
  MP.active = false;
  mpStopSync();
  try { MP.peer?.destroy(); } catch (_) {}
  MP.peer = null;
  MP.isHost = false; MP.code = ''; MP.localPeerId = ''; MP.localName = '';
  MP.conns = {}; MP.hostConn = null; MP.players = [];
  MP.phase = 'lobby'; MP.draftMode = null; MP.captainIds = [];
  MP.rpsChoices = {}; MP.rpsWinner = null; MP.currentPicker = null;
  MP.availableChars = []; MP.assignments = {};
}

// ── UI Helpers ────────────────────────────────────────────────

function mpSetLobbyStatus(msg) {
  const el = document.getElementById('lobby-status-msg');
  if (el) el.textContent = msg;
}

function mpShowLobbyError(msg) {
  const el = document.getElementById('lobby-error-msg');
  if (el) { el.textContent = msg; el.style.display = 'block'; }
}

function mpShowMpError(msg) {
  const el = document.getElementById('mp-error-msg');
  if (el) { el.textContent = msg; el.style.display = 'block'; }
}

function mpClearErrors() {
  ['lobby-error-msg', 'mp-error-msg'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.textContent = ''; el.style.display = 'none'; }
  });
}

function mpShowPhase(phaseId) {
  ['lobby-phase-waiting', 'lobby-phase-rps', 'lobby-phase-draft'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = id === phaseId ? '' : 'none';
  });
}

// ── Lobby Phase UI ────────────────────────────────────────────

function mpRenderLobby() {
  mpShowPhase('lobby-phase-waiting');

  const codeEl = document.getElementById('lobby-code-val');
  if (codeEl) codeEl.textContent = MP.code;

  const copyBtn = document.getElementById('lobby-copy-btn');
  if (copyBtn) copyBtn.style.display = MP.isHost ? '' : 'none';

  const list = document.getElementById('lobby-players');
  if (list) {
    list.innerHTML = MP.players.map(p => `
      <div class="lobby-player-row ${p.peerId === MP.localPeerId ? 'lp-self' : ''}">
        <span class="lp-dot"></span>
        <span class="lp-name">${escHtml(p.name)}</span>
        ${p.peerId === MP.localPeerId ? '<span class="lp-you">YOU</span>' : ''}
      </div>
    `).join('');
  }

  const countEl = document.getElementById('lobby-player-count');
  if (countEl) countEl.textContent = MP.players.length + '/5';

  mpSetLobbyStatus(MP.players.length < 2
    ? 'Waiting for players… share the code!'
    : MP.players.length + ' players connected.');

  const draftOpts = document.getElementById('lobby-draft-options');
  if (draftOpts) draftOpts.style.display = (MP.isHost && MP.players.length >= 2) ? '' : 'none';
}

// ── RPS Phase UI ──────────────────────────────────────────────

function mpShowRPSPhase() {
  mpShowPhase('lobby-phase-rps');
  mpRenderRPS();
}

function mpRenderRPS() {
  const [c1, c2] = MP.captainIds;
  const c1Name = mpNameOf(c1);
  const c2Name = mpNameOf(c2);

  const c1Chose = !!MP.rpsChoices[c1];
  const c2Chose = !!MP.rpsChoices[c2];
  const isTie = MP.rpsChoices['tie'] !== undefined;

  const captainsEl = document.getElementById('rps-captains');
  if (captainsEl) {
    captainsEl.innerHTML = `
      <div class="rps-player-card ${c1Chose ? 'rpc-chosen' : ''} ${c1 === MP.localPeerId ? 'rpc-local' : ''}">
        <div class="rpc-emoji">${c1Chose ? '✅' : '❓'}</div>
        <div class="rpc-name">${escHtml(c1Name)}</div>
        <div class="rpc-label">CAPTAIN 1</div>
      </div>
      <div class="rps-vs-badge">VS</div>
      <div class="rps-player-card ${c2Chose ? 'rpc-chosen' : ''} ${c2 === MP.localPeerId ? 'rpc-local' : ''}">
        <div class="rpc-emoji">${c2Chose ? '✅' : '❓'}</div>
        <div class="rpc-name">${escHtml(c2Name)}</div>
        <div class="rpc-label">CAPTAIN 2</div>
      </div>
    `;
  }

  const subtitle = document.getElementById('rps-subtitle-text');
  const isMyTurn = MP.captainIds.includes(MP.localPeerId) && !MP.rpsChoices[MP.localPeerId];
  if (subtitle) {
    if (isTie) subtitle.textContent = "It's a tie! Choose again:";
    else if (isMyTurn) subtitle.textContent = 'Your turn! Pick your move:';
    else if (MP.captainIds.includes(MP.localPeerId)) subtitle.textContent = 'Waiting for the other captain…';
    else subtitle.textContent = 'Captains are making their choice…';
  }

  const btns = document.getElementById('rps-choice-btns');
  if (btns) btns.style.display = isMyTurn ? 'flex' : 'none';
}

function mpShowRPSResult(data) {
  const emojiOf = { rock: '🪨', paper: '📄', scissors: '✂️' };
  const [c1, c2] = MP.captainIds;
  const winnerName = mpNameOf(data.winner);

  const subtitle = document.getElementById('rps-subtitle-text');
  if (subtitle) subtitle.textContent = '';

  const btns = document.getElementById('rps-choice-btns');
  if (btns) btns.style.display = 'none';

  const captainsEl = document.getElementById('rps-captains');
  if (captainsEl) {
    captainsEl.innerHTML = `
      <div class="rps-player-card rpc-chosen">
        <div class="rpc-emoji">${emojiOf[data.choices[c1]] || '?'}</div>
        <div class="rpc-name">${escHtml(mpNameOf(c1))}</div>
      </div>
      <div class="rps-vs-badge">VS</div>
      <div class="rps-player-card rpc-chosen">
        <div class="rpc-emoji">${emojiOf[data.choices[c2]] || '?'}</div>
        <div class="rpc-name">${escHtml(mpNameOf(c2))}</div>
      </div>
    `;
  }

  const resultEl = document.getElementById('rps-result-banner');
  if (resultEl) {
    resultEl.style.display = '';
    resultEl.innerHTML = `<span class="rps-winner-text">🏆 ${escHtml(winnerName)} wins! They pick first.</span>`;
  }

  setTimeout(() => {
    if (resultEl) resultEl.style.display = 'none';
    mpShowDraftPhase();
  }, 2500);
}

// ── Draft Phase UI ────────────────────────────────────────────

function mpShowDraftPhase() {
  mpShowPhase('lobby-phase-draft');
  mpRenderDraft();
}

function mpRenderDraft() {
  const isMyTurn = MP.currentPicker === MP.localPeerId;
  const pickerEl = document.getElementById('draft-picker-label');
  if (pickerEl) {
    if (!MP.currentPicker) {
      pickerEl.textContent = 'Characters assigned randomly!';
      pickerEl.style.color = 'var(--gold)';
    } else if (isMyTurn) {
      pickerEl.textContent = '⭐ Your turn to pick!';
      pickerEl.style.color = 'var(--gold)';
    } else {
      pickerEl.textContent = 'Waiting for ' + escHtml(mpNameOf(MP.currentPicker)) + ' to pick…';
      pickerEl.style.color = 'var(--text-dim)';
    }
  }

  // Player assignment list
  const assignEl = document.getElementById('draft-assignments');
  if (assignEl) {
    assignEl.innerHTML = MP.players.map(p => {
      const charId = MP.assignments[p.peerId];
      const char = charId ? CHARACTERS.find(c => c.id === charId) : null;
      const roleColor = char ? ROLES[char.role].color : 'var(--text-muted)';
      return `
        <div class="draft-slot-row ${p.peerId === MP.localPeerId ? 'dsr-self' : ''}">
          <span class="dsr-name">${escHtml(p.name)}</span>
          <span class="dsr-char" style="color:${roleColor}">${char ? char.name + ' · ' + char.role : '—'}</span>
        </div>
      `;
    }).join('');
  }

  // Available characters grid
  const gridEl = document.getElementById('draft-char-grid');
  const gridLabel = document.getElementById('draft-chars-label');
  if (gridEl) {
    if (isMyTurn) {
      if (gridLabel) gridLabel.textContent = 'Select a character to assign:';
      const unassignedPlayerCount = MP.players.filter(p => !MP.assignments[p.peerId]).length;
      gridEl.innerHTML = MP.availableChars.map(id => {
        const c = CHARACTERS.find(ch => ch.id === id);
        if (!c || !c.unlocked) return '';
        const roleColor = ROLES[c.role].color;
        return `
          <div class="draft-char-card" data-charid="${id}" tabindex="0">
            <div class="dcc-role-badge" style="background:${roleColor}22;color:${roleColor};border-color:${roleColor}44">${c.role}</div>
            <div class="dcc-name">${escHtml(c.name)}</div>
          </div>
        `;
      }).join('');
      gridEl.querySelectorAll('.draft-char-card').forEach(card => {
        card.addEventListener('click', () => mpOpenPickModal(parseInt(card.dataset.charid)));
      });
    } else {
      if (gridLabel) gridLabel.textContent = '';
      gridEl.innerHTML = '';
    }
  }
}

function mpOpenPickModal(charId) {
  const unassigned = MP.players.filter(p => !MP.assignments[p.peerId]);
  if (!unassigned.length) return;
  const char = CHARACTERS.find(c => c.id === charId);
  if (!char) return;

  const overlay = document.createElement('div');
  overlay.className = 'mp-modal-overlay';
  overlay.innerHTML = `
    <div class="mp-modal">
      <div class="mp-modal-title">Assign <span style="color:${ROLES[char.role].color}">${escHtml(char.name)}</span> (${char.role}) to:</div>
      <div class="mp-modal-players" id="mp-modal-player-list">
        ${unassigned.map(p => `
          <button class="mp-modal-player-btn" data-pid="${p.peerId}">
            ${escHtml(p.name)}${p.peerId === MP.localPeerId ? ' <span class="you-tag">YOU</span>' : ''}
          </button>
        `).join('')}
      </div>
      <button class="mp-modal-cancel btn btn-secondary" style="margin-top:0.75rem;width:100%">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);

  overlay.querySelectorAll('.mp-modal-player-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.pid;
      document.body.removeChild(overlay);
      if (MP.isHost) mpDoCharPick(targetId, charId);
      else mpSendToHost({ type: 'char_pick', targetId, charId });
    });
  });

  overlay.querySelector('.mp-modal-cancel').addEventListener('click', () => {
    document.body.removeChild(overlay);
  });

  overlay.addEventListener('click', e => {
    if (e.target === overlay) document.body.removeChild(overlay);
  });
}

// ── Escape helper ─────────────────────────────────────────────

function escHtml(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
