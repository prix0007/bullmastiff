/**
 * The feed additions of improve-job-search (D3, D9, D12, D13, D25): pure helpers, no DOM.
 * Unit-tested in frontend/test/jobs-feed-v2.test.ts.
 *
 * Every word about a listing is the server's or the listing's own (the eligibility evidence is the
 * listing's text, the portal names are the catalogue's); links are rendered only for http(s).
 */
import type { AlsoOn, DidYouMean, Eligibility, ParsedQuery } from '../../api';
import { isHttpUrl } from '../../lib/href';
import type { FilteredListing, JobListing, ResultsState } from './jobs-model';
import { stage3Of } from './rank-step-model';
import type { RegionsInUse } from '../settings/prefs-model';

/** "Also on: Remote OK, We Work Remotely": each portal by name, its link only when it is http(s). */
export function alsoOnLinks(also: readonly AlsoOn[] | undefined, names: ReadonlyMap<string, string>): Array<{ label: string; url: string | null }> {
  return (also ?? []).map((a) => ({ label: names.get(a.source) ?? a.source, url: isHttpUrl(a.url) ? a.url : null }));
}

/** The "Check eligibility" chip's details: the listing's own words, and why it was kept. */
export function eligibilityText(e: Eligibility): { quote: string; note: string } {
  const said = e.evidence.length ? e.evidence.map((x) => `“${x}”`).join(' · ') : '“(no wording kept)”';
  return { quote: `The listing says: ${said}`, note: 'Kept because the wording is unclear. Check that you can apply from where you work.' };
}

/** A Load more page appended: only rows not on screen yet, in both orders, and the new hidden ones. */
export function appendPage(
  rs: ResultsState,
  filtered: readonly FilteredListing[],
  page: { results: readonly JobListing[]; filtered: readonly FilteredListing[] },
): { rs: ResultsState; filtered: FilteredListing[]; added: JobListing[] } {
  const seen = new Set([...rs.results, ...rs.stage3, ...rs.dismissed].map((l) => l.id));
  const added = page.results.filter((l) => !seen.has(l.id));
  const hiddenSeen = new Set(filtered.map((f) => f.listing.id));
  const moreHidden = page.filtered.filter((f) => !hiddenSeen.has(f.listing.id));
  return {
    rs: { ...rs, results: [...rs.results, ...added], stage3: [...rs.stage3, ...stage3Of(added).map(stripped)] },
    filtered: [...filtered, ...moreHidden],
    added,
  };
}

/** The match-score order of a list that may be in Claude's order, without Claude's notes. */
export function matchScoreOrder(list: readonly JobListing[]): JobListing[] {
  return stage3Of(list).map(stripped);
}

/** The match-score copy of a listing (no Claude note): what "Use match-score order" shows. */
function stripped(l: JobListing): JobListing {
  if (!l.rerank) return l;
  const { rerank: _drop, ...rest } = l;
  return rest as JobListing;
}

/** What the search understood, under the search bar: phrases, either-or groups, exclusions, notes. */
export function queryHints(q: ParsedQuery | undefined | null): string[] {
  if (!q) return [];
  const out: string[] = [];
  for (const g of q.groups) {
    if (g.any.length > 1) out.push(`Either: ${g.any.map((t) => (t.phrase ? `“${t.text}”` : t.text)).join(' or ')}`);
    else if (g.any[0]?.phrase) out.push(`Exact phrase: “${g.any[0].text}”`);
  }
  if (q.excluded.length) out.push(`Excluding: ${q.excluded.join(', ')}`);
  return [...out, ...q.notes];
}

/** A "Did you mean" button: its label, and how many listings it shows when that is known. */
export function didYouMeanLabel(d: DidYouMean): string {
  return d.shows === null || d.shows === undefined || d.kind === 'spelling' ? d.label : `${d.label} · shows ${d.shows}`;
}

/** Listings name a place restriction, but where the user can work is unknown (saved or inferred). */
export function regionsUnknown(results: readonly JobListing[], prefs: { work_regions?: readonly string[] } | null, inferred: readonly string[]): boolean {
  if (!prefs || (prefs.work_regions ?? []).length || inferred.length) return false;
  return results.some((l) => l.eligibility?.verdict === 'check');
}

/**
 * The Jobs notice when the regions come from the profile, not from saved preferences (fix-d):
 * "Showing jobs you can apply to from India (from your profile location, Bengaluru)." Empty when
 * the regions are saved or unknown, or when ineligible listings are not being hidden.
 */
export function regionsNotice(r: RegionsInUse | null, hiding: boolean, label: (code: string) => string): string {
  if (!r || !hiding || !r.codes.length || !r.place) return '';
  const where = r.basis === 'profile_location' ? 'your profile location' : r.basis === 'recent_role' ? 'your most recent role’s location' : '';
  if (!where) return '';
  return `Showing jobs you can apply to from ${r.codes.map(label).join(', ')} (from ${where}, ${r.place}).`;
}
