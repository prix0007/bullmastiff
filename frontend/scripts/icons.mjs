// Copies the Bootstrap Icons (MIT, bundled with Shoelace) the HUD uses into public/, so they are
// served locally from /shoelace/assets/. Add a name here when a component uses a new icon
// (test/icons.test.ts fails on any literal <sl-icon name> that is not copied). One list for the
// whole HUD: the per-branch lists of the p4 port branches were folded in at T3.
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const src = 'node_modules/@shoelace-style/shoelace/dist/assets/icons';
const out = 'public/shoelace/assets';

// <sl-icon name="..."> (default library).
const ICONS = [
  'activity', 'arrow-clockwise', 'arrow-counterclockwise', 'arrow-down', 'arrow-left', 'arrow-repeat',
  'arrow-right', 'arrow-up', 'arrows-angle-contract', 'arrows-angle-expand', 'arrows-fullscreen', 'award',
  'bell', 'bookmark', 'box-arrow-up-right', 'briefcase', 'check-circle', 'check2', 'chevron-down',
  'chevron-up', 'clipboard', 'download', 'envelope-check', 'envelope-exclamation', 'exclamation-circle',
  'exclamation-triangle', 'file-earmark-pdf', 'file-earmark-text', 'floppy', 'fullscreen', 'gear', 'hammer',
  'hand-thumbs-down', 'hand-thumbs-up', 'hand-thumbs-up-fill', 'hourglass-split', 'inbox', 'info-circle', 'keyboard', 'link-45deg', 'paperclip', 'patch-check', 'pencil',
  'pencil-square', 'person-badge', 'person-plus', 'pin-angle', 'pin-angle-fill', 'play-fill', 'plug',
  'plus-lg', 'question-circle', 'reply', 'search', 'send', 'send-check', 'sliders', 'star', 'star-fill',
  'stars', 'stop-fill', 'trash3', 'x-circle', 'x-lg',
];
// p4 T4b (Pipeline and the command palette), kept apart so parallel branches merge cleanly.
const T4B_ICONS = ['kanban', 'arrows-move'];
// add-feature-tutorials T1: Learn this, the nudge and the Help menu.
const TUT_ICONS = ['mortarboard', 'lightbulb', 'life-preserver'];
// Round 10 (round-9 W2): the Pipeline disclosures' marker.
const R10_ICONS = ['chevron-right'];
// add-auto-apply: the review card and the details panel.
const APPLY_ICONS = ['clipboard-check', 'person-check', 'window', 'magic'];
// polish-ui-components G0: icons the G1-G9 groups need for menus, disclosures, status and dialogs.
const POLISH_ICONS = [
  'chevron-down', 'chevron-right', 'chevron-up', 'chevron-left', 'check2-circle', 'check-lg', 'info-circle',
  'info-circle-fill', 'exclamation-octagon', 'exclamation-circle', 'keyboard', 'paperclip', 'arrow-counterclockwise',
  'pin', 'pin-fill', 'three-dots', 'three-dots-vertical', 'x-lg', 'x-circle-fill', 'dash-lg', 'funnel', 'sort-down',
  'list-ul', 'calendar3', 'clock', 'tag', 'copy', 'upload', 'eye', 'eye-slash', 'question-circle-fill',
];
// add-documents-library (D9): Group by job, and Copy as rich text.
const LIBRARY_ICONS = ['collection', 'file-richtext'];
// improve-job-search Track C: "Show without Claude" and the "Check eligibility" chip.
const JOBS_V2_ICONS = ['skip-forward', 'geo-alt'];
// ask-claude-improve (D13, D15): Accept all and Blocked, now on the assistant's cards (the improve
// panel and its Go to item icon left with remove-ask-claude-entry-points).
const IMPROVE_ICONS = ['check2-all', 'shield-x'];
// add-assistant: the context chip and the web chips (Chat with Claude's icon left with
// remove-ask-claude-entry-points).
const ASSISTANT_ICONS = ['crosshair', 'globe2'];
// add-assistant-auto-accept: the Auto-accept badge and line, and "Needs your OK".
const AUTO_ACCEPT_ICONS = ['lightning-charge', 'hand-index'];
// assistant-full-coverage: a user-gated card's submit or mark-applied.
const FULL_COVERAGE_ICONS = ['check2-square'];
// job-index phase B and E: the empty index's call to action, and the aggregator keys.
const JOB_INDEX_ICONS = ['database-add', 'key'];
// gmail-ack-flow: a waiting email on a Pipeline card.
const ACK_FLOW_ICONS = ['envelope'];
// Shoelace's internal "system" library (normally inline data: URIs) -> the closest Bootstrap icon.
const SYSTEM = {
  caret: 'chevron-down', check: 'check-lg', 'chevron-down': 'chevron-down', 'chevron-left': 'chevron-left',
  'chevron-right': 'chevron-right', copy: 'copy', eye: 'eye', 'eye-slash': 'eye-slash', eyedropper: 'eyedropper',
  'grip-vertical': 'grip-vertical', indeterminate: 'dash-lg', 'person-fill': 'person-fill', 'play-fill': 'play-fill',
  'pause-fill': 'pause-fill', radio: 'circle-fill', 'star-fill': 'star-fill', 'x-lg': 'x-lg', 'x-circle-fill': 'x-circle-fill',
};

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'icons'), { recursive: true });
mkdirSync(join(out, 'system'), { recursive: true });
for (const name of new Set([...ICONS, ...T4B_ICONS, ...TUT_ICONS, ...R10_ICONS, ...POLISH_ICONS, ...LIBRARY_ICONS, ...JOBS_V2_ICONS, ...IMPROVE_ICONS, ...APPLY_ICONS, ...ASSISTANT_ICONS, ...AUTO_ACCEPT_ICONS, ...FULL_COVERAGE_ICONS, ...JOB_INDEX_ICONS, ...ACK_FLOW_ICONS])) copyFileSync(join(src, `${name}.svg`), join(out, 'icons', `${name}.svg`));
for (const [name, from] of Object.entries(SYSTEM)) copyFileSync(join(src, `${from}.svg`), join(out, 'system', `${name}.svg`));
console.log(`icons: ${readdirSync(join(out, 'icons')).length} + ${readdirSync(join(out, 'system')).length} system`);
