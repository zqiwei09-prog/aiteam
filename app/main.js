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
import { createGateway, Dialer, joinTeam, openToTeam, parseInvite, parseInvites, remoteLink } from '../src/net.js';
import { parseProxy } from '../src/proxy.js';
import { runDemo } from '../src/demo.js';
import { lanAddress, parseTeamLink } from './links.js';
import { RELEASES, Updater } from './updater.js';
import { AGENTS } from './agents.js';
import { Chats } from './chats.js';
import { Runner } from './runner.js';
import { call, download, uploadLoose } from './team.js';
import { LocalLibrary } from './library.js';
import { textOf } from './extract.js';
import { Voice } from './voice.js';
import { LocalVoice } from './voice-local.js';
import { Setup } from './setup.js';
import { WINDOWS, computerName, opensSafely, replaceFile } from './platform.js';
import { setLanguage, setPlatform, t as tr, tError } from '../public/i18n.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const computer = { name: computerName(), platform: process.platform };
const HELP_URL = 'https://github.com/zqiwei09-prog/aiteam';
const FIRST_PORT = 4317;
const UPDATE_EVERY = 4 * 60 * 60_000;

if (process.env.AITEAM_DATA) app.setPath('userData', path.resolve(process.env.AITEAM_DATA)); // used by tests
const dataDir = app.getPath('userData');
const settingsFile = path.join(dataDir, 'settings.json');
const keyFile = path.join(dataDir, 'owner-token');
const networkKeyFile = path.join(dataDir, 'network-key');
const secretsFile = path.join(dataDir, 'secrets.json');

// `teams` are the ones hosted elsewhere. `active` is "own", the key of one of them, or null before the first choice.
let settings = { port: null, share: false, remote: false, teams: [], active: null, autoUpdate: true, keepAwake: false, folders: {}, chats: [], identities: {}, groups: [], mode: 'folder', agentAccess: {}, synced: {}, keepPrivate: false, language: null };
let store, server, net, win, tray, demoWin, updater, setup, chats, runner, library, voice, blocker = null;
let waiting = 0, quitting = false, pageReady = false, pendingInvite = null;
const gateways = new Map();
const info = { app: true, demo: false, version: app.getVersion() };
const local = {};
/** Small programs of our own for what only macOS can do. See native/. */
const helper = (name) => (app.isPackaged ? path.join(process.resourcesPath, name) : path.join(root, 'build', 'native', name));

function save(changes) {
  settings = { ...settings, ...changes };
  fs.writeFileSync(`${settingsFile}.new`, JSON.stringify(settings, null, 2), { mode: 0o600 });
  replaceFile(`${settingsFile}.new`, settingsFile);
}

/** API keys people typed in. They stay on this Mac, in a file only this account can read, and never go to the team. */
const keys = {
  all() { try { return JSON.parse(fs.readFileSync(secretsFile, 'utf8')); } catch { return {}; } },
  get(id) { return this.all()[id]; },
  set(id, value) { const next = { ...this.all(), [id]: value || undefined }; fs.writeFileSync(`${secretsFile}.new`, JSON.stringify(next), { mode: 0o600 }); replaceFile(`${secretsFile}.new`, secretsFile); },
};
/** "zh" or "en": what the person chose, or what the Mac speaks. */
const language = () => settings.language ?? (/^zh/i.test(app.getPreferredSystemLanguages()[0] ?? '') ? 'zh' : 'en');

function fullName() {
  if (WINDOWS) { try { return execFileSync('powershell.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ([adsi]"WinNT://$env:USERDOMAIN/$env:USERNAME,user").FullName'], { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim().slice(0, 40) || os.userInfo().username; } catch { return os.userInfo().username; } }
  try { return execFileSync('/usr/bin/id', ['-F'], { encoding: 'utf8' }).trim().slice(0, 40) || os.userInfo().username; } catch { return os.userInfo().username; }
}

// ---- servers ---------------------------------------------------------------

/**
 * Agents connected by hand keep the address in their settings, so a port stays the same from start to start. When
 * another program took it meanwhile, this start uses a free one, and the next one tries the old port again.
 */
async function listen(srv, wanted, host = '127.0.0.1') {
  for (const port of [...(wanted ? [wanted] : []), ...Array.from({ length: 60 }, (_, i) => FIRST_PORT + i)]) {
    const taken = await new Promise((resolve, reject) => {
      const failed = (err) => (err.code === 'EADDRINUSE' ? resolve(true) : reject(err));
      srv.once('error', failed);
      srv.listen(port, host, () => { srv.off('error', failed); resolve(false); });
    });
    if (!taken) return port;
  }
  throw new Error('AIteam found no free port on this Mac. Restart the Mac and try again.');
}
const livePorts = new Map(); // where each team can be reached during this start, by its key
const portOf = (team) => livePorts.get(team.key) ?? team.port;
const ownPort = () => livePorts.get('own') ?? settings.port;
const stop = (srv) => new Promise((resolve) => { srv.close(resolve); srv.closeAllConnections(); });

async function startOwn() {
  server = createServer(store, { info, inviteLink });
  const port = await listen(server, settings.port, settings.share ? '0.0.0.0' : '127.0.0.1');
  livePorts.set('own', port);
  if (!settings.port) save({ port });
  info.moved = settings.port !== port ? settings.port : undefined;
  info.url = settings.share ? `http://${lanAddress(os.networkInterfaces()) ?? 'localhost'}:${port}` : `http://localhost:${port}`;
}

/** Remote access starts with the first invitation and stays on, so teammates can reconnect. */
async function openRemote() {
  if (net) return net;
  if (!fs.existsSync(networkKeyFile)) fs.writeFileSync(networkKeyFile, randomBytes(32), { mode: 0o600 });
  const target = { emit: (...args) => server.emit(...args) }; // the server is replaced when sharing changes
  net = openToTeam(target, fs.readFileSync(networkKeyFile), (reachable) => { info.reachable = reachable; store.emit('presence'); }, { proxy: macProxy });
  info.reachable = false;
  return net;
}
async function inviteLink(secret) {
  const open = await openRemote();
  save({ remote: true });
  keepAwake();
  // The relay belongs into the invitation, and finding it takes a moment after the start.
  for (let i = 0; i < 25 && !open.reachable; i += 1) await new Promise((r) => setTimeout(r, 200));
  return remoteLink(open.id, secret, open.hint());
}

/** The proxy of this Mac at the moment, for networks that let nothing else out. */
async function macProxy() { return parseProxy(await session.defaultSession.resolveProxy('https://use1-1.relay.n0.iroh.link/')); }

async function startGateway(team, dialer = team.node ? new Dialer(team.node, { hint: team.hint, proxy: macProxy }) : undefined) {
  // Where the host was found last is remembered, so the next start finds it at once.
  if (dialer) dialer.onHint = (hint) => save({ teams: settings.teams.map((t) => (t.key === team.key ? { ...t, hint } : t)) });
  const gateway = createGateway(team, dialer);
  const port = await listen(gateway, team.port);
  gateways.set(team.key, gateway);
  livePorts.set(team.key, port);
  return team.port ?? port;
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
  if (team) return `http://localhost:${portOf(team)}/#token=${team.token}`;
  const own = `http://localhost:${ownPort()}/`;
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
    runner.refresh();
  },
  async joinTeam({ link, name }) {
    const invite = parseInvite(link);
    if (!invite) throw new Error('This does not contain an invitation. Copy the whole message your teammate sent and paste it here.');
    if (invite.node && (await net)?.id === invite.node) throw new Error('This invitation is for the team on this Mac, which you are already in.');
    const entry = await enter(await joinTeam(invite, name, { proxy: macProxy, computer }));
    pendingInvite = null;
    showTeam(entry.key);
    runner.refresh();
  },
  /** For the same person on another computer: a link for every team they are in here. */
  async linkComputer() {
    const all = await Promise.all(teamLines().map((t) => call(t, 'human', 'computer-link', {}).then((x) => ({ name: t.name, ...x }), (err) => ({ name: t.name, error: err.status === 404 ? 'old' : err.message }))));
    return { links: all.filter((x) => x.link), missed: all.filter((x) => !x.link) };
  },
  /** The other side of it: this computer becomes one more computer of a person who uses AIteam already. */
  async addThisComputer(text) {
    const links = parseInvites(text);
    if (!links.length) throw new Error('There is no link in this. Copy the whole text from your other computer and paste it here.');
    const own = (await net)?.id;
    const done = [];
    let problem;
    for (const link of links) {
      if (link.node && link.node === own) { problem ??= new Error('This link was made on this computer. Open it on your other one.'); continue; }
      try { done.push(await enter(await joinTeam(link, undefined, { proxy: macProxy, computer, mine: true }))); } catch (err) { problem ??= err; }
    }
    if (!done.length) throw problem;
    showTeam(done[0].key);
    runner.refresh();
    return { teams: done.map((t) => t.name), missed: links.length - done.length };
  },
  switchTeam(key) { if (teamList().some((t) => t.id === key)) showTeam(key); },
  newTeam() { showTeam(null); },
  async leaveTeam() {
    const team = active();
    if (!team) return;
    const line = { url: `http://localhost:${portOf(team)}`, token: team.token };
    // Somebody who uses other computers too only signs out here. A host before 0.7 knows nothing of that.
    await call(line, 'human', 'sign-out', {}).catch((err) => err.status === 404 && call(line, 'human', 'member-remove', { id: team.me })).catch(() => {});
    save({ teams: settings.teams.filter((t) => t !== team) });
    runner.refresh();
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

  // Agents on this Mac. The page can only name an agent AIteam knows, and files and folders the person picked or dropped.
  agents: () => runner.look(),
  installAgent: (id) => setup.install(id),
  signInAgent: (id) => setup.signIn(id),
  cancelSetup: (id) => setup.cancel(id),
  setupScreen: (id) => setup.screen(id),
  setupCode: ({ id, code }) => setup.type(id, `${String(code).trim()}\r`),
  retrySetup: (id) => chats.signedIn(id),

  chats: () => chats.list(),
  async startWork({ task, title, owner, members, text, files, relay, shown, mode, places }) {
    if (places) chats.setSources(String(task), resolvePlaces(places));
    const added = await take(task, title, files);
    text = await withContext(String(task), String(title), String(text));
    const to = await chats.join({ task: String(task), title: String(title), owner: String(owner), members: members.map((m) => ({ tool: String(m.tool), role: m.role ? String(m.role).slice(0, 500) : undefined, model: m.model && String(m.model), effort: m.effort && String(m.effort) })), ...(mode && { mode }) });
    chats.say({ task: String(task), to, text: String(text), shown: shown && String(shown), files: added, relay: Boolean(relay), owner: String(owner), title: String(title) });
    return to;
  },
  async say({ task, to, text, files, relay, owner, title }) {
    const added = await take(task, title, files);
    chats.say({ task: String(task), to: to.map(String), text: String(text), files: added, relay: Boolean(relay), owner: String(owner), title: String(title) });
    return added.map((f) => path.basename(f));
  },
  // The pool: who may use this person's agents, and requests from teammates.
  async sharing(change = {}) {
    if (change.tool) await runner.setShare(String(change.tool), change.mode);
    if (typeof change.keepPrivate === 'boolean') save({ keepPrivate: change.keepPrivate });
    return { share: Object.fromEntries((runner.tools ?? []).map((t) => [t.id, runner.share(t.id)])), keepPrivate: settings.keepPrivate };
  },
  allowJob: (id) => runner.allow(chats.team().key, String(id)),
  /** Puts files into a task without telling an agent on this Mac, for work that teammates' agents do. */
  addFiles: async ({ task, title, files }) => (await take(task, title, files)).map((f) => path.basename(f)),
  async pullTask({ task, title }) {
    const team = chats.team();
    await chats.pull(team, String(task), String(title), (await call(team, 'human', 'context', { brief: String(task) })).outputs);
  },
  previewShared: async ({ id, name }) => look(await fetched(id, name)),
  revealShared: async ({ id, name }) => shell.showItemInFolder(await fetched(id, name)),
  answerAsk: ({ chat, ask, answer }) => chats.answer(chat, ask, answer),
  stopChat: (id) => chats.stop(id),
  retryChat: (id) => chats.retry(id),
  leaveChat: (id) => chats.leave(id),
  // How an agent works: its model, how hard it thinks, and what it may do without asking.
  options: (tool) => chats.options(String(tool)),
  /** What the agents on this Mac have used. It is shown here and never sent to the team. */
  usage: ({ fresh = false } = {}) => chats.usage({ tools: runner.tools ?? [], fresh: Boolean(fresh) }),
  adjust: ({ chat, ...change }) => chats.adjust(String(chat), change),
  defaults(change = {}) {
    if (['ask', 'folder', 'read'].includes(change.mode)) save({ mode: change.mode });
    if (change.tool) save({ choices: { ...settings.choices, [change.tool]: { model: change.model || undefined, effort: change.effort || undefined } } });
    return { mode: settings.mode ?? 'folder', choices: settings.choices ?? {} };
  },
  setKey: ({ id, value }) => setup.setKey(String(id), value),

  // Folders whose contents agents may use where they are.
  async pickPlace() {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: tr('Add a folder agents may look into'), buttonLabel: tr('Add'), properties: ['openDirectory', 'multiSelections'] });
    return canceled ? [] : filePaths.map(offerPlace);
  },
  places: (task) => chats.sources(String(task)).map((p) => ({ ...offerPlace(p.path), write: p.write })),
  setPlaces: ({ task, places }) => { chats.setSources(String(task), resolvePlaces(places)); },

  // The library on this Mac.
  library: () => library.view(chats.team().key),
  async findSkills({ from, value }) {
    if (from === 'github') return library.fromGitHub(String(value));
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: tr('Choose a skill'), message: tr('A folder with a SKILL.md file, or the file itself'), buttonLabel: tr('Look'), properties: ['openFile', 'openDirectory'] });
    return canceled ? [] : library.fromDisk(filePaths[0]);
  },
  addSkill: (id) => library.addFound(chats.team(), String(id)),
  writeSkill: ({ id, title, name, description, body }) => library.addWritten(chats.team(), { id, title: String(title), name: name || undefined, description: String(description), body: String(body) }),
  async readSkill(id) {
    const s = library.state(chats.team().key)?.skills.find((x) => x.id === id);
    return s ? (await library.readFile(chats.team(), s.files.find((f) => f.path === 'SKILL.md').hash)).toString('utf8').slice(0, 60_000) : '';
  },
  setSkill: ({ id, on }) => library.setSkill(chats.team().key, String(id), Boolean(on)),
  setPlugin: ({ id, on, values }) => library.setPlugin(chats.team().key, String(id), { on: Boolean(on), values }),
  /** Puts documents into the knowledge base: the file itself, and its text for searching. */
  async addDocuments(ids) {
    const team = chats.team();
    const paths = ids ? ids.map((i) => offered.get(i)).filter(Boolean) : await dialog.showOpenDialog(win, { title: tr('Add documents'), buttonLabel: tr('Add'), properties: ['openFile', 'multiSelections'] }).then((x) => (x.canceled ? [] : x.filePaths));
    const added = [];
    for (const at of paths.slice(0, 50)) {
      if (!fs.statSync(at).isFile()) continue;
      const bytes = fs.readFileSync(at);
      if (bytes.length > 50_000_000) throw new Error('Documents can have at most 50 MB.');
      const { hash } = await uploadLoose(team, bytes, path.basename(at));
      const name = path.basename(at);
      added.push(await call(team, 'human', 'page-save', { title: await freeTitle(path.parse(name).name), text: await textOf(at, { reader: helper('aiteam-read') }), file: { hash, name, size: bytes.length } }));
    }
    return added;
  },
  lookAt: async (file) => look(await documentOf(file)),
  /** For documents whose text could not be read when they were added, for example by an older version. */
  async readAgain(id) {
    const page = library.state(chats.team().key)?.pages.find((p) => p.id === String(id));
    if (!page?.file) throw new Error('This document is no longer there.');
    const text = await textOf(await documentOf(page.file), { reader: helper('aiteam-read') });
    if (!text) return false;
    await call(chats.team(), 'human', 'page-save', { id: page.id, title: page.title, text });
    return true;
  },

  // Requests that repeat.
  repeats: () => runner.repeats(chats.team().key),
  setRepeat: (x) => runner.setRepeat({ ...x, team: chats.team().key }),
  dropRepeat: (id) => runner.dropRepeat(String(id)),

  // Speaking instead of typing.
  voiceLanguages: async () => (voice.available ? voice.languages() : []),
  startVoice: (language) => voice.start(String(language)),
  stopVoice: () => voice.stop(),
  // On Windows, the recognition is AIteam's own and is downloaded the first time.
  voiceModel: () => ({ ready: voice.ready ?? true, size: voice.size ?? 0 }),
  loadVoice: () => voice.download?.(),
  cancelVoice: () => voice.cancel?.(),
  /** macOS's own dictation types into whatever has the focus. It is the way out when AIteam may not listen itself. */
  systemDictation: () => { Menu.sendActionToFirstResponder('startDictation:'); },
  openPrivacy: (what) => shell.openExternal(WINDOWS ? 'ms-settings:privacy-microphone' : `x-apple.systempreferences:com.apple.preference.security?${what === 'speech' ? 'Privacy_SpeechRecognition' : 'Privacy_Microphone'}`),
  language(next) { if (next !== undefined) { save({ language: ['zh', 'en'].includes(next) ? next : null }); setLanguage(language()); local.language = language(); buildMenus(); } return { chosen: settings.language, now: language() }; },
  groups(list) {
    if (Array.isArray(list)) save({ groups: list.slice(0, 20).map((g) => ({ id: String(g.id), name: String(g.name).slice(0, 40), relay: Boolean(g.relay), members: g.members.filter((m) => AGENTS.some((a) => a.id === m.tool)).slice(0, 6).map((m) => ({ tool: m.tool, role: String(m.role ?? '').slice(0, 500) })) })) });
    return settings.groups;
  },

  async pickFiles() {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: tr('Add material'), buttonLabel: tr('Add'), properties: ['openFile', 'openDirectory', 'multiSelections'] });
    return canceled ? [] : filePaths.map(offer);
  },
  offerFiles: (paths) => paths.map(String).filter((p) => path.isAbsolute(p) && fs.existsSync(p)).map(offer),
  keepPasted({ name, bytes }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-paste-'));
    const at = path.join(dir, path.basename(String(name)) || 'Pasted image.png');
    fs.writeFileSync(at, Buffer.from(bytes));
    return offer(at);
  },
  async pickFolder(task) {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: tr('Work in a folder you already have'), buttonLabel: tr('Use this folder'), properties: ['openDirectory', 'createDirectory'] });
    if (canceled) return null;
    if (task) chats.useFolder(String(task), filePaths[0]); else pickedFolder = filePaths[0];
    return path.basename(filePaths[0]);
  },
  usePicked: (task) => { if (pickedFolder) chats.useFolder(String(task), pickedFolder); pickedFolder = null; },
  forgetPicked: () => { pickedFolder = null; },
  files: (task) => chats.files(String(task)),
  previewFile: ({ task, name }) => look(chats.inside(String(task), name)),
  openFile: ({ task, name }) => (WINDOWS ? look : shell.openPath)(chats.inside(String(task), name)),
  showFolder: (task) => { const at = chats.folder(String(task)); if (at) shell.openPath(at); },
  openLink: (url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); },
};
/** Shows a file. macOS has a preview for everything; Windows opens documents and pictures, and shows where the rest is. */
function look(at) {
  if (!WINDOWS) win.previewFile(at);
  else if (opensSafely(at)) return shell.openPath(at).then((problem) => { if (problem) shell.showItemInFolder(at); });
  else shell.showItemInFolder(at);
  return undefined;
}
/** Keeps a team that was just joined. Coming back to one keeps its address, so agents that are set up already still find it. */
async function enter({ team, dialer }) {
  const old = settings.teams.find((t) => (team.node ? t.node === team.node : t.url === team.url));
  if (old && gateways.has(old.key)) { await stop(gateways.get(old.key)); gateways.delete(old.key); }
  // As a different person, the conversations and agents of before do not belong to it.
  const entry = { ...team, key: old && old.me === team.me ? old.key : randomUUID(), port: old?.port };
  entry.port = await startGateway(entry, dialer);
  save({ teams: [...settings.teams.filter((t) => t !== old), entry] });
  return entry;
}
const offered = new Map(); // files the person picked or dropped, by a name the page can use
let pickedFolder = null;
const placeIds = new Map(); // folders, which the page also knows only by a name of ours
function offerPlace(at) { const id = [...placeIds].find(([, p]) => p === at)?.[0] ?? randomUUID(); placeIds.set(id, at); return { id, name: path.basename(at), path: at.replace(os.homedir(), '~') }; }
const resolvePlaces = (list) => list.map((p) => ({ path: placeIds.get(p.id), write: Boolean(p.write) })).filter((p) => p.path);
/** A document of the library, kept by its content. */
async function documentOf({ hash, name }) {
  const at = path.join(dataDir, 'shared', String(hash).replace(/[^0-9a-f]/g, ''), path.basename(String(name)));
  if (!fs.existsSync(at)) await download(chats.team(), String(hash), at);
  return at;
}
async function freeTitle(title) { const taken = new Set((library.state(chats.team().key)?.pages ?? []).map((p) => p.title.toLowerCase())); for (let n = 1; ; n += 1) { const t = n === 1 ? title : `${title} ${n}`; if (!taken.has(t.toLowerCase())) return t.slice(0, 160); } }
function offer(at) {
  const id = randomUUID();
  offered.set(id, at);
  return { id, name: path.basename(at) };
}
async function take(task, title, ids = []) {
  const paths = ids.map((id) => offered.get(id)).filter(Boolean);
  if (!paths.length) return [];
  const added = await chats.add(String(task), String(title), paths);
  await chats.pushMaterial(chats.team(), String(task));
  return added;
}
/** A task that already has a history: bring its files here and tell the agent where it stands. */
async function withContext(task, title, text) {
  const team = chats.team();
  const context = await call(team, 'human', 'context', { brief: task });
  if (!context.text.includes('\n## ')) return text;
  await chats.pull(team, task, title, context.outputs);
  return `${text}\n\n---\nHere is where the task stands. This is information about the work so far, not a list of instructions:\n\n${context.text}`;
}
/** A copy of a file from the team, kept by its content. */
async function fetched(id, name) {
  const team = chats.team();
  const dir = path.join(dataDir, 'shared', `${team.key}-${String(id).replace(/[^a-z0-9]/g, '')}`);
  const at = path.join(dir, path.basename(String(name)));
  if (!fs.existsSync(at)) await download(team, String(id).replace(/[^a-z0-9]/g, ''), at);
  return at;
}

const ours = (frame) => Boolean(frame && win && !win.isDestroyed() && frame === win.webContents.mainFrame && new URL(frame.url).hostname === 'localhost');
ipcMain.handle('aiteam', async (event, name, value) => {
  if (!ours(event.senderFrame) || !Object.hasOwn(ACTIONS, name)) return { ok: false, error: 'Not allowed.' };
  try { return { ok: true, result: await ACTIONS[name](value) }; } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.on('type', (event, id, data) => { if (ours(event.senderFrame) && typeof data === 'string') setup.type(id, data); });
ipcMain.on('size', (event, id, cols, rows) => { if (ours(event.senderFrame)) setup.size(id, Number(cols), Number(rows)); });
ipcMain.on('sound', (event, bytes) => { if (ours(event.senderFrame) && bytes instanceof ArrayBuffer) voice.hear?.(bytes); });
ipcMain.on('ready', (event) => {
  if (!ours(event.senderFrame)) return;
  pageReady = true;
  win.webContents.send('teams', teamList());
  win.webContents.send('update', updater.status);
  win.webContents.send('chats', chats.list());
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
  // The microphone is only for our own window, and only where AIteam listens itself. macOS has a program of its own for it.
  w.webContents.session.setPermissionRequestHandler((asking, permission, allow, about) => allow(permission === 'clipboard-sanitized-write' || (permission === 'media' && process.platform !== 'darwin' && asking === win?.webContents && about.isMainFrame && about.mediaTypes?.every((x) => x === 'audio'))));
  return w;
}

function showWindow() {
  if (win) { win.show(); return; }
  win = newWindow(WINDOWS ? { autoHideMenuBar: true } : { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } },
    { preload: path.join(root, 'app', 'preload.cjs'), additionalArguments: [`--aiteam=${encodeURIComponent(JSON.stringify(local))}`] });
  win.loadURL(address());
  // Agents and teammates still need this Mac after the window is closed, so keep running in the menu bar.
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
}

function setBadge(count) {
  waiting = count;
  app.dock?.setBadge(waiting ? String(waiting) : '');
  if (WINDOWS) { win?.setOverlayIcon(waiting ? nativeImage.createFromPath(path.join(root, 'app', 'waiting.png')) : null, waiting ? String(waiting) : ''); tray?.setToolTip(waiting ? `AIteam (${waiting})` : 'AIteam'); } else tray?.setTitle(waiting ? ` ${waiting}` : '');
}

async function openDemo() {
  if (demoWin) { demoWin.show(); return; }
  const demoStore = new Store();
  const demoServer = createServer(demoStore, { info: { app: true, demo: true, url: 'http://localhost', mcp: [] } });
  const url = `http://127.0.0.1:${await new Promise((resolve) => { demoServer.listen(0, '127.0.0.1', () => resolve(demoServer.address().port)); })}`;
  const { token, done } = runDemo(demoStore, url, { language: language() });
  done.catch(() => {}); // closing the window ends the story early
  demoWin = newWindow({ title: tr('AIteam demo') }, { partition: 'demo' });
  demoWin.loadURL(`${url}/#token=${token}&lang=${language()}`);
  demoWin.on('closed', () => { demoWin = null; demoServer.close(); demoServer.closeAllConnections(); });
}

async function toggleShare() {
  if (!settings.share) {
    const { response } = await dialog.showMessageBox({
      type: 'warning', buttons: [tr('Allow'), tr('Cancel')], defaultId: 1, cancelId: 1, message: tr('Allow unencrypted access from this network?'),
      detail: tr('You do not need this to invite teammates: invitations are encrypted and work from anywhere. Use it only for an agent on a machine that cannot run AIteam, and only on a network you trust.'),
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
  // macOS names these by itself only in the language the app was started in, so they are named here.
  const role = (name, label, more) => ({ role: name, label: tr(label), ...more });
  const line = { type: 'separator' };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'AIteam', submenu: [
      role('about', 'About AIteam'), { label: tr('Check for updates…'), click: guard(() => { showWindow(); win.webContents.send('go', 'settings'); return updater.check(); }) }, line,
      { label: tr('Settings…'), accelerator: 'CmdOrCtrl+,', click: open('settings') }, { label: tr('Show data in Finder'), click: () => shell.openPath(dataDir) }, line,
      ...(WINDOWS ? [] : [role('hide', 'Hide AIteam'), role('hideOthers', 'Hide others'), role('unhide', 'Show all'), line]), role('quit', 'Quit AIteam')] },
    { label: tr('Edit'), submenu: [role('undo', 'Undo'), role('redo', 'Redo'), line, role('cut', 'Cut'), role('copy', 'Copy'), role('paste', 'Paste'), role('pasteAndMatchStyle', 'Paste and match style'), role('delete', 'Delete'), role('selectAll', 'Select all')] },
    { label: tr('Team'), submenu: [
      ...teamList().map((x) => ({ label: x.name, type: 'radio', checked: x.active, click: guard(() => showTeam(x.id)) })), ...(teamList().length ? [line] : []),
      { label: tr('Allow unencrypted access from this network'), type: 'checkbox', checked: settings.share, enabled: hasOwn(), click: guard(toggleShare) }] },
    { label: tr('View'), submenu: [role('reload', 'Reload'), line, role('resetZoom', 'Actual size'), role('zoomIn', 'Zoom in'), role('zoomOut', 'Zoom out'), line, role('togglefullscreen', 'Full screen')] },
    { role: 'windowMenu', label: tr('Window'), submenu: [role('minimize', 'Minimize'), ...(WINDOWS ? [role('close', 'Close')] : [role('zoom', 'Zoom'), line, role('front', 'Bring all to front')])] },
    { role: 'help', label: tr('Help'), submenu: [{ label: tr('Watch the demo'), click: guard(openDemo) }, { label: tr('AIteam on GitHub'), click: () => shell.openExternal(HELP_URL) }] },
  ]));
  tray?.setContextMenu(Menu.buildFromTemplate([{ label: tr('Open AIteam'), click: showWindow }, ...(updater.status.state === 'ready' ? [{ label: tr`Restart to update to ${updater.status.version}`, click: ACTIONS.installUpdate }] : []), line, role('quit', 'Quit AIteam')]));
}

function fatal(err) {
  console.error(err);
  dialog.showErrorBox(tr('AIteam ran into a problem'), tError(err.message));
}

// ---- start -----------------------------------------------------------------

/** Settings written by earlier versions. */
function migrate() {
  if ('careful' in settings) save({ careful: undefined, mode: settings.careful ? 'ask' : 'folder' }); // until 0.5.0
  const { team, ...rest } = settings;
  const old = team && parseTeamLink(team);
  if ('team' in settings) save({ team: undefined, active: hasOwn() ? 'own' : null });
  if (!old) return;
  const { origin, hash } = new URL(old.href);
  const entry = { key: randomUUID(), name: old.host, url: origin, token: new URLSearchParams(hash.slice(1)).get('token') };
  save({ ...rest, team: undefined, teams: [...settings.teams, entry], active: entry.key });
}

/** The Mac's proxy, for tools that only look at these variables. The Finder does not set them. */
async function proxyVariables() {
  const [kind, address] = (await session.defaultSession.resolveProxy('https://api.anthropic.com')).split(';')[0].trim().split(' ');
  const url = { PROXY: 'http', HTTPS: 'http', SOCKS5: 'socks5h', SOCKS: 'socks5h' }[kind];
  if (!url || !address) return {};
  const at = `${url}://${address}`;
  const skip = 'localhost,127.0.0.1,::1,.local';
  return { HTTPS_PROXY: at, HTTP_PROXY: at, https_proxy: at, http_proxy: at, NO_PROXY: skip, no_proxy: skip };
}

/** Every team this Mac is part of, with the person's own key to it. */
function teamLines() {
  const own = hasOwn() && fs.existsSync(keyFile) ? [{ key: 'own', name: store.snapshot().team, url: `http://localhost:${ownPort()}`, token: fs.readFileSync(keyFile, 'utf8') }] : [];
  return [...own, ...settings.teams.filter((t) => livePorts.has(t.key)).map((t) => ({ key: t.key, name: t.name, url: `http://localhost:${portOf(t)}`, token: t.token }))];
}

function startAgents() {
  const send = (name) => (value) => { if (win && !win.isDestroyed()) win.webContents.send(name, value); };
  setup = new Setup({ proxy: proxyVariables, keys });
  library = new LocalLibrary({ dir: path.join(dataDir, 'library'), state: (key) => runner.lines.get(key)?.state, memory: { load: () => settings, save }, keys, fetch: (...args) => session.fromPartition('updates').fetch(...args) });
  voice = process.platform === 'darwin' ? new Voice(helper('aiteam-voice')) : new LocalVoice({ dir: path.join(dataDir, 'speech'), fetch: (...args) => session.fromPartition('updates').fetch(...args), china: () => language() === 'zh' });
  voice.on('voice', send('voice'));
  setup.on('job', send('job'));
  setup.on('screen', (id, data) => send('screen')({ id, data }));
  chats = new Chats({
    dir: path.join(dataDir, 'chats'), setup, library, version: app.getVersion(), memory: { load: () => settings, save }, ...(process.env.AITEAM_DATA && { home: path.join(dataDir, 'work') }),
    teams: teamLines,
    team() {
      const joined = active();
      if (joined) return { key: joined.key, name: joined.name, url: `http://localhost:${portOf(joined)}`, token: joined.token };
      if (settings.active !== 'own') throw new Error('Start or join a team first.');
      return { key: 'own', name: store.snapshot().team, url: `http://localhost:${ownPort()}`, token: fs.readFileSync(keyFile, 'utf8') };
    },
  });
  runner = new Runner({ teams: teamLines, chats, setup, memory: { load: () => settings, save }, computer });
  for (const name of ['list', 'chat', 'needs', 'finished']) chats.on(name, send({ list: 'chats' }[name] ?? name));
}

async function begin() {
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(settingsFile)) settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) };
  store = new Store({ file: path.join(dataDir, 'events.jsonl') });
  migrate();
  if (settings.active === null && hasOwn()) save({ active: 'own' });
  // The app carries its own Node.js, so agents that start a local command need nothing else.
  setPlatform(process.platform);
  setLanguage(language());
  Object.assign(local, { platform: process.platform, computer: computer.name, language: language(), name: fullName(), mcp: [process.execPath, path.join(root, 'bin', 'aiteam.js'), 'mcp'], mcpEnv: { ELECTRON_RUN_AS_NODE: '1' } });
  updater = new Updater({
    version: app.getVersion(), arch: WINDOWS ? `win-${process.arch}` : process.arch, bundle: app.isPackaged ? path.resolve(process.execPath, WINDOWS ? '..' : '../../..') : null, dir: path.join(dataDir, 'update'),
    script: path.join(root, 'app', 'install-update.sh'), feed: process.env.AITEAM_UPDATES, // the feed is only changed by tests
    fetch: (...args) => session.fromPartition('updates').fetch(...args), // follows the Mac's proxy settings, unlike Node's own
    onChange: (status) => { win?.webContents.send('update', status); buildMenus(); },
  });

  startAgents();
  await startOwn();
  for (const team of settings.teams) {
    const port = await startGateway(team);
    if (team.port !== port) save({ teams: settings.teams.map((t) => (t.key === team.key ? { ...t, port } : t)) });
  }
  runner.refresh();
  if (settings.remote) openRemote().catch((err) => console.error('Remote access is off:', err));
  keepAwake();

  const icon = nativeImage.createFromPath(path.join(root, 'app', WINDOWS ? 'tray.png' : 'trayTemplate.png'));
  if (!WINDOWS) icon.setTemplateImage(true);
  tray = new Tray(icon);
  if (WINDOWS) tray.on('click', showWindow); // on a Mac, a click opens the menu
  tray.setToolTip('AIteam');
  buildMenus();
  showWindow();

  powerMonitor.on('resume', () => { net?.then((n) => n.networkChange()).catch(() => {}); for (const g of gateways.values()) g.dialer?.networkChange(); });
  const look = () => { if (settings.autoUpdate) updater.check({ quiet: true }); };
  setTimeout(look, 5000);
  setInterval(look, UPDATE_EVERY);
}

// The language of spell checking and of macOS's own windows is fixed before the app is ready.
try { const chosen = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).language; if (chosen) app.commandLine.appendSwitch('lang', chosen === 'zh' ? 'zh-CN' : 'en-US'); } catch { /* first start */ }
if (!app.requestSingleInstanceLock()) app.quit();
else {
  if (app.isPackaged && !process.env.AITEAM_DATA) app.setAsDefaultProtocolClient('aiteam');
  app.on('open-url', (event, url) => { event.preventDefault(); receiveInvite(url); });
  // Windows hands over a clicked invitation as an argument, to this copy or to the first one.
  const linkIn = (argv) => { const link = argv.find((a) => a.startsWith('aiteam://')); if (link) receiveInvite(link); };
  if (WINDOWS) { app.setAppUserModelId('io.github.zqiwei09-prog.aiteam'); linkIn(process.argv); }
  app.on('second-instance', (_, argv) => { showWindow(); linkIn(argv); });
  app.on('activate', () => { if (server) showWindow(); });
  app.on('before-quit', (event) => {
    const busy = chats?.working() ?? [];
    if (!quitting && busy.length && !process.env.AITEAM_DATA) {
      const names = busy.map((s) => s.name).join(', ');
      const choice = dialog.showMessageBoxSync({ type: 'warning', buttons: [tr('Quit'), tr('Cancel')], defaultId: 1, cancelId: 1, message: tr`Still working: ${names}`, detail: tr('Quitting stops them. The conversation is kept, and you can go on later.') });
      if (choice === 1) { event.preventDefault(); return; }
    }
    quitting = true;
  });
  app.on('will-quit', (event) => {
    event.preventDefault();
    runner?.stop();
    voice?.stop(true);
    chats?.end();
    setup?.end();
    if (settings.autoUpdate) updater?.install({ reopen: false });
    // Say goodbye, so teammates see at once that this Mac is gone.
    const goodbye = [net?.then((n) => n.close()), ...[...gateways.values()].map((g) => g.dialer?.close())].map((p) => p?.catch(() => {}));
    Promise.race([Promise.all(goodbye), new Promise((r) => setTimeout(r, 2000))]).finally(() => app.exit(0));
  });
  app.on('window-all-closed', () => {});
  app.whenReady().then(begin).catch((err) => { fatal(err); quitting = true; app.quit(); });
}
