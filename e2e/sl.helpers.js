// One way to pick an sl-select option the way a user does (polish merge: G5's slPick and G6's pickSl
// in hud.spec, deduped). Open the combobox, wait for the option, click it, and check the value.
//
// No retry loop (polish merge F): the "reopen during the close animation leaves it shut" race was
// Shoelace's own (stopAnimations missed the popup's animation) and is fixed in the product
// (frontend/src/components/sl-select-race.ts), so one press opens the list, also right after an
// earlier pick closed it. The combobox part is the click target, so a label above it or a modal
// around it does not swallow the click (G2).
import { expect } from '@playwright/test';

/**
 * In `scope` (a page or a locator), open the sl-select with this test id and click the option with
 * `value`, or the first option whose text contains `{ label }`. Resolves once the select holds it
 * and its list has closed.
 */
export async function slPick(scope, testid, pick) {
  const select = scope.getByTestId(testid);
  await expect(select).toBeVisible();
  const option = typeof pick === 'string' ? select.locator(`sl-option[value="${pick}"]`) : select.locator('sl-option', { hasText: pick.label }).first();
  const value = typeof pick === 'string' ? pick : await option.getAttribute('value');
  if ((await select.evaluate((el) => el.value)) === value) return;
  // A press on an open select's combobox would close it: press only a shut one.
  if (!(await select.evaluate((el) => el.open))) await select.locator('[part~="combobox"]').click();
  await expect(select).toHaveAttribute('open', '');
  await expect(option).toBeVisible();
  await option.click();
  await expect(select).toHaveJSProperty('value', value);
  await expect(select).not.toHaveAttribute('open', '');
}
