import { LitElement, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { announce } from '../lib/announce';
import { adoptSetupStyles } from './setup-styles';
import '../components/hud-info-tip';

/** One server-sent event: its name and parsed JSON data. */
export interface StreamEvent {
  event: string;
  data: Record<string, unknown>;
}

/** Split an event-stream text into complete events; returns them and the unfinished rest. */
export function parseEvents(buffer: string): { events: StreamEvent[]; rest: string } {
  const events: StreamEvent[] = [];
  const blocks = buffer.replace(/\r\n/g, '\n').split('\n\n');
  const rest = blocks.pop() ?? '';
  for (const block of blocks) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    try {
      events.push({ event, data: data.length ? (JSON.parse(data.join('\n')) as Record<string, unknown>) : {} });
    } catch {
      events.push({ event, data: { message: data.join('\n') } });
    }
  }
  return { events, rest };
}

/** The step messages of the migration, in words the user reads (design D3). */
const STEP_TEXT: Record<string, string> = {
  check: 'Checking the folder…',
  database: 'Copying the database…',
  verify: 'Checking the copy…',
  files: 'Copying your files…',
  browser: 'Copying the browser profile…',
  marker: 'Finishing the copy…',
  schema: 'Updating the data…',
  restore: 'Restoring your data…',
  done: 'Almost done…',
};

/**
 * "Import from an existing Bullmastiff folder" on the resume step (desktop-first-run D3): a path
 * field (the desktop shell adds a folder picker), then `POST /api/import/folder`, whose progress
 * events are shown as they come, with Cancel. The source folder is never changed. Fires
 * `hud-folder-imported` { result } when done.
 */
@customElement('onboarding-folder-import')
export class OnboardingFolderImport extends LitElement {
  @state() private path = '';
  @state() private busy = false;
  @state() private progress = '';
  @state() private error = '';
  private ctrl: AbortController | null = null;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSetupStyles(this);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ctrl?.abort();
  }

  get running(): boolean {
    return this.busy;
  }

  cancel(): void {
    this.ctrl?.abort();
  }

  private async run(): Promise<void> {
    if (this.busy) return;
    const from = this.path.trim();
    this.error = '';
    if (!from.startsWith('/')) {
      this.error = 'Enter the folder’s full path, like /Users/you/Bullmastiff.';
      await this.updateComplete;
      this.querySelector<HTMLInputElement>('#setup-folder-path')?.focus();
      return;
    }
    const ctrl = (this.ctrl = new AbortController());
    this.busy = true;
    this.progress = 'Checking the folder…';
    let done: Record<string, unknown> | null = null;
    let failed = '';
    try {
      const res = await fetch('/api/import/folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ from }), signal: ctrl.signal });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        failed = body.error || `The import failed (HTTP ${res.status}).`;
      } else {
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end) break;
          buf += dec.decode(value, { stream: true });
          const { events, rest } = parseEvents(buf);
          buf = rest;
          for (const e of events) {
            if (e.event === 'progress') this.progress = STEP_TEXT[String(e.data.step)] ?? String(e.data.message ?? '');
            else if (e.event === 'done') done = e.data;
            else if (e.event === 'error') failed = String(e.data.message ?? 'The import failed.');
          }
        }
      }
    } catch (e) {
      if (ctrl.signal.aborted) {
        this.progress = 'Import cancelled. Nothing was changed.';
        this.busy = false;
        return;
      }
      failed = e instanceof Error ? e.message : String(e);
    }
    this.busy = false;
    if (done && !failed) {
      this.progress = 'Imported.';
      announce('Folder imported.', { from: 'chrome' });
      this.dispatchEvent(new CustomEvent('hud-folder-imported', { detail: { result: done }, bubbles: true }));
      return;
    }
    this.progress = '';
    this.error = failed || 'The import stopped before it finished. Nothing was changed.';
  }

  override render() {
    return html`<details class="setup-folder" data-testid="setup-folder">
      <summary>Import from an existing Bullmastiff folder</summary>
      <p class="wiz-hint">
        Brings in its profile, resumes and applications. The folder isn’t changed.<hud-info-tip
          in-modal
          label="About folder import"
          text="Use this to move from another copy of Bullmastiff (a checkout or a data folder). Stop that copy first. Everything is copied into this new data folder; the old folder is only read."
        ></hud-info-tip>
      </p>
      <div class="row">
        <div class="field">
          <label class="field-label" for="setup-folder-path">Folder</label>
          <input
            id="setup-folder-path"
            class="field-input"
            data-testid="setup-folder-path"
            spellcheck="false"
            autocomplete="off"
            .value=${this.path}
            ?disabled=${this.busy}
            aria-invalid=${this.error ? 'true' : 'false'}
            aria-describedby=${this.error ? 'setup-folder-error' : nothing}
            @input=${(e: Event) => (this.path = (e.target as HTMLInputElement).value)}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void this.run();
              }
            }}
          />
        </div>
        <button type="button" class="btn" data-testid="setup-folder-import" aria-busy=${this.busy ? 'true' : 'false'} ?disabled=${this.busy} @click=${() => void this.run()}>
          ${this.busy ? html`<span class="spin" aria-hidden="true"></span>Importing…` : 'Import folder'}
        </button>
        ${this.busy ? html`<button type="button" class="btn ghost sm" data-testid="setup-folder-cancel" @click=${() => this.cancel()}>Cancel</button>` : nothing}
      </div>
      <p class="setup-result" role="status" data-testid="setup-folder-progress">${this.progress}</p>
      <p class="field-error" role="alert" id="setup-folder-error" data-testid="setup-folder-error">${this.error}</p>
    </details>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'onboarding-folder-import': OnboardingFolderImport;
  }
}
