/**
 * What is active in the app, for the assistant (add-assistant D2). The shell sets the stage on
 * every navigation; a stage sets the selected item. The panel shows it as a chip and sends it
 * with each message. Opening the assistant with a prompt (`openAssistant`) also goes through here.
 */
import { signal } from './signal';
import type { AssistantContext, AssistantContextItem } from './assistant-api';

export const assistantContext = signal<AssistantContext>({ stage: null, item: null });

/** The stage changed: its item no longer applies. */
export function setAssistantStage(stage: string): void {
  const cur = assistantContext.get();
  if (cur.stage === stage) return;
  assistantContext.set({ stage, item: null });
}

/** The stage selected an item (null: nothing selected). */
export function setAssistantItem(item: AssistantContextItem | null): void {
  const cur = assistantContext.get();
  if ((cur.item?.kind ?? null) === (item?.kind ?? null) && (cur.item?.id ?? null) === (item?.id ?? null) && (cur.item?.label ?? null) === (item?.label ?? null)) return;
  assistantContext.set({ ...cur, item });
}

/** Open the assistant, optionally with a prompt in the composer (not sent) and an item as context. */
export interface OpenRequest {
  prompt?: string;
  item?: AssistantContextItem | null;
  /** Where focus goes back when the assistant closes (default: what had focus when it opened). */
  opener?: HTMLElement | null;
}

export const ASSISTANT_OPEN = 'hud-assistant-open';
/** Asks the shell to close the assistant (an entry that toggles it, add-assistant 7.1). */
export const ASSISTANT_CLOSE = 'hud-assistant-close-request';

/** Whether the assistant is open (the shell sets it): entries that open it say so. */
export const assistantOpen = signal(false);
/** Whether the assistant is open as the side panel beside the stage (from 1024px, D1): a narrow
 * stage then shows only what the assistant is about (Resumes: the resume). The shell sets it. */
export const assistantSide = signal(false);

export function closeAssistant(): void {
  window.dispatchEvent(new CustomEvent(ASSISTANT_CLOSE));
}

export function openAssistant(req: OpenRequest = {}): void {
  if (req.item !== undefined) setAssistantItem(req.item);
  window.dispatchEvent(new CustomEvent<OpenRequest>(ASSISTANT_OPEN, { detail: req }));
}
