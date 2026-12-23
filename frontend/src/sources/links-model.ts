import type { LinksInput, SourcesLinks } from '../api';

/**
 * The user's links (design D6, D7): one rule set, mirrored from `src/core/sources.rs`. The client
 * checks to help; the server decides. A link is text to store: it is never fetched or rendered as
 * an anchor or an image (D17).
 */
export const LINK_KINDS = ['linkedin', 'github', 'x', 'portfolio'] as const;
export type KnownKind = (typeof LINK_KINDS)[number];
export type LinkKind = KnownKind | 'other';

export interface OtherRow {
  label: string;
  url: string;
}

/** What the link fields hold: one string per known kind ('' = none) and the other rows. */
export interface LinksDraft {
  linkedin: string;
  github: string;
  x: string;
  portfolio: string;
  other: OtherRow[];
}

export interface LinkError {
  code: string;
  message: string;
}

/** Field path (D24: `links.linkedin`, `links.other.0.url`, …) → its error. */
export type FieldErrors = Record<string, LinkError>;

export const MAX_OTHER = 10;
const MAX_URL = 2048;
const MAX_LABEL = 40;

/**
 * The exact codes and messages of every link rule: the server's (D6, D27), mirrored here and nowhere
 * else. `contract/link-rules.json` holds the same table; both test suites check it.
 */
export const LINK_MESSAGES = {
  url_required: 'Add the link, or remove this row.',
  label_required: 'Give this link a label, like Blog.',
  label_too_long: 'Keep the label under 40 characters.',
  bad_label: 'Use a label without brackets, like Blog.',
  not_https: 'Use a secure link that starts with https://.',
  bad_url: "This doesn't look like a web address.",
  too_long: 'This link is too long (2,048 characters at most).',
  duplicate: 'You already added this link.',
  too_many_links: 'Add up to 10 other links.',
} as const;

export const KIND_MESSAGES: Record<'linkedin' | 'github' | 'x', string> = {
  linkedin: 'Use your LinkedIn profile link, like https://www.linkedin.com/in/your-name.',
  github: 'Use a GitHub link, like https://github.com/your-name.',
  x: 'Use an X or Twitter link, like https://x.com/your_handle.',
};

/** Field labels, for the step-2 fields and Settings. */
export const KIND_LABELS: Record<KnownKind, string> = {
  linkedin: 'LinkedIn',
  github: 'GitHub',
  x: 'X (Twitter)',
  portfolio: 'Portfolio or personal site',
};

export const KIND_PLACEHOLDERS: Record<KnownKind, string> = {
  linkedin: 'https://www.linkedin.com/in/your-name',
  github: 'https://github.com/your-name',
  x: 'https://x.com/your_handle',
  portfolio: 'https://your-site.example.com',
};

interface KindRule {
  host: (h: string) => boolean;
  path: RegExp;
}

const RULES: Record<'linkedin' | 'github' | 'x', KindRule> = {
  linkedin: { host: (h) => h === 'linkedin.com' || h.endsWith('.linkedin.com'), path: /^\/in\/[A-Za-z0-9_%-]{3,100}\/?$/i },
  github: { host: (h) => h === 'github.com' || h === 'www.github.com', path: /^\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\/[A-Za-z0-9._-]{1,100})?\/?$/i },
  x: { host: (h) => ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'].includes(h), path: /^\/[A-Za-z0-9_]{1,15}\/?$/i },
};

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const SPACE_OR_CONTROL = /[\s\u0000-\u001f\u007f-\u009f]/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

const err = (code: keyof typeof LINK_MESSAGES): LinkError => ({ code, message: LINK_MESSAGES[code] });

/** The host and path of an https URL, or the error of the common rules (D6, "Every link"). */
function common(raw: string): { host: string; path: string } | LinkError {
  if (raw.length > MAX_URL) return err('too_long');
  if (SPACE_OR_CONTROL.test(raw)) return err('bad_url');
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(raw)?.[1];
  if (!scheme || scheme.toLowerCase() !== 'https' || !/^https:\/\//i.test(raw)) return err('not_https');
  // The authority as typed: user info and an explicit port are refused (URL would drop :443).
  const authority = raw.slice('https://'.length).split(/[/?#]/)[0] ?? '';
  if (!authority || authority.includes('@') || authority.includes(':') || authority.startsWith('[')) return err('bad_url');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return err('bad_url');
  }
  const host = url.hostname.toLowerCase();
  if (!DOMAIN.test(host) || IPV4.test(host) || host === 'localhost' || host.endsWith('.localhost')) return err('bad_url');
  return { host, path: url.pathname };
}

/** The error of one link of a kind, or null (an empty value is no link, not an error). */
export function validateLink(kind: LinkKind, value: string): LinkError | null {
  const raw = value.trim();
  if (!raw) return null;
  const c = common(raw);
  if ('code' in c) return c;
  if (kind === 'portfolio' || kind === 'other') return null;
  const rule = RULES[kind];
  if (!rule.host(c.host)) return { code: 'wrong_host', message: KIND_MESSAGES[kind] };
  if (!rule.path.test(c.path)) return { code: 'wrong_path', message: KIND_MESSAGES[kind] };
  return null;
}

/** The errors of an other-link row; a row with neither a label nor a URL is ignored. */
export function validateOther(row: OtherRow): { label?: LinkError; url?: LinkError } {
  const label = row.label.trim();
  const url = row.url.trim();
  if (!label && !url) return {};
  const out: { label?: LinkError; url?: LinkError } = {};
  if (!label) out.label = err('label_required');
  else if ([...label].length > MAX_LABEL) out.label = err('label_too_long');
  else if (CONTROL.test(label) || /[[\]()]/.test(label)) out.label = err('bad_label');
  if (!url) out.url = err('url_required');
  else {
    const e = validateLink('other', url);
    if (e) out.url = e;
  }
  return out;
}

/** Typing help on blur (client only): a value with no scheme gets https:// in front. http:// is never upgraded. */
export function withScheme(value: string): string {
  const v = value.trim();
  if (!v) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[a-z0-9.-]+:\d/i.test(v)) return v;
  return `https://${v.replace(/^\/+/, '')}`;
}

function parts(url: string): { host: string; rest: string } | null {
  try {
    const u = new URL(url.trim());
    return { host: u.hostname.toLowerCase().replace(/^www\./, ''), rest: `${u.pathname}${u.search}${u.hash}` };
  } catch {
    return null;
  }
}

/** Lower-case host, no `www.`, no trailing slash (D6): the duplicate key. */
export function normaliseUrl(url: string): string {
  const p = parts(url);
  if (!p) return url.trim().toLowerCase().replace(/\/+$/, '');
  return `${p.host}${p.rest}`.replace(/\/+$/, '');
}

/** The resume label of a link (D7): the host without `www.`, then the path without a trailing slash. */
export function labelFor(url: string): string {
  const p = parts(url);
  if (!p) return url.trim();
  const path = (() => {
    try {
      return new URL(url.trim()).pathname;
    } catch {
      return '';
    }
  })();
  return `${p.host}${path}`.replace(/\/+$/, '');
}

export const emptyDraft = (): LinksDraft => ({ linkedin: '', github: '', x: '', portfolio: '', other: [] });

export const cloneDraft = (d: LinksDraft): LinksDraft => ({ ...d, other: d.other.map((r) => ({ ...r })) });

/** Every link in write order (D7) with its field path. */
function entries(d: LinksDraft): Array<{ field: string; url: string }> {
  return [
    ...LINK_KINDS.map((k) => ({ field: `links.${k}`, url: d[k] })),
    ...d.other.map((r, i) => ({ field: `links.other.${i}.url`, url: r.url })),
  ].filter((e) => e.url.trim());
}

/** The fields whose normalised URL already appeared earlier (the later one is marked). */
export function findDuplicates(d: LinksDraft): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries(d)) {
    const key = normaliseUrl(e.url);
    if (seen.has(key)) out.push(e.field);
    else seen.add(key);
  }
  return out;
}

/** Every error of the draft, by field path (D24). */
export function validateLinks(d: LinksDraft): FieldErrors {
  const out: FieldErrors = {};
  for (const k of LINK_KINDS) {
    const e = validateLink(k, d[k]);
    if (e) out[`links.${k}`] = e;
  }
  d.other.forEach((row, i) => {
    const e = validateOther(row);
    if (e.label) out[`links.other.${i}.label`] = e.label;
    if (e.url) out[`links.other.${i}.url`] = e.url;
  });
  // As the server does: one error on the group when more than 10 rows are filled.
  if (d.other.filter((r) => r.url.trim() || r.label.trim()).length > MAX_OTHER) out['links.other'] = err('too_many_links');
  for (const f of findDuplicates(d)) if (!out[f]) out[f] = err('duplicate');
  return out;
}

/** The draft for stored links (GET /api/profile/sources). */
export function draftFromSources(links: SourcesLinks | null | undefined): LinksDraft {
  if (!links) return emptyDraft();
  return {
    linkedin: links.linkedin?.url ?? '',
    github: links.github?.url ?? '',
    x: links.x?.url ?? '',
    portfolio: links.portfolio?.url ?? '',
    other: links.other.map((l) => ({ label: l.label, url: l.url })),
  };
}

/** The LinksInput write shape (D24): every key present, '' → null, empty rows dropped, values trimmed. */
export function toLinksInput(d: LinksDraft): LinksInput {
  const v = (s: string) => s.trim() || null;
  return {
    linkedin: v(d.linkedin),
    github: v(d.github),
    x: v(d.x),
    portfolio: v(d.portfolio),
    other: d.other.filter((r) => r.label.trim() || r.url.trim()).map((r) => ({ label: r.label.trim(), url: r.url.trim() })),
  };
}

/** How many links the draft holds. */
export function typedLinkCount(d: LinksDraft): number {
  return entries(d).length;
}

/** Whether two drafts would write the same links. */
export function sameLinks(a: LinksDraft, b: LinksDraft): boolean {
  return JSON.stringify(toLinksInput(a)) === JSON.stringify(toLinksInput(b));
}

/** The links added or changed since `before` (for "Discard the 2 links…"). */
export function changedLinkCount(now: LinksDraft, before: LinksDraft): number {
  const was = new Set(entries(before).map((e) => normaliseUrl(e.url)));
  return entries(now).filter((e) => !was.has(normaliseUrl(e.url))).length;
}
