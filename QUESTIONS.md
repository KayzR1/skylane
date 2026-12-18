# Questions only the author can answer

Answers go into README.md (design and limitations) and DECISIONS.md.

## Algorithms and parameters
1. Why behaviour trees for the brains, instead of a state machine or utility scoring?
2. Why a Kalman filter per axis with greedy Mahalanobis association, rather than a joint filter or optimal assignment (Hungarian)?
3. Why think every 5 ticks (0.5 s)? Was it measured, or picked?
4. Where do these come from: 24 observations per step, 16 tracks per agent, 4 s track timeout, `kfAccelStd` 2 m/s^2, beacon sigma 2 m / 0.5 m/s, initial radar velocity sigma 15 m/s?
5. Why is the avoidance rule vertical plus 40% slowdown, with an 80% climb rate, a 20 m guard above the floor, and a 5 s hold? Any of these tuned against a metric?
6. Separation thresholds 50 m horizontal and 15 m vertical, and the 30 m en-route floor: from a standard (e.g. a UTM or Remote ID guidance), or picked?
7. Delivery `reactionHorizonSec` 12 s and `safetyMargin` 60 m, hobbyist and rogue 0: how were the per-type numbers chosen? Are they calibrated to real aircraft anywhere, or only plausible?
8. Why 1 km beacon range, 5% packet loss, 0.2 s latency?
9. Malfunction mix (60% lost link, 40% flyaway, 20 to 480 s after takeoff) and the 2% base rate: basis?
10. Priorities 100 / 30 / 10 / 0: is there a source for the ordering?

## Facts to confirm
11. Butner: the code says "FCC Butner", the old README said "FCI Butner". Which is right?
12. Are the no-fly ellipses (RDU 3.8 x 2.4 km, Capitol 1 x 0.9 km, Butner 1.4 x 1 km) and the helipad and depot coordinates meant as approximations? The code comment says "illustrative, not official".
13. The old README timing table said "2.1 GHz Xeon". Was that your measurement on another machine? If you want performance back, I can add a benchmark script and measure on your laptop.
14. Is a "weekend 1/2/3" history something you want shown? I removed it from code comments and the README; it was the only timeline language.

## Story for recruiters
15. What was the hardest bug you hit? (Candidates visible in history: stale snapshots after reset, deck.gl color buffer normalization, replacing TripsLayer with a local trail layer, MapLibre worker URL under Vite.)
16. What would you do differently?
17. What did you learn that you did not expect, for example about decentralized deconfliction?
18. Which result from the analytics panel surprised you, or convinced you the avoidance works?

## Visual direction (Phase 3), to confirm
19. Palette: near-black base, alert red-orange for conflict/no-fly/malfunction/hostile, green for planned path and healthy state, one colour per type (helicopter white, delivery cyan, hobbyist ochre, rogue magenta), neutral grey for depots, helipads and sensor rings. Keep?
20. Fonts are the system monospace and Helvetica/Arial, so nothing is downloaded. Do you want a bundled face (e.g. IBM Plex Mono)?
21. The basemap is still CARTO Dark Matter. An even plainer style (no place labels) would look more like a scope.
22. Screenshots: take them per the instruction in README.md.

## Kept, but you may want it gone
23. `AUDIT.md` is a record of the first pass and is now partly out of date. Delete it before showing the repo?
