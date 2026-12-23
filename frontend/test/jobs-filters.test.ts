// improve-job-search Track C (task 3.2): the Jobs filter bar as its own component. The standard
// controls carry the contract's test ids; chips come from `active_filters`; removing a chip, Clear
// all and a changed control each fire one `filters-change`; a 400 naming a filter shows at it.
import { afterEach, describe, expect, it } from 'vitest';
import '../src/stages/jobs/jobs-filters';
import type { HudJobsFilters } from '../src/stages/jobs/jobs-filters';
import { mergeQuick } from '../src/stages/jobs/filter-model';
import type { FilterOptions, JobPreferences, SearchFilters } from '../src/api';
import { mount, settle } from './helpers';

const OPTIONS: FilterOptions = {
  regions: [{ code: 'IN', label: 'India', kind: 'country' }],
  posted_within: ['any', '24h', '3d', '7d', '30d'],
  work_modes: ['remote', 'hybrid', 'onsite'],
  employment_types: ['full_time', 'contract', 'part_time', 'internship'],
  sources: [{ id: 'remotive', label: 'Remotive' }],
  currencies: ['INR', 'USD'],
  levels: ['intern', 'junior', 'mid', 'senior', 'staff', 'principal'],
};

const PREFS = { posted_within: 'any', work_regions: ['IN'], exclude_keywords: ['php'], must_have_keywords: [], work_modes: [], employment_types: [], sources: [], salary_floor: null, salary_required: false, visa_sponsorship: false, seniority_min: null, seniority_max: null, hide_ineligible: true } as unknown as JobPreferences;

async function bar(filters: SearchFilters = {}) {
  const el = await mount<HudJobsFilters>('<hud-jobs-filters></hud-jobs-filters>');
  el.options = OPTIONS;
  el.prefs = PREFS;
  el.filters = filters;
  el.active = [
    { kind: 'posted', origin: 'quick', hidden: 3 },
    { kind: 'excluded_keyword', origin: 'preferences', hidden: 1 },
  ];
  await settle(el);
  return el;
}

const q = (el: HudJobsFilters, sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);

afterEach(() => {
  document.body.innerHTML = '';
});

describe('hud-jobs-filters', () => {
  it('has the quick filters and the More filters disclosure with the contract test ids', async () => {
    const el = await bar({ posted_within: '7d' });
    for (const id of ['jobs-filters', 'jobs-filter-posted', 'jobs-filter-workmode', 'jobs-filter-salary', 'jobs-filter-salary-required', 'jobs-filters-more']) {
      expect(q(el, `[data-testid="${id}"]`), id).not.toBeNull();
    }
    const more = q(el, '[data-testid="jobs-filters-more"]')!;
    expect(more.getAttribute('aria-expanded')).toBe('false');
    more.click();
    await settle(el);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    for (const id of ['jobs-filter-employment', 'jobs-filter-seniority-min', 'jobs-filter-seniority-max', 'jobs-filter-visa', 'jobs-filter-must', 'jobs-filter-exclude', 'jobs-filter-sources', 'jobs-filter-save-prefs']) {
      expect(q(el, `[data-testid="${id}"]`), id).not.toBeNull();
    }
    // Standard controls: selects, switches and the More disclosure as a toggle button.
    expect(q(el, '[data-testid="jobs-filter-posted"]')!.tagName).toBe('SL-SELECT');
    expect(q(el, '[data-testid="jobs-filter-workmode"]')!.tagName).toBe('SL-SELECT');
    expect(q(el, '[data-testid="jobs-filter-workmode"]')!.hasAttribute('multiple')).toBe(true);
    expect(q(el, '[data-testid="jobs-filter-salary-required"]')!.tagName).toBe('SL-SWITCH');
    expect(q(el, '[data-testid="jobs-filter-visa"]')!.tagName).toBe('SL-SWITCH');
  });

  it('shows chips with hidden counts and a Clear all', async () => {
    const el = await bar({ posted_within: '7d' });
    const chips = q(el, '[data-testid="jobs-chips"]')!;
    expect(chips.textContent).toContain('Posted: past week · 3 hidden');
    expect(chips.textContent).toContain('Excludes: php · 1 hidden');
    expect(q(el, '[data-testid="jobs-chip-posted"]')).not.toBeNull();
    expect(q(el, '[data-testid="jobs-chips-clear"]')).not.toBeNull();
    const remove = q(el, '[data-testid="jobs-chip-posted"] [data-testid="jobs-chip-remove"]')!;
    expect(remove.getAttribute('aria-label')).toBe('Remove filter Posted: past week');
  });

  it('removing a chip fires one change with that filter off', async () => {
    const el = await bar({ posted_within: '7d' });
    const seen: Array<{ filters: SearchFilters; cause: string; kind?: string }> = [];
    el.addEventListener('filters-change', (e) => seen.push((e as CustomEvent).detail));
    q(el, '[data-testid="jobs-chip-posted"] [data-testid="jobs-chip-remove"]')!.click();
    expect(seen).toEqual([{ filters: { posted_within: 'any' }, cause: 'remove', kind: 'posted', origin: 'quick' }]);
  });

  it('Clear all fires one change turning every removable filter off', async () => {
    const el = await bar({ posted_within: '7d' });
    const seen: Array<{ filters: SearchFilters; cause: string }> = [];
    el.addEventListener('filters-change', (e) => seen.push((e as CustomEvent).detail));
    q(el, '[data-testid="jobs-chips-clear"]')!.click();
    expect(seen).toEqual([{ filters: { posted_within: 'any', exclude_keywords: [] }, cause: 'clear' }]);
  });

  it('no chips and no Clear all when nothing filters', async () => {
    const el = await bar();
    el.active = [];
    await settle(el);
    expect(q(el, '[data-testid="jobs-chips"]')?.hidden ?? true).toBe(true);
    expect(q(el, '[data-testid="jobs-chips-clear"]')).toBeNull();
  });

  it('a 400 naming a filter shows at that control', async () => {
    const el = await bar();
    el.error = { field: 'filters.seniority_min', message: 'unknown level' };
    await settle(el);
    expect(q(el, '[data-testid="jobs-filters-more"]')!.getAttribute('aria-expanded')).toBe('true');
    const ctl = q(el, '[data-testid="jobs-filter-seniority-min"]')!;
    expect(ctl.getAttribute('aria-invalid')).toBe('true');
    const err = q(el, '[data-testid="jobs-filter-error"]')!;
    expect(err.textContent).toContain('unknown level');
    expect(err.getAttribute('role')).toBe('alert');
  });

  it('a busy refilter is marked on the bar', async () => {
    const el = await bar();
    el.busy = true;
    await settle(el);
    expect(q(el, '[data-testid="jobs-filters"]')!.getAttribute('aria-busy')).toBe('true');
  });
});

describe('Save as my preferences', () => {
  it('merges the quick filters over the saved preferences', () => {
    const merged = mergeQuick({ ...PREFS, remote_ok: true } as JobPreferences, { posted_within: '7d', exclude_keywords: [], seniority_min: null });
    expect(merged.posted_within).toBe('7d');
    expect(merged.exclude_keywords).toEqual([]);
    expect(merged.seniority_min).toBeNull();
    expect(merged.work_regions).toEqual(['IN']);
    expect((merged as unknown as { remote_ok: boolean }).remote_ok).toBe(true);
  });
});
