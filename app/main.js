// The Mac app: runs the AIteam server and shows it in a window.
import { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, nativeImage, shell } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';
import { runDemo } from '../src/demo.js';
import { lanAddress, parseTeamLink, waitingCount } from './links.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HELP_URL = 'https://github.com/zqiwei09-prog/aiteam';
const FIRST_PORT = 4317;

if (process.env.AITEAM_DATA) app.setPath('userData', path.resolve(process.env.AITEAM_DATA)); // used by tests
app.commandLine.appendSwitch('no-proxy-server'); // the window only talks to AIteam servers, never through a proxy
const dataDir = app.getPath('userData');
const settingsFile = path.join(dataDir, 'settings.json');
const keyFile = path.join(dataDir, 'owner-token');

let settings = { port: null, share: false, team: null };
let store, server, win, tray, demoWin;
let waiting = 0, quitting = false;
const info = { app: true, demo: false };

function saveSettings(changes) {
  settings = { ...settings, ...changes };
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2), { mode: 0o600 });
}

function fullName() {
  try { return execFileSync('/usr/bin/id', ['-F'], { encoding: 'utf8' }).trim().slice(0, 40) || os.userInfo().username; } catch { return os.userInfo().username; }
}

const listen = (srv, port, host) => new Promise((resolve, reject) => {
  srv.once('error', reject);
  srv.listen(port, host, () => { srv.off('error', reject); resolve(srv.address().port); });
});

async function startServer() {
  const host = settings.share ? '0.0.0.0' : '127.0.0.1';
  // Agents keep this address in their settings, so once chosen the port must not change.
  const ports = settings.port ? [settings.port] : Array.from({ length: 20 }, (_, i) => FIRST_PORT + i);
  for (const port of ports) {
    server = createServer(store, { info });
    try { await listen(server, port, host); } catch (err) {
      server.close();
      if (err.code === 'EADDRINUSE') continue;
      throw err;
    }
    if (settings.port !== port) saveSettings({ port });
    info.localUrl = `http://localhost:${port}`;
    info.url = settings.share ? `http://${lanAddress(os.networkInterfaces()) ?? 'localhost'}:${port}` : info.localUrl;
    return;
  }
  throw new Error(`Another program is using port ${ports[0]}, which your agents connect to. Quit that program and open AIteam again.`);
}

function stopServer() {
  return new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
}

const ownLink = () => `http://localhost:${settings.port}/#token=${fs.readFileSync(keyFile, 'utf8')}`;
const home = () => settings.team ?? ownLink();

function newWindow(options = {}) {
  const w = new BrowserWindow({
    width: 1240, height: 840, minWidth: 420, minHeight: 480, title: 'AIteam', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 25 },
    backgroundColor: '#eef2f5', webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false }, ...options,
  });
  const stay = (event, url) => {
    if (new URL(url).origin === new URL(w.webContents.getURL()).origin) return;
    event.preventDefault();
    if (url.startsWith('https://')) shell.openExternal(url);
  };
  w.webContents.on('will-navigate', stay);
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).pathname === '/demo') openDemo();
    else if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.session.setPermissionRequestHandler((_, permission, allow) => allow(permission === 'clipboard-sanitized-write'));
  return w;
}

function showWindow() {
  if (win) { win.show(); return; }
  win = newWindow();
  win.loadURL(home());
  win.webContents.on('page-title-updated', (_, title) => setWaiting(waitingCount(title)));
  win.webContents.on('did-fail-load', (_, code, reason, url, isMain) => {
    if (!isMain || code === -3 || !settings.team) return;
    dialog.showMessageBox(win, { message: 'Cannot reach your team', detail: `${new URL(settings.team).host} did not answer. It may be switched off, or you may be on another network.`, buttons: ['Try Again', 'Use This Mac Instead'] })
      .then(({ response }) => (response ? leaveTeam() : win.loadURL(home())));
  });
  // Agents still need the server after the window is closed, so keep running in the menu bar.
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
}

function setWaiting(count) {
  if (count > waiting && !win?.isFocused() && Notification.isSupported()) {
    const n = new Notification({ title: 'AIteam', body: count === 1 ? 'One thing needs your decision.' : `${count} things need your decision.` });
    n.on('click', showWindow);
    n.show();
  }
  waiting = count;
  app.dock?.setBadge(count ? String(count) : '');
  tray?.setTitle(count ? ` ${count}` : '');
}

async function openDemo() {
  if (demoWin) { demoWin.show(); return; }
  const demoStore = new Store();
  const demoServer = createServer(demoStore, { info: { app: true, demo: true, url: 'http://localhost', mcp: [] } });
  const url = `http://127.0.0.1:${await listen(demoServer, 0, '127.0.0.1')}`;
  const { token, done } = runDemo(demoStore, url);
  done.catch(() => {}); // closing the window ends the story early
  demoWin = newWindow({ webPreferences: { partition: 'demo', contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  demoWin.loadURL(`${url}/#token=${token}`);
  demoWin.on('closed', () => { demoWin = null; demoServer.close(); demoServer.closeAllConnections(); });
}

async function toggleShare() {
  if (!settings.share) {
    const { response } = await dialog.showMessageBox({
      type: 'warning', buttons: ['Share', 'Cancel'], defaultId: 1, cancelId: 1, message: 'Share AIteam on your local network?',
      detail: 'Teammates and their agents on the same network can then connect with a personal link or token. Traffic is not encrypted, so do this only on a network you trust.',
    });
    if (response !== 0) return buildMenus();
  }
  saveSettings({ share: !settings.share });
  await stopServer();
  await startServer();
  buildMenus();
  win?.webContents.reload();
}

async function joinTeam() {
  const link = parseTeamLink(clipboard.readText());
  if (!link) return dialog.showMessageBox({ message: 'Copy your invitation link first', detail: 'Ask your teammate for the link they made with Invite a person. Copy it, then choose this menu item again.' });
  const { response } = await dialog.showMessageBox({ message: `Join the team at ${link.host}?`, detail: 'AIteam will show that team instead of the one on this Mac. Your own team is kept, and you can switch back from the Team menu.', buttons: ['Join', 'Cancel'], cancelId: 1 });
  if (response !== 0) return;
  saveSettings({ team: link.href });
  buildMenus();
  showWindow();
  win.loadURL(home());
}

function leaveTeam() {
  saveSettings({ team: null });
  buildMenus();
  showWindow();
  win.loadURL(home());
}

function buildMenus() {
  const guard = (fn) => () => Promise.resolve(fn()).catch(fatal);
  const team = [
    { label: 'Share on Local Network', type: 'checkbox', checked: settings.share, enabled: !settings.team, click: guard(toggleShare) },
    { type: 'separator' },
    { label: 'Join Team from Copied Link…', click: guard(joinTeam) },
    { label: 'Back to the Team on This Mac', enabled: Boolean(settings.team), click: guard(leaveTeam) },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'AIteam', submenu: [
      { role: 'about' }, { type: 'separator' },
      { label: 'Open at Login', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }) },
      { label: 'Show Data in Finder', click: () => shell.openPath(dataDir) }, { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'Team', submenu: team },
    { label: 'View', submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Watch the Demo', click: guard(openDemo) }, { label: 'AIteam on GitHub', click: () => shell.openExternal(HELP_URL) }] },
  ]));
  tray?.setContextMenu(Menu.buildFromTemplate([{ label: 'Open AIteam', click: showWindow }, { label: 'Watch the Demo', click: guard(openDemo) }, { type: 'separator' }, { label: 'Quit AIteam', role: 'quit' }]));
}

function fatal(err) {
  dialog.showErrorBox('AIteam ran into a problem', err.message);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => showWindow());
  app.on('activate', () => showWindow());
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(settingsFile)) settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) };
    store = new Store({ file: path.join(dataDir, 'events.jsonl') });
    if (!store.members.size) fs.writeFileSync(keyFile, store.addMember(fullName()).token, { mode: 0o600 });
    // The app carries its own Node.js, so agents that start a local command need nothing else.
    info.mcp = [process.execPath, path.join(root, 'bin', 'aiteam.js'), 'mcp'];
    info.mcpEnv = { ELECTRON_RUN_AS_NODE: '1' };
    await startServer();
    const icon = nativeImage.createFromPath(path.join(root, 'app', 'trayTemplate.png'));
    icon.setTemplateImage(true);
    tray = new Tray(icon);
    tray.setToolTip('AIteam');
    buildMenus();
    showWindow();
  }).catch((err) => { fatal(err); quitting = true; app.quit(); });
}
