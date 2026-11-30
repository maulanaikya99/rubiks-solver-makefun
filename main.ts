import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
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

function solveAxis(rawCube: Cube, rot: number): number[] | null {
  let c = rawCube;
  for (let r = 0; r < rot; r++) c = mul(mul(S_URF_INV, c), S_URF);
  const views = [
    { cube: c, inv: false },
    { cube: invertCube(c), inv: true },
  ];

  let bestMoves: number[] | null = null;
  let bestLen = 23;

  const accept = (raw: number[] | null, inv: boolean) => {
    if (!raw || raw.length >= bestLen) return;
    let m = inv ? invertMoves(raw) : raw;
    m = unmapMoves(m, rot);
    if (isValidSolution(rawCube, m)) {
      bestMoves = m;
      bestLen = m.length;
    }
  };

  for (const v of views) {
    if (bestLen <= 14) break;
    const res = solve(v.cube, { maxLength: Math.min(18, bestLen - 1), nodes: 1500000, minTarget: 14, maxD2: 5 });
    accept(res.moves, v.inv);
  }

  for (const v of views) {
    if (bestLen <= 14) break;
    const res = solve(v.cube, { maxLength: Math.min(19, bestLen - 1), nodes: 6500000, minTarget: 14, maxD2: 8 });
    accept(res.moves, v.inv);
  }

  if (bestLen > 18) {
    const res = solve(views[0].cube, { maxLength: bestLen - 1, nodes: 3000000, minTarget: 17, maxD2: 14 });
    accept(res.moves, false);
  }

  return bestMoves;
}

if (!isMainThread) {
  initTables();
  const rot = workerData.rot as number;
  parentPort!.on('message', (msg: { id: string; facelets: string }) => {
    const rawCube = Cube.fromFacelets(msg.facelets)!;
    const moves = solveAxis(rawCube, rot);
    parentPort!.postMessage({ id: msg.id, moves });
  });
} else {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const selfUrl = fileURLToPath(import.meta.url);

  const workers = [0, 1, 2].map((rot) => new Worker(selfUrl, { workerData: { rot } }));

  const solveAll = async () => {
    const ids = readdirSync(I).sort();
    for (const id of ids) {
      const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
      const rawCube = Cube.fromFacelets(facelets);
      if (rawCube === null) throw new Error(`${id}/cube.txt names no cube`);

      const results = await Promise.all(
        workers.map(
          (w) =>
            new Promise<number[] | null>((resolve) => {
              w.once('message', (msg: { id: string; moves: number[] | null }) => resolve(msg.moves));
              w.postMessage({ id, facelets });
            })
        )
      );

      let best: number[] | null = null;
      for (const m of results) {
        if (m && isValidSolution(rawCube, m)) {
          if (!best || m.length < best.length) best = m;
        }
      }
      if (!best) best = [];

      mkdirSync(join(O, id), { recursive: true });
      writeFileSync(join(O, id, 'solution.txt'), best.map(moveName).join(' ') + '\n');
    }
    await Promise.all(workers.map((w) => w.terminate()));
  };

  await solveAll();
}
