import { press } from '../../../lib/bridge';
import { HUD_EVENTS, emit } from '../../../lib/events';
import { jobsDemo } from '../../demo-data';
import type { TutorialDef } from '../../types';

/** Put the two demo notifications in the bell (idempotent: it runs again on Back and Resume). */
async function seed(): Promise<void> {
  jobsDemo.seedNotifications();
  emit(HUD_EVENTS.notificationsRefresh);
}

/**
 * Notifications bell (T2a): open it, mark one read, mark all read, open a match in Jobs. Two demo
 * notifications are put in the bell for it (the sandbox mocks notifications); the user's real ones
 * are not shown, read or changed.
 */
export const bell: TutorialDef = {
  id: 'bell',
  title: 'Notifications bell',
  area: 'jobs',
  summary: 'Open new matches from your saved searches, and mark them read.',
  minutes: 2,
  entry: { stage: 'jobs' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'open',
      target: 'notif-bell',
      instruction: 'Open the bell',
      detail: 'Its number counts unread notifications: new matches your saved searches found. These two are demo ones.',
      setup: seed,
      until: { kind: 'signal', name: 'bell:opened' },
      showMe: async () => {
        await press('[data-tutorial="notif-bell"]');
      },
    },
    {
      kind: 'do',
      id: 'read-one',
      target: 'notif-item-read',
      instruction: 'Mark one as read',
      detail: 'The tick marks one notification read without opening it.',
      until: { kind: 'signal', name: 'bell:read-one' },
      showMe: async () => {
        await press('[data-tutorial="notif-item-read"]');
      },
    },
    {
      kind: 'do',
      id: 'read-all',
      target: 'notif-read-all',
      instruction: 'Mark all read',
      detail: 'Clears the count in one go. The notifications stay listed.',
      until: { kind: 'signal', name: 'bell:read-all' },
      showMe: async () => {
        await press('[data-tutorial="notif-read-all"]');
      },
    },
    {
      kind: 'do',
      id: 'open-match',
      target: 'notif-item',
      instruction: 'Open a match in Jobs',
      detail: 'A notification opens that run’s listings in Jobs, the new ones marked New.',
      until: { kind: 'signal', name: 'jobs:run-shown' },
      showMe: async () => {
        await press('[data-tutorial="notif-item"]');
      },
    },
  ],
  finish: { message: 'New matches from your saved searches show up in the bell, announced without taking focus. No real notification was read.' },
};
