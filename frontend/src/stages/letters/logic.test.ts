import { describe, expect, it } from 'vitest';
import type { Letter, Recommender } from '../../lib/outreach-api';
import { approveConfirmLabel, approveConfirmParts, evidenceGroups, existingLetter, generateAction, letterTitle, recommenderHeadline, recommenderMeta, recommenderOption, renderStateText, reviewConfirmLabel, serverFieldError, statusText, validateRecommender } from './logic';

const rec: Recommender = { id: 'r1', name: 'Alex Kim', title: 'Engineering Manager', org: 'Northwind Analytics', email: 'alex@northwind.example', relationship: 'manager', known_since: '2023', notes: '', evidence: ['exp/0/b/0'] };
const letter = (extra: Partial<Letter> = {}): Letter => ({
  id: 'lor-1',
  recommender_id: 'r1',
  app_id: 'acme',
  addressee: 'Dear Acme Hiring Committee',
  body: 'I recommend',
  status: 'draft',
  created_ms: 1,
  updated_ms: 2,
  sent_for_review_ms: null,
  approved_ms: null,
  polished: false,
  pdf: null,
  ...extra,
});

describe('letters logic', () => {
  it('groups the evidence catalogue by role, keeping profile order', () => {
    const groups = evidenceGroups([
      { id: 'a', section: 'DA · Northwind Analytics', text: 'one' },
      { id: 'b', section: 'DA · Northwind Analytics', text: 'two' },
      { id: 'c', section: 'Dev · Other', text: 'three' },
    ]);
    expect(groups.map((g) => [g.section, g.items.map((i) => i.id)])).toEqual([
      ['DA · Northwind Analytics', ['a', 'b']],
      ['Dev · Other', ['c']],
    ]);
  });

  it('existingLetter finds the letter for this recommender and target (General = no app)', () => {
    const ls = [letter(), letter({ id: 'lor-2', app_id: null })];
    expect(existingLetter(ls, 'r1', 'acme')?.id).toBe('lor-1');
    expect(existingLetter(ls, 'r1', null)?.id).toBe('lor-2');
    expect(existingLetter(ls, 'r2', 'acme')).toBeUndefined();
  });

  it('Draft letter: disabled with the reason until a recommender exists', () => {
    expect(generateAction({ hasRecommenders: false, existing: undefined, editorOpen: false })).toEqual({
      label: 'Draft letter',
      disabled: true,
      title: 'Add a recommender first (the form on the left)',
      // desktop-first-run D9: the form's Save recommender is the stage's one primary until then.
      primary: false,
    });
  });

  it('Draft letter is the primary only while no letter is open; an existing draft becomes "Open draft" (secondary, no duplicate)', () => {
    expect(generateAction({ hasRecommenders: true, existing: undefined, editorOpen: false })).toMatchObject({ label: 'Draft letter', disabled: false, primary: true });
    expect(generateAction({ hasRecommenders: true, existing: undefined, editorOpen: true })).toMatchObject({ label: 'Draft letter', primary: false });
    expect(generateAction({ hasRecommenders: true, existing: letter(), editorOpen: false })).toMatchObject({ label: 'Open draft', primary: false, title: expect.stringMatching(/no duplicate/) });
  });

  it('status, preview and confirm wording', () => {
    expect(statusText('sent_for_review')).toBe('sent for review');
    expect(statusText('approved')).toBe('approved');
    expect(renderStateText(true)).toBe('Preview: DRAFT watermark (not yet approved)');
    expect(renderStateText(false)).toBe('Preview: final (approved, no watermark)');
    expect(approveConfirmLabel(rec)).toBe('Confirm: Alex Kim reviewed and approved this exact text');
    expect(reviewConfirmLabel(rec)).toBe('Confirm: email the draft to alex@northwind.example');
  });

  // no-hidden-text outreach-1: the name is its own part, so the confirm can wrap a long unbroken one.
  it('approveConfirmParts names the recommender as the object of the confirm', () => {
    expect(approveConfirmParts(rec)).toEqual({ lead: 'Confirm: ', object: 'Alex Kim', tail: ' reviewed and approved this exact text' });
    expect(approveConfirmParts(undefined)).toEqual({ lead: 'Confirm: ', object: 'the recommender', tail: ' reviewed and approved this exact text' });
    const p = approveConfirmParts(rec);
    expect(`${p.lead}${p.object}${p.tail}`).toBe(approveConfirmLabel(rec));
  });

  it('letterTitle names the recommender and the job (or General)', () => {
    const apps = [{ id: 'acme', job: 'Acme Senior Frontend' }];
    expect(letterTitle(letter(), [rec], apps)).toBe('Alex Kim → Acme Senior Frontend');
    expect(letterTitle(letter({ app_id: null }), [rec], apps)).toBe('Alex Kim → General');
  });
});

describe('validateRecommender (mirrors the server: src/generate/lor.rs validate)', () => {
  const ok = { name: 'Alex Kim', email: 'alex@northwind.example', title: 'Engineering Manager', org: 'Northwind Analytics', relationship: 'manager', known_since: '2023', notes: '' };

  it('accepts a complete recommender; notes are optional', () => {
    expect(validateRecommender(ok)).toEqual({});
  });

  it('name, email, title, organization, relationship and known since are required (the server refuses "title is required")', () => {
    const e = validateRecommender({ ...ok, title: ' ', org: '', relationship: '', known_since: '' });
    expect(Object.keys(e).sort()).toEqual(['known_since', 'org', 'relationship', 'title']);
    expect(e.title).toMatch(/title/i);
    expect(validateRecommender({ ...ok, name: '' }).name).toBeTruthy();
  });

  it('checks the email the way the server does', () => {
    expect(validateRecommender({ ...ok, email: 'alex@northwind' }).email).toBeTruthy();
    expect(validateRecommender({ ...ok, email: 'a b@x.io' }).email).toBeTruthy();
    expect(validateRecommender({ ...ok, email: ' Alex@Northwind.example ' }).email).toBeUndefined();
  });

  it('keeps the server length limits', () => {
    expect(validateRecommender({ ...ok, title: 'x'.repeat(121) }).title).toMatch(/120/);
    expect(validateRecommender({ ...ok, relationship: 'x'.repeat(201) }).relationship).toMatch(/200/);
    expect(validateRecommender({ ...ok, known_since: 'x'.repeat(61) }).known_since).toMatch(/60/);
    expect(validateRecommender({ ...ok, notes: 'x'.repeat(3001) }).notes).toBeTruthy();
  });
});

describe('serverFieldError: a server refusal is put on its field', () => {
  it('maps the server messages to the form fields', () => {
    expect(serverFieldError('title is required')).toEqual({ field: 'title', message: 'title is required' });
    expect(serverFieldError('organization is required')?.field).toBe('org');
    expect(serverFieldError('known since must be one line of at most 60 characters')?.field).toBe('known_since');
    expect(serverFieldError('not a valid email address')?.field).toBe('email');
    expect(serverFieldError('disk full')).toBeNull();
  });
});

describe('recommender lines join only what is filled (audit a5-4)', () => {
  it('no dangling separators for empty fields', () => {
    const bare = { ...rec, title: '', org: '', relationship: '', known_since: '' };
    expect(recommenderHeadline(bare)).toBe('');
    expect(recommenderMeta(bare)).toBe('');
    expect(recommenderOption(bare)).toBe('Alex Kim');
    expect(recommenderHeadline({ ...rec, org: '' })).toBe('Engineering Manager');
    expect(recommenderMeta({ ...rec, relationship: '' })).toBe('since 2023');
  });

  it('full recommenders read as before', () => {
    expect(recommenderHeadline(rec)).toBe('Engineering Manager, Northwind Analytics');
    expect(recommenderMeta(rec)).toBe('manager · since 2023');
    expect(recommenderOption(rec)).toBe('Alex Kim · Northwind Analytics');
  });
});
