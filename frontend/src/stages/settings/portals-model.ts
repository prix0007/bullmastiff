import { ago, plural } from '../../lib/format';

/** One job portal of GET /api/portals (the fields Settings → Job sources reads). */
export interface PortalItem {
  id: string;
  name: string;
  url: string;
  region: string;
  categories: string[];
  access: 'feed' | 'search' | 'link' | string;
  enabled: boolean;
  no_automation?: boolean;
  note?: string | null;
  terms?: string | null;
  status?: { ok: boolean; count?: number; error?: string | null; at_ms: number } | null;
}

export const CATEGORY_LABEL: Readonly<Record<string, string>> = {
  remote: 'Remote',
  startup: 'Startups',
  india: 'India',
  web3: 'Web3 and crypto',
  'ai-data': 'AI and data',
  language: 'Languages and stacks',
  general: 'General boards',
  security: 'Security',
  design: 'Design and games',
  regional: 'Regional',
  freelance: 'Freelance and talent networks',
  aggregator: 'Aggregators and directories',
};

export const categoryLabel = (c: string): string => CATEGORY_LABEL[c] ?? c;

export type ShowFilter = '' | 'on' | 'off';

export function portalMatches(p: PortalItem, needle: string, cat: string, show: ShowFilter | string): boolean {
  if (cat && !p.categories.includes(cat)) return false;
  if (show === 'on' && !p.enabled) return false;
  if (show === 'off' && p.enabled) return false;
  const n = needle.trim().toLowerCase();
  if (!n) return true;
  const hay = [p.name, p.id, p.url, p.region, ...p.categories.map((c) => `${c} ${CATEGORY_LABEL[c] ?? ''}`), p.note ?? ''].join(' ').toLowerCase();
  return n.split(/\s+/).every((w) => hay.includes(w));
}

/** Group under the chosen category, else each portal's first category, in catalogue order. */
export function groupPortals(items: readonly PortalItem[], categories: readonly string[], cat: string): Array<[string, PortalItem[]]> {
  const groups = new Map<string, PortalItem[]>(categories.map((c) => [c, []]));
  for (const p of items) {
    const key = cat || p.categories[0] || 'general';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)?.push(p);
  }
  return [...groups].filter(([, ps]) => ps.length > 0);
}

export function accessWords(p: Pick<PortalItem, 'access'>): [string, string] {
  if (p.access === 'feed') return ['Feed', 'searched with your words'];
  if (p.access === 'search') return ['Search link', 'opens with your query'];
  return ['Link only', 'opens its home page'];
}

export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return (u.host + u.pathname).replace(/^www\./, '').replace(/\/$/, '');
  } catch {
    return url;
  }
}

/** A feed's last fetch; null for link and search portals (never fetched). */
export function portalStatus(p: PortalItem, now = Date.now()): { text: string; tone: 'none' | 'ok' | 'fail'; full?: string } | null {
  if (p.access !== 'feed') return null;
  const s = p.status;
  if (!s) return { text: 'Not fetched yet: it is asked on your next search.', tone: 'none' };
  if (s.ok) return { text: `Last fetch ${ago(s.at_ms, now)}: ${plural(s.count ?? 0, 'listing')}`, tone: 'ok' };
  const full = s.error || 'unknown error';
  const short = full.length > 120 ? `${full.slice(0, 119)}…` : full;
  const out: { text: string; tone: 'fail'; full?: string } = { text: `Last fetch failed ${ago(s.at_ms, now)}: ${short}`, tone: 'fail' };
  if (short !== full) out.full = full;
  return out;
}
