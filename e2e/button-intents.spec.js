// button-intents: the colour of an action says what kind it is, in the real app at 1440.
// A sample per intent, read from the computed style, with its WCAG contrast:
// - danger: Delete at rest (red ghost) and armed (solid red) in Settings → Profile;
// - ai: the title bar's Assistant button and the assistant's Send (solid violet);
// - info: the coach card's Show me (solid blue);
// - success: Approve in the cover-letter generator and Accept on an assistant card (green);
// - warning: Replace in the generator's replace confirm (solid orange).
// The HUD has one theme (dark: tokens.css says a light theme is a non-goal), so the dark theme is
// the one checked; the spec fails if a light theme appears without its own check.
import { test, expect } from '@playwright/test';
import { coach, ensureReady, resetTutorials } from './tutorials.helpers.js';

const SHOTS = 'test-results/button-intents/';

/** The token's colour as the browser computes it ("rgb(r, g, b)"). */
async function tokenRgb(page, name) {
  const hex = (await page.evaluate((n) => getComputedStyle(document.querySelector('hud-app') || document.documentElement).getPropertyValue(`--${n}`).trim(), name)).toLowerCase();
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

/** `look` once the control's colour transition has settled (two reads a frame apart agree). */
async function settled(loc) {
  await loc.page().mouse.move(1, 1); // the resting look, not the hover
  let prev = await look(loc);
  for (let i = 0; i < 20; i++) {
    await loc.page().waitForTimeout(60);
    const now = await look(loc);
    if (now.color === prev.color && now.background === prev.background) return now;
    prev = now;
  }
  return prev;
}

/** Colour, background and the background behind a control found through shadow roots. */
async function look(loc) {
  return loc.evaluate((el) => {
    const s = getComputedStyle(el);
    let behind = 'rgba(0, 0, 0, 0)';
    for (let n = el; n; n = n.parentElement || n.getRootNode().host) {
      const b = getComputedStyle(n).backgroundColor;
      if (b && b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent') {
        behind = b;
        if (n !== el) break;
      }
    }
    let page = 'rgba(0, 0, 0, 0)';
    for (let n = el.parentElement || el.getRootNode().host; n; n = n.parentElement || n.getRootNode().host) {
      const b = getComputedStyle(n).backgroundColor;
      if (b && b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent') {
        page = b;
        break;
      }
    }
    return { color: s.color, background: s.backgroundColor, behind, page };
  });
}

const rgb = (c) => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
const lum = (c) => {
  const [r, g, b] = rgb(c).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Show me until `testid` is visible (or the tutorial finished). */
async function showMeUntil(page, testid) {
  for (let i = 0; i < 12; i++) {
    if (await page.getByTestId(testid).first().isVisible()) return;
    const progress = (await page.getByTestId('coach-progress').textContent())?.trim();
    if (progress === 'Finished') break;
    let act = null;
    for (const id of ['coach-inline-show', 'coach-inline-next', 'coach-next', 'coach-show']) {
      const all = page.getByTestId(id);
      for (let k = 0; k < (await all.count()); k++) if (!act && (await all.nth(k).isVisible())) act = all.nth(k);
    }
    await act.click();
    await expect(page.getByTestId('coach-progress')).not.toHaveText(progress ?? '', { timeout: 30_000 });
  }
  await expect(page.getByTestId(testid).first()).toBeVisible();
}

test.describe.serial('button intents at 1440 (dark theme)', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test('the HUD has one theme, dark', async ({ page }) => {
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(page.locator('html')).toHaveClass(/sl-theme-dark/);
    expect(await page.evaluate(() => document.documentElement.classList.contains('sl-theme-light'))).toBe(false);
  });

  test('danger: Delete at rest is red text; armed it is solid red with dark ink', async ({ page }) => {
    await page.goto('/#settings-profile');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const del = page.locator('.pitem.bullet hud-confirm-delete').first().locator('button[part="button"]');
    await expect(del).toBeVisible();
    const bad = await tokenRgb(page, 'bad');
    const rest = await look(del);
    expect(rest.color).toBe(bad);
    expect(contrast(rest.color, rest.page)).toBeGreaterThanOrEqual(4.5);
    await del.click();
    await page.mouse.move(1, 1); // not hovered: the resting fill
    const armedBtn = page.locator('.pitem.bullet hud-confirm-delete').first().locator('button[part="button"]');
    // The fill eases in (transition): read it once it has settled.
    await expect.poll(async () => (await look(armedBtn)).background).toBe(bad);
    const armed = await look(armedBtn);
    expect(contrast(armed.color, armed.background)).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: `${SHOTS}danger-profile.png` });
    await page.keyboard.press('Escape');
  });

  test('ai and info and success: the Assistant button, Send, Show me and Accept', async ({ page, request }) => {
    await resetTutorials(request);
    await page.goto('/#tutorial/assistant-intro');
    await expect(coach(page)).toBeVisible();
    const ai = await tokenRgb(page, 'ai');
    const toggle = await settled(page.getByTestId('assistant-toggle'));
    expect(toggle.color).toBe(ai);
    expect(contrast(toggle.color, toggle.page)).toBeGreaterThanOrEqual(4.5);
    const show = await settled(page.getByTestId('coach-show'));
    expect(show.background).toBe(await tokenRgb(page, 'info'));
    expect(contrast(show.color, show.background)).toBeGreaterThanOrEqual(4.5);
    await page.getByTestId('coach-show').click();
    await page.getByTestId('assistant-input').fill('Add a role: Demo researcher at Demo Labs, 2021 – 2022');
    const send = await settled(page.getByTestId('assistant-send'));
    expect(send.background).toBe(ai);
    expect(contrast(send.color, send.background)).toBeGreaterThanOrEqual(4.5);
    await showMeUntil(page, 'assistant-accept');
    const accept = await settled(page.getByTestId('assistant-accept').first());
    expect(accept.color).toBe(await tokenRgb(page, 'ok'));
    expect(contrast(accept.color, accept.page)).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: `${SHOTS}ai-info-success-assistant.png` });
    await page.keyboard.press('Escape');
  });

  test('ai, success and warning in the generator: Generate, Approve and Replace', async ({ page, request }) => {
    test.setTimeout(240_000);
    await resetTutorials(request);
    await page.goto('/#tutorial/resumes-generators');
    await expect(coach(page)).toBeVisible();
    await showMeUntil(page, 'gen-start');
    const gen = await settled(page.getByTestId('gen-start'));
    expect(gen.background).toBe(await tokenRgb(page, 'ai'));
    expect(contrast(gen.color, gen.background)).toBeGreaterThanOrEqual(4.5);
    await showMeUntil(page, 'gen-approve');
    const approve = await settled(page.getByTestId('gen-approve'));
    expect(approve.color).toBe(await tokenRgb(page, 'ok'));
    expect(contrast(approve.color, approve.page)).toBeGreaterThanOrEqual(4.5);
    await showMeUntil(page, 'gen-replace-yes');
    const replace = await settled(page.getByTestId('gen-replace-yes'));
    expect(replace.background).toBe(await tokenRgb(page, 'warn'));
    expect(replace.background).not.toBe(await tokenRgb(page, 'accent'));
    expect(contrast(replace.color, replace.background)).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: `${SHOTS}generator.png` });
    await page.keyboard.press('Escape');
  });
});
