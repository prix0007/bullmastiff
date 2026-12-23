// no-hidden-text, task 3.4 (round 13, area "Resume detail"): the resume detail's drawers and panes
// keep long text readable at 1440, 1024 and 390, on a pristine server of their own seeded with the
// long-text workspace (e2e/long-text.helpers.js; FICTIONAL Jordan Sample data):
// - detail-2/3: the auto-apply card (a mocked review session) with an unbroken URL in a site error
//   and an 82-character company in the question line and on the Submit button;
// - detail-5: the Generator's Questions list with a question that holds an unbroken URL;
// - detail-7: the Documents library grouped by job with an unbroken mission name;
// - detail-8: Copy application details (mocked) shows each value in full, not cut by an ellipsis;
// - detail-9: the saved JD wraps its long URL instead of scrolling sideways.
// Each surface: clippedText() finds nothing, no text runs past its drawer or the window, no box
// scrolls sideways, and the page does not scroll sideways.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText, LONG } from './long-text.helpers.js';

const PORT = Number(process.env.HUD_NHT_PORT || 9160);
useOwnServer(test, { port: PORT, name: 'no-hidden-text-detail', env: { RESUME_TEST_SEED: '1' } });
// Not serial: a soft failure on one surface must not skip the others (a failure restarts the worker, which reseeds).

const WIDTHS = [1440, 1024, 390];
const SHOTS = process.env.NHT_SHOTS || 'test-results/no-hidden-text-detail';
/** A realistic unbroken URL from an ATS error message (fictional host). */
const ATS_URL = 'https://boards.greenhouse.example.com/embed/job_app?for=northwindquantumlogisticsappliedroboticsresearch&token=7012345678901234567890&gh_src=northwindcareersportal2026';
/** A question that holds a URL with a long query string. */
const URL_QUESTION = 'Share a link to your portfolio: https://portfolio.example.com/jordansample?utm_source=northwindcareers&utm_campaign=winter2026&gh_jid=7012345678901234';
/** A 60-character mission name with no break opportunity. */
const UNBROKEN = 'NORTHWINDQUANTUMLOGISTICSSENIORSTAFFFRONTENDPLATFORMENGINEER';

let seed;
let answersId;

async function generate(request, slug, body) {
  const res = await request.post(`/api/generate/${slug}`, { data: body });
  expect(res.ok(), await res.text()).toBeTruthy();
  const { job_id } = await res.json();
  let job = null;
  await expect
    .poll(async () => {
      job = await (await request.get(`/api/generate/jobs/${job_id}`)).json();
      return job.state;
    }, { timeout: 60_000, intervals: [300] })
    .toBe('done');
  return job.document;
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  seed = await seedLongText(request, { missions: 8 });
  // A mission whose name has no break opportunity, with a document (the library's group heading).
  const res = await request.post('/api/test/missions', {
    data: { from: seed.template, missions: [{ id: 'long-unbroken', job: UNBROKEN, company: 'Globex', title: 'Frontend Engineer', status: 'generated', match_pct: 70, age_days: 0 }] },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  await generate(request, 'answers', { app_id: 'long-unbroken', questions: ['Why this team?'] });
  const doc = await generate(request, 'answers', { app_id: seed.template, questions: [URL_QUESTION, 'Why do you want to work here?'] });
  answersId = doc.id;
});

async function open(page, width, hash = '#resumes') {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/**
 * In page: text inside `sel` (deep) laid out past its dialog (or the window) once the boxes that
 * clip it inside are applied, and boxes inside it that scroll sideways (fields excepted).
 */
function spills(sel) {
  // Up the flat tree: a slotted node goes to its slot (so content in a drawer finds its dialog).
  const up = (n) => n.assignedSlot || (n.parentNode && n.parentNode.nodeType === 11 ? n.parentNode.host : n.parentNode);
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      all.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  const scope = all.find((el) => el.matches(sel));
  if (!scope) throw new Error(`spills: nothing matches ${sel}`);
  const inScope = (el) => {
    for (let n = el; n; n = up(n)) if (n === scope) return true;
    return false;
  };
  const shown = (el) => {
    for (let n = el; n && n.nodeType === 1; n = up(n)) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || n.getAttribute('aria-hidden') === 'true') return false;
    }
    return true;
  };
  const out = [];
  for (const el of all) {
    if (!inScope(el) || el.matches('input, textarea, select')) continue;
    const cs = getComputedStyle(el);
    if (['auto', 'scroll'].includes(cs.overflowX) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && shown(el)) {
      out.push(`scrolls sideways: ${el.localName}.${el.className} ${el.scrollWidth}>${el.clientWidth}`);
    }
  }
  const seen = new Set();
  for (const el of all) {
    if (!inScope(el)) continue;
    for (const t of el.childNodes) {
      if (t.nodeType !== 3 || !t.textContent.trim() || seen.has(t)) continue;
      seen.add(t);
      if (!shown(el) || el.closest('input, textarea, select, .sr, .vh')) continue;
      let lo = -Infinity;
      let hi = Infinity;
      let box = { left: 0, right: innerWidth };
      for (let n = el; n && n.nodeType === 1; n = up(n)) {
        if (n.localName === 'dialog') {
          box = n.getBoundingClientRect();
          break;
        }
        const c = getComputedStyle(n);
        if (['hidden', 'clip'].includes(c.overflowX)) {
          const r = n.getBoundingClientRect();
          lo = Math.max(lo, r.left);
          hi = Math.min(hi, r.right);
        }
      }
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const r of range.getClientRects()) {
        const left = Math.max(r.left, lo);
        const right = Math.min(r.right, hi);
        if (right - left <= 0 || r.width === 0) continue;
        if (left < box.left - 1 || right > box.right + 1) {
          out.push(`past the edge: ${el.localName}.${el.className} "${t.textContent.trim().slice(0, 60)}" ${Math.round(left)}..${Math.round(right)} not in ${Math.round(box.left)}..${Math.round(box.right)}`);
          break;
        }
      }
    }
  }
  return out;
}

async function check(page, sel, width, name) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/after-${width}-${name}.png` });
  const clipped = await page.evaluate(clippedText, sel);
  const spilled = await page.evaluate(spills, sel);
  const doc = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect.soft(clipped, `${name} at ${width}: clipped text`).toEqual([]);
  expect.soft(spilled, `${name} at ${width}: text past the edge`).toEqual([]);
  expect.soft(doc, `${name} at ${width}: the page scrolls sideways`).toBeLessThanOrEqual(1);
}

// ------------------------------------------------------------------ auto-apply card (mocked session)

const SID = 'ap-1765000000000-abc123';
const field = (f) => ({
  control: 'text', required: false, options: null, max_length: null, blocking: false, note: null, site_error: null,
  can_save_default: false, can_decline: false, draft_doc_id: null, draft_version: null, source: 'profile', status: 'filled', ...f,
});

function snapshot(appId, state) {
  const now = Date.now();
  return {
    session_id: SID, attempt_id: SID, app_id: appId, job: LONG.app, company: LONG.company,
    ats: 'greenhouse', ats_label: 'Greenhouse', listing_url: LONG.url, apply_url: ATS_URL, target_host: 'boards.greenhouse.example.com', employer: 'northwind',
    state, state_since_ms: now, started_ms: now - 60_000, step: 'Check what was filled', progress: null, review_rev: 1,
    fields: [
      field({ id: 'f1', key: 'full_name', group: 'about', label: 'Full name', required: true, value: 'Jordan Sample' }),
      field({ id: 'f2', key: 'email', group: 'about', control: 'email', label: 'Email', required: true, value: LONG.email, site_error: ATS_URL }),
      field({ id: 'f3', key: 'current_company', group: 'about', label: 'Current company', value: LONG.company }),
      field({ id: 'f4', key: 'portfolio', group: 'links', control: 'url', label: 'Website', value: ATS_URL }),
      field({ id: 'f5', key: 'custom_question', group: 'questions', control: 'textarea', label: URL_QUESTION, value: `Here it is: ${ATS_URL}`, source: 'draft_answer' }),
    ],
    blocking: [],
    counts: { filled: 5, needs_you: 0, skipped: 0 },
    documents: { resume: { file: 'Jordan-Sample-Resume.pdf' }, cover_letter: { status: 'none', doc_id: null, version: null }, answers_approved_id: null, answers_draft_id: null },
    handoff: state === 'handoff' ? { reason: 'captcha', message: `The site wants you to finish a check at ${ATS_URL}`, submit_clicked: false } : null,
    site_errors: [{ field_id: null, message: `The site said the form is out of date. Reload it from ${ATS_URL} and try again.` }],
    result: null, error: null, can_cancel: true, can_submit: state === 'review',
    submit_label: `Submit application to ${LONG.company}`,
    cooldown_until_ms: null, event_seq: 3,
    claude: { connected: false, asked: 0, used: 0, failed: false, calls: 0 }, fill_all: false, pages_done: 0, page_line: null,
  };
}

async function mockSession(page, snap) {
  await page.route('**/api/apply/current', (r) => r.fulfill({ json: { session: snap } }));
  await page.route('**/api/apply/sessions/**', (r) => (new URL(r.request().url()).pathname.endsWith('/events') ? r.abort() : r.fulfill({ json: snap })));
}

async function openCard(page) {
  const row = page.getByTestId('activity-apply');
  if (!(await row.isVisible())) await page.getByTestId('activity-toggle').click();
  await row.click();
  await expect(page.getByTestId('apply-card').getByRole('dialog')).toBeVisible();
}

for (const width of WIDTHS) {
  test(`auto-apply card in review: site error URL and the company on Submit stay readable at ${width}`, async ({ page }) => {
    await mockSession(page, snapshot(seed.template, 'review'));
    await open(page, width);
    await openCard(page);
    await expect(page.getByTestId('apply-site-errors')).toBeVisible();
    const submit = page.getByTestId('apply-submit');
    await expect(submit).toBeVisible();
    // The verb of the most consequential button is on screen (detail-3).
    const box = await submit.boundingBox();
    const dlg = await page.getByTestId('apply-card').getByRole('dialog').boundingBox();
    expect.soft(box.x, "Submit starts inside the drawer").toBeGreaterThanOrEqual(dlg.x - 1);
    expect.soft(box.x + box.width, "Submit ends inside the drawer").toBeLessThanOrEqual(dlg.x + dlg.width + 1);
    await check(page, 'hud-apply-card', width, 'apply-card');
  });
}

test('auto-apply card in handoff: the site message with a URL wraps at 390', async ({ page }) => {
  await mockSession(page, snapshot(seed.template, 'handoff'));
  await open(page, 390);
  await openCard(page);
  await expect(page.getByTestId('apply-handoff')).toBeVisible();
  await check(page, 'hud-apply-card', 390, 'apply-handoff');
});

// ------------------------------------------------------------------ Copy application details (mocked)

for (const width of WIDTHS) {
  test(`Copy application details shows each value in full at ${width}`, async ({ page }) => {
    const rows = [
      { key: 'full_name', label: 'Full name', value: 'Jordan Sample', source: 'profile', copyable: true, note: null },
      { key: 'email', label: 'Email', value: LONG.email, source: 'profile', copyable: true, note: null },
      { key: 'current_company', label: 'Current company', value: LONG.company, source: 'profile', copyable: true, note: null },
      { key: 'portfolio', label: 'Website', value: 'https://example.com/in/jordan-sample-frontend-platform', source: 'profile', copyable: true, note: null },
      { key: 'other_link', label: 'Other link', value: ATS_URL, source: 'profile', copyable: true, note: null },
    ];
    await page.route('**/api/apply/*/details', (r) =>
      r.fulfill({ json: { app_id: seed.template, job: LONG.app, company: LONG.company, listing_url: LONG.url, rows, resume: { file: 'Jordan-Sample-Resume.pdf', download_url: `/download/${seed.template}` }, cover_letter: { status: 'none', doc_id: null, text: null, pdf_url: null } } }),
    );
    await open(page, width);
    const card = page.getByTestId('mission-log').locator(`[data-app-id="${seed.template}"]`);
    await card.getByTestId('apply-btn').click();
    await page.getByRole('menu', { name: 'Apply' }).getByTestId('apply-copy-details').click();
    await expect(page.getByTestId('apply-detail').first()).toBeVisible();
    // Visible in full (detail-8): a title shows on hover only, not on touch or keyboard.
    const cut = await page.getByTestId('apply-detail').evaluateAll((els) =>
      els.flatMap((li) => [...li.querySelectorAll('.value > *')].filter((v) => v.scrollWidth > v.clientWidth + 1).map((v) => v.textContent.trim())),
    );
    expect.soft(cut, `values cut at ${width}`).toEqual([]);
    await check(page, 'hud-apply-details', width, 'apply-details');
  });
}

// ------------------------------------------------------------------ Generator Questions

for (const width of WIDTHS) {
  test(`Generator: a question with a URL wraps inside the drawer at ${width}`, async ({ page }) => {
    await open(page, width, `#/resumes/documents/answers/${answersId}`);
    await page.getByTestId('doc-pane').getByTestId('doc-open-source').click();
    const gen = page.getByTestId('generator');
    await expect(gen.getByTestId('gen-items')).toBeVisible();
    await expect(gen.getByTestId('gen-items')).toContainText('utm_campaign=winter2026');
    await check(page, '[data-testid="generator"]', width, 'generator');
  });
}

// ------------------------------------------------------------------ Documents library and reading pane

for (const width of WIDTHS) {
  test(`Documents grouped by job: an unbroken mission name wraps and keeps its count at ${width}`, async ({ page }) => {
    await open(page, width, '#/resumes/documents');
    await expect(page.getByTestId('doc-result')).toHaveText(/document|shown/);
    const group = page.getByTestId('doc-group');
    await group.click();
    await expect(group).toHaveAttribute('aria-pressed', 'true');
    const head = page.locator('h3.group-head', { hasText: UNBROKEN });
    await expect(head).toBeVisible();
    await head.scrollIntoViewIfNeeded();
    await expect.soft(head.locator('sl-badge'), 'the count stays on screen').toBeInViewport({ ratio: 1, timeout: 5_000 });
    await check(page, 'hud-documents', width, 'documents-grouped');
  });

  test(`Documents reading pane: answers with a URL question at ${width}`, async ({ page }) => {
    await open(page, width, `#/resumes/documents/answers/${answersId}`);
    const pane = page.getByTestId('doc-pane');
    await expect(pane.getByTestId('doc-text')).toBeVisible();
    await check(page, '[data-testid="doc-pane"]', width, 'doc-pane');
  });
}

// ------------------------------------------------------------------ the saved JD

for (const width of WIDTHS) {
  test(`JD view: the long URL wraps, the box scrolls only down at ${width}`, async ({ page }) => {
    // The saved JD with an unbroken URL (the cleaner keeps a query string only sometimes).
    const text = `${LONG.title} at ${LONG.company}.\nApply at ${ATS_URL}`;
    await page.route('**/api/applications/*/jd', (r) => r.fulfill({ json: { text, original: null, removed: [], sections: [], meta: {} } }));
    await open(page, width);
    await page.getByTestId('mission-log').locator(`[data-app-id="${seed.template}"]`).getByTestId('open-btn').click();
    const toggle = page.getByTestId('source-info').getByTestId('jd-view-toggle');
    await toggle.click();
    await expect(page.getByTestId('jd-text')).toContainText('job_app?for=');
    await check(page, 'hud-jd-view', width, 'jd-view');
  });
}
