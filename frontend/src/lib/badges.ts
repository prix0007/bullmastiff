import { signal } from './signal';
import { onSandboxChange } from './sandbox-events';

/**
 * Sidebar count badges per stage id (p4 T2c): Outreach = follow-ups due, Inbox = unseen replies.
 * The outreach store publishes them; the shell's stage nav renders `nav-badge-<id>` from this
 * signal, with its accessible name.
 *
 * Round 10 (X3): the badges are real chrome, outside the stage and without a Tutorial mark, so a
 * tutorial's sandboxed answers never reach them. While the sandbox is on the last real values are
 * held (and kept on screen); counts published meanwhile are dropped; they are restored when it
 * turns off, and the stores' reload of real data publishes again from there.
 */
export const stageBadges = signal<Readonly<Record<string, number>>>({});

let held: Readonly<Record<string, number>> | null = null;

onSandboxChange((on) => {
  if (on) held = stageBadges.get();
  else if (held) {
    stageBadges.set(held);
    held = null;
  }
});

export function setBadge(stage: string, n: number): void {
  if (held) return;
  const cur = stageBadges.get();
  if ((cur[stage] ?? 0) === n) return;
  stageBadges.set({ ...cur, [stage]: n });
}
