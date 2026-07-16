/*
 * app.js — Kakuro UI: start screen, board rendering, tap + keyboard input,
 * live feedback, hints, check, win flow, persistence, and PWA registration.
 * Wrapped in an IIFE so nothing leaks into the shared <script> global scope.
 * Consumes globals from board.js, combos.js, solver.js, puzzles.js.
 */
(function () {
  "use strict";

  var TIERS = [
    { id: "flicker", name: "Flicker", color: "#7de3ff" },
    { id: "spark", name: "Spark", color: "#5cc8ff" },
    { id: "current", name: "Current", color: "#6ea8ff" },
    { id: "surge", name: "Surge", color: "#9a8bff" },
    { id: "bolt", name: "Bolt", color: "#c07bff" },
    { id: "overload", name: "Overload", color: "#ff7bd0" },
  ];
  var K = { SAVE: "kakuro.save", STATS: "kakuro.stats", SETTINGS: "kakuro.settings" };
  // PREBAKED is a top-level `const` in puzzles.js — a lexical global, NOT a
  // window property — so reference it directly (guarded), never via window.
  var POOL = (typeof PREBAKED !== "undefined") ? PREBAKED : {};

  // ── Game state ──
  var S = {
    tierId: null, board: null, runs: null, cellRuns: null,
    sel: null, pencil: false, solution: null,
    startTs: 0, baseElapsed: 0, timerId: null, divs: null, solved: false,
  };

  var $ = function (id) { return document.getElementById(id); };
  function ls(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
  function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) {} }

  // ── Boot ──
  function init() {
    buildTierButtons();
    buildKeypad();
    wire();
    if (ls(K.SAVE)) $("continue-btn").hidden = false;
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(function () {});
  }

  function buildTierButtons() {
    var list = $("tier-list");
    list.innerHTML = "";
    TIERS.forEach(function (t) {
      var n = (POOL[t.id] ? POOL[t.id].length : 0);
      var b = document.createElement("button");
      b.className = "tier-btn";
      b.innerHTML =
        '<span class="dot" style="color:' + t.color + '"></span>' +
        "<span>" + t.name + "</span>" +
        '<span class="t-sub">' + (n ? n + " puzzles" : "soon") + "</span>";
      b.disabled = !n;
      b.addEventListener("click", function () { newGame(t.id); });
      list.appendChild(b);
    });
  }

  function buildKeypad() {
    var kp = $("keypad");
    kp.innerHTML = "";
    for (var d = 1; d <= 9; d++) {
      (function (d) {
        var k = document.createElement("button");
        k.className = "key"; k.textContent = d;
        k.addEventListener("click", function () { inputDigit(d); });
        kp.appendChild(k);
      })(d);
    }
  }

  function wire() {
    $("continue-btn").addEventListener("click", continueGame);
    $("rules-link").addEventListener("click", function () { $("rules-modal").hidden = false; });
    $("rules-close").addEventListener("click", function () { $("rules-modal").hidden = true; });
    $("back-btn").addEventListener("click", toMenu);
    $("new-btn").addEventListener("click", function () { newGame(S.tierId); });
    $("erase-btn").addEventListener("click", function () { inputDigit(0); });
    $("pencil-btn").addEventListener("click", togglePencil);
    $("hint-btn").addEventListener("click", hint);
    $("check-btn").addEventListener("click", check);
    $("win-new").addEventListener("click", function () { $("win-modal").hidden = true; newGame(S.tierId); });
    $("win-menu").addEventListener("click", function () { $("win-modal").hidden = true; toMenu(); });
    document.addEventListener("keydown", onKey);
  }

  // ── Start / restore ──
  // Try a fresh runtime-generated puzzle first (infinite variety); the
  // generator guarantees unique + no-guess. Bounded by a short deadline so the
  // UI never hangs — if it times out we fall back to the instant prebaked pool.
  function genFresh(tierId) {
    if (typeof generatePuzzle === "undefined") return null;
    try {
      var seed = ((Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0) || 1;
      var res = generatePuzzle(tierId, seed, { maxAttempts: 40, deadline: Date.now() + 800 });
      return res ? res.def : null;
    } catch (e) { return null; }
  }

  function pickPrebaked(tierId) {
    var pool = POOL[tierId] || [];
    if (!pool.length) return null;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function pickPuzzle(tierId) {
    return genFresh(tierId) || pickPrebaked(tierId);
  }

  function newGame(tierId) {
    var def = pickPuzzle(tierId);
    if (!def) return;
    loadDef(tierId, def);
    S.baseElapsed = 0; S.startTs = Date.now();
    bumpStat(tierId, "played");
    persist();
    showGame();
    startTimer();
  }

  function continueGame() {
    var st = ls(K.SAVE); if (!st) return;
    loadDef(st.tierId, st.def);
    // restore values + marks
    for (var r = 0; r < S.board.rows; r++)
      for (var c = 0; c < S.board.cols; c++) {
        var cell = S.board.cells[r][c];
        if (cell.type === CELL.EMPTY && st.values && st.values[r]) {
          cell.value = st.values[r][c] || 0;
          if (st.marks && st.marks[r] && st.marks[r][c]) cell.marks = new Set(st.marks[r][c]);
        }
      }
    S.baseElapsed = st.elapsed || 0; S.startTs = Date.now();
    renderAll();
    showGame();
    startTimer();
  }

  function loadDef(tierId, def) {
    S.tierId = tierId;
    S.board = createBoard(def);
    var ex = extractRuns(S.board);
    S.runs = ex.runs; S.cellRuns = ex.cellRuns;
    S.solution = def.solution;
    S.sel = null; S.pencil = false; S.solved = false;
    $("pencil-btn").setAttribute("aria-pressed", "false");
    $("tier-label").textContent = (TIERS.filter(function (t) { return t.id === tierId; })[0] || {}).name || "";
    buildBoardDom();
    // default selection: first empty cell
    outer: for (var r = 0; r < S.board.rows; r++)
      for (var c = 0; c < S.board.cols; c++)
        if (S.board.cells[r][c].type === CELL.EMPTY) { S.sel = { r: r, c: c }; break outer; }
    renderAll();
  }

  // ── Board DOM ──
  function buildBoardDom() {
    var board = $("board");
    board.style.setProperty("--n", S.board.cols);
    board.innerHTML = "";
    S.divs = [];
    for (var r = 0; r < S.board.rows; r++) {
      S.divs[r] = [];
      for (var c = 0; c < S.board.cols; c++) {
        var cell = S.board.cells[r][c];
        var d = document.createElement("div");
        d.className = "cell";
        if (cell.type === CELL.EMPTY) {
          d.className += " empty";
          d.setAttribute("role", "gridcell");
          (function (r, c) { d.addEventListener("click", function () { selectCell(r, c); }); })(r, c);
        } else if (cell.type === CELL.CLUE) {
          d.className += " clue";
          if (cell.across) { var a = document.createElement("span"); a.className = "across-sum"; a.textContent = cell.across; d.appendChild(a); }
          if (cell.down) { var dn = document.createElement("span"); dn.className = "down-sum"; dn.textContent = cell.down; d.appendChild(dn); }
        } else {
          d.className += " blocked";
        }
        S.divs[r][c] = d;
        board.appendChild(d);
      }
    }
  }

  function paintCell(r, c) {
    var cell = S.board.cells[r][c];
    if (cell.type !== CELL.EMPTY) return;
    var d = S.divs[r][c];
    // content: value, else pencil marks
    if (cell.value) {
      d.textContent = cell.value;
    } else if (cell.marks && cell.marks.size) {
      var html = '<div class="marks">';
      for (var n = 1; n <= 9; n++) html += "<span>" + (cell.marks.has(n) ? n : "") + "</span>";
      html += "</div>";
      d.innerHTML = html;
    } else {
      d.textContent = "";
    }
  }

  function renderAll() {
    for (var r = 0; r < S.board.rows; r++)
      for (var c = 0; c < S.board.cols; c++)
        if (S.board.cells[r][c].type === CELL.EMPTY) paintCell(r, c);
    refresh();
  }

  // ── Feedback pass (errors, satisfied runs, selection peers, win) ──
  function refresh() {
    var res = checkGrid(S.board, S.runs);
    var peers = peerSet();
    for (var r = 0; r < S.board.rows; r++)
      for (var c = 0; c < S.board.cols; c++) {
        var cell = S.board.cells[r][c];
        if (cell.type !== CELL.EMPTY) continue;
        var d = S.divs[r][c];
        d.classList.toggle("error", !!res.cellErrors[r][c]);
        d.classList.toggle("selected", S.sel && S.sel.r === r && S.sel.c === c);
        d.classList.toggle("peer", peers.has(r + "," + c) && !(S.sel && S.sel.r === r && S.sel.c === c));
      }
    // satisfied clue cells: dim the clue that owns each satisfied run
    for (var i = 0; i < S.runs.length; i++) {
      var run = S.runs[i];
      if (!run.cells.length) continue;
      var first = run.cells[0];
      var clue = run.dir === "across" ? { r: first.r, c: first.c - 1 } : { r: first.r - 1, c: first.c };
      var cd = S.divs[clue.r] && S.divs[clue.r][clue.c];
      if (cd && cd.classList.contains("clue")) {
        // a clue can own an across and a down run; mark done only when BOTH its owned runs are satisfied
      }
    }
    markCluesDone(res);
    if (res.solved && !S.solved) win();
  }

  function markCluesDone(res) {
    // Build per-clue satisfaction: a clue is "done" when every run it heads is satisfied.
    var owe = {}; // "r,c" -> {total, ok}
    for (var i = 0; i < S.runs.length; i++) {
      var run = S.runs[i]; if (!run.cells.length) continue;
      var f = run.cells[0];
      var key = run.dir === "across" ? (f.r) + "," + (f.c - 1) : (f.r - 1) + "," + (f.c);
      if (!owe[key]) owe[key] = { total: 0, ok: 0 };
      owe[key].total++; if (res.runStatus[i].satisfied) owe[key].ok++;
    }
    Object.keys(owe).forEach(function (key) {
      var p = key.split(","), r = +p[0], c = +p[1];
      var cd = S.divs[r] && S.divs[r][c];
      if (cd) cd.classList.toggle("done", owe[key].ok === owe[key].total);
    });
  }

  function peerSet() {
    var set = new Set();
    if (!S.sel) return set;
    var cr = S.cellRuns[S.sel.r][S.sel.c];
    [cr.across, cr.down].forEach(function (ri) {
      if (ri < 0) return;
      S.runs[ri].cells.forEach(function (cc) { set.add(cc.r + "," + cc.c); });
    });
    return set;
  }

  // ── Interaction ──
  function selectCell(r, c) {
    if (S.board.cells[r][c].type !== CELL.EMPTY) return;
    S.sel = { r: r, c: c };
    refresh();
  }

  function inputDigit(d) {
    if (!S.sel || S.solved) return;
    var cell = S.board.cells[S.sel.r][S.sel.c];
    if (d === 0) {
      cell.value = 0; if (cell.marks) cell.marks.clear();
    } else if (S.pencil) {
      cell.value = 0;
      if (!cell.marks) cell.marks = new Set();
      if (cell.marks.has(d)) cell.marks.delete(d); else cell.marks.add(d);
    } else {
      cell.value = d; if (cell.marks) cell.marks.clear();
    }
    paintCell(S.sel.r, S.sel.c);
    refresh();
    persist();
  }

  function togglePencil() {
    S.pencil = !S.pencil;
    $("pencil-btn").setAttribute("aria-pressed", S.pencil ? "true" : "false");
  }

  function moveSel(dr, dc) {
    if (!S.sel) return;
    var r = S.sel.r, c = S.sel.c;
    for (var step = 0; step < Math.max(S.board.rows, S.board.cols); step++) {
      r += dr; c += dc;
      if (r < 0 || c < 0 || r >= S.board.rows || c >= S.board.cols) return;
      if (S.board.cells[r][c].type === CELL.EMPTY) { S.sel = { r: r, c: c }; refresh(); return; }
    }
  }

  function nextEmpty(dir) {
    // Tab / Shift+Tab: next/prev empty cell in reading order.
    var flat = [];
    for (var r = 0; r < S.board.rows; r++)
      for (var c = 0; c < S.board.cols; c++)
        if (S.board.cells[r][c].type === CELL.EMPTY) flat.push({ r: r, c: c });
    if (!flat.length) return;
    var idx = 0;
    for (var i = 0; i < flat.length; i++) if (S.sel && flat[i].r === S.sel.r && flat[i].c === S.sel.c) idx = i;
    idx = (idx + dir + flat.length) % flat.length;
    S.sel = flat[idx]; refresh();
  }

  function onKey(e) {
    if ($("game-screen").hidden) return;
    if (e.key >= "1" && e.key <= "9") { inputDigit(+e.key); e.preventDefault(); }
    else if (e.key === "Backspace" || e.key === "Delete" || e.key === "0") { inputDigit(0); e.preventDefault(); }
    else if (e.key === "ArrowUp") { moveSel(-1, 0); e.preventDefault(); }
    else if (e.key === "ArrowDown") { moveSel(1, 0); e.preventDefault(); }
    else if (e.key === "ArrowLeft") { moveSel(0, -1); e.preventDefault(); }
    else if (e.key === "ArrowRight") { moveSel(0, 1); e.preventDefault(); }
    else if (e.key === "Tab") { nextEmpty(e.shiftKey ? -1 : 1); e.preventDefault(); }
    else if (e.key === "p" || e.key === "P") { togglePencil(); }
  }

  // ── Hint / Check ──
  function anyFilled() {
    for (var r = 0; r < S.board.rows; r++)
      for (var c = 0; c < S.board.cols; c++)
        if (S.board.cells[r][c].type === CELL.EMPTY && S.board.cells[r][c].value) return true;
    return false;
  }

  function hint() {
    if (S.solved) return;
    if (!anyFilled()) { msg("Fill in a few cells first, then I'll nudge you.", ""); return; }
    var step = nextDeduction(S.board, S.runs);
    if (!step) { msg("No forced move from here — check for a mistake with ✓ Check.", "bad"); return; }
    var cell = S.board.cells[step.r][step.c];
    cell.value = step.value; if (cell.marks) cell.marks.clear();
    S.sel = { r: step.r, c: step.c };
    paintCell(step.r, step.c);
    refresh(); persist();
    var dv = S.divs[step.r][step.c];
    dv.classList.add("hintcell");
    setTimeout(function () { dv.classList.remove("hintcell"); }, 2000);
    msg("Placed " + step.value + " — forced by the sums here.", "good");
  }

  function check() {
    var res = checkGrid(S.board, S.runs);
    var hasErr = res.cellErrors.some(function (row) { return row.some(Boolean); });
    if (hasErr) { msg("Some runs conflict — the red cells clash. Your entries are kept.", "bad"); return; }
    if (res.solved) return; // win handled by refresh
    msg("No conflicts so far — keep going!", "good");
  }

  function msg(text, cls) {
    var m = $("message");
    m.textContent = text;
    m.className = "message" + (cls ? " " + cls : "");
  }

  // ── Win ──
  function win() {
    S.solved = true;
    stopTimer();
    var ms = elapsedMs();
    var best = bumpStat(S.tierId, "won", ms);
    $("win-detail").textContent =
      "Time " + fmt(ms) + (best ? "  ·  Best " + fmt(best) : "");
    $("win-modal").hidden = false;
    localStorage.removeItem(K.SAVE);
    $("continue-btn").hidden = true;
    if (navigator.vibrate) navigator.vibrate([30, 40, 30]);
  }

  // ── Timer ──
  function elapsedMs() { return S.baseElapsed + (Date.now() - S.startTs); }
  function startTimer() { stopTimer(); tick(); S.timerId = setInterval(tick, 1000); }
  function stopTimer() { if (S.timerId) clearInterval(S.timerId); S.timerId = null; }
  function tick() { $("timer").textContent = fmt(elapsedMs()); }
  function fmt(ms) {
    var s = Math.floor(ms / 1000), m = Math.floor(s / 60);
    return m + ":" + String(s % 60).padStart(2, "0");
  }

  // ── Persistence ──
  function persist() {
    if (!S.board || S.solved) return;
    var values = [], marks = [];
    for (var r = 0; r < S.board.rows; r++) {
      values[r] = []; marks[r] = [];
      for (var c = 0; c < S.board.cols; c++) {
        var cell = S.board.cells[r][c];
        values[r][c] = cell.type === CELL.EMPTY ? (cell.value || 0) : 0;
        marks[r][c] = cell.type === CELL.EMPTY && cell.marks ? Array.from(cell.marks) : [];
      }
    }
    save(K.SAVE, {
      tierId: S.tierId,
      def: { rows: S.board.rows, cols: S.board.cols, grid: defGrid(), solution: S.solution },
      values: values, marks: marks, elapsed: elapsedMs(),
    });
    $("continue-btn").hidden = true; // it's the active game now
  }

  function defGrid() {
    // Reconstruct the token grid from the live board so a save is self-contained.
    var g = [];
    for (var r = 0; r < S.board.rows; r++) {
      g[r] = [];
      for (var c = 0; c < S.board.cols; c++) {
        var cell = S.board.cells[r][c];
        if (cell.type === CELL.EMPTY) g[r][c] = ".";
        else if (cell.type === CELL.CLUE) g[r][c] = [cell.across || 0, cell.down || 0];
        else g[r][c] = "X";
      }
    }
    return g;
  }

  function bumpStat(tierId, field, ms) {
    var stats = ls(K.STATS) || {};
    var s = stats[tierId] || { played: 0, won: 0, bestMs: 0 };
    if (field === "played") s.played++;
    if (field === "won") { s.won++; if (!s.bestMs || ms < s.bestMs) s.bestMs = ms; }
    stats[tierId] = s; save(K.STATS, stats);
    return s.bestMs;
  }

  // ── Screen switching ──
  function showGame() { $("start-screen").hidden = true; $("game-screen").hidden = false; msg("", ""); }
  function toMenu() {
    stopTimer();
    $("game-screen").hidden = true; $("start-screen").hidden = false;
    if (ls(K.SAVE)) $("continue-btn").hidden = false;
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
