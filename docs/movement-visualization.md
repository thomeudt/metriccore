# Movement visualization

The SetLogger can show a still image and a movement view for every exercise and
variant in the [shared catalog](../workout-tracker-backend/catalog/README.md).
Most current movements are marked `approved` following the user's approval.
Production builds show only approved definitions; new drafts remain visible
only in Vite development mode. Geometry and equipment are schematic and may
differ from an athlete's own equipment.
[`movement-coverage.md`](movement-coverage.md) lists the movement used by each
catalog entry and the points to settle before approval.

Matching never changes a logged name or merges historical exercises. Only
catalog names and aliases match; unrecognized or ambiguous names show no
button, and an available exercise ID takes precedence over the name.

## Editing a movement

The small matching index lives in
[`exerciseIndex.js`](../daily-tracker/src/movement/exerciseIndex.js); the
lazy-loaded poses and descriptions are in
[`exercises.js`](../daily-tracker/src/movement/exercises.js). The index owns
each movement's ID, names, aliases and review status. Keep IDs unique and add
aliases only where they unambiguously identify that exact movement.

For the three pilot movements:

- Adjust `pose` points for the starting posture; knee-driven movements use
  `motion.start` and `motion.end` angles in degrees, with zero pointing right
  and positive angles downward. Change `motion.length` for the lower limb.
- The lat pulldown uses start/end hand coordinates and fixed upper-arm and
  forearm lengths. Both endpoints and the intervening hand path must remain
  reachable. [`geometry.js`](../daily-tracker/src/movement/geometry.js)
  calculates the intermediate joint and equipment shapes without the DOM.
For all movements:

- Edit the accessible `description`, `targetMuscles` and exactly three `cues`
  in the definition. Do not infer instructions from exercise names.
- For future movements, change the index entry's `review.status` to `approved`
  only after separate technical and biomechanical review.
- For a new exercise, add a unique index entry and a matching full definition,
  initially `draft`; supply supported geometry and focused tests. Reuse the
  equipment shapes and avoid adding an exercise merely as an ambiguous alias.
  Run `npm test -- --run`, `npm run lint` and `npm run build` in
  `daily-tracker`, then review start, middle and end visually in both themes.

## Articulated figure

The three pilot movements keep their original geometry. All others are plain
data in [`definitions/`](../daily-tracker/src/movement/definitions), drawn by
[`rig.js`](../daily-tracker/src/movement/rig.js) from two poses. Position 0 is
the posture before the concentric phase (for a squat, the bottom); position 1
is the target. Body measurements are fixed and scaled per movement.

- `view` is `side`, `front`, `back` or `top`. Angles are degrees: 0 points
  right, 90 down. `end` lists only top-level pose keys that differ from `start`.
- A side pose needs one anchor: `hip`, `shoulder`, `knee`, `ankle` or `toe`.
  Limbs take `upper` and `lower` angles or a `target`, from which elbow or knee
  is calculated. An unreachable target throws an error. `curl` bends the torso.
- Points are `[x, y]`, `[joint, dx, dy]`, `{ center, radius, angle }` for
  machine arcs or `{ from, to }` for moving parts. Equipment is listed in
  `behind` and `front`, using the kinds defined in `EQUIPMENT` in `rig.js`.
- `muscles` must equal the catalog's primary muscles. The marking is
  schematic; an arm in front of the torso can cover part of it.
- `openPoints` records what the reviewer must settle. The development view
  shows it for drafts.

To add a catalog entry's movement, add its index entry, definition,
`visualization_id` and a row in the coverage table. Tests check references,
names, limb lengths, canvas bounds, smooth motion and the coverage table.

Tempo values specify eccentric, starting hold, concentric and target hold.
Playback begins with the concentric movement. `X` lasts one second; invalid,
missing, ambiguous or zero-duration movement phases use the guided fallback `2-0-1-0`.
The active set shows unreadable original plan text without changing stored data.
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

The Nordic Hamstring Curl remains a draft and has no guided tempo or phase
announcements: its eccentric-focused movement does not match the standard
concentric-first playback. Set entry and rest tracking remain available.

The existing model shares one `RIR` field between the original plan value and
an actual entry. The view therefore labels it “Plan/Eintrag”; it cannot always
recover a separate prescribed RIR. In v2, uniquely matched exercises in the
linked saved plan supply per-set targets in order, including RIR, tempo and
rest. Duplicate or missing exercise identities are not guessed. Targets are
suggestions until “Satz fertig”; missing targets stay unspecified. Within the
same exercise and session, the previous set's load takes precedence even if
its load convention is absent. Cross-session history remains subject to its
stricter load-convention checks.

Local v2 set drafts are tied to the actual-day server revision. If the
revision differs or an older draft has no revision, the draft is shown for
safekeeping rather than applied to the current session.

Preview and active set share [`tempo.js`](../daily-tracker/src/movement/tempo.js)
and a monotonic playback clock. `tempoAt` reports phase, phase and cycle
progress, guided repetition, elapsed set time and hold duration;
`tempoEventsBetween` returns ordered phase-transition and repetition-boundary
events for voice prompts. No separate tempo timer is used.

The optional German voice setting is stored locally and defaults to off.
“Satz und Pause” announces preparation, set completion and planned rest
boundaries; “Mit Tempo” also announces phases throughout the guided set.
The optional `voiceCues: "lift"` on a movement marks a visibly upward
concentric motion and uses “Heben” and “Absenken” for both display and speech.
Other or unknown movements use “Bewegen” and “Ablassen”; both hold phases
show and announce “Halten”. Static exercises (plank, side plank and farmer
carry) have no phase announcements, but still receive set and rest cues.
The first concentric cue is suppressed to avoid cutting off “Satz beginnen”.
Late or hidden-page prompts are discarded, not queued.
Audio is unlocked on a tap, click or key press; a suspended context is replaced
after one second and retried on the next gesture. The automatic sample when
enabling prompts reports playback or an error, waiting at most five seconds
for audio and loading.
When supported, the audio session uses `playback` so prompts can be heard in
iPhone silent mode; other music on the device may pause. Turning prompts off
closes the audio context and restores the session type to `auto`.
The v2 workout-complete prompt requires a confirmed save. The legacy logger
omits that prompt because its asynchronous autosave has no confirmation.

Rest cues use only `rest_seconds` from the uniquely matched planned v2 set.
After completing a set, they are enabled only once its save is confirmed;
the timer still measures from set completion and missed cues are not replayed.
An unknown planned rest counts up without cues. In the full-screen rest view,
“+30 s” shifts the cue times; starting another set or undoing cancels them.
The ten-second cue requires at least 20 seconds of planned rest; there are no
rest cues while the active-set dialog is open or the session is finished.
Audio errors do not prevent recording. Browser and device audio policies may
still prevent playback; test iPhone home-screen audio, music, silent mode and
Bluetooth on a real device.
