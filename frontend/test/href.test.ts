import { describe, expect, it } from 'vitest';
import { isHttpUrl } from '../src/lib/href';

describe('isHttpUrl (p4 T2b review: links from server data)', () => {
  it('accepts http(s) only', () => {
    expect(isHttpUrl('https://jobs.example/1')).toBe(true);
    expect(isHttpUrl('HTTP://x.example')).toBe(true);
    expect(isHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isHttpUrl('data:text/html,hi')).toBe(false);
    expect(isHttpUrl(' https://lead.example')).toBe(false);
    expect(isHttpUrl('')).toBe(false);
    expect(isHttpUrl(null)).toBe(false);
    expect(isHttpUrl(undefined)).toBe(false);
  });
});
