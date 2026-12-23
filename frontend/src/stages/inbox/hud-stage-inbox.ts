import { css, html, nothing, type PropertyValues } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { StageElement } from '../stage-element';
import { controlStyles, panelStyles } from '../../components/styles';
import { formStyles } from '../../components/form-styles';
import { announce } from '../../lib/announce';
import { SignalController } from '../../lib/signal-controller';
import { toasts } from '../../lib/toast';
import '../../components/hud-state';
import { EMPTY } from '../../lib/empty-states';
import '../../components/hud-error';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';
import { isAbort } from '../../api';
import { outreachApi, type Reply, type SentimentView } from '../../lib/outreach-api';
import { BusyController, busyButton } from '../../components/busy-controller';
import { outreachStore } from '../../lib/outreach-store';
import { outreachStyles } from '../../components/outreach-styles';
import { ago } from '../../lib/format';
import { checkMessage, labelRows, labelVariant, netPercent, pillText, sentimentKpis } from './logic';
import '../../tutorials/hud-learn-this';
import { trackAssistantItem } from '../../lib/assistant-item';
import { tutorialSignal } from '../../tutorials/signals';
import { tutorialChip } from '../../lib/tutorial-chip';
import { onSandboxChange } from '../../lib/sandbox-events';
import '../../components/hud-info-tip';
import { appEmailsStyles } from './hud-app-emails';
import type { HudAppEmails } from './hud-app-emails';

/**
 * Inbox (p4 T2c): replies from your contacts (or on threads you started), each with its sentiment
 * label and cues, the unread count, "Check inbox now" (progress, Cancel, Retry), and the pipeline
 * sentiment: response rate, median reply time, net sentiment, by label and per application.
 * An interview reply moves the mission to Interview on the server; Resumes hears
 * `hud-applications-changed`.
 */
@customElement('hud-stage-inbox')
export class HudStageInbox extends StageElement {
  static override styles = [
    StageElement.styles,
    controlStyles,
    formStyles,
    outreachStyles,
    panelStyles,
    appEmailsStyles,
    css`
      /* Replies are the reason to visit: they come first at every width, so the reading order and
         the visual order agree (polish G4, p3-2). Side by side from 961px: even columns up to
         1279px (the KPI values keep one line), then Replies get the wider track. */
      @media (min-width: 961px) {
        .cols {
          grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        }
      }
      @media (min-width: 1280px) {
        .cols {
          grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
        }
      }
      /* Phones: a label wraps instead of running out of its panel. */
      @media (max-width: 599px) {
        .btn {
          max-width: 100%;
          white-space: normal;
          text-align: center;
        }
      }
      /* Both panel headings keep one height whatever sits in them (p3-17): counts are badges. */
      .panel-head {
        min-height: var(--ctl-sm);
      }
      .panel-title {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--sp-2);
      }
      .panel-title .tag {
        color: var(--muted);
        font-weight: var(--fw-regular);
        letter-spacing: var(--track-tight);
        text-transform: none;
      }
      h2 sl-badge {
        font-weight: var(--fw-regular);
        letter-spacing: var(--track-tight);
        text-transform: none;
      }
      .replies-hint {
        flex: 1 1 24ch;
      }
      /* p3-4: the hint and the list do not touch. */
      .list.replies {
        margin-top: var(--sp-3);
        container-type: inline-size;
      }
      .kpis {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--sp-2);
        margin: 0;
      }
      .kpi {
        min-width: 0;
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      /* p3-13: a KPI never wraps; in a narrow panel the value steps down a size instead. */
      .kpi dt,
      .kpi dd {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .kpi dt {
        color: var(--muted);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .kpi dd {
        margin: var(--sp-1) 0 0;
        font-size: var(--fs-lg);
        font-weight: var(--fw-strong);
        font-variant-numeric: tabular-nums;
      }
      .sentiment {
        container-type: inline-size;
      }
      @container (max-width: 340px) {
        .kpi dd {
          font-size: var(--fs-md);
        }
      }
      .netbar {
        position: relative;
        height: var(--sp-2);
        margin: var(--sp-4) 0 var(--sp-1);
        border-radius: var(--radius-pill);
        background: linear-gradient(90deg, rgb(var(--bad-rgb) / 0.6), var(--panel-3), rgb(var(--ok-rgb) / 0.6));
      }
      .netbar i {
        position: absolute;
        top: calc(var(--sp-1) * -1);
        left: calc(var(--pos) - 1px);
        width: 2px;
        height: var(--sp-4);
        background: var(--text);
      }
      .scale {
        display: flex;
        justify-content: space-between;
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      h3 {
        margin: var(--sp-4) 0 var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      /* Fewer than 3 replies: the labels as text, no bars (round 6 U6). */
      .labels {
        margin: 0;
      }
      .funnel {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        gap: var(--sp-2) var(--sp-3);
        align-items: center;
      }
      .funnel .sent-label {
        justify-self: center;
      }
      .fb {
        height: var(--sp-2);
        border-radius: var(--radius-pill);
        background: var(--panel-3);
        overflow: hidden;
      }
      /* p3-16: each bar in its label's tone. */
      .fb i {
        display: block;
        height: 100%;
        width: var(--w);
        background: var(--muted);
      }
      .fb i.interview,
      .fb i.positive {
        background: var(--ok);
      }
      .fb i.rejection {
        background: var(--bad);
      }
      /* p3-5: read and unread replies draw the same border box; unread colours its left edge. */
      .reply {
        border-left: 3px solid transparent;
        cursor: pointer;
        transition: background var(--dur-fast) var(--ease);
      }
      .reply:hover {
        background: var(--panel-3);
      }
      .reply.unseen {
        border-left-color: var(--accent);
      }
      /* p3-6, p3-3: the sender is the toggle, with a chevron and a hover state; a long address is
         cut with an ellipsis (the full one is in its hover tooltip; hover-only on a row, D6) and
         shown whole, wrapped, once the reply is open, for keyboard and touch (no-hidden-text
         inbox-2). */
      .reply .toggle {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-width: 0;
        font-weight: var(--fw-strong);
        text-decoration: none;
      }
      .toggle .from {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .toggle[aria-expanded='true'] .from {
        overflow: visible;
        text-align: start;
        white-space: normal;
        overflow-wrap: anywhere;
      }
      .toggle:hover .from {
        color: var(--accent);
        text-decoration: underline;
      }
      .toggle .chev {
        flex: none;
        color: var(--muted);
        transition: transform var(--dur-fast) var(--ease);
      }
      .toggle[aria-expanded='true'] .chev {
        transform: rotate(180deg);
      }
      .reply .when {
        flex: none;
        white-space: nowrap;
      }
      .snippet {
        margin: 0;
        color: var(--text);
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .more {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* p3-3: in a narrow list the subject and Open mission stack. */
      @container (max-width: 480px) {
        /* The label, New, Tutorial and the time on the first row; the sender on its own row. */
        .reply .line.head .toggle {
          order: 1;
          flex: 1 1 100%;
        }
        .reply .line.head .when {
          margin-left: auto;
        }
        .reply .line.sub {
          flex-direction: column;
          align-items: flex-start;
        }
        .reply .line.sub .grow {
          flex: none;
          width: 100%;
        }
      }
      .loading {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      @media (prefers-reduced-motion: reduce) {
        .reply,
        .toggle .chev {
          transition: none;
        }
      }
    `,
  ];

  private readonly store = new SignalController(this, outreachStore.state);
  private off: (() => void) | null = null;
  private readonly checkBusy = new BusyController(this, 'Check inbox now');

  @state() private sentiment: SentimentView | null = null;
  @state() private sentimentError = '';
  @state() private open = new Set<string>();

  private readonly onAppsChanged = () => void outreachStore.refresh();
  private offSandbox: (() => void) | null = null;
  /** The reply opened last: the assistant's selected item (add-assistant 6.4). */
  private lastOpened: string | null = null;
  private readonly assistantItem = trackAssistantItem('inbox', () => {
    // The reply opened last, else the most recently opened one still open.
    const id = this.lastOpened && this.open.has(this.lastOpened) ? this.lastOpened : [...this.open].at(-1);
    const r = id ? this.store.value.data?.replies.find((x) => x.id === id) : undefined;
    if (!r) return null;
    // Only a contact's own name: a sender's display name is theirs to choose, and a suggestion sends the label as the user's words.
    const who = this.store.value.data?.contacts.find((c) => c.id === r.contact_id)?.name ?? '';
    return { kind: 'reply', id: r.id, label: who };
  });
  /** Bumped when a tutorial sandbox turns on or off: a sentiment answer from before is dropped. */
  private gen = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute('data-testid', 'view-inbox');
    this.off = outreachStore.subscribe();
    window.addEventListener('hud-applications-changed', this.onAppsChanged);
    // A tutorial's sandbox (design D28): the store reloads; this view reloads the sentiment.
    this.offSandbox = onSandboxChange(() => {
      this.gen++;
      this.checkBusy.clear();
      this.open = new Set();
      this.sentiment = null;
      this.sentimentError = '';
      void this.loadSentiment();
    });
    void outreachStore.refresh();
    void this.loadSentiment();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
    this.offSandbox?.();
    window.removeEventListener('hud-applications-changed', this.onAppsChanged);
    this.assistantItem.off();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('route') && changed.get('route') !== undefined) {
      void outreachStore.refresh();
      void this.loadSentiment();
      void this.renderRoot.querySelector<HudAppEmails>('hud-app-emails')?.load();
    }
  }

  private async loadSentiment(): Promise<void> {
    const gen = this.gen;
    try {
      const s = await outreachApi.sentiment();
      if (gen !== this.gen) return;
      this.sentiment = s;
      this.sentimentError = '';
    } catch (e) {
      if (gen !== this.gen || isAbort(e)) return;
      this.sentimentError = e instanceof Error ? e.message : 'Something went wrong';
    }
  }

  private check(): void {
    void this.checkBusy.run(async (signal) => {
      const r = await outreachApi.checkInbox({ signal });
      const msg = checkMessage(r);
      toasts.show({ message: msg, variant: r.new ? 'ok' : 'info', key: 'inbox-check' });
      announce(msg);
      await Promise.all([outreachStore.refresh(), this.loadSentiment()]);
      if (r.new) outreachStore.applicationsChanged();
      await this.updateComplete;
      tutorialSignal('inbox:checked');
    });
  }

  /** A click anywhere on a reply (or Enter/Space on its toggle) opens it and marks it seen. */
  private onReply(r: Reply, e: Event): void {
    if ((e.target as Element).closest('a')) return;
    const open = new Set(this.open);
    if (open.has(r.id)) open.delete(r.id);
    else open.add(r.id);
    this.open = open;
    const opened = open.has(r.id);
    if (opened) this.lastOpened = r.id;
    this.assistantItem.sync();
    if (!r.seen) {
      void outreachApi
        .markSeen(r.id)
        .then(() => outreachStore.refresh())
        .then(() => this.updateComplete)
        .then(() => {
          if (opened) tutorialSignal('inbox:seen');
        })
        .catch(() => {
          /* the reply stays "new"; the next refresh shows the server's state */
        });
    } else if (opened) {
      void this.updateComplete.then(() => tutorialSignal('inbox:seen'));
    }
  }

  private renderReply(r: Reply) {
    const app = this.store.value.apps.find((a) => a.id === r.app_id);
    const open = this.open.has(r.id);
    const s = r.sentiment;
    return html`<article class="item reply ${r.seen ? '' : 'unseen'}" data-reply-id=${r.id} ?data-tutorial-result=${open} @click=${(e: Event) => this.onReply(r, e)}>
      <div class="line head">
        <sl-badge class="sent-label ${s.label}" variant=${labelVariant(s.label)} pill>${pillText(s.label)}</sl-badge>
        <sl-tooltip trigger="hover" content=${r.from} hoist>
          <button type="button" class="linkish toggle grow" data-tutorial="inbox-reply" aria-expanded=${open ? 'true' : 'false'} aria-controls="more-${r.id}">
            <span class="from">${r.from}</span><sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
        ${r.seen ? nothing : html`<sl-badge variant="primary" pill data-testid="reply-new">New</sl-badge>`}
        ${tutorialChip(r, 'reply')}
        <span class="muted when">${ago(r.received_ms)}</span>
      </div>
      <div class="line sub">
        <span class="grow muted">${r.subject}${app ? ` · ${app.job}` : ''}</span>
        ${app && !r.tutorial ? html`<a class="btn sm" href="#/resumes/${encodeURIComponent(app.id)}"><sl-icon name="arrow-right" aria-hidden="true"></sl-icon>Open mission</a>` : nothing}
      </div>
      <p class="snippet">${r.snippet}</p>
      <p class="more" id="more-${r.id}" ?hidden=${!open}>
        Sentiment cues: ${s.cues.length ? s.cues.join(', ') : 'none'} (score ${s.score >= 0 ? '+' : ''}${s.score.toFixed(2)}).
      </p>
    </article>`;
  }

  private renderReplies() {
    const data = this.store.value.data!;
    const st = data.settings;
    const list = data.replies;
    const meta = [st.last_check_ms ? `checked ${ago(st.last_check_ms)}` : 'not checked yet', st.last_error ? `last check failed: ${st.last_error}` : ''].filter(Boolean).join(' · ');
    return html`<section class="panel" aria-labelledby="h-replies">
      <header class="panel-head">
        <h2 class="panel-title" id="h-replies">
          Replies <span class="tag">${meta}</span>
          ${data.unseen_replies ? html`<sl-badge variant="primary" pill data-testid="inbox-unread">${data.unseen_replies} unread</sl-badge>` : nothing}
        </h2>
      </header>
      <div class="actions top">
        ${busyButton(this.checkBusy, {
          testid: 'inbox-check',
          label: 'Check inbox now',
          busyLabel: 'Checking…',
          // Without Gmail, Connect Gmail is the one primary (desktop-first-run D9).
          variant: st.configured ? 'primary' : 'secondary',
          icon: 'arrow-clockwise',
          cancellable: true,
          disabled: !st.configured,
          title: st.configured ? 'Check Gmail for replies now' : 'Connect Gmail first (Settings → Connections)',
          onRun: () => this.check(),
        })}
        <span class="hint replies-hint" data-testid="replies-hint"
          >Only replies from your contacts are shown.<hud-info-tip
            label="About replies"
            text="Only replies from your contacts (or on threads you started) are shown. Gmail is checked every 5 minutes while the app is running."
          ></hud-info-tip
        ></span>
      </div>
      <div class="list replies" data-testid="replies">
        ${list.length
          ? list.map((r) => this.renderReply(r))
          : st.configured
            ? html`<hud-state class="empty-row" compact message="No replies yet. Replies to the emails you send show up here with their mood.">
                <a slot="action" class="btn sm" href="#outreach"><sl-icon name="send" aria-hidden="true"></sl-icon>Go to Outreach</a>
              </hud-state>`
            : html`<hud-state data-testid="inbox-connect" heading=${EMPTY.inbox.heading} message=${EMPTY.inbox.message}>
                <a slot="action" class="btn primary connect" href=${EMPTY.inbox.href}><sl-icon name="plug" aria-hidden="true"></sl-icon>${EMPTY.inbox.cta}</a>
              </hud-state>`}
      </div>
    </section>`;
  }

  private renderSentiment() {
    const s = this.sentiment;
    let body;
    if (!s) {
      body = this.sentimentError
        ? html`<hud-error variant="banner" no-dismiss heading="Couldn't load sentiment" message=${this.sentimentError} @hud-retry=${() => void this.loadSentiment()}></hud-error>`
        : html`<p class="loading" role="status"><span class="spin" aria-hidden="true"></span>Loading sentiment…</p>`;
    } else if (!s.summary.contacted) {
      body = html`<hud-state class="empty-row" compact message="Send a few emails to see response rate and sentiment.">
        <a slot="action" class="btn sm connect" href="#outreach"><sl-icon name="send" aria-hidden="true"></sl-icon>Go to Outreach</a>
      </hud-state>`;
    } else {
      const sum = s.summary;
      const pos = netPercent(sum.net_sentiment);
      const rows = labelRows(sum.by_label, sum.replied);
      const bars = rows.some((r) => r.bar != null);
      body = html`<dl class="kpis">
          ${sentimentKpis(sum).map((k) => html`<div class="kpi"><dt>${k.k}</dt><dd>${k.v}</dd></div>`)}
        </dl>
        <div class="netbar" role="img" aria-label="Net sentiment ${sentimentKpis(sum)[3]!.v} on a scale from -1 (negative) to +1 (positive)"><i data-pct=${pos} data-var="--pos"></i></div>
        <div class="scale" aria-hidden="true"><span>negative</span><span>positive</span></div>
        <h3>By label</h3>
        ${bars
          ? html`<div class="funnel">
              ${rows.map(
                (r) => html`<sl-badge class="sent-label ${r.label}" variant=${labelVariant(r.label)} pill>${pillText(r.label)}</sl-badge>
                  <span class="fb" aria-hidden="true"><i class=${r.label} data-pct=${r.bar ?? 0} data-var="--w"></i></span>
                  <span>${r.n}</span>`,
              )}
            </div>`
          : html`<p class="labels" data-testid="label-text">
              ${rows.map((r, i) => html`${i ? ' · ' : ''}<span class="sent-label-text ${r.label}">${r.text}</span>`)}
            </p>`}
        <h3>Per application</h3>
        <div class="list">
          ${s.apps.map(
            (a) => html`<div class="item">
              <div class="line">
                <span class="grow">${a.job || a.app_id}</span>
                ${a.label ? html`<sl-badge class="sent-label ${a.label}" variant=${labelVariant(a.label)} pill>${pillText(a.label)}</sl-badge>` : html`<span class="muted">no reply yet</span>`}
              </div>
              ${a.snippet ? html`<div class="muted">${a.snippet}</div>` : nothing}
            </div>`,
          )}
        </div>`;
    }
    return html`<section class="panel" aria-labelledby="h-sentiment">
      <header class="panel-head"><h2 class="panel-title" id="h-sentiment">Pipeline sentiment</h2></header>
      <div class="sentiment" data-testid="sentiment-summary" data-tutorial="inbox-sentiment">${body}</div>
    </section>`;
  }

  /**
   * Bar positions go through the CSSOM (style.setProperty), never a style attribute: the strict
   * CSP (style-src 'self') blocks inline style attributes, including Lit's styleMap first render.
   */
  protected override updated(): void {
    for (const el of this.renderRoot.querySelectorAll<HTMLElement>('[data-pct]')) el.style.setProperty(el.dataset.var ?? '--w', `${el.dataset.pct}%`);
  }

  /**
   * One stable outer template: the heading, Learn this and the nudge are never re-created when the
   * body switches between loading, error and content (a tutorial's sandbox reloads the data), so
   * focus can return to Learn this when a tutorial ends.
   */
  override render() {
    return html`<div class="stage-head"><h1 tabindex="-1">Inbox</h1><hud-learn-this area="inbox"></hud-learn-this></div>
      <hud-tutorial-nudge area="inbox"></hud-tutorial-nudge>
      ${this.renderBody()}`;
  }

  private renderBody() {
    const st = this.store.value;
    if (!st.data) {
      if (st.error) return html`<hud-error variant="block" heading="Couldn't load the inbox" message=${st.error.message} @hud-retry=${() => void outreachStore.refresh()}></hud-error>`;
      return html`<hud-state kind="loading" heading="Loading the inbox…"></hud-state>`;
    }
    return html`
      ${st.error
        ? html`<hud-error class="refresh-error" variant="banner" heading="Couldn't refresh the inbox" message=${st.error.message} note="Showing what was loaded before." @hud-retry=${() => void outreachStore.refresh()}></hud-error>`
        : nothing}
      <div class="cols">
        <div class="col">${this.renderReplies()}<hud-app-emails></hud-app-emails></div>
        <div class="col">${this.renderSentiment()}</div>
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-stage-inbox': HudStageInbox;
  }
}
