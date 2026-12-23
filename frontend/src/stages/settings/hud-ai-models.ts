import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { isAbort } from '../../api';
import { announce } from '../../lib/announce';
import { onSandboxChange } from '../../lib/sandbox-events';
import { BACKGROUND_OPTIONS, MODEL_HINT, MODEL_OPTIONS, MODEL_TIP, modelSaved, modelSaveError, type ModelOption } from './ai-card-model';
import { aiModelApi, type AiModels, type ModelField } from './ai-model-api';
import '../../components/hud-info-tip';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** Light-DOM styles, adopted by the Settings stage (the CSP refuses <style> tags). */
export const aiModelsStyles = css`
  hud-ai-models {
    display: block;
    margin: var(--sp-3) 0;
  }
  hud-ai-models .ai-models-row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--sp-2) var(--sp-4);
  }
  hud-ai-models .ai-models-row .field {
    flex: 1 1 12rem;
    min-inline-size: 0;
    margin: 0;
    align-content: start;
  }
  hud-ai-models .ai-models-pick {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
  }
  hud-ai-models select.field-input {
    flex: 1 1 10rem;
    min-inline-size: 0;
    max-inline-size: 100%;
    min-block-size: var(--target-min);
  }
  hud-ai-models .ai-models-note {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  hud-ai-models .ai-models-note.ok {
    color: var(--ok);
  }
`;

const IDS: Record<ModelField, string> = { model: 'ai-model', background_model: 'ai-background-model' };
const LABELS: Record<ModelField, string> = { model: 'Model', background_model: 'Background tasks' };

/**
 * Settings → Connections → AI, the model choice (ai-model-picker): a Model select and a Background
 * tasks select, read from and saved to `/api/ai/settings` on change. Shown by the AI card only while
 * a provider is on. Each save is busy (aria-busy, spinner), announced, and on failure shows an inline
 * error and puts the select back. Light DOM, so the Settings form styles apply.
 */
@customElement('hud-ai-models')
export class HudAiModels extends LitElement {
  @state() private models: AiModels | null = null;
  @state() private loadError = '';
  @state() private busy: ModelField | '' = '';
  @state() private pending = '';
  @state() private savedField: ModelField | '' = '';
  @state() private errors: Record<ModelField, string> = { model: '', background_model: '' };

  private epoch = 0;
  private offSandbox: (() => void) | null = null;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this.offSandbox = onSandboxChange(() => {
      this.epoch++;
      this.busy = '';
      void this.load();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.epoch++;
    this.offSandbox?.();
  }

  private async load(): Promise<void> {
    const epoch = ++this.epoch;
    this.loadError = '';
    try {
      const m = await aiModelApi.get();
      if (epoch !== this.epoch) return;
      this.models = m;
    } catch (e) {
      if (epoch !== this.epoch || isAbort(e)) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    }
  }

  private async retry(): Promise<void> {
    await this.load();
    await this.updateComplete;
    this.querySelector<HTMLSelectElement>('#ai-model')?.focus();
  }

  private async save(field: ModelField, e: Event): Promise<void> {
    const sel = e.target as HTMLSelectElement;
    const m = this.models;
    if (!m || this.busy) {
      // One save at a time: the select stays focusable (aria-disabled) and the pick is undone.
      if (this.busy) announce('Wait for the model to finish saving, then pick again.');
      this.requestUpdate();
      return;
    }
    const value = sel.value;
    if (value === m[field]) return;
    const epoch = this.epoch;
    this.busy = field;
    this.pending = value;
    this.savedField = '';
    this.errors = { ...this.errors, [field]: '' };
    try {
      const next = await aiModelApi.set(field, value);
      if (epoch !== this.epoch) return;
      this.models = next;
      this.savedField = field;
      announce(modelSaved(field, next[field]));
    } catch (err) {
      if (epoch !== this.epoch || isAbort(err)) return;
      this.errors = { ...this.errors, [field]: modelSaveError(err instanceof Error ? err.message : String(err)) };
    } finally {
      if (epoch === this.epoch) {
        this.busy = '';
        this.pending = '';
      }
    }
  }

  private current(field: ModelField, m: AiModels): string {
    return this.busy === field ? this.pending : m[field];
  }

  /** The DOM select follows the state after every render (a refused or blocked pick is undone). */
  override updated(): void {
    const m = this.models;
    if (!m) return;
    for (const field of Object.keys(IDS) as ModelField[]) {
      const sel = this.querySelector<HTMLSelectElement>(`#${IDS[field]}`);
      const want = this.current(field, m);
      if (sel && sel.value !== want) sel.value = want;
    }
  }

  private renderField(field: ModelField, options: readonly ModelOption[], m: AiModels) {
    const id = IDS[field];
    const err = this.errors[field];
    const busy = this.busy === field;
    const current = this.current(field, m);
    return html`<div class="field">
      <label class="field-label" for=${id}>${LABELS[field]}</label>
      <div class="ai-models-pick">
        <select
          id=${id}
          class="field-input"
          data-testid=${id}
          aria-busy=${busy ? 'true' : 'false'}
          aria-disabled=${this.busy && !busy ? 'true' : nothing}
          aria-invalid=${err ? 'true' : 'false'}
          aria-describedby="ai-models-help${err ? ` ${id}-err` : ''}"
          @change=${(e: Event) => void this.save(field, e)}
        >
          ${options.map((o) => html`<option value=${o.value} ?selected=${o.value === current}>${o.label}</option>`)}
        </select>
        ${busy
          ? html`<span class="ai-models-note" data-testid="${id}-saving"><span class="spin" aria-hidden="true"></span>Saving…</span>`
          : this.savedField === field && !err
            ? html`<span class="ai-models-note ok" data-testid="${id}-saved"><sl-icon name="check-circle" aria-hidden="true"></sl-icon>Saved</span>`
            : nothing}
      </div>
      ${err ? html`<p class="field-error" id="${id}-err" data-testid="${id}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${err}</p>` : nothing}
    </div>`;
  }

  override render() {
    const m = this.models;
    if (this.loadError && !m)
      return html`<div data-testid="ai-models">
        <p class="field-error" data-testid="ai-models-error" role="alert">
          <sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Couldn't load the model choice (${this.loadError}).
          <button type="button" class="btn sm" data-testid="ai-models-retry" @click=${() => void this.retry()}>Retry</button>
        </p>
      </div>`;
    if (!m) return html`<p class="ai-models-note" data-testid="ai-models-loading" aria-busy="true"><span class="spin" aria-hidden="true"></span>Loading the models…</p>`;
    return html`<div data-testid="ai-models" aria-busy=${this.busy ? 'true' : 'false'}>
      <div class="ai-models-row">${this.renderField('model', MODEL_OPTIONS, m)} ${this.renderField('background_model', BACKGROUND_OPTIONS, m)}</div>
      <p class="field-help" id="ai-models-help">${MODEL_HINT}<hud-info-tip label="About the models" text=${MODEL_TIP}></hud-info-tip></p>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-ai-models': HudAiModels;
  }
}
