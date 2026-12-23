// add-documents-library: seed one of each library kind through the real API (not a spec file).
// Everything is fictional and on reserved example domains; mail is the fake Gmail (RESUME_FAKE_MAIL).
import { expect } from '@playwright/test';
import { connectFakeGmail, ensureAccount, ensureApplication } from './port-c.helpers.js';

export const MARK = 'quillmark';
export const SENT_SUBJECT = `Library sent note ${MARK}`;
export const DRAFT_SUBJECT = `Library draft note ${MARK}`;
const RECOMMENDER = { name: 'Quinn Library', email: 'quinn.library@example.com', title: 'Engineering Manager', org: 'Example Labs', relationship: 'Manager on the platform team', known_since: '2023', notes: '' };
const CONTACT = { name: 'Morgan Library', email: 'morgan.library@example.com', role: 'Recruiter' };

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

/** One library item per kind, made once per workspace. Returns their ids. */
export async function seedLibrary(request) {
  await ensureAccount(request);
  const appId = await ensureApplication(request);
  await connectFakeGmail(request);
  const list = async (q) => (await (await request.get(`/api/library?${q}`)).json()).items;

  // A cover letter, approved; application answers, a draft; interview prep made without a mission.
  let cover = (await list(`kind=cover_letter&status=approved&mission_id=${appId}`))[0];
  if (!cover) {
    const d = await generate(request, 'cover-letter', { app_id: appId });
    const ok = await request.post(`/api/documents/${d.id}/approve`, { data: { confirm: true, version: d.version } });
    expect(ok.ok(), await ok.text()).toBeTruthy();
    cover = (await list(`kind=cover_letter&status=approved&mission_id=${appId}`))[0];
  }
  let answers = (await list(`kind=answers&status=draft&mission_id=${appId}`))[0];
  if (!answers) {
    await generate(request, 'answers', { app_id: appId, questions: ['Why do you want to work at Globex?', 'Describe a project you led.'] });
    answers = (await list(`kind=answers&status=draft&mission_id=${appId}`))[0];
  }
  let prep = (await list('kind=interview_prep')).find((i) => !i.mission_id);
  if (!prep) {
    await generate(request, 'interview-prep', { jd: 'Frontend Engineer at Example Corp. React, TypeScript and accessibility.' });
    prep = (await list('kind=interview_prep')).find((i) => !i.mission_id);
  }

  // A recommendation letter for the mission (a draft).
  const letters = await (await request.get('/api/letters')).json();
  let rec = (letters.recommenders ?? []).find((r) => r.email === RECOMMENDER.email);
  if (!rec) {
    const bullets = await (await request.get('/api/profile/bullets')).json();
    const res = await request.post('/api/recommenders', { data: { ...RECOMMENDER, evidence: bullets.slice(0, 2).map((b) => b.id) } });
    expect(res.ok(), await res.text()).toBeTruthy();
    rec = await res.json();
    rec = rec.recommender ?? rec;
  }
  let letter = (letters.letters ?? []).find((l) => l.recommender_id === rec.id && l.app_id === appId);
  if (!letter) {
    const res = await request.post('/api/letters/generate', { data: { recommender_id: rec.id, app_id: appId } });
    expect(res.ok(), await res.text()).toBeTruthy();
    letter = await res.json();
    letter = letter.letter ?? letter;
  }

  // Two emails to one contact: one sent, one left as a draft.
  const ov = await (await request.get('/api/outreach')).json();
  let c = (ov.contacts ?? []).find((x) => x.email === CONTACT.email);
  if (!c) {
    const res = await request.post('/api/contacts', { data: { app_id: appId, ...CONTACT } });
    expect(res.ok(), await res.text()).toBeTruthy();
    c = await res.json();
    c = c.contact ?? c;
  }
  let sent = (ov.emails ?? []).find((m) => m.subject === SENT_SUBJECT);
  if (!sent) {
    const d = await (await request.post('/api/emails/draft', { data: { app_id: appId, contact_id: c.id } })).json();
    const e = d.email ?? d;
    expect((await request.patch(`/api/emails/${e.id}`, { data: { subject: SENT_SUBJECT, body: `Hi Morgan,\n\nA short note about the ${MARK} project.\n\nBest,\nTest`, attach_pdf: false } })).ok()).toBeTruthy();
    expect((await request.post(`/api/emails/${e.id}/send`, { data: { confirm: true } })).ok()).toBeTruthy();
    sent = { id: e.id };
  }
  let draft = (ov.emails ?? []).find((m) => m.subject === DRAFT_SUBJECT && m.status === 'draft');
  if (!draft) {
    const d = await (await request.post('/api/emails/draft', { data: { app_id: appId, contact_id: c.id, kind: 'follow_up' } })).json();
    const e = d.email ?? d;
    expect((await request.patch(`/api/emails/${e.id}`, { data: { subject: DRAFT_SUBJECT, body: `Hi Morgan,\n\nFollowing up on my ${MARK} note.\n\nBest,\nTest`, attach_pdf: false } })).ok()).toBeTruthy();
    draft = { id: e.id };
  }
  return { appId, cover: cover.id, answers: answers.id, prep: prep.id, letter: letter.id, sent: sent.id, draft: draft.id, recName: RECOMMENDER.name };
}

/** Whether the workspace is still at first run (no account): then the spec leaves it that way. */
export async function isFresh(request) {
  return !(await (await request.get('/api/account')).json()).account;
}

/**
 * Leave the shared workspace as found (E2E isolation): a workspace that was at first run goes back
 * there (Delete everything; hud.spec's first-run test may come later), otherwise the seeded contact
 * and recommender are removed (port-c expects its own contact first).
 */
export async function cleanupLibrary(request, fresh) {
  if (fresh) {
    expect((await request.post('/api/delete-all', { data: { confirm: 'delete everything' } })).ok()).toBeTruthy();
    return;
  }
  const ov = await (await request.get('/api/outreach')).json();
  for (const c of ov.contacts ?? []) if (c.email === CONTACT.email) await request.delete(`/api/contacts/${c.id}`);
  const letters = await (await request.get('/api/letters')).json();
  for (const r of letters.recommenders ?? []) if (r.email === RECOMMENDER.email) await request.delete(`/api/recommenders/${r.id}`);
}

/** The item's plain text, exactly as the server gives it (what Copy must write). */
export async function textOf(request, kind, id) {
  const res = await request.get(`/api/library/${kind}/${id}`);
  expect(res.ok()).toBeTruthy();
  return res.json();
}

/** Open Resumes → Documents with the HUD ready. */
export async function openDocuments(page) {
  await page.goto('/#/resumes/documents');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('doc-result')).toHaveText(/document|shown/);
}

/** The first row whose title contains `text`. */
export const row = (page, text) => page.locator('li.row', { hasText: text }).first();

/** Read the clipboard in the page (permissions granted by the spec). */
export const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText());

/** The focused element through shadow roots: its data-testid, tag and text. */
export function focused(page) {
  return page.evaluate(() => {
    let a = document.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    const host = a?.getRootNode()?.host;
    return { testid: a?.getAttribute('data-testid') ?? null, tag: a?.tagName ?? null, text: a?.textContent?.trim() ?? '', hostTestid: host?.getAttribute?.('data-testid') ?? null, id: a?.id ?? '' };
  });
}
