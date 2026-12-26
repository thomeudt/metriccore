# Session v2 workflow assessment

Assessment of the MS4 worktrees, using synthetic tests only. "Partial" means a
v2 capability exists but does not yet replace the
corresponding complete v1 workflow. It is not a production-readiness claim.

| Workflow | v2 support | Evidence and remaining gap |
| --- | --- | --- |
| Daily planning | Supported | Normal planning navigation opens the appropriate format. The [v2 planner](../daily-tracker/src/views/SessionV2Editor.jsx) supports multiple same-sport sessions, ordered exercises, set types, timing and targets. |
| Masterplan and periodization | Supported | The planner can explicitly select an owned `strategy_ref` revision and optional phase. Reading the dashboard can initialize a first masterplan revision, as the UI explains. |
| Training recording | Supported | V1 and v2 use the same recording navigation and tabs, with format-specific adapters. Saved planned sessions can be started explicitly without treating prescriptions as measurements. Uniquely matched v2 prescriptions are suggested in the logger; ambiguous identities are not matched. Mixed plan/actual formats remain independently editable. V2 day changes autosave with revision checks; unfinished logger and exercise-picker drafts suspend autosave. |
| SetLogger and Active Set | Supported with explicit ambiguity limits | V2 uses the existing [SetLogger](../daily-tracker/src/components/SetLogger.jsx) and [Active Set](../daily-tracker/src/movement/ActiveSetView.jsx) through an adapter, with explicit values and revision-checked day saves. Unclear names and non-kg loads require the set details editor. Mixed history suggestions require matching personal exercise identities; historical loads also require matching explicit conventions and labels. Ambiguous same-day sessions disable suggestions for the affected identity. |
| Exercise catalog and variants | Supported | The v2 editor and store accept catalog and personal exercise identities, validating references. MCP can read the complete catalog, variants and user-scoped personal exercises without inferring identities from names. |
| Workout scheduling | Supported in the v2 editor and MCP worktree with explicit recovery limits | Separate cycling sessions have local links, move/swap previews and explicitly confirmed Intervals uploads, updates and deletions. MCP previews the exact workout and account and binds approval to the plan revision and operation state. Uncertain results block retries; matching provider events can be reconciled. A manually authorized release has the residual risk below. |
| Nutrition and supplements | Supported | Normal recording exposes known [day fields](../daily-tracker/src/helpers/sessionDayFields.js), preserves other fields, and previews an explicitly requested nutrition estimate before applying it. The estimate sends meal descriptions to the configured external service. |
| Morning check and body measurements | Supported | Known observations are editable in normal recording and visible in mixed history and weight statistics; missing values remain unknown. |
| Dashboard, history and statistics | Supported with explicit ambiguity limits | [Week](../daily-tracker/src/views/SessionWeek.jsx) and [timeline](../daily-tracker/src/views/SessionTimeline.jsx) display both formats and separate sessions. Mixed weight, nutrition and 7/30-day training summaries use user-scoped snapshots and reject ambiguous same-day actuals. Legacy zero placeholders are unknown in mixed nutrition and ride metrics; explicit v2 zero remains a value. The existing muscle-group approximation uses legacy names and, for v2, explicit catalog IDs and coarse current catalog muscle groups; unrecognized identities are reported and some fine-grained groups remain unavailable. Timeline pagination is not a cross-request snapshot. |
| Coaching context | Supported with explicit ambiguity limits | [Coaching context](../workout-tracker-backend/services/coachingContext.js) reads both formats, excludes ambiguous actual dates, and reports multiple v2 sessions, explicit plan/actual and provider identities, known observations and mixed training summaries. Legacy strength progression remains separate from v2; historical actuals remain excluded. MCP composition and cross-repository behavior have isolated synthetic coverage. |
| MCP and approval app | Supported in worktrees; review pending | Versioned read, save, import, link, move and workout lifecycle tools exist. The v2 plan approval card displays the complete old and proposed plans and saves only after confirmation. The backend advertises experimental writes per operation; MCP blocks those by default and fails closed when a capability or version is absent. Its explicit test-only opt-in is not production approval. |
| Import, export, backup and restore | Partial | Session export includes v1/v2 day data but explicitly is **not a restorable backup**. Legacy imports use a revision-checked preview and cannot replace v2 actuals. The operator confirms nightly VM backups and successful restoration; create an additional manual backup immediately before v2 activation. |

## Integrity and compatibility limits

- `METRICCORE_SESSION_V2_CUTOVER_DATE` is an inclusive training-day date.
  At initial startup an installation with v1 days defaults to v1 when no date
  is configured; an installation without v1 days defaults to v2. This
  installation default is persisted. An invalid date fails closed. The
  authenticated session policy and v2 capabilities report the same values.
  Existing v1 and v2 days retain their format without conversion. Existing v1
  days on or after the configured cutover remain readable but are read-only,
  including deletes, imports and moves; v2 days remain editable.
- Do not activate the cutover until MCP plan, set-recording and workout
  workflows and cross-version strength progression have been verified.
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
  [session-model-proposal.md](session-model-proposal.md#compatibility-cutover-and-rollback).
- A locally linked Intervals event is protected from legacy Planner and
  direct provider write paths: conflicting changes now return HTTP 409. Legacy
  deletes perform a provider read before deletion. External writes are guarded
  even before v2 has been initialized, so a failed legacy write can now block
  later writes with 409 instead of permitting an immediate retry. The
  authenticated legacy status, reconciliation and manual release endpoints
  are documented in the [API specification](../workout-tracker-backend/openapi.yaml).
  They do not retry a write. After reconciling a create-only upload, repeating
  that upload can create a duplicate. There is no UI for legacy recovery.
- Session moves and swaps change only the local plan. External events are not
  moved or deleted automatically. Explicit deletion verifies the reviewed
  UID and event ID, deletes the external event and retains the local workout.
  Explicit upload may overwrite manual
  Intervals edits. A missing session start time is sent as 00:00 local.
  Upsert does not guarantee atomicity against independent provider clients or
  eliminate pre-existing duplicates.
- Reconciliation of an uncertain upload requires exact ZWO text after
  downloading from Intervals; provider normalization can prevent recovery
  even for an equivalent workout. A process interruption can leave an
  operation `inflight` when the provider write may have begun. A `prepared`
  operation can be cancelled atomically before a write is sent. For an
  `inflight` or `uncertain` operation, the user may explicitly release the
  lock after inspecting the original account and stopping old server
  processes. This does not confirm the provider result or send a request;
  delayed writes can still overwrite changes or create duplicates. The server
  rejects release while the operation is active in its own process but cannot
  detect activity in other processes. The v2 editor shows this warning and
  reports the outcome as unknown. Do not retry blindly. MCP lifecycle tools
  in the worktree follow the same limits.
- The operator confirms that deployment restoration is covered by nightly VM
  backups and has worked. Create an additional manual backup immediately before
  v2 activation. Restoring that backup after activation loses all subsequent
  entries. No production data was accessed for this assessment.
