/**
 * polish-ui-components G4: Pipeline and Inbox migrate to the standard controls (design.md D1-D15)
 * and fix the p3 audit findings. Layout and geometry are checked in e2e/polish-g4.spec.js; this
 * file checks the markup, the controls and the style rules.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Application, AppStatus } from '../src/api';
import type { OutreachOverview, Reply, SentimentView } from '../src/lib/outreach-api';
import { outreachStore } from '../src/lib/outreach-store';
import { toasts } from '../src/lib/toast';
import { labelText, pillText } from '../src/stages/inbox/logic';
import '../src/stages/inbox/hud-stage-inbox';
import '../src/stages/pipeline/hud-stage-pipeline';
import { deep, deepAll, fakeFetch, until } from './fake-fetch';
import { ensureSrStatus } from './helpers';

type El = HTMLElement & { updateComplete: Promise<boolean> };

const cssOf = (tag: string) =>
  (customElements.get(tag) as unknown as { styles: unknown })
    ? ([(customElements.get(tag) as unknown as { styles: unknown }).styles] as unknown[])
        .flat(Infinity as 1)
        .map((s) => (s as { cssText?: string }).cssText ?? '')
        .join('\n')
    : '';

// ------------------------------------------------------------------ Pipeline
const app = (id: string, status: AppStatus, job: string): Application =>
  ({ id, job, slug: id, status, notes: '', created_ms: 1, updated_ms: Date.now(), builds: 1, downloads: 0, last_download_ms: null, jd_file: '', pdf: '', tex: '', report: { match_pct: 82, source: null }, events: [] }) as unknown as Application;

async function mountPipeline(): Promise<El> {
  const el = document.createElement('hud-stage-pipeline') as El;
  document.body.append(el);
  await until(() => expect(deep(el.shadowRoot!, '[data-app-id="novalabs"]')).not.toBeNull());
  return el;
}
const column = (el: Element, id: string) => deep(el.shadowRoot!, `[data-testid="col-${id}"]`)!;

describe('polish G4: Pipeline', () => {
  beforeEach(() => {
    ensureSrStatus();
    fakeFetch({ 'GET /api/applications': () => [app('novalabs', 'applied', 'Nova Labs Analytics Engineer'), app('wayne', 'generated', 'Wayne Frontend Developer')] });
  });
  afterEach(() => {
    document.body.querySelectorAll('hud-stage-pipeline').forEach((e) => e.remove());
    toasts.clear();
  });

  it('p3-9: every column count is an sl-badge, with a spoken unit', async () => {
    const el = await mountPipeline();
    for (const c of ['generated', 'applied', 'interview', 'offer', 'rejected']) {
      const badge = deep(column(el, c), '[data-testid="col-count"]')!;
      expect(badge.tagName, c).toBe('SL-BADGE');
      expect(badge.hasAttribute('pill'), c).toBe(true);
    }
    expect(deep(column(el, 'applied'), '[data-testid="col-count"]')!.textContent!.trim()).toBe('1');
    expect(deep(column(el, 'applied'), 'h2')!.textContent!.replace(/\s+/g, ' ')).toMatch(/Applied 1 card\b/);
    expect(deep(column(el, 'applied'), '[data-testid="col-count"]')!.getAttribute('variant')).toBe('primary');
    expect(deep(column(el, 'offer'), '[data-testid="col-count"]')!.getAttribute('variant')).toBe('neutral');
  });

  it('p3-11: Move to… has a label, the current column shown disabled, icons, and a chevron', async () => {
    const el = await mountPipeline();
    const card = deep(column(el, 'applied'), '[data-app-id="novalabs"]')!;
    const dd = deep(card, '[data-testid="move-to"]')!;
    expect(dd.tagName).toBe('SL-DROPDOWN');
    expect(deep(dd, 'button[slot="trigger"] sl-icon.chev')?.getAttribute('name')).toBe('chevron-down');
    expect(deep(dd, 'sl-menu > sl-menu-label')?.textContent).toMatch(/Move to/);
    const items = deepAll(dd, 'sl-menu-item');
    expect(items.map((i) => i.getAttribute('value'))).toEqual(['generated', 'applied', 'interview', 'offer', 'rejected']);
    const current = items.find((i) => i.getAttribute('value') === 'applied')!;
    expect(current.hasAttribute('disabled')).toBe(true);
    expect(current.textContent).toMatch(/Current/);
    for (const i of items) expect(i.querySelector('sl-icon[slot="prefix"]'), i.getAttribute('value')!).not.toBeNull();
  });

  it('Controls: the keyboard help is an icon-only button with a tooltip that shows #pipeline-help', async () => {
    const el = await mountPipeline();
    const btn = deep<HTMLButtonElement>(el.shadowRoot!, '[data-testid="pipeline-keys"]')!;
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.classList.contains('icon-only')).toBe(true);
    expect(btn.getAttribute('aria-label')).toMatch(/keyboard/i);
    expect(btn.closest('sl-tooltip')).not.toBeNull();
    expect(btn.getAttribute('aria-controls')).toBe('pipeline-help');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    const help = deep(el.shadowRoot!, '#pipeline-help')!;
    expect(help.hidden).toBe(true);
    btn.click();
    await el.updateComplete;
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(help.hidden).toBe(false);
    expect(help.textContent).toContain('Space');
  });

  it('p3-8 (pipeline-rejected-column-and-cards): Rejected is a board column with the same header and badge', async () => {
    const el = await mountPipeline();
    const rej = column(el, 'rejected');
    expect(rej.tagName).toBe('SECTION');
    expect(rej.parentElement!.classList.contains('board')).toBe(true);
    expect(rej.querySelector('h2 [data-testid="col-count"]')).not.toBeNull();
    const css = cssOf('hud-stage-pipeline');
    expect(css).not.toMatch(/auto-fill,\s*minmax\(220px/);
    expect(css).toMatch(/repeat\(5, minmax\(0, 1fr\)\)/);
  });

  it('p3-7, p3-10, p3-1 and the spinner: the style rules', () => {
    const css = cssOf('hud-stage-pipeline');
    // One loader primitive: the local .spinner and its keyframes are gone.
    expect(css).not.toMatch(/\.spinner\b/);
    expect(css).not.toMatch(/@keyframes spin\b/);
    // Columns stretch to one bottom edge.
    expect(css).not.toMatch(/\.board\s*\{[^}]*align-items:\s*start/);
    // Cards have a hover state.
    expect(css).toMatch(/\.card:hover/);
    // One column below 600.
    expect(css).toMatch(/@media \(max-width: 599px\)/);
    // Focus is the token outline, not the legacy ring.
    expect(css).not.toMatch(/var\(--focus-ring\)/);
  });
});

// ------------------------------------------------------------------ Inbox
const NOW = Date.now();
const reply = (extra: Partial<Reply> = {}): Reply => ({
  id: 'r1',
  app_id: 'acme',
  contact_id: 'c1',
  from: 'Jane Doe <jane.doe.with.a.long.address@acme.example>',
  subject: 'Re: Hello Jane',
  snippet: 'Are you available for a 30 minute call next week?',
  message_id: 'm1',
  received_ms: NOW,
  sentiment: { label: 'interview', score: 0.9, cues: ['available for a'] },
  seen: false,
  ...extra,
});
function overview(configured: boolean, replies: Reply[]): OutreachOverview {
  return {
    contacts: [],
    emails: [],
    replies,
    due_follow_ups: [],
    sent_today: 0,
    unseen_replies: replies.filter((r) => !r.seen).length,
    settings: { email: configured ? 'jordan.sample@example.com' : null, from_name: '', daily_cap: 20, follow_up_days: 5, configured, polish_available: false, last_check_ms: NOW - 60_000, last_error: null },
  };
}
const sentiment = (contacted = 3): SentimentView => ({
  summary: { contacted, replied: contacted, response_rate: 1, median_hours_to_reply: 2, by_label: contacted ? { interview: 1, positive: 1, rejection: 1 } : {}, net_sentiment: 0.2 },
  apps: [],
});
const apps = [{ id: 'acme', job: 'Acme Senior Frontend', status: 'interview' }];

async function mountInbox(configured = true, replies: Reply[] = [reply(), reply({ id: 'r2', seen: true, sentiment: { label: 'rejection', score: -0.5, cues: [] } })], contacted = 3): Promise<El> {
  fakeFetch({ 'GET /api/outreach': () => overview(configured, replies), 'GET /api/applications': () => apps, 'GET /api/sentiment': () => sentiment(contacted) });
  const el = document.createElement('hud-stage-inbox') as El;
  document.body.append(el);
  await until(() => expect(deep(el.shadowRoot!, '[data-testid="replies"]')).not.toBeNull());
  await until(() => expect(deep(el.shadowRoot!, '[data-testid="sentiment-summary"]')!.textContent).not.toContain('Loading'));
  return el;
}

describe('polish G4: Inbox', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="sr-status" role="status"></div>';
    outreachStore.reset();
    toasts.clear();
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('p3-2: Replies come first in the reading order', async () => {
    const el = await mountInbox();
    const panels = [...el.shadowRoot!.querySelectorAll('section.panel')].map((s) => s.getAttribute('aria-labelledby'));
    expect(panels).toEqual(['h-replies', 'h-sentiment']);
  });

  it('p3-12, p3-6, p3-3: an unread reply has a real "New" badge, the toggle a chevron, the address a tooltip', async () => {
    const el = await mountInbox();
    await until(() => expect(deepAll(el.shadowRoot!, '.reply')).toHaveLength(2));
    const [unread, read] = deepAll(el.shadowRoot!, '.reply');
    const badge = unread!.querySelector('[data-testid="reply-new"]')!;
    expect(badge.tagName).toBe('SL-BADGE');
    expect(badge.textContent!.trim()).toBe('New');
    expect(read!.querySelector('[data-testid="reply-new"]')).toBeNull();
    expect(cssOf('hud-stage-inbox')).not.toMatch(/\.toggle::after/);
    const toggle = unread!.querySelector('button.toggle')!;
    expect(toggle.querySelector('sl-icon.chev')?.getAttribute('name')).toBe('chevron-down');
    const tip = toggle.closest('sl-tooltip')!;
    expect(tip).not.toBeNull();
    expect(tip.getAttribute('content')).toBe('Jane Doe <jane.doe.with.a.long.address@acme.example>');
    expect(toggle.querySelector('.from')).not.toBeNull();
  });

  it('p3-5: read and unread replies draw the same border box', () => {
    const css = cssOf('hud-stage-inbox');
    expect(css).toMatch(/\.reply\s*\{[^}]*border-left:\s*3px solid transparent/);
    expect(css).toMatch(/\.reply\.unseen\s*\{[^}]*border-left-color:\s*var\(--accent\)/);
  });

  it('p3-16: pills use sentence case and the label bars their tone', async () => {
    expect(pillText('interview')).toBe('Interview');
    expect(pillText('auto_reply')).toBe('Auto reply');
    expect(pillText(null)).toBe('Neutral');
    expect(labelText('auto_reply')).toBe('auto reply');
    const el = await mountInbox();
    await until(() => expect(deepAll(el.shadowRoot!, '.funnel .fb i')).toHaveLength(3));
    expect(deepAll(el.shadowRoot!, '.funnel .fb i').map((i) => i.className)).toEqual(['interview', 'positive', 'rejection']);
    expect(deep(el.shadowRoot!, '.reply .sent-label')!.textContent!.trim()).toBe('Interview');
    const css = cssOf('hud-stage-inbox');
    expect(css).toMatch(/\.fb i\.rejection/);
  });

  it('p3-17, p3-9: the unread count is an sl-badge, so both panel headings keep one height', async () => {
    const el = await mountInbox();
    const unread = deep(el.shadowRoot!, '[data-testid="inbox-unread"]')!;
    expect(unread.tagName).toBe('SL-BADGE');
    expect(unread.textContent).toContain('1 unread');
  });

  it('p3-15: empty states are compact rows with the CTA inline', async () => {
    // Without Gmail the replies list is the stage's empty state, not a compact row (desktop-first-run D9).
    const el = await mountInbox(false, [], 0);
    const replies = deep(el.shadowRoot!, '[data-testid="replies"] [data-testid="inbox-connect"]')!;
    expect(replies).not.toBeNull();
    expect(replies.querySelector('a.btn.primary[href="#settings-connections-gmail"]')).not.toBeNull();
    const sent = deep(el.shadowRoot!, '[data-testid="sentiment-summary"] .empty-row')!;
    expect(sent.querySelector('a.btn[href="#outreach"]')).not.toBeNull();
  });

  it('Controls: no local spinner copies', () => {
    expect(cssOf('hud-stage-inbox')).not.toMatch(/\.spinner\b/);
  });
});
