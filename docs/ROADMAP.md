# Roadmap

Shared with [Zwift-MCP](https://github.com/thomeudt/zwift-mcp). Production
changes require separate review and approval.

## Now

- Verify session workflows, compatibility, and release readiness. The session
  prototype is merged but is not a production-readiness claim.
- Follow the [rollout and operating limits](session-v2-rollout.md) and
  [compatibility assessment](session-v2-compatibility.md) before activation.
- Investigate the daily-plan transaction initialization warning observed in
  in-memory integration fixtures, without assuming a production failure.

## Next

- Verify MCP planning, set recording, workout workflows, and strength
  progression across the cutover before any activation.
- Continue reviewing movement coverage and preserve stable exercise identities;
  ambiguous historical names require explicit review.

## Later

- Improve exercise comparisons and muscle-group summaries where identities or
  classifications remain ambiguous, without inventing historical data.

[Completed milestones](archive/reliability-history.md) are archived. Movement
coverage and guidance are described in [movement coverage](movement-coverage.md)
and the [movement guide](movement-visualization.md).
