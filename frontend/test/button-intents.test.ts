import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { controlStyles } from '../src/components/styles';

// button-intents: every action says what kind of action it is by colour, with its icon and label
// as the meaning that never depends on colour. Intents: primary (the main neutral action, amber),
// danger (red), success (green), warning (orange), info (blue), ai (violet: "this calls Claude").
// Each has an outline form (`btn <intent>`), a solid form (`btn <intent> solid`) and a ghost form
// (`btn ghost <intent>`).

const SRC = join(process.cwd(), 'src');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const all = walk(SRC)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');
const css = (controlStyles as unknown as { cssText: string }).cssText;
const tokens = read('design/tokens.css');

const token = (name: string): string => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(tokens);
  if (!m) throw new Error(`--${name} is not a hex colour in tokens.css`);
  return m[1]!.toLowerCase();
};
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** CIE76 distance in Lab: how different two colours look. */
const lab = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r! + 0.3576 * g! + 0.1805 * b!) / 0.95047);
  const y = f(0.2126 * r! + 0.7152 * g! + 0.0722 * b!);
  const z = f((0.0193 * r! + 0.1192 * g! + 0.9505 * b!) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
const deltaE = (a: string, b: string) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]!));

const INTENTS = { danger: 'bad', success: 'ok', warning: 'warn', info: 'info', ai: 'ai' } as const;

/** The opening tag (or busyButton options) that carries `data-testid="id"` (or `testid: 'id'`). */
function control(id: string): string {
  // The occurrence inside an opening tag (not a selector like focusSoon('[data-testid="x"]')).
  for (let at = all.indexOf(`data-testid="${id}"`); at >= 0; at = all.indexOf(`data-testid="${id}"`, at + 1)) {
    const start = all.lastIndexOf('<', at);
    const head = all.slice(start, at);
    if (/^<(button|a|sl-[a-z-]+)\s/.test(head) && !head.includes('>')) return all.slice(start, all.indexOf('>', at) + 1);
  }
  const opt = all.indexOf(`testid: '${id}'`);
  if (opt >= 0) return all.slice(all.lastIndexOf('{', opt), all.indexOf('}', opt) + 1);
  throw new Error(`${id} not found`);
}

describe('intent tokens', () => {
  it('info and ai are new tokens, with -rgb forms and an ink for their solid form', () => {
    for (const t of ['info', 'ai']) {
      expect(tokens).toMatch(new RegExp(`--${t}:\\s*#`));
      expect(tokens).toMatch(new RegExp(`--${t}-rgb:\\s*\\d+ \\d+ \\d+;`));
    }
    expect(tokens).toMatch(/--intent-ink:\s*#/);
  });

  it('warning is no longer the primary amber, and every intent looks different from the others', () => {
    const c = { primary: token('accent'), success: token('ok'), danger: token('bad'), warning: token('warn'), info: token('info'), ai: token('ai') };
    expect(c.warning).not.toBe(c.primary);
    const names = Object.keys(c) as Array<keyof typeof c>;
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) expect(deltaE(c[names[i]!], c[names[j]!]), `${names[i]} vs ${names[j]}`).toBeGreaterThanOrEqual(20);
  });

  it('WCAG AA: each intent as text on the page, the panel and the raised panel, and the ink on each solid fill', () => {
    const ink = token('intent-ink');
    for (const t of ['accent', 'ok', 'bad', 'warn', 'info', 'ai']) {
      for (const bg of ['bg', 'panel', 'panel-3']) expect(contrast(token(t), token(bg)), `${t} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, token(t)), `ink on ${t}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('intent variants in the shared control styles', () => {
  for (const [variant, t] of Object.entries(INTENTS)) {
    it(`${variant}: outline, solid and ghost forms in var(--${t}), with hover and active`, () => {
      expect(css).toMatch(new RegExp(`\\.btn\\.${variant}\\s*\\{[^}]*color:\\s*var\\(--${t}\\)`));
      expect(css).toMatch(new RegExp(`\\.btn\\.${variant}\\.solid[^{]*\\{[^}]*background:\\s*var\\(--${t}\\)`));
      expect(css).toMatch(new RegExp(`\\.btn\\.ghost\\.${variant}\\s*\\{[^}]*border-color:\\s*transparent`));
      expect(css).toMatch(new RegExp(`\\.btn\\.${variant}:hover`));
      expect(css).toMatch(new RegExp(`\\.btn\\.${variant}:active`));
    });
  }

  it('light-DOM controls (the shell) get the same intents, in a layer after the shell', () => {
    const base = read('design/base.css');
    expect(base).toMatch(/@layer tokens, base, shell, intents;/);
    for (const [variant, t] of Object.entries(INTENTS)) expect(base).toMatch(new RegExp(`\\.btn\\.${variant}\\.solid[^{]*\\{[^}]*background:\\s*var\\(--${t}\\)`));
  });

  it('a disabled solid intent is not a call to action, and a destructive menu item is red', () => {
    expect(css).toMatch(/\.btn\.solid:disabled[^{]*\{[^}]*background:\s*transparent/);
    expect(css).toMatch(/sl-menu-item\.danger::part\(label\)[^{]*\{[^}]*color:\s*var\(--bad\)/);
  });

  it('the kit page shows every intent in every form and state', () => {
    const kit = read('kit/kit-page.ts');
    expect(kit).toContain('data-testid="kit-intents"');
    for (const v of Object.keys(INTENTS)) for (const form of [`btn ${v}`, `btn ${v} solid`, `btn ghost ${v}`]) expect(kit, form).toContain(`class="${form}`);
  });

  it('docs/design/ui-components.md has the intents table', () => {
    const doc = readFileSync(join(process.cwd(), '..', 'docs/design/ui-components.md'), 'utf8');
    expect(doc).toMatch(/## Button intents/);
    for (const t of ['--bad', '--ok', '--warn', '--info', '--ai', '--accent']) expect(doc).toContain(`\`${t}\``);
  });
});

describe('intents applied across the app', () => {
  it('danger: Delete at rest is a red ghost, armed it is solid red; Disconnect, Delete everything and Apply again', () => {
    expect(read('components/hud-confirm-delete.ts')).toMatch(/const look = this\.armed \? 'danger solid armed' : this\.variant === 'outline' \? 'danger' : 'ghost danger';/);
    expect(control('gmail-disconnect')).toMatch(/class="btn sm danger/);
    expect(control('delete-open')).toMatch(/\bdanger\b/);
    expect(control('apply-reapply-confirm')).toMatch(/class="btn danger solid"/);
  });

  it('success: Approve (letters, documents, cover letter in auto-apply), Accept and Accept all, Submit application, Mark as applied', () => {
    expect(control('letter-approve-confirm')).toMatch(/variant: 'success solid'/);
    expect(control('gen-approve')).toMatch(/class="btn success"/);
    expect(control('apply-approve-confirm')).toMatch(/\bsuccess solid\b/);
    expect(control('assistant-accept-all')).toMatch(/class="btn sm success"/);
    expect(control('apply-submit')).toMatch(/\bsuccess solid\b/);
    expect(control('apply-mark-applied')).toMatch(/class="btn success solid"/);
  });

  it("an assistant card's Accept is success, and danger when the card removes something", () => {
    expect(control('assistant-accept')).toMatch(/class="btn sm \$\{c\.destructive \? 'danger' : 'success'\}"/);
  });

  it('warning: replacing an edited document', () => {
    expect(control('gen-replace-yes')).toMatch(/class="btn warning solid"/);
  });

  it('info: Show me, Learn this, Why this ranks, Open listing, and the regions notice', () => {
    expect(control('coach-show')).toMatch(/class="btn sm info solid lead"/);
    expect(control('coach-inline-show')).toMatch(/class="btn sm info solid lead"/);
    expect(read('tutorials/hud-learn-this.ts')).toMatch(/class="btn[^"]*\bghost info\b[^"]*"[\s\S]{0,400}Learn this/);
    expect(control('job-why-toggle')).toMatch(/class="btn sm ghost info"/);
    // UX review: Go to item stays neutral beside the card's coloured Accept (one coloured action per row).
    expect(control('assistant-goto')).toMatch(/class="btn sm ghost"/);
    expect(read('stages/jobs/hud-stage-jobs.ts')).toMatch(/<a class="btn sm ghost info" href=\$\{l\.url/);
    expect(read('stages/resumes/hud-apply-details.ts')).toMatch(/<a class="btn ghost info" href=\$\{d\.listing_url\}/);
    expect(read('stages/jobs/hud-stage-jobs.ts')).toMatch(/class="hint info regions-hint" data-testid="jobs-regions-notice"/);
  });

  it('ai: the Assistant button, Send and the suggestions, Rank with Claude, Rank more, the ranking offer and Generate', () => {
    expect(control('assistant-toggle')).toMatch(/class="btn ghost sm ai assistant-toggle"/);
    expect(read('components/hud-assistant.ts')).toMatch(/class="btn ai solid" data-testid="assistant-send"/);
    expect(read('components/hud-assistant.ts')).toMatch(/\.suggest \{[^}]*var\(--ai/);
    expect(control('jobs-rank-with-claude')).toMatch(/class="btn sm ai"/);
    expect(control('jobs-rank-more')).toMatch(/class="btn sm ai"/);
    expect(control('jobs-rerank-offer-on')).toMatch(/class="btn sm ai solid"/);
    expect(control('gen-start')).toMatch(/class="btn ai solid"/);
  });

  it('neutral stays neutral: Cancel in a confirm is a ghost and comes first', () => {
    const del = read('components/hud-confirm-delete.ts');
    expect(del).toMatch(/class="btn ghost \$\{this\.size\} cancel"/);
    expect(control('apply-reapply-cancel')).toMatch(/class="btn ghost"/);
    expect(control('gen-approve-cancel')).toMatch(/class="btn ghost"/);
  });
});
