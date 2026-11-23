// Per-frame cost of redrawing a session's past Code Mode calls with nested Bash. Run from the repository root: bun bench/redraw.ts
import { takeWork } from "./work-counter.ts";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { CHILDREN_PER_CALL, mountSession } from "./session.ts";

const FRAMES = 5;
const rows = [];
for (const calls of [4, 16, 32, 200]) {
  const { frame } = await mountSession(calls);
  frame();
  takeWork();
  const durations: number[] = [];
  let perFrame = takeWork();
  for (let index = 0; index < FRAMES; index++) {
    const startedAt = performance.now();
    frame();
    durations.push(performance.now() - startedAt);
    perFrame = takeWork();
  }
  const median = [...durations].sort((left, right) => left - right)[Math.floor(FRAMES / 2)];
  rows.push({
    "codemode calls": calls,
    "nested Bash children": calls * CHILDREN_PER_CALL,
    "frame ms (median)": Number(median.toFixed(2)),
    "tree-sitter parses/frame": perFrame.parses,
    "tree-sitter queries/frame": perFrame.queries,
  });
}
console.log(`Pi ${VERSION}, Bun ${Bun.version}`);
console.table(rows);
