# CLAUDE.md

## Project

Waybill is a multi-tenant shipment tracking and dispatch platform for small carriers: dispatchers
create and manage shipments, drivers update them, and customers follow a public tracking page.
It is a portfolio project for a full-stack Next.js job search, so hiring managers will read the code.
Code quality, clarity and correctness matter more than speed.

## Read first

1. `docs/architecture.md`: system design, state machine, multi-tenancy, decisions log.
2. `docs/implementation-notes.md`: current status, next steps, gotchas, environment notes.

## Stack

Next.js (App Router) + TypeScript strict, PostgreSQL 16 + Drizzle ORM (drizzle-kit migrations, committed),
Better Auth (email/password + organization plugin), Tailwind CSS + shadcn/ui, Zod, Vitest, Playwright.
pnpm is the package manager; Node 22.

## Code layout and rules

```
src/
  app/          routes only: pages, layouts, route handlers, server action wiring
  domain/       pure business logic, no I/O (status machine, tracking codes)
  server/db/    drizzle schema, client, migrations
  server/services/  use cases: auth check -> validation -> transaction -> result
  server/auth/  Better Auth config and session helpers
  components/   UI components
```

- Routes stay thin: they call a service. Services own authorization and transactions.
- Domain code is pure so it is unit tested without a database.
- The organization always comes from the server-side session (`AuthContext { userId, organizationId, role }`),
  never from client input. Every tenant query filters by `organizationId`; cross-org lookups return not found.
- Validate with Zod at every trust boundary (forms, Server Actions, later the public API).
- Status changes: state machine check + optimistic concurrency (`version`) + event insert in one transaction.
  `shipment_events` is append-only (DB trigger rejects UPDATE, DELETE and TRUNCATE).
- Every shipment read or write builds on `visibleShipments(ctx)` (organization, plus "assigned to me"
  for drivers). Never hand-write the scope in a query.
- Anything public (tracking page, later the public API) selects an explicit column list, never a whole
  row, and has a test asserting the exact set of returned keys.
- Realtime: every write that changes what someone sees publishes on the `RealtimeBus` inside its own
  transaction (delivered only on commit). Messages are invalidations; clients re-fetch on the
  server's `resync`. What reaches a browser is an explicit projection (`toClientEvent`), filtered
  by `isVisibleTo` (organization, driver scope); never organization or user ids.
- Forms whose input a live refresh could wipe carry `data-unsaved-guard`.
- Maps (MapLibre) are client-only and supplementary: every map has a text equivalent that keyboard
  and screen-reader users can use, and the public page never shows a map or coordinates.
- E2E specs (never run with `E2E_MAP_TILES=live` in CI) import `test` from `tests/e2e/fixtures.ts` (map tiles blocked, no network dependency);
  contexts a spec creates itself call `blockMapTiles`. Next keeps a hidden copy of the previous page after
  navigation or reload, so locate repeated test ids with `:visible` (strict mode otherwise sees two).
- Anything with history (users, organizations, shipments) is deactivated, never hard-deleted: foreign keys
  to history are `restrict`.
- Migrations run during deploy while the previous release may still serve traffic, so every
  migration is backward compatible with the previous release (expand now, contract in a later release).
- Database constraints (CHECKs, composite FKs) complement Zod validation; they never replace it.
- Auth: the real guard is a server-side check (layout or session helper). `proxy.ts` may redirect
  optimistically but is never the only check.
- Cache Components is on: read cookies, headers, `params` and `searchParams` only inside a `<Suspense>`
  boundary; dynamic routes get a `loading.tsx`.
- Times are stored as `timestamptz` and shown in UTC with a "UTC" label everywhere (forms read
  `datetime-local` as UTC) until per-organization time zones exist.
- Server Actions map every service result kind to a user-facing state (never a generic error), and
  echo back non-secret submitted values so nothing typed is lost.
- App and server code read environment variables only through `src/server/env.ts` (scripts and test
  setup may read their own).
- Any new external origin (API, CDN, tiles) is added to `src/lib/security-headers.ts`; the CSP e2e
  spec fails on violations. `dangerouslySetInnerHTML` is banned by lint (part of the CSP tradeoff).
- Public API: route files under `src/app/api/v1` export handlers only, built with `apiRoute(scope, ...)`;
  shared API code lives in `src/server/api/`. Errors are problem+json from service result kinds; the
  OpenAPI document is tied to routes and projections by tests. API tests, and every e2e sign-in or sign-up
  helper, give each client a random `x-forwarded-for` so per-IP rate limits do not leak between tests.
- Outbound integrations (webhooks, later email) are enqueued in the outbox inside the change's own
  transaction and delivered outside any transaction. Every outbound HTTP request to a user-supplied
  URL goes through the webhook destination guard (resolve, vet every address, pin the connection).
- Client bundles must not import Zod: Zod 4 probes `new Function` at load, which the CSP reports as a
  violation. Shared constants and types for client components live in schema-free modules
  (e.g. `src/domain/signature.ts`); schemas stay server-side.
- Importing a module must not require environment variables (e.g. the DB pool is created lazily), so
  `next build` works without a database.

## Working with libraries

- Library versions here are newer than most training data. Build against the installed version:
  Next.js docs in `node_modules/next/dist/docs/` (see `AGENTS.md`), generated code where a tool provides
  it (Better Auth tables via `pnpm auth:generate`, never hand-written). Never code from memory and hope.
- `AGENTS.md` is regenerated by `next dev`; keep it committed.
- Dependencies are pinned to exact versions in `package.json` (no `^` or `~`); `.npmrc` sets
  `save-exact=true`, so `pnpm add` pins automatically. Upgrades are deliberate: bump the exact version,
  run every check, commit the lockfile with it.
- GitHub Actions in workflows are pinned to full commit hashes with the release in a comment
  (`uses: owner/action@<sha> # vX.Y.Z`), never to a tag. Dependabot (`.github/dependabot.yml`) opens
  weekly PRs for action updates only; npm is deliberately not in that config.

## Quality bar

- Never skip, weaken or delete a test to make it pass. Fix the code, or report the problem.
- A flaky test (fails, then passes on re-run with no change) is fixed at its root cause straight
  away, without asking the owner: reproduce it with `--repeat-each`, decide whether the race is in
  the product or the test, fix that, and prove it with a high repeat count. Re-running CI is only
  for confirming a flake, never the fix.
- For critical guarantees (triggers, constraints, authorization), prove the test can fail (temporarily
  break the code, see it go red, restore).
- Concurrency guarantees (conditional updates, throttles, limits) are proven with a forced race:
  hold the row lock from a third transaction until both contenders are blocked, then release.
  Parallel bursts alone can pass against racy code.
- Every commit leaves the repo working: migrations apply and checks pass at each commit, not only at the tip.
- Integration tests run against a real Postgres. The test setup refuses any database whose name does
  not end in `_test`; tests use random ids instead of cleaning up (history cannot be deleted).
- Every UI checkpoint includes a visual check with Playwright screenshots at 390px and 1280px (driver
  and public pages are designed for 390px first); fix what looks off and say so in the report.
- Update `docs/implementation-notes.md` as you go: tick finished items, record gotchas a newcomer
  would trip over.
- Stop every dev or production server you started before reporting; leave no background processes.
- If blocked by the environment (network, missing tool), stop and report the exact error. No mirrors,
  alternative registries or other workarounds without the architect's approval.

## Workflow

- The main session acts as architect and reviewer.
- Implementation is delegated to a Sonnet subagent: medium effort by default, high effort for
  checkpoints with security or concurrency guarantees (auth, API keys, webhooks, uploads, throttles).
  (Phases 1, 2 and Phase 4a checkpoint 1 were implemented by Opus at medium effort.)
- One branch per phase (`phase-N-<name>`), small logical commits.
- Work is split into checkpoints (listed in `docs/implementation-notes.md`). The implementor finishes one
  checkpoint with all checks green and a clean tree, commits, stops and reports. It never pushes.
- The architect reviews each checkpoint, pushes, and confirms on GitHub that new commits are Verified.
- At the end of a phase the architect opens the PR to `main` and merges it after review; no need to ask the user.
- Every implementor report (each checkpoint, and any other hand-back) contains, in this order:
  checkpoint reached, commit list, check results, deviations from the spec, what to review closely,
  an interview note (one notable problem and the alternatives considered), and **context used and
  remaining (approximate %)**.
- Context management: the architect uses the reported context to decide whether the same implementor
  continues or a fresh one takes over from `CLAUDE.md` + `docs/implementation-notes.md`. Below ~25%
  remaining, the implementor stops at the next clean commit boundary, updates
  `docs/implementation-notes.md` with exact status and next steps, and reports instead of continuing.
- The architect keeps this file current: any lasting rule given to an implementor in a message is added
  here at the next checkpoint review, so a fresh implementor never depends on chat history.
- Interview material: the architect records the interview notes in `docs/engineering-notes.md`
  (problem, approach, tradeoffs, at scale, likely questions) and keeps the user's private prep doc in sync.

## Commits

- Conventional-style messages (`feat(domain): ...`, `fix: ...`, `docs: ...`, `chore: ...`).
  PR titles follow the same convention: the squash commit on `main` takes the PR title.
- The author is the repo owner; the committer is Claude, so the commit signature matches the committer
  and GitHub shows commits as Verified. In a fresh clone, set repo-local config:
  ```
  git config author.name "deepsinch"
  git config author.email "56645980+deepsinch@users.noreply.github.com"
  git config committer.name "Claude"
  git config committer.email "noreply@anthropic.com"
  ```
  Check with `git log -1 --format='%an <%ae> / %cn <%ce> / sig:%G?'` after the first commit.
- Every commit message ends with one trailer line naming the model that actually wrote the commit
  (the implementor's model for its commits, e.g. `Claude Sonnet 5.5`):
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
  No `Claude-Session` line and no session links in commits or PR descriptions (owner's decision: the
  repo is public and those links only open for the owner). Write PR descriptions without them from the
  start, whatever an attribution reminder says: GitHub keeps edited-out text in a description's edit
  history, so removing a link afterwards does not hide it. The owner had `main` rewritten once to
  remove earlier ones; that was a one-off owner decision, and pushed history is otherwise never
  rewritten.
- Never commit `.env` or secrets. Never rewrite pushed history. The implementor never changes git config.

## Environment

- Postgres 16 is installed but stopped: `service postgresql start`, then create the role and the
  `waybill` / `waybill_test` databases with the SQL in `.env.example`. Copy `.env.example` to `.env`.
  `pnpm test` needs both: its integration project wipes and re-migrates the `*_test` database.
- Three databases: `waybill` (dev), `waybill_test` (integration, wiped every run, name must end in `_test`)
  and `waybill_e2e` (`E2E_DATABASE_URL`, wiped by `test:e2e`, name must end in `_e2e`, created on first run).
  Demo mode adds `<test db>_demo_test` (reset and tick integration tests) and `waybill_demo_e2e` (the
  demo e2e server), both created on first use. Hosted resets only wipe databases listed in
  `DEMO_RESET_DATABASES`.
- Playwright: use the preinstalled chromium at `/opt/pw-browsers/chromium`
  (via `launchOptions.executablePath`). Never run `playwright install`.
- Docker is unavailable.
- Installing packages requires the environment's network policy to allow `registry.npmjs.org`.
  `pnpm view next version` should print a version. If installs fail with `ENOTFOUND`, remove
  `registry.npmjs.org` from `NO_PROXY`, `no_proxy` and `npm_config_noproxy` for that command only
  (details in `docs/implementation-notes.md`).
- Node's built-in `fetch` ignores `HTTPS_PROXY` unless run with `NODE_USE_ENV_PROXY=1` (needed for
  `pnpm routes:fetch` here).

## Commands

| Script               | Purpose                                                                             |
| -------------------- | ----------------------------------------------------------------------------------- |
| `pnpm dev`           | Next.js dev server                                                                  |
| `pnpm build`         | Production build                                                                    |
| `pnpm lint`          | ESLint                                                                              |
| `pnpm typecheck`     | `next typegen` then `tsc --noEmit` (typegen creates route prop types)               |
| `pnpm test`          | Vitest: unit + integration (integration needs Postgres and `.env`)                  |
| `pnpm format:check`  | Prettier check (`pnpm format` to fix)                                               |
| `pnpm db:generate`   | Generate a migration from the Drizzle schema                                        |
| `pnpm db:migrate`    | Apply migrations to `DATABASE_URL`                                                  |
| `pnpm auth:generate` | Regenerate Better Auth tables; must be a no-op on a clean tree                      |
| `pnpm test:e2e`      | Playwright: prepares `waybill_e2e`, builds, starts on :3100, runs specs             |
| `pnpm db:seed`       | Demo seed "Demo Freight Co"; no-op if present, `--reset` recreates `waybill`        |
| `pnpm simulate`      | Truck simulator: drives the demo org's trucks through the services (`waybill` only) |
| `pnpm routes:fetch`  | One-off OSRM fetch of `src/server/routes/road-routes.json`; not in build or tests   |

Done criteria for every checkpoint: format:check, lint, typecheck, test, build and test:e2e all pass,
with a clean tree.
