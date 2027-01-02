# Data model

How MetricCore stores data. The code is authoritative; this page explains it.
Last checked against the code on 2026-12-26.

Related: [session model proposal](archive/session-model-proposal.md) for the design
background, [compatibility matrix](session-v2-compatibility.md) for v1/v2
behavior, [OpenAPI specification](../workout-tracker-backend/openapi.yaml) for
the API, and
[backup and recovery](identity-and-integrations-rollout.md#backups-and-wal-safe-restore-point).

## At a glance

Health Sync v1.1 adds `health_user_preferences` with a user-scoped, nullable
integer `sleep_goal_minutes` (1–1440, explicitly configured, no default).
The existing generic observation tables support the new metrics without a
rewrite or destructive migration. All recovery, sleep-stage, activity and
baseline aggregates are computed on read and are never copied into masterplans,
daily plans or general training documents. Startup initialization creates the
new table only when an operator deploys the approved version; no production
database migration was executed during development.

- One SQLite file: `workout-tracker-backend/db/database.db`.
- Photo files live outside the database in the upload directory. The database
  stores only their paths.
- A **day** is the unit of storage. Each plan and each recorded day is one JSON
  document. Small relational tables around it enforce unique IDs and links.
- Every user-owned table has a `user_id`. Every query must filter by it.
- Two day formats coexist. Historical days stay in **v1**; new days use **v2**
  from the configured cutover date, or from the start on a new installation.
  Days are never converted automatically.
The schema is created by application startup or first use, with a few one-off migration scripts; there is no central schema version.

## Overview

```mermaid
erDiagram
  users ||--o{ external_identities : "signs in with"
  users ||--o{ session_v2_days : owns
  users ||--o{ daily_plans : "owns (v1)"
  users ||--o{ actuals : "owns (v1)"
  users ||--o{ masterplan_versions : owns
  users ||--o{ personal_exercises : owns
  users ||--o{ planner_workouts : owns
  users ||--o{ measurements : owns
  users ||--o{ photos : owns

  session_v2_days ||--o{ session_v2_planned_ids : "indexes (plan)"
  session_v2_days ||--o{ session_v2_actual_ids : "indexes (actual)"
  session_v2_actual_ids ||--o{ session_v2_actual_set_ids : contains
  session_v2_planned_ids ||--o{ session_v2_actual_links : "fulfilled by"
  session_v2_actual_ids ||--o| session_v2_actual_links : "may refer to plan"
  session_v2_actual_ids ||--o| session_v2_provider_refs : "may come from provider"
  session_v2_planned_ids ||--o| session_v2_workout_sync : "last external operation"
  planner_workouts ||--o{ planner_scheduled_workouts : "scheduled as"
  personal_exercises ||--o{ exercise_occurrence_mappings : "assigned to"
```

These relationships are maintained by application code. The only declared
foreign key is `external_identities.user_id`, and the application does not
enable `PRAGMA foreign_keys`, so SQLite does not enforce it.

## Training days, v2

### `session_v2_days`

The source of truth for v2 plans and recorded training.

| Column | Meaning |
| --- | --- |
| `user_id`, `kind`, `date` | Primary key. `kind` is `plan` or `actual`; `date` is the training day, `YYYY-MM-DD`. |
| `data` | The complete JSON document, at most 256 KiB. |
| `revision` | Changes on every save. Clients must send the revision they read. |

Documents are validated by
[`schemas/sessionV2.js`](../workout-tracker-backend/schemas/sessionV2.js).
Unknown fields are rejected, except inside the open objects marked below.

### Plan document: `DAY_PLAN v2`

```json
{
  "version": "DAY_PLAN v2",
  "date": "2027-01-05",
  "status": "planned",
  "strategy_ref": { "plan_id": "hybrid", "revision": 3, "phase_id": "base" },
  "sessions": [
    {
      "session_id": "p-legs-1",
      "sport": "gym",
      "duration_min": 60,
      "exercises": [
        {
          "recorded_name": "Kniebeuge",
          "exercise_id": "back-squat",
          "sets": [
            {
              "type": "working",
              "count": 4,
              "reps": { "min": 6, "max": 8 },
              "load": { "value": 80, "unit": "kg" },
              "rir": 2,
              "tempo": "3010",
              "rest_seconds": 150
            }
          ]
        }
      ]
    }
  ]
}
```

| Level | Required | Optional |
| --- | --- | --- |
| Day | `version`, `date`, `status` (`planned`, `updated`), `sessions` (max. 50) | `strategy_ref`, `notes`, open objects `nutrition` and `supplements` |
| Session | `session_id`, `sport`, `exercises` (empty for a ride) | `priority`, `start_time`, `duration_min`, `objective`, `intensity`, `rationale`, `constraints`, `workout_link` |
| Exercise | `recorded_name`, `sets` | `exercise_id`, `variant_id`, `personal_exercise_id` |
| Set prescription | `type`, `count` | `reps` (`min`, `max`), `load`, `rir`, `tempo`, `rest_seconds`, `notes`, `legacy_text` |

One prescription describes `count` equal sets. `workout_link` contains a
`workout_id` and, once scheduled, all of `uid`, `provider` (`intervals`) and
`event_id`. It can be changed only through the explicit link and sync actions,
not by saving the plan.

### Recorded document: `DAILY_ACTUALS v2`

```json
{
  "version": "DAILY_ACTUALS v2",
  "date": "2027-01-05",
  "observations": { "stress": "gelb" },
  "sessions": [
    {
      "session_id": "a-legs-1",
      "sport": "gym",
      "planned_session_id": "p-legs-1",
      "sets": [
        {
          "set_id": "a-set-1",
          "recorded_name": "Kniebeuge",
          "exercise_id": "back-squat",
          "type": "working",
          "reps": 8,
          "load": { "value": 80, "unit": "kg" },
          "rir": 2
        }
      ]
    }
  ]
}
```

| Level | Required | Optional |
| --- | --- | --- |
| Day | `version`, `date`, `sessions` (max. 50) | `notes`, open objects `observations`, `nutrition` and `supplements` |
| Session | `session_id`, `sport`, `sets` (max. 2000, empty for a ride) | `planned_session_id`, `provider_activity`, `provenance`, `started_at`, `duration_min`, `notes`, open object `measured` |
| Set | `set_id`, `recorded_name` | `exercise_id`, `variant_id`, `personal_exercise_id`, `type`, `reps`, `load`, `rir`, `tempo`, `notes` |

Shared values:

- `type`: `warm-up`, `working`, `top`, `backoff`, `drop`, `rest-pause` or `null`
- `load`: `value`, `unit`, `convention` (for example per dumbbell), `label`
- `tempo`: free text. The app reads four characters in the order lowering,
  hold, lifting, hold, for example `3010`.
- IDs: 1 to 160 characters from `A-Z a-z 0-9 . _ : -`

The fields the app shows for the open day objects are listed in
[`sessionDayFields.js`](../daily-tracker/src/helpers/sessionDayFields.js).

### Rules that apply to both documents

- **Unknown is not zero.** A missing value or `null` means unknown.
- **Names are kept as recorded.** `recorded_name` stays verbatim. Exercise IDs
  are added only when the identity is certain.
- **Plans are not measurements.** Planned values are suggestions until a set is
  saved.
- **Nothing disappears silently.** Existing keys in open objects must be sent
  again, or cleared explicitly with `null`.

### Supporting tables

The ID and link tables are derived from the documents and updated in the same
transaction. Do not edit them separately.

| Table | Primary key after `user_id` | Purpose |
| --- | --- | --- |
| `session_v2_planned_ids` | `session_id` | Finds the `date` of a planned session and keeps its ID unique. |
| `session_v2_actual_ids` | `session_id` | The same for recorded sessions, with `date`. |
| `session_v2_actual_set_ids` | `set_id` | Keeps set IDs unique; stores `date` and `session_id`. |
| `session_v2_actual_links` | `date`, `session_id` | Links a recorded session to its `planned_session_id`. A linked planned session cannot be removed from its plan. |
| `session_v2_provider_refs` | `provider`, `account_id`, `external_id` | Lets a provider activity belong to only one session (`date`, `session_id`). |
| `session_v2_imports` | `provider`, `account_id`, `external_id` | Makes imports repeatable. Stores `date`, `session_id` and the original `payload`; a different payload for the same activity is a conflict. |
| `session_v2_revision_counter` | none, single row (`id` = 1) | Shared counter for v2 revisions in `value`. |

### External workout operations

| Table | Purpose |
| --- | --- |
| `session_v2_workout_sync` | Latest Intervals.icu operation per planned session: `operation_id`, `operation_kind` (`upload`, `delete`), `state`, `date`, `revision`, `workout_id`, `uid`, `event_id`, `athlete_id`, `start_date_local`, `workout_type`. Primary key `user_id`, `session_id`. |
| `session_v2_external_writes` | Protects events written through the older planner paths. Primary key `user_id`, `target_type` (`uid`, `event`), `target_value`; plus `operation_id`, `state` and `details` as JSON. Created on first use. |

`prepared`, `inflight` and `uncertain` block further writes to the same target.
`uncertain` means that the provider may or may not have applied the change.
`released` means that the user lifted the block manually; the external result
stays unknown. `session_v2_workout_sync` also uses `completed` and `failed`.

## Training days, v1

Kept for history. From the cutover date on, v1 writes are rejected.

| Table | Key | Content |
| --- | --- | --- |
| `daily_plans` | `user_id`, `date` | `DAY_PLAN v1` in `data`, plus `revision`. One gym block and one ride block per day; targets are mostly text. Defined in [`dayPlanSchema.js`](../workout-tracker-backend/schemas/dayPlanSchema.js). |
| `actuals` | `id` | `DAILY_ACTUALS v1` in `data`, plus `user_id`, `date` and `mutation_revision`. |
| `daily_plan_revision_counter`, `actuals_revision_counter` | `id` = 1 | Counters in `value`; triggers raise the revision on every change. |

Points to know when reading v1:

- `actuals` has no unique constraint on user and date. Duplicate days can exist
  and are treated as ambiguous, never merged.
- The v1 form pre-filled values such as `stress: "grün"`, `0` and
  `creatine_5g_taken: "no"`. They may be defaults rather than observations.
- Sets have no IDs. They are identified by position within the day and its
  revision.

## Choosing the format

`session_installation_policy` holds one row (`id` = 1) with `default_format`:
`v1` if the database already contained days when the policy was created,
otherwise `v2`. For `v1` installations, `METRICCORE_SESSION_V2_CUTOVER_DATE`
sets the first v2 training day. The date is configuration and is not stored in
the database.

SQLite triggers provide a second line of defense:

| Triggers | Effect |
| --- | --- |
| `session_v2_guard_*` | The same user, date and kind cannot exist in both v1 and v2. |
| `session_v2_rollback_*` | Block all v1 writes while `session_v2_legacy_write_gate.blocked` is 1 (single row, `id` = 1). Used only for a rollback. |
| `daily_plan_revision_*`, `actuals_revision_*` | Raise v1 revisions, including for direct SQL writes. |

## Exercises

The shared catalog is not in the database. It is versioned in
[`catalog/exercises.json`](../workout-tracker-backend/catalog/README.md) with
stable IDs, German and English names, aliases, muscles, equipment and variants.

| Table | Purpose |
| --- | --- |
| `personal_exercises` | A user's own exercise: `id`, `name`, optional `exercise_id` and `variant_id`, `equipment_settings`, `notes`, `revision`, `created_at`, `updated_at`. |
| `exercise_occurrence_mappings` | Confirmed assignment of an old free-text exercise to `personal_id`. The position is given by `source`, `record_id`, `source_version` and `location`. |
| `exercise_coverage_reviews` | Marks which text `spans` of an old entry were reviewed as exercises, with `reason` and the same position columns. |
| `exercise_source_revision_migrations` | Remembers per `source` that a one-time upgrade of those positions has run. |

`source_version` is a hash of the original record. If the record changes, the
mapping no longer applies and must be confirmed again.

## Planning and cycling

| Table | Purpose |
| --- | --- |
| `masterplan_versions` | Immutable versions of a masterplan: `user_id`, `plan_id`, `version`, `created_at`, `snapshot` (JSON). A change adds a version. Created on first use. |
| `user_settings` | The selected `plan_id` per `user_id`, with `updated_at`. Databases created by the setup script also have `created_at`. |
| `planner_ftp` | `reference_ftp` and `working_ftp` per `user_id`, with `updated_at`. |
| `planner_workouts` | Structured workouts: `workout_id`, `original_json` and generated Zwift `xml`, with `updated_at`. |
| `planner_scheduled_workouts` | Scheduled copies at Intervals.icu: `uid`, `date`, `workout_id`, `event_id`, `updated_at`. |

## Body data and photos

| Table | Purpose |
| --- | --- |
| `measurements` | One row per `user_id` and `date`: `weight_kg`, `shoulders_cm`, `waist_narrow_cm`, `navel_cm`, `arm_l_unflexed_cm`, `arm_r_unflexed_cm`, `arm_l_flexed_cm`, `arm_r_flexed_cm`, `quad_l_15_cm`, `quad_r_15_cm`, `quad_l_50_cm`, `quad_r_50_cm`, `calf_l_cm`, `calf_r_cm`, `notes`, plus `id`, `created_at`, `updated_at`. |
| `photos` | One photo per `user_id`, `date` and `kind` (`front`, `side`, `back`, `lat`): `path`, `mime`, `width`, `height`, `redacted`, `original_sha256`, plus `id` and `created_at`. |

Morning weight and some measurements can also appear inside a day document.
`measurements` and the day are independent records and are not synchronized.

## Users, sign-in and integrations

| Table | Purpose |
| --- | --- |
| `users` | `user_id`, `role` (`ADMIN`, `ATHLETE`), `created_at`. |
| `external_identities` | Maps `issuer` and `subject` of a sign-in provider to a `user_id`, with `created_at`. Losing this mapping separates users from their data. |
| `browser_sessions` | Active browser sign-ins: only the `session_hash`, never the session token; plus `user_id`, `issuer`, `subject`, `profile_json`, `expires_at`, `created_at`. |
| `user_integrations` | Per `user_id` and `provider`: `athlete_id`, `encrypted_api_key`, `workout_type`, `updated_at`. The encryption key is configuration, not data. Without it, the stored key is unreadable. |

## Unused tables

`weekly_summary` and `coach_phase` are created by `db/database.js` but are not
read or written by the application.

## Changing the model

1. Prefer a new **optional** field. Existing days must stay valid.
2. Update `schemas/sessionV2.js`, the OpenAPI specification and the strict
   schemas in [Zwift-MCP](https://github.com/thomeudt/zwift-mcp) together. Both
   sides reject unknown fields.
3. Release MetricCore before Zwift-MCP.
4. Do not rename fields, reuse IDs or change the meaning of stored values.
   Translate or reword them only in the display.
5. Do not store the same fact twice. A table built for faster queries must be
   rebuildable from the day documents.
6. Update this page in the same pull request.

A complete backup contains the database including its WAL file, the photo
files, the configuration and the encryption keys. The JSON session export is
not a backup.
