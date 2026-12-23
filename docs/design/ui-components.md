# UI components: which control for which job

The standard controls of the HUD (OpenSpec change `polish-ui-components`, decisions D1-D15). The live version of every snippet is the kit page's "Standard controls" section (`cd frontend && npm run dev`, then `/kit.html`).

## Imports

```ts
import { controlStyles, panelStyles, dialogStyles } from '../../components/styles';
import { formStyles } from '../../components/form-styles';
import { BREAKPOINTS, below } from '../../design/breakpoints'; // only for matchMedia

static override styles = [controlStyles, formStyles, panelStyles, css`/* local layout only */`];
```

`controlStyles` already includes the Shoelace part theme (`components/sl-parts.ts`), so menus, selects, radios, switches, badges, tooltips and `sl-dialog` look right inside your shadow root. Don't restyle `sl-*` parts locally.

## Which control

| Job | Use |
|---|---|
| Action | `<button class="btn">` (`.primary` once per panel; an intent from [Button intents](#button-intents) with `.solid` or `.ghost`; `.ghost`, `.sm`, `.lg`, `.icon-only`; add `.close` to an icon-only close) |
| Toggle button | `.btn` with `aria-pressed="true|false"` |
| Menu (Move to, Generate, Help, Learn this) | `sl-dropdown` + `sl-menu` + `sl-menu-item` |
| One of more than 5, or a dynamic list | `sl-select` + `sl-option`, `hoist`; `size="small"` in toolbars |
| One of 2-4 | `sl-radio-group` + `sl-radio-button` |
| One of several long labels | `sl-radio-group` + `sl-radio` |
| On/off setting | `sl-switch` (not `.switch-track`) |
| Multi-select item | `<input type="checkbox" class="check">` in `label.check-row`; `sl-checkbox` only for indeterminate |
| Hint for an icon-only button or truncated text | `sl-tooltip` (`title=` only on static text). Inside a modal (drawer, dialog, viewer): no sl-tooltip, a plain `title` plus `aria-label` (a shown sl-tooltip eats Esc). On an element that moves between clicks (row, card, toast, confirm): `trigger="hover"` (else its hover bridge can swallow the click). |
| Unavailable action with a reason (busy, blocked) | `aria-disabled="true"` (plus `aria-busy` while busy) and a guard in its handler, not `disabled`: a disabled button gets no hover or focus, so its `sl-tooltip` never shows and keyboard users lose their place. Use `trigger="hover focus"` on its tooltip. `.btn[aria-disabled='true']` is styled like `:disabled` |
| Copy text (a letter, an email, a generated document) | `hud-copy-button` (`item-title` required, `text` or `getText`, `draft="approval|send"` for a draft, `in-modal` inside a drawer or dialog, `size="sm"` on rows). Copies clean plain text from data, keeps focus on itself, toasts and announces "Copied: …" (add-documents-library D10) |
| Tag | `hud-chip` |
| Count or status | `sl-badge` |
| Show more | `<details class="disclosure">` |
| A long instruction or help text (past ~90 characters) | A short visible line + `hud-info-tip` (`text` = the full text, `label` = "About …"; `in-modal` inside a drawer, dialog, the wizard or the viewer; `trigger="hover"` on an element that moves). See [Long instructions](#long-instructions) |
| Busy | `<span class="spin" aria-hidden="true"></span>` + text |
| Shortcut | `<kbd>` |
| Panel | `section.panel` + `header.panel-head` |
| Empty, error, loading | `hud-state` (`kind`, `heading`, `message`, `slot="action"`); `compact` for an empty list inside a panel (one row, the action inline) |
| Two-step delete | `hud-confirm-delete` (`variant="rest|outline"`: a red ghost or a red outline at rest, solid red when armed; `icon-only`); listen to `armed-change` to mirror its state |
| Field | `.field` > `.field-label` + control + `.field-help` / `.field-error` |
| Dialog | native `dialog.dlg` with `dialogStyles`, or `sl-dialog` |
| Tabs | The hand-made `role="tablist"` strip (`button[role="tab"]` with `aria-selected`, arrow keys, a scrolling row) in Settings and Activity is the sanctioned pattern, not `sl-tab-group`: it keeps the hash routes and the light-DOM tab panels. New tabs copy it. |
| A before/after change | `hud-diff` (`.oldText`, `.newText`): `del`/`ins` with strike, underline, a −/+ glyph and hidden "removed:"/"added:" words, never colour alone; "Show before and after" disclosure. D15. |
| A value on a scale (Ranking weights) | The native `<input type="range">` with `accent-color` and an `<output>` beside it is the sanctioned exception (Shoelace's `sl-range` adds nothing here). |

## Button intents

An action's colour says what kind of action it is. Colour is never the only cue: every intent keeps its icon (trash, check, stars…) and its label. Each intent has three forms:

- **outline** `btn <intent>`: coloured text and border, a tint on hover;
- **solid** `btn <intent> solid`: the one action of its group (a confirm's last button), filled, with `--intent-ink` text; disabled, it is a plain button again;
- **ghost** `btn ghost <intent>`: coloured text, no border at rest; for secondary actions in a list or a toolbar.

Don't over-colour: one coloured action per group at most. Cancel, Close, Edit, Save draft, Reject and Not now stay neutral (`btn` or `btn ghost`); in a confirm, Cancel is a ghost and comes first, the action last.

| Intent | Token | Use it for | Examples |
|---|---|---|---|
| primary | `--accent` (amber) | The main neutral action of a panel (once per panel) | Launch, Save, Search, Preview PDF |
| danger | `--bad` (red) | Destructive or irreversible actions | Every Delete or Remove (`hud-confirm-delete`: red ghost, solid when armed), Disconnect Gmail, Delete everything, Apply again anyway, an assistant card that removes something |
| success | `--ok` (green) | Positive commits | Approve (letters, documents, a cover letter in auto-apply), Accept and Accept all on assistant cards, Submit application, Mark as applied |
| warning | `--warn` (orange) | Risky but not destructive | Replace a document with a new draft (overwrite), Show anyway, Reset to defaults |
| info | `--info` (blue) | Information and navigation; info notices | Show me (tutorials), Learn this, Why this ranks, Go to item, Open listing; `.hint.info` notices such as "Showing jobs you can apply to from India…" |
| ai | `--ai` (violet) | Actions that call Claude | The title bar's Assistant button, the assistant's Send and suggestions, Rank with Claude, Rank more with Claude, the ranking offer's Turn on, Generate draft |

Decisions (button-intents): `--warn` was the same amber as `--accent`, so a warning read as a primary; it is now its own orange (#f5883a), and `--bad` a clearer red (#ef6a6a) so the two stay apart. Every intent is >= 4.5:1 as text on `--bg`, `--panel` and `--panel-3`, `--intent-ink` is >= 4.5:1 on each fill, and every pair is at least 20 apart in CIE Lab (`frontend/test/button-intents.test.ts`). Under colour-vision deficiencies some pairs come close (red/green for deuteranopia, blue/violet for protanopia, amber/orange for both); the icon and the label carry the meaning there. The HUD has one theme (dark): a light theme is a non-goal (`design/tokens.css`). A destructive `sl-menu-item` gets `class="danger"` (red label and icon).

## Markup

Toggle and disclosure buttons:

```html
<button class="btn sm" type="button" aria-pressed=${on ? 'true' : 'false'}>Remote</button>
<button class="btn sm" type="button" aria-expanded=${open ? 'true' : 'false'} aria-controls="filters">
  Filters <sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
</button>
```

Menu:

```html
<sl-dropdown hoist @sl-select=${(e) => this.move(e.detail.item.value)}>
  <button class="btn sm" slot="trigger" type="button">Move to <sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon></button>
  <sl-menu>
    <sl-menu-item value="applied"><sl-icon slot="prefix" name="send" aria-hidden="true"></sl-icon>Applied<kbd slot="suffix">A</kbd></sl-menu-item>
    <sl-menu-item value="offer" disabled>Offer</sl-menu-item>
  </sl-menu>
</sl-dropdown>
```

Select (toolbar small; in a form drop `size` and use `label`):

```html
<sl-select size="small" hoist aria-label="Sort by" .value=${this.sort} @sl-change=${(e) => (this.sort = e.target.value)}>
  <sl-option value="score">Best match</sl-option>
  <sl-option value="date">Newest</sl-option>
</sl-select>
```

Segmented choice and long-label radios:

```html
<sl-radio-group size="small" label="Show" name="show" .value=${this.show} @sl-change=${(e) => (this.show = e.target.value)}>
  <sl-radio-button value="all">All</sl-radio-button>
  <sl-radio-button value="new">New</sl-radio-button>
</sl-radio-group>

<sl-radio-group label="When a match arrives" name="arrive" value="notify">
  <sl-radio value="notify">Notify me and keep it in Jobs</sl-radio>
  <sl-radio value="silent">Keep it in Jobs without a notification</sl-radio>
</sl-radio-group>
```

Switch, checkbox, badge, tooltip:

```html
<sl-switch ?checked=${on} @sl-change=${(e) => (this.on = e.target.checked)}>Use learned ranking</sl-switch>
<label class="check-row"><input type="checkbox" class="check" .checked=${remote} /> Remote only</label>
<sl-checkbox ?indeterminate=${some} ?checked=${all}>Select all</sl-checkbox>
<sl-badge variant="neutral" pill>12</sl-badge>   <!-- primary | success | warning | danger | neutral -->
<sl-tooltip content="More actions">
  <button class="btn ghost icon-only sm" type="button" aria-label="More actions"><sl-icon name="three-dots-vertical" aria-hidden="true"></sl-icon></button>
</sl-tooltip>
```

Disclosure, spinner, kbd:

```html
<details class="disclosure"><summary>Why this ranks here</summary><p>…</p></details>
<span role="status"><span class="spin" aria-hidden="true"></span> Saving…</span>
Press <kbd>⌘</kbd><kbd>K</kbd>
```

Panel and fields (`formStyles` + `panelStyles`):

```html
<section class="panel" aria-labelledby="p-t">
  <header class="panel-head"><h2 class="panel-title" id="p-t">Preferences</h2>
    <div class="panel-actions"><button class="btn sm" type="button">Reset</button></div></header>
  <div class="field">
    <label class="field-label" for="title">Job title</label>
    <input id="title" class="field-input" aria-describedby="title-help" aria-invalid=${bad ? 'true' : 'false'} />
    <p class="field-help" id="title-help">Shown on the cover letter.</p>
    ${bad ? html`<p class="field-error" id="title-err">Enter a title</p>` : nothing}
  </div>
  <div class="field">
    <label class="field-label" for="note">Note <span class="opt">(optional)</span></label>
    <textarea id="note" class="field-input" data-size="sm"></textarea>  <!-- sm | md (default) | lg -->
  </div>
</section>
```

Native dialog (`dialogStyles`): the modal standard (p7) is built in: radius-lg, a head with a divider, a sentence-case `--fs-lg` title, the close at the top right (44px at 390), Cancel first and the primary last. A confirm's destructive action is `.btn.danger.solid`, last.

```html
<dialog class="dlg" aria-labelledby="d-t">
  <header class="dlg-head"><h2 class="dlg-title" id="d-t">Save this search</h2>
    <sl-tooltip content="Close"><button class="btn ghost icon-only sm dlg-close" type="button" aria-label="Close"><sl-icon name="x-lg" aria-hidden="true"></sl-icon></button></sl-tooltip></header>
  <div class="dlg-body">…</div>
  <footer class="dlg-foot"><button class="btn" type="button">Cancel</button><button class="btn primary" type="button">Save</button></footer>
</dialog>
```

`sl-dialog` needs nothing extra: the width (`--dialog-w`), the sentence-case title and the footer gap are in `sl-parts` (every shadow root) and global. Put the buttons in `slot="footer"`.

`hud-drawer`: put Save/Cancel in `slot="footer"` for a sticky footer under the scrolling body (the Jobs Preferences drawer drives the form's `save()`, `discard()`, `dirty`, `saving`, `stateText` and `prefs-state`).

## Long instructions

OpenSpec change `ui-concise-instructions`. A panel shows a short line that keeps the point; the full text sits one hover, focus or tap away in `hud-info-tip` (`components/hud-info-tip.ts`):

```html
<p class="hint">
  Use a Google <b>app password</b>, kept in the macOS Keychain.<hud-info-tip
    label="About app passwords"
    text="Use a Google app password (Google Account → Security → 2-Step Verification → App passwords). It is kept in the macOS Keychain and never shown again. Nothing is sent without your confirmation."
  ></hud-info-tip>
</p>
```

- **Outside a modal** it is a ghost `info-circle` button (24px, `--target-min`, keyboard-focusable) in a hoisted `sl-tooltip` (`hover focus`; Esc closes it). The button is named by `label` and described (`aria-describedby`) by a visually hidden copy of `text`, so a screen reader reads the full text with the tooltip closed.
- **Inside a modal** (`in-modal`: every `hud-drawer`, native dialog, the first-run wizard, the viewer) it is a small inline "More info" `details.disclosure` (`summary` to rename it) whose text opens below: no `sl-tooltip`, which would eat the dialog's Esc (D6). A form shared by a page and a drawer binds it: `?in-modal=${this.embedded}`.
- **On an element that moves** between clicks (rows, cards): `trigger="hover"`.
- Use attribute binding (`text=…`), so tests can read it; E2E read the text with `infoTipText()` (`e2e/ui.js`).
- The short line is honest: it keeps what leaves the computer, the limit, the point; the tip holds the original text unchanged. Links and buttons stay in the visible line (a tooltip holds plain text).

**Keep visible, never in a tip:** errors; confirmation questions; what an irreversible action does (send, submit and delete confirms, Delete everything's backup notice, Apply again, the auto-apply review, user-gated assistant cards, the last headline or summary); the Rank with Claude consent line; empty-state calls to action; tutorial coach text and demo-mode notes; the assistant's answers; status lines; help already shown only on request.

**The hint lint** (`scripts/hint-lint.ts`, run by `test/concise-instructions.test.ts`) fails on a `<p>`, a hint-like element (`.hint`, `.note`, `.field-help`, `.wiz-hint`, `.intro`…), a `slot="help-text"` element or a `help-text` attribute showing more than 90 characters outside `hud-info-tip`, unless it is on the test's `KEEP_VISIBLE` list with a reason; a stale entry fails too. Copy held in a constant (`${INTRO}`) is not seen: convert it by hand.

## Tokens

- Icons: `--icon-sm` 14, `--icon-md` 16 (buttons, menus), `--icon-lg` 28. Inline `sl-icon` is 1em; use `class="icon-sm|icon-md|icon-lg"` to change it.
- Focus: `outline: var(--focus-outline); outline-offset: var(--focus-outline-offset)`; `box-shadow: var(--focus-ring-inset)` where an outline would be clipped. Don't use `--focus-ring` in new code.
- Surfaces: `--radius-panel`, `--scrim` for every backdrop, `--z-popover` for floating UI, `--dialog-w` / `--dialog-w-lg`.
- Targets: `--target-min` (24px, every control; `sl-switch` and `sl-select` included), `--target-touch` (44px, an icon-only close at 390).
- Rows: `--menu-item-h`, `--menu-item-px`; textareas: `--textarea-sm|md|lg`.
- Breakpoints: 600 / 960 / 1280. Write `@media (max-width: 599px)`, `(max-width: 959px)`, `(max-width: 1279px)` or the `min-width` form. The token lint fails on any other width (480, 900, 1099, 1100 and 1200 are grandfathered until migrated) and on an undefined `--sp-*` or `--fs-*` token.
