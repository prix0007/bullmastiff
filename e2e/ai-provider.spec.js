// desktop-ai-provider 8.1: Settings → Connections → AI. Enter, check and save a key; switch to Off;
// the AI actions show the needs-AI state; switch back with no reload.
//
// The /api/ai/* endpoints are played by a stateful mock in the page (page.route), standing in for
// the server and Anthropic's Models API: no real key, keychain or network is ever touched. The
// assistant itself runs on the server's fake provider (RESUME_FAKE_ASSISTANT=1).
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';

const GOOD = 'sk-ant-api03-e2e-fake-key-a1F2';

function mockAi(page) {
  const st = {
    provider: 'off',
    model: 'claude-opus-5-5',
    key: { stored: false, last4: null, source: null, unchecked: false },
    cli: { found: false, signed_in: false, version: null, plan: null, outdated: false },
    state: 'ok',
  };
  const seen = [];
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const check = (key) => (key === GOOD ? 'ok' : 'invalid_key');
  return {
    seen,
    st,
    install: () =>
      page.route(/\/api\/ai\//, async (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        const body = req.postDataJSON?.() ?? null;
        seen.push(`${req.method()} ${path}`);
        if (req.method() === 'GET' && path === '/api/ai/status') return json(route, st);
        if (req.method() === 'GET' && path === '/api/ai/usage') return json(route, { api_usd_estimate: 0.42, calls: 2, tokens: 900, cli_equivalent_usd: null, as_of: '2026-11-03', cap: null });
        if (req.method() === 'POST' && path === '/api/ai/key/validate') {
          const key = body?.key ?? (st.key.stored ? GOOD : '');
          await new Promise((r) => setTimeout(r, 300));
          return json(route, { code: check(key), models: check(key) === 'ok' ? ['claude-opus-5-5'] : [] });
        }
        if (req.method() === 'PUT' && path === '/api/ai/key') {
          if (check(body.key) !== 'ok') return json(route, { code: 'invalid_key', error: 'Anthropic rejected this key.' }, 400);
          st.key = { stored: true, last4: body.key.slice(-4), source: 'keychain', unchecked: false };
          st.provider = 'api';
          return json(route, { ok: true, check: 'ok', unchecked: false });
        }
        if (req.method() === 'PUT' && path === '/api/ai/provider') {
          if (body.provider === 'api' && !st.key.stored) return json(route, { code: 'no_key', error: 'Add a key first.' }, 409);
          st.provider = body.provider;
          return json(route, st);
        }
        if (req.method() === 'PUT' && path === '/api/ai/settings') return json(route, { ok: true });
        return json(route, { error: `no mock for ${req.method()} ${path}` }, 404);
      }),
  };
}

async function assistantSays(page, off) {
  await page.getByTestId('assistant-toggle').click();
  await expect(page.getByTestId('assistant-panel')).toBeVisible();
  if (off) {
    const gone = page.getByTestId('assistant-not-connected');
    await expect(gone).toBeVisible();
    await expect(gone.getByRole('heading', { name: 'AI is off' })).toBeVisible();
    await expect(gone.getByRole('link', { name: 'Turn on AI' })).toHaveAttribute('href', '#settings-connections');
  } else {
    await expect(page.getByTestId('assistant-not-connected')).toHaveCount(0);
    await expect(page.getByTestId('assistant-input')).toBeEnabled();
  }
  await page.getByTestId('assistant-close').click();
  await expect(page.getByTestId('assistant-panel')).toBeHidden();
}

test('AI card: check and save a key, switch to Off and back, with no reload', async ({ page }) => {
  await ensureReady(page.request);
  const ai = mockAi(page);
  await ai.install();
  await page.goto('/#settings-connections');
  const card = page.getByTestId('settings-ai');
  await expect(card.getByRole('heading', { name: 'AI', exact: true })).toBeVisible();
  const group = card.getByRole('group', { name: 'Provider' });
  await expect(group.getByRole('radio', { name: /^Off/ })).toBeChecked();
  await expect(card.getByTestId('ai-status')).toContainText('Off');
  // No developer instruction anywhere on the card.
  await expect(card).not.toContainText('ANTHROPIC_API_KEY');
  await expect(card).not.toContainText('resume serve');

  // AI off: the assistant says so, with a link to Settings.
  await assistantSays(page, true);

  // Pick API key: the key field opens and takes focus.
  await group.getByRole('radio', { name: /^API key/ }).check();
  const field = card.getByLabel('Anthropic API key');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('type', 'password');
  const show = card.getByTestId('ai-key-show');
  await show.click();
  await expect(show).toHaveAttribute('aria-pressed', 'true');
  await expect(field).toHaveAttribute('type', 'text');

  // A wrong key: rejected, the field marked invalid and focused, nothing saved.
  await field.fill('sk-ant-wrong');
  await card.getByTestId('ai-key-check').click();
  await expect(card.getByTestId('ai-key-err')).toHaveText('Anthropic rejected this key. Check you copied all of it.');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toBeFocused();
  expect(ai.st.key.stored).toBe(false);

  // The right key: checked, then saved; only its last four characters are shown.
  await field.fill(`  ${GOOD}  `);
  await card.getByTestId('ai-key-check').click();
  await expect(card.getByTestId('ai-check-result')).toHaveText('Key works.');
  await card.getByTestId('ai-key-save').click();
  await expect(card.getByTestId('ai-key-row')).toContainText('Key ending …a1F2 · saved in keychain');
  await expect(card).not.toContainText(GOOD);
  await expect(card.getByTestId('ai-status')).toContainText('On · API key');
  await expect(card.getByTestId('ai-cost')).toContainText('≈ $0.42 today');
  await assistantSays(page, false);

  // Off, then back on, without a reload.
  await group.getByRole('radio', { name: /^Off/ }).check();
  await expect(card.getByTestId('ai-status')).toContainText('Off');
  await assistantSays(page, true);
  await group.getByRole('radio', { name: /^API key/ }).check();
  await expect(card.getByTestId('ai-status')).toContainText('On · API key');
  await assistantSays(page, false);
  expect(ai.seen.filter((s) => s === 'PUT /api/ai/provider')).toHaveLength(2);
  expect(ai.seen.filter((s) => s === 'PUT /api/ai/key')).toHaveLength(1);
});
