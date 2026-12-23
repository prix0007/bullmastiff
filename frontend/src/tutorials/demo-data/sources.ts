import { ApiError, type ApplyRequest, type ImportDoc, type ImportMeta, type Proposal, type SourcesDoc, type SourcesInput, type StoredLink } from '../../api';
import { validateHeadline, validateLocation, validatePhone } from '../../sources/basics-model';
import { labelFor, validateLinks, type LinksDraft } from '../../sources/links-model';

/**
 * Demo data for "Your links and resume" and "Replay first-run setup" (add-onboarding-sources D19,
 * D23). Jordan Sample is fictional: example.com addresses and the fictional handles
 * demo-jordan-sample and demo_jsample (the only real hosts allowed, by the D19 test allowance; never
 * fetched). These are static strings: the fixture files are never read. Memory only, reset whenever
 * the sandbox starts or stops (`resetSources`).
 */

/** The demo person the replayed wizard is prefilled with (never the account). */
export const DEMO_PERSON = { name: 'Jordan Sample', email: 'jordan.sample@example.com' } as const;

const DEMO_REV = 'de0de0de0de0de00';
const DEMO_IMPORT_ID = 'imp-1765065600000-de0de0';

const DEMO_META: ImportMeta = { id: DEMO_IMPORT_ID, file_name: 'demo-resume.pdf', kind: 'pdf', size: 24816, uploaded_ms: 1765065600000, chars: 905, pages: 1 };

/**
 * The 18 proposals of the demo resume (D19, contract/import-doc.json), against the demo profile:
 * the name and email are already there (same); everything else is new (the summary is added next
 * to the demo profile's own).
 */
const DEMO_PROPOSALS: readonly Proposal[] = [
  {
    "id": "p1",
    "section": "basics",
    "field": "name",
    "value": "Jordan Sample",
    "fields": null,
    "excerpt": "Jordan Sample",
    "match": [
      0,
      13
    ],
    "parent": null,
    "status": "same",
    "current": null,
    "default_checked": false
  },
  {
    "id": "p2",
    "section": "basics",
    "field": "email",
    "value": "jordan.sample@example.com",
    "fields": null,
    "excerpt": "Springfield, Illinois | jordan.sample@example.com | +1 555 010 0199",
    "match": [
      24,
      49
    ],
    "parent": null,
    "status": "same",
    "current": null,
    "default_checked": false
  },
  {
    "id": "p3",
    "section": "basics",
    "field": "phone",
    "value": "+1 555 010 0199",
    "fields": null,
    "excerpt": "Springfield, Illinois | jordan.sample@example.com | +1 555 010 0199",
    "match": [
      52,
      67
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p4",
    "section": "basics",
    "field": "location",
    "value": "Springfield, Illinois",
    "fields": null,
    "excerpt": "Springfield, Illinois | jordan.sample@example.com | +1 555 010 0199",
    "match": [
      0,
      21
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p5",
    "section": "links",
    "field": "linkedin",
    "value": "linkedin.com/in/demo-jordan-sample",
    "fields": {
      "url": "https://linkedin.com/in/demo-jordan-sample",
      "label": "linkedin.com/in/demo-jordan-sample"
    },
    "excerpt": "linkedin.com/in/demo-jordan-sample | github.com/demo-jordan-sample | https://jordan.example.com | x.com/demo_jsample",
    "match": [
      0,
      34
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p6",
    "section": "links",
    "field": "github",
    "value": "github.com/demo-jordan-sample",
    "fields": {
      "url": "https://github.com/demo-jordan-sample",
      "label": "github.com/demo-jordan-sample"
    },
    "excerpt": "linkedin.com/in/demo-jordan-sample | github.com/demo-jordan-sample | https://jordan.example.com | x.com/demo_jsample",
    "match": [
      37,
      66
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p7",
    "section": "links",
    "field": "portfolio",
    "value": "https://jordan.example.com",
    "fields": {
      "url": "https://jordan.example.com",
      "label": "jordan.example.com"
    },
    "excerpt": "linkedin.com/in/demo-jordan-sample | github.com/demo-jordan-sample | https://jordan.example.com | x.com/demo_jsample",
    "match": [
      69,
      95
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p8",
    "section": "links",
    "field": "x",
    "value": "x.com/demo_jsample",
    "fields": {
      "url": "https://x.com/demo_jsample",
      "label": "x.com/demo_jsample"
    },
    "excerpt": "linkedin.com/in/demo-jordan-sample | github.com/demo-jordan-sample | https://jordan.example.com | x.com/demo_jsample",
    "match": [
      98,
      116
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p9",
    "section": "roles",
    "field": "role",
    "value": "Data Analyst, Example Analytics | Jan 2021 – Present",
    "fields": {
      "title": "Data Analyst",
      "company": "Example Analytics",
      "dates": "Jan 2021 – Present",
      "location": ""
    },
    "excerpt": "Data Analyst, Example Analytics | Jan 2021 – Present",
    "match": [
      0,
      52
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p10",
    "section": "roles",
    "field": "bullet",
    "value": "Built a weekly sales dashboard in SQL and Python used by 4 regional teams",
    "fields": null,
    "excerpt": "• Built a weekly sales dashboard in SQL and Python used by 4 regional teams",
    "match": [
      2,
      75
    ],
    "parent": "p9",
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p11",
    "section": "roles",
    "field": "bullet",
    "value": "Cleaned and merged 3 legacy customer lists into one reviewed table",
    "fields": null,
    "excerpt": "• Cleaned and merged 3 legacy customer lists into one reviewed table",
    "match": [
      2,
      68
    ],
    "parent": "p9",
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p12",
    "section": "roles",
    "field": "role",
    "value": "Junior Analyst, Sample Retail Co | Jun 2018 – Dec 2020",
    "fields": {
      "title": "Junior Analyst",
      "company": "Sample Retail Co",
      "dates": "Jun 2018 – Dec 2020",
      "location": ""
    },
    "excerpt": "Junior Analyst, Sample Retail Co | Jun 2018 – Dec 2020",
    "match": [
      0,
      54
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p13",
    "section": "roles",
    "field": "bullet",
    "value": "Prepared monthly inventory reports in Excel",
    "fields": null,
    "excerpt": "• Prepared monthly inventory reports in Excel",
    "match": [
      2,
      45
    ],
    "parent": "p12",
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p14",
    "section": "roles",
    "field": "bullet",
    "value": "Answered ad-hoc data questions from store managers",
    "fields": null,
    "excerpt": "• Answered ad-hoc data questions from store managers",
    "match": [
      2,
      52
    ],
    "parent": "p12",
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p15",
    "section": "education",
    "field": "entry",
    "value": "Sample State University | B.S. in Statistics | 2014 – 2018",
    "fields": {
      "school": "Sample State University",
      "degree": "B.S. in Statistics",
      "dates": "2014 – 2018",
      "location": ""
    },
    "excerpt": "Sample State University | B.S. in Statistics | 2014 – 2018",
    "match": [
      0,
      58
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p16",
    "section": "skills",
    "field": "group",
    "value": "Languages: Python, SQL, R",
    "fields": {
      "category": "Languages",
      "items": [
        "Python",
        "SQL",
        "R"
      ]
    },
    "excerpt": "Languages: Python, SQL, R",
    "match": [
      0,
      25
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p17",
    "section": "skills",
    "field": "group",
    "value": "Tools: Excel, Tableau, Git",
    "fields": {
      "category": "Tools",
      "items": [
        "Excel",
        "Tableau",
        "Git"
      ]
    },
    "excerpt": "Tools: Excel, Tableau, Git",
    "match": [
      0,
      26
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  },
  {
    "id": "p18",
    "section": "summary",
    "field": "summary",
    "value": "Data analyst who turns messy spreadsheets into clear weekly reports.",
    "fields": null,
    "excerpt": "Data analyst who turns messy spreadsheets into clear weekly reports.",
    "match": [
      0,
      68
    ],
    "parent": null,
    "status": "new",
    "current": null,
    "default_checked": true
  }
];

interface SourcesState {
  links: SourcesDoc['links'];
  phone: string;
  location: string | null;
  imports: ImportMeta[];
}

const fresh = (): SourcesState => ({ links: { linkedin: null, github: null, x: null, portfolio: null, other: [] }, phone: '', location: null, imports: [] });
let state: SourcesState = fresh();

export function resetSources(): void {
  state = fresh();
}

export function demoSources(): SourcesDoc {
  return {
    basics: { name: DEMO_PERSON.name, email: DEMO_PERSON.email, phone: state.phone, location: state.location },
    links: structuredClone(state.links),
    imports: state.imports.map((m) => ({ ...m })),
    profile_rev: DEMO_REV,
  };
}

const invalid = (errors: Array<{ field: string; code: string; message: string }>) =>
  new ApiError({ status: 400, kind: 'http', message: 'Some details need attention.', field: errors[0]?.field ?? null, body: { error: 'Some details need attention.', code: 'invalid_input', errors } });

/** Check a SourcesInput as the server does (D5, D6), or throw its 400 invalid_input. */
function check(input: SourcesInput): void {
  const errors: Array<{ field: string; code: string; message: string }> = [];
  const b = input.basics ?? {};
  for (const [field, fn] of [
    ['phone', validatePhone],
    ['location', validateLocation],
    ['headline', validateHeadline],
  ] as const) {
    const v = b[field];
    const e = typeof v === 'string' ? fn(v) : null;
    if (e) errors.push({ field: `basics.${field}`, ...e });
  }
  if (input.links) {
    const l = input.links;
    const draft: LinksDraft = { linkedin: l.linkedin ?? '', github: l.github ?? '', x: l.x ?? '', portfolio: l.portfolio ?? '', other: l.other.map((r) => ({ ...r })) };
    for (const [field, e] of Object.entries(validateLinks(draft))) errors.push({ field, ...e });
  }
  if (errors.length) throw invalid(errors);
}

const stored = (url: string | null, label?: string): StoredLink | null => (url && url.trim() ? { label: label ?? labelFor(url), url: url.trim(), valid: true } : null);

function write(input: SourcesInput): void {
  const b = input.basics;
  if (b?.phone !== undefined) state.phone = b.phone ?? '';
  if (b?.location !== undefined) state.location = b.location || null;
  if (input.links) {
    const l = input.links;
    state.links = {
      linkedin: stored(l.linkedin),
      github: stored(l.github),
      x: stored(l.x),
      portfolio: stored(l.portfolio),
      other: l.other.filter((r) => r.url.trim()).map((r) => stored(r.url, r.label.trim())!),
    };
  }
}

/** PUT /api/profile/sources in the sandbox: validated, kept in memory, never written. */
export function demoSaveSources(body: unknown): unknown {
  const input = (body ?? {}) as SourcesInput;
  check(input);
  write(input);
  return { ok: true, sources: demoSources(), backup: 'demo', can_undo: true };
}

/** The demo import (D23): the 18 proposals of the demo resume. */
export function demoImportDoc(): ImportDoc {
  return { import: { ...DEMO_META }, proposals: structuredClone(DEMO_PROPOSALS) as Proposal[], dropped: 0, notes: [], profile_rev: DEMO_REV };
}

/** POST /api/profile/imports in the sandbox: the demo import, after about a second of "reading". */
export async function demoUpload(delayMs: number): Promise<ImportDoc> {
  await new Promise((r) => setTimeout(r, Math.max(0, delayMs)));
  if (!state.imports.some((m) => m.id === DEMO_IMPORT_ID)) state.imports = [{ ...DEMO_META }, ...state.imports];
  return demoImportDoc();
}

const idOf = (path: string) => decodeURIComponent(path.split('?')[0]!.split('/')[4] ?? '');

/** Any id reads the one demo import (D23: "the same demo import"). */
export function demoImportGet(_path: string): ImportDoc {
  return demoImportDoc();
}

export function demoImportDelete(path: string): unknown {
  const id = idOf(path);
  state.imports = state.imports.filter((m) => m.id !== id);
  return { ok: true };
}

/** POST /api/profile/imports/:id/apply in the sandbox: the server's checks and counts, nothing written. */
export function demoApply(path: string, body: unknown): unknown {
  void path;
  const req = (body ?? {}) as ApplyRequest;
  const byId = new Map(DEMO_PROPOSALS.map((p) => [p.id, p]));
  const accepted = [...new Set(Array.isArray(req.accepted) ? req.accepted : [])];
  if (!accepted.length && !req.sources) throw new ApiError({ status: 400, kind: 'http', message: 'Tick at least one entry to add.', body: { error: 'Tick at least one entry to add.', code: 'nothing_to_apply' } });
  for (const id of accepted) if (!byId.has(id)) throw new ApiError({ status: 400, kind: 'http', message: 'That entry is not in this import.', field: id, body: { error: 'That entry is not in this import.', code: 'unknown_proposal', field: id } });
  if (req.sources) check(req.sources);
  for (const id of accepted) {
    const p = byId.get(id)!;
    if (p.field === 'bullet' && p.parent && !accepted.includes(p.parent)) throw new ApiError({ status: 400, kind: 'http', message: 'Tick the role of this bullet too.', field: id, body: { error: 'Tick the role of this bullet too.', code: 'bullet_without_role', field: id } });
    if (p.field === 'role' && !accepted.some((b) => byId.get(b)?.parent === id)) throw new ApiError({ status: 400, kind: 'http', message: 'Tick at least one bullet, or untick this role.', field: id, body: { error: 'Tick at least one bullet, or untick this role.', code: 'role_without_bullets', field: id } });
  }
  const applied = { basics: 0, links: 0, roles: 0, bullets: 0, education: 0, skills: 0, headlines: 0, summaries: 0 };
  const skipped: Array<{ id: string; code: 'same'; message: string }> = [];
  for (const id of accepted) {
    const p = byId.get(id)!;
    if (p.status === 'same') {
      skipped.push({ id, code: 'same', message: 'Already in your profile.' });
      continue;
    }
    if (p.section === 'basics') applied.basics++;
    else if (p.section === 'links') applied.links++;
    else if (p.field === 'role') applied.roles++;
    else if (p.field === 'bullet') applied.bullets++;
    else if (p.section === 'education') applied.education++;
    else if (p.section === 'skills') applied.skills++;
    else if (p.section === 'headline') applied.headlines++;
    else if (p.section === 'summary') applied.summaries++;
  }
  const b = req.sources?.basics ?? {};
  applied.basics += (['phone', 'location', 'name', 'email'] as const).filter((k) => b[k] !== undefined).length;
  if (b.headline) applied.headlines++;
  const l = req.sources?.links;
  if (l) applied.links += [l.linkedin, l.github, l.x, l.portfolio].filter((v) => v && v.trim()).length + l.other.filter((r) => r.url.trim()).length;
  if (req.sources) write(req.sources);
  return { ok: true, applied, skipped, backup: 'demo', can_undo: true, profile_rev: DEMO_REV };
}

/** What "Show me" types in the portfolio field. */
export const DEMO_PORTFOLIO = 'https://jordan.example.com';
