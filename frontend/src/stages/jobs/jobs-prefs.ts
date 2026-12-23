import { LitElement, css, html } from 'lit';
import { customElement, property, query } from 'lit/decorators.js';
import { controlStyles } from '../../components/styles';
import { settingsStyles } from '../settings/settings-styles';
import '../settings/tab-preferences';
import type { HudSettingsPreferences, PrefsDraft } from '../settings/tab-preferences';

/**
 * Inline Preferences in Jobs (p4 T4a): the Settings Preferences form, embedded (no Learning, no
 * toast), in its own shadow root so the Settings styles apply to it and not to the Jobs stage.
 * One component, one source of truth: Settings shows the same saved values on its next visit.
 * The form's `hud-prefs-saved` event is composed, so Jobs hears it through this host.
 * Jobs renders it only while the drawer is open (Settings has the same form: one draft and one
 * set of `prefs-*` ids at a time). On close Jobs takes the unsaved draft (`takeDraft`) and hands
 * it back on the next open (`restore`), so Esc, Close and the backdrop never drop it (T4a review).
 * The form runs with `external-bar` (polish merge): Jobs renders Save, Discard and the state in the
 * drawer's sticky footer and drives them through `save()`, `discard()`, `dirty`, `saving`,
 * `stateText` and the composed `prefs-state` event.
 */
@customElement('hud-jobs-prefs')
export class HudJobsPrefs extends LitElement {
  static override styles = [
    controlStyles,
    settingsStyles,
    css`
      :host {
        display: block;
      }
      /* One column in the drawer. Save, Discard and the state are in the drawer's footer (Jobs). */
      .two {
        grid-template-columns: minmax(0, 1fr);
      }
      .panel {
        padding: var(--sp-3);
      }
    `,
  ];

  /** The draft taken on the last close, shown instead of the saved values. */
  @property({ attribute: false }) restore: PrefsDraft | null = null;

  @query('hud-settings-preferences') private form!: HudSettingsPreferences;

  /** Set after a save in this drawer: the drawer's change line is then the one save status. */
  @property({ type: Boolean, reflect: true, attribute: 'data-saved' }) savedHere = false;

  /** Whether the form holds unsaved edits. */
  get dirty(): boolean {
    return !!this.form?.dirty;
  }

  /** A save is in flight. */
  get saving(): boolean {
    return !!this.form?.saving;
  }

  /** The form's state line ("Unsaved changes", "Saving…", "Saved"…). */
  get stateText(): string {
    return this.form?.stateText ?? '';
  }

  /** Save the draft (the drawer footer's Save). */
  save(): Promise<void> {
    return this.form?.save() ?? Promise.resolve();
  }

  /** Drop the unsaved changes (the drawer footer's Discard). */
  discard(): void {
    this.form?.discard();
  }

  /** The unsaved draft (null: none; undefined: not loaded yet). */
  takeDraft(): PrefsDraft | null | undefined {
    return this.form?.takeDraft();
  }

  async focusFirst(): Promise<void> {
    await this.updateComplete;
    await this.form?.focusFirst();
  }

  /** Focus "Where you can work" or the Claude ranking switch (Jobs opens the drawer there). */
  async focusField(field: 'regions' | 'rerank'): Promise<void> {
    await this.updateComplete;
    await this.form?.focusField(field);
  }

  override render() {
    return html`<hud-settings-preferences embedded external-bar .active=${true} .restore=${this.restore} @hud-prefs-saved=${() => (this.savedHere = true)}></hud-settings-preferences>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-jobs-prefs': HudJobsPrefs;
  }
}
