# Reliability and data integrity roadmap

This shared roadmap covers MetricCore and
[Zwift-MCP](https://github.com/thomeudt/zwift-mcp). Each increment requires
separate review and approval before implementation of the next. Preserve public
contracts, user isolation, delegated authorization, and existing workflows; do
not deploy or access production data as part of this work.

## 1. CI and recoverability — ready for review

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
  blind spot separately; a production failure has not been established.

## 2. Reliable workout scheduling — ready for review

- Intervals documents opt-in `upsertOnUid` for event creation; the existing
  create-only proxy could create duplicates on retries and FTP rescheduling.
- Add backwards-compatible opt-in UID upsert to MetricCore and use it in
  Zwift-MCP, report uncertain and partial writes, and disable automatic FTP
  rescheduling before any FTP change.
- Provider mocks exercise lost responses, repeat requests, isolation and FTP
  scaling; each repository tests its side of the proxy contract.
- Existing duplicate UIDs and simultaneous provider requests still need manual
  review; provider-side atomicity has not been established. No live provider
  writes or deployment were performed.
- Update MetricCore before Zwift-MCP in any separately approved rollout. A new
  MCP against an old backend is rejected before upload; an old MCP against a
  new backend still uses create-only behavior.

## 3. Actuals data integrity

- Verify current read-modify-write behavior and legacy duplicates.
- Introduce backwards-compatible optimistic concurrency, atomic partial
  updates and appends, and duplicate prevention without losing existing data.
- Update both clients together and test concurrent and legacy cases.

## 4. MCP contracts and cycling metrics

- Verify tool annotations and profile side effects; make read-only operations
  actually read-only.
- Review NP, IF, TSS, untargeted riding, and FTP scaling assumptions with
  explicit definitions and regression tests.

## 5. Domain validation

- Add semantic validation at write boundaries while retaining historical and
  partially completed records and distinguishing missing from invalid values.
- Add cross-repository API contract tests without changing public contracts.
