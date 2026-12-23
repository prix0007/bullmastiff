import { api, type Account, type CallOptions } from '../api';
import { signal } from './signal';
import { onSandboxChange } from './sandbox-events';

/**
 * The local account (name, email, tour done), shared by the shell (sidebar name, onboarding, tour)
 * and Settings (Account, Gmail defaults). `undefined` until loaded, `null` when none is saved yet.
 */
export const account = signal<Account | null | undefined>(undefined);
export const suggested = signal<{ name: string; email: string } | null>(null);
/**
 * The Ready step was finished or dismissed in this session (desktop-first-run D8): the tutorial
 * nudges may show even if saving `setup_done` has not reached the server yet.
 */
export const setupDismissed = signal(false);

/**
 * A tutorial (Settings → Account) may "save" a demo name in its sandbox: the save is answered from
 * the request and stored nowhere, so the account shown before the tutorial is put back when the
 * sandbox turns off (design D28).
 */
let beforeTutorial: { value: Account | null | undefined } | null = null;
if (typeof window !== 'undefined') {
  onSandboxChange((on) => {
    if (on) {
      if (!beforeTutorial) beforeTutorial = { value: account.get() };
      return;
    }
    const kept = beforeTutorial;
    beforeTutorial = null;
    if (kept) account.set(kept.value);
  });
}

export async function loadAccount(o?: CallOptions): Promise<Account | null> {
  const r = await api.account.get(o);
  suggested.set(r.suggested);
  account.set(r.account);
  return r.account;
}

export async function saveAccount(name: string, email: string, o?: CallOptions): Promise<Account> {
  const r = await api.account.save({ name, email }, o);
  account.set(r.account);
  return r.account;
}

/** Mark the tour finished or skipped; remembered by the server. Never throws. */
export async function markTourDone(): Promise<void> {
  const a = account.get();
  if (a) account.set({ ...a, tour_done: true });
  try {
    await api.account.tour({ done: true });
  } catch {
    // The tour shows again next time; nothing the user needs to act on.
  }
}

export function firstName(a: Account | null | undefined): string {
  return a?.name.split(/\s+/)[0] ?? '';
}
