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

function solveView(rawCube: Cube, rot: number, inv: boolean): number[] | null {
  let c = rawCube;
  for (let r = 0; r < rot; r++) c = mul(mul(S_URF_INV, c), S_URF);
  if (inv) c = invertCube(c);

  let bestMoves: number[] | null = null;
  let bestLen = 23;

  const accept = (raw: number[] | null) => {
    if (!raw || raw.length >= bestLen) return;
    let m = inv ? invertMoves(raw) : raw;
    m = unmapMoves(m, rot);
    if (isValidSolution(rawCube, m)) {
      bestMoves = m;
      bestLen = m.length;
    }
  };

  // Pass 1: Low-Phase2 sweep (maxD2=5, 2.5M nodes) -> fast optimal <=16 search
  const r1 = solve(c, { maxLength: 17, nodes: 2500000, minTarget: 14, maxD2: 5, maxP2Nodes: 100000 });
  accept(r1.moves);

  // Pass 2: Deep balanced sweep (maxD2=8, 12M nodes) -> reaches d1=11-12 without Phase-2 hijacking
  if (bestLen > 15) {
    const r2 = solve(c, { maxLength: Math.min(18, bestLen - 1), nodes: 12000000, minTarget: 15, maxD2: 8, maxP2Nodes: 180000 });
    accept(r2.moves);
  }

  // Pass 3: Extra push ONLY for stubborn cubes still > 17 moves (focused budget on hard instances)
  if (bestLen > 17) {
    const r3 = solve(c, { maxLength: bestLen - 1, nodes: 10000000, minTarget: 16, maxD2: 12, maxP2Nodes: 350000 });
    accept(r3.moves);
  }

  return bestMoves;
}

if (!isMainThread) {
  initTables();
  const { rot, inv } = workerData as { rot: number; inv: boolean };
  parentPort!.on('message', (msg: { id: string; facelets: string }) => {
    const rawCube = Cube.fromFacelets(msg.facelets)!;
    const moves = solveView(rawCube, rot, inv);
    parentPort!.postMessage({ id: msg.id, moves });
  });
} else {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const selfUrl = fileURLToPath(import.meta.url);

  const specs = [
    { rot: 0, inv: false },
    { rot: 0, inv: true },
    { rot: 1, inv: false },
    { rot: 1, inv: true },
    { rot: 2, inv: false },
    { rot: 2, inv: true },
  ];
  const workers = specs.map((s) => new Worker(selfUrl, { workerData: s }));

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
