import { goTo, press, waitFor } from '../../../lib/bridge';
import { HUD_EVENTS, emit } from '../../../lib/events';
import { jobsDemo } from '../../demo-data';
import type { TutorialDef } from '../../types';
import { key } from '../jobs/steps';

/** Put the demo cards on the board and open Pipeline (idempotent). */
async function onBoard(): Promise<void> {
  jobsDemo.seedApplications();
  emit(HUD_EVENTS.refresh);
  goTo('pipeline');
  await waitFor('[data-tutorial="pipeline-card"], [data-tutorial="pipeline-carried"]', 5000);
}

/** Drag a card onto a column the way a pointer does (native drag and drop events). */
function drag(card: HTMLElement, column: HTMLElement): void {
  const dt = new DataTransfer();
  card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, composed: true, dataTransfer: dt }));
  column.dispatchEvent(new DragEvent('dragover', { bubbles: true, composed: true, cancelable: true, dataTransfer: dt }));
  column.dispatchEvent(new DragEvent('drop', { bubbles: true, composed: true, cancelable: true, dataTransfer: dt }));
  card.dispatchEvent(new DragEvent('dragend', { bubbles: true, composed: true, dataTransfer: dt }));
}

/**
 * Track applications on the board (T2a; Pipeline's Learn this tutorial): move a card by drag, by
 * keyboard (Space, an arrow, Enter) and with Move to…. Demo cards only (the sandbox mocks the list
 * and the move), so no application changes and no feedback event is recorded.
 */
export const pipelineBoard: TutorialDef = {
  id: 'pipeline-board',
  title: 'Track applications on the board',
  area: 'pipeline',
  summary: 'Move an application through Applied, Interview and Offer by drag, by keyboard or with Move to….',
  minutes: 2,
  entry: { stage: 'pipeline' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'drag',
      target: 'pipeline-card',
      instruction: 'Drag a card to Applied',
      // The card must not cover where the card is dropped.
      clear: ['[data-testid="col-applied"]'],
      detail: 'Every resume you build is a card. Drag it to the column it is in now; here the cards are demo ones and nothing is saved.',
      setup: onBoard,
      until: { kind: 'signal', name: 'pipeline:moved' },
      showMe: async () => {
        const card = await waitFor('[data-tutorial="pipeline-card"]');
        const col = await waitFor('[data-testid="col-applied"]');
        if (card && col) drag(card, col);
      },
    },
    {
      kind: 'do',
      id: 'pick',
      target: 'pipeline-card',
      instruction: 'Press Space to pick up a card',
      detail: 'No mouse needed: Tab to a card (Alt+T jumps there from this card) and press Space to pick it up.',
      setup: onBoard,
      until: { kind: 'signal', name: 'pipeline:picked' },
      showMe: async () => {
        const card = await waitFor('[data-tutorial="pipeline-card"]');
        if (!card) throw new Error('no card to pick up');
        card.focus();
        key(card, ' ');
      },
    },
    {
      kind: 'do',
      id: 'drop',
      target: 'pipeline-carried',
      instruction: 'Press → then Enter to drop it',
      detail: 'The arrow keys choose a column (it lights up), Enter drops the card there and Esc cancels.',
      // Round 12 (a7-2): Applied, where the demo card was moved, and the Offer header stay in view;
      // round 11 (Y7): so does the column → lights up. At 1024 the board is two by two and no place
      // keeps all three clear: Applied and Offer come first, so the card goes below, over Interview.
      clear: ['[data-testid="col-applied"]', '[data-testid="col-offer"] h2', '[data-testid="col-interview"]'],
      focus: 'target',
      until: { kind: 'signal', name: 'pipeline:moved' },
      showMe: async () => {
        // Pressing Show me took focus off the card, which puts it down: pick it up again first.
        const card = (await waitFor('[data-tutorial="pipeline-carried"]', 100)) ?? (await waitFor('[data-tutorial="pipeline-card"]'));
        if (!card) throw new Error('no card to move');
        card.focus();
        if (card.dataset.tutorial !== 'pipeline-carried') key(card, ' ');
        await new Promise((r) => setTimeout(r, 50));
        key(card, 'ArrowRight');
        await new Promise((r) => setTimeout(r, 50));
        key(card, 'Enter');
      },
    },
    {
      kind: 'do',
      id: 'menu',
      target: 'pipeline-move-to',
      instruction: 'Use Move to… on a card',
      detail: 'Move to… lists the other columns. Each move counts as feedback for your job ranking (not in this demo).',
      until: { kind: 'signal', name: 'pipeline:moved' },
      showMe: async () => {
        await press('[data-tutorial="pipeline-move-to"]');
        const item = await waitFor('sl-menu-item[value="offer"], sl-menu-item[value="interview"]', 3000);
        item?.click();
      },
    },
  ],
  finish: { message: 'Your real board updates the same way: Outreach and the Inbox also move cards for you. No application was changed.' },
};
