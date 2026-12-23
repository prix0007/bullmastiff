/**
 * The kit page (development only: `npm run dev`, then /kit.html). Every component in every
 * state, for the screenshot check and the a11y scan. Each panel is its own template, so the
 * one-primary-per-panel lint holds here too.
 */
import '@shoelace-style/shoelace/dist/themes/dark.css';
import '../design/tokens.css';
import '../design/shoelace-theme.css';
import '../design/base.css';
import { LitElement, css, html } from 'lit';
import { controlStyles, dialogStyles, panelStyles } from '../components/styles';
import { formStyles } from '../components/form-styles';
import { customElement } from 'lit/decorators.js';
import { ApiError } from '../api';
import { setupShoelace } from '../components/shoelace';
import { toasts } from '../lib/toast';
import '../components/hud-button';
import '../components/hud-busy-button';
import '../components/hud-copy-button';
import '../components/hud-confirm-delete';
import '../components/hud-chip';
import '../components/hud-state';
import '../components/hud-toast-stack';
import type { HudBusyButton } from '../components/hud-busy-button';
import '../components/hud-info-tip';
import '../components/hud-clamp';

setupShoelace();

const never = () => new Promise<never>(() => {});
const fails = () => Promise.reject(new ApiError({ status: 0, kind: 'network', message: "Couldn't reach the app's local server" }));
const wait = (ms: number) => (signal: AbortSignal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new ApiError({ status: 0, kind: 'aborted', message: 'Cancelled' }));
    });
  });

@customElement('hud-kit-page')
export class HudKitPage extends LitElement {
  static override styles = [controlStyles, formStyles, panelStyles, dialogStyles, css`
    :host {
      display: block;
      padding: var(--sp-6);
      max-width: var(--wrap-max);
      margin-inline: auto;
    }
    h1 {
      font-size: var(--fs-2xl);
      margin: 0 0 var(--sp-6);
    }
    section {
      border: var(--border);
      border-radius: var(--radius);
      background: var(--panel);
      padding: var(--sp-4);
      margin-bottom: var(--sp-4);
    }
    h2 {
      margin: 0 0 var(--sp-3);
      font-size: var(--fs-sm);
      color: var(--muted);
      letter-spacing: var(--track-caps);
      text-transform: uppercase;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--sp-3);
      margin-bottom: var(--sp-3);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: var(--sp-4);
    }
    .swatch {
      display: grid;
      gap: var(--sp-1);
      font-size: var(--fs-xs);
    }
    .swatch span {
      height: var(--sp-8);
      border-radius: var(--radius);
      border: var(--border);
    }
  `];

  override async firstUpdated(): Promise<void> {
    // Show the busy and error states without clicking.
    const busy = this.renderRoot.querySelector<HudBusyButton>('#busy-demo');
    if (busy) void busy.run();
    const err = this.renderRoot.querySelector<HudBusyButton>('#error-demo');
    if (err) void err.run();
    const confirm = this.renderRoot.querySelector<LitElement>('#armed-demo');
    await confirm?.updateComplete;
    confirm?.shadowRoot?.querySelector('button')?.click();
  }

  private primaries() {
    return html`<section aria-labelledby="k-primary"><h2 id="k-primary">Primary (one per panel)</h2>
      <div class="row">
        <hud-button variant="primary" size="lg" icon="plus-lg">Launch</hud-button>
      </div></section>`;
  }

  private buttons() {
    return html`<section aria-labelledby="k-buttons"><h2 id="k-buttons">Buttons</h2>
      <div class="row">
        <hud-button>Secondary</hud-button>
        <hud-button variant="danger">Danger</hud-button>
        <hud-button variant="ghost">Ghost</hud-button>
        <hud-button disabled>Disabled</hud-button>
        <hud-button size="sm">Small 28</hud-button>
        <hud-button size="lg">Large 40</hud-button>
        <hud-button icon-only icon="x-lg" label="Close"></hud-button>
        <sl-tooltip content="Search jobs"><hud-button icon-only icon="search" label="Search jobs"></hud-button></sl-tooltip>
      </div></section>`;
  }

  private async() {
    return html`<section aria-labelledby="k-async"><h2 id="k-async">Async actions</h2>
      <div class="row"><hud-busy-button label="Save" .action=${wait(1500)} done-message="Saved"></hud-busy-button></div>
      <div class="row"><hud-busy-button id="busy-demo" label="Run now" busy-label="Running…" cancellable .action=${never}></hud-busy-button></div>
      <div class="row"><hud-busy-button id="error-demo" label="Check inbox now" .action=${fails}></hud-busy-button></div>
      <div class="row">
        <hud-confirm-delete item="Nova Labs Analytics Engineer"></hud-confirm-delete>
        <hud-confirm-delete id="armed-demo" item="Nova Labs Frontend"></hud-confirm-delete>
      </div>
      <div class="row" data-testid="kit-copy">
        <hud-copy-button item-title="Cover letter · Demo Frontend Engineer" text="Dear Example Corp hiring team,"></hud-copy-button>
        <hud-copy-button variant="primary" item-title="Application answers · Demo Frontend Engineer" draft="approval" text="Why Example Corp?"></hud-copy-button>
        <hud-copy-button size="sm" label="Copy subject" in-modal item-title="Following up on the Example Corp role" text="Following up on the Example Corp role"></hud-copy-button>
        <hud-copy-button size="sm" item-title="Empty draft"></hud-copy-button>
      </div></section>`;
  }

  private chips() {
    return html`<section aria-labelledby="k-chips"><h2 id="k-chips">Chips</h2>
      <div class="row"><hud-chip>typescript</hud-chip><hud-chip tone="ok">react</hud-chip><hud-chip tone="bad">kubernetes</hud-chip><hud-chip tone="warn">new</hud-chip></div>
      </section>`;
  }

  private clamps() {
    const title = 'Senior Staff Frontend Platform Engineer, Design Systems and Web Performance (React, TypeScript, Next.js) for the Payments and Growth Group, Remote';
    const summary = 'Own the design system and the web performance budget across the checkout, onboarding and account surfaces. Pair with product and design on new flows, mentor four engineers, and run the frontend guild. You will ship accessible components used by twelve teams and keep Core Web Vitals green on every release.';
    return html`<section aria-labelledby="k-clamp"><h2 id="k-clamp">Clamp (no hidden text)</h2>
      <div class="grid">
        <div><hud-clamp text=${title}></hud-clamp></div>
        <div><hud-clamp text="Globex"></hud-clamp></div>
        <div><hud-clamp lines="2" text=${summary}></hud-clamp></div>
      </div></section>`;
  }

  private states() {
    return html`<section aria-labelledby="k-states"><h2 id="k-states">States</h2>
      <div class="grid">
        <hud-state kind="empty" heading="No saved searches" message="Save a search from Jobs to get new matches here."><hud-button slot="action" icon="search">Go to Jobs</hud-button></hud-state>
        <hud-state kind="error" heading="Couldn't load missions" message="Couldn't reach the app's local server"></hud-state>
        <hud-state kind="loading" heading="Loading missions…"></hud-state>
      </div></section>`;
  }

  private shoelace() {
    return html`<section aria-labelledby="k-sl"><h2 id="k-sl">Shoelace primitives</h2>
      <div class="row">
        <hud-button @click=${() => (this.renderRoot.querySelector('#demo-dialog') as HTMLElement & { show(): void }).show()}>Open dialog</hud-button>
        <hud-button @click=${() => (this.renderRoot.querySelector('#demo-drawer') as HTMLElement & { show(): void }).show()}>Open drawer</hud-button>
        <sl-dropdown>
          <hud-button slot="trigger" icon="chevron-down">Move to…</hud-button>
          <sl-menu><sl-menu-item>Applied</sl-menu-item><sl-menu-item>Interview</sl-menu-item><sl-menu-item>Offer</sl-menu-item></sl-menu>
        </sl-dropdown>
        <sl-select label="Status" value="applied" size="small"><sl-option value="generated">Generated</sl-option><sl-option value="applied">Applied</sl-option></sl-select>
        <sl-switch checked>Use learned ranking</sl-switch>
      </div>
      <sl-tab-group>
        <sl-tab slot="nav" panel="a" active>Account</sl-tab><sl-tab slot="nav" panel="b">Profile</sl-tab>
        <sl-tab-panel name="a" active>Account tab</sl-tab-panel><sl-tab-panel name="b">Profile tab</sl-tab-panel>
      </sl-tab-group>
      <sl-dialog id="demo-dialog" label="Save this search">Dialog body</sl-dialog>
      <sl-drawer id="demo-drawer" label="Preferences">Drawer body</sl-drawer>
      </section>`;
  }

  /** Standard controls (polish-ui-components; docs/design/ui-components.md): copy the markup from here. */
  private standard() {
    return html`<section aria-labelledby="k-std" data-testid="kit-standard"><h2 id="k-std">Standard controls</h2>
      <div class="row">
        <button class="btn" type="button" aria-pressed="true">Pressed</button>
        <button class="btn" type="button" aria-pressed="false">Not pressed</button>
        <button class="btn" type="button" aria-expanded="true">Filters <sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon></button>
        <sl-dropdown>
          <button class="btn sm" slot="trigger" type="button">Move to <sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon></button>
          <sl-menu>
            <sl-menu-item value="applied"><sl-icon slot="prefix" name="send" aria-hidden="true"></sl-icon>Applied<kbd slot="suffix">A</kbd></sl-menu-item>
            <sl-menu-item value="interview"><sl-icon slot="prefix" name="person-badge" aria-hidden="true"></sl-icon>Interview</sl-menu-item>
            <sl-menu-item value="offer" disabled><sl-icon slot="prefix" name="award" aria-hidden="true"></sl-icon>Offer</sl-menu-item>
          </sl-menu>
        </sl-dropdown>
        <sl-tooltip content="More actions"><button class="btn ghost icon-only sm" type="button" aria-label="More actions"><sl-icon name="three-dots-vertical" aria-hidden="true"></sl-icon></button></sl-tooltip>
        <span role="status"><span class="spin" aria-hidden="true"></span> Saving…</span>
        <span>Press <kbd>⌘</kbd><kbd>K</kbd></span>
      </div>
      <div class="row">
        <sl-select size="small" value="score" aria-label="Sort by" hoist>
          <sl-option value="score">Best match</sl-option><sl-option value="date">Newest</sl-option><sl-option value="company">Company</sl-option>
          <sl-option value="title">Title</sl-option><sl-option value="salary">Salary</sl-option><sl-option value="location">Location</sl-option>
        </sl-select>
        <sl-radio-group size="small" value="all" label="Show" name="show">
          <sl-radio-button value="all">All</sl-radio-button><sl-radio-button value="new">New</sl-radio-button><sl-radio-button value="saved">Saved</sl-radio-button>
        </sl-radio-group>
        <sl-switch checked>Use learned ranking</sl-switch>
        <label class="check-row"><input type="checkbox" class="check" checked /> Remote only</label>
        <label class="check-row"><input type="checkbox" class="check" /> Include contract</label>
        <sl-checkbox indeterminate>Select all</sl-checkbox>
        <sl-badge variant="primary" pill>3</sl-badge><sl-badge variant="neutral" pill>12</sl-badge><sl-badge variant="danger" pill>!</sl-badge><sl-badge variant="success" pill>ok</sl-badge>
      </div>
      <div class="grid">
        <section class="panel" aria-labelledby="k-form">
          <header class="panel-head"><h3 class="panel-title" id="k-form">Form fields</h3><div class="panel-actions"><button class="btn sm" type="button">Reset</button></div></header>
          <div class="field">
            <label class="field-label" for="k-title">Job title</label>
            <input id="k-title" class="field-input" value="Frontend engineer" aria-describedby="k-title-help" />
            <p class="field-help" id="k-title-help">Shown on the cover letter.</p>
          </div>
          <div class="field">
            <label class="field-label" for="k-co">Company</label>
            <input id="k-co" class="field-input" aria-invalid="true" aria-describedby="k-co-err" />
            <p class="field-error" id="k-co-err">Enter a company name</p>
          </div>
          <div class="field">
            <sl-select label="Seniority" value="senior" hoist><sl-option value="junior">Junior</sl-option><sl-option value="mid">Mid</sl-option><sl-option value="senior">Senior</sl-option><sl-option value="staff">Staff</sl-option><sl-option value="principal">Principal</sl-option><sl-option value="lead">Lead</sl-option></sl-select>
          </div>
          <div class="field">
            <sl-radio-group label="When a match arrives" value="notify" name="arrive">
              <sl-radio value="notify">Notify me and keep it in Jobs</sl-radio><sl-radio value="silent">Keep it in Jobs without a notification</sl-radio>
            </sl-radio-group>
          </div>
          <div class="field">
            <label class="field-label" for="k-note">Note <span class="opt">(optional)</span></label>
            <textarea id="k-note" class="field-input" data-size="sm"></textarea>
          </div>
        </section>
        <section class="panel" aria-labelledby="k-disc">
          <header class="panel-head"><h3 class="panel-title" id="k-disc">Disclosure</h3></header>
          <details class="disclosure" open><summary>Why this ranks here</summary><p>Matches 8 of 10 required skills.</p></details>
          <details class="disclosure"><summary>Advanced options</summary><p>Hidden until opened.</p></details>
        </section>
      </div>
      </section>`;
  }

  /** button-intents: every intent in its outline, solid and ghost forms, then disabled and aria-disabled. */
  private intents() {
    return html`<section aria-labelledby="k-intents" data-testid="kit-intents"><h2 id="k-intents">Button intents</h2>
      <p class="hint" data-testid="kit-info-tip">
        Outline, solid, ghost, then disabled.<hud-info-tip
          label="About button intents"
          text="Outline, solid (the one action of its group), ghost, then disabled. Colour is never the only cue: each keeps its icon and label."
        ></hud-info-tip>
      </p>
      <div class="field" data-testid="kit-info-tip-modal">
        In a drawer or dialog:<hud-info-tip in-modal label="About the modal form" text="Inside a modal the full text opens below the short line: an sl-tooltip there would eat the dialog's Esc."></hud-info-tip>
      </div>
      <div class="row"><button type="button" class="btn primary"><sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Primary</button><button type="button" class="btn">Neutral</button><button type="button" class="btn ghost">Cancel</button></div>
      <div class="row" data-intent="danger">
        <button type="button" class="btn danger"><sl-icon name="trash3" aria-hidden="true"></sl-icon>Delete</button>
        <button type="button" class="btn danger solid"><sl-icon name="trash3" aria-hidden="true"></sl-icon>Delete</button>
        <button type="button" class="btn ghost danger"><sl-icon name="trash3" aria-hidden="true"></sl-icon>Delete</button>
        <button type="button" class="btn danger solid" disabled><sl-icon name="trash3" aria-hidden="true"></sl-icon>Delete (disabled)</button>
        <button type="button" class="btn ghost danger" aria-disabled="true"><sl-icon name="trash3" aria-hidden="true"></sl-icon>Delete (aria-disabled)</button>
      </div>
      <div class="row" data-intent="success">
        <button type="button" class="btn success"><sl-icon name="check-lg" aria-hidden="true"></sl-icon>Approve</button>
        <button type="button" class="btn success solid"><sl-icon name="check-lg" aria-hidden="true"></sl-icon>Approve</button>
        <button type="button" class="btn ghost success"><sl-icon name="check-lg" aria-hidden="true"></sl-icon>Approve</button>
        <button type="button" class="btn success solid" disabled><sl-icon name="check-lg" aria-hidden="true"></sl-icon>Approve (disabled)</button>
        <button type="button" class="btn ghost success" aria-disabled="true"><sl-icon name="check-lg" aria-hidden="true"></sl-icon>Approve (aria-disabled)</button>
      </div>
      <div class="row" data-intent="warning">
        <button type="button" class="btn warning"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>Replace</button>
        <button type="button" class="btn warning solid"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>Replace</button>
        <button type="button" class="btn ghost warning"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>Replace</button>
        <button type="button" class="btn warning solid" disabled><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>Replace (disabled)</button>
        <button type="button" class="btn ghost warning" aria-disabled="true"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>Replace (aria-disabled)</button>
      </div>
      <div class="row" data-intent="info">
        <button type="button" class="btn info"><sl-icon name="info-circle" aria-hidden="true"></sl-icon>Show me</button>
        <button type="button" class="btn info solid"><sl-icon name="info-circle" aria-hidden="true"></sl-icon>Show me</button>
        <button type="button" class="btn ghost info"><sl-icon name="info-circle" aria-hidden="true"></sl-icon>Show me</button>
        <button type="button" class="btn info solid" disabled><sl-icon name="info-circle" aria-hidden="true"></sl-icon>Show me (disabled)</button>
        <button type="button" class="btn ghost info" aria-disabled="true"><sl-icon name="info-circle" aria-hidden="true"></sl-icon>Show me (aria-disabled)</button>
      </div>
      <div class="row" data-intent="ai">
        <button type="button" class="btn ai"><sl-icon name="stars" aria-hidden="true"></sl-icon>Rank with Claude</button>
        <button type="button" class="btn ai solid"><sl-icon name="stars" aria-hidden="true"></sl-icon>Rank with Claude</button>
        <button type="button" class="btn ghost ai"><sl-icon name="stars" aria-hidden="true"></sl-icon>Rank with Claude</button>
        <button type="button" class="btn ai solid" disabled><sl-icon name="stars" aria-hidden="true"></sl-icon>Rank with Claude (disabled)</button>
        <button type="button" class="btn ghost ai" aria-disabled="true"><sl-icon name="stars" aria-hidden="true"></sl-icon>Rank with Claude (aria-disabled)</button>
      </div>
      <p class="hint info"><sl-icon name="info-circle" aria-hidden="true"></sl-icon> An info notice: what the page shows, and why.</p>
      </section>`;
  }

  private tokens() {
    const roles = ['bg', 'panel', 'panel-2', 'panel-3', 'line', 'text', 'muted', 'accent', 'ok', 'warn', 'bad'];
    return html`<section aria-labelledby="k-tokens"><h2 id="k-tokens">Colour roles</h2>
      <div class="grid">${roles.map((r) => html`<div class="swatch"><span data-role=${r}></span>--${r}</div>`)}</div>
      <div class="row">
        <hud-button @click=${() => toasts.show({ message: 'Saved' })}>Info toast</hud-button>
        <hud-button @click=${() => toasts.show({ message: 'Removed from Saved', action: { label: 'Undo', run: () => {} } })}>Toast with Undo</hud-button>
        <hud-button variant="danger" @click=${() => toasts.show({ message: "Couldn't reach the app's local server", variant: 'error' })}>Error toast</hud-button>
      </div></section>`;
  }

  override render() {
    return html`<h1>HUD kit</h1>
      ${this.primaries()} ${this.buttons()} ${this.async()} ${this.chips()} ${this.clamps()} ${this.states()} ${this.shoelace()} ${this.standard()} ${this.intents()} ${this.tokens()}
      <hud-toast-stack></hud-toast-stack>`;
  }

  override updated(): void {
    for (const el of this.renderRoot.querySelectorAll<HTMLElement>('[data-role]')) el.style.background = `var(--${el.dataset.role})`;
  }
}
