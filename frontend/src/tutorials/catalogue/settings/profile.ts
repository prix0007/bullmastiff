import { DEMO_HEADLINE, DEMO_NEW_BULLET } from '../../demo-data';
import type { TutorialDef } from '../../types';
import { onTab, press, sel, shown, typeInto, waitFor } from './helpers';

const onProfile = onTab('profile', 'profile-undo');

/**
 * Round 13 (b4-3): the bullet rows the Pin and Add steps talk about stay in view: the first one (the
 * bullet Pin acts on), then the whole group of the first role's bullets.
 */
const BULLETS = ['.pitem.bullet', '.pgroup:has(.pitem.bullet)'];

/** The headline editor open (Resume and Back start on a fresh demo profile). */
async function editing(): Promise<void> {
  await onProfile();
  if (!shown('profile-text')) await press(sel('profile-edit'));
  await waitFor(sel('profile-text'), 3000);
}

/**
 * Settings → Profile (T2c): on a demo profile shown instead of yours, edit a line everywhere, pin a
 * bullet, add one, read where stale resumes are rebuilt and undo the last change. Your profile is never shown
 * or changed, and nothing is rebuilt.
 */
export const settingsProfile: TutorialDef = {
  id: 'settings-profile',
  title: 'Settings → Profile',
  area: 'settings-profile',
  summary: 'On a demo profile: edit a line, pin and add bullets, Undo, and where to rebuild stale resumes.',
  minutes: 3,
  entry: { stage: 'settings', sub: 'profile' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'edit',
      target: 'profile-edit',
      instruction: 'Click Edit on the headline',
      detail: 'This is a demo profile: yours is not shown or changed in the tutorial. Every resume is built from the real one here.',
      setup: onProfile,
      until: { kind: 'appears', selector: '[data-tutorial="profile-text"]' },
      showMe: async () => {
        await press(sel('profile-edit'));
      },
    },
    {
      kind: 'do',
      id: 'text',
      target: 'profile-text',
      instruction: 'Change the headline text',
      detail: 'Keep it true: resumes only ever use what is in your profile.',
      setup: editing,
      until: { kind: 'input', test: (v) => v.trim().length > 0 },
      showMe: async () => {
        await typeInto(sel('profile-text'), DEMO_HEADLINE);
      },
    },
    {
      kind: 'do',
      id: 'save',
      target: 'profile-save',
      instruction: 'Click Save everywhere',
      detail: 'For real it changes the line in your profile file (with a backup) for every future build.',
      setup: editing,
      until: { kind: 'signal', name: 'settings:profile-saved' },
      showMe: async () => {
        await press(sel('profile-save'));
      },
    },
    {
      kind: 'do',
      id: 'pin',
      target: 'profile-pin',
      instruction: 'Click Pin on a bullet',
      detail: 'A pinned bullet is always included. The number beside it sets its priority.',
      // Round 11 (Y7): the card keeps the priority number it names in view.
      clear: ['profile-priority', ...BULLETS],
      setup: onProfile,
      until: { kind: 'signal', name: 'settings:profile-saved' },
      showMe: async () => {
        await press(sel('profile-pin'));
      },
    },
    {
      kind: 'do',
      id: 'add',
      target: 'profile-add-bullet',
      instruction: 'Add a bullet',
      clear: BULLETS,
      detail: 'Press Add bullet, type a true, specific line, then press Add.',
      until: { kind: 'signal', name: 'settings:profile-saved' },
      showMe: async () => {
        if (!(await waitFor(sel('profile-new-bullet'), 100))) await press(sel('profile-add-bullet'));
        await typeInto(sel('profile-new-bullet'), DEMO_NEW_BULLET);
        await press(sel('profile-add'));
      },
    },
    {
      kind: 'point',
      id: 'rebuild',
      target: 'profile-rebuild',
      instruction: 'Read where stale resumes are rebuilt',
      detail: 'Edits apply to new builds. Resumes built before an edit show as stale in Resumes; this link opens it, where Rebuild all stale rebuilds them. It is off in a tutorial.',
    },
    {
      kind: 'do',
      id: 'undo',
      target: 'profile-undo',
      instruction: 'Click Undo last change',
      detail: 'Undo puts back the profile as it was before the last change.',
      until: { kind: 'signal', name: 'settings:profile-undone' },
      showMe: async () => {
        await press(sel('profile-undo'));
      },
    },
  ],
  finish: { message: 'You edited, pinned, added and undid changes on a demo profile. Your own profile is back on screen, unchanged.' },
};
