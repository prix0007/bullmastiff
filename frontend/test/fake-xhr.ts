/**
 * Test-only (Vitest): a fake XMLHttpRequest for the resume upload (api.sources.upload, D15, D24).
 * The test drives it: `progress(loaded, total)`, `uploadDone()`, `respond(status, json)`,
 * `respondText(status, text)` and `fail()`. `FakeXhr.last` is the latest request. Never imported by the app.
 */
import { vi } from 'vitest';

type Listener = (e: ProgressEvent) => void;

class FakeUpload {
  onprogress: Listener | null = null;
  onload: Listener | null = null;
}

export class FakeXhr {
  static last: FakeXhr | null = null;
  static all: FakeXhr[] = [];
  method = '';
  url = '';
  body: unknown = null;
  headers: Record<string, string> = {};
  status = 0;
  responseText = '';
  aborted = false;
  readonly upload = new FakeUpload();
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  withCredentials = false;

  constructor() {
    FakeXhr.last = this;
    FakeXhr.all.push(this);
  }
  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string): void {
    this.headers[k] = v;
  }
  send(body: unknown): void {
    this.body = body;
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
  progress(loaded: number, total: number): void {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total } as ProgressEvent);
  }
  uploadDone(): void {
    this.upload.onload?.({} as ProgressEvent);
  }
  respond(status: number, json: unknown): void {
    this.respondText(status, JSON.stringify(json));
  }
  respondText(status: number, text: string): void {
    this.status = status;
    this.responseText = text;
    this.onload?.();
  }
  fail(): void {
    this.onerror?.();
  }
}

/** Replace the global XMLHttpRequest with the fake (undo with vi.unstubAllGlobals). */
export function installFakeXhr(): { count: () => number } {
  FakeXhr.last = null;
  FakeXhr.all = [];
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  return { count: () => FakeXhr.all.length };
}
