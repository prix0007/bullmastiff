import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdfCheck } from '../../api';
import { fakeFetch, until } from '../../../test/fake-fetch';
import { toasts } from '../../lib/toast';
import type { HudStageResumes } from './hud-stage-resumes';
import './hud-stage-resumes';

const report = (pdf_check?: PdfCheck) => ({ match_pct: 60, claim_pct: 0, verified_pct: pdf_check?.status === 'not_verified' ? null : 60, headline: '', total_terms: 0, matched: [], cut: [], gaps: [], unknown: [], trimmed: [], lost_in_pdf: [], pages: 1, confidence: [], confidence_score: 0, rounds: [], source: null, document: [], ...(pdf_check ? { pdf_check } : {}) });

async function open(check?: PdfCheck): Promise<HudStageResumes> {
  const app = { id: 'a', job: 'Sample a', slug: 'a', status: 'generated', notes: '', created_ms: 1, updated_ms: 2, builds: 1, downloads: 0, last_download_ms: null, jd_file: '', pdf: 'x.pdf', tex: '', report: report(check), events: [] };
  fakeFetch({
    'GET /api/applications': () => [app],
    'GET /api/stats': () => ({ total: 1, by_status: { generated: 1 }, avg_match: 60, downloads: 0, top_gaps: [] }),
    'GET /api/runs': () => [],
    'GET /api/account': () => ({ account: null, suggested: null }),
    'GET /api/chat/status': () => ({ available: false }),
    'GET /api/chat/threads': () => ({}),
  });
  const el = document.createElement('hud-stage-resumes') as HudStageResumes;
  el.route = [];
  document.body.append(el);
  await until(() => expect(el.shadowRoot!.querySelector('.mcard[data-app-id="a"]')).not.toBeNull());
  el.shadowRoot!.querySelector<HTMLElement>('.mcard[data-app-id="a"]')!.click();
  await until(() => expect(el.shadowRoot!.querySelector('[data-testid="detail-title"]')?.textContent).toContain('Sample a'));
  return el;
}
const text = (el: Element, id: string) => el.shadowRoot!.querySelector(`[data-testid="${id}"]`)?.textContent?.replace(/\s+/g, ' ').trim();

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  toasts.clear();
  history.replaceState(null, '', '#resumes');
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Resumes: the finished PDF is read back', () => {
  it('says Not verified, with the reason, when the PDF could not be read', async () => {
    const el = await open({ status: 'not_verified', reason: 'the PDF could not be read' });
    expect(text(el, 'pdf-check')).toContain("Not verified The finished PDF couldn't be read back to check it (the PDF could not be read).");
    expect(text(el, 'gauge-verified')).toBe('Not verified');
    expect(el.shadowRoot!.querySelector('[data-testid="pdf-preview"]')).not.toBeNull();
  });

  it('lists what is missing, and what is out of order when nothing is missing', async () => {
    const el = await open({ status: 'problems', missing: ['dates of Analyst, Sample Labs', 'the summary'] });
    expect(text(el, 'pdf-check')).toContain('2 things are missing or garbled in this PDF');
    expect(el.shadowRoot!.querySelectorAll('[data-testid="pdf-check"] li')).toHaveLength(2);
    el.remove();
    const moved = await open({ status: 'problems', out_of_order: ['the summary'] });
    expect(text(moved, 'pdf-check')).toContain('1 thing reads out of order in this PDF');
  });

  it('shows nothing when everything read back, or for a resume from before the check', async () => {
    for (const c of [{ status: 'passed' } as const, undefined]) {
      const el = await open(c);
      expect(text(el, 'pdf-check')).toBeUndefined();
      expect(text(el, 'gauge-verified')).toBe('60.0%');
      el.remove();
    }
  });
});
