// League Client (LCU) bridge: discovery, requests, polling, state model.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });

let creds = null; // { port, password }
let lastDiscovery = 0;

function readLockfile(dir) {
  try {
    const txt = fs.readFileSync(path.join(dir, 'lockfile'), 'utf8');
    const [, , port, password] = txt.split(':');
    if (port && password) return { port: +port, password };
  } catch {}
  return null;
}

function fromProcess() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command',
      "(Get-CimInstance Win32_Process -Filter \"name='LeagueClientUx.exe'\").CommandLine"],
    { windowsHide: true, timeout: 8000 }, (err, out) => {
      if (err || !out) return resolve(null);
      const port = /--app-port=(\d+)/.exec(out);
      const pw = /--remoting-auth-token=([\w-]+)/.exec(out);
      const dir = /--install-directory=([^"]+?)"?\s--/.exec(out);
      if (port && pw) return resolve({ port: +port[1], password: pw[1], dir: dir && dir[1] });
      resolve(null);
    });
  });
}

const COMMON_DIRS = [
  'C:\\Riot Games\\League of Legends',
  'D:\\Riot Games\\League of Legends',
  'C:\\Program Files\\Riot Games\\League of Legends',
];
let knownDir = null; // learned from the running process

async function discover(installDir) {
  for (const dir of [installDir, knownDir, ...COMMON_DIRS]) {
    if (!dir) continue;
    const lf = readLockfile(dir);
    if (lf) return lf;
  }
  // Process lookup is slow-ish; don't hammer it.
  if (Date.now() - lastDiscovery < 5000) return null;
  lastDiscovery = Date.now();
  const p = await fromProcess();
  if (p && p.dir) knownDir = p.dir;
  return p;
}

function request(method, url, body, raw = false) {
  return new Promise((resolve, reject) => {
    if (!creds) return reject(new Error('not connected'));
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = https.request({
      host: '127.0.0.1', port: creds.port, path: url, method, agent,
      headers: {
        Authorization: 'Basic ' + Buffer.from('riot:' + creds.password).toString('base64'),
        Accept: raw ? '*/*' : 'application/json',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
      },
      timeout: 4000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (raw) return resolve({ status: res.statusCode, headers: res.headers, body: buf });
        let json = null;
        try { json = buf.length ? JSON.parse(buf.toString('utf8')) : null; } catch {}
        if (res.statusCode >= 400) {
          const e = new Error(`${method} ${url} -> ${res.statusCode} ${(json && json.message) || ''}`);
          e.status = res.statusCode;
          return reject(e);
        }
        resolve(json);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const get = (u) => request('GET', u);
const tryGet = (u) => request('GET', u).catch(() => null);

// Champion id lists from the client, normalized to positive numbers whatever shape they come in.
const ids = (x) => (Array.isArray(x) ? x.flat() : [])
  .map((v) => +(v && typeof v === 'object' ? v.id ?? v.championId : v)).filter((n) => n > 0);

const ROLE = { top: 'top', jungle: 'jungle', middle: 'mid', bottom: 'bot', utility: 'support' };

// Turn the raw champ-select session into something compact for the phone + auto logic.
function parseSession(s, pickable, bannable) {
  const me = s.localPlayerCellId;
  const actions = (s.actions || []).flat();
  const mine = actions.filter((a) => a.actorCellId === me);
  const planning = (s.timer && s.timer.phase) === 'PLANNING';
  // In PLANNING the ban actions are already flagged in progress, but it's really the pick-intent phase.
  const current = planning ? null : mine.find((a) => a.isInProgress && !a.completed) || null;
  const nextPick = mine.find((a) => a.type === 'pick' && !a.completed) || null;

  const banned = new Set();
  const picked = new Set();
  for (const a of actions) {
    if (!a.completed || !a.championId) continue;
    (a.type === 'ban' ? banned : picked).add(a.championId);
  }
  for (const id of [...(s.bans?.myTeamBans || []), ...(s.bans?.theirTeamBans || [])]) if (id) banned.add(id);
  const intents = new Set();
  const mapPlayer = (p) => {
    if (p.championId) picked.add(p.championId);
    if (p.cellId !== me && p.championPickIntent) intents.add(p.championPickIntent);
    return {
      cellId: p.cellId,
      me: p.cellId === me,
      name: p.gameName || '',
      role: ROLE[p.assignedPosition] || '',
      championId: p.championId || 0,
      intent: p.championPickIntent || 0,
    };
  };
  const myTeam = (s.myTeam || []).map(mapPlayer);
  const theirTeam = (s.theirTeam || []).map(mapPlayer);
  const meP = myTeam.find((p) => p.me);
  const t = s.timer || {};

  return {
    gameId: s.gameId,
    myCell: me,
    role: meP ? meP.role : '',
    timerPhase: t.phase || '',
    deadline: Date.now() + (t.adjustedTimeLeftInPhase || 0),
    current: current && { id: current.id, type: current.type, championId: current.championId || 0 },
    nextPick: nextPick && { id: nextPick.id, championId: nextPick.championId || 0, inProgress: !!nextPick.isInProgress },
    myTeam, theirTeam,
    banned: [...banned],
    picked: [...picked],
    intents: [...intents],
    pickable: ids(pickable),
    bannable: ids(bannable),
    myChampion: meP ? meP.championId : 0,
  };
}

class Lcu {
  constructor(installDir, onUpdate) {
    this.installDir = installDir;
    this.onUpdate = onUpdate;
    this.state = { connected: false, phase: 'None' };
    this.champions = null; // [{id,name,alias}]
    this.owned = [];
    this.iconCache = new Map();
  }

  async poll() {
    if (!creds) {
      creds = await discover(this.installDir);
      if (!creds) return this.set({ connected: false, phase: 'None' });
    }
    let phase;
    try {
      phase = await get('/lol-gameflow/v1/gameflow-phase');
    } catch (e) {
      creds = null; // client closed or restarted
      this.champions = null;
      return this.set({ connected: false, phase: 'None' });
    }
    const st = { connected: true, phase };
    if (!this.summoner) this.summoner = await tryGet('/lol-summoner/v1/current-summoner');
    st.summoner = this.summoner ? `${this.summoner.gameName || this.summoner.displayName}#${this.summoner.tagLine || ''}` : '';
    if (!this.champions) await this.loadChampions();

    if (phase === 'Lobby' || phase === 'Matchmaking') {
      const search = await tryGet('/lol-lobby/v2/lobby/matchmaking/search-state');
      st.searching = !!(search && search.searchState === 'Searching');
      if (phase === 'Matchmaking') {
        const mm = await tryGet('/lol-matchmaking/v1/search');
        st.queue = mm && { timeInQueue: mm.timeInQueue, estimated: mm.estimatedQueueTime };
      }
    }
    if (phase === 'ReadyCheck') {
      const rc = await tryGet('/lol-matchmaking/v1/ready-check');
      st.readyCheck = rc && { state: rc.state, response: rc.playerResponse, timer: rc.timer };
    }
    if (phase === 'ChampSelect') {
      const s = await tryGet('/lol-champ-select/v1/session');
      if (s) {
        const [pk, bn] = await Promise.all([
          tryGet('/lol-champ-select/v1/pickable-champion-ids'),
          tryGet('/lol-champ-select/v1/bannable-champion-ids'),
        ]);
        st.champSelect = parseSession(s, pk, bn);
        // Keep one raw snapshot per timer phase in debug/ to help with bug reports.
        const key = `${s.gameId}-${s.timer && s.timer.phase}`;
        if (key !== this.lastDump) {
          this.lastDump = key;
          try {
            const dir = path.join(__dirname, 'debug');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, `champselect-${(s.timer && s.timer.phase) || 'unknown'}.json`),
              JSON.stringify({ session: s, pickable: pk, bannable: bn }, null, 1));
          } catch {}
        }
      }
    }
    this.set(st);
  }

  set(st) {
    this.state = st;
    this.onUpdate(st);
  }

  async loadChampions() {
    const list = await tryGet('/lol-game-data/assets/v1/champion-summary.json');
    if (!list) return;
    this.champions = list.filter((c) => c.id > 0)
      .map((c) => ({ id: c.id, name: c.name, alias: c.alias }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const owned = await tryGet('/lol-champions/v1/owned-champions-minimal');
    this.owned = owned ? owned.filter((c) => c.ownership && c.ownership.owned !== false).map((c) => c.id) : [];
  }

  async icon(id) {
    if (this.iconCache.has(id)) return this.iconCache.get(id);
    const r = await request('GET', `/lol-game-data/assets/v1/champion-icons/${id}.png`, undefined, true);
    if (r.status !== 200) throw new Error('icon ' + r.status);
    this.iconCache.set(id, r.body);
    return r.body;
  }

  // ---- actions ----
  accept() { return request('POST', '/lol-matchmaking/v1/ready-check/accept'); }
  decline() { return request('POST', '/lol-matchmaking/v1/ready-check/decline'); }
  startQueue() { return request('POST', '/lol-lobby/v2/lobby/matchmaking/search'); }
  stopQueue() { return request('DELETE', '/lol-lobby/v2/lobby/matchmaking/search'); }

  hover(actionId, championId) {
    return request('PATCH', `/lol-champ-select/v1/session/actions/${actionId}`, { championId });
  }

  // Same request the client's own Lock In button sends. (POST .../complete answers 204 but does nothing.)
  lock(actionId, championId) {
    return request('PATCH', `/lol-champ-select/v1/session/actions/${actionId}`, { championId, completed: true });
  }
}

module.exports = { Lcu };
