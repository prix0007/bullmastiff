import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { api } from '../../api';
import { BusyController } from '../../components/busy-controller';
import { emit, HUD_EVENTS } from '../../lib/events';
import { every } from '../../lib/format';
import { formatElapsed } from '../../lib/time';
import { repeat } from 'lit/directives/repeat.js';
import { backoffText, INTERVALS, lastRunText, metaText, nextRunText, runResultText, type SavedItem } from './saved-model';
import '../../components/hud-state';
import '../../components/hud-error';
import '../../components/hud-confirm-delete';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import type SlSwitch from '@shoelace-style/shoelace/dist/components/switch/switch.js';
import type SlSelect from '@shoelace-style/shoelace/dist/components/select/select.js';
import { echoInput, minScoreError } from './tab-kit';
import { onSandboxChange } from '../../lib/sandbox-events';
import { tutorialChip } from '../../lib/tutorial-chip';
import { tutorialSignal } from '../../tutorials/signals';
import { serveGoto } from '../../lib/goto';
import '../../components/hud-info-tip';

type RowEvent = { kind: 'replace'; item: SavedItem } | { kind: 'deleted'; id: SavedItem['id']; q: string } | { kind: 'live'; text: string };

/**
 * One saved search: its schedule, next and last run, a failing source's backoff, Run now (elapsed
 * time, Cancel), Edit, the "Runs on its own" switch and Delete (an inline confirm with Keep).
 */
@customElement('hud-saved-row')
export class HudSavedRow extends LitElement {
  @property({ attribute: false }) item!: SavedItem;
  @property({ type: Boolean }) background = false;
  @state() private editing = false;
  @state() private confirming = false;
  @state() private note = '';
  @state() private error: { message: string; retry?: () => void } | null = null;
  @state() private editError = '';
  /** Client check of "Notify at score" (polish G7, p6-9): shown under the field, nothing is sent. */
  @state() private minError = '';
  @state() private editSaving = false;
  @state() private switching = false;
  @state() private deleting = false;
  private readonly run = new BusyController(this);

  override createRenderRoot() {
    return this;
  }

  private send(detail: RowEvent): void {
    this.dispatchEvent(new CustomEvent<RowEvent>('hud-saved', { detail, bubbles: true }));
  }

  private async focusOn(testid: string): Promise<void> {
    await this.updateComplete;
    const el = this.querySelector<HTMLElement & { updateComplete?: Promise<unknown> }>(`[data-testid="${testid}"]`);
    // A Shoelace control (the interval sl-select) takes focus once it has rendered.
    if (el?.updateComplete) await el.updateComplete;
    if (el) el.focus();
    // A Retry lives inside its hud-error (audit round 5, T2).
    else this.querySelector<HTMLElement & { focusRetry: () => void }>(`hud-error[retry-testid="${testid}"]`)?.focusRetry();
  }

  private async runNow(): Promise<void> {
    if (this.run.busy) return;
    const it = this.item;
    this.note = '';
    this.error = null;
    this.confirming = false;
    this.send({ kind: 'live', text: `Running “${it.query.q}”…` });
    const wasIn = this.matches(':focus-within');
    const out = await this.run.attempt((signal) => api.savedSearches.run(String(it.id), { signal }));
    if (!out) return;
    let msg: string;
    if (out.ok) {
      const r = out.value;
      if (r.item) this.send({ kind: 'replace', item: r.item as unknown as SavedItem });
      const res = runResultText(it.query.q, r.run);
      msg = res.text;
      if (!res.ok) this.note = msg;
      emit(HUD_EVENTS.notificationsRefresh);
    } else if (out.aborted) {
      msg = 'Run cancelled. Nothing from it was stored.';
      this.note = msg;
      void this.updateComplete.then(() => tutorialSignal('settings:saved-run-cancelled'));
    } else {
      msg = `Run failed: ${out.error.message}`;
      this.error = { message: msg, retry: () => void this.runNow() };
    }
    this.send({ kind: 'live', text: msg });
    // Keep focus where the user is: on this row's Run now (or Retry) if they were in the row.
    const a = document.activeElement;
    if (wasIn || this.matches(':focus-within') || !a || a === document.body) await this.focusOn(this.error ? 'saved-row-retry' : 'saved-run');
  }

  /** Tell the server first (the run is recorded as cancelled), then stop waiting. */
  private cancel(): void {
    api.savedSearches.cancel(String(this.item.id)).catch(() => undefined);
    this.run.cancel();
  }

  private async setEnabled(on: boolean): Promise<void> {
    if (this.switching) return;
    this.switching = true;
    this.error = null;
    let done = false;
    try {
      const r = (await api.savedSearches.update(String(this.item.id), { enabled: on })) as unknown as SavedItem;
      this.send({ kind: 'replace', item: r });
      this.send({ kind: 'live', text: on ? `“${r.query.q}” runs on its own again.` : `Paused “${r.query.q}”: it does not run on its own.` });
      done = true;
    } catch (e) {
      this.error = { message: `Couldn't ${on ? 'resume' : 'pause'} it: ${e instanceof Error ? e.message : String(e)}`, retry: () => void this.setEnabled(on) };
    } finally {
      this.switching = false;
    }
    await this.focusOn(this.error ? 'saved-row-retry' : 'saved-enabled');
    // Round 11 (Y4): focus is back on the switch first; then a running tutorial moves on and its
    // card takes focus for the next step, which the row no longer takes back.
    if (done) tutorialSignal('settings:saved-paused');
  }

  private async saveEdit(e: Event): Promise<void> {
    e.preventDefault();
    if (this.editSaving) return;
    const sel = this.querySelector<SlSelect>('[data-testid="saved-edit-interval"]');
    const min = this.querySelector<HTMLInputElement>('[data-testid="saved-edit-min"]');
    this.editError = '';
    this.minError = minScoreError(min?.value ?? '');
    if (this.minError) {
      await this.updateComplete;
      min?.focus();
      return;
    }
    this.editSaving = true;
    try {
      const r = (await api.savedSearches.update(String(this.item.id), { interval_hours: Number(sel?.value), min_score: Number(min?.value) })) as unknown as SavedItem;
      this.send({ kind: 'replace', item: r });
      this.editing = false;
      this.send({ kind: 'live', text: `Saved: “${r.query.q}” runs every ${every(r.interval_hours)} and notifies at ${r.min_score}+.` });
      await this.focusOn('saved-edit');
      tutorialSignal('settings:saved-edited');
    } catch (err) {
      this.editError = `Not saved: ${err instanceof Error ? err.message : String(err)}`;
      const field = (err as { field?: string } | null)?.field;
      await this.updateComplete;
      (field === 'interval_hours' ? sel : min)?.focus();
    } finally {
      this.editSaving = false;
    }
  }

  /**
   * Polish G7 (p6-10): Delete is the one two-step hud-confirm-delete. The row mirrors its armed state
   * from the control's `armed-change` event (the host's test id becomes saved-delete-confirm while
   * armed), so the keyboard flow keeps its names. The tutorial step is one "Click Delete twice", as
   * for Disconnect: a step change moves focus to the coach card, which would disarm a confirm left
   * for a second step.
   */
  private onArmed(e: CustomEvent<{ armed: boolean }>): void {
    this.confirming = e.detail.armed;
    if (this.confirming) this.editing = false;
  }

  private async deleteSearch(): Promise<void> {
    if (this.deleting) return;
    this.deleting = true;
    this.confirming = false;
    this.error = null;
    try {
      await api.savedSearches.remove(String(this.item.id));
      this.send({ kind: 'deleted', id: this.item.id, q: this.item.query.q });
    } catch (e) {
      this.confirming = false;
      this.error = {
        message: `Not deleted: ${e instanceof Error ? e.message : String(e)}`,
        retry: () => void this.deleteSearch(),
      };
      await this.focusOn('saved-row-retry');
    } finally {
      this.deleting = false;
    }
  }

  private editForm(it: SavedItem) {
    const opts = INTERVALS.some(([h]) => h === it.interval_hours) ? INTERVALS : [...INTERVALS, [it.interval_hours, every(it.interval_hours)] as const];
    const id = String(it.id);
    const minDesc = [`saved-min-help-${id}`, this.minError ? `saved-min-err-${id}` : '', this.editError ? `saved-edit-err-${id}` : ''].filter(Boolean).join(' ');
    // Polish G7 (p6-9): one control height (--ctl-md) across the row, the score checked here first.
    return html`<form class="saved-edit" novalidate @submit=${(e: Event) => void this.saveEdit(e)}>
      <div class="saved-edit-fields">
        <sl-select id="saved-int-${id}" class="saved-int" label="Check every" hoist data-testid="saved-edit-interval" data-tutorial="saved-interval" .value=${String(it.interval_hours)} @sl-change=${(e: Event) => echoInput(e)}>
          ${opts.map(([h, t]) => html`<sl-option value=${String(h)}>${t}</sl-option>`)}
        </sl-select>
        <div class="field saved-min">
          <label class="field-label" for="saved-min-${id}">Notify at score</label>
          <input
            type="number"
            class="field-input"
            min="0"
            max="100"
            step="1"
            inputmode="numeric"
            id="saved-min-${id}"
            data-testid="saved-edit-min"
            .value=${String(it.min_score)}
            aria-invalid=${this.minError || this.editError ? 'true' : 'false'}
            aria-describedby=${minDesc}
            @input=${() => (this.minError = '')}
          />
          <p class="field-help" id="saved-min-help-${id}">A whole number from 0 to 100.</p>
        </div>
      </div>
      ${this.minError ? html`<p class="field-error" id="saved-min-err-${id}" data-testid="saved-edit-min-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.minError}</p>` : nothing}
      <div class="saved-edit-actions">
        <button
          type="button"
          class="btn ghost"
          data-testid="saved-edit-cancel"
          @click=${() => {
            this.editing = false;
            this.editError = '';
            this.minError = '';
            void this.focusOn('saved-edit');
          }}
        >
          Cancel
        </button>
        <button type="submit" class="btn primary" data-testid="saved-edit-save" data-tutorial="saved-edit-save" aria-busy=${this.editSaving ? 'true' : 'false'} ?disabled=${this.editSaving}>
          ${this.editSaving ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save changes'}
        </button>
      </div>
      ${this.editError
        ? html`<p class="field-error saved-edit-error" role="alert" data-testid="saved-edit-error" id="saved-edit-err-${id}"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${this.editError}</span></p>`
        : nothing}
    </form>`;
  }

  override render() {
    const it = this.item;
    const q = it.query;
    const busy = this.run.busy;
    const last = lastRunText(it.last_run);
    const backoff = backoffText(it.backoff);
    const where = [q.location, q.remote_only ? 'remote only' : ''].filter(Boolean).join(' · ');
    // Polish G7 (p6-11): the query and its switch head the row; the schedule lines are muted below.
    return html`<div class="saved-row" data-testid="saved-row" data-id=${String(it.id)} role="group" aria-label="Saved search ${q.q}">
      <div class="saved-head">
        <div class="saved-title"><span class="saved-q">${q.q}</span> ${tutorialChip(it as { tutorial?: boolean }, 'saved search')}${where ? html`<span class="note"> · ${where}</span>` : nothing}</div>
        <sl-switch
          class="saved-switch"
          data-testid="saved-enabled"
          data-tutorial="saved-switch"
          .checked=${live(!!it.enabled)}
          aria-busy=${this.switching ? 'true' : 'false'}
          @sl-change=${(e: Event) => void this.setEnabled((e.target as SlSwitch).checked)}
          >Runs on its own</sl-switch
        >
      </div>
      <div class="saved-meta" data-testid="saved-meta">${metaText(it)}</div>
      <div class="saved-next" data-testid="saved-next">${nextRunText(it, this.background)}</div>
      <div class="saved-last ${last.fail ? 'fail' : ''}" data-testid="saved-last">${last.text}</div>
      ${backoff ? html`<div class="saved-backoff" data-testid="saved-backoff"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${backoff}</span></div>` : nothing}
      ${this.editing ? this.editForm(it) : nothing}
      <div class="actions saved-actions">
        <button type="button" class="btn sm saved-run" data-testid="saved-run" data-tutorial="saved-run" aria-busy=${busy ? 'true' : 'false'} aria-disabled=${busy ? 'true' : 'false'} @click=${() => void this.runNow()}>
          ${busy ? html`<span class="spin" aria-hidden="true"></span>Running… ${formatElapsed(this.run.elapsedMs)}` : html`<sl-icon name="play-fill" aria-hidden="true"></sl-icon>Run now`}
        </button>
        ${busy ? html`<button type="button" class="btn sm ghost" data-testid="saved-run-cancel" data-tutorial="saved-run-cancel" aria-label="Cancel the run of ${q.q}" @click=${() => this.cancel()}>Cancel</button>` : nothing}
        <button
          type="button"
          class="btn sm"
          data-testid="saved-edit"
          data-tutorial="saved-edit"
          aria-expanded=${this.editing ? 'true' : 'false'}
          ?disabled=${busy}
          @click=${() => {
            this.editing = !this.editing;
            this.editError = '';
            this.minError = '';
            void this.focusOn(this.editing ? 'saved-edit-interval' : 'saved-edit');
          }}
        >
          <sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit
        </button>
        ${this.confirming ? html`<span class="saved-confirm-note" id="saved-del-note-${String(it.id)}">Its past notifications stay.</span>` : nothing}
        <hud-confirm-delete
          class="saved-delete push"
          size="sm"
          item=${`“${q.q}”`}
          data-testid=${this.confirming ? 'saved-delete-confirm' : 'saved-delete'}
          data-tutorial="saved-delete"
          aria-busy=${this.deleting ? 'true' : 'false'}
          ?disabled=${this.deleting}
          @armed-change=${(e: CustomEvent<{ armed: boolean }>) => this.onArmed(e)}
          @hud-confirm=${() => void this.deleteSearch()}
        ></hud-confirm-delete>
      </div>
      ${this.error
        ? html`<hud-error
            variant="banner"
            no-dismiss
            data-testid="saved-error-row"
            retry-testid="saved-row-retry"
            heading=${this.error.message}
            ?no-retry=${!this.error.retry}
            @hud-retry=${() => {
              const retry = this.error?.retry;
              this.error = null;
              retry?.();
            }}
          ></hud-error>`
        : nothing}
      <div class="note" data-testid="saved-note" role="status">${this.note}</div>
    </div>`;
  }
}

/** Settings → Saved searches: the list, the scheduler note, the empty state with its next step. */
@customElement('hud-settings-saved')
export class HudSettingsSaved extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private items: SavedItem[] | null = null;
  @state() private background = false;
  @state() private limit = 20;
  @state() private loadError = '';
  @state() private live = '';

  override createRenderRoot() {
    return this;
  }

  private offSandbox: (() => void) | null = null;
  private offGoto: (() => void) | null = null;
  /** Bumped when a tutorial sandbox turns on or off: a list answered from before is dropped. */
  private gen = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    // Go to item (harden-assistant H5): a saved-search card focuses its own row.
    this.offGoto = serveGoto(this, ['saved_search'], () => this.items !== null, async (t) => {
      await this.updateComplete;
      const row = t.id ? this.querySelector<HTMLElement>(`[data-testid="saved-row"][data-id="${CSS.escape(t.id)}"]`) : null;
      if (!row) {
        // An older card names no row: the list is the place.
        if (t.id && t.id !== 'saved') return false;
        this.querySelector<HTMLElement>('#h-saved')?.focus();
        return true;
      }
      row.scrollIntoView?.({ block: 'center' });
      row.querySelector<HTMLElement>('[data-testid="saved-run"], button')?.focus({ preventScroll: true });
      return true;
    });
    // A tutorial's sandbox turned on or off (design D28): demo searches, or yours again.
    this.offSandbox = onSandboxChange(() => {
      this.gen++;
      this.items = null;
      this.loadError = '';
      if (this.active) void this.load();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
    this.offGoto?.();
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void this.load();
  }

  private async load(): Promise<void> {
    const gen = this.gen;
    try {
      const r = await api.savedSearches.list();
      if (gen !== this.gen) return;
      this.items = r.items as unknown as SavedItem[];
      this.background = !!r.scheduler?.background;
      this.limit = r.limit || 20;
      this.loadError = '';
    } catch (e) {
      // The heading already says what failed; the message is the cause alone (audit round 9, W3).
      if (gen !== this.gen) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    }
  }

  private say(text: string): void {
    this.live = '';
    setTimeout(() => (this.live = text), 30);
  }

  private async onRow(e: CustomEvent<RowEvent>): Promise<void> {
    const d = e.detail;
    if (d.kind === 'live') this.say(d.text);
    else if (d.kind === 'replace') this.items = (this.items ?? []).map((x) => (x.id === d.item.id ? d.item : x));
    else {
      const i = (this.items ?? []).findIndex((x) => x.id === d.id);
      this.items = (this.items ?? []).filter((x) => x.id !== d.id);
      this.say(`Deleted “${d.q}”.`);
      void this.updateComplete.then(() => tutorialSignal('settings:saved-deleted'));
      await this.updateComplete;
      const rows = this.querySelectorAll<HTMLElement>('[data-testid="saved-row"] [data-testid="saved-run"]');
      (rows[Math.min(i, rows.length - 1)] ?? this.querySelector<HTMLElement>('[data-testid="saved-list"] a') ?? this.querySelector<HTMLElement>('#h-saved'))?.focus();
    }
  }

  override render() {
    const items = this.items;
    return html`<section class="panel" aria-labelledby="h-saved" data-testid="saved-panel">
      <h2 id="h-saved" tabindex="-1">Saved searches <span class="tag">${items?.length ? `${items.length} of ${this.limit}` : ''}</span></h2>
      <p class="hint" data-testid="saved-sched">
        ${this.background ? 'Each search runs on its own; new matches appear under the bell.' : 'Automatic runs are off: a search runs when you press Run now.'}<hud-info-tip
          label="About saved search runs"
          text=${this.background
            ? 'Each search runs on its own while the app is running, through the same job sources as a manual search. Only the search words are sent; new matches appear under the bell, and nothing is emailed.'
            : 'Automatic runs are turned off for this app, so searches run only when you press Run now. Only the search words are sent to the job sources.'}
        ></hud-info-tip>
      </p>
      <div class="saved-list" data-testid="saved-list" @hud-saved=${(e: CustomEvent<RowEvent>) => void this.onRow(e)}>
        ${items === null
          ? this.loadError
            ? html`<hud-error variant="block" data-testid="saved-error" heading="Couldn't load your saved searches" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`
            : html`<hud-state kind="loading" heading="Loading your saved searches…"></hud-state>`
          : items.length
            ? repeat(items, (it) => String(it.id), (it) => html`<hud-saved-row .item=${it} ?background=${this.background}></hud-saved-row>`)
            : html`<div class="empty">
                <p>No saved searches yet. In Jobs, type what you are looking for and press <b>Save this search</b>: it runs on its own, and the bell tells you about new matches.</p>
                <a class="btn sm primary" href="#jobs"><sl-icon name="briefcase" aria-hidden="true"></sl-icon>Go to Jobs</a>
              </div>`}
      </div>
      <div class="sr-only" data-testid="saved-live" role="status" aria-live="polite">${this.live}</div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-saved-row': HudSavedRow;
    'hud-settings-saved': HudSettingsSaved;
  }
}
