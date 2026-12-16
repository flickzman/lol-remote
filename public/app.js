const $ = (s) => document.querySelector(s);
const PHASES = {
  None: 'Idle', Lobby: 'Lobby', Matchmaking: 'In queue', ReadyCheck: 'Match found!', ChampSelect: 'Champ select',
  GameStart: 'Game starting', InProgress: 'In game', WaitingForStats: 'Waiting for stats', PreEndOfGame: 'End of game',
  EndOfGame: 'End of game', Reconnect: 'Reconnect needed', CheckedIntoTournament: 'Clash',
};
const ROLES = ['default', 'top', 'jungle', 'mid', 'bot', 'support'];

let st = null, clockSkew = 0, champs = [], byId = new Map(), owned = new Set();
let cfg = null, listKind = 'bans', listRole = 'default';
let gridKey = '', prevPhase = null, prevTurn = null;

// ---------- helpers ----------
async function api(path, data) {
  const r = await fetch(path, data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  if (r.status === 401 && path !== '/api/login') { showLogin(); throw new Error('login'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 2500);
}
const act = (path, data = {}) => api(path, data).catch((e) => e.message !== 'login' && toast(e.message));
const icon = (id) => `/icon/${id}`;
const name = (id) => (byId.get(id) || {}).name || '';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const left = (deadline) => Math.max(0, Math.ceil((deadline - (Date.now() + clockSkew)) / 1000));
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

let audio;
function alertUser(strong) {
  try { navigator.vibrate && navigator.vibrate(strong ? [300, 120, 300, 120, 300] : [150]); } catch {}
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = strong ? 880 : 660; o.connect(g); g.connect(audio.destination);
    g.gain.setValueAtTime(0.25, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.6);
    o.start(); o.stop(audio.currentTime + 0.6);
  } catch {}
}

// ---------- login ----------
function showLogin() { $('#login').classList.remove('hidden'); setTimeout(() => $('#pin').focus(), 50); }
$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('/api/login', { pin: $('#pin').value.trim() });
    $('#login').classList.add('hidden'); $('#loginErr').textContent = '';
    if (audio === undefined) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }
    start();
  } catch (err) { $('#loginErr').textContent = err.message; }
};

// ---------- tabs ----------
document.querySelectorAll('.tab').forEach((b) => b.onclick = () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
  for (const t of ['live', 'settings', 'phone']) $('#' + t).classList.toggle('hidden', b.dataset.tab !== t);
  if (b.dataset.tab === 'settings') loadSettings();
});

// ---------- live ----------
let es;
function start() {
  loadChamps();
  if (es) es.close();
  es = new EventSource('/api/events');
  es.onmessage = (e) => { st = JSON.parse(e.data); clockSkew = st.now - Date.now(); render(); };
  es.onerror = () => {
    $('#status').textContent = 'PC offline'; $('#status').className = 'pill off';
    fetch('/api/config').then((r) => r.status === 401 && (es.close(), showLogin())).catch(() => {});
  };
}

async function loadChamps() {
  try {
    const j = await api('/api/champions');
    if (!j.champions.length) return setTimeout(loadChamps, 3000);
    champs = j.champions; byId = new Map(champs.map((c) => [c.id, c])); owned = new Set(j.owned);
    gridKey = '';
    if (st) render();
  } catch { setTimeout(loadChamps, 3000); }
}

function render() {
  const s = $('#status');
  s.textContent = st.connected ? (PHASES[st.phase] || st.phase) : 'Client closed';
  s.className = 'pill ' + (st.connected ? 'on' : 'off');
  $('#who').textContent = st.summoner || '';
  if (st.connected && !champs.length) loadChamps();

  if (st.phase === 'ReadyCheck' && prevPhase !== 'ReadyCheck') alertUser(true);
  prevPhase = st.phase;

  const inCs = st.phase === 'ChampSelect' && st.champSelect;
  $('#cs').classList.toggle('hidden', !inCs);
  $('#stage').classList.toggle('hidden', !!inCs);
  if (inCs) renderCs(st.champSelect); else { renderStage(); $('#actionBar').innerHTML = ''; }
  $('#log').textContent = (st.log || []).join('\n');
}

function renderStage() {
  let h = '';
  if (!st.connected) {
    h = `<div class="big">Waiting for League</div><p class="muted">Open the League client on the PC.</p>`;
  } else if (st.phase === 'ReadyCheck') {
    const rc = st.readyCheck || {};
    const done = rc.response && rc.response !== 'None';
    h = `<div class="big">Match found</div>`;
    if (done) h += `<p class="muted">You ${rc.response === 'Accepted' ? 'accepted ✔' : 'declined'}. Waiting for others…</p>`;
    else {
      h += `<div class="timer">${Math.max(0, 10 - Math.floor(rc.timer || 0))}</div>
        <button class="btn accept" onclick="act('/api/accept')">ACCEPT</button>
        <button class="btn decline" onclick="act('/api/decline')">Decline</button>`;
      if (st.auto.acceptAt) h += `<div class="notice"><span>Auto-accepting in <b data-cd="${st.auto.acceptAt}">${left(st.auto.acceptAt)}</b>s</span>
        <button onclick="act('/api/cancel-auto-accept')">Cancel</button></div>`;
    }
  } else if (st.phase === 'Matchmaking') {
    const q = st.queue || {};
    h = `<div class="big">In queue</div><div class="timer">${mmss(q.timeInQueue || 0)}</div>
      <p class="muted">Estimated ${mmss(q.estimated || 0)}</p>
      <button class="btn decline" onclick="act('/api/queue/stop')">Leave queue</button>`;
  } else if (st.phase === 'Lobby') {
    h = `<div class="big">In lobby</div><button class="btn primary" onclick="act('/api/queue/start')">Find match</button>`;
  } else {
    h = `<div class="big">${esc(PHASES[st.phase] || st.phase)}</div>`;
    if (st.phase === 'None') h += `<p class="muted">Create a lobby on the PC to queue up.</p>`;
  }
  $('#stage').className = 'stage';
  $('#stage').innerHTML = h;
}

function playerHtml(p) {
  const id = p.championId || p.intent;
  const img = id ? `<img src="${icon(id)}" class="${p.championId ? '' : 'intent'}" alt="">` : `<div class="ph"></div>`;
  return `<div class="pl ${p.me ? 'me' : ''}">${img}<span>${esc(p.me ? 'You' : p.name || '')}${p.role ? ' · ' + p.role : ''}${id ? '<br>' + esc(name(id)) : ''}</span></div>`;
}

function renderCs(cs) {
  const a = cs.current;
  const planning = !a && cs.timerPhase === 'PLANNING' && cs.nextPick;
  const type = a ? a.type : (planning ? 'pick' : null);
  const turnKey = a ? a.id : null;
  if (turnKey && turnKey !== prevTurn) alertUser(false);
  prevTurn = turnKey;

  const label = a ? (a.type === 'ban' ? 'Your turn: BAN' : 'Your turn: PICK')
    : planning ? 'Declare your pick' : cs.timerPhase === 'FINALIZATION' ? 'Finalizing' : 'Waiting…';
  $('#csTop').innerHTML = `<div><div class="turn ${type || ''}">${label}</div>
    <div class="muted small">${cs.role ? 'Role: ' + cs.role : ''}${cs.myChampion ? ' · ' + esc(name(cs.myChampion)) : ''}</div></div>
    <div class="t" data-cd="${cs.deadline}">${left(cs.deadline)}</div>`;

  const bans = cs.banned.map((id) => `<img src="${icon(id)}" alt="">`).join('');
  $('#teams').innerHTML = `<div class="team">${cs.myTeam.map(playerHtml).join('')}</div>
    <div class="team theirs">${cs.theirTeam.map(playerHtml).join('')}</div>${bans ? `<div class="bans">${bans}</div>` : ''}`;

  // Grid: which champions are selectable right now
  const q = $('#search').value.trim().toLowerCase();
  const others = new Set([...cs.banned, ...cs.picked.filter((id) => id !== cs.myChampion)]);
  // Use the client's bannable/pickable list when it has known champions, else fall back.
  const known = (l) => l.filter((id) => byId.has(id));
  let pool = known(type === 'ban' ? cs.bannable : cs.pickable);
  if (!pool.length) pool = type === 'ban' ? champs.map((c) => c.id) : known([...owned]);
  if (!pool.length) pool = champs.map((c) => c.id);
  const favs = new Set(cfg ? [...(cfg[type === 'ban' ? 'bans' : 'picks'][cs.role] || []), ...(cfg[type === 'ban' ? 'bans' : 'picks'].default || [])] : []);
  const ids = pool.filter((id) => byId.has(id) && !others.has(id) && (!q || name(id).toLowerCase().includes(q)))
    .sort((x, y) => (favs.has(y) - favs.has(x)) || name(x).localeCompare(name(y)));
  const actId = a ? a.id : planning ? cs.nextPick.id : null;
  // A fresh tap wins over the server state until the client catches up.
  const fresh = tapped && tapped.action === actId && Date.now() - tapped.at < 3000;
  const sel = fresh ? tapped.id : a ? a.championId : planning ? cs.nextPick.championId : 0;
  const key = type + '|' + ids.join(',') + '|' + sel;
  if (key !== gridKey) {
    gridKey = key;
    $('#grid').innerHTML = ids.map((id) => `<button class="ch ${id === sel ? 'sel' : ''} ${favs.has(id) ? 'fav' : ''}" data-id="${id}">
      <img loading="lazy" src="${icon(id)}" alt=""><span>${esc(name(id))}</span></button>`).join('');
  }

  // Action bar
  const html = !a ? '' : a.type === 'ban'
    ? `<button class="btn ban" ${sel ? '' : 'disabled'} onclick="lockIn(${sel})">${sel ? 'BAN ' + esc(name(sel)) : 'Tap a champion to ban'}</button>`
    : `<button class="btn lock" ${sel ? '' : 'disabled'} onclick="lockIn(${sel})">${sel ? 'LOCK IN ' + esc(name(sel)) : 'Tap a champion'}</button>`;
  if ($('#actionBar').innerHTML !== html) $('#actionBar').innerHTML = html;
}

let tapped = null;
function lockIn(id) { act('/api/lock', { championId: id }); }

$('#grid').onclick = (e) => {
  const b = e.target.closest('.ch');
  if (!b) return;
  const cs = st.champSelect;
  if (!cs || !(cs.current || (cs.timerPhase === 'PLANNING' && cs.nextPick))) return toast("It's not your turn yet");
  const actId = cs.current ? cs.current.id : cs.nextPick.id;
  tapped = { action: actId, id: +b.dataset.id, at: Date.now() };
  act('/api/hover', { championId: tapped.id });
  renderCs(cs);
};
$('#search').oninput = () => { gridKey = ''; st && st.champSelect && renderCs(st.champSelect); };

// countdowns between server updates
setInterval(() => document.querySelectorAll('[data-cd]').forEach((el) => { el.textContent = left(+el.dataset.cd); }), 250);

// ---------- settings ----------
async function loadSettings() {
  try { cfg = await api('/api/config'); } catch { return; }
  if (!champs.length) await loadChamps();
  document.querySelectorAll('[data-cfg]').forEach((el) => {
    const [a, b] = el.dataset.cfg.split('.');
    const v = cfg[a][b];
    if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
  });
  renderRoles(); renderPrio();
}
const saveCfg = (part) => api('/api/config', part).catch((e) => toast(e.message));

document.querySelectorAll('[data-cfg]').forEach((el) => el.onchange = () => {
  const [a, b] = el.dataset.cfg.split('.');
  cfg[a][b] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? +el.value : el.value;
  saveCfg({ [a]: cfg[a] });
});

$('#listKind').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  listKind = b.dataset.kind;
  $('#listKind').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
  renderPrio();
};
function renderRoles() {
  $('#roles').innerHTML = ROLES.map((r) => `<button data-role="${r}" class="${r === listRole ? 'active' : ''}">${r}</button>`).join('');
}
$('#roles').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  listRole = b.dataset.role; renderRoles(); renderPrio();
};
function curList() { return cfg[listKind][listRole] || (cfg[listKind][listRole] = []); }
function renderPrio() {
  const l = curList();
  $('#prio').innerHTML = l.length ? l.map((id, i) => `<li><img src="${icon(id)}" alt=""><span class="n">${i + 1}. ${esc(name(id) || '#' + id)}</span>
    <button data-op="up" data-i="${i}">↑</button><button data-op="down" data-i="${i}">↓</button><button data-op="del" data-i="${i}">✕</button></li>`).join('')
    : `<li class="muted small">Empty, add champions below.</li>`;
}
$('#prio').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const l = curList(), i = +b.dataset.i;
  if (b.dataset.op === 'del') l.splice(i, 1);
  if (b.dataset.op === 'up' && i > 0) [l[i - 1], l[i]] = [l[i], l[i - 1]];
  if (b.dataset.op === 'down' && i < l.length - 1) [l[i + 1], l[i]] = [l[i], l[i + 1]];
  renderPrio(); saveCfg({ [listKind]: cfg[listKind] });
};
$('#addSearch').oninput = () => {
  const q = $('#addSearch').value.trim().toLowerCase();
  if (!q) return ($('#addResults').innerHTML = '');
  const l = curList();
  $('#addResults').innerHTML = champs.filter((c) => c.name.toLowerCase().includes(q) && !l.includes(c.id)).slice(0, 12)
    .map((c) => `<button data-id="${c.id}"><img src="${icon(c.id)}" alt="">${esc(c.name)}</button>`).join('');
};
$('#addResults').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  curList().push(+b.dataset.id);
  $('#addSearch').value = ''; $('#addResults').innerHTML = '';
  renderPrio(); saveCfg({ [listKind]: cfg[listKind] });
};

// ---------- PC window: phone pairing info ----------
fetch('/api/info').then((r) => r.ok && r.json()).then((j) => {
  if (!j || !j.local) return;
  $('#phoneTab').classList.remove('hidden');
  $('#phoneUrls').innerHTML = j.urls.length ? j.urls.map((u) => `<div>${esc(u)}</div>`).join('')
    : '<div class="muted">No network found. Is the PC on Wi-Fi/Ethernet?</div>';
  $('#phonePin').textContent = j.pin;
}).catch(() => {});

// ---------- boot ----------
fetch('/api/config').then((r) => {
  if (r.status === 401) showLogin();
  else { r.json().then((j) => { cfg = j; }); start(); }
}).catch(() => showLogin());
