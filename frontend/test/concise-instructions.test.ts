// ui-concise-instructions D3, D4: no visible hint past MAX_HINT characters outside hud-info-tip,
// except the texts that must stay in view (each with its reason). A stale allowlist entry fails too.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyAllowlist, lintHints, MAX_HINT, type KeepVisible } from '../scripts/hint-lint';

const root = process.cwd();
const src = join(root, 'src');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const sources = () => walk(src).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
const read = (file: string) => readFileSync(join(root, file), 'utf8');

/**
 * Long texts that stay visible (D3). `includes` is a snippet of the measured text. Add an entry only
 * for one of these reasons; an instruction goes in hud-info-tip instead.
 */
export const KEEP_VISIBLE: readonly KeepVisible[] = [
  // User-gated assistant cards: what only the user's click does.
  { file: 'src/components/hud-assistant.ts', includes: 'You have unsaved edits to this draft', why: 'irreversible' },
  { file: 'src/components/hud-assistant.ts', includes: 'Only your click on', why: 'irreversible' },
  // The assistant's own welcome (its first answer) and its limit.
  { file: 'src/components/hud-assistant.ts', includes: 'Ask about anything in the app', why: 'assistant' },
  { file: 'src/components/hud-assistant.ts', includes: 'I can offer to send, submit, approve or delete', why: 'assistant' },
  { file: 'src/components/hud-assistant.ts', includes: "Today's assistant limit is used up", why: 'error' },
  // Empty states with their call to action.
  { file: 'src/shell/hud-bell.ts', includes: 'No notifications yet', why: 'empty-state' },
  { file: 'src/sources/hud-import-review.ts', includes: 'Nothing in this file matched', why: 'empty-state' },
  { file: 'src/stages/letters/hud-stage-letters.ts', includes: 'No recommenders yet', why: 'empty-state' },
  { file: 'src/stages/outreach/hud-stage-outreach.ts', includes: 'Add a contact, then draft an email', why: 'empty-state' },
  { file: 'src/stages/settings/tab-privacy.ts', includes: 'Nothing recorded yet', why: 'empty-state' },
  { file: 'src/stages/settings/tab-saved.ts', includes: 'No saved searches yet', why: 'empty-state' },
  // The result of an import or a build.
  { file: 'src/sources/hud-import-review.ts', includes: 'Not imported', why: 'status' },
  { file: 'src/sources/hud-import-review.ts', includes: 'left out: we only propose', why: 'status' },
  { file: 'src/stages/resumes/hud-generator.ts', includes: 'Draft: not approved', why: 'status' },
  { file: 'src/stages/resumes/hud-stage-resumes.ts', includes: 'Nothing was shortened or reworded', why: 'status' },
  { file: 'src/stages/settings/tab-preferences.ts', includes: 'rerank requests used', why: 'status' },
  // Already shown only on request (the Keyboard moves toggle).
  { file: 'src/stages/pipeline/hud-stage-pipeline.ts', includes: 'Focus a card, press Space to pick it up', why: 'on-demand' },
  // Read by screen readers only (visually hidden).
  { file: 'src/stages/jobs/hud-stage-jobs.ts', includes: 'In the results, j and k move', why: 'sr-only' },
  // What leaves the computer, shown before the user turns Rank with Claude on.
  { file: 'src/stages/jobs/jobs-offer.ts', includes: 'Sends listing text and a profile summary', why: 'privacy' },
  { file: 'src/stages/settings/tab-preferences.ts', includes: 'What is sent, only while this is on', why: 'privacy' },
  // Errors and conflicts.
  { file: 'src/stages/letters/hud-stage-letters.ts', includes: 'This letter changed since you opened it', why: 'error' },
  // What an irreversible action does, before or after it.
  { file: 'src/stages/resumes/hud-apply-card.ts', includes: 'Check your email or the employer', why: 'irreversible' },
  { file: 'src/stages/settings/tab-privacy.ts', includes: 'A backup is made first. The database', why: 'irreversible' },
  { file: 'src/stages/settings/tab-privacy.ts', includes: 'Everything was deleted', why: 'irreversible' },
  { file: 'src/stages/settings/tab-privacy.ts', includes: 'Keep it if you may want your data back', why: 'irreversible' },
  { file: 'src/stages/settings/tab-privacy.ts', includes: 'Phrase matches', why: 'confirm' },
  { file: 'src/stages/settings/tab-profile.ts', includes: 'needs at least one headline', why: 'irreversible' },
  { file: 'src/stages/settings/tab-profile.ts', includes: 'This is your last summary', why: 'irreversible' },
  // Demo-mode notes in a tutorial.
  { file: 'src/stages/settings/hud-settings-ai.ts', includes: 'In a tutorial nothing is connected', why: 'tutorial' },
  { file: 'src/stages/settings/tab-connections.ts', includes: 'In a tutorial Gmail is never connected', why: 'tutorial' },
  { file: 'src/stages/settings/tab-privacy.ts', includes: 'Tutorial: the demo bundle', why: 'tutorial' },
];

describe('hint lint rules (D4)', () => {
  const long = 'Switched-on feeds are searched with your search words only (nothing else leaves this computer), politely: cached for 10 minutes.';

  it('flags a long hint paragraph and names its line', () => {
    const src = `x;\nhtml\`<section>\n  <p class="hint">${long}</p>\n</section>\`;`;
    const found = lintHints('a.ts', src);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'a.ts', line: 3, where: 'p.hint' });
    expect(found[0]!.length).toBeGreaterThan(MAX_HINT);
  });

  it('passes a short line with the long text in hud-info-tip', () => {
    const inline = `html\`<p class="hint">Feeds get your search words only.<hud-info-tip label="About feeds" text="${long}"></hud-info-tip></p>\``;
    const bound = `html\`<p class="hint">Feeds get your search words only.<hud-info-tip text=\${'${long}'}></hud-info-tip></p>\``;
    expect(lintHints('a.ts', inline)).toEqual([]);
    expect(lintHints('a.ts', bound)).toEqual([]);
  });

  it('counts the longest branch of an expression', () => {
    const src = `html\`<p class="note">\${tut ? 'Demo links.' : '${long}'}</p>\``;
    expect(lintHints('a.ts', src).map((h) => h.where)).toEqual(['p.note']);
  });

  it('looks inside nested templates and plain wrappers', () => {
    const src = `html\`<div class="group">\${on ? html\`<span class="hint">${long}</span>\` : nothing}</div>\``;
    expect(lintHints('a.ts', src).map((h) => h.where)).toEqual(['span.hint']);
  });

  it('flags a long help-text attribute and a help-text slot', () => {
    expect(lintHints('a.ts', `html\`<sl-switch help-text="${long}"></sl-switch>\``).map((h) => h.where)).toEqual(['help-text']);
    expect(lintHints('a.ts', `html\`<sl-switch><div slot="help-text">${long}</div></sl-switch>\``).map((h) => h.where)).toEqual(['div[help-text]']);
  });

  it('ignores classes, ids and short copy', () => {
    expect(lintHints('a.ts', 'html`<p class="hint">Saved as you change it.</p>`')).toEqual([]);
    expect(lintHints('a.ts', 'html`<div class="row">${a ? "a-very-long-class-name-without-any-space-in-it-at-all-which-is-not-copy-but-a-token-x" : ""}</div>`')).toEqual([]);
  });

  it('reports an allowlist entry that matches nothing', () => {
    const found = lintHints('a.ts', `html\`<p>${long}</p>\``);
    const { problems, unused } = applyAllowlist(found, [
      { file: 'a.ts', includes: 'Switched-on feeds', why: 'status' },
      { file: 'a.ts', includes: 'gone', why: 'error' },
    ]);
    expect(problems).toEqual([]);
    expect(unused.map((u) => u.includes)).toEqual(['gone']);
  });
});

describe('frontend/src keeps long instructions behind hud-info-tip', () => {
  const found = sources().flatMap((f) => lintHints(relative(root, f), readFileSync(f, 'utf8')));
  const { problems, unused } = applyAllowlist(found, KEEP_VISIBLE);

  it(`no visible hint past ${MAX_HINT} characters outside the keep-visible list`, () => {
    expect(problems.map((p) => `${p.file}:${p.line} ${p.where} (${p.length}) ${p.text.slice(0, 80)}…`)).toEqual([]);
  });

  it('every keep-visible entry still matches a text', () => {
    expect(unused.map((u) => `${u.file}: ${u.includes}`)).toEqual([]);
  });

  it('the long instructions found by the audit are in a tip, word for word', () => {
    const tipped: [string, string][] = [
      ['src/stages/settings/tab-connections.ts', 'Use a Google <b>app password</b>'],
      ['src/stages/settings/tab-sources.ts', 'Sites whose terms forbid automated access are only ever links.'],
      ['src/stages/settings/tab-learning.ts', 'never changes your profile or resumes.'],
      ['src/stages/settings/tab-preferences.ts', 'If any reason fails, the match-score order stays.'],
      ['src/stages/settings/tab-resume-defaults.ts', 'nothing is shortened or made up.'],
      ['src/stages/settings/tab-privacy.ts', 'It can\'t be edited; it is cleared only by Delete everything.'],
      ['src/stages/letters/hud-stage-letters.ts', 'Signatures are never generated'],
      ['src/stages/jobs/hud-stage-jobs.ts', 'Open “Why this ranks” on a result for details.'],
    ];
    for (const [file, words] of tipped) {
      const text = read(file);
      expect(text, file).toContain('hud-info-tip');
      // The original words are still in the file (in a tip's text), not dropped.
      expect(text.replace(/<\/?b>/g, ''), file).toContain(words.replace(/<\/?b>/g, ''));
    }
  });
});

describe('inside a modal a tip is a disclosure (D2, ui-components D6)', () => {
  const tags = (file: string) => [...read(file).matchAll(/<hud-info-tip\b[^>]*>/g)].map((m) => m[0]);

  it('every tip in a drawer, dialog or the wizard has in-modal', () => {
    for (const file of ['src/shell/hud-onboarding.ts', 'src/tutorials/hud-tutorials-hub.ts', 'src/stages/resumes/hud-generator.ts', 'src/stages/resumes/hud-apply-details.ts']) {
      const t = tags(file);
      expect(t.length, file).toBeGreaterThan(0);
      for (const tag of t) expect(tag, file).toMatch(/\sin-modal\b/);
    }
  });

  it('the shared Preferences form is a disclosure in the Jobs drawer and a tooltip in Settings', () => {
    const t = tags('src/stages/settings/tab-preferences.ts');
    expect(t.length).toBeGreaterThan(0);
    for (const tag of t) expect(tag).toContain('?in-modal=${this.embedded}');
  });

  it('the Jobs drawer, Save this search and the import dialog use in-modal', () => {
    expect(tags('src/stages/jobs/hud-stage-jobs.ts').filter((t) => /\sin-modal\b/.test(t)).length).toBeGreaterThanOrEqual(2);
    expect(tags('src/stages/settings/profile-sources.ts').filter((t) => /\sin-modal\b/.test(t)).length).toBeGreaterThanOrEqual(2);
  });
});
