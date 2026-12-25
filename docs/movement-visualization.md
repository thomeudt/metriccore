# Movement visualization pilot

The SetLogger can show a still image and a movement view for three explicitly
matched exercises. All are **drafts**, visible only in Vite development mode;
production builds show only definitions explicitly marked `approved`. Their
geometry, equipment and cues are estimates, not verified exercise instruction.
The athlete must compare each against footage of their own equipment before
approval. No exercise is approved by this pilot.

These frontend-only pilot IDs and aliases are not the future shared exercise
catalog or a migration of historical exercise names. Unrecognized or ambiguous
names show no button; an available exercise ID takes precedence over the name.
The original logged name is never changed.

## Editing a movement

The small matching index lives in
[`exerciseIndex.js`](../daily-tracker/src/movement/exerciseIndex.js); the
lazy-loaded poses and descriptions are in
[`exercises.js`](../daily-tracker/src/movement/exercises.js). The index owns
each pilot's ID, names, aliases and review status. Keep IDs unique and add
aliases only where they unambiguously identify that exact movement.

- Adjust `pose` points for the starting posture; knee-driven movements use
  `motion.start` and `motion.end` angles in degrees, with zero pointing right
  and positive angles downward. Change `motion.length` for the lower limb.
- The lat pulldown uses start/end hand coordinates and fixed upper-arm and
  forearm lengths. Both endpoints and the intervening hand path must remain
  reachable. [`geometry.js`](../daily-tracker/src/movement/geometry.js)
  calculates the intermediate joint and equipment shapes without the DOM.
- Edit the accessible `description`, `targetMuscles` and exactly three `cues`
  in the definition. Do not infer instructions from exercise names.
- After technical and biomechanical review against the athlete's own footage,
  change the corresponding index entry's `review.status` to `approved` in a
  separately reviewed change. Do not approve on the basis of this pilot alone.
- For a new exercise, add a unique index entry and a matching full definition,
  initially `draft`; supply supported geometry and focused tests. Reuse the
  equipment shapes and avoid adding an exercise merely as an ambiguous alias.
  Run `npm test -- --run`, `npm run lint` and `npm run build` in
  `daily-tracker`, then review start, middle and end visually in both themes.

Tempo digits specify eccentric, starting hold, concentric and target hold.
Playback begins with the concentric movement. `X` lasts one second; invalid,
missing or zero-duration movement phases use the labelled example `2010`.
The preview starts paused for reduced-motion users.

## Tempo-guided active sets

“Satz beginnen” opens an optional active-set view with a three-second
preparation countdown, the current phase and a guided rhythm. The timer begins
only after the athlete explicitly starts it; returning via browser-forward
opens it paused. It can be paused, resumed or stopped, and stops when the page
is hidden or the view closes. A screen wake lock is requested on a best-effort
basis while guidance is playing; unsupported or denied locks do not prevent
training. Errors are reported in the browser console.

An unapproved or unmatched exercise uses a tempo-only view, including in
development. Approved animations are hidden initially for reduced-motion
users, who may explicitly turn them on. Guided repetitions are timing cues,
not measurements: they never update recorded repetitions, RIR or completion.
Only the athlete's “Satz fertig” action saves the logger's entered values and
starts its existing rest timer. Stopping or navigating back preserves drafts.
Selecting an already recorded set is allowed and the view warns that finishing
updates that entry.

The existing model shares one `RIR` field between the original plan value and
an actual entry. The view therefore labels it “Plan/Eintrag”; it cannot always
recover a separate prescribed RIR. Missing targets stay unspecified.

Preview and active set share [`tempo.js`](../daily-tracker/src/movement/tempo.js)
and a monotonic playback clock. `tempoAt` reports phase, phase and cycle
progress, guided repetition, elapsed set time and hold duration;
`tempoEventsBetween` returns ordered phase-transition and repetition-boundary
events for future consumers. No audio or separate audio timer is implemented.
