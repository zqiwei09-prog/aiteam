// Settings, with what people change most often at the top.
import { html, t, useState, useEffect, native, app, act, toast, openDialog, isMe, hereId, hostedHere, ago, nameOf, toolOf, KINDS, Icon, Avatar, Button, Field } from './ui.js';
import { tError } from './i18n.js';
import { LanguageSelect } from './language.js';
import { SetUp } from './chat.js';
import { Header } from './views.js';
import { ShareMenu } from './work.js';
import { Usage, useUsage } from './usage.js';

const Row = ({ title, text, children, tag = 'div' }) => html`<${tag} class="setting"><div><h3>${title}</h3>${text && html`<p>${text}</p>`}</div>${children}<//>`;

function General() {
  const real = native && !app.state.info.demo;
  return html`<section><h2>General</h2>
    <${Row} title=${t('Language')} text=${t('For the app itself. Agents answer in the language you write in.')}><${LanguageSelect} /><//>
    ${real && html`<${Row} title=${t('What agents may do')} text=${t('For new tasks. You can change it in every conversation.')}><select aria-label="What agents may do" value=${app.defaults.mode} onChange=${async (e) => { app.defaults = await native.defaults({ mode: e.target.value }); app.redraw(); }}><option value="folder">Work in the task’s folder</option><option value="ask">Ask before changes</option><option value="read">Only read</option></select><//>`}</section>`;
}

function AppSettings() {
  const [s, setS] = useState(null);
  useEffect(() => { native.settings().then(setS); }, []);
  if (!s) return null;
  const set = (key) => async (e) => setS(await native.settings({ [key]: e.target.checked }));
  const u = app.update ?? {};
  const status = { checking: t('Checking…'), downloading: t`Downloading ${u.version}…`, ready: t`Version ${u.version} is ready.`, current: t('You have the latest version.'), error: tError(u.message), manual: tError(u.message) }[u.state] ?? '';
  return html`<section><h2>This Mac</h2>
    <${Row} title=${`AIteam ${s.version}`} text=${status}>${u.state === 'ready' ? html`<${Button} kind="primary" onClick=${() => native.installUpdate()}>Restart to update<//>` : u.state === 'manual' ? html`<${Button} icon="download" onClick=${() => native.openDownloads()}>Get it from GitHub<//>` : html`<${Button} icon="refresh-cw" onClick=${() => native.checkForUpdate()} disabled=${['checking', 'downloading'].includes(u.state)}>Check for updates<//>`}<//>
    ${[['autoUpdate', 'Update automatically', 'Downloads new versions from GitHub in the background and installs them when you quit.'], ['openAtLogin', 'Open at login', 'Keeps your team and agents connected after a restart.'],
      ...(s.hosting ? [['keepAwake', 'Keep this Mac awake while hosting', 'Your teammates can only connect while this Mac is awake. Closing the lid still puts it to sleep.']] : [])].map(([key, title, text]) => html`<${Row} tag="label" key=${key} title=${t(title)} text=${t(text)}><input type="checkbox" class="switch" name=${key} checked=${s[key]} onChange=${set(key)} /><//>`)}
  </section>`;
}

function AgentSettings() {
  const [sharing, setSharing] = useState(null);
  const [setting, setSetting] = useState(null); // the agent whose key is being changed
  const [usage, asking] = useUsage(true);
  useEffect(() => { native.sharing({}).then(setSharing); }, []);
  if (!app.agents) return null;
  const forget = async (a) => { try { await native.setKey({ id: a.id, value: '' }); app.agents = await native.agents(); app.redraw(); toast(t('Key removed')); } catch (err) { toast(err.message); } };
  return html`<section><h2>Agents on this Mac</h2><p class="soft">They use your own accounts, so only you can give them work. An agent that runs on an API key can work for the whole team. How much you have used is shown only here, on this Mac. The percentages count everything you do with that account, also outside AIteam.</p>
    <ul class="members">${app.agents.map((a) => html`<li key=${a.id}><span><b>${a.name}</b><small>${a.product}, ${a.maker}${a.key?.saved ? html` · <span>API key saved</span> <button type="button" class="text-button" onClick=${() => forget(a)}>Remove</button>` : ''}</small></span>${a.needs || app.jobs[a.id]?.state === 'running' || setting === a.id ? html`<${SetUp} tool=${a.id} compact />` : app.state.members.length > 1 && sharing ? html`<${ShareMenu} tool=${hereId(a.id)} value=${sharing.share[a.id]} onChange=${async (mode) => setSharing(await native.sharing({ tool: a.id, mode }))} />` : html`<span class="on-mac"><${Icon} name="check" size=${14} /> Ready</span>`}${!a.needs && html`<${Usage} u=${usage[a.id]} asking=${asking} />`}</li>`)}</ul>
    <h2>Groups <span class="push"><${Button} kind="small" icon="plus" onClick=${() => openDialog('group')}>New group<//></span></h2>
    ${app.groups.length ? html`<ul class="members">${app.groups.map((g) => html`<li key=${g.id}><span><b>${g.name}</b><small>${g.members.map((m) => toolOf(m.tool)?.name).join(g.relay ? ' → ' : ' + ')}</small></span><${Button} kind="small" onClick=${() => openDialog('group', { id: g.id })}>Edit<//></li>`)}</ul>` : html`<p class="soft">For example, one agent writes and another one checks.</p>`}
    ${sharing && html`<${Row} tag="label" title=${t('Show the team how agents work')} text=${t('Teammates see the model, the steps and the files of your agents, so they can follow and take over. Turn this off to share only the messages.')}><input type="checkbox" class="switch" name="open" checked=${!sharing.keepPrivate} onChange=${async (e) => setSharing(await native.sharing({ keepPrivate: !e.target.checked }))} /><//>`}
    <p class="soft">Using an agent in another app or on another computer? <button type="button" class="text-button" onClick=${() => openDialog('connect')}>Connect it by hand</button></p></section>`;
}

/** The same person on several computers. There is no account: one computer lets the next one in. */
function Computers() {
  const { computers = [], computer, owner, me } = app.state;
  if (!app.state.computers) return null; // the host has an older version
  const current = computer || 'first';
  const remove = (c) => openDialog('confirm', { title: t`Remove ${c.name || t('your first computer')}?`, action: t('Remove'), text: t('AIteam signs out there at once, and the agents on it stop working for the team. Files that are already on it stay there.'), run: () => act('computer-remove', { id: c.id }) });
  return html`<section><h2>My computers <span class="push"><${Button} kind="small" icon="plus" onClick=${() => openDialog('computer')}>Add another computer<//></span></h2>
    <p class="soft">Use AIteam as the same person on all of them, with the same tasks and the same inbox.</p>
    <ul class="members">${computers.map((c) => html`<li key=${c.id}><span><b>${c.name || t('First computer')}</b><small>${[{ darwin: 'Mac', win32: 'Windows', linux: 'Linux' }[c.platform], c.id === current ? t('this one') : t`since ${ago(c.at)}`, c.id === 'first' && isMe(owner) && t('hosts the team')].filter(Boolean).join(', ')}</small></span>
      ${c.id !== current && !(c.id === 'first' && me === owner) && html`<${Button} kind="small" onClick=${() => remove(c)}>Remove<//>`}</li>`)}</ul></section>`;
}

export function SettingsView() {
  const s = app.state;
  const owner = isMe(s.owner), others = (s.computers?.length ?? 1) > 1;
  const [name, setName] = useState(s.team);
  const save = async (e) => { e.preventDefault(); if (name.trim() && name !== s.team && await act('team', { name })) toast(t('Team name saved')); };
  const real = native && !s.info.demo;
  return html`<${Header} title=${t('Settings')} /><div class="scroll settings"><${General} />
    ${real && html`<${AgentSettings} /><${Computers} />`}
    <section><h2>Team</h2>
      ${owner ? html`<form class="setting" onSubmit=${save}><${Field} label="Team name"><input name="team" value=${name} maxlength="40" autocomplete="off" onInput=${(e) => setName(e.target.value)} /><//><button class="button" type="submit" disabled=${!name.trim() || name === s.team}><span>Save</span></button></form>` : html`<p class="soft">${nameOf(s.owner)} hosts this team. AIteam works while their computer is awake and online.</p>`}
      <ul class="members">${s.members.map((m) => html`<li key=${m.id}><${Avatar} id=${m.id} size=${30} /><span><b>${m.name}</b>${isMe(m.id) ? ` (${t('you')})` : ''}<small>${t(m.id === s.owner ? 'Hosts the team' : 'Can answer, approve and edit')}</small></span>
        ${owner && m.id !== s.owner && html`<${Button} kind="small" onClick=${() => openDialog('confirm', { title: t`Remove ${m.name}?`, text: t`${m.name} and their agents lose access straight away. The invitation link is reset too, so it cannot be used to come back.`, action: t('Remove'), run: async () => (await act('member-remove', { id: m.id })) && act('invite-reset') })}>Remove<//>`}</li>`)}</ul>
      <div class="row"><${Button} icon="user-plus" onClick=${() => openDialog('invite')}>Invite people<//>${real && !hostedHere() && others && html`<${Button} icon="log-out" onClick=${() => openDialog('confirm', { title: t`Sign out of ${s.team} here?`, text: t('You stay on the team with your other computers. To come back here, add this computer again.'), action: t('Sign out here'), run: () => native.leaveTeam() })}>Sign out here<//>`}
        ${real && !owner && !others && html`<${Button} icon="log-out" onClick=${() => openDialog('confirm', { title: t`Leave ${s.team}?`, text: t('This Mac forgets the team. You need a new invitation to come back.'), action: t('Leave team'), run: () => native.leaveTeam() })}>Leave team<//>`}</div>
    </section>
    <section><h2>When agents must ask</h2><p class="soft">Actions that cannot be undone always ask. AIteam cannot stop an agent that skips the question, so keep the permission settings in your agent tool on too.</p>
      ${s.gateKinds.map((k) => html`<label class="setting" key=${k}><div class="kind"><${Icon} name=${KINDS[k][1]} /><h3>${t(KINDS[k][0])}</h3></div><select name=${k} value=${s.policy[k]} onChange=${(e) => act('policy', { kind: k, mode: e.target.value })}><option value="ask">Ask a person</option><option value="auto">Allow if it can be undone</option></select></label>`)}
    </section>
    ${real && html`<${AppSettings} />`}</div>`;
}
