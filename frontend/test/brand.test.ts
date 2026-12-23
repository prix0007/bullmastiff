import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOUR_STEPS } from '../src/shell/tour-steps';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('Bullmastiff brand', () => {
  it('the Welcome tour opens with the app name', () => {
    expect(TOUR_STEPS[0]?.title).toBe('Welcome to Bullmastiff');
  });

  it('the logo and the favicon are the Bullmastiff mark, named for assistive tech', () => {
    for (const f of ['../public/logo.svg', '../public/favicon.svg']) {
      expect(read(f)).toContain('<title id="t">Bullmastiff</title>');
    }
  });

  it('the page title, the top bar and onboarding say Bullmastiff and never the old names', () => {
    const files = ['../index.html', '../src/shell/hud-app.ts', '../src/shell/hud-onboarding.ts', '../src/shell/tour-steps.ts'];
    for (const f of files) expect(read(f)).not.toMatch(/Resume Command|Resume HUD/);
    expect(read('../index.html')).toContain('<title>Bullmastiff</title>');
    expect(read('../src/shell/hud-app.ts')).toContain("'Bullmastiff'");
  });

  it('the top bar and the tab title say only Bullmastiff (open-app-email-and-brand)', () => {
    const app = read('../src/shell/hud-app.ts');
    expect(app).not.toContain('brand-who');
    expect(app).not.toMatch(/<b>\/\/<\/b>/);
    expect(app).toContain("document.title = 'Bullmastiff';");
    expect(read('../src/shell/shell.css')).not.toContain('brand-who');
  });
});
