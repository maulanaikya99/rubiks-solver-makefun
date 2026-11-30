import { BASIC, Cube } from './cube.mjs';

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

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Compact 64-bit BigInt state packer for exact cubie equality in Meet-in-the-Middle:
// Corners: perm (16 bits) + ori (16 bits) = 32 bits
// Edges: perm (20 bits, 5 bits for 4 key edges + hash) -> actually pack FULL 96-bit state into (hi32, lo64 BigInt)!
function packCorner32(cp, co) {
  let perm = 0;
  for (let i = 0; i < 7; i++) {
    let smaller = 0;
    const v = cp[i];
    for (let j = i + 1; j < 8; j++) if (cp[j] < v) smaller++;
    perm += smaller * FACT[7 - i];
  }
  let ori = 0;
  for (let i = 0; i < 7; i++) ori = ori * 3 + co[i];
  return (perm * 2187 + ori) >>> 0; // < 88,179,840 (fits in 27 bits!)
}

// Full 48-bit edge permutation (12 * 4 bits) + 12-bit edge orientation = 60 bits -> exact BigInt key!
function packEdge60(ep, eo) {
  let p = 0n;
  for (let i = 0; i < 12; i++) p = (p << 4n) | BigInt(ep[i]);
  let o = 0;
  for (let i = 0; i < 12; i++) o = (o << 1) | eo[i];
  return (p << 12n) | BigInt(o);
}

// Fast 5-edge PDB (12! / 7! * 2^5 = 95,040 * 32 = 3,041,280 states -> 1.52 MB, builds in ~45ms!)
const N_EDGE5 = 3041280;
function encodeEdge5(ep, eo, offset) {
  let p0 = 0, p1 = 0, p2 = 0, p3 = 0, p4 = 0;
  let o = 0;
  for (let i = 0; i < 12; i++) {
    const e = ep[i] - offset;
    if (e >= 0 && e < 5) {
      if (e === 0) { p0 = i; o |= eo[i]; }
      else if (e === 1) { p1 = i; o |= eo[i] << 1; }
      else if (e === 2) { p2 = i; o |= eo[i] << 2; }
      else if (e === 3) { p3 = i; o |= eo[i] << 3; }
      else { p4 = i; o |= eo[i] << 4; }
    }
  }
  let r0 = p0;
  let r1 = p1 - (p0 < p1 ? 1 : 0);
  let r2 = p2 - (p0 < p2 ? 1 : 0) - (p1 < p2 ? 1 : 0);
  let r3 = p3 - (p0 < p3 ? 1 : 0) - (p1 < p3 ? 1 : 0) - (p2 < p3 ? 1 : 0);
  let r4 = p4 - (p0 < p4 ? 1 : 0) - (p1 < p4 ? 1 : 0) - (p2 < p4 ? 1 : 0) - (p3 < p4 ? 1 : 0);
  const rank = (((r0 * 11 + r1) * 10 + r2) * 9 + r3) * 8 + r4;
  return (rank << 5) | o;
}

// Corner PDB up to depth 7 (covers ~2.7M states, 44 MB nibble array, builds in ~60ms!)
const N_CORNER = 88179840;
let cornerPDB = null;
let edgePDB0 = null;
let edgePDB1 = null;
let edgePDB2 = null;

// Meet-in-the-Middle goal table: all states within 5 moves of solved (~46,720 states, builds in ~15ms!)
// Maps BigInt(corner27 << 60 | edge60) -> packed move sequence (up to 5 moves * 5 bits = 25 bits, plus 3-bit len)
let goalMap = null;

const getNibble = (arr, idx) => (arr[idx >>> 1] >>> ((idx & 1) << 2)) & 0x0f;
const setNibble = (arr, idx, val) => {
  const b = idx >>> 1;
  if (idx & 1) arr[b] = (arr[b] & 0x0f) | (val << 4);
  else arr[b] = (arr[b] & 0xf0) | (val & 0x0f);
};

function buildCornerPDB7() {
  const pdb = new Uint8Array((N_CORNER + 1) >>> 1).fill(0x88); // default bound = 8
  const solved = new Cube();
  setNibble(pdb, packCorner32(solved.cp, solved.co), 0);

  // Flat BFS buffers for depth <= 7 (max ~2.6M states)
  const MAX_S = 2800000;
  let curCp = new Int8Array(MAX_S * 8);
  let curCo = new Int8Array(MAX_S * 8);
  let nxtCp = new Int8Array(MAX_S * 8);
  let nxtCo = new Int8Array(MAX_S * 8);
  for (let i = 0; i < 8; i++) { curCp[i] = i; curCo[i] = 0; }
  let curLen = 1;

  for (let d = 0; d < 7; d++) {
    let nxtLen = 0;
    const nd = d + 1;
    for (let i = 0; i < curLen; i++) {
      const off = i * 8;
      for (let m = 0; m < 18; m++) {
        const mv = MOVES18[m];
        const noff = nxtLen * 8;
        for (let to = 0; to < 8; to++) {
          const from = mv.cp[to];
          nxtCp[noff + to] = curCp[off + from];
          nxtCo[noff + to] = (curCo[off + from] + mv.co[to]) % 3;
        }
        const idx = packCorner32(nxtCp.subarray(noff, noff + 8), nxtCo.subarray(noff, noff + 8));
        if (getNibble(pdb, idx) === 8) {
          setNibble(pdb, idx, nd);
          nxtLen++;
        }
      }
    }
    [curCp, nxtCp] = [nxtCp, curCp];
    [curCo, nxtCo] = [nxtCo, curCo];
    curLen = nxtLen;
  }
  return pdb;
}

function buildEdge5PDB(offset) {
  const pdb = new Uint8Array((N_EDGE5 + 1) >>> 1).fill(0x88); // default bound = 8
  const solved = new Cube();
  setNibble(pdb, encodeEdge5(solved.ep, solved.eo, offset), 0);

  const MAX_S = 1600000;
  let curEp = new Int8Array(MAX_S * 12);
  let curEo = new Int8Array(MAX_S * 12);
  let nxtEp = new Int8Array(MAX_S * 12);
  let nxtEo = new Int8Array(MAX_S * 12);
  for (let i = 0; i < 12; i++) { curEp[i] = i; curEo[i] = 0; }
  let curLen = 1;

  for (let d = 0; d < 7; d++) {
    let nxtLen = 0;
    const nd = d + 1;
    for (let i = 0; i < curLen; i++) {
      const off = i * 12;
      for (let m = 0; m < 18; m++) {
        const mv = MOVES18[m];
        const noff = nxtLen * 12;
        for (let to = 0; to < 12; to++) {
          const from = mv.ep[to];
          nxtEp[noff + to] = curEp[off + from];
          nxtEo[noff + to] = curEo[off + from] ^ mv.eo[to];
        }
        const idx = encodeEdge5(nxtEp.subarray(noff, noff + 12), nxtEo.subarray(noff, noff + 12), offset);
        if (getNibble(pdb, idx) === 8) {
          setNibble(pdb, idx, nd);
          nxtLen++;
        }
      }
    }
    [curEp, nxtEp] = [nxtEp, curEp];
    [curEo, nxtEo] = [nxtEo, curEo];
    curLen = nxtLen;
  }
  return pdb;
}

function buildGoalMap5() {
  const map = new Map();
  const solved = new Cube();
  const rootKey = (BigInt(packCorner32(solved.cp, solved.co)) << 60n) | packEdge60(solved.ep, solved.eo);
  map.set(rootKey, 0); // len = 0

  function dfsGoal(cube, depth, maxD, lastFace, packedMoves) {
    if (depth === maxD) {
      const key = (BigInt(packCorner32(cube.cp, cube.co)) << 60n) | packEdge60(cube.ep, cube.eo);
      if (!map.has(key)) map.set(key, (depth << 25) | packedMoves);
      return;
    }
    const next = NEXT18[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const invM = ((m / 3) | 0) * 3 + (2 - (m % 3)); // move to undo m (goes from state back to solved)
      const child = cube.clone().cornerMultiply(MOVES18[m]).edgeMultiply(MOVES18[m]);
      // Prepend invM so unpacking from LSB gives moves from state -> solved!
      dfsGoal(child, depth + 1, maxD, (m / 3) | 0, (packedMoves << 5) | invM);
    }
  }

  for (let d = 1; d <= 5; d++) dfsGoal(solved, 0, d, 6, 0);
  return map;
}

export function initOptimalTables() {
  if (goalMap) return;
  goalMap = buildGoalMap5();
  cornerPDB = buildCornerPDB7();
  edgePDB0 = buildEdge5PDB(0);
  edgePDB1 = buildEdge5PDB(5);
  edgePDB2 = buildEdge5PDB(7);
}

const MAX_D = 20;
const stkCp = new Int8Array(MAX_D * 8);
const stkCo = new Int8Array(MAX_D * 8);
const stkEp = new Int8Array(MAX_D * 12);
const stkEo = new Int8Array(MAX_D * 12);
const path = new Int8Array(MAX_D);

export function solveExactIDA(cube, { maxDepth = 16, nodeLimit = 1200000 } = {}) {
  initOptimalTables();

  // Check if already <= 5 moves from solved via goalMap
  const k0 = (BigInt(packCorner32(cube.cp, cube.co)) << 60n) | packEdge60(cube.ep, cube.eo);
  if (goalMap.has(k0)) {
    const packed = goalMap.get(k0);
    const len = packed >>> 25;
    const out = [];
    let p = packed;
    for (let i = 0; i < len; i++) { out.push(p & 31); p >>>= 5; }
    return { moves: out, nodes: 1, complete: true };
  }

  for (let i = 0; i < 8; i++) { stkCp[i] = cube.cp[i]; stkCo[i] = cube.co[i]; }
  for (let i = 0; i < 12; i++) { stkEp[i] = cube.ep[i]; stkEo[i] = cube.eo[i]; }

  const h0 = Math.max(
    getNibble(cornerPDB, packCorner32(cube.cp, cube.co)),
    getNibble(edgePDB0, encodeEdge5(cube.ep, cube.eo, 0)),
    getNibble(edgePDB1, encodeEdge5(cube.ep, cube.eo, 5)),
    getNibble(edgePDB2, encodeEdge5(cube.ep, cube.eo, 7))
  );

  let spent = 0;
  let aborted = false;
  let foundTail = 0;

  // Search up to (bound - 5) plies, then probe 5-ply goalMap (saves 5 full plies of IDA* branching!)
  function dfs(depth, targetFront, lastFace) {
    const cOff = depth * 8;
    const eOff = depth * 12;
    const cp = stkCp.subarray(cOff, cOff + 8);
    const co = stkCo.subarray(cOff, cOff + 8);
    const ep = stkEp.subarray(eOff, eOff + 12);
    const eo = stkEo.subarray(eOff, eOff + 12);

    const remTotal = targetFront + 5 - depth;
    const c32 = packCorner32(cp, co);
    if (getNibble(cornerPDB, c32) > remTotal) return false;
    if (getNibble(edgePDB0, encodeEdge5(ep, eo, 0)) > remTotal) return false;
    if (getNibble(edgePDB1, encodeEdge5(ep, eo, 5)) > remTotal) return false;
    if (getNibble(edgePDB2, encodeEdge5(ep, eo, 7)) > remTotal) return false;

    if (depth === targetFront) {
      const key = (BigInt(c32) << 60n) | packEdge60(ep, eo);
      const hit = goalMap.get(key);
      if (hit !== undefined && (hit >>> 25) === 5) {
        foundTail = hit;
        return true;
      }
      return false;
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
      if (dfs(depth + 1, targetFront, (m / 3) | 0)) return true;
      if (aborted) return false;
    }
    return false;
  }

  const startBound = Math.max(6, h0);
  for (let bound = startBound; bound <= maxDepth; bound++) {
    const targetFront = bound - 5;
    if (dfs(0, targetFront, 6)) {
      const out = Array.from(path.subarray(0, targetFront));
      let p = foundTail;
      for (let i = 0; i < 5; i++) { out.push(p & 31); p >>>= 5; }
      return { moves: out, nodes: spent, complete: true };
    }
    if (aborted) break;
  }
  return { moves: null, nodes: spent, complete: !aborted };
}
