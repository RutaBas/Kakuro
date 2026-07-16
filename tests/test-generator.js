/*
 * test-generator.js — empirical batch validation of the generator against the
 * solver, per the playbook: for every Spark tier confirm generated puzzles are
 * uniquely solvable, logic-solvable (no guessing, via the same strong deductive
 * ladder the generator accepts on), and structurally valid (all runs length
 * 2..9). Reports success rate and timing so the size ladder can be tuned.
 * Difficulty is the fast model (grid size + run length), so there is no exact
 * technique-tier assertion.
 *
 * Run with: node tests/test-generator.js   (optionally: node ... <perTier>)
 */

const { createBoard, extractRuns, CELL } = require("../src/board.js");
const { hasUniqueSolution, propagationSolvesStrong } = require("../src/solver.js");
const { SPARK_TIERS, generatePuzzle, skeletonValid } = require("../src/generator.js");

const PER_TIER = Number(process.argv[2]) || 8;
// Per-puzzle generation budget keeps the whole batch bounded on larger boards.
const PER_SEED_MS = Number(process.argv[3]) || 4000;

let failed = 0;
function fail(msg) {
  failed++;
  console.error("  ✗ FAIL:", msg);
}

/** Rebuild the boolean white grid from a puzzle def to re-check run lengths. */
function whiteFromDef(def) {
  return def.grid.map((row) => row.map((tok) => tok === "."));
}

for (const cfg of SPARK_TIERS) {
  let ok = 0;
  let attempts = 0;
  const t0 = Date.now();
  for (let seed = 1; seed <= PER_TIER; seed++) {
    attempts++;
    const puzzle = generatePuzzle(cfg.id, seed * 2654435761, {
      deadline: Date.now() + PER_SEED_MS,
    });
    if (!puzzle) continue; // no puzzle found within attempt/time budget for this seed
    ok++;

    const board = createBoard(puzzle.def);
    const { runs } = extractRuns(board);

    if (!skeletonValid(whiteFromDef(puzzle.def)))
      fail(`${cfg.name} seed ${seed}: skeleton has a run outside length 2..9`);
    // No-guess: the same strong deductive ladder the generator accepts on must
    // reproduce exactly the solution (implies unique + no guessing).
    const solved = propagationSolvesStrong(board, runs);
    if (!solved) fail(`${cfg.name} seed ${seed}: not solvable by propagation alone (would need guessing)`);
    else if (JSON.stringify(solved) !== JSON.stringify(puzzle.solution))
      fail(`${cfg.name} seed ${seed}: propagation solution differs from generated solution`);
    // Uniqueness (fast here — these boards solve at the root with no branching).
    if (!hasUniqueSolution(board, runs))
      fail(`${cfg.name} seed ${seed}: not uniquely solvable`);

    // Every run's clue equals the sum of its solution cells (well-formed clues).
    for (const run of runs) {
      const s = run.cells.reduce((a, { r, c }) => a + puzzle.solution[r][c], 0);
      if (s !== run.sum)
        fail(`${cfg.name} seed ${seed}: run sum ${run.sum} ≠ solution sum ${s}`);
    }
    // Solution digits are 1..9 on every empty cell.
    for (let r = 0; r < board.rows; r++)
      for (let c = 0; c < board.cols; c++)
        if (board.cells[r][c].type === CELL.EMPTY) {
          const v = puzzle.solution[r][c];
          if (v < 1 || v > 9) fail(`${cfg.name} seed ${seed}: bad solution digit ${v}`);
        }
  }
  const ms = Date.now() - t0;
  const rate = ((ok / attempts) * 100).toFixed(0);
  console.log(
    `${cfg.name.padEnd(9)} size ${String(cfg.size).padStart(2)}  tier ${cfg.tier}  ` +
      `generated ${ok}/${attempts} (${rate}%)  ${ms}ms  ${(ms / Math.max(ok, 1)).toFixed(0)}ms/puzzle`
  );
  if (ok === 0) fail(`${cfg.name}: generator produced 0 puzzles at tier ${cfg.tier}`);
}

console.log(`\ntest-generator: ${failed} failure(s)`);
process.exit(failed ? 1 : 0);
