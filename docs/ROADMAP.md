# Reliability and production-readiness roadmap

This roadmap covers MetricCore and [Zwift-MCP](https://github.com/thomeudt/zwift-mcp).
Each milestone requires review and approval before the next begins. Preserve
user isolation, delegated authorization, public contracts and existing data.
Production access and deployment require separate approval.

## Current focus: session v2

The session v2 prototype is merged but **not production-ready**. See the
[workflow and compatibility matrix](session-v2-compatibility.md) for the
current evidence and the
[session model proposal](session-model-proposal.md) for architecture,
cutover and rollback requirements.

| Milestone | Status | Scope |
| --- | --- | --- |
| 1. Data integrity | Merged | Format isolation, revision checks, unknown-field preservation, explicit set operations and rollback gate. |
| 2. Recording and planning | Merged | Shared recording components, multiple sessions, revision-checked autosave and mixed history. |
| 3. Workout lifecycle | Merged | Per-session Intervals links, explicitly approved uploads and deletion, move/swap preview and recovery of uncertain writes. |
| 4. MCP and coaching | Merged | Capability negotiation, v2 approval workflows, MCP integration and v2-aware coaching context, verified with isolated synthetic tests. |
| 5. Backup and mixed-format operation | In progress | Keep historical days in v1; use a configurable cutover for existing installations and v2 from the start for new installations. |
| 6. Release verification | Not started | Verify workflows, compatibility and rollout/rollback readiness before separately approved activation. |

### Release blockers and operating limits

- The operator confirms that nightly VM backups cover deployment restoration
  and that restoration has worked. Create an additional manual backup
  immediately before v2 activation. Restoring it after activation loses
  every entry made after that backup. Session export is not a restorable backup.
- Do not activate the cutover until MCP plan, set-recording and workout
  workflows and cross-version strength progression have been verified.
- Old binaries are not safe to expose after v2 activation. The rollback gate
  is defense in depth; rollback requires maintenance mode and the documented
  coordinated procedure.
- V1 revisions and explicit set/target operations intentionally change API
  behavior; incompatible clients must be updated. Referenced v2 workouts and
  unresolved provider writes can cause legacy write endpoints to return 409.
- In an approved coordinated rollout, update MetricCore before Zwift-MCP.
  MCP changes are not automatically exercised against MetricCore until its CI
  runs. Older clients may retain unsafe behavior against newer backends.
- Local plan moves do not update provider events. Explicit synchronization can
  overwrite manual provider edits. Manual release of an interrupted write
  leaves its external outcome unknown; delayed or concurrent provider writes
  and existing duplicates cannot be ruled out.
- History and exercise comparisons do not infer missing identities or recover
  historical edit times. Muscle-group totals remain incomplete where catalog
  identity or classification is ambiguous.
- Provider activities without unambiguous timestamps are excluded from
  coaching aggregates; affected weekly totals are unknown. Current plans,
  strategy, FTP and provider profiles are not historical snapshots.

## Completed reliability increments

| Increment | Status | Outcome and remaining limitations |
| --- | --- | --- |
| CI and recoverability | Merged | MetricCore CI and isolated synthetic restore checks; coordinated backup and rollback guidance. |
| Workout scheduling | Merged; user reported deployment | Opt-in Intervals UID upsert, partial-failure reporting and disabled automatic FTP rescheduling. Provider atomicity and pre-existing duplicates are not guaranteed. |
| Actuals integrity | Merged and deployed | Revision-checked replacements, atomic partial updates and duplicate-date protection. Uncertain appends still require verification. |
| MCP contracts and cycling metrics | Merged | Corrected annotations and read-only FTP behavior; unknown IF/TSS are represented as `null`. |
| Domain validation | Merged and deployed | Semantic validation of new values while preserving compatible historical values and explicit unknowns. |
| Documentation cleanup | Merged | Consolidated introductions and linked guides. |
| Unified coaching context | In review | Read-only MetricCore aggregation and MCP composition; historical actuals remain excluded where recording times cannot be reconstructed. |

Cross-repository contract tests run the real MCP client against an isolated
MetricCore API with synthetic users and a test-only auth stub; they do not
replace OIDC integration tests. See
[identity and integrations rollout](identity-and-integrations-rollout.md)
for backup, key retention and rollout guidance.

The frontend lint baseline retains narrowly documented effect exceptions.
Existing in-memory server integration fixtures have emitted a daily-plan
transaction initialization warning; investigate separately rather than
assuming a production failure.

## Exercise registry and movement

The catalog, movement visualization and experimental session prototype are
merged. Catalog and personal exercise identities must remain stable; ambiguous
historical names require explicit review rather than automatic mapping.
Coverage and optional movement guidance are documented in
[movement coverage](movement-coverage.md) and the
[movement guide](movement-visualization.md). Unapproved movements use
tempo-only guidance.
