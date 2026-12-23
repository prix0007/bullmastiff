/**
 * Test-only: the add-auto-apply contract examples (design D26, D30), read from the change folder,
 * so the frontend is tested against exactly what the server's tests check.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const APPLY_CONTRACT = join(process.cwd(), '..', 'tests/fixtures/apply/contract');

/** A fresh parsed copy of one contract example. */
export const applyContract = <T = Record<string, unknown>>(name: string): T => JSON.parse(readFileSync(join(APPLY_CONTRACT, name), 'utf8')) as T;
