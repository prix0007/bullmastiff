// p4 T2a (port-a): Settings' pure models: Preferences (chips, checks, dirty state), Learning,
// Saved searches, Job portals.
import { describe, expect, it } from 'vitest';
import { addChip, checkPrefs, isDirty, prefsStateText, remoteMode, withRemoteMode, WEIGHT_LABELS, type Prefs } from '../src/stages/settings/prefs-model';
import { learningView } from '../src/stages/settings/learning-model';
import { backoffText, lastRunText, metaText, nextRunText } from '../src/stages/settings/saved-model';
import { accessWords, groupPortals, hostOf, portalMatches, portalStatus, type PortalItem } from '../src/stages/settings/portals-model';
import { SETTINGS_TABS, tabFromRoute } from '../src/stages/settings/tabs';

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

const prefs = (over: Partial<Prefs> = {}): Prefs => ({
  remote_ok: true,
  remote_only: false,
  locations: [],
  seniority_min: null,
  seniority_max: null,
  exclude_title_words: [],
  exclude_companies: [],
  salary_floor: null,
  weights: Object.fromEntries(Object.keys(WEIGHT_LABELS).map((k) => [k, 0.5])),
  rerank: { enabled: false, top_n: 20, daily_cap: 20 },
  ...over,
});
const LEVELS = ['intern', 'junior', 'mid', 'senior', 'staff', 'principal'];

describe('Settings tabs', () => {
  it('every tab, in order, with the old hashes', () => {
    expect(SETTINGS_TABS.map((t) => t.id)).toEqual(['account', 'profile', 'resume', 'connections', 'sources', 'preferences', 'saved', 'learning', 'privacy']);
    expect(tabFromRoute(['connections'])).toBe('connections');
    expect(tabFromRoute([])).toBe('account');
    expect(tabFromRoute(['nope'])).toBe('account');
  });
});

describe('Preferences model', () => {
  it('remote is one of three modes', () => {
    expect(remoteMode(prefs())).toBe('remote_ok');
    expect(remoteMode(prefs({ remote_only: true }))).toBe('remote_only');
    expect(remoteMode(prefs({ remote_ok: false }))).toBe('onsite');
    expect(withRemoteMode(prefs(), 'onsite')).toMatchObject({ remote_ok: false, remote_only: false });
    expect(withRemoteMode(prefs(), 'remote_only')).toMatchObject({ remote_ok: true, remote_only: true });
  });

  it('a chip is trimmed, commas become spaces, duplicates are ignored, long ones and too many are refused', () => {
    expect(addChip([], '  Berlin, Mitte ', 'locations')).toEqual({ list: ['Berlin Mitte'], added: 'Berlin Mitte' });
    expect(addChip(['Berlin'], 'berlin', 'locations')).toEqual({ list: ['Berlin'], duplicate: 'berlin' });
    expect(addChip(['x'], '   ', 'locations')).toEqual({ list: ['x'] });
    expect(addChip([], 'a'.repeat(61), 'locations').error).toContain('at most 60 characters');
    expect(addChip(Array.from({ length: 20 }, (_, i) => `c${i}`), 'one more', 'locations').error).toBe('At most 20 entries.');
  });

  it('checks the seniority range, the salary and the weights before saving', () => {
    expect(checkPrefs(prefs(), LEVELS, '')).toBeNull();
    const [field, msg] = checkPrefs(prefs({ seniority_min: 'staff', seniority_max: 'junior' }), LEVELS, '') ?? [];
    expect(field).toBe('seniority_min');
    expect(msg).toContain('above');
    expect(checkPrefs(prefs(), LEVELS, '12.5')?.[0]).toBe('salary_floor.amount');
    expect(checkPrefs(prefs({ weights: Object.fromEntries(Object.keys(WEIGHT_LABELS).map((k) => [k, 0])) }), LEVELS, '')?.[0]).toBe('weights');
    expect(checkPrefs(prefs({ rerank: { enabled: true, top_n: 1, daily_cap: 20 } }), LEVELS, '')?.[0]).toBe('rerank.top_n');
    expect(checkPrefs(prefs({ rerank: { enabled: true, top_n: 20, daily_cap: 0 } }), LEVELS, '')?.[0]).toBe('rerank.daily_cap');
  });

  it('dirty compares the draft with what was saved; the state line says so', () => {
    expect(isDirty(prefs(), prefs())).toBe(false);
    expect(isDirty(prefs({ locations: ['Pune'] }), prefs())).toBe(true);
    expect(prefsStateText({ loading: false, saving: false, dirty: true, savedFlag: true })).toBe('Unsaved changes');
    expect(prefsStateText({ loading: false, saving: false, dirty: false, savedFlag: true })).toBe('Saved');
    expect(prefsStateText({ loading: false, saving: false, dirty: false, savedFlag: false })).toBe('Nothing filtered yet');
    expect(prefsStateText({ loading: false, saving: true, dirty: true, savedFlag: true })).toBe('Saving…');
  });
});

describe('Learning model', () => {
  const st = (over: Record<string, unknown> = {}) => ({ labelled: 12, min_events: 30, in_use: 'hand', use_learned: true, decision: null, ...over });

  it('below the floor: "N of 30 events", not enough signals, and what is still needed', () => {
    const v = learningView(st(), NOW);
    expect(v).toMatchObject({ signals: 'Learned from 12 events', count: '12 of 30 events', valueNow: 12, valueMax: 30, state: 'Not enough events yet' });
    expect(v.decision).toContain('Not retrained yet');
    expect(v.decision).toContain('18 more events needed');
    expect(learningView(st({ labelled: 1 }), NOW).signals).toBe('Learned from 1 event');
  });

  it('past the floor it reads as a count; the decision says when it was retrained', () => {
    const v = learningView(st({ labelled: 42, in_use: 'learned', decision: { reason: 'Learned ranking in use: AUC 0.81 vs 0.74 for your weights.', used: true, trained_ms: NOW - 2_000 } }), NOW);
    expect(v).toMatchObject({ count: '42 events (30 needed)', valueNow: 30, state: 'Using your learned taste' });
    expect(v.decision).toBe('Learned ranking in use: AUC 0.81 vs 0.74 for your weights. Last retrain just now.');
    expect(learningView(st({ labelled: 42 }), NOW).state).toBe('Using your weights');
    const off = learningView(st({ labelled: 42, use_learned: false, decision: { reason: 'R.', used: true, trained_ms: NOW } }), NOW);
    expect(off.decision).toContain('Switched off below, so your weights rank.');
  });
});

describe('Saved searches model', () => {
  it('describes the last run', () => {
    expect(lastRunText(null, NOW)).toEqual({ text: 'Not run yet.', fail: false });
    expect(lastRunText({ status: 'ok', new_count: 2, result_count: 2, errors: [], started_ms: NOW - 1000, finished_ms: NOW - 500 }, NOW).text).toBe('Last run just now: 2 new matches · 2 listings.');
    expect(lastRunText({ status: 'ok', new_count: 0, result_count: 1, errors: [{}], started_ms: NOW, finished_ms: NOW }, NOW).text).toBe('Last run just now: no new matches · 1 listing · 1 source failed.');
    expect(lastRunText({ status: 'failed', note: 'boom', new_count: 0, result_count: 0, errors: [], started_ms: NOW, finished_ms: NOW }, NOW)).toEqual({ text: 'Last run just now failed: boom.', fail: true });
    expect(lastRunText({ status: 'cancelled', new_count: 0, result_count: 0, errors: [], started_ms: NOW, finished_ms: NOW }, NOW).text).toContain('cancelled');
  });

  it('meta, next run, paused, and the backoff of a failing source', () => {
    expect(metaText({ interval_hours: 12, min_score: 0 })).toBe('Every 12 hours · notify me about new matches scoring 0+');
    expect(nextRunText({ enabled: false, next_run_ms: NOW }, true, NOW)).toContain('Paused');
    expect(nextRunText({ enabled: true, next_run_ms: NOW + 30_000 }, true, NOW)).toBe('Next run within a minute.');
    expect(nextRunText({ enabled: true, next_run_ms: NOW + 30_000 }, false, NOW)).toBe('Runs only with Run now.');
    const b = backoffText([{ source: 'lever:offline-co', failures: 2, error: '404', retry_at_ms: NOW - 1 }], NOW);
    expect(b).toBe('lever:offline-co failed 2 times (404); tried again on the next run. The other sources still run.');
    expect(backoffText([], NOW)).toBe('');
  });
});

describe('Job portals model', () => {
  const p = (over: Partial<PortalItem>): PortalItem => ({ id: 'x', name: 'X', url: 'https://www.x.org/jobs/', region: 'Global', categories: ['remote'], access: 'feed', enabled: false, ...over });

  it('search matches name, id, url, region and category words; category and on/off filters', () => {
    const py = p({ id: 'python-jobs', name: 'Python.org Job Board', url: 'https://www.python.org/jobs/', categories: ['language'] });
    expect(portalMatches(py, 'python', '', '')).toBe(true);
    expect(portalMatches(py, 'languages', '', '')).toBe(true);
    expect(portalMatches(py, 'python berlin', '', '')).toBe(false);
    expect(portalMatches(py, '', 'security', '')).toBe(false);
    expect(portalMatches(py, '', '', 'on')).toBe(false);
    expect(portalMatches(py, '', '', 'off')).toBe(true);
  });

  it('groups by the first category (or the chosen one), in catalogue order', () => {
    const items = [p({ id: 'a', categories: ['security', 'remote'] }), p({ id: 'b', categories: ['remote'] })];
    expect(groupPortals(items, ['remote', 'security'], '').map(([c, ps]) => [c, ps.map((x) => x.id)])).toEqual([['remote', ['b']], ['security', ['a']]]);
    expect(groupPortals(items, ['remote', 'security'], 'remote').map(([c, ps]) => [c, ps.map((x) => x.id)])).toEqual([['remote', ['a', 'b']]]);
  });

  it('access words, host and last fetch', () => {
    expect(accessWords(p({ access: 'feed' }))[0]).toBe('Feed');
    expect(accessWords(p({ access: 'search' }))[0]).toBe('Search link');
    expect(accessWords(p({ access: 'link' }))[0]).toBe('Link only');
    expect(hostOf('https://www.python.org/jobs/')).toBe('python.org/jobs');
    expect(portalStatus(p({ access: 'link' }), NOW)).toBeNull();
    expect(portalStatus(p({}), NOW)?.text).toContain('Not fetched yet');
    expect(portalStatus(p({ status: { ok: true, count: 2, at_ms: NOW } }), NOW)).toEqual({ text: 'Last fetch just now: 2 listings', tone: 'ok' });
    expect(portalStatus(p({ status: { ok: false, error: 'HTTP 500', at_ms: NOW } }), NOW)).toEqual({ text: 'Last fetch failed just now: HTTP 500', tone: 'fail' });
  });
});
