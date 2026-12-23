/**
 * Gmail Test connection (desktop-first-run D5): `POST /api/mail/test` streams one JSON line per step
 * (`{"step": "signing_in" | "checking_send"}`), then the result. Nothing is sent or saved; an empty
 * body tests the saved account. The server maps failures to a code with short copy and longer help;
 * the raw Gmail text never reaches the HUD.
 */
import { readLines, requestLines, type CallOptions, type MailTestRecord } from '../api';
import { ago } from './format';

export type MailTestStep = 'signing_in' | 'checking_send';

export interface MailTestResult extends MailTestRecord {
  /** The step that failed (on a failure). */
  step?: MailTestStep;
}

/** The busy label while each step runs. */
export const MAIL_TEST_STEP_LABEL: Record<MailTestStep, string> = {
  signing_in: 'Signing in…',
  checking_send: 'Checking sending…',
};

const isStep = (v: unknown): v is MailTestStep => v === 'signing_in' || v === 'checking_send';

type Line = { step?: unknown; done?: unknown };

function onLine(onStep: (s: MailTestStep) => void) {
  return (raw: unknown) => {
    const l = raw as Line | null;
    if (l && l.done === undefined && isStep(l.step)) onStep(l.step);
  };
}

function result(last: unknown): MailTestResult {
  const l = last as (MailTestResult & { done?: unknown }) | null;
  if (!l || l.done !== true || typeof l.ok !== 'boolean') throw new Error('The Gmail test stopped before it finished. Try again.');
  const { done: _done, ...rest } = l;
  return rest;
}

/** Read a test answer already received (tests, and `testMailConnection`). */
export async function readMailTest(res: Response, onStep: (s: MailTestStep) => void): Promise<MailTestResult> {
  return result(await readLines(res, onLine(onStep)));
}

/** Run the test: `{}` for the saved account, or the typed address and app password. */
export async function testMailConnection(
  body: { email?: string; app_password?: string },
  opts: CallOptions & { onStep?: (s: MailTestStep) => void } = {},
): Promise<MailTestResult> {
  const last = await requestLines<unknown>('POST', '/api/mail/test', body, onLine(opts.onStep ?? (() => {})), opts);
  return result(last);
}

/** "Last test passed 2m ago." / "Last test failed 5m ago: <copy>" ('' when never tested). */
export function lastTestText(t: MailTestRecord | null | undefined, now = Date.now()): string {
  if (!t) return '';
  return t.ok ? `Last test passed ${ago(t.at_ms, now)}.` : `Last test failed ${ago(t.at_ms, now)}: ${t.message ?? ''}`.trimEnd();
}

/** The newer of two results (the server's record can be newer than this page's last run, e.g. after a reconnect). */
export function newerTest<T extends MailTestRecord>(a: T | null | undefined, b: T | null | undefined): T | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return b.at_ms > a.at_ms ? b : a;
}
