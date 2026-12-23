import { LitElement, css, html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { isAbort, request } from '../../api';
import '../../components/hud-error';
import '../../components/hud-info-tip';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** GET /api/about (desktop-oss-release 6.2). `source` is empty until the public repository exists. */
export interface About {
  version: string;
  license: string;
  notices: string;
  source: string;
  security: string;
}

/** This card's rules; the Privacy & data tab adopts them with its own (it renders into the Settings shadow root). */
export const aboutStyles = css`
  .about-list {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: var(--sp-2) var(--sp-4);
    margin: 0;
  }
  .about-list dt {
    color: var(--muted);
  }
  .about-list dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  /* 24px targets (WCAG 2.5.8), like every other control in Settings. */
  .about-list a {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: 24px;
  }
  .about-list dt,
  .about-list dd {
    line-height: 24px;
  }
  @media (max-width: 599px) {
    .about-list {
      grid-template-columns: minmax(0, 1fr);
      row-gap: 0;
    }
    .about-list dd + dt {
      margin-top: var(--sp-2);
    }
  }
`;

/**
 * Settings → Privacy & data → About (desktop-oss-release 8.1): the version, the license, a link to
 * the third-party notices (/licenses, a new tab), the source link (or "Not public yet") and the
 * security contact as text. Loader while it loads; an error with Retry if it can't.
 */
@customElement('hud-settings-about')
export class HudSettingsAbout extends LitElement {
  @state() private about: About | null = null;
  @state() private loading = false;
  @state() private error = '';
  private ctrl: AbortController | null = null;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (!this.about) void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ctrl?.abort();
  }

  private async load(): Promise<void> {
    this.ctrl?.abort();
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.loading = true;
    this.error = '';
    try {
      const about = await request<About>('GET', '/api/about', undefined, { signal: ctrl.signal });
      if (this.ctrl === ctrl) this.about = about;
    } catch (e) {
      if (isAbort(e) || this.ctrl !== ctrl) return;
      this.error = e instanceof Error && e.message ? e.message : 'Something went wrong';
    } finally {
      if (this.ctrl === ctrl) this.loading = false;
    }
  }

  private renderBody() {
    if (this.loading) return html`<hud-state kind="loading" compact heading="Loading app details…"></hud-state>`;
    if (this.error || !this.about)
      return html`<hud-error data-testid="about-error" heading="Couldn't load app details" message=${this.error} @hud-retry=${() => void this.load()}></hud-error>`;
    const a = this.about;
    return html`<dl class="about-list">
      <dt>Version</dt>
      <dd data-testid="about-version">${a.version}</dd>
      <dt>License</dt>
      <dd data-testid="about-license">${a.license}</dd>
      <dt>Notices</dt>
      <dd>
        <a data-testid="about-notices" href=${a.notices} target="_blank" rel="noopener noreferrer"
          >Third-party notices<sl-icon name="box-arrow-up-right" label="opens in a new tab"></sl-icon
        ></a>
      </dd>
      <dt>Source</dt>
      <dd data-testid="about-source">
        ${a.source
          ? html`<a data-testid="about-source-link" href=${a.source} target="_blank" rel="noopener noreferrer">${a.source.replace(/^https?:\/\//, '')}</a>`
          : html`Not public yet`}
      </dd>
      <dt>Security</dt>
      <dd data-testid="about-security">
        GitHub private vulnerability reporting<hud-info-tip label="How to report a security issue" text=${a.security}></hud-info-tip>
      </dd>
    </dl>`;
  }

  override render() {
    return html`<section class="panel" aria-labelledby="h-about" aria-busy=${this.loading ? 'true' : 'false'}>
      <h2 id="h-about">About</h2>
      ${this.renderBody()}
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-about': HudSettingsAbout;
  }
}
