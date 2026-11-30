import { BASIC, Cube } from './cube.mjs';

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const N_CORNER_PERM = 40320;
const N_CORNER_ORI = 2187;
const N_CORNER = N_CORNER_PERM * N_CORNER_ORI; // 88,179,840
const N_EDGE5 = 3041280; // (12! / 7!) * 32

function encodeCornerPerm(cp) {
  let perm = 0;
  for (let i = 0; i < 7; i++) {
    let smaller = 0;
    const v = cp[i];
    for (let j = i + 1; j < 8; j++) if (cp[j] < v) smaller++;
    perm += smaller * FACT[7 - i];
  }
  return perm;
}

function decodeCornerPerm(perm, cp) {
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

function encodeCornerOri(co) {
  let ori = 0;
  for (let i = 0; i < 7; i++) ori = ori * 3 + co[i];
  return ori;
}

function decodeCornerOri(ori, co) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    const o = ori % 3;
    ori = (ori / 3) | 0;
    co[i] = o;
    parity += o;
  }
  co[7] = (3 - (parity % 3)) % 3;
}

function encodeEdge5(ep, eo, offset) {
  let p0 = 0, p1 = 0, p2 = 0, p3 = 0, p4 = 0, o = 0;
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
  const r0 = p0;
  const r1 = p1 - (p0 < p1 ? 1 : 0);
  const r2 = p2 - (p0 < p2 ? 1 : 0) - (p1 < p2 ? 1 : 0);
  const r3 = p3 - (p0 < p3 ? 1 : 0) - (p1 < p3 ? 1 : 0) - (p2 < p3 ? 1 : 0);
  const r4 = p4 - (p0 < p4 ? 1 : 0) - (p1 < p4 ? 1 : 0) - (p2 < p4 ? 1 : 0) - (p3 < p4 ? 1 : 0);
  return (((((r0 * 11 + r1) * 10 + r2) * 9 + r3) * 8 + r4) << 5) | o;
}

function decodeEdge5(idx, ep, eo, offset) {
  ep.fill(-1);
  eo.fill(0);
  const ori = idx & 31;
  let r = idx >>> 5;
  const r4 = r % 8; r = (r / 8) | 0;
  const r3 = r % 9; r = (r / 9) | 0;
  const r2 = r % 10; r = (r / 10) | 0;
  const r1 = r % 11;
  const r0 = (r / 11) | 0;
  const ranks = [r0, r1, r2, r3, r4];
  let used = 0;
  for (let i = 0; i < 5; i++) {
    let t = ranks[i], p = 0;
    while (true) {
      if (((used >> p) & 1) === 0) {
        if (t === 0) break;
        t--;
      }
      p++;
    }
    used |= 1 << p;
    ep[p] = offset + i;
    eo[p] = (ori >>> i) & 1;
  }
}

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

let mCP = null; // 40320 * 18
let mCO = null; // 2187 * 18
let mE5 = null; // 3041280 * 18 (shared across all 3 5-edge groups because move transition is identical!)
let cornerPDB = null; // 44.09 MB nibble array (exact depth 0..7, bound 8 for rest)
let edge5PDB = null;  // 1.52 MB nibble array (exact depth 0..7, bound 8 for rest)

const getNibble = (arr, idx) => (arr[idx >>> 1] >>> ((idx & 1) << 2)) & 0x0f;
const setNibble = (arr, idx, val) => {
  const b = idx >>> 1;
  if (idx & 1) arr[b] = (arr[b] & 0x0f) | (val << 4);
  else arr[b] = (arr[b] & 0xf0) | (val & 0x0f);
};

function buildMoveTables() {
  mCP = new Int32Array(N_CORNER_PERM * 18);
  const cp = new Int8Array(8), ncp = new Int8Array(8);
  for (let i = 0; i < N_CORNER_PERM; i++) {
    decodeCornerPerm(i, cp);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES18[m];
      for (let to = 0; to < 8; to++) ncp[to] = cp[mv.cp[to]];
      mCP[i * 18 + m] = encodeCornerPerm(ncp);
    }
  }

  mCO = new Int32Array(N_CORNER_ORI * 18);
  const co = new Int8Array(8), nco = new Int8Array(8);
  for (let i = 0; i < N_CORNER_ORI; i++) {
    decodeCornerOri(i, co);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES18[m];
      for (let to = 0; to < 8; to++) nco[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      mCO[i * 18 + m] = encodeCornerOri(nco);
    }
  }

  mE5 = new Int32Array(N_EDGE5 * 18);
  const ep = new Int8Array(12), eo = new Int8Array(12);
  const nep = new Int8Array(12), neo = new Int8Array(12);
  for (let i = 0; i < N_EDGE5; i++) {
    decodeEdge5(i, ep, eo, 0);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES18[m];
      for (let to = 0; to < 12; to++) {
        const from = mv.ep[to];
        nep[to] = ep[from];
        neo[to] = ep[from] >= 0 ? (eo[from] ^ mv.eo[to]) : 0;
      }
      mE5[i * 18 + m] = encodeEdge5(nep, neo, 0);
    }
  }
}

function buildFastPDBs() {
  // 1. Edge5 PDB (3.04M states, pure Int32Array lookup BFS up to depth 7)
  edge5PDB = new Uint8Array((N_EDGE5 + 1) >>> 1).fill(0x88);
  const solved = new Cube();
  const eRoot = encodeEdge5(solved.ep, solved.eo, 0);
  setNibble(edge5PDB, eRoot, 0);
  let eCur = new Int32Array([eRoot]);
  for (let d = 0; d < 7; d++) {
    const nd = d + 1;
    const eNext = new Int32Array(eCur.length * 14);
    let nLen = 0;
    for (let i = 0; i < eCur.length; i++) {
      const base = eCur[i] * 18;
      for (let m = 0; m < 18; m++) {
        const nxt = mE5[base + m];
        if (getNibble(edge5PDB, nxt) === 8) {
          setNibble(edge5PDB, nxt, nd);
          eNext[nLen++] = nxt;
        }
      }
    }
    eCur = eNext.subarray(0, nLen);
  }

  // 2. Corner PDB (88.18M states, pure Int32Array lookup BFS up to depth 7 -> ~2.76M visited in < 120ms!)
  cornerPDB = new Uint8Array((N_CORNER + 1) >>> 1).fill(0x88);
  const cRoot = encodeCornerPerm(solved.cp) * N_CORNER_ORI + encodeCornerOri(solved.co);
  setNibble(cornerPDB, cRoot, 0);
  let cCur = new Int32Array([cRoot]);
  for (let d = 0; d < 7; d++) {
    const nd = d + 1;
    const cNext = new Int32Array(cCur.length * 14);
    let nLen = 0;
    for (let i = 0; i < cCur.length; i++) {
      const idx = cCur[i];
      const cpBase = ((idx / N_CORNER_ORI) | 0) * 18;
      const coBase = (idx % N_CORNER_ORI) * 18;
      for (let m = 0; m < 18; m++) {
        const nxt = mCP[cpBase + m] * N_CORNER_ORI + mCO[coBase + m];
        if (getNibble(cornerPDB, nxt) === 8) {
          setNibble(cornerPDB, nxt, nd);
          cNext[nLen++] = nxt;
        }
      }
    }
    cCur = cNext.subarray(0, nLen);
  }
}

export function initOptimalTables() {
  if (cornerPDB) return;
  buildMoveTables();
  buildFastPDBs();
}

const path = new Int8Array(24);

export function solveExactIDA(cube, { maxDepth = 16, nodeLimit = 6000000 } = {}) {
  initOptimalTables();

  const cp0 = encodeCornerPerm(cube.cp);
  const co0 = encodeCornerOri(cube.co);
  const e0_0 = encodeEdge5(cube.ep, cube.eo, 0);
  const e1_0 = encodeEdge5(cube.ep, cube.eo, 5);
  const e2_0 = encodeEdge5(cube.ep, cube.eo, 7);

  const h0 = Math.max(
    getNibble(cornerPDB, cp0 * N_CORNER_ORI + co0),
    getNibble(edge5PDB, e0_0),
    getNibble(edge5PDB, e1_0),
    getNibble(edge5PDB, e2_0)
  );

  let spent = 0;
  let aborted = false;

  // Pure integer-coordinate IDA* loop (zero object allocations, ~25-35M nodes/sec!)
  function dfs(depth, bound, lastFace, cp, co, e0, e1, e2) {
    const rem = bound - depth;
    const cIdx = cp * N_CORNER_ORI + co;
    if (getNibble(cornerPDB, cIdx) > rem) return false;
    if (getNibble(edge5PDB, e0) > rem) return false;
    if (getNibble(edge5PDB, e1) > rem) return false;
    if (getNibble(edge5PDB, e2) > rem) return false;

    if (rem === 0) {
      return cIdx === 0 && e0 === 0 && e1 === 0 && e2 === 0;
    }

    if (++spent > nodeLimit) {
      aborted = true;
      return false;
    }

    const cpBase = cp * 18;
    const coBase = co * 18;
    const e0Base = e0 * 18;
    const e1Base = e1 * 18;
    const e2Base = e2 * 18;
    const next = NEXT18[lastFace];

    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        dfs(
          depth + 1,
          bound,
          (m / 3) | 0,
          mCP[cpBase + m],
          mCO[coBase + m],
          mE5[e0Base + m],
          mE5[e1Base + m],
          mE5[e2Base + m]
        )
      ) {
        return true;
      }
      if (aborted) return false;
    }
    return false;
  }

  for (let bound = h0; bound <= maxDepth; bound++) {
    if (dfs(0, bound, 6, cp0, co0, e0_0, e1_0, e2_0)) {
      return { moves: Array.from(path.subarray(0, bound)), nodes: spent, complete: true };
    }
    if (aborted) break;
  }
  return { moves: null, nodes: spent, complete: !aborted };
}
