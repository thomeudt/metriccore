# Exercise registry and session model — Phase 0 proposal

Status: **Phase 2 prototype merged, production readiness incomplete**. This document does not approve a
production migration or deployment. MetricCore remains the system of record;
Zwift-MCP orchestrates user-delegated access and exposes context to an external
coach.

## Phase 2 prototype status

The merged prototype contains a preliminary session schema and SQLite store,
including separate planned and actual sessions, explicit links, revision
checks, provider-import idempotency, legacy read guards and database-level
collision guards. A prototype router and MCP tools exist in their respective
branches. A synthetic contract exercises the MCP client against the router
mounted by the real server. The user reports that the experimental API is
reachable through the production MCP; this has not been independently checked
and does not establish production readiness. A mixed-format timeline exposes legacy and v2
records without converting them; pagination is not a snapshot across requests.
The frontend has a basic multi-session editor, workout-link action and
move-preview confirmation. On an explicit v2 compatibility conflict, home and
history can use limited mixed-format views instead of silently omitting data.
Those views do not provide the full legacy analytics or editing workflows.
The editor includes registry selection, movement previews, explicit set entry,
a manually started rest timer and selected day-level fields; it is not equivalent to the legacy
logger and does not provide all legacy views. A session JSON export includes
v1/v2 plans and actual days from a single read snapshot, but **is not a
restorable backup**: uploads, exercise registry, provider references, import
idempotency and other application data are missing. Workout-link actions and
moves modify local references only, not external provider events.

The API is disabled unless the server is started with
`METRICCORE_SESSION_V2_EXPERIMENTAL=true`. The experimental editor and export
entry under "Daten und Import" are separately hidden unless the frontend is
built with `VITE_SESSION_V2_EXPERIMENTAL=true`. These switches are for isolated,
synthetic fixtures only, not a production release mechanism. Disabling them
does not undo v2 writes or restore legacy access to affected data.

The current [workflow assessment](session-v2-compatibility.md) records
integrity changes, client compatibility requirements and outstanding release
blockers.

Other v1 consumers, workout synchronization, full backup/restore and rollback
paths still need implementation or verification. The guards and passing
synthetic tests do not establish release readiness. Do not enable v2 writes
against real data, migrate real data or deploy this prototype until those
paths are implemented and verified together.

## Verified starting point

The assessment uses MetricCore `e0499e8` and Zwift-MCP `e8b2c83`, both on
their local `main` branches. No production database was accessed.

- [`DAY_PLAN v1`](../workout-tracker-backend/schemas/dayPlanSchema.js) is a
  strict object with one `gym` and one `ride` section, plus mandatory nutrition
  and supplement objects. The MCP
  [`dailyPlan` schema](https://github.com/thomeudt/zwift-mcp/blob/e8b2c83/src/engine/dailyPlan.ts)
  independently enforces the same v1 structure. Daily plans are stored by user
  and date; revision checks are available, but not mandatory for all legacy
  clients. Moves and swaps are transactions.
- Actual training days are user-scoped JSON records, not separate sessions
  ([schema](../workout-tracker-backend/db/database.js)).
  [`patchDay`](../workout-tracker-backend/services/actuals.js) provides
  atomic partial updates and append semantics, refuses duplicate-date writes,
  and preserves unknown fields. Full replacements and backup imports also
  exist; their legacy compatibility must be accounted for explicitly.
- Exercise names are free text. The
  [logger](../daily-tracker/src/components/SetLogger.jsx) groups and recalls
  sets by exact exercise name and supports adding arbitrary names. The
  [dashboard muscle mapping](../daily-tracker/src/helpers/muscles.js) is a
  name-based display heuristic, not verified exercise classification.
  Masterplan and session-template exercise descriptions can also be prose or
  contain alternatives; they are not all unambiguous exercises.
- The [planner store](../workout-tracker-backend/services/plannerStore.js)
  persists workout documents and UID/event associations per user.
  [Zwift-MCP scheduling](https://github.com/thomeudt/zwift-mcp/blob/e8b2c83/src/mcp/planner.ts)
  uses UID upsert, reports uncertain partial outcomes, and disables automatic
  FTP rescheduling. Current ride imports map provider values into the
  day's ride object; they do not persist an external activity ID in that object.
- The current [coaching context](../workout-tracker-backend/services/coachingContext.js)
  counts completed logged sets, not verified working sets; it compares exact
  names, excludes ambiguous duplicate dates, and excludes unversioned
  MetricCore actuals and measurements for historical reference dates.
  [Zwift-MCP](https://github.com/thomeudt/zwift-mcp/blob/e8b2c83/src/engine/coachingContext.ts)
  combines this with Intervals and reports source limitations.
- [`useViewHistory`](../daily-tracker/src/hooks/useViewHistory.js) handles
  browser navigation, while SetLogger keeps drafts locally and receives its
  rest-timer start from its parent. A movement view must not unmount the logger
  or disrupt that navigation and timer state.

The supplied local movement reference was inspected but is intentionally not
committed. It illustrates the three requested movements with flat 2D
geometry, two figure greys, `--gym` for the target muscle and outline,
`--ink` equipment, and a light rotation point. Its geometry and cues are
explicitly estimates, not approved instruction. Its direct HTML/SVG string
rendering is reference material, not the proposed implementation.

## Proposed versioned domain

These are illustrative logical contracts, not finalized API schemas.
Unknown values are `null` or absent according to the final field contract;
they are never inferred from blank legacy placeholders.

### Registry

- **Definition:** stable opaque `exercise_id`, canonical name when known,
  aliases, optional movement pattern, muscle contributions, equipment
  category, description, and visualization reference. Classification and
  aliases have provenance and review status. Unknown is valid.
- **Variant:** optional stable `variant_id`, linked to a definition, captures
  mechanically relevant setup and supported load/repetition conventions.
  Different machines or meaningful variations are not merged automatically.
- **Personal exercise:** stable `personal_exercise_id`, user-owned name,
  optional definition/variant references, equipment settings, notes and
  aliases. An unresolved legacy name can remain a valid user-owned custom
  exercise without a global definition.
- Use a small user-scoped SQLite model first; these are conceptual distinctions,
  not a requirement for three independent services. Shared definitions, if
  introduced, contain no user's private names, settings, or training records.
  All user-owned lookups and mappings are authorized and scoped by user.
- New references retain `exercise_id` or `personal_exercise_id` **and** the
  display name as recorded at the time. Reclassification or renaming never
  rewrites the historical text or silently changes comparable histories.
- Phase 1 also needs a curated, versioned starter catalog of approximately
  40–60 common, functionally distinct exercises, with German and English
  names or aliases, primary and secondary muscles, equipment and concise
  descriptions. Cover major movement patterns and free weights, machines,
  cables and bodyweight; the limit does not apply to historical exercises.
- Maintain shared definitions as self-contained, declarative repository data
  with a documented validated schema. CI must validate identifiers, aliases
  and references. Preserve stable IDs; updates must be idempotent and never
  overwrite personal settings, identities, variations or historical records.
  Descriptions, equipment variants and reviewed movement references may be
  optional. Historical mappings must not be automatic unless unambiguous.
- The future frontend supports exercise selection, search, details, optional
  visualizations and custom names. It does not include catalog, movement or
  administration editors; library maintenance is a repository-level task.

### Planned day and sessions

An illustrative `DAY_PLAN v2`:

```json
{
  "version": "DAY_PLAN v2",
  "date": "2030-01-01",
  "status": "planned",
  "strategy_ref": { "plan_id": "plan-1", "revision": 3, "phase_id": "base" },
  "sessions": [
    {
      "session_id": "session-1",
      "sport": "strength",
      "priority": "primary",
      "start_time": null,
      "duration_min": null,
      "objective": null,
      "intensity": null,
      "rationale": null,
      "constraints": [],
      "exercises": [
        {
          "exercise_id": "exercise-1",
          "recorded_name": "Example exercise",
          "sets": [
            { "type": "working", "count": 3, "reps": { "min": 8, "max": 10 },
              "load": { "value": null, "unit": null, "convention": null },
              "rir": null, "tempo": null, "rest_seconds": null, "notes": null }
          ]
        }
      ]
    }
  ],
  "nutrition": null,
  "supplements": null
}
```

An empty `sessions` array represents a rest day. Session IDs are stable across
edits and moves; multiple sessions may share a sport. Sport must allow future
activity types without requiring a fake gym or ride. Set types include
warm-up, working, top, backoff, drop and rest-pause, with unknown allowed.
Load convention and unit must support bodyweight, assistance, machine-stack
labels and other non-kg conventions without inventing conversion factors.
Free-form legacy targets remain available verbatim when not safely parseable.

### Actual day and sessions

`DAILY_ACTUALS v2` keeps check-ins, sleep, stress, body observations, nutrition
and notes at day level. It holds zero or more actual sessions, each with a
stable ID, sport, optional planned-session link, optional provider/account and
external activity ID, provenance, measured fields and structured strength
sets. A completed set may omit unknown load, reps, RIR, type or unit; unknown
is not zero. Historical links to plans or imported activities require evidence
or explicit user confirmation.

For new imports, define an atomic idempotency key scoped to the user, provider,
connected account and external activity ID. A retry returns the existing
result; conflicting payloads or uncertain provider outcomes are surfaced.
Legacy imports without a preserved external ID cannot be retroactively
deduplicated reliably. Recording and modification timestamps can be added for
new operations, but cannot reconstruct when old data was entered or edited.

### Workout lifecycle

Represent optional explicit links from masterplan revision/phase to planned
session, generated workout, scheduled provider event and completed actual.
Keep existing workout ID, UID, event ID, revision and partial-failure rules.
Moving, changing or cancelling a plan must show affected links and require a
separate explicit synchronization action; never silently update or delete an
external event. Provider/manual edits and uncertain results remain visible.

## Historical exercise coverage

1. Build a read-only inventory over all applicable user-owned actuals, saved
   daily plans, masterplan snapshots and gym templates, including older
   versions where present. Inventory individual occurrences as well as names;
   preserve source, user, record ID, revision/content version, location and
   original raw value. Handle duplicate training dates separately.
2. Create stable per-user IDs for every identified exercise occurrence.
   Exact matches may be proposed, but ambiguous labels, free-text alternatives,
   missing names, distinct equipment and uncertain aliases remain separate
   unresolved/custom candidates until reviewed. Do not invent a muscle group,
   name, movement, session or historical link.
3. Store occurrence-to-identity mappings separately from original documents.
   Source locations are valid only for the recorded source revision: on edits,
   rebuild or invalidate affected mappings transactionally and surface
   incomplete coverage until reconciled. Never silently apply an old array
   index to a changed document.
4. Produce a user-scoped report of source counts, occurrences, IDs, original
   names, candidate aliases, unresolved classifications, possible duplicates,
   malformed records and exclusions. Do not commit the report or personal
   names. A gate requires **100% of identified exercise occurrences** to have
   a valid stable ID and zero unaccounted source records. Malformed or
   unparseable records are explicit blockers, not silently counted as covered.
   Unnamed occurrences receive an unresolved opaque identity, not a fabricated
   exercise name. Muscle classification can remain unknown.
5. Re-running the inventory and mapping process against unchanged input must
   preserve IDs and produce the same coverage. Manual review decides any
   equivalence; distinct variant histories stay separate.

Run first on synthetic fixtures. A report based on a real database or an
authorized copy requires separate explicit approval; no coverage percentage
for existing personal data is claimed here.

## Compatibility, migration and rollback

1. **Expand first.** Introduce additive user-scoped storage, read-only
   inventory and capability/version discovery. Preserve original v1 JSON
   bytes, ownership, dates, duplicate IDs and unknown fields. Reads never
   silently initialize or migrate training records.
2. **Rehearse.** On isolated synthetic SQLite copies, record pre-migration
   checksums and per-user counts for records, dates, sessions, occurrences and
   sets; exercise malformed JSON, duplicate dates, multiple users, interrupted
   runs and concurrent writes. Re-run the migration and compare stable IDs,
   counts and originals. The existing
   [WAL-safe backup and restore procedure](identity-and-integrations-rollout.md#backups-and-wal-safe-restore-point)
   is the starting point. Production or an actual-data copy requires separate
   approval.
3. **Versioned APIs.** Keep current v1 tool names and contracts for existing
   v1 records. Add explicitly versioned v2 APIs and MCP capabilities rather
   than sending v2 documents through the strict v1 schemas. Both repositories
   require coordinated contract tests.
4. **Fail closed on incompatible writes.** Once a date contains v2-only
   information, legacy reads must not present an incomplete projection as a
   complete record; return an explicit upgrade-required response when no
   lossless v1 representation exists. Reject v1 full replacements, patches,
   moves, deletes and import/replace paths that could erase or misrepresent
   v2 information. A v1 operation must not bypass the guard by omitting
   `If-Match`. Keep optimistic concurrency and atomic updates for both versions.
5. **Explicit conversion and cutover.** Keep v1 authoritative until the v2
   backend, frontend and MCP support are ready. Convert only on explicit
   user/operator action after the coverage gate. Do not assume a v1 placeholder
   represents a completed session, or invent plan/actual links. Validate
   ownership, dates, source counts, session counts, all original set totals,
   exercise references and unclassified cases.
6. **Rollback.** Verify an isolated restore of the complete SQLite backup and
   matching uploads before a separately approved rollout. Restoring an old
   backup can discard subsequent writes; reconcile or explicitly preserve
   post-backup changes. An old binary cannot safely write records containing
   v2-only information: retain a compatible write gate or make the service
   read-only until reconciliation. Do not claim rollback is safe merely
   because the schema is additive.

### Legacy rollback gate (operator procedure, not authorization)

The v2 schema installs `session_v2_legacy_write_gate` and SQLite triggers that
block inserts, updates and deletes in the legacy plan and actuals tables when
`blocked = 1`. An isolated WAL-restore test verifies these triggers survive a
backup and reject writes after restoration. They do **not** make old reads
complete, block every other table or protect writes that bypass or remove the
triggers.

For any separately approved rollback, stop application and background writers,
put all browser and API access into maintenance mode (including direct
upstream access), and preserve a verified WAL-safe database and uploads backup
containing the latest writes. On a disposable restored copy, verify the gate
table and all six legacy-table triggers exist, then enable the gate with
`UPDATE session_v2_legacy_write_gate SET blocked = 1 WHERE id = 1`. Verify
the update affected one row and that legacy inserts, updates and deletes fail.
Do not expose an old binary for reads or writes while v2-only records exist.
Restore or reconcile post-backup writes and verify identities, uploads, keys
and data before any separately approved return to service. Restoring an older
backup also restores earlier revision counters: invalidate stale clients and
sessions before reopening. Never disable the gate or take production action
without separate operator approval.

## Movement pilot

Phase 3 is frontend-only and can be reviewed independently of registry and
session migration. The existing SetLogger can use a small explicit local alias
table for the three pilot exercises, returning no visualization for ambiguous
names. A later registry ID takes precedence when available; the pilot does not
write IDs into historical records.

Use immutable exercise definitions, pure deterministic geometry and React SVG
rendering; do not embed the HTML, use `dangerouslySetInnerHTML`, or add
dependencies. Keep logger state mounted beneath an accessible modal integrated
with `useViewHistory`; restore focus, make the background inert, and preserve
the rest timer. Animate only the open movement component; honor reduced motion,
stop on close/background, and provide keyboard controls and scrubbing.
Tempo `3011` is eccentric/start hold/concentric/target hold; playback starts
toward the target. `X` means one second. Missing or invalid tempo uses `2010`
and is labelled “Beispieltempo”.

All three definitions start as `draft`: only local development displays them,
with an “Entwurf” label. Production exposes only explicitly approved
definitions. The athlete must validate positions, equipment and cues against
their own footage before approval; this proposal grants no such approval.
Phase 3 must include geometry, matching, lifecycle and accessibility tests,
the requested viewport/theme browser checks and review screenshots, plus
before/after bundle sizes. Neither footage, the reference HTML nor review
screenshots belong in the repository.

## Originally proposed review sequence

| Phase | Scope and prerequisite | Reviewable delivery |
| --- | --- | --- |
| 0 | This design and roadmap; approval required before implementation. | One MetricCore documentation PR. |
| 3 | Optional early frontend-only movement pilot, independent of data migration; no approved production animations. | One MetricCore PR. |
| 1 | Validated shared starter catalog, user-scoped registry, synthetic inventory/coverage report and selection UI; no production migration. | MetricCore PR; a separate MCP PR only if MCP contracts actually change. |
| 2 | Versioned plans and actual sessions after Phase 1 identities; compatibility gates, rehearsal and synchronized workout lifecycle. | One linked PR per affected repository. |
| 4 | Deterministic analytics after reliable session, set-type and reviewed muscle attribution data exist. | One linked PR per affected repository. |

A GitHub PR cannot span two repositories; a cross-repository phase therefore
uses one linked PR per affected repository, reviewed as one milestone. Stop
after each phase for explicit approval; the proposed order is not permission
to start another phase, merge, push, deploy or migrate. Every phase has a
dedicated branch, small commits, documentation and applicable lint, unit,
integration, contract and production-build checks.

## Original decisions for review

1. Is the optional Phase 3 pilot first desirable, or should Phase 1 precede it?
2. Approve separate user-owned identities for ambiguous historical names, with
   review before any alias or variant merge?
3. Approve explicit upgrade-required responses for legacy clients when a v2
   day cannot be represented losslessly, including all write/import paths?
4. Approve versioned v2 APIs and new MCP capabilities while retaining v1
   contracts for v1 records?

Production migration and conversion of actual data require separate approval.
