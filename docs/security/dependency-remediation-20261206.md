# Production dependency remediation — 2026-12-06

Implementation branch: `fix/security-dependencies-20261206`, based on deployed
source `723b37c84900e1a8cdb0f76f45a903f41892d0ff`. This records **local source
verification**, not image publication or deployment.

The delivery branch is rebased logically onto the current fork main by replaying
the two deployed prerequisite commits (`1c49953c`, `723b37c8`) before this patch.
They preserve the already-running atomic investment-account creation/conversion
hotfix and clean-install lock repair, which were absent from fork main. Their
source and tests were initially replayed unchanged, not silently rolled back or
represented as new dependency-only work. The follow-up below fixes review-found
cash-sleeve issues in that inherited path. Its narrow disposable-PostgreSQL tests
are not full route/live acceptance; the older opt-in DB fixture remains inactive
and quarantine is unchanged. A PR or green CI does not authorize merge or rollout.

## Changes

- Retain the existing narrow Hono 4.13.23 / cross-spawn 7.1.2 lock fixes.
- Override ExcelJS's Unzipper to **0.12.5**, removing the legacy
  `fstream -> rimraf@2 -> glob@7` production branch.
- Override the Glob dependency of **archiver-utils** to **14.0.6**, patched for
  [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g).
  Both archiver-utils 2.1.0 and 3.0.4 consumers are tested against their actual
  `file.expand -> glob.sync` API. Do not substitute a global Glob override:
  other consumers can require the incompatible legacy callback API.
- Keep ExcelJS 4.4.0 and Archiver 5.3.2: no downgrade to ExcelJS 0.3.0 and no
  ESM-only Archiver 8 replacement. `npm audit fix --force` was not used.
- Externalize server-side ExcelJS using Next.js `serverExternalPackages`.
  Unzipper has a lazy optional `@aws-sdk/client-s3` require. Turbopack attempted
  to resolve it eagerly; externalizing preserves the native CommonJS loader
  without adding an unused AWS SDK. The standalone package trace is checked
  explicitly, with parent-project fallback rejected.
- The dependency patch itself did not change business logic. The reviewed
  follow-up below corrects the cash-sleeve helper. No migration, financial-record
  access, profile/credential mutation or running-service change is included.

A nested `exceljs -> archiver-utils -> glob` override resolved only one hoisted
consumer in the initial trial. Root-level **archiver-utils-scoped** override plus
clean `npm ci` fixed both consumers. Check the resolved tree, not just the manifest.

## Verification

- Initial regression run failed on the expected Glob 7.2.3 and Unzipper 0.10.14
  pins; four existing-API behavior tests passed before the change.
- Clean install with scripts disabled passed.
- Final eight synthetic tests cover both consumers, the brace-containing root /
  absolute-ignore advisory reproducer, document previews, structured cells,
  transaction mapping/sign flip, corrupt/missing-sheet rejection, ZIP round-trip,
  Unzipper Open/Parse and ExcelJS streaming writer/reader compatibility.
- Dependency-baseline full suite with V8 coverage: **2565 passed, 73 skipped**, 249 test files
  passed / 2 skipped. Existing quarantine was not expanded. Line coverage
  **40.19%**, statements 39.64%, branches 33.45%, functions 43.81%; these are
  measured scope results, not a high-coverage or live-security claim.
- Production Next.js build and strict TypeScript: **PASS**.
- Independent review caught that checking only the named entrypoints did not
  guard their deeper imports. The corrected smoke copies the dependency artifact
  outside the checkout with NODE_PATH/NODE_OPTIONS cleared and guards every CJS
  resolution against realpath escape; the in-memory XLSX round-trip passes there.
  Runtime evidence/secret-file classes are excluded by metadata before copying
  (a local traced log is not read/copied; Docker already excludes *.log).
  This is dependency-resolution acceptance, not an OS sandbox or image acceptance.
- Whole-tree ESLint: zero errors, 208 warnings; focused changed-file ESLint PASS.
- All load-bearing invariants: **PASS**. `git diff --check`: PASS.
- `npm audit --omit=dev`: **zero findings**. This is a source/lock dependency
  verdict, not an installed-image SBOM scan or deployment acceptance.
- Final full `npm audit`: **zero findings**, down from 17 moderate dependency
  nodes in the preceding candidate. Production audit also remains zero.
  No advisory suppression or audit-level downgrade was introduced.

## Dev/tooling follow-up

- Vitest / coverage-v8 / mocker **4.1.9 -> 4.1.12**; remain on the 4.x release
  train, not the registry's latest 5.x major. Root minimum requirements raised.
- TypeScript-ESLint family **8.72.2 -> 8.74.0**, resolving patched minimatch.
- Scope **minimatch 11.0.10** override to `@ts-morph/common`, retaining ts-morph
  26.0.0 and shadcn 4.23.0. Verify actual in-memory include/exclude behavior.
- Scope **esbuild 0.25.12** override to `@esbuild-kit/core-utils`, retaining
  Drizzle Kit 0.31.11 and its loader API. Verify sync/async TS transforms by
  executing synthetic exports in a VM; run the real CLI's offline schema export
  from disposable empty cwd with only a safe environment and explicit dialect /
  synthetic schema, no DB credentials or project config.
- Five new checks: `tests/lib/dev-tooling-security-compat.test.ts`; schema:
  `tests/fixtures/drizzle-security-schema.ts`.
- npm 10 hit an Arborist `edgesOut` crash during coupled Vitest/coverage peer
  resolution. Temporary npm 12 resolved that transition; default npm 10 then
  normalized its lock and successfully ran clean CI. No force/legacy-peer flags.
- The old core-utils esbuild virtual-lock entry remained invalid despite update
  commands. Invalidate only that stale lock node, have npm resolve the real
  replacement/integrity/platform set, then require clean CI, actual consumer
  version checks and `npm ls` before audit closure. No fabricated lock metadata
  and no whole-lock regeneration.
- Coverage include patterns now select executable source extensions, avoiding
  README-as-JavaScript parsing. No test quarantine or coverage threshold changed.
- Local npm 10 `npm ls --all` exits zero but lists two optional extraneous
  packages (`@emnapi/runtime`, `@img/sharp-wasm32`); this is retained as resolver
  hygiene noise, not represented as a perfectly clean installed tree.


The first extra streaming test used a document-writer archive and failed with
`missing workbook model`. An isolated original ExcelJS/Unzipper baseline and
the candidate failed identically. The supported streaming-writer/reader pair
passes; this change does not claim to repair that pre-existing ExcelJS limit.

## PR review follow-up: cash-sleeve correctness

CodeRabbit review on `109d54e5` completed with one Major/two Minor findings;
its green status was not approval. All three were validated against source:

- Cash-sleeve lookup now accepts explicit `isCash=true` with encrypted
  currency-coded symbols as well as legacy null symbols. The shared lookup
  keeps user/account/currency boundaries in both the initial and recovery read.
  Repeated backfill remains enabled, including normal investment-account edits.
- Insert uses `ON CONFLICT DO NOTHING` then reads the winner. Catching a 23505
  cannot make the enclosing PostgreSQL transaction usable again; unexpected
  database errors still propagate and roll back the enclosing operation.
- Coverage reproduction detects support for the negated Web Storage option
  rather than sending an unsupported flag to Node 20. CI uses the same command.
- `tests/lib/cash-sleeve-pg.test.ts` creates only its own loopback-bound,
  tmpfs-backed PostgreSQL 16.16 container, ignores DATABASE_URL, and cleans only
  the exact owned container (unconfirmed cleanup is an explicit test failure). It pins a local Docker
  Unix socket (ignoring inherited remote contexts), uses per-run database/role/
  ephemeral password, and verifies database/role/cluster identity before any DDL.
  The preassigned name and ownership label survive a timed-out launch and allow
  bounded cleanup retry without stopping someone else's container. It never
  invokes the older shared fixture or connects to deployed/private databases.
- Original helper RED: 2 failures / 3 passes (currency-coded sleeve and race).
  Corrected helper GREEN: **5 passes** on real PostgreSQL, including legacy
  matching and user/account/currency boundaries, new sleeve+pairing, deterministic
  second-connection race within a transaction, repeated repair/edit and later
  failure rollback. No labeled fixture containers remained after execution.
- The schema is minimal/synthetic; securities resolution is mocked to its
  null-DEK behavior solely to inject a committed winner between SELECT/INSERT,
  and diagnostics observation is disabled. The synthetic schema includes cash
  and name-lookup unique indexes; the race winner has a real account pairing.
  Three always-on negative identity checks reject mismatched database/role/cluster.
  These are real helper/PG/ambient
  transaction tests, not a full API-route, real-DEK or live-image acceptance claim.
  CI runs this explicitly with FINLYNQ_CASH_PG_TEST=1, separately from the default
  suite (where the seven tests skip without starting Docker).
- Completed CodeRabbit re-review of 0d61ce35 reported only a test-coverage
  nitpick: legacy NULL-symbol rows were missing from the wrong-scope fixtures.
  Added independent wrong-user/account/currency cases, preserving explicit-cash
  fixtures. Mutation proof: deliberately unscoped legacy OR branch fails all
  three cases; restored production predicate passes all ten checks. Production
  source is unchanged by this test-only follow-up.
- Final follow-up full V8 suite: **2568 passed / 80 skipped**, 250 files passed /
  2 skipped; the seven extra skips are this separately-executed PG lane, not new
  quarantine. Coverage: lines **40.20%**, statements 39.65%, branches 33.46%,
  functions 43.81%. Explicit fixture run: **10 passed** (7 PG + 3 identity checks),
  even with a deliberately invalid inherited DOCKER_HOST/DOCKER_CONTEXT. Strict
  TypeScript, focused ESLint, production build and isolated XLSX smoke: PASS.

Commands (set TMPDIR to the approved scratch directory on managed hosts):

```sh
npm ci --ignore-scripts --no-audit --no-fund
NODE_OPTIONS="$(node -p 'process.allowedNodeEnvironmentFlags.has("--no-experimental-webstorage") ? "--no-experimental-webstorage" : ""')" npm run test:coverage
NODE_OPTIONS="$(node -p 'process.allowedNodeEnvironmentFlags.has("--no-experimental-webstorage") ? "--no-experimental-webstorage" : ""')" FINLYNQ_CASH_PG_TEST=1 npm exec -- vitest run tests/lib/cash-sleeve-pg.test.ts
npm run build
node scripts/check-excel-security-standalone.mjs
npm run lint
npm run audit:invariants
npm audit --omit=dev
npm audit
```

Both audit commands must return zero on the final candidate. Keep publication,
independent review, immutable image provenance, restore rehearsal and live rollout
as separate gates. This receipt closes local dependency-scan findings, not the
security backlog of the running image or the rest of Household Hermes.
