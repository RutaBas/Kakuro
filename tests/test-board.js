/*
 * test-board.js — headless tests for the board model, run extraction, and the
 * validity checker. Run with: node tests/test-board.js
 */

const { CELL, createBoard, extractRuns, checkGrid, isSolved } = require("../src/board.js");

let passed = 0;
let failed = 0;
function ok(cond, msg) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error("  ✗ FAIL:", msg);
  }
}
function eq(a, b, msg) {
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
}

/*
 * A minimal 2×2-fillable Kakuro embedded in a 3×3 grid:
 *
 *        ┌──────┬──────┐
 *        │  \4  │  \6  │   (down clues on top row)
 *   ┌────┼──────┼──────┤
 *   │ 3\ │  a   │  b   │   across 3 → a + b = 3
 *   ├────┼──────┼──────┤
 *   │ 7\ │  c   │  d   │   across 7 → c + d = 7
 *   └────┴──────┴──────┘
 *   down cols: a+c = 4, b+d = 6.  Solution a=1 b=2 c=3 d=4.
 */
const def = {
  rows: 3,
  cols: 3,
  grid: [
    ["X", [0, 4], [0, 6]],
    [[3, 0], ".", "."],
    [[7, 0], ".", "."],
  ],
  solution: [
    [0, 0, 0],
    [0, 1, 2],
    [0, 3, 4],
  ],
};

// ── Run extraction ──────────────────────────────────────────────────────────
{
  const board = createBoard(def);
  const { runs } = extractRuns(board);
  eq(runs.length, 4, "extracts 4 runs (2 across, 2 down)");

  const across = runs.filter((r) => r.dir === "across").map((r) => ({ sum: r.sum, len: r.length }));
  const down = runs.filter((r) => r.dir === "down").map((r) => ({ sum: r.sum, len: r.length }));
  eq(across, [{ sum: 3, len: 2 }, { sum: 7, len: 2 }], "across runs have sums 3 and 7, length 2");
  eq(down, [{ sum: 4, len: 2 }, { sum: 6, len: 2 }], "down runs have sums 4 and 6, length 2");
}

// ── Solved grid ─────────────────────────────────────────────────────────────
{
  const board = createBoard(def);
  const { runs } = extractRuns(board);
  // apply the solution
  for (let r = 0; r < board.rows; r++)
    for (let c = 0; c < board.cols; c++)
      if (board.cells[r][c].type === CELL.EMPTY) board.cells[r][c].value = def.solution[r][c];

  const res = checkGrid(board, runs);
  ok(res.solved, "correct solution reports solved");
  ok(res.runStatus.every((s) => s.satisfied), "every run satisfied on the solution");
  ok(isSolved(board, runs), "isSolved() true on the solution");
}

// ── Blank grid is not solved and has no violations ──────────────────────────
{
  const board = createBoard(def);
  const { runs } = extractRuns(board);
  const res = checkGrid(board, runs);
  ok(!res.solved, "blank grid is not solved");
  ok(res.cellErrors.flat().every((e) => !e), "blank grid has no cell errors");
}

// ── Duplicate within a run flags both cells, does not erase ──────────────────
{
  const board = createBoard(def);
  const { runs } = extractRuns(board);
  board.cells[1][1].value = 1; // a
  board.cells[1][2].value = 1; // b  → duplicate in across-3 run
  const res = checkGrid(board, runs);
  ok(res.cellErrors[1][1] && res.cellErrors[1][2], "duplicate flags both a and b");
  ok(board.cells[1][1].value === 1 && board.cells[1][2].value === 1, "duplicate does not erase input");
  const acrossRun = runs.find((r) => r.dir === "across" && r.sum === 3);
  ok(res.runStatus[acrossRun.index].duplicate, "across-3 run reports duplicate");
}

// ── Sum exceeded flags the run ───────────────────────────────────────────────
{
  const board = createBoard(def);
  const { runs } = extractRuns(board);
  board.cells[1][1].value = 9; // a = 9 in a run that must total 3
  const res = checkGrid(board, runs);
  ok(res.cellErrors[1][1], "over-sum flags the offending cell");
  const acrossRun = runs.find((r) => r.dir === "across" && r.sum === 3);
  ok(res.runStatus[acrossRun.index].over, "across-3 run reports over");
}

// ── Full-but-wrong (under target) flags without being 'over' ─────────────────
{
  const board = createBoard(def);
  const { runs } = extractRuns(board);
  board.cells[2][1].value = 1; // c
  board.cells[2][2].value = 2; // d  → across-7 run full but sums to 3
  const res = checkGrid(board, runs);
  const acrossRun = runs.find((r) => r.dir === "across" && r.sum === 7);
  ok(res.runStatus[acrossRun.index].wrong, "full-but-wrong run reports wrong");
  ok(!res.runStatus[acrossRun.index].over, "under-target run is not flagged as over");
  ok(res.cellErrors[2][1] && res.cellErrors[2][2], "full-but-wrong flags the placed cells");
}

console.log(`\ntest-board: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
