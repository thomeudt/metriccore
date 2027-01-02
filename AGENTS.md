# Agent instructions

- Follow CONTRIBUTING.md and the existing architecture, API and data-model docs.
- Health observations, goals and derived aggregates are user-scoped. Preserve
  independent upload/coaching consent and separate health read/write scopes.
- Never place real health data, tokens, database files or personal plans in
  source, tests, logs or reports. Use deterministic synthetic fixtures.
- Keep Health Sync v1 requests, legacy coverage/listing/summary fields, immutable
  sample IDs, durable acknowledgements, epochs and deletion compatible.
- Compute recovery, source-aware activity and personal references only here.
  Missing is not zero; SDNN is not RMSSD; wrist temperature is not core.
  Do not combine incompatible loads or create clinical/readiness scores.
- Update docs/health-sync-v1.md, OpenAPI and docs/data-model.md with changes.
  Run focused backend Jest and frontend lint/tests/build with Node.js 24.
- Never migrate a production database, change Pocket ID or deploy/restart
  production services without separate explicit approval.
