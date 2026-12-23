// no-hidden-text 3.1 (round-13 findings shell-1..shell-6): the shell's own surfaces keep long text
// readable at 1440, 1024 and 390 px, on a pristine server seeded with the long-text workspace
// (e2e/long-text.helpers.js; FICTIONAL Jordan Sample data):
// - shell-1: the bell's notifications wrap an unbroken query, company or sender domain inside the
//   card (no text under the Mark read column, no sideways scroll of the drawer);
// - shell-2: the assistant's thread picker shows the current thread's full title (title=), and its
//   listbox is wide enough to read titles, with no label past the option's edge;
// - shell-3: the assistant's messages get the room: one row of suggestions, the Auto-accept help
//   behind an info tip;
// - shell-4: the palette shows a result's whole hint (status, ATS score) next to a long title;
// - shell-5: the assistant's context chip shows the whole mission name;
// - shell-6: a toast with an action keeps its message at full width (the action goes under it).
// Every surface: clippedText() finds nothing and the page does not scroll sideways.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText, LONG } from './long-text.helpers.js';

const PORT = Number(process.env.HUD_NHT_PORT || 9103);
useOwnServer(test, { port: PORT, name: 'nht-shell', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

const WIDTHS = [1440, 1024, 390];
/** Unbroken runs (no spaces, no hyphens) at real-world lengths. */
const WORD = 'Supercalifragilisticexpialidociousquantumlogisticsroboticslaboratories';
const DOMAIN = 'noreplyrecruitingnotifications.supercalifragilisticexpialidociousquantumlogistics.example.org';
let seeded;

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  seeded = await seedLongText(request);
  expect(seeded.missionIds).toHaveLength(64);
});

async function open(page, width, hash = '#resumes', height) {
  await page.setViewportSize({ width, height: height ?? (width < 600 ? 844 : 900) });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** Clipped text in `root` and any sideways page scroll. */
async function hidden(page, root) {
  const inRoot = await page.evaluate(clippedText, root);
  const page_ = (await page.evaluate(clippedText)).filter((f) => f.path === 'document');
  return [...inRoot, ...page_];
}

/** In page: every element matching `sel` (through open shadow roots). */
function deepAll(sel) {
  const out = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.matches(sel)) out.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  return out;
}

test('shell-1: the bell wraps unbroken queries, companies and sender domains inside their cards', async ({ page }) => {
  const now = Date.now();
  await page.route('**/api/notifications', (route) =>
    route.fulfill({
      json: {
        unread: 2,
        items: [
          { id: 'nht-url', read: false, count: 4, query: LONG.url, created_ms: now - 60_000, run_id: null, top: { title: WORD, company: WORD, score: 88 } },
          { id: 'nht-word', read: false, count: 1, query: WORD, created_ms: now - 120_000, run_id: null, top: null },
        ],
      },
    }),
  );
  await page.route('**/api/tracking', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.items = [
      {
        id: 'gm-nht', from_domain: DOMAIN, subject: LONG.subject, received_ms: now - 30_000, kind: 'interview', label: 'interview', cues: [], snippet: '',
        by_claude: false, app_id: seeded.template, job: WORD, status: 'applied', candidates: [], state: 'moved', from_status: 'applied', to_status: 'interview',
        read: false, updated_ms: now, can_undo: true, gmail_url: null,
      },
    ];
    await route.fulfill({ response: res, json: body });
  });
  for (const width of WIDTHS) {
    await open(page, width, '#jobs');
    await page.getByTestId('notif-bell').click();
    const panel = page.getByTestId('notif-panel');
    await expect(panel.getByTestId('notif-item')).toHaveCount(2);
    await expect(panel.getByTestId('notif-gmail-item')).toHaveCount(1);
    const spill = await page.evaluate(() => {
      const out = [];
      for (const item of document.querySelectorAll('hud-bell .item')) {
        const box = item.getBoundingClientRect();
        for (const t of item.querySelectorAll('.title, .sub')) {
          const r = t.getBoundingClientRect();
          if (r.right > box.right + 1 || t.scrollWidth > t.clientWidth + 1) out.push(`${t.className}: ${Math.round(r.width)}px / ${t.scrollWidth} in ${Math.round(box.width)}px`);
        }
      }
      const body = document.querySelector('hud-bell hud-drawer')?.shadowRoot?.querySelector('.body');
      if (body && body.scrollWidth > body.clientWidth + 1) out.push(`drawer body scrolls sideways: ${body.scrollWidth} > ${body.clientWidth}`);
      return out;
    });
    expect(spill, `at ${width}`).toEqual([]);
    expect(await hidden(page, 'hud-bell'), `at ${width}`).toEqual([]);
    await page.screenshot({ path: shot(`bell-${width}`) });
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  }
  await page.unroute('**/api/notifications');
  await page.unroute('**/api/tracking');
});

test('shell-2, shell-3, shell-5: the assistant shows the thread, the context and room for the reply', async ({ page }) => {
  test.setTimeout(240_000);
  // One real thread (the fake Claude answers), titled with a long URL; more long titles listed.
  await open(page, 1440, '#resumes');
  await page.getByTestId('assistant-toggle').click();
  const ask = `Tailor the summary for ${LONG.url}`;
  await page.getByTestId('assistant-input').fill(ask);
  await page.getByTestId('assistant-send').click();
  await expect(page.getByTestId('assistant-answer').last()).toBeVisible({ timeout: 30_000 });
  await page.route('**/api/assistant/threads', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const body = await res.json();
    const now = Date.now();
    body.threads = [
      ...body.threads,
      { id: 'nht-t1', title: `Please rewrite the cover letter for ${LONG.company}`.slice(0, 60), updated_ms: now - 1000, count: 2 },
      { id: 'nht-t2', title: `Compare ${WORD}`, updated_ms: now - 2000, count: 2 },
    ];
    await route.fulfill({ response: res, json: body });
  });
  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]]) {
    await open(page, width, '#resumes', height);
    const panel = page.getByTestId('assistant-panel');
    // The panel's open state is remembered across loads: close it, open the long mission (shell-5), open it.
    if (await panel.isVisible()) await (width >= 1024 ? page.getByTestId('assistant-close').click() : page.keyboard.press('Escape'));
    await expect(panel).toBeHidden();
    await page.getByTestId('mission-log').locator(`[data-app-id="${seeded.template}"]`).getByTestId('open-btn').click();
    await page.getByTestId('assistant-toggle').click();
    await expect(panel).toBeVisible();
    const select = page.getByTestId('assistant-thread');
    await expect(select).toBeEnabled();
    await select.evaluate((s, v) => {
      s.value = v;
      s.dispatchEvent(new Event('sl-change', { bubbles: true, composed: true }));
    }, (await page.request.get('/api/assistant/threads').then((r) => r.json())).threads[0].id);
    await expect(page.getByTestId('assistant-user-msg').first()).toBeVisible();
    // shell-2: the current thread's whole title is on the picker.
    const title = await select.evaluate((s) => s.getAttribute('title'));
    expect.soft(title, `at ${width}: the picker's title`).toBeTruthy();
    expect.soft(ask.startsWith((title ?? '').replace(/…$/, '')), `at ${width}: ${title}`).toBeTruthy();
    // shell-5: the context chip clips nothing.
    await expect(page.getByTestId('assistant-context')).toContainText(LONG.app);
    expect.soft(await hidden(page, '[data-testid="assistant-context"]'), `at ${width}`).toEqual([]);
    expect.soft(await hidden(page, 'hud-assistant'), `at ${width}`).toEqual([]);
    // shell-3: the reply gets room.
    const room = await page.evaluate(() => {
      const a = document.querySelector('hud-assistant');
      const msgs = a.shadowRoot.querySelector('[data-testid="assistant-msgs"]');
      const compose = a.shadowRoot.querySelector('.compose');
      const row = a.shadowRoot.querySelector('.suggest-row');
      const chips = [...row.querySelectorAll('.suggest')].map((c) => Math.round(c.getBoundingClientRect().top));
      const sw = a.shadowRoot.querySelector('[data-testid="assistant-auto-accept"]');
      return { msgs: msgs.clientHeight, compose: compose.getBoundingClientRect().height, rows: new Set(chips).size, help: sw?.helpText ?? '' };
    });
    expect.soft(room.rows, `at ${width}: suggestion rows`).toBe(1);
    expect.soft(room.help, `at ${width}: Auto-accept help is behind the info tip`).toBe('');
    if (width === 1024) expect.soft(room.msgs, 'at 1024x768: the messages area').toBeGreaterThanOrEqual(240);
    if (width === 390) expect.soft(room.compose, 'at 390: the composer').toBeLessThanOrEqual(844 * 0.4);
    // shell-2: the listbox is wide enough to read, and no title runs past its option.
    if (width >= 1024) {
      await select.click();
      await expect(select).toHaveAttribute('open', '');
      const lb = await select.evaluate((s) => {
        const box = s.shadowRoot.querySelector('[part~="listbox"]').getBoundingClientRect();
        const past = [...s.querySelectorAll('sl-option')]
          .map((o) => ({ o: o.getBoundingClientRect(), l: o.shadowRoot.querySelector('[part~="label"]') }))
          .filter(({ o, l }) => l.scrollWidth > l.clientWidth + 1 || l.getBoundingClientRect().right > o.right + 1)
          .map(({ l }) => l.textContent);
        return { width: box.width, past };
      });
      expect.soft(lb.width, `at ${width}: listbox width`).toBeGreaterThanOrEqual(280);
      expect.soft(lb.past, `at ${width}`).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(select).not.toHaveAttribute('open', '');
    }
    await page.screenshot({ path: shot(`assistant-${width}`) });
  }
  await page.unroute('**/api/assistant/threads');
});

test('shell-4: the palette shows the whole hint of a long result, on every width', async ({ page }) => {
  for (const width of WIDTHS) {
    await open(page, width, '#jobs');
    await page.keyboard.press('Control+k');
    const field = page.getByTestId('palette-input');
    await expect(field).toBeFocused();
    for (const q of ['', 'Northwind']) {
      await field.fill(q);
      await expect(page.getByRole('option').first()).toBeVisible();
      if (q) await page.keyboard.press('ArrowDown');
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll('hud-palette [role="option"] .hint')]
          .filter((h) => h.getBoundingClientRect().width > 0 && h.scrollWidth > h.clientWidth + 1)
          .map((h) => `${h.textContent} (${h.clientWidth}/${h.scrollWidth})`),
      );
      expect(cut, `at ${width}, query '${q}'`).toEqual([]);
      expect(await hidden(page, 'hud-palette'), `at ${width}, query '${q}'`).toEqual([]);
    }
    await page.screenshot({ path: shot(`palette-${width}`) });
    await page.keyboard.press('Escape');
  }
});

test('shell-6: a toast with an action keeps its message at full width', async ({ page }) => {
  for (const width of WIDTHS) {
    await open(page, width, '#jobs');
    await page.evaluate(
      (message) => window.dispatchEvent(new CustomEvent('hud-toast', { detail: { message, variant: 'error', action: { label: 'Retry', run: () => undefined } } })),
      `Couldn't save ${LONG.company}: ${LONG.url}`,
    );
    const toast = page.locator('hud-toast-stack .toast').last();
    await expect(toast).toBeVisible();
    const g = await toast.evaluate((t) => ({ toast: t.getBoundingClientRect().width, msg: t.querySelector('.msg').getBoundingClientRect().width }));
    expect(g.msg, `at ${width}: message ${g.msg}px in a ${g.toast}px toast`).toBeGreaterThanOrEqual(g.toast * 0.7);
    expect(await hidden(page, 'hud-toast-stack'), `at ${width}`).toEqual([]);
    await page.screenshot({ path: shot(`toast-${width}`) });
  }
});

function shot(name) {
  const dir = process.env.NHT_SHOTS;
  return dir ? `${dir}/after-${name}.png` : undefined;
}
