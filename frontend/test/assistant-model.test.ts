// add-assistant D1, D2, D9, D10: the assistant panel's pure model.
import { describe, expect, it } from 'vitest';
import { acceptAllIds, heldByEdits, targetNoun, chipText, contextLabel, inlines, markdown, plainText, progressText, shortUrl, suggestionsFor, toolLabel, unverifiedText } from '../src/components/assistant-model';
import type { ActionCard } from '../src/lib/assistant-api';

const card = (over: Partial<ActionCard>): ActionCard => ({
  id: 'a1',
  name: 'profile.add',
  area: 'profile',
  title: 'Add role: Data Intern at Demo Labs',
  summary: '',
  before: null,
  after: 'Data Intern · Demo Labs',
  destructive: false,
  source: { kind: 'message', url: null, label: 'From your message' },
  reason: '',
  guard: { status: 'ok' },
  status: 'open',
  can_undo: false,
  ...over,
});

describe('context', () => {
  it('labels the stage and the selected item', () => {
    expect(contextLabel({ stage: 'settings', item: { kind: 'settings_tab', id: 'profile', label: 'Profile' } })).toBe('Settings → Profile');
    expect(contextLabel({ stage: 'resumes', item: { kind: 'application', id: 'demo-labs', label: 'Demo Labs Analyst' } })).toBe('Resumes → Demo Labs Analyst');
    expect(contextLabel({ stage: 'jobs' })).toBe('Jobs');
    expect(contextLabel({ stage: null })).toBe('');
  });

  it('suggests profile prompts on the Profile', () => {
    const s = suggestionsFor({ stage: 'settings', item: { kind: 'settings_tab', id: 'profile', label: 'Profile' } }).map((x) => x.label);
    // remove-ask-claude-entry-points: Tighten my summary and Review my whole profile lead (the
    // Profile header's Review button is gone); Add a role is completed by the user.
    expect(s).toEqual(['Tighten my summary', 'Review my whole profile', 'Add a role', 'Remove a role', 'Import from this link']);
    expect(suggestionsFor({ stage: 'settings', item: { kind: 'settings_tab', id: 'profile', label: 'Profile' } })[2]!.fill).toBe(true);
  });

  it('suggests other prompts elsewhere', () => {
    // 7.1: the Resumes chat's quick questions, on the open resume.
    const r = suggestionsFor({ stage: 'resumes', item: { kind: 'application', id: 'x-1', label: 'X' } });
    expect(r.map((x) => x.label)).toEqual(['Review against the JD', 'Improve this match', 'Weakest bullets?', 'Punchier top bullet', 'Mark as applied', 'Rebuild this resume', 'Make this a 1-page resume', 'Write a cover letter']); // assistant-full-coverage C4 (review round 1: no delete among the chips)
    expect(r[0]!.prompt).toBe('Review the resume for X against its job description. What should change?');
    expect(r[3]!.prompt).toBe('Make my top bullet punchier.');
    expect(r[4]!.prompt).toBe('Set application x-1 to applied');
    expect(suggestionsFor(null).map((x) => x.label)).toContain('What is on my profile?');
  });
});

describe('cards', () => {
  it('Accept all takes open, safe, non-destructive cards only', () => {
    const cards = [
      card({ id: 'a1' }),
      card({ id: 'a2', destructive: true }),
      card({ id: 'a3', guard: { status: 'blocked', reason: 'adds numbers not in your messages (47%)' } }),
      card({ id: 'a4', status: 'applied' }),
      card({ id: 'a5', status: 'rejected' }),
      card({ id: 'a6' }),
    ];
    expect(acceptAllIds(cards)).toEqual(['a1', 'a6']);
  });

  it('a card whose letter, recommender or document has unsaved edits is held, and Accept all leaves it (tasks 6.2)', () => {
    const letter = card({ id: 'a1', name: 'letter.update_draft', area: 'letters', target: { kind: 'letter', id: 'lor-1-1' } });
    const other = card({ id: 'a2', name: 'letter.update_draft', area: 'letters', target: { kind: 'letter', id: 'lor-2-1' } });
    const profile = card({ id: 'a3' });
    const unsaved = new Set(['letter:lor-1-1']);
    expect(heldByEdits(letter, unsaved)).toBe(true);
    expect(heldByEdits(other, unsaved)).toBe(false);
    expect(heldByEdits(profile, unsaved)).toBe(false);
    expect(heldByEdits({ ...letter, status: 'applied' }, unsaved)).toBe(false);
    expect(acceptAllIds([letter, other, profile], unsaved)).toEqual(['a2', 'a3']);
    expect(acceptAllIds([letter, other, profile])).toEqual(['a1', 'a2', 'a3']);
    expect(targetNoun('letter')).toBe('this letter');
    expect(targetNoun('document')).toBe('this document');
  });
});

describe('web chips', () => {
  it('names searches, reads and failures', () => {
    expect(chipText({ kind: 'searched', query: 'demo labs', results: [] })).toBe('Searched: demo labs');
    expect(chipText({ kind: 'read', url: 'https://www.jordan.example.com/work/', ok: true, error: null })).toBe('Read: jordan.example.com/work');
    expect(chipText({ kind: 'read', url: 'https://linkedin.com/in/x', ok: false, error: 'HTTP 999' })).toBe("Couldn't read linkedin.com: HTTP 999. Paste the text here instead.");
    expect(shortUrl('not a url')).toBe('not a url');
  });

  it('labels tools and progress', () => {
    expect(toolLabel('profile.get')).toBe('Read your profile');
    expect(toolLabel('unknown.tool')).toBe('unknown.tool');
    expect(progressText(0, false)).toBe('Thinking…');
    expect(progressText(4, true)).toBe('Searching and reading…');
    expect(progressText(20, false)).toBe('Checking facts…');
  });
});

describe('markdown', () => {
  it('parses paragraphs, lists, headings and code', () => {
    const b = markdown('# Title\nHello **you** and `x`.\n\n- one\n- two\n1. first\n```\nraw <b>\n```');
    expect(b.map((x) => x.type)).toEqual(['h', 'p', 'ul', 'ol', 'code']);
    expect(b[1]).toEqual({ type: 'p', inl: [{ t: 'text', text: 'Hello ' }, { t: 'b', text: 'you' }, { t: 'text', text: ' and ' }, { t: 'code', text: 'x' }, { t: 'text', text: '.' }] });
    expect(b[2]).toMatchObject({ type: 'ul', items: [[{ t: 'text', text: 'one' }], [{ t: 'text', text: 'two' }]] });
    expect(b[4]).toEqual({ type: 'code', text: 'raw <b>' });
  });

  it('keeps links to http(s) only and never treats HTML as markup', () => {
    expect(inlines('[site](https://example.com/a) and [bad](javascript:alert(1))')).toEqual([
      { t: 'link', text: 'site', href: 'https://example.com/a' },
      { t: 'text', text: ' and [bad](javascript:alert(1))' },
    ]);
    expect(inlines('see https://example.com/x.')).toEqual([{ t: 'text', text: 'see ' }, { t: 'link', text: 'https://example.com/x', href: 'https://example.com/x' }, { t: 'text', text: '.' }]);
    expect(inlines('<img src=x onerror=alert(1)>')).toEqual([{ t: 'text', text: '<img src=x onerror=alert(1)>' }]);
  });

  it('copies plain text', () => {
    expect(plainText('**Bold** `code` [a](https://e.example)')).toBe('Bold code a (https://e.example)');
  });
});

describe('the shortcut (review round 2)', () => {
  it('does nothing during onboarding or over another modal', async () => {
    const { shortcutAllowed } = await import('../src/components/assistant-model');
    expect(shortcutAllowed({ onboarding: true, otherModal: false })).toBe(false);
    expect(shortcutAllowed({ onboarding: false, otherModal: true })).toBe(false);
    expect(shortcutAllowed({ onboarding: false, otherModal: false })).toBe(true);
  });
});

describe('a reply about a resume that adds facts (7.1, the Resumes chat note)', () => {
  it('names the facts from the guard problem', () => {
    expect(unverifiedText('adds skills not in your profile (Kubernetes, Rust)')).toBe(
      "This reply mentions facts that aren't in your profile: Kubernetes, Rust. Check them before you use them.",
    );
    expect(unverifiedText('adds a number.')).toBe("This reply mentions facts that aren't in your profile: adds a number. Check them before you use them.");
  });
});
