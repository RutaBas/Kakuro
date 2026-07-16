/*
 * generator.js — solver-backed Kakuro puzzle generator.
 *
 * Pipeline (solver-first; difficulty on the fast model = grid size + run length;
 * every accepted board is unique AND no-guess):
 *   1. Build a connected, interlocking wall/white skeleton whose every run has
 *      length 2..9 (no length-1 giveaway runs) — `genConnected`.
 *   2. Fill a valid full solution — constructively (anchor-biased target sums,
 *      `fillAnchoredSolution`) for high no-guess yield, falling back to a plain
 *      random fill (`fillSolution`).
 *   3. Derive each run's clue sum from that solution.
 *   4. Accept iff pure deductive propagation solves it (`propagationSolvesStrong`)
 *      — a board it solves is necessarily uniquely solvable AND requires no
 *      guessing. No exact technique-tier matching (that path was slow and
 *      mis-calibrated; abandoned per project memory).
 *
 * Deterministic in the seed (mulberry32), so a given (tier, seed) always yields
 * the same puzzle. Runs in the browser and under Node (guarded deps).
 */

if (typeof module !== "undefined" && module.exports) {
  Object.assign(global, require("./combos.js"));
  Object.assign(global, require("./board.js"));
  Object.assign(global, require("./solver.js"));
}

// ── Spark difficulty ladder: id, label, grid size, required technique tier ────
// Difficulty is graded by grid size + run length (the "fast model"): every
// served puzzle is unique and solvable by pure propagation (no guessing);
// harder tiers are larger with longer runs. `maxRun` caps run length so the
// board stays propagation-solvable (high generation hit-rate). `density` adds
// extra interior walls beyond what run-capping requires.
// The size ladder (7→12) is made generatable by the constructive
// propagation-forced fill (see `constructForcedSolution`) over connected,
// interlocking skeletons (see `genConnected`): every served puzzle is unique +
// no-guess (gated by `propagationSolvesStrong`). Difficulty rises by grid size
// (the fast model). `density` is a *yield* knob — the fraction of interior cells
// walled; higher density means shorter runs, more crossings, and more forcing,
// so larger boards use a bit more of it to keep construction fast.
const SPARK_TIERS = [
  { id: "flicker", name: "Flicker", size: 7, tier: 1, density: 0.24 },
  { id: "spark", name: "Spark", size: 8, tier: 2, density: 0.26 },
  { id: "current", name: "Current", size: 9, tier: 3, density: 0.28 },
  { id: "surge", name: "Surge", size: 10, tier: 4, density: 0.3 },
  { id: "bolt", name: "Bolt", size: 11, tier: 5, density: 0.32 },
  { id: "overload", name: "Overload", size: 12, tier: 6, density: 0.32 },
];

function tierConfig(idOrTier) {
  return (
    SPARK_TIERS.find((t) => t.id === idOrTier) ||
    SPARK_TIERS.find((t) => t.tier === idOrTier) ||
    null
  );
}

// ── Seeded PRNG ───────────────────────────────────────────────────────────────
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (rng, n) => Math.floor(rng() * n);
function shuffle(rng, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(rng, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ── Skeleton helpers ─────────────────────────────────────────────────────────
// A skeleton is a boolean grid `white[r][c]`. Row 0 and column 0 are always
// walls (clue headers), so white cells live in rows/cols ≥ 1.

function horizontalSpan(white, r, c) {
  let s = c;
  while (s - 1 >= 0 && white[r][s - 1]) s--;
  let e = c;
  while (e + 1 < white[r].length && white[r][e + 1]) e++;
  return [s, e];
}
function verticalSpan(white, r, c) {
  let s = r;
  while (s - 1 >= 0 && white[s - 1][c]) s--;
  let e = r;
  while (e + 1 < white.length && white[e + 1][c]) e++;
  return [s, e];
}

/** May cell (r,c) become a wall without leaving any length-1 run behind? */
function canWall(white, r, c) {
  const [hs, he] = horizontalSpan(white, r, c);
  const left = c - hs;
  const right = he - c;
  if ((left !== 0 && left < 2) || (right !== 0 && right < 2)) return false;
  const [vs, ve] = verticalSpan(white, r, c);
  const top = r - vs;
  const bottom = ve - r;
  if ((top !== 0 && top < 2) || (bottom !== 0 && bottom < 2)) return false;
  return true;
}

/** True once every white run (horizontal and vertical) has length 2..9. */
function skeletonValid(white) {
  const rows = white.length;
  const cols = white[0].length;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      if (!white[r][c]) continue;
      const [hs, he] = horizontalSpan(white, r, c);
      const [vs, ve] = verticalSpan(white, r, c);
      const hlen = he - hs + 1;
      const vlen = ve - vs + 1;
      if (hlen < 2 || hlen > 9 || vlen < 2 || vlen > 9) return false;
    }
  return true;
}

/**
 * Irregular interlocked skeleton. Starts all-white interior, cuts any run
 * longer than 9, then sprinkles extra walls — always preserving the "no
 * length-1 run" invariant. Returns null if it can't cut a long run legally.
 */
function genIrregular(rng, rows, cols, density, maxRun = 9) {
  const cap = Math.min(9, Math.max(2, maxRun));
  const white = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => r >= 1 && c >= 1)
  );

  // 1. Cut every run longer than the cap.
  const cutLongRuns = () => {
    for (let guard = 0; guard < rows * cols * 4; guard++) {
      let cut = false;
      for (let r = 1; r < rows && !cut; r++)
        for (let c = 1; c < cols && !cut; c++) {
          if (!white[r][c]) continue;
          const [hs, he] = horizontalSpan(white, r, c);
          if (he - hs + 1 > cap) {
            if (!placeCutInRange(white, r, hs, he, true, rng, cap)) return false;
            cut = true;
          }
          if (cut) break;
          const [vs, ve] = verticalSpan(white, r, c);
          if (ve - vs + 1 > cap) {
            if (!placeCutInRange(white, c, vs, ve, false, rng, cap)) return false;
            cut = true;
          }
        }
      if (!cut) return true;
    }
    return true;
  };
  if (!cutLongRuns()) return null;

  // 2. Sprinkle extra walls up to the target density.
  const interior = (rows - 1) * (cols - 1);
  const target = Math.floor(interior * density);
  const positions = [];
  for (let r = 1; r < rows; r++) for (let c = 1; c < cols; c++) positions.push([r, c]);
  shuffle(rng, positions);
  let added = 0;
  for (const [r, c] of positions) {
    if (added >= target) break;
    if (white[r][c] && canWall(white, r, c)) {
      white[r][c] = false;
      added++;
    }
  }

  return skeletonValid(white) ? white : null;
}

/** Place one wall inside a too-long run (fixed row or column) keeping runs ≥2 and ≤9. */
function placeCutInRange(white, fixed, lo, hi, horizontal, rng, cap = 9) {
  // A cut at position p splits [lo,hi] into [lo,p-1] and [p+1,hi]; both parts
  // must be length ≥2, and the wall must be legal in the crossing direction.
  // Prefer cuts that leave at least one part within the cap so we converge.
  const candidates = [];
  for (let p = lo + 2; p <= hi - 2; p++) {
    const leftLen = p - lo;
    const rightLen = hi - p;
    if (leftLen < 2 || rightLen < 2) continue;
    const r = horizontal ? fixed : p;
    const c = horizontal ? p : fixed;
    if (!canWall(white, r, c)) continue;
    const good = leftLen <= cap && rightLen <= cap;
    candidates.push({ r, c, good });
  }
  if (!candidates.length) return false;
  const good = candidates.filter((x) => x.good);
  const pick = (good.length ? good : candidates)[randInt(rng, (good.length ? good : candidates).length)];
  white[pick.r][pick.c] = false;
  return true;
}

/**
 * Guaranteed-valid fallback: a "windowpane" of white rectangular blocks (each
 * side 2..9) separated by single wall lines. Always passes skeletonValid.
 */
function genWindowpane(rng, rows, cols) {
  const white = Array.from({ length: rows }, () => Array(cols).fill(false));
  const widths = partition(rng, cols - 1); // interior width
  const heights = partition(rng, rows - 1); // interior height
  let r0 = 1;
  for (const h of heights) {
    let c0 = 1;
    for (const w of widths) {
      for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) white[r][c] = true;
      c0 += w + 1; // wall column between blocks
    }
    r0 += h + 1; // wall row between blocks
  }
  return white;
}

/** Partition `total` into block sizes of 2..9 separated by single gaps (walls). */
function partition(rng, total) {
  const parts = [];
  let remaining = total;
  while (remaining >= 2) {
    // leave room so the last block is ≥2 after its preceding gap
    const maxHere = Math.min(9, remaining);
    let size = 2 + randInt(rng, maxHere - 1); // 2..maxHere
    if (remaining - size === 1) size = Math.max(2, size - 1); // avoid leftover of 1
    if (size > remaining) size = remaining;
    parts.push(size);
    remaining -= size + 1; // consume the gap
  }
  return parts.length ? parts : [Math.min(total, 9)];
}

/**
 * Connected, interlocking skeleton (the workhorse). Start all-white interior,
 * then place walls at random legal positions (never creating a length-1 run) up
 * to `density`, and finally cut any run still longer than 9. Unlike the
 * windowpane layout — whose blocks are isolated by walls, so each block is an
 * independent, usually non-unique sub-puzzle — here runs interlock across the
 * whole board, so the constructive solver's forcing cascades globally. That
 * global cascade is what makes no-guess boards generatable past ~8×8. Higher
 * density → shorter runs, more crossings, higher construction yield.
 */
function genConnected(rng, rows, cols, density) {
  const white = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => r >= 1 && c >= 1)
  );
  const positions = [];
  for (let r = 1; r < rows; r++) for (let c = 1; c < cols; c++) positions.push([r, c]);
  shuffle(rng, positions);
  const target = Math.floor((rows - 1) * (cols - 1) * density);
  let added = 0;
  for (const [r, c] of positions) {
    if (added >= target) break;
    if (white[r][c] && canWall(white, r, c)) {
      white[r][c] = false;
      added++;
    }
  }
  // Cut any run still longer than 9 so skeletonValid passes.
  for (let guard = 0; guard < rows * cols; guard++) {
    let cut = false;
    for (let r = 1; r < rows && !cut; r++)
      for (let c = 1; c < cols && !cut; c++) {
        if (!white[r][c]) continue;
        const [hs, he] = horizontalSpan(white, r, c);
        if (he - hs + 1 > 9) {
          for (let p = hs + 2; p <= he - 2; p++) {
            if (p - hs >= 2 && he - p >= 2 && canWall(white, r, p)) {
              white[r][p] = false;
              cut = true;
              break;
            }
          }
        }
        if (cut) break;
        const [vs, ve] = verticalSpan(white, r, c);
        if (ve - vs + 1 > 9) {
          for (let p = vs + 2; p <= ve - 2; p++) {
            if (p - vs >= 2 && ve - p >= 2 && canWall(white, p, c)) {
              white[p][c] = false;
              cut = true;
              break;
            }
          }
        }
      }
    if (!cut) break;
  }
  return skeletonValid(white) ? white : null;
}

// ── Run structure from a skeleton (independent of clue sums) ─────────────────
function structureOf(white) {
  const rows = white.length;
  const cols = white[0].length;
  const across = [];
  const down = [];
  const cellAcross = {}; // "r,c" -> across-run index
  const cellDown = {};
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!white[r][c]) continue;
      if (c === 0 || !white[r][c - 1]) {
        const cells = [];
        let cc = c;
        while (cc < cols && white[r][cc]) {
          cells.push({ r, c: cc });
          cellAcross[`${r},${cc}`] = across.length;
          cc++;
        }
        across.push({ clue: { r, c: c - 1 }, cells });
      }
    }
  }
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      if (!white[r][c]) continue;
      if (r === 0 || !white[r - 1][c]) {
        const cells = [];
        let rr = r;
        while (rr < rows && white[rr][c]) {
          cells.push({ r: rr, c });
          cellDown[`${rr},${c}`] = down.length;
          rr++;
        }
        down.push({ clue: { r: r - 1, c }, cells });
      }
    }
  }
  return { across, down, cellAcross, cellDown };
}

/**
 * Fill a valid full solution: assign each white cell a digit 1..9 so that every
 * run has all-distinct digits (no sum target yet). Backtracking with random
 * candidate order. Returns a values grid, or null (should not happen for valid
 * skeletons).
 */
function fillSolution(white, struct, rng) {
  const rows = white.length;
  const cols = white[0].length;
  const grid = Array.from({ length: rows }, () => Array(cols).fill(0));
  const usedAcross = struct.across.map(() => 0); // digit-mask used in each run
  const usedDown = struct.down.map(() => 0);
  const cells = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (white[r][c]) cells.push({ r, c });

  let steps = 0;
  const MAX_STEPS = 200000; // bail on a pathological skeleton instead of stalling
  const solve = (i) => {
    if (++steps > MAX_STEPS) return false;
    if (i === cells.length) return true;
    const { r, c } = cells[i];
    const ai = struct.cellAcross[`${r},${c}`];
    const di = struct.cellDown[`${r},${c}`];
    const forbidden = usedAcross[ai] | usedDown[di];
    const digits = shuffle(rng, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const d of digits) {
      const b = bit(d);
      if (forbidden & b) continue;
      grid[r][c] = d;
      usedAcross[ai] |= b;
      usedDown[di] |= b;
      if (solve(i + 1)) return true;
      grid[r][c] = 0;
      usedAcross[ai] &= ~b;
      usedDown[di] &= ~b;
    }
    return false;
  };
  return solve(0) ? grid : null;
}

// ── Constructive (propagation-forced) solution fill ──────────────────────────
// The random `fillSolution` above yields no-guess boards only at ~7×7 (see
// memory: kakuro-generator-hard-problem): a uniformly random solution is almost
// never *uniquely recoverable* from its clue sums (empirically <0.1% even at
// 7×7), so rejection sampling doesn't scale. The lever isn't which clues to
// remove (Kakuro has none) but which SOLUTION to build — one whose full clue set
// propagation forces.
//
// So build the solution as the OUTPUT of propagation. Assign clue sums to runs
// one at a time, each time choosing a sum consistent with the current candidate
// masks that FORCES the most cells; propagate (arc-consistency + all-different)
// after each. When propagation reaches all-singletons we have a solution that is
// already forced by the assigned subset of clues. Deriving the remaining runs'
// sums from that solution only adds correct constraints, which can prune but
// never un-force — so the full puzzle is guaranteed uniquely solvable with NO
// guessing (passes even the weak propagation ladder). Uses the solver's exported
// `runAllowed` / `hasPerfectMatching` (ambient globals in the browser).

/**
 * Construct a full solution grid that is propagation-forced by its clue sums,
 * or null if this skeleton/rng draw dead-ends (caller retries / falls back).
 */
function constructForcedSolution(white, struct, rng, opts = {}) {
  const rows = white.length;
  const cols = white[0].length;
  const idxOf = new Map();
  const cells = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      if (white[r][c]) {
        idxOf.set(`${r},${c}`, cells.length);
        cells.push({ r, c });
      }
  const N = cells.length;
  const cand = new Array(N).fill(FULL_MASK);

  const mkRun = (runCells) => ({
    idxs: runCells.map(({ r, c }) => idxOf.get(`${r},${c}`)),
    len: runCells.length,
    sum: null,
  });
  const runs = [];
  for (const run of struct.across) runs.push(mkRun(run.cells));
  for (const run of struct.down) runs.push(mkRun(run.cells));

  const contradiction = () => cand.some((m) => m === 0);
  const allSingle = () => cand.every((m) => popcount(m) === 1);

  function propagateLocal() {
    let changed = true;
    let guard = 0;
    while (changed && !contradiction() && guard < 2000) {
      guard++;
      changed = false;
      for (const run of runs) {
        if (run.sum != null) {
          const allowed = runAllowed(run.sum, run.idxs, cand); // arc-consistency (sum+alldiff)
          for (let i = 0; i < run.idxs.length; i++) {
            const idx = run.idxs[i];
            const nc = cand[idx] & allowed[i];
            if (nc !== cand[idx]) {
              cand[idx] = nc;
              changed = true;
            }
          }
        } else {
          // Unassigned run: all-different only — singletons clear their bit from siblings.
          let single = 0;
          for (const idx of run.idxs) if (popcount(cand[idx]) === 1) single |= cand[idx];
          for (const idx of run.idxs) {
            if (popcount(cand[idx]) === 1) continue;
            const nc = cand[idx] & ~single;
            if (nc !== cand[idx]) {
              cand[idx] = nc;
              changed = true;
            }
          }
        }
      }
    }
  }

  // Backtracking search over clue-sum assignments, propagating after each and
  // branching to the sum that forces the most cells first. A leaf where every
  // cell is singleton is a forced solution.
  let steps = 0;
  // Limited backtracking: bail fast and let the caller retry a fresh skeleton —
  // many cheap attempts beat one deep search. Tuned per size by the caller.
  const stepBudget = opts.stepBudget || 400;

  function search() {
    if (++steps > stepBudget) return false;
    propagateLocal();
    if (contradiction()) return false;
    if (allSingle()) return true;

    // Choose the unassigned run with the most still-ambiguous cells to pin next.
    let R = null;
    let bestAmb = 0;
    for (const run of runs) {
      if (run.sum != null) continue;
      let amb = 0;
      for (const idx of run.idxs) if (popcount(cand[idx]) > 1) amb++;
      if (amb > bestAmb) {
        bestAmb = amb;
        R = run;
      }
    }
    if (!R) return false; // every run assigned yet not singleton → not forced

    // Feasible sums for R, scored by how much they force (runAllowed subsumes the
    // matching-feasibility check: an infeasible sum empties a cell → skipped).
    const scored = [];
    for (let s = 1; s <= 45; s++) {
      const cs = combosFor(s, R.len);
      if (!cs.length) continue;
      const allowed = runAllowed(s, R.idxs, cand);
      let ok = true;
      let singles = 0;
      let reduced = 0;
      for (let i = 0; i < R.idxs.length; i++) {
        const nc = cand[R.idxs[i]] & allowed[i];
        if (nc === 0) {
          ok = false;
          break;
        }
        if (popcount(nc) === 1) singles++;
        reduced += popcount(cand[R.idxs[i]]) - popcount(nc);
      }
      if (!ok) continue;
      // Random jitter breaks ties so different seeds explore different orders
      // (→ variety in the generated puzzles).
      scored.push({ sum: s, score: singles * 10 + reduced + (cs.length === 1 ? 5 : 0) + rng() * 0.9 });
    }
    if (!scored.length) return false;
    scored.sort((a, b) => b.score - a.score);

    const snapshot = cand.slice();
    for (const f of scored) {
      R.sum = f.sum;
      if (search()) return true;
      for (let i = 0; i < cand.length; i++) cand[i] = snapshot[i]; // undo
      R.sum = null;
    }
    return false;
  }

  if (!search()) return null;
  const grid = Array.from({ length: rows }, () => Array(cols).fill(0));
  for (let i = 0; i < N; i++) {
    const { r, c } = cells[i];
    grid[r][c] = digitsOf(cand[i])[0];
  }
  return grid;
}

/** Turn a skeleton + solution into a puzzle definition (grid tokens + solution). */
function deriveDef(white, struct, solution) {
  const rows = white.length;
  const cols = white[0].length;
  const across = {}; // "r,c" of clue -> across sum
  const down = {};
  for (const run of struct.across) {
    const sum = run.cells.reduce((a, { r, c }) => a + solution[r][c], 0);
    across[`${run.clue.r},${run.clue.c}`] = sum;
  }
  for (const run of struct.down) {
    const sum = run.cells.reduce((a, { r, c }) => a + solution[r][c], 0);
    down[`${run.clue.r},${run.clue.c}`] = sum;
  }
  const grid = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    for (let c = 0; c < cols; c++) {
      if (white[r][c]) {
        row.push(".");
      } else {
        const a = across[`${r},${c}`] || 0;
        const d = down[`${r},${c}`] || 0;
        row.push(a || d ? [a, d] : "X");
      }
    }
    grid.push(row);
  }
  return { rows, cols, grid, solution: solution.map((row) => row.slice()) };
}

/**
 * Generate one puzzle for a Spark tier (id or tier number).
 * @returns {{def, solution, tier, size, seed, tierId} | null}
 */
function generatePuzzle(idOrTier, seed, opts = {}) {
  const cfg = tierConfig(idOrTier);
  if (!cfg) throw new Error(`generator: unknown tier ${idOrTier}`);
  const maxAttempts = opts.maxAttempts || 300;
  const deadline = opts.deadline || Infinity; // Date.now() ms hard stop
  const rng = mulberry32(seed >>> 0);
  const size = cfg.size;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (Date.now() > deadline) return null;
    // Connected, interlocking skeleton so the constructive fill's forcing
    // cascades globally (windowpane's isolated blocks don't construct past ~8×8).
    const white = genConnected(rng, size, size, cfg.density);
    if (!white) continue;

    const struct = structureOf(white);
    // Constructive propagation-forced fill — a board it builds is unique +
    // no-guess by construction. If it can't build one on this skeleton, retry.
    const solution = constructForcedSolution(white, struct, rng);
    if (!solution) continue;

    const def = deriveDef(white, struct, solution);
    const board = createBoard(def);
    const { runs } = extractRuns(board);

    // Accept iff deductive propagation (no search) solves it → unique AND
    // no-guess. Uses the strong ladder (basic + arc + naked/hidden subsets).
    const solved = propagationSolvesStrong(board, runs);
    if (!solved) continue;

    return { def, solution: def.solution, tier: cfg.tier, size, seed: seed >>> 0, tierId: cfg.id };
  }
  return null;
}

/* ── Node export half ── */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    SPARK_TIERS,
    tierConfig,
    mulberry32,
    genIrregular,
    genWindowpane,
    genConnected,
    structureOf,
    skeletonValid,
    fillSolution,
    constructForcedSolution,
    deriveDef,
    generatePuzzle,
  };
}
