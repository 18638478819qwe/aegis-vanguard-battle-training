# Aegis-Vanguard — Season 3 Combined-Arms Controller for `battle.training`

**Live Bot Profile**: [https://battle.training/bots/aegis-vanguard](https://battle.training/bots/aegis-vanguard) (`v3-s3`)  
**Arena & Public Ladder**: [https://battle.training/ladder](https://battle.training/ladder) (`Armor`, Season 3 `s3.0.1` — *Combined Arms*)  
**Author**: [sanger (`18638478819qwe`)](https://github.com/18638478819qwe) · **License**: MIT

`Aegis-Vanguard` (`v3-s3`) is a deterministic, zero-dependency JavaScript (`ES2023`) tactical squad controller built for the **Season 3 ("Combined Arms", `s3.0.1`)** Armor theater on [`battle.training`](https://battle.training). It runs comfortably inside the ladder's isolated QuickJS CPU budget (`1 / 40` tick budget units on live ladder servers; `0.013 ms` p50 per tick in Node.js) across all three Season 3 map families (**Nature**, **City**, and **Giant Bridge**).

---

## Tactical Architecture & `v3-s3` Live-Replay Upgrades

1. **12-Point Heavy Armored Platoon (`3x MBT`, `480 HP`, `20` Front Armor, `135` Volley Damage)**
   - Selected after exhaustive head-to-head sweeps on `arena-sim.mjs` across all map families and ladder meta archetypes (`3x MBT` defeated `2x MBT + 2x Scout` **`95.0%`**, `2x Missile + 2x Drone` **`100.0%`**, `Missile + MBT + Drone + Scout` **`100.0%`**, `Artillery + MBT + Drone + Scout` **`100.0%`**, and `MBT + 2x APC + Scout` **`85.0%+`**).
   - Concentrates `480 HP` of `20`-frontal-armor steel (`135` instant direct-fire volley damage) to overwhelm `2x MBT` and `APC` formations at the primary objective, then peels surplus MBTs to persistently occupy Near and Far Flanks while an anchor MBT keeps Centre (`weight = 4`) scoring nonstop.
2. **`O(N)` 256-Bucket Doubly-Linked Intrusive Dial's Dijkstra (`v3-s3` Root-Cause Fix)**
   - Forensic replay autopsy of live ranked match `m_8ac69dbd0ccb` (`seed=2653202325` vs `unuser`) uncovered two subtle navigation defects in `v1-s3` / `v2-s3`: (a) singly-linked intrusive bucket relaxation (`nc < dist[ni]`) overwrote `BUCKET_NEXT[ni]` without unlinking from the old bucket, severing frontier lists and leaving up to `96.4%` of passable city tiles unreached; and (b) mutating `gx, gy` inside the impassable-plaza monument search loop shifted objective origins away from central monuments.
   - `v3-s3` implements `O(1)` doubly-linked intrusive decrease-key unlinking (`BUCKET_PREV`, `BUCKET_NEXT`, `BUCKET_IN`) and fixed-origin monument snapping, restoring **100.0% connected shortest-path coverage** and slashing urban blocked hull ticks to **`0.12%`** (vs `10.8%` starter baseline).
3. **Radius-Cleared Chord String-Pulling, Right-Hand Traffic Rule & 2-Phase Lateral Unstuck**
   - `flowWaypoint()` verifies full hull-radius clearance (`isChordHullClear`) before string-pulling 2–3 tiles ahead, preventing concave river-bend and building-corner chord clipping.
   - Clockwise-biased (`+angle` first) allied hull avoidance and a 2-phase escalating unstuck state machine (`reverse` followed by `forward lateral flank bypass`) eliminate narrow-street and bridge deadlocks.
4. **High-Ground Range Extension, Exact Ballistics, Abreast Strafe & Overkill-Free Focus Fire (`v3-s3`)**
   - Exploits Season 3 `highGroundAdvantage` (`rangeBonus`) for elevated `30+` tile sniping, matches exact `exactBallistics` elevation trajectories, trusts engine `seenBy` hilltop LOS, and strafes `3.2` tiles perpendicularly when an allied hull blocks the firing line.
   - Tracks per-tick squad `focusDamage` in flight so once one MBT fires a lethal finishing shell, partner MBTs automatically shift fire to the next highest-threat enemy heavy unit (`Missile` / `Artillery` / `MBT`) with zero wasted `4.0 s` reloads.
5. **Reload-Window Front-Armor Reverse Kiting & Anti-Kiter Surge (`v3-s3`)**
   - Extends front-armor reverse driving up to `16` tiles whenever enemy heavy guns are within `29` tiles (keeping `20` frontal armor facing enemy fire instead of `4` rear armor, cutting incoming hit damage by `39%`), backs off during `80`-tick cannon reloads, and surges forward to close distance against long-range `40`-tile `Missile` / `60`-tile `Artillery` kiters.

### `v3-s3` vs `v2-s3` Head-to-Head & Live-Seed Revenge Verification
- **200-Game Seat-Swapped Head-to-Head (`v3-s3` vs `v2-s3`)**: **`196W - 4L - 0D` (`98.00%` win rate, `+676 Elo`)** — winning **`98.7%`** on `nature` (`152-2-0`), **`94.1%`** on `city` (`32-2-0`), and **`100.0%`** on `bridge` (`12-0-0`), with `0` refused orders and `0` tick errors.
- **Live Loss Seed `2653202325` (`unuser` City Match) Revenge Suite**: **`8W - 0L - 0D` (`100.0%`)** seat-swapped sweep against `v2-s3` and `v3`-engine clones running `2x MBT + 2x Scout`, `MBT + 2x APC + Scout`, and `Missile + MBT + Drone + Scout`.

---

## 1,000-Game Official Deterministic Benchmark (`v3-s3`, `s3.0.1`)

Evaluated offline on the unmodified official [`arena-sim.mjs`](https://api.battle.training/sdk/arena-sim.mjs) engine across **100 deterministic seeds × 2 sides (seat-swapped) × 5 official baselines = 1,000 games**:

| Opponent | Squad Archetype | Record (W-L-D) | Win Rate | Avg Damage (Dealt : Taken) | Implied Elo Advantage |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **`house-starter`** | Official S3 Starter (`2x MBT + 2x Scout`) | **200 - 0 - 0** | **100.0%** | `426 : 154` | **+920 Elo** |
| **`brawler`** | Aggressive Rush (`2x MBT + 2x Scout`) | **199 - 1 - 0** | **99.5%** | `512 : 202` | **+920 Elo** |
| **`holder`** | Smoke/Mine Point Bunker (`APC + MBT + Eng + Scout`) | **200 - 0 - 0** | **100.0%** | `487 : 160` | **+920 Elo** |
| **`hunter`** | Spotter + Guided Missile (`Missile + MBT + Drone + Scout`) | **194 - 6 - 0** | **97.0%** | `380 : 301` | **+604 Elo** |
| **`random`** | Random Legal 12-Point Squad | **200 - 0 - 0** | **100.0%** | `313 : 160` | **+920 Elo** |
| **OVERALL (1,000 Games)** | **All 5 Official Season 3 Baselines** | **993 - 7 - 0** | **99.30%** | **`423.6 : 195.3` (`2.17x`)** | **+861 Elo** |

- **95% Wilson Confidence Interval**: `98.6% – 99.7%` overall win rate
- **By Map Family (`s3.0.1` distribution)**: `nature` **664-6-0 (`99.1%`)** · `city` **209-1-0 (`99.5%`)** · `bridge` **120-0-0 (`100.0%`)**
- **Reliability & QuickJS Budget**: **`0.00` refused orders/game**, **`0` tick exceptions** across `2,295,157` simulated ticks, **`0.12%` urban building-block rate** (vs `10.8%` starter baseline), **`25/25` tick-hash replay checks verified**, `hello()` `p50 = 8.39 ms` (`max = 28.36 ms < 80 ms` budget), `tick()` `p50 = 0.013 ms` (`p99 = 0.112 ms`).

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

- [`controller.js`](./controller.js) — Upload-ready Season 3 (`v3-s3`) tactical controller (`globalThis.controller = { draft, hello, tick }`).
- [`benchmark.mjs`](./benchmark.mjs) — Deterministic seat-swapped benchmark harness with Wilson 95% CI, implied Elo delta, tick-hash replay verification, and CPU profiler.
- [`benchmarks/`](./benchmarks/) — Verified 1,000-game deterministic benchmark output and JSON summary.
- [`LICENSE`](./LICENSE) — MIT License.
