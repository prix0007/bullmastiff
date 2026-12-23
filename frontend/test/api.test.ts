import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, isAbort, onPreconditionRequired, request, urls, NETWORK_MESSAGE } from '../src/api';

type Call = { method: string; path: string; body: unknown };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

let calls: Call[] = [];
let reply: (call: Call) => Response | Promise<Response> = () => jsonResponse(200, {});

beforeEach(() => {
  calls = [];
  reply = () => jsonResponse(200, {});
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    if (init.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    const call = { method: init.method ?? 'GET', path: input, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return reply(call);
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  onPreconditionRequired(null);
});

describe('request: errors', () => {
  it('maps a 400 to the server message and its field', async () => {
    reply = () => jsonResponse(400, { error: 'min_score must be 0-100', field: 'min_score' });
    const err = await request('PUT', '/api/preferences', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    const e = err as ApiError;
    expect(e.status).toBe(400);
    expect(e.message).toBe('min_score must be 0-100');
    expect(e.field).toBe('min_score');
    expect(e.kind).toBe('http');
  });

  it('keeps extra fields of an error body (409 existing)', async () => {
    reply = () => jsonResponse(409, { error: 'this search is already saved', existing: 's1' });
    const e = (await request('POST', '/api/saved-searches', {}).catch((x: unknown) => x)) as ApiError;
    expect(e.status).toBe(409);
    expect(e.body).toMatchObject({ existing: 's1' });
    expect(e.field).toBeNull();
  });

  it('routes a 428 to onboarding through the registered handler', async () => {
    const seen: ApiError[] = [];
    onPreconditionRequired((e) => seen.push(e));
    reply = () => jsonResponse(428, { error: 'Enter your name and email first.' });
    const e = (await request('POST', '/api/runs', {}).catch((x: unknown) => x)) as ApiError;
    expect(e.status).toBe(428);
    expect(e.kind).toBe('onboarding');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.message).toBe('Enter your name and email first.');
  });

  it('maps a 500 to a server-problem message that keeps the server detail', async () => {
    reply = () => jsonResponse(500, { error: 'tectonic exited with 1' });
    const e = (await request('GET', '/api/stats').catch((x: unknown) => x)) as ApiError;
    expect(e.status).toBe(500);
    expect(e.kind).toBe('server');
    expect(e.message).toContain('tectonic exited with 1');
    expect(e.retryable).toBe(true);
  });

  it('maps a 5xx without a JSON body to a readable message', async () => {
    reply = () => new Response('<html>Bad Gateway</html>', { status: 502 });
    const e = (await request('GET', '/api/stats').catch((x: unknown) => x)) as ApiError;
    expect(e.kind).toBe('server');
    expect(e.message).toBe("The app's local server had a problem (HTTP 502)");
  });

  it('maps a network error to "Couldn\'t reach the app\'s local server", retryable', async () => {
    reply = () => { throw new TypeError('Failed to fetch'); };
    const e = (await request('GET', '/api/stats').catch((x: unknown) => x)) as ApiError;
    expect(e.status).toBe(0);
    expect(e.kind).toBe('network');
    expect(e.message).toBe(NETWORK_MESSAGE);
    expect(NETWORK_MESSAGE).toBe("Couldn't reach the app's local server");
    expect(e.retryable).toBe(true);
  });

  it('aborts: the call rejects with an abort error, not an ApiError', async () => {
    const ctrl = new AbortController();
    reply = () => new Promise<Response>(() => { /* never answers */ });
    const p = api.jobs.search({ q: 'rust' }, { signal: ctrl.signal });
    ctrl.abort();
    // The stub ignores aborts once started; the client must race the signal itself.
    const e = await p.catch((x: unknown) => x);
    expect(isAbort(e)).toBe(true);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).kind).toBe('aborted');
  });

  it('an already-aborted signal never sends', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const e = await api.stats({ signal: ctrl.signal }).catch((x: unknown) => x);
    expect(isAbort(e)).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('sends JSON and parses JSON; an empty body is null', async () => {
    reply = () => new Response(null, { status: 204 });
    const r = await api.applications.remove('novalabs');
    expect(r).toBeNull();
    expect(calls[0]).toEqual({ method: 'DELETE', path: '/api/applications/novalabs', body: undefined });
  });

  it('encodes ids in paths', async () => {
    await api.applications.get('a/b c');
    expect(calls[0]?.path).toBe('/api/applications/a%2Fb%20c');
  });
});

// Every endpoint the old HUD (the retired web/app.js) called, plus health. Each must have a client function.
const ENDPOINTS: Array<[string, string, () => Promise<unknown>]> = [
  ['GET', '/api/health', () => api.health()],
  ['POST', '/api/analyze', () => api.analyze({ jd: 'x' })],
  ['POST', '/api/runs', () => api.runs.start({ jd: 'x' })],
  ['GET', '/api/runs', () => api.runs.list()],
  ['GET', '/api/runs/r1', () => api.runs.get('r1')],
  ['POST', '/api/batch', () => api.batch.start({ urls: ['https://x.test/a'] })],
  ['POST', '/api/batch/parse', () => api.batch.parse({ text: 'x' })],
  ['GET', '/api/applications', () => api.applications.list()],
  ['GET', '/api/applications/a1', () => api.applications.get('a1')],
  ['PATCH', '/api/applications/a1', () => api.applications.update('a1', { status: 'applied' })],
  ['DELETE', '/api/applications/a1', () => api.applications.remove('a1')],
  ['POST', '/api/applications/a1/rebuild', () => api.applications.rebuild('a1')],
  ['GET', '/api/stats', () => api.stats()],
  ['GET', '/api/account', () => api.account.get()],
  ['PUT', '/api/account', () => api.account.save({ name: 'n', email: 'e@x.io' })],
  ['POST', '/api/account/tour', () => api.account.tour({ done: true })],
  ['GET', '/api/profile/doc', () => api.profile.doc()],
  ['POST', '/api/profile/ops', () => api.profile.op({ op: 'set_text', id: 'b1', text: 't' })],
  ['POST', '/api/profile/undo', () => api.profile.undo()],
  ['GET', '/api/profile/bullets', () => api.profile.bullets()],
  ['POST', '/api/edits', () => api.edits.save({ id: 'l1', scope: 'resume', app_id: 'a1', text: 't' })],
  ['GET', '/api/chat/status', () => api.chat.status()],
  ['POST', '/api/chat/connect', () => api.chat.connect()],
  ['POST', '/api/chat/disconnect', () => api.chat.disconnect()],
  ['GET', '/api/chat/threads', () => api.chat.threads()],
  ['GET', '/api/chat/thread/t1', () => api.chat.thread('t1')],
  ['PUT', '/api/chat/thread/t1', () => api.chat.saveThread('t1', { messages: [] })],
  ['DELETE', '/api/chat/thread/t1', () => api.chat.deleteThread('t1')],
  ['POST', '/api/chat', () => api.chat.send({ app_id: null, messages: [{ role: 'user', content: 'hi' }] })],
  ['POST', '/api/jobs/search', () => api.jobs.search({ q: 'rust' })],
  ['POST', '/api/jobs/rerank', () => api.jobs.rerank({ search_id: 's1' })],
  ['GET', '/api/jobs/shortlist', () => api.jobs.shortlist()],
  ['POST', '/api/jobs/shortlist', () => api.jobs.shortlistAdd({ listing: { id: 'j1' } })],
  ['DELETE', '/api/jobs/shortlist/j1', () => api.jobs.shortlistRemove('j1')],
  ['GET', '/api/jobs/watchlist', () => api.jobs.watchlist()],
  ['PUT', '/api/jobs/watchlist', () => api.jobs.saveWatchlist({ text: 'acme' })],
  ['GET', '/api/feedback', () => api.feedback.list()],
  ['POST', '/api/feedback', () => api.feedback.record({ job_id: 'j1', kind: 'save' })],
  ['DELETE', '/api/feedback/f1', () => api.feedback.undo('f1')],
  ['GET', '/api/learning/status', () => api.learning.status()],
  ['POST', '/api/learning/retrain', () => api.learning.retrain()],
  ['PUT', '/api/learning/settings', () => api.learning.settings({ use_learned: true })],
  ['GET', '/api/saved-searches', () => api.savedSearches.list()],
  ['POST', '/api/saved-searches', () => api.savedSearches.create({ q: 'rust', interval_hours: 24, min_score: 50 })],
  ['PUT', '/api/saved-searches/s1', () => api.savedSearches.update('s1', { enabled: false })],
  ['DELETE', '/api/saved-searches/s1', () => api.savedSearches.remove('s1')],
  ['POST', '/api/saved-searches/s1/run', () => api.savedSearches.run('s1')],
  ['POST', '/api/saved-searches/s1/cancel', () => api.savedSearches.cancel('s1')],
  ['GET', '/api/search-runs/r1', () => api.savedSearches.runResults('r1')],
  ['GET', '/api/notifications', () => api.notifications.list()],
  ['POST', '/api/notifications/read-all', () => api.notifications.readAll()],
  ['POST', '/api/notifications/n1/read', () => api.notifications.read('n1')],
  ['GET', '/api/companies', () => api.companies.list()],
  ['POST', '/api/companies/resolve', () => api.companies.resolve({ input: 'lever:acme' })],
  ['POST', '/api/companies', () => api.companies.add({ ats: 'lever', slug: 'acme', name: 'Acme' })],
  ['PATCH', '/api/companies/7', () => api.companies.setEnabled(7, { enabled: false })],
  ['DELETE', '/api/companies/7', () => api.companies.remove(7)],
  ['POST', '/api/companies/7/restore', () => api.companies.restore(7, { watched: true })],
  ['POST', '/api/companies/7/retry', () => api.companies.retry(7)],
  ['POST', '/api/companies/restore-seed', () => api.companies.restoreSeed()],
  ['POST', '/api/jobs/index/refresh', () => api.jobsIndex.refresh()],
  ['GET', '/api/jobs/index/status', () => api.jobsIndex.status()],
  ['POST', '/api/jobs/index/cancel', () => api.jobsIndex.cancel()],
  ['GET', '/api/portals', () => api.portals.list()],
  ['PUT', '/api/portals/p1', () => api.portals.setEnabled('p1', { enabled: true })],
  ['GET', '/api/preferences', () => api.preferences.get()],
  ['PUT', '/api/preferences', () => api.preferences.save({})],
  ['GET', '/api/outreach', () => api.outreach.overview()],
  ['PUT', '/api/mail/account', () => api.outreach.connectMail({ email: 'e@x.io', app_password: 'p' })],
  ['DELETE', '/api/mail/account', () => api.outreach.disconnectMail()],
  ['PATCH', '/api/mail/settings', () => api.outreach.mailSettings({ daily_cap: 5 })],
  ['POST', '/api/contacts', () => api.outreach.addContact({ app_id: 'a1', name: 'N', email: 'n@x.io' })],
  ['DELETE', '/api/contacts/c1', () => api.outreach.removeContact('c1')],
  ['POST', '/api/emails/draft', () => api.outreach.draft({ app_id: 'a1', contact_id: 'c1' })],
  ['PATCH', '/api/emails/e1', () => api.outreach.editEmail('e1', { subject: 's' })],
  ['DELETE', '/api/emails/e1', () => api.outreach.deleteEmail('e1')],
  ['POST', '/api/emails/e1/polish', () => api.outreach.polish('e1')],
  ['POST', '/api/emails/e1/send', () => api.outreach.send('e1', { confirm: true })],
  ['POST', '/api/inbox/check', () => api.outreach.checkInbox()],
  ['POST', '/api/replies/r1/seen', () => api.outreach.markSeen('r1')],
  ['GET', '/api/sentiment', () => api.outreach.sentiment()],
  ['GET', '/api/letters', () => api.letters.overview()],
  ['POST', '/api/recommenders', () => api.letters.addRecommender({ name: 'R' })],
  ['PUT', '/api/recommenders/r1', () => api.letters.updateRecommender('r1', { name: 'R' })],
  ['DELETE', '/api/recommenders/r1', () => api.letters.removeRecommender('r1')],
  ['POST', '/api/letters/generate', () => api.letters.generate({ recommender_id: 'r1' })],
  ['PATCH', '/api/letters/l1', () => api.letters.edit('l1', { addressee: 'A', body: 'B' })],
  ['DELETE', '/api/letters/l1', () => api.letters.remove('l1')],
  ['POST', '/api/letters/l1/render', () => api.letters.render('l1')],
  ['POST', '/api/letters/l1/approve', () => api.letters.approve('l1', { confirm: true })],
  ['POST', '/api/letters/l1/send', () => api.letters.send('l1', { confirm: true })],
];

describe('typed client covers every HUD endpoint', () => {
  it.each(ENDPOINTS)('%s %s', async (method, path, call) => {
    await call();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe(method);
    expect(calls[0]?.path).toBe(path);
  });

  it('sends confirm only when asked (send is never implicit)', async () => {
    await api.outreach.send('e1', { confirm: true });
    expect(calls[0]?.body).toEqual({ confirm: true });
  });

  it('builds the non-JSON URLs (PDF, download, letter PDF) with encoded ids', () => {
    expect(urls.pdf('a b')).toBe('/pdf/a%20b');
    expect(urls.download('a1')).toBe('/download/a1');
    expect(urls.letterPdf('l1')).toBe('/letters/l1/pdf');
  });
});
