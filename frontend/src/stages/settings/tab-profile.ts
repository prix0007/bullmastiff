import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, isAbort } from '../../api';
import { announce } from '../../lib/announce';
import { toasts } from '../../lib/toast';
import { boldParts } from '../../lib/format';
import '../../components/hud-confirm-delete';
import '../../components/hud-state';
import '../../components/hud-error';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';
import { SignalController } from '../../lib/signal-controller';
import { onSandboxChange } from '../../lib/sandbox-events';
import { sandbox } from '../../tutorials/sandbox';
import { tutorialSignal } from '../../tutorials/signals';
import './profile-sources';
import '../../components/hud-chip';
import { isTemplateValue } from '../../sources/basics-model';
import { assistantContext, setAssistantItem } from '../../lib/assistant-context';
import { gotoMissing, pendingGoto, takeGoto, type GotoTarget } from '../../lib/goto';
import { ASSISTANT_CHANGED, ASSISTANT_GOTO } from '../../components/hud-assistant';
import { markOnly } from '../../lib/assistant-unsaved';
import { ASSISTANT_SHORTCUT_LABEL } from '../../lib/keys';
import '../../components/hud-info-tip';

/** How long Go to item outlines the item (D13). */
export const IMPROVE_FLASH_MS = 2000;

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The blank profile's other stand-in (tests/fixtures/sources/blank-profile.toml), next to basics-model's. */
const TEMPLATE_LINES = new Set(['a short summary about you.']);
/** A line still holding the blank profile's stand-in text: shown as a placeholder, edited from empty (q5-4). */
export const isTemplateLine = (t: string): boolean => isTemplateValue(t) || TEMPLATE_LINES.has(t.trim().replace(/\s+/g, ' ').toLowerCase());

interface Line {
  id: string;
  text: string;
}
interface Bullet extends Line {
  pin: boolean;
  boost: number;
}
/** profile-entry-add-delete: whole entries carry their id (`role/R`, `edu/E`, `proj/P`) and their dates split. */
interface Dated {
  id: string;
  index: number;
  dates: string;
  start: string;
  end: string;
}
interface RoleEntry extends Dated {
  title: string;
  company: string;
  location: string;
  max_bullets: number;
  bullets: Bullet[];
}
interface EduEntry extends Dated {
  school: string;
  degree: string;
  location: string;
}
interface ProjectEntry extends Dated {
  name: string;
  stack: string;
  bullets: Line[];
}
interface ProfileDoc {
  headlines: Line[];
  summaries: Line[];
  skills: Array<Line & { category: string }>;
  experience: RoleEntry[];
  projects: ProjectEntry[];
  /** Older demo docs have none. */
  education?: EduEntry[];
  can_undo: boolean;
}

type Op = { op: string; id?: string; text?: string; [k: string]: unknown };

/** profile-add-delete: the top sections that add and delete items. */
type SectionKind = 'headline' | 'summary' | 'skills';
const SECTION: Record<SectionKind, { word: string; prefix: string; op: string; doc: 'headlines' | 'summaries' | 'skills' }> = {
  headline: { word: 'headline', prefix: 'headline', op: 'add_headline', doc: 'headlines' },
  summary: { word: 'summary', prefix: 'summary', op: 'add_summary', doc: 'summaries' },
  skills: { word: 'skills group', prefix: 'skillgroup', op: 'add_skill_group', doc: 'skills' },
};

/** profile-entry-add-delete: the sections of whole entries (a role, an education entry, a project). */
export type EntryKind = 'role' | 'edu' | 'project';
interface EntryField {
  key: string;
  label: string;
  required?: string;
  placeholder?: string;
  /** A textarea (the optional first bullet; on Add only). */
  long?: boolean;
}
const DATE_FIELDS: EntryField[] = [
  { key: 'start', label: 'Start', placeholder: 'e.g. May 2021' },
  { key: 'end', label: 'End', placeholder: 'e.g. June 2023' },
];
const ENTRY: Record<EntryKind, { word: string; prefix: string; doc: 'experience' | 'education' | 'projects'; add: string; set: string; datesOptional: boolean; fields: EntryField[] }> = {
  role: {
    word: 'role',
    prefix: 'role',
    doc: 'experience',
    add: 'add_role',
    set: 'set_role',
    datesOptional: false,
    fields: [
      { key: 'title', label: 'Title', required: 'Write the job title.', placeholder: 'e.g. Data Analyst' },
      { key: 'company', label: 'Company', required: 'Write the company.', placeholder: 'e.g. Example Analytics' },
      { key: 'location', label: 'Location (optional)', placeholder: 'e.g. Remote' },
      ...DATE_FIELDS,
      { key: 'bullet', label: 'First bullet (optional)', placeholder: 'What you did, with a result if you have one', long: true },
    ],
  },
  edu: {
    word: 'education entry',
    prefix: 'edu',
    doc: 'education',
    add: 'add_education',
    set: 'set_education',
    datesOptional: false,
    fields: [
      { key: 'school', label: 'School', required: 'Write the school.', placeholder: 'e.g. Sample State University' },
      { key: 'degree', label: 'Degree', required: 'Write the degree.', placeholder: 'e.g. B.S. in Statistics' },
      { key: 'location', label: 'Location (optional)', placeholder: 'e.g. Springfield, Illinois' },
      ...DATE_FIELDS,
    ],
  },
  project: {
    word: 'project',
    prefix: 'proj',
    doc: 'projects',
    add: 'add_project',
    set: 'set_project',
    datesOptional: true,
    fields: [
      { key: 'name', label: 'Name', required: 'Write the project name.', placeholder: 'e.g. Recipe Finder' },
      { key: 'stack', label: 'Stack (optional)', placeholder: 'e.g. Python, SQLite' },
      { key: 'start', label: 'Start (optional)', placeholder: 'e.g. 2023' },
      { key: 'end', label: 'End (optional)', placeholder: 'e.g. 2024' },
      { key: 'bullet', label: 'First bullet (optional)', placeholder: 'What it does, with a result if you have one', long: true },
    ],
  },
};
/** A date the server takes (dates print into the resume as they are). */
const PLAIN_DATE = /^(?!.*--)[A-Za-z0-9\u00C0-\u024F .,/'-]{0,40}$/;

/** The heading an entry shows, and Go to item matches ("title · company", "degree · school", the name). */
export function entryHeading(kind: EntryKind, e: RoleEntry | EduEntry | ProjectEntry): string {
  if (kind === 'role') return `${(e as RoleEntry).title} · ${(e as RoleEntry).company}`;
  if (kind === 'edu') return `${(e as EduEntry).degree} · ${(e as EduEntry).school}`;
  return (e as ProjectEntry).name;
}

/** Unsaved edits per line id, kept while the tab (and the page) lives. */
const drafts = new Map<string, string>();

/**
 * Settings → Profile: the profile every resume is built from (data/profile.toml, comments kept,
 * every change backed up). Edit any line everywhere, pin and prioritise bullets, move or delete
 * them (the one two-step delete, audit R5), add bullets, undo the last change, rebuild all.
 * Profile **bold** renders as bold text, never as markup.
 */
@customElement('hud-settings-profile')
export class HudSettingsProfile extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private doc: ProfileDoc | null = null;
  @state() private loadError = '';
  @state() private busy = false;
  /** How many resumes are stale (GET /api/applications/build-state); null while unknown or on a failure (final-lows 8). */
  @state() private staleCount: number | null = null;
  @state() private opError: { message: string; retry: () => void } | null = null;
  @state() private editing = new Set<string>();
  /** The item Go to item outlines for 2 s. */
  @state() private flash: string | null = null;
  /** The item last focused or clicked: the assistant's context while Profile is open. */
  @state() private selected: string | null = null;
  private flashTimer: ReturnType<typeof setTimeout> | null = null;
  @state() private adding: number | null = null;
  /** profile-add-delete: the section whose Add form is open, and what is typed in it. */
  @state() private addingSection: SectionKind | null = null;
  private sectionText = '';
  private sectionCategory = '';
  /** profile-entry-add-delete: the open entry form (Add when `id` is null, else Edit of that entry). */
  @state() private entryForm: { kind: EntryKind; id: string | null; heading?: string } | null = null;
  private entryDraft: Record<string, string> = {};
  @state() private entryPresent = false;
  /** Inline errors of the entry form, per field. */
  @state() private entryErr: Record<string, string> = {};
  /** The project whose Add bullet form is open, and its text. */
  @state() private addingProject: number | null = null;
  private projText = '';
  /** Inline "can't be empty" per line id (or `add-<role>` for a new bullet): nothing is sent (polish G7, p5-4). */
  @state() private emptyErr = new Set<string>();
  private addText = '';
  private readonly tutorial = new SignalController(this, sandbox.active);
  private offSandbox: (() => void) | null = null;
  private keptAside: { drafts: Map<string, string>; editing: Set<string> } | null = null;

  override createRenderRoot() {
    return this;
  }

  /** The assistant's context moved off the selected line (cleared, or another item): drop the bar. */
  private offContext: (() => void) | null = null;
  private offGoto: (() => void) | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.offGoto = pendingGoto.subscribe(() => this.takePendingGoto());
    this.offContext = assistantContext.subscribe((c) => {
      if (this.selected && !(c.item?.kind === 'profile_item' && c.item.id === this.selected)) this.selected = null;
    });
    window.addEventListener(ASSISTANT_CHANGED, this.onAssistantChanged);
    window.addEventListener(ASSISTANT_GOTO, this.onGoto);
    // A tutorial's sandbox turned on or off (design D28): the demo profile replaces yours while it
    // is on, and yours comes back when it turns off. Unsaved edits of the other side are dropped.
    this.offSandbox = onSandboxChange((on) => {
      // Your unsaved edits are kept aside while the demo profile shows, and come back after.
      if (on) {
        if (!this.keptAside) this.keptAside = { drafts: new Map(drafts), editing: new Set(this.editing) };
        drafts.clear();
        this.editing = new Set();
      } else {
        drafts.clear();
        const kept = this.keptAside;
        this.keptAside = null;
        for (const [k, v] of kept?.drafts ?? []) drafts.set(k, v);
        this.editing = new Set(kept?.editing ?? []);
      }
      this.adding = null;
      this.entryForm = null;
      this.addingProject = null;
      this.opError = null;
      this.doc = null;
      if (this.active) void this.load();
    });
  }

  /** Go to item from an assistant card (add-assistant 7.2): scroll to it, outline it for 2 s, focus its Edit button. */
  /** Go to item (lib/goto): when this tab shows with its data in, it takes a pending profile line. */
  private readonly onGoto = () => this.takePendingGoto();

  private takePendingGoto(): void {
    if (!this.active || !this.doc) return;
    const t = takeGoto(['profile_item']);
    if (!t) return;
    const id = this.resolveLine(t);
    if (id) void this.focusItem(id);
    else gotoMissing();
  }

  /**
   * The line a goto means. Ids are positions, so an earlier accept may have moved it: the hinted id
   * counts only while it still reads the text; else the line of that section with that text (a
   * skills group: its skills, else its category).
   */
  private resolveLine(t: GotoTarget): string | null {
    const d = this.doc;
    if (!d) return null;
    const norm = (x: string | null | undefined) => (x ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    // profile-entry-add-delete: a whole role, education entry or project, by its heading.
    if (t.section === 'role' || t.section === 'edu' || t.section === 'project') {
      const kind = t.section as EntryKind;
      const list = (d[ENTRY[kind].doc] ?? []) as Array<RoleEntry | EduEntry | ProjectEntry>;
      const want = norm(t.text);
      const hinted = t.id ? list.find((e) => e.id === t.id) : undefined;
      if (hinted && (!want || norm(entryHeading(kind, hinted)) === want)) return hinted.id;
      return list.find((e) => want && norm(entryHeading(kind, e)) === want)?.id ?? null;
    }
    const lines: Array<{ id: string; text: string; category?: string }> = [
      ...d.headlines,
      ...d.summaries,
      ...d.skills,
      ...d.experience.flatMap((r) => r.bullets),
      ...d.projects.flatMap((p) => p.bullets),
    ];
    // The server resolved the line's id on the profile as it is now (harden-assistant H5): trust it.
    if (t.resolved) return t.id && lines.some((l) => l.id === t.id) ? t.id : null;
    const inSection = lines.filter((l) => !t.section || l.id.startsWith(`${t.section}/`));
    const want = norm(t.text);
    if (t.id) {
      const hinted = inSection.find((l) => l.id === t.id);
      if (hinted && (!want || norm(hinted.text) === want)) return hinted.id;
    }
    return inSection.find((l) => want && norm(l.text) === want)?.id ?? (t.category ? inSection.find((l) => norm(l.category) === norm(t.category))?.id : undefined) ?? null;
  }

  private async focusItem(ref: string): Promise<void> {
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flash = ref;
    this.flashTimer = setTimeout(() => {
      this.flash = null;
      this.flashTimer = null;
    }, IMPROVE_FLASH_MS);
    await this.updateComplete;
    const entry = this.querySelector<HTMLElement>(`.pentry[data-id="${CSS.escape(ref)}"]`);
    const item = entry ?? this.querySelector<HTMLElement>(`.pitem[data-id="${CSS.escape(ref)}"]`);
    item?.scrollIntoView?.({ block: 'center' });
    item?.querySelector<HTMLElement>(entry ? '[data-testid="pentry-edit"]' : '[data-testid="pitem-edit"]')?.focus({ preventScroll: true });
  }

  /** An item with an unsaved draft holds the assistant's card for it (add-assistant 6.2, 7.2). */
  private syncUnsaved(): void {
    const d = this.doc;
    const saved = new Map<string, string>();
    if (d) for (const l of [...d.headlines, ...d.summaries, ...d.skills, ...d.experience.flatMap((r) => r.bullets), ...d.projects.flatMap((p) => p.bullets)]) saved.set(l.id, l.text);
    const dirty = [...this.editing].find((id) => drafts.has(id) && drafts.get(id) !== saved.get(id)) ?? null;
    markOnly('profile_item', dirty);
  }

  protected override updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    this.syncUnsaved();
  }

  /** An assistant accept or undo changed the profile (add-assistant D10): reload. */
  private readonly onAssistantChanged = (e: Event) => {
    const areas = (e as CustomEvent<{ areas?: string[] }>).detail?.areas ?? [];
    if (!areas.includes('profile')) return;
    if (this.active) void this.load();
  };

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offContext?.();
    this.offContext = null;
    this.offGoto?.();
    this.offGoto = null;
    window.removeEventListener(ASSISTANT_CHANGED, this.onAssistantChanged);
    window.removeEventListener(ASSISTANT_GOTO, this.onGoto);
    if (this.flashTimer) clearTimeout(this.flashTimer);
    markOnly('profile_item', null);
    this.offSandbox?.();
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void this.load();
  }

  async load(): Promise<void> {
    try {
      this.doc = (await api.profile.doc()) as unknown as ProfileDoc;
      this.loadError = '';
      void this.loadStale();
      // Review: an accept or an undo elsewhere moved entries: an open Edit form never saves onto another one.
      const f = this.entryForm;
      if (f?.id) {
        const e = this.entries(f.kind).find((x) => x.id === f.id);
        if (!e || entryHeading(f.kind, e) !== f.heading) this.closeEntry();
      }
      await this.updateComplete;
      this.takePendingGoto();
    } catch (e) {
      // A demo answer cancelled when the tutorial ended is not a failure (r12 a8-1).
      if (isAbort(e)) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    }
  }

  /** Whether any resume is stale, for the link to Rebuild all stale; a failure shows the link (final-lows 8). */
  private async loadStale(): Promise<void> {
    try {
      this.staleCount = (await api.applications.buildState()).stale;
    } catch {
      this.staleCount = null;
    }
  }

  private async op(body: Op, done?: string, focusAfter?: string | ((created: string | null) => string)): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.opError = null;
    let ok = false;
    let created: string | null = null;
    try {
      created = (await api.profile.op(body))?.id ?? null;
      ok = true;
      if (body.op === 'set_text' && body.id) {
        drafts.delete(body.id);
        this.editing = new Set([...this.editing].filter((x) => x !== body.id));
      }
      if (body.op === 'add_bullet') {
        this.adding = null;
        this.addText = '';
      }
      if (body.op === 'add_headline' || body.op === 'add_summary' || body.op === 'add_skill_group') {
        this.addingSection = null;
        this.sectionText = '';
        this.sectionCategory = '';
      }
      if (Object.values(ENTRY).some((e) => e.add === body.op || e.set === body.op)) {
        this.entryForm = null;
        this.entryDraft = {};
        this.entryErr = {};
      }
      if (body.op === 'add_project_bullet') {
        this.addingProject = null;
        this.projText = '';
      }
      if (done) {
        toasts.show({ message: done, variant: 'ok', key: 'profile' });
        announce(done);
      }
    } catch (e) {
      this.opError = { message: e instanceof Error ? e.message : String(e), retry: () => void this.op(body, done, focusAfter) };
    } finally {
      this.busy = false;
      await this.load();
    }
    if (focusAfter) {
      await this.updateComplete;
      const sel = typeof focusAfter === 'function' ? focusAfter(ok ? created : null) : focusAfter;
      const target = this.querySelector<HTMLElement>(sel);
      // UX review: centred, so the toast at the bottom of a phone never covers the focused control.
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: 'center' });
    }
    if (ok) {
      await this.updateComplete;
      tutorialSignal('settings:profile-saved');
    }
  }

  private async undo(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.opError = null;
    try {
      const r = await api.profile.undo();
      const msg = r.undone ? 'Undone' : 'Nothing to undo';
      toasts.show({ message: r.warning ? `${msg}. ${r.warning}` : msg, variant: r.warning ? 'error' : 'ok', key: 'profile' });
      announce(msg);
      if (r.undone) void this.updateComplete.then(() => tutorialSignal('settings:profile-undone'));
    } catch (e) {
      this.opError = { message: `Not undone: ${e instanceof Error ? e.message : String(e)}`, retry: () => void this.undo() };
    } finally {
      this.busy = false;
      await this.load();
    }
  }

  private startEdit(id: string, text: string): void {
    if (!drafts.has(id)) drafts.set(id, text);
    this.editing = new Set([...this.editing, id]);
    void this.updateComplete.then(() => this.querySelector<HTMLTextAreaElement>(`.pitem[data-id="${CSS.escape(id)}"] textarea`)?.focus());
  }

  private cancelEdit(id: string): void {
    drafts.delete(id);
    this.opError = null;
    this.clearEmpty(id);
    this.editing = new Set([...this.editing].filter((x) => x !== id));
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(`.pitem[data-id="${CSS.escape(id)}"] [data-testid="pitem-edit"]`)?.focus());
  }

  private clearEmpty(key: string): void {
    if (!this.emptyErr.has(key)) return;
    const next = new Set(this.emptyErr);
    next.delete(key);
    this.emptyErr = next;
  }

  /** Save one line's draft, or show "can't be empty" under it and keep focus there. */
  private saveLine(l: Line, sel: string): void {
    const text = drafts.get(l.id) ?? l.text;
    if (!text.trim()) {
      this.emptyErr = new Set([...this.emptyErr, l.id]);
      void this.updateComplete.then(() => this.querySelector<HTMLTextAreaElement>(`${sel} textarea`)?.focus());
      return;
    }
    void this.op({ op: 'set_text', id: l.id, text }, 'Saved to profile', `${sel} [data-testid="pitem-edit"]`);
  }

  private addBullet(role: number): void {
    const key = `add-${role}`;
    if (!this.addText.trim()) {
      this.emptyErr = new Set([...this.emptyErr, key]);
      void this.updateComplete.then(() => this.querySelector<HTMLTextAreaElement>(`[data-add-role="${role}"] textarea`)?.focus());
      return;
    }
    void this.op({ op: 'add_bullet', role, text: this.addText }, 'Bullet added');
  }

  private closeAdd(focus = false): void {
    const role = this.adding;
    this.adding = null;
    this.addText = '';
    this.opError = null;
    if (role === null) return;
    this.clearEmpty(`add-${role}`);
    if (focus) void this.updateComplete.then(() => this.querySelector<HTMLElement>(`[data-testid="add-bullet-${role}"]`)?.focus());
  }

  /** Priority is saved once, when the field is left or Enter is pressed: not on every arrow step (polish G7). */
  private commitBoost(b: Bullet, input: HTMLInputElement): void {
    const v = Number(input.value);
    if (input.value.trim() === '' || !Number.isFinite(v) || v < -5 || v > 10) {
      input.value = String(b.boost || 0);
      return;
    }
    if (v === (b.boost || 0)) return;
    void this.op({ op: 'boost', id: b.id, boost: v }, 'Priority saved');
  }

  /** Escape cancels, as in every other editor, drawer and dialog (audit round 8, V10). */
  private onEditorKey(e: KeyboardEvent, id: string): void {
    if (e.key !== 'Escape' || this.busy) return;
    e.preventDefault();
    e.stopPropagation();
    this.cancelEdit(id);
  }

  private text(t: string) {
    return boldParts(t).map((p) => (p.bold ? html`<b>${p.text}</b>` : p.text));
  }

  private item(l: Line, label: string, extra: unknown = nothing, pinned = false, bullet = false, del: unknown = nothing) {
    const editing = this.editing.has(l.id);
    const tpl = isTemplateLine(l.text);
    const sel = `.pitem[data-id="${CSS.escape(l.id)}"]`;
    const errId = `pitem-err-${l.id}`;
    const empty = this.emptyErr.has(l.id);
    // Polish G7 (p5-9, p5-22): one layout for every editable line: the text, then its toolbar (or the
    // editor, never an empty toolbar row while editing).
    const first = this.doc?.experience[0]?.bullets[0]?.id === l.id;
    const select = (e: Event) => this.select(l, label, e.type === 'click');
    return html`<div
      class="pitem ${pinned ? 'pinned' : ''} ${bullet ? 'bullet' : ''} ${this.flash === l.id ? 'improve-target' : ''} ${this.selected === l.id ? 'selected' : ''}"
      data-id=${l.id}
      data-tutorial=${first ? 'profile-item' : nothing}
      aria-current=${this.selected === l.id ? 'true' : nothing}
      @focusin=${select}
      @click=${select}
    >
      ${editing
        ? html`<textarea
              class="field-input"
              data-size="sm"
              data-testid="pitem-text"
              data-tutorial="profile-text"
              aria-label="Text of ${label}"
              aria-invalid=${empty ? 'true' : 'false'}
              aria-describedby=${empty ? errId : nothing}
              .value=${drafts.get(l.id) ?? (tpl ? '' : l.text)}
              placeholder=${tpl ? l.text : nothing}
              @input=${(e: Event) => {
                drafts.set(l.id, (e.target as HTMLTextAreaElement).value);
                this.clearEmpty(l.id);
                this.syncUnsaved();
              }}
              @keydown=${(e: KeyboardEvent) => this.onEditorKey(e, l.id)}
            ></textarea>
            ${empty ? html`<p class="field-error" id=${errId} data-testid="pitem-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Write something, or press Cancel to keep the line as it was.</p>` : nothing}
            <div class="editor" @keydown=${(e: KeyboardEvent) => this.onEditorKey(e, l.id)}>
              <button
                type="button"
                class="btn sm primary"
                data-testid="pitem-save"
                data-tutorial="profile-save"
                aria-busy=${this.busy ? 'true' : 'false'}
                ?disabled=${this.busy}
                @click=${() => this.saveLine(l, sel)}
              >
                ${this.busy ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save everywhere'}
              </button>
              <button type="button" class="btn sm ghost" data-testid="pitem-cancel" @click=${() => this.cancelEdit(l.id)}>Cancel</button>
            </div>`
        : html`<div class="ptext ${tpl ? 'is-template' : ''}">${pinned ? html`<sl-icon class="pin-mark" name="pin-angle-fill" aria-hidden="true"></sl-icon>` : nothing}${this.text(l.text)}${tpl
                ? html` <hud-chip class="tpl-tag" data-testid="pitem-template">Placeholder: replace it</hud-chip>`
                : nothing}</div>
            ${bullet
              ? html`<div class="pactions">
                  <div class="ptools">${this.editButton(l, label, tpl)} ${extra}</div>
                  ${del}
                </div>`
              : html`<div class="pactions">${this.editButton(l, label, tpl)} ${extra} ${del}</div>`}`}
    </div>`;
  }

  private editButton(l: Line, label: string, tpl: boolean) {
    return html`<button type="button" class="btn sm" data-testid="pitem-edit" data-tutorial="profile-edit" aria-label="Edit ${label}" ?disabled=${this.busy} @click=${() => this.startEdit(l.id, tpl ? '' : l.text)}>
      <sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit
    </button>`;
  }

  /**
   * The item the user is on (focus inside it, or a click on it) is the assistant's context
   * (remove-ask-claude-entry-points): the assistant's "Improve this item" then works on it.
   */
  private select(l: Line, label: string, say = false): void {
    const changed = this.selected !== l.id;
    this.selected = l.id;
    setAssistantItem({ kind: 'profile_item', id: l.id, label: capitalise(label) });
    // A click says so once (focus moves say nothing: tabbing through the list would be noisy).
    if (say && changed) announce(`Assistant context: ${capitalise(label)}`);
    tutorialSignal('profile:item-selected');
  }

  /** While a bullet's Delete asks "Delete?", it has the toolbar row to itself (q5-1). */
  private onArmed(e: CustomEvent<{ armed: boolean }>): void {
    (e.target as HTMLElement).closest('.pitem')?.classList.toggle('arming', e.detail.armed);
  }

  private bullet(role: ProfileDoc['experience'][number], b: Bullet, i: number) {
    const label = `bullet ${i + 1} of ${role.title}`;
    const sel = `.pitem[data-id="${CSS.escape(b.id)}"]`;
    const prioId = `prio-${b.id}`;
    const extra = html`<button
        type="button"
        class="btn sm pin-btn"
        data-testid="pitem-pin"
        data-tutorial="profile-pin"
        aria-pressed=${b.pin ? 'true' : 'false'}
        aria-label="${b.pin ? 'Pinned' : 'Pin'}: always include ${label}"
        ?disabled=${this.busy}
        @click=${() => void this.op({ op: 'pin', id: b.id, pin: !b.pin }, b.pin ? 'Unpinned' : 'Pinned', `${sel} [data-testid="pitem-pin"]`)}
      >
        <sl-icon name=${b.pin ? 'pin-angle-fill' : 'pin-angle'} aria-hidden="true"></sl-icon>${b.pin ? 'Pinned' : 'Pin'}
      </button>
      <span class="porder">
      <span class="prio">
        <label class="prio-label" for=${prioId}>Priority</label>
        <input
          id=${prioId}
          type="number"
          step="0.5"
          min="-5"
          max="10"
          class="field-input"
          data-tutorial="profile-priority"
          data-testid="pitem-priority"
          .value=${String(b.boost || 0)}
          aria-label="Priority of ${label} (from -5 to 10, higher is picked first)"
          ?disabled=${this.busy}
          @change=${(e: Event) => {
            // A spin-button step fires change too: only a commit (blur, Enter) saves.
            const el = e.target as HTMLInputElement;
            if (document.activeElement !== el && !el.matches(':focus')) this.commitBoost(b, el);
          }}
          @blur=${(e: Event) => this.commitBoost(b, e.target as HTMLInputElement)}
          @keydown=${(e: KeyboardEvent) => {
            const el = e.target as HTMLInputElement;
            if (e.key === 'Enter') {
              e.preventDefault();
              this.commitBoost(b, el);
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              el.value = String(b.boost || 0);
            }
          }}
        />
      </span>
      <span class="btn-group" role="group" aria-label="Move ${label}">
        <sl-tooltip trigger="hover" content="Move up">
          <button type="button" class="btn sm icon-only" aria-label="Move ${label} up" ?disabled=${this.busy || i === 0} @click=${() => void this.op({ op: 'move', id: b.id, up: true })}>
            <sl-icon name="arrow-up" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
        <sl-tooltip trigger="hover" content="Move down">
          <button type="button" class="btn sm icon-only" aria-label="Move ${label} down" ?disabled=${this.busy || i === role.bullets.length - 1} @click=${() => void this.op({ op: 'move', id: b.id, up: false })}>
            <sl-icon name="arrow-down" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
      </span>
      </span>`;
    const del = html`<hud-confirm-delete
      size="sm"
      item=${label}
      ?disabled=${this.busy}
      @armed-change=${(e: CustomEvent<{ armed: boolean }>) => this.onArmed(e)}
      @hud-confirm=${() => void this.op({ op: 'delete', id: b.id }, 'Bullet deleted. Undo last change brings it back.', '[data-testid="profile-undo"]')}
    ></hud-confirm-delete>`;
    return this.item(b, label, extra, b.pin, true, del);
  }

  /** Open a section's Add form, closing any other add form; its field takes focus. */
  private openSection(kind: SectionKind): void {
    this.closeAdd();
    this.closeEntry();
    this.closeProjectAdd();
    this.closeSection();
    this.addingSection = kind;
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(`[data-testid="profile-new-${kind}${kind === 'skills' ? '-category' : ''}"]`)?.focus());
  }

  private closeSection(focus = false): void {
    const kind = this.addingSection;
    this.addingSection = null;
    this.sectionText = '';
    this.sectionCategory = '';
    if (!kind) return;
    this.clearEmpty(`new-${kind}`);
    this.clearEmpty(`new-${kind}-category`);
    if (focus) void this.updateComplete.then(() => this.querySelector<HTMLElement>(`[data-testid="profile-add-${kind}"]`)?.focus());
  }

  private saveSection(kind: SectionKind): void {
    const s = SECTION[kind];
    const missing = [...(kind === 'skills' && !this.sectionCategory.trim() ? [`new-${kind}-category`] : []), ...(!this.sectionText.trim() ? [`new-${kind}`] : [])];
    if (missing.length) {
      this.emptyErr = new Set([...this.emptyErr, ...missing]);
      const first = missing[0] === `new-${kind}-category` ? `profile-new-${kind}-category` : kind === 'skills' ? `profile-new-${kind}-items` : `profile-new-${kind}`;
      void this.updateComplete.then(() => this.querySelector<HTMLElement>(`[data-testid="${first}"]`)?.focus());
      return;
    }
    const body: Op = kind === 'skills' ? { op: s.op, category: this.sectionCategory.trim(), text: this.sectionText.trim() } : { op: s.op, text: this.sectionText.trim() };
    const word = s.word.charAt(0).toUpperCase() + s.word.slice(1);
    void this.op(body, `${word} added. Undo last change removes it.`, (id) => (id ? `.pitem[data-id="${CSS.escape(id)}"] [data-testid="pitem-edit"]` : `[data-testid="profile-new-${kind}-save"]`));
  }

  /** Delete a headline, summary or skills group; focus goes to the item now in its place, else Add. */
  private deleteSection(kind: SectionKind, i: number, label: string): void {
    const s = SECTION[kind];
    const left = (this.doc?.[s.doc].length ?? 1) - 1;
    const next = left > 0 ? `.pitem[data-id="${s.prefix}/${Math.min(i, left - 1)}"] [data-testid="pitem-edit"]` : `[data-testid="profile-add-${kind}"]`;
    const after = kind === 'summary' && left === 0 ? ' New resumes are built without a Summary section.' : '';
    void this.op({ op: 'delete', id: `${s.prefix}/${i}` }, `${label.charAt(0).toUpperCase()}${label.slice(1)} deleted.${after} Undo last change brings it back.`, next);
  }

  /** The Delete of a headline, summary or skills group (a profile keeps one headline). */
  private sectionDelete(kind: SectionKind, i: number, label: string) {
    // UX review: the last headline has no Delete at all (a disabled one is skipped by Tab and its
    // reason can't be linked to it); the section's visible note says why. The header always prints
    // a headline; a summary is optional (finish-small-leftovers: resumes then have no Summary).
    const last = kind === 'headline' && (this.doc?.[SECTION[kind].doc].length ?? 0) <= 1;
    if (last) return nothing;
    return html`<hud-confirm-delete
      size="sm"
      data-testid="profile-del-${kind}-${i}"
      item=${label}
      ?disabled=${this.busy}
      @armed-change=${(e: CustomEvent<{ armed: boolean }>) => this.onArmed(e)}
      @hud-confirm=${() => this.deleteSection(kind, i, label)}
    ></hud-confirm-delete>`;
  }

  /** The section's Add button (neutral: adding is not a destructive or a final action). */
  private sectionAddButton(kind: SectionKind) {
    return html`<div class="actions" ?hidden=${this.addingSection === kind}>
      <button type="button" class="btn sm" data-testid="profile-add-${kind}" data-tutorial="profile-add-${kind}" ?disabled=${this.busy} @click=${() => this.openSection(kind)}>
        <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add ${SECTION[kind].word}
      </button>
    </div>`;
  }

  /** The inline Add form of a section: a textarea (and a category for skills), Save and Cancel. */
  private sectionForm(kind: SectionKind) {
    if (this.addingSection !== kind) return nothing;
    const key = `new-${kind}`;
    const empty = this.emptyErr.has(key);
    const catEmpty = this.emptyErr.has(`${key}-category`);
    const word = SECTION[kind].word;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.closeSection(true);
    };
    return html`<div class="pitem add-form" data-add-section=${kind} @keydown=${onKey}>
      ${kind === 'skills'
        ? html`<label class="field-label" for="profile-new-skills-category">Category</label>
            <input
              id="profile-new-skills-category"
              class="field-input"
              data-testid="profile-new-skills-category"
              maxlength="80"
              placeholder="e.g. Cloud"
              aria-invalid=${catEmpty ? 'true' : 'false'}
              aria-describedby=${catEmpty ? `${key}-category-err` : nothing}
              @input=${(e: Event) => {
                this.sectionCategory = (e.target as HTMLInputElement).value;
                this.clearEmpty(`${key}-category`);
              }}
            />
            ${catEmpty ? html`<p class="field-error" id="${key}-category-err" data-testid="profile-new-skills-category-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Name the group.</p>` : nothing}
            <label class="field-label" for="profile-new-skills-items">Skills, separated by commas</label>`
        : nothing}
      ${kind === 'skills' ? nothing : html`<label class="field-label" for="profile-new-${kind}">New ${word}</label>`}
      <textarea
        id=${kind === 'skills' ? 'profile-new-skills-items' : `profile-new-${kind}`}
        class="field-input"
        data-size="sm"
        data-testid=${kind === 'skills' ? 'profile-new-skills-items' : `profile-new-${kind}`}
        maxlength="2000"
        aria-invalid=${empty ? 'true' : 'false'}
        aria-describedby=${empty ? `${key}-err` : nothing}
        placeholder=${kind === 'headline' ? 'New headline (a title and your key skills)' : kind === 'summary' ? 'New summary (true, specific, two or three sentences)' : 'e.g. BigQuery, dbt, Airflow'}
        @input=${(e: Event) => {
          this.sectionText = (e.target as HTMLTextAreaElement).value;
          this.clearEmpty(key);
        }}
      ></textarea>
      ${empty
        ? html`<p class="field-error" id="${key}-err" data-testid="profile-new-${kind}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${kind === 'skills' ? 'Add at least one skill.' : `Write a ${word}.`}</p>`
        : nothing}
      <div class="editor">
        <button type="button" class="btn sm primary" data-testid="profile-new-${kind}-save" ?disabled=${this.busy} @click=${() => this.saveSection(kind)}>Save</button>
        <button type="button" class="btn sm ghost" data-testid="profile-new-${kind}-cancel" @click=${() => this.closeSection(true)}>Cancel</button>
      </div>
    </div>`;
  }

  // ---------------------------------------------------------------- profile-entry-add-delete

  private entries(kind: EntryKind): Array<RoleEntry | EduEntry | ProjectEntry> {
    return (this.doc?.[ENTRY[kind].doc] ?? []) as Array<RoleEntry | EduEntry | ProjectEntry>;
  }

  /** The form's ids and test ids: `profile-new-role-title` (Add) or `profile-edit-role-title` (Edit). */
  private entryKey(kind: EntryKind, add: boolean, field: string): string {
    return `profile-${add ? 'new' : 'edit'}-${kind}-${field}`;
  }

  /** Open an entry's Add form (`e` null) or its Edit form, closing every other form; its first field takes focus. */
  private openEntry(kind: EntryKind, e: RoleEntry | EduEntry | ProjectEntry | null): void {
    this.closeAdd();
    this.closeSection();
    this.closeProjectAdd();
    this.closeEntry();
    const draft: Record<string, string> = {};
    for (const f of ENTRY[kind].fields) draft[f.key] = e ? String((e as unknown as Record<string, unknown>)[f.key] ?? '') : '';
    this.entryPresent = !!e && e.end.trim().toLowerCase() === 'present';
    if (this.entryPresent) draft.end = '';
    this.entryDraft = draft;
    this.entryErr = {};
    this.entryForm = { kind, id: e?.id ?? null, heading: e ? entryHeading(kind, e) : undefined };
    const first = ENTRY[kind].fields[0]!.key;
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(`[data-testid="${this.entryKey(kind, !e, first)}"]`)?.focus());
  }

  /** Close the entry form; `focus`: back to the Add button or the entry's Edit. */
  private closeEntry(focus = false): void {
    const f = this.entryForm;
    this.entryForm = null;
    this.entryDraft = {};
    this.entryErr = {};
    this.opError = null;
    if (!f || !focus) return;
    const sel = f.id ? `.pentry[data-id="${CSS.escape(f.id)}"] [data-testid="pentry-edit"]` : `[data-testid="profile-add-${f.kind}"]`;
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(sel)?.focus());
  }

  /** Check the form (inline errors, focus on the first), else send add_… or set_…. */
  private saveEntry(): void {
    const form = this.entryForm;
    if (!form) return;
    const spec = ENTRY[form.kind];
    const add = form.id === null;
    const v = (k: string) => (this.entryDraft[k] ?? '').trim();
    const end = this.entryPresent ? 'Present' : v('end');
    const err: Record<string, string> = {};
    for (const f of spec.fields) if (f.required && !v(f.key)) err[f.key] = f.required;
    for (const k of ['start', 'end']) if (!(k === 'end' && this.entryPresent) && !PLAIN_DATE.test(v(k))) err[k] = 'Use a plain date such as May 2021 (letters, digits, spaces, . , / \' -).';
    if (!err.start && !v('start') && (!spec.datesOptional || end)) err.start = 'Add a start date.';
    if (!err.end && !end && (!spec.datesOptional || v('start'))) err.end = 'Add an end date, or tick Present.';
    if (Object.keys(err).length) {
      this.entryErr = err;
      const first = spec.fields.find((f) => err[f.key])!.key;
      void this.updateComplete.then(() => this.querySelector<HTMLElement>(`[data-testid="${this.entryKey(form.kind, add, first)}"]`)?.focus());
      return;
    }
    const body: Op = { op: add ? spec.add : spec.set };
    if (!add) body.id = form.id!;
    for (const f of spec.fields) if (!f.long || add) body[f.key] = f.key === 'end' ? end : v(f.key);
    const word = capitalise(spec.word);
    const saveSel = `[data-testid="${this.entryKey(form.kind, add, 'save')}"]`;
    if (add) void this.op(body, `${word} added. Undo last change removes it.`, (id) => (id ? `.pentry[data-id="${CSS.escape(id)}"] [data-testid="pentry-edit"]` : saveSel));
    else void this.op(body, `${word} saved`, (id) => (id === null && this.entryForm ? saveSel : `.pentry[data-id="${CSS.escape(form.id!)}"] [data-testid="pentry-edit"]`));
  }

  /** Delete a whole entry; focus goes to the entry now in its place, else to Add. */
  private deleteEntry(kind: EntryKind, i: number, label: string): void {
    const spec = ENTRY[kind];
    const left = this.entries(kind).length - 1;
    const next = left > 0 ? `.pentry[data-id="${spec.prefix}/${Math.min(i, left - 1)}"] [data-testid="pentry-edit"]` : `[data-testid="profile-add-${kind}"]`;
    if (this.entryForm?.id === `${spec.prefix}/${i}`) this.closeEntry();
    void this.op({ op: 'delete', id: `${spec.prefix}/${i}` }, `${capitalise(label)} deleted. Undo last change brings it back.`, next);
  }

  /** Move an entry one place; focus follows it (to its other Move button at an end). */
  private moveEntry(kind: EntryKind, i: number, up: boolean, label: string): void {
    const spec = ENTRY[kind];
    const to = up ? i - 1 : i + 1;
    this.closeEntry();
    void this.op({ op: 'move', id: `${spec.prefix}/${i}`, up }, `${capitalise(label)} moved ${up ? 'up' : 'down'}`, (created) => {
      const at = created === null && this.opError ? i : to;
      const base = `.pentry[data-id="${spec.prefix}/${at}"]`;
      const same = this.querySelector<HTMLButtonElement>(`${base} [data-testid="pentry-${up ? 'up' : 'down'}"]`);
      return same && !same.disabled ? `${base} [data-testid="pentry-${up ? 'up' : 'down'}"]` : `${base} [data-testid="pentry-${up ? 'down' : 'up'}"]`;
    });
  }

  /** An entry's head: its heading and dates, then Edit, Move up, Move down and Delete. */
  private entryHead(kind: EntryKind, e: RoleEntry | EduEntry | ProjectEntry, n: number, meta: string) {
    const spec = ENTRY[kind];
    const heading = entryHeading(kind, e);
    const label = `${spec.word} ${heading}`;
    const editing = this.entryForm?.id === e.id;
    return html`<div class="pentry-head">
        <h3 class="sub">${heading}${meta ? html`<span class="sub-meta">${meta}</span>` : nothing}</h3>
        <div class="pactions" ?hidden=${editing}>
          <button type="button" class="btn sm" data-testid="pentry-edit" aria-label="Edit ${label}" ?disabled=${this.busy} @click=${() => this.openEntry(kind, e)}>
            <sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit
          </button>
          <span class="btn-group" role="group" aria-label="Move ${label}">
            <sl-tooltip trigger="hover" content="Move up">
              <button type="button" class="btn sm icon-only" data-testid="pentry-up" aria-label="Move ${label} up" ?disabled=${this.busy || e.index === 0} @click=${() => this.moveEntry(kind, e.index, true, spec.word)}>
                <sl-icon name="arrow-up" aria-hidden="true"></sl-icon>
              </button>
            </sl-tooltip>
            <sl-tooltip trigger="hover" content="Move down">
              <button type="button" class="btn sm icon-only" data-testid="pentry-down" aria-label="Move ${label} down" ?disabled=${this.busy || e.index >= n - 1} @click=${() => this.moveEntry(kind, e.index, false, spec.word)}>
                <sl-icon name="arrow-down" aria-hidden="true"></sl-icon>
              </button>
            </sl-tooltip>
          </span>
          <hud-confirm-delete
            size="sm"
            data-testid="profile-del-${kind}-${e.index}"
            item=${label}
            question=${kind === 'role'
              ? `Delete this role and its ${(e as RoleEntry).bullets.length} bullet${(e as RoleEntry).bullets.length === 1 ? '' : 's'}?`
              : kind === 'project'
                ? `Delete this project and its ${(e as ProjectEntry).bullets.length} bullet${(e as ProjectEntry).bullets.length === 1 ? '' : 's'}?`
                : 'Delete this education entry?'}
            ?disabled=${this.busy}
            @armed-change=${(ev: CustomEvent<{ armed: boolean }>) => (ev.target as HTMLElement).closest('.pentry-head')?.classList.toggle('arming', ev.detail.armed)}
            @hud-confirm=${() => this.deleteEntry(kind, e.index, spec.word)}
          ></hud-confirm-delete>
        </div>
      </div>
      ${editing ? this.entryFormView(kind) : nothing}`;
  }

  /** The Add or Edit form of an entry: labelled fields, inline errors, Present, Save and Cancel (Esc). */
  private entryFormView(kind: EntryKind) {
    const form = this.entryForm;
    if (!form || form.kind !== kind) return nothing;
    const add = form.id === null;
    const spec = ENTRY[kind];
    const key = (f: string) => this.entryKey(kind, add, f);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.closeEntry(true);
    };
    const field = (f: EntryField) => {
      const err = this.entryErr[f.key];
      const isEnd = f.key === 'end';
      const common = {
        id: key(f.key),
        invalid: err ? 'true' : 'false',
        describedby: err ? `${key(f.key)}-err` : undefined,
      };
      const onInput = (e: Event) => {
        this.entryDraft = { ...this.entryDraft, [f.key]: (e.target as HTMLInputElement).value };
        if (err) {
          const next = { ...this.entryErr };
          delete next[f.key];
          this.entryErr = next;
        }
      };
      return html`<div class="entry-field ${f.long ? 'wide' : ''}">
        <label class="field-label" for=${common.id}>${f.label}</label>
        ${f.long
          ? html`<textarea id=${common.id} class="field-input" data-size="sm" data-testid=${common.id} maxlength="2000" placeholder=${f.placeholder ?? ''} .value=${this.entryDraft[f.key] ?? ''} aria-invalid=${common.invalid} aria-describedby=${common.describedby ?? nothing} @input=${onInput}></textarea>`
          : html`<input
              id=${common.id}
              class="field-input"
              data-testid=${common.id}
              maxlength=${f.key === 'start' || f.key === 'end' ? 40 : 300}
              placeholder=${f.placeholder ?? ''}
              .value=${isEnd && this.entryPresent ? 'Present' : (this.entryDraft[f.key] ?? '')}
              ?disabled=${isEnd && this.entryPresent}
              aria-required=${f.required || (!spec.datesOptional && (f.key === 'start' || isEnd)) ? 'true' : nothing}
              aria-invalid=${common.invalid}
              aria-describedby=${common.describedby ?? nothing}
              @input=${onInput}
            />`}
        ${isEnd
          ? html`<label class="check-row present"
              ><input
                type="checkbox"
                class="check"
                data-testid=${key('present')}
                aria-controls=${key('end')}
                .checked=${this.entryPresent}
                @change=${(e: Event) => {
                  this.entryPresent = (e.target as HTMLInputElement).checked;
                  const next = { ...this.entryErr };
                  delete next.end;
                  this.entryErr = next;
                }}
              />Present (current)</label
            >`
          : nothing}
        ${err ? html`<p class="field-error" id="${common.id}-err" data-testid="${common.id}-error"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${err}</p>` : nothing}
      </div>`;
    };
    return html`<div class="pitem add-form entry-form" data-entry-form=${kind} role="group" aria-label="${add ? `New ${spec.word}` : `Edit ${spec.word} ${form.heading ?? ''}`}" @keydown=${onKey}>
      <div class="entry-grid">
        ${spec.fields.filter((f) => (add || !f.long) && f.key !== 'start' && f.key !== 'end' && !f.long).map(field)}
        <div class="entry-dates">${spec.fields.filter((f) => f.key === 'start' || f.key === 'end').map(field)}</div>
        ${spec.fields.filter((f) => add && f.long).map(field)}
      </div>
      <div class="editor">
        <button type="button" class="btn sm primary" data-testid=${key('save')} aria-busy=${this.busy ? 'true' : 'false'} ?disabled=${this.busy} @click=${() => this.saveEntry()}>
          ${this.busy ? html`<span class="spin" aria-hidden="true"></span>Saving…` : add ? `Add ${spec.word}` : 'Save'}
        </button>
        <button type="button" class="btn sm ghost" data-testid=${key('cancel')} @click=${() => this.closeEntry(true)}>Cancel</button>
      </div>
    </div>`;
  }

  /** A section's "Add …" button (neutral, plus icon), hidden while its Add form is open. */
  private entryAddButton(kind: EntryKind) {
    const open = this.entryForm?.kind === kind && this.entryForm.id === null;
    return html`${open ? this.entryFormView(kind) : nothing}
      <div class="actions" ?hidden=${open}>
        <button type="button" class="btn sm" data-testid="profile-add-${kind}" ?disabled=${this.busy} @click=${() => this.openEntry(kind, null)}>
          <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add ${ENTRY[kind].word}
        </button>
      </div>`;
  }

  private closeProjectAdd(focus = false): void {
    const p = this.addingProject;
    this.addingProject = null;
    this.projText = '';
    if (p === null) return;
    this.clearEmpty(`addp-${p}`);
    if (focus) void this.updateComplete.then(() => this.querySelector<HTMLElement>(`[data-testid="add-proj-bullet-${p}"]`)?.focus());
  }

  private addProjectBullet(project: number): void {
    const key = `addp-${project}`;
    if (!this.projText.trim()) {
      this.emptyErr = new Set([...this.emptyErr, key]);
      void this.updateComplete.then(() => this.querySelector<HTMLTextAreaElement>(`[data-add-project="${project}"] textarea`)?.focus());
      return;
    }
    void this.op({ op: 'add_project_bullet', project, text: this.projText.trim() }, 'Bullet added', (id) => (id ? `.pitem[data-id="${CSS.escape(id)}"] [data-testid="pitem-edit"]` : `[data-add-project="${project}"] textarea`));
  }

  private projectAddForm(project: number) {
    const key = `addp-${project}`;
    const empty = this.emptyErr.has(key);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.closeProjectAdd(true);
    };
    return html`<div class="pitem add-form" data-add-project=${project} @keydown=${onKey}>
      <label class="field-label" for="new-proj-bullet-${project}">New bullet</label>
      <textarea
        id="new-proj-bullet-${project}"
        class="field-input"
        data-size="sm"
        maxlength="2000"
        aria-invalid=${empty ? 'true' : 'false'}
        aria-describedby=${empty ? `${key}-err` : nothing}
        placeholder="True, specific, with a result if you have one"
        @input=${(e: Event) => {
          this.projText = (e.target as HTMLTextAreaElement).value;
          this.clearEmpty(key);
        }}
      ></textarea>
      ${empty ? html`<p class="field-error" id="${key}-err" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Write the bullet first.</p>` : nothing}
      <div class="editor">
        <button type="button" class="btn sm primary" data-testid="add-proj-bullet-save" ?disabled=${this.busy} @click=${() => this.addProjectBullet(project)}>Add bullet</button>
        <button type="button" class="btn sm ghost" @click=${() => this.closeProjectAdd(true)}>Cancel</button>
      </div>
    </div>`;
  }

  /** "June 2017 -- Present" reads "June 2017 – Present". */
  private dates(d: string): string {
    return d.replace(/\s*--\s*/, ' – ');
  }

  private addForm(role: number) {
    const key = `add-${role}`;
    const empty = this.emptyErr.has(key);
    return html`<div class="pitem" data-add-role=${role}>
      <textarea
        class="field-input"
        data-size="sm"
        aria-label="New bullet"
        data-tutorial="profile-new-bullet"
        aria-invalid=${empty ? 'true' : 'false'}
        aria-describedby=${empty ? `${key}-err` : nothing}
        placeholder="New bullet (true, specific, with a result if you have one)"
        @input=${(e: Event) => {
          this.addText = (e.target as HTMLTextAreaElement).value;
          this.clearEmpty(key);
        }}
      ></textarea>
      ${empty ? html`<p class="field-error" id="${key}-err" data-testid="pitem-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Write the bullet first.</p>` : nothing}
      <div class="editor">
        <button type="button" class="btn sm primary" data-tutorial="profile-add" ?disabled=${this.busy} @click=${() => this.addBullet(role)}>Add</button>
        <button type="button" class="btn sm ghost" @click=${() => this.closeAdd(true)}>Cancel</button>
      </div>
    </div>`;
  }

  override render() {
    // Your links and resume (add-onboarding-sources D16) is the first panel; a save or an import
    // there reloads the profile panels below (and "Undo last change").
    return html`<hud-profile-sources .active=${this.active} @hud-profile-changed=${() => void this.load()}></hud-profile-sources>${this.renderProfile()}`;
  }

  private renderProfile() {
    if (this.loadError && !this.doc) {
      return html`<hud-error variant="block" heading="Couldn't load your profile" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`;
    }
    const d = this.doc;
    if (!d) return html`<hud-state kind="loading" heading="Loading your profile…"></hud-state>`;
    const tut = this.tutorial.value;
    return html`
      <div class="profile-bar">
        <button type="button" class="btn" data-testid="profile-undo" data-tutorial="profile-undo" ?disabled=${!d.can_undo || this.busy} @click=${() => void this.undo()}>
          <sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Undo last change
        </button>
        ${!tut && this.staleCount === 0
          ? html`<span class="up-to-date" data-testid="profile-rebuild-none" role="status"><sl-icon name="check2-circle" aria-hidden="true"></sl-icon>All resumes are up to date</span>`
          : html`<a
              class="btn"
              href="#resumes"
              data-testid="profile-rebuild-link"
              data-tutorial="profile-rebuild"
              aria-disabled=${tut ? 'true' : 'false'}
              @click=${(e: Event) => {
                // Off in a tutorial: the demo profile stays on screen and nothing is rebuilt.
                if (tut) e.preventDefault();
              }}
              @auxclick=${(e: Event) => {
                if (tut) e.preventDefault();
              }}
              ><sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Rebuild stale resumes in Resumes${tut ? ' (tutorial: disabled)' : this.staleCount ? ` (${this.staleCount})` : ''}</a
            >`}
        <span class="note" data-testid="profile-note"
          >${tut ? 'Tutorial: a demo profile, not yours.' : 'Edits change data/profile.toml (backed up).'} Select a line, then open the Assistant (${ASSISTANT_SHORTCUT_LABEL}).<hud-info-tip
            label="About editing your profile"
            text=${`${tut
              ? 'Tutorial: this is a demo profile. Your profile is not shown or changed, and nothing is rebuilt.'
              : 'Edits change data/profile.toml (comments and formatting are kept; every change is backed up). Resumes built before an edit show as stale.'} Click or tab to a line, then open the Assistant (${ASSISTANT_SHORTCUT_LABEL}) to improve it.`}
          ></hud-info-tip
        ></span>
      </div>
      ${this.opError
        ? html`<hud-error class="profile-error" variant="banner" no-dismiss data-testid="profile-error" heading=${this.opError.message} @hud-retry=${() => this.opError?.retry()}></hud-error>`
        : nothing}
      <div class="two">
        <div class="col">
          <section class="panel" aria-labelledby="h-p-head"><h2 id="h-p-head">Headlines</h2>
            ${d.headlines.length ? d.headlines.map((h, i) => this.item(h, `headline ${i + 1}`, nothing, false, false, this.sectionDelete('headline', i, `headline ${i + 1}`))) : html`<p class="pempty" data-testid="profile-empty-headline">No headline yet.</p>`}
            ${d.headlines.length === 1 ? html`<p class="field-help" data-testid="profile-last-headline">Your profile needs at least one headline (every resume prints one under your name), so this one can't be deleted: edit it instead.</p>` : nothing}
            ${this.sectionForm('headline')} ${this.sectionAddButton('headline')}
          </section>
          <section class="panel" aria-labelledby="h-p-sum"><h2 id="h-p-sum">Summaries</h2>
            ${d.summaries.length ? d.summaries.map((s, i) => this.item(s, `summary ${i + 1}`, nothing, false, false, this.sectionDelete('summary', i, `summary ${i + 1}`))) : html`<p class="pempty" data-testid="profile-empty-summary">No summary yet. Your resumes are built without a Summary section; add one to print it.</p>`}
            ${d.summaries.length === 1 ? html`<p class="field-help" data-testid="profile-last-summary">This is your last summary. If you delete it, new resumes are built without a Summary section.</p>` : nothing}
            ${this.sectionForm('summary')} ${this.sectionAddButton('summary')}
          </section>
          <section class="panel" aria-labelledby="h-p-skills">
            <h2 id="h-p-skills">Skills</h2>
            ${d.skills.length
              ? d.skills.map((g, i) => html`<div class="pgroup"><h3 class="sub">${g.category}</h3>${this.item(g, `${g.category} skills`, nothing, false, false, this.sectionDelete('skills', i, `${g.category} skills group`))}</div>`)
              : html`<p class="pempty" data-testid="profile-empty-skills">No skills yet. Add a group below, or import them under Your links and resume above.</p>`}
            ${this.sectionForm('skills')} ${this.sectionAddButton('skills')}
          </section>
        </div>
        <div class="col">
          <section class="panel" aria-labelledby="h-p-exp">
            <h2 id="h-p-exp">Experience</h2>
            ${d.experience.length ? nothing : html`<p class="pempty" data-testid="profile-empty-role">No roles yet. Add one below, or import your resume under Your links and resume above.</p>`}
            ${d.experience.map(
              (r) => html`<div class="pgroup pentry ${this.flash === r.id ? 'improve-target' : ''}" data-id=${r.id}>
                ${this.entryHead('role', r, d.experience.length, [this.dates(r.dates), r.location, `up to ${r.max_bullets} bullets`].filter(Boolean).join(' · '))}
                ${r.bullets.length ? nothing : html`<p class="pempty">No bullets yet. Add the first one.</p>`}
                ${r.bullets.map((b, i) => this.bullet(r, b, i))} ${this.adding === r.index ? this.addForm(r.index) : nothing}
                <div class="actions" ?hidden=${this.adding === r.index}>
                  <button type="button" class="btn sm" data-testid="add-bullet-${r.index}" data-tutorial="profile-add-bullet" aria-label="Add bullet to ${r.title} · ${r.company}" ?disabled=${this.busy} @click=${() => {
                      this.closeAdd();
                      this.closeEntry();
                      this.closeSection();
                      this.closeProjectAdd();
                      this.adding = r.index;
                      void this.updateComplete.then(() => this.querySelector<HTMLTextAreaElement>(`[data-add-role="${r.index}"] textarea`)?.focus());
                    }}>
                    <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add bullet
                  </button>
                </div>
              </div>`,
            )}
            ${this.entryAddButton('role')}
          </section>
          <section class="panel" aria-labelledby="h-p-proj">
            <h2 id="h-p-proj">Projects</h2>
            ${d.projects.length ? nothing : html`<p class="pempty" data-testid="profile-empty-projects">No projects yet. Add one below.</p>`}
            ${d.projects.map(
              (p) => html`<div class="pgroup pentry ${this.flash === p.id ? 'improve-target' : ''}" data-id=${p.id}>
                ${this.entryHead('project', p, d.projects.length, [p.stack, this.dates(p.dates ?? '')].filter(Boolean).join(' · '))}
                ${p.bullets.map((b, i) =>
                  this.item(
                    b,
                    `bullet ${i + 1} of ${p.name}`,
                    nothing,
                    false,
                    false,
                    p.bullets.length > 1
                      ? html`<hud-confirm-delete
                          size="sm"
                          item="bullet ${i + 1} of ${p.name}"
                          ?disabled=${this.busy}
                          @armed-change=${(e: CustomEvent<{ armed: boolean }>) => this.onArmed(e)}
                          @hud-confirm=${() => void this.op({ op: 'delete', id: b.id }, 'Bullet deleted. Undo last change brings it back.', '[data-testid="profile-undo"]')}
                        ></hud-confirm-delete>`
                      : nothing,
                  ),
                )}
                ${this.addingProject === p.index ? this.projectAddForm(p.index) : nothing}
                <div class="actions" ?hidden=${this.addingProject === p.index}>
                  <button type="button" class="btn sm" data-testid="add-proj-bullet-${p.index}" aria-label="Add bullet to ${p.name}" ?disabled=${this.busy} @click=${() => {
                      this.closeAdd();
                      this.closeEntry();
                      this.closeSection();
                      this.closeProjectAdd();
                      this.addingProject = p.index;
                      void this.updateComplete.then(() => this.querySelector<HTMLTextAreaElement>(`[data-add-project="${p.index}"] textarea`)?.focus());
                    }}>
                    <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add bullet
                  </button>
                </div>
              </div>`,
            )}
            ${this.entryAddButton('project')}
          </section>
          <section class="panel" aria-labelledby="h-p-edu">
            <h2 id="h-p-edu">Education</h2>
            ${(d.education ?? []).length ? nothing : html`<p class="pempty" data-testid="profile-empty-edu">No education yet. Add a school or course below.</p>`}
            ${(d.education ?? []).map(
              (e) => html`<div class="pgroup pentry ${this.flash === e.id ? 'improve-target' : ''}" data-id=${e.id}>
                ${this.entryHead('edu', e, (d.education ?? []).length, [this.dates(e.dates), e.location].filter(Boolean).join(' · '))}
              </div>`,
            )}
            ${this.entryAddButton('edu')}
          </section>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-profile': HudSettingsProfile;
  }
}
