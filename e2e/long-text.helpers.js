// The long-text stress workspace (no-hidden-text D5). Not a spec file.
//
// `seedLongText(request)` fills a pristine server, through its API like the other e2e helpers, with
// FICTIONAL data (Jordan Sample) at the lengths real use reaches, so audits and specs see the text
// the HUD would otherwise clip:
// - an account (Jordan Sample) with the first-run setup and the Welcome tour done and no tutorial
//   in progress (so neither the setup dialog nor the tour opens over the page);
// - one real build (the template mission) named with a 60-character application name, from a job
//   description that names many skills (long matched/gap chip lists) and a long unbroken URL;
// - 63 more missions copied from it (64 in all; `missions` to change) through POST /api/test/missions,
//   the first with a 158-character job title and an 80-character company (the most PATCH
//   /api/applications takes: LONG.missionCompany), the rest mixing long and
//   short titles, companies and names (up to 60 characters) over every stage;
// - the fake Gmail connected, a contact with a 40-character role and a long email address, one sent
//   email with a 60-character subject, and a reply with a ~60-character subject and a long URL in
//   the fake inbox (checked, so Inbox and Pipeline show it);
// - three Saved jobs (shortlist) with 158-character titles, 82-character companies, long unbroken
//   URLs, 20 tags and 12 matched skills each.
//
// The server must run with RESUME_TEST_SEED=1 (the mission copies) and RESUME_FAKE_MAIL=1 (the fake
// inbox), as `useOwnServer(test, { port, name, env: { RESUME_TEST_SEED: '1' } })` gives it.
// The building and copying take about a minute: call it in beforeAll with a long timeout.
import { expect } from '@playwright/test';

const exactly = (s, n, what) => {
  if (s.length !== n) throw new Error(`long-text: ${what} is ${s.length} characters, not ${n}`);
  return s;
};

/** The long values, all fictional. Lengths are checked when this file loads. */
export const LONG = {
  /** A job title at a realistic longest (158). */
  title: exactly('Senior Staff Frontend Platform Engineer, Design Systems and Web Performance (React, TypeScript, Next.js) for Payments, Checkout and Growth Experience, EU only', 158, 'title'),
  /** A company name at a realistic longest (82): job listings take it. */
  company: exactly('Northwind Quantum Logistics & Applied Robotics Research Laboratories International', 82, 'company'),
  /** A mission's company at the most PATCH /api/applications accepts (80). */
  missionCompany: exactly('Northwind Quantum Logistics & Applied Robotics Research Laboratories Group, Inc.', 80, 'missionCompany'),
  /** A mission (application) name at a realistic longest (60). */
  app: exactly('Northwind Quantum Logistics: Senior Staff Frontend Platforms', 60, 'app'),
  /** A contact's role (40). */
  role: exactly('Principal Talent Acquisition Partner, EU', 40, 'role'),
  /** An email subject (60). */
  subject: exactly('Re: Your application for Senior Staff Frontend Platform Role', 60, 'subject'),
  /** A long unbroken URL. */
  url: 'https://careers.northwind-quantum-logistics.example.com/jobs/engineering/frontend-platform/senior-staff-frontend-platform-engineer-design-systems-web-performance-payments-checkout-growth-2026-REQ-0001234567?utm_source=jobboard&utm_medium=listing&utm_campaign=frontend-platform-hiring-q1',
  /** A long email address. */
  email: 'morgan.longname-recruiting.team@talent.northwind-quantum-logistics.example.com',
  /** A long skill list (chips). */
  skills: [
    'TypeScript', 'React', 'Next.js', 'Server-side rendering', 'Web performance', 'Core Web Vitals', 'Design systems', 'Storybook',
    'Accessibility (WCAG 2.2 AA)', 'Playwright end-to-end testing', 'GraphQL', 'Node.js', 'Docker', 'Kubernetes', 'AWS CloudFront',
    'Micro-frontends', 'Module Federation', 'Internationalization and localization', 'Observability (OpenTelemetry)', 'Payments (PCI DSS)',
  ],
};

/** The template mission's job description: many skills (long chip lists) and a long URL. */
export const LONG_JD = `${LONG.title} at ${LONG.company}.
Build our React and TypeScript web platform with Next.js server-side rendering, own Core Web Vitals and
web performance budgets, and lead the Storybook design system used by twelve teams. Accessibility (WCAG 2.2 AA),
Playwright end-to-end tests, GraphQL, Node.js, Docker, Kubernetes, AWS CloudFront, micro-frontends with
Module Federation, internationalization, OpenTelemetry observability and PCI DSS payments.
Apply at ${LONG.url}`;

const STAGES = ['generated', 'applied', 'interview', 'offer', 'rejected', 'archived'];
const COMPANIES = [LONG.missionCompany, 'Globex', 'Initech Enterprise Cloud Infrastructure and Developer Experience Group', 'Hooli', 'Zenith Labs for Planetary-Scale Data and Machine Learning Platforms'];
const TITLES = [LONG.title, 'Frontend Engineer', 'Staff Software Engineer, Developer Experience and Internal Tooling Platform (TypeScript)', 'UI Engineer', 'Principal Engineer, Web Platform Architecture, Performance and Reliability for Global Consumer Products'];

/** The i-th copied mission (i from 1): long and short values mixed, every stage. */
export function longMissionOf(i) {
  const company = COMPANIES[i % COMPANIES.length];
  const title = TITLES[(i * 3) % TITLES.length];
  const job = `${String(i).padStart(2, '0')} ${title} · ${company}`.slice(0, 60).trim();
  return { id: `long-${String(i).padStart(3, '0')}`, job, company, title, status: STAGES[i % STAGES.length], match_pct: 35 + ((i * 7) % 60), age_days: i % 40 };
}

/** A Saved (shortlisted) job with long values. */
export function longListing(i) {
  const url = `${LONG.url}&n=${i}`;
  return {
    id: `long-listing-${i}`,
    title: LONG.title,
    company: LONG.company,
    location: 'Remote within the European Union, the United Kingdom or Switzerland (CET ± 3 hours)',
    remote: true,
    url,
    source: 'remotive',
    posted: '2026-12-10',
    tags: LONG.skills,
    description: `${LONG_JD}\n\nListing ${i}.`,
    fit: 82 - i,
    matched: LONG.skills.slice(0, 12),
    signals: 12,
  };
}

const ok = async (res, what) => {
  expect(res.ok(), `${what}: ${res.status()} ${await res.text()}`).toBeTruthy();
  return res;
};

/**
 * Seed the long-text workspace on the server `request` points at (`base` prefixes the paths when
 * the request has no baseURL for it). Returns
 * `{ template, missionIds, contactId, emailId, listings, long: LONG }`:
 * `template` is the built mission's id, `missionIds` every mission (template first), `listings`
 * the Saved jobs' ids as the server derived them.
 */
export async function seedLongText(request, { base = '', missions = 64 } = {}) {
  const at = (p) => `${base}${p}`;
  // Jordan Sample's account, the first-run setup and the tour done, no tutorial in progress.
  const acct = await (await request.get(at('/api/account'))).json();
  const account = acct.account ? { setup_done: true } : { name: 'Jordan Sample', email: 'jordan.sample@example.com', setup_done: true };
  await ok(await request.put(at('/api/account'), { data: account }), 'account');
  await ok(await request.post(at('/api/account/tour'), { data: { done: true } }), 'tour');
  await ok(await request.put(at('/api/tutorials/progress'), { data: { v: 1, progress: {}, nudges: [] } }), 'tutorials');

  // The template mission: one real build.
  const run = await (await ok(await request.post(at('/api/runs'), { data: { jd: LONG_JD, job: LONG.app } }), 'build')).json();
  await expect
    .poll(async () => (await (await request.get(at(`/api/runs/${run.run_id}`))).json()).status, { timeout: 200_000, intervals: [500] })
    .toBe('done');
  const template = (await (await request.get(at(`/api/runs/${run.run_id}`))).json()).app_id;

  // The other missions, copied from it.
  const copies = [];
  for (let i = 1; i < missions; i++) copies.push(longMissionOf(i));
  if (copies.length) {
    const seeded = await request.post(at('/api/test/missions'), { data: { from: template, missions: copies } });
    if (seeded.status() === 404 || seeded.status() === 405) throw new Error('seedLongText needs a server started with RESUME_TEST_SEED=1');
    await ok(seeded, 'missions');
  }

  // Mail: the fake Gmail, a contact with a long role and address, a sent email and a reply.
  await ok(await request.put(at('/api/mail/account'), { data: { email: 'jordan.sample@example.com', from_name: 'Jordan Sample', app_password: 'abcd efgh ijkl mnop' } }), 'mail account');
  let contact = await (await ok(await request.post(at('/api/contacts'), { data: { app_id: template, name: 'Morgan Example-Longname', email: LONG.email, role: LONG.role } }), 'contact')).json();
  contact = contact.contact ?? contact;
  let email = await (await ok(await request.post(at('/api/emails/draft'), { data: { app_id: template, contact_id: contact.id, kind: 'initial' } }), 'draft')).json();
  email = email.email ?? email;
  const sentSubject = LONG.subject.replace(/^Re: /, 'Hi: ').slice(0, 60);
  await ok(await request.patch(at(`/api/emails/${email.id}`), { data: { subject: sentSubject, body: `Hi Morgan,\n\nI applied for ${LONG.title} (${LONG.url}).\n\nBest,\nJordan Sample`, attach_pdf: false } }), 'edit email');
  await ok(await request.post(at(`/api/emails/${email.id}/send`), { data: { confirm: true } }), 'send');
  const inbox = await request.post(at('/api/test/inbox'), {
    data: {
      from: `Morgan Example-Longname <${LONG.email}>`,
      subject: LONG.subject,
      body: `Thanks Jordan! Could we schedule a 45 minute interview next week? Pick a time at ${LONG.url}`,
      in_reply_to: 'last',
    },
  });
  if (inbox.status() === 404) throw new Error('seedLongText needs a server started with RESUME_FAKE_MAIL=1');
  expect(inbox.status()).toBe(204);
  await ok(await request.post(at('/api/inbox/check')), 'inbox check');

  // Saved jobs with long titles, companies, URLs and skill lists.
  for (let i = 1; i <= 3; i++) await ok(await request.post(at('/api/jobs/shortlist'), { data: { listing: longListing(i) } }), 'shortlist');
  const saved = await (await ok(await request.get(at('/api/jobs/shortlist')), 'shortlist list')).json();
  const listings = (saved.items ?? []).filter((l) => l.title === LONG.title).map((l) => l.id);

  return { template, missionIds: [template, ...copies.map((m) => m.id)], contactId: contact.id, emailId: email.id, listings, long: LONG };
}
