// v2 final: UI for the generators (Resumes → Generate), Settings → Privacy & data and the audit log
// (openspec/changes/v2-p6-hardening T3). The API client, the pure models and the Settings tab list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, urls } from '../src/api';
import { GENERATORS, generatorByKind, parseQuestions, replaceWarning, statusBadge, stepsView } from '../src/stages/resumes/generator-model';
import { AUDIT_KINDS, DELETE_PHRASE, auditKindLabel, auditTime, phraseMatches } from '../src/stages/settings/privacy-model';
import { SETTINGS_TABS } from '../src/stages/settings/tabs';

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];
let reply: (c: Call) => Response = () => new Response('{}', { status: 200 });

beforeEach(() => {
  calls = [];
  reply = () => new Response('{}', { status: 200 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      const c = { method: init.method ?? 'GET', url: String(input), body: init.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(c);
      return reply(c);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

describe('api: generators and documents', () => {
  it('starts a generator by its URL slug and polls, cancels a job', async () => {
    reply = () => json(202, { job_id: 'gen-1', state: 'running', step: 'Selecting evidence' });
    const r = await api.generate.start('cover_letter', { app_id: 'globex', polish: false });
    expect(r.job_id).toBe('gen-1');
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/generate/cover-letter', body: { app_id: 'globex', polish: false } });
    await api.generate.start('interview_prep', { app_id: 'a' });
    expect(calls[1]?.url).toBe('/api/generate/interview-prep');
    await api.generate.start('answers', { app_id: 'a', questions: ['Why us?'] });
    expect(calls[2]).toMatchObject({ url: '/api/generate/answers', body: { questions: ['Why us?'] } });
    reply = () => json(200, { id: 'gen-1', state: 'done' });
    await api.generate.job('gen-1');
    await api.generate.cancel('gen-1');
    expect(calls.slice(3).map((c) => `${c.method} ${c.url}`)).toEqual(['GET /api/generate/jobs/gen-1', 'DELETE /api/generate/jobs/gen-1']);
  });

  it('lists, edits, approves and regenerates documents with the version the user saw', async () => {
    reply = () => json(200, { documents: [] });
    await api.documents.list({ app_id: 'globex', kind: 'answers' });
    expect(calls[0]?.url).toBe('/api/documents?kind=answers&app_id=globex');
    reply = () => json(200, {});
    await api.documents.edit('doc-1', { body: 'x', version: 7 });
    await api.documents.approve('doc-1', 7);
    await api.documents.regenerate('doc-1', { version: 7, confirm: true, polish: false });
    expect(calls.slice(1)).toEqual([
      { method: 'PUT', url: '/api/documents/doc-1', body: { body: 'x', version: 7 } },
      { method: 'POST', url: '/api/documents/doc-1/approve', body: { confirm: true, version: 7 } },
      { method: 'POST', url: '/api/documents/doc-1/regenerate', body: { version: 7, confirm: true, polish: false } },
    ]);
    expect(urls.docPdf('doc-1')).toBe('/pdf/doc/doc-1');
  });
});

describe('api: privacy and data', () => {
  it('delete everything sends the typed phrase', async () => {
    reply = () => json(200, { ok: true, backup: '/tmp/b', first_run: true, removed: {} });
    const r = await api.privacy.deleteAll('delete everything');
    expect(r.backup).toBe('/tmp/b');
    expect(calls[0]).toEqual({ method: 'POST', url: '/api/delete-all', body: { confirm: 'delete everything' } });
  });

  it('reads the audit log with filter and cursor', async () => {
    reply = () => json(200, { entries: [], next_cursor: null });
    await api.privacy.auditLog({ limit: 20 });
    await api.privacy.auditLog({ kind: 'send', limit: 20, cursor: 41 });
    expect(calls.map((c) => c.url)).toEqual(['/api/audit-log?limit=20', '/api/audit-log?kind=send&limit=20&cursor=41']);
  });

  it('export returns the file and its name; a failure is an ApiError', async () => {
    reply = () => json(200, { tables: {} }, { 'Content-Disposition': 'attachment; filename="resume-export-20261206.json"' });
    const r = await api.privacy.exportAll();
    expect(r.filename).toBe('resume-export-20261206.json');
    expect(await r.blob.text()).toContain('tables');
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/export' });
    reply = () => json(500, { error: 'the export failed (disk full); nothing was written' });
    const err = await api.privacy.exportAll().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toContain('disk full');
    expect((err as ApiError).retryable).toBe(true);
  });

  it('export honours cancel', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const err = await api.privacy.exportAll({ signal: ctrl.signal }).catch((e: unknown) => e);
    expect((err as ApiError).kind).toBe('aborted');
  });
});

describe('generator model', () => {
  it('three generators; only the cover letter has a PDF; answers need questions', () => {
    expect(GENERATORS.map((g) => g.kind)).toEqual(['cover_letter', 'answers', 'interview_prep']);
    expect(GENERATORS.map((g) => g.label)).toEqual(['Cover letter', 'Application answers', 'Interview prep']);
    expect(generatorByKind('cover_letter').pdf).toBe(true);
    expect(generatorByKind('answers').pdf).toBe(false);
    expect(generatorByKind('answers').needsQuestions).toBe(true);
    expect(generatorByKind('interview_prep').needsQuestions).toBe(false);
  });

  it('pasted questions: one per line, bullets and numbers stripped, blanks dropped, at most 20', () => {
    expect(parseQuestions('1. Why us?\n\n- What is your notice period?\n  * Salary?  \n2) Visa?')).toEqual(['Why us?', 'What is your notice period?', 'Salary?', 'Visa?']);
    expect(parseQuestions('   \n ')).toEqual([]);
    expect(parseQuestions(Array.from({ length: 25 }, (_, i) => `Q${i}?`).join('\n'))).toHaveLength(20);
  });

  it('regenerate warns before replacing approved or hand-edited text', () => {
    expect(replaceWarning({ status: 'draft', edited: false })).toBeNull();
    expect(replaceWarning({ status: 'approved', edited: false })).toContain('approved');
    expect(replaceWarning({ status: 'draft', edited: true })).toContain('edited');
  });

  it('DRAFT until approved', () => {
    expect(statusBadge({ status: 'draft' })).toEqual({ text: 'DRAFT', tone: 'warn' });
    expect(statusBadge({ status: 'approved' })).toEqual({ text: 'Approved', tone: 'ok' });
  });

  it('steps: done, current and still to come', () => {
    const v = stepsView({ step: 'Checking facts', steps: ['Selecting evidence', 'Polishing', 'Checking facts'], state: 'running' }, true);
    expect(v).toEqual([
      { name: 'Selecting evidence', state: 'done' },
      { name: 'Polishing', state: 'done' },
      { name: 'Checking facts', state: 'current' },
    ]);
    const w = stepsView({ step: 'Selecting evidence', steps: ['Selecting evidence'], state: 'running' }, false);
    expect(w.map((s) => s.name)).toEqual(['Selecting evidence', 'Checking facts']);
    expect(w[1]?.state).toBe('todo');
  });
});

describe('privacy model', () => {
  it('the delete phrase must match exactly (surrounding spaces ignored)', () => {
    expect(DELETE_PHRASE).toBe('delete everything');
    expect(phraseMatches('delete everything')).toBe(true);
    expect(phraseMatches('  delete everything ')).toBe(true);
    expect(phraseMatches('Delete Everything')).toBe(false);
    expect(phraseMatches('delete')).toBe(false);
  });

  it('audit kinds have words', () => {
    expect(AUDIT_KINDS.map((k) => k.id)).toEqual(['send', 'approval', 'profile_edit', 'import', 'export', 'delete']);
    expect(auditKindLabel('profile_edit')).toBe('Profile edit');
    expect(auditKindLabel('mystery')).toBe('mystery');
    expect(auditTime(Date.UTC(2026, 11, 6, 9, 5))).toMatch(/2026/);
  });

  it('Settings has a Privacy & data tab, last', () => {
    expect(SETTINGS_TABS.at(-1)).toMatchObject({ id: 'privacy', label: 'Privacy & data' });
  });
});
