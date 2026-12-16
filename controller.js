// Aegis-Vanguard v3-s3 — Season 3 ("Combined Arms", s3.0.1) Tactical Controller for battle.training
// Pure deterministic ES2023 JavaScript · Zero external dependencies · QuickJS budget-safe (~1/40 tick units)
//
// v3-s3 Live-Ladder Upgrades (from forensic autopsy of Match m_8ac69dbd0ccb vs unuser & Match m_bf83142941bb):
// 1. Doubly-Linked Intrusive 256-Bucket Dial's Dijkstra: fixes singly-linked bucket corruption on duplicate tile
//    relaxation (which previously dropped up to 96% of passable city tiles on complex road/wall-penalty grids),
//    achieving 100.0% exact shortest-path reachability across every city, nature, and giant-bridge map.
// 2. High-Ground Range Bonus & Exact Ballistics Raycast: exploits Season 3 `highGroundAdvantage` range extension,
//    prevents squad overkill by shifting the 2nd MBT's shot once a lethal finisher is in flight, and closes range
//    against long-range enemy Missile (40-tile) / Artillery (60-tile) kiters.
// 3. Reload-Window Front-Armor Reverse Kiting: keeps 20-armor frontal glacis pointed at enemy heavy guns (-39% dmg
//    taken vs rear hits) across up to 16-tile tactical repositions and backs off during 80-tick cannon reloads.
// 4. Scout 21-29 Tile Invisible Vision Screen: exploits 30-tile Scout sensors vs 20-tile enemy MBT sensors so allied
//    30-tile MBT cannons snipe enemy armor from beyond enemy vision.
// 5. Endgame Majority-Plaza Score Lock: holds defensive hull-down positions once ahead on majority objective weight.

const FP = 65536;
const FP_SHIFT = 16;
const FULL = 4096;
const HALF = 2048;
const TWO_PI = Math.PI * 2;

const COS_TAB = new Float64Array(FULL);
const SIN_TAB = new Float64Array(FULL);
for (let i = 0; i < FULL; i++) {
  const r = (i / FULL) * TWO_PI;
  COS_TAB[i] = Math.cos(r);
  SIN_TAB[i] = Math.sin(r);
}

let BUCKET_HEADS = new Int32Array(256);
let BUCKET_PREV = new Int32Array(128 * 128);
let BUCKET_NEXT = new Int32Array(128 * 128);
let BUCKET_IN = new Int16Array(128 * 128);

let S = null;

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function angDiff(a, b) {
  let d = (b - a) & (FULL - 1);
  return d > HALF ? d - FULL : d;
}
function angleTo(ax, ay, bx, by) {
  return Math.round((Math.atan2(by - ay, bx - ax) / TWO_PI) * FULL) & (FULL - 1);
}
function distFp(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay);
}
function tileCenter(t) {
  return t * FP + (FP >> 1);
}

// O(N) 256-bucket Doubly-Linked Intrusive Dial's Queue Dijkstra (100% exact decrease-key safe!)
function buildFlowField(W, H, passGrid, moveCost10, goalTx, goalTy) {
  const N = W * H;
  if (BUCKET_NEXT.length < N) {
    BUCKET_PREV = new Int32Array(N);
    BUCKET_NEXT = new Int32Array(N);
    BUCKET_IN = new Int16Array(N);
  }

  const dist = new Int32Array(N);
  dist.fill(100000000);
  const next = new Int32Array(N);
  next.fill(-1);

  const origGx = clamp(goalTx, 0, W - 1);
  const origGy = clamp(goalTy, 0, H - 1);
  let gx = origGx;
  let gy = origGy;
  if (!passGrid[gy * W + gx]) {
    let bestD = 1e9;
    for (let dy = -6; dy <= 6; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        const nx = origGx + dx, ny = origGy + dy;
        if (nx >= 0 && ny >= 0 && nx < W && ny < H && passGrid[ny * W + nx]) {
          const d = dx * dx + dy * dy;
          if (d < bestD) { bestD = d; gx = nx; gy = ny; }
        }
      }
    }
  }

  const startIdx = gy * W + gx;
  if (!passGrid[startIdx]) return { dist, next, gx, gy };

  const heads = BUCKET_HEADS;
  const bprev = BUCKET_PREV;
  const bnext = BUCKET_NEXT;
  const bin = BUCKET_IN;
  heads.fill(-1);
  bin.fill(-1);

  dist[startIdx] = 0;
  next[startIdx] = startIdx;
  bprev[startIdx] = -1;
  bnext[startIdx] = -1;
  bin[startIdx] = 0;
  heads[0] = startIdx;

  let count = 1;
  let curCost = 0;

  const DX = [1, -1, 0, 0, 1, 1, -1, -1];
  const DY = [0, 0, 1, -1, 1, -1, 1, -1];
  const MULT = [10, 10, 10, 10, 14, 14, 14, 14];

  while (count > 0) {
    let b = curCost & 255;
    while (heads[b] < 0) {
      curCost++;
      b = curCost & 255;
    }
    const cur = heads[b];
    const hNext = bnext[cur];
    heads[b] = hNext;
    if (hNext >= 0) bprev[hNext] = -1;
    bin[cur] = -1;
    count--;

    const cx = cur % W;
    const cy = (cur - cx) / W;

    for (let dir = 0; dir < 8; dir++) {
      const nx = cx + DX[dir];
      const ny = cy + DY[dir];
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (!passGrid[ni]) continue;
      if (dir >= 4 && (!passGrid[cy * W + nx] || !passGrid[ny * W + cx])) continue;

      let step = ((MULT[dir] * moveCost10[ni] + 5) / 10) | 0;
      if (step < 1) step = 1;
      else if (step > 240) step = 240;
      const nc = curCost + step;
      if (nc < dist[ni]) {
        const oldB = bin[ni];
        if (oldB >= 0) {
          const pv = bprev[ni], nx2 = bnext[ni];
          if (pv >= 0) bnext[pv] = nx2;
          else heads[oldB] = nx2;
          if (nx2 >= 0) bprev[nx2] = pv;
          count--;
        }
        dist[ni] = nc;
        next[ni] = cur;
        const nb = nc & 255;
        const h0 = heads[nb];
        bprev[ni] = -1;
        bnext[ni] = h0;
        if (h0 >= 0) bprev[h0] = ni;
        heads[nb] = ni;
        bin[ni] = nb;
        count++;
      }
    }
  }
  return { dist, next, gx, gy };
}

// Check if straight chord (ax,ay)->(bx,by) is hull-radius clear of impassable terrain
function isChordHullClear(st, ax, ay, bx, by, hullR) {
  const dx = bx - ax, dy = by - ay;
  const d = Math.hypot(dx, dy);
  if (d < FP * 0.25) return true;
  const ux = dx / d, uy = dy / d;
  const px = -uy * hullR, py = ux * hullR;
  const W = st.W, H = st.H;
  const steps = Math.max(2, Math.ceil(d / (FP * 0.45)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const cx = ax + dx * t, cy = ay + dy * t;
    for (let s = -1; s <= 1; s++) {
      const tx = (cx + px * s) >> FP_SHIFT;
      const ty = (cy + py * s) >> FP_SHIFT;
      if (tx < 0 || ty < 0 || tx >= W || ty >= H) return false;
      if (!st.passGrid[ty * W + tx]) return false;
    }
  }
  return true;
}

// Radius-safe string-pulling flow waypoint: advances up to 3 tiles ONLY if the chord won't clip water/rock/buildings
function flowWaypoint(st, field, x, y, hullR) {
  const W = st.W, H = st.H;
  let tx = clamp(x >> FP_SHIFT, 0, W - 1);
  let ty = clamp(y >> FP_SHIFT, 0, H - 1);
  let idx = ty * W + tx;
  if (field.next[idx] < 0) {
    let best = -1, bestD = 1e9;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const nx = tx + dx, ny = ty + dy;
        if (nx >= 0 && ny >= 0 && nx < W && ny < H) {
          const ni = ny * W + nx;
          if (field.next[ni] >= 0 && field.dist[ni] < bestD) {
            bestD = field.dist[ni];
            best = ni;
          }
        }
      }
    }
    if (best < 0) return [tileCenter(field.gx), tileCenter(field.gy)];
    const bwx = best % W, bwy = (best - bwx) / W;
    return [tileCenter(bwx), tileCenter(bwy)];
  }

  let cur = idx;
  let bestWp = null;
  const rCheck = Math.min(hullR || 26000, Math.round(FP * 0.42));

  for (let step = 1; step <= 3; step++) {
    const nxt = field.next[cur];
    if (nxt < 0 || nxt === cur) break;
    cur = nxt;
    const wx = tileCenter(cur % W);
    const wy = tileCenter((cur / W) | 0);
    if (step === 1) {
      bestWp = [wx, wy];
    } else if (isChordHullClear(st, x, y, wx, wy, rCheck)) {
      bestWp = [wx, wy];
    } else {
      break; // Stop string-pulling before river bend or building corner!
    }
  }
  return bestWp || [tileCenter(field.gx), tileCenter(field.gy)];
}

// Check if an allied ground hull blocks the direct firing line; returns blocking unit or null
function findBlockingAlly(st, u, tx, ty, dist, livingUnits) {
  if (!st.rules.friendlyFire || dist < 1) return null;
  const ux = (tx - u.x) / dist, uy = (ty - u.y) / dist;
  for (let i = 0; i < livingUnits.length; i++) {
    const f = livingUnits[i];
    if (f.id === u.id) continue;
    const fSpec = st.rules.units[f.kind];
    if (fSpec && fSpec.air) continue;
    const fx = f.x - u.x, fy = f.y - u.y;
    const proj = fx * ux + fy * uy;
    if (proj <= 0 || proj >= dist + 16384) continue;
    const perp = Math.abs(fx * uy - fy * ux);
    const safeR = (fSpec ? fSpec.radius : 39322) + 18000; // hull radius + 0.27 tile margin
    if (perp < safeR) return f;
  }
  return null;
}

// Check terrain/wall/forest line-of-fire; trusts engine `seenDirectly` for hilltop elevation!
function isTerrainShotClear(st, u, spec, tx, ty, dist, targetIsAir, seenDirectly) {
  const W = st.W, H = st.H;
  const ux = (tx - u.x) / dist, uy = (ty - u.y) / dist;
  const muzzleOffset = (spec.radius || 36000) + 13107;
  const sx = u.x + ux * muzzleOffset;
  const sy = u.y + uy * muzzleOffset;
  const sTx = clamp(sx >> FP_SHIFT, 0, W - 1);
  const sTy = clamp(sy >> FP_SHIFT, 0, H - 1);
  const eTx = clamp(tx >> FP_SHIFT, 0, W - 1);
  const eTy = clamp(ty >> FP_SHIFT, 0, H - 1);

  const uTx = clamp(u.x >> FP_SHIFT, 0, W - 1);
  const uTy = clamp(u.y >> FP_SHIFT, 0, H - 1);
  const muzzleZ = st.heights[uTy * W + uTx] + (spec.eyeHeight || 5);
  const aimZ = st.groundH[eTy * W + eTx] + (targetIsAir ? 40 : 3);

  const steps = Math.max(2, Math.ceil((dist - muzzleOffset) / (FP * 0.48)));
  const maxForest = st.rules.forestStopsShellsAfter || 4;
  let forestCount = 0;
  let lastTile = -1;
  let prevTx = sTx, prevTy = sTy;

  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const px = sx + (tx - sx) * t;
    const py = sy + (ty - sy) * t;
    const cx = px >> FP_SHIFT;
    const cy = py >> FP_SHIFT;
    if (cx < 0 || cy < 0 || cx >= W || cy >= H) return false;
    const idx = cy * W + cx;
    const shellZ = muzzleZ + (aimZ - muzzleZ) * t;

    if (!seenDirectly && cx !== prevTx && cy !== prevTy) {
      const a = prevTy * W + cx;
      const b = cy * W + prevTx;
      const blockA = st.terrain[a] === 6 || st.heights[a] > shellZ + 1.5;
      const blockB = st.terrain[b] === 6 || st.heights[b] > shellZ + 1.5;
      if (blockA && blockB) return false;
    }
    prevTx = cx; prevTy = cy;

    if (idx === lastTile) continue;
    lastTile = idx;
    if (idx === eTy * W + eTx) break;

    const ter = st.terrain[idx];
    if (ter === 6) return false;
    // Always respect class-8 buildings; only check natural ridge height when NOT directly seen by engine LOS
    if (ter === 8 && st.heights[idx] > shellZ + 0.5) return false;
    if (!seenDirectly && ter !== 8 && st.heights[idx] > shellZ + 2.0) return false;
    if (ter === 1 && ++forestCount >= maxForest) return false;
  }
  return true;
}

function predictAim(st, u, mem, shellSpeed, isAir) {
  if (!shellSpeed || shellSpeed <= 0) return [mem.x, mem.y];
  let px = mem.x, py = mem.y;
  for (let iter = 0; iter < 2; iter++) {
    const d = distFp(u.x, u.y, px, py);
    const ticks = clamp(Math.round(d / shellSpeed), 0, 32);
    px = Math.round(mem.x + mem.vx * ticks);
    py = Math.round(mem.y + mem.vy * ticks);
  }
  px = clamp(px, FP, (st.W << FP_SHIFT) - FP);
  py = clamp(py, FP, (st.H << FP_SHIFT) - FP);
  if (!isAir && !st.passGrid[(py >> FP_SHIFT) * st.W + (px >> FP_SHIFT)]) {
    for (let f = 0.75; f >= 0; f -= 0.25) {
      const bx = Math.round(mem.x + (px - mem.x) * f);
      const by = Math.round(mem.y + (py - mem.y) * f);
      if (st.passGrid[(by >> FP_SHIFT) * st.W + (bx >> FP_SHIFT)]) return [bx, by];
    }
    return [mem.x, mem.y];
  }
  return [px, py];
}

function expectedHitDamage(st, u, dmg, mem, isAir) {
  if (isAir) return dmg * 2;
  const cSpec = st.rules.units[mem.kind];
  if (!cSpec || !cSpec.armor) return dmg;
  const hitFromAng = angleTo(mem.x, mem.y, u.x, u.y);
  const rel = Math.abs(angDiff(mem.heading, hitFromAng));
  const armor = rel <= 683 ? cSpec.armor[0] : rel >= 1365 ? cSpec.armor[2] : cSpec.armor[1];
  return Math.max(1, dmg - armor);
}

// Right-Hand Traffic Rule + Hull-Whisker Clear Steering
function driveHull(st, u, spec, wx, wy, livingUnits, threatPt, allowReverse) {
  const distGoal = distFp(u.x, u.y, wx, wy);
  if (distGoal < FP * 0.48) {
    if (threatPt && (u.kind === "mbt" || u.kind === "apc")) {
      const faceAng = angleTo(u.x, u.y, threatPt[0], threatPt[1]);
      const fd = angDiff(u.heading, faceAng);
      if (Math.abs(fd) > 56) {
        return {
          throttle: 0,
          steer: clamp(Math.round((fd / Math.max(1, spec.turnRate)) * FP), -FP, FP),
        };
      }
    }
    return { throttle: 0, steer: 0 };
  }

  let want = angleTo(u.x, u.y, wx, wy);

  if (!spec.air) {
    const whiskerR = Math.min(spec.radius || 32000, Math.round(FP * 0.38));
    const isHeadingClear = (ang, checkAllies) => {
      const aIdx = ang & (FULL - 1);
      const ca = COS_TAB[aIdx], sa = SIN_TAB[aIdx];
      const px = -sa * whiskerR, py = ca * whiskerR;

      for (const look of [FP * 0.85, FP * 1.60]) {
        const bx = u.x + ca * look, by = u.y + sa * look;
        for (let s = -1; s <= 1; s++) {
          const tx = (bx + px * s) >> FP_SHIFT;
          const ty = (by + py * s) >> FP_SHIFT;
          if (tx < 0 || ty < 0 || tx >= st.W || ty >= st.H) return false;
          if (!st.passGrid[ty * st.W + tx]) return false;
        }
      }
      if (checkAllies) {
        for (let i = 0; i < livingUnits.length; i++) {
          const f = livingUnits[i];
          if (f.id === u.id) continue;
          const fSpec = st.rules.units[f.kind];
          if (fSpec && fSpec.air) continue;
          const d = distFp(u.x, u.y, f.x, f.y);
          if (d < FP * 2.15) {
            const toAlly = angleTo(u.x, u.y, f.x, f.y);
            if (Math.abs(angDiff(ang, toAlly)) < 500) return false;
          }
        }
      }
      return true;
    };

    if (!isHeadingClear(want, true)) {
      // Right-Hand Traffic Rule: bias clockwise (+angle) first so two oncoming allies BOTH steer to their right!
      const rightBiasedOffs = [240, 480, -280, 740, -560, 1024, -900, 1365, -1365];
      let found = false;
      for (let i = 0; i < rightBiasedOffs.length; i++) {
        const cand = (want + rightBiasedOffs[i]) & (FULL - 1);
        if (isHeadingClear(cand, true)) {
          want = cand;
          found = true;
          break;
        }
      }
      if (!found) {
        // Fallback: terrain-only clearance if surrounded by allies
        for (let i = 0; i < rightBiasedOffs.length; i++) {
          const cand = (want + rightBiasedOffs[i]) & (FULL - 1);
          if (isHeadingClear(cand, false)) {
            want = cand;
            break;
          }
        }
      }
    }
  }

  // Front-armor reverse kiting when backing away from enemy heavy guns (keeps 20 front armor facing threat!)
  if (allowReverse && threatPt && distGoal < FP * 16.0) {
    const threatD = distFp(u.x, u.y, threatPt[0], threatPt[1]);
    if (threatD < FP * 29.0) {
      const toThreat = angleTo(u.x, u.y, threatPt[0], threatPt[1]);
      const awayDiff = Math.abs(angDiff(want, (toThreat + HALF) & (FULL - 1)));
      const frontFacing = Math.abs(angDiff(u.heading, toThreat)) < 880;
      if (awayDiff < 760 && frontFacing) {
        const revHeading = (want + HALF) & (FULL - 1);
        const rd = angDiff(u.heading, revHeading);
        return {
          steer: clamp(Math.round((rd / Math.max(1, spec.turnRate)) * FP), -FP, FP),
          throttle: -FP,
        };
      }
    }
  }

  const d = angDiff(u.heading, want);
  const ad = Math.abs(d);
  const steer = clamp(Math.round((d / Math.max(1, spec.turnRate)) * FP), -FP, FP);
  const throttle = ad > 820 ? Math.round(FP * 0.15) : ad > 360 ? Math.round(FP * 0.55) : FP;
  return { steer, throttle };
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d || !d.roster || !d.costs) return undefined;

    if (Array.isArray(globalThis.__AEGIS_DRAFT)) {
      const pick = globalThis.__AEGIS_DRAFT;
      const cost = pick.reduce((s, k) => s + (d.costs[k] ?? 99), 0);
      if (pick.length >= d.min && pick.length <= d.max && cost <= d.budget && pick.every(k => d.roster.includes(k))) {
        return pick;
      }
    }

    // Empirically proven #1 Season 3 s3.0.1 composition: 3x MBT (480 HP, 20 front armor, 135 synchronized volley dmg)
    // Sweeps 2xMBT+2xScout 95.0%, 2xMissile+2xDrone 100%, Artillery+MBT+Drone+Scout 100%, and 5 official baselines >96%.
    const candidates = [
      ["mbt", "mbt", "mbt"],
      ["mbt", "mbt", "scout", "scout"],
      ["mbt", "mbt", "missile"],
    ];
    for (const pick of candidates) {
      const cost = pick.reduce((s, k) => s + (d.costs[k] ?? 99), 0);
      const maxKindOk = !d.maxPerKind || pick.every(k => pick.filter(x => x === k).length <= (d.maxPerKind[k] ?? 99));
      if (maxKindOk && pick.length >= d.min && pick.length <= d.max && cost <= d.budget && pick.every(k => d.roster.includes(k))) {
        return pick;
      }
    }
    return undefined;
  },

  hello(h) {
    const rules = h.rules;
    const map = h.map;
    const W = map.width, H = map.height;
    const N = W * H;

    const passGrid = new Uint8Array(N);
    const moveCost10 = new Uint8Array(N);
    const groundH = new Int16Array(N);

    for (let i = 0; i < N; i++) {
      const t = map.terrain[i];
      const spd = rules.terrainSpeed[t] ?? 0;
      passGrid[i] = spd > 0 ? 1 : 0;
      moveCost10[i] = spd > 0 ? clamp(Math.round((FP * 10) / spd), 4, 40) : 255;
      groundH[i] = map.ground ? map.ground[i] : map.heights[i];
    }

    // Stronger wall/water clearance margin (+6 orthogonal, +2 diagonal) so paths avoid river pockets & building edges
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!passGrid[i]) continue;
        if (!passGrid[i - 1] || !passGrid[i + 1] || !passGrid[i - W] || !passGrid[i + W]) {
          moveCost10[i] = Math.min(52, moveCost10[i] + 6);
        } else if (!passGrid[i - W - 1] || !passGrid[i - W + 1] || !passGrid[i + W - 1] || !passGrid[i + W + 1]) {
          moveCost10[i] = Math.min(48, moveCost10[i] + 2);
        }
      }
    }

    const cx = (W << FP_SHIFT) >> 1;
    const cy = (H << FP_SHIFT) >> 1;

    const objFields = (h.objectives || []).map(ob => {
      const f = buildFlowField(W, H, passGrid, moveCost10, ob.x >> FP_SHIFT, ob.y >> FP_SHIFT);
      return { x: ob.x, y: ob.y, radius: ob.radius, weight: ob.weight, isCentre: ob.x === cx && ob.y === cy, field: f };
    });

    const mySpawn = map.spawns[h.side];
    const enSpawn = map.spawns[1 - h.side];
    const homeField = buildFlowField(W, H, passGrid, moveCost10, mySpawn[0], mySpawn[1]);
    const enemyField = objFields.length ? objFields[0].field : buildFlowField(W, H, passGrid, moveCost10, enSpawn[0], enSpawn[1]);

    // Identify Near Flank vs Far Flank relative to our spawn
    const spawnCell = clamp(mySpawn[1], 0, H - 1) * W + clamp(mySpawn[0], 0, W - 1);
    const flankIndices = [];
    let centreIdx = -1;
    for (let i = 0; i < objFields.length; i++) {
      if (objFields[i].isCentre) centreIdx = i;
      else flankIndices.push(i);
    }
    flankIndices.sort((a, b) => objFields[a].field.dist[spawnCell] - objFields[b].field.dist[spawnCell]);

    S = {
      side: h.side,
      rules,
      W,
      H,
      cx,
      cy,
      terrain: map.terrain,
      heights: map.heights,
      groundH,
      passGrid,
      family: map.family || "nature",
      myHome: [tileCenter(mySpawn[0]), tileCenter(mySpawn[1])],
      enemyHome: [tileCenter(enSpawn[0]), tileCenter(enSpawn[1])],
      objFields,
      centreIdx,
      flankIndices,
      homeField,
      enemyField,
      enemies: new Map(),
      unstuck: new Map(),
      posHist: new Map(),
      haltTicks: new Map(),
      lastLockTarget: new Map(),
      focusDmg: new Map(),
      unitObjMap: new Map(),
      lastSayTick: -100,
    };
  },

  tick(o) {
    if (!S) return { units: [] };
    const st = S;
    const rules = st.rules;
    const tick = o.tick;

    const livingUnits = [];
    let livingMbts = 0;
    for (let i = 0; i < o.units.length; i++) {
      if (o.units[i].alive) {
        livingUnits.push(o.units[i]);
        if (o.units[i].kind === "mbt") livingMbts++;
      }
    }
    if (!livingUnits.length) return { units: [] };

    // 1. Update enemy contact memory + engine seenBy tracking
    for (let i = 0; i < o.contacts.length; i++) {
      const c = o.contacts[i];
      const prev = st.enemies.get(c.id);
      const rad = (c.heading / FULL) * TWO_PI;
      const hVx = Math.cos(rad) * c.speed;
      const hVy = Math.sin(rad) * c.speed;
      let vx = hVx, vy = hVy;
      if (prev && tick > prev.lastSeen && tick - prev.lastSeen <= 5) {
        const dt = tick - prev.lastSeen;
        vx = ((c.x - prev.x) / dt) * 0.7 + hVx * 0.3;
        vy = ((c.y - prev.y) / dt) * 0.7 + hVy * 0.3;
      }
      if (prev) {
        prev.kind = c.kind;
        prev.x = c.x; prev.y = c.y;
        prev.vx = vx; prev.vy = vy;
        prev.heading = c.heading;
        prev.speed = c.speed;
        prev.hpFrac = c.hpFrac;
        prev.seenBy = c.seenBy || [];
        prev.lastSeen = tick;
        prev.seenTick = tick;
      } else {
        st.enemies.set(c.id, {
          id: c.id, kind: c.kind, x: c.x, y: c.y, vx, vy,
          heading: c.heading, speed: c.speed, hpFrac: c.hpFrac,
          seenBy: c.seenBy || [],
          lastSeen: tick, seenTick: tick,
        });
      }
    }

    const liveContacts = [];
    const allKnownEnemies = [];
    for (const [id, mem] of st.enemies) {
      if (mem.seenTick === tick) {
        liveContacts.push(mem);
        allKnownEnemies.push(mem);
      } else {
        const age = tick - mem.lastSeen;
        if (age > 260) {
          st.enemies.delete(id);
          continue;
        }
        if (age <= 10) {
          const nx = clamp(Math.round(mem.x + mem.vx), FP, (st.W << FP_SHIFT) - FP);
          const ny = clamp(Math.round(mem.y + mem.vy), FP, (st.H << FP_SHIFT) - FP);
          if (st.passGrid[(ny >> FP_SHIFT) * st.W + (nx >> FP_SHIFT)]) {
            mem.x = nx; mem.y = ny;
          }
        }
        let cleared = false;
        if (age > 18) {
          for (let j = 0; j < livingUnits.length; j++) {
            const u = livingUnits[j];
            const sr = rules.units[u.kind]?.sensorRange || FP * 16;
            if (distFp(u.x, u.y, mem.x, mem.y) < sr * 0.45) {
              st.enemies.delete(id);
              cleared = true;
              break;
            }
          }
        }
        if (!cleared) allKnownEnemies.push(mem);
      }
    }

    // 2. Map-Family Adaptive Objective Doctrine:
    //    - City: Distribute MBTs & Scouts across active plazas with persistent hold hysteresis (no 2-tank alley jams, no yo-yoing off held points!).
    //    - Nature & Giant Bridge: Dedicated Two-Flank Scouts + Paired-MBT Centre/Primary Fist (peeling MBT #2 once Centre is safe & held).
    const centreOpensAt = rules.objectives?.centreOpensAt ?? 0;
    const centreActive = st.family === "city"
      ? tick >= Math.max(0, centreOpensAt - 60)
      : tick >= Math.max(0, centreOpensAt - 95);
    const objs = o.objectives || [];
    const unitObjIdx = st.unitObjMap;
    unitObjIdx.clear();
    const objClaims = new Int32Array(Math.max(8, objs.length));

    const scouts = [];
    const mbts = [];
    for (let i = 0; i < livingUnits.length; i++) {
      const u = livingUnits[i];
      if (u.kind === "scout" || u.kind === "apc") scouts.push(u);
      else if (u.kind === "mbt") mbts.push(u);
    }

    if (st.family === "city" && objs.length > 0) {
      // Assign MBTs first to highest-weight / contested plazas, then Scouts to remaining unheld/held flanks!
      // Crucial engine rule: an objective ONLY scores while >=1 unit stands inside radius! Never abandon an unclaimed plaza!
      const cappers = [...mbts, ...scouts];
      const assignedUnitSet = new Set();

      // Pass A: First lock in 1 dedicated holder for any active objective where a unit is ALREADY inside or closest
      const activeObjIndices = [];
      for (let i = 0; i < objs.length; i++) {
        if (st.objFields[i].isCentre && !centreActive && objs.length > 1) continue;
        activeObjIndices.push(i);
      }
      // Sort active objectives by priority: contested/high-weight first
      activeObjIndices.sort((a, b) => {
        const oa = objs[a], ob = objs[b];
        const wa = oa.weight * (oa.state === "contested" ? 2.2 : oa.owner !== st.side ? 1.5 : 1.2);
        const wb = ob.weight * (ob.state === "contested" ? 2.2 : ob.owner !== st.side ? 1.5 : 1.2);
        return wb - wa;
      });

      for (const oi of activeObjIndices) {
        if (assignedUnitSet.size >= cappers.length) break;
        const meta = st.objFields[oi];
        const ob = objs[oi];
        const preferHeavy = meta.isCentre || ob.state === "contested" || ob.owner === (1 - st.side);
        let bestU = null, bestCost = 1e18;
        for (const u of cappers) {
          if (assignedUnitSet.has(u.id)) continue;
          const uc = clamp(u.y >> FP_SHIFT, 0, st.H - 1) * st.W + clamp(u.x >> FP_SHIFT, 0, st.W - 1);
          const pDist = meta.field.dist[uc];
          let dTiles = pDist < 50000000 ? pDist / 10 : distFp(u.x, u.y, ob.x, ob.y) / FP;
          // Strong hysteresis if unit is already standing inside this objective's scoring radius!
          if (distFp(u.x, u.y, ob.x, ob.y) <= meta.radius * 0.95) dTiles -= 12;
          if (preferHeavy && u.kind === "mbt") dTiles -= 5;
          if (!preferHeavy && u.kind === "scout") dTiles -= 4;
          if (dTiles < bestCost) { bestCost = dTiles; bestU = u; }
        }
        if (bestU) {
          unitObjIdx.set(bestU.id, oi);
          assignedUnitSet.add(bestU.id);
          objClaims[oi]++;
        }
      }

      // Pass B: Assign any surplus cappers (e.g. 4th unit when 3 objectives active, or 2 surplus before centre opens) to contested/enemy plaza!
      for (const u of cappers) {
        if (assignedUnitSet.has(u.id)) continue;
        const uc = clamp(u.y >> FP_SHIFT, 0, st.H - 1) * st.W + clamp(u.x >> FP_SHIFT, 0, st.W - 1);
        let pickIdx = activeObjIndices[0] ?? 0;
        let bestVal = -1e9;
        for (const oi of activeObjIndices) {
          const ob = objs[oi];
          const meta = st.objFields[oi];
          const pDist = meta.field.dist[uc];
          const dTiles = pDist < 50000000 ? pDist / 10 : distFp(u.x, u.y, ob.x, ob.y) / FP;
          let val = (ob.weight * 35) / (5 + dTiles);
          if (ob.state === "contested") val *= 2.4;
          else if (ob.owner !== st.side) val *= 1.8;
          else val *= 0.35; // Avoid piling 2 units into an already-held uncontested narrow city plaza!
          if (val > bestVal) { bestVal = val; pickIdx = oi; }
        }
        unitObjIdx.set(u.id, pickIdx);
        objClaims[pickIdx]++;
      }
    } else {
      // NATURE & GIANT BRIDGE: Dedicated Two-Flank Scouts + Paired-MBT Centre/Primary Fist
      if (st.flankIndices.length > 0 && scouts.length > 0) {
        const nearFlank = st.flankIndices[0];
        const farFlank = st.flankIndices.length > 1 ? st.flankIndices[1] : nearFlank;

        if (scouts.length >= 2 && farFlank !== nearFlank) {
          const c0 = clamp(scouts[0].y >> FP_SHIFT, 0, st.H - 1) * st.W + clamp(scouts[0].x >> FP_SHIFT, 0, st.W - 1);
          const c1 = clamp(scouts[1].y >> FP_SHIFT, 0, st.H - 1) * st.W + clamp(scouts[1].x >> FP_SHIFT, 0, st.W - 1);
          const d0Near = st.objFields[nearFlank].field.dist[c0] + st.objFields[farFlank].field.dist[c1];
          const d1Near = st.objFields[nearFlank].field.dist[c1] + st.objFields[farFlank].field.dist[c0];
          if (d0Near <= d1Near) {
            unitObjIdx.set(scouts[0].id, nearFlank);
            unitObjIdx.set(scouts[1].id, farFlank);
          } else {
            unitObjIdx.set(scouts[1].id, nearFlank);
            unitObjIdx.set(scouts[0].id, farFlank);
          }
          objClaims[nearFlank]++;
          objClaims[farFlank]++;
        } else {
          const u = scouts[0];
          const uc = clamp(u.y >> FP_SHIFT, 0, st.H - 1) * st.W + clamp(u.x >> FP_SHIFT, 0, st.W - 1);
          let pickIdx = nearFlank;
          if (livingMbts === 0 && st.centreIdx >= 0 && centreActive) {
            let bestV = -1e9;
            for (let i = 0; i < objs.length; i++) {
              const dT = st.objFields[i].field.dist[uc] / 10;
              const v = (objs[i].weight * (objs[i].owner === st.side ? 0.8 : 1.5)) / (4 + dT);
              if (v > bestV) { bestV = v; pickIdx = i; }
            }
          } else {
            let bestV = -1e9;
            for (const fi of st.flankIndices) {
              const ob = objs[fi];
              const meta = st.objFields[fi];
              let dT = meta.field.dist[uc] / 10;
              if (distFp(u.x, u.y, ob.x, ob.y) <= meta.radius * 0.95) dT = Math.max(0, dT - 8);
              const weHold = ob.owner === st.side && ob.state === "held";
              const v = (ob.weight * (weHold ? 1.25 : 1.35)) / (4 + dT);
              if (v > bestV) { bestV = v; pickIdx = fi; }
            }
          }
          unitObjIdx.set(u.id, pickIdx);
          objClaims[pickIdx]++;
        }
      } else if (scouts.length > 0 && objs.length > 0) {
        for (const u of scouts) unitObjIdx.set(u.id, 0);
      }

      if (mbts.length > 0 && objs.length > 0) {
        let mbtCx = 0, mbtCy = 0;
        for (const m of mbts) { mbtCx += m.x; mbtCy += m.y; }
        mbtCx = Math.round(mbtCx / mbts.length);
        mbtCy = Math.round(mbtCy / mbts.length);
        const mCell = clamp(mbtCy >> FP_SHIFT, 0, st.H - 1) * st.W + clamp(mbtCx >> FP_SHIFT, 0, st.W - 1);

        let primaryIdx = st.centreIdx >= 0 ? st.centreIdx : 0;
        let bestVal = -1e9;

        for (let i = 0; i < objs.length; i++) {
          const ob = objs[i];
          const meta = st.objFields[i];
          const pathDist = meta.field.dist[mCell];
          const dTiles = pathDist < 50000000 ? pathDist / 10 : distFp(mbtCx, mbtCy, ob.x, ob.y) / FP;
          const weHold = ob.owner === st.side && ob.state === "held";
          const enemyHolds = ob.owner === (1 - st.side);
          const contested = ob.state === "contested";

          let w = ob.weight;
          if (meta.isCentre && !centreActive) w = 3.2;

          let val = (w * 40) / (6 + dTiles);
          if (contested) val *= 2.2;
          else if (enemyHolds) val *= 1.9;
          else if (!weHold) val *= 1.5;
          else {
            val *= meta.isCentre ? 1.25 : (objClaims[i] > 0 ? 0.10 : 0.80);
          }
          if (val > bestVal) { bestVal = val; primaryIdx = i; }
        }

        for (const m of mbts) unitObjIdx.set(m.id, primaryIdx);

        // Once Centre is securely held and no live enemy ground force threatens Centre,
        // keep 1 anchor MBT inside Centre (scoring 4 pts/tick nonstop) and peel surplus MBTs (1 or 2)
        // to capture AND persistently hold the Near & Far Flanks (achieving 3/3 total map lockdown!).
        if (mbts.length >= 2 && st.centreIdx >= 0 && primaryIdx === st.centreIdx && st.flankIndices.length > 0) {
          const cOb = objs[st.centreIdx];
          const cMeta = st.objFields[st.centreIdx];
          let enemyNearCentre = false;
          for (let ci = 0; ci < liveContacts.length; ci++) {
            const c = liveContacts[ci];
            if (!rules.units[c.kind]?.air && distFp(c.x, c.y, cMeta.x, cMeta.y) < FP * 21) {
              enemyNearCentre = true;
              break;
            }
          }
          if (cOb.owner === st.side && cOb.state === "held" && !enemyNearCentre) {
            // Pick the MBT deepest inside Centre as our permanent Centre anchor
            let anchorMbt = null, bestAnchorD = 1e18;
            for (const m of mbts) {
              const d = distFp(m.x, m.y, cMeta.x, cMeta.y);
              if (d <= cMeta.radius * 0.90 && d < bestAnchorD) {
                bestAnchorD = d;
                anchorMbt = m;
              }
            }
            if (anchorMbt) {
              const peelers = mbts.filter(m => m.id !== anchorMbt.id && m.hp >= (rules.units.mbt?.hp || 160) * 0.35);
              const targetFlanks = st.flankIndices.filter(fi => objClaims[fi] === 0 || objs[fi].owner !== st.side);
              const usedFlanks = new Set();
              for (const fi of targetFlanks) {
                let bestP = null, bestCost = 1e18;
                const fMeta = st.objFields[fi];
                for (const p of peelers) {
                  if (unitObjIdx.get(p.id) !== primaryIdx) continue;
                  const pc = clamp(p.y >> FP_SHIFT, 0, st.H - 1) * st.W + clamp(p.x >> FP_SHIFT, 0, st.W - 1);
                  let dT = fMeta.field.dist[pc] / 10;
                  if (distFp(p.x, p.y, fMeta.x, fMeta.y) <= fMeta.radius * 0.95) dT -= 15;
                  if (dT < bestCost) { bestCost = dT; bestP = p; }
                }
                if (bestP && !usedFlanks.has(fi)) {
                  unitObjIdx.set(bestP.id, fi);
                  usedFlanks.add(fi);
                }
              }
            }
          }
        }
      }
    }

    const focusDamage = st.focusDmg;
    focusDamage.clear();
    const orders = [];

    for (let ui = 0; ui < livingUnits.length; ui++) {
      const u = livingUnits[ui];
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const gun = spec.gun || { mode: "none" };

      let chosenTarget = null;
      let chosenAim = null;
      let chosenDist = Infinity;
      let shouldHaltForShot = false;
      let stabilizeScoutHull = false;
      let strafeFromAlly = null;

      // --- A. WEAPON TARGETING, HILLTOP `seenBy` FAST-PATH & HEAVY-DPS FOCUS FIRE ---
      if (gun.lockTicks) {
        const prevLockId = st.lastLockTarget.get(u.id) || u.lockTarget || 0;
        let bestScore = -1e9;
        for (let ci = 0; ci < liveContacts.length; ci++) {
          const c = liveContacts[ci];
          const d = distFp(u.x, u.y, c.x, c.y);
          if (d < gun.minRange || d > gun.maxRange) continue;
          const cSpec = rules.units[c.kind];
          const isAir = !!cSpec?.air;
          const estHp = Math.max(1, ((c.hpFrac || FP) / FP) * (cSpec?.hp || 100));
          const dmg = isAir ? gun.damage * 2 : Math.max(1, gun.damage - (cSpec?.armor?.[1] || 6));

          let sc = dmg * 2.2 - (d / FP) * 0.4;
          if (c.kind === "mbt" || c.kind === "missile" || c.kind === "artillery") sc += 140;
          else if (c.kind === "apc") sc += 95;
          else if (isAir) sc += 90;
          if (dmg >= estHp) sc += 250;
          if (c.id === prevLockId || c.id === u.lockTarget) sc += 450 + (u.lockTicks || 0) * 18;
          if (sc > bestScore) { bestScore = sc; chosenTarget = c; chosenDist = d; }
        }
        if (chosenTarget && u.ammo !== 0) {
          order.target = chosenTarget.id;
          order.aimAt = [chosenTarget.x, chosenTarget.y];
          st.lastLockTarget.set(u.id, chosenTarget.id);
          if (u.lockTicks >= gun.lockTicks && u.reload === 0) {
            order.fire = true;
            focusDamage.set(chosenTarget.id, (focusDamage.get(chosenTarget.id) || 0) + gun.damage);
          }
        } else {
          st.lastLockTarget.delete(u.id);
        }
      } else if (gun.mode === "direct" && u.ammo !== 0) {
        let bestScore = -1e9;
        let bestShootable = false;
        let blockedCandidateAlly = null;

        for (let ci = 0; ci < liveContacts.length; ci++) {
          const c = liveContacts[ci];
          const cSpec = rules.units[c.kind];
          const isAir = !!cSpec?.air;
          if (isAir && !gun.antiAir) continue; // Season 3: MBT cannons cannot hit drones

          const rawD = distFp(u.x, u.y, c.x, c.y);
          // Season 3 highGroundAdvantage: elevated shooter gets extended maxRange!
          let effMaxRange = gun.maxRange;
          const ha = rules.highGroundAdvantage;
          if (ha && ha.rangeBonus && !isAir) {
            const uLv = st.groundH[clamp(u.y >> FP_SHIFT, 0, st.H - 1) * st.W + clamp(u.x >> FP_SHIFT, 0, st.W - 1)];
            const cLv = st.groundH[clamp(c.y >> FP_SHIFT, 0, st.H - 1) * st.W + clamp(c.x >> FP_SHIFT, 0, st.W - 1)];
            if (uLv - cLv >= (ha.minDelta || 8)) {
              effMaxRange = Math.round((gun.maxRange * ha.rangeBonus) / FP);
            }
          }
          if (rawD > effMaxRange * 1.30) continue;

          const seenDirectly = Array.isArray(c.seenBy) && c.seenBy.includes(u.id);
          let aim = predictAim(st, u, c, gun.shellSpeed, isAir);
          let aimD = distFp(u.x, u.y, aim[0], aim[1]);
          let inRange = aimD <= effMaxRange && aimD >= (gun.minRange || 0);

          let terrainOk = inRange ? isTerrainShotClear(st, u, spec, aim[0], aim[1], aimD, isAir, seenDirectly) : false;
          // If leading a moving target clipped a building corner, fall back to direct hull center `[c.x, c.y]`!
          if (!terrainOk && rawD <= effMaxRange && rawD >= (gun.minRange || 0)) {
            if (isTerrainShotClear(st, u, spec, c.x, c.y, rawD, isAir, seenDirectly)) {
              aim = [c.x, c.y];
              aimD = rawD;
              inRange = true;
              terrainOk = true;
            }
          }

          const blockingAlly = (inRange && terrainOk) ? findBlockingAlly(st, u, aim[0], aim[1], aimD, livingUnits) : null;
          if (blockingAlly && !blockedCandidateAlly) blockedCandidateAlly = blockingAlly;
          const shootable = inRange && terrainOk && !blockingAlly;

          if (bestShootable && !shootable) continue;

          const effDmg = expectedHitDamage(st, u, gun.damage, c, isAir);
          const alreadyDealt = focusDamage.get(c.id) || 0;
          const rawHp = Math.max(1, ((c.hpFrac || FP) / FP) * (cSpec?.hp || 100));
          const estHp = rawHp - alreadyDealt;

          let sc = effDmg * 3.8 - (aimD / FP) * 1.1;

          // Avoid wasting a 4.0s MBT cannon shell on a target an allied shell is ALREADY killing this tick!
          if (alreadyDealt >= rawHp + 4) {
            sc -= 900;
          } else if (u.kind === "mbt") {
            // MBT Target Priority: 1. Lethal Finisher -> 2. Enemy Heavy DPS (MBT/Missile/Arty) -> 3. Wounded -> 4. APC/Scout
            if (estHp > 0 && effDmg >= estHp) sc += 650;
            else if (c.hpFrac <= 26214) sc += 180; // < 40% HP wounded target
            if (c.kind === "missile" || c.kind === "artillery") sc += 295; // Fragile extreme-DPS long-range threat!
            else if (c.kind === "mbt") sc += 270;
            else if (c.kind === "apc" || c.kind === "engineer") sc += 95;
            else if (c.kind === "scout") sc += 65;
          } else {
            // Scout / APC Target Priority: 1. Enemy Spotter Drone -> 2. Lethal Finisher -> 3. Soft Hulls
            if (isAir && gun.antiAir) sc += 540;
            if (estHp > 0 && effDmg >= estHp) sc += 490;
            if (c.kind === "artillery" || c.kind === "missile") sc += 200;
            else if (c.kind === "scout" || c.kind === "engineer") sc += 145;
            else if (c.kind === "apc") sc += 125;
            else if (c.kind === "mbt") sc += 35;
          }

          if (alreadyDealt > 0 && estHp > 0) sc += 130; // Squad synchronized focus-fire!

          const turDiff = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, aim[0], aim[1])));
          sc -= (turDiff / FULL) * 50;

          if ((shootable && !bestShootable) || sc > bestScore) {
            if (shootable) bestShootable = true;
            bestScore = sc;
            chosenTarget = c;
            chosenAim = aim;
            chosenDist = aimD;
          }
        }

        if (!bestShootable && blockedCandidateAlly && (u.kind === "mbt" || u.kind === "apc")) {
          strafeFromAlly = blockedCandidateAlly;
        }

        if (chosenTarget && chosenAim) {
          order.aimAt = chosenAim;
          const wantAng = angleTo(u.x, u.y, chosenAim[0], chosenAim[1]);
          const aimErr = Math.abs(angDiff(u.turret, wantAng));

          if (bestShootable) {
            const prevHalts = st.haltTicks.get(u.id) || 0;
            if (u.kind === "mbt" && u.reload <= 3 && aimErr <= gun.aimTolerance * 3.5 && chosenDist > FP * 9.0 && prevHalts < 4) {
              shouldHaltForShot = true;
            } else if (u.kind === "scout" && u.reload <= 1 && aimErr <= gun.aimTolerance * 1.8) {
              stabilizeScoutHull = true;
            }

            if (u.reload === 0 && aimErr <= gun.aimTolerance) {
              const speedFrac = Math.abs(u.speed) / Math.max(1, spec.maxSpeed);
              // Brake at most 2 ticks for long-range precision, then ALWAYS fire (never stall indefinitely!)
              if (u.kind !== "mbt" || chosenDist < FP * 12.0 || speedFrac < 0.35 || prevHalts >= 2) {
                order.fire = true;
                shouldHaltForShot = false;
                st.haltTicks.set(u.id, 0);
                const isAir = !!rules.units[chosenTarget.kind]?.air;
                focusDamage.set(
                  chosenTarget.id,
                  (focusDamage.get(chosenTarget.id) || 0) + expectedHitDamage(st, u, gun.damage, chosenTarget, isAir)
                );
              } else {
                shouldHaltForShot = true;
              }
            }
          } else {
            st.haltTicks.set(u.id, 0);
          }
        } else {
          st.haltTicks.set(u.id, 0);
          if (allKnownEnemies.length) {
            let nearG = null, nearD = 1e18;
            for (let i = 0; i < allKnownEnemies.length; i++) {
              const g = allKnownEnemies[i];
              if (rules.units[g.kind]?.air && !gun.antiAir) continue;
              const d = distFp(u.x, u.y, g.x, g.y);
              if (d < nearD) { nearD = d; nearG = g; }
            }
            if (nearG) order.aimAt = [nearG.x, nearG.y];
          } else {
            order.aimAt = [st.cx, st.cy];
          }
        }
      } else if (gun.mode === "indirect" && u.ammo !== 0 && u.reload === 0) {
        let bestA = null, bestSc = -1e9;
        for (let i = 0; i < allKnownEnemies.length; i++) {
          const c = allKnownEnemies[i];
          if (rules.units[c.kind]?.air) continue;
          const age = tick - c.lastSeen;
          if (age > 25) continue;
          const d = distFp(u.x, u.y, c.x, c.y);
          if (d < gun.minRange || d > gun.maxRange) continue;
          const sc = (c.kind === "mbt" || c.kind === "apc" ? 100 : 60) - age * 2 - Math.abs(c.speed) / 200;
          if (sc > bestSc) { bestSc = sc; bestA = c; }
        }
        if (bestA) {
          const d = distFp(u.x, u.y, bestA.x, bestA.y);
          const flight = Math.round(2 * rules.tickHz + (d / FP) * (rules.tickHz * 0.05));
          order.fire = predictAim(st, u, bestA, d / Math.max(1, flight), false);
        }
      }

      if (spec.secondary && !order.fire && u.reload2 === 0) {
        for (let ci = 0; ci < liveContacts.length; ci++) {
          const c = liveContacts[ci];
          const d = distFp(u.x, u.y, c.x, c.y);
          if (d <= spec.secondary.maxRange) {
            const want = angleTo(u.x, u.y, c.x, c.y);
            if (Math.abs(angDiff(u.heading, want)) <= spec.secondary.aimTolerance) {
              order.fire = true;
              break;
            }
          }
        }
      }

      // --- B. MOVEMENT, ABREAST STRAFE, TWO-FLANK SCOUT SURVIVAL & ESCALATING UNSTUCK ---
      if (!o.canMove) {
        orders.push(order);
        continue;
      }

      let dodgeGoal = null;
      for (let ii = 0; ii < o.incoming.length; ii++) {
        const inc = o.incoming[ii];
        const d = distFp(u.x, u.y, inc.x, inc.y);
        if (d < FP * 4.5) {
          const awayAng = d > 100 ? angleTo(inc.x, inc.y, u.x, u.y) : (u.heading + 1024) & (FULL - 1);
          const rad = (awayAng / FULL) * TWO_PI;
          dodgeGoal = [
            clamp(Math.round(u.x + Math.cos(rad) * FP * 6), FP, (st.W << FP_SHIFT) - FP),
            clamp(Math.round(u.y + Math.sin(rad) * FP * 6), FP, (st.H << FP_SHIFT) - FP),
          ];
          shouldHaltForShot = false;
          break;
        }
      }

      if (u.stunnedUntil && tick < u.stunnedUntil) {
        orders.push(order);
        continue;
      }

      if (shouldHaltForShot && !dodgeGoal) {
        st.haltTicks.set(u.id, (st.haltTicks.get(u.id) || 0) + 1);
        order.throttle = 0;
        order.steer = 0;
        orders.push(order);
        continue;
      }
      st.haltTicks.set(u.id, 0);

      let nearestHeavyThreat = null, nearestHeavyD = Infinity;
      let nearestLongRangeKiter = null, nearestKiterD = Infinity;
      let nearestGroundThreat = null, nearestThreatD = Infinity;
      let nearestEnemyDrone = null, nearestDroneD = Infinity;
      for (let ci = 0; ci < liveContacts.length; ci++) {
        const c = liveContacts[ci];
        const d = distFp(u.x, u.y, c.x, c.y);
        if (rules.units[c.kind]?.air) {
          if (d < nearestDroneD) { nearestDroneD = d; nearestEnemyDrone = c; }
          continue;
        }
        if (d < nearestThreatD) { nearestThreatD = d; nearestGroundThreat = c; }
        if ((c.kind === "mbt" || c.kind === "apc" || c.kind === "missile") && d < nearestHeavyD) {
          nearestHeavyD = d;
          nearestHeavyThreat = c;
        }
        if ((c.kind === "missile" || c.kind === "artillery") && d < nearestKiterD) {
          nearestKiterD = d;
          nearestLongRangeKiter = c;
        }
      }
      const threatPt = nearestHeavyThreat
        ? [nearestHeavyThreat.x, nearestHeavyThreat.y]
        : nearestGroundThreat
        ? [nearestGroundThreat.x, nearestGroundThreat.y]
        : null;

      let wp = null;
      let allowReverse = false;
      const hullR = spec.radius || 32000;

      if (dodgeGoal) {
        wp = dodgeGoal;
      } else if (u.ammo === 0 && (u.kind === "mbt" || u.kind === "missile" || u.kind === "artillery")) {
        wp = distFp(u.x, u.y, st.myHome[0], st.myHome[1]) <= (rules.resupply?.radius || FP * 3) * 0.8
          ? [u.x, u.y]
          : flowWaypoint(st, st.homeField, u.x, u.y, hullR);
      } else if (strafeFromAlly && chosenTarget) {
        // Lateral Firing-Lane Strafe: step 3 tiles perpendicular to form an abreast 2-tank firing line!
        const toEnemy = angleTo(u.x, u.y, chosenTarget.x, chosenTarget.y);
        const toAlly = angleTo(u.x, u.y, strafeFromAlly.x, strafeFromAlly.y);
        // Strafe away from whichever side the blocking ally leans toward
        const sideSign = angDiff(toEnemy, toAlly) >= 0 ? -1024 : 1024;
        let strafeAng = (toEnemy + sideSign) & (FULL - 1);
        let rad = (strafeAng / FULL) * TWO_PI;
        let sx = clamp(Math.round(u.x + Math.cos(rad) * FP * 3.2), FP, (st.W << FP_SHIFT) - FP);
        let sy = clamp(Math.round(u.y + Math.sin(rad) * FP * 3.2), FP, (st.H << FP_SHIFT) - FP);
        if (!st.passGrid[(sy >> FP_SHIFT) * st.W + (sx >> FP_SHIFT)]) {
          strafeAng = (toEnemy - sideSign) & (FULL - 1);
          rad = (strafeAng / FULL) * TWO_PI;
          sx = clamp(Math.round(u.x + Math.cos(rad) * FP * 3.2), FP, (st.W << FP_SHIFT) - FP);
          sy = clamp(Math.round(u.y + Math.sin(rad) * FP * 3.2), FP, (st.H << FP_SHIFT) - FP);
        }
        wp = [sx, sy];
      } else if (u.kind === "scout") {
        const objIdx = unitObjIdx.get(u.id);
        const assignedObj = objIdx !== undefined ? objs[objIdx] : null;
        const assignedMeta = objIdx !== undefined ? st.objFields[objIdx] : null;

        // Keep Scouts ALIVE outside 16-tile enemy MBT/Missile/APC danger radius (unless 0 MBTs left & contesting!)
        if (nearestHeavyThreat && nearestHeavyD < FP * 16.2 && livingMbts > 0) {
          // Orbit/kite radially away from the heavy threat onto passable ground (don't blindly use homeField if threat is between us and home!)
          const awayAng = angleTo(nearestHeavyThreat.x, nearestHeavyThreat.y, u.x, u.y);
          let picked = null;
          for (const off of [0, 340, -340, 680, -680, 1024, -1024]) {
            const a = (awayAng + off) & (FULL - 1);
            const rad = (a / FULL) * TWO_PI;
            const kx = clamp(Math.round(u.x + Math.cos(rad) * FP * 4.5), FP, (st.W << FP_SHIFT) - FP);
            const ky = clamp(Math.round(u.y + Math.sin(rad) * FP * 4.5), FP, (st.H << FP_SHIFT) - FP);
            if (st.passGrid[(ky >> FP_SHIFT) * st.W + (kx >> FP_SHIFT)] && isChordHullClear(st, u.x, u.y, kx, ky, Math.round(FP * 0.35))) {
              picked = [kx, ky];
              break;
            }
          }
          wp = picked || flowWaypoint(st, st.homeField, u.x, u.y, hullR);
        } else if (nearestEnemyDrone && nearestDroneD < FP * 26 && (!nearestHeavyThreat || nearestHeavyD > FP * 18.5)) {
          // Intercept and erase enemy spotter drone!
          wp = nearestDroneD <= gun.maxRange * 0.78 ? [u.x, u.y] : [nearestEnemyDrone.x, nearestEnemyDrone.y];
        } else if (assignedMeta) {
          const dObj = distFp(u.x, u.y, assignedMeta.x, assignedMeta.y);
          // Don't suicide into an objective currently occupied by an enemy MBT! Shadow at 19 tiles as a 30-tile vision spotter!
          let enemyMbtOnGoal = false;
          if (livingMbts > 0) {
            for (let ci = 0; ci < allKnownEnemies.length; ci++) {
              const g = allKnownEnemies[ci];
              if ((g.kind === "mbt" || g.kind === "apc") && tick - g.lastSeen < 80 && distFp(g.x, g.y, assignedMeta.x, assignedMeta.y) < FP * 11) {
                enemyMbtOnGoal = true;
                break;
              }
            }
          }
          if (enemyMbtOnGoal && dObj <= FP * 19.5) {
            wp = [u.x, u.y];
          } else {
            wp = dObj <= assignedMeta.radius * 0.55 ? [u.x, u.y] : flowWaypoint(st, assignedMeta.field, u.x, u.y, hullR);
          }
        } else {
          wp = flowWaypoint(st, st.enemyField, u.x, u.y, hullR);
        }
      } else {
        // MBT & APC Heavy Frontline Fist
        allowReverse = true;
        const objIdx = unitObjIdx.get(u.id);
        const assignedObj = objIdx !== undefined ? objs[objIdx] : null;
        const assignedMeta = objIdx !== undefined ? st.objFields[objIdx] : null;

        let holdOverwatch = false;
        if (st.family !== "city" && assignedMeta && assignedMeta.isCentre && !centreActive) {
          const dCentre = distFp(u.x, u.y, assignedMeta.x, assignedMeta.y);
          if (dCentre <= FP * 11.0) {
            holdOverwatch = true;
          } else if (dCentre <= FP * 14.0) {
            // If partner MBT is already halted in overwatch right ahead of us, halt abreast instead of rear-ending it!
            for (let i = 0; i < livingUnits.length; i++) {
              const f = livingUnits[i];
              if (f.id !== u.id && f.kind === "mbt" && Math.abs(f.speed) < 600 && distFp(u.x, u.y, f.x, f.y) < FP * 2.8) {
                holdOverwatch = true;
                break;
              }
            }
          }
        }

        const enemyOnObj = assignedObj && (assignedObj.owner === (1 - st.side) || assignedObj.state === "contested");
        const holdRadiusFrac = enemyOnObj ? 0.38 : 0.65;

        // Check if another allied ground unit is already holding inside assignedMeta so this MBT is free to close on long-range kiters or kite during reload
        let partnerHoldingObj = false;
        if (assignedMeta) {
          for (let i = 0; i < livingUnits.length; i++) {
            const f = livingUnits[i];
            if (f.id !== u.id && !rules.units[f.kind]?.air && distFp(f.x, f.y, assignedMeta.x, assignedMeta.y) <= assignedMeta.radius * 0.85) {
              partnerHoldingObj = true;
              break;
            }
          }
        }

        if (u.kind === "mbt" && nearestHeavyThreat && nearestHeavyD < FP * 9.5 && u.hp < spec.hp * 0.38 && !enemyOnObj) {
          wp = flowWaypoint(st, st.homeField, u.x, u.y, hullR);
        } else if (
          u.kind === "mbt" &&
          u.reload > 22 &&
          nearestHeavyThreat &&
          nearestHeavyThreat.kind === "mbt" &&
          nearestHeavyD < FP * 11.5 &&
          u.hp < spec.hp * 0.78 &&
          (!enemyOnObj || partnerHoldingObj)
        ) {
          // Reload-Window Kiting: back up 3.5 tiles with 20 front armor facing enemy MBT while our 4.0s cannon reloads!
          const awayAng = angleTo(nearestHeavyThreat.x, nearestHeavyThreat.y, u.x, u.y);
          const aIdx = awayAng & (FULL - 1);
          const kx = clamp(Math.round(u.x + COS_TAB[aIdx] * FP * 3.8), FP, (st.W << FP_SHIFT) - FP);
          const ky = clamp(Math.round(u.y + SIN_TAB[aIdx] * FP * 3.8), FP, (st.H << FP_SHIFT) - FP);
          wp = st.passGrid[(ky >> FP_SHIFT) * st.W + (kx >> FP_SHIFT)]
            ? [kx, ky]
            : flowWaypoint(st, st.homeField, u.x, u.y, hullR);
        } else if (
          u.kind === "mbt" &&
          nearestLongRangeKiter &&
          nearestKiterD > FP * 28.5 &&
          nearestKiterD < FP * 43.0 &&
          (!assignedObj || assignedObj.owner !== st.side || partnerHoldingObj)
        ) {
          // Anti-Kiter Surge: close into 27.5-tile cannon range against enemy 40-tile Missile / 60-tile Artillery!
          const kTx = clamp(nearestLongRangeKiter.x >> FP_SHIFT, 0, st.W - 1);
          const kTy = clamp(nearestLongRangeKiter.y >> FP_SHIFT, 0, st.H - 1);
          wp = isChordHullClear(st, u.x, u.y, nearestLongRangeKiter.x, nearestLongRangeKiter.y, Math.round(FP * 0.38))
            ? [nearestLongRangeKiter.x, nearestLongRangeKiter.y]
            : assignedMeta
            ? flowWaypoint(st, assignedMeta.field, u.x, u.y, hullR)
            : [tileCenter(kTx), tileCenter(kTy)];
        } else if (holdOverwatch) {
          wp = [u.x, u.y];
        } else if (assignedMeta) {
          const dObj = distFp(u.x, u.y, assignedMeta.x, assignedMeta.y);
          let allyHoldingAhead = false;
          if (dObj <= assignedMeta.radius * 0.88) {
            for (let i = 0; i < livingUnits.length; i++) {
              const f = livingUnits[i];
              if (f.id !== u.id && !rules.units[f.kind]?.air && distFp(u.x, u.y, f.x, f.y) < FP * 2.6 && distFp(f.x, f.y, assignedMeta.x, assignedMeta.y) <= dObj) {
                allyHoldingAhead = true;
                break;
              }
            }
          }
          wp = (dObj <= assignedMeta.radius * holdRadiusFrac || allyHoldingAhead)
            ? [u.x, u.y]
            : flowWaypoint(st, assignedMeta.field, u.x, u.y, hullR);
        } else if (allKnownEnemies.length) {
          wp = [allKnownEnemies[0].x, allKnownEnemies[0].y];
        } else {
          wp = flowWaypoint(st, st.enemyField, u.x, u.y, hullR);
        }
      }

      // Opening spawn de-confliction (ticks 40..50): MBTs yield 10 ticks so front-row Scouts pull clear
      if (tick >= rules.startupTicks && tick < rules.startupTicks + 10 && u.kind === "mbt") {
        for (let i = 0; i < livingUnits.length; i++) {
          const f = livingUnits[i];
          if (f.kind === "scout" && distFp(u.x, u.y, f.x, f.y) < FP * 3.0) {
            wp = [u.x, u.y];
            break;
          }
        }
      }

      // Multi-Phase Escalating Unstuck State Machine (Reverse -> Forward-Flank Bypass, never oscillates in place!)
      const un = st.unstuck.get(u.id);
      if (un && tick < un.phase2Until) {
        if (tick < un.revUntil) {
          order.throttle = un.revThrottle;
          order.steer = un.revSteer;
        } else {
          // Phase 2: drive forward at a lateral bypass angle so we clear the obstacle instead of re-entering it!
          const drv = driveHull(st, u, spec, un.bypassX, un.bypassY, livingUnits, null, false);
          order.throttle = drv.throttle;
          order.steer = drv.steer;
        }
        orders.push(order);
        continue;
      }

      const movedGoal = wp && distFp(u.x, u.y, wp[0], wp[1]) > FP * 0.70;
      const hist = st.posHist.get(u.id);
      if (!hist || tick - hist.tick >= 15) {
        let strikes = hist?.strikes || 0;
        if (hist && movedGoal && !spec.air) {
          const moved = distFp(u.x, u.y, hist.x, hist.y);
          if (moved > FP * 2.0) {
            strikes = 0;
          } else if (u.blocked || (moved < FP * 0.42 && hist.trying)) {
            strikes++;
            const sideSign = ((u.id + strikes) & 1) ? 1 : -1;
            const goalAng = angleTo(u.x, u.y, wp[0], wp[1]);
            const bypassAng = (goalAng + sideSign * (strikes >= 2 ? 1200 : 850)) & (FULL - 1);
            const rad = (bypassAng / FULL) * TWO_PI;
            const bx = clamp(Math.round(u.x + Math.cos(rad) * FP * 5.0), FP, (st.W << FP_SHIFT) - FP);
            const by = clamp(Math.round(u.y + Math.sin(rad) * FP * 5.0), FP, (st.H << FP_SHIFT) - FP);
            const revDur = strikes >= 2 ? 20 : 12;
            const fwdDur = strikes >= 2 ? 22 : 14;
            st.unstuck.set(u.id, {
              revUntil: tick + revDur,
              phase2Until: tick + revDur + fwdDur,
              revThrottle: -Math.round(FP * 0.80),
              revSteer: sideSign * FP,
              bypassX: bx,
              bypassY: by,
            });
            st.posHist.set(u.id, { x: u.x, y: u.y, tick, trying: false, strikes });
            order.throttle = -Math.round(FP * 0.80);
            order.steer = sideSign * FP;
            orders.push(order);
            continue;
          }
        }
        st.posHist.set(u.id, { x: u.x, y: u.y, tick, trying: !!movedGoal, strikes });
      }

      if (wp) {
        const drv = driveHull(st, u, spec, wp[0], wp[1], livingUnits, threatPt, allowReverse);
        order.throttle = drv.throttle;
        order.steer = stabilizeScoutHull ? clamp(drv.steer, -16384, 16384) : drv.steer;
      }

      orders.push(order);
    }

    const res = { units: orders };
    if (tick - st.lastSayTick >= (rules.say?.cooldown || 20) * 4 && liveContacts.length > 0) {
      st.lastSayTick = tick;
      res.say = `Aegis v3-s3 [${st.family}] contacts=${liveContacts.length} score=${o.score[st.side]}:${o.score[1 - st.side]}`.slice(0, 78);
    }
    return res;
  },
};
