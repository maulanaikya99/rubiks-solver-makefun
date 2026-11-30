import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, FACES, moveName } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';

// 120-degree axis rotation URF -> RFL -> FLU (maps faces U,R,F,D,L,B -> R,F,U,L,B,D)
const ROT_FACE = [1, 2, 0, 4, 5, 3];
const INV_ROT_FACE = [2, 0, 1, 5, 3, 4];

function rotateFacelets(s: string): string {
  // Rotate whole cube around URF-DBL diagonal: U->R, R->F, F->U, D->L, L->B, B->D
  const rot90CW = (f: string) => f[6] + f[3] + f[0] + f[7] + f[4] + f[1] + f[8] + f[5] + f[2];
  const rot90CCW = (f: string) => f[2] + f[5] + f[8] + f[1] + f[4] + f[7] + f[0] + f[3] + f[6];
  const rot180 = (f: string) => f[8] + f[7] + f[6] + f[5] + f[4] + f[3] + f[2] + f[1] + f[0];
  const mapColor = (ch: string) => FACES[ROT_FACE[FACES.indexOf(ch)]];
  const recolor = (str: string) => str.split('').map(mapColor).join('');

  const U = s.slice(0, 9), R = s.slice(9, 18), F = s.slice(18, 27);
  const D = s.slice(27, 36), L = s.slice(36, 45), B = s.slice(45, 54);

  const nU = rot90CW(F);
  const nR = rot180(U);
  const nF = rot90CW(R);
  const nD = rot90CW(B);
  const nL = rot90CCW(D);
  const nB = rot90CCW(L);

  return recolor(nU + nR + nF + nD + nL + nB);
}

function unmapMoves(moves: number[], rotCount: number): number[] {
  return moves.map((m) => {
    let face = (m / 3) | 0;
    const pow = m % 3;
    for (let r = 0; r < rotCount; r++) face = INV_ROT_FACE[face];
    return face * 3 + pow;
  });
}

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

function solveOptimal(facelets: string): number[] {
  const views: { cube: Cube; rot: number; inv: boolean }[] = [];
  let curStr = facelets;
  for (let r = 0; r < 3; r++) {
    const c = Cube.fromFacelets(curStr);
    if (!c) throw new Error('Invalid rotated cube');
    views.push({ cube: c, rot: r, inv: false });
    views.push({ cube: invertCube(c), rot: r, inv: true });
    if (r < 2) curStr = rotateFacelets(curStr);
  }

  let bestMoves: number[] | null = null;
  let bestLen = 19; // Every scramble is <= 18 moves

  // Phase A: Quick pass across all 6 views (150k nodes each) to immediately catch easy optimal solutions
  for (const v of views) {
    if (bestLen <= 14) break;
    const res = solve(v.cube, { maxLength: bestLen - 1, nodes: 150000, minTarget: 14 });
    if (res.moves && res.moves.length < bestLen) {
      let m = res.moves;
      if (v.inv) m = invertMoves(m);
      m = unmapMoves(m, v.rot);
      bestMoves = m;
      bestLen = m.length;
    }
  }

  // Phase B: Deep deterministic search across all 6 views (1.5M nodes each) to push down to par (14-16)
  for (const v of views) {
    if (bestLen <= 14) break;
    const res = solve(v.cube, { maxLength: bestLen - 1, nodes: 1500000, minTarget: 14 });
    if (res.moves && res.moves.length < bestLen) {
      let m = res.moves;
      if (v.inv) m = invertMoves(m);
      m = unmapMoves(m, v.rot);
      bestMoves = m;
      bestLen = m.length;
    }
  }

  // Fallback if somehow > 18
  if (!bestMoves) {
    const res = solve(views[0].cube, { maxLength: 22, nodes: 5000000, minTarget: 18 });
    bestMoves = res.moves ?? [];
  }

  return bestMoves;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const rawCube = Cube.fromFacelets(facelets);
  if (rawCube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveOptimal(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
