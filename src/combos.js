/*
 * combos.js — precomputed Kakuro combination tables and digit-mask helpers.
 *
 * A "combination" for a run of length L and target sum S is a set of L distinct
 * digits from 1–9 that add up to S. We represent a digit set as a 9-bit mask
 * where bit (d-1) is set for digit d, so combinations, candidate sets, and set
 * operations are all fast bitwise ops.
 *
 * Runs in the browser (ambient globals) and under Node (exports behind guard).
 * No dependencies, so only the export half of the shared-scope pattern is needed.
 */

const FULL_MASK = 0x1ff; // digits 1..9

/** Bit for a single digit d (1..9). */
function bit(d) {
  return 1 << (d - 1);
}

/** Number of set bits in a 9-bit mask. */
function popcount(mask) {
  let n = 0;
  while (mask) {
    mask &= mask - 1;
    n++;
  }
  return n;
}

/** Array of digits (1..9) present in a mask, ascending. */
function digitsOf(mask) {
  const out = [];
  for (let d = 1; d <= 9; d++) if (mask & bit(d)) out.push(d);
  return out;
}

/** Build a mask from an iterable of digits. */
function maskOf(digits) {
  let m = 0;
  for (const d of digits) m |= bit(d);
  return m;
}

/** Sum of the digits present in a mask. */
function sumOfMask(mask) {
  let s = 0;
  for (let d = 1; d <= 9; d++) if (mask & bit(d)) s += d;
  return s;
}

// ── Precompute every (sum, length) → list of combination masks ───────────────
// COMBOS.get(sum * 10 + length) = [mask, ...]
const COMBOS = new Map();
(function buildCombos() {
  for (let len = 1; len <= 9; len++) {
    // Enumerate every strictly-increasing set of `len` digits once; file each
    // under its own sum. `d > remainingCap` prunes only impossible tails.
    const recurse = (start, need, mask) => {
      if (need === 0) {
        const sum = sumOfMask(mask);
        const k = sum * 10 + len;
        if (!COMBOS.has(k)) COMBOS.set(k, []);
        COMBOS.get(k).push(mask);
        return;
      }
      for (let d = start; d <= 9; d++) {
        // Need `need` more digits, all > d; smallest possible are d..? — if not
        // enough digits remain above `start`, stop.
        if (9 - d + 1 < need) break;
        recurse(d + 1, need - 1, mask | bit(d));
      }
    };
    recurse(1, len, 0);
  }
})();

/** Combination masks for a run of the given target sum and length (may be empty). */
function combosFor(sum, length) {
  return COMBOS.get(sum * 10 + length) || [];
}

/** Union of all digits that can appear anywhere in a fresh run of (sum, length). */
function unionFor(sum, length) {
  let u = 0;
  for (const m of combosFor(sum, length)) u |= m;
  return u;
}

/* ── Node export half of the shared-scope pattern ── */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    FULL_MASK,
    bit,
    popcount,
    digitsOf,
    maskOf,
    sumOfMask,
    combosFor,
    unionFor,
  };
}
