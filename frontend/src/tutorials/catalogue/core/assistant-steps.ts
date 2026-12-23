import { fill, need, pressOrFail, sel, shown, waitFor } from '../comms/helpers';

/**
 * Shared steps of the assistant tutorials (remove-ask-claude-entry-points): the header Assistant
 * button (or ⌘/Ctrl J) is the one way in, and the demo assistant answers in the sandbox.
 */

/** The assistant is open (the header button; a no-op when it already is). */
export async function openPanel(): Promise<void> {
  if (!shown('assistant-input')) await pressOrFail(sel('assistant-toggle'));
  await need(sel('assistant-input'), 4000);
}

/** Send `text` unless the open thread already shows a card for it. */
export async function askOnce(text: string): Promise<void> {
  await openPanel();
  if (shown('assistant-accept') || shown('assistant-undo')) return;
  await fill('assistant-input', text);
  await pressOrFail(sel('assistant-send'));
  await need(sel('assistant-accept'), 8000);
}

/** Press a suggestion chip unless a card is already there. */
export async function pickOnce(chip: string): Promise<void> {
  await openPanel();
  if (shown('assistant-accept') || shown('assistant-undo')) return;
  await pressOrFail(sel(chip), 4000);
  await need(sel('assistant-accept'), 8000);
}

/** The first open card is accepted (its Undo shows). */
export async function acceptOnce(): Promise<void> {
  if (shown('assistant-undo')) return;
  await pressOrFail(sel('assistant-accept'));
  await waitFor(sel('assistant-undo'), 4000);
}
