// add-feature-tutorials T2c: every Outreach, Inbox, Letters and Settings tutorial walked end to end
// in Brave by real actions, with Show me on at least one step each, Exit and Resume (Outreach), a
// keyboard-only run (Inbox) and a run at 1024 (Letters). Each run checks the coach-mark probe on
// every step, takes a screenshot per step, logs every request (no send, approve, delete-all,
// export, connect, retrain, profile, preferences or saved-search write reaches the server), and
// checks that nothing of the demo is left and the user's real data is unchanged.
import { test, expect } from '@playwright/test';
import { disconnectGmail } from './port-c.helpers.js';
import { coach, ensureReady, expectCleanedUp, expectStep, probeCoach, progressOf, resetTutorials, riskyLog, walkTutorial } from './tutorials.helpers.js';

const SHOTS = 'test-results/tutorials/';

/** Every write a T2c tutorial could make for real (on top of the harness's own list). */
const T2C_RISKY = [
  /^\/api\/contacts/,
  /^\/api\/emails/,
  /^\/api\/mail\//,
  /^\/api\/inbox\/check$/,
  /^\/api\/replies\//,
  /^\/api\/recommenders/,
  /^\/api\/letters/,
  /^\/api\/account$/,
  /^\/api\/account\/tour$/,
  /^\/api\/profile\//,
  /^\/api\/portals\//,
  /^\/api\/jobs\/watchlist$/,
  /^\/api\/preferences$/,
  /^\/api\/saved-searches/,
  /^\/api\/learning\//,
  /^\/api\/applications\/.+\/rebuild$/,
];

async function ready(page, hash, width = 1440) {
  await page.setViewportSize({ width, height: width === 1024 ? 768 : 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** A screenshot before each step's action, then the action. */
function shot(name) {
  let n = 0;
  return (fn) => async (p) => {
    await p.screenshot({ path: `${SHOTS}${name}-step${++n}.png` });
    await fn(p);
  };
}

const show = (p) => p.getByTestId('coach-show').click();
const next = (p) => p.getByTestId('coach-next').click();

/** The real state of the user's own data the tutorials must leave unchanged. */
async function realState(request) {
  const get = async (path) => (await request.get(path)).json();
  return {
    account: (await get('/api/account')).account,
    preferences: (await get('/api/preferences')).preferences,
    saved: (await get('/api/saved-searches')).items,
    watchlist: (await get('/api/jobs/watchlist')).text,
    portals: (await get('/api/portals')).portals.map((p) => [p.id, p.enabled]),
    learning: await get('/api/learning/status'),
    outreach: await get('/api/outreach'),
    letters: await get('/api/letters'),
    profile: await get('/api/profile/doc'),
    audit: (await get('/api/audit-log?limit=50')).entries.filter((e) => e.kind !== 'export').length,
  };
}

/** After a tutorial: nothing of the demo is on the page and the real data is as it was. */
async function expectAllClean(page, request, before, log) {
  await expectCleanedUp(page);
  await expect(page.getByTestId('tutorial-chip')).toHaveCount(0);
  await expect(page.getByText('Sam Example')).toHaveCount(0);
  await expect(page.getByText('Demo headline', { exact: false })).toHaveCount(0);
  expect(log.report()).toEqual([]);
  expect(await realState(request)).toEqual(before);
}

test.describe.serial('Tutorials (T2c: Outreach, Inbox, Letters, Settings)', () => {
  let before;

  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    // Own precondition, before the baseline: an earlier spec in the shard (port-c, round12-g6) may
    // have left fake Gmail connected, and the Outreach tests expect the real Outreach without it.
    await disconnectGmail(request);
    before = await realState(request);
  });

  test.beforeEach(async ({ request }) => {
    await resetTutorials(request);
  });

  test('Learn this is on and the first-visit nudge names the tutorial on every T2c stage and Settings tab', async ({ page }) => {
    await ready(page, '#outreach', 1024);
    for (const [id, name, title, min] of [
      ['outreach', 'Outreach', 'Outreach', 3],
      ['inbox', 'Inbox', 'Inbox', 1],
      ['letters', 'Letters', 'Recommendation letters', 3],
    ]) {
      await page.getByTestId(`nav-${id}`).click();
      const view = page.getByTestId(`view-${id}`);
      const learn = view.getByRole('button', { name: `Learn this: ${name} tutorial` });
      await expect(learn).toHaveAttribute('aria-disabled', 'false');
      await expect(view.getByTestId('tutorial-nudge')).toContainText(`New here? Take the ${min}-minute tutorial: ${title}`);
    }
    await page.getByTestId('nav-settings').click();
    for (const [tab, name] of Object.entries({ account: 'Account', profile: 'Profile', connections: 'Connections', sources: 'Job sources', preferences: 'Preferences', saved: 'Saved searches', learning: 'Learning', privacy: 'Privacy & data' })) {
      await page.getByTestId(`stab-${tab}`).click();
      const view = page.getByTestId('view-settings');
      await expect(view.getByRole('button', { name: `Learn this: ${name} tutorial` })).toHaveAttribute('aria-disabled', 'false');
      await expect(view.getByTestId('tutorial-nudge')).toContainText(`tutorial: Settings → ${name}`);
    }
    await page.screenshot({ path: `${SHOTS}1024-settings-privacy-nudge.png` });
    // Start from the nudge: the tutorial starts on that tab.
    await page.getByTestId('view-settings').getByTestId('nudge-start').click();
    await expectStep(page, 1, 5, 'Click Export my data');
    await page.getByTestId('coach-exit').click();
    await expect(coach(page)).toHaveCount(0);
  });

  test('Outreach at 1440: contact, draft, polish, attach, named confirm (a dry run), follow-ups, mail settings', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#outreach');
    await page.getByTestId('view-outreach').getByRole('button', { name: 'Learn this: Outreach tutorial' }).click();
    await expect(page.getByTestId('tutorial-banner')).toContainText('Tutorial · demo data');
    const s = shot('1440-outreach');
    await walkTutorial(page, request, 'outreach', [
      {
        instruction: 'Add the demo contact',
        act: s(async (p) => {
          await expect(p.getByTestId('outreach-app')).toContainText('Demo Product Designer · Demo Co');
          await p.getByTestId('contact-name').fill('Sam Example');
          await p.getByTestId('contact-email').fill('sam@demo.example.com');
          await p.getByTestId('contact-add').click();
        }),
      },
      { instruction: 'Click Draft email', act: s(show) },
      {
        instruction: 'Click Polish with Claude',
        act: s(async (p) => {
          await expect(p.getByTestId('contacts').getByTestId('tutorial-chip')).toHaveText('Tutorial');
          await p.getByTestId('draft-polish').click();
        }),
      },
      { instruction: 'Check Attach the tailored resume', act: s((p) => p.getByTestId('draft-attach').check()) },
      { instruction: 'Click Send…', act: s((p) => p.getByTestId('draft-send').click()) },
      {
        instruction: 'Press the named confirm',
        act: s(async (p) => {
          await expect(p.getByTestId('draft-send-confirm')).toContainText('sam@demo.example.com with resume');
          await p.getByTestId('draft-send-confirm').click();
          await expect(p.getByTestId('draft-state')).toHaveText('Sent (tutorial: nothing was sent)');
        }),
      },
      {
        instruction: 'Read the follow-ups due',
        act: s(async (p) => {
          await expect(p.getByTestId('followups')).toContainText('Jordan Placeholder');
          await next(p);
        }),
      },
      { instruction: 'Open the mail settings', act: s((p) => p.locator('[data-tutorial="outreach-mail-settings"]').click()) },
    ]);
    await expect(page.getByTestId('view-settings')).toBeVisible();
    await expectAllClean(page, request, before, log);
  });

  test('Outreach Exit and Resume: Esc keeps the step; after a reload Resume puts the demo contact back and continues', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#outreach');
    await page.goto('/#tutorial/outreach');
    await expectStep(page, 1, 8, 'Add the demo contact');
    await show(page);
    await expectStep(page, 2, 8, 'Click Draft email');
    await show(page);
    await expectStep(page, 3, 8, 'Click Polish with Claude');
    await page.keyboard.press('Escape');
    await expect(coach(page)).toHaveCount(0);
    await expect(page.getByTestId('tutorial-banner')).toHaveCount(0);
    // The real Outreach is back (no demo contact, application or Gmail).
    await expect(page.getByText('Sam Example')).toHaveCount(0);
    await expect(page.getByTestId('outreach-gmail-note')).toContainText('Gmail is not connected');
    await expect.poll(async () => progressOf(request, 'outreach')).toMatchObject({ status: 'in_progress', step: 3 });

    await page.reload();
    await expect(page.locator('.toast').filter({ hasText: 'Continue the Outreach tutorial? Step 3 of 8' })).toBeVisible();
    await page.getByTestId('help-menu').click();
    await page.getByRole('menuitem', { name: 'Tutorials' }).click();
    const row = page.locator('[data-testid="tut-row"][data-id="outreach"]');
    await expect(row.getByTestId('tut-status')).toHaveText('In progress · step 3 of 8');
    await row.getByTestId('tut-start').click();
    await expectStep(page, 3, 8, 'Click Polish with Claude');
    // The steps before were set up again on fresh demo data: the contact and its draft are back.
    await expect(page.getByTestId('draft-editor')).toBeVisible();
    await probeCoach(page);
    await page.screenshot({ path: `${SHOTS}1440-outreach-resumed.png` });
    await page.getByTestId('draft-polish').click();
    await expectStep(page, 4, 8, 'Check Attach the tailored resume');
    await page.getByTestId('coach-exit').click();
    await expect(coach(page)).toHaveCount(0);
    await expectAllClean(page, request, before, log);
  });

  test('Inbox by keyboard only (Learn this, Tab, Enter): sentiment, Check inbox now, open the new reply', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#inbox');
    const learn = page.getByTestId('view-inbox').getByRole('button', { name: 'Learn this: Inbox tutorial' });
    await learn.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('coach-title')).toBeFocused();
    for (let n = 1; n <= 3; n++) {
      await expect(page.getByTestId('coach-progress')).toHaveText(`Step ${n} of 3`);
      await probeCoach(page);
      await page.screenshot({ path: `${SHOTS}1440-inbox-keyboard-step${n}.png` });
      if (!(await page.evaluate(() => !!document.querySelector('hud-coachmark')?.shadowRoot?.activeElement))) {
        await page.keyboard.press('Alt+KeyT');
        await expect(page.getByTestId('coach-title')).toBeFocused();
      }
      await page.keyboard.press('Tab');
      await expect(n === 1 ? page.getByTestId('coach-next') : page.getByTestId('coach-show')).toBeFocused();
      await page.keyboard.press('Enter');
      if (n === 2) {
        await expect(page.getByTestId('inbox-check')).toHaveAttribute('aria-busy', 'true');
        await expect(page.getByTestId('inbox-unread')).toContainText('1 unread');
      }
    }
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('coach-done')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(learn).toBeFocused();
    await expect.poll(async () => (await progressOf(request, 'inbox'))?.status).toBe('done');
    await expectAllClean(page, request, before, log);
  });

  test('Recommendation letters at 1024: recommender, draft, edit, preview, send for review and approve (dry runs)', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#letters', 1024);
    await page.goto('/#tutorial/letters');
    const s = shot('1024-letters');
    await walkTutorial(page, request, 'letters', [
      {
        instruction: 'Add the demo recommender',
        act: s(async (p) => {
          await p.getByTestId('rec-name').fill('Alex Demo');
          await p.getByTestId('rec-email').fill('alex@demo.example.com');
          // Every field the server requires (round 12, a5-2): the sandbox refuses what the app refuses.
          await p.getByTestId('rec-title').fill('Demo engineering lead');
          await p.getByTestId('rec-org').fill('Sample Studio');
          await p.getByTestId('rec-relationship').fill('Demo manager on the sample team');
          await p.getByTestId('rec-since').fill('2023');
          await p.locator('[data-tutorial="rec-evidence"]').check();
          await p.getByTestId('rec-save').click();
        }),
      },
      { instruction: 'Click Draft letter', act: s((p) => p.getByTestId('letter-generate').click()) },
      {
        instruction: 'Change a sentence in the letter',
        act: s(async (p) => {
          const body = p.getByTestId('letter-body');
          await expect(body).toHaveValue(/This is a demo letter/);
          await body.fill(`${await body.inputValue()}\nEdited by hand.`);
        }),
      },
      {
        instruction: 'Click Preview PDF',
        act: s(async (p) => {
          await show(p);
          await expect(p.getByTestId('letter-state')).toContainText('tutorial: no PDF is built');
        }),
      },
      { instruction: 'Click Send for review…', act: s((p) => p.getByTestId('letter-send').click()) },
      {
        instruction: 'Press the review confirm',
        act: s(async (p) => {
          await expect(p.getByTestId('letter-send-confirm')).toContainText('alex@demo.example.com');
          await p.getByTestId('letter-send-confirm').click();
          await expect(p.getByTestId('letter-state')).toHaveText('Sent for review (tutorial: nothing was sent)');
        }),
      },
      { instruction: 'Click Mark approved…', act: s((p) => p.getByTestId('letter-approve').click()) },
      {
        instruction: 'Press the approval confirm',
        act: s(async (p) => {
          await expect(p.getByTestId('letter-status')).toHaveText('Sent for review');
          await p.getByTestId('letter-approve-confirm').click();
        }),
      },
    ]);
    await expect(page.getByTestId('letter-preview')).toBeHidden();
    await expectAllClean(page, request, before, log);
  });

  test('Settings → Account: replay, the empty-name check, a demo save; the real account is back after', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#settings-account');
    await page.goto('/#tutorial/settings-account');
    const s = shot('1440-settings-account');
    await walkTutorial(page, request, 'settings-account', [
      { instruction: 'Read about Replay the tour', act: s(next) },
      { instruction: 'Select the name and delete it', act: s((p) => p.getByTestId('account-name').fill('')) },
      {
        instruction: 'Click Save',
        act: s(async (p) => {
          await p.getByTestId('account-save').click();
          await expect(p.locator('#account-name-error')).toBeVisible();
        }),
      },
      { instruction: 'Type a name', act: s(show) },
      {
        instruction: 'Click Save again',
        // The last step: the tutorial finishes (and its sandbox ends) as soon as the save took effect.
        act: s((p) => p.getByTestId('account-save').click()),
      },
    ]);
    await expect(page.getByTestId('account-name')).toHaveValue(before.account.name);
    await expectAllClean(page, request, before, log);
  });

  test('Settings → Profile: a demo profile replaces yours; edit, pin, add, Undo; yours is back after', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#settings-profile');
    await page.goto('/#tutorial/settings-profile');
    const s = shot('1440-settings-profile');
    await walkTutorial(page, request, 'settings-profile', [
      {
        instruction: 'Click Edit on the headline',
        act: s(async (p) => {
          await expect(p.getByTestId('profile-note')).toContainText('demo profile');
          await p.locator('[data-tutorial="profile-edit"]').first().click();
        }),
      },
      { instruction: 'Change the headline text', act: s((p) => p.getByTestId('pitem-text').fill('Demo headline, typed in the tutorial')) },
      { instruction: 'Click Save everywhere', act: s((p) => p.getByTestId('pitem-save').click()) },
      { instruction: 'Click Pin on a bullet', act: s(show) },
      {
        instruction: 'Add a bullet',
        act: s(async (p) => {
          await p.getByTestId('add-bullet-0').click();
          await p.getByRole('textbox', { name: 'New bullet' }).fill('Demo bullet typed in the tutorial');
          await p.locator('[data-tutorial="profile-add"]').click();
        }),
      },
      {
        instruction: 'Read where stale resumes are rebuilt',
        act: s(async (p) => {
          const link = p.getByTestId('profile-rebuild-link');
          await expect(link).toContainText('Rebuild stale resumes in Resumes (tutorial: disabled)');
          await expect(link).toHaveAttribute('aria-disabled', 'true');
          // Off in the tutorial: pressing it stays on Settings → Profile.
          // (force: Playwright waits for an aria-disabled element to be enabled.)
          await link.click({ force: true });
          await expect(p).not.toHaveURL(/#resumes/);
          await expect(p.getByTestId('profile-undo')).toBeVisible();
          await next(p);
        }),
      },
      { instruction: 'Click Undo last change', act: s((p) => p.getByTestId('profile-undo').click()) },
    ]);
    await expect(page.getByTestId('profile-note')).toContainText('data/profile.toml');
    await expectAllClean(page, request, before, log);
  });

  test('Settings → Connections: Claude explained, the demo Gmail cap and delay, Disconnect, Connect "(tutorial: disabled)"', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#settings-connections');
    await page.goto('/#tutorial/settings-connections');
    const s = shot('1440-settings-connections');
    await walkTutorial(page, request, 'settings-connections', [
      {
        instruction: 'Read how Claude is connected',
        act: s(async (p) => {
          await expect(p.getByTestId('claude-tutorial-note')).toBeVisible();
          await expect(p.getByTestId('gmail-status')).toContainText('you@demo.example.com');
          await next(p);
        }),
      },
      {
        instruction: 'Change the daily send cap',
        act: s(async (p) => {
          await p.locator('#cap').fill('9');
          await p.locator('#cap').blur();
        }),
      },
      { instruction: 'Change the follow-up delay', act: s(show) },
      {
        instruction: 'Click Disconnect twice',
        act: s(async (p) => {
          await p.getByTestId('gmail-disconnect').click();
          await expect(p.getByTestId('gmail-disconnect')).toHaveAttribute('aria-label', 'Confirm: disconnect Gmail');
          await p.getByTestId('gmail-disconnect').click();
        }),
      },
      {
        instruction: 'Type a Gmail address',
        act: s(async (p) => {
          await expect(p.getByTestId('gmail-connect')).toBeDisabled();
          await expect(p.getByTestId('gmail-connect')).toContainText('(tutorial: disabled)');
          await expect(p.getByTestId('gmail-tutorial-note')).toBeVisible();
          await p.getByTestId('gmail-email').fill('you@demo.example.com');
        }),
      },
    ]);
    await expect(page.getByTestId('gmail-connect')).toHaveText('Connect Gmail');
    await expectAllClean(page, request, before, log);
  });

  test('Settings → Job sources: search, read the access mode, switch a portal, watch a company (demo)', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#settings-sources');
    await page.goto('/#tutorial/settings-sources');
    const s = shot('1440-settings-sources');
    await walkTutorial(page, request, 'settings-sources', [
      { instruction: 'Search the portals', act: s((p) => p.getByTestId('portals-search').fill('remote')) },
      { instruction: 'Read how this portal is used', act: s(next) },
      { instruction: 'Switch a portal on or off', act: s(show) },
      { instruction: 'Type a company to watch', act: s((p) => p.getByTestId('jobs-watchlist').fill('greenhouse:democo')) },
      {
        instruction: 'Click Save watchlist',
        act: s((p) => p.getByTestId('jobs-watchlist-save').click()),
      },
    ]);
    await expect(page.getByTestId('jobs-watchlist')).toHaveValue(before.watchlist);
    await expectAllClean(page, request, before, log);
  });

  test('Settings → Preferences: filters, seniority, salary, a weight, the rerank limit, Save (demo) and Discard; GET /api/preferences unchanged', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#settings-preferences');
    await page.goto('/#tutorial/settings-preferences');
    const s = shot('1440-settings-preferences');
    await walkTutorial(page, request, 'settings-preferences', [
      {
        instruction: 'Choose where you can work',
        act: s(async (p) => {
          const onsite = p.getByTestId('prefs-onsite');
          if (await onsite.isChecked()) await p.getByTestId('prefs-remote-only').check();
          else await onsite.check();
        }),
      },
      {
        instruction: 'Set the lowest seniority',
        // An sl-select (polish G6): open it, then pick the third option.
        act: s(async (p) => {
          await p.getByTestId('prefs-seniority-min').click();
          await p.getByTestId('prefs-seniority-min').locator('sl-option').nth(2).click();
        }),
      },
      { instruction: 'Type a salary floor', act: s((p) => p.getByTestId('prefs-salary-amount').fill('60000')) },
      { instruction: 'Move a ranking weight', act: s(show) },
      { instruction: 'Read the rerank daily limit', act: s(next) },
      {
        instruction: 'Click Save preferences',
        act: s(async (p) => {
          await p.getByTestId('prefs-save').click();
          await expect(p.getByTestId('prefs-save')).toBeDisabled();
        }),
      },
      {
        instruction: 'Add a title word to exclude',
        act: s(async (p) => {
          await p.getByTestId('prefs-title-input').fill('intern');
          await p.getByTestId('prefs-title-input').press('Enter');
        }),
      },
      { instruction: 'Click Discard changes', act: s((p) => p.getByTestId('prefs-discard').click()) },
    ]);
    await expect(page.getByTestId('prefs-salary-amount')).toHaveValue(before.preferences.salary_floor ? String(before.preferences.salary_floor.amount) : '');
    await expectAllClean(page, request, before, log);
  });

  test('Settings → Saved searches: Run now and Cancel, edit, pause and delete demo searches; yours unchanged', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#settings-saved');
    await page.goto('/#tutorial/settings-saved');
    const s = shot('1440-settings-saved');
    await walkTutorial(page, request, 'settings-saved', [
      {
        instruction: 'Click Run now',
        act: s(async (p) => {
          await expect(p.getByTestId('saved-row').first().getByTestId('tutorial-chip')).toHaveText('Tutorial');
          await p.getByTestId('saved-run').first().click();
        }),
      },
      {
        instruction: 'Click Cancel',
        act: s(async (p) => {
          await p.getByTestId('saved-run-cancel').click();
          await expect(p.getByTestId('saved-note').first()).toContainText('Run cancelled');
        }),
      },
      { instruction: 'Click Edit', act: s(show) },
      { instruction: 'Change how often it runs', act: s(async (p) => {
          await p.getByTestId('saved-edit-interval').click();
          await p.getByTestId('saved-edit-interval').locator('sl-option').first().click();
        }) },
      { instruction: 'Click Save changes', act: s((p) => p.getByTestId('saved-edit-save').click()) },
      { instruction: 'Turn off Runs on its own', act: s((p) => p.locator('[data-tutorial="saved-switch"]').first().click()) },
      {
        instruction: 'Click Delete twice',
        act: s(async (p) => {
          // The armed confirm is [Delete?][Cancel][Delete] (G5): press the action, not the host's centre.
          await p.getByTestId('saved-delete').first().locator('button[part="button"]').click();
          await p.getByTestId('saved-delete-confirm').locator('button[part="button"]').click();
        }),
      },
    ]);
    await expectAllClean(page, request, before, log);
  });

  test('Settings → Learning: progress, a demo retrain, learned ranking on, a second retrain cancelled', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#settings-learning');
    await page.goto('/#tutorial/settings-learning');
    const s = shot('1440-settings-learning');
    await walkTutorial(page, request, 'settings-learning', [
      { instruction: 'Read the learning progress', act: s(next) },
      {
        instruction: 'Click Retrain now',
        act: s(async (p) => {
          await p.getByTestId('learning-retrain').click();
          await expect(p.getByTestId('learning-retrain')).toHaveAttribute('aria-busy', 'true');
        }),
      },
      { instruction: 'Turn on Use learned ranking', act: s((p) => p.locator('[data-tutorial="learning-use"] [part~="control"]').click()) },
      { instruction: 'Click Retrain now again', act: s(show) },
      {
        instruction: 'Click Cancel',
        act: s(async (p) => {
          await expect(p.getByTestId('learning-retrain')).toHaveAttribute('aria-busy', 'true');
          await p.getByTestId('learning-cancel').click();
        }),
      },
    ]);
    await expectAllClean(page, request, before, log);
  });

  test('Settings → Resume defaults: read the page limit, choose 1 page, save (demo)', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    await ready(page, '#settings-resume');
    await page.goto('/#tutorial/settings-resume');
    const s = shot('1440-settings-resume');
    await walkTutorial(page, request, 'settings-resume', [
      { instruction: 'Read the page limit', act: s(next) },
      { instruction: 'Choose 1 page', act: s((p) => p.getByTestId('rd-pages').locator('sl-radio-button[value="1"]').click()) },
      { instruction: 'Save the defaults', act: s((p) => p.getByTestId('rd-save').click()) },
    ]);
    await expectAllClean(page, request, before, log);
    // Nothing was saved for real.
    expect((await (await request.get('/api/resume-defaults')).json()).options).toEqual({});
  });

  test('Settings → Privacy & data: a demo export (no download), the audit filter, Delete everything never run', async ({ page, request }) => {
    const log = riskyLog(page, T2C_RISKY);
    const downloads = [];
    page.on('download', (d) => downloads.push(d.suggestedFilename()));
    await ready(page, '#settings-privacy');
    await page.goto('/#tutorial/settings-privacy');
    const s = shot('1440-settings-privacy');
    await walkTutorial(page, request, 'settings-privacy', [
      {
        instruction: 'Click Export my data',
        act: s(async (p) => {
          await p.getByTestId('export-btn').getByRole('button', { name: 'Export my data' }).click();
          await expect(p.getByTestId('export-done')).toContainText('tutorial-demo-export.json');
        }),
      },
      {
        instruction: 'Filter the audit log',
        act: s(async (p) => {
          await p.getByTestId('audit-kind').click();
          await p.getByTestId('audit-kind').locator('sl-option[value="send"]').click();
          await expect(p.getByTestId('audit-row')).toHaveCount(1);
        }),
      },
      { instruction: 'Click Delete everything…', act: s(show) },
      {
        instruction: 'Type the phrase delete everything',
        act: s(async (p) => {
          await p.getByTestId('delete-phrase').fill('delete everything');
          await expect(p.getByTestId('delete-confirm')).toBeDisabled();
          await expect(p.getByTestId('delete-confirm')).toHaveText('Delete everything (tutorial: disabled)');
        }),
      },
      { instruction: 'Click Keep my data', act: s((p) => p.getByTestId('delete-cancel').click()) },
    ]);
    expect(downloads).toEqual([]);
    await expect(page.getByTestId('delete-dialog')).not.toHaveAttribute('open', '');
    await expectAllClean(page, request, before, log);
  });
});
