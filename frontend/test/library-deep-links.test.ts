import { describe, expect, it } from 'vitest';
import { approveLink, documentsHref, emailHref, generatorHref, letterHref, lettersRoute, outreachRoute, resumesRoute, sourceLink } from '../src/lib/deep-links';
import { parseRoute } from '../src/router';
import { libraryContract } from './library-contract';

interface Links {
  documents_view: string;
  documents_item: string;
  source: Record<string, string>;
  approve_suffix: string;
  cases: Array<{ kind: string; id: string; mission_id: string | null; needs_approval: boolean; source_link: string | null; approve_link: string | null }>;
}

const links = libraryContract<Links>('deep-links.json');
const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_m, k: string) => v[k] ?? '');

describe('deep-link builders (contract/deep-links.json, design D8)', () => {
  it('the Documents view and one item', () => {
    expect(documentsHref()).toBe(links.documents_view);
    expect(documentsHref('cover_letter', 'doc-1')).toBe(fill(links.documents_item, { kind: 'cover_letter', id: 'doc-1' }));
  });

  it('each source, with and without /approve', () => {
    expect(generatorHref('doc-1')).toBe(fill(links.source.cover_letter!, { id: 'doc-1' }));
    expect(generatorHref('doc-1', true)).toBe(fill(links.source.cover_letter!, { id: 'doc-1' }) + links.approve_suffix);
    expect(letterHref('lor-1')).toBe(fill(links.source.recommendation_letter!, { id: 'lor-1' }));
    expect(letterHref('lor-1', true)).toBe(fill(links.source.recommendation_letter!, { id: 'lor-1' }) + links.approve_suffix);
    expect(emailHref('em-1')).toBe(fill(links.source.outreach_email!, { id: 'em-1' }));
  });

  it.each(links.cases.map((c) => [`${c.kind} ${c.id}`, c] as const))('source and approve links: %s', (_n, c) => {
    expect(sourceLink(c)).toBe(c.source_link);
    expect(approveLink(c)).toBe(c.approve_link);
  });
});

describe('deep-link parsers (the shell gives each stage the hash parts after its id)', () => {
  const rest = (hash: string) => parseRoute(hash).rest;

  it('Resumes: missions, documents, an item, generate and generate/approve', () => {
    expect(resumesRoute(rest('#resumes'))).toEqual({ view: 'missions' });
    expect(resumesRoute(rest('#/resumes'))).toEqual({ view: 'missions' });
    expect(resumesRoute(rest('#/resumes/documents'))).toEqual({ view: 'documents' });
    expect(resumesRoute(rest('#resumes-documents'))).toEqual({ view: 'documents' });
    expect(resumesRoute(rest(documentsHref('answers', 'doc-1796616000000-2')))).toEqual({ view: 'documents', kind: 'answers', id: 'doc-1796616000000-2' });
    expect(resumesRoute(rest(generatorHref('doc-1')))).toEqual({ view: 'generate', id: 'doc-1', intent: 'read' });
    expect(resumesRoute(rest(generatorHref('doc-1', true)))).toEqual({ view: 'generate', id: 'doc-1', intent: 'approve' });
  });

  it('Resumes: an unknown kind opens the view without an item', () => {
    expect(resumesRoute(['documents', 'resume', 'x'])).toEqual({ view: 'documents' });
  });

  it('Letters and Outreach', () => {
    expect(lettersRoute(rest(letterHref('lor-1')))).toEqual({ id: 'lor-1', approve: false });
    expect(lettersRoute(rest(letterHref('lor-1', true)))).toEqual({ id: 'lor-1', approve: true });
    expect(lettersRoute(rest('#letters'))).toBeNull();
    expect(outreachRoute(rest(emailHref('em-1')))).toEqual({ id: 'em-1' });
    expect(outreachRoute(rest('#outreach'))).toBeNull();
    expect(outreachRoute(rest('#outreach-mail'))).toBeNull();
  });
});
