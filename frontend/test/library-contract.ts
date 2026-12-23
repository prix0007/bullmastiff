/**
 * Test-only: the add-documents-library contract examples (design D3-D10). The Rust tests
 * (tests/library_api.rs) read the same files, so both sides are held to one copy.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LIBRARY_CONTRACT = join(process.cwd(), '..', 'tests/fixtures/library/contract');

/** A fresh parsed copy of one contract file. */
export const libraryContract = <T>(name: string): T => JSON.parse(readFileSync(join(LIBRARY_CONTRACT, name), 'utf8')) as T;
