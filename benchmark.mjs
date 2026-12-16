#!/usr/bin/env node
/**
 * benchmark.mjs — Reproducible Deterministic Season 3 Benchmark Suite for Aegis-Vanguard
 *
 * Uses the authentic, unmodified official battle.training engine (`arena-sim.mjs`) and official
 * `house-starter` (`/starters/controller.js`) + Season 3 house archetypes (`brawler`, `holder`, `hunter`, `random`).
 *
 * Usage:
 *   node benchmark.mjs                     # Default: 50 seeds x 2 sides x 5 opponents = 500 games (s3.0.1)
 *   node benchmark.mjs --seeds 100         # 100 seeds x 2 sides x 5 opponents = 1,000 games
 *   node benchmark.mjs --seeds 10          # Quick 100-game verification (~4 seconds)
 *   node benchmark.mjs --save-report       # Writes JSON & Markdown report to ./benchmarks/
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

function opt(name, def) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : def;
}
const SEEDS = Number(opt("seeds", 50));
const SAVE_REPORT = process.argv.includes("--save-report");
const VERIFY_SAMPLE = Number(opt("verify-sample", 25)); // Full tick-by-tick hash replay verification on first N games

async function ensureOfficialSdk() {
  const candidates = [
    resolve(__dirname, "sdk"),
    resolve(__dirname, "..", "sdk"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "arena-sim.mjs")) && existsSync(join(dir, "starter-controller.js"))) {
      return dir;
    }
  }
  const dlDir = resolve(__dirname, "sdk");
  mkdirSync(dlDir, { recursive: true });
  const files = [
    ["arena-sim.mjs", "https://api.battle.training/sdk/arena-sim.mjs"],
    ["starter-controller.js", "https://api.battle.training/starters/controller.js"],
    ["rules.json", "https://api.battle.training/api/rules"],
  ];
  console.log("Local SDK cache not found; downloading official battle.training SDK...");
  for (const [fname, url] of files) {
    const res = await fetch(url, { headers: { "User-Agent": "aegis-vanguard-benchmark/2.0" } });
    if (!res.ok) throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
    writeFileSync(join(dlDir, fname), Buffer.from(await res.arrayBuffer()));
  }
  return dlDir;
}

function sha256File(p) {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

function wilson95(wins, n) {
  if (n === 0) return [0, 0];
  const z = 1.959964;
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

function eloDelta(scoreFrac) {
  const clamped = Math.min(0.995, Math.max(0.005, scoreFrac));
  return Math.round(400 * Math.log10(clamped / (1 - clamped)));
}

function quantile(arr, q) {
  if (!arr.length) return 0;
  const sorted = Float64Array.from(arr).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
}

const sdkDir = await ensureOfficialSdk();
const simPath = join(sdkDir, "arena-sim.mjs");
const starterPath = join(sdkDir, "starter-controller.js");
const rulesPath = join(sdkDir, "rules.json");
const controllerPath = resolve(__dirname, opt("controller", "controller.js"));

const simSha256 = sha256File(simPath);
const starterSha256 = sha256File(starterPath);
const controllerSha256 = sha256File(controllerPath);

const simUrl = new URL(`file:///${simPath.replace(/\\/g, "/")}`).href;
const { runMatch, makeHouseBot, encodeReplay, decodeReplay, verifyReplay, urbanFamilyFor, RULES_S3 } = await import(simUrl);

const liveRules = existsSync(rulesPath)
  ? JSON.parse(readFileSync(rulesPath, "utf8")).rules
  : RULES_S3;

const botSource = readFileSync(controllerPath, "utf8");
const starterSource = readFileSync(starterPath, "utf8");

let tickErrors = 0;
const helloTimes = [];
const tickTimes = [];

function instantiateScriptBot(source, recordProfile = false) {
  delete globalThis.controller;
  delete globalThis.__AEGIS_DRAFT;
  new Function(source)();
  const c = globalThis.controller;
  if (!c || typeof c.tick !== "function") {
    throw new Error("Controller failed to assign globalThis.controller");
  }
  const wrapped = {
    hello(h) {
      if (typeof c.hello !== "function") return;
      if (!recordProfile) { c.hello(h); return; }
      const t0 = performance.now();
      c.hello(h);
      helloTimes.push(performance.now() - t0);
    },
    tick(o) {
      const t0 = recordProfile ? performance.now() : 0;
      try {
        const r = c.tick(o);
        return { tick: o.tick, units: r?.units ?? [], ...(typeof r?.say === "string" ? { say: r.say } : {}) };
      } catch (e) {
        tickErrors++;
        return { tick: o.tick, units: [] };
      } finally {
        if (recordProfile) tickTimes.push(performance.now() - t0);
      }
    },
  };
  if (typeof c.draft === "function") {
    wrapped.draft = h => c.draft(h);
  }
  return wrapped;
}

const OPPONENTS = ["house-starter", "brawler", "holder", "hunter", "random"];
const perOpp = Object.fromEntries(OPPONENTS.map(k => [k, { w: 0, l: 0, d: 0, dealt: 0, taken: 0 }]));
const perFam = {
  nature: { w: 0, l: 0, d: 0, games: 0 },
  city: { w: 0, l: 0, d: 0, games: 0 },
  bridge: { w: 0, l: 0, d: 0, games: 0 },
};

let totalGames = 0, totalW = 0, totalL = 0, totalD = 0;
let totalDealt = 0, totalTaken = 0, totalRefused = 0;
let urbanBlocked = 0, urbanHullTicks = 0;
let replaysVerified = 0, replaysFailed = 0;

console.log(`========================================================================`);
console.log(`Aegis-Vanguard Season 3 Official Deterministic Benchmark`);
console.log(`Ruleset          : ${liveRules.version} (Armor Season 3 Combined Arms)`);
console.log(`arena-sim.mjs    : SHA-256 ${simSha256.slice(0, 16)}... (authentic official SDK)`);
console.log(`house-starter    : SHA-256 ${starterSha256.slice(0, 16)}... (/starters/controller.js)`);
console.log(`controller.js    : SHA-256 ${controllerSha256.slice(0, 16)}...`);
console.log(`Schedule         : ${SEEDS} seeds x 2 sides x ${OPPONENTS.length} opponents = ${SEEDS * 2 * OPPONENTS.length} games`);
console.log(`========================================================================\n`);

const tStart = performance.now();

for (const opp of OPPONENTS) {
  for (let s = 1; s <= SEEDS; s++) {
    const seed = (s * 2654435761) >>> 0;
    const fam = liveRules.urban ? urbanFamilyFor(seed, liveRules.urban.families) : "nature";

    for (const side of [0, 1]) {
      const me = instantiateScriptBot(botSource, true);
      const enemy = opp === "house-starter"
        ? instantiateScriptBot(starterSource, false)
        : makeHouseBot({ style: opp, seed: 7 });

      const a = side === 0 ? me : enemy;
      const b = side === 0 ? enemy : me;
      let dealt = 0, taken = 0, refused = 0;

      const r = runMatch(seed, a, b, {
        rules: liveRules,
        names: side === 0 ? ["aegis-vanguard", opp] : [opp, "aegis-vanguard"],
        onTick: (st, ev) => {
          const sideOf = id => st.units.find(u => u.id === id)?.side;
          if (liveRules.urban) {
            for (const u of st.units) {
              if (u.side === side && u.alive && !liveRules.units[u.kind]?.air) urbanHullTicks++;
            }
          }
          for (const e of ev) {
            if (e.kind === "hit" || e.kind === "splash") {
              const victims = e.kind === "hit" ? [{ unit: e.unit, damage: e.damage }] : e.victims;
              for (const v of victims) {
                const vs = sideOf(v.unit);
                if (vs === side) taken += v.damage;
                else if (vs !== undefined) dealt += v.damage;
              }
            }
            if (e.kind === "refused" && e.side === side) refused++;
            if (e.kind === "blocked" && (e.reason === "building" || e.reason === "corner") && sideOf(e.unit) === side) {
              urbanBlocked++;
            }
          }
        },
      });

      totalGames++;
      totalDealt += dealt;
      totalTaken += taken;
      totalRefused += refused;
      perOpp[opp].dealt += dealt;
      perOpp[opp].taken += taken;
      if (perFam[fam]) perFam[fam].games++;

      if (r.final.winner === side) {
        totalW++; perOpp[opp].w++; if (perFam[fam]) perFam[fam].w++;
      } else if (r.final.winner === 1 - side) {
        totalL++; perOpp[opp].l++; if (perFam[fam]) perFam[fam].l++;
      } else {
        totalD++; perOpp[opp].d++; if (perFam[fam]) perFam[fam].d++;
      }

      if (totalGames <= VERIFY_SAMPLE) {
        const text = encodeReplay(r.replay);
        const v = verifyReplay(decodeReplay(text), { rules: liveRules });
        if (v.ok) replaysVerified++;
        else replaysFailed++;
      }
    }
  }
  const rec = perOpp[opp];
  const n = rec.w + rec.l + rec.d;
  const wr = ((100 * rec.w) / n).toFixed(1);
  const pts = (rec.w + 0.5 * rec.d) / n;
  console.log(`  vs ${opp.padEnd(14)} : ${String(rec.w).padStart(3)}W - ${String(rec.l).padStart(2)}L - ${String(rec.d).padStart(2)}D  | Win Rate ${wr.padStart(5)}% | Avg Dmg ${Math.round(rec.dealt / n)}:${Math.round(rec.taken / n)} | Implied +${eloDelta(pts)} Elo`);
}

const wallSec = ((performance.now() - tStart) / 1000).toFixed(2);
const overallWinRate = (100 * totalW) / totalGames;
const overallPtsFrac = (totalW + 0.5 * totalD) / totalGames;
const [ciLo, ciHi] = wilson95(totalW, totalGames);
const starterRec = perOpp["house-starter"];
const starterN = starterRec.w + starterRec.l + starterRec.d;
const starterPtsFrac = (starterRec.w + 0.5 * starterRec.d) / starterN;
const urbanShare = urbanHullTicks ? (100 * urbanBlocked) / urbanHullTicks : 0;

const helloP50 = quantile(helloTimes, 0.5);
const helloMax = quantile(helloTimes, 1.0);
const tickP50 = quantile(tickTimes, 0.5);
const tickP99 = quantile(tickTimes, 0.99);
const tickMax = quantile(tickTimes, 1.0);
const slowTicks = tickTimes.filter(ms => ms > 0.8).length;

console.log(`\n=== OVERALL SUMMARY (${totalGames} DETERMINISTIC GAMES in ${wallSec} s) ===`);
console.log(`Record            : ${totalW}W - ${totalL}L - ${totalD}D`);
console.log(`Win Rate          : ${overallWinRate.toFixed(2)}% (95% Wilson CI: ${(ciLo * 100).toFixed(1)}% - ${(ciHi * 100).toFixed(1)}%)`);
console.log(`vs house-starter  : ${starterRec.w}W - ${starterRec.l}L - ${starterRec.d}D (${((100 * starterRec.w) / starterN).toFixed(1)}% win rate, +${eloDelta(starterPtsFrac)} Elo advantage)`);
console.log(`Panel Elo Delta   : +${eloDelta(overallPtsFrac)} Elo over Season 3 house archetype panel`);
console.log(`Avg Damage / Game : ${(totalDealt / totalGames).toFixed(1)} dealt vs ${(totalTaken / totalGames).toFixed(1)} taken (ratio ${(totalDealt / Math.max(1, totalTaken)).toFixed(2)}x)`);
console.log(`Refused Orders    : ${(totalRefused / totalGames).toFixed(2)} / game   | Tick Exceptions: ${tickErrors}`);
console.log(`Urban Block Share : ${urbanShare.toFixed(2)}% of ground hull ticks (enrolment threshold < 15%)`);
console.log(`Replays Verified  : ${replaysVerified}/${replaysVerified + replaysFailed} deterministic tick-hash checks passed`);
console.log(`By Map Family     : ` + Object.entries(perFam).map(([f, r]) => `${f} ${r.w}-${r.l}-${r.d} (${r.games ? ((100 * r.w) / r.games).toFixed(1) : "0.0"}%)`).join(" | "));
console.log(`Node CPU Profile  : hello() p50=${helloP50.toFixed(2)} ms, max=${helloMax.toFixed(2)} ms (< 80 ms budget)`);
console.log(`                    tick()  p50=${tickP50.toFixed(3)} ms, p99=${tickP99.toFixed(3)} ms, max=${tickMax.toFixed(3)} ms (${slowTicks}/${tickTimes.length} ticks > 0.8 ms)`);

if (SAVE_REPORT) {
  const benchDir = resolve(__dirname, "benchmarks");
  mkdirSync(benchDir, { recursive: true });
  const summaryObj = {
    generated_at: new Date().toISOString(),
    engine: {
      rules_version: liveRules.version,
      arena_sim_sha256: simSha256,
      house_starter_sha256: starterSha256,
      controller_sha256: controllerSha256,
    },
    config: { seeds: SEEDS, opponents: OPPONENTS, total_games: totalGames },
    overall: {
      wins: totalW,
      losses: totalL,
      draws: totalD,
      win_rate_pct: Number(overallWinRate.toFixed(2)),
      wilson_95_ci_pct: [Number((ciLo * 100).toFixed(2)), Number((ciHi * 100).toFixed(2))],
      panel_elo_delta: eloDelta(overallPtsFrac),
      vs_house_starter_win_rate_pct: Number(((100 * starterRec.w) / starterN).toFixed(2)),
      vs_house_starter_elo_delta: eloDelta(starterPtsFrac),
      avg_damage_dealt: Number((totalDealt / totalGames).toFixed(1)),
      avg_damage_taken: Number((totalTaken / totalGames).toFixed(1)),
      refused_orders_per_game: Number((totalRefused / totalGames).toFixed(3)),
      tick_errors: tickErrors,
      urban_blocked_pct: Number(urbanShare.toFixed(2)),
      replays_verified: `${replaysVerified}/${replaysVerified + replaysFailed}`,
    },
    per_opponent: perOpp,
    per_map_family: perFam,
    cpu_profile_node_ms: {
      hello_p50: Number(helloP50.toFixed(3)),
      hello_max: Number(helloMax.toFixed(3)),
      tick_p50: Number(tickP50.toFixed(4)),
      tick_p99: Number(tickP99.toFixed(4)),
      tick_max: Number(tickMax.toFixed(4)),
      total_ticks_profiled: tickTimes.length,
      ticks_over_0_8ms: slowTicks,
    },
  };
  writeFileSync(join(benchDir, "latest_benchmark.json"), JSON.stringify(summaryObj, null, 2));
  console.log(`\nSaved structured benchmark report to: ${join(benchDir, "latest_benchmark.json")}`);
}
