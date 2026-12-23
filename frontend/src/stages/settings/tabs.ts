/**
 * Settings tabs, in order. Each lives in the hash: #settings-<id> (the old UI's form). `short` is the
 * visible label below 1100px, so the row fits on one line at 1024 (audit round 8, V2); the full label
 * stays the tab's accessible name and contains the short one (WCAG 2.5.3).
 */
export const SETTINGS_TABS = [
  { id: 'account', label: 'Account' },
  { id: 'profile', label: 'Profile' },
  { id: 'resume', label: 'Resume defaults', short: 'Resume' },
  { id: 'connections', label: 'Connections' },
  { id: 'sources', label: 'Job sources', short: 'Sources' },
  { id: 'preferences', label: 'Preferences' },
  { id: 'saved', label: 'Saved searches', short: 'Saved' },
  { id: 'learning', label: 'Learning' },
  { id: 'privacy', label: 'Privacy & data', short: 'Privacy' },
] as const;

export type TabId = (typeof SETTINGS_TABS)[number]['id'];

export function isTab(id: string | undefined): id is TabId {
  return SETTINGS_TABS.some((t) => t.id === id);
}

export function tabFromRoute(rest: readonly string[]): TabId {
  const id = rest[0];
  return isTab(id) ? id : 'account';
}
