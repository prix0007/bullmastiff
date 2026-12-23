// pipeline-card-details: a card's emails, next date and details dialog.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Application } from '../src/api';
import { dateText, isSoon, mailEntries, nextDate, type MailDate, type Related } from '../src/stages/pipeline/card-mail';
import { cardOf, missionCompany } from '../src/stages/pipeline/pipeline-model';
import '../src/stages/pipeline/hud-stage-pipeline';
import { deep, deepAll, deepText, fakeFetch, until } from './fake-fetch';
import { ensureSrStatus } from './helpers';

const NOW = new Date(2026, 11, 19, 9).getTime();
const date = (o: Partial<MailDate> = {}): MailDate => ({ kind: 'interview', day: '2026-12-22', time: '10:30', zone: 'IST', approx: false, quote: 'Your interview is on 22 December.', ...o });
const app = (o: Partial<Application> = {}): Application =>
  ({ id: 'globex', job: 'Globex Platform Engineer', slug: 'globex', status: 'applied', notes: 'Ask about the team', created_ms: 1, updated_ms: Date.now(), builds: 2, downloads: 1, last_download_ms: null, jd_file: '', pdf: '', tex: '', report: { match_pct: 82, source: { url: 'javascript:alert(1)', company: 'Acme Recruiting' } }, events: [{ at_ms: 5, kind: 'built', detail: '82% match' }], ...o }) as unknown as Application;
const gmail = (o: object = {}) => ({ id: 'gm-1', from_domain: 'globex.example', subject: 'Interview with Globex', received_ms: 2000, kind: 'interview', label: 'interview', cues: [], snippet: 'We would like to talk.', read: false, gmail_url: 'https://mail.google.com/x', state: 'moved', ...o });
const related = (o: Partial<Related> = {}): Related => ({ gmail: [gmail()], emails: [], replies: [], contacts: [], dates: [date({ day: '2999-12-22' })], ...o }) as unknown as Related;

describe('card-mail rules', () => {
  it('words a date, marks a counted one, and knows today and tomorrow', () => {
    expect(dateText(date(), NOW)).toMatch(/^Interview .*22.*, 10:30$/);
    expect(dateText(date({ kind: 'deadline', time: null, approx: true }), NOW)).toMatch(/^Last date about .*22/);
    expect(dateText(date({ day: '2026-12-19', time: null }), NOW)).toBe('Interview today');
    expect(dateText(date({ day: '2026-12-20' }), NOW)).toBe('Interview tomorrow, 10:30');
    expect(isSoon(date({ day: '2026-12-20' }), NOW)).toBe(true);
    expect(isSoon(date(), NOW)).toBe(false);
  });

  it('the next date skips what is past', () => {
    expect(nextDate([date({ day: '2026-12-18' }), date()], NOW)!.day).toBe('2026-12-22');
    expect(nextDate([date({ day: '2026-12-18' })], NOW)).toBeUndefined();
  });

  it("uses the mission's own company over the listing's, never a guess", () => {
    expect(missionCompany(app({ company: 'Globex', company_by: 'user' }))).toBe('Globex');
    expect(missionCompany(app({ company: 'Maybe Inc', company_by: 'guess' }))).toBe('Acme Recruiting');
    expect(missionCompany(app())).toBe('Acme Recruiting');
    expect(cardOf(app({ company: 'Globex', company_by: 'user' })).role).toBe('Platform Engineer');
  });

  it('lists Gmail, sent and replies together, newest first', () => {
    const r = related({
      emails: [{ id: 'e1', contact_id: 'c1', subject: 'Hello', body: 'Hi', status: 'sent', created_ms: 1000, sent_ms: 3000 }],
      replies: [{ id: 'r1', contact_id: 'c1', subject: 'Re: Hello', snippet: 'Thanks', received_ms: 4000, sentiment: { label: 'auto_reply' }, seen: true }],
      contacts: [{ id: 'c1', name: 'Sam Rivera' }],
    } as unknown as Partial<Related>);
    const m = mailEntries(r);
    expect(m.map((x) => x.key)).toEqual(['r1', 'e1', 'gm-1']);
    expect(m.map((x) => x.who)).toEqual(['From Sam Rivera', 'To Sam Rivera', 'From globex.example']);
    expect(m[0]!.tag).toBe('Auto reply');
    expect(m[2]!.unread).toBe(true);
  });
});

describe('the card and its details dialog', () => {
  let el: HTMLElement & { updateComplete: Promise<boolean> };
  const $ = (id: string) => deep(el.shadowRoot!, `[data-testid="${id}"]`);
  const drawer = () => $('pipeline-details') as HTMLElement & { open: boolean; label: string };
  const card = () => deep(el.shadowRoot!, '.card[data-app-id="globex"]')!;
  const key = (k: string) => card().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true }));
  const focused = () => {
    let a: Element | null = document.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    return a;
  };
  let routes: ReturnType<typeof fakeFetch>;

  beforeEach(async () => {
    ensureSrStatus();
    routes = fakeFetch({
      'GET /api/applications': () => [app()],
      'GET /api/pipeline/mail': () => ({ missions: { globex: { emails: 3, unread: 1, dates: [date({ day: '2999-12-22' })] } } }),
      'GET /api/applications/globex/related': () => related(),
      'GET /api/library': () => ({ items: [{ id: 'd1', title: 'Cover letter', kind_label: 'Cover letter', status_label: 'Draft', updated_ms: 1, source_link: '#/resumes/generate/d1' }] }),
      'PATCH /api/applications/globex': (b) => app(b as Partial<Application>),
    });
    el = document.createElement('hud-stage-pipeline') as typeof el;
    document.body.append(el);
    await until(() => expect($('card-emails')).not.toBeNull());
  });
  afterEach(() => el.remove());

  it('the card shows its emails and next date', () => {
    expect($('card-emails')!.textContent!.trim()).toBe('3 emails · 1 unread');
    expect($('card-emails')!.getAttribute('aria-label')).toBe('3 emails, 1 unread, for Globex Platform Engineer');
    expect($('card-date')!.textContent).toMatch(/Interview/);
    expect(drawer().open).toBe(false);
  });

  it('Enter opens everything related; Close puts focus back on the card', async () => {
    key('Enter');
    await until(() => expect($('details-email')).not.toBeNull());
    expect(drawer().label).toBe('Globex Platform Engineer');
    const facts = deepText($('details-facts')!);
    for (const t of ['Company', 'Acme Recruiting', 'ATS match', '82%']) expect(facts).toContain(t);
    expect(facts, 'an unsafe listing address is never a link').not.toContain('Listing');
    await until(() => expect(deepText(deep(el.shadowRoot!, 'hud-pipeline-details')!.shadowRoot!)).toContain('Ask about the team'));
    expect($('details-dates')!.textContent).toContain('Your interview is on 22 December.');
    expect($('details-history')!.textContent).toContain('Built: 82% match');
    drawer().dispatchEvent(new CustomEvent('hud-drawer-close', { bubbles: true, composed: true }));
    await until(() => expect(drawer().open).toBe(false));
    await until(() => expect(focused()?.getAttribute('data-app-id')).toBe('globex'));
  });

  it('Enter still drops a carried card, and a control on the card keeps its own click', async () => {
    key(' ');
    key('ArrowRight');
    key('Enter');
    await until(() => expect(routes.calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(drawer().open).toBe(false);
    deep<HTMLElement>(card(), '[data-testid="move-to"] button')!.click();
    await el.updateComplete;
    expect(drawer().open).toBe(false);
  });

  it('a click on the card opens it; the emails button goes to Emails', async () => {
    card().click();
    await until(() => expect(drawer().open).toBe(true));
    drawer().dispatchEvent(new CustomEvent('hud-drawer-close', { bubbles: true, composed: true }));
    await until(() => expect(drawer().open).toBe(false));
    $('card-emails')!.click();
    await until(() => expect(focused()?.id).toBe('emails-h'));
  });

  it('emails that fail to load leave the rest, with Retry', async () => {
    routes.set('GET /api/applications/globex/related', () => ({ status: 500, body: { error: 'the database is busy' } }));
    $('card-details')!.click();
    const host = () => deep(el.shadowRoot!, 'hud-pipeline-details')!.shadowRoot!;
    await until(() => expect(deep(host(), 'hud-error')).not.toBeNull());
    expect($('details-history')).not.toBeNull();
    routes.set('GET /api/applications/globex/related', () => related({ gmail: [], dates: [] }));
    deep(host(), 'hud-error')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect($('details-no-emails')).not.toBeNull());
  });

  it('moves from the dialog, and says when a move failed', async () => {
    $('card-details')!.click();
    await until(() => expect($('details-to')).not.toBeNull());
    const sel = $('details-to') as HTMLSelectElement;
    expect(deepAll(sel, 'option').map((o) => o.getAttribute('value'))).toEqual(['', 'generated', 'applied', 'interview', 'offer', 'rejected']);
    routes.set('PATCH /api/applications/globex', () => ({ status: 500, body: { error: 'the database is busy' } }));
    sel.value = 'interview';
    sel.dispatchEvent(new Event('change'));
    await until(() => expect($('details-move')!.getAttribute('aria-disabled')).toBe('false'));
    $('details-move')!.click();
    await until(() => expect($('details-move-error')!.textContent).toContain('the database is busy'));
    expect(drawer().open).toBe(true);
    expect(sel.value, 'the choice stays for another try').toBe('interview');
    expect($('details-said')!.textContent).toBe('');

    const reads = () => routes.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/related')).length;
    const before = reads();
    routes.set('PATCH /api/applications/globex', (b) => app(b as Partial<Application>));
    $('details-move')!.focus();
    $('details-move')!.click();
    await until(() => expect($('details-said')!.textContent).toBe('Moved to Interview.'));
    expect($('details-move-error')!.textContent).toBe('');
    expect(focused(), 'Move keeps the focus').toBe($('details-move'));
    expect($('details-move')!.getAttribute('aria-disabled')).toBe('true');
    expect(sel.value).toBe('');
    await until(() => expect(reads()).toBe(before + 1));
    $('details-move')!.click();
    await until(() => expect($('details-said')!.textContent).toBe('Choose where to move it first.'));
  });
});
