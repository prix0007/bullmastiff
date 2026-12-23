import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, until } from '../../../test/fake-fetch';
import { toasts } from '../../lib/toast';
import type { HudStageResumes } from './hud-stage-resumes';
import './hud-stage-resumes';

const NO_EXPERIENCE = 'Your profile has no work experience yet. Add it in Settings → Profile for a stronger resume.';
const report = (warnings?: string[]) => ({ match_pct: 60, claim_pct: 0, verified_pct: null, headline: '', total_terms: 0, matched: [], cut: [], gaps: [], unknown: [], trimmed: [], lost_in_pdf: [], pages: 1, confidence: [], confidence_score: 0, rounds: [], source: null, document: [], ...(warnings ? { warnings } : {}) });
const app = (id: string, warnings?: string[]) => ({ id, job: `Sample ${id}`, slug: id, status: 'generated', notes: '', created_ms: 1, updated_ms: 2, builds: 1, downloads: 0, last_download_ms: null, jd_file: '', pdf: 'x.pdf', tex: '', report: report(warnings), events: [] });

function routes(apps: unknown[]) {
  return fakeFetch({
    'GET /api/applications': () => apps,
    'GET /api/stats': () => ({ total: apps.length, by_status: { generated: apps.length }, avg_match: 60, downloads: 0, top_gaps: [] }),
    'GET /api/runs': () => [],
    'GET /api/account': () => ({ account: null, suggested: null }),
    'GET /api/chat/status': () => ({ available: false }),
    'GET /api/chat/threads': () => ({}),
  });
}

async function openMission(id: string): Promise<HudStageResumes> {
  const el = document.createElement('hud-stage-resumes') as HudStageResumes;
  el.route = [];
  document.body.append(el);
  await el.updateComplete;
  let card: HTMLElement | null = null;
  await until(() => expect((card = el.shadowRoot!.querySelector<HTMLElement>(`.mcard[data-app-id="${id}"]`))).not.toBeNull());
  card!.click();
  await until(() => expect(el.shadowRoot!.querySelector('[data-testid="detail-title"]')?.textContent).toContain(`Sample ${id}`));
  return el;
}
const notice = (el: Element) => el.shadowRoot!.querySelector<HTMLElement>('[data-testid="build-warnings"]');

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  toasts.clear();
  history.replaceState(null, '', '#resumes');
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Resumes: build warnings from the report (fix-a)', () => {
  it('shows a non-blocking status note above the preview when the build reported one', async () => {
    routes([app('a', [NO_EXPERIENCE])]);
    const el = await openMission('a');
    const n = notice(el);
    expect(n).not.toBeNull();
    expect(n!.getAttribute('role')).toBe('status');
    expect(n!.textContent!.replace(/\s+/g, ' ')).toContain(NO_EXPERIENCE);
    // The fix is one click away: Settings → Profile is a link there.
    expect(n!.querySelector('a')?.getAttribute('href')).toBe('#settings-profile');
    // Non-blocking: the PDF preview is still there.
    expect(el.shadowRoot!.querySelector('[data-testid="pdf-preview"]')).not.toBeNull();
  });

  it('shows nothing for a report without warnings, including one built before the field existed', async () => {
    routes([app('b', []), app('c')]);
    const el = await openMission('b');
    expect(notice(el)).toBeNull();
    el.shadowRoot!.querySelector<HTMLElement>('.mcard[data-app-id="c"]')!.click();
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="detail-title"]')?.textContent).toContain('Sample c'));
    expect(notice(el)).toBeNull();
  });
});
