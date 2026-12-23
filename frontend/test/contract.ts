/**
 * Test-only: the add-onboarding-sources contract examples (design D24). The stubs in
 * e2e/stubs/onboarding-sources are byte copies of tests/fixtures/sources/contract
 * (sources-models.test.ts checks that), so the tests keep working after the change is archived.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const STUBS = join(process.cwd(), '..', 'e2e/stubs/onboarding-sources');
export const CONTRACT = join(process.cwd(), '..', 'tests/fixtures/sources/contract');

/** A fresh parsed copy of one contract example. */
export const contract = <T>(name: string): T => JSON.parse(readFileSync(join(STUBS, name), 'utf8')) as T;
