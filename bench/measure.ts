// The measurement core shared by run.ts and compare.ts: the clock, the timed
// pass, per-step verification and the sharing tally.

import { execFileSync } from "node:child_process";
import { cpus, loadavg } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { Bench } from "tinybench";
import type { Step } from "./contenders.ts";
import type { KeyBy, Obj, Workload } from "./workloads.ts";

// Mutative and Immer pick development builds and checks from NODE_ENV, and
// size.ts measures production, so it is set before any contender loads.
process.env.NODE_ENV = "production";
export const { contenders, keyfoldAdapter, trajectory } = await import("./contenders.ts");

/** What the result tables were measured on, for labelling them. */
export function environment(): string {
  const commit = execFileSync("git", ["describe", "--always", "--dirty", "--exclude=*"], {
    encoding: "utf8",
  });
  const date = new Date().toISOString().slice(0, 10);
  return [
    commit.trim(),
    `Node ${process.version}`,
    `NODE_ENV=${process.env.NODE_ENV}`,
    cpus()[0]?.model,
    `load ${loadavg()[0]!.toFixed(1)}`,
    date,
  ].join(", ");
}

/** A CLI number that must be finite and positive. */
export function positive(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`--${name} must be a positive number, got "${raw}"`);
  }
  return value;
}

// On a loaded host wall time mostly measures scheduling. Main-thread CPU time
// measures the work itself, excluding parallel GC helper threads.
function cpuNow(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

/**
 * Times each task in the given order in a fresh Bench and returns CPU
 * milliseconds per op. A timed call runs `batch` independent passes from one
 * base, so an op is one pass through the workload's steps.
 */
export async function timeOps(
  w: Workload,
  tasks: readonly (readonly [name: string, step: Step])[],
  time: number,
): Promise<Map<string, { ms: number; rme: number }>> {
  const bench = new Bench({ time, warmupTime: 100, iterations: 10, now: cpuNow });
  for (const [name, step] of tasks) {
    const base = w.base();
    const pass = () => {
      let state = base;
      for (let i = 0; i < w.steps.length; i++) state = step(state, i);
    };
    // Immer freezes the base it was given on its first pass. One untimed pass
    // settles that, so every sample sees the same input, as an app does whose
    // state Immer already produced.
    pass();
    bench.add(name, () => {
      for (let b = 0; b < w.batch; b++) pass();
    });
  }
  await bench.run();
  return new Map(
    bench.tasks.map((task) => {
      const r = task.result;
      if (r.state === "errored") throw r.error;
      if (r.state !== "completed") throw new Error(`${task.name}: ${w.name}: ${r.state}`);
      return [task.name, { ms: r.period / w.batch, rme: r.latency.rme }];
    }),
  );
}

export interface Sharing {
  /** Containers that deep-equal their counterpart in the previous state. */
  untouched: number;
  /** Untouched containers that kept their reference. */
  survived: number;
  /** Frames whose value did not change. */
  unchangedFrames: number;
  /** Unchanged frames that returned the previous state itself. */
  rootReused: number;
}

/**
 * Runs every step outside timing and throws at the first frame whose result
 * or input differs from the reference trajectory: a correct final state can
 * hide wrong frames in between.
 */
export function verify(name: string, w: Workload, step: Step, expected: readonly Obj[]): Sharing {
  const tally: Sharing = { untouched: 0, survived: 0, unchangedFrames: 0, rootReused: 0 };
  let state = w.base();
  for (let i = 0; i < w.steps.length; i++) {
    const next = step(state, i);
    const frame = `${name}: ${w.name}: frame ${i + 1}`;
    if (!isDeepStrictEqual(next, expected[i + 1])) throw new Error(`${frame} has a wrong result`);
    if (!isDeepStrictEqual(state, expected[i])) throw new Error(`${frame} changed its input`);
    if (isDeepStrictEqual(expected[i], expected[i + 1])) {
      tally.unchangedFrames++;
      if (next === state) tally.rootReused++;
    }
    const { untouched, survived } = sharing(state, next, w.keyBy);
    tally.untouched += untouched;
    tally.survived += survived;
    state = next;
  }
  return tally;
}

const isContainer = (v: unknown): v is object => v !== null && typeof v === "object";

function size(v: unknown): number {
  return isContainer(v) ? 1 + Object.values(v).reduce<number>((n, c) => n + size(c), 0) : 0;
}

/**
 * Walks `next` against `prev`, matching keyed-list items by identity and
 * everything else by property name. Survival of untouched containers is what
 * lets memoized UI skip work.
 */
function sharing(prev: unknown, next: unknown, keyBy: KeyBy, path = "") {
  if (!isContainer(next) || !isContainer(prev)) return { untouched: 0, survived: 0 };
  if (prev === next) return { untouched: size(next), survived: size(next) };
  const tally = { untouched: isDeepStrictEqual(prev, next) ? 1 : 0, survived: 0 };
  const add = (t: typeof tally) => {
    tally.untouched += t.untouched;
    tally.survived += t.survived;
  };
  const key = keyBy[path];
  if (key && Array.isArray(prev) && Array.isArray(next)) {
    const byId = new Map((prev as Obj[]).map((it) => [it[key], it]));
    for (const it of next as Obj[]) add(sharing(byId.get(it[key]), it, {}));
  } else {
    for (const [k, v] of Object.entries(next)) {
      add(sharing((prev as Record<string, unknown>)[k], v, keyBy, path ? `${path}.${k}` : k));
    }
  }
  return tally;
}
