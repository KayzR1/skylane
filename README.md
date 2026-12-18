# Skylane

Skylane simulates low-altitude drone traffic over the Research Triangle, NC with no central air traffic controller. Each aircraft senses its surroundings through noisy radar and lossy Remote ID beacons, builds its own picture of nearby traffic, and decides for itself where to go and when to get out of the way.

<!--
SCREENSHOT PLACEHOLDER. Capture one image, save it as docs/overview.png, and replace this comment with:
![Skylane overview](docs/overview.png)

How to capture it:
  npm run dev, open http://localhost:5173/?seed=42&count=800
  Let it run about 2 minutes at 5x so the traffic is spread out and the Safety tab has non-zero numbers.
  Click one delivery drone so the inspector opens (belief ghosts vs truth), and open the Safety tab of the analytics panel.
  Browser window about 1600x900, full viewport, nothing else on screen.
A second image of the inspector alone (docs/inspector.png) is useful but optional.
-->

## How it works

The simulation runs in a Web Worker at a fixed 10 Hz step. The UI thread receives position snapshots and draws them with deck.gl over a MapLibre basemap. There is no server.

### The agent loop

Every live aircraft runs the same pipeline each tick, in `src/sim/engine.ts`:

1. **Sense** (`brain/sensors.ts`). Radar returns and received beacon packets become a list of observations.
2. **Believe** (`brain/worldModel.ts`). Observations update that aircraft's own table of up to 16 tracks.
3. **Think** (`brain/behaviorTree.ts`, `brain/trees/`). A behaviour tree picks the current action and writes a waypoint and speed.
4. **Plan** (`brain/planner.ts`). The waypoint becomes a desired velocity; geofence and conflict rules adjust it.
5. **Act** (`brain/controller.ts`). A kinematic controller moves the aircraft within its acceleration, turn-rate, climb-rate and speed limits and drains the battery.

Sense, believe and think run every 5th tick (0.5 s), staggered by agent index so the work spreads across ticks. Plan and act run every tick. Beacons are broadcast on their own schedule.

Agents never read each other's state. The only way one aircraft learns about another is through its own sensors. Ground truth is kept in a few fields marked "evaluation only" that the metrics and the inspector read but the brains do not.

### How drone types differ

A type is a plain-data profile in `src/sim/profiles.ts`: airframe limits, sensor suite, which brain it runs, right-of-way priority, whether it yields, reliability, and mission parameters. The engine never branches on type; it looks up `BRAINS[profile.brain]`.

| Type | Brain | Beacon | Radar | Priority | Yields | What it does |
|---|---|---|---|---|---|---|
| Package delivery | `delivery` | 1 Hz Remote ID | 400 m | 30 | yes | Depot to dropoff to nearest depot. Depots release launches 3 s apart. |
| Hobbyist quadcopter | `hobbyist` | none | none | 10 | no | Wanders between 3 to 7 waypoints near a park at 20 to 110 m and sometimes hovers. 40% of parks sit near a no-fly zone, and about a quarter of sessions from those parks include a waypoint inside it. |
| Medevac helicopter | `heli` | none | 3 km | 100 | no | Hospital to hospital at 150 to 300 m and 60 m/s. |
| Rogue intruder | `rogue` | none | none | 0 | no | Launches from a concealed site, zig-zags toward a depot or arbitrary point, orbits it, flies back. Does not attack anything. |

Default mix: 85% delivery, 8% hobbyist, 2% helicopter, 5% rogue.

Every brain is a behaviour tree with the same shape: a `Malfunction` branch first, a battery-reserve interrupt second, then the mission. The delivery tree, for example:

```
Root (Selector)
├── Malfunction      Malfunction? → Activate → FailureMode (LostLink | Flyaway)
├── BatteryInterrupt LowBattery? → AbortMission → ReturnToDepot → Land → Recharge
└── Mission          Preflight → Takeoff → Cruise → Descend → Drop → ReturnToDepot → Land → Recharge
```

One tree instance serves all agents of a type. Per-agent progress (which child a sequence is on) lives in the agent state arrays, and the inspector shows the active path for the selected aircraft.

### Malfunctions

At takeoff the engine rolls `malfunctionRate × profile.reliability.malfunctionMult` (default 2% per flight; helicopters 0, hobbyists 2). A failure is scheduled 20 to 480 s into the flight: 60% lost link (hover 30 s, then return home and land) and 40% flyaway (drift on a random heading until the battery reserve, then land). After landing the airframe is replaced with a new one.

### Perception and tracking

- **Radar.** Every airborne aircraft within range is detected with probability `detectProb`. Position gets Gaussian noise of `posNoiseStd × sensorNoiseMult` per axis. Returns are anonymous.
- **Beacons.** An aircraft with `hasBeacon` broadcasts `{id, position, velocity, profileId}` to receivers within `beaconRange` (1 km). Each packet to each receiver is lost with probability `packetLoss` (5%) and arrives `beaconLatencySec` (0.2 s) later. The receiver advances the position to the current time.
- **Tracks.** Each track is a constant-velocity Kalman filter. Because the noise is independent per axis, the 6-state filter splits exactly into three 2-state filters (`brain/kalman.ts`). Beacons associate by broadcaster id. Radar returns associate by squared Mahalanobis distance inside a chi-squared gate (3 degrees of freedom, 99%, 11.34), assigned one to one in order of increasing distance. Unassociated returns start new tracks; when the table is full, a new contact replaces the farthest track only if it is closer. Tracks not updated for 4 s are dropped. Each think-step processes at most the 24 nearest observations.
- **Neighbour queries** use a uniform spatial hash (`spatialHash.ts`, 500 m cells) rebuilt every tick with a counting sort.

### Conflict detection and resolution

All of this is in `avoidConflicts` in `brain/planner.ts`, and only aircraft with `yieldsRightOfWay` run it (today, delivery drones).

1. For each track, skip it if its type has lower priority than mine (it should give way to me). Unidentified radar-only tracks count as higher priority.
2. Using the track's Kalman state and my own velocity, find the time of closest approach within `reactionHorizonSec` (12 s for delivery) assuming both keep constant velocity.
3. It is a conflict if the miss distance is inside `safetyMargin + 2σ` horizontally (60 m for delivery, σ from the track's covariance) and inside `max(2 × sepVertical, safetyMargin / 2)` vertically.
4. On conflict: cut horizontal speed to 40% and climb or descend at 80% of max climb rate, away from the intruder. Never descend toward the 30 m floor. The episode ends 5 s after the last predicted conflict.

Avoidance only runs above 30 m. Separately, cooperative aircraft bend their course around no-fly zones when the next 20 s of path enters one (`skirtGeofences`). No-fly zones are ellipses around RDU, the NC State Capitol and FCC Butner.

### Metrics

`src/sim/metrics.ts` observes the engine from inside the worker, reads ground truth, and never draws from the RNG. Once per simulated second it emits one row per aircraft type plus an all-traffic row; the analytics panel shows them and "Export CSV" downloads the history.

| Metric | Definition |
|---|---|
| Loss of separation (LoS) | Two aircraft above 30 m closer than 50 m horizontally and 15 m vertically. Counted once per pair episode, for each type involved. Thresholds are in `config.ts`. |
| Near miss | A pair episode inside twice both thresholds that never became a LoS. Counted when it ends. |
| Avoidances, yields | Rising edges of the avoidance rule. A yield is an avoidance aimed at higher-priority or unidentified traffic. |
| Mission completion | A mission runs from takeoff to its planned end. Malfunctions, battery aborts and depletion fail it. |
| Extra distance | Sum of (flown minus ideal) over the sum of ideal, over completed missions. Ideal is the planned straight-line route. |
| Delay | Actual mission time minus ideal time (route at cruise speed, climb and descent at max climb rate, planned dwell). |
| Geofence entries, ground impacts | Airborne entry into a no-fly zone; touchdown faster than 2 m/s or battery depletion in the air. |
| Detection latency | For aircraft without a beacon: time from first being in an observer's radar range to first being tracked by it. |
| Track error | Mean distance between believed and true position over all live tracks, sampled each second. |

## Running it

Requires Node 22.12 or newer.

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # Vitest
npm run build    # type-check and production build into dist/
```

`?seed=42&count=1000&hostile=10` reproduces a scenario (`hostile` is the rogue share in percent). Space toggles play and pause. Click an aircraft to open the inspector.

`.github/workflows/deploy.yml` runs tests and the build on every push and deploys `dist/` to GitHub Pages from `main`.

## Design decisions and tradeoffs

See [DECISIONS.md](DECISIONS.md) for the log. The short version:

- **State is struct-of-arrays.** Each attribute is a preallocated typed array indexed by agent slot, not an object per drone. This avoids per-tick allocation and lets the worker hand position buffers to the UI without copying them again. The cost is that agent code indexes arrays (`s.pos[3 * i]`) instead of reading fields.
- **One seeded RNG, consumed in agent-index order.** The same seed replays the same run, and a test checks that attaching metrics does not change it. The cost is that anything that draws from the RNG in a different order changes every later result.
- **Behaviour is data plus shared trees.** Adding a drone type means a profile and, if needed, a tree. The cost is that every tree repeats a similar shape; common pieces live in `brain/trees/common.ts`.

## Known limitations

- Conflict resolution is one rule: slow down and change altitude. It is not a coordinated method such as ORCA, and it only resolves in the vertical plane.
- Only delivery drones avoid anything. Hobbyists, helicopters and rogues never manoeuvre for others.
- Aircraft know their own position exactly. There is no GPS error and no wind.
- There is no mesh or track sharing between aircraft; each tracks only what it senses itself.
- Nothing infers that a track is hostile. Rogues are only marked hostile in the UI and metrics.
- Avoidance and separation are not assessed below 30 m, so takeoffs and landings are not deconflicted.
- Objective selection retries a fixed number of times and then uses the last sample, so a cooperative drone can occasionally pick a point near a no-fly zone.
- Metrics history is kept in memory for the whole run.
- Performance has not been measured on a fixed machine. An earlier version of this README had a timing table that could not be reproduced, so it was removed.
- Tested by unit tests only (separation on scripted encounters, controller limits, Kalman filter, sensors, determinism). The UI has no automated tests.

## What's next

- Remaining drone types: medical priority dispatch, search and rescue teams that split sectors over a mesh radio, inspection (orbit an asset), fixed-wing survey with turn-radius-limited paths.
- Priority-weighted ORCA collision avoidance.
- Mesh intent sharing and track fusion across agents.
- GPS drift and wind.
- Threat awareness: classify non-cooperative tracks from behaviour (no beacon, erratic path, loitering over a depot).
- A reproducible benchmark script and a page of agents versus milliseconds per tick.
- A live view of behaviour tree node status in the inspector.
