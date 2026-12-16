# Aegis-Vanguard — Season 3 Combined-Arms Controller for `battle.training`

**Live Bot Profile**: [https://battle.training/bots/aegis-vanguard](https://battle.training/bots/aegis-vanguard) (`v2-s3`)  
**Arena & Public Ladder**: [https://battle.training/ladder](https://battle.training/ladder) (`Armor`, Season 3 `s3.0.1` — *Combined Arms*)  
**Author**: [sanger (`18638478819qwe`)](https://github.com/18638478819qwe) · **License**: MIT

`Aegis-Vanguard` (`v2-s3`) is a deterministic, zero-dependency JavaScript (`ES2023`) tactical squad controller built for the **Season 3 ("Combined Arms", `s3.0.1`)** Armor theater on [`battle.training`](https://battle.training). It runs comfortably inside the ladder's isolated QuickJS CPU budget (`1 / 40` tick budget units on live ladder servers; `0.013 ms` p50 per tick in Node.js) across all three Season 3 map families (**Nature**, **City**, and **Giant Bridge**).

---

## Tactical Architecture & `v2-s3` Live-Replay Upgrades

1. **12-Point Combined-Arms Platoon (`2x MBT + 2x Scout`)**
   - Selected empirically after sweeping 7 full-budget compositions across 1,050 simulated Season 3 matches.
   - Pairs a **320-HP armored fist** (`2x MBT`, `20` front armor, `90` synchronized volley damage) with **dual 30-tile vision screens & anti-air drone hunters** (`2x Scout`, `6.0 tiles/s` base / `9.6 tiles/s` road speed, `antiAir: true` dealing `32 dmg/s` combined to erase enemy spotter drones in `1.0 s`).
2. **`O(N)` Dial's Bucket-Queue Dijkstra + Radius-Cleared Chord String-Pulling (`v2-s3`)**
   - Precomputes exact 8-connected terrain-speed-weighted flow fields in under `1 ms` using shared `Int32Array` intrusive ring buckets (`64 KB` footprint), enforcing a `+0.6` orthogonal / `+0.2` diagonal wall- and river-clearance margin.
   - `flowWaypoint()` verifies full hull-radius clearance (`isChordHullClear`) before string-pulling 2–3 tiles ahead, eliminating concave river-bend and building-corner chord clipping (`0.58%` urban blocked hull ticks vs `10.8%` starter baseline).
3. **Right-Hand Traffic Steering & Multi-Phase Lateral Unstuck (`v2-s3`)**
   - Precomputed `4096`-angle trig tables drive clockwise-biased (`+angle` first) allied hull avoidance so oncoming friendly vehicles pass each other cleanly in narrow streets and bridge approaches instead of deadlocking.
   - 2-phase escalating unstuck state machine (`reverse` followed by `forward lateral flank bypass`) prevents reverse-and-re-enter oscillation loops on tight urban corners.
4. **Engine `seenBy` Hilltop LOS Fast-Path, Abreast Firing-Lane Strafe & Heavy-DPS Priority (`v2-s3`)**
   - Trusts exact engine `seenBy` elevation sightlines across convex hill crests (while still enforcing class-8 building roofs, `4`-tile forest stops, and `friendlyFire: true` allied hull ray-circle checks), and snaps wall-clipped lead aims back to hull center.
   - When an allied tank blocks the firing line, the trailing MBT automatically strafes `3.2` tiles perpendicularly to form a 2-gun abreast firing line.
   - Target priority focuses lethal 1-volley finishers (`+620`) first, then enemy heavy DPS (`MBT` / `Missile` / `Artillery`, `+265`) ahead of high-HP `APC` sponges, while Scouts prioritize airborne spotter `Drone`s (`+520`).
5. **Map-Family Adaptive Objective Doctrine (`v2-s3`)**
   - **City Street Grids**: Distributes MBTs and Scouts across all active plazas with persistent in-circle hold hysteresis (since objectives only score while at least one unit stands inside the capture radius), preventing 2-tank alley jams and plaza yo-yoing.
   - **Nature & Giant Bridge**: Assigns Scouts to Near and Far Flanks outside `16.2`-tile enemy MBT killzones while pairing both MBTs on the primary/centre objective (peeling MBT #2 to clear unheld flanks once Centre is locked down).

### `v2-s3` vs `v1-s3` Head-to-Head Verification
Across **200 deterministic seat-swapped games** (`100` seeds × `2` sides on `s3.0.1`), `v2-s3` defeated `v1-s3` **`149W - 50L - 1D` (`74.50%` win rate, `+189 Elo`)**—winning `74.7%` on `nature` (`115-39-0`), `67.6%` on `city` (`23-10-1`), and `91.7%` on `bridge` (`11-1-0`), while cutting total blocked ticks by **`41.7%`** (`185.7` vs `318.3` per game) and winning **`75.0%` (`9W - 3L`)** on the exact 6 seeds from `v1-s3`'s early live ladder losses.

---

## 1,000-Game Official Deterministic Benchmark (`v2-s3`, `s3.0.1`)

Evaluated offline on the unmodified official [`arena-sim.mjs`](https://api.battle.training/sdk/arena-sim.mjs) engine across **100 deterministic seeds × 2 sides (seat-swapped) × 5 official baselines = 1,000 games**:

| Opponent | Squad Archetype | Record (W-L-D) | Win Rate | Avg Damage (Dealt : Taken) | Implied Elo Advantage |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **`house-starter`** | Official S3 Starter (`2x MBT + 2x Scout`) | **185 - 12 - 3** | **92.5%** | `411 : 196` | **+456 Elo** |
| **`brawler`** | Aggressive Rush (`2x MBT + 2x Scout`) | **175 - 25 - 0** | **87.5%** | `479 : 225` | **+338 Elo** |
| **`holder`** | Smoke/Mine Point Bunker (`APC + MBT + Eng + Scout`) | **164 - 36 - 0** | **82.0%** | `436 : 171` | **+263 Elo** |
| **`hunter`** | Spotter + Guided Missile (`Missile + MBT + Drone + Scout`) | **166 - 34 - 0** | **83.0%** | `339 : 334` | **+275 Elo** |
| **`random`** | Random Legal 12-Point Squad | **193 - 7 - 0** | **96.5%** | `322 : 144` | **+576 Elo** |
| **OVERALL (1,000 Games)** | **All 5 Official Season 3 Baselines** | **883 - 114 - 3** | **88.30%** | **`397.3 : 214.0` (`1.86x`)** | **+354 Elo** |

- **95% Wilson Confidence Interval**: `86.2% – 90.1%` overall win rate
- **By Map Family (`s3.0.1` distribution)**: `nature` **640-30-0 (`95.5%`)** · `bridge` **111-9-0 (`92.5%`)** · `city` **132-75-3 (`62.9%`)**
- **Reliability & QuickJS Budget**: **`0.00` refused orders/game**, **`0` tick exceptions** across `2,607,490` simulated ticks, **`0.58%` urban building-block rate** (vs `10.8%` starter baseline), **`25/25` tick-hash replay checks verified**, `hello()` `p50 = 0.87 ms` (`max = 17.12 ms < 80 ms` budget), `tick()` `p50 = 0.013 ms` (`p99 = 0.113 ms`).

*(Full raw logs and JSON telemetry are saved in [`benchmarks/benchmark_1000_games.log`](./benchmarks/benchmark_1000_games.log) and [`benchmarks/latest_benchmark.json`](./benchmarks/latest_benchmark.json).)*

---

## Reproducing the Benchmark Locally

Requires **Node.js 18+** (zero `npm` dependencies needed; automatically uses cached `../sdk/arena-sim.mjs` or fetches the official engine from `https://api.battle.training/sdk/arena-sim.mjs`):

```bash
# Quick 100-game verification (approx. 5 seconds)
node benchmark.mjs --seeds 10

# Full 500-game benchmark
node benchmark.mjs --seeds 50 --save-report

# Full 1,000-game benchmark
node benchmark.mjs --seeds 100 --save-report
```

## Repository Layout

- [`controller.js`](./controller.js) — Upload-ready Season 3 (`v2-s3`) tactical controller (`globalThis.controller = { draft, hello, tick }`).
- [`benchmark.mjs`](./benchmark.mjs) — Deterministic seat-swapped benchmark harness with Wilson 95% CI, implied Elo delta, tick-hash replay verification, and CPU profiler.
- [`benchmarks/`](./benchmarks/) — Verified 1,000-game deterministic benchmark output and JSON summary.
- [`LICENSE`](./LICENSE) — MIT License.
