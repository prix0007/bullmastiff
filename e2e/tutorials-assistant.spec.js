// remove-ask-claude-entry-points (from ask-claude-improve C4, design D17): the assistant tutorials
// ("Meet your assistant", and one each on Profile, Letters and Resumes) run to the end in Brave, by
// real clicks and by Show me, on demo data with the demo assistant. A route spy proves that no
// assistant message or accept (the demo answers in the page) and no profile or letter write ever reaches
// the server, and the user's real profile and letters are as before.
import { test, expect } from '@playwright/test';
import { ensureReady, expectCleanedUp, resetTutorials, walkTutorial } from './tutorials.helpers.js';

const SHOTS = 'test-results/improve/';
const OPEN = /^Press (⌘J|Ctrl J) or click Assistant$/;

/** Every request to the server that a demo must never make. */
function spy(page) {
  const hits = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    const write = r.method() !== 'GET' && r.method() !== 'HEAD';
    if (/^\/api\/improve/.test(u.pathname) || /^\/api\/profile\/(ops|undo)$/.test(u.pathname) || (write && /^\/api\/(assistant|letters|recommenders|edits|applications)/.test(u.pathname))) hits.push(`${r.method()} ${u.pathname}`);
  });
  return hits;
}

async function ready(page, hash, width) {
  await page.setViewportSize({ width, height: width === 1024 ? 768 : 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

const next = (p) => p.getByTestId('coach-next').click();

/** Show me (or Next) on the visible step UI: the note inside the drawer (top layer) or the card. */
async function primaryAction(page) {
  for (const id of ['coach-inline-show', 'coach-inline-next']) {
    const all = page.getByTestId(id);
    for (let i = 0; i < (await all.count()); i++) if (await all.nth(i).isVisible()) return all.nth(i);
  }
  const n = page.getByTestId('coach-next');
  return (await n.isVisible()) ? n : page.getByTestId('coach-show');
}

/**
 * Walk a tutorial by Show me only (at 1024 the panel is a drawer in the top layer, and the step
 * shows inside it): each step's instruction in order, then Finished, Done and "remembered".
 */
async function showMeWalk(page, request, id, instructions) {
  const total = instructions.length;
  for (let i = 0; i < total; i++) {
    await expect(page.getByTestId('coach-progress')).toHaveText(`Step ${i + 1} of ${total}`);
    const title = page.locator('[data-testid="coach-inline-title"]:visible, [data-testid="coach-title"]:visible').first();
    await expect(title).toHaveText(instructions[i]);
    await (await primaryAction(page)).click();
    await expect(page.getByTestId('coach-progress')).not.toHaveText(`Step ${i + 1} of ${total}`, { timeout: 30_000 });
  }
  await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
  await page.getByTestId('coach-done').click();
  await expect.poll(async () => (await (await request.get('/api/tutorials/progress')).json()).progress[id]?.status).toBe('done');
}

test.describe.serial('assistant tutorials (sandbox, demo assistant)', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  test.beforeEach(async ({ request }) => {
    await resetTutorials(request);
  });

  test('Meet your assistant at 1440: the shortcut, the context chip, ask, Accept, Undo; the real profile is untouched', async ({ page, request }) => {
    test.setTimeout(180_000);
    const hits = spy(page);
    const before = await (await request.get('/api/profile/doc')).json();
    await ready(page, '#jobs', 1440);
    await page.goto('/#tutorial/assistant-intro');
    await expect(page.getByTestId('tutorial-banner')).toContainText('Tutorial · demo data');
    await walkTutorial(page, request, 'assistant-intro', [
      {
        instruction: OPEN,
        act: async (p) => {
          await p.keyboard.press('ControlOrMeta+j');
          await expect(p.getByTestId('assistant-panel')).toBeVisible();
        },
      },
      {
        instruction: 'Look at the context chip',
        act: async (p) => {
          await expect(p.getByTestId('assistant-context')).toContainText('Settings → Profile');
          await next(p);
        },
      },
      {
        instruction: 'Type a role to add, then Send',
        act: async (p) => {
          await p.getByTestId('assistant-input').fill('Add a role: Demo researcher at Demo Labs');
          await p.getByTestId('assistant-send').click();
        },
      },
      {
        instruction: 'Click Accept on the card',
        act: async (p) => {
          await expect(p.getByTestId('assistant-card').last()).toContainText('Demo researcher');
          await p.getByTestId('assistant-accept').last().click();
        },
      },
      {
        instruction: 'Click Undo on the card',
        act: async (p) => {
          await p.screenshot({ path: `${SHOTS}1440-tutorial-assistant-intro.png` });
          await p.getByTestId('assistant-undo').last().click();
        },
      },
      {
        // add-assistant-auto-accept: the demo switch only (the sandbox answers the save).
        instruction: 'Turn on Auto-accept',
        act: async (p) => {
          await p.getByTestId('assistant-auto-accept').locator('[part~="label"]').click();
          await expect(p.getByTestId('assistant-auto-badge')).toHaveText(/Auto-accept on/);
        },
      },
    ]);
    await expectCleanedUp(page);
    expect(hits).toEqual([]);
    expect(await (await request.get('/api/profile/doc')).json()).toEqual(before);
  });

  test('Meet your assistant at 1024 (side panel), all by Show me', async ({ page, request }) => {
    test.setTimeout(180_000);
    const hits = spy(page);
    await ready(page, '#jobs', 1024);
    await page.goto('/#tutorial/assistant-intro');
    await showMeWalk(page, request, 'assistant-intro', [OPEN, 'Look at the context chip', 'Type a role to add, then Send', 'Click Accept on the card', 'Click Undo on the card', 'Turn on Auto-accept']);
    await expectCleanedUp(page);
    expect(hits).toEqual([]);
  });

  // assistant-full-coverage: a user-gated card in the sandbox. Send on the green card is a demo send:
  // no send, no assistant request and no Outreach write reaches the server.
  test('Let the assistant act for you at 1440, all by Show me: a demo send that goes nowhere', async ({ page, request }) => {
    test.setTimeout(180_000);
    const hits = spy(page);
    const sends = [];
    page.on('request', (r) => {
      if (/\/api\/(emails|contacts|mail)/.test(new URL(r.url()).pathname) && r.method() !== 'GET') sends.push(r.url());
    });
    const before = await (await request.get('/api/outreach')).json();
    await ready(page, '#jobs', 1440);
    await page.goto('/#tutorial/assistant-act');
    await showMeWalk(page, request, 'assistant-act', ['Open the assistant', 'Type the request, then Send', 'Read what the card will send', 'Click Send email on the card']);
    await expectCleanedUp(page);
    expect(hits).toEqual([]);
    expect(sends).toEqual([]);
    expect(await (await request.get('/api/outreach')).json()).toEqual(before);
  });

  test('Improve your profile with the assistant at 1440: real clicks; the real profile is untouched', async ({ page, request }) => {
    test.setTimeout(180_000);
    const hits = spy(page);
    const before = await (await request.get('/api/profile/doc')).json();
    await ready(page, '#settings-profile', 1440);
    await page.goto('/#tutorial/profile-assistant');
    await walkTutorial(page, request, 'profile-assistant', [
      {
        instruction: 'Click the first bullet',
        act: async (p) => {
          await p.locator('[data-tutorial="profile-item"] .ptext').click();
          await expect(p.locator('[data-tutorial="profile-item"]')).toHaveClass(/\bselected\b/);
        },
      },
      {
        instruction: 'Open the assistant',
        act: async (p) => {
          await p.getByTestId('assistant-toggle').click();
          await expect(p.getByTestId('assistant-context')).toContainText('Settings → Bullet 1 of');
        },
      },
      { instruction: 'Click Improve this item', act: (p) => p.locator('[data-tutorial="assistant-suggest-improve"]').click() },
      {
        instruction: 'Click Accept on the card',
        act: async (p) => {
          await expect(p.getByTestId('assistant-card').last()).toContainText('end to end');
          await p.getByTestId('assistant-accept').last().click();
        },
      },
      {
        instruction: 'Click Undo on the card',
        act: async (p) => {
          await p.screenshot({ path: `${SHOTS}1440-tutorial-profile-assistant.png` });
          await p.getByTestId('assistant-undo').last().click();
        },
      },
    ]);
    await expectCleanedUp(page);
    expect(hits).toEqual([]);
    expect(await (await request.get('/api/profile/doc')).json()).toEqual(before);
  });

  test('Improve a letter with the assistant at 1440: real clicks; the demo letter is a Draft after Accept, and Undo works', async ({ page, request }) => {
    test.setTimeout(180_000);
    const hits = spy(page);
    const before = await (await request.get('/api/letters')).json();
    await ready(page, '#letters', 1440);
    await page.goto('/#tutorial/letters-assistant');
    let body = '';
    await walkTutorial(page, request, 'letters-assistant', [
      { instruction: 'Click Draft letter', act: (p) => p.getByTestId('letter-generate').click() },
      {
        instruction: 'Open the assistant',
        act: async (p) => {
          body = await p.getByTestId('letter-body').inputValue();
          await p.getByTestId('assistant-toggle').click();
          await expect(p.getByTestId('assistant-context')).toContainText('Letters → ');
        },
      },
      { instruction: 'Click Improve this letter', act: (p) => p.locator('[data-tutorial="assistant-suggest-improve"]').click() },
      {
        instruction: 'Click Accept on the card',
        act: async (p) => {
          await expect(p.getByTestId('assistant-card').last()).toContainText('Rewrite the letter from');
          await p.getByTestId('assistant-accept').last().click();
          await expect(p.getByTestId('letter-status')).toHaveText('Draft');
          await expect(p.getByTestId('letter-body')).not.toHaveValue(body);
        },
      },
      {
        instruction: 'Click Undo on the card',
        act: async (p) => {
          await p.screenshot({ path: `${SHOTS}1440-tutorial-letters-assistant.png` });
          await p.getByTestId('assistant-undo').last().click();
          await expect(p.getByTestId('letter-body')).toHaveValue(body);
          await expect(p.getByTestId('letter-status')).toHaveText('Draft');
        },
      },
    ]);
    await expectCleanedUp(page);
    expect(hits).toEqual([]);
    expect(await (await request.get('/api/letters')).json()).toEqual(before);
  });

  test('Improve a letter with the assistant at 1024, all by Show me', async ({ page, request }) => {
    test.setTimeout(180_000);
    const hits = spy(page);
    await ready(page, '#letters', 1024);
    await page.goto('/#tutorial/letters-assistant');
    await showMeWalk(page, request, 'letters-assistant', ['Click Draft letter', 'Open the assistant', 'Click Improve this letter', 'Click Accept on the card', 'Click Undo on the card']);
    await expectCleanedUp(page);
    expect(hits).toEqual([]);
  });

  test('Ask the assistant about a resume at 1440: real clicks; no real mission changes', async ({ page, request }) => {
    test.setTimeout(180_000);
    const hits = spy(page);
    const before = (await (await request.get('/api/applications')).json()).map((a) => [a.id, a.updated_ms]);
    await ready(page, '#resumes', 1440);
    await page.goto('/#tutorial/resumes-assistant');
    await walkTutorial(page, request, 'resumes-assistant', [
      { instruction: 'Open the first demo mission', act: (p) => p.locator('[data-tutorial="resumes-open"]').first().click() },
      {
        instruction: 'Open the assistant',
        act: async (p) => {
          await p.getByTestId('assistant-toggle').click();
          await expect(p.getByTestId('assistant-context')).toContainText('Resumes → ');
        },
      },
      { instruction: 'Click Review against the JD', act: (p) => p.locator('[data-tutorial="assistant-suggest-review"]').click() },
      {
        instruction: 'Click Accept on the line edit',
        act: async (p) => {
          await expect(p.getByTestId('assistant-card').last().getByTestId('assistant-card-status')).toHaveText('Blocked');
          await p.screenshot({ path: `${SHOTS}1440-tutorial-resumes-assistant.png` });
          await p.getByTestId('assistant-accept').first().click();
        },
      },
    ]);
    await expectCleanedUp(page);
    expect(hits).toEqual([]);
    expect((await (await request.get('/api/applications')).json()).map((a) => [a.id, a.updated_ms])).toEqual(before);
  });
});
