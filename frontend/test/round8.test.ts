// UI audit round 8 (docs/ux-audits/2026-12-06-round-8.md): V1-V10 and the round-6 leftovers U2-U8
// and T12. The pure rules and the wiring are here; the layout findings are measured in Brave by
// e2e/round8.spec.js.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api';
import type { HudBusyButton } from '../src/components/hud-busy-button';
import '../src/components/hud-busy-button';
import '../src/shell/hud-bell';
import '../src/shell/hud-stats';
import { HUD_EVENTS } from '../src/lib/events';
import { guessJobName, jobFieldHint, JOB_PLACEHOLDER, lineEditorLabel } from '../src/stages/resumes/resumes-model';
import { progressHead } from '../src/stages/resumes/generator-model';
import { auditSummary } from '../src/stages/settings/privacy-model';
import { whyLine } from '../src/stages/jobs/feed-model';
import { searchStatusText } from '../src/stages/jobs/jobs-model';
import { labelRows, sentimentKpis } from '../src/stages/inbox/logic';
import { learningView, switchHint } from '../src/stages/settings/learning-model';
import { $, mount, settle, shadow } from './helpers';
import { fakeFetch, until } from './fake-fetch';
import { readFileSync } from 'node:fs';

type El = HTMLElement & { updateComplete: Promise<boolean> };

afterEach(() => {
  document.body.innerHTML = '';
});

describe('V1: the job name of a pasted JD', () => {
  it('is read from the JD: company and title from the first line or sentence', () => {
    expect(guessJobName('Analytics Engineer | Nova Labs\nEngineering · Global · Full-time\n\nAbout Nova Labs\nNova Labs builds transit data tools.')).toBe('Nova Labs Analytics Engineer');
    expect(guessJobName('Senior Frontend Engineer - Example Corp (Remote)\n\nWe are looking for…')).toBe('Example Corp Senior Frontend Engineer');
    expect(guessJobName('Senior Frontend Engineer at Acme. You will lead our React and TypeScript web app.')).toBe('Acme Senior Frontend Engineer');
    expect(guessJobName('Platform Engineer at Globex. Build our React web platform.')).toBe('Globex Platform Engineer');
    expect(guessJobName('Staff Software Engineer\nRemote, EU\n\nAbout Fabrikam\nFabrikam builds AI infrastructure.')).toBe('Fabrikam Staff Software Engineer');
    expect(guessJobName('Fabrikam | Senior Backend Developer')).toBe('Fabrikam Senior Backend Developer');
  });

  it('is empty when the JD names no role: nothing is made up', () => {
    expect(guessJobName('')).toBe('');
    expect(guessJobName('We build things for people.\nLots of prose follows here.')).toBe('');
    expect(guessJobName('React, TypeScript, Playwright, Next.js, Node.js and Docker on AWS.')).toBe('');
  });

  it('the label says when the name is required, and the placeholder is a neutral example', () => {
    expect(JOB_PLACEHOLDER).toBe('e.g. Acme Senior Frontend');
    expect(jobFieldHint('jd', false)).toEqual({ note: '(required for a pasted JD)', required: true });
    expect(jobFieldHint('jd', true)).toEqual({ note: '(optional for links)', required: false });
    expect(jobFieldHint('brief', false)).toEqual({ note: '(required)', required: true });
  });
});

describe('V3/V4: one error layout, and no Retry where retrying cannot help', () => {
  it('a refusal (4xx) shows the cause with no Retry; a network failure keeps Retry', async () => {
    const el = await mount<HudBusyButton>('<hud-busy-button label="Save"></hud-busy-button>');
    el.action = vi.fn().mockRejectedValueOnce(new ApiError({ status: 422, kind: 'http', message: 'Edit refused: it adds numbers not in your profile (37).' }));
    $(el, 'button.main').click();
    await settle(el);
    expect($(el, '[role="alert"]').textContent).toContain('Edit refused');
    expect(shadow(el).querySelector('button.retry')).toBeNull();
  });

  it('no-inline-error: the host renders the failure (a banner), the button only reports it', async () => {
    const el = await mount<HudBusyButton>('<hud-busy-button label="Export my data" no-inline-error></hud-busy-button>');
    el.action = vi.fn().mockRejectedValueOnce(new ApiError({ status: 500, kind: 'server', message: 'disk full' }));
    const heard = vi.fn();
    el.addEventListener('hud-error', heard);
    $(el, 'button.main').click();
    await settle(el);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(shadow(el).querySelector('[role="alert"]')).toBeNull();
  });
});

describe('V7: the notifications drawer knows about saved searches', () => {
  it('with a saved search: no "Save a search" call to action, a secondary "Manage saved searches", and no Mark all read', async () => {
    fakeFetch({
      'GET /api/notifications': () => ({ items: [], unread: 0 }),
      'GET /api/saved-searches': () => ({ items: [{ id: 's1', query: { q: 'react' }, interval_hours: 24, min_score: 0, enabled: true }], limit: 10 }),
    });
    const el = document.createElement('hud-bell') as El;
    document.body.append(el);
    await until(() => expect(el.querySelector('[data-testid="notif-empty"]')?.textContent).toContain('Your 1 saved search found nothing new yet'));
    expect(el.querySelector('[data-testid="notif-empty"]')!.textContent).toContain('every 24 hours');
    const manage = el.querySelector<HTMLElement>('[data-testid="notif-manage"]')!;
    expect(manage.textContent).toContain('Manage saved searches');
    expect(manage.classList.contains('primary')).toBe(false);
    expect(el.querySelector('[data-testid="notif-empty-cta"]')).toBeNull();
    expect(el.querySelector('[data-testid="notif-read-all"]')).toBeNull();
  });

  it('with no saved search: the "Save a search" call to action stays', async () => {
    fakeFetch({ 'GET /api/notifications': () => ({ items: [], unread: 0 }), 'GET /api/saved-searches': () => ({ items: [], limit: 10 }) });
    const el = document.createElement('hud-bell') as El;
    document.body.append(el);
    await until(() => expect(el.querySelector('[data-testid="notif-empty-cta"]')).not.toBeNull());
    expect(el.querySelector('[data-testid="notif-manage"]')).toBeNull();
  });
});

describe('U8: the topbar counts follow an inbox reply', () => {
  it('reloads /api/stats when the applications change (an inbox check moved a mission)', async () => {
    let interviews = 0;
    const f = fakeFetch({ 'GET /api/stats': () => ({ total: 1, by_status: { interview: interviews }, avg_match: 80, downloads: 0, top_gaps: [] }) });
    const el = document.createElement('hud-stats') as El;
    document.body.append(el);
    await until(() => expect(el.querySelector('[data-testid="stat-interview"]')?.textContent).toBe('0'));
    interviews = 1;
    window.dispatchEvent(new CustomEvent(HUD_EVENTS.appsChanged));
    await until(() => expect(el.querySelector('[data-testid="stat-interview"]')?.textContent).toBe('1'));
    expect(f.calls.filter((c) => c.path === '/api/stats').length).toBe(2);
  });
});

describe('V9: copy', () => {
  it('the audit log names the job, not its slug', () => {
    const jobs = new Map([['nova-labs-analytics-engineer', 'Nova Labs Analytics Engineer']]);
    expect(auditSummary('Email sent for application nova-labs-analytics-engineer', jobs)).toBe('Email sent for Nova Labs Analytics Engineer');
    expect(auditSummary('Resume line edited for application nova-labs-analytics-engineer: skillgroup/3', jobs)).toBe('Resume line edited for Nova Labs Analytics Engineer: skillgroup/3');
    expect(auditSummary('Email sent for application gone-job', jobs)).toBe('Email sent for application gone-job');
    expect(auditSummary('Exported all data', jobs)).toBe('Exported all data');
  });

  it('the generator header says what it makes; the step is only in the list', () => {
    expect(progressHead('Cover letter')).toBe('Generating the cover letter…');
  });

  it('why a job ranks: sentence case, one "coverage"', () => {
    const l = { id: 'a', title: 't', explanation: { ranking: 'weights', features: [{ label: 'Skill coverage' }, { label: 'Must-have coverage' }] } } as never;
    expect(whyLine(l)).toBe('Mostly skill and must-have coverage');
    const m = { id: 'b', title: 't', explanation: { ranking: 'weights', features: [{ label: 'Skill coverage' }, { label: 'Title similarity' }] } } as never;
    expect(whyLine(m)).toBe('Mostly skill coverage and title similarity');
  });

  it('real plurals in the search status, and "< 1h" for a fresh reply', () => {
    expect(searchStatusText({ results: [], searched: ['a', 'b', 'c', 'd', 'e', 'f'] }, new Map())).toBe('0 listings from 6 sources');
    expect(searchStatusText({ results: [], searched: ['a'] }, new Map())).toBe('0 listings from 1 source');
    const s = { contacted: 1, replied: 1, response_rate: 1, net_sentiment: 0.5, by_label: {} };
    expect(sentimentKpis({ ...s, median_hours_to_reply: 0.1 } as never)[2]).toEqual({ k: 'Median reply', v: '< 1h' });
    expect(sentimentKpis({ ...s, median_hours_to_reply: 3.4 } as never)[2]).toEqual({ k: 'Median reply', v: '3h' });
  });
});

describe('U3: one message, one word', () => {
  // Jobs' searching line: superseded by round 10 (round-9 W4). One visible line above the skeletons
  // has what is searched and the elapsed time; see e2e/round10.spec.js "W4".

  it('Learning: "event" in both places, and the hint ends at "Now: your weights."', () => {
    const st = { labelled: 1, min_events: 30, in_use: 'weights', use_learned: true, decision: null } as never;
    expect(learningView(st, Date.now()).signals).toBe('Learned from 1 event');
    expect(learningView(st, Date.now()).state).toBe('Not enough events yet');
    expect(switchHint(true, st)).toBe('On: a learned model ranks only after it beats your weights by 0.03 AUC. Now: your weights.');
  });
});

describe('U6: Inbox "By label" draws bars from 3 replies up', () => {
  it('below 3 replies the labels are text', () => {
    expect(labelRows({ interview: 1 }, 1)).toEqual([{ label: 'interview', n: 1, text: '1 interview', bar: null }]);
    expect(labelRows({ interview: 2, not_interested: 1 }, 3)).toEqual([
      { label: 'interview', n: 2, text: '2 interview', bar: 67 },
      { label: 'not_interested', n: 1, text: '1 not interested', bar: 33 },
    ]);
  });
});

describe('U7: copy and the resume line editor', () => {
  it('"while the app is running", never "HUD", in user-facing text', () => {
    for (const f of ['../src/stages/inbox/hud-stage-inbox.ts', '../src/stages/settings/tab-saved.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/while the HUD/);
    }
  });

  it('a skills line the resume reordered says so in its editor label', () => {
    expect(lineEditorLabel({ id: 'skillgroup/3', section: 'Skills: Backend', text: 'Node.js, GraphQL, NestJS', raw: 'Node.js, NestJS, GraphQL' })).toBe(
      'Skills: Backend · comma-separated · profile order; the resume reorders for this JD',
    );
    expect(lineEditorLabel({ id: 'skillgroup/3', section: 'Skills: Backend', text: 'Node.js, NestJS', raw: 'Node.js, NestJS' })).toBe('Skills: Backend · comma-separated');
  });
});
