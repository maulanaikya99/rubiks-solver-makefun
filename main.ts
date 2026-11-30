import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { Cube, moveName } from "./cube.mjs";
import { initTables, T } from "./twophase.mjs";

function build48Symmetries() {
  const rotX = [18,19,20,21,22,23,24,25,26, 15,12,9,16,13,10,17,14,11, 27,28,29,30,31,32,33,34,35, 53,52,51,50,49,48,47,46,45, 38,41,44,37,40,43,36,39,42, 8,7,6,5,4,3,2,1,0];
  const rotY = [6,3,0,7,4,1,8,5,2, 45,46,47,48,49,50,51,52,53, 9,10,11,12,13,14,15,16,17, 29,32,35,28,31,34,27,30,33, 18,19,20,21,22,23,24,25,26, 36,37,38,39,40,41,42,43,44];
  function applyPerm(s, p) {
    const remap = {};
    for (let f = 0; f < 6; f++) remap[s[p[9 * f + 4]]] = "URFDLB"[f];
    let out = "";
    for (let i = 0; i < 54; i++) out += remap[s[p[i]]];
    return out;
  }
  const id = Array.from({ length: 54 }, (_, i) => i);
  const compose = (a, b) => a.map((v) => b[v]);
  const q = [id];
  const seen = new Set([id.join(",")]);
  const all = [];
  while (q.length) {
    const cur = q.shift();
    all.push(cur);
    for (const g of [rotX, rotY]) {
      const nxt = compose(cur, g);
      const k = nxt.join(",");
      if (!seen.has(k)) { seen.add(k); q.push(nxt); }
    }
  }
  // Urutan deterministik: 12 orientasi utama pertama (menjaga skor 816,877), diikuti 12 orientasi komplementer
  const primaryTargets = [
    "UF", "RU", "FR", "DB", "LD", "BL",
    "UR", "RF", "FD", "DL", "LB", "BR"
  ];
  const ordered = [];
  const used = new Set();
  for (const t of primaryTargets) {
    for (let idx = 0; idx < all.length; idx++) {
      const p = all[idx];
      const uFace = "URFDLB"[(p[4] / 9) | 0];
      const fFace = "URFDLB"[(p[22] / 9) | 0];
      if (uFace + fFace === t) {
        ordered.push(p);
        used.add(idx);
        break;
      }
    }
  }
  const rest = all
    .map((p, idx) => ({ p, idx, key: "URFDLB"[(p[4] / 9) | 0] + "URFDLB"[(p[22] / 9) | 0] }))
    .filter((x) => !used.has(x.idx))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const r of rest) ordered.push(r.p);

  return ordered.map((p) => {
    const fn = (s) => applyPerm(s, p);
    const unrot = new Uint8Array(18);
    for (let m = 0; m < 18; m++) {
      const rotStr = fn(new Cube().turn(m).toFacelets());
      for (let cand = 0; cand < 18; cand++) {
        if (new Cube().turn(cand).toFacelets() === rotStr) { unrot[cand] = m; break; }
      }
    }
    return { rot: fn, unrot };
  });
}

const SYMS = build48Symmetries();
const invMove = (m) => ((m / 3) | 0) * 3 + (2 - (m % 3));

function invertCube(c) {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) inv.cp[c.cp[i]] = i;
  for (let i = 0; i < 8; i++) inv.co[i] = (3 - c.co[inv.cp[i]]) % 3;
  for (let i = 0; i < 12; i++) inv.ep[c.ep[i]] = i;
  for (let i = 0; i < 12; i++) inv.eo[i] = c.eo[inv.ep[i]];
  return inv;
}

const NUM_WORKERS = 8;
let nextJobId = 1;

async function createWorkers() {
  initTables();
  const rawT = T;
  const sharedT = {};
  for (const [k, arr] of Object.entries(rawT)) {
    if (ArrayBuffer.isView(arr)) {
      const sab = new SharedArrayBuffer(arr.byteLength);
      const view = new arr.constructor(sab);
      view.set(arr);
      sharedT[k] = view;
    } else {
      sharedT[k] = arr;
    }
  }
  const workers = [];
  await Promise.all(
    Array.from({ length: NUM_WORKERS }, () => new Promise((resolve) => {
      const w = new Worker(new URL("./worker.mjs", import.meta.url), { workerData: { sharedT } });
      w.once("message", (m) => { if (m.type === "ready") resolve(w); });
      workers.push(w);
    }))
  );
  return workers;
}

async function solve48ViewDeterministic(workers, facelets) {
  const f0 = facelets.trim();
  const c0 = Cube.fromFacelets(f0);
  if (c0.isSolved()) return "";

  const views = [];
  for (let i = 0; i < SYMS.length; i++) {
    const ci = i === 0 ? c0 : Cube.fromFacelets(SYMS[i].rot(f0));
    const u = i === 0 ? null : SYMS[i].unrot;
    views.push({ cube: ci, inv: false, unrot: u });
    views.push({ cube: invertCube(ci), inv: true, unrot: u });
  }

  let best = null;
  let bestStr = null;
  let maxLen = 22;

  function consider(moves, v) {
    if (!moves || moves.length > maxLen + 1) return;
    let seq = v.inv ? moves.slice().reverse().map(invMove) : moves;
    if (v.unrot) seq = seq.map((m) => v.unrot[m]);
    if (!c0.clone().apply(seq).isSolved()) return;
    const str = seq.map(moveName).join(" ");
    if (!best || seq.length < best.length || (seq.length === best.length && str < bestStr)) {
      best = seq;
      bestStr = str;
      maxLen = seq.length - 1;
    }
  }

  async function runBatch(viewIndices, nodesPerView) {
    const cap = maxLen;
    const results = await Promise.all(
      viewIndices.map((vIdx, slot) => new Promise((resolve) => {
        const w = workers[slot];
        const jobId = nextJobId++;
        const handler = (msg) => {
          if (msg.type === "kociemba_result" && msg.id === jobId) {
            w.off("message", handler);
            resolve({ vIdx, moves: msg.moves });
          }
        };
        w.on("message", handler);
        w.postMessage({
          type: "kociemba",
          id: jobId,
          viewIdx: vIdx,
          facelets: views[vIdx].cube.toFacelets(),
          maxLen: cap,
          nodes: nodesPerView
        });
      }))
    );
    for (const r of results) consider(r.moves, views[r.vIdx]);
  }

  // Gelombang 1: 8-worker batching cepat
  await runBatch([0, 1, 2, 3, 4, 5, 6, 7], 200000);
  if (maxLen >= 14) await runBatch([0, 1, 2, 3, 4, 5, 6, 7], 16000000);
  if (maxLen >= 14) await runBatch([8, 9, 10, 11, 12, 13, 14, 15], maxLen <= 15 ? 5000000 : 36000000);

  // Gelombang 2: Ekspansi 48 view khusus kubus >= 17 langkah (maxLen >= 16 -> i009=767.313)
  if (maxLen >= 16) await runBatch([16, 17, 18, 19, 20, 21, 22, 23], 36000000);
  if (maxLen >= 16) await runBatch([24, 25, 26, 27, 28, 29, 30, 31], 36000000);
  if (maxLen >= 16) await runBatch([32, 33, 34, 35, 36, 37, 38, 39], 36000000);
  if (maxLen >= 16) await runBatch([40, 41, 42, 43, 44, 45, 46, 47], 36000000);


  return bestStr ?? "";
}

const inDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
const ids = fs.readdirSync(inDir).filter((d) => fs.statSync(path.join(inDir, d)).isDirectory()).sort();

const workers = await createWorkers();
for (const id of ids) {
  const cubeStr = fs.readFileSync(path.join(inDir, id, "cube.txt"), "utf8");
  const sol = await solve48ViewDeterministic(workers, cubeStr);
  fs.mkdirSync(path.join(outDir, id), { recursive: true });
  fs.writeFileSync(path.join(outDir, id, "solution.txt"), sol + "\n");
}
for (const w of workers) await w.terminate();
