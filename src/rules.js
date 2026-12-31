// Checks for everything people and agents send in.
export class RuleError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function text(value, name, { max = 1000, required = true } = {}) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s && required) throw new RuleError(`"${name}" is required.`);
  if (s.length > max) throw new RuleError(`"${name}" is ${s.length} characters; the limit is ${max}. Shorten it.`);
  return s;
}

export function list(value, name, max = 30) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new RuleError(`"${name}" must be a list.`);
  if (value.length > max) throw new RuleError(`"${name}" can have at most ${max} entries.`);
  return value;
}

/** What a computer says about itself. */
export const describeComputer = (c) => ({ name: String(c?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Computer', platform: ['darwin', 'win32', 'linux'].includes(c?.platform) ? c.platform : '' });
