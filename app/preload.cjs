// The few things the window may ask the Mac app to do. Nothing else is reachable from the page.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const local = JSON.parse(decodeURIComponent(process.argv.find((a) => a.startsWith('--aiteam=')).slice(9)));
const ask = (name) => async (value) => {
  const { ok, result, error } = await ipcRenderer.invoke('aiteam', name, value);
  if (!ok) throw new Error(error);
  return result;
};
const on = (name) => (listener) => { ipcRenderer.on(name, (_, value) => listener(value)); };

contextBridge.exposeInMainWorld('aiteam', {
  local,
  ...Object.fromEntries(['createTeam', 'joinTeam', 'linkComputer', 'addThisComputer', 'switchTeam', 'newTeam', 'leaveTeam', 'teamName', 'badge', 'notify', 'openDemo', 'settings', 'checkForUpdate', 'installUpdate', 'openDownloads',
    'agents', 'installAgent', 'signInAgent', 'cancelSetup', 'setupScreen', 'setupCode', 'retrySetup', 'chats', 'startWork', 'say', 'answerAsk', 'sharing', 'allowJob', 'addFiles', 'pullTask', 'previewShared', 'revealShared', 'stopChat', 'retryChat', 'leaveChat', 'groups', 'options', 'usage', 'adjust', 'defaults', 'setKey', 'pickPlace', 'places', 'setPlaces', 'library', 'findSkills', 'addSkill', 'writeSkill', 'readSkill', 'setSkill', 'setPlugin', 'addDocuments', 'lookAt', 'readAgain',
    'repeats', 'setRepeat', 'dropRepeat', 'voiceLanguages', 'startVoice', 'voiceModel', 'loadVoice', 'cancelVoice', 'stopVoice', 'systemDictation', 'openPrivacy', 'language',
    'pickFiles', 'pickFolder', 'usePicked', 'forgetPicked', 'files', 'previewFile', 'openFile', 'showFolder', 'openLink'].map((n) => [n, ask(n)])),
  onUpdate: on('update'), onTeams: on('teams'), onInvite: on('invite'), onGo: on('go'),
  /** Files dropped or pasted into the window. The page never learns or chooses a path itself. */
  async receive(files) {
    const given = [];
    for (const f of files) {
      const at = webUtils.getPathForFile(f);
      given.push(...(at ? await ask('offerFiles')([at]) : [await ask('keepPasted')({ name: f.name || 'Pasted image.png', bytes: await f.arrayBuffer() })]));
    }
    return given;
  },
  onChats: on('chats'), onChat: on('chat'), onNeeds: on('needs'), onFinished: on('finished'), onJob: on('job'), onScreen: on('screen'), onVoice: on('voice'),
  sound: (bytes) => ipcRenderer.send('sound', bytes),
  type: (id, data) => ipcRenderer.send('type', id, data),
  size: (id, cols, rows) => ipcRenderer.send('size', id, cols, rows),
  ready: () => ipcRenderer.send('ready'),
});
