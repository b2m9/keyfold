// Usage: node run.ts [--time <ms>] [contender-prefix...]
// Compares keyfold with its alternatives and prints markdown tables:
// throughput, then structural sharing. Every contender is verified first.

import { parseArgs } from "node:util";
import {
  contenders,
  environment,
  positive,
  timeOps,
  trajectory,
  verify,
  type Sharing,
} from "./measure.ts";
import { workloads } from "./workloads.ts";

const { values, positionals } = parseArgs({
  options: { time: { type: "string", default: "500" } },
  allowPositionals: true,
});
const time = positive("time", values.time);
for (const prefix of positionals) {
  if (!contenders.some((c) => c.name.startsWith(prefix))) {
    throw new Error(`no contender name starts with "${prefix}"`);
  }
}
const selected = contenders.filter(
  (c) => !positionals.length || positionals.some((prefix) => c.name.startsWith(prefix)),
);

const fmt = (n: number) => (n >= 100 ? Math.round(n).toLocaleString("en-US") : n.toPrecision(3));

function sharingCell({ untouched, survived, unchangedFrames, rootReused }: Sharing): string {
  const share = `${((untouched ? survived / untouched : 1) * 100).toFixed(1)}%`;
  // Rounding can hide a loss, so any loss also shows its counts.
  const counts =
    survived < untouched
      ? ` (${survived.toLocaleString("en-US")}/${untouched.toLocaleString("en-US")})`
      : "";
  const root = unchangedFrames ? `, root ${rootReused}/${unchangedFrames}` : "";
  return share + counts + root;
}

const speed: string[][] = [];
const kept: string[][] = [];
for (const w of workloads) {
  const expected = trajectory(w);
  const speedColumn = new Map<string, string>();
  const keptColumn = new Map<string, string>();
  const tasks = [];
  for (const c of selected) {
    const step = c.prepare(w);
    if (!step) {
      speedColumn.set(c.name, "n/a");
      keptColumn.set(c.name, "cannot express");
      continue;
    }
    keptColumn.set(c.name, sharingCell(verify(c.name, w, step, expected)));
    tasks.push([c.name, step] as const);
  }
  for (const [name, { ms, rme }] of await timeOps(w, tasks, time)) {
    speedColumn.set(name, `${fmt(1000 / ms)} ±${rme.toFixed(1)}%`);
  }
  speed.push(selected.map((c) => speedColumn.get(c.name)!));
  kept.push(selected.map((c) => keptColumn.get(c.name)!));
  console.error(`done: ${w.name}`);
}

const table = (columns: string[][]) =>
  [
    `| contender | ${workloads.map((w) => w.name).join(" | ")} |`,
    `| --- |${workloads.map(() => " ---: |").join("")}`,
    ...selected.map((c, row) => `| ${c.name} | ${columns.map((col) => col[row]).join(" | ")} |`),
  ].join("\n");

console.log(`_${environment()}_

Every contender that can express a workload matched the reference result at
every step and left its input values unchanged.

## Throughput (ops/s, higher is better; a W5 op is all 1,000 frames)

${table(speed)}

## Untouched containers that kept their reference

${table(kept)}`);
