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

The catalog is shared data, not a replacement for personal exercise identities
or recorded names. Do not automatically merge historical entries based solely
on similar names. Registry persistence, personal settings and historical
reconciliation are separate implementation work.
