# Production dependency remediation — 2026-12-06

Implementation branch: `fix/security-dependencies-20261206`, based on deployed
source `723b37c84900e1a8cdb0f76f45a903f41892d0ff`. This records **local source
verification**, not image publication or deployment.

The delivery branch is rebased logically onto the current fork main by replaying
the two deployed prerequisite commits (`1c49953c`, `723b37c8`) before this patch.
They preserve the already-running atomic investment-account creation/conversion
hotfix and clean-install lock repair, which were absent from fork main. Their
source and tests are carried unchanged, not silently rolled back or described as
new dependency-only work. Real-PostgreSQL acceptance of the inherited hotfix is
not proven by this receipt's database-free tests; the existing DB gate/quarantine
is unchanged. A PR or green CI does not authorize merge or rollout.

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
- Business logic, DB/migrations, financial records, profile configuration,
  credentials and running services were not changed.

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
- Final full suite with V8 coverage: **2565 passed, 73 skipped**, 249 test files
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

Commands (set TMPDIR to the approved scratch directory on managed hosts):

```sh
npm ci --ignore-scripts --no-audit --no-fund
NODE_OPTIONS=--no-experimental-webstorage npm run test:coverage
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
