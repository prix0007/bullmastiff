// add-onboarding-sources, task 2.1: the links, basics and import models (D5, D6, D11, D14) and
// the api.sources client (D24), against the contract examples (e2e/stubs/onboarding-sources are
// byte copies of tests/fixtures/sources/contract).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type ApplyRequest, type ImportDoc, type SourcesDoc } from '../src/api';
import {
  KIND_MESSAGES,
  LINK_MESSAGES,
  draftFromSources,
  emptyDraft,
  findDuplicates,
  labelFor,
  normaliseUrl,
  toLinksInput,
  typedLinkCount,
  validateLink,
  validateLinks,
  validateOther,
  withScheme,
} from '../src/sources/links-model';
import { BASICS_MESSAGES, validateHeadline, validateLocation, validatePhone } from '../src/sources/basics-model';
import { buildApplyRequest, conflictsFor, defaultTicks, entryCount, groupBySection, rolesWithoutBullets, toggleTick } from '../src/sources/import-model';
import { FakeXhr, installFakeXhr } from './fake-xhr';
import { fakeFetch } from './fake-fetch';
import { CONTRACT, STUBS, contract } from './contract';


describe('the contract copies', () => {
  it('every contract example is copied unchanged for the stubs and the tests', () => {
    if (!existsSync(CONTRACT)) return; // archived: the copies are the contract
    for (const f of readdirSync(CONTRACT)) expect(readFileSync(join(STUBS, f), 'utf8'), f).toBe(readFileSync(join(CONTRACT, f), 'utf8'));
  });
});

describe('links-model (D6)', () => {
  const cases = contract<{ cases: Array<{ kind: 'linkedin' | 'github' | 'x' | 'portfolio'; input: string; ok: boolean; code: string | null }> }>('link-cases.json').cases;

  it.each(cases.map((c) => [c.kind, c.input.slice(0, 60), c]))('%s %s', (_k, _i, c) => {
    const r = validateLink(c.kind, c.input);
    expect(r?.code ?? null).toBe(c.code);
    expect(r === null).toBe(c.ok);
  });

  it('uses the exact messages per code and kind', () => {
    expect(validateLink('linkedin', 'https://www.linkedin.com/company/example')?.message).toBe('Use your LinkedIn profile link, like https://www.linkedin.com/in/your-name.');
    expect(validateLink('github', 'https://gist.github.com/demo-jordan-sample')?.message).toBe('Use a GitHub link, like https://github.com/your-name.');
    expect(validateLink('x', 'https://example.com/demo_jsample')?.message).toBe('Use an X or Twitter link, like https://x.com/your_handle.');
    expect(validateLink('portfolio', 'http://jordan.example.com')?.message).toBe('Use a secure link that starts with https://.');
    expect(validateLink('portfolio', 'not a url')?.message).toBe("This doesn't look like a web address.");
    expect(LINK_MESSAGES.too_long).toBe('This link is too long (2,048 characters at most).');
    expect(LINK_MESSAGES.duplicate).toBe('You already added this link.');
  });

  it('an empty value is no link, not an error', () => {
    expect(validateLink('linkedin', '   ')).toBeNull();
  });

  it('adds https:// on blur to a value with no scheme, and never upgrades http://', () => {
    expect(withScheme('linkedin.com/in/x')).toBe('https://linkedin.com/in/x');
    expect(withScheme('  github.com/demo-jordan-sample ')).toBe('https://github.com/demo-jordan-sample');
    expect(withScheme('http://www.linkedin.com/in/demo-jordan-sample')).toBe('http://www.linkedin.com/in/demo-jordan-sample');
    expect(withScheme('https://x.com/a')).toBe('https://x.com/a');
    expect(withScheme('')).toBe('');
  });

  it('labels and normalises as the resume convention does (D7)', () => {
    expect(labelFor('https://www.linkedin.com/in/jordan-sample/')).toBe('linkedin.com/in/jordan-sample');
    expect(labelFor('https://jordan.example.com')).toBe('jordan.example.com');
    expect(normaliseUrl('https://WWW.Jordan.Example.com/')).toBe(normaliseUrl('https://jordan.example.com'));
  });

  it('other rows: label and URL rules', () => {
    expect(validateOther({ label: '', url: '' })).toEqual({});
    expect(validateOther({ label: 'Blog', url: '' }).url?.message).toBe('Add the link, or remove this row.');
    expect(validateOther({ label: '', url: 'https://blog.example.com' }).label?.message).toBe('Give this link a label, like Blog.');
    expect(validateOther({ label: 'x'.repeat(41), url: 'https://blog.example.com' }).label?.message).toBe('Keep the label under 40 characters.');
    expect(validateOther({ label: 'Blog', url: 'http://blog.example.com' }).url?.code).toBe('not_https');
  });

  it('finds duplicates by normalised URL (www and trailing slash ignored); the later one is marked', () => {
    const d = { ...emptyDraft(), portfolio: 'https://jordan.example.com', other: [{ label: 'Site', url: 'https://www.jordan.example.com/' }] };
    expect(findDuplicates(d)).toEqual(['links.other.0.url']);
    const errs = validateLinks(d);
    expect(errs['links.other.0.url']?.message).toBe('You already added this link.');
  });

  it('validateLinks names fields by their D24 paths', () => {
    const errs = validateLinks({ ...emptyDraft(), linkedin: 'https://www.linkedin.com/company/example', other: [{ label: 'Blog', url: '' }, { label: '', url: 'https://b.example.com' }] });
    expect(Object.keys(errs).sort()).toEqual(['links.linkedin', 'links.other.0.url', 'links.other.1.label']);
  });

  it('maps stored links to a draft and back to the LinksInput shape (empty = null, empty rows dropped)', () => {
    const doc = contract<SourcesDoc>('sources-doc.json');
    const d = draftFromSources(doc.links);
    expect(d.portfolio).toBe('https://jordan.example.com');
    expect(d.other).toEqual([{ label: 'blog.example.com', url: 'http://blog.example.com' }]);
    const put = contract<{ links: unknown }>('sources-put-request.json');
    const draft = { linkedin: 'https://www.linkedin.com/in/demo-jordan-sample', github: '', x: '', portfolio: 'https://jordan.example.com', other: [{ label: 'Blog', url: 'https://blog.example.com' }, { label: '', url: '' }] };
    expect(toLinksInput(draft)).toEqual({ ...(put.links as object), x: null });
    expect(typedLinkCount(draft)).toBe(3);
  });

  // Track C reconciliation (D27): the client uses the server's codes and messages, from link-rules.json.
  const rules = contract<{
    messages: Record<string, string>;
    kind_messages: Record<'linkedin' | 'github' | 'x', string>;
    other_cases: Array<{ label: string; url: string; label_code: string | null; url_code: string | null }>;
    too_many: { rows: number; field: string; code: string };
  }>('link-rules.json');

  it('every link code has the server message (link-rules.json), in one table', () => {
    expect({ ...LINK_MESSAGES }).toEqual(rules.messages);
    expect({ ...KIND_MESSAGES }).toEqual(rules.kind_messages);
  });

  it.each(rules.other_cases.map((c) => [JSON.stringify(c.label), c.url, c]))('other row %s %s', (_l, _u, c) => {
    const r = validateOther({ label: c.label, url: c.url });
    expect(r.label?.code ?? null).toBe(c.label_code);
    expect(r.url?.code ?? null).toBe(c.url_code);
    if (r.label) expect(r.label.message).toBe(rules.messages[r.label.code]);
    if (r.url) expect(r.url.message).toBe(rules.messages[r.url.code]);
  });

  it('more than 10 other links: too_many_links on links.other, as the server answers', () => {
    const other = Array.from({ length: rules.too_many.rows }, (_, i) => ({ label: `L${i}`, url: `https://l${i}.example.com` }));
    const errs = validateLinks({ ...emptyDraft(), other });
    expect(errs[rules.too_many.field]).toEqual({ code: rules.too_many.code, message: rules.messages[rules.too_many.code] });
    expect(Object.keys(errs)).toEqual([rules.too_many.field]);
  });
});

describe('basics-model (D5)', () => {
  it('phone: 7 to 15 digits, only digits, spaces and + ( ) - .', () => {
    expect(validatePhone('')).toBeNull();
    expect(validatePhone('+1 555 010 0199')).toBeNull();
    expect(validatePhone('(555) 010-0199')).toBeNull();
    expect(validatePhone('12ab')?.message).toBe('Enter a phone number with 7 to 15 digits, like +1 555 010 0199.');
    expect(validatePhone('123456')?.code).toBe('bad_phone');
    expect(validatePhone('1234567890123456')?.code).toBe('bad_phone');
    expect(validatePhone('1   '.repeat(9) + '1')?.code).toBe('bad_phone'); // 37 characters, 10 digits
  });

  it('location and headline lengths, with the exact messages', () => {
    expect(validateLocation('Springfield, Illinois')).toBeNull();
    expect(validateLocation('a'.repeat(101))?.message).toBe('Keep the location under 100 characters.');
    expect(validateHeadline('Data Analyst')).toBeNull();
    expect(validateHeadline('a'.repeat(121))?.message).toBe('Keep the headline under 120 characters.');
    expect(validateHeadline('a\u0007b')?.code).toBe('headline_too_long');
    expect(BASICS_MESSAGES.bad_phone).toContain('7 to 15 digits');
  });
});

describe('import-model (D11, D14)', () => {
  const doc = contract<ImportDoc>('import-doc.json');

  it('groups by section in order, with bullets nested under their role', () => {
    const g = groupBySection(doc.proposals);
    expect(g.map((s) => [s.section, s.items.length])).toEqual([
      ['basics', 4],
      ['summary', 1],
      ['links', 4],
      ['roles', 2],
      ['education', 1],
      ['skills', 2],
    ]);
    expect(g[3]!.items[0]!.bullets.map((b) => b.id)).toEqual(['p10', 'p11']);
  });

  it('same items are set apart (collapsed, no checkbox)', () => {
    const same = doc.proposals.map((p) => (p.id === 'p16' ? { ...p, status: 'same' as const, default_checked: false } : p));
    const skills = groupBySection(same).find((s) => s.section === 'skills')!;
    expect(skills.items.map((i) => i.proposal.id)).toEqual(['p17']);
    expect(skills.same.map((p) => p.id)).toEqual(['p16']);
  });

  it('default ticks: basics new, links, new roles with their bullets, education and skills; never replaces (a headline or summary over the blank stand-in is)', () => {
    expect([...defaultTicks(doc.proposals)]).toEqual(['p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10', 'p11', 'p12', 'p13', 'p14', 'p15', 'p16', 'p17', 'p18']);
  });

  it('ticking a bullet ticks its role and says so; unticking a role unticks its bullets', () => {
    let r = toggleTick(doc.proposals, new Set(), 'p13', true);
    expect([...r.ticked].sort()).toEqual(['p12', 'p13']);
    expect(r.message).toBe('Also ticked the role Junior Analyst.');
    r = toggleTick(doc.proposals, r.ticked, 'p12', false);
    expect([...r.ticked]).toEqual([]);
    expect(r.message).toBe('Unticked 1 bullet.');
    r = toggleTick(doc.proposals, new Set(['p9', 'p10', 'p11']), 'p9', false);
    expect(r.message).toBe('Unticked 2 bullets.');
    r = toggleTick(doc.proposals, new Set(['p9']), 'p10', true);
    expect(r.message).toBe('');
  });

  it('a ticked new role with no ticked bullet is found (role_without_bullets)', () => {
    expect(rolesWithoutBullets(doc.proposals, new Set(['p9', 'p12', 'p13']))).toEqual(['p9']);
    expect(rolesWithoutBullets(doc.proposals, new Set(['p9', 'p10']))).toEqual([]);
  });

  it('typed values win: a proposal for a typed basics field or link kind is disabled', () => {
    const c = conflictsFor(doc.proposals, { basics: { location: 'Springfield, IL' }, links: { linkedin: null, github: null, x: 'https://x.com/demo_jsample', portfolio: 'https://jordan.example.com', other: [] } });
    expect(c).toEqual(new Map([
      ['p4', 1],
      ['p7', 2],
      ['p8', 2],
    ]));
  });

  it('buildApplyRequest matches contract/apply-request.json', () => {
    const want = contract<ApplyRequest>('apply-request.json');
    // The defaults (new roles ticked with their bullets), then the second role unticked.
    const ticked = toggleTick(doc.proposals, defaultTicks(doc.proposals), 'p12', false).ticked;
    const sources = want.sources!;
    expect(buildApplyRequest(doc, ticked, sources)).toEqual(want);
  });

  it('counts the applied entries for the toast', () => {
    expect(entryCount(contract<{ applied: Record<string, number> }>('apply-response.json').applied)).toBe(14);
  });
});

// ------------------------------------------------------------------ the API client (D24)

describe('api.sources (D24)', () => {
  let xhr: ReturnType<typeof installFakeXhr>;
  beforeEach(() => {
    xhr = installFakeXhr();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('get, save, importGet, importDelete and apply call the contract routes', async () => {
    const f = fakeFetch({
      'GET /api/profile/sources': () => contract('sources-doc.json'),
      'PUT /api/profile/sources': () => contract('sources-put-response.json'),
      'GET /api/profile/imports/imp-1765065600000-a1b2c3': () => contract('import-doc.json'),
      'DELETE /api/profile/imports/imp-1765065600000-a1b2c3': () => ({ ok: true }),
      'POST /api/profile/imports/imp-1765065600000-a1b2c3/apply': () => contract('apply-response.json'),
    });
    expect((await api.sources.get()).profile_rev).toBe('3f9a1c0d5e7b2a64');
    const put = contract<Parameters<typeof api.sources.save>[0]>('sources-put-request.json');
    expect((await api.sources.save(put)).backup).toBe('profile.1765065660000.000001.toml');
    expect((await api.sources.importGet('imp-1765065600000-a1b2c3')).proposals).toHaveLength(18);
    expect(await api.sources.importDelete('imp-1765065600000-a1b2c3')).toEqual({ ok: true });
    const a = await api.sources.apply('imp-1765065600000-a1b2c3', contract('apply-request.json'));
    expect(a.applied.links).toBe(4);
    expect(f.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/profile/sources',
      'PUT /api/profile/sources',
      'GET /api/profile/imports/imp-1765065600000-a1b2c3',
      'DELETE /api/profile/imports/imp-1765065600000-a1b2c3',
      'POST /api/profile/imports/imp-1765065600000-a1b2c3/apply',
    ]);
    expect(f.calls[1]!.body).toEqual(put);
  });

  it('keeps errors[] and profile_rev of an error body', async () => {
    fakeFetch({ 'PUT /api/profile/sources': () => ({ status: 400, body: contract('error-invalid-input.json') }) });
    const e = (await api.sources.save({ profile_rev: 'x' }).catch((x: unknown) => x)) as ApiError;
    expect(e.message).toBe('Some details need attention.');
    expect((e.body as { errors: unknown[] }).errors).toHaveLength(3);
    expect(e.code).toBe('invalid_input');
  });

  it('upload: multipart XHR with progress, then the ImportDoc', async () => {
    const seen: number[] = [];
    let uploaded = false;
    const file = new File(['%PDF-1.4 demo'], 'demo-resume.pdf', { type: 'application/pdf' });
    const p = api.sources.upload(file, { onProgress: (pct) => seen.push(pct), onUploaded: () => (uploaded = true) });
    const x = FakeXhr.last!;
    expect(x.method).toBe('POST');
    expect(x.url).toBe('/api/profile/imports');
    expect((x.body as FormData).get('file')).toBe(file);
    x.progress(5, 10);
    x.progress(10, 10);
    x.uploadDone();
    x.respond(201, contract('import-doc.json'));
    const doc = await p;
    expect(doc.import.id).toBe('imp-1765065600000-a1b2c3');
    expect(seen).toEqual([50, 100]);
    expect(uploaded).toBe(true);
    expect(xhr.count()).toBe(1);
  });

  it('upload: a 413 from the body limit (plain text) reads as file_too_large', async () => {
    const p = api.sources.upload(new File(['x'], 'big.pdf'));
    FakeXhr.last!.respondText(413, 'length limit exceeded');
    await expect(p).rejects.toMatchObject({ status: 413, code: 'file_too_large', message: 'This file is larger than 10 MB.' });
  });

  it('upload: the server message and code of a 422', async () => {
    const p = api.sources.upload(new File(['x'], 'scan.pdf'));
    FakeXhr.last!.respond(422, contract('error-no-text.json'));
    await expect(p).rejects.toMatchObject({ status: 422, code: 'no_text', message: contract<{ error: string }>('error-no-text.json').error });
  });

  it('upload: abort cancels the XHR and rejects as aborted', async () => {
    const c = new AbortController();
    const p = api.sources.upload(new File(['x'], 'a.txt'), { signal: c.signal });
    c.abort();
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
    expect(FakeXhr.last!.aborted).toBe(true);
  });

  it('upload: a network failure is retryable', async () => {
    const p = api.sources.upload(new File(['x'], 'a.txt'));
    FakeXhr.last!.fail();
    const e = (await p.catch((x: unknown) => x)) as ApiError;
    expect(e.kind).toBe('network');
    expect(e.retryable).toBe(true);
  });

  it('busy (429), extract_timeout (504) and 5xx are retryable; profile_changed and no_text are not', async () => {
    const mk = (status: number, code: string) => new ApiError({ status, kind: status >= 500 ? 'server' : 'http', message: 'm', body: { code } });
    expect(mk(429, 'busy').retryable).toBe(true);
    expect(mk(504, 'extract_timeout').retryable).toBe(true);
    expect(mk(409, 'profile_changed').retryable).toBe(false);
    expect(mk(422, 'no_text').retryable).toBe(false);
  });
});

describe('review round 1: the 10-row limit counts only rows with content (D6)', () => {
  it('empty rows do not count toward 10', () => {
    const other = [...Array.from({ length: 10 }, (_, i) => ({ label: `L${i}`, url: `https://l${i}.example.com` })), { label: '', url: '' }];
    expect(validateLinks({ ...emptyDraft(), other })).toEqual({});
  });
});
