// The few things the window may ask the Mac app to do. Nothing else is reachable from the page.
const { contextBridge, ipcRenderer } = require('electron');

const local = JSON.parse(decodeURIComponent(process.argv.find((a) => a.startsWith('--aiteam=')).slice(9)));
const ask = (name) => async (value) => {
  const { ok, result, error } = await ipcRenderer.invoke('aiteam', name, value);
  if (!ok) throw new Error(error);
  return result;
};
const on = (name) => (listener) => { ipcRenderer.on(name, (_, value) => listener(value)); };

contextBridge.exposeInMainWorld('aiteam', {
  local,
  ...Object.fromEntries(['createTeam', 'joinTeam', 'switchTeam', 'newTeam', 'leaveTeam', 'teamName', 'badge', 'notify', 'openDemo', 'settings', 'checkForUpdate', 'installUpdate', 'openDownloads',
    'tools', 'sessions', 'folders', 'pickFolder', 'startSession', 'reopenSession', 'attachSession', 'sendTask', 'stopSession', 'closeSession', 'sessionChanges', 'installTool', 'openTerminal', 'showFolder', 'openLink'].map((n) => [n, ask(n)])),
  onUpdate: on('update'), onTeams: on('teams'), onInvite: on('invite'), onGo: on('go'),
  onSessions: on('sessions'), onOutput: on('output'), onInstalled: on('installed'), onTurn: on('turn'),
  type: (id, data) => ipcRenderer.send('type', id, data),
  size: (id, cols, rows) => ipcRenderer.send('size', id, cols, rows),
  ready: () => ipcRenderer.send('ready'),
});
