# Shared exercise definitions

`exercises.json` is the version-controlled starter catalog. Its schema is
`exercises.schema.json`; `validate.js` also checks names, stable IDs, variants,
muscle assignments and movement references. Backend tests run these checks in CI.

To add an exercise, append a self-contained definition with a new lowercase,
hyphenated ID, German and English names, aliases, a movement pattern, muscle
groups and equipment categories. Descriptions, variants, muscle focus and
visualization references are optional. Variants have bilingual names and
aliases, IDs unique within their exercise, and descriptions of mechanical
differences and load and repetition conventions. A variant may name its own
`visualization_id`; share its parent's movement only if device and motion match. A variant's identity is the
pair of exercise and variant IDs; it must not be collapsed into its parent.
Muscle focus identifies an emphasis within a muscle group, not exclusive
recruitment or a separate set count.

Increase the catalog version when changing published definitions and add
published exercise and variant IDs to `stable-ids.json` and
`stable-variants.json`. Never reuse or remove a published ID. Movement references
must exist in the frontend movement index; a reference does not approve an
animation for production use.

The catalog is read directly from the repository. Loading it is idempotent and
never changes personal exercises or recorded names. The authenticated
`/api/exercises` API returns this catalog and the caller's separate personal
identities; creating or editing one is explicit. Settings and notes belong to
that user. Updates require the current revision and reject stale edits.

An optional read-only coverage inventory examines that user's saved actuals,
daily plans, all stored masterplan versions, and the active template when it
has not yet been saved. It reports occurrences, exact-name catalog candidates,
duplicate dates, possible duplicate names and blockers. Existing user-owned
identities in source records are recognized, not recreated. Free-text notes,
ambiguous names, unknown gym fields and unstructured template text require
explicit review; malformed or unavailable sources remain blockers. Reviews
identify ordered, non-overlapping UTF-16 spans in the original text. The source
version is a SHA-256 digest of its ID, date and content, so changing the
source invalidates its old reviews and mappings.

Reconciliation is a separate, explicit write: it creates a **separate**
personal identity for each unmapped occurrence, without rewriting the source or
guessing that same-name machines are identical. Repeating it on unchanged
sources preserves the identities. An explicit mapping can subsequently join
occurrences to a user-owned identity in the inventory; these separate mappings
do not yet change the logger's or coaching context's interpretation of legacy
source records. An inventory fingerprint prevents
applying a review or reconciliation to changed source data. The API contract is
in [openapi.yaml](../openapi.yaml). Do not inventory or reconcile production
data without separate approval.

Personal identities, settings and coverage decisions reside in SQLite. An
actuals-only JSON export/import does not restore these tables: use a consistent
full database backup to preserve them together with the recorded references.

`coverage.complete` means that all occurrences found by this inventory are
mapped and no known sources or blockers remain. It does **not** mean that
every identity has been classified into the catalog or that arbitrary
unrecognized source formats and free text outside these scanned areas contain
no exercise references. Check occurrences, classifications, blockers and
source availability before interpreting the result.
