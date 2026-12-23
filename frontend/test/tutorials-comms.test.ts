// add-feature-tutorials T2c: the Outreach, Inbox, Letters and Settings tutorials (catalogue) and the
// sandbox mocks that answer them with fictional demo data. Nothing here may reach `fetch`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { lettersApi, outreachApi } from '../src/lib/outreach-api';
import { PLANNED, TODO_AREAS, TUTORIALS, primaryFor, tutorialById } from '../src/tutorials/catalogue';
import { interactiveCount } from '../src/tutorials/engine';
import { classify, sandbox } from '../src/tutorials/sandbox';
import { isShown } from '../src/tutorials/types';

/** The T2c tutorials: id, title, area. One per area, each the area's primary tutorial. */
const T2C = [
  ['outreach', 'Outreach', 'outreach'],
  ['inbox', 'Inbox', 'inbox'],
  ['letters', 'Recommendation letters', 'letters'],
  ['settings-account', 'Settings → Account', 'settings-account'],
  ['settings-profile', 'Settings → Profile', 'settings-profile'],
  ['settings-connections', 'Settings → Connections', 'settings-connections'],
  ['settings-sources', 'Settings → Job sources', 'settings-sources'],
  ['settings-preferences', 'Settings → Preferences', 'settings-preferences'],
  ['settings-saved', 'Settings → Saved searches', 'settings-saved'],
  ['settings-learning', 'Settings → Learning', 'settings-learning'],
  ['settings-privacy', 'Settings → Privacy & data', 'settings-privacy'],
] as const;

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
  sandbox.delayMs = 0;
});

afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
});

describe('T2c catalogue', () => {
  it('registers one tutorial per area, each the area primary, none still planned or to-do', () => {
    for (const [id, title, area] of T2C) {
      const t = tutorialById(id);
      expect(t, id).toBeDefined();
      expect(t?.title).toBe(title);
      expect(t?.area).toBe(area);
      expect(primaryFor(area)?.id, area).toBe(id);
      expect(TODO_AREAS, area).not.toContain(area);
      expect(PLANNED.some((p) => p.id === id), `${id} left PLANNED`).toBe(false);
    }
  });

  it('each is a hands-on sandboxed tutorial of 3 to 8 steps, starting on its own stage or tab', () => {
    for (const [id, , area] of T2C) {
      const t = tutorialById(id)!;
      const n = interactiveCount(t);
      expect(n, id).toBeGreaterThanOrEqual(3);
      expect(n, id).toBeLessThanOrEqual(8);
      expect(t.sandbox, id).toBe(true);
      expect(t.steps[0], id).toMatchObject({ kind: 'sandbox', on: true });
      expect(t.entry.stage, id).toBe(area.startsWith('settings-') ? 'settings' : area);
      if (area.startsWith('settings-')) expect(t.entry.sub, id).toBe(area.replace('settings-', ''));
      // Hands-on: most shown steps are things the learner does, and every one has Show me (lint).
      const shown = t.steps.filter(isShown);
      expect(shown.filter((s) => s.kind === 'do').length, id).toBeGreaterThanOrEqual(shown.length - 1);
      expect(t.finish?.message, id).toBeTruthy();
    }
  });

  it('never waits for a bare change event: it is not composed, so it never leaves a stage shadow root (found in Brave)', () => {
    for (const [id] of T2C) {
      for (const s of tutorialById(id)!.steps) {
        if (s.kind === 'do') expect(s.until.kind, `${id}/${s.id}`).not.toBe('change');
      }
    }
  });

  it('an "appears" condition names an attribute selector (a bare #id would be read as a data-tutorial id; found in Brave)', () => {
    for (const [id] of T2C) {
      for (const s of tutorialById(id)!.steps) {
        if (s.kind === 'do' && s.until.kind === 'appears') expect(s.until.selector, `${id}/${s.id}`).toMatch(/^\[/);
      }
    }
  });

  it('the catalogue has all 40 tutorials built and none planned (T3; add-onboarding-sources D18; add-documents-library D15; improve-job-search D22; ask-claude-improve D17; add-auto-apply D28; add-assistant D15)', () => {
    expect(TUTORIALS.length).toBe(43); // add-resume-build-options; assistant-full-coverage; missions-filter
    expect(PLANNED).toEqual([]);
  });
});

describe('T2c sandbox: risky routes are mocked with demo answers, connects and delete-all stay blocked', () => {
  const MOCKED: Array<[string, string]> = [
    ['GET', '/api/outreach'],
    ['DELETE', '/api/mail/account'],
    ['PATCH', '/api/mail/settings'],
    ['POST', '/api/contacts'],
    ['DELETE', '/api/contacts/x'],
    ['POST', '/api/emails/draft'],
    ['PATCH', '/api/emails/x'],
    ['DELETE', '/api/emails/x'],
    ['POST', '/api/emails/x/polish'],
    ['POST', '/api/emails/x/send'],
    ['POST', '/api/inbox/check'],
    ['POST', '/api/replies/x/seen'],
    ['GET', '/api/sentiment'],
    ['GET', '/api/letters'],
    ['POST', '/api/recommenders'],
    ['PUT', '/api/recommenders/x'],
    ['DELETE', '/api/recommenders/x'],
    ['POST', '/api/letters/generate'],
    ['PATCH', '/api/letters/x'],
    ['DELETE', '/api/letters/x'],
    ['POST', '/api/letters/x/render'],
    ['POST', '/api/letters/x/approve'],
    ['POST', '/api/letters/x/send'],
    ['GET', '/api/profile/bullets'],
    ['GET', '/api/profile/doc'],
    ['POST', '/api/profile/ops'],
    ['POST', '/api/profile/undo'],
    ['PUT', '/api/account'],
    ['PUT', '/api/portals/x'],
    ['PUT', '/api/jobs/watchlist'],
    ['PUT', '/api/preferences'],
    ['GET', '/api/saved-searches'],
    ['PUT', '/api/saved-searches/x'],
    ['DELETE', '/api/saved-searches/x'],
    ['POST', '/api/saved-searches/x/run'],
    ['POST', '/api/saved-searches/x/cancel'],
    ['GET', '/api/learning/status'],
    ['POST', '/api/learning/retrain'],
    ['PUT', '/api/learning/settings'],
    ['POST', '/api/export'],
    ['GET', '/api/audit-log'],
  ];

  it('classifies every Outreach, Inbox, Letters and Settings route the tutorials use as mock', () => {
    for (const [m, p] of MOCKED) expect(classify(m as never, p)?.mode, `${m} ${p}`).toBe('mock');
  });

  it('never mocks or sends a connect, delete-all or tour write', () => {
    for (const [m, p] of [
      ['PUT', '/api/mail/account'],
      ['POST', '/api/chat/connect'],
      ['POST', '/api/chat/disconnect'],
      ['POST', '/api/delete-all'],
      ['POST', '/api/account/tour'],
    ]) {
      expect(classify(m as never, p!)?.mode, `${m} ${p}`).toBe('block');
    }
  });
});

const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+)/g;
const URL_RE = /https?:\/\/([A-Za-z0-9.-]+)/g;
const RESERVED = /(^|\.)example\.(com|test)$|\.example$|^example$/;

function expectFictional(value: unknown, what: string): void {
  const text = JSON.stringify(value);
  for (const m of text.matchAll(EMAIL)) expect(m[1], `${what}: ${m[0]}`).toMatch(RESERVED);
  for (const m of text.matchAll(URL_RE)) expect(m[1], `${what}: ${m[0]}`).toMatch(RESERVED);
}

describe('T2c demo data: Outreach and Inbox', () => {
  it('the demo overview has a demo Gmail and demo applications, all marked as tutorial data', async () => {
    sandbox.start();
    const o = await outreachApi.overview();
    expect(o.settings.configured).toBe(true);
    expect(o.settings.email).toMatch(/@demo\.example\.com$/);
    expect(o.demo_apps?.length).toBeGreaterThanOrEqual(2);
    for (const a of o.demo_apps ?? []) expect((a as unknown as { tutorial?: boolean }).tutorial).toBe(true);
    expect(o.due_follow_ups.length).toBeGreaterThanOrEqual(1);
    expectFictional(o, 'overview');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('add contact, draft, polish, attach and send are a dry run on demo state; a new sandbox starts fresh', async () => {
    sandbox.start();
    const app = (await outreachApi.overview()).demo_apps![0]!;
    const c = await outreachApi.addContact({ app_id: app.id, name: 'Sam Example', email: 'sam@demo.example.com' });
    expect(c.tutorial).toBe(true);
    const d = await outreachApi.draft({ app_id: app.id, contact_id: c.id, kind: 'initial' });
    expect(d).toMatchObject({ status: 'draft', attach_pdf: false, tutorial: true, contact_id: c.id });
    expect(d.body).toContain('demo');
    const p = await outreachApi.polish(d.id);
    expect(p.polished).toBe(true);
    expect(p.body).toMatch(/Demo/);
    await outreachApi.editEmail(d.id, { subject: p.subject, body: p.body, attach_pdf: true });
    const sent = await outreachApi.send(d.id);
    expect(sent).toMatchObject({ status: 'sent', attach_pdf: true, tutorial: true });
    const o = await outreachApi.overview();
    expect(o.contacts.some((x) => x.id === c.id)).toBe(true);
    expect(o.emails.find((m) => m.id === d.id)?.status).toBe('sent');
    expect(fetchSpy).not.toHaveBeenCalled();
    sandbox.stop();
    sandbox.start();
    expect((await outreachApi.overview()).contacts.some((x) => x.id === c.id)).toBe(false);
  });

  it('Check inbox brings one new unseen demo reply with its sentiment; Seen marks it', async () => {
    sandbox.start();
    const before = await outreachApi.overview();
    const r = await outreachApi.checkInbox();
    expect(r.new).toBe(1);
    const after = await outreachApi.overview();
    expect(after.replies.length).toBe(before.replies.length + 1);
    const fresh = after.replies[0]!;
    expect(fresh.seen).toBe(false);
    expect(fresh.sentiment.label).toBe('interview');
    expect(after.unseen_replies).toBe(before.unseen_replies + 1);
    await outreachApi.markSeen(fresh.id);
    expect((await outreachApi.overview()).replies[0]!.seen).toBe(true);
    const s = await outreachApi.sentiment();
    expect(s.summary.replied).toBe(1);
    expect(Object.values(s.summary.by_label).reduce((a, b) => a + b, 0)).toBe(after.replies.length);
    expect(s.summary.contacted).toBeGreaterThanOrEqual(s.summary.replied);
    expect((await outreachApi.checkInbox()).new).toBe(0);
    expectFictional(after, 'replies');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Disconnect and the mail settings change only the demo Gmail', async () => {
    sandbox.start();
    const s = await api.outreach.mailSettings({ daily_cap: 7 });
    expect(s.daily_cap).toBe(7);
    expect((await outreachApi.overview()).settings.daily_cap).toBe(7);
    await outreachApi.disconnectMail();
    expect((await outreachApi.overview()).settings.configured).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('T2c demo data: Letters', () => {
  it('recommender, draft, edit, render, send for review and approve are demo only', async () => {
    sandbox.start();
    const o = await lettersApi.overview();
    expect(o.recommenders).toEqual([]);
    expect(o.demo_apps?.length).toBeGreaterThanOrEqual(1);
    const bullets = await lettersApi.bullets();
    expect(bullets.length).toBeGreaterThanOrEqual(2);
    for (const b of bullets) expect(b.text).toMatch(/^Demo /);
    const r = await lettersApi.addRecommender({ name: 'Alex Demo', email: 'alex@demo.example.com', title: 'Demo engineering lead', org: 'Sample Studio', relationship: 'Demo manager', known_since: '2023', notes: '', evidence: [bullets[0]!.id] });
    expect(r.tutorial).toBe(true);
    const l = await lettersApi.generate({ recommender_id: r.id, app_id: null });
    expect(l).toMatchObject({ status: 'draft', recommender_id: r.id, tutorial: true });
    expect(l.body).toContain('Alex Demo');
    const edited = await lettersApi.edit(l.id, { addressee: 'Hiring team', body: `${l.body}\nEdited.` });
    expect(edited.body).toContain('Edited.');
    const rendered = await lettersApi.render(l.id, '6 December 2026');
    expect(rendered).toMatchObject({ watermarked: true, tutorial: true });
    const sent = await lettersApi.sendForReview(l.id, '6 December 2026');
    expect(sent.status).toBe('sent_for_review');
    const approved = await lettersApi.approve(l.id, sent.updated_ms);
    expect(approved.status).toBe('approved');
    expect((await lettersApi.render(l.id, '6 December 2026')).watermarked).toBe(false);
    expectFictional(await lettersApi.overview(), 'letters');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('T2c demo data: Settings', () => {
  it('the demo profile is fictional; edit, pin, add and undo change only it', async () => {
    sandbox.start();
    const doc = (await api.profile.doc()) as unknown as { headlines: Array<{ id: string; text: string }>; experience: Array<{ index: number; bullets: Array<{ id: string; pin: boolean }> }>; can_undo: boolean };
    expect(doc.headlines[0]!.text).toMatch(/^Demo /);
    expect(doc.can_undo).toBe(false);
    await api.profile.op({ op: 'set_text', id: doc.headlines[0]!.id, text: 'Demo headline, edited' });
    const b = doc.experience[0]!.bullets[0]!;
    await api.profile.op({ op: 'pin', id: b.id, pin: true });
    await api.profile.op({ op: 'add_bullet', role: doc.experience[0]!.index, text: 'Demo bullet, added' });
    let now = (await api.profile.doc()) as unknown as typeof doc;
    expect(now.headlines[0]!.text).toBe('Demo headline, edited');
    expect(now.experience[0]!.bullets[0]!.pin).toBe(true);
    expect(now.experience[0]!.bullets.length).toBe(doc.experience[0]!.bullets.length + 1);
    expect(now.can_undo).toBe(true);
    expect((await api.profile.undo()).undone).toBe(true);
    now = (await api.profile.doc()) as unknown as typeof doc;
    expect(now.experience[0]!.bullets.length).toBe(doc.experience[0]!.bullets.length);
    expectFictional(now, 'profile');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('account, portal, watchlist and preferences saves answer from the request, store nothing', async () => {
    sandbox.start();
    expect((await api.account.save({ name: 'Demo Learner', email: 'learner@demo.example.com' })).account).toMatchObject({ name: 'Demo Learner', email: 'learner@demo.example.com' });
    expect((await api.portals.setEnabled('remoteok', { enabled: true })).portal).toMatchObject({ id: 'remoteok', enabled: true });
    const w = await api.jobs.saveWatchlist({ text: 'greenhouse:democo\nnot a board' });
    expect(w.boards.length).toBe(1);
    expect(w.invalid.length).toBe(1);
    const prefs = { remote: true, weights: { skills: 0.5 } };
    expect(await api.preferences.save(prefs)).toMatchObject({ ok: true, saved: true, preferences: prefs });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('saved searches: demo list, edit, pause, delete, and a Run now that waits until cancelled', async () => {
    sandbox.start();
    const list = await api.savedSearches.list();
    expect(list.items.length).toBeGreaterThanOrEqual(2);
    const id = String(list.items[0]!.id);
    expect((await api.savedSearches.update(id, { interval_hours: 12, min_score: 70 })).interval_hours).toBe(12);
    expect((await api.savedSearches.update(id, { enabled: false })).enabled).toBe(false);
    const ctrl = new AbortController();
    sandbox.delayMs = 5;
    const run = api.savedSearches.run(id, { signal: ctrl.signal });
    await new Promise((r) => setTimeout(r, 30));
    ctrl.abort();
    await expect(run).rejects.toMatchObject({ kind: 'aborted' });
    expect(await api.savedSearches.cancel(id)).toMatchObject({ cancelled: true });
    await api.savedSearches.remove(id);
    expect((await api.savedSearches.list()).items.some((x) => String(x.id) === id)).toBe(false);
    expectFictional(list, 'saved searches');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('one saved-search store (T3): a search saved from Jobs is listed first in Settings, runs quickly and rings the bell', async () => {
    sandbox.delayMs = 0;
    sandbox.start();
    const before = (await api.savedSearches.list()).items.map((x) => String(x.id));
    expect(before).toEqual(['tutorial-saved-1', 'tutorial-saved-2']);
    const made = await api.savedSearches.create({ q: 'Demo designer', interval_hours: 24, min_score: 60 });
    const list = (await api.savedSearches.list()).items.map((x) => String(x.id));
    expect(list[0]).toBe(String(made.id));
    expect(list).toHaveLength(3);
    const r = (await api.savedSearches.run(String(made.id))) as unknown as { run: { status: string; new_count: number } };
    expect(r.run.status).toBe('ok');
    expect((await api.notifications.list()).unread).toBeGreaterThan(0);
    await api.savedSearches.remove(String(made.id));
    expect((await api.savedSearches.list()).items.map((x) => String(x.id))).toEqual(before);
    sandbox.stop();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('learning: a demo status, a first retrain that finishes, then one slow enough to Cancel', async () => {
    sandbox.start();
    const st = (await api.learning.status()) as { labelled: number; min_events: number };
    expect(st.labelled).toBeGreaterThanOrEqual(st.min_events);
    const done = (await api.learning.retrain()) as { decision: { reason: string } };
    expect(done.decision.reason).toMatch(/Demo/);
    expect(((await api.learning.settings({ use_learned: true })) as { use_learned: boolean }).use_learned).toBe(true);
    sandbox.delayMs = 5;
    const ctrl = new AbortController();
    const slow = api.learning.retrain({ signal: ctrl.signal });
    await new Promise((r) => setTimeout(r, 40));
    ctrl.abort();
    await expect(slow).rejects.toMatchObject({ kind: 'aborted' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('privacy: a demo audit log filtered by kind, and an export that is a demo bundle', async () => {
    sandbox.start();
    const all = await api.privacy.auditLog({ limit: 20 });
    expect(all.entries.length).toBeGreaterThanOrEqual(3);
    const sends = await api.privacy.auditLog({ kind: 'send', limit: 20 });
    expect(sends.entries.length).toBeGreaterThan(0);
    expect(sends.entries.every((e) => e.kind === 'send')).toBe(true);
    const file = await api.privacy.exportAll();
    expect(file.filename).toMatch(/^tutorial-demo-export/);
    expect((file as unknown as { tutorial?: boolean }).tutorial).toBe(true);
    const text = await file.blob.text();
    expect(JSON.parse(text)).toMatchObject({ tutorial: true });
    expectFictional(text, 'export');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
