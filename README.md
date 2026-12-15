# Skylane

**A browser-based, real-time 3D simulation of decentralized drone traffic over the Research Triangle, NC.**

Hundreds to thousands of heterogeneous drones share low-altitude airspace with **no central controller**.
Each drone runs its own *sense → believe → decide → act* loop and acts only on what it perceives.
Everything runs client-side (simulation in a Web Worker, rendering with deck.gl over MapLibre), so the
app deploys as a static site.

> **Status: Weekend 1 — foundation.** The architecture is built for the full vision; one drone type
> (package delivery) is implemented end-to-end, plus **hostile rogue intruders** that share the airspace.
> See the [Roadmap](#roadmap).

## Running it

Requires Node 22.12+ (Vite 8 / Vitest 5).

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Vitest)
npm run build      # type-check + production build into dist/
```

URL parameters: `?seed=42&count=1000&hostile=10` reproduce a specific scenario (`hostile` is a percentage).
Controls: **Space** play/pause · speed 1–20× · 50–2000 drones · hostile share 0–30% · seed + reset ·
altitude exaggeration.
Click a drone to open the inspector.

## How it works

```
┌──────────── Web Worker ─────────────┐        ┌──────────── UI thread ───────────────┐
│ Engine (fixed 10 Hz step)           │ 30 Hz  │ SimClient                            │
│  for each agent:                    │ ─────► │  interpolate prev→latest snapshot    │
│   sense → believe → think* → plan   │ trans- │  per-agent trail ring buffers        │
│          → act (controller)         │ ferable│ deck.gl: Scatterplot + Trips layers  │
│  *think every K ticks, staggered    │ arrays │ MapLibre basemap (CARTO, no token)   │
└─────────────────────────────────────┘        └──────────────────────────────────────┘
```

- **Struct-of-arrays state** (`src/sim/state.ts`). Every attribute is a preallocated typed array
  indexed by agent slot: position, velocity, heading, battery, behaviour-tree memory, waypoint, and so on.
  This avoids GC churn, keeps the data cache-friendly, and lets the worker send positions with one copy.
  Measured cost is about 0.7 ms per tick for 1,000 agents in Node.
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
    brain/
      sensors.ts         SENSE   (stub: perfect own-state)
      worldModel.ts      BELIEVE (stub: pass-through)
      behaviorTree.ts    THINK   BT runtime
      trees/             one brain per drone type (delivery real; others TODO)
      planner.ts         PLAN    (direct; ORCA TODO)
      controller.ts      ACT     physics with airframe limits
  worker/                simulation Web Worker + message protocol
  ui/                    MapView, Controls, Hud, InspectorPanel, SimClient, trails
```

## Deployment

`.github/workflows/deploy.yml` runs the tests and the build on every push. On `main` it also deploys
`dist/` to GitHub Pages, with the Vite base path set to `/<repo>/`. One-time setup: **Settings → Pages →
Source: GitHub Actions**.

## Roadmap

- [x] **Weekend 1 — Foundation:** SoA engine in a Web Worker, composable profiles, BT runtime,
  limit-respecting controller, delivery drones end-to-end, hostile rogue intruders, 3D map with trails,
  inspector, controls, CI/Pages.
- [ ] **All seven drone types:** medical (urgent priority legs), search & rescue teams (sector
  assignment over mesh radio), inspection (orbit an asset), fixed-wing survey, non-cooperative hobbyists,
  and crewed air-ambulance helicopters.
- [ ] **Realistic sensing:** radar detections with range, noise and detection probability; Remote-ID
  beacons; mesh intent sharing.
- [ ] **Belief state:** a Kalman-filtered track per neighbour, plus track ageing and fusion.
- [ ] **Priority-weighted ORCA** collision avoidance; lower-priority aircraft yield to higher priority.
- [ ] **Dubins paths** for fixed-wing aircraft that respect the minimum turn radius.
- [ ] **Chaos sliders:** sensor noise, packet loss, GPS drift, and wind fields.
- [ ] **Brain inspector:** live BT with node statuses, tracked neighbours, and planner velocity obstacles.
- [ ] **Threat awareness:** detect non-cooperative tracks, classify likely-hostile behaviour (no beacon,
  erratic path, loitering over depots), keep extra separation, and alert or hold depot operations.
- [ ] **Metrics & benchmarks:** separation violations, near-misses, delivery latency, energy, and
  agents-vs-ms/tick scaling charts.
