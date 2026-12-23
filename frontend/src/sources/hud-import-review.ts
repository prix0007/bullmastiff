import { LitElement, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Proposal, SourcesInput } from '../api';
import { announce } from '../lib/announce';
import { SECTION_LABELS, conflictsFor, groupBySection, hasNew, projectFields, proposalLabel, roleNames, roleTitle, rolesWithoutBullets, toggleSwap, toggleTick, type ReviewGroup } from './import-model';
import { breakable, isTemplateValue } from './basics-model';
import { adoptSourcesStyles } from './styles';
import '@shoelace-style/shoelace/dist/components/checkbox/checkbox.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** A value with break chances after @ / . (w2-2): emails and URLs wrap between their parts. */
const wrapped = (text: string) => breakable(text).map((p) => (p === null ? html`<wbr />` : p));

export const ROLE_NEEDS_BULLET = 'Tick at least one bullet, or untick this role.';
export const PROJECT_NEEDS_BULLET = 'Tick at least one bullet, or untick this project.';

/** The server's note naming the sections it did not import (resume_import.rs). */
const NOT_IMPORTED = 'Not imported (your profile has no place for them): ';

/** A bullet's excerpt starts with its mark ("• "): shown, but not read out. */
const BULLET_MARK = /^(?:[•●○▪▫■□◦‣∙·*–—►▸➢➤✓✔◆♦❖\uf0b7-]|\d{1,2}[.)]) /u;

let seq = 0;

/**
 * The review of an imported resume (D14). Every proposal is text that is in the file, word for
 * word: each shows the excerpt it came from (`<mark>` on the value), linked to its checkbox through
 * `aria-describedby`. One fieldset per section, with Select all. Items already in the profile are
 * collapsed and have no checkbox. Typed values win: a proposal for something the user typed is shown
 * unticked and disabled. Roles need at least one bullet (`checkRoles()`).
 *
 * A role whose title and company could not be told apart (`check: 'title_or_company'`) says so,
 * names both, and has a Swap title and company toggle; the swap is the parent's to send.
 *
 * Fires `hud-ticks-change` { ticked } (bubbling, composed) when the ticks change, and
 * `hud-swap-change` { swapped } when a role's title and company are swapped.
 */
@customElement('hud-import-review')
export class HudImportReview extends LitElement {
  @property({ attribute: false }) proposals: Proposal[] = [];
  @property({ attribute: false }) ticked: ReadonlySet<string> = new Set();
  /** The typed details and links (wizard steps 1 and 2) that win over proposals. */
  @property({ attribute: false }) typed: SourcesInput | undefined = undefined;
  @property({ attribute: false }) notes: string[] = [];
  /** Role ids whose title and company the user swapped. */
  @property({ attribute: false }) swapped: ReadonlySet<string> = new Set();
  /** Entries the server read but left out (not word for word, refused by the guard, no name). */
  @property({ type: Number }) dropped = 0;
  @property({ type: Boolean }) disabled = false;
  @state() private roleErrors: ReadonlySet<string> = new Set();
  private readonly uid = `ir${++seq}`;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSourcesStyles(this);
  }

  /**
   * Whether every ticked new role has a ticked bullet. If not, the error shows on each such role,
   * the first one is focused, and false is returned (the caller sends nothing; D14).
   */
  checkRoles(): boolean {
    const bad = rolesWithoutBullets(this.proposals, this.ticked);
    this.roleErrors = new Set(bad);
    if (!bad.length) return true;
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(`#${this.uid}-role-${CSS.escape(bad[0]!)}`)?.focus());
    return false;
  }

  /** Show the server's role_without_bullets on its role (field = the role id). */
  showRoleError(id: string): void {
    this.roleErrors = new Set([id]);
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(`#${this.uid}-role-${CSS.escape(id)}`)?.focus());
  }

  private set(next: Set<string>, message: string): void {
    this.ticked = next;
    // A role error goes away once its role has a bullet or is unticked.
    if (this.roleErrors.size) this.roleErrors = new Set(rolesWithoutBullets(this.proposals, next).filter((id) => this.roleErrors.has(id)));
    if (message) announce(message);
    this.dispatchEvent(new CustomEvent('hud-ticks-change', { detail: { ticked: next }, bubbles: true, composed: true }));
  }

  private swap(p: Proposal): void {
    const next = toggleSwap(this.swapped, p.id);
    this.swapped = next;
    const names = roleNames(p, next);
    if (names) announce(`Swapped: the title is now ${names.title || '(none)'}, the company ${names.company || '(none)'}.`);
    this.dispatchEvent(new CustomEvent('hud-swap-change', { detail: { swapped: next }, bubbles: true, composed: true }));
  }

  /** "Check: is this the title or the company?" with both values and the swap toggle. */
  private check(p: Proposal): TemplateResult | typeof nothing {
    const names = p.check === 'title_or_company' ? roleNames(p, this.swapped) : null;
    if (!names) return nothing;
    const on = this.swapped.has(p.id);
    return html`<div class="ir-check-note" id="${this.uid}-chk-${p.id}" data-testid="import-check-note-${p.id}">
      <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
      <span
        ><strong>Check: is this the title or the company?</strong> Title: ${names.title || '(none)'}. Company: ${names.company || '(none)'}.</span
      >
      ${names.title && names.company
        ? html`<button
        type="button"
        class="btn sm ir-swap"
        data-testid="import-swap-${p.id}"
        aria-pressed=${on ? 'true' : 'false'}
        ?disabled=${this.disabled}
        @click=${() => this.swap(p)}
      >
        Swap title and company
      </button>`
        : nothing}
    </div>`;
  }

  private toggle(id: string, on: boolean): void {
    const r = toggleTick(this.proposals, this.ticked, id, on);
    this.set(r.ticked, r.message);
  }

  private selectable(g: ReviewGroup, conflicts: Map<string, 1 | 2>): string[] {
    return g.items.flatMap((i) => [i.proposal, ...i.bullets]).filter((p) => p.status !== 'same' && !conflicts.has(p.id)).map((p) => p.id);
  }

  private selectAll(g: ReviewGroup, on: boolean, conflicts: Map<string, 1 | 2>): void {
    const next = new Set(this.ticked);
    for (const id of this.selectable(g, conflicts)) {
      if (on) next.add(id);
      else next.delete(id);
    }
    this.set(next, on ? `Ticked every ${SECTION_LABELS[g.section].toLowerCase()} entry.` : `Unticked every ${SECTION_LABELS[g.section].toLowerCase()} entry.`);
  }

  private excerpt(p: Proposal, first: boolean): TemplateResult {
    const [a, b] = p.match;
    const ok = a >= 0 && b > a && b <= p.excerpt.length;
    // A bullet's mark is shown but not read out (it sits before the value).
    const markLen = p.field === 'bullet' ? (BULLET_MARK.exec(p.excerpt)?.[0].length ?? 0) : 0;
    const lead = ok && markLen <= a ? markLen : 0;
    const mark = lead ? html`<span aria-hidden="true">${p.excerpt.slice(0, lead)}</span>` : nothing;
    return html`<blockquote class="ir-excerpt" id="${this.uid}-ex-${p.id}" data-testid="import-excerpt-${p.id}" data-tutorial=${first ? 'import-excerpt' : nothing}>
      <span class="sr-only">From your resume: </span>${ok ? html`${mark}${p.excerpt.slice(lead, a)}<mark>${p.excerpt.slice(a, b)}</mark>${p.excerpt.slice(b)}` : p.excerpt}
    </blockquote>`;
  }

  /** "Replaces: …" names a value the profile really has; the blank profile's stand-ins are not worth naming (w2-3). */
  private replaces(p: Proposal): boolean {
    return p.status === 'replaces' && !!p.current && !isTemplateValue(p.current);
  }

  private item(p: Proposal, conflicts: Map<string, 1 | 2>, anchors: { excerpt: boolean; role: boolean; bullet: boolean }, nested: TemplateResult | typeof nothing = nothing): TemplateResult {
    const step = conflicts.get(p.id);
    const disabled = this.disabled || !!step || p.status === 'same';
    const checked = !step && this.ticked.has(p.id);
    const roleErr = (p.field === 'role' || p.field === 'project') && this.roleErrors.has(p.id);
    const errId = `${this.uid}-role-${p.id}`;
    const flagged = p.field === 'role' && p.check === 'title_or_company';
    const link = projectFields(p)?.link;
    const described = [`${this.uid}-ex-${p.id}`, flagged ? `${this.uid}-chk-${p.id}` : '', link ? `${this.uid}-link-${p.id}` : '', step ? `${this.uid}-typed-${p.id}` : '', this.replaces(p) ? `${this.uid}-rep-${p.id}` : '', roleErr ? errId : '']
      .filter(Boolean)
      .join(' ');
    const anchor = p.field === 'role' && anchors.role ? 'import-check-role' : p.field === 'bullet' && anchors.bullet ? 'import-check-bullet' : undefined;
    return html`<li class="ir-item ${p.field === 'bullet' ? 'bullet' : ''} ${step ? 'typed' : ''}" data-testid="import-item" data-id=${p.id}>
      <div class="ir-main">
        <label class="ir-check">
          <input
            type="checkbox"
            class="check"
            data-testid="import-check-${p.id}"
            data-tutorial=${anchor ?? nothing}
            .checked=${checked}
            ?disabled=${disabled}
            aria-describedby=${described}
            aria-invalid=${roleErr ? 'true' : nothing}
            @change=${(e: Event) => this.toggle(p.id, (e.target as HTMLInputElement).checked)}
          />
          <span class="ir-value">${wrapped(proposalLabel(p, this.swapped))}</span>
        </label>
        ${flagged ? this.check(p) : nothing}
        ${link ? html`<div class="ir-note" id="${this.uid}-link-${p.id}" data-testid="import-project-link-${p.id}">Link: ${wrapped(link)}</div>` : nothing}
        ${this.replaces(p) ? html`<div class="ir-note" id="${this.uid}-rep-${p.id}">Replaces: ${wrapped(p.current!)}</div>` : nothing}
        ${p.status === 'merges' ? html`<div class="ir-note">Adds the missing items to your ${p.fields && 'category' in p.fields ? p.fields.category : ''} group.</div>` : nothing}
        ${step ? html`<div class="ir-note" id="${this.uid}-typed-${p.id}">You typed this in step ${step}</div>` : nothing}
        ${roleErr ? html`<div class="field-error" id=${errId} tabindex="-1" role="alert" data-testid="import-role-error">${p.field === 'project' ? PROJECT_NEEDS_BULLET : ROLE_NEEDS_BULLET}</div>` : nothing}
      </div>
      ${this.excerpt(p, anchors.excerpt)} ${nested}
    </li>`;
  }

  private group(g: ReviewGroup, conflicts: Map<string, 1 | 2>, firstExcerpt: { used: boolean }): TemplateResult {
    const label = SECTION_LABELS[g.section];
    const found = g.items.length + g.same.filter((p) => p.field !== 'bullet').length;
    const ids = this.selectable(g, conflicts);
    // q7-7: rows typed in the wizard are not part of Select all; its label says how many are left out.
    const typed = g.items.flatMap((i) => [i.proposal, ...i.bullets]).filter((p) => conflicts.has(p.id)).length;
    const on = ids.filter((id) => this.ticked.has(id)).length;
    let roleAnchor = true;
    const items = g.items.map((it) => {
      const excerptAnchor = !firstExcerpt.used;
      firstExcerpt.used = true;
      const isRole = it.proposal.field === 'role';
      const nested = it.bullets.length
        ? html`<ul class="ir-bullets" aria-label="Bullets for ${roleTitle(it.proposal, this.swapped)}">
            ${it.bullets.map((b, j) => this.item(b, conflicts, { excerpt: false, role: false, bullet: roleAnchor && j === 0 }))}
          </ul>`
        : nothing;
      const out = this.item(it.proposal, conflicts, { excerpt: excerptAnchor, role: isRole && roleAnchor, bullet: false }, nested);
      if (isRole) roleAnchor = false;
      return out;
    });
    const sameRoots = g.same.filter((p) => p.field !== 'bullet');
    return html`<fieldset class="ir-section" data-testid="import-section-${g.section}">
      <legend>${label} (${found} found)</legend>
      ${ids.length > 1
        ? html`<sl-checkbox
            class="ir-all"
            data-testid="import-all-${g.section}"
            .checked=${on === ids.length}
            .indeterminate=${on > 0 && on < ids.length}
            ?disabled=${this.disabled}
            @sl-change=${(e: Event) => this.selectAll(g, (e.target as HTMLInputElement).checked, conflicts)}
            >Select all ${label.toLowerCase()}${typed ? html`<span class="ir-all-note"> (except ${typed} you typed)</span>` : nothing}</sl-checkbox
          >`
        : nothing}
      ${items.length ? html`<ul class="ir-list">${items}</ul>` : nothing}
      ${sameRoots.length
        ? html`<details class="disclosure ir-same">
            <summary>${sameRoots.length} already in your profile</summary>
            <ul>
              ${g.same.map((p) => html`<li class=${p.field === 'bullet' ? 'bullet' : ''}>${wrapped(proposalLabel(p, this.swapped))}</li>`)}
            </ul>
          </details>`
        : nothing}
    </fieldset>`;
  }

  override render() {
    const conflicts = conflictsFor(this.proposals, this.typed);
    const groups = groupBySection(this.proposals);
    const firstExcerpt = { used: false };
    const notImported = this.notes.find((n) => n.startsWith(NOT_IMPORTED));
    const notes = this.notes.filter((n) => n !== notImported);
    return html`<div class="ir">
      ${notImported
        ? html`<div class="ir-callout info" role="note" data-testid="import-not-imported">
            <sl-icon name="info-circle" aria-hidden="true"></sl-icon>
            <p><strong>Not imported</strong> ${notImported.slice(NOT_IMPORTED.length).replace(/\.$/, '')}. Your profile has no place for these sections; add these yourself in Settings → Profile if you need them.</p>
          </div>`
        : nothing}
      ${notes.length
        ? html`<ul class="ir-notes" data-testid="import-notes">
            ${notes.map((n) => html`<li>${n}</li>`)}
          </ul>`
        : nothing}
      ${this.dropped > 0
        ? html`<p class="ir-dropped" data-testid="import-dropped">
            ${this.dropped === 1 ? '1 entry from the file was' : `${this.dropped} entries from the file were`} left out: we only propose text we can match word for word and
            check. Add anything missing yourself in Settings → Profile.
          </p>`
        : nothing}
      ${groups.length && !hasNew(this.proposals)
        ? html`<p class="ir-nothing" data-testid="import-nothing-new" role="status">
            <sl-icon name="check2" aria-hidden="true"></sl-icon>Nothing new: everything in this file is already in your profile.
          </p>`
        : nothing}
      ${groups.length ? groups.map((g) => this.group(g, conflicts, firstExcerpt)) : html`<p class="ir-empty" data-testid="import-empty">Nothing in this file matched a section we read (details, headline, summary, links, roles, projects, education, skills, certifications).</p>`}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-import-review': HudImportReview;
  }
}
