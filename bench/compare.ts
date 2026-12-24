// Usage: node compare.ts --baseline <built keyfold entry> [--rounds <n>] [--time <ms>]
// Compares this keyfold build with another built one, workload by workload.
// tinybench times tasks one after another, so each round times only the pair,
// in a fresh Bench, alternating which goes first.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createMerger, type MergeOptions } from "@b2m9/keyfold";
import { environment, keyfoldAdapter, positive, timeOps, trajectory, verify } from "./measure.ts";
import { completeLists, type Obj, workloads } from "./workloads.ts";

const LIMIT = 1.1;

const { values } = parseArgs({
  options: {
    baseline: { type: "string" },
    rounds: { type: "string", default: "6" },
    time: { type: "string", default: "500" },
  },
});
if (!values.baseline) throw new Error("--baseline <built keyfold entry> is required");
const rounds = positive("rounds", values.rounds);
if (!Number.isInteger(rounds)) throw new Error(`--rounds must be an integer, got "${rounds}"`);
const time = positive("time", values.time);

const baselineModule = (await import(pathToFileURL(resolve(values.baseline)).href)) as Pick<
  typeof import("@b2m9/keyfold"),
  "KeyfoldMergeError"
> & {
  createMerger: (options?: MergeOptions) => Fold & { with?: (options: MergeOptions) => Fold };
};
type Fold = (state: Obj, delta: Obj) => Obj;
// Releases up to 0.7 take the options directly.
const createBaseline = (options: MergeOptions): Fold =>
  baselineModule.createMerger().with?.(options) ?? baselineModule.createMerger(options);
// Releases before `{ $all }` merge the wrapper as an object instead of throwing,
// so the probe checks the result's shape. Only a missing capability skips W6:
// a wrong result on a capable baseline still fails `verify`.
const foldsAll = (() => {
  try {
    const merge = createBaseline({ keyBy: { items: "id" } });
    return Array.isArray(merge({ items: [{ id: 1 }] }, { items: { $all: [] } }).items);
  } catch (error) {
    if (error instanceof baselineModule.KeyfoldMergeError) return false;
    throw error;
  }
})();
const pair = {
  candidate: keyfoldAdapter(createMerger<Obj>().with),
  baseline: keyfoldAdapter(createBaseline),
};

const median = (sorted: readonly number[]) => {
  const mid = sorted.length / 2;
  return Number.isInteger(mid) ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[Math.floor(mid)]!;
};

const rows: string[] = [];
for (const w of foldsAll ? [...workloads, ...completeLists] : workloads) {
  const expected = w.expected?.() ?? trajectory(w);
  const steps = Object.entries(pair).map(([name, adapt]) => {
    const step = adapt(w);
    verify(name, w, step, expected);
    return [name, step] as const;
  });
  const ratios: number[] = [];
  for (let round = 0; round < rounds; round++) {
    const ms = await timeOps(w, round % 2 ? [...steps].reverse() : steps, time);
    ratios.push(ms.get("candidate")!.ms / ms.get("baseline")!.ms);
  }
  ratios.sort((a, b) => a - b);
  const mid = median(ratios);
  const [min, max] = [ratios[0]!, ratios.at(-1)!];
  const verdict = [
    mid > LIMIT ? "**regresses**" : "ok",
    min <= LIMIT && max > LIMIT ? "range straddles the limit: rerun with a longer --time" : "",
  ].filter(Boolean);
  rows.push(
    `| ${w.name} | ${mid.toFixed(3)} | ${min.toFixed(3)}–${max.toFixed(3)} | ${(1 / mid).toFixed(2)}× | ${verdict.join("; ")} |`,
  );
  console.error(`done: ${w.name}`);
}

console.log(`_${environment()}; baseline ${values.baseline}; ${rounds} rounds of ${time} ms_

Candidate/baseline CPU time per op, median and range over rounds. A workload
regresses when its median ratio is above ${LIMIT.toFixed(2)}.

| workload | median ratio | range | speed-up | verdict |
| --- | ---: | ---: | ---: | --- |
${rows.join("\n")}${foldsAll ? "" : "\n\nW6 skipped: the baseline cannot fold `{ $all }`."}`);
