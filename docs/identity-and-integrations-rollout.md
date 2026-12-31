# MetricCore identity and integrations production rollout

> **Operator-run later; not a migration executed by this repository change.**
> Every command below is an example for an authorized operator to adapt and
> review during a scheduled rollout. Do not paste placeholders as production
> values, run against production during review, or put secrets in shell history,
> tickets, source control, or command output. Rehearse all steps against
> disposable copies first. This guide does not migrate MCP's legacy Planner
> records or automatically assign a shared Intervals credential to users.

## What this implementation provides

- OIDC browser authorization-code login with PKCE S256, state, nonce, issuer/JWKS
  validation, an eight-hour opaque `HttpOnly` server-side session cookie, logout,
  and CSRF checks on unsafe cookie-authenticated API requests.
- First login provisions a UUID only after a signed `groups` claim intersects
  `OIDC_ALLOWED_GROUPS`. New users default to `ATHLETE`; an exact match in
  `OIDC_ADMIN_GROUPS` may assign `ADMIN`. `ADMIN` grants no cross-user data access.
- Google login remains enabled by default for transition. Disable it only after
  an approved production verification and rollback window.
- Intervals.icu credentials are encrypted per user with AES-256-GCM and never
  returned. Proxy requests use only the fixed Intervals.icu host and fixed
  route/method/body allowlist. Each user may select `WORKOUT`, `RACE`, `NOTE`, or
  `OTHER` for scheduled events.
- Planner FTP, generated workout documents, and scheduled-workout records are
  stored in per-user MetricCore tables. No MCP database is read or changed.
- OIDC routes require `metriccore:read`/`metriccore:write`; Intervals routes
  require `intervals:read`/`intervals:write`. Both require the signed, allowed
  group claim and resolve the account from exact `(iss, sub)`.
- Account linking is an explicit dual-auth operation. It never uses email.
  Existing `google_<sub>` IDs are preserved when safe; linking is rejected if
  OIDC-owned rows need a separately reviewed data migration. An operator may
  explicitly authorize discarding exactly one version-1 Pocket ID masterplan by
  supplying the SHA-256 of its UTF-8 snapshot; the link transaction verifies the
  fingerprint, requires the existing Google ID, and rejects all other
  OIDC-owned rows. The Google account's plans and training rows are not changed.
  A fingerprint match identifies the approved record; it does not prove that the
  plan was unmodified or automatically generated.
- Server startup deletes the obsolete coach chat tables, including all messages,
  in an idempotent transaction. Take a verified backup before deploying this
  change. If another table declares a foreign key to either chat table, the
  migration fails closed and requests receive 503 until the conflict is resolved
  and the server is restarted. Restoring deleted chat requires a database backup.

## Pocket ID deployment and configuration

Use the official Pocket ID documentation matching the version actually deployed:

- [Installation and deployment](https://pocket-id.org/docs/setup/installation)
- [Database and storage](https://pocket-id.org/docs/setup/database)
- [Backups and moving](https://pocket-id.org/docs/setup/backups)
- [Connect an OIDC app](https://pocket-id.org/docs/setup/connect-an-app)
- [Manage clients](https://pocket-id.org/docs/guides/clients)
- [Register APIs and grant resource permissions](https://pocket-id.org/docs/guides/apis)
- [Client ID metadata documents](https://pocket-id.org/docs/guides/client-id-metadata-documents)

Do not install or upgrade Pocket ID as part of this MetricCore rollout. Confirm
Pocket ID is deployed behind HTTPS with a stable public `APP_URL`, supported
persistent database/storage, a backed-up Pocket ID `ENCRYPTION_KEY`, and
operator-managed recovery. Pocket ID's SQLite deployment stores more than one
database (`pocket-id.db` and `francis.db`) under its data folder; follow the
official backup procedure rather than copying only one database file.
For a Docker Compose deployment, run the official online export from the
directory containing the deployed Compose file. This is an operator example;
do not run it during this code review:

```sh
set -eu
umask 077
read -r -p "Protected backup directory: " POCKET_ID_BACKUP_DIR
read -r -p "Pocket ID Compose service name (often pocket-id): " POCKET_ID_SERVICE
test -d "$POCKET_ID_BACKUP_DIR"
docker compose run --rm -T "$POCKET_ID_SERVICE" \
  /app/pocket-id export --path - > "$POCKET_ID_BACKUP_DIR/pocket-id-export.zip"
openssl dgst -sha256 "$POCKET_ID_BACKUP_DIR/pocket-id-export.zip"
```

Separately preserve `ENCRYPTION_KEY` in the secret manager; the export does not
contain that key.

### Register the resource and scopes

In Pocket ID, an administrator should:

1. Enable **APIs** under **Administration → Configuration → Features**.
2. Open **Administration → APIs → Add API** and register the exact MetricCore
   resource identifier used for `METRICCORE_OIDC_AUDIENCE`. Its value must be
   the same URI the MCP connector sends as RFC 8707 `resource` and the audience
   MetricCore validates. For this deployment the intended shape is
   `https://<METRICCORE_API_HOST>/api` (use the actual HTTPS public API origin;
   do not include a trailing slash unless that exact value is intentionally
   configured everywhere).
3. Add these exact permission keys to the API:
   `metriccore:read`, `metriccore:write`, `intervals:read`, and
   `intervals:write`, `health:read`, and `health:write`. Descriptions/icons are for consent; the keys are the
   permission values checked by MetricCore.
4. On the API **Clients** tab, grant the MCP client **On behalf of people** for
   only the permissions it needs. Do not grant **As itself** or a
   client-credentials/service-wide fallback. Grant browser-client API
   permissions only if that client actually needs API access.
5. Restrict each client on its **Access** tab to the intended invitee group(s).
   Confirm the resulting signed token contains a `groups` string array whose
   exact values match MetricCore's configured allowlists. `groups` is a Pocket
   ID scope/claim, not a MetricCore API permission key.

Pocket ID's built-in claim mapping includes `groups` in ID tokens and userinfo,
but not in access tokens. For the MCP and native clients, enable **Claim mappings**, create
a policy based on the built-in policy, and include the existing `groups` claim
in **Access token** as well as its existing destinations. Keep its user-groups
source and `groups` scope. Assign this policy to the clients that need it, and use
each client's data preview to confirm that its access token contains the exact
allowed group. Changes apply when tokens are refreshed or a user signs in again.
Do not share token contents when diagnosing failures. See Pocket ID's
[scopes and claims documentation](https://pocket-id.org/docs/guides/scopes-and-claims).

MetricCore's required resource audience setting is named
`METRICCORE_OIDC_AUDIENCE`; MCP's corresponding resource setting in its contract
is `METRICCORE_RESOURCE_URI`. Configure both to the same exact resource URI.
The configured issuer (`METRICCORE_OIDC_ISSUER` and MCP `OIDC_ISSUER`) must
exactly match the `issuer` returned by Pocket ID discovery, not merely its host.
Use Pocket ID's displayed **Discovery URL** and verify it at
`https://<POCKET_ID_HOST>/.well-known/openid-configuration`; do not guess an
issuer path. Set `METRICCORE_OIDC_JWKS_URI` to the exact `jwks_uri` from that
document before deploying this version. It must use the issuer's origin and
HTTPS (HTTP is allowed only on localhost/127.0.0.1). OIDC authentication is
disabled when the setting is missing or invalid, or when discovery advertises a
different JWKS URI.

### Register separate browser and MCP clients

Use separate clients so redirect URIs, access grants, and credentials are
isolated:

- **MetricCore browser client:** create a Pocket ID client with the exact
  callback `https://<METRICCORE_API_HOST>/auth/oidc/callback`; set that identical
  value in `METRICCORE_OIDC_REDIRECT_URI`. A confidential client is supported
  when its secret is stored in the deployment secret manager as
  `METRICCORE_OIDC_CLIENT_SECRET`. A public client is also supported with PKCE
  and no secret. Never put a client secret in frontend variables.
- **MCP client:** use the exact callback URI displayed/configured by the MCP
  OAuth deployment (`<MCP_REDIRECT_URI>` below is deliberately a placeholder;
  determine it from that deployment, not from MetricCore). Register it exactly
  in Pocket ID. Use a confidential client only if the MCP deployment can protect
  a secret server-side; otherwise register the public client and use PKCE.
  Keep the MCP client credentials and refresh-token encryption key in the MCP
  secret manager, distinct from MetricCore credentials.

### MetricCore Connect native client checklist

- Register a separate public client without a secret, using authorization code
  flow with PKCE S256.
- Register the exact redirect URI `com.metriccore.connect:/oauth2redirect`.
- Add `health:read` and `health:write` to the MetricCore API and grant both to
  the native client **On behalf of people**, not as itself.
- Allow `offline_access` so a refresh token can be issued.
- Include the signed `groups` claim in access tokens and restrict the native
  client to the allowed group.
- Set access-token lifetime to at most 60 minutes; MetricCore rejects longer
  lifetimes.
- Configure the public native ID as `METRICCORE_CONNECT_CLIENT_ID`, distinct
  from `METRICCORE_OIDC_CLIENT_ID`. Optionally set
  `METRICCORE_CONNECT_SERVER_NAME`; it defaults to `MetricCore`. Keep the
  existing issuer, audience and mandatory pinned JWKS URI configuration.
- Signing in does not grant health upload consent. Do not change the live
  provider or deploy without separate approval.

For authorization-code login, request PKCE S256, unique `state`, and `nonce`.
For MCP resource authorization request the one resource URI and only the
permissions required by the operation, plus Pocket ID's `openid`,
`offline_access`, and `groups` scopes as required by the MCP contract. The
least-privilege default set is:

```text
openid offline_access groups metriccore:read metriccore:write intervals:read intervals:write
resource=https://<METRICCORE_API_HOST>/api
```

In the deployed MCP configuration, reduce the scope list when only a subset is
needed. Verify the access token has `aud` exactly including the MetricCore
resource, the right permission scope, and the signed eligible group claim.
Never send the ID token as an API bearer token. MCP's own transport token remains
separately audience-bound to its MCP endpoint.

The MetricCore browser app settings are supplied through the deployment's
secret/configuration system, not committed to `.env` files:

| MetricCore setting | Operator value |
| --- | --- |
| `METRICCORE_OIDC_ISSUER` | Exact Pocket ID discovery `issuer` |
| `METRICCORE_OIDC_JWKS_URI` | Exact Pocket ID discovery `jwks_uri`, on the issuer origin |
| `METRICCORE_OIDC_AUDIENCE` | Exact registered resource URI |
| `OIDC_ALLOWED_GROUPS` | Comma-separated exact eligible group names |
| `OIDC_ADMIN_GROUPS` | Optional comma-separated exact admin groups |
| `METRICCORE_OIDC_CLIENT_ID` | Browser client's ID |
| `METRICCORE_OIDC_CLIENT_SECRET` | Optional; secret manager only |
| `METRICCORE_OIDC_REDIRECT_URI` | Exact browser callback above |
| `METRICCORE_SESSION_SECRET` | At least 32 bytes of entropy |
| `METRICCORE_WEB_ORIGIN` | Exact frontend origin if cross-origin |
| `METRICCORE_INTEGRATION_ENCRYPTION_KEY` | 32-byte hex/base64 secret key |
| `GOOGLE_AUTH_ENABLED` | Leave enabled throughout transition |

Use `METRICCORE_COOKIE_SAMESITE=None` only for an intentional cross-site
deployment after reviewing HTTPS, `Secure`, CSRF, and credentialed CORS. Same
origin or same-site HTTPS is preferred. Do not configure production values in
the repository. Back up `METRICCORE_INTEGRATION_ENCRYPTION_KEY` independently
and securely: losing it makes stored Intervals keys unreadable.

## Preflight: operator inventory

Do this first in a read-only review and then in a disposable rehearsal. Identify
the actual service units, SQLite files, upload directory, MCP SQLite file and
volume from deployment configuration. Do not assume the paths below match a
particular host. The MetricCore code's default database path is
`workout-tracker-backend/db/database.db`; photo uploads default to
`uploads/photos` relative to the backend process working directory, but
deployment overrides and working directory must be verified.

Record and review, with restricted access:

- SQLite schema/version, every table containing `user_id`, row counts by user,
  and existing `google_<sub>` identifiers.
- Existing Google subjects/identity ownership, preferably by authenticating
  each account; never infer identity from email.
- Photo rows, paths, and corresponding files; do not assume photos are all
  stored under the default directory.
- MCP persistent store and volume locations, store format, and account/issuer
  ownership metadata. This migration must not read or import MCP's old Planner
  data. Retain the MCP backup only for a separately approved rollback.
- The prior Intervals configuration source and the specific person/account
  that owns each credential and athlete ID. A global key or shared athlete
  config is not evidence that every user owns it.

The following inventory runs only against an operator-selected **snapshot**,
not the live database. It prints each table's columns and counts records by
`user_id`; it never prints row contents or secrets:

```sh
read -r -p "Path to consistent MetricCore SQLite snapshot: " METRICCORE_DB_SNAPSHOT
test -f "$METRICCORE_DB_SNAPSHOT"
sqlite3 "$METRICCORE_DB_SNAPSHOT" <<'SQL'
PRAGMA integrity_check;
SELECT name, sql
FROM sqlite_schema
WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
ORDER BY name;
SQL

python3 - "$METRICCORE_DB_SNAPSHOT" <<'PY'
import json
import sqlite3
import sys
from pathlib import Path

db = sqlite3.connect(Path(sys.argv[1]).resolve().as_uri() + "?mode=ro", uri=True)
for (table,) in db.execute(
    "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
):
    quoted = '"' + table.replace('"', '""') + '"'
    columns = [row[1] for row in db.execute(f"PRAGMA table_info({quoted})")]
    print(f"\nTABLE {table}: columns={columns}")
    if "user_id" in columns:
        for user_id, count in db.execute(
            f"SELECT user_id, COUNT(*) FROM {quoted} GROUP BY user_id ORDER BY user_id"
        ):
            print(f"  user_id={user_id!r} rows={count}")
db.close()
PY

read -r -p "Path to consistent MetricCore SQLite snapshot: " METRICCORE_DB_SNAPSHOT
test -f "$METRICCORE_DB_SNAPSHOT"
sqlite3 "$METRICCORE_DB_SNAPSHOT" <<'SQL'
SELECT user_id, role FROM users ORDER BY user_id;
SELECT issuer, subject, user_id FROM external_identities ORDER BY issuer, subject;
SELECT user_id FROM users WHERE substr(user_id, 1, 7) = 'google_' ORDER BY user_id;
SQL
```

The last queries may report "no such table" before the additive identity schema
has first been created; record that as **not initialized**, not as evidence that
there are no legacy users. Do not manually create/link identities by email.

Record a reproducible snapshot checksum and per-user table row counts. The first
checksum covers the complete SQLite logical dump; the Python inventory below
produces SHA-256 checksums of canonicalized rows for each user-owned table:

```sh
read -r -p "Path to consistent MetricCore SQLite snapshot: " METRICCORE_DB_SNAPSHOT
test -f "$METRICCORE_DB_SNAPSHOT"
sqlite3 "$METRICCORE_DB_SNAPSHOT" .dump | openssl dgst -sha256
umask 077
read -r -p "Protected output file for per-user inventory: " INVENTORY_FILE
test -d "$(dirname "$INVENTORY_FILE")"
test ! -e "$INVENTORY_FILE"
python3 - "$METRICCORE_DB_SNAPSHOT" "$INVENTORY_FILE" <<'PY'
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

database, output = sys.argv[1:]
db = sqlite3.connect(Path(database).resolve().as_uri() + "?mode=ro", uri=True)
with open(output, "w", encoding="utf-8") as report:
    for (table,) in db.execute(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ):
        quoted = '"' + table.replace('"', '""') + '"'
        columns = [row[1] for row in db.execute(f"PRAGMA table_info({quoted})")]
        if "user_id" not in columns:
            continue
        order = ", ".join('"' + name.replace('"', '""') + '"' for name in columns)
        # Produce one digest per owner without emitting their row contents.
        owners = [row[0] for row in db.execute(
            f"SELECT DISTINCT user_id FROM {quoted} ORDER BY user_id"
        )]
        for owner in owners:
            digest = hashlib.sha256()
            count = 0
            for row in db.execute(
                f"SELECT * FROM {quoted} WHERE user_id = ? ORDER BY {order}",
                (owner,),
            ):
                digest.update(json.dumps(row, ensure_ascii=False, sort_keys=True,
                                         separators=(",", ":"), default=str).encode())
                digest.update(b"\n")
                count += 1
            report.write(f"{table}\t{owner}\t{count}\t{digest.hexdigest()}\n")
db.close()
PY
```

The inventory script creates the selected file. Choose a new filename in the
protected backup directory. Keep the report access-controlled: it contains
internal user IDs and cross-account data-volume metadata.

## Backups and WAL-safe restore point

Take coordinated, encrypted/off-host backups before any rollout or migration.
Do not copy an active SQLite main file with `cp`: recent commits may still be in
the `-wal` file. SQLite's `.backup` command creates a consistent database image
and reads committed WAL data. A stopped-service filesystem copy is also valid
after a clean shutdown; include the full data/volume and verify the restored
copy. Retain the matching encryption keys in the approved secret manager, not
inside an unencrypted archive.

The following is an **operator-run template**, not executed here. Supply actual
paths and service units interactively; choose a protected off-host backup
location with sufficient space. Stop both apps to make database and filesystem
artifacts a coordinated recovery point. Use paths without a single quote
character for the SQLite `.backup` destination paths:

```sh
set -eu
umask 077
read -r -p "Protected backup directory (off-host or encrypted mount): " BACKUP_ROOT
read -r -p "MetricCore service unit: " METRICCORE_SERVICE_UNIT
read -r -p "MCP service unit: " MCP_SERVICE_UNIT
read -r -p "MetricCore SQLite database file: " METRICCORE_DB
read -r -p "MCP SQLite database file: " MCP_DB_FILE
read -r -p "MetricCore uploads directory (actual deployed path): " METRICCORE_UPLOADS_DIR
read -r -p "MCP persistent volume/data directory: " MCP_DATA_DIR

test -d "$BACKUP_ROOT"
test -f "$METRICCORE_DB"
test -f "$MCP_DB_FILE"
test -d "$METRICCORE_UPLOADS_DIR"
test -d "$MCP_DATA_DIR"
sudo systemctl stop "$METRICCORE_SERVICE_UNIT" "$MCP_SERVICE_UNIT"

sqlite3 "$METRICCORE_DB" ".timeout 10000" ".backup '$BACKUP_ROOT/metriccore.sqlite'"
sqlite3 "$MCP_DB_FILE" ".timeout 10000" ".backup '$BACKUP_ROOT/mcp.sqlite'"
tar -czf "$BACKUP_ROOT/metriccore-uploads.tar.gz" \
  -C "$(dirname "$METRICCORE_UPLOADS_DIR")" "$(basename "$METRICCORE_UPLOADS_DIR")"
tar -czf "$BACKUP_ROOT/mcp-volume.tar.gz" \
  -C "$(dirname "$MCP_DATA_DIR")" "$(basename "$MCP_DATA_DIR")"

sqlite3 "$BACKUP_ROOT/metriccore.sqlite" 'PRAGMA integrity_check;'
sqlite3 "$BACKUP_ROOT/mcp.sqlite" 'PRAGMA integrity_check;'
tar -tzf "$BACKUP_ROOT/metriccore-uploads.tar.gz" >/dev/null
tar -tzf "$BACKUP_ROOT/mcp-volume.tar.gz" >/dev/null
(
  cd "$BACKUP_ROOT"
  openssl dgst -sha256 metriccore.sqlite mcp.sqlite \
    metriccore-uploads.tar.gz mcp-volume.tar.gz
)
```

If using a container/orchestrator rather than `systemd`, replace only the
stop/start commands with the platform's reviewed service controls. Do not
archive a live SQLite MCP volume by copying files. For Pocket ID, back up its
complete SQLite `data` directory (both databases and uploads) and its
`ENCRYPTION_KEY` per the official [Pocket ID backup guide](https://pocket-id.org/docs/setup/backups);
for S3/PostgreSQL, back up the database, object store, and key as appropriate.
Restart services only after backup verification and according to the approved
maintenance procedure.

Before calling a backup restorable, rehearse restoring all four artifacts into
an isolated environment, verify `PRAGMA integrity_check` returns `ok`, compare
the upload inventory/checksum, confirm MCP can open its restored store, and
confirm encryption keys are available through the secret manager. Keep a second
copy independent of the host and verify its checksums.

### Synthetic restore regression checks

These tests create and restore only temporary synthetic databases; they never
open deployment paths or require production keys:

```sh
npm --prefix workout-tracker-backend test -- --runTestsByPath tests/backupRestore.test.js
npm --prefix /path/to/zwift-mcp test -- test/backupRestore.test.ts
```

For the coordinated synthetic contracts, build Zwift-MCP first and provide
its checkout path. The Docker-only Pocket ID contract is separate from the
standard CI contracts; it requires Docker and the two locally available image
digests named in the test, and it does not pull images.

```sh
npm --prefix /path/to/zwift-mcp run build
MCP_REPO=/path/to/zwift-mcp npm --prefix workout-tracker-backend test -- \
  --testMatch '**/tests/*.contract.js' --runTestsByPath \
  tests/mcpBackupRestore.contract.js
MCP_REPO=/path/to/zwift-mcp npm --prefix workout-tracker-backend test -- \
  --testMatch '**/tests/*.docker.js' --runTestsByPath \
  tests/pocketIdBackupRestore.docker.js
```

They exercise SQLite's backup API with committed WAL data, restore a snapshot,
check integrity and foreign keys, verify application records and matching
synthetic uploads, and reopen an encrypted MCP record using its test key. The
operator's `sqlite3 .backup` and archive procedure was also rehearsed on
synthetic databases and files. These checks do **not** validate a real backup,
external volume, production encryption key, or service restart. Independently
rehearse and verify each actual coordinated recovery point before relying on it.

## Migration and cutover (operator-run later)

1. **Rehearse.** Restore the backups to a disconnected/disposable environment.
   Run this complete procedure there first, including the rollback. Verify
   uploads, record counts/checksums, supported route responses, and sign-in
   before scheduling production work.
2. **Freeze writes and take the final snapshot.** Announce the maintenance
   window. Stop MetricCore/MCP writers and create the coordinated backup above.
   Record snapshot checksums and the per-user inventory. Do not start a later
   import from MCP's `ftp`, `plans`, or `workout:*` rows: those rows remain in
   the MCP backup only; Planner now reads/writes MetricCore's per-user tables.
3. **Configure Pocket ID and MetricCore.** Complete the resource, scope, group,
   and two-client setup above. Add values through the deployment's secret
   manager. Keep Google enabled. Deploy the reviewed MetricCore release and
   allow additive schemas to initialize; do not run ad-hoc SQL against a live
   database. The compatibility migration adds the `users.role` column to older
   identity schemas. Planner/integration/session tables are additive.
4. **Map existing Google users by explicit login.** Have each existing user
   authenticate with Google first so their verified `(iss, sub)` is associated
   with the existing `google_<sub>` identifier. Then have that same person
   sign into the OIDC browser login and use **Integrations → Account linking**
   to re-verify Google. The link code preserves the existing Google user ID and
   does not use email. If OIDC already has data, linking returns a conflict;
   stop for a separately designed, backed-up transactional data migration.
   Do not bulk-link users by email or guess subjects from display names.
5. **Authorize MCP from ChatGPT again.** In the ChatGPT MCP/connector settings,
   reauthorize or disconnect/reconnect the MetricCore connector using its
   configured OAuth flow. Complete the Pocket ID browser login and grant only
   the requested MetricCore resource permissions. This reauthorization is
   separate from signing into MetricCore's browser UI. MCP must obtain a
   MetricCore-audience **access token** for the person, keep its MCP transport
   token separate, and never forward an ID token or user-ID header. If the
   connector is still using its transitional Google flow, it cannot call
   MetricCore's resource API; keep Google available for existing MetricCore
   users but do not treat Google ID tokens as MCP API authorization.
6. **Move Intervals credentials only after ownership verification.** For every
   old Intervals configuration, independently verify its owner from the source
   system's authenticated account/issuer-subject mapping and athlete account.
   Do not copy a global credential to every MetricCore user. Have the verified
   owner sign into the correct MetricCore account, enter their own athlete ID,
   API key, and workout type on **Integrations**, save, then run **Test
   connection**. Check status through `GET /api/integrations/intervals/config`;
   it may expose only `connected`, `athlete_id`, and `workout_type`, never a key.
   Remove/decommission the old configuration only after the owner confirms the
   new connection and the backup/rollback window closes. Never put a key in a
   shell argument, log, issue, email, or shared migration spreadsheet.
7. **Verify and reopen.** Test invited and disallowed groups; exact route scopes
   (`intervals:*` versus `metriccore:*`); two-user Planner/Intervals isolation;
   browser session, logout, CSRF, Google transition, legacy ID, connection
   failure, and upload access. Check provider logs for rejected scope/audience
   without logging tokens. Compare the staged row counts and checksums; record
   expected new identity/session/integration/planner rows separately. Reopen
   writes only after the operator signs off.
8. **Retire Google only as a later decision.** After a separately approved
   observation period and successful existing-account verification, disable
   Google using `GOOGLE_AUTH_ENABLED=false` in the deployment config. Do not
   change it in this repository or as part of the initial OIDC cutover.

## Verification commands (operator-run on the deployment after cutover)

Use the exact HTTPS origins from the deployment. These checks do not include
tokens:

```sh
read -r -p "Pocket ID public origin (https://...): " POCKET_ID_ORIGIN
read -r -p "MetricCore public API origin (https://...): " METRICCORE_API_ORIGIN

curl --fail --silent --show-error \
  "$POCKET_ID_ORIGIN/.well-known/openid-configuration" |
  jq -e '.issuer and .authorization_endpoint and .token_endpoint and .jwks_uri'
curl --fail --silent --show-error \
  "$METRICCORE_API_ORIGIN/.well-known/oauth-protected-resource/api" |
  jq -e --arg resource "$METRICCORE_API_ORIGIN/api" \
    '.resource == $resource and (.authorization_servers | length == 1) and
     (.scopes_supported | index("intervals:read")) and
     (.scopes_supported | index("intervals:write"))'
```

If the exact configured resource differs from that URI shape, substitute the
configured value consistently; never weaken audience validation to make this
check pass. Repeat database inventory/checksums from the final consistent
snapshot and review differences. New rows in `users`, `external_identities`,
`browser_sessions`, `user_integrations`, and Planner tables are expected; workout
and photo records must remain owned by their original internal ID unless an
explicitly approved migration says otherwise.

Useful read-only SQL on an operator-selected snapshot:

```sql
PRAGMA integrity_check;
PRAGMA foreign_key_check;

SELECT user_id, role FROM users ORDER BY user_id;
SELECT issuer, subject, user_id
FROM external_identities
ORDER BY issuer, subject;

SELECT user_id, provider, athlete_id, workout_type, updated_at
FROM user_integrations
ORDER BY user_id, provider;

SELECT user_id, COUNT(*) AS planner_ftp_rows
FROM planner_ftp GROUP BY user_id ORDER BY user_id;
SELECT user_id, COUNT(*) AS workout_documents
FROM planner_workouts GROUP BY user_id ORDER BY user_id;
SELECT user_id, COUNT(*) AS scheduled_workouts
FROM planner_scheduled_workouts GROUP BY user_id ORDER BY user_id;
```

Do not select `encrypted_api_key` into a report and do not decrypt it for
verification. An encrypted value in the database is not a connection test.
Execute these queries against a consistent copy or under the approved
read-only/maintenance policy, not as an ad-hoc live migration.

## Rollback sequence

Decide the rollback trigger and responsible operator before cutover. Preserve the
pre-cutover backups and the old app release until the observation period ends.

1. **Stop writes first.** Enter maintenance mode and stop MetricCore and MCP.
   Do not restore an old snapshot while either process is writing.
2. **Choose code-only rollback when possible.** Re-deploy the previous app
   release without restoring the database if it tolerates additive tables and
   columns. Keep Google enabled; Google users can continue with their legacy
   IDs. OIDC-only accounts may be temporarily unavailable on that release.
   Never remove the new tables or role column manually.
3. **Restore data only when the recovery point is explicitly accepted.** A
   snapshot restore discards writes after its timestamp, including new workouts,
   account links, sessions, planner records, and newly saved Intervals settings.
   Obtain an explicit data-loss approval; stop services, move the current files
   aside for forensic/recovery purposes, restore the matching MetricCore
   database and uploads, restore the MCP snapshot/volume only if MCP rollback
   requires it, verify checksums and `PRAGMA integrity_check`, then restart the
   matching releases. Never mix a database from one point in time with uploads
   or encryption keys from another.
   This is a deliberately gated **MetricCore database + uploads** restore
   template. Run it only after confirming the approved backup, service unit,
   paths, matching encryption key, and accepted data-loss window. Choose a
   recovery directories on the same filesystems as the database and uploads
   respectively, so moving either aside does not cross filesystems. It leaves
   services stopped if any check fails; inspect the result before restarting.

   ```sh
   set -eu
   umask 077
   read -r -p "Protected backup directory containing approved snapshots: " BACKUP_ROOT
   read -r -p "MetricCore service unit: " METRICCORE_SERVICE_UNIT
   read -r -p "MetricCore SQLite database file: " METRICCORE_DB
   read -r -p "MetricCore uploads directory: " METRICCORE_UPLOADS_DIR
   read -r -p "New database recovery directory on the same filesystem (must not exist): " DB_RECOVERY_DIR
   read -r -p "New uploads recovery directory on the same filesystem (must not exist): " UPLOADS_RECOVERY_DIR
   test -f "$BACKUP_ROOT/metriccore.sqlite"
   test -f "$BACKUP_ROOT/metriccore-uploads.tar.gz"
   test -f "$METRICCORE_DB"
   test -d "$METRICCORE_UPLOADS_DIR"
   test -d "$(dirname "$METRICCORE_UPLOADS_DIR")"
   test ! -e "$DB_RECOVERY_DIR"
   test ! -e "$UPLOADS_RECOVERY_DIR"
   test "$(sqlite3 "$BACKUP_ROOT/metriccore.sqlite" 'PRAGMA integrity_check;')" = "ok"
   printf 'This restore discards post-snapshot MetricCore writes. Type RESTORE to continue: '
   read -r CONFIRM_RESTORE
   test "$CONFIRM_RESTORE" = "RESTORE"

   mkdir -m 700 "$DB_RECOVERY_DIR" "$UPLOADS_RECOVERY_DIR"
   sudo systemctl stop "$METRICCORE_SERVICE_UNIT"
   mv "$METRICCORE_DB" "$DB_RECOVERY_DIR/metriccore.sqlite.pre-restore"
   if [ -e "${METRICCORE_DB}-wal" ]; then
     mv "${METRICCORE_DB}-wal" "$DB_RECOVERY_DIR/metriccore.sqlite-wal.pre-restore"
   fi
   if [ -e "${METRICCORE_DB}-shm" ]; then
     mv "${METRICCORE_DB}-shm" "$DB_RECOVERY_DIR/metriccore.sqlite-shm.pre-restore"
   fi
   mv "$METRICCORE_UPLOADS_DIR" "$UPLOADS_RECOVERY_DIR/uploads.pre-restore"
   cp -p "$BACKUP_ROOT/metriccore.sqlite" "$METRICCORE_DB"
   tar -xzf "$BACKUP_ROOT/metriccore-uploads.tar.gz" \
     -C "$(dirname "$METRICCORE_UPLOADS_DIR")"
   test "$(sqlite3 "$METRICCORE_DB" 'PRAGMA integrity_check;')" = "ok"
   test -z "$(sqlite3 "$METRICCORE_DB" 'PRAGMA foreign_key_check;')"
   sudo systemctl start "$METRICCORE_SERVICE_UNIT"
   ```

   The MCP archive contains the full MCP data volume and its separately
   captured SQLite snapshot. Restore it only if the MCP rollback is also
   approved. This optional command template is only for a SQLite database
   located inside the archived MCP data directory; it refuses a database path
   outside that directory. Use the same approved recovery point as MetricCore.
   ```sh
   set -eu
   umask 077
   read -r -p "Protected backup directory containing approved snapshots: " BACKUP_ROOT
   read -r -p "MCP service unit: " MCP_SERVICE_UNIT
   read -r -p "MCP persistent volume/data directory: " MCP_DATA_DIR
   read -r -p "MCP SQLite database file inside that directory: " MCP_DB_FILE
   read -r -p "New recovery directory on the same filesystem (must not exist): " MCP_RECOVERY_DIR
   test -f "$BACKUP_ROOT/mcp.sqlite"
   test -f "$BACKUP_ROOT/mcp-volume.tar.gz"
   test -d "$MCP_DATA_DIR"
   test -f "$MCP_DB_FILE"
   test ! -L "$MCP_DATA_DIR"
   test ! -L "$MCP_DB_FILE"
   MCP_DATA_DIR="$(cd "$MCP_DATA_DIR" && pwd -P)"
   MCP_DB_PARENT="$(cd "$(dirname "$MCP_DB_FILE")" && pwd -P)"
   case "$MCP_DB_PARENT/" in
     "$MCP_DATA_DIR/"*) ;;
     *) printf '%s\n' "Refusing: MCP database is outside the archived data directory." >&2; exit 1 ;;
   esac
   MCP_DB_FILE="$MCP_DB_PARENT/$(basename "$MCP_DB_FILE")"
   MCP_VOLUME_NAME="$(basename "$MCP_DATA_DIR")"
   MCP_DB_RELATIVE="${MCP_DB_FILE#"$MCP_DATA_DIR"/}"
   tar -tzf "$BACKUP_ROOT/mcp-volume.tar.gz" |
     grep -Fqx "$MCP_VOLUME_NAME/$MCP_DB_RELATIVE"
   test "$(sqlite3 "$BACKUP_ROOT/mcp.sqlite" 'PRAGMA integrity_check;')" = "ok"
   test ! -e "$MCP_RECOVERY_DIR"
   printf 'This restore discards post-snapshot MCP writes. Type RESTORE to continue: '
   read -r CONFIRM_RESTORE
   test "$CONFIRM_RESTORE" = "RESTORE"

   mkdir -m 700 "$MCP_RECOVERY_DIR"
   sudo systemctl stop "$MCP_SERVICE_UNIT"
   mv "$MCP_DATA_DIR" "$MCP_RECOVERY_DIR/mcp-data.pre-restore"
   tar -xzf "$BACKUP_ROOT/mcp-volume.tar.gz" \
     -C "$(dirname "$MCP_DATA_DIR")"
   test -f "$MCP_DB_FILE"
   test "$(sqlite3 "$MCP_DB_FILE" 'PRAGMA integrity_check;')" = "ok"
   test -z "$(sqlite3 "$MCP_DB_FILE" 'PRAGMA foreign_key_check;')"
   sudo systemctl start "$MCP_SERVICE_UNIT"
   ```

   Do not overlay a tar archive onto a live or non-empty volume, and do not
   restore MCP data as part of a MetricCore-only rollback. If the deployed MCP
   database is outside its volume directory or uses another storage backend,
   do not use this template; follow that backend's reviewed restore procedure.
4. **Preserve Pocket ID and key continuity.** Do not roll back Pocket ID signing
   keys, its database, or `ENCRYPTION_KEY` as part of an app rollback unless a
   separate Pocket ID restore is approved. Keep the same MetricCore integration
   encryption key available when restoring a database containing encrypted
   keys. Rotating or losing it makes saved Intervals credentials unreadable.
   Rotating `METRICCORE_SESSION_SECRET` invalidates sessions; users must sign
   in again.
5. **Restore MCP authorization deliberately.** In ChatGPT, reauthorize the
   connector after any rollback or client/issuer change. Do not restore or copy
   access tokens into ChatGPT manually. Restore the MCP store only from the
   matching protected backup if required; preserve its token encryption key
   separately and never log token material.
6. **Verify and communicate.** Repeat the integrity, identity ownership,
   upload, and per-user access checks. Keep Google enabled until the OIDC route
   is fixed and re-verified. Record exactly which post-snapshot writes were
   lost or recovered before returning service.

## Boundaries and operational notes

- No database, production provider, or production configuration was changed by
  preparing this guide. All commands are examples for a later authorized
  operator and must first be tested on disposable copies.
- The schema uses additive lazy initialization. No bulk production migration
  script is provided or executed.
- MCP's legacy `ftp`, `plans`, and `workout:*` records are not imported into
  MetricCore. Preserve the MCP volume backup for rollback; any later data import
  needs its own ownership review, export format, dry run, and approval.
- Account linking with data on both identities is rejected. Plan a separate
  transactional migration only if required.
- A prior Intervals credential is migrated only to its verified owner, one
  account at a time. Shared/global credentials require an explicit ownership
  decision; never fan them out automatically.
- Pocket ID's OIDC signing/discovery behavior, resource grants, scopes, group
  claims, production callbacks, browser cookie topology, and MCP/ChatGPT
  reauthorization have not been verified against a live deployment.
