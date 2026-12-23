# frontend/ - the HUD (Lit + Shoelace + TypeScript)

Built by Vite into `frontend/dist/`, which is **committed** and embedded in the `resume` binary
(`src/api/ui.rs`, `include_dir!`) and served at **`/`**. The old `web/` UI is retired (p4 T1b,
2026-12-06); `/next/` redirects to `/`.

```sh
cd frontend
npm ci                 # pinned versions (package-lock.json); .npmrc explains legacy-peer-deps
npm run build          # icons -> tsc --noEmit -> vite build -> dist/ (stable names, no hashes)
npm test               # Vitest (happy-dom): API client, kit, stage registry, token lint
npm run dev            # http://localhost:<port>/ and the kit page /kit.html (dev only)
../scripts/check-frontend-dist.sh   # tsc + Vitest + build + "dist is fresh" + 250 KB gzip budget
```

`cargo build` and `cargo test` need no Node. **After changing anything under `frontend/src`, run
`npm run build` and commit `frontend/dist`**; `scripts/check-frontend-dist.sh` fails on a stale dist.
When branches both change `dist`, rebuild it instead of merging it.

## Layout

| Path | What |
|---|---|
| `src/main.ts` | Boot: Shoelace dark theme, tokens, local Shoelace assets, `<hud-app>`. |
| `src/design/tokens.css` | **All** design tokens, in one `@layer tokens`: 4px spacing (`--sp-*`), 7-step type (`--fs-*`), tracking, colour roles (+ `-rgb`), control heights 28/32/40, radii, elevation (`--elev-*`), motion, layout. |
| `src/design/shoelace-theme.css` | Maps the tokens onto Shoelace's `--sl-*`. |
| `src/api.ts` | Typed client for every endpoint the HUD uses. Every call takes `{ signal }`; errors are `ApiError { status, kind, field, body, retryable }`. |
| `src/components/` | The kit (below). |
| `src/lib/` | `announce` (`#sr-status`), `signal` + `SignalController`, `toast`, `keys`, `time`. |
| `src/shell/hud-app.ts` | Banner, Stages nav, stable content column, Activity dock, toast region, shortcuts dialog. |
| `src/router.ts` | Hash routes in the old UI's form: `#resumes`, `#settings-connections`. |
| `src/stages/<id>/` | One folder per stage: `stage.ts` (definition) + `hud-stage-<id>.ts` (element, own chunk). |
| `src/stages/index.ts` | **One line per stage.** Each stage team edits only its line and its folder. |
| `scripts/token-lint.ts` | Lint run by Vitest: off-scale spacing, raw colours outside `tokens.css`, two `variant="primary"` in one template. |

## Kit

| Element | Use |
|---|---|
| `hud-button` | `variant` primary (one per panel) / secondary / danger / ghost, `size` sm 28 / md 32 / lg 40, `icon`, `icon-only` + `label` (required). |
| `hud-busy-button` | Every server action: `.action = (signal) => api....(..., { signal })`. Busy + `aria-busy`, acts once, elapsed after 1 s, `cancellable` (fires `hud-cancel` for a server-side cancel), inline error + Retry, `hud-done` with the result. |
| `hud-confirm-delete` | `item="…"`. Delete? / "Confirm: delete X", disarms after 8 s, blur, Esc; fires `hud-confirm`. |
| `toasts.show({ message, variant, key, action, timeoutMs })` | Bottom-right above the Activity dock; keyed replace; everything times out (20 s with an action). Or `window.dispatchEvent(new CustomEvent('hud-toast', { detail }))`. |
| `hud-chip` | Tags (`tone` ok / bad / warn / accent): never buttons. |
| `hud-state` | `kind` empty (slot `action`: give a next step) / error (Retry -> `hud-retry`) / loading. |
| Shoelace | `sl-dialog`, `sl-drawer`, `sl-dropdown` + `sl-menu`, `sl-select`, `sl-tooltip`, `sl-tab-group`, `sl-switch`, `sl-icon` (registered in `components/shoelace.ts`; add new ones there and their icons to `scripts/icons.mjs`). Inside a shadow root `sl-tab-group` selects nothing at first: mark the initial `sl-tab` and `sl-tab-panel` `active`. |

## Porting a stage (T2a/T2b/T2c)

1. Replace the placeholder in `src/stages/<id>/hud-stage-<id>.ts` (extend `StageElement`; keep one `<h1 tabindex="-1">`).
2. Call the server only through `api.ts` and `hud-busy-button` (progress, Cancel, Retry).
3. Shared code (`components/`, `lib/`, `api.ts`) changes only additively.

## CSP

Every page is served with `script-src 'self'; style-src 'self'` (no `unsafe-inline`), `connect-src 'self'`,
`font-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`. So: no inline `<script>`,
no `style="…"` attributes in templates (set `el.style.x` or use classes), no `eval`. Lit and Shoelace styles are
constructable stylesheets. Shoelace's "system" icons (normally `data:` URIs fetched at runtime, which
`connect-src 'self'` blocks) are re-pointed at local files.
