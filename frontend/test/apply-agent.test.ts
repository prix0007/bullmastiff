// apply-agent (design A7, A8): the review card's sources and marks for Claude and the fill-all
// setting, the Claude status line, and the Settings switch's copy.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApplyField, ApplySnapshot } from '../src/api';
import { attemptStateText, canAcceptDraft, chipLabel, chipTone, claudeStatus, fieldMarks, isEditable, pagesText, trailText } from '../src/stages/resumes/apply-model';
import { FILL_ALL_CONFIRM, FILL_ALL_COVERS, FILL_ALL_NEVER, fillAllRequest } from '../src/stages/settings/apply-defaults-model';
import { applyContract } from './apply-contract';
import { applyBrowser } from '../src/lib/browser-name';

// These cases describe a user whose auto-apply browser is Brave (desktop-first-run D6: the copy names
// the chosen browser; test/browser-name.test.ts covers another one and the unknown case).
beforeEach(() => applyBrowser.set({ name: 'Brave' }));
afterEach(() => applyBrowser.set(null));

const needs = () => applyContract<ApplySnapshot>('session-needs-input.json');
const field = (s: ApplySnapshot, key: string): ApplyField => s.fields.find((f) => f.key === key)!;

describe('Claude and setting sources (A8)', () => {
  it('labels a Claude draft for review, and says when it was reviewed', () => {
    const f: ApplyField = { ...field(needs(), 'custom_question'), source: 'claude_draft', status: 'needs_review', claude: 'drafted' };
    expect(chipLabel(f)).toBe('Drafted by Claude: review');
    expect(chipTone(f)).toBe('warn');
    expect(canAcceptDraft(f)).toBe(true);
    expect(chipLabel({ ...f, status: 'filled' })).toBe('Drafted by Claude: reviewed');
    expect(canAcceptDraft({ ...f, status: 'filled' })).toBe(false);
    expect(canAcceptDraft({ ...f, value: '' })).toBe(false);
  });

  it('marks a field Claude matched, one the setting filled, and earlier pages', () => {
    const base = field(needs(), 'first_name');
    expect(fieldMarks(base)).toEqual([]);
    const mapped = fieldMarks({ ...base, claude: 'mapped' });
    expect(mapped.map((m) => m.text)).toEqual(['Matched by Claude']);
    expect(mapped[0]!.tip).toMatch(/Profile/);
    const setting = fieldMarks({ ...field(needs(), 'eeo_gender'), source: 'declined', by_setting: true });
    expect(setting.map((m) => m.text)).toEqual(['Filled: your setting allows it']);
    expect(setting[0]!.tone).toBe('info');
    // An earlier page's row carries no per-row mark (the card's "pages read" line explains it).
    expect(fieldMarks({ ...base, page: 0, locked: true })).toEqual([]);
    expect(isEditable({ ...base, locked: true })).toBe(false);
    expect(isEditable(base)).toBe(true);
    expect(isEditable({ ...base, control: 'file' })).toBe(false);
  });

  it('a short Claude status, with the detail for a tip', () => {
    const s = needs();
    expect(claudeStatus({ ...s, claude: { connected: false, asked: 0, used: 0, failed: false } })).toBeNull();
    expect(claudeStatus({ ...s, claude: { connected: true, asked: 0, used: 0, failed: false } })).toBeNull();
    const ok = claudeStatus({ ...s, claude: { connected: true, asked: 4, used: 3, failed: false } })!;
    expect(ok.text).toBe('Claude read 4 fields');
    expect(ok.tip).toMatch(/review/i);
    expect(claudeStatus({ ...s, claude: { connected: true, asked: 1, used: 1, failed: false } })!.text).toBe('Claude read 1 field');
    const bad = claudeStatus({ ...s, claude: { connected: true, asked: 2, used: 0, failed: true } })!;
    expect(bad.text).toBe("Claude couldn't help this time");
  });
});

describe('the fill-all switch (A7)', () => {
  it('names what it covers and what it never does, briefly', () => {
    expect(FILL_ALL_CONFIRM).toMatch(/^Let Claude fill every field\?/);
    expect(FILL_ALL_CONFIRM.length).toBeLessThan(80);
    expect(FILL_ALL_COVERS.join(' ')).toMatch(/qualification/i);
    expect(FILL_ALL_COVERS.join(' ')).toMatch(/consent/i);
    expect(FILL_ALL_COVERS.join(' ')).toMatch(/decline/i);
    expect(FILL_ALL_NEVER.join(' ')).toMatch(/background check/i);
    expect(FILL_ALL_NEVER.join(' ')).toMatch(/submit/i);
  });

  it('turning it on always sends the confirm, turning it off never needs one', () => {
    expect(fillAllRequest(true)).toEqual({ enabled: true, confirm: true });
    expect(fillAllRequest(false)).toEqual({ enabled: false });
  });
});

describe('Settings: the fill-all switch asks once before turning on (A7)', () => {
  it('nothing is saved until "Turn it on"; Cancel keeps it off; off saves at once', async () => {
    const { fakeFetch, until } = await import('./fake-fetch');
    await import('../src/stages/settings/hud-apply-fill-all');
    let stored = { enabled: false, since_ms: null as number | null };
    const f = fakeFetch({
      'GET /api/apply/fill-all': () => stored,
      'PUT /api/apply/fill-all': (b) => {
        const body = b as { enabled: boolean; confirm?: boolean };
        if (body.enabled && !body.confirm) return { status: 400, body: { code: 'confirm_required', message: 'Confirm first.' } };
        stored = { enabled: body.enabled, since_ms: body.enabled ? 1 : null };
        return stored;
      },
    });
    document.body.innerHTML = '';
    const el = document.createElement('hud-apply-fill-all') as HTMLElement & { active: boolean; updateComplete: Promise<unknown> };
    el.active = true;
    document.body.append(el);
    await until(() => expect(el.querySelector('[data-testid="fill-all-switch"]')).not.toBeNull());
    const sw = () => el.querySelector('[data-testid="fill-all-switch"]') as HTMLInputElement;
    expect(sw().checked).toBe(false);
    expect(el.textContent).toMatch(/Off: Claude leaves qualification/);
    // On: the confirm shows, the switch stays off, nothing is sent.
    sw().checked = true;
    sw().dispatchEvent(new Event('sl-change'));
    await el.updateComplete;
    expect(el.querySelector('[data-testid="fill-all-confirm"]')?.textContent).toMatch(/Let Claude fill every field\?/);
    expect(el.querySelector('[data-testid="fill-all-confirm"]')?.textContent).toMatch(/Background checks/);
    expect(sw().checked).toBe(false);
    expect(f.calls.filter((c) => c.method === 'PUT')).toEqual([]);
    // Cancel: still off, nothing sent.
    (el.querySelector('[data-testid="fill-all-confirm-cancel"]') as HTMLButtonElement).click();
    await el.updateComplete;
    expect(el.querySelector('[data-testid="fill-all-confirm"]')).toBeNull();
    expect(f.calls.filter((c) => c.method === 'PUT')).toEqual([]);
    // On again and confirmed: one PUT with the confirm.
    sw().checked = true;
    sw().dispatchEvent(new Event('sl-change'));
    await el.updateComplete;
    (el.querySelector('[data-testid="fill-all-confirm-on"]') as HTMLButtonElement).click();
    await until(() => expect(stored.enabled).toBe(true));
    expect(f.calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ enabled: true, confirm: true }]);
    await until(() => expect(sw().checked).toBe(true));
    // Off: saved at once, with no confirm.
    sw().checked = false;
    sw().dispatchEvent(new Event('sl-change'));
    await until(() => expect(stored.enabled).toBe(false));
    expect(f.calls.filter((c) => c.method === 'PUT').map((c) => c.body).at(-1)).toEqual({ enabled: false });
  });
});

describe('the Apply menu on any other site (A1)', () => {
  it('reads "Auto-apply on this site" for the generic adapter', async () => {
    const { menuAuto } = await import('../src/stages/resumes/apply-model');
    const { applyContract: c } = await import('./apply-contract');
    const doc = c<import('../src/api').MissionsDoc>('missions.json');
    const m = { ...doc.missions.find((x) => x.supported)!, ats: 'generic' as const, ats_label: 'Other site', maybe_applied: null, last_attempt: null };
    const item = menuAuto({ id: m.app_id, status: 'generated' }, m, { ...doc, active_session_id: null }, null);
    expect(item).toMatchObject({ mode: 'start', enabled: true, text: 'Auto-apply on this site' });
  });
});

// apply-agent-context: the per-page line on a multi-step form, and a failure's named reason.
describe('multi-step progress and failure reasons (apply-agent-context)', () => {
  it('shows the server page line, else the pages read', () => {
    const s = needs();
    expect(pagesText({ ...s, pages_done: 1, page_line: 'Page 2 of ~3: filled 7, 2 need you' })).toBe('Page 2 of ~3: filled 7, 2 need you');
    expect(pagesText({ ...s, pages_done: 2, page_line: null })).toBe('3 pages read');
    expect(pagesText({ ...s, pages_done: 0, page_line: null })).toBeNull();
    expect(trailText({ trail: [] })).toBeNull();
    expect(trailText({ trail: [{ text: 'Pressed "Join us"', why: 'It leads to the form.' }, { text: 'The form is on Greenhouse', why: null }] })).toEqual({
      text: 'Found the form in 2 steps',
      tip: '1. Pressed "Join us" (Claude: It leads to the form.) · 2. The form is on Greenhouse',
    });
  });

  it('names why an attempt failed', () => {
    expect(attemptStateText('failed', null, 'page_changed')).toBe('Failed: the page kept changing');
    expect(attemptStateText('failed', null, 'browser_not_responding')).toBe('Failed: Brave stopped responding');
    expect(attemptStateText('failed', null, 'page_unreadable')).toBe("Failed: the page couldn't be read");
    expect(attemptStateText('failed', null, 'no_confirmation')).toMatch(/No confirmation/);
    expect(attemptStateText('failed', null, 'internal')).toBe('Failed');
  });
});
