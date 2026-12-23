// Stub mode for e2e/onboarding-sources.spec.js (add-onboarding-sources D25). Not a spec file.
//
// With ONBOARDING_STUB=1, the spec runs against a HUD server built before the sources API exists:
// `page.route` answers /api/account, /api/profile/sources and /api/profile/imports** from the
// contract examples in ./onboarding-sources/*.json (byte copies of openspec/.../contract). Every
// other route reaches the real server. The stub keeps a little state (the account, the links, the
// stored imports) and records the write bodies, so the spec can assert what the HUD sent.
import { readFileSync } from 'node:fs';

const load = (name) => JSON.parse(readFileSync(new URL(`./onboarding-sources/${name}`, import.meta.url), 'utf8'));

export const STUB = process.env.ONBOARDING_STUB === '1';
const MAX = 10 * 1024 * 1024;
const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

/** The contract's SourcesDoc with no links and no imports (a fresh profile). */
export function blankSources() {
  const d = load('sources-doc.json');
  return { ...d, links: { linkedin: null, github: null, x: null, portfolio: null, other: [] }, imports: [] };
}

const labelFor = (url) => {
  const u = new URL(url);
  return `${u.hostname.replace(/^www\./, '')}${u.pathname}`.replace(/\/+$/, '');
};
const stored = (url, label) => (url ? { label: label ?? labelFor(url), url, valid: url.startsWith('https://') } : null);

/**
 * Install the stub on a page. Options:
 * - `account`: the account GET /api/account starts with (null: first run).
 * - `sources`: the SourcesDoc GET /api/profile/sources starts with.
 * - `uploadDelayMs`: how long an upload takes to answer (to press Cancel meanwhile).
 */
export async function installSourcesStub(page, { account = null, sources = blankSources(), uploadDelayMs = 300 } = {}) {
  const state = {
    account,
    sources: structuredClone(sources),
    puts: [],
    applies: [],
    deletes: [],
    uploads: 0,
    importDoc: load('import-doc.json'),
  };

  await page.route(/\/api\/account(\?.*)?$/, async (route) => {
    const r = route.request();
    if (r.method() === 'GET') return json(route, 200, { account: state.account, suggested: { name: 'Your Name', email: 'you@example.com' } });
    if (r.method() === 'PUT') {
      const b = r.postDataJSON();
      state.account = { name: b.name, email: b.email, tour_done: false };
      return json(route, 200, { ok: true, account: state.account });
    }
    return route.fallback();
  });

  await page.route(/\/api\/profile\/sources(\?.*)?$/, async (route) => {
    const r = route.request();
    if (r.method() === 'GET') return json(route, 200, state.sources);
    if (r.method() === 'PUT') {
      const b = r.postDataJSON();
      state.puts.push(b);
      if (b.links) {
        const l = b.links;
        state.sources.links = { linkedin: stored(l.linkedin), github: stored(l.github), x: stored(l.x), portfolio: stored(l.portfolio), other: l.other.map((o) => stored(o.url, o.label)) };
      }
      if (b.basics?.phone !== undefined) state.sources.basics.phone = b.basics.phone ?? '';
      if (b.basics?.location !== undefined) state.sources.basics.location = b.basics.location || null;
      return json(route, 200, { ok: true, sources: state.sources, backup: 'profile.stub.toml', can_undo: true });
    }
    return route.fallback();
  });

  await page.route(/\/api\/profile\/imports(\/[^?]*)?(\?.*)?$/, async (route) => {
    const r = route.request();
    const path = new URL(r.url()).pathname;
    if (path === '/api/profile/imports' && r.method() === 'POST') {
      state.uploads++;
      const body = r.postDataBuffer() ?? Buffer.alloc(0);
      await new Promise((res) => setTimeout(res, uploadDelayMs));
      if (body.length > MAX + 64 * 1024) return route.fulfill({ status: 413, contentType: 'text/plain', body: 'length limit exceeded' });
      if (/filename="[^"]*scan[^"]*"/.test(body.subarray(0, 512).toString('latin1'))) return json(route, 422, load('error-no-text.json'));
      if (!state.sources.imports.some((m) => m.id === state.importDoc.import.id)) state.sources.imports = [state.importDoc.import, ...state.sources.imports];
      return json(route, 201, state.importDoc);
    }
    const apply = /^\/api\/profile\/imports\/([^/]+)\/apply$/.exec(path);
    if (apply && r.method() === 'POST') {
      const b = r.postDataJSON();
      state.applies.push(b);
      const res = load('apply-response.json');
      const byId = new Map(state.importDoc.proposals.map((p) => [p.id, p]));
      const applied = { basics: 0, links: 0, roles: 0, bullets: 0, education: 0, skills: 0, headlines: 0 };
      for (const id of b.accepted) {
        const p = byId.get(id);
        if (!p) return json(route, 400, { error: 'Unknown entry.', code: 'unknown_proposal', field: id });
        applied[p.field === 'role' ? 'roles' : p.field === 'bullet' ? 'bullets' : p.section] += 1;
      }
      const sb = b.sources?.basics ?? {};
      applied.basics += ['phone', 'location'].filter((k) => sb[k] !== undefined).length;
      if (sb.headline) applied.headlines += 1;
      const sl = b.sources?.links;
      if (sl) applied.links += ['linkedin', 'github', 'x', 'portfolio'].filter((k) => sl[k]).length + sl.other.length;
      return json(route, 200, { ...res, applied });
    }
    const one = /^\/api\/profile\/imports\/([^/]+)$/.exec(path);
    if (one && r.method() === 'GET') return json(route, 200, state.importDoc);
    if (one && r.method() === 'DELETE') {
      state.deletes.push(one[1]);
      state.sources.imports = state.sources.imports.filter((m) => m.id !== one[1]);
      return json(route, 200, { ok: true });
    }
    return route.fallback();
  });

  return state;
}
