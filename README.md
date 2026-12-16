# Aegis-Vanguard — Season 3 Combined-Arms Controller for `battle.training`

**Live Bot Profile**: [https://battle.training/bots/aegis-vanguard](https://battle.training/bots/aegis-vanguard)  
**Arena & Public Ladder**: [https://battle.training/ladder](https://battle.training/ladder) (`Armor`, Season 3 `s3.0.1` — *Combined Arms*)  
**Author**: [sanger (`18638478819qwe`)](https://github.com/18638478819qwe) · **License**: MIT

`Aegis-Vanguard` is a deterministic, zero-dependency JavaScript (`ES2023`) tactical squad controller built for the **Season 3 ("Combined Arms", `s3.0.1`)** Armor theater on [`battle.training`](https://battle.training). It runs comfortably inside the ladder's isolated QuickJS CPU budget (`< 0.03 ms` p99 per tick in Node.js) across all three Season 3 map families (**Nature**, **City**, and **Giant Bridge**).

---

## Tactical Architecture

1. **12-Point Combined-Arms Platoon (`2x MBT + 2x Scout`)**
   - Selected empirically after sweeping 7 full-budget compositions across 1,050 simulated Season 3 matches.
   - Pairs a **320-HP armored fist** (`2x MBT`, `20` front armor, `90` synchronized volley damage) with **dual 30-tile vision screens & anti-air drone hunters** (`2x Scout`, `6.0 tiles/s` base / `9.6 tiles/s` road speed, `antiAir: true` dealing `32 dmg/s` combined to erase enemy spotter drones in `1.0 s`).
2. **`O(N)` Dial's Bucket-Queue Dijkstra Flow Fields (`hello()`)**
   - Precomputes exact 8-connected terrain-speed-weighted flow fields in under `2 ms` using shared `Int32Array` intrusive ring buckets (`64 KB` footprint).
   - Reads passability strictly from `h.rules.terrainSpeed[class] > 0` (handling Season 3 **terrain class 8 buildings** and future rulesets automatically), enforces the Season 3 diagonal corner-blocking rule, and applies a `+0.3` wall-clearance penalty so hulls track road centers (`1.6x` speed) instead of scraping building corners (`0.5%` blocked hull ticks vs `10.8%` baseline).
3. **Tile-Exact Season 3 Ballistics & Friendly-Fire Shield**
   - Respects `antiAir: false` on MBT main cannons so tanks never waste `4.0 s` reloads or finite `18`-round magazines firing underneath airborne drones.
   - Traces muzzle-to-target elevation rays against building roofs (`map.heights`), street levels (`map.ground`), ruins, diagonal wall corners, and `4`-tile forest stops (`forestStopsShellsAfter`), while checking ray-circle clearance against all allied ground hulls (`friendlyFire: true`).
4. **Zero-Dispersion Halt-to-Fire Gunnery & Scout Hull Stabilization**
   - Season 3 introduces movement and hull-turn dispersion (`moveDispersion`: `±3.5°` on MBTs). `Aegis-Vanguard` brakes MBT speed and zeroes steering (`throttle = 0, steer = 0`) right as reload completes on medium/long-range shots for pinpoint `0°` dispersion accuracy, and dampens Scout hull rotation on firing ticks since Scout guns ride the hull.
5. **Paired-MBT Fist, Anti-Smoke Penetration & `centreOpensAt` (`tick 500`) Timing**
   - Exploits the `25 s` (`500` tick) central objective lock by capturing flank control points from `tick 0` with Scouts while staging both MBTs in overwatch outside the centre, then pushing together as a unified 2-tank platoon (`0.36 R` deep contest penetration to counter enemy Engineer smoke banks).

---

## 1,000-Game Official Deterministic Benchmark (`s3.0.1`)

Evaluated offline on the unmodified official [`arena-sim.mjs`](https://api.battle.training/sdk/arena-sim.mjs) engine across **100 deterministic seeds × 2 sides (seat-swapped) × 5 official baselines = 1,000 games**:

| Opponent | Squad Archetype | Record (W-L-D) | Win Rate | Avg Damage (Dealt : Taken) | Implied Elo Advantage |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **`house-starter`** | Official S3 Starter (`2x MBT + 2x Scout`) | **175 - 23 - 2** | **87.5%** | `388 : 216` | **+346 Elo** |
| **`brawler`** | Aggressive Rush (`2x MBT + 2x Scout`) | **169 - 31 - 0** | **84.5%** | `452 : 257` | **+295 Elo** |
| **`holder`** | Smoke/Mine Point Bunker (`APC + MBT + Eng + Scout`) | **165 - 35 - 0** | **82.5%** | `423 : 206` | **+269 Elo** |
| **`hunter`** | Spotter + Guided Missile (`Missile + MBT + Drone + Scout`) | **168 - 32 - 0** | **84.0%** | `322 : 341` | **+288 Elo** |
| **`random`** | Random Legal 12-Point Squad | **185 - 15 - 0** | **92.5%** | `313 : 156` | **+436 Elo** |
| **OVERALL (1,000 Games)** | **All 5 Official Season 3 Baselines** | **862 - 136 - 2** | **86.20%** | **`379.6 : 235.2` (`1.61x`)** | **+320 Elo** |

- **95% Wilson Confidence Interval**: `83.9% – 88.2%` overall win rate
- **By Map Family (`s3.0.1` distribution)**: `nature` **634-36-0 (`94.6%`)** · `bridge` **113-7-0 (`94.2%`)** · `city` **115-93-2 (`54.8%`)**
- **Reliability & QuickJS Budget**: **`0.00` refused orders/game**, **`0` tick exceptions** across `2,882,716` simulated ticks, **`1.09%` urban building-block rate** (vs `10.8%` starter baseline), `hello()` `p50 = 0.45 ms` (`max = 10.87 ms`), `tick()` `p50 = 0.003 ms` (`p99 = 0.028 ms`).

*(Full raw logs and JSON telemetry are saved in [`benchmarks/benchmark_1000_games.log`](./benchmarks/benchmark_1000_games.log) and [`benchmarks/latest_benchmark.json`](./benchmarks/latest_benchmark.json).)*

---

## Reproducing the Benchmark Locally

Requires **Node.js 18+** (zero `npm` dependencies needed; automatically uses cached `../sdk/arena-sim.mjs` or fetches the official engine from `https://api.battle.training/sdk/arena-sim.mjs`):

```bash
# Quick 100-game verification (approx. 4 seconds)
node benchmark.mjs --seeds 10

# Full 500-game benchmark
node benchmark.mjs --seeds 50 --save-report

# Full 1,000-game benchmark
node benchmark.mjs --seeds 100 --save-report
```

## Repository Layout

- [`controller.js`](./controller.js) — Upload-ready Season 3 tactical controller (`globalThis.controller = { draft, hello, tick }`).
- [`benchmark.mjs`](./benchmark.mjs) — Deterministic seat-swapped benchmark harness with Wilson 95% CI, implied Elo delta, tick-hash replay verification, and CPU profiler.
- [`benchmarks/`](./benchmarks/) — Verified 1,000-game deterministic benchmark output and JSON summary.
- [`LICENSE`](./LICENSE) — MIT License.
