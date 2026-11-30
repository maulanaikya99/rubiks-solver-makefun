import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASIC, Cube, moveName } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';

const ROT_FACE = [1, 2, 0, 4, 5, 3];
const INV_ROT_FACE = [2, 0, 1, 5, 3, 4];

const S_URF = new Cube({
  cp: [0, 3, 7, 4, 1, 2, 6, 5],
  co: [0, 2, 0, 2, 2, 0, 2, 0],
  ep: [8, 0, 11, 4, 9, 2, 10, 6, 1, 3, 7, 5],
  eo: [1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0],
});

function invertCube(c: Cube): Cube {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

const S_URF_INV = invertCube(S_URF);

function mul(a: Cube, b: Cube): Cube {
  return a.clone().cornerMultiply(b).edgeMultiply(b);
}

const TEST_C1 = mul(mul(S_URF_INV, new Cube(BASIC[0])), S_URF);
const FORWARD_UNMAP = TEST_C1.cp.join() === BASIC[ROT_FACE[0]].cp.join();

function unmapMoves(moves: number[], rotCount: number): number[] {
  const map = FORWARD_UNMAP ? ROT_FACE : INV_ROT_FACE;
  return moves.map((m) => {
    let face = (m / 3) | 0;
    const pow = m % 3;
    for (let r = 0; r < rotCount; r++) face = map[face];
    return face * 3 + pow;
  });
}

function invertMoves(moves: number[]): number[] {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    const face = (m / 3) | 0;
    const pow = m % 3;
    out[i] = face * 3 + (2 - pow);
  }
  return out;
}

function isValidSolution(rawCube: Cube, moves: number[]): boolean {
  return rawCube.clone().apply(moves).isSolved();
}

function solveBest(rawCube: Cube): number[] {
  const c0 = rawCube;
  const c1 = mul(mul(S_URF_INV, c0), S_URF);
  const c2 = mul(mul(S_URF_INV, c1), S_URF);

  const views = [
    { cube: c0, rot: 0, inv: false },
    { cube: invertCube(c0), rot: 0, inv: true },
    { cube: c1, rot: 1, inv: false },
    { cube: invertCube(c1), rot: 1, inv: true },
    { cube: c2, rot: 2, inv: false },
    { cube: invertCube(c2), rot: 2, inv: true },
  ];

  let bestMoves: number[] | null = null;
  let bestLen = 23;

  const accept = (raw: number[] | null, rot: number, inv: boolean) => {
    if (!raw || raw.length >= bestLen) return;
    let m = inv ? invertMoves(raw) : raw;
    m = unmapMoves(m, rot);
    if (isValidSolution(rawCube, m)) {
      bestMoves = m;
      bestLen = m.length;
    }
  };

  // Pass 1: Fast shallow Phase-2 across all 6 views (6 * 600k = 3.6M max nodes/cube)
  for (const v of views) {
    if (bestLen <= 14) break;
    const res = solve(v.cube, { maxLength: Math.min(18, bestLen - 1), nodes: 600000, minTarget: 14, maxD2: 5, maxP2Nodes: 50000 });
    accept(res.moves, v.rot, v.inv);
  }

  // Pass 2: Medium depth across all 6 views (6 * 1.4M = 8.4M max nodes/cube)
  for (const v of views) {
    if (bestLen <= 15) break;
    const res = solve(v.cube, { maxLength: Math.min(18, bestLen - 1), nodes: 1400000, minTarget: 15, maxD2: 8, maxP2Nodes: 100000 });
    accept(res.moves, v.rot, v.inv);
  }

  // Pass 3: Focused deeper search ONLY if still > 17 moves
  if (bestLen > 17) {
    for (const v of views) {
      if (bestLen <= 16) break;
      const res = solve(v.cube, { maxLength: bestLen - 1, nodes: 1600000, minTarget: 16, maxD2: 11, maxP2Nodes: 150000 });
      accept(res.moves, v.rot, v.inv);
    }
  }

  // Pass 4: Fallback if still unsolved
  if (!bestMoves) {
    const res = solve(c0, { maxLength: 24, nodes: 3000000, minTarget: 18, maxD2: 14, maxP2Nodes: 300000 });
    accept(res.moves, 0, false);
  }

  return bestMoves ?? [];
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const rawCube = Cube.fromFacelets(facelets);
  if (rawCube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveBest(rawCube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
