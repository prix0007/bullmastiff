// no-hidden-text 3.5 (Inbox) in Brave, on a pristine server of its own seeded with the long-text
// workspace (e2e/long-text.helpers.js; FICTIONAL Jordan Sample data) plus application emails with
// long and unbroken subjects (the fake Gmail and the scripted email agent):
// - inbox-1: a log row's subject never gets squeezed into a strip between the decision chip, the
//   Agent chip and the time: when the panel is narrow it takes a row of its own (any viewport width
//   where the panel is narrow, not only phones);
// - inbox-2: a reply's long sender is readable without a mouse: opening the reply (Enter or a tap)
//   shows the whole sender, wrapped, not cut (its tooltip stays hover-only on a row, D6);
// - inbox-3: the Search missions field shows its whole placeholder;
// - the clippedText() probe finds nothing on the Inbox and the page never scrolls sideways,
//   at 1440, 1024 and 390 (and 961 and 600, where the two-column and the mid-width panel are narrow).
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText } from './long-text.helpers.js';

const PORT = Number(process.env.HUD_NHT_PORT || 9180);
useOwnServer(test, { port: PORT, name: 'no-hidden-text-inbox', env: { RESUME_TEST_SEED: '1', RESUME_FAKE_ASSISTANT_DELAY_MS: '0' } });
// One test per width, its checks soft, so one finding does not hide the others (a failed test
// restarts the worker, which starts and seeds a new server).

const SHOTS = process.env.NHT_INBOX_SHOTS || 'test-results/no-hidden-text-inbox/';
const WIDTHS = [1440, 1024, 961, 600, 390];

/** A 152-character subject that names no mission's company: the agent can't place it (Needs you). */
const LONG_SUBJECT = 'Thank you for your application: Senior Staff Frontend Platform Engineer, Design Systems and Web Performance. We have received it and will review it soon';
/** A subject with no spaces at all. */
const UNBROKEN_SUBJECT = 'Supercalifragilisticexpialidocious-application-received-confirmation-reference-REQ0001234567';
/** A long subject the agent decides on (a scripted 93% rejection naming Hooli): the Agent chip shows. */
const MOVED_SUBJECT = 'An update on your application to Hooli for the Senior Staff Frontend Platform Engineer, Design Systems and Web Performance role';

let n = 0;
const mail = (from, subject, body) =>
  `From: ${from}
To: jordan.sample@example.com
Subject: ${subject}
Date: ${new Date().toUTCString()}
Message-ID: <nht-inbox-${++n}@example.com>
Content-Type: text/plain; charset=utf-8

${body}
`;

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  await seedLongText(request);
  for (const raw of [
    mail('"Careers" <no-reply@careers-portal.example>', LONG_SUBJECT, 'Thanks, Jordan. We confirm receipt of your application and will be in touch.'),
    mail('"Careers" <no-reply@careers-portal.example>', UNBROKEN_SUBJECT, 'Thank you for applying. We confirm receipt of your submission.'),
    mail('"Hooli Recruiting" <talent@hooli.example>', MOVED_SUBJECT, '[agent:rejection:93] Hi Jordan, Hooli decided to move forward with other candidates.'),
  ]) {
    const res = await request.post('/api/test/app-mail', { data: { raw } });
    expect(res.ok(), await res.text()).toBeTruthy();
  }
  const check = await request.post('/api/tracking/check');
  expect(check.ok(), await check.text()).toBeTruthy();
});

async function open(page, width) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto('/#inbox');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  const log = page.getByTestId('app-emails');
  await expect(log.locator('[data-testid="log-row"]', { hasText: LONG_SUBJECT })).toBeVisible({ timeout: 30_000 });
  await expect(log.locator('[data-testid="log-row"]', { hasText: MOVED_SUBJECT })).toBeVisible();
  await expect(page.locator('.reply').first()).toBeVisible();
  return log;
}

async function noSideways(page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect.soft(over, 'the page scrolls sideways').toBeLessThanOrEqual(1);
}

for (const width of WIDTHS) {
  test(`${width}px: the Inbox hides no text`, async ({ page }) => {
    const log = await open(page, width);

    await test.step("a log row's subject is never squeezed between the chips (inbox-1)", async () => {
      const rows = await log.locator('[data-testid="log-row"]').evaluateAll((els) =>
        els.map((row) => {
          const head = row.querySelector('.line.head');
          const subj = head.querySelector('.subj');
          const h = head.getBoundingClientRect();
          const s = subj.getBoundingClientRect();
          const line = parseFloat(getComputedStyle(subj).lineHeight) || 20;
          return { text: subj.textContent.trim().slice(0, 40), head: h.width, subj: s.width, lines: Math.round(s.height / line) };
        }),
      );
      expect(rows.length).toBeGreaterThanOrEqual(3);
      for (const r of rows) {
        // The subject has at least 17.5rem (280px) or the whole row.
        expect.soft(r.subj, `"${r.text}…" is ${r.subj}px wide in a ${r.head}px row`).toBeGreaterThanOrEqual(Math.min(280, r.head - 2));
        // 152 characters read in a few lines, never a tall strip.
        expect.soft(r.lines, `"${r.text}…" runs over ${r.lines} lines`).toBeLessThanOrEqual(6);
      }
      await log.screenshot({ path: `${SHOTS}${width}-log.png` });
    });

    await test.step('Search missions shows its whole placeholder (inbox-3)', async () => {
      const search = log.locator('[data-testid="log-row"]', { hasText: LONG_SUBJECT }).getByTestId('app-email-search');
      await expect(search).toBeVisible();
      const fit = await search.evaluate((input) => {
        const cs = getComputedStyle(input);
        const ph = getComputedStyle(input, '::placeholder');
        const span = document.createElement('span');
        for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'textTransform', 'wordSpacing']) span.style[k] = ph[k] || cs[k];
        Object.assign(span.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre' });
        span.textContent = input.placeholder;
        input.parentNode.appendChild(span);
        const need = span.getBoundingClientRect().width;
        span.remove();
        const room = input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        return { need, room };
      });
      expect.soft(fit.need, `the placeholder needs ${fit.need}px, the field has ${fit.room}px`).toBeLessThanOrEqual(fit.room);
    });

    await test.step("a reply's long sender shows whole once the reply is open (inbox-2)", async () => {
      const reply = page.getByTestId('view-inbox').locator('.reply').first();
      const toggle = reply.locator('button.toggle');
      const full = await toggle.locator('.from').textContent();
      expect(full.length).toBeGreaterThan(60);
      // Hover keeps its tooltip (hover-only on a row, D6).
      await expect(reply.locator('sl-tooltip')).toHaveAttribute('content', full);
      // Keyboard or touch: opening the reply shows the whole sender, wrapped.
      await toggle.focus();
      await toggle.press('Enter');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      const cut = await toggle.locator('.from').evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight }));
      expect.soft(cut.sw, 'the open sender is still cut').toBeLessThanOrEqual(cut.cw + 1);
      expect.soft(cut.sh).toBeLessThanOrEqual(cut.ch + 1);
      await toggle.evaluate((el) => el.blur());
      await page.screenshot({ path: `${SHOTS}${width}-reply-open.png`, fullPage: true });
    });

    await test.step('the probe finds no hidden text and the page never scrolls sideways', async () => {
      // The shell's top bar no longer scrolls the page at 600 (e2e/no-hidden-text-kit.spec.js kit-4).
      const found = await page.evaluate(clippedText, { root: 'hud-stage-inbox', visualOnly: true });
      expect.soft(found, JSON.stringify(found, null, 1)).toEqual([]);
      await noSideways(page);
      await page.screenshot({ path: `${SHOTS}${width}-inbox.png`, fullPage: true });
    });
  });
}
