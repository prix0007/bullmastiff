/**
 * Keep the assistant's selected item in step with a stage's own selection (add-assistant D2,
 * tasks 6.4): Pipeline's focused card, Outreach's open contact or application, Inbox's open reply.
 * The shell clears the item on every stage change; while this stage is the active one, the
 * stage's selection is put back. Selecting nothing leaves the item empty.
 */
import { assistantContext, setAssistantItem } from './assistant-context';
import type { AssistantContextItem } from './assistant-api';

export interface ItemTracker {
  /** Call after the stage's selection changed. */
  sync(): void;
  /** Stop following the context (disconnectedCallback). */
  off(): void;
}

export function trackAssistantItem(stage: string, current: () => AssistantContextItem | null): ItemTracker {
  const sync = () => {
    if (assistantContext.get().stage !== stage) return;
    setAssistantItem(current());
  };
  const off = assistantContext.subscribe((c) => {
    if (c.stage === stage && !c.item) sync();
  });
  return { sync, off };
}
