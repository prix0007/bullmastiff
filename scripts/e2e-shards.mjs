#!/usr/bin/env node
// The one E2E shard runner (e2e/README.md). It runs the whole Playwright suite in N parallel shards and
// proves that every listed test ran.
//
//   node scripts/e2e-shards.mjs [N] [--base-port P] [--out DIR] [--plan] [--rerun-failed [SUMMARY]]
//
//   N                 shards (default 8)
//   --base-port P     first port of shard 0's block (default 8750); shard i owns P + i*12 .. P + i*12 + 11
//   --out DIR         where the logs and summary.json go (default e2e/shard-results/<time>;
//                     e2e/shard-results/latest points at the last run)
//   --plan            print the split and the port blocks, run nothing
//   --rerun-failed    rerun, one file at a time with no other load, every file that had a failed or
//                     not-run test in SUMMARY (default e2e/shard-results/latest/summary.json), and say
//                     which failures were flakes (passed alone) and which are real (failed again)
//
// How it works:
// 1. `playwright test --list --reporter=json` gives every test and the count per spec file.
// 2. Whole FILES go to shards, largest first, each to the least-loaded shard (ties: the lower shard
//    index; files of equal size in name order). A serial file stays together, every file lands in exactly
//    one shard, and the same suite always gives the same split (plan_sha in the summary).
// 3. Each shard gets its own block of 12 ports, and every port variable the specs read is set inside it
//    (PORT_LAYOUT below). The runner refuses to start if a spec reads a *PORT* variable it does not set,
//    or if a port in a block is taken.
// 4. The shards run in parallel: onboarding in real mode (ONBOARDING_STUB unset), HUD_APPLY_E2E=1, no
//    screenshot switches. Per shard: shard-<i>.log (list reporter), shard-<i>.json (JSON reporter) and
//    shard-<i>/ (Playwright's output dir).
// 5. Coverage: every listed test must have run (passed or failed) or be an intentional skip (test.skip /
//    test.fixme, static or at run time). A test skipped because an earlier test of its serial group
//    failed, a test missing from the report (a crashed shard, a server that did not start) and an
//    interrupted test are "not run". summary.json lists them; the exit code is 1 if anything failed or
//    did not run, 2 for a usage or setup error.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const E2E = join(ROOT, 'e2e');
const PW = join(E2E, 'node_modules/.bin/playwright');
const RESULTS = join(E2E, 'shard-results');
const BLOCK = 12;

/**
 * Every port variable the specs and the config read, as an offset inside the shard's block. Files in a
 * shard run one after another (workers: 1) and every spec stops its servers in afterAll, so specs that
 * never run at the same time share offsets. The shared, fixture and apply servers live for the whole
 * shard and have offsets of their own.
 */
const PORT_LAYOUT = {
  HUD_PORT: 0, // the shared HUD server (playwright.config.js)
  HUD_FIXTURE_PORT: 1, // the static fixture server and the fake ATS pages
  HUD_APPLY_PORT: 2, // the auto-apply HUD server (HUD_APPLY_E2E=1)
  HUD_HUDSPEC_PORT: 3, // hud.spec.js's own pristine server
  HUD_PRIVACY_PORT: 4, // v2-privacy.spec.js's own server (Delete everything)
  HUD_ONBOARD_PORT: 5, // onboarding-sources first-run servers
  HUD_W1_PORT: 5,
  HUD_W2_PORT: 5,
  HUD_G8_PORT: 5,
  HUD_LAYOUT_PORT: 5, // import-layout
  HUD_REBUILD_PORT: 5, // rebuild-options
  HUD_MISSIONS_PORT: 5, // missions-filter (RESUME_TEST_SEED=1)
  HUD_ATS_PORT: 5, // ats-align (RESUME_TEST_SEED=1)
  HUD_RENAME_PORT: 5, // mission-rename (RESUME_TEST_SEED=1)
  HUD_GMAIL_PORT: 5, // gmail-tracking (RESUME_FAKE_MAIL=1, RESUME_TEST_SEED=1)
  HUD_PIPESYNC_PORT: 5, // pipeline-gmail-sync (RESUME_FAKE_MAIL=1, RESUME_TEST_SEED=1)
  HUD_AIMATCH_PORT: 5, // gmail-ai-match (RESUME_FAKE_MAIL=1, RESUME_FAKE_ASSISTANT=1, RESUME_TEST_SEED=1)
  HUD_MAILCO_PORT: 5, // gmail-match-company (RESUME_FAKE_MAIL=1, RESUME_FAKE_ASSISTANT=1, RESUME_TEST_SEED=1)
  HUD_ACKFLOW_PORT: 5, // pipeline-ack-flow (RESUME_FAKE_MAIL=1, RESUME_FAKE_ASSISTANT=1, RESUME_TEST_SEED=1)
  HUD_NHT_PORT: 5, // no-hidden-text: the long-text workspace (RESUME_FAKE_MAIL=1, RESUME_TEST_SEED=1)
  HUD_NHT_PIPELINE_PORT: 5, // no-hidden-text-pipeline: its own long-text server
  HUD_NHT_KIT_PORT: 5, // no-hidden-text-kit: its own long-text server
  HUD_AGENTLOG_PORT: 5, // inbox-agent-log (RESUME_FAKE_MAIL=1, RESUME_FAKE_ASSISTANT=1, RESUME_TEST_SEED=1)
  HUD_AIREAL_PORT: 5, // ai-provider-real (the provider switch on a real server)
  HUD_AIMODEL_PORT: 5, // ai-model-picker (the model selects on a real server)
  HUD_EMPTY_PORT: 5, // first-run-empty: a new and an existing data folder (RESUME_TEST_SEED=1)
  HUD_FIRST_RUN_PORT: 5, // first-run: the setup wizard on a new data folder
  HUD_ROLE_PORT: 5, // resumes-role: the mission's role and the headline's origin (RESUME_TEST_SEED=1)
  HUD_ASSISTANT_PORT: 6, // +0..+2 (one server per width)
  HUD_ASSISTANT_PIPELINE_PORT: 6, // +0..+1
  HUD_ASSISTANT_JOBS_PORT: 6, // +0..+1
  HUD_AUTO_ACCEPT_PORT: 6, // +0..+1
  HUD_ASSISTANT_ALL_PORT: 6, // assistant-full-coverage: one server per width at +0..+1
  HUD_EDGE_PORT: 6, // import-edge-cases: one server per width at +0..+1
  HUD_JSV2_PORT: 6, // job-search-v2: paged, slow, fresh, paged fixtures at +0..+3
  HUD_LOC_PORT: 10, // location-fallback: the server, and its fixtures at +1
  HUD_VISA_PORT: 10, // job-search-visa: the server, and its fixtures at +1
  HUD_INDEX_PORT: 10, // job-index: the server, and its fixtures at +1
  HUD_INDEX_B_PORT: 10, // job-index-b: the server, and its fixtures at +1
};

/** Switches that change what runs or write outside the run: never inherited by a shard. */
const CLEARED_ENV = ['ONBOARDING_STUB', 'HUD_WORKSPACE', 'SHOTS', 'SHOTS_DIR', 'JOBS_TIP_SHOTS', 'G1_ONLY', 'G1_WIDTHS', 'HUD_APPLY_HEADED', 'INDEX_SHOTS', 'AIMATCH_SHOTS', 'AIMODEL_SHOTS', 'CI'];

// ------------------------------------------------------------------------------------------ args

function usage(msg) {
  if (msg) console.error(`e2e-shards: ${msg}`);
  console.error('usage: node scripts/e2e-shards.mjs [N] [--base-port P] [--out DIR] [--plan] [--rerun-failed [SUMMARY]]');
  process.exit(2);
}

function parseArgs(argv) {
  const o = { shards: 8, basePort: 8750, out: null, plan: false, rerun: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => argv[++i] ?? usage(`${a} needs a value`);
    if (a === '--base-port') o.basePort = Number(val());
    else if (a === '--out') o.out = resolve(val());
    else if (a === '--plan') o.plan = true;
    else if (a === '--rerun-failed') o.rerun = argv[i + 1] && !argv[i + 1].startsWith('--') ? resolve(argv[++i]) : join(RESULTS, 'latest/summary.json');
    else if (a === '-h' || a === '--help') usage();
    else if (/^\d+$/.test(a)) o.shards = Number(a);
    else usage(`unknown argument ${a}`);
  }
  if (!(o.shards >= 1)) usage('N must be at least 1');
  if (!(o.basePort > 1024 && o.basePort + o.shards * BLOCK <= 65535)) usage('bad --base-port');
  return o;
}

// ------------------------------------------------------------------------------- environment

function shardEnv(block) {
  const env = { ...process.env };
  for (const k of CLEARED_ENV) delete env[k];
  for (const [k, off] of Object.entries(PORT_LAYOUT)) env[k] = String(block + off);
  env.HUD_APPLY_E2E = '1';
  env.FORCE_COLOR = '0';
  return env;
}

/** Every `process.env.*PORT*` the specs, helpers and config read must be in PORT_LAYOUT. */
function checkPortVars() {
  const seen = new Set();
  for (const f of readdirSync(E2E).filter((f) => f.endsWith('.js'))) {
    for (const m of readFileSync(join(E2E, f), 'utf8').matchAll(/process\.env\.([A-Z0-9_]*PORT[A-Z0-9_]*)/g)) seen.add(m[1]);
  }
  const missing = [...seen].filter((k) => !(k in PORT_LAYOUT)).sort();
  if (missing.length) usage(`the specs read port variables the runner does not set: ${missing.join(', ')} (add them to PORT_LAYOUT)`);
}

function portFree(port) {
  return new Promise((res) => {
    const s = createServer();
    s.once('error', () => res(false));
    s.listen(port, '127.0.0.1', () => s.close(() => res(true)));
  });
}

async function checkPortsFree(blocks) {
  const taken = [];
  for (const b of blocks) for (let p = b; p < b + BLOCK; p++) if (!(await portFree(p))) taken.push(p);
  if (taken.length) usage(`ports already in use: ${taken.join(', ')} (pick another --base-port)`);
}

/** Servers still listening in a block after its shard ended (a spec that did not stop one): stop them. */
function sweepBlock(block) {
  let out = '';
  try {
    out = execFileSync('lsof', ['-nP', `-iTCP:${block}-${block + BLOCK - 1}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' });
  } catch {
    return []; // lsof exits 1 when nothing listens
  }
  const leaked = [];
  for (const pid of new Set(out.split('\n').filter(Boolean).map(Number))) {
    const cmd = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
    // Only the servers this suite starts: our own resume binary, or the e2e fixture server.
    if (cmd.includes(join(ROOT, 'target/release/resume')) || cmd.startsWith('../target/release/resume') || cmd.includes('fixture-server.py')) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // already gone
      }
      leaked.push({ pid, command: cmd });
    }
  }
  return leaked;
}

// ------------------------------------------------------------------------------ the JSON report

/** Walk a Playwright JSON report: one entry per (spec, project). */
function* testsOf(report) {
  function* walk(suite) {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests) {
        const key = `${spec.file}::${spec.id}::${t.projectName ?? ''}`;
        yield { key, file: spec.file, title: spec.title, line: spec.line, test: t };
      }
    }
    for (const s of suite.suites ?? []) yield* walk(s);
  }
  for (const s of report.suites ?? []) yield* walk(s);
}

/** Titles with their describe path, for the summary. */
function titlesOf(report) {
  const map = new Map();
  function walk(suite, path) {
    const here = suite.title && !suite.title.endsWith('.js') ? [...path, suite.title] : path;
    for (const spec of suite.specs ?? []) for (const t of spec.tests) map.set(`${spec.file}::${spec.id}::${t.projectName ?? ''}`, [...here, spec.title].join(' > '));
    for (const s of suite.suites ?? []) walk(s, here);
  }
  for (const s of report.suites ?? []) walk(s, []);
  return map;
}

const isIntentionalSkip = (t, last) =>
  [...(t.annotations ?? []), ...(last?.annotations ?? [])].some((a) => a.type === 'skip' || a.type === 'fixme');

/** passed | failed | skipped (intentional) | not_run, with the reason for not_run. */
function outcome(entry) {
  if (!entry) return { state: 'not_run', reason: 'missing from the report' };
  const t = entry.test;
  const last = t.results?.[t.results.length - 1];
  if (!last) return isIntentionalSkip(t) || t.expectedStatus === 'skipped' ? { state: 'skipped' } : { state: 'not_run', reason: 'no result' };
  if (last.status === 'skipped') {
    return isIntentionalSkip(t, last) || t.expectedStatus === 'skipped' ? { state: 'skipped' } : { state: 'not_run', reason: 'skipped after a failure earlier in its serial group' };
  }
  if (last.status === 'interrupted') return { state: 'not_run', reason: 'interrupted' };
  if (t.status === 'expected' || t.status === 'flaky') return { state: 'passed' };
  const err = last.error?.message ?? last.errors?.[0]?.message ?? '';
  return { state: 'failed', status: last.status, error: err.replace(/\u001b\[[0-9;]*m/g, '').split('\n').slice(0, 6).join('\n') };
}

// ------------------------------------------------------------------------------- list and plan

function listTests(env) {
  const r = spawnSync(PW, ['test', '--list', '--reporter=json'], { cwd: E2E, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  let report;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    usage(`playwright --list failed:\n${r.stderr || r.stdout}`);
  }
  if (report.errors?.length) usage(`playwright --list reported errors:\n${report.errors.map((e) => e.message).join('\n')}`);
  const tests = [...testsOf(report)];
  const titles = titlesOf(report);
  const perFile = new Map();
  for (const t of tests) perFile.set(t.file, (perFile.get(t.file) ?? 0) + 1);
  return { tests, titles, perFile };
}

/** Largest file first to the least-loaded shard; deterministic. */
function binPack(perFile, n) {
  const files = [...perFile.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const shards = Array.from({ length: n }, (_, i) => ({ index: i, load: 0, files: [] }));
  for (const [file, count] of files) {
    const s = shards.reduce((best, x) => (x.load < best.load ? x : best));
    s.files.push(file);
    s.load += count;
  }
  for (const s of shards) s.files.sort();
  return shards;
}

const fileArg = (f) => `/${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

// ----------------------------------------------------------------------------------- one run

function runPlaywright({ files, env, log, json, output }) {
  return new Promise((res) => {
    const started = Date.now();
    const out = createWriteStream(log);
    const child = spawn(PW, ['test', ...files.map(fileArg), '--reporter=list,json', `--output=${output}`], {
      cwd: E2E,
      env: { ...env, PLAYWRIGHT_JSON_OUTPUT_NAME: json },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // its own process group, so an interrupt stops the whole shard
    });
    running.add(child);
    child.stdout.pipe(out, { end: false });
    child.stderr.pipe(out, { end: false });
    child.on('close', (code, signal) => {
      running.delete(child);
      out.end();
      res({ code, signal, ms: Date.now() - started });
    });
  });
}

const running = new Set();
/** The port blocks in use, swept for leftover servers on an interrupt. */
const activeBlocks = new Set();
function stopAll() {
  for (const c of running) {
    try {
      process.kill(-c.pid, 'SIGTERM');
    } catch {
      // gone
    }
  }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.error(`\ne2e-shards: ${sig}, stopping the shards`);
    stopAll();
    // Playwright's web servers run in groups of their own: give them a moment, then stop what is left.
    setTimeout(() => {
      for (const b of activeBlocks) sweepBlock(b);
      process.exit(130);
    }, 3000);
  });
}

/**
 * macOS: hold an idle-sleep assertion while the run lasts (`caffeinate -i -w <our pid>`). A Mac that
 * dozes off mid-run stalls every shard and turns timeouts into noise.
 */
function stayAwake() {
  if (process.platform !== 'darwin') return;
  try {
    spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore', detached: true }).unref();
  } catch {
    // no caffeinate: run anyway
  }
}

function readReport(json) {
  try {
    return JSON.parse(readFileSync(json, 'utf8'));
  } catch {
    return null;
  }
}

/** Tally one shard: the listed tests it owns against what its report says. */
function tally(expected, report, titles) {
  const got = new Map();
  if (report) for (const e of testsOf(report)) got.set(e.key, e);
  const r = { passed: 0, failed: 0, skipped: 0, not_run: 0, failures: [], not_run_tests: [], unexpected_tests: [] };
  for (const t of expected) {
    const o = outcome(got.get(t.key));
    r[o.state]++;
    if (o.state === 'failed') r.failures.push({ file: t.file, line: t.line, title: titles.get(t.key), status: o.status, error: o.error });
    if (o.state === 'not_run') r.not_run_tests.push({ file: t.file, line: t.line, title: titles.get(t.key), reason: o.reason });
    got.delete(t.key);
  }
  // A test the shard ran but the list did not have (a title that changes between runs).
  for (const e of got.values()) r.unexpected_tests.push({ file: e.file, line: e.line, title: e.title });
  r.errors = (report?.errors ?? []).map((e) => (e.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').split('\n').slice(0, 4).join('\n'));
  return r;
}

function gitHead() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function newOutDir(out) {
  const dir = out ?? join(RESULTS, new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(dir, { recursive: true });
  if (!out) {
    rmSync(join(RESULTS, 'latest'), { force: true });
    symlinkSync(relative(RESULTS, dir), join(RESULTS, 'latest'));
  }
  return dir;
}

const fmt = (ms) => `${Math.floor(ms / 60000)}m${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}s`;

/** Tests finished so far in a list-reporter log (for the progress line). */
function doneIn(log) {
  try {
    return (readFileSync(log, 'utf8').match(/^\s+(✓|✘|-)\s+\d+ /gm) ?? []).length;
  } catch {
    return 0;
  }
}

// ------------------------------------------------------------------------------- the full run

async function fullRun(o) {
  checkPortVars();
  if (!existsSync(join(ROOT, 'target/release/resume'))) usage('target/release/resume is missing: run cargo build --release first');
  const blocks = Array.from({ length: o.shards }, (_, i) => o.basePort + i * BLOCK);
  const { tests, titles, perFile } = listTests(shardEnv(blocks[0]));
  const plan = binPack(perFile, o.shards);
  const planSha = createHash('sha256').update(JSON.stringify(plan.map((s) => s.files))).digest('hex').slice(0, 12);

  console.log(`e2e-shards: ${tests.length} tests in ${perFile.size} files, ${o.shards} shards, plan ${planSha}`);
  for (const s of plan) console.log(`  shard ${s.index}  ports ${blocks[s.index]}-${blocks[s.index] + BLOCK - 1}  ${String(s.load).padStart(4)} tests  ${s.files.length} files: ${s.files.join(' ')}`);
  if (o.plan) return 0;

  await checkPortsFree(blocks);
  for (const b of blocks) activeBlocks.add(b);
  stayAwake();
  const out = newOutDir(o.out);
  console.log(`e2e-shards: logs in ${out}`);
  const started = Date.now();
  const byFile = new Map();
  for (const t of tests) (byFile.get(t.file) ?? byFile.set(t.file, []).get(t.file)).push(t);

  const shardRuns = plan.map((s) => {
    const block = blocks[s.index];
    const log = join(out, `shard-${s.index}.log`);
    const json = join(out, `shard-${s.index}.json`);
    return runPlaywright({ files: s.files, env: shardEnv(block), log, json, output: join(out, `shard-${s.index}`) }).then((r) => {
      const leaked = sweepBlock(block);
      const t = tally(s.files.flatMap((f) => byFile.get(f)), readReport(json), titles);
      console.log(`  shard ${s.index} done in ${fmt(r.ms)}: ${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped, ${t.not_run} not run${leaked.length ? `, ${leaked.length} leaked servers stopped` : ''}`);
      return { index: s.index, ports: [block, block + BLOCK - 1], files: s.files, tests: s.load, exit_code: r.code, signal: r.signal, duration_ms: r.ms, log, report: json, leaked_servers: leaked, ...t };
    });
  });
  const heartbeat = setInterval(() => {
    const done = plan.reduce((n, s) => n + doneIn(join(out, `shard-${s.index}.log`)), 0);
    console.log(`  ... ${fmt(Date.now() - started)}  ${done}/${tests.length} tests finished`);
  }, 60_000);
  const shards = await Promise.all(shardRuns);
  clearInterval(heartbeat);

  const sum = (k) => shards.reduce((n, s) => n + s[k], 0);
  const summary = {
    head: gitHead(),
    started: new Date(started).toISOString(),
    duration_ms: Date.now() - started,
    shards_n: o.shards,
    base_port: o.basePort,
    plan_sha: planSha,
    listed: tests.length,
    files: perFile.size,
    totals: { passed: sum('passed'), failed: sum('failed'), skipped: sum('skipped'), not_run: sum('not_run'), unexpected: shards.reduce((n, s) => n + s.unexpected_tests.length, 0) },
    shards: shards.map((s) => {
      const { report, ...rest } = s;
      return { ...rest, unexpected: s.unexpected_tests.length };
    }),
  };
  // Every file in exactly one shard (a check on the plan itself).
  const owners = new Map();
  for (const s of plan) for (const f of s.files) owners.set(f, (owners.get(f) ?? 0) + 1);
  summary.coverage_ok = summary.totals.not_run === 0 && summary.totals.unexpected === 0 && [...perFile.keys()].every((f) => owners.get(f) === 1);
  writeFileSync(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

  const t = summary.totals;
  console.log(`\ne2e-shards: ${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped (intentional), ${t.not_run} not run of ${tests.length} listed, in ${fmt(summary.duration_ms)}`);
  for (const s of shards) for (const f of s.failures) console.log(`  FAILED  [shard ${s.index}] ${f.file}:${f.line} ${f.title}`);
  for (const s of shards) for (const n of s.not_run_tests) console.log(`  NOT RUN [shard ${s.index}] ${n.file}:${n.line} ${n.title} (${n.reason})`);
  for (const s of shards) for (const e of s.errors) console.log(`  ERROR   [shard ${s.index}] ${e.split('\n')[0]}`);
  console.log(`e2e-shards: summary in ${join(out, 'summary.json')}${t.failed || t.not_run ? '; rerun the failures alone with --rerun-failed' : ''}`);
  return summary.coverage_ok && t.failed === 0 ? 0 : 1;
}

// ------------------------------------------------------------------------------ --rerun-failed

async function rerunFailed(o) {
  if (!existsSync(o.rerun)) usage(`no summary at ${o.rerun}`);
  checkPortVars();
  const prev = JSON.parse(readFileSync(o.rerun, 'utf8'));
  const bad = new Map(); // file -> [{title, kind}]
  for (const s of prev.shards) {
    for (const f of s.failures) (bad.get(f.file) ?? bad.set(f.file, []).get(f.file)).push({ title: f.title, line: f.line, kind: 'failed' });
    for (const n of s.not_run_tests) (bad.get(n.file) ?? bad.set(n.file, []).get(n.file)).push({ title: n.title, line: n.line, kind: 'not_run' });
  }
  if (!bad.size) {
    console.log('e2e-shards: nothing failed or was left unrun in that summary');
    return 0;
  }
  const block = o.basePort;
  await checkPortsFree([block]);
  activeBlocks.add(block);
  stayAwake();
  const out = join(dirname(o.rerun), 'rerun');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const env = shardEnv(block);
  const { titles } = listTests(env);
  const results = [];
  // One file at a time, whole (a serial group needs the tests before the failure), and nothing else running.
  for (const [file, items] of [...bad.entries()].sort()) {
    const name = file.replace(/\.spec\.js$/, '');
    const json = join(out, `${name}.json`);
    const r = await runPlaywright({ files: [file], env, log: join(out, `${name}.log`), json, output: join(out, name) });
    sweepBlock(block);
    const report = readReport(json);
    const got = new Map();
    if (report) for (const e of testsOf(report)) got.set(titles.get(e.key), e);
    for (const it of items) {
      const o2 = outcome(got.get(it.title));
      const verdict = o2.state === 'passed' ? 'flake' : o2.state === 'failed' ? 'real' : o2.state === 'skipped' ? 'skipped' : 'still_not_run';
      results.push({ file, line: it.line, title: it.title, first_run: it.kind, rerun: o2.state, verdict, error: o2.error });
      console.log(`  ${verdict.toUpperCase().padEnd(13)} ${file}:${it.line} ${it.title}`);
    }
    console.log(`  (${file} alone: ${fmt(r.ms)})`);
  }
  const summary = { head: gitHead(), from: o.rerun, results, flakes: results.filter((r) => r.verdict === 'flake').length, real: results.filter((r) => r.verdict === 'real').length, still_not_run: results.filter((r) => r.verdict === 'still_not_run').length };
  writeFileSync(join(out, 'rerun-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`e2e-shards: ${summary.flakes} flaky (passed alone), ${summary.real} real failures, ${summary.still_not_run} still not run; ${join(out, 'rerun-summary.json')}`);
  return summary.real || summary.still_not_run ? 1 : 0;
}

const opts = parseArgs(process.argv.slice(2));
process.exit(opts.rerun ? await rerunFailed(opts) : await fullRun(opts));
