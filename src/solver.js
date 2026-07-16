/*
 * solver.js — Kakuro constraint solver.
 *
 * Provides three things the rest of the game relies on:
 *   1. Constraint propagation over per-cell candidate masks (arc consistency on
 *      each run's alldiff + sum constraint, via bipartite matching).
 *   2. A graded logical solver that reports the hardest technique tier (1..6)
 *      needed to solve a puzzle by deduction alone — this is how difficulty is
 *      defined, per the playbook (technique required, not cell sparseness).
 *   3. A backtracking solver used only to prove uniqueness / produce the full
 *      solution — never as a difficulty technique.
 *
 * Technique ladder (cumulative; tier T runs techniques 1..T):
 *   T1 basicSingles   — prune using only already-singleton cells' combos
 *   T2 arcConsistency — full matching-based generalized arc consistency
 *   T3 nakedSubsets   — naked pairs/triples within a run
 *   T4 hiddenSubsets  — hidden singles/pairs within a run
 *   T5 forcingLite    — depth-1 hypothesis testing with T1–T3 propagation
 *   T6 forcingFull    — depth-1 hypothesis testing with T1–T4 propagation
 *
 * Runs in the browser (ambient globals from earlier <script> tags) and under
 * Node. Dependencies are pulled in ONLY behind the Node guard and assigned onto
 * `global` — never redeclared — so the browser's shared script scope is fine.
 */

if (typeof module !== "undefined" && module.exports) {
  Object.assign(global, require("./combos.js"));
  Object.assign(global, require("./board.js"));
}

/**
 * Build the mutable solver state from a board + its runs.
 * Empty cells are indexed 0..N-1; each holds a candidate mask (bits 1..9).
 * Cells that already carry a value start pinned to that single digit.
 */
function makeState(board, runs) {
  const idxOf = new Map(); // "r,c" -> cell index
  const cells = []; // { r, c }
  for (let r = 0; r < board.rows; r++) {
    for (let c = 0; c < board.cols; c++) {
      const cell = board.cells[r][c];
      if (cell.type === CELL.EMPTY) {
        idxOf.set(`${r},${c}`, cells.length);
        cells.push({ r, c });
      }
    }
  }
  const cand = new Array(cells.length).fill(FULL_MASK);
  for (let i = 0; i < cells.length; i++) {
    const { r, c } = cells[i];
    const v = board.cells[r][c].value || 0;
    if (v > 0) cand[i] = bit(v);
  }
  const stateRuns = runs.map((run) => ({
    sum: run.sum,
    idxs: run.cells.map(({ r, c }) => idxOf.get(`${r},${c}`)),
  }));
  return { cand, runs: stateRuns, cells, idxOf };
}

function cloneState(state) {
  return { cand: state.cand.slice(), runs: state.runs, cells: state.cells, idxOf: state.idxOf };
}

function hasContradiction(state) {
  return state.cand.some((m) => m === 0);
}

function allSingletons(state) {
  return state.cand.every((m) => popcount(m) === 1);
}

// ── Bipartite matching: can `digits` be assigned to distinct cells whose
//    candidate masks allow them? Used by arc consistency. ─────────────────────
function hasPerfectMatching(digits, idxs, cand) {
  const matchDigitForCell = new Array(idxs.length).fill(-1);
  const tryAssign = (di, seen) => {
    for (let ci = 0; ci < idxs.length; ci++) {
      if (cand[idxs[ci]] & bit(digits[di]) && !seen[ci]) {
        seen[ci] = true;
        if (matchDigitForCell[ci] === -1 || tryAssign(matchDigitForCell[ci], seen)) {
          matchDigitForCell[ci] = di;
          return true;
        }
      }
    }
    return false;
  };
  for (let di = 0; di < digits.length; di++) {
    if (!tryAssign(di, new Array(idxs.length).fill(false))) return false;
  }
  return true;
}

/**
 * Per-cell allowed digits for one run: exactly the digits that can appear in
 * each cell in *some* valid combination consistent with current candidates.
 * (Generalized arc consistency on the run's alldiff+sum constraint.)
 */
function runAllowed(sum, idxs, cand) {
  const len = idxs.length;
  const allowed = new Array(len).fill(0);
  for (const M of combosFor(sum, len)) {
    const digits = digitsOf(M);
    if (!hasPerfectMatching(digits, idxs, cand)) continue;
    for (let i = 0; i < len; i++) {
      const cellMask = cand[idxs[i]];
      for (const d of digits) {
        if (!(cellMask & bit(d))) continue;
        if (allowed[i] & bit(d)) continue; // already known allowed
        // Can d sit in cell i within some matching of M? Check the rest.
        const restDigits = digits.filter((x) => x !== d);
        const restIdxs = idxs.filter((_, j) => j !== i);
        if (hasPerfectMatching(restDigits, restIdxs, cand)) allowed[i] |= bit(d);
      }
    }
  }
  return allowed;
}

// ── T1: basicSingles — prune using only singleton cells' known digits ────────
function basicSingles(state) {
  let changed = false;
  for (const run of state.runs) {
    const len = run.idxs.length;
    let singleMask = 0;
    for (const idx of run.idxs) if (popcount(state.cand[idx]) === 1) singleMask |= state.cand[idx];
    let union = 0;
    let any = false;
    for (const M of combosFor(run.sum, len)) {
      if ((M & singleMask) === singleMask) {
        union |= M;
        any = true;
      }
    }
    if (!any) {
      // No feasible combination contains the fixed digits → contradiction.
      for (const idx of run.idxs) if (popcount(state.cand[idx]) !== 1) state.cand[idx] = 0;
      changed = true;
      continue;
    }
    const allowedNonSingle = union & ~singleMask;
    for (const idx of run.idxs) {
      if (popcount(state.cand[idx]) === 1) continue;
      const nc = state.cand[idx] & allowedNonSingle;
      if (nc !== state.cand[idx]) {
        state.cand[idx] = nc;
        changed = true;
      }
    }
  }
  return changed;
}

// ── T2: arcConsistency — full matching-based GAC per run ─────────────────────
function arcConsistency(state) {
  let changed = false;
  for (const run of state.runs) {
    const allowed = runAllowed(run.sum, run.idxs, state.cand);
    for (let i = 0; i < run.idxs.length; i++) {
      const idx = run.idxs[i];
      const nc = state.cand[idx] & allowed[i];
      if (nc !== state.cand[idx]) {
        state.cand[idx] = nc;
        changed = true;
      }
    }
  }
  return changed;
}

// ── T3: nakedSubsets — naked pairs/triples in a run ──────────────────────────
function nakedSubsets(state) {
  let changed = false;
  for (const run of state.runs) {
    const idxs = run.idxs;
    for (let size = 2; size <= 3; size++) {
      if (idxs.length <= size) continue;
      const combosOfCells = chooseIndices(idxs.length, size);
      for (const group of combosOfCells) {
        let unionMask = 0;
        for (const gi of group) unionMask |= state.cand[idxs[gi]];
        if (popcount(unionMask) !== size) continue;
        // These `size` cells consume exactly these `size` digits.
        const inGroup = new Set(group);
        for (let j = 0; j < idxs.length; j++) {
          if (inGroup.has(j)) continue;
          const nc = state.cand[idxs[j]] & ~unionMask;
          if (nc !== state.cand[idxs[j]]) {
            state.cand[idxs[j]] = nc;
            changed = true;
          }
        }
      }
    }
  }
  return changed;
}

// ── T4: hiddenSubsets — hidden singles/pairs in a run ────────────────────────
function hiddenSubsets(state) {
  let changed = false;
  for (const run of state.runs) {
    const idxs = run.idxs;
    // Which run cells can hold each digit?
    const cellsForDigit = {};
    let runUnion = 0;
    for (const idx of run.idxs) runUnion |= state.cand[idx];
    const runDigits = digitsOf(runUnion);
    for (const d of runDigits) {
      cellsForDigit[d] = [];
      for (let j = 0; j < idxs.length; j++) if (state.cand[idxs[j]] & bit(d)) cellsForDigit[d].push(j);
    }
    for (let size = 1; size <= 2; size++) {
      const digitGroups = chooseFrom(runDigits, size);
      for (const dg of digitGroups) {
        const cellSet = new Set();
        for (const d of dg) for (const j of cellsForDigit[d]) cellSet.add(j);
        if (cellSet.size !== size) continue;
        const digitMask = maskOf(dg);
        for (const j of cellSet) {
          const nc = state.cand[idxs[j]] & digitMask;
          if (nc !== state.cand[idxs[j]]) {
            state.cand[idxs[j]] = nc;
            changed = true;
          }
        }
      }
    }
  }
  return changed;
}

// ── T5/T6: forcing — depth-1 hypothesis testing ──────────────────────────────
function makeForcing(innerFns) {
  return function forcing(state) {
    for (let idx = 0; idx < state.cand.length; idx++) {
      if (popcount(state.cand[idx]) !== 2) continue;
      for (const d of digitsOf(state.cand[idx])) {
        const trial = cloneState(state);
        trial.cand = state.cand.slice();
        trial.cand[idx] = bit(d);
        propagate(trial, innerFns);
        if (hasContradiction(trial)) {
          state.cand[idx] &= ~bit(d);
          return true; // one sound elimination is progress
        }
      }
    }
    return false;
  };
}

/**
 * Apply techniques cheapest-first to a fixpoint (or contradiction). `maxRounds`
 * bounds the outer loop so a pathologically slow board bails instead of stalling
 * (candidates only shrink, so real convergence is well under the cap on small
 * boards). Default is effectively unbounded for the correctness paths.
 */
function propagate(state, fns, maxRounds = 100000) {
  let progressed = true;
  let rounds = 0;
  while (progressed && !hasContradiction(state) && rounds < maxRounds) {
    rounds++;
    progressed = false;
    for (const fn of fns) {
      if (fn(state)) {
        progressed = true;
        break;
      }
    }
  }
}

const BASE_TIERS = [basicSingles, arcConsistency, nakedSubsets, hiddenSubsets];
const forcingLite = makeForcing([basicSingles, arcConsistency, nakedSubsets]);
const forcingFull = makeForcing(BASE_TIERS);
const TIER_FNS = [basicSingles, arcConsistency, nakedSubsets, hiddenSubsets, forcingLite, forcingFull];

/**
 * Run the graded logical solver on a board.
 * @returns {{solved:boolean, tier:number, contradiction:boolean}}
 *   tier = hardest technique tier that was needed (1..6), or 0 if the board was
 *   already complete. If not solved by deduction, solved=false and tier=Infinity.
 */
function analyze(board, runs) {
  const state = makeState(board, runs);
  let maxTier = 0;
  let progressed = true;
  while (progressed && !hasContradiction(state) && !allSingletons(state)) {
    progressed = false;
    for (let t = 0; t < TIER_FNS.length; t++) {
      if (TIER_FNS[t](state)) {
        progressed = true;
        maxTier = Math.max(maxTier, t + 1);
        break;
      }
    }
  }
  if (hasContradiction(state)) return { solved: false, tier: Infinity, contradiction: true };
  if (!allSingletons(state)) return { solved: false, tier: Infinity, contradiction: false };
  // Confirm the singleton assignment is genuinely valid (guards technique bugs).
  const ok = verifyStateSolvesBoard(board, runs, state);
  return { solved: ok, tier: ok ? maxTier : Infinity, contradiction: false };
}

/** Difficulty grade 1..6, or Infinity if not logic-solvable. */
function gradeDifficulty(board, runs) {
  return analyze(board, runs).tier;
}

/** Write a fully-singleton solver state into a board copy and validity-check it. */
function verifyStateSolvesBoard(board, runs, state) {
  const copy = cloneBoardValues(board);
  for (let i = 0; i < state.cells.length; i++) {
    const { r, c } = state.cells[i];
    copy.cells[r][c].value = digitsOf(state.cand[i])[0] || 0;
  }
  return checkGrid(copy, runs).solved;
}

function cloneBoardValues(board) {
  const cells = board.cells.map((row) =>
    row.map((cell) => (cell.type === CELL.EMPTY ? { ...cell, marks: new Set() } : cell))
  );
  return { rows: board.rows, cols: board.cols, cells, solution: board.solution };
}

/**
 * Fast no-guess acceptance check used by the generator and hints.
 *
 * Runs ONLY cheap propagation (basicSingles + arcConsistency) to a fixpoint. If
 * that alone fills every cell validly, the puzzle is solvable by pure deduction
 * (no guessing) AND its solution is necessarily unique — propagation only ever
 * removes impossible candidates, so a fully-forced result is the one solution.
 * Returns the solved values grid, or null if propagation stalls or contradicts.
 */
function propagationSolves(board, runs, fns) {
  const state = makeState(board, runs);
  propagate(state, fns || [basicSingles, arcConsistency]);
  if (hasContradiction(state) || !allSingletons(state)) return null;
  if (!verifyStateSolvesBoard(board, runs, state)) return null;
  const grid = Array.from({ length: board.rows }, () => Array(board.cols).fill(0));
  for (let i = 0; i < state.cells.length; i++) {
    const { r, c } = state.cells[i];
    grid[r][c] = digitsOf(state.cand[i])[0];
  }
  return grid;
}

/**
 * Stronger no-guess check: propagation using every deductive (non-search)
 * technique — basic + arc consistency + naked subsets + hidden subsets. A human
 * "solving without guessing" uses these, so a board this solves is fair game and
 * still uniquely solvable. Accepts many more boards than propagationSolves.
 */
function propagationSolvesStrong(board, runs) {
  const state = makeState(board, runs);
  propagate(state, BASE_TIERS, 2000); // bounded: pathological boards bail fast
  if (hasContradiction(state) || !allSingletons(state)) return null;
  if (!verifyStateSolvesBoard(board, runs, state)) return null;
  const grid = Array.from({ length: board.rows }, () => Array(board.cols).fill(0));
  for (let i = 0; i < state.cells.length; i++) {
    const { r, c } = state.cells[i];
    grid[r][c] = digitsOf(state.cand[i])[0];
  }
  return grid;
}

/**
 * Hint: the next single cell a no-guess solver can force from the current board
 * state, with the value and the tier of technique that forces it. Returns
 * {r, c, value, tier} or null if nothing is forced (or the board is complete).
 */
function nextDeduction(board, runs) {
  const state = makeState(board, runs);
  if (hasContradiction(state)) return null;
  // Snapshot which cells are already fixed by the player.
  const fixed = state.cand.map((m) => popcount(m) === 1);
  const ladder = [basicSingles, arcConsistency, nakedSubsets, hiddenSubsets];
  for (let t = 0; t < ladder.length; t++) {
    const trial = cloneState(state);
    trial.cand = state.cand.slice();
    propagate(trial, ladder.slice(0, t + 1));
    if (hasContradiction(trial)) continue;
    for (let i = 0; i < trial.cand.length; i++) {
      if (!fixed[i] && popcount(trial.cand[i]) === 1) {
        const { r, c } = state.cells[i];
        return { r, c, value: digitsOf(trial.cand[i])[0], tier: t + 1 };
      }
    }
  }
  return null;
}

// ── Backtracking: uniqueness proof and full solution ─────────────────────────
/**
 * Count solutions up to `limit` (default 2). Uses arc-consistency propagation
 * for pruning. Returns 0, 1, or `limit` (meaning ≥ limit).
 */
function countSolutions(board, runs, limit = 2) {
  const start = makeState(board, runs);
  let found = 0;
  const search = (state) => {
    if (found >= limit) return;
    propagate(state, [basicSingles, arcConsistency]);
    if (hasContradiction(state)) return;
    if (allSingletons(state)) {
      if (verifyStateSolvesBoard(board, runs, state)) found++;
      return;
    }
    // MRV: fewest-candidate unsolved cell.
    let pick = -1;
    let best = 99;
    for (let i = 0; i < state.cand.length; i++) {
      const p = popcount(state.cand[i]);
      if (p > 1 && p < best) {
        best = p;
        pick = i;
      }
    }
    for (const d of digitsOf(state.cand[pick])) {
      const child = cloneState(state);
      child.cand = state.cand.slice();
      child.cand[pick] = bit(d);
      search(child);
      if (found >= limit) return;
    }
  };
  search(start);
  return found;
}

function hasUniqueSolution(board, runs) {
  return countSolutions(board, runs, 2) === 1;
}

/** Return a solution grid (values[r][c], 0 for non-empty), or null if none. */
function solveFull(board, runs) {
  const start = makeState(board, runs);
  let result = null;
  const search = (state) => {
    if (result) return;
    propagate(state, [basicSingles, arcConsistency]);
    if (hasContradiction(state)) return;
    if (allSingletons(state)) {
      if (!verifyStateSolvesBoard(board, runs, state)) return;
      const grid = Array.from({ length: board.rows }, () => Array(board.cols).fill(0));
      for (let i = 0; i < state.cells.length; i++) {
        const { r, c } = state.cells[i];
        grid[r][c] = digitsOf(state.cand[i])[0];
      }
      result = grid;
      return;
    }
    let pick = -1;
    let best = 99;
    for (let i = 0; i < state.cand.length; i++) {
      const p = popcount(state.cand[i]);
      if (p > 1 && p < best) {
        best = p;
        pick = i;
      }
    }
    for (const d of digitsOf(state.cand[pick])) {
      const child = cloneState(state);
      child.cand = state.cand.slice();
      child.cand[pick] = bit(d);
      search(child);
      if (result) return;
    }
  };
  search(start);
  return result;
}

// ── Small combinatorial helpers ──────────────────────────────────────────────
function chooseIndices(n, k) {
  const out = [];
  const rec = (start, acc) => {
    if (acc.length === k) {
      out.push(acc.slice());
      return;
    }
    for (let i = start; i < n; i++) {
      acc.push(i);
      rec(i + 1, acc);
      acc.pop();
    }
  };
  rec(0, []);
  return out;
}

function chooseFrom(arr, k) {
  return chooseIndices(arr.length, k).map((idxs) => idxs.map((i) => arr[i]));
}

/* ── Node export half ── */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    makeState,
    arcConsistency,
    basicSingles,
    propagate,
    propagationSolves,
    propagationSolvesStrong,
    nextDeduction,
    analyze,
    gradeDifficulty,
    countSolutions,
    hasUniqueSolution,
    solveFull,
    runAllowed,
    hasPerfectMatching,
  };
}
