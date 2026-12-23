// UI audit round 8 (docs/ux-audits/2026-12-06-round-8.md): the layout and keyboard findings, measured in
// Brave at the audit's widths. The pure rules and the wiring are frontend/test/round8.test.ts; the
// export banner (V3) and the generator refusal (V4) are in v2-privacy.spec.js and v2-generators.spec.js;
// the topbar after an inbox reply (U8) and the Sent toast (T12) are in port-c.spec.js.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { connectFakeGmail, ensureAccount, ensureApplication } from './port-c.helpers.js';
import { slPick } from './sl.helpers.js';

const SHOTS = '../docs/ux-audits/shots/round-8-fixes/';
const NOVA_JD = readFileSync(new URL('../tests/fixtures/jd-nova-labs.txt', import.meta.url), 'utf8');

test.describe('UI audit round 8 fixes', () => {
  let appId;
  test.beforeAll(async ({ request }) => {
    test.setTimeout(150_000);
    await ensureAccount(request);
    appId = await ensureApplication(request);
  });

  test('V1: a pasted JD names the mission from its first line; the field says it is required', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await page.getByTestId('jd-toggle').click();
    const job = page.getByTestId('job-input');
    await expect(job).toHaveAttribute('placeholder', 'e.g. Acme Senior Frontend');
    await expect(job).toHaveAttribute('aria-required', 'true');
    await expect(page.locator('label[for="job"]')).toContainText('(required for a pasted JD)');
    await page.getByTestId('jd-input').fill(NOVA_JD);
    await expect(job).toHaveValue('Nova Labs Analytics Engineer');
    // The user's own name wins over a later guess.
    await job.fill('Nova Labs Frontend');
    await page.getByTestId('jd-input').fill(`${NOVA_JD}\n`);
    await expect(job).toHaveValue('Nova Labs Frontend');
    // A JD that names no role: nothing is filled in, and Launch asks for a name at the field.
    await page.reload();
    await page.getByTestId('jd-toggle').click();
    await page.getByTestId('jd-input').fill('React, TypeScript, Playwright, Next.js, Node.js and Docker on AWS.');
    await expect(page.getByTestId('job-input')).toHaveValue('');
    await page.screenshot({ path: `${SHOTS}1440-v1-jd-job-name.png` });
  });

  test('V2: at 1024 the Settings tabs stay on one row, and the selected tab is scrolled into view', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#settings-privacy');
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(9); // add-resume-build-options: Resume defaults
    const ys = await tabs.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().y)));
    expect(new Set(ys).size, `tab rows: ${ys}`).toBe(1);
    const sel = page.getByRole('tab', { name: 'Privacy & data' });
    await expect(sel).toHaveAttribute('aria-selected', 'true');
    await expect(sel).toBeInViewport({ ratio: 0.95 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
    await page.screenshot({ path: `${SHOTS}1024-v2-settings-tabs.png` });
  });

  test('V5 + V6: the armed Delete everything is filled red, the phrase is code, the title is a panel heading', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#settings-privacy');
    await page.getByTestId('delete-open').click();
    const dialog = page.getByTestId('delete-dialog');
    await expect(page.getByRole('dialog', { name: 'Delete everything?' })).toBeVisible();
    await expect(dialog.locator('label[for="delete-phrase"] code')).toHaveText('delete everything');
    const confirm = dialog.getByTestId('delete-confirm');
    const bg = () => confirm.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await bg()).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    await dialog.getByTestId('delete-phrase').fill('delete everything');
    await expect(confirm).toBeEnabled();
    await expect.poll(bg).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    // V6, superseded by the polish p7 modal standard: one sentence-case fs-lg title for every dialog.
    const title = await page.evaluate(() => {
      const find = (root) => {
        for (const el of root.querySelectorAll('*')) {
          if (el.localName === 'sl-dialog' && el.open) return el;
          if (el.shadowRoot) {
            const f = find(el.shadowRoot);
            if (f) return f;
          }
        }
        return null;
      };
      const t = find(document).shadowRoot.querySelector('[part~="title"]');
      const cs = getComputedStyle(t);
      return { transform: cs.textTransform, size: cs.fontSize, top: t.getBoundingClientRect().bottom };
    });
    expect(title.transform).toBe('none');
    expect(title.size).toBe('15px');
    // No big gap between the title and the first sentence.
    const firstTop = await dialog.locator('#delete-form > p').first().evaluate((el) => el.getBoundingClientRect().top);
    expect(firstTop - title.top).toBeLessThan(36);
    await page.screenshot({ path: `${SHOTS}1440-v5-delete-armed.png` });
    await page.keyboard.press('Escape');
  });

  // Superseded by the polish p7 modal standard (sentence case), and the top-bar shortcuts button moved
  // into Help (G1).
  test('V6: the keyboard shortcuts dialog title follows the modal standard', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('help-menu').click();
    await page.getByTestId('help-shortcuts').click();
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    const t = await page.locator('sl-dialog#shortcuts').evaluate((d) => getComputedStyle(d.shadowRoot.querySelector('[part~="title"]')).textTransform);
    expect(t).toBe('none');
    await page.keyboard.press('Escape');
  });

  test('V8: Privacy & data, the Your data and Delete cards share a row above the full-width audit log', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#settings-privacy');
    const panel = page.getByTestId('stab-panel-privacy');
    const data = await panel.locator('section[aria-labelledby="h-export"]').boundingBox();
    const del = await panel.locator('section[aria-labelledby="h-delete"]').boundingBox();
    const audit = await panel.locator('section[aria-labelledby="h-audit"]').boundingBox();
    expect(Math.abs(data.y - del.y)).toBeLessThan(2);
    expect(del.x).toBeGreaterThan(data.x + data.width - 1);
    // Together as wide as the audit log.
    expect(Math.abs(del.x + del.width - (audit.x + audit.width))).toBeLessThan(2);
    expect(Math.abs(data.x - audit.x)).toBeLessThan(2);
    await page.screenshot({ path: `${SHOTS}1440-v8-privacy.png`, fullPage: true });
  });

  test('V10: Escape closes the profile line editor and returns focus to its Edit button', async ({ page }) => {
    await page.goto('/#settings-profile');
    const item = page.locator('.pitem').first();
    await item.getByTestId('pitem-edit').click();
    await expect(item.getByTestId('pitem-text')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(item.getByTestId('pitem-text')).toHaveCount(0);
    await expect(item.locator('.ptext')).toBeVisible();
    await expect(item.getByTestId('pitem-edit')).toBeFocused();
  });

  test('U2: at 1024 the chat header is one row; a contact row keeps its Delete beside Draft email', async ({ page, request }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#resumes');
    await page.locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
    await page.getByTestId('assistant-toggle').click();
    // add-assistant 7.1: the title bar's Assistant button opens the global assistant, at 1024 its side panel (D1).
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    const chat = page.locator('hud-assistant');
    const head = await chat.evaluate((el) => {
      const h = (el.shadowRoot ?? el).querySelector('header');
      return [...h.children].filter((c) => c.getBoundingClientRect().width > 0 && !c.classList.contains('sr')).map((c) => Math.round(c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2));
    });
    expect(Math.max(...head) - Math.min(...head), `header rows: ${head}`).toBeLessThan(6);
    await expect(page.getByTestId('assistant-clear')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}1024-u2-chat.png` });

    await connectFakeGmail(request);
    const contacts = (await (await request.get('/api/outreach')).json()).contacts ?? [];
    if (!contacts.some((c) => c.email === 'u2.row@globex.example')) {
      expect((await request.post('/api/contacts', { data: { app_id: appId, name: 'Rowan Width', email: 'u2.row@globex.example', role: 'Recruiter' } })).ok()).toBeTruthy();
    }
    await page.goto('/#outreach');
    await slPick(page, 'outreach-app', appId);
    const item = page.getByTestId('contacts').locator('[data-contact-id]', { hasText: 'u2.row@globex.example' });
    const draft = await item.getByTestId('draft-btn').boundingBox();
    const del = await item.getByRole('button', { name: 'Delete contact Rowan Width' }).boundingBox();
    expect(Math.abs(draft.y + draft.height / 2 - (del.y + del.height / 2))).toBeLessThan(4);
    await page.screenshot({ path: `${SHOTS}1024-u2-contacts.png` });
  });

  test('U4: the Pipeline intro is one line; the keyboard steps are a disclosure', async ({ page }) => {
    for (const [w, h] of [[1440, 900], [1024, 768]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/#pipeline');
      const intro = page.locator('#pipeline-intro');
      await expect(intro).toBeVisible();
      const lh = await intro.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || 18);
      expect((await intro.boundingBox()).height, `${w}`).toBeLessThan(lh * 1.6);
      const keys = page.getByTestId('pipeline-keys');
      await expect(keys).toBeVisible();
      // polish G4: an icon button with a tooltip opens #pipeline-help.
      // The hash does not change between the two sizes: the help can still be open.
      if ((await keys.getAttribute('aria-expanded')) !== 'true') await keys.click();
      await expect(keys).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('#pipeline-help')).toContainText('Space');
      await page.screenshot({ path: `${SHOTS}${w}-u4-pipeline.png` });
    }
  });

  test('U5: the status select never gives way to the chat count', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#resumes');
    const card = page.locator(`[data-app-id="${appId}"]`);
    await expect(card).toBeVisible();
    const shrink = await card.getByTestId('status-select').evaluate((el) => getComputedStyle(el).flexShrink);
    expect(shrink).toBe('0');
    expect(await card.locator('.meta [data-testid="mission-chat"]').count()).toBe(0);
  });
});
