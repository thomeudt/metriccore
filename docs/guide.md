# MetricCore guide

Return to the [project overview](../README.md) for a shorter introduction.

MetricCore is a personal **gym + cycling** tracker with a bias for structure:

- **DAY_PLAN** = daily intent (what you planned)
- **DAILY_ACTUALS** = daily reality (what happened)
- **planpack** = blueprints + rules + phases/macrocycle (single source of truth)

Repo layout:

- `daily-tracker/` - Vite + React frontend (mobile-first)
- `workout-tracker-backend/` - Node/Express backend with SQLite, transitional Google and OIDC sign-in, and training endpoints

---

## What it does

- Log daily training + body metrics (weight, stress, sleep, etc.)
- Track gym sessions (sets/reps/load/RIR/tempo) and rides
- Home dashboard with weight chart and cycle snapshot
- Four navigation tabs for today, plan, entry and history. Saved daily plans can
  be loaded or imported as JSON; the frontend no longer includes a coach chat.
- Training cycle status (`/api/training/dashboard`)

---

## Tech stack

Frontend (`daily-tracker/`):

- React + Vite
- Vitest + Testing Library

Backend (`workout-tracker-backend/`):

- Node + Express
- SQLite (`sqlite3`)
- Google Identity Services ID token verification (`google-auth-library`) and OIDC browser sessions
- Optional OpenAI integration (`openai`)

---

## Quickstart (local dev)

### Prerequisites

- Node.js 24 LTS (tested with 24.14.0)
- npm

### Backend

```bash
cd workout-tracker-backend
npm ci
```

Create `workout-tracker-backend/.env` (see "Environment variables").

#### SQLite database

The backend expects the SQLite file at:

`workout-tracker-backend/db/database.db`

For a new local database, run the schema bootstrap script from the `db`
directory, where its relative path resolves to the server's database file.
Do not run it as a migration or restore procedure:

```bash
cd db
if [ -e database.db ]; then
  echo "database.db already exists; not changing it"
else
  node database.js
fi
cd ..
```

For the legacy `db/migrate_add_user_id.js` script, explicitly set
`LEGACY_USER_ID` to the confirmed owner of the historical records. First back
up the database and rehearse against a copy; do not infer ownership. The script
operates on `./database.db` in its current working directory.

Set `PORT=3001` in the backend environment to match the frontend development
default, then start the backend. Without `PORT`, the backend defaults to 8000.

```bash
npm run start
# or: node server.js
```

An unauthenticated `GET http://localhost:3001/api/me` returns HTTP 401 when the
backend is reachable; this checks connectivity, not application health.

### Frontend

In a second terminal, start from the repository root:

```bash
cd daily-tracker
npm ci
```

Create `daily-tracker/.env.local` (see "Environment variables").

Start frontend:

```bash
npm run dev
```

Open:

- `http://localhost:5173`

---

## Environment variables

### Backend (`workout-tracker-backend/.env`)

Auth / access control:

- `GOOGLE_CLIENT_ID` - Google OAuth client ID (must match the frontend)
- `ALLOWED_GOOGLE_EMAILS` - optional allowlist (comma-separated), e.g. `a@b.com,c@d.com`
- `ALLOW_ALL_IN_DEV` - set to `true` to bypass an empty allowlist in dev (token still must be valid)
- `PORT` - backend port (default `8000`; use `3001` to match the frontend development default)
- `GOOGLE_AUTH_ENABLED` - set to `false` to disable the existing Google bearer-token path (default: enabled for transition)
- `METRICCORE_OIDC_ISSUER` - exact OIDC issuer URI used for discovery and token `iss` validation; the discovered JWKS URI must use the same origin
- `METRICCORE_OIDC_JWKS_URI` - required exact `jwks_uri` from the issuer's discovery document; must use the issuer's origin and HTTPS (HTTP is permitted for localhost/127.0.0.1 only). Configure this before deploying; otherwise OIDC authentication is disabled.
- `METRICCORE_OIDC_AUDIENCE` - exact MetricCore resource URI; the access token `aud` must contain this value
- `METRICCORE_OIDC_DIAGNOSTICS` - set to `true` temporarily to log fixed access-token rejection categories without tokens or claims; omit or set `false` after troubleshooting
- `OIDC_ALLOWED_GROUPS` - comma-separated exact group names; the signed token must contain at least one in its `groups` claim
- `OIDC_ADMIN_GROUPS` - optional comma-separated exact groups mapped to `ADMIN`; other users default to `ATHLETE` (admins do not gain access to other users' private data)
- `METRICCORE_OIDC_CLIENT_ID` - registered browser OIDC client ID for authorization-code login
- `METRICCORE_CONNECT_CLIENT_ID` - public native Connect client ID, distinct from the browser client ID
- `METRICCORE_CONNECT_SERVER_NAME` - optional Connect display name (default `MetricCore`)
- `METRICCORE_OIDC_CLIENT_SECRET` - optional confidential-client secret; configure in a secret manager
- `METRICCORE_OIDC_REDIRECT_URI` - exact registered OIDC callback URL
- `METRICCORE_WEB_ORIGIN` - exact web app origin for credentialed CORS when not same-origin
- `METRICCORE_SESSION_SECRET` - at least 32 bytes of entropy for OIDC flow encryption and sessions
- `METRICCORE_INTEGRATION_ENCRYPTION_KEY` - 32-byte hex/base64 key for per-user integration secrets

The Apple Health integration displays a locally generated Connect QR code
containing only the configured server address. The iPhone app discovers the
issuer, public client ID, resource and scopes from
`/.well-known/metriccore-connect` and verifies its access token at
`/api/v1/connect/status`. Signing in does not enable health uploads; consent
remains separate. See [Health Sync API v1](health-sync-v1.md) and the
[native-client setup checklist](identity-and-integrations-rollout.md).

OpenAI (optional; needed for nutrition estimation).
Without a key, nutrition estimation returns HTTP 503 and its button is hidden;
manual macro entry remains available.

- `OPENAI_API_KEY`
- `OPENAI_NUTRITION_MODEL` - model for nutrition parsing (optional)

Plans:

- `METRICCORE_DEFAULT_PLAN_ID` - optional plan id for users who have not selected a plan. Without it, they keep a plan they already edited or get the neutral template `hybrid_gym-and-bike`.

Minimal dev example:

```env
GOOGLE_CLIENT_ID=YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com
ALLOW_ALL_IN_DEV=true
PORT=3001

# optional
OPENAI_API_KEY=...
METRICCORE_DEFAULT_PLAN_ID=hybrid_gym-and-bike
```

### OIDC resource-server contract for MCP

When `METRICCORE_OIDC_ISSUER`, `METRICCORE_OIDC_AUDIENCE`, `METRICCORE_OIDC_JWKS_URI`, and
`OIDC_ALLOWED_GROUPS` settings are present, MetricCore acts as an OAuth resource
server for user-delegated access tokens:

- `GET /.well-known/oauth-protected-resource` advertises RFC 9728 metadata,
  the configured authorization server, resource URI, and supported scopes. For
  a resource URI with a path, the corresponding path-suffixed metadata URL is
  also served.
- MetricCore fetches the issuer's OIDC discovery document, verifies its JWKS URI
  matches the configured URI, and fetches the JWKS from that configured URI. It validates
  the signature (RS256 or ES256), exact issuer, resource audience, expiry/not-before,
  signed `client_id`, and required scope. `GET`/`HEAD` require `metriccore:read`;
  other methods require `metriccore:write`. Intervals routes instead require
  `intervals:read` for reads and `intervals:write` for writes. Unauthorized API
  responses advertise the RFC 9728 metadata URL in `WWW-Authenticate`.
- A signed `groups` array must intersect `OIDC_ALLOWED_GROUPS`. This check is
  server-side; email is not used to authorize or link accounts.
- An accepted `(iss, sub)` is mapped to an internal user by exact issuer and subject.
  New eligible identities receive a UUID. Existing Google users keep the
  `google_<subject>` user ID when their Google identity is first mapped. No
  email-based account linking occurs.
- New users receive the `ATHLETE` role. An exact signed group match in optional
  `OIDC_ADMIN_GROUPS` maps a user to `ADMIN`; allowlist eligibility still applies,
  and roles do not grant cross-user data access.
- Tokens are bearer credentials only when issued for the MetricCore resource
  audience. Never send an ID token to MetricCore APIs. MCP should retain its own
  MCP-audience transport token separately and securely store/refresh the upstream
  MetricCore-audience access token obtained for the signed-in user and requested
  scopes. The API does not accept a user-ID header or service-wide fallback identity.

The MCP OAuth client should use authorization code + PKCE, state and nonce, issuer
discovery, and request the MetricCore resource URI with the needed permission
scope(s) plus the provider's `groups` scope so MetricCore can enforce group eligibility.
The web app also supports an OIDC authorization-code browser login and HttpOnly
server session when browser-client and session settings are configured. Google
remains enabled by default until production verification and a deliberate
`GOOGLE_AUTH_ENABLED=false` rollout.

### Integrations

The account menu's **Integrations** page configures Intervals.icu per user.
`PUT /api/integrations/intervals` accepts an athlete ID, API key, and
`workoutType` (`WORKOUT`, `RACE`, `NOTE`, or `OTHER`); the key is encrypted at
rest and never returned. Its fixed-host proxy and the per-user planner routes
are described in OpenAPI. `POST /api/integrations/intervals/test` checks saved
credentials, and `DELETE` removes them. Configure
`METRICCORE_INTEGRATION_ENCRYPTION_KEY` before enabling credential storage.
Scheduling ZWO files supports the `WORKOUT` and `NOTE` event types; `RACE` and
`OTHER` must be changed before scheduling because they do not map directly to
Intervals.icu categories. `POST /api/integrations/intervals/events?upsert=true`
upserts by UID: reusing a UID updates the existing event and can overwrite
manual changes. Without this opt-in, the endpoint creates an event as before.
Check the calendar for pre-existing duplicates or an uncertain result before
retrying. Provider-side atomicity for simultaneous upserts has not been
established. For a separately approved rollout, update MetricCore before
Zwift-MCP: older MetricCore rejects the MCP's upsert request before upload,
whereas an older MCP still uses create-only behavior.

See [identity and integrations rollout](identity-and-integrations-rollout.md)
for the staged deployment, account-linking boundaries, backup guidance, and
configuration checklist. No production migration is executed by this guide.

### Frontend (`daily-tracker/.env.local`)

- `VITE_API_BASE_URL` - backend base URL (default: `http://localhost:3001` in development, same origin in production)
- `VITE_GOOGLE_CLIENT_ID` - Google OAuth client ID (same as backend)

Example:

```env
VITE_API_BASE_URL=http://localhost:3001
VITE_GOOGLE_CLIENT_ID=YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com
```

---

## Plans & planpack

Plans are loaded server-side from:

- `workout-tracker-backend/plans/*.json`

Loader:

- `workout-tracker-backend/config/plans.js`

Concepts:

- **Neutral template**: `hybrid_gym-and-bike.json` (contains `id`, `label`, `description`, and `data`). It is the default plan, has no phases or dates, and must not contain personal data.
- **Planpack**: optional `PLAN v2` file with blueprints and several plans; see `workout-tracker-backend/tests/fixtures/planpack.v2.json` for the format.
- **Private plans**: every file in `plans/` is offered to all users of the server. `plans/*.local.json` is ignored by Git and meant for local development only.
- **Plan selection**: users see the shared templates and their own stored plans, never those of other users.
- **User plan**: stored per user in the DB (`masterplan_versions`), the selection in `user_settings`. The training dashboard reads this to compute the macro phase, progress, and milestones.

Upcoming competitions can optionally be recorded in the masterplan's
`goals.performance.competitions` array. Each entry has a non-empty `name` and
an ISO date `date` (`YYYY-MM-DD`); optional `sport` may be `bike` or `gym` for
the corresponding symbol. The Plan tab displays valid entries from today
onward, ordered by date. This uses the existing `performance_goals` dashboard
field; plans without competitions are unchanged. Add or edit the array inside
the `goals` fenced JSON section of a masterplan revision. For compatibility
with older plans, the server preserves this optional field without enforcing
its shape; the Plan tab ignores entries with invalid names or dates.

Non-breaking extensions:

- add new top-level keys (e.g. `milestones`) instead of changing existing structures

---

## Key API endpoints

The [OpenAPI 3.1 specification](../workout-tracker-backend/openapi.yaml) documents all routes, request bodies, responses and authentication requirements.

General:

- `GET /api/me`
- `GET /api/actuals?limit=30&offset=0`
- `GET /api/actuals/:id`; optional inclusive `from` and `to` filters on the list
- `POST /api/actuals`
- `PATCH /api/actuals/by-date/:date`
- `PATCH /api/actuals/:id/sets`
- `PUT /api/actuals/:id`
- `DELETE /api/actuals/:id`
- `POST /api/actuals/import`
- `GET /api/training/plans`

Actuals writes use the latest revision. For date-based partial updates, send
the quoted revision in `If-Match`, or `"0"` for an absent day; set operations,
replacements and deletes require the quoted revision of an existing entry.
Imports require a fresh preview and confirmation. Older clients without these
preconditions are incompatible and must be updated before an approved rollout.

Training:

- `GET /api/training/dashboard?date=YYYY-MM-DD`
- `GET /api/training/plan/selection`
- `POST /api/training/plan/selection`
- `GET /api/training/masterplan` and `/api/training/masterplan/history`
- `PUT /api/training/masterplan`
- `GET /api/daily-plans/:date` and `GET /api/daily-plans?from=YYYY-MM-DD&to=YYYY-MM-DD`
- `PUT /api/daily-plans/:date` (one gym set type per new target; existing
  historical schemes may be retained)
- `DELETE /api/daily-plans/:date`
- `POST /api/daily-plans/:date/move`
- `GET /api/measurements` and `POST /api/measurements` (upsert by date)
- `DELETE /api/measurements/:date`

The corresponding `/api/coach/` training paths are deprecated aliases retained
for existing MCP clients; they use the same authentication and scope checks.

Actuals reads, creates and full replacements return a content-based `revision`
outside the daily record. Send it quoted in `If-Match` when replacing or deleting an
entry; a 409 retains the app's unsaved draft and requires review. The date-based PATCH atomically merges
fields or appends gym sets, but a repeated append adds the sets again. Ambiguous
legacy dates are not automatically modified; use the history to inspect and
edit individual IDs. A malformed entry has a null revision and needs manual
recovery. Legacy replacements and deletes without `If-Match` remain unconditional and
can overwrite or remove newer changes. Identical stored content has the same revision,
even if intermediate changes occurred. Duplicate prevention applies to API
writes; direct database modifications are not protected by a unique index.

For a separately approved rollout, update MetricCore before Zwift-MCP. The new
frontend and MCP refuse to write actuals against an older backend, while older
clients do not gain concurrency protection until they are updated.

Daily-plan revisions are returned outside `DAY_PLAN v1`: single reads return
`revision` (0 means absent), while list reads return a date-keyed `revisions`
object. Send the unquoted revision in `If-Match` on PUT or DELETE to reject
stale changes with 409. The move endpoint requires the source revision in
`If-Match` and `{ "destination": "YYYY-MM-DD", "targetRevision": 0, "swap": false }`
in its body; use the destination's current revision and `swap: true` to swap.
Legacy writes without `If-Match` remain unconditional and can overwrite newer
changes. MCP clients must send revisions and handle 409 to prevent this.

In the app, saved daily plans take precedence over weekly templates, including
explicit rest days, while completed training takes precedence over both. Open
“Plan bearbeiten” in Heute or the weekly Plan view to edit a day without
completed training. Changes are saved explicitly; conflicts retain the draft
until the user reloads or chooses to overwrite. Moving or swapping a day does
not move scheduled Planner workouts or external workouts. Deleting a day
restores the weekly template.

Stats and nutrition

- `GET /api/weight/series?end=YYYY-MM-DD&days=90`
- `GET /api/nutrition/summary?date=YYYY-MM-DD`
- `GET /api/nutrition/estimate/config`
- `POST /api/nutrition/estimate` (optional OpenAI)

For bearer authentication, send a Google ID token or an OIDC access token
issued for the MetricCore resource in the `Authorization: Bearer <token>`
header. Photo metadata provides a `path` such as `photos/42/content`. Fetch it
under `/api/` with the same authentication. Photo downloads require the
owning account.

JSON request bodies are limited to 256 KiB by default, 32 KiB for AI routes, 2 MiB for Intervals workout/Planner document writes, and 8 MiB for backup imports. Imports accept up to 10,000 entries and store them under the signed-in account. AI routes share limits of 12 requests per account and 120 requests per backend process per 10-minute window. The limits reset when the process restarts.

Normal API usage has no general request limit. Authentication routes remain
limited per client IP and backend process; a reverse proxy may cause multiple
users to share the same IP. AI request limits also remain in effect.

---

## Scripts

Frontend (`daily-tracker/`):

- `npm run dev`
- `npm run build`
- `npm run preview`
- `npm run test`
- `npm run lint`

Backend (`workout-tracker-backend/`):

- `npm run start`

Tip: for a smoother dev loop, add `nodemon` locally and run `nodemon server.js`.

---

## Production setup

Backend can serve the built frontend because `server.js` mounts `../daily-tracker/dist` as static assets.

Basic flow:

```bash
cd daily-tracker
npm ci
npm run build

cd ../workout-tracker-backend
npm ci
npm run start
```

For real deployments:

- use HTTPS (Google sign-in and sane cookie/token handling)
- lock down origins / reverse proxy
- configure the appropriate access allowlist: `ALLOWED_GOOGLE_EMAILS` for
  Google or `OIDC_ALLOWED_GROUPS` for OIDC

---

## Troubleshooting

### 401 Unauthorized

- Ensure `VITE_GOOGLE_CLIENT_ID` (frontend) == `GOOGLE_CLIENT_ID` (backend).
- Confirm you are logged in (token stored in localStorage; see `daily-tracker/src/hooks/useAuth.jsx`).
- Quick dev shortcut: `ALLOW_ALL_IN_DEV=true` and leave `ALLOWED_GOOGLE_EMAILS` empty.

### DB file not found / "no such table"

- Server expects `workout-tracker-backend/db/database.db`.
- Verify which database contains your data before changing files. Do not
  overwrite an existing database; use the [backup and recovery guide](identity-and-integrations-rollout.md#backups-and-wal-safe-restore-point).
- For a new empty database, follow the guarded bootstrap steps above. For an
  existing database with missing tables, investigate a copy before recovery.

### Frontend cannot reach backend

- Verify `VITE_API_BASE_URL` points to your running backend.
- The backend defaults to 8000 while the frontend development default is
  3001. Set `PORT=3001` for the backend or adjust `VITE_API_BASE_URL`.

### OpenAI calls fail

- Set `OPENAI_API_KEY`.
- Ensure the optional `OPENAI_NUTRITION_MODEL` is valid.

---

## License

MetricCore is licensed under the [MIT License](../LICENSE).
