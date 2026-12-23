/**
 * Test-only (Vitest): a fake `fetch` for the Outreach, Inbox and Letters stage tests. Each route is
 * "METHOD /path" -> a handler returning the JSON body (or a `{ status, body }` reply). Every call is
 * recorded so a test can assert what was (and was not) sent. Never imported by the app.
 */
import { vi } from 'vitest';

export interface Reply {
  status: number;
  body?: unknown;
}

/** `full` is the URL with its query (`url` is the path alone). */
export type Handler = (body: unknown, url: string, full: string) => unknown | Reply | Promise<unknown | Reply>;

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

const isReply = (v: unknown): v is Reply => !!v && typeof v === 'object' && 'status' in v && typeof (v as Reply).status === 'number' && Object.keys(v as object).every((k) => k === 'status' || k === 'body');

export function fakeFetch(routes: Record<string, Handler>): { calls: Call[]; set: (key: string, h: Handler) => void } {
  const calls: Call[] = [];
  const table = { ...routes };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const method = (init.method ?? 'GET').toUpperCase();
      const path = String(input).split('?')[0] ?? '';
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      const handler = table[`${method} ${path}`];
      if (!handler) return new Response(JSON.stringify({ error: `no fake for ${method} ${path}` }), { status: 404 });
      const out = await handler(body, path, String(input));
      const reply: Reply = isReply(out) ? out : { status: 200, body: out };
      const text = reply.body === undefined ? '' : JSON.stringify(reply.body);
      return new Response(text, { status: reply.status, headers: { 'Content-Type': 'application/json' } });
    }),
  );
  return { calls, set: (key, h) => (table[key] = h) };
}

/** Wait until `check` stops throwing (polls microtasks and short timers; real timers only). */
export async function until(check: () => void, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      check();
      return;
    } catch (e) {
      if (Date.now() > end) throw e;
      await new Promise((r) => setTimeout(r, 5));
    }
  }
}

/** querySelector through nested open shadow roots (like Playwright's CSS engine). */
export function deep<T extends Element = HTMLElement>(root: ParentNode, sel: string): T | null {
  const hit = root.querySelector<T>(sel);
  if (hit) return hit;
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) {
      const inner = deep<T>(el.shadowRoot, sel);
      if (inner) return inner;
    }
  }
  return null;
}

export function deepAll<T extends Element = HTMLElement>(root: ParentNode, sel: string): T[] {
  const out = [...root.querySelectorAll<T>(sel)];
  for (const el of root.querySelectorAll('*')) if (el.shadowRoot) out.push(...deepAll<T>(el.shadowRoot, sel));
  return out;
}

/** Visible text through open shadow roots (skips elements hidden with the hidden attribute). */
export function deepText(root: Node): string {
  if (root instanceof Element && root.hasAttribute('hidden')) return '';
  if (root.nodeType === Node.TEXT_NODE) return root.textContent ?? '';
  let s = '';
  const kids = root instanceof Element && root.shadowRoot ? [...root.shadowRoot.childNodes, ...root.childNodes] : [...root.childNodes];
  for (const k of kids) {
    if (k instanceof HTMLStyleElement || k instanceof HTMLScriptElement) continue;
    s += deepText(k);
  }
  return s;
}
