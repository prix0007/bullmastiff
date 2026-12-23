// polish-ui-components G8: sources, onboarding and dialogs. The standard controls (D4, D7, D8,
// D10, D11), one Remove style (p5-18), the import dialog (p5-19, p5-20) and the wizard lows (w2-2..4).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportDoc, Proposal, SourcesDoc } from '../src/api';
import { resetAnnouncements } from '../src/lib/announce';
import { toasts } from '../src/lib/toast';
import { account } from '../src/lib/account';
import { breakable, isTemplateValue } from '../src/sources/basics-model';
import { hasNew } from '../src/sources/import-model';
import { STANDARD_SCOPE, standardSheetText } from '../src/sources/styles';
import { defaultTicks } from '../src/sources/import-model';
import { emptyDraft } from '../src/sources/links-model';
import '../src/sources/hud-import-review';
import '../src/sources/hud-link-fields';
import '../src/sources/hud-resume-drop';
import '../src/stages/settings/profile-sources';
import '../src/shell/hud-onboarding';
import type { HudImportReview } from '../src/sources/hud-import-review';
import type { HudLinkFields } from '../src/sources/hud-link-fields';
import type { HudResumeDrop } from '../src/sources/hud-resume-drop';
import { resetSourcesDraft, type HudProfileSources } from '../src/stages/settings/profile-sources';
import type { HudOnboarding } from '../src/shell/hud-onboarding';
import { sandbox } from '../src/tutorials/sandbox';
import { contract } from './contract';
import { fakeFetch, until } from './fake-fetch';
import { installFakeXhr } from './fake-xhr';
import { ensureSrStatus } from './helpers';

const IMP = 'imp-1765065600000-a1b2c3';
const importDoc = () => contract<ImportDoc>('import-doc.json');
const allSame = (): ImportDoc => {
  const d = importDoc();
  return { ...d, proposals: d.proposals.map((p) => ({ ...p, status: 'same' as const, default_checked: false })) };
};
const tid = <T extends HTMLElement = HTMLElement>(root: ParentNode, id: string) => root.querySelector<T>(`[data-testid="${id}"]`);
const css = readFileSync(join(process.cwd(), 'src/sources/sources.css'), 'utf8');

async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 6; j++) await Promise.resolve();
    await el.updateComplete;
  }
}

beforeEach(() => {
  document.body.innerHTML = '';
  sessionStorage.clear();
  ensureSrStatus();
  resetAnnouncements();
  installFakeXhr();
  toasts.clear();
  resetSourcesDraft();
  account.set(null);
  sandbox.delayMs = 0;
});
afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
});

describe('polish G8: models', () => {
  it('isTemplateValue knows the blank profile placeholders (w2-3), any case and spacing', () => {
    expect(isTemplateValue('Your Name')).toBe(true);
    expect(isTemplateValue(' you@EXAMPLE.com ')).toBe(true);
    expect(isTemplateValue('Your headline')).toBe(true);
    expect(isTemplateValue('Jordan Sample')).toBe(false);
    expect(isTemplateValue('')).toBe(false);
  });

  it('breakable puts break chances after @ / . so an email wraps between its parts (w2-2)', () => {
    const parts = breakable('jordan.sample@example.com');
    const text = parts.map((p) => (typeof p === 'string' ? p : '|')).join('');
    expect(text).toBe('jordan.|sample@|example.|com');
    expect(breakable('Jordan Sample')).toEqual(['Jordan Sample']);
  });

  it('hasNew is false when every proposal is already in the profile', () => {
    expect(hasNew(importDoc().proposals)).toBe(true);
    expect(hasNew(allSame().proposals)).toBe(false);
  });
});

describe('polish G8: the stylesheet', () => {
  it('drops the local sr-only, spinner and chip copies, and the grandfathered breakpoints', () => {
    expect(css).not.toMatch(/^\.sr-only\s*\{/m);
    expect(css).not.toMatch(/@keyframes src-spin/);
    expect(css).not.toMatch(/\.spin\s*[,{]/);
    expect(css).not.toMatch(/\.rd-chip\b|\.wiz-chip\b/);
    expect(css).not.toMatch(/max-width:\s*480px|min-width:\s*1200px/);
    // The dialogs take their surface from dialog.dlg (D8).
    expect(css).not.toMatch(/box-shadow:\s*var\(--elev-3\)/);
  });

  it('the light-DOM roots get the standard controls, forms and dialogs, scoped to the sources hosts', () => {
    const text = standardSheetText();
    expect(STANDARD_SCOPE).toContain('hud-onboarding');
    expect(STANDARD_SCOPE).toContain('hud-profile-sources');
    expect(text.startsWith(`@scope (${STANDARD_SCOPE})`)).toBe(true);
    for (const sel of ['input.check', 'details.disclosure', '.spin', '.field-label', 'dialog.dlg', '.dlg-foot']) expect(text).toContain(sel);
  });
});

describe('polish G8: the import review', () => {
  async function mount(proposals: Proposal[] = importDoc().proposals): Promise<HudImportReview> {
    const el = document.createElement('hud-import-review');
    el.proposals = proposals;
    el.ticked = defaultTicks(proposals);
    document.body.append(el);
    await settle(el);
    return el;
  }

  it('Select all is an sl-checkbox with indeterminate; items are input.check; already-in-profile is a .disclosure', async () => {
    const el = await mount();
    const all = tid(el, 'import-all-roles')!;
    expect(all.tagName).toBe('SL-CHECKBOX');
    expect(tid<HTMLInputElement>(el, 'import-check-p9')!.classList.contains('check')).toBe(true);
    const same = await mount(allSame().proposals);
    expect(tid(same, 'import-section-basics')!.querySelector('details')!.classList.contains('disclosure')).toBe(true);
    same.remove();
    // One of the roles ticked: Select all is indeterminate.
    tid<HTMLInputElement>(el, 'import-check-p9')!.click();
    await settle(el);
    const box = all as HTMLElement & { indeterminate: boolean; checked: boolean };
    expect(box.indeterminate).toBe(true);
    expect(box.checked).toBe(false);
  });

  it('Select all still ticks the whole section (sl-change)', async () => {
    const el = await mount();
    const all = tid(el, 'import-all-roles') as HTMLElement & { checked: boolean };
    all.checked = true;
    all.dispatchEvent(new Event('sl-change', { bubbles: true }));
    await settle(el);
    for (const id of ['p9', 'p10', 'p11']) expect(tid<HTMLInputElement>(el, `import-check-${id}`)!.checked, id).toBe(true);
  });

  it('nothing new: an empty state says so (p5-20)', async () => {
    const el = await mount(allSame().proposals);
    const empty = tid(el, 'import-nothing-new')!;
    expect(empty.textContent).toContain('already in your profile');
  });

  it('"Replaces" is not shown for a blank-profile placeholder (w2-3), and values carry break chances (w2-2)', async () => {
    const el = await mount();
    const html = el.innerHTML;
    expect(el.textContent).not.toContain('Replaces: Your Name');
    expect(el.querySelector('.ir-value wbr')).toBeTruthy();
    expect(html).toBeTruthy();
  });
});

describe('polish G8: one Remove style, the file kind as a tag (p5-18)', () => {
  it('the resume chip: kind in a hud-chip, the name truncates with a tooltip, Remove is ghost with a trash icon', async () => {
    const el = document.createElement('hud-resume-drop') as HudResumeDrop;
    el.importDoc = importDoc();
    document.body.append(el);
    await settle(el);
    const chip = tid(el, 'resume-chip')!;
    expect(chip.querySelector('hud-chip')?.textContent?.trim()).toBe('PDF');
    // D6 (merge): the drop zone also sits in the wizard, a modal: a plain title, not sl-tooltip.
    expect(chip.querySelector('.rd-name')?.getAttribute('title')).toBeTruthy();
    const remove = tid(el, 'resume-remove')!;
    expect(remove.classList.contains('ghost')).toBe(true);
    expect(remove.querySelector('sl-icon')?.getAttribute('name')).toBe('trash3');
  });

  it('the other-link Remove matches it; the fields use the shared .field look', async () => {
    const el = document.createElement('hud-link-fields') as HudLinkFields;
    el.value = { ...emptyDraft(), other: [{ label: 'Blog', url: 'https://blog.example.com' }] };
    document.body.append(el);
    await settle(el);
    const remove = tid(el, 'src-other-remove-0')!;
    expect(remove.classList.contains('ghost')).toBe(true);
    expect(remove.classList.contains('danger')).toBe(true); // button-intents: a red ghost, as every Remove
    expect(remove.querySelector('sl-icon')?.getAttribute('name')).toBe('trash3');
    const github = tid(el, 'src-github')!;
    expect(github.closest('.field')).toBeTruthy();
    expect(el.querySelector(`label[for="${github.id}"]`)!.classList.contains('field-label')).toBe(true);
  });
});

describe('polish G8: the import dialog (p5-19, p5-20)', () => {
  let el: HudProfileSources;
  async function mount(doc: () => unknown = importDoc): Promise<void> {
    fakeFetch({
      'GET /api/profile/sources': () => contract<SourcesDoc>('sources-doc.json'),
      [`GET /api/profile/imports/${IMP}`]: doc,
    });
    el = document.createElement('hud-profile-sources');
    el.active = true;
    document.body.append(el);
    await until(() => expect(tid(el, 'src-portfolio')).toBeTruthy());
  }

  it('is a dialog.dlg with the shared head, an icon-only Close with a tooltip, and the shared footer', async () => {
    await mount();
    tid<HTMLButtonElement>(el, `sources-review-${IMP}`)!.click();
    await until(() => expect(tid(el, 'import-apply')).toBeTruthy());
    const d = el.querySelector('dialog')!;
    expect(d.classList.contains('dlg')).toBe(true);
    expect(d.querySelector('.dlg-head .dlg-title')?.id).toBe('ps-import-title');
    const close = tid(el, 'import-close')!;
    expect(close.classList.contains('icon-only')).toBe(true);
    expect(close.classList.contains('dlg-close')).toBe(true);
    expect(close.getAttribute('aria-label')).toBe('Close Choose what to add');
    // D6 (merge): no sl-tooltip inside a modal (it eats Esc): a plain title.
    expect(close.closest('sl-tooltip')).toBeNull();
    expect(close.getAttribute('title')).toBe('Close');
    expect(d.querySelector('.dlg-body')).toBeTruthy();
    expect(tid(el, 'import-apply')!.closest('.dlg-foot')).toBeTruthy();
  });

  it('nothing new: no Add to profile; Close is the one primary', async () => {
    await mount(allSame);
    tid<HTMLButtonElement>(el, `sources-review-${IMP}`)!.click();
    await until(() => expect(tid(el, 'import-done')).toBeTruthy());
    expect(tid(el, 'import-apply')).toBeNull();
    const foot = el.querySelector('.dlg-foot')!;
    expect(foot.querySelectorAll('.btn.primary')).toHaveLength(1);
    expect(tid(el, 'import-done')!.classList.contains('primary')).toBe(true);
    tid<HTMLButtonElement>(el, 'import-done')!.click();
    await until(() => expect(tid(el, 'import-dialog')).toBeNull());
  });

  it('stored files show the kind as a tag and truncate long names with a tooltip', async () => {
    await mount();
    const row = tid(el, 'sources-files')!.querySelector('.ps-file')!;
    expect(row.querySelector('hud-chip')?.textContent?.trim()).toBe('PDF');
    // no-hidden-text D1: the shared hud-clamp (hover title and a focus tooltip once cut), with the
    // full name in the DOM for a screen reader.
    const name = row.querySelector('hud-clamp.ps-file-name');
    expect(name).toBeTruthy();
    expect(name?.textContent?.trim()).toBe('demo-resume.pdf');
  });
});

describe('polish G8: the wizard', () => {
  let wiz: HudOnboarding;
  async function open(mode: 'first-run' | 'replay' = 'first-run'): Promise<void> {
    fakeFetch({ 'GET /api/profile/sources': () => contract<SourcesDoc>('sources-doc.json') });
    wiz = document.createElement('hud-onboarding');
    wiz.suggested = { name: 'Your Name', email: 'you@example.com' };
    document.body.append(wiz);
    if (mode === 'replay') sandbox.start();
    await wiz.show({ mode });
    await settle(wiz);
    // desktop-first-run: a new install opens on Welcome; Get started leads to About you.
    tid<HTMLButtonElement>(wiz, 'onboard-start')?.click();
    await settle(wiz);
  }

  it('is a dialog.dlg with the shared head and footer', async () => {
    await open();
    const d = wiz.querySelector('dialog')!;
    expect(d.classList.contains('dlg')).toBe(true);
    expect(d.querySelector('.dlg-head')).toBeTruthy();
    expect(d.querySelector('.dlg-body')).toBeTruthy();
    expect(d.querySelector('.dlg-foot [data-testid="onboard-save"]')).toBeTruthy();
    const name = tid(wiz, 'onboard-name')!;
    expect(name.closest('.field')).toBeTruthy();
  });

  it('template values are not values (w2-3), nor placeholders (desktop-first-run 8.1)', async () => {
    await open();
    const name = tid<HTMLInputElement>(wiz, 'onboard-name')!;
    const email = tid<HTMLInputElement>(wiz, 'onboard-email')!;
    expect(name.value).toBe('');
    expect(name.hasAttribute('placeholder')).toBe(false);
    expect(email.value).toBe('');
    expect(email.hasAttribute('placeholder')).toBe(false);
  });

  it('replay: the demo tag is a hud-chip and Close is icon-only with a tooltip', async () => {
    await open('replay');
    const chip = tid(wiz, 'onboard-demo-chip')!;
    expect(chip.tagName).toBe('HUD-CHIP');
    expect(chip.textContent?.trim()).toBe('Tutorial · demo data');
    const close = tid(wiz, 'onboard-close')!;
    expect(close.classList.contains('icon-only')).toBe(true);
    expect(close.classList.contains('dlg-close')).toBe(true);
    // D6 (merge): no sl-tooltip inside a modal (it eats Esc): a plain title.
    expect(close.closest('sl-tooltip')).toBeNull();
    expect(close.getAttribute('title')).toBeTruthy();
  });
});

// ------------------------------------------------------------------ the p7 wizard and dialogs audit

describe('polish G8 p7: the modal and confirm standards', () => {
  // The polish merge moved the modal standard into the shared dialogStyles and controlStyles, which
  // reach these hosts through the scoped standard sheet: no local copy in sources.css.
  it('the dialogs take the modal standard: fs-lg sentence-case title, radius-lg, 44px close at 390, one footer height, a fixed wizard height', () => {
    const shared = standardSheetText();
    expect(shared).toMatch(/\.dlg-title\s*\{[^}]*font-size:\s*var\(--fs-lg\)[^}]*text-transform:\s*none/);
    expect(shared).toMatch(/dialog\.dlg\s*\{[^}]*border-radius:\s*var\(--radius-lg\)/);
    // p7-6: every footer button the same height.
    expect(css).toMatch(/\.wiz-foot \.btn,\s*\n\.ps-dialog \.dlg-foot \.btn\s*\{[^}]*min-height:\s*var\(--ctl-lg\)/);
    // p7-10: the wizard keeps one block size between steps.
    expect(css).toMatch(/dialog\.dlg\.wiz\s*\{[^}]*block-size:/);
    // p7-15: 44px close targets at 390.
    expect(shared).toMatch(/\.btn\.dlg-close\s*\{[^}]*min-width:\s*var\(--target-touch\)/);
    // p7-11: the zone loses its dashed frame once a file is in.
    expect(css).toMatch(/\.rd-zone\.has-file\s*\{/);
    // p7-12: the value column is the wider one.
    expect(css).toMatch(/\.ir-item\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*3fr\)\s*minmax\(0,\s*2fr\)/);
    // p7-5: an Other links row lines up at the top, so an error does not push it out of line.
    expect(css).toMatch(/\.src-other-row\s*\{[^}]*align-items:\s*start/);
  });

  it('the import Close names the dialog (aria-label "Close <title>")', async () => {
    fakeFetch({ 'GET /api/profile/sources': () => contract<SourcesDoc>('sources-doc.json') });
    const el = document.createElement('hud-profile-sources') as HudProfileSources;
    el.active = true;
    document.body.append(el);
    await until(() => expect(tid(el, 'sources-import')).toBeTruthy());
    tid<HTMLButtonElement>(el, 'sources-import')!.click();
    await until(() => expect(tid(el, 'import-close')).toBeTruthy());
    expect(tid(el, 'import-close')!.getAttribute('aria-label')).toBe('Close Import from resume');
  });

  it('the wizard Skip confirm: the question, Keep (ghost), then the filled danger action last (p7 confirm standard); step 2 headings share one style; Step N of 3 sits on the dots row', async () => {
    fakeFetch({ 'PUT /api/account': (b) => ({ ok: true, account: { ...(b as object), tour_done: false } }), 'GET /api/profile/sources': () => contract<SourcesDoc>('sources-doc.json') });
    const wiz = document.createElement('hud-onboarding') as HudOnboarding;
    document.body.append(wiz);
    await wiz.show();
    await settle(wiz);
    tid<HTMLButtonElement>(wiz, 'onboard-start')?.click();
    await settle(wiz);
    const type = async (id: string, v: string) => {
      const i = tid<HTMLInputElement>(wiz, id)!;
      i.value = v;
      i.dispatchEvent(new Event('input', { bubbles: true }));
      await wiz.updateComplete;
    };
    await type('onboard-name', 'Test User');
    await type('onboard-email', 'test.user@example.com');
    tid<HTMLButtonElement>(wiz, 'onboard-save')!.click();
    await until(() => expect(tid(wiz, 'onboard-skip')).toBeTruthy());
    await settle(wiz);
    // p7-14: the count is in the progress row.
    expect(wiz.querySelector('.wiz-progress [data-testid="onboard-steps"]')).toBeTruthy();
    expect(wiz.querySelector('.wiz-progress .wiz-count')).toBeTruthy();
    // p7-13: "Resume file" is a section title like "Links".
    expect(wiz.querySelector('hud-resume-drop .rd-label')!.classList.contains('wiz-section-title')).toBe(true);
    await settle(wiz);
    await type('src-github', 'https://github.com/demo-jordan-sample');
    tid<HTMLButtonElement>(wiz, 'onboard-skip')!.click();
    await until(() => expect(tid(wiz, 'onboard-skip-ask')).toBeTruthy());
    const row = tid(wiz, 'onboard-skip-ask')!.querySelector('.row')!;
    const buttons = [...row.querySelectorAll('button')];
    expect(buttons.map((b) => b.dataset.testid)).toEqual(['onboard-skip-keep', 'onboard-skip-confirm']);
    expect(buttons[0]!.classList.contains('ghost')).toBe(true);
    expect(buttons[1]!.classList.contains('danger')).toBe(true);
    expect(buttons[1]!.classList.contains('solid')).toBe(true);
  });
});

describe('polish G8 p7-9: hud-drawer footer slot', () => {
  it('a slot="footer" renders in a sticky footer; without one the footer is hidden', async () => {
    await import('../src/components/hud-drawer');
    const d = document.createElement('hud-drawer');
    d.label = 'Preferences';
    document.body.append(d);
    await d.updateComplete;
    const foot = d.shadowRoot!.querySelector<HTMLElement>('footer.foot')!;
    expect(foot).toBeTruthy();
    expect(foot.querySelector('slot[name="footer"]')).toBeTruthy();
    expect(foot.hidden).toBe(true);
    const b = document.createElement('button');
    b.slot = 'footer';
    b.textContent = 'Save';
    d.append(b);
    foot.querySelector('slot')!.dispatchEvent(new Event('slotchange'));
    await d.updateComplete;
    expect(foot.hidden).toBe(false);
  });
});
