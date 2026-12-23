import { afterEach, describe, expect, it, vi } from 'vitest';
import './hud-settings-import';
import { api, ApiError, type ImportCheck } from '../../api';
import { until } from '../../../test/fake-fetch';

type El = HTMLElement & { updateComplete: Promise<boolean> };
const n = (applications: number) => ({ applications, documents: 1, letters: 2, contacts: 3 });
const found: ImportCheck = { id: 'x1', made_ms: 1_700_000_000_000, name: 'Jordan Sample', backup: n(7), now: n(4) };

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function mount(): Promise<El> {
  const el = document.createElement('hud-settings-import') as El;
  document.body.append(el);
  await el.updateComplete;
  return el;
}
const at = <T extends HTMLElement = HTMLElement>(el: El, id: string) => el.querySelector<T>(`[data-testid="${id}"]`);

async function choose(el: El): Promise<void> {
  const input = at<HTMLInputElement>(el, 'import-file')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'export.zip')] });
  input.dispatchEvent(new Event('change'));
}

describe('Import data', () => {
  it('shows what is in the file, and replaces only on the named button', async () => {
    vi.spyOn(api.privacy, 'importCheck').mockResolvedValue(found);
    const replace = vi.spyOn(api.privacy, 'importReplace').mockResolvedValue({ before: '/data/backups/x/bullmastiff-before-import.zip' });
    const el = await mount();
    await choose(el);
    await until(() => expect(at(el, 'import-preview')).not.toBeNull());
    expect(at(el, 'import-preview')!.textContent!.replace(/\s+/g, ' ')).toContain('Applications47');
    expect(replace).not.toHaveBeenCalled();

    at(el, 'import-replace')!.click();
    await until(() => expect(at(el, 'import-done')).not.toBeNull());
    expect(replace).toHaveBeenCalledWith('x1');
    expect(at(el, 'import-done')!.textContent).toContain('/data/backups/x/bullmastiff-before-import.zip');
    expect(at(el, 'import-reload')).not.toBeNull();
  });

  it('says why a file is refused and offers to choose again', async () => {
    vi.spyOn(api.privacy, 'importCheck').mockRejectedValue(new ApiError({ status: 400, kind: 'http', message: 'This file isn’t a backup zip.' }));
    const el = await mount();
    await choose(el);
    await until(() => expect(at(el, 'import-error')).not.toBeNull());
    expect(at(el, 'import-error')!.getAttribute('message')).toBe('This file isn’t a backup zip.');
    expect(at(el, 'import-choose')).not.toBeNull();
    expect(at(el, 'import-replace')).toBeNull();
  });

  it('keeps the checked file when the app was busy', async () => {
    vi.spyOn(api.privacy, 'importCheck').mockResolvedValue(found);
    vi.spyOn(api.privacy, 'importReplace').mockRejectedValue(new ApiError({ status: 409, kind: 'http', message: 'Resumes are still building.' }));
    const el = await mount();
    await choose(el);
    await until(() => expect(at(el, 'import-replace')).not.toBeNull());
    at(el, 'import-replace')!.click();
    await until(() => expect(at(el, 'import-error')).not.toBeNull());
    expect(at(el, 'import-replace')).not.toBeNull();
  });
});
