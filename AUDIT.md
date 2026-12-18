# Skylane audit

> Written before the cleanup. Several items below (stub drone types, duplicated tree code, silent fallbacks, the UI palette, the README performance table) have since been fixed; see `git log`.

Baseline before any edits: `npm test` passes (10 files, 68 tests) and `tsc -b` is clean, including
`--noUnusedLocals --noUnusedParameters`. This is a TypeScript/React/deck.gl project, not Python, so
"try/except" below means `try/catch` and guard clauses.

The code is in better shape than the brief assumed. There is no `try/catch`, no `any`, no unused
imports, no emoji in docs, and only 3 em-dash lines in the README. The real problems are
duplication across the brain trees, a block of scaffolding for unbuilt drone types, a few guards that
hide failures, a UI with a default dark-SaaS look, and README claims I can't verify or that are wrong.
Git history is already small, logical commits, so it needs no attention.

## Code

### Comments that restate the code, or numbers with no stated reason
Most header docstrings explain intent and are fine. Items to fix:
- What-comments: `engine.ts:114,121,243,250`, `tracks.ts:45`, `state.ts:177`, `behaviorTree.ts:195`,
  `sensors.ts:70,81,87,124`, `geo.ts:109` (comment on a function that is never called).
- Magic numbers with no rationale, which is where why-comments belong:
  - Planner: `planner.ts:81` (0.5× lookahead probe), `:90` (0.3 outward bias), `:134` (`sepMinAltitude - 10`), `:156` (`+ 20`), `:157` (0.8 climb fraction), `:28-34` (brake fraction, 0.4 slowdown, 50 hold ticks).
  - Perception and estimation: `worldModel.ts:26-29` (beacon σ 2 m / 0.5 m/s, initial radar velocity σ 15 m/s), `sensors.ts:29` (inbox 32), `engine.ts:58-61` (malfunction delay 20-480 s, 60% lost-link).
  - Trees: `rogue.ts:147-170` (radii, leg lengths, retarget times), `hobbyist.ts:162` (3-7 waypoints), `common.ts:19,156-158`.
  - `profiles.ts:10` says numbers are "real-world-ish". Each drone's numbers are not individually justified. I can't invent that; see QUESTIONS.md.
- `profiles.ts:10`, `planner.ts:18,178`, `profiles.ts:279`: "weekend 3" is a schedule note, not a reason.

### Guards that can't fail, and handling that hides real failures
Impossible or papered-over:
- `heli.ts:149-150`: `Math.max(1, helipads.length)` and `?? { x: 0, y: 0 }`. `buildHelipads` always returns four pads, and the fallback would spawn a helicopter at the map origin without any signal.
- `simWorker.ts:120`: `MALF_NAME[...] ?? 'none'`. `malfKind` is only ever 0-2.
- `behaviorTree.ts:202`: `paths[nodeId] ?? '?'`. An invalid node id is a bug and should throw.
- `metrics.ts:280`: `parts[1] ?? parts[0]`.
- `controller.ts:100-105`: a clamp commented as a no-op "in normal flight". Either prove it can trigger (add a test) or remove it.
- `engine.ts:183`: the engine resets `malfKind` after the tree runs. This is state repair for a tree that doesn't clean up after itself.

Silent failure (should be loud, or at least counted):
- `common.ts:54-59` (`pickObjective`) and `rogue.ts:216-222`: after 16 or 32 failed rejection-sampling tries, the last candidate is used anyway. A "cooperative drones never plan inside a no-fly zone" guarantee is quietly violated, and nothing records it.
- `sensors.ts:154` (`break`) and `:174` (`continue`): observations are dropped when the 128-slot `Perception` buffer is full. Likewise the 24-nearest cap in `worldModel.ts:148-155`. The cap is intended, but it's coupled to the literal `128` in 6 places (`engine.ts:87`, `worldModel.ts:34-40,151,154`) instead of one constant.
- `engine.ts:135`: `setCount` clamps silently.
- The worker has no error handling. An exception inside `e.step()` in `setInterval` (`simWorker.ts:250`) leaves the UI frozen with no message, and `simClient.ts:64` registers no `onerror`.

### Single-use or unused helpers, constants and wrappers
- Never called: `STATUS_NAME` (`behaviorTree.ts:35`), `dist2d` (`geo.ts:110`), `DEFAULT_HOSTILE_FRACTION` (`profiles.ts:359`), `Perception.capacity` (`perception.ts:55`), `TrackTable.capacity` (`tracks.ts:31`).
- Used only by tests: `makeSpawnMix` (`profiles.ts:362`). `App.tsx:33` builds its own mix.
- `PROFILE_INDEX` (`profiles.ts:345`) is exported but only used by `profileIndex`, which is only used by `spawnWeights`.
- `IMPLEMENTED_BRAINS` (`profiles.ts:371`) is a UI concern living in the data module and duplicates what `BRAINS` already knows.
- `planWithRules` plus the `orca` alias (`planner.ts:170-179`): two planner names map to the same function.
- `scenario.ts` (20 lines) and `airspace.ts` do the same job for depots vs helipads/fences, split across two files.
- `testUtils.ts` sits in `src/sim` next to app code.

### Duplicated logic
Brain trees (`delivery.ts`, `heli.ts`, `hobbyist.ts`, `rogue.ts`):
- `LowBattery? → Abort → Return → Land → Refill` interrupt sequence is written 4 times: `delivery.ts:99-114`, `heli.ts:83-107`, `hobbyist.ts:135-150`, `rogue.ts:112-127`. The `LowBattery?` condition is identical in all four.
- Recharge/Rest/GoDark/Turnaround (wait, refill, `endMission(true)`, clear `Returning`): `delivery.ts:80-96`, `heli.ts:66-80`, `hobbyist.ts:119-132`, `rogue.ts:95-109`.
- "Return to base" action: `delivery.ts:56`, `hobbyist.ts:106`, `rogue.ts:83`, `heli.ts:95`.
- Climb-complete test `pos.z >= cruiseAlt - ALT_TOL` ×4. Per-file `ARRIVE_TOL`/`ALT_TOL` ×4 with values 5/1, 10/2, 8/1, 5/1.
- `now` helper ×5 (`delivery.ts:54`, `heli.ts:40`, `hobbyist.ts:57`, `rogue.ts:58`, `common.ts:176`); `bb` helper ×3 (`heli.ts:41`, `hobbyist.ts:58`, `rogue.ts:59`).
- Touchdown logic: `land()` (`common.ts:96-111`) and `Autoland` (`common.ts:254-267`) are the same code.
- Spawn placement (set home/pos/target/objective, heading, battery, Grounded): `hobbyist.ts:229-236`, `rogue.ts:223-231`, `heli.ts:151-159`, and `spawnAtDepot` (`common.ts:64-76`).
- Nearest-by-distance loops: `nearestDepot` (`common.ts:21`), `nearestPad` (`heli.ts:48`), `nearbyFence` (`hobbyist.ts:61`).

Elsewhere:
- Mission-end bookkeeping is written inline in `engine.ts:198-207` instead of calling `endMission` (`common.ts:141`).
- Pair-key expression in `metrics.ts:224` and `:242`.
- `kfUpdatePos` and `kfUpdateVel` (`kalman.ts:68-123`) are the same update with the roles of p and v swapped.
- `fmtTime` (`Hud.tsx:6`) and `fmtClock` (`AnalyticsPanel.tsx:77`).
- The clamp idiom `Math.max(lo, Math.min(hi, x))` appears 8+ times with no helper (`controller.ts:63,73,104`, `simWorker.ts:223`, `profiles.ts:361`, `App.tsx:29`, ...).
- Three nearly identical `TextLayer`s and `PolygonLayer`/label pairs in `MapView.tsx:120-200`.
- Literal `255` in `sensors.ts:161` where `UNKNOWN_PROFILE` exists (`perception.ts:32`).

### Over-annotation and boilerplate docstrings
Light. One-line JSDoc on trivial getters/wrappers: `engine.ts:114,121`, `tracks.ts:45`, `sensors.ts:81`.
Most type annotations are on exported signatures and are fine.

### Symptom patches in callers instead of one fix at the source
- "Is it on the ground / below the en-route floor" is re-derived in `sensors.ts:91,128`, `controller.ts:50`, `engine.ts:192` (`z > 1`), `planner.ts:114,134,156`, `metrics.ts:302,398-408`, each with its own threshold.
- Touchdown snapping (`vel = 0`, `pos.z = 0`) is done in two tree actions (`common.ts:105-107,262-264`) although `controller.ts:109-113` already clamps at the ground.
- `engine.ts:181-183` and `engine.ts:198-207` patch state the trees should own (see above).

### File size and mixed responsibilities
- `metrics.ts` (447): event counting, field table, separation monitor, CSV export in one module.
- `profiles.ts` (381): type definitions, eight profile data blocks, spawn-mix helpers, a UI flag.
- `trees/common.ts` (278): spawning, depot lookup, mission bookkeeping, the malfunction subtree, landing.
- `simWorker.ts` (250): message loop, snapshot building, inspector projection (`selectedInfo`, `trackInfo`).
- `MapView.tsx` (373), `AnalyticsPanel.tsx` (327): layer construction and component logic together.
- `src/sim/` root mixes config, world types, scenario data, airspace, RNG, geodesy and the engine.
- `state.ts` holds both storage and the `Flag`/`Event`/`Malfunction` enums, and imports from `brain/tracks`, so `sim → brain → sim` goes both ways.
- `simWorker.ts:10-12` reaches into `sim/brain` internals; two separate imports from the same module (`:11-12`).

### Naming inconsistencies
- Spelling: identifiers use American (`behaviorTree.ts`, `BehaviorTree`) while prose and some names use British (`neighbours` `sensors.ts:82`, "behaviour", "manoeuvre").
- Same concept, several names: `sorties` / `missions` (`simWorker.ts:129` maps `missions: s.sorties`); `hostile` / `rogue`; `geofence` / `fence` / "no-fly zone"; `homeDepot` (protocol) holds a helipad or field site; `goHomePos` / `goHomeDepot` / `goHomePad`.
- The "wait on the ground, refill, go again" step is `Recharge`, `Rest`, `GoDark`, `Turnaround`, and `Recover`; "wait to launch" is `Preflight` or `Standby`.
- `battery`/`batteryWh` holds fuel for the helicopter.
- Data mismatch: `airspace.ts:39` says "FCC Butner", README says "FCI Butner".

### Dead code, scaffolding, TODOs
- Four brains that do nothing, `medical`, `sarTeam`, `inspection`, `survey`: `trees/stub.ts` plus four one-line files (`medical.ts`, `sarTeam.ts`, `inspection.ts`, `survey.ts`, each with a `TODO(later milestone)` banner) and four full profiles at `profiles.ts:159-261` (about 100 lines). Default spawn weight is 0, so they never run. `BrainKind` (`profiles.ts:15-23`) and `BRAINS` (`trees/index.ts`) carry them too.
- Profile fields nothing reads: `personality.climbVsTurnBias`, `personality.patience`, `airframe.minTurnRadius` (documented "informational for now"), `visual.icon`, `visual.trailStyle`. `sensors.meshRadio` is only read in `sensors.ts:39` to decide who receives beacons; no mesh exists.
- `orca` planner kind: `planner.ts:178`, `profiles.ts:279` (TODO), all four stub profiles.
- TODO list: `planner.ts:18,178`, `profiles.ts:279`, `stub.ts:4,13`, `medical.ts:2`, `sarTeam.ts:2`, `inspection.ts:2`, `survey.ts:2`.

## Visualization / UI

- Palette is stock Tailwind slate/sky on navy: `styles.css:2-7` (`#0b1020`, `#e2e8f0`, `#94a3b8`, `#38bdf8`), accent reused for the primary button, sliders, tab underline, delivery drone color (`profiles.ts:~285`), the sensor ring and the target line (`MapView.tsx:256,316,347`).
- Glass panels with blur and drop shadow: `styles.css:19-28` (`rgba` background, `backdrop-filter: blur(8px)`, `box-shadow`), 10 px radius. A second shadow on the sparkline tooltip (`styles.css:133`).
- Inter first in the font stack (`styles.css:8`, `MapView.tsx:137,168,193`); monospace only on the BT path (`styles.css:75`). Data readouts are in the sans face, relying on `tabular-nums`.
- Eight aircraft colors with Tailwind-ish hues (`profiles.ts:visual.color`): red, white, orange, purple, green, sky, yellow, pink. Four of the eight are for types that don't run.
- Color collisions that destroy meaning:
  - Medevac heli red (`255,70,70`) vs geofence red (`MapView.tsx:123-124`).
  - Hobbyist yellow (`250,204,21`) vs helipad yellow (`MapView.tsx:155`).
  - Medical white vs depot white (`MapView.tsx:180`) vs selection highlight.
  - Battery bar uses green/yellow/red (`InspectorPanel.tsx:34`), the same hues as unrelated markers.
- Glyphs/emoji in controls: `Controls.tsx:51` (`❚❚`, `▶`), `Controls.tsx:183` (`🎲`). No gradients, no glows, no "badge above title" found.
- Status badges `.badge.hostile/.malf/.fence` (`styles.css:86-112`) use three different tints on a translucent fill.
- Motion: only the trail fade and drone interpolation are meaningful. `.bar div { transition: width .2s }` (`styles.css:79`) is decoration.
- Contrast: muted text `#94a3b8` on the panel is fine (about 6:1). Problems are `opacity: 0.4` on disabled/off controls (`styles.css:44,96,139`), which drops text below readable contrast, and 8-11 px labels (`styles.css:132` SVG ticks at 8 px; many 10-11 px).
- Not an issue: no purple-to-blue gradients, no identical icon cards, no pulsing dots.

## Docs

README (298 lines):
- Tone is mostly direct. Heavy bold on running text (`:3,5,32-35,85,...`), a bold tagline, a "Status" blockquote (`:10-13`) in project-log voice, and `Weekend 1/2/3` language (`:10,283,286`; also `planner.ts:18`, `profiles.ts:279`) that reads as a schedule rather than a design.
- Em-dash use is light: `README.md:10,283,286` and `index.html:7`.
- No emoji, no banned buzzwords found. "Hundreds to thousands of heterogeneous drones" (`:5`) is vague.
- **Performance section (`:234-246`) is unverifiable.** It says "one core of a 2.1 GHz Xeon" (this repo lives on a Mac), has no script in the repo that produces it, and claims "about 70% of its time stepping" and "~230×/38×/28× headroom". I will not keep numbers I can't reproduce. Either commit a benchmark script and re-measure on your machine, or cut the section.
- **Factual errors against the code:**
  - `:140` says beacon packets carry `priority`. They carry `{id, pos, vel, profileId}` (`sensors.ts:111-119`).
  - `:111` "FCI Butner" vs `airspace.ts:39` "FCC Butner".
  - `:96-99` describes how other agents "will have to infer" threats. That reads as design, but it is a roadmap item and nothing infers hostility today.
- Describes things that don't exist or aren't wired: `:32-33` and the profile table imply eight drone types; four are placeholders. `:268` and `:289-298` do say "TODO"/unchecked, which is honest, but the "Composable profiles ... NEVER branches on type" section (`:55-57`) presents the profile abstraction as proven with 4 of 8 types inert.
- Claims I checked and confirmed: 1 cm geodesy (`geo.test.ts:32,50`), limit tests over 5000 steps per profile (`controller.test.ts:12-21`), altitude/speed ranges for delivery, hobbyist, heli and rogue (`profiles.ts`), 3 s launch slots, 0.5 s think-step, 5 s avoidance hold, 24-observation cap, 16 tracks, χ² gate 11.34.
- Roadmap (`:281-298`) is a checkbox list that mixes finished milestones with a wish list.
- No LICENSE file; `package.json` description is accurate.
- `deploy.yml` not audited beyond the README description.

## What I would do first (Phase 2 order)
1. Delete the stub brains and the four unused profiles; drop `BrainKind` members, `orca`, `IMPLEMENTED_BRAINS`, `meshRadio`, unused profile fields. That's the largest deletion and the biggest "reads as scaffolding" fix. **Needs your approval**, because the README roadmap lists them as planned work.
2. Extract the shared tree pieces (battery interrupt, refill step, return-to-base, touchdown) into `common.ts`, remove the per-file helpers.
3. Replace silent fallbacks with throws or counters; add an `onerror` path to the worker client.
4. Delete dead exports; split `metrics.ts`, `profiles.ts`, `common.ts`, `simWorker.ts`.
5. Rewrite comments (why, not what) and settle on one spelling and one vocabulary.
