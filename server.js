// LoL Remote: phone control for ready check, bans and picks over the local network.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Lcu } = require('./lcu');
const { Auto } = require('./auto');

const ROOT = __dirname;
const CONFIG_FILE = path.join(ROOT, 'config.json');
const ROLES = ['default', 'top', 'jungle', 'mid', 'bot', 'support'];

// ---------- config ----------
function defaults() {
  const lists = () => Object.fromEntries(ROLES.map((r) => [r, []]));
  return {
    port: 8742,
    installDir: '', // optional: auto-detected from the running client

    pin: String(crypto.randomInt(0, 1e6)).padStart(6, '0'),
    autoAccept: { enabled: false, delay: 3 },
    autoBan: { enabled: false, mode: 'hover', lockAt: 5 },
    autoPick: { enabled: false, mode: 'hover', lockAt: 5 },
    bans: lists(),
    picks: lists(),
  };
}
let config = defaults();
try {
  const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  config = { ...config, ...saved };
  for (const k of ['autoAccept', 'autoBan', 'autoPick', 'bans', 'picks']) config[k] = { ...defaults()[k], ...saved[k] };
} catch {}
const savedPort = config.port;
const saveConfig = () => fs.writeFileSync(CONFIG_FILE, JSON.stringify({ ...config, port: savedPort }, null, 2));
saveConfig();
if (+process.env.PORT) config.port = +process.env.PORT; // temporary override, not saved
const token = crypto.createHash('sha256').update('lol-remote:' + config.pin).digest('hex').slice(0, 32);

// ---------- event log ----------
const logLines = [];
function log(msg) {
  const line = `${new Date().toLocaleTimeString()} ${msg}`;
  console.log(line);
  logLines.push(line);
  if (logLines.length > 30) logLines.shift();
}

// ---------- LCU + auto ----------
const clients = new Set();
let lastPhase = null;
let lastConnected = null;
const lcu = new Lcu(process.env.LOL_DIR || config.installDir, (st) => {
  if (st.connected !== lastConnected) { log(st.connected ? 'Connected to League client' : 'Waiting for League client...'); lastConnected = st.connected; }
  if (st.phase !== lastPhase) { if (st.connected) log('Phase: ' + st.phase); lastPhase = st.phase; }
});
const auto = new Auto(lcu, () => config, log);

function snapshot() {
  return { ...lcu.state, auto: auto.status(), log: logLines.slice(-8), now: Date.now() };
}
function broadcast() {
  const data = `data: ${JSON.stringify(snapshot())}\n\n`;
  for (const res of clients) res.write(data);
}

let busy = false;
async function loop() {
  if (!busy) {
    busy = true;
    try {
      await lcu.poll();
      await auto.tick(lcu.state);
    } catch (e) { log('Poll error: ' + e.message); }
    busy = false;
    broadcast();
  }
  setTimeout(loop, lcu.state.connected ? 700 : 2000);
}

// ---------- http ----------
function isPrivate(ip) {
  ip = ip.replace(/^::ffff:/, '');
  return ip === '::1' || ip === '127.0.0.1' || /^10\./.test(ip) || /^192\.168\./.test(ip)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(ip) || /^fe80:/i.test(ip) || /^(fc|fd)/i.test(ip);
}
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length === 2));
// The PC's own window doesn't need the PIN. The Host check blocks DNS-rebinding tricks from websites.
function isLocal(req) {
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const host = (req.headers.host || '').toLowerCase();
  return (ip === '127.0.0.1' || ip === '::1')
    && (host === `127.0.0.1:${config.port}` || host === `localhost:${config.port}`);
}
const authed = (req) => isLocal(req) || cookies(req).lr === token;

const failures = new Map(); // ip -> {n, until}
function send(res, code, obj, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(obj) : obj);
}
function body(req) {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { resolve({}); } });
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/manifest+json' };

function currentAction() {
  const cs = lcu.state.champSelect;
  if (!cs) return null;
  return cs.current || (cs.nextPick && cs.timerPhase === 'PLANNING' ? { ...cs.nextPick, type: 'pick', planning: true } : null);
}

const routes = {
  'POST /api/accept': async () => { auto.cancelAccept(); await lcu.accept(); log('Accepted'); },
  'POST /api/decline': async () => { auto.cancelAccept(); await lcu.decline(); log('Declined'); },
  'POST /api/cancel-auto-accept': async () => { auto.cancelAccept(); log('Auto-accept cancelled'); },
  'POST /api/queue/start': async () => { await lcu.startQueue(); log('Queue started'); },
  'POST /api/queue/stop': async () => { await lcu.stopQueue(); log('Queue stopped'); },
  'POST /api/hover': async (b) => {
    const a = currentAction();
    if (!a) throw new Error('No action to hover right now');
    auto.markManual(a.id);
    await lcu.hover(a.id, +b.championId);
  },
  'POST /api/lock': async (b) => {
    const a = currentAction();
    if (!a || a.planning) throw new Error("It's not your turn yet");
    const id = +b.championId || a.championId;
    if (!id) throw new Error('Pick a champion first');
    auto.markManual(a.id);
    await lcu.lock(a.id, id);
    log(`${a.type === 'ban' ? 'Banned' : 'Locked'} ${auto.name(id)}`);
  },
  'GET /api/config': async () => {
    const { pin, port, installDir, ...rest } = config;
    return rest;
  },
  'POST /api/config': async (b) => {
    for (const k of ['autoAccept', 'autoBan', 'autoPick']) if (b[k]) config[k] = { ...config[k], ...b[k] };
    for (const k of ['bans', 'picks']) if (b[k]) {
      for (const r of ROLES) if (Array.isArray(b[k][r])) config[k][r] = b[k][r].map(Number).filter(Boolean);
    }
    saveConfig();
    log('Settings saved');
  },
  'GET /api/champions': async () => ({ champions: lcu.champions || [], owned: lcu.owned }),
};

const server = http.createServer(async (req, res) => {
  const ip = req.socket.remoteAddress || '';
  if (!isPrivate(ip)) return send(res, 403, { error: 'LAN only' });
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  // static
  if (req.method === 'GET' && !p.startsWith('/api/') && !p.startsWith('/icon/')) {
    const file = path.join(ROOT, 'public', p === '/' ? 'index.html' : path.normalize(p).replace(/^[\\/]+/, ''));
    if (!file.startsWith(path.join(ROOT, 'public'))) return send(res, 404, 'not found', 'text/plain');
    return fs.readFile(file, (err, data) => err ? send(res, 404, 'not found', 'text/plain')
      : send(res, 200, data, MIME[path.extname(file)] || 'application/octet-stream'));
  }

  if (p === '/api/login' && req.method === 'POST') {
    const f = failures.get(ip) || { n: 0, until: 0 };
    if (Date.now() < f.until) return send(res, 429, { error: 'Too many tries, wait a minute' });
    const b = await body(req);
    if (String(b.pin || '') === config.pin) {
      failures.delete(ip);
      res.setHeader('Set-Cookie', `lr=${token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`);
      return send(res, 200, { ok: true });
    }
    f.n++; if (f.n >= 5) { f.until = Date.now() + 60000; f.n = 0; }
    failures.set(ip, f);
    return send(res, 401, { error: 'Wrong PIN' });
  }

  if (!authed(req)) return send(res, 401, { error: 'login' });
  // JSON-only POSTs: a cross-site form can't send this content type without a CORS preflight, which we never allow.
  if (req.method === 'POST' && !/^application\/json/i.test(req.headers['content-type'] || '')) {
    return send(res, 415, { error: 'JSON only' });
  }

  if (p === '/api/info') {
    // Pairing details for the PC window only
    if (!isLocal(req)) return send(res, 403, { error: 'PC only' });
    return send(res, 200, { local: true, urls: lanIps().map((i) => `http://${i}:${config.port}`), pin: config.pin });
  }

  if (p === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  const icon = /^\/icon\/(\d+)$/.exec(p);
  if (icon) {
    try {
      const png = await lcu.icon(+icon[1]);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=86400' });
      return res.end(png);
    } catch { return send(res, 404, 'no icon', 'text/plain'); }
  }

  const fn = routes[`${req.method} ${p}`];
  if (!fn) return send(res, 404, { error: 'not found' });
  try {
    const out = await fn(await body(req));
    send(res, 200, out || { ok: true });
    setTimeout(() => lcu.poll().then(broadcast).catch(() => {}), 150);
  } catch (e) {
    send(res, 400, { error: e.message });
  }
});

function lanIps() {
  return Object.entries(os.networkInterfaces())
    .filter(([n]) => !/vEthernet|VirtualBox|VMware|WSL|Loopback/i.test(n))
    .flatMap(([, l]) => l)
    .filter((i) => i.family === 'IPv4' && !i.internal && isPrivate(i.address)).map((i) => i.address);
}

// ---------- app window (--app) ----------
const APP_MODE = process.argv.includes('--app');

function findBrowser() {
  const dirs = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const rel = ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'];
  for (const r of rel) for (const d of dirs) {
    const f = path.join(d, r);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

// Opens the UI as a borderless app window. Resolves when the window is closed.
function openWindow() {
  const url = `http://127.0.0.1:${config.port}/`;
  const exe = findBrowser();
  if (!exe) {
    require('child_process').exec(`start "" "${url}"`);
    console.log('No Edge/Chrome found; opened your default browser instead. Close this window to stop.');
    return new Promise(() => {});
  }
  // A separate profile keeps this window as its own process, so we can tell when it closes.
  const profile = path.join(ROOT, '.app-profile');
  const child = require('child_process').spawn(exe, [
    `--app=${url}`, `--user-data-dir=${profile}`, '--window-size=440,860', '--no-first-run', '--no-default-browser-check',
  ], { stdio: 'ignore' });
  return new Promise((resolve) => child.on('exit', resolve));
}

server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE' && APP_MODE) {
    // Already running (console or another app): just open a window onto it.
    await openWindow();
    process.exit(0);
  }
  console.error(e.code === 'EADDRINUSE'
    ? `\n  Port ${config.port} is already in use. Is LoL Remote already running? (You can change "port" in config.json.)\n`
    : e.message);
  process.exit(1);
});

server.listen(config.port, '0.0.0.0', async () => {
  console.log('\n  LoL Remote running. On your phone (same Wi-Fi) open:');
  for (const ip of lanIps()) console.log(`    http://${ip}:${config.port}`);
  console.log(`\n  PIN: ${config.pin}\n`);
  loop();
  if (APP_MODE) {
    await openWindow();
    process.exit(0); // window closed -> stop
  }
});
