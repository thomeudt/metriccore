# Health Sync API v1

This document is the integration contract for MetricCore and native health
clients. `APPLE_HEALTH` is the initial provider identifier; the API is
provider-neutral and must not be redesigned around Apple-specific fields.

## Authorization

MetricCore Connect discovers its configuration with the unauthenticated
`GET /.well-known/metriccore-connect`. The JSON provides `schema_version`,
`service`, `name`, `server_url`, `issuer`, native `client_id`, API `resource`
and the scopes `openid profile groups offline_access health:read health:write`.
`server_url` is the resource URI's origin, not the request Host. Missing OIDC
configuration or a missing/non-distinct native client returns HTTP 503 with
`code: "connect_not_configured"`. A successful response is publicly cacheable
for 300 seconds; errors are not cached.

After authorization, `GET /api/v1/connect/status` accepts only an OIDC bearer
access token whose `client_id` matches the configured, distinct native client.
A Connect access token must include the configured `METRICCORE_OIDC_AUDIENCE`
resource URI in its `aud` claim. The exact configured OIDC issuer is the only
permitted additional audience; either order is accepted. An issuer-only token
or any token containing another audience is rejected.
A missing or non-distinct native client configuration is rejected as
`invalid_token`. A public client ID does not authenticate an app installation.
The endpoint returns `schema_version: "1.0"`, `connected: true` and
`server_name` on success; HTTP 401 `invalid_token` for invalid authentication,
HTTP 403 `account_not_allowed` for a disallowed group, or HTTP 403
`insufficient_scope` if either health scope is missing. Group membership is
checked before scopes, after token verification. Responses are not cached.
This check does not enable uploads or change health consent.

- User-delegated OIDC access tokens must include the exact MetricCore resource
  audience, have a valid expiration and signed allowed `groups` claim, and
  include the scopes required by the endpoint.
- GET status, observations and daily summaries require `health:read`.
- PUT consent, batch upload and provider deletion require `health:write`.
- First-party browser sessions use their own CSRF-protected session mechanism
  and may access their own health data. They do not grant bearer scopes.
- Existing general `metriccore:read`/`metriccore:write` tokens do not gain health
  access. Health sharing in coaching context requires both explicit coaching
  consent and `health:read`.
- Never use an ID token, client-supplied user ID or email as an account mapping.

## Pocket ID configuration

Register a separate native public OIDC client for the iOS companion. Configure:

- Authorization code flow with PKCE S256.
- A unique state and nonce.
- A public-client redirect URI owned by the native app.
- No embedded client secret.
- Exact redirect URI `com.metriccore.connect:/oauth2redirect`.
- Resource audience `METRICCORE_OIDC_AUDIENCE`, for example
  `https://metriccore.example/api`.
- Scope grants for `health:read` and `health:write`, plus only the general
  scopes required by that client.
- Pocket ID access-token claim mapping for the exact signed `groups` array.
- Restriction to the approved athlete group.

Do not modify the live identity provider or deploy this configuration.

## Consent

Uploads and coaching sharing are disabled by default and independent.

```json
{
  "provider": "apple_health",
  "upload_enabled": true,
  "coaching_share_enabled": false
}
```

Disabling uploads does not delete stored observations. Explicit provider deletion
does. Re-enabling uploads rotates the synchronization epoch.

## Status

`GET /api/v1/health/status?provider=apple_health`

```json
{
  "schema_version": "1.0",
  "provider": "apple_health",
  "connected": true,
  "upload_enabled": true,
  "coaching_share_enabled": false,
  "sync_epoch": "00000000-0000-4000-8000-000000000001",
  "latest_successful_import": "2027-01-03T08:00:00Z",
  "observation_coverage": [
    {
      "metric": "hrv_sdnn",
      "count": 2,
      "latest_at": "2027-01-03T05:30:00Z"
    }
  ]
}
```

## Observation contract

Supported metrics:

| Metric | Unit/category |
|---|---|
| `hrv_sdnn` | `ms` |
| `resting_heart_rate` | `bpm` |
| `respiratory_rate` | `breaths/min` |
| `body_mass` | `kg` |
| `sleep_analysis` | category |

Sleep categories:
`in_bed`, `awake`, `asleep_unspecified`, `asleep_core`, `asleep_deep`,
`asleep_rem`.

An observation contains `external_id`, `metric`, RFC 3339 `start_at` and
`end_at`, optional IANA `timezone`, numeric `value` and standardized `unit`
or `category`, and source provenance. The server supplies provider, authenticated
internal user, import timestamp and database identity. A client never supplies
an internal user ID.

Malformed timestamps, incompatible units, unsupported categories and invalid
payloads are rejected. Plausible unusual values are not clamped or fabricated.

## Batch upload

`POST /api/v1/health/observations/batch`

The request body is at most 64 KiB and contains from 1 through 100 events.
All events are processed transactionally.

```json
{
  "schema_version": "1.0",
  "provider": "apple_health",
  "sync_epoch": "00000000-0000-4000-8000-000000000001",
  "events": [
    {
      "operation": "upsert",
      "observation": {
        "external_id": "sample-uuid",
        "metric": "hrv_sdnn",
        "start_at": "2027-01-03T05:30:00Z",
        "end_at": "2027-01-03T05:30:00Z",
        "timezone": "Europe/Berlin",
        "value": 48,
        "unit": "ms",
        "source": {
          "name": "Apple Watch",
          "bundle_identifier": "example.bundle",
          "version": null
        }
      }
    },
    {
      "operation": "delete",
      "external_id": "deleted-sample-uuid"
    }
  ]
}
```

Success:

```json
{
  "schema_version": "1.0",
  "provider": "apple_health",
  "sync_epoch": "00000000-0000-4000-8000-000000000001",
  "acknowledgements": [
    {
      "operation": "upsert",
      "external_id": "sample-uuid",
      "status": "upserted"
    },
    {
      "operation": "delete",
      "external_id": "deleted-sample-uuid",
      "status": "deleted"
    }
  ]
}
```

Statuses:

- Identical replay: `identical`.
- Existing observation changed: `409 CONFLICTING_HEALTH_OBSERVATION`.
- Deleted observation re-upload: `409 DELETED_OBSERVATION`.
- Outdated epoch: `409 SYNC_EPOCH_OUTDATED`.
- Disabled upload: `403 HEALTH_UPLOADS_DISABLED`.
- Invalid payload: `400 INVALID_OBSERVATION` or the exact field-specific code.
- Oversized request: `413 JSON body too large`.

The batch returns acknowledgements only after the SQLite transaction commits.
No partial acknowledgement is returned.

## Observation listing

`GET /api/v1/health/observations?provider=apple_health&from=2027-01-01&to=2027-01-31&metric=hrv_sdnn&limit=30&cursor=0`

Filtering is bounded to the requested date range and metric. Pagination uses a
stable database-key cursor, ascending by default. Set `order=desc` for newest
imports first and use the same order with each cursor. `next_cursor` is null at
the end.

```json
{
  "schema_version": "1.0",
  "provider": "apple_health",
  "items": [],
  "next_cursor": null,
  "pagination": {
    "limit": 30,
    "has_more": false
  }
}
```

## Daily summary

`GET /api/v1/health/daily-summary?provider=apple_health&from=2027-01-01&to=2027-01-07&timezone=Europe/Berlin`

The range may contain at most 366 inclusive days.

The summary contains derived values only:

- HRV: median of daily SDNN measurements.
- Resting heart rate: latest available observation.
- Respiratory rate: median for the local calendar day.
- Body mass: latest valid observation.
- Sleep: union of overlapping asleep intervals. Awake and in-bed-only samples
  are excluded.

Sleep is reported for both a local calendar day and an overnight window from
18:00 on the previous local day until 12:00 on the requested local day. DST
boundaries use the requested IANA timezone.

Missing values remain null. Stale values are indicated rather than carrying
forward yesterday's data. If multiple sources conflict, the latest timestamp
wins for latest measurements; equal timestamps are ordered by source bundle
identifier and database identity.

## Provider deletion

`DELETE /api/v1/health/providers/apple_health`

```json
{
  "confirmed": true,
  "expected_sync_epoch": "00000000-0000-4000-8000-000000000001"
}
```

The operation is confirmed and epoch-checked. It removes all synchronized
observations for the provider and authenticated user, creates delete tombstones,
rotates the epoch, and disables provider uploads. Pending uploads with the old
epoch cannot be acknowledged. Re-enabling uploads creates a new epoch and
clears provider-delete tombstones.

Deletion does not guarantee removal from an already-created backup. Restoration
from a backup can reintroduce provider data; retention and backup purge require
operator policy. No raw observations are included in training plans or v2
documents.

## Coaching context

Coaching context contains only an additive derived `health` section when:

1. The user enabled `coaching_share_enabled`; and
2. The requesting OIDC access token has `health:read`.

General MetricCore scopes do not expose raw or derived health data. Browser
sessions use the health UI directly and do not expose this section to an
external MCP client.
