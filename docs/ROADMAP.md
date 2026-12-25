# Reliability and data integrity roadmap

This shared roadmap covers MetricCore and
[Zwift-MCP](https://github.com/thomeudt/zwift-mcp). Each increment requires
separate review and approval before implementation of the next. Preserve public
contracts, user isolation, delegated authorization, and existing workflows; do
not deploy or access production data as part of this work.

## 1. CI and recoverability — merged

- Add MetricCore push/PR CI for the checks each project actually provides.
- Verify Zwift-MCP's existing CI, establish baseline results, and rehearse
  restoration using synthetic isolated databases and uploads.
- Document coordinated backup, restore, verification, key retention, and rollback.
- The frontend lint baseline contains four narrowly documented synchronous
  React-effect exceptions and one existing mount-only dependency exception to
  preserve behavior. Reassess them with dedicated behavioral tests before
  changing those effects.
- Existing in-memory server integration fixtures emit a daily-plan transaction
  initialization error even though their tests pass. Investigate that test
  blind spot separately; a production failure has not been established. A
  section-3 full test run also hit this race in the startup failure test; that
  test and the full suite passed on rerun.

## 2. Reliable workout scheduling — merged

- Intervals documents opt-in `upsertOnUid` for event creation; the existing
  create-only proxy could create duplicates on retries and FTP rescheduling.
- Add backwards-compatible opt-in UID upsert to MetricCore and use it in
  Zwift-MCP, report uncertain and partial writes, and disable automatic FTP
  rescheduling before any FTP change.
- Provider mocks exercise lost responses, repeat requests, isolation and FTP
  scaling; each repository tests its side of the proxy contract.
- Existing duplicate UIDs and simultaneous provider requests still need manual
  review; provider-side atomicity has not been established. No live provider
  writes or deployment were performed during development; the user reports
  that both changes have since been deployed.
- Update MetricCore before Zwift-MCP in any separately approved rollout. A new
  MCP against an old backend is rejected before upload; an old MCP against a
  new backend still uses create-only behavior.

## 3. Actuals data integrity — merged and deployed

- The frontend and MCP used read-modify-write replacements; concurrent edits
  could overwrite one another and concurrent creates could add duplicate days.
- Use content-version checks for frontend replacements and deletions and atomic server-side
  partial updates and appends for MCP. Prevent duplicate dates on supported
  writes without deleting or combining existing rows.
- Existing duplicate dates block automatic date-based writes; individual rows
  remain editable by ID. Invalid legacy records require manual recovery.
- Legacy clients that omit version checks remain capable of overwriting newer
  data. Content versions do not track intermediate changes that are reverted.
  Appends are not idempotent; verify an uncertain result before retrying.
  Duplicate prevention covers API writes, not direct database modifications.
- Update MetricCore first in a separately approved rollout. The new MCP refuses
  writes against an old backend; old clients retain their prior behavior.
- Tests use synthetic databases, including concurrent SQLite connections.

## 4. MCP contracts and cycling metrics — merged

- Remove implicit FTP writes from profile and zones reads. Correct MCP tool
  annotations, including masterplan snapshot initialization on read and
  potentially destructive UID upserts.
- Estimate IF and TSS using full rolling 30-second target-power averages and
  working FTP; document scaling and rounding assumptions. Free riding or less
  than 30 seconds yields unknown values instead of assuming zero power.
- Approved public output change: `IF` and `TSS` can be `null`; consumers must
  handle unknown values. Existing tool names and inputs are unchanged.
- Tests use synthetic provider responses only; no live provider writes or
  production deployments were performed.

## 5. Domain validation — merged and deployed

- Validate known actuals, daily-plan targets and measurements at write boundaries:
  reject negative quantities, sleep outside 0–24 hours and RPE outside 0–10.
  Keep missing and blank fields, zero placeholders and unchanged legacy values;
  backup imports still restore historical data without numeric validation.
- This intentionally rejects previously accepted invalid writes with HTTP 400;
  request and successful response shapes are unchanged. Legacy values retained
  during replacement use a guarded update to avoid races.
- MetricCore CI runs the real Zwift-MCP client from its current `main` against
  an isolated MetricCore API with a test-only authentication stub and synthetic
  users; this does not replace OIDC integration tests. Run locally after building
  Zwift-MCP with `MCP_REPO=/path/to/zwift-mcp npm test -- --testMatch '**/tests/*.contract.js'`
  from `workout-tracker-backend`. MCP-only changes are not automatically tested
  against MetricCore until a MetricCore CI run occurs.

## Separate documentation cleanup — merged

- Give both repositories a clearer introduction and move detailed instructions
  into linked guides without mixing documentation work into the reliability
  increments.

## Unified coaching context — in review

- Add a read-only MetricCore aggregation and a versioned Zwift-MCP
  `get_coaching_context` tool. MetricCore owns plan and training interpretation;
  MCP combines it with user-scoped Intervals data and reports partial failures.
- Historical reference dates exclude MetricCore actuals and measurements:
  recording and update times cannot be reliably reconstructed. Current
  strategy, plans, FTP and provider profile are not historical snapshots.
  Exercise-level counts are not muscle-group volumes or verified working sets.
  Provider activities without unambiguous timestamps are excluded, making
  weekly totals unknown. See the MCP assumptions documentation for definitions.
- MetricCore CI continues to test the current MCP `main`; once that branch
  contains the context tool, the contract automatically exercises it. Before
  then, build the matching MCP feature branch and run the contract locally with
  `EXPECT_COACHING_CONTEXT=1 MCP_REPO=/path/to/zwift-mcp npm test -- --testMatch '**/tests/*.contract.js'`
  from `workout-tracker-backend`. The flag fails if that build lacks the tool.
- A separately approved rollout must update MetricCore before Zwift-MCP. No
  production database access, provider writes, or deployment is part of this
  increment. Authentication may maintain identities or rotate tokens; training
  and plan reads do not persist changes.

## Session v2 production readiness — milestone 3 ready for review

- The prototype has been merged, but v2 is **not production-ready**. See the
  [workflow and compatibility matrix](session-v2-compatibility.md) for the
  evidence, unsupported workflows and remaining blockers.
- This branch rejects known v2 documents on legacy write/import paths, detects
  v2 documents already stored in legacy tables, and guards legacy writes and
  imports against stale revisions. SQLite mutation counters also invalidate
  revisions and exercise mappings after an exact content reversal. Missing
  legacy revisions now fail with 428; older clients require updating. Existing
  open-object fields and arrays are protected from implicit loss. V1 gym sets
  use explicit indexed operations. These are intentional API changes.
- Synthetic checks: backend `npm test` (29 suites, 242 tests); frontend
  `npm test -- --run` (29 files, 401 tests), `npm run lint` and `npm run build`;
  Zwift-MCP `npm run check` (11 files, 84 tests) and `npm run build`; the
  cross-repository contract passed with `EXPECT_SESSION_V2=1` and
  `EXPECT_COACHING_CONTEXT=1`, `EXPECT_ACTUALS_REVISIONS=1` and
  `EXPECT_PLAN_TARGET_OPERATIONS=1`.
- The isolated rollback-gate test does not constitute a complete restore or
  make old binaries safe to expose. Import replacement is explicitly
  destructive after confirmation. Legacy plan targets with unknown fields can
  be edited or reordered only by explicit revision-checked operations;
  removing a target also removes its unknown fields. MCP rejects unusual
  historical keys it cannot preserve rather than projecting them silently.
  See the matrix and rollback procedure. Do not deploy this branch yet.
- Milestone 2 builds on merged milestone 1. The current increment uses one
  recording navigation and shared SetLogger, Active Set, gym feedback and ride
  components for v1 and v2. It supports multiple same-sport sessions, explicit
  plan/session and masterplan links, and mixed week and history views. V2 day
  autosave is revision-checked and pauses for unfinished logger and picker drafts;
  conflicts and uncertain responses require an explicit reload. History suggestions require unambiguous personal exercise
  identities and compatible load conventions. Mixed weight, nutrition and
  training summaries preserve unknowns and reject ambiguous same-day data.
  The existing muscle-group approximation can include v2 sets only where
  explicit exercise IDs and the current catalog support a coarse match;
  unmatched sets and insufficiently specific catalog groups remain incomplete.
  The existing forms use format-specific adapters, not a second SetLogger.
  Milestone 2 has been merged; it is not a production release.
- Current synthetic MS2 checks: frontend `npm test -- --run` (29 files,
  434 tests), `npm run lint`, `npm run build`; backend `npm test` (29 suites,
  247 tests). The isolated cross-repository contract passed against the built
  milestone 1 MCP branch with `EXPECT_SESSION_V2=1`,
  `EXPECT_COACHING_CONTEXT=1`, `EXPECT_ACTUALS_REVISIONS=1` and
  `EXPECT_PLAN_TARGET_OPERATIONS=1`. These checks do not establish production
  readiness or replace the later milestones.
- Milestone 3 adds explicit per-session Intervals upload, deletion and guarded
  reconciliation, plus cancellation before a provider write starts. An
  interrupted provider write can be manually released after inspection and
  explicit risk acceptance; its external outcome remains unknown. Delayed or
  independent provider writes cannot be ruled out. See the workflow matrix.
  This milestone is not a production release.
- Current synthetic MS3 checks: backend `npm test` (29 suites, 269 tests);
  frontend `npm test -- --run` (30 files, 442 tests), `npm run lint`, and
  `npm run build`. No live provider writes or production deployment were
  performed.
- Later milestones cover MCP and coaching, verified backup/restore and
  migration, then release verification. Each requires review and approval
  before the next starts.

## Exercise registry, session model and movement pilot — phased delivery

- [Phase 0 architecture and migration proposal](session-model-proposal.md)
  records the verified baseline, versioned domain, coverage gate, migration,
  compatibility, rollback and proposed sequence.
- Phase 3 is frontend-only and independent of data migration. The pilot's three
  movements were extended to every catalog exercise and variant (see the
  [coverage table](movement-coverage.md)); the current movements are approved
  by the user. Optional
  active-set guidance shares the preview tempo engine, is not a measurement
  and never records repetitions automatically. Unapproved movements use
  tempo-only guidance. See the [movement guide](movement-visualization.md).
- Phase 1 adds a versioned, curated starter catalog of roughly 40–60
  commonly performed, functionally distinct exercises across major muscle
  groups and free weights, machines, cables and bodyweight. Provide German and
  English names or aliases, primary and secondary muscles, equipment and
  concise descriptions. The size limit does not apply to historical exercises.
- Keep shared definitions declarative and version-controlled in MetricCore,
  with a documented schema and CI validation of IDs, aliases and references.
  Stable IDs and idempotent imports must preserve personal identities,
  variations, settings and historical records. Never automatically map
  ambiguous historical names. Animations are optional and require review.
- The frontend provides selection, search, details and optional
  visualization while continuing to accept custom names. Catalog maintenance
  remains repository-level work; no catalog or animation editor is planned.
- The catalog/movement work and experimental session prototype have since
  been merged. The remaining production-readiness milestones above are separate
  work; no production migration or deployment is authorized here.
