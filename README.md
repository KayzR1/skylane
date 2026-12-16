# Skylane

**A browser-based, real-time 3D simulation of decentralized drone traffic over the Research Triangle, NC.**

Hundreds to thousands of heterogeneous drones share low-altitude airspace with **no central controller**.
Each drone runs its own *sense → believe → decide → act* loop and acts only on what it perceives.
Everything runs client-side (simulation in a Web Worker, rendering with deck.gl over MapLibre), so the
app deploys as a static site.

> **Status: Weekend 3 — priority-weighted ORCA, new types, experiments.** Delivery, medical and
> inspection drones, hobbyists, crewed medevac helicopters and unauthorized drones share the sky. Every
> aircraft perceives the others through noisy radar and lossy Remote-ID beacons, keeps Kalman-filtered
> tracks, and steers by that *belief*, not the truth. Cooperative aircraft avoid each other with a
> priority-weighted 3-D [ORCA](#orca-planner) planner (switchable live against the old rule). A live
> analytics panel scores the airspace and attributes every loss of separation to sensing, belief or
> planning; a headless [experiment runner](#experiment-runner) sweeps planners against chaos. See the
> [Roadmap](#roadmap).

![Overview: mixed traffic over the Triangle with the analytics panel](docs/screenshots/overview.png)

## Running it

Requires Node 22.12+ (Vite 8 / Vitest 5).

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Vitest)
npm run build      # type-check + production build into dist/
```

URL parameters: `?seed=42&count=1000&unauthorized=10` reproduce a specific scenario (`unauthorized` is that type's
share in percent; the other types keep their default ratios).

Controls: **Space** play/pause · speed 1–20× · 50–2000 aircraft · seed + reset · altitude exaggeration.
- **Planner (cooperative):** ORCA or the rules planner, applied live to every cooperative aircraft.
- **Traffic mix** sliders for delivery, medical, inspection, hobbyist, medevac heli and unauthorized (types
  without a brain yet are disabled). Changing the mix restarts the scenario with the same seed.
- **Chaos** sliders, applied live: sensor-noise multiplier, beacon packet loss, malfunction rate per flight.
- **Layer toggles:** trails, sensor rings, tracks, geofences.
- **Experiment runner…** opens the [experiment runner](#experiment-runner).

Click an aircraft to open the inspector.

## How it works

```
┌──────────── Web Worker ─────────────┐        ┌──────────── UI thread ───────────────┐
│ Engine (fixed 10 Hz step)           │ 30 Hz  │ SimClient                            │
│  for each agent:                    │ ─────► │  interpolate prev→latest snapshot    │
│   sense → believe → think* → plan   │ trans- │  per-agent trail ring buffers        │
│          → act (controller)         │ ferable│ deck.gl: Scatterplot + trail layers  │
│  *think every K ticks, staggered    │ arrays │ MapLibre basemap (CARTO, no token)   │
└─────────────────────────────────────┘        └──────────────────────────────────────┘
```

- **Struct-of-arrays state** (`src/sim/state.ts`). Every attribute is a preallocated typed array
  indexed by agent slot: position, velocity, heading, battery, behaviour-tree memory, waypoint, and so on.
  This avoids GC churn, keeps the data cache-friendly, and lets the worker send positions with one copy.
  See [Performance](#performance) for measured cost.
- **Composable profiles** (`src/sim/profiles.ts`). Each drone type is plain data: airframe limits, sensor
  suite, brain, planner, personality, priority, and mission parameters. The engine never branches on a
  type. It dispatches through `BRAINS[profile.brain]` and `PLANNERS[profile.planner]`.
- **Behaviour trees** (`src/sim/brain/behaviorTree.ts`). Sequence (with or without memory), reactive Selector,
  Condition, and Action (with an `enter` hook). One tree instance is shared by every agent of a type.
  Per-agent progress lives in the SoA arrays, and each agent's active path (e.g.
  `Root > Mission > Cruise`) can be read for the inspector.
- **Controller** (`src/sim/brain/controller.ts`). Kinematic "nose-forward" flight that strictly enforces
  max acceleration, turn rate (also capped by lateral acceleration), climb rate, and min/max speed. It
  drains the battery as `(baseW + perMpsW·v)·dt/3600` Wh. Tests check every limit over thousands of
  random commands for every airframe.
- **Geodesy** (`src/sim/geo.ts`). WGS-84 ⇄ local ENU via ECEF, with round-trip error under 1 cm within 50 km.
  The renderer uses deck.gl `METER_OFFSETS` from the same origin, so ENU buffers draw directly.
- **Determinism** (`src/sim/rng.ts`). A single seeded RNG, consumed in agent-index order, so the same
  seed replays the same scenario.

### The delivery brain

```
Root (Selector)
├── BatteryInterrupt (Sequence)   LowBattery? → ReturnToDepot → Land → Recharge
└── Mission (Sequence)            Preflight → Takeoff (60–120 m) → Cruise → Descend (15 m)
                                  → Drop (hover 3 s) → ReturnToDepot → Land → Recharge
```

Drones launch from four depots (Downtown Durham, RTP, Chapel Hill, Raleigh) and deliver to random points
within 30 km of Durham. They return to the nearest depot.

### Unauthorized drones

By default **5%** of the population are *unauthorized* drones (magenta). They are non-cooperative: no
Remote ID beacon, no mesh radio, no detect-and-avoid. They ignore the 120 m ceiling and right-of-way,
and fly an unpredictable path from a random launch point that may cross depot airspace.

```
Root (Selector)
├── BatteryInterrupt (Sequence)   LowBattery? → ReturnHome → Land → Rest
└── Flight (Sequence)             Preflight → Launch (random point) → Transit (meandering, toward a depot
                                  or arbitrary point) → Loiter (orbit it) → ReturnHome → Land → Rest
```

Other agents learn about them only through their own sensors, so they are the stress case for
perception and avoidance.

## Mixed traffic

| Type | Beacon | Priority | Yields | Behaviour |
|---|---|---|---|---|
| Medical supply | 1 Hz Remote ID | 80 | only to crewed, unknown or holding traffic | hospital pad (Duke, UNC, WakeMed, UNC Rex) → clinic 3–15 km away at 90–120 m, 28 m/s → back to its pad; raises *Delivered* at hand-over |
| Inspection | 1 Hz Remote ID | 50 | yes, except on task | depot → a powerline corridor → scans 2–5 legs of ≤ 400 m at 55 m: hover 10 s, creep along at 2 m/s → nearest depot. While scanning it broadcasts **holding position** and every planner gives it right of way |
| Package delivery | 1 Hz Remote ID | 30 | yes | depot → dropoff → nearest depot; depots release launches in 3 s slots |
| Hobbyist | none | 10 | no | low (20–110 m) wander of 3–7 waypoints near a park, loiters to film; 40% of parks sit near a no-fly zone and ~25% of those sessions stray inside |
| Medevac helicopter (crewed) | none (ADS-B only) | 100 | never | hospital-to-hospital at 150–300 m and 60 m/s between Duke, UNC, WakeMed and UNC Rex; diverts on low fuel |
| Unauthorized | none | 0 | never | random launch point, meandering transit, loiter (often over a depot), return; ignores the 120 m ceiling |

"Yields" is the planner's view: with ORCA a type never yields to lower priority, takes half the work
against equal priority, and all of it against higher-priority, unidentified or holding traffic.

Powerline corridors (illustrative shapes, `POWERLINE_SPECS` in `src/sim/airspace.ts`) run near Durham–RTP,
Chapel Hill, Cary–Apex and North Raleigh and are drawn as violet lines. No-fly zones (`src/sim/airspace.ts`)
are ellipses around **RDU International**, the **NC State Capitol** and **FCI Butner**. Cooperative drones never pick objectives in them and bend their course around them.
Entries are counted as a safety metric.

### Malfunctions

At each takeoff the engine rolls `malfunctionRate × profile.reliability.malfunctionMult` (crewed
helicopters ×0, hobbyists ×2). A failure is scheduled 20–480 s into the flight: 60% **lost link**, 40%
**flyaway**. Every brain mounts the same `Malfunction` subtree first under its root, so the failure shows
in the behaviour-tree path:

```
Malfunction (Sequence)   Malfunction? → Activate (mission aborted)
└── FailureMode (Selector)
    ├── LostLink   LostLink? → HoverInPlace (30 s) → ReturnHome → Land → Recover
    └── Flyaway    Flyaway?  → Drift (random heading until battery reserve) → Autoland → Recover
```

`Recover` waits on the ground, then the airframe is replaced by a fresh agent. The inspector can also
inject either failure into the selected aircraft.

## Perception

Agents never read each other's state. Each think-step (every 0.5 s) goes **sense → believe**:

**Sensors** (`src/sim/brain/sensors.ts`). A spatial hash (500 m cells, counting-sort rebuild every tick)
answers radius queries.
- **Radar / vision:** every airborne aircraft within the 3-D `radarRange` is detected with probability
  `detectProb`. Each axis gets Gaussian noise with σ = `posNoiseStd × sensorNoiseMult`. Returns are
  anonymous.
- **Remote-ID beacons:** each beacon-equipped aircraft broadcasts `{id, pos, vel, profileId, priority}`
  at `beaconRateHz` to receivers within `beaconRange` (1 km). Each packet to each receiver is dropped
  with probability `packetLoss`, and becomes usable `beaconLatencySec` (0.2 s) later. Receivers
  dead-reckon packets to the current time.

Observations are `{sourceId?, pos, vel?, kind, time}`. Each agent processes the 24 nearest per step.

**World model** (`src/sim/brain/worldModel.ts`, `kalman.ts`). Up to **16 tracks per agent**, each a
constant-velocity Kalman filter. With white-noise acceleration and per-axis noise the 6-D filter
factors exactly into three 2-D filters, one per ENU axis, with state $[p, v]$ and covariance $P$:

$$
\textbf{Predict:}\quad
x \leftarrow F x,\qquad
P \leftarrow F P F^\top + Q,\qquad
F = \begin{bmatrix}1 & \Delta t\\ 0 & 1\end{bmatrix},\qquad
Q = \sigma_a^2 \begin{bmatrix}\Delta t^4/4 & \Delta t^3/2\\ \Delta t^3/2 & \Delta t^2\end{bmatrix}
$$

$$
\textbf{Update:}\quad
y = z - Hx,\qquad S = HPH^\top + R,\qquad K = PH^\top S^{-1},\qquad
x \leftarrow x + Ky,\qquad P \leftarrow (I - KH)P
$$

Here $H = [1\ 0]$ for a position fix and $H = [0\ 1]$ for a beacon's velocity report.
$\sigma_a$ = `kfAccelStd` (2 m/s²). Radar uses $R = \sigma_{radar}^2$. Beacons use 2 m position and
0.5 m/s velocity σ (GNSS self-report).

- **Association.** Beacons associate by broadcaster id. A radar return associates with the track that
  minimises the squared Mahalanobis distance
  $d^2 = \sum_{axis} (z - \hat p)^2 / (P_{pp} + R)$,
  gated at the χ²(3 dof, 99%) value of 11.34. Assignment is one-to-one and greedy by increasing $d^2$,
  so two crossing targets don't collapse into one track. An unassociated return starts a new track.
  When the table is full, only a closer contact can replace the farthest track.
- **Ageing.** A track not updated for `trackTimeoutSec` (4 s) is dropped.
- **Uncertainty.** The per-axis covariance gives axis-aligned 2σ ellipses. The inspector draws them
  around ghost markers at the believed positions, with an orange line to the true position.

Tests cover KF convergence on a noisy target, timeout drop, beacon association by id, two crossing
radar targets keeping their identities, radar range in 3-D, the noise multiplier, and beacon range,
loss and latency.

## Planners

Every aircraft plans from its *own* track table: planners never read another aircraft's true state.
`PLANNERS` in `src/sim/brain/planner.ts` maps a planner id to a pipeline; a cooperative aircraft runs the
planner chosen in the UI (`config.cooperativePlanner`), others run their profile's planner. Both start
from `planDirect` (fly at the brain's speed toward its waypoint) and, for cooperative aircraft, bend
around no-fly zones.

- **`rules`** (the Weekend 2 rule). For each tracked aircraft that doesn't give way to us (higher or equal
  priority, unidentified, or holding position), predict the time of closest approach within
  `reactionHorizonSec`. If the predicted miss is inside `safetyMargin + 2σ` horizontally and close
  vertically, slow to 40% and climb or descend away from it. Runs above the 30 m en-route floor.
- **`orca`** (default). Priority-weighted 3-D ORCA, below.

Aircraft that never give way (crewed helicopters, hobbyists, unauthorized drones) skip avoidance under
either planner.

### ORCA planner

`src/sim/brain/orca.ts` follows van den Berg et al., *Reciprocal n-body collision avoidance* (2011), and
the structure of RVO2-3D, with three changes: responsibility comes from priority, the radius grows with
track uncertainty, and the result is clamped to what the airframe can reach.

![ORCA: velocity obstacle and the half-space it induces](docs/orca.svg)

**Half-space per neighbour.** For each of up to 16 tracks in the agent's world model, take the believed
relative position $p = \hat p_B - p_A$ and velocity $v = v_A - \hat v_B$ (track state dead-reckoned to
now). The velocities that collide within the horizon $\tau$ (`reactionHorizonSec`) form a cone with
apex at the origin, truncated by a sphere of radius $r/\tau$ centred at $p/\tau$. If $v$ is inside, $u$
is the vector from $v$ to the nearest point of the boundary (on the cut-off sphere or a cone side) and
$n = u/|u|$ the outward normal. Agent A then restricts itself to

$$
\mathrm{ORCA}^{\tau}_{A|B} = \{\, v' \;:\; (v' - (v_A + w\,u)) \cdot n \ge 0 \,\}.
$$

If the two already overlap, $u$ is chosen to separate them within 0.5 s instead.

**Responsibility $w$ from priority.** Classic ORCA splits the work evenly ($w = \tfrac12$). Here:

| Neighbour (as A believes it) | $w$ |
|---|---|
| same priority | ½ |
| higher priority, non-cooperative, unidentified (radar only), or holding position on task | 1 |
| lower priority | 0 (no constraint: they move for us) |

An aircraft with `yieldsRightOfWay = false` never builds constraints at all. The priority and the
holding-position flag come from the neighbour's Remote-ID beacon, so a lost beacon makes a neighbour
"unidentified" and A takes all of the work.

**Covariance inflation.** The combined radius is

$$
r = \tfrac12\,\text{safetyMargin}_A + r_B + k\,\sigma_B,
\qquad \sigma_B = \sqrt{\max(P_{xx}, P_{yy}, P_{zz})},
$$

where $r_B$ is half the neighbour's safety margin if it is identified by beacon (at least half of
`orcaUnknownRadius`), else `orcaUnknownRadius` (30 m), and $k$ = `orcaSigmaK` (2). Poorly tracked
traffic gets proportionally more room.

**Linear program.** The new velocity is the point closest to the preferred velocity inside every
half-space and the max-speed sphere: an incremental 3-D LP, expected O(n). Before solving, a small per-airframe "keep right" rotation and vertical
preference are applied to the preferred velocity so perfectly symmetric encounters (e.g. a ring of
aircraft swapping sides) don't settle into a roundabout. If the half-spaces have no common point, the
**fallback** minimises the maximum penetration $\max_i\,(v'-p_i)\cdot(-n_i)$: a 4-D LP solved as a
3-D LP on planes projected onto each violated one, which always returns a finite velocity.

**Reachable set.** The LP knows nothing about airframes, so the result is clamped, in order, to the turn
rate over one think interval, the speed band (including a fixed-wing stall floor), the climb rate,
$|\Delta v| \le$ `maxAccel`·T, and finally the altitude band (`altitudeFloor`–`altitudeCeiling`,
widened to include the brain's own target altitude) with a braking profile so it never descends faster
than it can stop. Geofence skirting runs before ORCA for cooperative aircraft.

**Tests** (`orca.test.ts`, perfect sensing so planning is tested in isolation): head-on swap and 90°
crossing with no LoS; symmetric encounter gives equal and opposite ½/½ changes; a medical drone keeps
its preferred velocity exactly while the delivery drone takes the whole manoeuvre; an infeasible LP
(boxed in on every side) returns a finite velocity within max speed; outputs never break acceleration,
turn, climb or speed limits; and **20 aircraft on a 700 m circle swapping to the antipode** finish with
zero LoS. A control case shows two non-yielding aircraft head-on do lose separation.

![Inspector: belief (ghosts, 2σ ellipses) vs truth](docs/screenshots/inspector.png)

## Metrics

`src/sim/metrics.ts` observes the engine from the worker. It reads ground truth, never touches the
RNG, and so never changes the run. Once per sim second it emits one row per aircraft type, one row per
**planner** (cooperative aircraft, whose planner is the switchable one; an aircraft counts under the
planner it ran that tick), and an **All traffic** row, so every metric is broken down both ways. A pair
event counts once in each distinct group of the two aircraft. **Export CSV** downloads the full history:
one row per second per group, columns as below. Cumulative values count since the last reset.

| Group | Metric | Definition |
|---|---|---|
| Fleet | active / airborne | live agents; agents not on the ground |
| | by behaviour | count by the top-level BT node (`Mission`, `BatteryInterrupt`, `Malfunction`, …), shown in the Fleet tab |
| Missions | started / completed / failed | a mission runs from takeoff to its planned end; malfunctions, battery aborts and depletions fail it |
| | completion rate | completed ÷ (completed + failed) |
| | mean mission time | mean takeoff-to-end time of completed missions |
| | deliveries, time to delivery | payload hand-overs (*Delivered* event: delivery drops, medical hand-overs); mean and 95th percentile (nearest rank) of takeoff → hand-over time. The medical row is the one to watch |
| | mean delay | mean (actual − ideal) time. Ideal = straight-line route ÷ cruise speed + 2 × cruise altitude ÷ max climb rate + planned dwell |
| Efficiency | distance, energy | flown km and Wh, all flight |
| | extra distance % | Σ(flown − ideal) ÷ Σ ideal over completed missions. Ideal is the planned straight-line route (e.g. depot → dropoff → nearest depot) |
| | Wh per mission | energy of completed missions ÷ completed |
| Safety | loss of separation | pair episodes with horizontal < 50 m **and** vertical < 15 m, both above 30 m AGL (all configurable); counted once per episode, for each type involved |
| | LoS attribution | when a LoS episode starts, each of the two aircraft is classified by what it believed about the other at that instant: **sensing miss** (no track of it), **belief error** (a track, but off by more than `attribBeliefErrM`, 25 m), or **planning failure** (a good track, and separation was still lost). Two attributions per LoS, each in the classified aircraft's groups |
| | near miss | pair episodes inside 2× both thresholds that never became a LoS; counted when the episode ends |
| | avoidance manoeuvres | rising edges of the avoidance rule |
| | yields given / received | avoidances aimed at higher-priority or unidentified traffic / avoidances aimed at this type |
| | geofence entries | an airborne aircraft entering a no-fly zone |
| | ground impacts | touchdown faster than 2 m/s, or battery depletion in the air |
| | malfunctions | lost-link and flyaway activations |
| Perception | detection latency | for aircraft without a beacon: mean time from first inside an observer's radar range to first tracked by that observer |
| | track position error | mean ‖belief − truth‖ over all live tracks, sampled each second |
| | beacon packet loss | packets dropped ÷ packets sent, per receiving type |
| | LoS / minute | LoS episodes over the trailing 60 s |

The **analytics panel** shows a table for each metric group with rows **by aircraft type** or **by
planner** (toggle), colored by each type's map color (planners: ORCA cyan, rules orange). It has
sparklines over the last 10 sim-minutes for LoS/minute, active aircraft and completion rate; each row
can be toggled on or off, and hovering shows the values. The **LoS cause** tab shows the attribution
split as a stacked bar per row. It is the quickest way to see whether separation is being lost because
aircraft can't see each other, see each other wrongly, or see each other fine and still don't get out
of the way.

Tests: per-planner rows match the cooperative type's rows and move when the planner is switched live;
attributions always sum to 2 × LoS; delivery mean and p95 match an independent tally; separation on
scripted encounters (head-on → 1 LoS; 70 m abeam → near miss; 20 m vertical
overflight → near miss; below the floor → nothing; rejoin → 2 episodes), extra distance against an
independent sum, and determinism: the same seed gives a byte-identical metrics CSV, and attaching metrics
doesn't change the simulation.

![Analytics panel](docs/screenshots/analytics.png)

## Experiment runner

**Experiment runner…** (bottom of the controls) opens a dialog that runs simulations headlessly in a
second Web Worker (`src/worker/experimentWorker.ts`), so the live map keeps running.

- **Inputs:** planners (rules, ORCA), number of seeds, measured duration and warm-up (sim minutes),
  aircraft count, and one chaos variable to sweep: sensor-noise multiplier, beacon packet loss, or
  aircraft count, over a comma-separated list of values. The traffic mix comes from the mix sliders,
  and the other chaos settings from the live sim.
- **Runs** every planner × value × seed combination (`src/sim/experiment.ts`) as fast as the worker can
  step, with a progress bar, ETA and cancel. Each run is fully determined by its spec and seed; a test
  checks that the same run twice gives identical results, and that stepping in chunks matches one go.
- **Results:** a table of planner × sweep value with mean ± sample sd over seeds of LoS/min, near
  misses/min, extra distance %, medical time to delivery, and the LoS-cause split pooled over seeds; a
  line chart of LoS/min against the sweep value with one line per planner and ±1 sd whiskers; and
  **Export CSV** with one row per run (planner, swept value, seed, every outcome, ms/tick).

Rates are measured after the warm-up; extra distance, completion and delivery times are cumulative over
the whole run, so use a duration longer than a typical mission (~15 min) for those.

## Results

> Placeholders: run the sweeps below in the experiment runner, export the CSVs into `docs/results/`, and
> replace each placeholder with its chart.

**LoS cause split, rules vs ORCA** (the key chart: what fails when separation is lost).
Default mix, 1,000 aircraft, 3 seeds, 10 min after a 3 min warm-up.

![Placeholder: LoS attribution by planner](docs/results/attribution.png)

**LoS/min vs sensor noise** (0.5×, 1×, 2×, 4×), default mix, 500 aircraft, 3 seeds.

![Placeholder: LoS per minute vs sensor noise](docs/results/los-vs-noise.png)

**LoS/min vs beacon packet loss** (0, 20, 50, 80%), default mix, 500 aircraft, 3 seeds.

![Placeholder: LoS per minute vs packet loss](docs/results/los-vs-loss.png)

**LoS/min vs aircraft count** (200, 500, 1,000, 2,000), default mix, 3 seeds.

![Placeholder: LoS per minute vs drone count](docs/results/los-vs-count.png)

A first sanity run (250 aircraft, 2 seeds, 3 min measured after 2 min warm-up, sensor noise 0.5–4×)
gave 3.5–5.8 LoS/min under the rules planner and 0–0.17 under ORCA; under the rules planner 86–99% of
the attributions were planning failures (good tracks, no effective manoeuvre), with belief errors
rising to 14% at 4× noise.

## Performance

Headless Node 22, one core of a 2.1 GHz Xeon. Default mix, engine plus metrics, after a 5-minute warm-up
so most traffic is airborne, averaged over 1,500 ticks:

| Aircraft | ms / tick, ORCA (default) | ms / tick, rules | Real-time headroom (ORCA) |
|---:|---:|---:|---:|
| 200 | 0.54 | 0.48 | ~185× |
| 1,000 | 2.98 | 2.45 | ~34× |
| 2,000 | 4.09 | 3.46 | ~24× |

ORCA costs roughly 10–20% more than the rule: building the half-spaces is cheap, and the LP only runs
when the preferred velocity violates one, which is rare in open airspace.

At 20× speed with 2,000 aircraft the worker spends about 70% of its time stepping. The HUD shows the live
figure.

## Project layout

```
src/
  sim/
    engine.ts            fixed-timestep loop, tick orchestration
    state.ts             struct-of-arrays agent storage
    profiles.ts          all drone type configs as plain data
    geo.ts               lat/lon/alt <-> local ENU metres
    rng.ts               seeded deterministic RNG
    scenario.ts          depots for the Research Triangle
    airspace.ts          no-fly geofences, hospital helipads, powerline corridors
    config.ts            runtime knobs (chaos sliders, separation thresholds)
    spatialHash.ts       uniform-grid neighbour queries
    metrics.ts           analytics observer (per type, per planner), LoS attribution, CSV export
    experiment.ts        headless planner × sweep × seed runs, aggregation, CSV
    brain/
      sensors.ts         SENSE   radar returns + Remote-ID beacons
      worldModel.ts      BELIEVE track table, association, ageing
      kalman.ts                  per-axis constant-velocity Kalman filter
      behaviorTree.ts    THINK   BT runtime
      trees/             one brain per type (delivery, medical, inspection, hobbyist, heli,
                         unauthorized; SAR and survey TODO)
      planner.ts         PLAN    planner registry: direct + geofence skirting + rules | ORCA
      orca.ts                    priority-weighted 3-D ORCA, LP + fallback, reachable-set clamp
      controller.ts      ACT     physics with airframe limits
  worker/                simulation worker, experiment worker, message protocol
  ui/                    MapView, Controls, Hud, InspectorPanel, AnalyticsPanel, ExperimentPanel,
                         SimClient, trails, legend
```

## Deployment

`.github/workflows/deploy.yml` runs the tests and the build on every push. On `main` it also deploys
`dist/` to GitHub Pages, with the Vite base path set to `/<repo>/`. One-time setup: **Settings → Pages →
Source: GitHub Actions**.

## Roadmap

- [x] **Weekend 1 — Foundation:** SoA engine in a Web Worker, composable profiles, BT runtime,
  limit-respecting controller, delivery drones end-to-end, unauthorized drones, 3D map with trails,
  inspector, controls, CI/Pages.
- [x] **Weekend 2 — Sensing & analytics:** radar + Remote-ID sensing with noise, loss and latency;
  Kalman-filtered tracks; hobbyists, medevac helicopters, geofences, malfunctions; avoidance rule;
  live analytics with CSV export; belief-vs-truth inspector; chaos sliders.
- [x] **Weekend 3 — ORCA & experiments:** priority-weighted 3-D ORCA with covariance inflation and
  reachable-set clamping, switchable live; medical and inspection drones; per-planner metrics, LoS
  attribution, time to delivery; headless experiment runner with sweeps, charts and CSV.
- [ ] **Remaining drone types:** search & rescue teams (sector assignment over mesh radio), fixed-wing
  survey.
- [ ] **Mesh intent sharing** and track fusion across agents.
- [ ] **Dubins paths** for fixed-wing aircraft that respect the minimum turn radius.
- [ ] **More chaos:** GPS drift and wind fields.
- [ ] **Brain inspector:** live BT with node statuses and planner velocity obstacles.
- [ ] **Non-cooperative awareness:** flag tracks with no beacon and erratic paths, keep extra separation,
  and hold depot launches when one is nearby.
- [ ] **Benchmarks page:** agents-vs-ms/tick scaling charts (planner comparisons now live in the
  experiment runner).
