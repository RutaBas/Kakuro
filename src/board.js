/*
 * board.js — Kakuro grid model, puzzle-definition parsing, run extraction,
 * and the validity checker.
 *
 * This file is the shared substrate for the solver, generator, and UI. It runs
 * both as a browser <script> (top-level names become ambient globals) and under
 * Node for headless tests. Per the portfolio playbook, dependencies are only
 * pulled in behind a Node guard and assigned onto `global` — never redeclared —
 * so the browser's single shared script scope does not hit duplicate-declaration
 * SyntaxErrors. board.js has no dependencies, so it only needs the export half.
 *
 * ── Puzzle definition format ────────────────────────────────────────────────
 *   {
 *     rows, cols,
 *     grid: [[token, ...], ...]   // row-major; token is one of:
 *                                 //   'X'      → blocked wall (no clue)
 *                                 //   '.'      → empty, fillable cell
 *                                 //   [a, d]   → clue cell; a = across sum,
 *                                 //              d = down sum (0 = no clue that
 *                                 //              direction)
 *     solution: [[digit, ...]]    // optional; digit for empty cells, 0 elsewhere
 *   }
 */

const CELL = Object.freeze({ BLOCKED: "blocked", CLUE: "clue", EMPTY: "empty" });

/**
 * Parse a puzzle definition into a live board of cell objects.
 * @returns {{rows:number, cols:number, cells:Object[][], solution:number[][]|null}}
 */
function createBoard(def) {
  const { rows, cols, grid } = def;
  if (!Array.isArray(grid) || grid.length !== rows) {
    throw new Error("board: grid rows do not match `rows`");
  }
  const cells = [];
  for (let r = 0; r < rows; r++) {
    if (grid[r].length !== cols) {
      throw new Error(`board: row ${r} length does not match \`cols\``);
    }
    const rowCells = [];
    for (let c = 0; c < cols; c++) {
      rowCells.push(parseToken(grid[r][c], r, c));
    }
    cells.push(rowCells);
  }
  const solution = def.solution ? def.solution.map((row) => row.slice()) : null;
  return { rows, cols, cells, solution };
}

function parseToken(token, r, c) {
  if (token === "X") {
    return { type: CELL.BLOCKED, r, c };
  }
  if (token === ".") {
    return { type: CELL.EMPTY, r, c, value: 0, marks: new Set() };
  }
  if (Array.isArray(token)) {
    const [across = 0, down = 0] = token;
    return { type: CELL.CLUE, r, c, across: across || 0, down: down || 0 };
  }
  throw new Error(`board: unrecognized cell token at ${r},${c}: ${JSON.stringify(token)}`);
}

/**
 * Extract every across/down run from the board.
 *
 * A run is a maximal horizontal (across) or vertical (down) sequence of empty
 * cells; its target sum is taken from the clue cell immediately preceding the
 * first cell (to the left for across, above for down).
 *
 * @returns {{
 *   runs: Array<{dir:'across'|'down', sum:number, length:number, cells:{r,c}[], index:number}>,
 *   cellRuns: Object[][]  // cellRuns[r][c] = {across:runIndex|-1, down:runIndex|-1} for empty cells
 * }}
 */
function extractRuns(board) {
  const { rows, cols, cells } = board;
  const runs = [];
  const cellRuns = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => ({ across: -1, down: -1 }))
  );

  // Across runs: scan each row left→right for maximal empty spans.
  for (let r = 0; r < rows; r++) {
    let c = 0;
    while (c < cols) {
      if (cells[r][c].type === CELL.EMPTY) {
        const start = c;
        const runCells = [];
        while (c < cols && cells[r][c].type === CELL.EMPTY) {
          runCells.push({ r, c });
          c++;
        }
        const clueCell = start > 0 ? cells[r][start - 1] : null;
        const sum = clueCell && clueCell.type === CELL.CLUE ? clueCell.across : 0;
        const index = runs.length;
        runs.push({ dir: "across", sum, length: runCells.length, cells: runCells, index });
        for (const { r: rr, c: cc } of runCells) cellRuns[rr][cc].across = index;
      } else {
        c++;
      }
    }
  }

  // Down runs: scan each column top→bottom for maximal empty spans.
  for (let c = 0; c < cols; c++) {
    let r = 0;
    while (r < rows) {
      if (cells[r][c].type === CELL.EMPTY) {
        const start = r;
        const runCells = [];
        while (r < rows && cells[r][c].type === CELL.EMPTY) {
          runCells.push({ r, c });
          r++;
        }
        const clueCell = start > 0 ? cells[start - 1][c] : null;
        const sum = clueCell && clueCell.type === CELL.CLUE ? clueCell.down : 0;
        const index = runs.length;
        runs.push({ dir: "down", sum, length: runCells.length, cells: runCells, index });
        for (const { r: rr, c: cc } of runCells) cellRuns[rr][cc].down = index;
      } else {
        r++;
      }
    }
  }

  return { runs, cellRuns };
}

/**
 * Evaluate the current placed values against the runs.
 *
 * Never mutates the board. Flags cells involved in a violation so the UI can
 * highlight them without erasing input.
 *
 * @param {ReturnType<createBoard>} board
 * @param {Array} runs  from extractRuns(board).runs
 * @returns {{
 *   cellErrors: boolean[][],           // true where a cell participates in a violation
 *   runStatus: Array<{filled:boolean, satisfied:boolean, over:boolean, duplicate:boolean, wrong:boolean}>,
 *   solved: boolean                    // every empty cell filled and every run satisfied
 * }}
 */
function checkGrid(board, runs) {
  const { rows, cols, cells } = board;
  const cellErrors = Array.from({ length: rows }, () => Array(cols).fill(false));
  const runStatus = [];
  let allSatisfied = true;

  for (const run of runs) {
    const values = run.cells.map(({ r, c }) => cells[r][c].value || 0);
    const placed = values.filter((v) => v > 0);
    const filled = placed.length === run.length;
    const placedSum = placed.reduce((a, b) => a + b, 0);

    // Duplicate detection.
    const seen = new Map();
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v > 0) {
        if (!seen.has(v)) seen.set(v, []);
        seen.get(v).push(i);
      }
    }
    let duplicate = false;
    for (const idxs of seen.values()) {
      if (idxs.length > 1) {
        duplicate = true;
        for (const i of idxs) {
          const { r, c } = run.cells[i];
          cellErrors[r][c] = true;
        }
      }
    }

    const over = placedSum > run.sum;
    const wrong = filled && placedSum !== run.sum;
    if (over || wrong) {
      for (const { r, c } of run.cells) {
        if ((cells[r][c].value || 0) > 0) cellErrors[r][c] = true;
      }
    }

    const satisfied = filled && !duplicate && placedSum === run.sum;
    if (!satisfied) allSatisfied = false;
    runStatus.push({ filled, satisfied, over, duplicate, wrong });
  }

  return { cellErrors, runStatus, solved: allSatisfied };
}

/** Every empty cell filled and every run satisfied. */
function isSolved(board, runs) {
  return checkGrid(board, runs).solved;
}

/* ── Node export half of the shared-scope pattern (no import half needed) ── */
if (typeof module !== "undefined" && module.exports) {
  module.exports = { CELL, createBoard, parseToken, extractRuns, checkGrid, isSolved };
}
