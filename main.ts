import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASIC, Cube, moveName } from './cube.mjs';
import { initOptimalTables, solveExactIDA } from './optimal.mjs';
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

function solveOptimal(rawCube: Cube): number[] {
  const inv0 = invertCube(rawCube);

  // Stage 1: Exact Optimal IDA* (God's Algorithm) on forward and inverse cube up to depth 16
  for (const [d, budget] of [
    [14, 1500000],
    [15, 2500000],
    [16, 4500000],
  ] as const) {
    const fwd = solveExactIDA(rawCube, { maxDepth: d, nodeLimit: budget });
    if (fwd.moves && isValidSolution(rawCube, fwd.moves)) return fwd.moves;

    const bwd = solveExactIDA(inv0, { maxDepth: d, nodeLimit: budget });
    if (bwd.moves) {
      const m = invertMoves(bwd.moves);
      if (isValidSolution(rawCube, m)) return m;
    }
  }

  // Stage 2: Depth 17 exact check before falling back to 6-view Two-Phase
  const fwd17 = solveExactIDA(rawCube, { maxDepth: 17, nodeLimit: 4000000 });
  if (fwd17.moves && isValidSolution(rawCube, fwd17.moves)) return fwd17.moves;

  const bwd17 = solveExactIDA(inv0, { maxDepth: 17, nodeLimit: 4000000 });
  if (bwd17.moves) {
    const m = invertMoves(bwd17.moves);
    if (isValidSolution(rawCube, m)) return m;
  }

  // Stage 3: 6-view Two-Phase fallback for L=18 hard scrambles
  initTables();
  const c1 = mul(mul(S_URF_INV, rawCube), S_URF);
  const c2 = mul(mul(S_URF_INV, c1), S_URF);
  const views = [
    { cube: rawCube, rot: 0, inv: false },
    { cube: inv0, rot: 0, inv: true },
    { cube: c1, rot: 1, inv: false },
    { cube: invertCube(c1), rot: 1, inv: true },
    { cube: c2, rot: 2, inv: false },
    { cube: invertCube(c2), rot: 2, inv: true },
  ];

  let bestMoves: number[] | null = null;
  let bestLen = 22;

  for (const v of views) {
    if (bestLen <= 16) break;
    const res = solve(v.cube, { maxLength: Math.min(18, bestLen - 1), nodes: 1500000, minTarget: 16, maxD2: 7 });
    if (res.moves && res.moves.length < bestLen) {
      let m = v.inv ? invertMoves(res.moves) : res.moves;
      m = unmapMoves(m, v.rot);
      if (isValidSolution(rawCube, m)) {
        bestMoves = m;
        bestLen = m.length;
      }
    }
  }

  if (!bestMoves) {
    const res = solve(rawCube, { maxLength: 24, nodes: 5000000, minTarget: 18, maxD2: 14 });
    bestMoves = res.moves && isValidSolution(rawCube, res.moves) ? res.moves : [];
  }

  return bestMoves;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initOptimalTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const rawCube = Cube.fromFacelets(facelets);
  if (rawCube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveOptimal(rawCube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
