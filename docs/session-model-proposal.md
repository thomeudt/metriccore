# Session compatibility and rollback

The original [session model proposal](archive/session-model-proposal.md) is
archived. This page retains its operating and rollback guidance. See also the
[current rollout procedure](session-v2-rollout.md) and
[workflow and compatibility limits](session-v2-compatibility.md).

The experimental editor and export entry under "Daten und Import" require the
frontend build flag `VITE_SESSION_V2_EXPERIMENTAL=true`. Disabling it does not
undo v2 writes or restore legacy access to affected data. A session JSON export
is **not a restorable backup**.

## Compatibility, cutover and rollback

1. **Expand first.** Introduce additive user-scoped storage, read-only
   inventory and capability/version discovery. Preserve original v1 JSON
   bytes, ownership, dates, duplicate IDs and unknown fields. Reads never
   silently initialize or migrate training records.
2. **Back up.** The operator confirms that nightly VM backups cover the
   deployment and restoration has worked. Create an additional manual backup
   immediately before v2 activation. Restoring it after activation loses
   every entry made after that backup.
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
5. **Cutover.** Keep historical v1 days unchanged. New installations start
   with v2; existing installations with v1 data use a configured training-day
   cutover. Verify the backend, frontend and MCP workflows before activation.
6. **Rollback.** An old binary cannot safely write records containing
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
