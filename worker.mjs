import { parentPort, workerData } from "node:worker_threads";
import { Cube } from "./cube.mjs";
import { initTables, solve } from "./twophase.mjs";

initTables(workerData.sharedT);
parentPort.postMessage({ type: "ready" });

parentPort.on("message", (msg) => {
  if (msg.type === "kociemba") {
    const cube = Cube.fromFacelets(msg.facelets);
    const res = solve(cube, { maxLength: msg.maxLen, nodes: msg.nodes, first: false });
    parentPort.postMessage({ type: "kociemba_result", id: msg.id, viewIdx: msg.viewIdx, moves: res.moves });
  }
});
