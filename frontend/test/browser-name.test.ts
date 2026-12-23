// desktop-first-run 3.3 (design D6): auto-apply runs on the detected or chosen Chromium-family
// browser, so the copy names that browser through browserName() and never a fixed brand.
//
// - A lint over frontend/src: the literal "Brave" appears only in the detection list
//   (lib/browser-name.ts), and the wire value you_in_brave only as a quoted value, never as text.
// - browserName() drives the apply card, the Activity dock, the privacy copy and the model copy.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplySnapshot, MissionApply, MissionsDoc } from '../src/api';
import { applyStore } from '../src/lib/apply-store';
import { applyBrowser, browserName, browserWindow, DETECTED_BROWSERS, noteBrowser } from '../src/lib/browser-name';
import { applyBadge, applyStepText } from '../src/shell/activity-model';
import { attemptStateText, chipLabel, claudeStatus, menuAuto, progressSteps, stateLabel } from '../src/stages/resumes/apply-model';
import '../src/stages/resumes/hud-apply-card';
import type { HudApplyCard } from '../src/stages/resumes/hud-apply-card';
import { applyContract } from './apply-contract';
import { ensureSrStatus, settle } from './helpers';

const SRC = join(process.cwd(), 'src');
/** The one file allowed to name brands: the list of browsers detection looks for. */
const DETECTION_LIST = 'src/lib/browser-name.ts';

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** The code without comments (a `//` after a colon, as in a URL, is not a comment). */
export function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

/** Each line of `file` that names Brave in copy, or puts the wire value you_in_brave in text. */
export function brandProblems(file: string, text: string): string[] {
  const out: string[] = [];
  stripComments(text)
    .split('\n')
    .forEach((line, i) => {
      if (file !== DETECTION_LIST && /\bBrave\b/.test(line)) out.push(`${file}:${i + 1}: "Brave" in copy: ${line.trim()}`);
      // you_in_brave only as a whole quoted value ('you_in_brave'), never inside a longer string.
      const loose = line.replace(/(['"`])you_in_brave\1/g, '');
      if (/you_in_brave/.test(loose)) out.push(`${file}:${i + 1}: you_in_brave in text: ${line.trim()}`);
    });
  return out;
}

describe('the brand lint', () => {
  it('flags Brave in copy and you_in_brave in text, and passes comments, quoted wire values and the detection list', () => {
    expect(brandProblems('src/x.ts', "const a = 'Show in Brave';")).toHaveLength(1);
    expect(brandProblems('src/x.ts', 'html`<p>Brave is waiting</p>`')).toHaveLength(1);
    expect(brandProblems('src/x.ts', 'html`<p>Sent: ${by}you_in_brave</p>`')).toHaveLength(1);
    expect(brandProblems('src/x.ts', "// Brave closes here\nconst by = s === 'you_in_brave' ? 1 : 2;")).toEqual([]);
    expect(brandProblems('src/x.ts', "/* the Brave window */ type By = 'app' | 'you_in_brave';")).toEqual([]);
    expect(brandProblems('src/x.ts', "const url = 'https://brave.com'; private closeBrave() {}")).toEqual([]);
    expect(brandProblems(DETECTION_LIST, "export const DETECTED_BROWSERS = ['Brave', 'Chrome'];")).toEqual([]);
  });

  it('no non-test file in frontend/src names Brave outside the detection list', () => {
    const problems = walk(SRC)
      .filter((f) => /\.ts$/.test(f) && !f.endsWith('.test.ts'))
      .flatMap((f) => brandProblems(relative(join(SRC, '..'), f), readFileSync(f, 'utf8')));
    expect(problems).toEqual([]);
  });

  it('the detection list is the four supported browsers, in order', () => {
    expect([...DETECTED_BROWSERS]).toEqual(['Brave', 'Chrome', 'Chromium', 'Edge']);
  });
});

describe('browserName()', () => {
  afterEach(() => applyBrowser.set(null));

  it("names the chosen browser, and 'the browser' until it is known", () => {
    expect(browserName({ name: 'Edge' })).toBe('Edge');
    expect(browserWindow({ name: 'Edge' })).toBe('the Edge window');
    expect(browserName(null)).toBe('the browser');
    expect(browserName({ name: '  ' })).toBe('the browser');
    expect(browserWindow(null)).toBe('the browser window');
  });

  it('reads the shared state by default, which the missions listing fills', () => {
    expect(browserName()).toBe('the browser');
    noteBrowser({ browser: { available: true, reason: null, name: 'Chrome' } } as MissionsDoc);
    expect(browserName()).toBe('Chrome');
    // An older server without the name keeps what is known.
    noteBrowser({ browser: { available: true, reason: null } } as MissionsDoc);
    expect(browserName()).toBe('Chrome');
  });
});

describe('the model copy follows browserName()', () => {
  afterEach(() => applyBrowser.set(null));

  it('names Edge when Edge is chosen, and never Brave', () => {
    applyBrowser.set({ name: 'Edge' });
    const lines = [
      chipLabel({ source: 'browser', status: 'filled' } as never),
      stateLabel('handoff'),
      progressSteps({ state: 'detecting', progress: null } as never)[0]!.name,
      attemptStateText('submitted', 'you_in_brave', null),
      attemptStateText('failed', 'app', 'browser_not_responding'),
      attemptStateText('failed', 'app', 'browser_error'),
      claudeStatus({ claude: { connected: true, asked: 0, failed: true } } as never)!.tip,
    ];
    expect(lines).toEqual([
      'Changed in Edge',
      'waiting for you in Edge',
      'Starting Edge',
      'Sent by you in Edge',
      'Failed: Edge stopped responding',
      'Failed: Edge refused a step',
      'Those fields keep what Bullmastiff found on its own. Fill the rest here or in Edge.',
    ]);
    expect(lines.join(' ')).not.toContain('Brave');
  });

  it("reads 'the browser' while the name is unknown", () => {
    expect(progressSteps({ state: 'detecting', progress: null } as never)[0]!.name).toBe('Starting the browser');
    expect(attemptStateText('submitted', 'you_in_brave', null)).toBe('Sent by you in the browser');
  });

  it('a missing browser says no supported browser was found', () => {
    const m = applyContract<{ missions: MissionApply[] }>('missions.json').missions[0]!;
    const doc = { browser: { available: false, reason: 'x', name: null }, active_session_id: null, missions: [m] } as MissionsDoc;
    const item = menuAuto({ id: m.app_id, status: 'generated' }, m, doc, null);
    expect(item.text).toBe('Auto-apply: no supported browser found');
  });

  it('the Activity dock names the chosen browser', () => {
    applyBrowser.set({ name: 'Edge' });
    const handoff = applyContract<ApplySnapshot>('session-handoff.json');
    expect(applyStepText(handoff)).toBe('Edge is waiting for you.');
    const mine = applyContract<ApplySnapshot>('session-you-in-brave.json');
    expect(applyBadge(mine).text).toBe('Sent in Edge');
    applyBrowser.set(null);
    expect(applyStepText(handoff)).toBe('The browser is waiting for you.');
  });
});

describe('the apply card names the chosen browser', () => {
  class NoES {
    addEventListener(): void {}
    close(): void {}
  }
  let card: HudApplyCard;
  const text = () => card.shadowRoot!.textContent?.replace(/\s+/g, ' ') ?? '';

  beforeEach(() => {
    vi.stubGlobal('EventSource', NoES);
    applyStore.reset();
    ensureSrStatus();
  });
  afterEach(() => {
    applyStore.reset();
    applyBrowser.set(null);
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  async function mount(name: string): Promise<void> {
    applyBrowser.set({ name: 'Edge' });
    applyStore.track(applyContract<ApplySnapshot>(name));
    card = document.createElement('hud-apply-card') as HudApplyCard;
    document.body.append(card);
    await card.updateComplete;
    card.show();
    await settle(card);
  }

  it('progress: "Watch it fill in the Edge window"', async () => {
    await mount('start-response.json');
    expect(text()).toContain('Starting Edge');
    expect(text()).toContain('Watch it fill in the Edge window. Nothing is sent until you press Submit.');
    expect(text()).not.toContain('Brave');
  });

  it('hand-off: "Edge is waiting for you" with Show in Edge', async () => {
    await mount('session-handoff.json');
    expect(text()).toContain("Edge is waiting for you. When you're done there, press Continue.");
    expect(card.shadowRoot!.querySelector('[data-testid="apply-show-browser"]')?.textContent?.trim()).toBe('Show in Edge');
    expect(text()).toContain('Done in the Edge window?');
    expect(text()).not.toContain('Brave');
  });

  it('sent by the user: "You sent it in Edge"', async () => {
    await mount('session-you-in-brave.json');
    expect(text()).toContain('You sent it in Edge');
    expect(text()).not.toContain('Brave');
    expect(text()).not.toContain('you_in_brave');
  });
});
