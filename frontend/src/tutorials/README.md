# Writing a tutorial

A tutorial teaches one feature by having the learner do it on the real screen. The card next to the
control says what to do ("Click Search") and moves on when the action has had its effect. This is
the guide for the area teams (T2a Jobs and the bell, T2b Resumes/generators/Pipeline/Activity,
T2c Outreach/Inbox/Letters/Settings).

## The pieces

| File | What it is |
|---|---|
| `types.ts` | `TutorialDef`, the step kinds, `Until`, the `Signal` union |
| `engine.ts` | The state machine: start, resume, Next, Show me, Back, Skip, Exit, Restart, finish |
| `runner.ts` | The one running tutorial: engine + announcements + progress + sandbox + DOM conditions |
| `hud-coachmark.ts` | The card and spotlight (placement in `placement.ts`) |
| `sandbox.ts` | The API interceptor: every route is `mock`, `server` or `block` |
| `demo-data/<area>.ts` | Fictional demo fixtures, one file per area |
| `catalogue/<area>/<id>.ts` | One tutorial per file; one import + one array line in `catalogue/index.ts` |
| `hud-tutorials-hub.ts`, `hud-learn-this.ts` | The hub, Learn this and the "New here?" nudge |
| `e2e/tutorials.helpers.js` | The E2E harness: walk, probe, request log, cleanup |

## 1. Add anchors and signals to your stage

- Put a stable `data-tutorial="<id>"` on every control a step points at (keep `data-testid` too).
  Anchors are found through open shadow roots. Use kebab-case ids prefixed by the area
  (`jobs-search`, `job-why-toggle`).
- Emit a typed signal **after the outcome is on screen**, not on the click:

  ```ts
  import { tutorialSignal } from '../../tutorials/signals';
  // ...after the results rendered:
  await this.updateComplete;
  tutorialSignal('jobs:results');
  ```

  Add new names to the `Signal` union in `types.ts` (your area's stubs are already there). A typo
  fails `tsc`, and the lint fails when a tutorial waits for a signal nothing emits.

## 2. Write the definition

```ts
export const myTutorial: TutorialDef = {
  id: 'jobs-rerank',                      // stable: progress is keyed by it
  title: 'Claude rerank',
  area: 'jobs',                           // a stage id or settings-<tab>
  summary: 'One line for the hub.',
  minutes: 2,                             // about steps / 3
  entry: { stage: 'jobs' },
  sandbox: true,                          // any risky step: yes
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'switch-on',
      target: 'jobs-rerank-toggle',       // a data-tutorial id (or a full [attr="x"] selector)
      instruction: 'Turn on the rerank',  // a verb first, at most 40 characters
      detail: 'One or two sentences: why, and what will happen.',
      setup: async () => { goTo('jobs'); await waitFor('[data-tutorial="jobs-rerank-toggle"]'); },
      until: { kind: 'signal', name: 'jobs:reranked' },
      showMe: async () => { await press('[data-tutorial="jobs-rerank-toggle"]'); },
    },
  ],
  finish: { message: 'What they can do next, for real.' },
};
```

Step kinds:

| Kind | Card | Advances when |
|---|---|---|
| `point` | yes, with Next | Next. A "read" step: at most one per tutorial, never the last |
| `do` | yes, with Show me | its `until` is met: `signal` (preferred), `click`, `input`/`change` (with `test`), `appears`, `route`, `state` |
| `show-me` | yes | the tutorial ran `run` itself (and `until`, if given) |
| `sandbox` | no | at once: turns demo mode on or off |
| `checkpoint` | no | at once: jumps to `whenTrue` / `whenFalse` by the app state |

Options on shown steps: `setup` (runs before the step, again on Back and on Resume: **make it
idempotent**), `stage` (when the target is on another stage, for "Take me there"), `focus: 'target'`
(leave focus on a control the stage just focused, such as an Undo button), `clear` (parts the card
must also keep clear of, such as the target's toast).

Targets and `appears` selectors: a plain id is a `data-tutorial` anchor; a value starting with `[`,
`#` or `.` is a CSS selector. Buttons built with `busyButton` take `tutorial: '<id>'` for their anchor.
Wait for `input` rather than `change`: `change` does not leave a shadow root (a `change` wait also
listens to `input`, and the lint rejects new ones).

**Modals.** While a modal `<dialog>` is open the page behind it is inert, so the coach mark moves
into the open modal and back out when it closes (`modal-host.ts`). A modal that shows the step
itself with `hud-coach-inline` keeps it there instead. A panel a tutorial walks can also open
modeless (`hud-drawer`'s `modeless`).

**The end.** The sandbox stays on behind the finished card, so the demo result is still there to
look at; Done (or Exit, or another tutorial) turns it off.

**Show me** must press the stage's own control through `lib/bridge` (`goTo`, `press`, `typeInto`), so
the stage's handler, guards and confirms run. On a step that arms a confirm, press only the arming
control; the learner confirms.

## 3. Keep it safe and honest

- Every risky action runs in the sandbox: no send, approval, real delete, build, model call,
  connect, external request or write to the user's data. In `sandbox.ts`, turn your routes' `block`
  rows into `mock` rows answered from `demo-data/<area>.ts` (keep the response types of `api.ts`).
  An unclassified route is blocked and fails the unit test until it is classified.
- The server refuses every write under `X-Resume-Tutorial` anyway (409 `tutorial_sandbox`), so a
  missed mock is an error, never a real call.
- Demo content is fictional and fixed: invented names and companies, addresses only on
  `example.com`, `example.test` or `.example`, "Demo skill" style skills, nothing from the user's
  profile, no generated text. Mark demo items `tutorial: true` and show the Tutorial chip.
- One demo store per route (T3; see the comments in `sandbox.ts`): applications live in
  `demo-data/resumes.ts` (the Pipeline cards are added with `demoAddApps`); saved searches,
  preferences and notifications in `jobsDemo` (`demo-data/jobs.ts`). Reuse them; do not add a second
  answer for a route another tutorial already mocks.
- When the sandbox turns off (`HUD_EVENTS.sandbox` with `on: false`), your stage drops its demo
  items and puts its real state back (see `sandboxChanged` in the Jobs stage).

## 4. Register it

Put the definition in `catalogue/<area>/<id>.ts` and add one import and one array entry in
`catalogue/index.ts` (and remove its line from `PLANNED`, which is empty since T3). If it
is the area's primary tutorial (the `PRIMARY` table), the area leaves `TODO_AREAS` on its own and its
Learn this and nudge switch on.

## 5. Test it

- **Vitest**: `test/tutorials-lint.test.ts` checks every tutorial (verbs, 40 characters, targets in
  the source, signals emitted, one read step, Show me on every `do` step, duration, sandbox flag).
  Add a catalogue test for your tutorials if they have logic (checkpoints, mocks).
- **E2E** (your own spec file, e.g. `e2e/tutorials-jobs.spec.js`):

  ```js
  import { ensureReady, riskyLog, walkTutorial, expectCleanedUp } from './tutorials.helpers.js';
  test('Claude rerank', async ({ page, request }) => {
    await ensureReady(request);
    const log = riskyLog(page);
    await page.goto('/#tutorial/jobs-rerank');
    await walkTutorial(page, request, 'jobs-rerank', [
      { instruction: 'Turn on the rerank', act: (p) => p.getByTestId('jobs-rerank-toggle').click() },
      // one entry per shown step, doing the real action
    ]);
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
  });
  ```

  `walkTutorial` checks the step number and instruction, runs the coach-mark probe (names, 24 px
  targets, card on screen and never over its target, target clickable) on every step, and checks
  the finished card and the stored "done". Run one walk at 1440 and one keyboard + Show me walk at
  1024, and take a screenshot per step.
