// ============================================================
// CAMELIAS FC — Online menus (connect screen + room lobby)
// ------------------------------------------------------------
// Flow:  Play online → type a name → Create room (you get a code)
//        or Join with a friend's code → lobby: pick a player,
//        choose a team, press Ready → the host starts the match.
// Everything typed by players is shown with textContent (never
// innerHTML) so a name can't inject HTML into other screens.
// ============================================================
const Online = (function () {
  'use strict';
  const { CHARACTERS, ROLES, Maps } = Shared;
  const $ = id => document.getElementById(id);

  let lobby = null;      // last lobby state from the server
  let inRoom = false;
  let picking = false;   // the character screen is open for the lobby
  let busy = false;

  // ── Screens ──────────────────────────────────────────────
  function open() {
    $('on-name').value = Net.prefs.name || '';
    $('on-server').value = Net.prefs.server || Net.defaultServer();
    const seat = Net.prefs.seat;
    if (seat && !$('on-code').value) $('on-code').value = seat.code;
    UI.showScreen('online');
    showView(inRoom && lobby ? 'lobby' : 'connect');
    if (!inRoom) message('');
  }
  function showView(v) {
    $('online-connect').hidden = v !== 'connect';
    $('online-lobby').hidden = v !== 'lobby';
    $('online-title').textContent = v === 'lobby' ? 'Room lobby' : 'Play online';
    $('btn-online-back').textContent = v === 'lobby' ? '← Leave room' : '← Back';
  }
  function message(text, kind) {
    const el = $(inRoom ? 'lobby-msg' : 'online-msg');
    el.textContent = text || '';
    el.className = 'online-msg' + (kind ? ' ' + kind : '');
  }
  function setBusy(on) {
    busy = on;
    ['btn-create', 'btn-join'].forEach(id => { $(id).disabled = on; });
  }

  // ── Connect, create, join ────────────────────────────────
  function playerName() {
    const n = $('on-name').value.replace(/\s+/g, ' ').trim().slice(0, 16);
    Net.prefs.name = n;
    Net.savePrefs();
    return n || 'Player';
  }

  async function ensureConnected() {
    const typed = $('on-server').value.trim();
    Net.prefs.server = typed && typed !== Net.defaultServer() ? typed : '';
    Net.savePrefs();
    const url = Net.normalizeUrl(typed);
    if (location.protocol === 'https:' && url.startsWith('ws://')) {
      throw new Error('This page is on https, so the server address must start with wss://');
    }
    await Net.connect(url);
  }

  function explain(err) {
    return `${err.message}. Online play needs the game server: run "npm start" on a computer ` +
      'and put its address under Server (see README).';
  }

  async function create() {
    if (busy) return;
    const name = playerName();
    setBusy(true);
    message('Connecting…');
    try {
      await ensureConnected();
      Net.send({ t: 'create', name });
    } catch (e) { message(explain(e), 'error'); }
    setBusy(false);
  }

  async function join() {
    if (busy) return;
    const code = $('on-code').value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    $('on-code').value = code;
    if (code.length !== 4) { message('A room code has 4 letters', 'error'); $('on-code').focus(); return; }
    const name = playerName();
    setBusy(true);
    message('Connecting…');
    try {
      await ensureConnected();
      // Same room as last time? Send our seat so we get our player back.
      const seat = Net.prefs.seat;
      const again = seat && seat.code === code ? { pid: seat.pid, secret: seat.secret } : {};
      Net.send({ t: 'join', code, name, ...again });
    } catch (e) { message(explain(e), 'error'); }
    setBusy(false);
  }

  function leave() {
    Net.send({ t: 'leave' });
    inRoom = false;
    lobby = null;
    if (picking) endPick();
    Net.prefs.seat = null;
    Net.savePrefs();
  }

  // ── Lobby ────────────────────────────────────────────────
  function render() {
    const L = lobby;
    if (!L) return;
    const me = L.players.find(p => p.pid === L.you);
    if (!me) return;
    const isHost = L.host === L.you;
    $('room-code').textContent = L.code;

    const gm = Maps.MODES[L.opts.mode] || Maps.MODES['5v5'];
    let over = 0;
    for (const team of [0, 1]) {
      const ul = $('team-' + team);
      ul.textContent = '';
      const list = L.players.filter(p => p.team === team);
      list.forEach(p => ul.appendChild(playerRow(p, L)));
      over = Math.max(over, list.length - gm.size);
      for (let i = list.length; i < gm.size; i++) {
        const li = document.createElement('li');
        li.className = 'lobby-row bot';
        // On a full pitch the goal is always kept: a bot goes there if nobody does
        const keeperBot = !gm.oneNet && i === list.length;
        li.textContent = L.opts.fillBots ? 'Bot' : keeperBot ? 'Bot keeper' : 'Empty place';
        ul.appendChild(li);
      }
    }

    const ch = me.charId ? CHARACTERS.find(c => c.id === me.charId) : null;
    $('btn-pick').textContent = ch ? `Player: ${ch.name}` : 'Choose player';
    $('btn-ready').hidden = isHost;
    $('btn-ready').textContent = me.ready ? 'Ready ✓' : 'Ready';
    $('btn-ready').classList.toggle('on', me.ready);
    const inLobby = L.state === 'lobby';
    ['btn-pick', 'btn-switch', 'btn-ready'].forEach(id => { $(id).disabled = !inLobby; });

    $('lobby-host').hidden = !isHost;
    $('on-half').value = String(L.opts.halfDuration);
    $('on-diff').value = String(L.opts.botSkill);
    $('on-mode').value = L.opts.mode;
    $('on-bots').checked = !!L.opts.fillBots;
    const waiting = L.players.filter(p => p.pid !== L.host && p.online && !p.ready);
    $('btn-online-start').disabled = !inLobby || waiting.length > 0;

    let status;
    if (L.state === 'locker') status = me.playing ? 'Your team is in the locker room…' : 'The teams are in the locker room — you will join the next match.';
    else if (!inLobby) status = me.playing ? 'The match is finishing…' : 'A match is being played — you will join the next one.';
    else if (isHost) status = waiting.length ? `Waiting for ${waiting.map(p => p.name).join(', ')} to press Ready` : 'Everyone is ready — start when you like! Empty places are filled with bots.';
    else status = me.ready ? 'Waiting for the host to start…' : 'Choose your player, then press Ready.';
    if (inLobby) {
      status = `${gm.name} · ${gm.desc}. ` + status;
      if (over > 0) status += ` (Too many players for ${gm.name}: the locker room vote will offer bigger games.)`;
    }
    $('lobby-status').textContent = status;

    if (picking) markTaken();
  }

  function playerRow(p, L) {
    const li = document.createElement('li');
    li.className = 'lobby-row' + (p.pid === L.you ? ' me' : '') + (p.online ? '' : ' offline');
    const name = document.createElement('span');
    name.className = 'lr-name';
    name.textContent = (p.pid === L.host ? '★ ' : '') + p.name + (p.pid === L.you ? ' (you)' : '');
    const ch = p.charId ? CHARACTERS.find(c => c.id === p.charId) : null;
    const who = document.createElement('span');
    who.className = 'lr-char' + (ch ? ' role-' + ch.role : '');
    who.textContent = ch ? `${ch.name} · ${ROLES[ch.role].abbr}` : 'choosing…';
    const st = document.createElement('span');
    st.className = 'lr-state';
    st.textContent = !p.online ? 'reconnecting' : p.pid === L.host ? 'host' : p.ready ? 'ready ✓' : '';
    if (p.ready && p.online) st.classList.add('ok');
    li.append(name, who, st);
    return li;
  }

  // Character select screen, reused for the lobby
  function startPick() {
    if (!lobby || lobby.state !== 'lobby') return;
    picking = true;
    document.body.classList.add('online-pick');
    $('btn-start').textContent = 'Confirm →';
    UI.clearSelection();
    const me = lobby.players.find(p => p.pid === lobby.you);
    if (me && me.charId) UI.selectChar(me.charId);
    $('btn-start').disabled = !UI.selectedCharId;
    markTaken();
    UI.showScreen('select');
  }
  function markTaken() {
    const me = lobby && lobby.players.find(p => p.pid === lobby.you);
    const taken = me ? lobby.players.filter(p => p.pid !== me.pid && p.team === me.team && p.charId).map(p => p.charId) : [];
    UI.setTaken(taken);
  }
  // charId = confirmed choice, or undefined when cancelled
  function endPick(charId) {
    picking = false;
    document.body.classList.remove('online-pick');
    $('btn-start').textContent = 'Start match →';
    UI.setTaken([]);
    if (charId) Net.send({ t: 'pick', charId });
    if (inRoom) { UI.showScreen('online'); showView('lobby'); }
  }

  // ── Server messages ──────────────────────────────────────
  Net.on('joined', m => {
    inRoom = true;
    showView('lobby');
    message(m.rejoined ? 'Welcome back!' : '');
  });
  Net.on('lobby', m => {
    lobby = m;
    if (!inRoom) return;
    render();
  });
  Net.on('error', m => {
    if (picking) UI.showBanner(m.msg, 1800);
    message(m.msg, 'error');
  });
  // The locker room before the match (captain vote and game mode)
  Net.on('locker', m => {
    if (picking) endPick();
    if (m.you === null || m.you === undefined) { message('The teams are in the locker room — you can play the next match.'); return; }
    message('');
    Game.startLocker(m);
  });
  Net.on('lk', m => Locker.state(m));
  Net.on('lkend', m => Locker.reveal(m));
  Net.on('start', m => {
    if (picking) endPick();
    if (m.you === null || m.you === undefined) { message('The teams are full — you can play the next match.'); return; }
    message('');
    Game.startOnline(m);
  });
  Net.on('left', m => {
    inRoom = false;
    lobby = null;
    if (Game.isOnline) Game.stop();
    if (picking) endPick();
    open();
    message(m.reason || '');
  });
  Net.on('close', () => {
    const wasIn = inRoom;
    inRoom = false;
    lobby = null;
    if (picking) endPick();
    if (Game.isOnline) Game.stop();
    if (!wasIn) return;
    open();
    const seat = Net.prefs.seat;
    message('Lost the connection to the server.' + (seat ? ` Press Join to get back into room ${seat.code}.` : ''), 'error');
  });

  // ── Buttons ──────────────────────────────────────────────
  function bind() {
    const on = (id, fn) => $(id).addEventListener('click', fn);
    on('btn-create', create);
    on('btn-join', join);
    $('on-code').addEventListener('keydown', e => { if (e.key === 'Enter') join(); });
    $('on-code').addEventListener('input', e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); });
    on('btn-online-back', () => {
      if (inRoom) { leave(); showView('connect'); message(''); return; }
      Net.close();
      UI.showScreen('menu');
    });
    on('btn-copy-code', () => {
      if (!lobby) return;
      const done = () => UI.showBanner('CODE COPIED', 900);
      if (navigator.clipboard) navigator.clipboard.writeText(lobby.code).then(done, () => {});
    });
    on('btn-pick', startPick);
    on('btn-switch', () => {
      const me = lobby && lobby.players.find(p => p.pid === lobby.you);
      if (me) Net.send({ t: 'team', team: me.team === 0 ? 1 : 0 });
    });
    on('btn-ready', () => {
      const me = lobby && lobby.players.find(p => p.pid === lobby.you);
      if (!me) return;
      if (!me.charId && !me.ready) { message('Choose your player first', 'error'); return; }
      Net.send({ t: 'ready', on: !me.ready });
    });
    const sendOpts = () => Net.send({
      t: 'opts', halfDuration: +$('on-half').value, botSkill: +$('on-diff').value,
      mode: $('on-mode').value, fillBots: $('on-bots').checked
    });
    ['on-half', 'on-diff', 'on-mode', 'on-bots'].forEach(id => $(id).addEventListener('change', sendOpts));
    on('btn-online-start', () => Net.send({ t: 'start' }));
  }

  // After the final whistle
  function backToLobby() {
    if (inRoom && lobby) { UI.showScreen('online'); showView('lobby'); render(); }
    else open();
  }

  return {
    bind, open, leave, endPick, backToLobby,
    get picking() { return picking; },
    get inRoom() { return inRoom; },
    get code() { return lobby ? lobby.code : ''; }
  };
})();
