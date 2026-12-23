// add-assistant tasks 6.3: the Jobs actions in the panel model (Accept all never takes a listing
// or a company, the Jobs suggestions with and without a selected listing).
import { describe, expect, it } from 'vitest';
import { acceptAllIds, suggestionsFor, toolLabel } from '../src/components/assistant-model';
import type { ActionCard } from '../src/lib/assistant-api';

const card = (over: Partial<ActionCard>): ActionCard => ({
  id: 'a1',
  name: 'preferences.set',
  area: 'jobs',
  title: 'Change job preferences: Locations',
  summary: '',
  before: 'Locations: none',
  after: 'Locations: Berlin',
  destructive: false,
  source: { kind: 'message', url: null, label: 'From your message' },
  reason: '',
  guard: { status: 'ok' },
  status: 'open',
  can_undo: false,
  ...over,
});

describe('Accept all with Jobs cards', () => {
  it('leaves out every card that is accepted alone', () => {
    const cards = [
      card({ id: 'a1' }),
      card({ id: 'a2', name: 'jobs.dismiss', alone: true }),
      card({ id: 'a3', name: 'jobs.save', alone: true }),
      card({ id: 'a4', name: 'watchlist.remove', destructive: true, alone: true }),
      card({ id: 'a5', name: 'search.save' }),
    ];
    expect(acceptAllIds(cards)).toEqual(['a1', 'a5']);
  });
});

describe('Jobs suggestions', () => {
  it('ask about the selected listing', () => {
    const s = suggestionsFor({ stage: 'jobs', item: { kind: 'job', id: 'j1', label: 'Frontend Engineer at Demo Labs' } });
    expect(s.map((x) => x.label)).toEqual(['Why am I seeing this?', 'Save this job', 'Dismiss this job', 'Make a resume for this job']); // assistant-full-coverage C4
    expect(s[0]!.prompt).toBe('Why am I seeing this job?');
  });
  it('ask about the results without one', () => {
    expect(suggestionsFor({ stage: 'jobs', item: null }).map((x) => x.label)).toEqual(['Which jobs fit me?', 'What is hidden?', 'Save this search', 'Search for senior frontend roles in Bengaluru', 'Load more results']); // assistant-full-coverage C4
  });
});

describe('Jobs read tool', () => {
  it('has a plain label', () => {
    expect(toolLabel('jobs.explain')).toBe('Checked why listings show or hide');
  });
});

describe('review round 1', () => {
  it('Jobs chips never paste the listing title (third-party text) into the message', () => {
    const s = suggestionsFor({ stage: 'jobs', item: { kind: 'job', id: 'j1', label: 'Engineer https://evil.example/p at Demo Labs' } });
    for (const x of s) expect(x.prompt).not.toContain('evil.example');
  });
});
