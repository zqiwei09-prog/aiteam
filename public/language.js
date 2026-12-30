// Which language the app speaks. The Mac app remembers the choice; a browser keeps it for itself.
import { html, t, useState, native, app } from './ui.js';
import { LANGUAGES, getLanguage, setLanguage } from './i18n.js';

const system = () => (/^zh/i.test(navigator.language) ? 'zh' : 'en');
function use(next) {
  setLanguage(next);
  document.documentElement.lang = getLanguage() === 'zh' ? 'zh-CN' : 'en';
}

/** Called once before anything is drawn. */
export function startLanguage(given) {
  use(given ?? native?.local.language ?? localStorage.getItem('aiteam-language') ?? system());
  native?.language().then((l) => { app.language = l.chosen; if (l.now !== getLanguage()) use(l.now); app.redraw(); });
}
/** `next` is "en", "zh" or null for the language of the Mac. */
export async function chooseLanguage(next) {
  app.language = next;
  if (native) use((await native.language(next)).now);
  else { if (next) localStorage.setItem('aiteam-language', next); else localStorage.removeItem('aiteam-language'); use(next ?? system()); }
  app.redraw();
}
export function LanguageSelect() {
  const [chosen, setChosen] = useState(app.language ?? (native ? null : localStorage.getItem('aiteam-language')));
  return html`<select aria-label="Language" value=${chosen ?? ''} onChange=${(e) => { const next = e.target.value || null; setChosen(next); chooseLanguage(next); }}><option value="">${t('Same as this Mac')}</option>${LANGUAGES.map(([id, name]) => html`<option key=${id} value=${id}>${name}</option>`)}</select>`;
}
export const LanguageSwitch = () => html`<div class="language-switch" role="group" aria-label="Language / 语言">${LANGUAGES.map(([id, name]) => html`<button type="button" key=${id} lang=${id} aria-pressed=${getLanguage() === id} onClick=${() => chooseLanguage(id)}>${name}</button>`)}</div>`;
