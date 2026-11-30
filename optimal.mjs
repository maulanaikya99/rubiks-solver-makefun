import { BASIC, Cube } from './cube.mjs';

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729, 2187];

const N_CORNER = 88179840; // 40320 * 2187
const N_EDGE6 = 42577920;  // (12! / 6!) * 64 = 665280 * 64

// Precompute nPk(12, 6) table via Lehmer/combinadic ranking for 6-of-12 edges
const C12 = Array.from({ length: 13 }, () => new Int32Array(7));
for (let n = 0; n <= 12; n++) {
  C12[n][0] = 1;
  for (let k = 1; k <= Math.min(n, 6); k++) C12[n][k] = C12[n - 1][k - 1] + C12[n - 1][k];
}

function encodeCorners(cp, co) {
  let perm = 0;
  for (let i = 0; i < 7; i++) {
    let smaller = 0;
    const v = cp[i];
    for (let j = i + 1; j < 8; j++) if (cp[j] < v) smaller++;
    perm += smaller * FACT[7 - i];
  }
  let ori = 0;
  for (let i = 0; i < 7; i++) ori = ori * 3 + co[i];
  return perm * 2187 + ori;
}

function decodeCorners(idx, cp, co) {
  let ori = idx % 2187;
  let perm = (idx / 2187) | 0;
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    const o = ori % 3;
    ori = (ori / 3) | 0;
    co[i] = o;
    parity += o;
  }
  co[7] = (3 - (parity % 3)) % 3;
  let avail = 0xff;
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const q = (perm / f) | 0;
    perm %= f;
    let cnt = 0;
    for (let b = 0; b < 8; b++) {
      if ((avail >> b) & 1) {
        if (cnt === q) {
          cp[i] = b;
          avail &= ~(1 << b);
          break;
        }
        cnt++;
      }
    }
  }
}

// Track 6 specific edges (offset = 0 for edges 0..5, offset = 6 for edges 6..11)
// Position of each of the 6 target edges in 0..11 + orientation bit
const posBuf = new Int8Array(6);
const oriBuf = new Int8Array(6);

function encodeEdge6(ep, eo, offset) {
  for (let i = 0; i < 12; i++) {
    const e = ep[i] - offset;
    if (e >= 0 && e < 6) {
      posBuf[e] = i;
      oriBuf[e] = eo[i];
    }
  }
  let rank = 0;
  let ori = 0;
  let usedMask = 0;
  for (let i = 0; i < 6; i++) {
    const p = posBuf[i];
    // Count how many positions < p are still unused
    let freeBefore = 0;
    for (let j = 0; j < p; j++) if (((usedMask >> j) & 1) === 0) freeBefore++;
    usedMask |= 1 << p;
    rank = rank * (12 - i) + freeBefore;
    ori = (ori << 1) | oriBuf[i];
  }
  return (rank << 6) | ori;
}

function decodeEdge6(idx, ep, eo, offset) {
  ep.fill(-1);
  eo.fill(0);
  const ori = idx & 63;
  let rank = idx >>> 6;
  const digits = new Int8Array(6);
  for (let i = 5; i >= 0; i--) {
    const base = 12 - i;
    digits[i] = rank % base;
    rank = (rank / base) | 0;
  }
  let usedMask = 0;
  for (let i = 0; i < 6; i++) {
    let target = digits[i];
    let p = 0;
    while (true) {
      if (((usedMask >> p) & 1) === 0) {
        if (target === 0) break;
        target--;
      }
      p++;
    }
    usedMask |= 1 << p;
    ep[p] = offset + i;
    eo[p] = (ori >>> (5 - i)) & 1;
  }
}

// 18 basic moves (U, U2, U', R, R2, R', ...) as cubie objects
const MOVES18 = [];
for (let f = 0; f < 6; f++) {
  let c = new Cube();
  for (let p = 0; p < 3; p++) {
    c = c.clone().cornerMultiply(BASIC[f]).edgeMultiply(BASIC[f]);
    MOVES18.push(c);
  }
}

const NEXT18 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
    }
  }
  return Int8Array.from(out);
});

let cornerPDB = null; // 4-bit packed Uint8Array (44.09 MB)
let edgePDB0 = null;  // 4-bit packed Uint8Array (21.29 MB)
let edgePDB1 = null;  // 4-bit packed Uint8Array (21.29 MB)

const getNibble = (arr, idx) => (arr[idx >>> 1] >>> ((idx & 1) << 2)) & 0x0f;
const setNibble = (arr, idx, val) => {
  const byteIdx = idx >>> 1;
  if (idx & 1) arr[byteIdx] = (arr[byteIdx] & 0x0f) | (val << 4);
  else arr[byteIdx] = (arr[byteIdx] & 0xf0) | (val & 0x0f);
};

function buildCornerPDB() {
  const pdb = new Uint8Array((N_CORNER + 1) >>> 1).fill(0xff);
  const solved = new Cube();
  const root = encodeCorners(solved.cp, solved.co);
  setNibble(pdb, root, 0);

  let frontier = new Int32Array([root]);
  const cp = new Int8Array(8);
  const co = new Int8Array(8);
  const ncp = new Int8Array(8);
  const nco = new Int8Array(8);

  for (let d = 0; d < 11 && frontier.length > 0; d++) {
    const nextList = [];
    const nd = d + 1;
    for (let i = 0; i < frontier.length; i++) {
      decodeCorners(frontier[i], cp, co);
      for (let m = 0; m < 18; m++) {
        const mv = MOVES18[m];
        for (let to = 0; to < 8; to++) {
          const from = mv.cp[to];
          ncp[to] = cp[from];
          nco[to] = (co[from] + mv.co[to]) % 3;
        }
        const nIdx = encodeCorners(ncp, nco);
        if (getNibble(pdb, nIdx) === 0x0f) {
          setNibble(pdb, nIdx, nd);
          if (nd < 11) nextList.push(nIdx);
        }
      }
    }
    frontier = Int32Array.from(nextList);
  }
  return pdb;
}

function buildEdge6PDB(offset) {
  const pdb = new Uint8Array((N_EDGE6 + 1) >>> 1).fill(0xff);
  const solved = new Cube();
  const root = encodeEdge6(solved.ep, solved.eo, offset);
  setNibble(pdb, root, 0);

  let frontier = new Int32Array([root]);
  const ep = new Int8Array(12);
  const eo = new Int8Array(12);
  const nep = new Int8Array(12);
  const neo = new Int8Array(12);

  // Build up to depth 8 (covers ~98% of states; remaining get lower bound 9!)
  for (let d = 0; d < 8 && frontier.length > 0; d++) {
    const nextList = [];
    const nd = d + 1;
    for (let i = 0; i < frontier.length; i++) {
      decodeEdge6(frontier[i], ep, eo, offset);
      for (let m = 0; m < 18; m++) {
        const mv = MOVES18[m];
        for (let to = 0; to < 12; to++) {
          const from = mv.ep[to];
          const e = ep[from];
          nep[to] = e;
          neo[to] = e >= 0 ? (eo[from] ^ mv.eo[to]) : 0;
        }
        const nIdx = encodeEdge6(nep, neo, offset);
        if (getNibble(pdb, nIdx) === 0x0f) {
          setNibble(pdb, nIdx, nd);
          if (nd < 8) nextList.push(nIdx);
        }
      }
    }
    frontier = Int32Array.from(nextList);
  }
  // Replace unvisited 0x0f with 9 (exact admissible lower bound for depth >= 9)
  for (let i = 0; i < pdb.length; i++) {
    let b = pdb[i];
    if ((b & 0x0f) === 0x0f) b = (b & 0xf0) | 9;
    if ((b & 0xf0) === 0xf0) b = (b & 0x0f) | 0x90;
    pdb[i] = b;
  }
  return pdb;
}

export function initOptimalTables() {
  if (cornerPDB) return;
  cornerPDB = buildCornerPDB();
  edgePDB0 = buildEdge6PDB(0);
  edgePDB1 = buildEdge6PDB(6);
}

// Fast flat typed-array stack for IDA* search (zero GC allocations during search!)
const MAX_D = 24;
const stkCp = new Int8Array(MAX_D * 8);
const stkCo = new Int8Array(MAX_D * 8);
const stkEp = new Int8Array(MAX_D * 12);
const stkEo = new Int8Array(MAX_D * 12);
const path = new Int8Array(MAX_D);

export function solveExactIDA(cube, { maxDepth = 17, nodeLimit = 1200000 } = {}) {
  initOptimalTables();

  for (let i = 0; i < 8; i++) {
    stkCp[i] = cube.cp[i];
    stkCo[i] = cube.co[i];
  }
  for (let i = 0; i < 12; i++) {
    stkEp[i] = cube.ep[i];
    stkEo[i] = cube.eo[i];
  }

  const h0c = getNibble(cornerPDB, encodeCorners(cube.cp, cube.co));
  const h0e0 = getNibble(edgePDB0, encodeEdge6(cube.ep, cube.eo, 0));
  const h0e1 = getNibble(edgePDB1, encodeEdge6(cube.ep, cube.eo, 6));
  const h0 = Math.max(h0c, h0e0, h0e1);

  let spent = 0;
  let aborted = false;

  function dfs(depth, bound, lastFace) {
    const cOff = depth * 8;
    const eOff = depth * 12;
    const cp = stkCp.subarray(cOff, cOff + 8);
    const co = stkCo.subarray(cOff, cOff + 8);
    const ep = stkEp.subarray(eOff, eOff + 12);
    const eo = stkEo.subarray(eOff, eOff + 12);

    const hc = getNibble(cornerPDB, encodeCorners(cp, co));
    const rem = bound - depth;
    if (hc > rem) return false;
    const he0 = getNibble(edgePDB0, encodeEdge6(ep, eo, 0));
    if (he0 > rem) return false;
    const he1 = getNibble(edgePDB1, encodeEdge6(ep, eo, 6));
    if (he1 > rem) return false;

    if (rem === 0) {
      // Verify all 8 corners and 12 edges are completely solved
      for (let i = 0; i < 8; i++) if (cp[i] !== i || co[i] !== 0) return false;
      for (let i = 0; i < 12; i++) if (ep[i] !== i || eo[i] !== 0) return false;
      return true;
    }

    if (++spent > nodeLimit) {
      aborted = true;
      return false;
    }

    const ncOff = (depth + 1) * 8;
    const neOff = (depth + 1) * 12;
    const next = NEXT18[lastFace];

    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const mv = MOVES18[m];
      for (let to = 0; to < 8; to++) {
        const from = mv.cp[to];
        stkCp[ncOff + to] = stkCp[cOff + from];
        stkCo[ncOff + to] = (stkCo[cOff + from] + mv.co[to]) % 3;
      }
      for (let to = 0; to < 12; to++) {
        const from = mv.ep[to];
        stkEp[neOff + to] = stkEp[eOff + from];
        stkEo[neOff + to] = stkEo[eOff + from] ^ mv.eo[to];
      }
      path[depth] = m;
      if (dfs(depth + 1, bound, (m / 3) | 0)) return true;
      if (aborted) return false;
    }
    return false;
  }

  for (let bound = h0; bound <= maxDepth; bound++) {
    if (dfs(0, bound, 6)) {
      return { moves: Array.from(path.subarray(0, bound)), nodes: spent, complete: true };
    }
    if (aborted) break;
  }
  return { moves: null, nodes: spent, complete: !aborted };
}
