// Round 12, group 4 (a5-3, a5-6): the generator drawer. After a draft opens, focus lands on the
// status ("Draft, not approved") at the top, never on Approve; Approve asks a named confirm first (as
// Letters does); an answer whose own hint asks for the user's input is not shown as "Answered".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerItem, Application, GeneratedDoc } from '../src/api';
import '../src/stages/resumes/hud-generator';
import { approveConfirmLabel, itemChip } from '../src/stages/resumes/generator-model';
import { deepActiveElement } from '../src/lib/keys';
import { resetAnnouncements } from '../src/lib/announce';
import { deep, fakeFetch, until } from './fake-fetch';
import { ensureSrStatus, srStatus } from './helpers';

const app: Application = { id: 'a', job: 'Job a', slug: 'a', status: 'draft', notes: '', created_ms: 0 } as unknown as Application;

const doc = (over: Partial<GeneratedDoc> = {}): GeneratedDoc => ({
  id: 'doc-a',
  kind: 'cover_letter',
  label: 'Cover letter',
  app_id: 'a',
  job: 'Job a',
  company: null,
  role: null,
  questions: [],
  status: 'draft',
  watermarked: true,
  body: 'Dear team,',
  word_count: 2,
  covered: [],
  missing: [],
  notes: [],
  items: [],
  guard: { ok: true, polish_requested: false, polish_applied: false },
  polished: false,
  version: 3,
  created_ms: 1,
  updated_ms: 1,
  approved_ms: null,
  edited: false,
  pdf_url: '/pdf/doc/doc-a',
  ...over,
});

type Gen = HTMLElement & { show: (a: Application, k: 'cover_letter' | 'answers') => void; updateComplete: Promise<boolean> };

async function panel(): Promise<Gen> {
  const el = document.createElement('hud-generator') as Gen;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const q = (el: Element, sel: string) => deep<HTMLElement>(el.shadowRoot!, sel);
const active = () => deepActiveElement();

beforeEach(() => {
  ensureSrStatus();
  resetAnnouncements();
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('a5-6: the answer chip', () => {
  const it_ = (over: Partial<AnswerItem>): AnswerItem => ({ question: 'Q?', answered: true, note: null, ...over });

  it('is Answered (ok) only for an answer that needs nothing more', () => {
    expect(itemChip(it_({}))).toEqual({ text: 'Answered', tone: 'ok', icon: 'check2' });
  });

  it('is "Needs your input" (warn, with an icon) when the answer carries a hint asking for the user', () => {
    const chip = itemChip(it_({ note: 'Add your own reason for wanting to join Globex: the profile cannot say why you want this job.' }));
    expect(chip.text).toBe('Needs your input');
    expect(chip.tone).toBe('warn');
    expect(chip.icon).toBeTruthy();
  });

  it('is "Not answered" (warn, with an icon) when the profile has nothing for it', () => {
    const chip = itemChip(it_({ answered: false, note: 'Your profile has nothing on this. Answer it yourself.' }));
    expect(chip.text).toBe('Not answered');
    expect(chip.tone).toBe('warn');
    expect(chip.icon).toBeTruthy();
  });

  it('renders the chip with its icon in the drawer', async () => {
    fakeFetch({
      'GET /api/documents': () => ({
        documents: [doc({ kind: 'answers', label: 'Application answers', items: [{ question: 'Why us?', answered: true, note: 'Add your own reason.' }] })],
      }),
    });
    const el = await panel();
    el.show(app, 'answers');
    await until(() => expect(q(el, '[data-testid="gen-items"]')).not.toBeNull());
    const chip = q(el, '[data-testid="gen-item-chip"]')!;
    expect(chip.textContent).toContain('Needs your input');
    expect(chip.getAttribute('tone')).toBe('warn');
    expect(chip.querySelector('sl-icon')).not.toBeNull();
  });
});

describe('a5-3: focus after a draft opens, and a named Approve confirm', () => {
  it('the confirm label names the document', () => {
    expect(approveConfirmLabel('Cover letter')).toBe('Confirm: I read this cover letter and approve it');
  });

  it('focuses the status at the top (not Approve) and says "Draft, not approved"', async () => {
    fakeFetch({ 'GET /api/documents': () => ({ documents: [doc()] }) });
    const el = await panel();
    el.show(app, 'cover_letter');
    await until(() => expect(q(el, '[data-testid="gen-doc"]')).not.toBeNull());
    const status = q(el, '[data-testid="gen-doc-status"]')!;
    await until(() => expect(active()).toBe(status));
    expect(status.getAttribute('tabindex')).toBe('-1');
    expect(status.getAttribute('aria-label') ?? status.textContent).toMatch(/Draft, not approved/);
    expect(srStatus()).toMatch(/Draft, not approved/);
  });

  it('Approve arms a named confirm and sends nothing; Cancel disarms and returns focus to Approve', async () => {
    const f = fakeFetch({ 'GET /api/documents': () => ({ documents: [doc()] }) });
    const el = await panel();
    el.show(app, 'cover_letter');
    await until(() => expect(q(el, '[data-testid="gen-approve"]')).not.toBeNull());
    q(el, '[data-testid="gen-approve"]')!.click();
    await until(() => expect(q(el, '[data-testid="gen-approve-confirm"]')).not.toBeNull());
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false);
    const confirm = q(el, '[data-testid="gen-approve-confirm"]')!;
    expect(confirm.getAttribute('label')).toBe('Confirm: I read this cover letter and approve it');
    await until(() => expect(active()).toBe(confirm.shadowRoot!.querySelector('button')));
    q(el, '[data-testid="gen-approve-cancel"]')!.click();
    await until(() => expect(q(el, '[data-testid="gen-approve-confirm"]')).toBeNull());
    await until(() => expect(active()).toBe(q(el, '[data-testid="gen-approve"]')));
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('Escape in the confirm disarms it', async () => {
    fakeFetch({ 'GET /api/documents': () => ({ documents: [doc()] }) });
    const el = await panel();
    el.show(app, 'cover_letter');
    await until(() => expect(q(el, '[data-testid="gen-approve"]')).not.toBeNull());
    q(el, '[data-testid="gen-approve"]')!.click();
    await until(() => expect(q(el, '[data-testid="gen-approve-row"]')).not.toBeNull());
    q(el, '[data-testid="gen-approve-row"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    await until(() => expect(q(el, '[data-testid="gen-approve-confirm"]')).toBeNull());
  });

  it('the confirm approves; then the status says Approved', async () => {
    const f = fakeFetch({
      'GET /api/documents': () => ({ documents: [doc()] }),
      'POST /api/documents/doc-a/approve': () => doc({ status: 'approved', approved_ms: 2, version: 4 }),
    });
    const el = await panel();
    el.show(app, 'cover_letter');
    await until(() => expect(q(el, '[data-testid="gen-approve"]')).not.toBeNull());
    q(el, '[data-testid="gen-approve"]')!.click();
    await until(() => expect(q(el, '[data-testid="gen-approve-confirm"]')).not.toBeNull());
    q(el, '[data-testid="gen-approve-confirm"]')!.shadowRoot!.querySelector('button')!.click();
    await until(() => expect(q(el, '[data-testid="gen-status"]')!.textContent).toContain('Approved'));
    expect(f.calls.find((c) => c.path === '/api/documents/doc-a/approve')?.body).toMatchObject({ confirm: true, version: 3 });
  });
});
