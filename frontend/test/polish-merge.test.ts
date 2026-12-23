// polish-ui-components, merge step: the cross-owner items G1-G9 listed (needs_other_owner) and the
// shared rules they asked G0 for. Each describe names the group that raised it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { controlStyles, dialogStyles } from '../src/components/styles';
import { slPartStyles } from '../src/components/sl-parts';
import { deep, fakeFetch, until } from './fake-fetch';
import { mount, settle } from './helpers';
import '../src/components/hud-state';
import type { HudState } from '../src/components/hud-state';
import '../src/components/hud-confirm-delete';
import type { HudConfirmDelete } from '../src/components/hud-confirm-delete';
import '../src/stages/jobs/jobs-prefs';
import type { HudJobsPrefs } from '../src/stages/jobs/jobs-prefs';
import type { Prefs } from '../src/stages/settings/prefs-model';
import { labelVariant } from '../src/stages/inbox/logic';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
/** The body of the first rule whose selector list contains `sel` (exactly, as one selector). */
const rule = (cssText: string, sel: string): string => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[},;\\s])${esc}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'm').exec(cssText);
  return m ? m[1]! : '';
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('sl-parts (G6, G7): the Shoelace rules every shadow root needs', () => {
  const parts = slPartStyles.cssText;
  it('a switch row and a select field are at least --target-min tall (24px targets)', () => {
    expect(rule(parts, 'sl-switch::part(base)')).toMatch(/min-height:\s*var\(--target-min\)/);
    expect(rule(parts, 'sl-select::part(display-input)')).toMatch(/min-height:\s*var\(--target-min\)/);
  });
  it('an invalid select has the error border', () => {
    expect(rule(parts, "sl-select[aria-invalid='true']::part(combobox)")).toMatch(/border-color:\s*var\(--bad\)/);
  });
  it('sl-dialog: one width, a right-aligned footer with a gap, and the sentence-case title of the modal standard', () => {
    expect(rule(parts, 'sl-dialog')).toMatch(/--width:\s*var\(--dialog-w\)/);
    const foot = rule(parts, 'sl-dialog::part(footer)');
    expect(foot).toMatch(/display:\s*flex/);
    expect(foot).toMatch(/gap:\s*var\(--sp-2\)/);
    const title = rule(parts, 'sl-dialog::part(title)');
    expect(title).toMatch(/font-size:\s*var\(--fs-lg\)/);
    expect(title).toMatch(/text-transform:\s*none/);
  });
  it('the local copies are gone (tab-kit, settings-styles, the Privacy delete dialog)', () => {
    const kit = read('src/stages/settings/tab-kit.ts');
    expect(kit).not.toContain('sl-switch::part(base)');
    expect(kit).not.toContain('sl-select::part(display-input)');
    const settings = read('src/stages/settings/settings-styles.ts');
    expect(settings).not.toContain('sl-switch::part(base)');
    expect(settings).not.toContain("sl-select[aria-invalid='true']::part(combobox)");
    const privacy = read('src/stages/settings/tab-privacy.ts');
    expect(privacy).not.toMatch(/#delete-dialog\s*\{[^}]*--width/);
    expect(privacy).not.toMatch(/#delete-dialog::part\(footer\)\s*\{[^}]*display:\s*flex/);
  });
});

describe('the modal standard in dialogStyles (G8 p7, G2)', () => {
  const d = dialogStyles.cssText;
  it('radius-lg, a padded head with a divider, a sentence-case fs-lg title', () => {
    expect(rule(d, 'dialog.dlg')).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    const head = rule(d, '.dlg-head');
    expect(head).toMatch(/padding:\s*var\(--sp-4\)\s*;/);
    expect(head).toMatch(/border-bottom:\s*var\(--border\)/);
    const title = rule(d, '.dlg-title');
    expect(title).toMatch(/font-size:\s*var\(--fs-lg\)/);
    expect(title).toMatch(/font-weight:\s*var\(--fw-strong\)/);
    expect(title).toMatch(/text-transform:\s*none/);
    expect(title).not.toContain('--track-caps');
  });
  it('sources.css no longer restates it', () => {
    const css = read('src/sources/sources.css');
    expect(css).not.toMatch(/\.dlg-title\s*\{[^}]*font-size:\s*var\(--fs-lg\)/);
    expect(css).not.toMatch(/\.dlg-head\s*\{[^}]*border-bottom/);
    expect(css).not.toMatch(/dialog\.dlg\.(?:wiz|ps-dialog)[^{]*\{[^}]*border-radius:\s*var\(--radius-lg\)/);
    expect(css).not.toMatch(/\.dlg-close\s*\{[^}]*44px/);
  });
});

describe('shared controls (G8, G5, G7)', () => {
  const c = controlStyles.cssText;
  it('.btn.danger.solid: the filled destructive action of a confirm', () => {
    const solid = rule(c, '.btn.danger.solid');
    expect(solid).toMatch(/background:\s*var\(--bad\)/);
    expect(solid).toMatch(/color:\s*var\(--bad-ink\)/);
    expect(read('src/sources/sources.css')).not.toMatch(/\.btn\.danger\.solid\s*\{/);
  });
  it('one 44px rule for icon-only close buttons on a phone (dialogs, drawers, the dock, toasts)', () => {
    expect(read('src/design/tokens.css')).toMatch(/--target-touch:\s*44px/);
    const m = /@media \(max-width: 599px\)\s*\{([\s\S]*?)\n  \}/.exec(c.slice(c.indexOf('.btn.icon-only.close')  - 200));
    expect(m, 'a 599px block holding the close rule').not.toBeNull();
    const body = rule(m![1]!, '.btn.icon-only.close');
    expect(body).toMatch(/width:\s*var\(--target-touch\)/);
    expect(body).toMatch(/min-height:\s*var\(--target-touch\)/);
    expect(m![1]).toContain('.btn.dlg-close');
    // The drawer's close takes the shared rule (class "close") instead of its own copy.
    const drawer = read('src/components/hud-drawer.ts');
    expect(drawer).toMatch(/class="btn ghost sm icon-only close"/);
    expect(drawer).not.toContain('44px');
  });
});

describe('hud-state compact (G4 p3-15)', () => {
  it('one row: the message, then the action inline; no heading box when there is no heading', async () => {
    const el = await mount<HudState>('<hud-state compact message="No replies yet."><a slot="action" class="btn sm" href="#x">Go</a></hud-state>');
    const box = el.shadowRoot!.querySelector<HTMLElement>('.box')!;
    expect(box.classList.contains('compact')).toBe(true);
    expect(el.shadowRoot!.querySelector('h3')).toBeNull();
    expect(box.querySelector('p')!.textContent).toBe('No replies yet.');
    expect(el.hasAttribute('compact')).toBe(true);
    const css = (el.constructor as typeof HudState).styles;
    const text = (Array.isArray(css) ? css : [css]).map((s) => (s as { cssText: string }).cssText).join('\n');
    expect(rule(text, '.box.compact')).toMatch(/display:\s*flex/);
  });
  it('uses the shared .spin (no local keyframes)', () => {
    expect(read('src/components/hud-state.ts')).not.toContain('@keyframes');
  });
  it('the Inbox empty rows are compact hud-states', () => {
    const inbox = read('src/stages/inbox/hud-stage-inbox.ts');
    expect(inbox).toMatch(/<hud-state\s+class="empty-row"\s+compact/);
    expect(inbox).not.toMatch(/<div class="empty-row">/);
  });
});

describe('outreach-styles legacy (G5, G4): Inbox on panelStyles and sl-badge', () => {
  it('.panel and .pill are gone from outreach-styles', () => {
    const css = read('src/components/outreach-styles.ts');
    expect(css).not.toMatch(/^\s*\.panel\s*\{/m);
    expect(css).not.toMatch(/^\s*\.pill\b/m);
  });
  it('a sentiment label badge takes its tone: interview and positive success, rejection danger, the rest neutral', () => {
    expect(['interview', 'positive', 'rejection', 'neutral', 'auto_reply', 'other'].map(labelVariant)).toEqual(['success', 'success', 'danger', 'neutral', 'neutral', 'neutral']);
  });
  it('the Inbox sentiment labels are sl-badges and its panels use panelStyles', () => {
    const inbox = read('src/stages/inbox/hud-stage-inbox.ts');
    expect(inbox).not.toContain('class="pill');
    expect(inbox).toMatch(/<sl-badge class="sent-label/);
    expect(inbox).toContain('panelStyles');
    expect(inbox).toMatch(/class="panel-title" id="h-replies"/);
  });
});

describe('settings-styles legacy (G6, G7): the custom switch is retired', () => {
  it('no .switch-row or .switch-track', () => {
    const css = read('src/stages/settings/settings-styles.ts');
    expect(css).not.toContain('.switch-row');
    expect(css).not.toContain('.switch-track');
  });
});

describe('hud-confirm-delete armed-change (G7, G5)', () => {
  it('fires armed-change on arm and on cancel; hud-saved-row listens instead of reading the shadow DOM', async () => {
    const el = await mount<HudConfirmDelete>('<hud-confirm-delete item="x"></hud-confirm-delete>');
    const seen: boolean[] = [];
    el.addEventListener('armed-change', (e) => seen.push((e as CustomEvent<{ armed: boolean }>).detail.armed));
    el.shadowRoot!.querySelector<HTMLButtonElement>('button[part="button"]')!.click();
    await settle(el);
    el.shadowRoot!.querySelector<HTMLButtonElement>('button.cancel')!.click();
    await settle(el);
    expect(seen).toEqual([true, false]);
    const saved = read('src/stages/settings/tab-saved.ts');
    expect(saved).not.toContain('shadowRoot');
    expect(saved).toContain('@armed-change');
  });
  it('fires armed-change false when it disarms on its own', async () => {
    vi.useFakeTimers();
    try {
      const el = await mount<HudConfirmDelete>('<hud-confirm-delete item="x"></hud-confirm-delete>');
      const seen: boolean[] = [];
      el.addEventListener('armed-change', (e) => seen.push((e as CustomEvent<{ armed: boolean }>).detail.armed));
      el.shadowRoot!.querySelector<HTMLButtonElement>('button[part="button"]')!.click();
      await el.updateComplete;
      vi.advanceTimersByTime(8_100);
      await el.updateComplete;
      expect(seen).toEqual([true, false]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Jobs Preferences drawer footer (G2, G6): the form on externalBar, the bar in the drawer footer', () => {
  const saved: Prefs = {
    remote_ok: true,
    remote_only: false,
    locations: [],
    seniority_min: null,
    seniority_max: null,
    exclude_title_words: [],
    exclude_companies: [],
    salary_floor: null,
    weights: { skill_coverage: 0.5 },
  };

  it('hud-jobs-prefs renders the form with external-bar (no .prefs-bar) and exposes save, discard and the state', async () => {
    fakeFetch({ 'GET /api/preferences': () => ({ preferences: saved, saved: true, defaults: saved, levels: ['junior'], currencies: ['USD'] }) });
    const el = document.createElement('hud-jobs-prefs') as HudJobsPrefs;
    (el as unknown as { restore: unknown }).restore = { draft: { ...saved, exclude_title_words: ['intern'] }, salaryRaw: '' };
    document.body.append(el);
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="prefs-titles"]')).not.toBeNull());
    expect(deep(el.shadowRoot!, '.prefs-bar')).toBeNull();
    expect(deep(el.shadowRoot!, '[data-testid="prefs-save"]')).toBeNull();
    expect(el.dirty).toBe(true);
    expect(el.stateText).toBe('Unsaved changes');
    expect(el.saving).toBe(false);
    el.discard();
    await until(() => expect(el.dirty).toBe(false));
    expect(typeof el.save).toBe('function');
  });

  it('the Jobs stage puts Save, Discard and the state in the drawer footer slot, keeping their test ids', () => {
    const jobs = read('src/stages/jobs/hud-stage-jobs.ts');
    expect(jobs).toMatch(/slot="footer"/);
    for (const id of ['prefs-save', 'prefs-discard', 'prefs-state']) expect(jobs).toContain(`data-testid="${id}"`);
    expect(jobs).toContain('@prefs-state=');
  });
});

describe('Jobs rerank note (G2, optional)', () => {
  it('"Raise the daily limit in Preferences" opens the Preferences drawer instead of leaving Jobs', () => {
    const jobs = read('src/stages/jobs/hud-stage-jobs.ts');
    expect(jobs).not.toContain('<a href="#settings-preferences">Raise the daily limit');
    expect(jobs).toMatch(/data-testid="jobs-rerank-limit"[^>]*aria-haspopup="dialog"[^>]*@click=\$\{\(e: Event\) => void this\.openPrefs\(e\)\}/);
  });
});

describe('G3 cross-owner items', () => {
  it('stage-styles has no .spinner or local keyframes (the shared .spin)', () => {
    const css = read('src/components/stage-styles.ts');
    expect(css).not.toContain('.spinner');
    expect(css).not.toContain('@keyframes');
  });

  it('the icon-only mission Delete has no title= (hud-confirm-delete shows its own tooltip)', () => {
    const src = read('src/stages/resumes/hud-stage-resumes.ts');
    expect(src).not.toMatch(/<hud-confirm-delete[^>]*icon-only[^>]*title=/);
  });

  it('resumes-pdf Show me at 390: pressing the More trigger then picks Full screen', async () => {
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    try {
      const { openFullScreen } = await import('../src/tutorials/catalogue/resumes/steps');
      const picked: string[] = [];
      document.body.innerHTML = `<button data-testid="preview-more" data-tutorial="resumes-fullscreen">More</button>`;
      const trigger = document.querySelector('button')!;
      trigger.addEventListener('click', () => {
        const item = document.createElement('sl-menu-item');
        item.setAttribute('data-testid', 'fullscreen-btn');
        item.addEventListener('click', () => picked.push('full'));
        document.body.append(item);
      });
      await openFullScreen();
      expect(picked).toEqual(['full']);

      // At desktop the anchor is the Full screen button itself: one press.
      picked.length = 0;
      document.body.innerHTML = `<button data-testid="fullscreen-btn" data-tutorial="resumes-fullscreen">Full screen</button>`;
      document.querySelector('button')!.addEventListener('click', () => picked.push('button'));
      await openFullScreen();
      expect(picked).toEqual(['button']);
    } finally {
      rects.mockRestore();
    }
  });
});

describe('polish merge (F): cross-owner Show me', () => {
  it('resumes-generators Regenerate Show me below 600px: press the More trigger, then pick Regenerate in it', async () => {
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    try {
      const { resumesGenerators } = await import('../src/tutorials/catalogue/resumes/resumes-generators');
      const step = resumesGenerators.steps.find((s) => s.id === 'regenerate') as { showMe?: () => Promise<void> };
      const picked: string[] = [];
      // Narrow: the generator's footer folds Regenerate into its More menu (data-tutorial sits on the trigger).
      document.body.innerHTML = `<button data-testid="gen-foot-more" data-tutorial="gen-regenerate">More</button>`;
      document.querySelector('button')!.addEventListener('click', () => {
        const item = document.createElement('sl-menu-item');
        item.setAttribute('data-testid', 'gen-regenerate');
        item.addEventListener('click', () => picked.push('menu'));
        document.body.append(item);
      });
      await step.showMe!();
      expect(picked).toEqual(['menu']);

      // Desktop: the anchor is the Regenerate button itself, one press.
      picked.length = 0;
      document.body.innerHTML = `<button data-testid="gen-regenerate" data-tutorial="gen-regenerate">Regenerate</button>`;
      document.querySelector('button')!.addEventListener('click', () => picked.push('button'));
      await step.showMe!();
      expect(picked).toEqual(['button']);
    } finally {
      rects.mockRestore();
    }
  });
});

describe('polish merge (F): sl-select reopen race', () => {
  it('a stale close that ends after a reopen does not hide the open list (and the reverse)', async () => {
    const { patchSelectReopenRace } = await import('../src/components/sl-select-race');
    // A stand-in for Shoelace's handleOpenChange: the close branch hides the list when its animation ends.
    const proto = {
      open: false,
      listbox: { hidden: true } as HTMLElement,
      popup: { active: false },
      async handleOpenChange(this: { open: boolean; listbox: HTMLElement; popup: { active: boolean } }) {
        const opening = this.open;
        if (opening) {
          this.listbox.hidden = false;
          this.popup.active = true;
        }
        await new Promise((r) => setTimeout(r, opening ? 5 : 20));
        if (!opening) {
          this.listbox.hidden = true;
          this.popup.active = false;
        }
      },
    };
    patchSelectReopenRace(proto);
    proto.open = true;
    await proto.handleOpenChange();
    proto.open = false;
    const closing = proto.handleOpenChange();
    proto.open = true;
    await proto.handleOpenChange();
    await closing;
    expect([proto.listbox.hidden, proto.popup.active]).toEqual([false, true]);
  });
});

describe('integrate-v3: sl-select focuses no option once it has closed', () => {
  // Root cause of polish-g3's status-select flake, polish-g6's "focus returns to the select" and
  // polish-merge-f's "Esc then ArrowDown at once": opening queues setCurrentOption (on a frame),
  // which focuses the current option. An Esc or Enter before that frame closes the list first;
  // the late focus then lands on a hidden option, the next key reaches no handler, and focus
  // drops to the page.
  type Opt = { current: boolean; tabIndex: number; focus(): void };
  const make = () => {
    const focused: string[] = [];
    const opts: Opt[] = ['a', 'b'].map((n) => ({ current: false, tabIndex: -1, focus: () => void focused.push(n) }));
    const [a, b] = opts as [Opt, Opt];
    const proto = {
      open: true,
      currentOption: null as Opt | null,
      getAllOptions: () => opts,
      setCurrentOption(this: { getAllOptions(): Opt[]; currentOption: Opt | null }, option: Opt | null) {
        this.getAllOptions().forEach((el) => {
          el.current = false;
          el.tabIndex = -1;
        });
        if (option) {
          this.currentOption = option;
          option.current = true;
          option.tabIndex = 0;
          option.focus();
        }
      },
    };
    return { proto, a, b, focused };
  };

  it('a late setCurrentOption on a closed select marks the option current without focusing it', async () => {
    const { patchSelectLateFocus } = await import('../src/components/sl-select-race');
    const { proto, a, b, focused } = make();
    patchSelectLateFocus(proto);
    proto.open = false;
    proto.setCurrentOption(b);
    expect(focused).toEqual([]);
    expect([proto.currentOption, b.current, b.tabIndex, a.tabIndex]).toEqual([b, true, 0, -1]);
  });

  it('an open select still moves focus to the current option', async () => {
    const { patchSelectLateFocus } = await import('../src/components/sl-select-race');
    const { proto, a, focused } = make();
    patchSelectLateFocus(proto);
    proto.setCurrentOption(a);
    expect(focused).toEqual(['a']);
  });
});

describe('integrate-v3: a dialog closed during its open animation takes no focus', () => {
  // Root cause of polish-merge-f's "Delete everything: closing the dialog gives focus back to its
  // opener only when focus was lost": Shoelace focuses the dialog's autofocus field (or its panel) on
  // the frame after the open animation, even when hide() came first. The late focus pulled focus
  // into the closing dialog, so at sl-after-hide focus looked lost and went to the opener.
  const fire = (open: boolean, shadow = false) => {
    const dlg = Object.assign(document.createElement('div'), { open });
    const host = document.createElement('div');
    if (shadow) host.attachShadow({ mode: 'open' }).append(dlg);
    document.body.append(shadow ? host : dlg);
    const e = new CustomEvent('sl-initial-focus', { bubbles: true, composed: true, cancelable: true });
    dlg.dispatchEvent(e);
    dlg.remove();
    host.remove();
    return e.defaultPrevented;
  };

  it('cancels sl-initial-focus on a dialog that is no longer open, and leaves an open one alone', async () => {
    await import('../src/components/sl-dialog-race');
    expect(fire(false)).toBe(true);
    expect(fire(true)).toBe(false);
    // Inside a stage's shadow root, where the document sees the stage as the target.
    expect(fire(false, true)).toBe(true);
    expect(fire(true, true)).toBe(false);
  });
});
