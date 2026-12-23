/**
 * Hint lint (ui-concise-instructions D4): a long instruction belongs in `hud-info-tip` (a tooltip,
 * or a "More info" disclosure inside a modal), with a short visible line. This finds visible copy in
 * `html\`` templates that runs past MAX_HINT characters: every `<p>`, every element with a hint-like
 * class (`hint`, `note`, `field-help`, `wiz-hint`, `intro`, `help`, `muted`, `lead`, `sub`), every
 * `slot="help-text"` element and every `help-text="…"` attribute. A text is its static words plus
 * the longest string or nested template in each `${…}` (so `${tut ? 'demo…' : 'real…'}` counts).
 * Text passed to `<hud-info-tip text=…>` is never counted.
 *
 * Blind spots, on purpose: copy held in a constant (`${INTRO}`) or built in a model file is not
 * seen. Run by Vitest (test/concise-instructions.test.ts) over every file in src/.
 */

export const MAX_HINT = 90;

export interface LongHint {
  file: string;
  line: number;
  /** `p.hint`, `span.note`, `help-text`… */
  where: string;
  length: number;
  /** The measured text, whitespace collapsed. */
  text: string;
}

const HINT_CLASS = /\b(hint|note|field-help|wiz-hint|intro|help|muted|lead|sub)\b/;

/** Every html`…` template body in a source file, with its start offset. */
export function templates(src: string): { body: string; start: number }[] {
  const out: { body: string; start: number }[] = [];
  const re = /\bhtml`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length;
    const end = templateEnd(src, start);
    if (end < 0) continue;
    out.push({ body: src.slice(start, end), start });
  }
  return out;
}

/** The index of the backtick closing a template that starts at `i` (after its opening backtick). */
function templateEnd(s: string, i: number): number {
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') i += 2;
    else if (c === '`') return i;
    else if (c === '$' && s[i + 1] === '{') {
      const e = exprEnd(s, i + 2);
      if (e >= s.length) return -1; // an expression that never closes: no template end
      i = e + 1;
    } else i++;
  }
  return -1;
}

/** The index of the `}` closing an expression that starts at `i` (after `${`). */
function exprEnd(s: string, i: number): number {
  let depth = 1;
  while (i < s.length) {
    const c = s[i];
    if (c === '`') {
      const e = templateEnd(s, i + 1);
      if (e < 0) return s.length; // an unterminated template: stop instead of rescanning from 0
      i = e + 1;
    } else if (c === '/' && s[i + 1] === '/') {
      // A line comment: its quotes and backticks are not code.
      const nl = s.indexOf('\n', i);
      i = nl < 0 ? s.length : nl + 1;
    } else if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      i = end < 0 ? s.length : end + 2;
    } else if (c === "'" || c === '"') {
      const q = c;
      i++;
      while (i < s.length && s[i] !== q) i += s[i] === '\\' ? 2 : 1;
      i++;
    } else if (c === '{') {
      depth++;
      i++;
    } else if (c === '}') {
      if (--depth === 0) return i;
      i++;
    } else i++;
  }
  return s.length;
}

/** Replace each top-level `${…}` with \u0000n\u0000 and return the expressions. */
function hold(body: string): { text: string; exprs: string[] } {
  const exprs: string[] = [];
  let text = '';
  let i = 0;
  while (i < body.length) {
    if (body[i] === '\\') {
      text += body.slice(i, i + 2);
      i += 2;
    } else if (body[i] === '$' && body[i + 1] === '{') {
      const end = exprEnd(body, i + 2);
      exprs.push(body.slice(i + 2, end));
      text += `\u0000${exprs.length - 1}\u0000`;
      i = end + 1;
    } else text += body[i++];
  }
  return { text, exprs };
}

const squash = (s: string) =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/\u0000\d+\u0000/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The longest visible copy an expression can render: a string literal or a nested template's words. */
function longestIn(expr: string): string {
  let best = '';
  const keep = (t: string) => {
    if (t.length > best.length) best = t;
  };
  // Nested templates first (their words, plus their own expressions); then the strings left outside them.
  let outside = '';
  let i = 0;
  while (i < expr.length) {
    const tick = expr.indexOf('`', i);
    if (tick < 0) {
      outside += expr.slice(i);
      break;
    }
    outside += expr.slice(i, tick);
    const end = templateEnd(expr, tick + 1);
    if (end < 0) break;
    keep(measure(expr.slice(tick + 1, end)));
    i = end + 1;
  }
  for (const m of outside.matchAll(/'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"/g)) {
    const t = (m[1] ?? m[2] ?? '').replace(/\\(.)/g, '$1');
    // A string with no space is a class, an id or a token, not copy.
    if (/\s/.test(t)) keep(t.replace(/\s+/g, ' ').trim());
  }
  return best;
}

/** A template fragment's visible words: its static text plus the longest copy in each expression. */
function measure(fragment: string): string {
  const { text, exprs } = hold(fragment);
  const shown = stripTips(text);
  let words = squash(shown);
  let longest = '';
  for (const id of shown.matchAll(/\u0000(\d+)\u0000/g)) {
    const l = longestIn(exprs[Number(id[1])] ?? '');
    if (l.length > longest.length) longest = l;
  }
  if (longest) words = `${words} ${longest}`.trim();
  return words;
}

/** Drop `<hud-info-tip …>` tags (their `text` is the tooltip, not visible copy). */
function stripTips(text: string): string {
  return text.replace(/<hud-info-tip\b[^>]*>(\s*<\/hud-info-tip>)?/g, '');
}

/** Long visible hints in one source file. */
export function lintHints(file: string, src: string, max = MAX_HINT): LongHint[] {
  const out: LongHint[] = [];
  const lineAt = (offset: number) => src.slice(0, offset).split('\n').length;
  for (const t of templates(src)) {
    const { text: held, exprs } = hold(t.body);
    const text = stripTips(held);
    // Offsets in `text` drift from the source once expressions are held; map by the element's
    // opening tag instead (unique enough for a line number).
    const el = /<(p|div|span|small|li)\b([^>]*)>([\s\S]*?)<\/\1>/g;
    let m: RegExpExecArray | null;
    // Every element is looked at, nested ones too (a hint inside a plain <div>); a hint inside one
    // already reported is not reported again.
    let reportedTo = -1;
    while ((m = el.exec(text))) {
      const [all, tag, attrs = '', inner = ''] = m;
      el.lastIndex = m.index + all.indexOf('>') + 1;
      if (m.index < reportedTo) continue;
      const cls = /class="([^"]*)"/.exec(attrs)?.[1] ?? '';
      const helpSlot = /slot="help-text"/.test(attrs);
      if (tag !== 'p' && !HINT_CLASS.test(cls) && !helpSlot) continue;
      // A nested element of the same tag closes early; measure what is there.
      let words = squash(inner);
      let longest = '';
      for (const id of inner.matchAll(/\u0000(\d+)\u0000/g)) {
        const l = longestIn(exprs[Number(id[1])] ?? '');
        if (l.length > longest.length) longest = l;
      }
      if (longest) words = `${words} ${longest}`.trim();
      if (words.length <= max) continue;
      reportedTo = m.index + all.length;
      const open = all.slice(0, all.indexOf('>') + 1).replace(/\u0000\d+\u0000/g, '');
      const at = src.indexOf(open.slice(0, 40), t.start);
      out.push({ file, line: lineAt(at >= 0 ? at : t.start), where: `${tag}${cls ? `.${cls.split(/\s+/).join('.')}` : ''}${helpSlot ? '[help-text]' : ''}`, length: words.length, text: words });
    }
  }
  for (const m of src.matchAll(/\shelp-text="([^"]*)"/g)) {
    const words = (m[1] ?? '').replace(/\$\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
    if (words.length > max) out.push({ file, line: lineAt(m.index ?? 0), where: 'help-text', length: words.length, text: words });
  }
  return out;
}

/** An allowed long text: `file` (relative to frontend/) and a snippet the text contains. */
export interface KeepVisible {
  file: string;
  includes: string;
  /** Why it stays visible (ui-concise-instructions D3). */
  why: 'error' | 'confirm' | 'irreversible' | 'privacy' | 'empty-state' | 'tutorial' | 'assistant' | 'status' | 'sr-only' | 'on-demand';
}

/** The problems left after the keep-visible allowlist, and the allowlist entries that matched nothing. */
export function applyAllowlist(found: LongHint[], allow: readonly KeepVisible[]): { problems: LongHint[]; unused: KeepVisible[] } {
  const used = new Set<KeepVisible>();
  const problems = found.filter((h) => {
    const a = allow.find((x) => x.file === h.file && h.text.includes(x.includes));
    if (a) used.add(a);
    return !a;
  });
  return { problems, unused: allow.filter((a) => !used.has(a)) };
}
