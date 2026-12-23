import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toasts } from '../../lib/toast';
import type { OutreachOverview, Reply, SentimentView } from '../../lib/outreach-api';
import { outreachStore } from '../../lib/outreach-store';
import { deep, deepAll, fakeFetch, until } from '../../../test/fake-fetch';
import './hud-stage-inbox';

const NOW = Date.now();
const reply: Reply = {
  id: 'r1',
  app_id: 'acme',
  contact_id: 'c1',
  from: 'Jane Doe <jane@acme.example>',
  subject: 'Re: Hello Jane',
  snippet: 'Are you available for a 30 minute call next week?',
  message_id: 'm1',
  received_ms: NOW,
  sentiment: { label: 'interview', score: 0.9, cues: ['available for a', 'call'] },
  seen: false,
};
function overview(configured: boolean, replies: Reply[] = [reply]): OutreachOverview {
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
const sentiment: SentimentView = {
  summary: { contacted: 1, replied: 1, response_rate: 1, median_hours_to_reply: 2, by_label: { interview: 1 }, net_sentiment: 0.9 },
  apps: [{ app_id: 'acme', job: 'Acme Senior Frontend', sent_ms: NOW, label: 'interview', score: 0.9, snippet: 'call next week', replies: 1 }],
};
const apps = [{ id: 'acme', job: 'Acme Senior Frontend', status: 'interview' }];
const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);

async function mount() {
  const el = document.createElement('hud-stage-inbox');
  document.body.append(el);
  await until(() => expect(q(el, 'replies')).not.toBeNull());
  return el;
}

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  outreachStore.reset();
  toasts.clear();
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('hud-stage-inbox', () => {
  it('is the Inbox view with one h1', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(true), 'GET /api/applications': () => apps, 'GET /api/sentiment': () => sentiment });
    const el = await mount();
    expect(el.getAttribute('data-testid')).toBe('view-inbox');
    expect(el.shadowRoot!.querySelectorAll('h1')).toHaveLength(1);
  });

  it('a reply shows its sentiment label, sender and mission; the summary counts replies', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(true), 'GET /api/applications': () => apps, 'GET /api/sentiment': () => sentiment });
    const el = await mount();
    await until(() => expect(deepAll(el.shadowRoot!, '.reply')).toHaveLength(1));
    expect(deep(el.shadowRoot!, '.reply .sent-label')!.textContent!.trim()).toBe('Interview');
    expect(deep(el.shadowRoot!, '.reply')!.textContent).toContain('Jane Doe <jane@acme.example>');
    expect(deep(el.shadowRoot!, '.reply')!.textContent).toContain('Acme Senior Frontend');
    await until(() => expect(q(el, 'sentiment-summary')!.textContent).toContain('1 of 1 replied'));
    expect(q(el, 'inbox-unread')!.textContent).toContain('1 unread');
  });

  it('opening a reply marks it seen (once) and shows the cues; the toggle reports aria-expanded', async () => {
    let seen = false;
    const f = fakeFetch({
      'GET /api/outreach': () => overview(true, [{ ...reply, seen }]),
      'GET /api/applications': () => apps,
      'GET /api/sentiment': () => sentiment,
      'POST /api/replies/r1/seen': () => {
        seen = true;
        return { status: 204 };
      },
    });
    const el = await mount();
    await until(() => expect(deep(el.shadowRoot!, '.reply button.toggle')).not.toBeNull());
    const toggle = deep(el.shadowRoot!, '.reply button.toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    await until(() => expect(f.calls.filter((c) => c.path === '/api/replies/r1/seen')).toHaveLength(1));
    await until(() => expect(deep(el.shadowRoot!, '.reply button.toggle')!.getAttribute('aria-expanded')).toBe('true'));
    expect(deep(el.shadowRoot!, '.reply')!.textContent).toContain('available for a');
    await until(() => expect(q(el, 'inbox-unread')).toBeNull());
  });

  it('a long sender is readable without a mouse: the open reply shows it whole, wrapped (no-hidden-text inbox-2)', async () => {
    const from = 'Maximiliana Featherstonehaugh-Worthington <maximiliana.featherstonehaugh-worthington.talent-acquisition@example.com>';
    fakeFetch({ 'GET /api/outreach': () => overview(true, [{ ...reply, from }]), 'GET /api/applications': () => apps, 'GET /api/sentiment': () => sentiment });
    const el = await mount();
    await until(() => expect(deep(el.shadowRoot!, '.reply sl-tooltip')).not.toBeNull());
    // Hover keeps its tooltip (hover-only on a row, D6); the open state drops the ellipsis.
    expect(deep(el.shadowRoot!, '.reply sl-tooltip')!.getAttribute('content')).toBe(from);
    const styles = (customElements.get('hud-stage-inbox') as unknown as { styles: Array<{ cssText: string }> }).styles;
    const css = styles.map((x) => x.cssText).join('\n').replace(/\s+/g, ' ');
    expect(css).toMatch(/\.toggle\[aria-expanded=['"]true['"]\] \.from \{[^}]*white-space: normal/);
    expect(css).toMatch(/\.toggle\[aria-expanded=['"]true['"]\] \.from \{[^}]*overflow-wrap: anywhere/);
  });

  it('Check inbox now: progress, then the result, and the lists refresh', async () => {
    let checked = false;
    const f = fakeFetch({
      'GET /api/outreach': () => overview(true, checked ? [reply] : []),
      'GET /api/applications': () => apps,
      'GET /api/sentiment': () => sentiment,
      'POST /api/inbox/check': async () => {
        await new Promise((r) => setTimeout(r, 20));
        checked = true;
        return { new: 1, checked: 1 };
      },
    });
    const el = await mount();
    const btn = q<HTMLButtonElement>(el, 'inbox-check')!;
    expect(btn.querySelector('sl-icon')?.getAttribute('name')).toBe('arrow-clockwise');
    btn.click();
    await until(() => expect(q(el, 'inbox-check')!.getAttribute('aria-busy')).toBe('true'));
    await until(() => expect(deepAll(el.shadowRoot!, '.reply')).toHaveLength(1));
    expect(toasts.list().map((t) => t.message)).toContain('1 new reply');
    expect(f.calls.filter((c) => c.path === '/api/inbox/check')).toHaveLength(1);
  });

  it('without Gmail: Check inbox is disabled with the reason, and the empty list offers Connect Gmail', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(false, []), 'GET /api/applications': () => apps, 'GET /api/sentiment': () => ({ summary: { ...sentiment.summary, contacted: 0, replied: 0 }, apps: [] }) });
    const el = await mount();
    const btn = q<HTMLButtonElement>(el, 'inbox-check')!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toMatch(/Connect Gmail first/);
    const link = deep<HTMLAnchorElement>(el.shadowRoot!, '[data-testid="replies"] a[href="#settings-connections-gmail"]');
    expect(link?.textContent).toContain('Connect Gmail');
  });

  it('a failed check keeps the list and offers Retry inline', async () => {
    fakeFetch({
      'GET /api/outreach': () => overview(true),
      'GET /api/applications': () => apps,
      'GET /api/sentiment': () => sentiment,
      'POST /api/inbox/check': () => ({ status: 502, body: { error: 'IMAP login failed' } }),
    });
    const el = await mount();
    q(el, 'inbox-check')!.click();
    await until(() => expect(deep(el.shadowRoot!, '[role="alert"]')?.textContent).toContain('IMAP login failed'));
    expect(deep(el.shadowRoot!, '[role="alert"] button.retry')).not.toBeNull();
    expect(deepAll(el.shadowRoot!, '.reply')).toHaveLength(1);
  });
});
