# Completed reliability work

Historical milestones from the MetricCore and Zwift-MCP roadmap. For current
operating limits, see the [session rollout](../session-v2-rollout.md) and
[compatibility assessment](../session-v2-compatibility.md).

## Session milestones

| Milestone | Outcome |
| --- | --- |
| Data integrity | Format isolation, revision checks, unknown-field preservation, explicit set operations and rollback gate. |
| Recording and planning | Shared recording components, multiple sessions, revision-checked autosave and mixed history. |
| Workout lifecycle | Per-session Intervals links, explicitly approved uploads and deletion, move/swap preview and recovery of uncertain writes. |
| MCP and coaching | Capability negotiation, v2 approval workflows, MCP integration and v2-aware coaching context, verified with isolated synthetic tests. |
| Backup and mixed-format operation | Historical days remain in v1; existing installations use a configurable cutover and new installations start with v2. |
| Release verification | Workflow, compatibility and rollout/rollback readiness were reviewed before separately approved activation. |

## Reliability increments

| Increment | Outcome and remaining limitations |
| --- | --- |
| CI and recoverability | MetricCore CI and isolated synthetic restore checks; coordinated backup and rollback guidance. |
| Workout scheduling | Opt-in Intervals UID upsert, partial-failure reporting and disabled automatic FTP rescheduling. Provider atomicity and pre-existing duplicates are not guaranteed. |
| Actuals integrity | Revision-checked replacements, atomic partial updates and duplicate-date protection. Uncertain appends still require verification. |
| MCP contracts and cycling metrics | Corrected annotations and read-only FTP behavior; unknown IF/TSS are represented as `null`. |
| Domain validation | Semantic validation of new values while preserving compatible historical values and explicit unknowns. |
| Documentation cleanup | Consolidated introductions and linked guides. |
| Unified coaching context | Read-only MetricCore aggregation and MCP composition; historical actuals remain excluded where recording times cannot be reconstructed. |
