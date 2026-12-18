# Decisions

Each entry says what the code does and where. Where the code does not say why, the reason is left for the author to fill in (see QUESTIONS.md) rather than guessed.

## Simulation runs in a Web Worker at a fixed 10 Hz step
`src/worker/simWorker.ts`, `src/sim/engine.ts`. The worker advances however many 0.1 s steps the elapsed wall time times the speed setting calls for, capped at 60 per frame; past the cap it drops the backlog. It posts a snapshot about every 33 ms with the position buffers transferred, not cloned. The UI interpolates between snapshots.

## Agent state is struct-of-arrays
`src/sim/state.ts`. One typed array per attribute, preallocated to capacity (2000). The file's header comment gives the reasons: contiguous memory, no GC churn, and a single copy to hand positions to the renderer.

## Think runs every 5th tick, staggered by agent index
`engine.ts`. `(tick + i) % thinkEvery === 0`. Sense, believe and think are the slow-changing part, so plan and act run every tick and the rest every 0.5 s. The engine comment says the stagger spreads the load evenly. Why 5 specifically: open question.

## Drone types are data; the engine does not branch on type
`src/sim/profiles.ts`, `brain/trees/index.ts`. A profile holds airframe, sensors, brain id, priority, yield flag, reliability and mission numbers. Behaviour is chosen through `BRAINS[profile.brain]`. Adding a type is a profile plus, if needed, a tree.

## One behaviour tree instance per type, per-agent memory in the state arrays
`brain/behaviorTree.ts`. Node memory is a small byte block per agent (`BT_MEM_SLOTS = 32`), and the tree throws at build time if it needs more. Selectors are reactive: a higher-priority child re-evaluates every think-step and halts lower branches.

## Every brain mounts the same malfunction subtree first
`brain/trees/malfunction.ts`. Failure modes are scheduled by the engine at takeoff and carried out by the tree, so they show up in the inspector's behaviour-tree path.

## Agents see the world only through sensors
`brain/sensors.ts`, `brain/worldModel.ts`. Radar gives anonymous noisy positions; beacons give identity, velocity and profile but can be lost or delayed. Fields that carry ground truth (`truthSlot`, `avoidTruth`) are marked evaluation-only.

## Tracking uses per-axis constant-velocity Kalman filters
`brain/kalman.ts`. With independent per-axis noise the 6-state filter factors into three 2-state filters, which the header comment gives as the reason (cheaper, and per-axis covariance for drawing uncertainty). Radar association is greedy one-to-one on Mahalanobis distance with a 99% chi-squared gate. Greedy rather than optimal assignment: open question.

## Each agent processes only its 24 nearest observations and keeps 16 tracks
`worldModel.ts`. The comment frames this as how a detect-and-avoid unit behaves and as a cost bound in dense airspace. The values 24 and 16: open question.

## Conflict avoidance is a single rule in the planner
`brain/planner.ts`. Constant-velocity closest-point-of-approach against each track, with the margin widened by 2σ of the track's uncertainty, resolved by slowing to 40% and moving vertically. Lower-priority tracks are ignored because they are expected to give way. The rule is a stand-in; a coordinated method is on the roadmap.

## Loss of separation is judged from ground truth, outside the agents
`src/sim/separation.ts`, `metrics.ts`. Pair episodes with a 2x margin for near misses, checked every 2 ticks. The 50 m / 15 m thresholds and the 30 m floor are runtime config. Why those values: open question.

## Metrics never touch the RNG
`metrics.ts`. A test checks the run is identical with and without metrics attached.

## A single seeded RNG consumed in agent order
`src/sim/rng.ts` (mulberry32). Reproducibility comes from the seed and the fixed iteration order. Changing the order or number of draws changes later results.

## Local ENU frame via ECEF
`src/sim/geo.ts`. Positions are metres east/north/up from downtown Durham. The header comment says the full geodetic round trip was chosen over an equirectangular approximation so the frame adds no error. The renderer reads the same metre buffers with deck.gl `METER_OFFSETS`.

## Neighbour queries use a counting-sort spatial hash
`src/sim/spatialHash.ts`. Rebuilt every tick with no allocation; 500 m cells.

## Only four drone types exist
Medical, search and rescue, inspection and survey had profiles and placeholder brains that never ran. They were deleted, along with the fields only they used, rather than kept as scaffolding. They remain on the roadmap in the README.
