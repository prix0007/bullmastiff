// add-onboarding-sources, user decision (2026-12-07): Delete everything also removes the uploaded
// resumes (<data dir>/sources/). Settings → Privacy & data must say so, in the list of what is
// removed and in the outcome note.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(process.cwd(), 'src/stages/settings/tab-privacy.ts'), 'utf8');

describe('Privacy & data: Delete everything and uploaded resumes', () => {
  it('lists the uploaded resumes among what Delete everything removes', () => {
    expect(src).toMatch(/<li>[^<]*resumes you uploaded[^<]*<\/li>/);
  });

  it('the outcome note no longer says only the profile and PDFs are left, and names the resumes as gone', () => {
    expect(src).toContain('Your uploaded resumes were removed.');
  });
});
