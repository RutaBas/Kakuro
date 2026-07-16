/*
 * test-solver.js — headless tests for the combination tables and the solver
 * (constraint propagation, uniqueness, difficulty grading).
 * Run with: node tests/test-solver.js
 */

const combos = require("../src/combos.js");
const { combosFor, unionFor, digitsOf, bit } = combos;
const { createBoard, extractRuns } = require("../src/board.js");
const {
  runAllowed,
  analyze,
  countSolutions,
  hasUniqueSolution,
  solveFull,
} = require("../src/solver.js");

let passed = 0;
let failed = 0;
function ok(cond, msg) {
  if (cond) passed++;
  else {
    failed++;
    console.error("  ✗ FAIL:", msg);
  }
}
function eq(a, b, msg) {
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
}
const combosAsDigits = (sum, len) => combosFor(sum, len).map((m) => digitsOf(m)).sort();

// ── Combination tables ───────────────────────────────────────────────────────
eq(combosAsDigits(3, 2), [[1, 2]], "sum 3 / len 2 → only {1,2}");
eq(combosAsDigits(4, 2), [[1, 3]], "sum 4 / len 2 → only {1,3}");
eq(combosAsDigits(17, 2), [[8, 9]], "sum 17 / len 2 → only {8,9}");
eq(combosAsDigits(16, 2), [[7, 9]], "sum 16 / len 2 → only {7,9}");
eq(combosAsDigits(45, 9), [[1, 2, 3, 4, 5, 6, 7, 8, 9]], "sum 45 / len 9 → all of 1–9");
// sum 11 / len 2 is NOT unique: 2+9, 3+8, 4+7, 5+6
eq(combosAsDigits(11, 2).length, 4, "sum 11 / len 2 has four combinations");
ok(!(unionFor(11, 2) & bit(1)), "sum 11 / len 2 excludes digit 1 from both cells");
ok(unionFor(11, 2) & bit(9), "sum 11 / len 2 allows digit 9");
eq(combosFor(2, 2).length, 0, "sum 2 / len 2 is impossible (no distinct digits)");
eq(combosFor(1, 1), [bit(1)], "sum 1 / len 1 → {1}");

// ── Propagation forcing (arc consistency on a single run) ────────────────────
{
  const two = [0, 1]; // two abstract cell indices
  const full = combos.FULL_MASK;
  const allowed17 = runAllowed(17, two, [full, full]);
  eq(allowed17.map(digitsOf), [[8, 9], [8, 9]], "run sum 17 narrows both cells to {8,9}");

  const oneKnown = runAllowed(17, two, [bit(8), full]);
  eq(oneKnown.map(digitsOf), [[8], [9]], "run 17 with one cell = 8 forces the other to 9");

  const allowed11 = runAllowed(11, two, [full, full]);
  ok(allowed11.every((m) => !(m & bit(1))), "run sum 11 excludes 1 from both cells");
}

/*
 * Unique 3×3 puzzle (solution a=1 b=2 c=3 d=4):
 *   across: a+b=3, c+d=7 ;  down: a+c=4, b+d=6
 * a must be in {1,2}∩{1,3} = {1}, which cascades to a single solution.
 */
const uniqueDef = {
  rows: 3,
  cols: 3,
  grid: [
    ["X", [0, 4], [0, 6]],
    [[3, 0], ".", "."],
    [[7, 0], ".", "."],
  ],
};

// ── Uniqueness + full solve ──────────────────────────────────────────────────
{
  const board = createBoard(uniqueDef);
  const { runs } = extractRuns(board);
  ok(countSolutions(board, runs, 2) === 1, "unique puzzle has exactly one solution");
  ok(hasUniqueSolution(board, runs), "hasUniqueSolution true for the unique puzzle");
  const sol = solveFull(board, runs);
  eq(
    [sol[1][1], sol[1][2], sol[2][1], sol[2][2]],
    [1, 2, 3, 4],
    "solveFull recovers a=1 b=2 c=3 d=4"
  );
  const res = analyze(board, runs);
  ok(res.solved, "analyze solves the unique puzzle by logic");
  ok(res.tier >= 1 && res.tier <= 6, `analyze reports a finite tier (got ${res.tier})`);
}

/*
 * Deliberately non-unique 3×3: all across sums 3 and all down sums 3 admit both
 *   (1,2 / 2,1) and (2,1 / 1,2) → exactly two solutions.
 */
const ambiguousDef = {
  rows: 3,
  cols: 3,
  grid: [
    ["X", [0, 3], [0, 3]],
    [[3, 0], ".", "."],
    [[3, 0], ".", "."],
  ],
};

// ── Non-uniqueness is detected ───────────────────────────────────────────────
{
  const board = createBoard(ambiguousDef);
  const { runs } = extractRuns(board);
  ok(countSolutions(board, runs, 2) === 2, "ambiguous puzzle reports ≥2 solutions");
  ok(!hasUniqueSolution(board, runs), "hasUniqueSolution false for the ambiguous puzzle");
  const res = analyze(board, runs);
  ok(!res.solved, "analyze cannot logically solve an ambiguous puzzle");
  ok(res.tier === Infinity, "ambiguous puzzle grades as Infinity (not logic-solvable)");
}

console.log(`\ntest-solver: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
