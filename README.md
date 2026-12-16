# Skylane

**A browser-based, real-time 3D simulation of decentralized drone traffic over the Research Triangle, NC.**

Hundreds to thousands of heterogeneous drones share low-altitude airspace with **no central controller**.
Each drone runs its own *sense → believe → decide → act* loop and acts only on what it perceives.
Everything runs client-side (simulation in a Web Worker, rendering with deck.gl over MapLibre), so the
app deploys as a static site.

> **Status: Weekend 2 — sensing, tracking, mixed traffic, analytics.** Delivery drones, hobbyists,
> crewed medevac helicopters and hostile rogue intruders share the sky. Every aircraft perceives the
> others through noisy radar and lossy Remote-ID beacons, keeps Kalman-filtered tracks, and steers by
> that *belief*, not the truth. A live analytics panel scores the airspace. See the [Roadmap](#roadmap).

![Overview: mixed traffic over the Triangle with the analytics panel](docs/screenshots/overview.png)

## Running it

Requires Node 22.12+ (Vite 8 / Vitest 5).

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Vitest)
npm run build      # type-check + production build into dist/
```

URL parameters: `?seed=42&count=1000&hostile=10` reproduce a specific scenario (`hostile` is the rogue
share in percent; the other types keep their default ratios).

Controls: **Space** play/pause · speed 1–20× · 50–2000 aircraft · seed + reset · altitude exaggeration.
- **Traffic mix** sliders for delivery, hobbyist, medevac heli and rogue (types without a brain yet are
  disabled). Changing the mix restarts the scenario with the same seed.
- **Chaos** sliders, applied live: sensor-noise multiplier, beacon packet loss, malfunction rate per flight.
- **Layer toggles:** trails, sensor rings, tracks, geofences.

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

### Hostile drones

Real airspace includes drones that break the rules on purpose. By default **5%** of the population are
*rogue intruders* (magenta, drawn larger). They have no Remote ID beacon and no mesh radio, take the
lowest priority, and never yield. Their cruise altitudes straddle the 120 m legal ceiling.

```
Root (Selector)
├── BatteryInterrupt (Sequence)   LowBattery? → Egress → Land → GoDark
└── Incursion (Sequence)          Preflight → Launch (concealed site) → Ingress (zig-zag toward a depot
                                  or arbitrary point) → Loiter (orbit it) → Egress → Land → GoDark
```

Each profile carries a ground-truth `hostile` flag that only the UI and metrics read. Other agents will
have to *infer* a threat from what they sense: no beacon, erratic track, a loiter over a depot. That
makes rogues the test case for the sensing, tracking and avoidance milestones. Rogues model airspace
intrusion only; nothing in the sim attacks anything.

## Mixed traffic

| Type | Beacon | Priority | Yields | Behaviour |
|---|---|---|---|---|
| Package delivery | 1 Hz Remote ID | 30 | yes | depot → dropoff → nearest depot; depots release launches in 3 s slots |
| Hobbyist | none | 10 | no | low (20–110 m) wander of 3–7 waypoints near a park, loiters to film; 40% of parks sit near a no-fly zone and ~25% of those sessions stray inside |
| Medevac helicopter (crewed) | none (ADS-B only) | 100 | never | hospital-to-hospital at 150–300 m and 60 m/s between Duke, UNC, WakeMed and UNC Rex; diverts on low fuel |
| Rogue intruder | none | 0 | never | concealed launch, zig-zag ingress, loiter over a depot, egress |

No-fly zones (`src/sim/airspace.ts`) are ellipses around **RDU International**, the **NC State Capitol**
and **FCI Butner**. Cooperative drones never pick objectives in them and bend their course around them.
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

### Avoidance rule

The planner stays *direct* plus one rule (`src/sim/brain/planner.ts`). For each tracked aircraft that
doesn't give way to us (higher or equal priority, or unidentified), predict the time of closest approach
within `reactionHorizonSec`. If the predicted miss distance is inside `safetyMargin + 2σ` horizontally and
close vertically, slow to 40% and climb or descend away from it. Avoidance runs above the 30 m en-route
floor; an episode ends 5 s after the last predicted conflict.

![Inspector: belief (ghosts, 2σ ellipses) vs truth](docs/screenshots/inspector.png)

## Metrics

`src/sim/metrics.ts` observes the engine from the worker. It reads ground truth, never touches the
RNG, and so never changes the run. Once per sim second it emits one row per aircraft type plus an
**All traffic** row. **Export CSV** downloads the full history: one row per second per type, columns as
below. Cumulative values count since the last reset.

| Group | Metric | Definition |
|---|---|---|
| Fleet | active / airborne | live agents; agents not on the ground |
| | by behaviour | count by the top-level BT node (`Mission`, `BatteryInterrupt`, `Malfunction`, …), shown in the Fleet tab |
| Missions | started / completed / failed | a mission runs from takeoff to its planned end; malfunctions, battery aborts and depletions fail it |
| | completion rate | completed ÷ (completed + failed) |
| | mean mission time | mean takeoff-to-end time of completed missions |
| | mean delay | mean (actual − ideal) time. Ideal = straight-line route ÷ cruise speed + 2 × cruise altitude ÷ max climb rate + planned dwell |
| Efficiency | distance, energy | flown km and Wh, all flight |
| | extra distance % | Σ(flown − ideal) ÷ Σ ideal over completed missions. Ideal is the planned straight-line route (e.g. depot → dropoff → nearest depot) |
| | Wh per mission | energy of completed missions ÷ completed |
| Safety | loss of separation | pair episodes with horizontal < 50 m **and** vertical < 15 m, both above 30 m AGL (all configurable); counted once per episode, for each type involved |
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

The **analytics panel** shows a per-type table for each group, colored by each type's map color. It also
has sparklines over the last 10 sim-minutes for LoS/minute, active aircraft and completion rate. Each
type can be toggled on or off, and hovering shows the values.

Tests: separation on scripted encounters (head-on → 1 LoS; 70 m abeam → near miss; 20 m vertical
overflight → near miss; below the floor → nothing; rejoin → 2 episodes), extra distance against an
independent sum, and determinism: the same seed gives a byte-identical metrics CSV, and attaching metrics
doesn't change the simulation.

![Analytics panel](docs/screenshots/analytics.png)

## Performance

Headless Node 22, one core of a 2.1 GHz Xeon. Default mix, engine plus metrics, after a 5-minute warm-up
so most traffic is airborne:

| Aircraft | ms / tick (10 Hz sim) | Real-time headroom |
|---:|---:|---:|
| 200 | 0.43 | ~230× |
| 1,000 | 2.60 | ~38× |
| 2,000 | 3.53 | ~28× |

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
    airspace.ts          no-fly geofences and hospital helipads
    config.ts            runtime knobs (chaos sliders, separation thresholds)
    spatialHash.ts       uniform-grid neighbour queries
    metrics.ts           analytics observer + CSV export
    brain/
      sensors.ts         SENSE   radar returns + Remote-ID beacons
      worldModel.ts      BELIEVE track table, association, ageing
      kalman.ts                  per-axis constant-velocity Kalman filter
      behaviorTree.ts    THINK   BT runtime
      trees/             one brain per type (delivery, hobbyist, heli, rogue; others TODO)
      planner.ts         PLAN    direct + geofence skirting + avoidance rule (ORCA TODO)
      controller.ts      ACT     physics with airframe limits
  worker/                simulation Web Worker + message protocol
  ui/                    MapView, Controls, Hud, InspectorPanel, AnalyticsPanel, SimClient, trails
```

## Deployment

`.github/workflows/deploy.yml` runs the tests and the build on every push. On `main` it also deploys
`dist/` to GitHub Pages, with the Vite base path set to `/<repo>/`. One-time setup: **Settings → Pages →
Source: GitHub Actions**.

## Roadmap

- [x] **Weekend 1 — Foundation:** SoA engine in a Web Worker, composable profiles, BT runtime,
  limit-respecting controller, delivery drones end-to-end, hostile rogue intruders, 3D map with trails,
  inspector, controls, CI/Pages.
- [x] **Weekend 2 — Sensing & analytics:** radar + Remote-ID sensing with noise, loss and latency;
  Kalman-filtered tracks; hobbyists, medevac helicopters, geofences, malfunctions; avoidance rule;
  live analytics with CSV export; belief-vs-truth inspector; chaos sliders.
- [ ] **Remaining drone types:** medical (urgent priority legs), search & rescue teams (sector
  assignment over mesh radio), inspection (orbit an asset), fixed-wing survey.
- [ ] **Mesh intent sharing** and track fusion across agents.
- [ ] **Priority-weighted ORCA** collision avoidance; lower-priority aircraft yield to higher priority.
- [ ] **Dubins paths** for fixed-wing aircraft that respect the minimum turn radius.
- [ ] **More chaos:** GPS drift and wind fields.
- [ ] **Brain inspector:** live BT with node statuses and planner velocity obstacles.
- [ ] **Threat awareness:** detect non-cooperative tracks, classify likely-hostile behaviour (no beacon,
  erratic path, loitering over depots), keep extra separation, and alert or hold depot operations.
- [ ] **Benchmarks page:** agents-vs-ms/tick scaling charts and metric comparisons across planners.
