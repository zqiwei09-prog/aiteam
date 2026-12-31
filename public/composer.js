// The box people write in, for new tasks and running ones. Everything an agent needs is chosen here: files and
// folders, what it may do, which agent and model, a skill, and the voice instead of the keyboard.
import { html, t, useState, useEffect, useRef, native, app, toast, openDialog, isMe, isHere, hereId, placeName, onMac, nameOf, startable, toolOf, outputsOf, Icon, Avatar, IconButton, Menu, MenuGroup, MenuItem, Popover } from './ui.js';
import { getLanguage, tError } from './i18n.js';
import { UsageLine } from './usage.js';

const drafts = new Map(); // what was typed stays while the person looks at something else, and after a restart
const DRAFTS = 'aiteam-drafts';
try { for (const [id, text] of Object.entries(JSON.parse(localStorage.getItem(DRAFTS)) ?? {})) drafts.set(id, { text, files: [], places: [] }); } catch { /* nothing kept */ }
const keepDrafts = () => localStorage.setItem(DRAFTS, JSON.stringify(Object.fromEntries([...drafts].filter(([, d]) => d.text.trim()).slice(-30).map(([id, d]) => [id, d.text]))));
/** Puts words into the box of a conversation, for when the person gets there. */
export const draft = (id, text) => { drafts.set(id, { text, files: [], places: [] }); };
export const isRemote = (id) => String(id).includes('/');
/** Your own agents are known by their tool, wherever they were picked. */
export const local = (id) => (isRemote(id) && isHere(id) ? id.split('/')[1].split('@')[0] : id);
/** Before AIteam has looked which agents are here, only their short names are known. */
export const agentName = (id) => toolOf(local(id))?.name ?? (isRemote(id) || /^[am]\d+$/.test(id) ? nameOf(id) : id[0].toUpperCase() + id.slice(1));

// ---- what an agent may do ----------------------------------------------------

const MODES = {
  folder: ['folder', 'Works in its folder', 'Changes files in the task’s folder by itself. Anything else waits for your OK.'],
  ask: ['hand', 'Asks before changes', 'Every change to a file waits for your OK.'],
  read: ['eye', 'Only reads', 'Looks and answers, but changes nothing.'],
};
export function ModeMenu({ value, onChange }) {
  const [icon, name] = MODES[value] ?? MODES.folder;
  return html`<${Menu} up label=${t`${t(name)}: what agents may do`} trigger=${html`<${Icon} name=${icon} size=${15} /><span class="wide-only">${t(name)}</span>`}>
    ${Object.entries(MODES).map(([k, [i, title, about]]) => html`<button type="button" role="menuitem" class="menu-item tall" key=${k} onClick=${() => onChange(k)}><${Icon} name=${i} /><span><b>${t(title)}</b><small>${t(about)}</small></span>${k === value && html`<${Icon} name="check" />`}</button>`)}<//>`;
}

// ---- which agent, which model ------------------------------------------------

/** Models and effort, as the agent's own program offers them. */
export function ModelChoice({ tool, model, effort, onChange }) {
  const [o, setO] = useState(app.options[tool]);
  useEffect(() => { setO(app.options[tool]); native.options(tool).then((x) => { app.options[tool] = x; setO(x); }, () => {}); }, [tool]);
  if (!o) return html`<p class="soft small">Asking ${agentName(tool)} for its models…</p>`;
  if (!o.models?.length && !o.efforts?.length) return html`<p class="soft small">${agentName(tool)} uses the model that is set in its own settings.</p>`;
  const usual = o.models.find((m) => m.id === o.model)?.name;
  return html`<div class="model-choice">${o.models.length > 0 && html`<label><span>Model</span><select value=${model ?? ''} onChange=${(e) => onChange({ model: e.target.value, effort: effort ?? '' })}><option value="">${usual ? t`Usual (${usual})` : t('Usual')}</option>${o.models.map((m) => html`<option key=${m.id} value=${m.id} title=${m.about}>${m.name}</option>`)}</select></label>`}
    ${o.efforts?.length > 0 && html`<label><span>Thinking</span><select value=${effort ?? ''} onChange=${(e) => onChange({ model: model ?? '', effort: e.target.value })}><option value="">Usual</option>${o.efforts.map((x) => html`<option key=${x.id} value=${x.id}>${t({ off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Very high', max: 'Maximum' }[x.id] ?? x.name)}</option>`)}</select></label>`}</div>`;
}

const Row = ({ id, name, hint, on, many, onClick }) => html`<button type="button" class="menu-item" role=${many ? 'menuitemcheckbox' : 'menuitemradio'} aria-checked=${on} onClick=${onClick}><${Avatar} id=${id} name=${name} size=${22} presence=${false} /><span>${name}</span>${hint && html`<small>${hint}</small>`}${on && html`<${Icon} name="check" />`}</button>`;
/** "claude-opus-5-6" is what a program calls its model; people say Opus 5.6. */
export const modelName = (id = '') => { const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id); return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id; };
const chosenModel = (tool) => { const c = app.defaults.choices[tool]; return app.options[tool]?.models?.find((m) => m.id === c?.model)?.name; };

/** Agents on other computers: the person's own ones, and those that work for everyone on the team. */
const teamAgents = () => startable().filter((w) => !isHere(w.id));
const elsewhere = () => teamAgents().filter((w) => isMe(w.member));
/** The agent to begin with: what the person chose if it is ready, otherwise their own first one, then a team agent. */
export function usable(who) {
  if (who.group ? app.groups.some((g) => g.id === who.group) : !who.tools.length) return who;
  if (native && !app.agents) return who.group ? { group: null, tools: ['claude'] } : who; // still looking
  const one = who.tools?.map(local)[0];
  const fits = one && (isRemote(one) ? teamAgents().some((w) => w.id === one) : native && toolOf(one) && !toolOf(one).needs);
  const next = fits ? one : (native && app.agents.find((a) => !a.needs)?.id) || teamAgents()[0]?.id || (native ? (one && !isRemote(one) ? one : 'claude') : null);
  return { group: null, tools: next ? [next] : [] };
}

/** For a new task: one of the person's own agents, a team agent, or a group. `value` is { tools, group }. */
export function AgentMenu({ value, onChange }) {
  const group = app.groups.find((g) => g.id === value.group);
  const one = value.tools[0];
  const mine = app.agents ?? [];
  const [all, setAll] = useState(false);
  const here = mine.filter((a) => a.needs !== 'install'), missing = mine.filter((a) => a.needs === 'install');
  const row = (a) => html`<${Row} key=${a.id} id=${hereId(a.id)} name=${a.name} hint=${a.needs === 'install' ? t('Not on this Mac') : a.needs ? t('Set up') : ''} on=${!group && one === a.id} onClick=${() => onChange({ group: null, tools: [a.id] })} />`;
  const theirs = teamAgents().filter((w) => !isMe(w.member)), away = elsewhere();
  const name = group?.name ?? (one ? agentName(one) : t('Nobody'));
  const model = one && !group && chosenModel(local(one));
  return html`<${Popover} up align="right" label=${t`${name}: who does it`} trigger=${html`<span class="agent-now">${name}${model && html`<small>${model}</small>`}</span><${Icon} name="chevron-down" size=${13} />`}>${(close) => html`
    ${native && !app.agents ? html`<p class="soft small">Looking for agents…</p>` : html`
      <div role="menu" aria-label="Your agents">${here.map(row)}${(all || (!here.length && !theirs.length) ? missing : missing.filter((a) => a.id === one)).map(row)}
        ${missing.length > 0 && (here.length > 0 || theirs.length > 0) && !all && html`<button type="button" role="menuitem" class="menu-item quiet" onClick=${() => setAll(true)}><${Icon} name="plus" /><span>Add another agent to this Mac…</span></button>`}</div>
      ${native && one && !group && !isRemote(local(one)) && html`<${UsageLine} key=${one} tool=${local(one)} />`}
      ${away.length > 0 && html`<hr /><div role="menu" aria-label="On my other computers"><${MenuGroup} title=${t('On my other computers')}>${away.map((w) => html`<${Row} key=${w.id} id=${w.id} name=${w.name.replace(/^\S+’s | \([^)]*\)$/g, '')} hint=${placeName(w.id)} on=${!group && one === w.id} onClick=${() => onChange({ group: null, tools: [w.id] })} />`)}<//></div>`}
      ${theirs.length > 0 && html`<hr /><div role="menu" aria-label="Team agents"><${MenuGroup} title=${t('Team agents')}>${theirs.map((w) => html`<${Row} key=${w.id} id=${w.id} name=${w.name} on=${!group && one === w.id} onClick=${() => { onChange({ group: null, tools: [w.id] }); }} />`)}<//></div>`}
      ${native && html`<hr /><div role="menu" aria-label="Several together"><${MenuGroup} title=${t('Several together')}>${app.groups.map((g) => html`<${Row} key=${g.id} id=${`${app.state.me}/g`} name=${g.name} hint=${g.members.map((m) => agentName(m.tool)).join(', ')} on=${value.group === g.id} onClick=${() => { onChange({ group: g.id, tools: [] }); close(); }} />`)}
        <button type="button" role="menuitem" class="menu-item quiet" onClick=${() => { close(); openDialog('group'); }}><${Icon} name="plus" /><span>New group…</span></button><//></div>`}
      ${app.state.members.length > 1 && html`<hr /><div role="menu" aria-label="Without an agent"><${Row} id=${app.state.me} name=${t('Nobody, just my team')} on=${!group && !one} onClick=${() => { onChange({ group: null, tools: [] }); close(); }} /></div>`}
      ${native && one && !group && !isRemote(local(one)) && !toolOf(one)?.needs && html`<hr /><${ModelChoice} key=${one} tool=${local(one)} ...${app.defaults.choices[local(one)]} onChange=${async (c) => { app.defaults = await native.defaults({ tool: local(one), ...c }); app.redraw(); }} />`}`}`}<//>`;
}

/** In a conversation: who gets the next message, and who else could join. */
export function RecipientMenu({ b, chats, theirs, chosen, onChange, onAdd }) {
  const all = [...chats.map((c) => [c.id, c.agent, agentName(c.tool), c]), ...theirs.map((id) => [id, id, nameOf(id)])];
  const names = all.filter(([id]) => chosen.includes(id)).map(([, , name]) => name);
  const only = chosen.length === 1 && chats.find((c) => c.id === chosen[0]);
  const others = [...(app.agents ?? []).filter((a) => a.needs !== 'install').map((a) => [a.id, hereId(a.id), a.name, a.needs ? t('Set up') : '']), ...teamAgents().filter((w) => !theirs.includes(w.id)).map((w) => [w.id, w.id, isMe(w.member) ? nameOf(w.id) : w.name, isMe(w.member) ? '' : t('Team agent')])];
  const label = names.length ? names.join(', ') : t('Only my team');
  return html`<${Popover} up align="right" label=${t`${label}: who gets this`} trigger=${html`<span class="agent-now">${label}${only?.answers && html`<small>${modelName(only.answers)}</small>`}</span><${Icon} name="chevron-down" size=${13} />`}>${(close) => html`
    <div role="menu" aria-label="Who gets this message"><${MenuGroup} title=${t('Who gets this message')}>${all.map(([id, who, name]) => html`<${Row} many key=${id} id=${who} name=${name} on=${chosen.includes(id)} onClick=${() => onChange(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id])} />`)}<//></div>
    ${only && html`<hr /><${ModelChoice} key=${only.id} tool=${only.tool} model=${only.model} effort=${only.effort} onChange=${(c) => native.adjust({ chat: only.id, ...c }).catch((err) => toast(err.message))} /><${UsageLine} key=${`u${only.id}`} tool=${only.tool} />`}
    ${others.length > 0 && b.status !== 'done' && html`<hr /><div role="menu" aria-label="Add to this conversation"><${MenuGroup} title=${t('Add to this conversation')}>${others.map(([id, who, name, hint]) => html`<${Row} key=${id} id=${who} name=${name} hint=${hint} onClick=${() => { close(); onAdd(id); }} />`)}<//></div>`}`}<//>`;
}

// ---- speaking ----------------------------------------------------------------

const VOICE_NAMES = { 'zh-CN': ['Chinese (Mandarin)', '普通话'], 'yue-CN': ['Cantonese', '粤语'], 'wuu-CN': ['Shanghainese', '上海话'], 'zh-TW': ['Chinese (Taiwan)', '国语（台湾）'], 'zh-HK': ['Cantonese (Hong Kong)', '粤语（香港）'] };
const voiceName = (id) => { const own = VOICE_NAMES[id]; if (own) return own[getLanguage() === 'zh' ? 1 : 0]; try { return new Intl.DisplayNames([getLanguage()], { type: 'language' }).of(id); } catch { return id; } };
const usualVoice = () => localStorage.getItem('aiteam-voice') ?? (getLanguage() === 'zh' ? 'zh-CN' : 'en-US');
/** Languages people here are likely to speak come first. */
const voiceOrder = (list) => { const first = ['zh-CN', 'en-US', 'yue-CN', 'wuu-CN', 'zh-TW', 'zh-HK', 'en-GB', 'ja-JP', 'ko-KR', 'es-ES', 'fr-FR', 'de-DE']; return [...first.filter((x) => list.some((l) => l.id === x)), ...list.map((l) => l.id).filter((x) => !first.includes(x)).sort((a, b) => voiceName(a).localeCompare(voiceName(b)))]; };

const TROUBLE = {
  'speech-denied': ['AIteam may not use speech recognition yet.', 'speech'], 'microphone-denied': ['AIteam may not use the microphone yet.', 'microphone'], microphone: ['No microphone was found.'],
  language: ['This Mac cannot recognise this language.'], unavailable: ['Speech recognition is not available right now.'],
};

/** Sends the sound of the microphone to the app, and returns how to switch it off again. */
async function openMicrophone() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: false } }); // cleaning the sound costs parts of words
  const sound = new AudioContext({ sampleRate: 16_000 });
  const off = () => { for (const x of stream.getTracks()) x.stop(); sound.close().catch(() => {}); };
  try {
    await sound.audioWorklet.addModule('voice-capture.js');
    const capture = new AudioWorkletNode(sound, 'capture', { numberOfOutputs: 0 });
    capture.port.onmessage = ({ data }) => native.sound(data);
    sound.createMediaStreamSource(stream).connect(capture);
    return off;
  } catch (err) { off(); throw err; }
}

/** Writes along while the person speaks. The words go to the end of what is already in the box. */
function useVoice(getText, setText) {
  const [state, setState] = useState(null); // null, or { language, level, local }
  const [trouble, setTrouble] = useState(null);
  const [load, setLoad] = useState(null); // the recognition that Windows needs is downloaded once: { size, part, error }
  const base = useRef('');
  const mic = useRef(null);
  const quiet = () => { mic.current?.(); mic.current = null; };
  useEffect(() => quiet, []);
  useEffect(() => { if (!state) quiet(); }, [Boolean(state)]);
  useEffect(() => {
    if (!state) return undefined;
    const hear = ({ detail: m }) => {
      if (m.level !== undefined) document.documentElement.style.setProperty('--voice', m.level.toFixed(2));
      if (m.state === 'listening') setState((s) => s && { ...s, ready: true, local: m.local });
      if (m.text !== undefined) setText(base.current && m.text ? `${base.current}${/\s$|[\u2E80-\uFFFF]$/.test(base.current) ? '' : ' '}${m.text}` : base.current + m.text);
      if (m.error) { setTrouble(m.error); setState(null); }
      if (m.final || m.state === 'off') setState(null);
    };
    window.addEventListener('aiteam-voice', hear);
    return () => window.removeEventListener('aiteam-voice', hear);
  }, [Boolean(state)]);
  const start = async (language = usualVoice()) => {
    localStorage.setItem('aiteam-voice', language);
    base.current = getText();
    setTrouble(null);
    setState({ language });
    if (!app.languages.length) app.languages = await native.voiceLanguages();
    try {
      if (!onMac) {
        const { ready, size } = await native.voiceModel();
        if (!ready) { setState(null); setLoad({ size, language }); return; }
        quiet();
        mic.current = await openMicrophone();
      }
      await native.startVoice(language);
    } catch (err) { quiet(); setTrouble({ NotAllowedError: 'microphone-denied', NotFoundError: 'microphone', NotReadableError: 'microphone' }[err.name] ?? 'unavailable'); setState(null); }
  };
  const fetchModel = async () => {
    const { size, language } = load;
    const hear = ({ detail: m }) => { if (m.download !== undefined) setLoad((x) => x && { ...x, part: m.download }); };
    window.addEventListener('aiteam-voice', hear);
    setLoad({ size, language, part: 0 });
    try { await native.loadVoice(); setLoad(null); start(language); } catch (err) { setLoad((x) => x && { size, language, error: tError(err.message) }); } finally { window.removeEventListener('aiteam-voice', hear); }
  };
  const giveUp = () => { native.cancelVoice(); setLoad(null); };
  return { state, trouble, load, fetchModel, giveUp, start, stop: () => { quiet(); native.stopVoice(); }, forget: () => setTrouble(null) };
}

// ---- the box itself ------------------------------------------------------------

const SKILL_WORD = /(^|\s)\/([a-z0-9-]*)$/;
/** Skills people may use here, for the list after "/". */
const skillsHere = () => (app.state.skills ?? []).filter((s) => app.local.skills[s.id] === 'on');
/** "/name" means a skill. Some programs would take a leading slash for a command of their own, so it is spelled out. */
export const spellOut = (text) => text.replace(/(^|\s)\/([a-z0-9-]+)(?=\s|$)/g, (all, before, name) => (skillsHere().some((s) => s.name === name) ? `${before}(use the skill "${name}")` : all));

export function Composer({ id, big, placeholder, onSend, people = [], label, mode, onMode, right, task, lead }) {
  const [text, setTextNow] = useState(drafts.get(id)?.text ?? '');
  const [files, setFiles] = useState(drafts.get(id)?.files ?? []);
  const [places, setPlaces] = useState(drafts.get(id)?.places ?? []);
  const [main, setMain] = useState(null); // a folder of the person's own to work in
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(0);
  const box = useRef();
  const now = useRef(text);
  const setText = (next) => { now.current = next; setTextNow(next); };
  const voice = useVoice(() => now.current, setText);
  const wantsNative = native && !app.state.info.demo;
  useEffect(() => { drafts.set(id, { text, files, places }); const timer = setTimeout(keepDrafts, 400); return () => clearTimeout(timer); }, [id, text, files, places]);
  useEffect(() => { if (matchMedia('(pointer: fine)').matches) box.current?.focus(); }, [id]);
  useEffect(() => { app.write = (words) => { setText(words); box.current?.focus(); }; return () => voice.stop && native?.stopVoice(); }, []);
  useEffect(() => { if (task && wantsNative) native.places(task).then(setPlaces, () => {}); }, [task]);
  const change = (next) => { setPlaces(next); if (task) native.setPlaces({ task, places: next }).catch((err) => toast(err.message)); };
  const add = async (list) => { const more = await list; if (more?.length) setFiles((was) => [...was, ...more]); };
  const addPlace = async () => { const more = await native.pickPlace(); if (more.length) change([...places, ...more.filter((m) => !places.some((p) => p.id === m.id)).map((m) => ({ ...m, write: false }))]); };

  // Lists that open while typing: "@" for people, agents and files, "/" for skills.
  const at = /(?:^|\s)@([^@\n]{0,30})$/.exec(text)?.[1].toLowerCase();
  const slash = SKILL_WORD.exec(text)?.[2];
  const hits = at !== undefined ? [...people, ...(task ? outputsOf(task).map((o) => ({ id: o.id, name: o.name, file: true })) : [])].filter((x) => x.name.toLowerCase().includes(at)).slice(0, 7)
    : slash !== undefined ? skillsHere().filter((s) => s.name.includes(slash) || s.title.toLowerCase().includes(slash)).slice(0, 7).map((s) => ({ id: s.id, name: s.title, about: s.description, skill: s.name })) : [];
  const choose = (x) => { setText(x.skill ? text.replace(SKILL_WORD, `$1/${x.skill} `) : text.replace(/@[^@\n]{0,30}$/, `@${x.name} `)); setPick(0); box.current.focus(); };
  const send = async () => {
    if ((!text.trim() && !files.length) || busy) return;
    if (voice.state) voice.stop();
    setBusy(true);
    try { if (await onSend(text.trim(), files, { places, main }) !== false) { setText(''); setFiles([]); if (!task) setPlaces([]); setMain(null); drafts.delete(id); keepDrafts(); } } finally { setBusy(false); box.current?.focus(); }
  };
  const key = (e) => {
    if (e.isComposing || e.keyCode === 229) return undefined; // choosing Chinese or Japanese characters
    if (hits.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(e.key)) {
      e.preventDefault();
      if (e.key.startsWith('Arrow')) return setPick((pick + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length);
      return choose(hits[pick] ?? hits[0]);
    }
    if (e.key === 'Escape' && voice.state) { e.preventDefault(); voice.stop(); }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    if (wantsNative && e.ctrlKey && e.shiftKey && e.code === 'KeyV') { e.preventDefault(); if (voice.state) voice.stop(); else voice.start(); }
    return undefined;
  };
  const drop = (e) => { e.preventDefault(); setOver(false); if (wantsNative && e.dataTransfer.files.length) add(native.receive([...e.dataTransfer.files])); };
  const paste = (e) => { if (wantsNative && e.clipboardData.files.length) { e.preventDefault(); add(native.receive([...e.clipboardData.files])); } };
  const problem = voice.trouble && (TROUBLE[voice.trouble] ?? TROUBLE.unavailable);
  return html`<div class="writer ${big ? 'big' : ''} ${over ? 'over' : ''} ${voice.state ? 'listening' : ''}" onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${drop}>
    ${hits.length > 0 && html`<div class="mention-list" role="listbox" aria-label=${slash !== undefined ? t('Skills') : t('People, agents and files')}>${hits.map((x, i) => html`<button type="button" role="option" aria-selected=${i === pick} key=${x.id} onClick=${() => choose(x)}>${x.skill ? html`<${Icon} name="graduation-cap" />` : x.file ? html`<${Icon} name="file-text" />` : html`<${Avatar} id=${x.id} size=${22} />`}<span>${x.name}</span>${x.about && html`<small>${x.about}</small>`}</button>`)}</div>`}
    ${(files.length > 0 || places.length > 0 || main) && html`<ul class="attached">${files.map((f) => html`<li key=${f.id}><${Icon} name="file-text" size=${14} /><span>${f.name}</span><button type="button" aria-label="Remove ${f.name}" onClick=${() => setFiles(files.filter((x) => x !== f))}><${Icon} name="x" size=${13} /></button></li>`)}
      ${main && html`<li><${Icon} name="folder-open" size=${14} /><span>${t`Works in ${main}`}</span><button type="button" aria-label="Remove ${main}" onClick=${() => { native.forgetPicked(); setMain(null); }}><${Icon} name="x" size=${13} /></button></li>`}
      ${places.map((p) => html`<li key=${p.id} title=${p.path}><${Icon} name="folder" size=${14} /><${Menu} label=${t`${p.name}: what agents may do here`} trigger=${html`<span>${p.name}</span><small>${p.write ? t('may change') : t('read only')}</small>`}><${MenuItem} icon="eye" checked=${!p.write} onClick=${() => change(places.map((x) => (x === p ? { ...p, write: false } : x)))}>Only read<//><${MenuItem} icon="square-pen" checked=${p.write} onClick=${() => change(places.map((x) => (x === p ? { ...p, write: true } : x)))}>May change files here<//><//><button type="button" aria-label="Remove ${p.name}" onClick=${() => change(places.filter((x) => x !== p))}><${Icon} name="x" size=${13} /></button></li>`)}</ul>`}
    <textarea ref=${box} name="message" rows=${big ? 3 : 1} maxlength="4000" aria-label=${label} placeholder=${voice.state ? t('Speak now…') : placeholder} value=${text} onInput=${(e) => { setText(e.target.value); setPick(0); }} onKeyDown=${key} onPaste=${paste} />
    ${problem && html`<p class="trouble" role="alert"><${Icon} name="circle-alert" size=${15} /><span>${t(problem[0])}</span>${problem[1] && html`<button type="button" class="text-button" onClick=${() => native.openPrivacy(problem[1])}>Open the settings</button>`}${onMac && html`<button type="button" class="text-button" onClick=${() => { voice.forget(); box.current.focus(); native.systemDictation(); }}>Use macOS dictation</button>`}<${IconButton} icon="x" label="Close" onClick=${voice.forget} /></p>`}
    ${voice.load && html`<div class="trouble" role="status">${voice.load.part === undefined ? html`<span>${voice.load.error ?? t`To write down what you say, AIteam downloads its speech recognition once (${Math.round(voice.load.size / 1e6)} MB). It then works without the internet, and what you say stays on this computer.`}</span><button type="button" class="text-button" onClick=${voice.fetchModel}>${voice.load.error ? t('Try again') : t('Download')}</button>`
      : html`<span>${t`Downloading the speech recognition: ${Math.floor(voice.load.part * 100)}%`}</span><progress max="1" value=${voice.load.part} aria-label="Downloading the speech recognition" />`}<button type="button" class="text-button" onClick=${voice.giveUp}>Cancel</button></div>`}
    ${voice.state ? html`<div class="writer-bar" role="status"><i class="voice-dot" /><span>${voice.state.ready ? t('Listening') : t('Starting…')}</span>
        <select aria-label="Language you speak" value=${voice.state.language} onChange=${(e) => { const next = e.target.value; voice.start(next); }}>${voiceOrder(app.languages.length ? app.languages : [{ id: voice.state.language }]).map((l) => html`<option key=${l} value=${l}>${voiceName(l)}</option>`)}</select>
        ${voice.state.ready && html`<small class="soft wide-only">${voice.state.local ? t('Stays on this Mac') : t('Uses Apple’s servers')}</small>`}
        <button type="button" class="button small primary push" onClick=${voice.stop}><span>Done</span></button></div>`
      : html`<div class="writer-bar">
        ${wantsNative && html`<${Menu} up label="Add files, folders or a skill" trigger=${html`<${Icon} name="plus" size=${18} />`}>
          <${MenuItem} icon="paperclip" onClick=${() => add(native.pickFiles())}>Add files…<//><${MenuItem} icon="folder-plus" onClick=${addPlace}>Add a folder to look into…<//>
          ${!task && html`<${MenuItem} icon="folder-open" onClick=${async () => { const f = await native.pickFolder(); if (f) setMain(f); }}>Work in a folder of mine…<//>`}
          ${skillsHere().length > 0 && html`<${MenuItem} icon="graduation-cap" hint="/" onClick=${() => { setText(`${text}${text && !/\s$/.test(text) ? ' ' : ''}/`); box.current.focus(); }}>Use a skill<//>`}
          ${task && html`<${MenuItem} icon="repeat" onClick=${() => openDialog('repeat', { task, text: now.current })}>Repeat this regularly…<//>`}<//>`}
        ${mode && wantsNative && html`<${ModeMenu} value=${mode} onChange=${onMode} />`}${lead}
        <span class="push">${right}</span>
        ${wantsNative && html`<${IconButton} icon="mic" label="Speak (⌃⇧V)" onClick=${() => voice.start()} />`}
        <button type="button" class="send" aria-label="Send" title="Send" disabled=${(!text.trim() && !files.length) || busy} onClick=${send}><${Icon} name="arrow-up" size=${18} /></button></div>`}</div>`;
}

