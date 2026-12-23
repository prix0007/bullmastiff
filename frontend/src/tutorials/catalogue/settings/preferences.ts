import { deepFind } from '../../../lib/bridge';
import type { TutorialDef } from '../../types';
import { another, onTab, press, sel, typeAndEnter, typeInto, waitFor } from './helpers';

/**
 * Pick another option of an sl-select, as a learner's pick does: the value, then `sl-input` and
 * `sl-change` (the step's input wait hears `sl-input`, conditions.ts).
 */
async function pickOption(target: string, pick: (options: string[], current: string) => string | undefined): Promise<void> {
  const el = await waitFor<HTMLElement & { value: string }>(sel(target));
  if (!el) throw new Error(`${target} did not appear`);
  const value = pick([...el.querySelectorAll<HTMLElement & { value: string }>('sl-option')].map((o) => o.value), el.value);
  if (value === undefined) return;
  el.value = value;
  // What a real pick fires, in order (the tutorial waits hear sl-input; no stage relay since the merge).
  el.dispatchEvent(new CustomEvent('sl-input', { bubbles: true, composed: true }));
  el.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
}

const onPrefs = onTab('preferences', 'prefs-save');

/**
 * Settings → Preferences (T2c): a hard filter, the seniority, the salary floor, a weight, the rerank
 * daily limit, then Save and Discard. The form shows your real preferences; the save is a demo
 * answer, so `GET /api/preferences` is unchanged after, and the form reloads them when it ends.
 */
export const settingsPreferences: TutorialDef = {
  id: 'settings-preferences',
  title: 'Settings → Preferences',
  area: 'settings-preferences',
  summary: 'Set a hard filter, seniority, salary floor and a weight, read the rerank limit, Save and Discard.',
  minutes: 3,
  entry: { stage: 'settings', sub: 'preferences' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'remote',
      target: 'prefs-remote',
      instruction: 'Choose where you can work',
      detail: 'A hard filter: Jobs hides a listing that breaks it, says why, and lets you show it anyway.',
      setup: onPrefs,
      until: { kind: 'input', test: () => true },
      showMe: async () => {
        const set = await waitFor(sel('prefs-remote'));
        const next = set ? [...set.querySelectorAll<HTMLElement & { checked: boolean }>('sl-radio')].find((r) => !r.checked) : undefined;
        next?.click();
      },
    },
    {
      kind: 'do',
      id: 'seniority',
      target: 'prefs-seniority',
      instruction: 'Set the lowest seniority',
      detail: 'Read from the job title (junior, senior, staff…). A title without a level is never hidden for it.',
      setup: onPrefs,
      until: { kind: 'input', test: () => true },
      showMe: async () => {
        await pickOption('prefs-seniority', another);
      },
    },
    {
      kind: 'do',
      id: 'salary',
      target: 'prefs-salary',
      instruction: 'Type a salary floor',
      detail: 'Yearly, in the currency beside it. A listing is hidden only when it states a lower maximum in that currency.',
      until: { kind: 'input', test: (v) => Number(v) > 0 },
      showMe: async () => {
        await typeInto(sel('prefs-salary'), '50000');
      },
    },
    {
      kind: 'do',
      id: 'weight',
      target: 'prefs-weight',
      instruction: 'Move a ranking weight',
      detail: 'How much each signal counts in the match score, from 0 (ignore) to 1 (most).',
      until: { kind: 'input', test: () => true },
      showMe: async () => {
        const el = await waitFor<HTMLInputElement>(sel('prefs-weight'));
        if (!el) throw new Error('the ranking weight field did not open');
        const v = Number(el.value);
        await typeInto(sel('prefs-weight'), String(v > 0.5 ? Math.round((v - 0.2) * 100) / 100 : Math.round((v + 0.2) * 100) / 100));
      },
    },
    {
      kind: 'point',
      id: 'rerank',
      target: 'prefs-rerank-cap',
      instruction: 'Read the rerank daily limit',
      detail: 'The optional Claude rerank stops after this many requests a day. The line below shows today’s use; saved answers are free.',
    },
    {
      kind: 'do',
      id: 'save',
      target: 'prefs-save',
      instruction: 'Click Save preferences',
      detail: 'A demo save in the tutorial: it shows Saved, and your real preferences are not changed.',
      setup: onPrefs,
      until: { kind: 'signal', name: 'settings:prefs-saved' },
      showMe: async () => {
        await press(sel('prefs-save'));
      },
    },
    {
      kind: 'do',
      id: 'title',
      target: 'prefs-title',
      instruction: 'Add a title word to exclude',
      detail: 'Type a word such as “intern” and press Enter. Whole words only: “intern” hides “Design Intern”, not “Internal tools”.',
      setup: onPrefs,
      until: { kind: 'signal', name: 'settings:pref-added' },
      showMe: async () => {
        await typeAndEnter('prefs-title', 'intern');
      },
    },
    {
      kind: 'do',
      id: 'discard',
      target: 'prefs-discard',
      instruction: 'Click Discard changes',
      detail: 'Discard drops every unsaved change and goes back to what is saved.',
      until: { kind: 'signal', name: 'settings:prefs-discarded' },
      showMe: async () => {
        // The chip may already be there (the learner typed it): Discard is then enabled.
        if (deepFind(`${sel('prefs-discard')}:disabled`)) await typeAndEnter('prefs-title', 'intern');
        await press(sel('prefs-discard'));
      },
    },
  ],
  finish: { message: 'You set filters, a weight and the salary floor, read the rerank limit, saved (as a demo) and discarded a change. Your real preferences are unchanged.' },
};
