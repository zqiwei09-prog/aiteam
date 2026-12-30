// Finds the sentences people can see in the source, for the test that every one of them has a translation.
/** Reads JavaScript far enough to find its strings and templates. */
export function scan(source) {
  const strings = [], templates = [];
  const open = []; // which brackets we are in: true for those of t(…)
  let i = 0;
  const before = () => source.slice(0, i).trimEnd();
  function template(tag) {
    const at = i, parts = [''];
    i += 1;
    while (i < source.length && source[i] !== '`') {
      if (source[i] === '\\') { parts[parts.length - 1] += JSON.parse(`"${{ n: '\\n', t: '\\t', '`': '`', $: '$', '\\': '\\\\' }[source[i + 1]] ?? source[i + 1]}"`); i += 2; } else if (source[i] === '$' && source[i + 1] === '{') { i += 2; code('}'); i += 1; parts.push(''); } else { parts[parts.length - 1] += source[i]; i += 1; }
    }
    i += 1;
    templates.push({ tag, parts, at });
  }
  function code(end) {
    let depth = 0;
    while (i < source.length) {
      const c = source[i];
      if (c === end && depth === 0) return;
      if (c === '{') depth += 1;
      if (c === '}') depth -= 1;
      if (c === '/' && source[i + 1] === '/') { while (i < source.length && source[i] !== '\n') i += 1; continue; }
      if (c === '/' && source[i + 1] === '*') { i = source.indexOf('*/', i) + 2; continue; }
      if (c === '/' && /(^|[(,=:[!&|?{};\n]|=>|\breturn)$/.test(before())) { let set = false; for (i += 1; source[i] !== '/' || set; i += 1) { if (source[i] === '\\') i += 1; else if (source[i] === '[') set = true; else if (source[i] === ']') set = false; } i += 1; continue; }
      if (c === "'" || c === '"') {
        const was = before(), at = i;
        let text = '';
        for (i += 1; source[i] !== c; i += 1) { if (source[i] === '\\') { i += 1; text += { n: '\n', t: '\t' }[source[i]] ?? source[i]; } else text += source[i]; }
        i += 1;
        strings.push({ text, before: was.slice(-40), shown: Boolean(open.at(-1)) && !/(===|!==|\[)$/.test(was), at });
        continue;
      }
      if (c === '(') open.push(/\b(t|tr|plural)$/.test(source.slice(0, i)));
      if (c === ')') open.pop();
      if (c === '`') { template(/(\w+)$/.exec(source.slice(0, i))?.[1] ?? ''); continue; }
      i += 1;
    }
  }
  code('');
  return { strings, templates };
}
export const keyOf = (parts) => parts.reduce((all, p, n) => all + (n ? `{${n - 1}}` : '') + p);
/** Words a person reads, as opposed to names, class names and addresses. */
export const isProse = (s) => (/\{\d\}/.test(s) ? /[a-z]{2}/.test(s.replace(/\{\d\}/g, '')) : /^[A-Z“][^A-Z_]*[a-z]{2}|^[A-Z“\d][^_<>{}=]*\s[a-z]{2}|^[a-z][\w’]*,? [a-z ]*[a-z]/.test(s)) && !/^(https?:|[\w-]+\/|M\d|[A-Z][A-Z_]+$)/.test(s);
