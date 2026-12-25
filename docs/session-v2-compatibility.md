# Session v2 workflow assessment

Assessment of the code in this branch and Zwift-MCP `0d5ea06`, using synthetic
tests only. "Partial" means a v2 capability exists but does not yet replace the
corresponding complete v1 workflow. It is not a production-readiness claim.

| Workflow | v2 support | Evidence and remaining gap |
| --- | --- | --- |
| Daily planning | Supported | Normal planning navigation opens the appropriate format. The [v2 planner](../daily-tracker/src/views/SessionV2Editor.jsx) supports multiple same-sport sessions, ordered exercises, set types, timing and targets. |
| Masterplan and periodization | Supported | The planner can explicitly select an owned `strategy_ref` revision and optional phase. Reading the dashboard can initialize a first masterplan revision, as the UI explains. |
| Training recording | Supported | V1 and v2 use the same recording navigation and tabs, with format-specific adapters. Saved planned sessions can be started explicitly without treating prescriptions as measurements; mixed plan/actual formats remain independently editable. V2 day changes autosave with revision checks; unfinished logger and exercise-picker drafts suspend autosave. |
| SetLogger and Active Set | Supported with explicit ambiguity limits | V2 uses the existing [SetLogger](../daily-tracker/src/components/SetLogger.jsx) and [Active Set](../daily-tracker/src/movement/ActiveSetView.jsx) through an adapter, with explicit values and revision-checked day saves. Unclear names and non-kg loads require the set details editor. Mixed history suggestions require matching personal exercise identities; historical loads also require matching explicit conventions and labels. Ambiguous same-day sessions disable suggestions for the affected identity. |
| Exercise catalog and variants | Partial | The v2 editor and store accept catalog and personal exercise identities, validating references. MCP lacks the complete registry-query workflow required to select identities reliably. |
| Workout scheduling | Partial | Local workout links and move previews exist; [MCP tools](https://github.com/thomeudt/zwift-mcp/blob/0d5ea06/src/mcp/tools.ts) explicitly state that linking and moving do not update external events. The full multi-workout lifecycle and partial-failure handling remain open. |
| Nutrition and supplements | Supported | Normal recording exposes known [day fields](../daily-tracker/src/helpers/sessionDayFields.js), preserves other fields, and previews an explicitly requested nutrition estimate before applying it. The estimate sends meal descriptions to the configured external service. |
| Morning check and body measurements | Supported | Known observations are editable in normal recording and visible in mixed history and weight statistics; missing values remain unknown. |
| Dashboard, history and statistics | Supported with explicit ambiguity limits | [Week](../daily-tracker/src/views/SessionWeek.jsx) and [timeline](../daily-tracker/src/views/SessionTimeline.jsx) display both formats and separate sessions. Mixed weight, nutrition and 7/30-day training summaries use user-scoped snapshots and reject ambiguous same-day actuals. Legacy zero placeholders are unknown in mixed nutrition and ride metrics; explicit v2 zero remains a value. The existing muscle-group approximation uses legacy names and, for v2, explicit catalog IDs and coarse current catalog muscle groups; unrecognized identities are reported and some fine-grained groups remain unavailable. Timeline pagination is not a cross-request snapshot. |
| Coaching context | Partial | [Coaching context](../workout-tracker-backend/services/coachingContext.js) reads legacy plans and actuals and fails closed on overlapping v2 days; it does not yet summarize v2 sessions or plan/actual links. |
| MCP and approval app | Partial | Versioned read, save, import, link and move tools exist, but [approval UI](https://github.com/thomeudt/zwift-mcp/blob/0d5ea06/src/ui/approval.ts) is v1-only. Capabilities do not distinguish experimental and approved production writes and do not automatically block experimental writes. |
| Import, export, backup and restore | Partial | Session export includes v1/v2 day data but explicitly is **not a restorable backup**. Legacy imports use a revision-checked preview and cannot replace v2 actuals. [Backup/restore guidance](identity-and-integrations-rollout.md) and isolated tests exist, but a full v2 restore rehearsal and migration tool are still required. |

## Integrity and compatibility limits

- V1 and v2 remain separate; reads do not convert either format. V1 operations
  fail closed for conflicting v2 data. Known v2 version markers in legacy
  tables also cause explicit conflicts rather than a legacy interpretation.
- Legacy plan replacement/deletion and actual partial updates, set operations,
  replacement and deletion require `If-Match`; older clients without revisions
  now receive HTTP 428. Import
  requires a fresh preview and checks its affected snapshot in the write
  transaction. Update clients before applying this change.
- V1 actual replacements and v2 open-object replacements must retain existing
  object keys, or explicitly clear them with `null`. Existing v1 gym sets are
  edited through revision-checked, indexed operations, not full replacement;
  no set identity is inferred. Existing arrays in open actuals objects cannot
  be silently replaced; explicit `null` can clear a field. In v1 plans, unknown
  fields are preserved unchanged. Editing, moving or removing gym targets
  containing unknown fields requires revision-checked explicit operations;
  removal also removes that target's unknown fields, and duplication copies
  only known fields. MCP preserves historical unknown fields when reading and
  saving a plan and supports the same explicit target operations. It rejects
  a plan rather than silently dropping keys its parser cannot preserve.
  V2 sessions remain explicitly
  replaceable. Import merge and replace are explicitly destructive operations
  after preview and confirmation. A frontend save containing both set and other changes
  uses two writes and reports a partial or uncertain result if the second
  write fails. If the set update itself has an uncertain outcome, the
  frontend blocks retries until the user checks the saved day.
- V1 actuals and plans use persistent mutation counters, including for direct
  legacy SQL writes. A change followed by an exact reversal invalidates prior
  revisions and inventory source mappings. Updating the schema and upgrading
  current exercise mappings happen transactionally at startup; schedule a
  maintenance window so old binaries cannot write during the upgrade.
- Database collision and rollback-gate triggers provide defense in depth, not
  a complete old-binary compatibility layer. Older applications may serve
  incomplete reads. The isolated rollback-gate rehearsal and required
  maintenance-mode procedure are documented in
  [session-model-proposal.md](session-model-proposal.md#compatibility-migration-and-rollback).
- Full restore with uploads, keys, identities, provider associations and
  idempotency records, plus a migration dry run and isolated restore rehearsal,
  remain release blockers. No production data was accessed for this assessment.
