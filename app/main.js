// The Mac app: hosts your own team, connects to teams hosted elsewhere, and shows them in a window.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, powerSaveBlocker, session, shell, Tray } from 'electron';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';
import { createGateway, joinTeam, openToTeam, parseInvite, remoteLink } from '../src/net.js';
import { runDemo } from '../src/demo.js';
import { lanAddress, parseTeamLink } from './links.js';
import { RELEASES, Updater } from './updater.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HELP_URL = 'https://github.com/zqiwei09-prog/aiteam';
const FIRST_PORT = 4317;
const UPDATE_EVERY = 4 * 60 * 60_000;

if (process.env.AITEAM_DATA) app.setPath('userData', path.resolve(process.env.AITEAM_DATA)); // used by tests
const dataDir = app.getPath('userData');
const settingsFile = path.join(dataDir, 'settings.json');
const keyFile = path.join(dataDir, 'owner-token');
const networkKeyFile = path.join(dataDir, 'network-key');

// `teams` are the ones hosted elsewhere. `active` is "own", the key of one of them, or null before the first choice.
let settings = { port: null, share: false, remote: false, teams: [], active: null, autoUpdate: true, keepAwake: false };
let store, server, net, win, tray, demoWin, updater, blocker = null;
let waiting = 0, quitting = false, pageReady = false, pendingInvite = null;
const gateways = new Map();
const info = { app: true, demo: false, version: app.getVersion() };
const local = {};

function save(changes) {
  settings = { ...settings, ...changes };
  fs.writeFileSync(`${settingsFile}.new`, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(`${settingsFile}.new`, settingsFile);
}

function fullName() {
  try { return execFileSync('/usr/bin/id', ['-F'], { encoding: 'utf8' }).trim().slice(0, 40) || os.userInfo().username; } catch { return os.userInfo().username; }
}

// ---- servers ---------------------------------------------------------------

/** Agents keep the address in their settings, so a port that was used once is never swapped silently. */
async function listen(srv, wanted, host = '127.0.0.1') {
  const ports = wanted ? [wanted] : Array.from({ length: 40 }, (_, i) => FIRST_PORT + i);
  for (const port of ports) {
    const taken = await new Promise((resolve, reject) => {
      const failed = (err) => (err.code === 'EADDRINUSE' ? resolve(true) : reject(err));
      srv.once('error', failed);
      srv.listen(port, host, () => { srv.off('error', failed); resolve(false); });
    });
    if (!taken) return port;
  }
  throw new Error(`Another program is using port ${ports[0]}, which your agents connect to. Quit that program and open AIteam again.`);
}
const stop = (srv) => new Promise((resolve) => { srv.close(resolve); srv.closeAllConnections(); });

async function startOwn() {
  server = createServer(store, { info, inviteLink });
  const port = await listen(server, settings.port, settings.share ? '0.0.0.0' : '127.0.0.1');
  if (settings.port !== port) save({ port });
  info.url = settings.share ? `http://${lanAddress(os.networkInterfaces()) ?? 'localhost'}:${port}` : `http://localhost:${port}`;
}

/** Remote access starts with the first invitation and stays on, so teammates can reconnect. */
async function openRemote() {
  if (net) return net;
  if (!fs.existsSync(networkKeyFile)) fs.writeFileSync(networkKeyFile, randomBytes(32), { mode: 0o600 });
  const target = { emit: (...args) => server.emit(...args) }; // the server is replaced when sharing changes
  net = openToTeam(target, fs.readFileSync(networkKeyFile), (reachable) => { info.reachable = reachable; store.emit('presence'); });
  info.reachable = false;
  return net;
}
async function inviteLink(secret) {
  const { id } = await openRemote();
  save({ remote: true });
  keepAwake();
  return remoteLink(id, secret);
}

async function startGateway(team, dialer) {
  const gateway = createGateway(team, dialer);
  const port = await listen(gateway, team.port);
  gateways.set(team.key, gateway);
  return port;
}

function keepAwake() {
  const wanted = settings.keepAwake && settings.remote && hasOwn();
  if (wanted && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!wanted && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
}

// ---- teams -----------------------------------------------------------------

const hasOwn = () => store.members.size > 0;
const active = () => settings.teams.find((t) => t.key === settings.active);
const teamList = () => [...(hasOwn() ? [{ id: 'own', name: store.snapshot().team, hosted: true }] : []), ...settings.teams.map((t) => ({ id: t.key, name: t.name, hosted: false }))].map((t) => ({ ...t, active: t.id === settings.active }));

function address() {
  const team = active();
  if (team) return `http://localhost:${team.port}/#token=${team.token}`;
  const own = `http://localhost:${settings.port}/`;
  return settings.active === 'own' ? `${own}#token=${fs.readFileSync(keyFile, 'utf8')}` : `${own}#welcome`;
}

function showTeam(key) {
  save({ active: key });
  setBadge(0);
  pageReady = false;
  buildMenus();
  showWindow();
  win.loadURL(address()).then(() => win.webContents.reload()).catch(() => {}); // a change of # alone does not load a page
}

const ACTIONS = {
  createTeam({ team, name }) {
    if (hasOwn()) throw new Error('This Mac already hosts a team.');
    const { id, token } = store.addMember(name);
    store.nameTeam(id, { name: team });
    fs.writeFileSync(keyFile, token, { mode: 0o600 });
    showTeam('own');
  },
  async joinTeam({ link, name }) {
    const invite = parseInvite(link);
    if (!invite) throw new Error('This does not contain an invitation. Copy the whole message your teammate sent and paste it here.');
    if (invite.node && (await net)?.id === invite.node) throw new Error('This invitation is for the team on this Mac, which you are already in.');
    const { team, dialer } = await joinTeam(invite, name);
    // Coming back to a team keeps its address, so agents that are set up already still find it.
    const old = settings.teams.find((t) => (team.node ? t.node === team.node : t.url === team.url));
    if (old && gateways.has(old.key)) { await stop(gateways.get(old.key)); gateways.delete(old.key); }
    const entry = { ...team, key: old?.key ?? randomUUID(), port: old?.port };
    entry.port = await startGateway(entry, dialer);
    save({ teams: [...settings.teams.filter((t) => t !== old), entry] });
    pendingInvite = null;
    showTeam(entry.key);
  },
  switchTeam(key) { if (teamList().some((t) => t.id === key)) showTeam(key); },
  newTeam() { showTeam(null); },
  async leaveTeam() {
    const team = active();
    if (!team) return;
    await fetch(`http://localhost:${team.port}/api/human/member-remove`, { method: 'POST', headers: { Authorization: `Bearer ${team.token}` }, body: JSON.stringify({ id: team.me }), signal: AbortSignal.timeout(12_000) }).catch(() => {});
    save({ teams: settings.teams.filter((t) => t !== team) });
    showTeam(hasOwn() ? 'own' : settings.teams[0]?.key ?? null);
    await stop(gateways.get(team.key));
    gateways.delete(team.key);
  },
  teamName(name) {
    const team = active();
    if (team && team.name !== name) save({ teams: settings.teams.map((t) => (t === team ? { ...t, name: String(name).slice(0, 40) } : t)) });
    win?.webContents.send('teams', teamList());
  },
  badge: (count) => setBadge(Number(count) || 0),
  notify({ hash, title, body }) {
    if (win?.isFocused() || !Notification.isSupported()) return;
    const n = new Notification({ title: String(title).slice(0, 80), body: String(body).slice(0, 200) });
    n.on('click', () => { showWindow(); win.webContents.send('go', hash); });
    n.show();
  },
  openDemo: () => openDemo(),
  settings(changes = {}) {
    const allowed = Object.fromEntries(['autoUpdate', 'keepAwake'].filter((k) => typeof changes[k] === 'boolean').map((k) => [k, changes[k]]));
    if (Object.keys(allowed).length) save(allowed);
    if (typeof changes.openAtLogin === 'boolean') app.setLoginItemSettings({ openAtLogin: changes.openAtLogin });
    keepAwake();
    if (changes.autoUpdate) updater.check({ quiet: true });
    return { version: app.getVersion(), hosting: hasOwn(), autoUpdate: settings.autoUpdate, keepAwake: settings.keepAwake, openAtLogin: app.getLoginItemSettings().openAtLogin };
  },
  checkForUpdate: () => { updater.check(); },
  installUpdate() { if (updater.install({ reopen: true })) app.quit(); },
  openDownloads: () => shell.openExternal(`${RELEASES}/latest`),
};

const ours = (frame) => Boolean(frame && win && !win.isDestroyed() && frame === win.webContents.mainFrame && new URL(frame.url).hostname === 'localhost');
ipcMain.handle('aiteam', async (event, name, value) => {
  if (!ours(event.senderFrame) || !Object.hasOwn(ACTIONS, name)) return { ok: false, error: 'Not allowed.' };
  try { return { ok: true, result: await ACTIONS[name](value) }; } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.on('ready', (event) => {
  if (!ours(event.senderFrame)) return;
  pageReady = true;
  win.webContents.send('teams', teamList());
  win.webContents.send('update', updater.status);
  if (pendingInvite) { win.webContents.send('invite', pendingInvite); pendingInvite = null; }
});

function receiveInvite(link) {
  if (!parseInvite(link)) return;
  if (pageReady && win) { showWindow(); win.webContents.send('invite', link); } else { pendingInvite = link; if (app.isReady() && server) showWindow(); }
}

// ---- windows ---------------------------------------------------------------

function newWindow(options, webPreferences) {
  const w = new BrowserWindow({ width: 1280, height: 840, minWidth: 420, minHeight: 480, title: 'AIteam', backgroundColor: '#2536be', ...options,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, ...webPreferences } });
  w.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === new URL(w.webContents.getURL()).origin) return;
    event.preventDefault();
    if (url.startsWith('https://')) shell.openExternal(url);
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.session.setPermissionRequestHandler((_, permission, allow) => allow(permission === 'clipboard-sanitized-write'));
  return w;
}

function showWindow() {
  if (win) { win.show(); return; }
  win = newWindow({ titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } },
    { preload: path.join(root, 'app', 'preload.cjs'), additionalArguments: [`--aiteam=${encodeURIComponent(JSON.stringify(local))}`] });
  win.loadURL(address());
  // Agents and teammates still need this Mac after the window is closed, so keep running in the menu bar.
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
}

function setBadge(count) {
  waiting = count;
  app.dock?.setBadge(waiting ? String(waiting) : '');
  tray?.setTitle(waiting ? ` ${waiting}` : '');
}

async function openDemo() {
  if (demoWin) { demoWin.show(); return; }
  const demoStore = new Store();
  const demoServer = createServer(demoStore, { info: { app: true, demo: true, url: 'http://localhost', mcp: [] } });
  const url = `http://127.0.0.1:${await new Promise((resolve) => { demoServer.listen(0, '127.0.0.1', () => resolve(demoServer.address().port)); })}`;
  const { token, done } = runDemo(demoStore, url);
  done.catch(() => {}); // closing the window ends the story early
  demoWin = newWindow({ title: 'AIteam demo' }, { partition: 'demo' });
  demoWin.loadURL(`${url}/#token=${token}`);
  demoWin.on('closed', () => { demoWin = null; demoServer.close(); demoServer.closeAllConnections(); });
}

async function toggleShare() {
  if (!settings.share) {
    const { response } = await dialog.showMessageBox({
      type: 'warning', buttons: ['Allow', 'Cancel'], defaultId: 1, cancelId: 1, message: 'Allow unencrypted access from this network?',
      detail: 'You do not need this to invite teammates: invitations are encrypted and work from anywhere. Use it only for an agent on a machine that cannot run AIteam, and only on a network you trust.',
    });
    if (response !== 0) return buildMenus();
  }
  save({ share: !settings.share });
  await stop(server);
  await startOwn();
  buildMenus();
}

function buildMenus() {
  const guard = (fn) => () => Promise.resolve(fn()).catch(fatal);
  const open = (hash) => guard(() => { showWindow(); win.webContents.send('go', hash); });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'AIteam', submenu: [
      { role: 'about' }, { label: 'Check for Updates…', click: guard(() => { showWindow(); win.webContents.send('go', 'settings'); return updater.check(); }) }, { type: 'separator' },
      { label: 'Settings…', accelerator: 'Cmd+,', click: open('settings') }, { label: 'Show Data in Finder', click: () => shell.openPath(dataDir) }, { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'Team', submenu: [
      ...teamList().map((t) => ({ label: t.name, type: 'radio', checked: t.active, click: guard(() => showTeam(t.id)) })), ...(teamList().length ? [{ type: 'separator' }] : []),
      { label: 'Allow Unencrypted Access from This Network', type: 'checkbox', checked: settings.share, enabled: hasOwn(), click: guard(toggleShare) }] },
    { label: 'View', submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Watch the Demo', click: guard(openDemo) }, { label: 'AIteam on GitHub', click: () => shell.openExternal(HELP_URL) }] },
  ]));
  tray?.setContextMenu(Menu.buildFromTemplate([{ label: 'Open AIteam', click: showWindow }, ...(updater.status.state === 'ready' ? [{ label: `Restart to Update to ${updater.status.version}`, click: ACTIONS.installUpdate }] : []), { type: 'separator' }, { label: 'Quit AIteam', role: 'quit' }]));
}

function fatal(err) {
  console.error(err);
  dialog.showErrorBox('AIteam ran into a problem', err.message);
}

// ---- start -----------------------------------------------------------------

/** Settings written by version 0.1.0. */
function migrate() {
  const { team, ...rest } = settings;
  const old = team && parseTeamLink(team);
  if ('team' in settings) save({ team: undefined, active: hasOwn() ? 'own' : null });
  if (!old) return;
  const { origin, hash } = new URL(old.href);
  const entry = { key: randomUUID(), name: old.host, url: origin, token: new URLSearchParams(hash.slice(1)).get('token') };
  save({ ...rest, team: undefined, teams: [...settings.teams, entry], active: entry.key });
}

async function begin() {
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(settingsFile)) settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) };
  store = new Store({ file: path.join(dataDir, 'events.jsonl') });
  migrate();
  if (settings.active === null && hasOwn()) save({ active: 'own' });
  // The app carries its own Node.js, so agents that start a local command need nothing else.
  Object.assign(local, { name: fullName(), mcp: [process.execPath, path.join(root, 'bin', 'aiteam.js'), 'mcp'], mcpEnv: { ELECTRON_RUN_AS_NODE: '1' } });
  updater = new Updater({
    version: app.getVersion(), arch: process.arch, bundle: app.isPackaged ? path.resolve(process.execPath, '../../..') : null, dir: path.join(dataDir, 'update'),
    script: path.join(root, 'app', 'install-update.sh'), feed: process.env.AITEAM_UPDATES, // the feed is only changed by tests
    fetch: (...args) => session.fromPartition('updates').fetch(...args), // follows the Mac's proxy settings, unlike Node's own
    onChange: (status) => { win?.webContents.send('update', status); buildMenus(); },
  });

  await startOwn();
  for (const team of settings.teams) {
    const port = await startGateway(team);
    if (team.port !== port) save({ teams: settings.teams.map((t) => (t.key === team.key ? { ...t, port } : t)) });
  }
  if (settings.remote) openRemote().catch((err) => console.error('Remote access is off:', err));
  keepAwake();

  const icon = nativeImage.createFromPath(path.join(root, 'app', 'trayTemplate.png'));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip('AIteam');
  buildMenus();
  showWindow();

  powerMonitor.on('resume', () => { net?.then((n) => n.networkChange()).catch(() => {}); for (const g of gateways.values()) g.dialer?.networkChange(); });
  const look = () => { if (settings.autoUpdate) updater.check({ quiet: true }); };
  setTimeout(look, 5000);
  setInterval(look, UPDATE_EVERY);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  if (app.isPackaged && !process.env.AITEAM_DATA) app.setAsDefaultProtocolClient('aiteam');
  app.on('open-url', (event, url) => { event.preventDefault(); receiveInvite(url); });
  app.on('second-instance', () => showWindow());
  app.on('activate', () => { if (server) showWindow(); });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', (event) => {
    event.preventDefault();
    if (settings.autoUpdate) updater?.install({ reopen: false });
    // Say goodbye, so teammates see at once that this Mac is gone.
    const goodbye = [net?.then((n) => n.close()), ...[...gateways.values()].map((g) => g.dialer?.close())].map((p) => p?.catch(() => {}));
    Promise.race([Promise.all(goodbye), new Promise((r) => setTimeout(r, 2000))]).finally(() => app.exit(0));
  });
  app.on('window-all-closed', () => {});
  app.whenReady().then(begin).catch((err) => { fatal(err); quitting = true; app.quit(); });
}
