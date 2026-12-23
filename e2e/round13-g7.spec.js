// Round 13 G7 (b2-3): a Jobs search with no network, no answer or no results ends in an empty
// or error state with Retry, never an endless skeleton. Every case is injected with page.route.
import { test, expect } from '@playwright/test';
import { ensureAccount } from './port-c.helpers.js';

const answer = (over = {}) => ({ results: [], searched: ['remotive', 'remoteok'], errors: [], also: [], ranking: 'hand', ...over });
const json = (body) => (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

async function search(page, q = 'rust') {
  await page.getByTestId('jobs-query').fill(q);
  await page.getByTestId('jobs-search').click();
}

test.describe('round 13 G7: Jobs search always ends', () => {
  test.beforeAll(async ({ request }) => {
    await ensureAccount(request);
  });
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test('every source unreachable: an error with Retry, not "No listings matched"; Retry recovers', async ({ page }) => {
    await page.route('**/api/jobs/search', json(answer({ errors: [{ source: 'remotive', error: 'connect failed' }, { source: 'remoteok', error: 'connect failed' }] })));
    await page.goto('/#jobs');
    await search(page);
    const alert = page.getByTestId('jobs-error');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/couldn.t reach/i);
    await expect(page.getByTestId('jobs-searching')).toHaveCount(0);
    await expect(page.getByTestId('jobs-results')).not.toContainText('No listings matched');
    await page.unrouteAll();
    let calls = 0;
    await page.route('**/api/jobs/search', (route) => {
      calls++;
      return json(answer())(route);
    });
    await alert.getByRole('button', { name: /retry/i }).click();
    await expect(page.getByTestId('jobs-error')).toHaveCount(0);
    expect(calls).toBe(1);
    await expect(page.getByTestId('jobs-empty')).toBeVisible();
  });

  test('no network at all (the request fails): an error with Retry', async ({ page }) => {
    await page.route('**/api/jobs/search', (route) => route.abort('internetdisconnected'));
    await page.goto('/#jobs');
    await search(page);
    await expect(page.getByTestId('jobs-error')).toBeVisible();
    await expect(page.getByTestId('jobs-error').getByRole('button', { name: /retry/i })).toBeVisible();
    await expect(page.getByTestId('jobs-searching')).toHaveCount(0);
  });

  test('an answer that never comes: Cancel throughout, slow at 20 s, stopped at 45 s with Retry', async ({ page }) => {
    await page.clock.install();
    await page.route('**/api/jobs/search', () => {
      /* never answered */
    });
    await page.goto('/#jobs');
    await search(page);
    await expect(page.getByTestId('jobs-searching')).toBeVisible();
    // Round 14 (c2-3): Cancel from the start; the "job sites are slow" line from 20 s; stopped at 45 s.
    await expect(page.getByTestId('jobs-cancel')).toBeVisible();
    await page.clock.runFor(18_000);
    await expect(page.getByTestId('jobs-slow')).toHaveCount(0);
    await page.clock.runFor(3_000);
    await expect(page.getByTestId('jobs-slow')).toBeVisible();
    await expect(page.getByTestId('jobs-slow')).toContainText('45 s');
    await expect(page.getByTestId('jobs-cancel')).toBeVisible();
    await page.clock.runFor(22_000);
    await expect(page.getByTestId('jobs-searching')).toBeVisible();
    await expect(page.getByTestId('jobs-cancel')).toBeVisible();
    await page.clock.runFor(3_000);
    await expect(page.getByTestId('jobs-searching')).toHaveCount(0);
    const alert = page.getByTestId('jobs-error');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/took too long/i);
    await expect(alert.getByRole('button', { name: /retry/i })).toBeVisible();
    await expect(page.getByTestId('jobs-search')).toHaveAttribute('aria-busy', 'false');
  });

  test('no results: the empty state has a CTA back to the search words', async ({ page }) => {
    await page.route('**/api/jobs/search', json(answer()));
    await page.goto('/#jobs');
    await search(page);
    const empty = page.getByTestId('jobs-empty');
    await expect(empty).toContainText('No listings matched. Try fewer or broader words.');
    await empty.getByRole('button', { name: /edit search/i }).click();
    await expect(page.getByTestId('jobs-query')).toBeFocused();
  });

  test('no results and some sources failed: the empty state says so and offers Retry', async ({ page }) => {
    let calls = 0;
    await page.route('**/api/jobs/search', (route) => {
      calls++;
      return json(answer({ errors: [{ source: 'remoteok', error: 'timed out' }] }))(route);
    });
    await page.goto('/#jobs');
    await search(page);
    const empty = page.getByTestId('jobs-empty');
    await expect(empty).toContainText(/could not be searched/);
    await empty.getByRole('button', { name: /retry/i }).click();
    await expect.poll(() => calls).toBe(2);
  });
});
