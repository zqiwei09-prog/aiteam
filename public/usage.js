// How much the agents on this Mac have used. The numbers come from the agents' own programs and stay on this Mac.
import { html, t, plural, useState, useEffect, native, app, ago } from './ui.js';
import { getLanguage } from './i18n.js';

/** The last known numbers at once, and with `fresh` new ones as soon as the programs have answered. */
export function useUsage(fresh = false) {
  const [all, setAll] = useState(app.usage ?? {});
  const [asking, setAsking] = useState(fresh);
  useEffect(() => {
    let on = true;
    const show = (x) => { app.usage = x; if (on) setAll(x); };
    (async () => { try { show(await native.usage({})); if (fresh) show(await native.usage({ fresh: true })); } catch { /* the last numbers stay */ } if (on) setAsking(false); })();
    return () => { on = false; };
  }, []);
  return [all, asking];
}

const windowName = ({ minutes, name }) => {
  const span = minutes === 10_080 ? t('Week') : minutes === 1440 ? t('Day') : minutes >= 40_000 ? t('Month') : minutes >= 60 ? t`${Math.round(minutes / 60)} hours` : t('Plan');
  return name ? `${span}, ${name}` : span;
};
const when = (at) => { const near = at - Date.now() < 20 * 3600_000; return new Date(at).toLocaleString(getLanguage(), near ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' }); };
const short = (n) => new Intl.NumberFormat(getLanguage(), { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const money = (n, unit) => { try { return new Intl.NumberFormat(getLanguage(), { style: 'currency', currency: unit, maximumFractionDigits: n < 0.1 ? 3 : 2 }).format(n); } catch { return `${short(n)} ${unit}`; } };

/** What AIteam itself asked for. A price is shown only where work is paid by use: with a plan it would mean nothing. */
const counted = (u, x) => [plural(x.turns, '{0} answer', '{0} answers'), x.in + x.out > 0 && t`${short(x.in + x.out)} tokens`, x.cost > 0 && (u.byKey || !u.tells) && t`about ${money(x.cost, x.currency)}`].filter(Boolean).join(', ');

const Bar = ({ w }) => html`<div class="limit ${w.used >= 80 ? 'high' : ''}"><span>${windowName(w)}</span><progress max="100" value=${Math.min(100, w.used)} aria-label=${windowName(w)} /><b>${t`${Math.round(w.used)}% used`}</b><small>${w.resets ? t`starts again ${when(w.resets)}` : ''}</small></div>`;

/** Under an agent in the settings. */
export function Usage({ u, asking }) {
  if (!u) return null;
  const { limits, week, today } = u;
  return html`<div class="usage">
    ${limits?.windows.map((w) => html`<${Bar} key=${`${w.minutes}${w.name ?? ''}`} w=${w} />`)}
    ${limits?.windows.length > 0 && Date.now() - limits.at > 300_000 && html`<small>${t`As of ${ago(limits.at)}`}</small>`}
    ${!limits?.windows.length && !u.byKey && u.tells && html`<small>${asking ? t('Asking how much of your plan is used…') : t('It did not say how much of your plan is used.')}</small>`}
    ${week.turns > 0 ? html`<small>${t`In AIteam today: ${counted(u, today)}. Last 7 days: ${counted(u, week)}.`}</small>` : html`<small>Not used in AIteam in the last 7 days.</small>`}</div>`;
}

/** One line where an agent is chosen, so nobody has to look it up. */
export function UsageLine({ tool }) {
  const [all] = useUsage();
  const u = all[tool];
  if (!u) return null;
  if (u.limits?.windows.length) return html`<p class="small usage-line ${u.limits.windows.some((w) => w.used >= 80) ? 'high' : ''}">${u.limits.windows.slice(0, 2).map((w) => `${windowName(w)}: ${t`${Math.round(w.used)}% used`}`).join(' · ')}</p>`;
  return u.today.turns > 0 ? html`<p class="small usage-line">${t`Today: ${counted(u, u.today)}`}</p>` : null;
}
