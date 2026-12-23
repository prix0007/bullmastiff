# `hud-copy-button` (frontend/src/components/hud-copy-button.ts)

```ts
@customElement('hud-copy-button')
class HudCopyButton extends LitElement {
  @property() text = '';                                    // the text to copy (cleaned with toPlainText)
  @property({ attribute: false }) getText: (() => string | Promise<string>) | null = null; // used when text is ''
  @property({ attribute: 'item-title' }) itemTitle = '';    // required: toast + accessible name
  @property() draft: '' | 'approval' | 'send' = '';
  @property() label = 'Copy';
  @property() tooltip = 'Copy the text';
  @property({ reflect: true }) variant: 'secondary' | 'primary' | 'ghost' = 'secondary';
  @property({ reflect: true }) size: 'sm' | 'md' = 'md';
  @property({ type: Boolean, attribute: 'in-modal' }) inModal = false;   // no sl-tooltip: title + aria-label
  @property() signal = '';                                  // a tutorial Signal to emit on success, e.g. 'documents:copied'
  @property({ attribute: 'select-target' }) selectTarget = ''; // selector (in the host's root) to select on failure
  @property() suffix = '';                                  // appended to the toast, e.g. ' (unsaved changes included)'
  copy(): Promise<boolean>;                                 // same as a click; focus is not moved
}
// event: 'hud-copied'  detail { title: string; ok: boolean }  (bubbles, composed)
```

## `frontend/src/lib/clipboard.ts`

```ts
export function toPlainText(raw: string): string;          // contract/plain-text-cases.json
export function copyText(text: string): Promise<boolean>;  // writeText, else the textarea + execCommand fallback
export function canCopyRich(): boolean;                    // 'ClipboardItem' in window && !!navigator.clipboard?.write
export function copyRich(text: string): Promise<boolean>;  // text/plain + escaped text/html (<p>, <ul><li>)
export function copyMessage(title: string, draft: '' | 'approval' | 'send', suffix?: string): string; // contract/copy-messages.json
export function draftFor(item: { kind: string; status: string; needs_approval: boolean }): '' | 'approval' | 'send';
```

## Rendered DOM (secondary, outside a modal)

```html
<sl-tooltip content="Copy the text" trigger="hover">
  <button type="button" class="btn sm" aria-label="Copy Cover letter · Demo Frontend Engineer" data-state="idle">
    <sl-icon name="clipboard" aria-hidden="true"></sl-icon><span class="lbl">Copy</span>
  </button>
</sl-tooltip>
```

The states are `data-state` = `idle`, `busy` (spinner, "Copying…", `aria-busy="true"`) and `done` (`check2`, "Copied", for 1500 ms). The same `<button>` element is kept across every state, so focus never moves.

## Where it is used

| Place | Test id | Props |
|---|---|---|
| A Documents row | `doc-row-copy` | `size="sm"`, `getText` fetches the detail, `draft` from `draftFor(item)`, `data-tutorial="documents-row-copy"` on the first row |
| The reading pane | `doc-copy` | `variant="primary"`, `text`, `signal="documents:copied"`, `data-tutorial="documents-copy"`, `in-modal` below 960 px |
| The reading pane, email subject | `doc-copy-subject` | `size="sm"`, `label="Copy subject"` |
| The generator drawer | `gen-copy` | `in-modal`, `text=d.body`, `draft = approved ? '' : 'approval'` |
| The Letters editor | `letter-copy` | `text` = the current body, `draft = approved ? '' : 'approval'`, `suffix` when dirty |
| The Outreach editor or sent view | `email-copy`, `email-copy-subject` | `draft = sent ? '' : 'send'` |
