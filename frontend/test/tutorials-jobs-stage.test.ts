import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/stages/jobs/hud-stage-jobs';
import { sandbox } from '../src/tutorials/sandbox';
import { settle } from './helpers';

type Jobs = HTMLElement & { updateComplete: Promise<boolean> };

const feedIds = (el: HTMLElement) => [...(el.shadowRoot?.querySelectorAll<HTMLElement>('#jobs-results .job-row') ?? [])].map((r) => r.dataset.jobId);

async function searchDemo(el: Jobs): Promise<void> {
  const root = el.shadowRoot!;
  const q = root.querySelector<HTMLInputElement>('[data-testid="jobs-query"]')!;
  q.value = 'demo';
  q.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  root.querySelector<HTMLFormElement>('form.bar')!.requestSubmit();
  for (let i = 0; i < 20 && !feedIds(el).length; i++) await settle(el as never);
}

beforeEach(() => {
  sandbox.delayMs = 0;
  // The real server's empty answers; /api/jobs/filter-options has its own shape (improve-job-search).
  const OPTIONS = { regions: [], posted_within: [], work_modes: [], employment_types: [], sources: [], currencies: ['USD'], levels: [] };
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const body = String(url).includes('/api/jobs/filter-options') ? OPTIONS : { items: [], portals: [], categories: [], enabled_count: 0 };
    return new Response(JSON.stringify(body), { status: 200 });
  }));
});

afterEach(() => {
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Jobs around a tutorial sandbox (design D28)', () => {
  it('demo results are gone after the sandbox turns off, also when Jobs was first shown during the tutorial', async () => {
    // The tutorial started elsewhere: the sandbox is on before Jobs exists.
    sandbox.start();
    const el = document.createElement('hud-stage-jobs') as Jobs;
    document.body.append(el);
    await el.updateComplete;
    await searchDemo(el);
    expect(feedIds(el).every((id) => id?.startsWith('tutorial-'))).toBe(true);
    expect(feedIds(el).length).toBeGreaterThan(0);
    expect(el.shadowRoot!.querySelector('[data-testid="job-tutorial-chip"]')?.textContent).toBe('Tutorial');
    sandbox.stop();
    await settle(el as never);
    await settle(el as never);
    expect(feedIds(el)).toEqual([]);
    expect(el.shadowRoot!.querySelector<HTMLInputElement>('[data-testid="jobs-query"]')!.value).toBe('');
  });
});
