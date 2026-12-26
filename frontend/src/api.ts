/**
 * Typed client for every endpoint the HUD uses (the same set the retired web/app.js called).
 *
 * - Every call takes `{ signal }` and rejects with an `ApiError` (kind 'aborted') when aborted,
 *   even if the transport ignores the signal.
 * - A 4xx answer becomes the server's message and its `field` (when the server names one).
 * - A 428 means "no account yet": the registered onboarding handler runs (see the shell).
 * - A network failure becomes "Couldn't reach the app's local server"; a 5xx is the server's cause
 *   in plain words, with no prefix (audit round 5, T2).
 *
 * Response types describe the fields the HUD reads. Stage ports may add fields (additively).
 */

import type { RegionsInUse } from './stages/settings/prefs-model';
import { OFFLINE_ERROR, isNetworkAction, isOffline } from './lib/network';

export const NETWORK_MESSAGE = "Couldn't reach the app's local server";

export type ApiErrorKind = 'http' | 'onboarding' | 'server' | 'network' | 'aborted' | 'tutorial';

/** Marks every request sent while a tutorial's sandbox is on (the server refuses risky ones: 409). */
export const TUTORIAL_HEADER = 'X-Resume-Tutorial';
/** What a call the tutorial sandbox does not allow says (blocked on the client, or refused by the server). */
export const TUTORIAL_BLOCKED = 'Not available in a tutorial';

export class ApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;
  /** The input the error belongs to, when the server names one (e.g. PUT /api/preferences). */
  readonly field: string | null;
  /** The parsed error body, for extra fields such as `existing` on a 409. */
  readonly body: Record<string, unknown> | null;

  constructor(init: { status: number; kind: ApiErrorKind; message: string; field?: string | null; body?: Record<string, unknown> | null }) {
    super(init.message);
    this.name = init.kind === 'aborted' ? 'AbortError' : 'ApiError';
    this.status = init.status;
    this.kind = init.kind;
    this.field = init.field ?? null;
    this.body = init.body ?? null;
  }

  /** The server's machine code (`code` in the error body, design D24 of add-onboarding-sources), or ''. */
  get code(): string {
    return typeof this.body?.code === 'string' ? this.body.code : '';
  }

  /** Worth a Retry button: the request may succeed unchanged. */
  get retryable(): boolean {
    return this.kind === 'network' || this.kind === 'server' || this.status === 429;
  }
}

export function isAbort(e: unknown): boolean {
  return (e instanceof ApiError && e.kind === 'aborted') || (e instanceof DOMException && e.name === 'AbortError');
}

export interface CallOptions {
  signal?: AbortSignal;
  /** Let the request outlive the page (a save on pagehide). */
  keepalive?: boolean;
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * The tutorial sandbox's choke point (tutorials/sandbox.ts, design D7). While a tutorial's sandbox
 * is on, every call asks the interceptor first: 'mock' answers it with demo data and sends nothing,
 * 'block' fails it with "Not available in a tutorial" and sends nothing, 'server' sends it with the
 * tutorial marker header (reads and the reviewed progress write only).
 */
export type Intercept = { kind: 'server' } | { kind: 'block' } | { kind: 'mock'; run: (signal?: AbortSignal) => Promise<unknown> };
export type Interceptor = (method: Method, path: string, body: unknown) => Intercept;

let interceptor: Interceptor | null = null;
export function setInterceptor(next: Interceptor | null): void {
  interceptor = next;
}

const tutorialBlocked = () => new ApiError({ status: 0, kind: 'tutorial', message: TUTORIAL_BLOCKED });

/** Ask the interceptor: null to send unmarked, or how to answer instead of the server. */
function intercepted(method: Method, path: string, body: unknown): Intercept | null {
  return interceptor ? interceptor(method, path, body) : null;
}

let onOnboarding: ((e: ApiError) => void) | null = null;
/** The shell registers this: a 428 sends the user to onboarding. */
export function onPreconditionRequired(handler: ((e: ApiError) => void) | null): void {
  onOnboarding = handler;
}

/** The server's 401: this window's session cookie is missing or stale (desktop-security-hardening D1). */
export const SESSION_ENDED_MESSAGE = "This window's session ended. Reopen Bullmastiff.";
let onEnded: (() => void) | null = null;
let sessionEnded = false;
/** The shell registers this: the first 401 shows the one app-wide "session ended" banner. */
export function onSessionEnded(handler: (() => void) | null): void {
  onEnded = handler;
  if (handler && sessionEnded) handler();
}
/** Whether a 401 has been seen in this window. */
export function isSessionEnded(): boolean {
  return sessionEnded;
}
/** Tests only: forget a 401 seen earlier. */
export function resetSessionEnded(): void {
  sessionEnded = false;
}

const aborted = () => new ApiError({ status: 0, kind: 'aborted', message: 'Cancelled' });
/** desktop-first-run D10: a network action while offline (retryable: Retry once back online). */
const offlineError = () => new ApiError({ status: 0, kind: 'network', message: OFFLINE_ERROR, body: { code: 'offline' } });

function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(aborted());
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

function parse(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

const asRecord = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export async function request<T>(method: Method, path: string, body?: unknown, opts: CallOptions = {}): Promise<T> {
  const { signal } = opts;
  if (signal?.aborted) throw aborted();
  const route = intercepted(method, path, body);
  if (route?.kind === 'block') throw tutorialBlocked();
  if (route?.kind === 'mock') return (await raceAbort(route.run(signal), signal)) as T;
  // desktop-first-run D10: offline, an action that needs the internet fails at once (with Retry).
  if (isOffline() && isNetworkAction(method, path)) throw offlineError();
  let res: Response;
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (route) headers[TUTORIAL_HEADER] = '1';
    const init: RequestInit = { method, headers, credentials: 'same-origin' };
    if (opts.keepalive) init.keepalive = true;
    if (body !== undefined) init.body = JSON.stringify(body);
    if (signal) init.signal = signal;
    res = await raceAbort(fetch(path, init), signal);
  } catch (e) {
    if (isAbort(e) || signal?.aborted) throw aborted();
    throw new ApiError({ status: 0, kind: 'network', message: NETWORK_MESSAGE });
  }
  let text: string;
  try {
    text = await raceAbort(res.text(), signal);
  } catch (e) {
    if (isAbort(e) || signal?.aborted) throw aborted();
    throw new ApiError({ status: res.status, kind: 'network', message: NETWORK_MESSAGE });
  }
  const data = parse(text);
  if (res.ok) return data as T;
  throw httpError(res, data);
}

/** The ApiError for a non-2xx answer (a 428 also runs the onboarding handler). */
function httpError(res: Pick<Response, 'status' | 'statusText'>, data: unknown): ApiError {
  const rec = asRecord(data);
  const serverMsg = typeof rec?.error === 'string' && rec.error && !rec.error.trimStart().startsWith('<') ? rec.error : '';
  const field = typeof rec?.field === 'string' ? rec.field : null;
  if (res.status === 409 && rec?.error === 'tutorial_sandbox') return tutorialBlocked();
  if (res.status === 428) {
    const err = new ApiError({ status: 428, kind: 'onboarding', message: serverMsg || 'Enter your name and email first.', body: rec });
    onOnboarding?.(err);
    return err;
  }
  if (res.status === 401) {
    if (!sessionEnded) {
      sessionEnded = true;
      onEnded?.();
    }
    return new ApiError({ status: 401, kind: 'http', message: serverMsg || SESSION_ENDED_MESSAGE, body: rec });
  }
  if (res.status >= 500) {
    const message = serverMsg || `The app's local server had a problem (HTTP ${res.status})`;
    return new ApiError({ status: res.status, kind: 'server', message, body: rec });
  }
  return new ApiError({ status: res.status, kind: 'http', message: serverMsg || res.statusText || `HTTP ${res.status}`, field, body: rec });
}

/**
 * Read an `application/x-ndjson` body: `onLine` hears each JSON line as it arrives (a line that is
 * not JSON is skipped). Returns the last line, or null when there was none.
 */
export async function readLines(res: Response, onLine: (line: unknown) => void, signal?: AbortSignal): Promise<unknown> {
  let last: unknown = null;
  const take = (raw: string) => {
    const t = raw.trim();
    if (!t) return;
    try {
      last = JSON.parse(t);
    } catch {
      return;
    }
    onLine(last);
  };
  const reader = res.body?.getReader();
  if (!reader) {
    for (const l of (await raceAbort(res.text(), signal)).split('\n')) take(l);
    return last;
  }
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await raceAbort(reader.read(), signal);
    if (value) buf += dec.decode(value, { stream: !done });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      take(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
    if (done) break;
  }
  take(buf);
  return last;
}

/**
 * Like `request`, for a streamed `application/x-ndjson` answer (the Gmail test's steps): `onLine`
 * hears each line as it arrives and the last line is returned. A non-2xx answer is a plain JSON
 * error, handled as in `request`.
 */
export async function requestLines<T>(method: Method, path: string, body: unknown, onLine: (line: unknown) => void, opts: CallOptions = {}): Promise<T> {
  const { signal } = opts;
  if (signal?.aborted) throw aborted();
  const route = intercepted(method, path, body);
  if (route?.kind === 'block') throw tutorialBlocked();
  if (route?.kind === 'mock') return (await raceAbort(route.run(signal), signal)) as T;
  let res: Response;
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (route) headers[TUTORIAL_HEADER] = '1';
    const init: RequestInit = { method, headers, credentials: 'same-origin' };
    if (body !== undefined) init.body = JSON.stringify(body);
    if (signal) init.signal = signal;
    res = await raceAbort(fetch(path, init), signal);
  } catch (e) {
    if (isAbort(e) || signal?.aborted) throw aborted();
    throw new ApiError({ status: 0, kind: 'network', message: NETWORK_MESSAGE });
  }
  if (!res.ok) {
    let text = '';
    try {
      text = await raceAbort(res.text(), signal);
    } catch (e) {
      if (isAbort(e) || signal?.aborted) throw aborted();
    }
    throw httpError(res, parse(text));
  }
  try {
    return (await readLines(res, onLine, signal)) as T;
  } catch (e) {
    if (isAbort(e) || signal?.aborted) throw aborted();
    throw new ApiError({ status: res.status, kind: 'network', message: NETWORK_MESSAGE });
  }
}

/** A file the browser should save (an export, a PDF): the body as a Blob and the server's file name. */
export interface FileDownload {
  blob: Blob;
  filename: string;
}

/** Like `request`, for a response that is a file: same abort, network and error handling. */
export async function requestFile(method: Method, path: string, opts: CallOptions = {}): Promise<FileDownload> {
  const { signal } = opts;
  if (signal?.aborted) throw aborted();
  const route = intercepted(method, path, undefined);
  if (route?.kind === 'block') throw tutorialBlocked();
  if (route?.kind === 'mock') return (await raceAbort(route.run(signal), signal)) as FileDownload;
  let res: Response;
  try {
    const init: RequestInit = { method, credentials: 'same-origin' };
    if (route) init.headers = { [TUTORIAL_HEADER]: '1' };
    if (signal) init.signal = signal;
    res = await raceAbort(fetch(path, init), signal);
  } catch (e) {
    if (isAbort(e) || signal?.aborted) throw aborted();
    throw new ApiError({ status: 0, kind: 'network', message: NETWORK_MESSAGE });
  }
  if (!res.ok) {
    let text = '';
    try {
      text = await raceAbort(res.text(), signal);
    } catch (e) {
      if (isAbort(e) || signal?.aborted) throw aborted();
    }
    throw httpError(res, parse(text));
  }
  let blob: Blob;
  try {
    blob = await raceAbort(res.blob(), signal);
  } catch (e) {
    if (isAbort(e) || signal?.aborted) throw aborted();
    throw new ApiError({ status: res.status, kind: 'network', message: NETWORK_MESSAGE });
  }
  const cd = res.headers.get('Content-Disposition') ?? '';
  const filename = /filename="?([^";]+)"?/i.exec(cd)?.[1] ?? path.split('/').pop() ?? 'download';
  return { blob, filename };
}

export interface UploadOptions extends CallOptions {
  /** Upload progress, 0-100 (from `xhr.upload.onprogress`; mock mode reports 0, 50 and 100). */
  onProgress?: (pct: number, loaded: number, total: number) => void;
  /** Every byte was sent: the server is now reading the file. */
  onUploaded?: () => void;
}

/** What a 413 on an upload route says, whatever its body (the body-limit layer answers plain text; D24). */
export const FILE_TOO_LARGE = 'This file is larger than 10 MB.';

/**
 * A multipart upload of one file (part `file`) through XMLHttpRequest, for its upload progress
 * (fetch has none). Same contract as `request`: the tutorial interceptor first (mock: progress 0,
 * 50, 100, then the demo answer, nothing sent), abort, the tutorial header, the error mapping and
 * the 428 handler. A 413 is always `file_too_large`. The file is never read here, only sent.
 */
export async function requestUpload<T>(path: string, file: File | Blob, opts: UploadOptions = {}): Promise<T> {
  const { signal, onProgress, onUploaded } = opts;
  if (signal?.aborted) throw aborted();
  const route = intercepted('POST', path, undefined);
  if (route?.kind === 'block') throw tutorialBlocked();
  if (route?.kind === 'mock') {
    onProgress?.(0, 0, 0);
    await raceAbort(Promise.resolve(), signal);
    onProgress?.(50, 0, 0);
    onProgress?.(100, 0, 0);
    onUploaded?.();
    return (await raceAbort(route.run(signal), signal)) as T;
  }
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const stop = () => xhr.abort();
    const done = () => signal?.removeEventListener('abort', stop);
    xhr.open('POST', path);
    xhr.withCredentials = true;
    if (route) xhr.setRequestHeader(TUTORIAL_HEADER, '1');
    xhr.upload.onprogress = (e: ProgressEvent) => {
      if (e.lengthComputable && e.total > 0) onProgress?.(Math.min(100, Math.round((e.loaded / e.total) * 100)), e.loaded, e.total);
    };
    xhr.upload.onload = () => onUploaded?.();
    xhr.onabort = () => {
      done();
      reject(aborted());
    };
    xhr.onerror = () => {
      done();
      reject(signal?.aborted ? aborted() : new ApiError({ status: 0, kind: 'network', message: NETWORK_MESSAGE }));
    };
    xhr.ontimeout = xhr.onerror;
    xhr.onload = () => {
      done();
      const data = parse(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
      if (xhr.status === 413) {
        const rec = asRecord(data);
        return reject(new ApiError({ status: 413, kind: 'http', message: FILE_TOO_LARGE, body: { ...(rec ?? {}), error: FILE_TOO_LARGE, code: 'file_too_large' } }));
      }
      reject(httpError({ status: xhr.status, statusText: '' }, data));
    };
    signal?.addEventListener('abort', stop, { once: true });
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

const enc = encodeURIComponent;
const get = <T>(path: string, o?: CallOptions) => request<T>('GET', path, undefined, o);
const post = <T>(path: string, body?: unknown, o?: CallOptions) => request<T>('POST', path, body, o);
const put = <T>(path: string, body: unknown, o?: CallOptions) => request<T>('PUT', path, body, o);
const patch = <T>(path: string, body: unknown, o?: CallOptions) => request<T>('PATCH', path, body, o);
const del = <T>(path: string, o?: CallOptions) => request<T>('DELETE', path, undefined, o);

// ------------------------------------------------------------------ shared shapes

export type Ok = { ok: true } & Record<string, unknown>;
export type AppStatus = 'generated' | 'applied' | 'interview' | 'offer' | 'rejected' | 'archived';

export interface Keyword {
  term: string;
  surface: string;
  count: number;
  weight: number;
}

export interface Source {
  url: string;
  strategy: string;
  title: string | null;
  company: string | null;
  quality: number;
  checks: unknown[];
}

export interface DocLine {
  id: string;
  text: string;
  [k: string]: unknown;
}

export interface Report {
  match_pct: number;
  claim_pct: number;
  verified_pct: number | null;
  headline: string;
  total_terms: number;
  matched: Keyword[];
  cut: Keyword[];
  gaps: Keyword[];
  unknown: Array<[string, number]>;
  trimmed: string[];
  lost_in_pdf: string[];
  pages: number;
  confidence: unknown[];
  confidence_score: number;
  rounds: unknown[];
  source: Source | null;
  document: DocLine[];
  /** The page limit the build fitted to (absent with fit content and for older builds). */
  page_limit?: number | null;
  fit_content?: boolean;
  inputs_hash?: string | null;
  /** jd-title-headline: where the printed headline came from (null for older builds). */
  headline_origin?: 'jd_title' | 'profile' | 'fixed' | (string & {}) | null;
  /** Rank words left out of the role because the profile does not support them, as written (e.g. "Staff"). */
  headline_removed?: string[];
  /** summary-follows-title: how the summary was matched (null for older builds). */
  summary_origin?: 'profile' | 'role_swap' | 'claude' | (string & {}) | null;
  /** Why the summary stayed as written (e.g. "no opening role found"). */
  summary_note?: string | null;
  /** The cached Claude polish of the summary. */
  summary_fit?: { key: string; text: string } | null;
  /** The guard's reason when Claude's polish was refused (e.g. "adds numbers: 12"). */
  summary_fit_refused?: string | null;
  /** Whether everything printed reads back from the PDF (absent for older builds). */
  pdf_check?: PdfCheck | null;
}

export interface PdfCheck {
  status: 'passed' | 'problems' | 'not_verified';
  missing?: string[];
  out_of_order?: string[];
  reason?: string | null;
}

export interface AppEvent {
  at_ms: number;
  kind: string;
  detail: string;
}

export interface Application {
  id: string;
  job: string;
  slug: string;
  status: AppStatus;
  notes: string;
  created_ms: number;
  updated_ms: number;
  builds: number;
  downloads: number;
  last_download_ms: number | null;
  jd_file: string;
  pdf: string;
  tex: string;
  report: Report;
  events: AppEvent[];
  /** gmail-match-company: the hiring company (null when unknown), where it came from, Claude asked. */
  company?: string | null;
  company_by?: 'source' | 'text' | 'guess' | 'claude' | 'user' | 'none' | (string & {}) | null;
  company_ai?: boolean;
  /** jd-title-headline: the mission's role (the next build's headline), where it came from, Claude asked. */
  role?: string | null;
  role_by?: 'source' | 'text' | 'claude' | 'user' | 'none' | (string & {}) | null;
  role_ai?: boolean;
}

export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | (string & {});

export interface Run {
  id: string;
  job: string;
  status: RunStatus;
  log: string[];
  app_id: string | null;
  error: string | null;
  started_ms: number;
  running_ms: number | null;
  finished_ms: number | null;
  position: number | null;
}

export interface Stats {
  total: number;
  by_status: Record<string, number>;
  avg_match: number;
  downloads: number;
  top_gaps: Array<[string, number]>;
}

export interface RunRequest {
  jd?: string;
  job?: string;
  url?: string | null;
  headline?: string | null;
  max_pages?: number | null;
  source_url?: string | null;
  source_title?: string | null;
  source_company?: string | null;
  brief?: string | null;
  /** This build's own options (add-resume-build-options); they become the resume's own. */
  options?: BuildOptions | null;
}

/** Resume build options (add-resume-build-options): unset fields are automatic. */
export type PagesOption = 1 | 2 | 3 | 'fit';
export interface SectionsOption {
  summary?: boolean;
  skills?: boolean;
  experience?: boolean;
  projects?: boolean;
  education?: boolean;
  certifications?: boolean;
}
export interface BuildOptions {
  pages?: PagesOption;
  headline?: string;
  summary?: string;
  sections?: SectionsOption;
  hidden_links?: string[];
}
export interface ResumeDefaultsDoc {
  options: BuildOptions;
  profile: {
    page_default: number;
    headlines: string[];
    summaries: string[];
    links: Array<{ label: string; url: string }>;
    sections: Required<SectionsOption>;
  };
  stale: number;
}
export interface BuildState {
  items: Record<string, { stale: boolean; reason?: 'profile' | 'options' | null; custom: boolean; label: string }>;
  stale: number;
}

export interface ParsedLinks {
  valid: string[];
  invalid: string[];
  duplicates: number;
  truncated: number;
}

export interface Account {
  name: string;
  email: string;
  tour_done: boolean;
  /**
   * First-run setup is done (desktop-first-run D8). Missing (an older server) means done: only an
   * account started by the six-step setup and not finished is `false`.
   */
  setup_done?: boolean;
}

/** `GET /api/setup/status` (desktop-first-run D2): what the Ready step and Settings → Account → Setup show. */
export interface SetupStatus {
  account: { done: boolean };
  profile: { roles: number; schools: number; skills: number; empty: boolean };
  ai: { provider: 'api' | 'claude-code' | 'off' | string; state: 'ok' | 'unchecked' | 'invalid' | 'off' | string };
  gmail: { state: 'connected' | 'not_set' | 'failing' | string; last_check: number | string | null };
  /** The browser auto-apply launches (the same choice as `GET /api/apply/browser`). */
  browser: { state: 'selected' | 'none_found' | 'not_set' | string; name: string | null; path?: string | null; source?: 'override' | 'chosen' | 'detected' | null };
  /** The PDF engine warm-up (`GET /api/tools/status` `latex`): `files` of `total` while downloading. */
  tools: { latex: { state: 'idle' | 'ready' | 'downloading' | 'missing' | 'error' | string; files?: number; bytes: number; total: number; code?: string | null }; pdf_reader: string };
  network: { online: boolean | null };
  setup_done: boolean;
}

/** `POST /api/import` (restore a backup into a new data folder). */
export interface RestoreResult {
  ok: boolean;
  restored: Record<string, number>;
  account: Account | null;
  profile: boolean;
  sources: number;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  proposals?: unknown[];
  /** Set on a reply that mentions facts the profile lacks (the fact guard's problem). */
  reply_unverified?: string;
}

// ---- improve-job-search contract (openspec/changes/archive/2026-12-07-improve-job-search, design "API contract")

export type PostedWithin = 'any' | '24h' | '3d' | '7d' | '30d' | (string & {});
export type WorkMode = 'remote' | 'hybrid' | 'onsite' | (string & {});
export type EmploymentType = 'full_time' | 'contract' | 'part_time' | 'internship' | (string & {});
export type SeniorityLevel = 'intern' | 'junior' | 'mid' | 'senior' | 'staff' | 'principal' | (string & {});
export type FilterKind =
  | 'remote'
  | 'location'
  | 'seniority'
  | 'title_word'
  | 'company'
  | 'salary'
  | 'eligibility'
  | 'posted'
  | 'salary_missing'
  | 'work_mode'
  | 'employment_type'
  | 'visa'
  | 'must_have'
  | 'excluded_keyword'
  | 'source'
  | (string & {});
export type FilterOrigin = 'preferences' | 'quick' | (string & {});
export type Fit = 'strong' | 'good' | 'fair' | 'weak' | (string & {});

export interface SalaryFloor {
  amount: number;
  currency: string;
}

/** Per-search quick filters (D8): a present field overrides the saved preference for one search. */
export interface SearchFilters {
  posted_within?: PostedWithin;
  salary_floor?: SalaryFloor | null;
  salary_required?: boolean;
  work_modes?: WorkMode[];
  employment_types?: EmploymentType[];
  seniority_min?: SeniorityLevel | null;
  seniority_max?: SeniorityLevel | null;
  visa_sponsorship?: boolean;
  must_have_keywords?: string[];
  exclude_keywords?: string[];
  sources?: string[];
  hide_ineligible?: boolean;
}

export interface Facets {
  work_mode: WorkMode | null;
  employment_type: EmploymentType | null;
  visa: 'offered' | 'not_offered' | (string & {}) | null;
  posted_days: number | null;
}

export interface TzWindow {
  label: string;
  min_utc: number;
  max_utc: number;
}

export interface Eligibility {
  regions: string[];
  timezones: TzWindow[];
  confidence: 'high' | 'medium' | 'low' | (string & {});
  evidence: string[];
  verdict: 'ok' | 'check' | 'excluded' | (string & {});
}

export interface AlsoOn {
  source: string;
  url: string;
  id: string;
}

export interface RerankNote {
  reason: string;
  from: number;
  to: number;
  fit?: Fit;
}

export interface Listing {
  id: string;
  title?: string;
  company?: string;
  location?: string | null;
  url?: string;
  score?: number;
  facets?: Facets;
  also_on?: AlsoOn[];
  eligibility?: Eligibility;
  rerank?: RerankNote;
  [k: string]: unknown;
}

export interface JobSearchQuery {
  q: string;
  location?: string | null;
  remote_only?: boolean;
  filters?: SearchFilters;
  rerank?: 'auto' | 'skip' | (string & {});
  /** job-index D8: the local index (default when filled) or the boards live. */
  mode?: 'auto' | 'index' | 'live';
}

export interface FilterReason {
  filter: FilterKind;
  message: string;
  origin: FilterOrigin;
}

export interface FilteredListing {
  listing: Listing;
  reasons: FilterReason[];
}

export interface ActiveFilter {
  kind: FilterKind;
  origin: FilterOrigin;
  hidden: number;
}

export interface QueryTerm {
  text: string;
  phrase: boolean;
  expanded: string[];
}

export interface ParsedQuery {
  raw: string;
  groups: Array<{ any: QueryTerm[] }>;
  excluded: string[];
  source_queries: string[];
  notes: string[];
}

export interface DidYouMean {
  kind: 'spelling' | 'broaden' | 'drop_filter' | (string & {});
  label: string;
  q?: string;
  filters_patch?: SearchFilters;
  shows: number | null;
}

export interface RankStep {
  will_run: boolean;
  skipped: 'off' | 'not_connected' | 'too_few' | 'cap_reached' | 'not_asked' | (string & {}) | null;
  top_n: number;
  cached: number;
  to_send: number;
  timeout_ms: number;
  usage: { used: number; cap: number };
  applied: 'cached' | (string & {}) | null;
}

export interface JobSearchResult {
  search_id?: string;
  results: Listing[];
  also?: unknown[];
  hidden?: unknown[];
  filtered?: FilteredListing[];
  filtered_counts?: Record<string, number>;
  active_filters?: ActiveFilter[];
  query?: ParsedQuery;
  grouped?: number;
  did_you_mean?: DidYouMean[];
  rank_step?: RankStep;
  rerank_offer?: { show: boolean };
  /** D25: another page can be fetched ("Load more results"). */
  has_more?: boolean;
  /** D25: per source, no further page. */
  exhausted?: Record<string, boolean>;
  /** D25: listings shown and hidden by the filters across every page of this search. */
  totals?: { shown: number; hidden: number };
  /** fix-d: where the user can work as this search used it, and where that came from. */
  regions_in_use?: RegionsInUse;
  /** job-index D8: where the listings came from. */
  mode?: 'index' | 'live';
  /** job-index D13: the results first seen since the previous visit to Jobs. */
  new_ids?: string[];
  [k: string]: unknown;
}

/** POST /api/jobs/search/more (D25): the next page of every source that is not exhausted. */
export interface SearchMoreRequest {
  search_id: string;
}

export interface SearchMoreResult {
  search_id: string;
  results: Listing[];
  filtered: FilteredListing[];
  filtered_counts: Record<string, number>;
  active_filters: ActiveFilter[];
  grouped: number;
  has_more: boolean;
  exhausted: Record<string, boolean>;
  totals: { shown: number; hidden: number };
  errors: Array<{ source: string; error: string }>;
  waiting: Array<{ source: string; error: string }>;
  searched: string[];
  rank_step?: RankStep;
  dismissed: Listing[];
  feedback: Record<string, unknown>;
}

export interface RefilterRequest {
  search_id: string;
  filters: SearchFilters;
}

export interface RefilterResult {
  search_id: string;
  results: Listing[];
  filtered: FilteredListing[];
  filtered_counts: Record<string, number>;
  active_filters: ActiveFilter[];
  did_you_mean: DidYouMean[];
  unjudged_top: number;
  dismissed: Listing[];
  feedback: Record<string, unknown>;
  /** fix-d: where the user can work as this refilter used it. */
  regions_in_use?: RegionsInUse;
}

export interface RerankRequest {
  search_id: string;
  mode?: 'before_show' | 'on_demand' | (string & {});
}

export interface RerankResult {
  status: string;
  message: string;
  retry: boolean;
  top_n: number;
  order: string[];
  reranked: Array<{ id: string; reason: string; from: number; to: number; fit?: Fit }>;
  usage: { used: number; cap: number };
  fallback: boolean;
  notice: string | null;
  elapsed_ms: number;
  sent: number;
  cached: number;
}

export interface RerankOfferRequest {
  answer: 'on' | 'not_now' | (string & {});
}

export interface RerankOfferResult {
  ok: boolean;
  preferences: Partial<JobPreferences>;
}

export interface FilterOptions {
  regions: Array<{ code: string; label: string; kind: 'country' | 'group' | (string & {}); members?: string[] }>;
  posted_within: PostedWithin[];
  work_modes: WorkMode[];
  employment_types: EmploymentType[];
  sources: Array<{ id: string; label: string }>;
  currencies: string[];
  levels: SeniorityLevel[];
}

/** The saved job preferences (GET/PUT /api/preferences `preferences` and `defaults`). */
export interface JobPreferences {
  remote_ok: boolean;
  remote_only: boolean;
  locations: string[];
  seniority_min: SeniorityLevel | null;
  seniority_max: SeniorityLevel | null;
  exclude_title_words: string[];
  exclude_companies: string[];
  salary_floor: SalaryFloor | null;
  weights: Record<string, number>;
  rerank: { enabled: boolean; top_n: number; daily_cap: number };
  work_regions: string[];
  hide_ineligible: boolean;
  posted_within: PostedWithin;
  salary_required: boolean;
  work_modes: WorkMode[];
  employment_types: EmploymentType[];
  visa_sponsorship: boolean;
  must_have_keywords: string[];
  exclude_keywords: string[];
  sources: string[];
}

export type FeedbackKind = 'save' | 'dismiss' | 'apply' | 'interview' | 'offer' | 'reject' | (string & {});

export interface FeedbackRecorded {
  id: string;
  created: boolean;
  has_features: boolean;
  kind: FeedbackKind;
  job_id: string;
  removed: Array<{ id: string; kind: FeedbackKind }>;
  unsaved: boolean;
}

export interface SavedSearch {
  id: string;
  query: JobSearchQuery;
  interval_hours: number;
  min_score: number;
  enabled: boolean;
  [k: string]: unknown;
}

export interface SavedSearchInput extends Partial<JobSearchQuery> {
  interval_hours?: number;
  min_score?: number;
  enabled?: boolean;
}

export interface SearchRun {
  id: string | null;
  status: string;
  result_count: number;
  new_count: number;
  errors: unknown[];
  skipped: unknown[];
  note?: string | null;
  [k: string]: unknown;
}

export interface Notification {
  id: string;
  read: boolean;
  [k: string]: unknown;
}

export interface Portal {
  id: string;
  name: string;
  enabled: boolean;
  [k: string]: unknown;
}

export interface MailSettings {
  email: string | null;
  from_name: string;
  daily_cap: number;
  follow_up_days: number;
  has_secret: boolean;
  last_check_ms: number | null;
  last_error: string | null;
  /** The saved account's last Test connection (absent before it was ever tested). */
  last_test?: MailTestRecord | null;
}

/** `latex` in GET /api/tools/status: the PDF engine's first download (desktop-first-run D7). */
export interface LatexStatus {
  state: 'idle' | 'downloading' | 'ready' | 'missing' | 'error';
  files: number;
  /** What `files` is measured against (an estimate until the engine is ready); 0 when idle. */
  total: number;
  bytes: number;
  code?: string | null;
  message?: string | null;
}

/** A Gmail Test connection result as Settings keeps it (desktop-first-run D5). */
export interface MailTestRecord {
  ok: boolean;
  /** auth_failed | two_step_off | app_passwords_blocked | imap_disabled | offline | timeout | unknown */
  code?: string;
  message?: string;
  help?: string;
  at_ms: number;
}

/** A mission's JD as saved (jd-cleaning). `original` is null when cleaning changed nothing. */
export interface JdView {
  text: string;
  original: string | null;
  removed: Array<{ line: string; why: string }>;
  sections: Array<{ kind: string; heading: string | null }>;
  meta: Record<string, unknown>;
}

export type Json = Record<string, unknown>;

// ------------------------------------------------------------------ endpoints

export const api = {
  health: (o?: CallOptions) => get<{ ok: boolean }>('/api/health', o),
  analyze: (body: { jd: string }, o?: CallOptions) => post<Report>('/api/analyze', body, o),
  stats: (o?: CallOptions) => get<Stats>('/api/stats', o),

  runs: {
    start: (body: RunRequest, o?: CallOptions) => post<{ run_id: string }>('/api/runs', body, o),
    list: (o?: CallOptions) => get<Run[]>('/api/runs', o),
    get: (id: string, o?: CallOptions) => get<Run>(`/api/runs/${enc(id)}`, o),
  },

  batch: {
    parse: (body: { text: string }, o?: CallOptions) => post<ParsedLinks>('/api/batch/parse', body, o),
    start: (body: { urls: string[]; headline?: string | null; max_pages?: number | null; options?: BuildOptions | null }, o?: CallOptions) =>
      post<{ queued: Array<{ url: string; run_id: string }>; rejected: Array<{ url: string; error: string }> }>('/api/batch', body, o),
  },

  applications: {
    list: (o?: CallOptions) => get<Application[]>('/api/applications', o),
    get: (id: string, o?: CallOptions) => get<Application>(`/api/applications/${enc(id)}`, o),
    /** `job` renames the mission (mission-rename); `expect_job` is the name the user saw (409 when it changed); `company` and `role` are the user's ("" clears). */
    update: (id: string, body: { status?: AppStatus; notes?: string; job?: string; expect_job?: string; company?: string; role?: string }, o?: CallOptions) => patch<Application>(`/api/applications/${enc(id)}`, body, o),
    remove: (id: string, o?: CallOptions) => del<null>(`/api/applications/${enc(id)}`, o),
    rebuild: (id: string, o?: CallOptions) => post<{ run_id: string }>(`/api/applications/${enc(id)}/rebuild`, undefined, o),
    /** The saved (cleaned) JD, its original when one was kept, and the removed lines (jd-cleaning). */
    jd: (id: string, o?: CallOptions) => get<JdView>(`/api/applications/${enc(id)}/jd`, o),
    /** Per resume: stale (built from an older profile or options) and whether it uses the defaults. */
    buildState: (o?: CallOptions) => get<BuildState>('/api/applications/build-state', o),
    options: (id: string, o?: CallOptions) => get<{ options: BuildOptions | null; effective: BuildOptions; label: string }>(`/api/applications/${enc(id)}/options`, o),
    /** Save this resume's own options (null: back to the defaults); it rebuilds. */
    setOptions: (id: string, options: BuildOptions | null, o?: CallOptions) =>
      put<{ ok: true; run_id: string | null; rebuild_pending: boolean; label: string }>(`/api/applications/${enc(id)}/options`, { options }, o),
  },

  resumeDefaults: {
    get: (o?: CallOptions) => get<ResumeDefaultsDoc>('/api/resume-defaults', o),
    save: (options: BuildOptions, o?: CallOptions) => put<{ options: BuildOptions; stale: number }>('/api/resume-defaults', { options }, o),
    reset: (o?: CallOptions) => del<{ options: BuildOptions; stale: number }>('/api/resume-defaults', o),
  },

  account: {
    get: (o?: CallOptions) => get<{ account: Account | null; suggested: { name: string; email: string } | null }>('/api/account', o),
    save: (body: { name: string; email: string }, o?: CallOptions) => put<{ ok: true; account: Account }>('/api/account', body, o),
    tour: (body: { done: boolean }, o?: CallOptions) => post<{ ok: true; tour_done: boolean }>('/api/account/tour', body, o),
    /** First-run setup finished (the Ready step) or reopened; keeps the name, email and tour. */
    setupDone: (done: boolean, o?: CallOptions) => put<{ ok: true; account: Account }>('/api/account', { setup_done: done }, o),
  },

  profile: {
    doc: (o?: CallOptions) => get<Json>('/api/profile/doc', o),
    op: (body: { op: string; id?: string; text?: string; [k: string]: unknown }, o?: CallOptions) => post<{ ok: true; id?: string }>('/api/profile/ops', body, o),
    undo: (o?: CallOptions) => post<{ undone: boolean; warning?: string }>('/api/profile/undo', undefined, o),
    bullets: (o?: CallOptions) => get<Json>('/api/profile/bullets', o),
  },

  edits: {
    save: (
      body: { id: string; scope: string; app_id?: string | null; text?: string; hide?: boolean; reset?: boolean; rebuild?: boolean; expected_old?: string },
      o?: CallOptions,
    ) => post<{ ok: true; run_id: string | null; rebuild_pending: boolean }>('/api/edits', body, o),
  },

  chat: {
    status: (o?: CallOptions) => get<Json>('/api/chat/status', o),
    connect: (o?: CallOptions) => post<{ ok: true; provider: string; plan?: string | null }>('/api/chat/connect', undefined, o),
    disconnect: (o?: CallOptions) => post<{ ok: true; available: boolean }>('/api/chat/disconnect', undefined, o),
    threads: (o?: CallOptions) => get<Json>('/api/chat/threads', o),
    thread: (id: string, o?: CallOptions) => get<{ messages: ChatMessage[] }>(`/api/chat/thread/${enc(id)}`, o),
    saveThread: (id: string, body: { messages: ChatMessage[] }, o?: CallOptions) => put<{ ok: true; count: number }>(`/api/chat/thread/${enc(id)}`, body, o),
    deleteThread: (id: string, o?: CallOptions) => del<{ ok: true }>(`/api/chat/thread/${enc(id)}`, o),
    send: (body: { app_id: string | null; messages: ChatMessage[] }, o?: CallOptions) =>
      post<{ reply: string; reply_unverified?: string | null; proposals: unknown[]; document_available: boolean }>('/api/chat', body, o),
  },

  jobs: {
    search: (body: JobSearchQuery, o?: CallOptions) => post<JobSearchResult>('/api/jobs/search', body, o),
    rerank: (body: RerankRequest, o?: CallOptions) => post<Json>('/api/jobs/rerank', body, o),
    refilter: (body: RefilterRequest, o?: CallOptions) => post<RefilterResult>('/api/jobs/refilter', body, o),
    searchMore: (body: SearchMoreRequest, o?: CallOptions) => post<SearchMoreResult>('/api/jobs/search/more', body, o),
    rerankOffer: (body: RerankOfferRequest, o?: CallOptions) => post<RerankOfferResult>('/api/jobs/rerank/offer', body, o),
    filterOptions: (o?: CallOptions) => get<FilterOptions>('/api/jobs/filter-options', o),
    shortlist: (o?: CallOptions) => get<{ items: Listing[] }>('/api/jobs/shortlist', o),
    shortlistAdd: (body: { listing: Listing }, o?: CallOptions) => post<{ ok: true; count: number }>('/api/jobs/shortlist', body, o),
    shortlistRemove: (id: string, o?: CallOptions) => del<{ ok: true; count: number }>(`/api/jobs/shortlist/${enc(id)}`, o),
    watchlist: (o?: CallOptions) => get<{ text: string; boards: unknown[]; invalid: unknown[] }>('/api/jobs/watchlist', o),
    /** One stored listing by id (harden-assistant H5: Go to item for a listing outside the results). */
    listing: (id: string, o?: CallOptions) => get<{ listing: Listing }>(`/api/jobs/listing/${enc(id)}`, o),
    saveWatchlist: (body: { text: string }, o?: CallOptions) => put<{ ok: true; boards: unknown[]; invalid: unknown[] }>('/api/jobs/watchlist', body, o),
  },

  feedback: {
    list: (o?: CallOptions) => get<{ events: Array<{ id: string; job_id: string | null; app_id: string | null; kind: FeedbackKind; at_ms: number; has_features: boolean }> }>('/api/feedback', o),
    record: (body: { job_id: string; kind: FeedbackKind }, o?: CallOptions) => post<FeedbackRecorded>('/api/feedback', body, o),
    undo: (id: string, o?: CallOptions) => del<Json>(`/api/feedback/${enc(id)}`, o),
  },

  learning: {
    status: (o?: CallOptions) => get<Json>('/api/learning/status', o),
    retrain: (o?: CallOptions) => post<Json>('/api/learning/retrain', undefined, o),
    settings: (body: { use_learned: boolean }, o?: CallOptions) => put<Json>('/api/learning/settings', body, o),
  },

  savedSearches: {
    list: (o?: CallOptions) => get<{ items: SavedSearch[]; limit: number; scheduler?: { background: boolean } }>('/api/saved-searches', o),
    create: (body: SavedSearchInput, o?: CallOptions) => post<SavedSearch>('/api/saved-searches', body, o),
    update: (id: string, body: SavedSearchInput, o?: CallOptions) => put<SavedSearch>(`/api/saved-searches/${enc(id)}`, body, o),
    remove: (id: string, o?: CallOptions) => del<Json>(`/api/saved-searches/${enc(id)}`, o),
    run: (id: string, o?: CallOptions) => post<{ run: SearchRun; notification: Notification | null; item: SavedSearch | null }>(`/api/saved-searches/${enc(id)}/run`, undefined, o),
    cancel: (id: string, o?: CallOptions) => post<{ cancelled: boolean }>(`/api/saved-searches/${enc(id)}/cancel`, undefined, o),
    runResults: (runId: string, o?: CallOptions) => get<Json>(`/api/search-runs/${enc(runId)}`, o),
  },

  notifications: {
    list: (o?: CallOptions) => get<{ items: Notification[]; unread: number }>('/api/notifications', o),
    readAll: (o?: CallOptions) => post<{ ok: true; unread: number }>('/api/notifications/read-all', undefined, o),
    read: (id: string, o?: CallOptions) => post<{ ok: true; unread: number }>(`/api/notifications/${enc(id)}/read`, undefined, o),
  },

  // job-index phase A: Settings → Job sources → Companies, and the manual refresh of their boards.
  companies: {
    list: (o?: CallOptions) => get<{ companies: Json[]; counts: Json; categories: string[]; last_run: Json | null; refresh: Json | null }>('/api/companies', o),
    resolve: (body: { input: string }, o?: CallOptions) => post<{ candidate: Json; already: Json | null }>('/api/companies/resolve', body, o),
    add: (body: { ats: string; slug: string; name: string }, o?: CallOptions) => post<{ ok: true; company: Json }>('/api/companies', body, o),
    setEnabled: (id: number, body: { enabled: boolean }, o?: CallOptions) => patch<{ ok: true; company: Json }>(`/api/companies/${enc(String(id))}`, body, o),
    remove: (id: number, o?: CallOptions) => del<{ ok: true; undo: Json }>(`/api/companies/${enc(String(id))}`, o),
    restore: (id: number, body: Json = {}, o?: CallOptions) => post<{ ok: true; company: Json }>(`/api/companies/${enc(String(id))}/restore`, body, o),
    retry: (id: number, o?: CallOptions) => post<{ ok: true; company: Json }>(`/api/companies/${enc(String(id))}/retry`, undefined, o),
    restoreSeed: (o?: CallOptions) => post<{ ok: true; restored: number }>('/api/companies/restore-seed', undefined, o),
  },

  jobsIndex: {
    refresh: (o?: CallOptions) => post<{ running: boolean; joined: boolean; progress: Json | null }>('/api/jobs/index/refresh', undefined, o),
    status: (o?: CallOptions) => get<{ running: boolean; cancelling: boolean; progress: Json | null; last_run: Json | null; index?: Json; next_due_ms?: number | null; background?: boolean; new_since_visit?: number }>('/api/jobs/index/status', o),
    cancel: (o?: CallOptions) => post<{ ok: true; cancelling: boolean }>('/api/jobs/index/cancel', undefined, o),
    // job-index phase B: the refresh interval, and the Jobs visits behind "New since your last visit".
    settings: (o?: CallOptions) => get<{ interval_hours: number; min: number; max: number; default: number }>('/api/jobs/index/settings', o),
    saveSettings: (body: { interval_hours: number }, o?: CallOptions) => put<{ ok: true; interval_hours: number }>('/api/jobs/index/settings', body, o),
    visit: (o?: CallOptions) => post<{ visit: { previous_ms: number; current_ms: number }; new_since_visit: number }>('/api/jobs/visit', undefined, o),
    visitSeen: (o?: CallOptions) => post<{ visit: { previous_ms: number; current_ms: number }; new_since_visit: number }>('/api/jobs/visit/seen', undefined, o),
  },

  // job-index phase E: the job aggregators (keys go to your system keychain; never read back).
  aggregators: {
    list: (o?: CallOptions) => get<{ providers: Json[]; config: { location: string; country: string }; countries: string[] }>('/api/aggregators', o),
    setConfig: (body: { location: string; country: string }, o?: CallOptions) => put<{ ok: true; config: { location: string; country: string } }>('/api/aggregators/config', body, o),
    saveKey: (id: string, body: Record<string, string>, o?: CallOptions) => put<{ ok: true; provider: Json }>(`/api/aggregators/${enc(id)}/key`, body, o),
    removeKey: (id: string, o?: CallOptions) => del<{ ok: true; closed: number; provider: Json }>(`/api/aggregators/${enc(id)}/key`, o),
    test: (id: string, o?: CallOptions) => post<{ ok: true; query: string; listings: number; new: number; provider: Json }>(`/api/aggregators/${enc(id)}/test`, undefined, o),
  },

  /** Settings → Job sources → Read hard pages (desktop-security-hardening D5). */
  fetchFallback: {
    get: (o?: CallOptions) => get<{ on: boolean }>('/api/fetch-fallback', o),
    set: (body: { on: boolean }, o?: CallOptions) => put<{ on: boolean }>('/api/fetch-fallback', body, o),
  },

  portals: {
    list: (o?: CallOptions) => get<{ categories: unknown[]; enabled_count: number; portals: Portal[] }>('/api/portals', o),
    setEnabled: (id: string, body: { enabled: boolean }, o?: CallOptions) => put<{ portal: Portal; enabled_count: number }>(`/api/portals/${enc(id)}`, body, o),
  },

  preferences: {
    get: (o?: CallOptions) => get<{ preferences: Json; saved: boolean; levels: string[]; currencies: string[]; rerank_usage?: Json | null }>('/api/preferences', o),
    save: (body: Json, o?: CallOptions) => put<{ ok: true; preferences: Json; saved: true }>('/api/preferences', body, o),
  },

  outreach: {
    overview: (o?: CallOptions) => get<Json>('/api/outreach', o),
    connectMail: (body: { email: string; app_password: string; from_name?: string }, o?: CallOptions) => put<Json>('/api/mail/account', body, o),
    disconnectMail: (o?: CallOptions) => del<Json>('/api/mail/account', o),
    mailSettings: (body: { daily_cap?: number; follow_up_days?: number; from_name?: string }, o?: CallOptions) => patch<MailSettings>('/api/mail/settings', body, o),
    addContact: (body: { app_id: string; name: string; email: string; role?: string }, o?: CallOptions) => post<Json>('/api/contacts', body, o),
    removeContact: (id: string, o?: CallOptions) => del<Json>(`/api/contacts/${enc(id)}`, o),
    draft: (body: { app_id: string; contact_id: string; kind?: string }, o?: CallOptions) => post<Json>('/api/emails/draft', body, o),
    editEmail: (id: string, body: { subject?: string; body?: string; attach_pdf?: boolean }, o?: CallOptions) => patch<Json>(`/api/emails/${enc(id)}`, body, o),
    deleteEmail: (id: string, o?: CallOptions) => del<Json>(`/api/emails/${enc(id)}`, o),
    polish: (id: string, o?: CallOptions) => post<Json>(`/api/emails/${enc(id)}/polish`, undefined, o),
    /** Sends mail: only ever called after the user confirmed in the HUD. */
    send: (id: string, body: { confirm: boolean }, o?: CallOptions) => post<Json>(`/api/emails/${enc(id)}/send`, body, o),
    checkInbox: (o?: CallOptions) => post<{ new: number; checked: number }>('/api/inbox/check', undefined, o),
    markSeen: (id: string, o?: CallOptions) => post<Json>(`/api/replies/${enc(id)}/seen`, undefined, o),
    sentiment: (o?: CallOptions) => get<{ summary: Json; apps: unknown[] }>('/api/sentiment', o),
  },

  letters: {
    overview: (o?: CallOptions) => get<{ recommenders: Json[]; letters: Json[]; candidate_name: string }>('/api/letters', o),
    addRecommender: (body: Json, o?: CallOptions) => post<Json>('/api/recommenders', body, o),
    updateRecommender: (id: string, body: Json, o?: CallOptions) => put<Json>(`/api/recommenders/${enc(id)}`, body, o),
    removeRecommender: (id: string, o?: CallOptions) => del<Json>(`/api/recommenders/${enc(id)}`, o),
    generate: (body: { recommender_id: string; app_id?: string | null; addressee?: string | null }, o?: CallOptions) => post<Json>('/api/letters/generate', body, o),
    edit: (id: string, body: { addressee: string; body: string; version?: number }, o?: CallOptions) => patch<Json>(`/api/letters/${enc(id)}`, body, o),
    remove: (id: string, o?: CallOptions) => del<Json>(`/api/letters/${enc(id)}`, o),
    render: (id: string, o?: CallOptions) => post<{ letter: Json; watermarked: boolean }>(`/api/letters/${enc(id)}/render`, undefined, o),
    /** Approve and send need { confirm: true }: only after the user confirmed in the HUD. */
    approve: (id: string, body: { confirm: boolean; date?: string; version?: number }, o?: CallOptions) => post<Json>(`/api/letters/${enc(id)}/approve`, body, o),
    send: (id: string, body: { confirm: boolean; version?: number }, o?: CallOptions) => post<Json>(`/api/letters/${enc(id)}/send`, body, o),
  },

  /** Generators (P5): cover letter, application answers, interview prep. Nothing here sends anything. */
  generate: {
    start: (kind: DocKind, body: GenerateRequest, o?: CallOptions) => post<{ job_id: string; state: GenJobState; step: string }>(`/api/generate/${DOC_SLUG[kind]}`, body, o),
    job: (id: string, o?: CallOptions) => get<GenJob>(`/api/generate/jobs/${enc(id)}`, o),
    cancel: (id: string, o?: CallOptions) => del<GenJob>(`/api/generate/jobs/${enc(id)}`, o),
  },

  /** Generated documents: DRAFT until approved; every change names the version the user saw. */
  documents: {
    list: (q: { kind?: DocKind; app_id?: string } = {}, o?: CallOptions) => get<{ documents: GeneratedDoc[] }>(`/api/documents${query({ kind: q.kind, app_id: q.app_id })}`, o),
    get: (id: string, o?: CallOptions) => get<GeneratedDoc>(`/api/documents/${enc(id)}`, o),
    edit: (id: string, body: { body: string; version: number }, o?: CallOptions) => put<GeneratedDoc>(`/api/documents/${enc(id)}`, body, o),
    /** Only from the Approve button: the user reviewed this exact version. */
    approve: (id: string, version: number, o?: CallOptions) => post<GeneratedDoc>(`/api/documents/${enc(id)}/approve`, { confirm: true, version }, o),
    /** `confirm: true` only after the user agreed to replace approved or edited text. */
    regenerate: (id: string, body: { version: number; confirm: boolean; polish: boolean }, o?: CallOptions) =>
      post<{ job_id: string; state: GenJobState; step: string }>(`/api/documents/${enc(id)}/regenerate`, body, o),
    pdf: (id: string, o?: CallOptions) => requestFile('GET', `/pdf/doc/${enc(id)}`, o),
  },

  /**
   * The Documents library (add-documents-library, D2-D7): every generated text in one read-only
   * list. Only GETs: it never generates, approves, sends or deletes.
   */
  library: {
    list: (q: LibraryQuery = {}, o?: CallOptions) =>
      get<LibraryPage>(
        `/api/library${query({
          kind: q.kind?.length ? q.kind.join(',') : undefined,
          status: q.status?.length ? q.status.join(',') : undefined,
          mission_id: q.mission_id,
          job: q.job,
          q: q.q?.trim() || undefined,
          sort: q.sort,
          limit: q.limit,
          offset: q.offset,
        })}`,
        o,
      ),
    get: (kind: LibraryKind, id: string, o?: CallOptions) => get<LibraryDoc>(`/api/library/${enc(kind)}/${enc(id)}`, o),
  },

  /** Tutorial progress (add-feature-tutorials): the one write a tutorial request may make. */
  tutorials: {
    progress: (o?: CallOptions) => get<TutorialProgressDoc>('/api/tutorials/progress', o),
    saveProgress: (doc: TutorialProgressDoc, o?: CallOptions) => put<{ ok: true } & TutorialProgressDoc>('/api/tutorials/progress', doc, o),
  },

  /**
   * Your links and resume (add-onboarding-sources, D24). Links are stored, never fetched; the
   * resume is read on this computer. Apply sends proposal ids only, never values (D12).
   */
  sources: {
    get: (o?: CallOptions) => get<SourcesDoc>('/api/profile/sources', o),
    save: (body: SourcesInput & { profile_rev: string }, o?: CallOptions) => put<SourcesSaved>('/api/profile/sources', body, o),
    upload: (file: File | Blob, o?: UploadOptions) => requestUpload<ImportDoc>('/api/profile/imports', file, o),
    importGet: (id: string, o?: CallOptions) => get<ImportDoc>(`/api/profile/imports/${enc(id)}`, o),
    importDelete: (id: string, o?: CallOptions) => del<{ ok: true }>(`/api/profile/imports/${enc(id)}`, o),
    apply: (id: string, body: ApplyRequest, o?: CallOptions) => post<ApplyResponse>(`/api/profile/imports/${enc(id)}/apply`, body, o),
  },

  /**
   * Auto-apply (add-auto-apply, D26). Nothing here submits anything by itself: `submit` is only
   * called from the card's named "Submit application to <Company>" button, `start` with
   * `confirm: true` only after the user pressed "Apply again anyway" (D32).
   */
  apply: {
    missions: (o?: CallOptions) => get<MissionsDoc>('/api/apply/missions', o),
    details: (appId: string, o?: CallOptions) => get<DetailsDoc>(`/api/apply/${enc(appId)}/details`, o),
    start: (appId: string, opts: { confirm?: boolean } = {}, o?: CallOptions) => post<ApplySnapshot>(`/api/apply/${enc(appId)}/start`, opts.confirm ? { confirm: true } : {}, o),
    current: (o?: CallOptions) => get<{ session: ApplySnapshot | null }>('/api/apply/current', o),
    session: (sid: string, o?: CallOptions) => get<ApplySnapshot>(`/api/apply/sessions/${enc(sid)}`, o),
    /** The event stream's URL (D27); opened with EventSource by lib/apply-store, never in a tutorial. */
    eventsUrl: (sid: string) => `/api/apply/sessions/${enc(sid)}/events`,
    overrides: (sid: string, body: OverridesRequest, o?: CallOptions) => post<ApplySnapshot>(`/api/apply/sessions/${enc(sid)}/fill-overrides`, body, o),
    rescan: (sid: string, o?: CallOptions) => post<ApplySnapshot>(`/api/apply/sessions/${enc(sid)}/rescan`, {}, o),
    /** Only from the card's named Submit button: the user's one click (D18, D19). */
    submit: (sid: string, reviewRev: number, o?: CallOptions) => post<ApplySnapshot>(`/api/apply/sessions/${enc(sid)}/submit`, { review_rev: reviewRev, confirm: true }, o),
    cancel: (sid: string, o?: CallOptions) => post<ApplySnapshot>(`/api/apply/sessions/${enc(sid)}/cancel`, {}, o),
    focus: (sid: string, o?: CallOptions) => post<{ ok: true }>(`/api/apply/sessions/${enc(sid)}/focus`, {}, o),
    /** Only from "Mark as Applied" after the user sent it in the browser themselves (D20). */
    markApplied: (sid: string, o?: CallOptions) => post<ApplySnapshot>(`/api/apply/sessions/${enc(sid)}/mark-applied`, {}, o),
    attempts: (appId: string, o?: CallOptions) => get<{ attempts: ApplyAttempt[] }>(`/api/apply/attempts${query({ app_id: appId })}`, o),
    screenshotUrl: (attemptId: string) => `/api/apply/attempts/${enc(attemptId)}/screenshot`,
    defaults: (o?: CallOptions) => get<ApplyDefaults>('/api/apply/defaults', o),
    saveDefaults: (body: ApplyDefaults, o?: CallOptions) => put<ApplyDefaults>('/api/apply/defaults', body, o),
    /** apply-agent A7: "Let Claude fill every field"; turning it on must carry `confirm: true`. */
    fillAll: (o?: CallOptions) => get<FillAllDoc>('/api/apply/fill-all', o),
    saveFillAll: (body: { enabled: boolean; confirm?: boolean }, o?: CallOptions) => put<FillAllDoc>('/api/apply/fill-all', body, o),
    /** desktop-first-run D6: the detected browsers and the one in use; `refresh` is Check again. */
    browser: (opts: { refresh?: boolean } = {}, o?: CallOptions) => get<ApplyBrowserDoc>(`/api/apply/browser${opts.refresh ? '?refresh=1' : ''}`, o),
    chooseBrowser: (path: string, o?: CallOptions) => put<ApplyBrowserDoc>('/api/apply/browser', { path }, o),
    /** Test: open a window (launches the browser on the auto-apply profile, then closes it). */
    testBrowser: (o?: CallOptions) => post<{ ok: true }>('/api/apply/browser/test', {}, o),
    /** Opens the macOS App Management settings, where the user allows Bullmastiff. */
    openBrowserPermission: (o?: CallOptions) => post<{ ok: true }>('/api/apply/browser/permission', {}, o),
    /** Only after the user confirmed twice: removes the auto-apply profile's sign-ins and cookies. */
    resetBrowserProfile: (o?: CallOptions) => del<{ ok: true }>('/api/apply/browser/profile', o),
  },

  /** Privacy and data (P6): export everything, delete everything, the audit log. */
  privacy: {
    exportAll: (o?: CallOptions) => requestFile('POST', '/api/export', o),
    /** Unpack and check an export; nothing changes until `importReplace`. */
    importCheck: (file: File | Blob, o?: UploadOptions) => requestUpload<ImportCheck>('/api/import/check', file, o),
    importForget: (o?: CallOptions) => del<Ok>('/api/import/check', o),
    /** Only from "Replace my data" in Settings → Privacy & data. `before` is the saved current data. */
    importReplace: (id: string, o?: CallOptions) => post<{ before: string }>('/api/import/replace', { id }, o),
    /** Only from the typed confirmation in Settings → Privacy & data. */
    deleteAll: (confirm: string, o?: CallOptions) => post<DeleteResult>('/api/delete-all', { confirm }, o),
    auditLog: (q: { kind?: string; limit?: number; cursor?: number | null } = {}, o?: CallOptions) =>
      get<AuditPage>(`/api/audit-log${query({ kind: q.kind, limit: q.limit, cursor: q.cursor })}`, o),
  },
  /** Settings → Privacy & data → Local tools (desktop-security-hardening D6). */
  /** First-run setup (desktop-first-run). */
  setup: {
    status: (o?: CallOptions) => get<SetupStatus>('/api/setup/status', o),
    /** Restore a backup zip into a new data folder (multipart, with upload progress). */
    restore: (file: File | Blob, o?: UploadOptions) => requestUpload<RestoreResult>('/api/import', file, o),
    /**
     * Start (or join) the PDF engine warm-up (desktop-first-run D7, the fr-mail stream's
     * `POST /api/tools/latex/warmup`). Callers ignore failures: a server without it builds as before.
     */
    warmup: (o?: CallOptions) => post<unknown>('/api/tools/latex/warmup', {}, o),
  },
  tools: {
    status: (o?: CallOptions) => get<ToolsStatus>('/api/tools/status', o),
    /** Forget the cached lookups (after installing a tool) and answer the fresh status. */
    rescan: (o?: CallOptions) => post<ToolsStatus>('/api/tools/rescan', {}, o),
    /** The PDF text reader (desktop-core-portable D6). */
    pdfText: (o?: CallOptions) => get<PdfTextStatus>('/api/tools/pdf-text', o),
    savePdfText: (backend: PdfBackend, o?: CallOptions) => put<PdfTextStatus>('/api/tools/pdf-text', { backend }, o),
  },
} as const;

/** One external program the app runs: where it was found, or why it isn't used. */
export interface ToolRow {
  tool: string;
  label: string;
  status: 'found' | 'missing' | 'unsafe';
  path: string | null;
  source: 'override' | 'bundled' | 'known' | 'path' | null;
  version: string | null;
  detail: string | null;
}

export interface ToolsStatus {
  tools: ToolRow[];
  /** The PDF engine's warm-up (desktop-first-run D7). Absent from servers before it. */
  latex?: LatexStatus;
}

/** The `pdf_text.backend` setting. */
export type PdfBackend = 'auto' | 'pdftotext' | 'pdfium';

/** `GET /api/tools/pdf-text`: the saved choice, the reader in effect (null: none works) and each reader. */
export interface PdfTextStatus {
  setting: PdfBackend;
  active: 'pdftotext' | 'pdfium' | null;
  /** The plain copy when no reader works. */
  message: string | null;
  backends: { name: 'pdftotext' | 'pdfium'; label: string; status: 'found' | 'missing' | 'unsafe'; path: string | null; detail: string | null }[];
}

/** `?a=1&b=x` from the defined, non-empty values (in the given order), or ''. */
function query(params: Record<string, string | number | null | undefined>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${enc(k)}=${enc(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

// ------------------------------------------------------------------ generators, privacy (v2 final)

// ------------------------------------------------------------------ the Documents library

export type LibraryKind = 'cover_letter' | 'answers' | 'interview_prep' | 'recommendation_letter' | 'outreach_email';
export type LibraryStatus = 'draft' | 'in_review' | 'approved' | 'sent' | 'failed';
export type LibrarySort = 'updated_desc' | 'updated_asc' | 'title' | 'job';

/** GET /api/library parameters (contract/list-query.md). Empty lists and an empty `q` are left out. */
export interface LibraryQuery {
  kind?: LibraryKind[];
  status?: LibraryStatus[];
  mission_id?: string;
  job?: string;
  q?: string;
  sort?: LibrarySort;
  limit?: number;
  offset?: number;
}

/** One list row (contract/list-response.json). */
export interface LibraryItem {
  id: string;
  kind: LibraryKind;
  kind_label: string;
  variant: 'initial' | 'follow_up' | null;
  title: string;
  mission_id: string | null;
  job: string | null;
  company: string | null;
  counterpart: string | null;
  status: LibraryStatus;
  status_label: string;
  needs_approval: boolean;
  updated_at: string;
  updated_ms: number;
  excerpt: string;
  has_pdf: boolean;
  pdf_url: string | null;
  source_link: string | null;
  approve_link: string | null;
}

/** One item with its full plain text (contract/item-*.json). */
export interface LibraryDoc extends LibraryItem {
  text: string;
  subject: string | null;
  items: AnswerItem[];
  version: number | null;
}

export interface LibraryPage {
  items: LibraryItem[];
  total: number;
  limit: number;
  offset: number;
  next_offset: number | null;
}

export type DocKind = 'cover_letter' | 'answers' | 'interview_prep';
const DOC_SLUG: Record<DocKind, string> = { cover_letter: 'cover-letter', answers: 'answers', interview_prep: 'interview-prep' };

export interface GenerateRequest {
  app_id?: string;
  jd?: string;
  questions?: string[];
  polish?: boolean;
  pdf?: boolean;
}

export type GenJobState = 'running' | 'done' | 'failed' | 'cancelled';

export interface AnswerItem {
  question: string;
  answered: boolean;
  note?: string | null;
}

export interface GeneratedDoc {
  id: string;
  kind: DocKind;
  label: string;
  app_id: string | null;
  job: string;
  company: string | null;
  role: string | null;
  questions: string[];
  status: 'draft' | 'approved';
  watermarked: boolean;
  body: string;
  word_count: number;
  covered: string[];
  missing: string[];
  notes: string[];
  items: AnswerItem[];
  guard: { ok: boolean; problem?: string | null; polish_requested: boolean; polish_applied: boolean; polish_note?: string | null };
  polished: boolean;
  version: number;
  created_ms: number;
  updated_ms: number;
  approved_ms: number | null;
  edited: boolean;
  pdf_url: string;
}

export interface GenJob {
  id: string;
  kind: DocKind;
  state: GenJobState;
  step: string;
  steps: string[];
  started_ms: number;
  elapsed_ms: number;
  document: GeneratedDoc | null;
  error: { message: string; retryable: boolean } | null;
}

export interface ImportCounts {
  applications: number;
  documents: number;
  letters: number;
  contacts: number;
}

/** `POST /api/import/check`: what a backup holds next to what is here now. */
export interface ImportCheck {
  id: string;
  made_ms: number | null;
  name: string | null;
  backup: ImportCounts;
  now: ImportCounts;
}

export interface DeleteResult {
  ok: boolean;
  backup: string;
  first_run: boolean;
  removed: Record<string, number>;
  warning?: string;
}

export interface AuditEntry {
  id: number;
  at_ms: number;
  kind: string;
  summary: string;
  target: string | null;
  outcome: 'ok' | 'pending' | 'failed';
  /** The assistant's Auto-accept applied it (add-assistant-auto-accept AA5). */
  auto?: boolean;
}

export interface TutorialProgressDoc {
  v: 1;
  progress: Record<string, { status: 'in_progress' | 'done'; step: number; updated_ms?: number }>;
  nudges: string[];
}

export interface AuditPage {
  entries: AuditEntry[];
  next_cursor: number | null;
}

// ------------------------------------------------------------------ your links and resume (add-onboarding-sources, D11, D24)

export type LinkKindName = 'linkedin' | 'github' | 'x' | 'portfolio' | 'other';
/** `valid: false`: fails the common link rules (D6); the UI marks it "Needs https". */
export interface StoredLink {
  label: string;
  url: string;
  valid: boolean;
}
export interface SourcesLinks {
  linkedin: StoredLink | null;
  github: StoredLink | null;
  x: StoredLink | null;
  portfolio: StoredLink | null;
  other: StoredLink[];
}
export interface SourcesBasics {
  name: string;
  email: string;
  phone: string;
  location: string | null;
}
export interface ImportMeta {
  id: string;
  file_name: string;
  kind: 'pdf' | 'docx' | 'txt' | 'md';
  size: number;
  uploaded_ms: number;
  chars: number;
  pages: number | null;
}
export interface SourcesDoc {
  basics: SourcesBasics;
  links: SourcesLinks;
  imports: ImportMeta[];
  profile_rev: string;
}
/** Every key required; null or '' = none. */
export interface LinksInput {
  linkedin: string | null;
  github: string | null;
  x: string | null;
  portfolio: string | null;
  other: Array<{ label: string; url: string }>;
}
/** Every key optional: absent = unchanged. */
export interface BasicsInput {
  name?: string;
  email?: string;
  phone?: string | null;
  location?: string | null;
  headline?: string | null;
}
export interface SourcesInput {
  basics?: BasicsInput;
  links?: LinksInput;
}
export interface FieldError {
  field: string;
  code: string;
  message: string;
}
export interface SourcesSaved {
  ok: true;
  sources: SourcesDoc;
  backup: string | null;
  can_undo: boolean;
}

export type Section = 'basics' | 'headline' | 'summary' | 'links' | 'roles' | 'projects' | 'education' | 'skills' | 'certifications';
export type ProposalStatus = 'new' | 'same' | 'replaces' | 'merges';
export type ProposalFields =
  | null
  | { url: string; label: string }
  | { title: string; company: string; dates: string; location: string }
  | { school: string; degree: string; dates: string; location: string }
  | { category: string; items: string[] }
  /** A project; `link` as written in the file ('' when none). */
  | { name: string; stack: string; dates: string; link: string };

export interface Proposal {
  id: string;
  section: Section;
  field: 'name' | 'email' | 'phone' | 'location' | 'headline' | 'summary' | 'linkedin' | 'github' | 'x' | 'portfolio' | 'other' | 'role' | 'bullet' | 'entry' | 'group' | 'project' | 'certification';
  /** Always verbatim from the resume text. */
  value: string;
  fields: ProposalFields;
  /** The source lines, whitespace-normalised, at most 280 characters. */
  excerpt: string;
  /** [start, end) of `value` inside `excerpt`, in UTF-16 code units. */
  match: [number, number];
  parent: string | null;
  /** A role whose title and company could not be told apart: "Check: is this the title or the company?". */
  check?: 'title_or_company' | null;
  status: ProposalStatus;
  current: string | null;
  default_checked: boolean;
}
export interface ImportDoc {
  import: ImportMeta;
  proposals: Proposal[];
  dropped: number;
  notes: string[];
  profile_rev: string;
}
export interface ApplyRequest {
  accepted: string[];
  profile_rev: string;
  sources?: SourcesInput;
  /** Role ids to save with their title and company swapped. */
  swapped?: string[];
}
export interface ApplyResponse {
  ok: true;
  applied: { basics: number; links: number; roles: number; bullets: number; education: number; skills: number; headlines: number; summaries?: number; projects?: number; certifications?: number };
  skipped: Array<{ id: string; code: 'same' | 'guard_blocked'; message: string }>;
  backup: string | null;
  can_undo: boolean;
  profile_rev: string;
}

// ------------------------------------------------------------------ auto-apply (add-auto-apply D26)

export type AtsId = 'greenhouse' | 'lever' | 'ashby' | 'workable' | 'generic';
export type ApplyState = 'detecting' | 'opening' | 'filling' | 'review' | 'needs_input' | 'handoff' | 'submitting' | 'submitted' | 'failed' | 'cancelled';
export type FieldKey =
  | 'full_name' | 'first_name' | 'last_name' | 'email' | 'phone' | 'location' | 'current_company' | 'current_title'
  | 'linkedin' | 'github' | 'x' | 'portfolio' | 'other_link' | 'resume' | 'cover_letter_file' | 'cover_letter_text'
  | 'work_authorized' | 'needs_sponsorship' | 'notice_period' | 'salary_expectation'
  | 'eeo_gender' | 'eeo_race' | 'eeo_hispanic_latino' | 'eeo_veteran' | 'eeo_disability' | 'eeo_other'
  | 'consent' | 'custom_question' | 'custom_choice' | 'unknown';
export type FieldSource = 'profile' | 'resume' | 'cover_letter' | 'approved_answer' | 'draft_answer' | 'preference' | 'you' | 'browser' | 'needs_you' | 'skipped' | 'declined' | 'claude_draft';
export type FieldStatus = 'filled' | 'needs_input' | 'needs_review' | 'skipped' | 'left_for_you' | 'fill_failed' | 'site_error';
export type FieldGroup = 'about' | 'links' | 'documents' | 'questions' | 'eligibility' | 'self_id' | 'unrecognised';
export type FieldControl = 'text' | 'email' | 'tel' | 'url' | 'number' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'file' | 'combobox' | 'date' | 'unknown';
export type HandoffReason = 'captcha' | 'login' | 'mfa' | 'bot_check' | 'unknown_element' | 'unknown_page' | 'off_domain' | 'step_stuck' | 'too_many_steps' | 'page_unreadable';

export interface MissionApply {
  app_id: string;
  job: string;
  company: string;
  supported: boolean;
  /** portal_forbids_automation: a job board whose terms forbid automated forms (desktop-security-hardening D4). */
  reason: null | 'no_listing_url' | 'unsupported_site' | 'portal_forbids_automation';
  ats: AtsId | null;
  ats_label: string | null;
  listing_url: string | null;
  target_host: string | null;
  employer: string | null;
  last_attempt: null | { attempt_id: string; state: ApplyState; started_ms: number; submitted_ms: number | null };
  /** D32: the app clicked submit before, or the user sent it themselves: starting again asks first. */
  maybe_applied?: null | { at_ms: number; by: 'app' | 'you_in_brave' };
}

export interface BrowserCandidate {
  id: string;
  /** The short name the copy uses ("Edge"). */
  name: string;
  path: string;
  version: string | null;
}

export interface ApplyBrowserDoc {
  state: 'selected' | 'none_found';
  found: BrowserCandidate[];
  selected: (BrowserCandidate & { source: 'override' | 'chosen' | 'detected' }) | null;
  /** RESUME_APPLY_BROWSER is set: it wins over the choice. */
  overridden: boolean;
  message: string | null;
}

export interface MissionsDoc {
  /** `name`: the browser auto-apply uses (desktop-first-run D6); absent from older servers. */
  browser: { available: boolean; reason: string | null; name?: string | null };
  active_session_id: string | null;
  missions: MissionApply[];
}

export interface ApplyField {
  id: string;
  key: FieldKey;
  group: FieldGroup;
  control: FieldControl;
  label: string;
  required: boolean;
  value: string;
  options: Array<{ value: string; label: string }> | null;
  max_length: number | null;
  source: FieldSource;
  status: FieldStatus;
  blocking: boolean;
  note: string | null;
  site_error: string | null;
  can_save_default: boolean;
  can_decline: boolean;
  draft_doc_id: string | null;
  draft_version: number | null;
  /** apply-agent A8: Claude matched the field's kind, or drafted its value. */
  claude?: 'mapped' | 'drafted' | null;
  /** Filled only because "Let Claude fill every field" is on (A7). */
  by_setting?: boolean;
  /** The page of a multi-step form (0 = first) and whether it is done (read-only, A6). */
  page?: number;
  locked?: boolean;
}

/** apply-agent A3: Claude's part in a session, counts only. */
export interface ApplyClaudeInfo {
  connected: boolean;
  asked: number;
  used: number;
  failed: boolean;
  /** apply-agent-context: calls made (a plan and at most one repair per page). */
  calls?: number;
}

/** apply-agent A7: the "Let Claude fill every field" switch. */
export interface FillAllDoc {
  enabled: boolean;
  since_ms: number | null;
}

export interface ApplyResult {
  submitted_ms: number;
  submitted_by: 'app' | 'you_in_brave';
  attempt_id: string;
  screenshot_url: string | null;
  warnings: string[];
  applied: boolean;
  needs_mark_applied: boolean;
}

export interface ApplySnapshot {
  session_id: string;
  attempt_id: string;
  app_id: string;
  job: string;
  company: string;
  ats: AtsId;
  ats_label: string;
  listing_url: string;
  apply_url: string;
  target_host: string;
  employer: string;
  state: ApplyState;
  state_since_ms: number;
  started_ms: number;
  step: string;
  progress: { done: number; total: number } | null;
  review_rev: number;
  fields: ApplyField[];
  blocking: Array<{ field_id: string; reason: 'needs_input' | 'needs_review' | 'fill_failed' | 'site_error' }>;
  counts: { filled: number; needs_you: number; skipped: number };
  documents: {
    resume: { file: string };
    cover_letter: { status: 'approved' | 'draft' | 'none'; doc_id: string | null; version: number | null };
    answers_approved_id: string | null;
    answers_draft_id: string | null;
  };
  handoff: null | { reason: HandoffReason; message: string; submit_clicked: boolean };
  site_errors: Array<{ field_id: string | null; message: string }>;
  result: ApplyResult | null;
  error: null | { code: string; message: string; retryable: boolean };
  can_cancel: boolean;
  can_submit: boolean;
  submit_label: string;
  cooldown_until_ms: number | null;
  event_seq: number;
  claude?: ApplyClaudeInfo;
  fill_all?: boolean;
  pages_done?: number;
  /** apply-agent-context: "Page 2 of ~3: filled 7, 2 need you" on a multi-step form. */
  page_line?: string | null;
  /** How the app got from the listing to the form: what it pressed, and Claude's reason when Claude chose. */
  trail?: Array<{ text: string; why: string | null }>;
  /** The form is filled in and its CAPTCHA box waits for the user: no Submit until it's done. */
  captcha_waiting?: boolean;
}

export type OverrideAction = 'set' | 'accept_draft' | 'skip' | 'decline' | 'reload';

export interface OverridesRequest {
  review_rev: number;
  overrides: Array<{ field_id: string; action: OverrideAction; value?: string; save_to_defaults?: boolean }>;
}

export interface ApplyAttempt {
  attempt_id: string;
  app_id: string;
  ats: AtsId;
  listing_url: string;
  target_host: string;
  state: ApplyState;
  started_ms: number;
  finished_ms: number | null;
  submitted_ms: number | null;
  submitted_by: 'app' | 'you_in_brave' | null;
  error_code: string | null;
  field_summary: { total: number; by_source: Partial<Record<FieldSource, number>>; by_status: Partial<Record<FieldStatus, number>>; keys: FieldKey[] };
  screenshot_url: string | null;
}

export interface DetailsDoc {
  app_id: string;
  job: string;
  company: string;
  listing_url: string | null;
  rows: Array<{ key: FieldKey | 'answer'; label: string; value: string; source: FieldSource; copyable: boolean; note: string | null }>;
  resume: { file: string; download_url: string };
  cover_letter: { status: 'approved' | 'draft' | 'none'; doc_id: string | null; text: string | null; pdf_url: string | null };
}

export type EeoChoice = null | 'decline' | { label: string };
export type EeoKey = 'gender' | 'race' | 'hispanic_latino' | 'veteran' | 'disability';

export interface ApplyDefaults {
  v: 1;
  work_authorized: boolean | null;
  needs_sponsorship: boolean | null;
  notice_period: string | null;
  salary_expectation: string | null;
  eeo: Record<EeoKey, EeoChoice>;
}

/** One event of the auto-apply stream (D27): no values, labels or URLs. */
export interface ApplyEvent {
  seq: number;
  session_id: string;
  type: 'state' | 'progress' | 'review' | 'handoff' | 'site_errors' | 'done' | 'snapshot';
  state: ApplyState;
  step: string;
  progress: { done: number; total: number } | null;
  review_rev: number;
  at_ms: number;
}

/** Non-JSON resources (PDF frames, downloads). */
export const urls = {
  pdf: (id: string) => `/pdf/${enc(id)}`,
  download: (id: string) => `/download/${enc(id)}`,
  letterPdf: (id: string) => `/letters/${enc(id)}/pdf`,
  docPdf: (id: string) => `/pdf/doc/${enc(id)}`,
};
