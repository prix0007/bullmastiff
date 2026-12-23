// Helpers the E2E specs share. The HUD is the Lit + Shoelace UI (frontend/dist) at /; the old UI
// and the E2E_UI switch are retired (p4 T1b), so `hud()` is kept only so the specs read the same.
//
// Shadow DOM: Playwright's getByRole / getByTestId / getByLabel / getByText and CSS locators pierce
// open shadow roots, so prefer them. `document.querySelector` inside page.evaluate does NOT pierce:
// use `deepQuery` below there.

/** `hud('/#resumes')` -> '/#resumes'. E2E_UI is ignored: there is one UI. */
export function hud(path = '/') {
  return path.startsWith('/') ? path : `/${path}`;
}

export const byTestId = (scope, id) => scope.getByTestId(id);
export const byRole = (scope, role, opts) => scope.getByRole(role, opts);
export const stageNav = (page) => page.getByRole('navigation', { name: 'Stages' });
export const stageLink = (page, name) => stageNav(page).getByRole('link', { name, exact: true });

/** In-page: querySelector that also searches open shadow roots. Pass to page.evaluate/waitForFunction. */
export function deepQuery(selector, root = document) {
  const found = root.querySelector(selector);
  if (found) return found;
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) {
      const inner = deepQuery(selector, el.shadowRoot);
      if (inner) return inner;
    }
  }
  return null;
}

/**
 * Record CSP violations (in page) and requests to any origin but the server (in the test).
 * Call before page.goto. `report()` returns { csp: [...], external: [...] }.
 */
export async function watchPolicy(page, baseURL) {
  const own = new URL(baseURL).origin;
  const external = [];
  page.on('request', (r) => {
    const u = r.url();
    if (u.startsWith('data:') || u.startsWith('blob:') || u.startsWith('about:')) return;
    // The PDF preview loads the browser's own viewer (chrome:// and chrome-extension:// URLs):
    // part of the browser, not a request to another origin. Every http(s) request must be ours.
    if (/^chrome(-extension)?:/.test(u)) return;
    if (new URL(u).origin !== own) external.push(u);
  });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`);
    });
  });
  return {
    async report() {
      const csp = await page.evaluate(() => window.__cspViolations || []);
      return { csp, external: [...external] };
    },
  };
}

/**
 * The full text of a `hud-info-tip` (ui-concise-instructions): what its info button's
 * aria-describedby points at, or the body of its "More info" disclosure inside a modal.
 * `tip` is a locator of the hud-info-tip (or of an element holding exactly one).
 */
export async function infoTipText(tip) {
  const host = (await tip.evaluate((el) => el.localName)) === 'hud-info-tip' ? tip : tip.locator('hud-info-tip');
  return host.evaluate((el) => {
    const root = el.shadowRoot;
    const btn = root.querySelector('button[aria-describedby]');
    if (btn) return btn.getAttribute('aria-describedby').split(/\s+/).map((id) => root.getElementById(id)?.textContent ?? '').join(' ').replace(/\s+/g, ' ').trim();
    return (root.querySelector('details [part="text"]')?.textContent ?? '').replace(/\s+/g, ' ').trim();
  });
}
