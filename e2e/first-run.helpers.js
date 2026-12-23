// The first-run setup (desktop-first-run D1) for specs that walk it. Not a spec file.
// - getStarted: a new install opens on Welcome; Get started leads to About you.
// - finishSetup: from Choose your AI, skip AI, Gmail and the browser, then leave Ready with
//   Find jobs (or the tour, or Complete your profile). The tour never opens by itself any more.
import { expect } from '@playwright/test';

export async function getStarted(page) {
  await expect(page.getByTestId('onboard-step-title')).toHaveText('Welcome');
  await page.getByTestId('onboard-start').click();
  await expect(page.getByTestId('onboard-step-title')).toHaveText('About you');
}

export async function finishSetup(page, next = 'jobs') {
  const title = page.getByTestId('onboard-step-title');
  await expect(title).toHaveText('Choose your AI (optional)');
  for (const t of ['Gmail (optional)', 'Auto-apply browser (optional)', 'Ready']) {
    await page.getByTestId('onboard-skip').click();
    await expect(title).toHaveText(t);
  }
  if (next === 'tour') await page.getByTestId('setup-ready-tour').click();
  else if (next === 'jobs' && (await page.getByTestId('setup-ready-jobs').count())) await page.getByTestId('setup-ready-jobs').click();
  else await page.getByTestId('onboard-done').click();
  await expect(page.getByTestId('onboarding')).toBeHidden();
}
