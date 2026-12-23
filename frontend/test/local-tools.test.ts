// desktop-security-hardening 7.2 and 9.1 (design D6): Settings → Privacy & data → Local tools.
// Each external program shows a text status (never colour alone), its path in a monospace
// truncating cell with the full path in a tooltip, where it came from, and a Rescan busy button.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PdfTextStatus, ToolRow } from '../src/api';
import { HUD_EVENTS } from '../src/lib/events';
import { toolSourceText, toolStatusText } from '../src/stages/settings/local-tools-model';
import '../src/stages/settings/hud-settings-local-tools';
import { fakeFetch, until } from './fake-fetch';

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const ROWS: ToolRow[] = [
  { tool: 'tectonic', label: 'PDF engine (tectonic)', status: 'found', path: '/opt/homebrew/bin/tectonic', source: 'known', version: 'Tectonic 0.17.0', detail: null },
  { tool: 'pdftotext', label: 'PDF text reader (pdftotext)', status: 'missing', path: null, source: null, version: null, detail: "pdftotext isn't installed" },
  { tool: 'claude', label: 'Claude Code (claude)', status: 'unsafe', path: '/tmp/x/claude', source: null, version: null, detail: 'Not used: its folder is writable by other users.' },
  { tool: 'osascript', label: 'AppleScript (osascript)', status: 'found', path: '/usr/bin/osascript', source: 'known', version: null, detail: null },
  { tool: 'open', label: 'Open in browser (open)', status: 'found', path: '/usr/bin/open', source: 'override', version: null, detail: null },
];

type El = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

async function mount(): Promise<El> {
  const el = document.createElement('hud-settings-local-tools') as El;
  el.active = true;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

describe('local-tools-model', () => {
  it('names every status in words', () => {
    expect(toolStatusText(ROWS[0]!)).toBe('Found');
    expect(toolStatusText(ROWS[1]!)).toBe('Not installed');
    expect(toolStatusText(ROWS[2]!)).toBe('Blocked');
  });

  it('says where a tool came from', () => {
    expect(toolSourceText('override')).toBe('Your override');
    expect(toolSourceText('bundled')).toBe('Bundled with the app');
    expect(toolSourceText('known')).toBe('Install folder');
    expect(toolSourceText('path')).toBe('PATH');
    expect(toolSourceText(null)).toBe('');
  });
});

describe('hud-settings-local-tools', () => {
  it('shows a loader, then one row per tool with a text status and the full path in a tooltip', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    fakeFetch({ 'GET /api/tools/status': async () => (await gate, { tools: ROWS }) });
    const el = await mount();
    await until(() => expect(el.querySelector('[data-testid="tools-loading"]')).not.toBeNull());
    release();
    await until(() => expect(el.querySelectorAll('[data-testid="tool-row"]')).toHaveLength(5));
    const rows = [...el.querySelectorAll<HTMLElement>('[data-testid="tool-row"]')];
    const status = rows.map((r) => r.querySelector('[data-testid="tool-status"]')!.textContent!.trim());
    expect(status).toEqual(['Found', 'Not installed', 'Blocked', 'Found', 'Found']);
    // Never colour alone: each status carries an icon too, hidden from screen readers (the text says it).
    for (const r of rows) expect(r.querySelector('[data-testid="tool-status"] sl-icon')!.getAttribute('aria-hidden')).toBe('true');
    const path = rows[0]!.querySelector<HTMLElement>('[data-testid="tool-path"]')!;
    expect(path.tagName).toBe('CODE');
    expect(path.textContent!.trim()).toBe('/opt/homebrew/bin/tectonic');
    expect(path.closest('sl-tooltip')!.getAttribute('content')).toBe('/opt/homebrew/bin/tectonic');
    // Keyboard users reach the tooltip.
    expect(path.getAttribute('tabindex')).toBe('0');
    expect(rows[0]!.textContent).toContain('Install folder');
    expect(rows[0]!.textContent).toContain('Tectonic 0.17.0');
    expect(rows[1]!.textContent).toContain("pdftotext isn't installed");
    expect(rows[2]!.textContent).toContain('writable by other users');
  });

  it('Rescan is a busy button that posts once and shows the fresh list', async () => {
    const fresh = ROWS.map((r) => (r.tool === 'pdftotext' ? { ...r, status: 'found' as const, path: '/opt/homebrew/bin/pdftotext', source: 'known' as const, detail: null } : r));
    const f = fakeFetch({ 'GET /api/tools/status': () => ({ tools: ROWS }), 'POST /api/tools/rescan': () => ({ tools: fresh }) });
    const el = await mount();
    await until(() => expect(el.querySelectorAll('[data-testid="tool-row"]')).toHaveLength(5));
    const btn = el.querySelector('[data-testid="tools-rescan"]')!;
    expect(btn.tagName).toBe('HUD-BUSY-BUTTON');
    expect(btn.getAttribute('busy-label')).toBe('Rescanning…');
    await (btn as unknown as { run(): Promise<void> }).run();
    await until(() => expect(el.querySelectorAll('[data-testid="tool-status"]')[1]!.textContent!.trim()).toBe('Found'));
    expect(f.calls.filter((c) => c.method === 'POST' && c.path === '/api/tools/rescan')).toHaveLength(1);
  });

  it('a failed load shows an error with Retry, which loads again', async () => {
    let n = 0;
    fakeFetch({ 'GET /api/tools/status': () => (++n === 1 ? { status: 500, body: { error: 'Away.' } } : { tools: ROWS }) });
    const el = await mount();
    await until(() => expect(el.querySelector('[data-testid="tools-error"]')).not.toBeNull());
    el.querySelector('[data-testid="tools-error"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(el.querySelectorAll('[data-testid="tool-row"]')).toHaveLength(5));
  });

  it('keeps the visible copy short and the long text behind an info tip', async () => {
    fakeFetch({ 'GET /api/tools/status': () => ({ tools: ROWS }) });
    const el = await mount();
    await until(() => expect(el.querySelectorAll('[data-testid="tool-row"]')).toHaveLength(5));
    const hint = el.querySelector('[data-testid="tools-hint"]')!;
    const visible = [...hint.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent!.trim()).join(' ');
    expect(visible.length).toBeLessThanOrEqual(70);
    expect(hint.querySelector('hud-info-tip')!.getAttribute('text')!.length).toBeGreaterThan(80);
    // The list has an accessible name.
    const list = el.querySelector('[data-testid="tools-list"]')!;
    expect(list.getAttribute('aria-labelledby')).toBe('h-tools');
    expect(el.querySelector('#h-tools')!.textContent!.trim()).toBe('Local tools');
  });
});

describe('PDF text reader', () => {
  const PDF: PdfTextStatus = {
    setting: 'auto',
    active: 'pdftotext',
    message: null,
    backends: [
      { name: 'pdftotext', label: 'pdftotext (poppler)', status: 'found', path: '/opt/homebrew/bin/pdftotext', detail: null },
      { name: 'pdfium', label: 'Pdfium', status: 'found', path: '/Applications/Bullmastiff.app/Contents/Frameworks/libpdfium.dylib', detail: null },
    ],
  };
  type Select = HTMLElement & { value: string; disabled: boolean; helpText: string; updateComplete: Promise<boolean> };

  async function pick(el: El, value: string): Promise<Select> {
    await until(() => expect(el.querySelector('[data-testid="pdf-reader-select"]')).not.toBeNull());
    const sel = el.querySelector<Select>('[data-testid="pdf-reader-select"]')!;
    await sel.updateComplete;
    sel.value = value;
    sel.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    return sel;
  }

  afterEach(() => window.dispatchEvent(new CustomEvent(HUD_EVENTS.sandbox, { detail: { on: false } })));

  it('a failed save puts the saved choice back in the dropdown', async () => {
    const f = fakeFetch({
      'GET /api/tools/status': () => ({ tools: ROWS }),
      'GET /api/tools/pdf-text': () => PDF,
      'PUT /api/tools/pdf-text': () => ({ status: 500, body: { error: 'Disk full.' } }),
    });
    const el = await mount();
    const sel = await pick(el, 'pdfium');
    await until(() => expect(el.querySelector('[data-testid="pdf-reader-status"]')!.textContent).toContain("Couldn't save"));
    await el.updateComplete;
    expect(f.calls.some((c) => c.method === 'PUT' && c.path === '/api/tools/pdf-text')).toBe(true);
    expect(sel.value).toBe('auto');
  });

  it('in a tutorial the reader cannot be changed and says why', async () => {
    const f = fakeFetch({ 'GET /api/tools/status': () => ({ tools: ROWS }), 'GET /api/tools/pdf-text': () => PDF });
    window.dispatchEvent(new CustomEvent(HUD_EVENTS.sandbox, { detail: { on: true } }));
    const el = await mount();
    await until(() => expect(el.querySelector('[data-testid="pdf-reader-select"]')).not.toBeNull());
    const sel = el.querySelector<Select>('[data-testid="pdf-reader-select"]')!;
    expect(sel.disabled).toBe(true);
    expect(sel.helpText.length).toBeGreaterThan(0);
    expect(sel.helpText.length).toBeLessThanOrEqual(60);
    expect(f.calls.some((c) => c.method === 'PUT')).toBe(false);
    // The tutorial ends: the choice can be changed again.
    window.dispatchEvent(new CustomEvent(HUD_EVENTS.sandbox, { detail: { on: false } }));
    await until(() => expect(sel.disabled).toBe(false));
    expect(sel.helpText).toBe('');
  });
});

describe('Privacy & data', () => {
  it('shows the Local tools panel', () => {
    const src = readFileSync(join(__dirname, '../src/stages/settings/tab-privacy.ts'), 'utf8');
    expect(src).toContain('<hud-settings-local-tools');
  });
});
