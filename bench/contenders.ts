// Each contender compiles a workload once (merger creation, wire-format
// derivation) and returns a step function; only the step function is timed.
// Import this module through measure.ts, which sets NODE_ENV first.

import { createMerger, type MergeOptions } from "@b2m9/keyfold";
import { replaceEqualDeep } from "@tanstack/query-core";
import { applyPatch, type Operation } from "fast-json-patch/index.mjs";
import { applyPatches, enablePatches, produce, type Patch } from "immer";
import applyMergePatch from "json-merge-patch/lib/apply.js";
import lodashMerge from "lodash.merge";
import { create } from "mutative";
import { isPlain, spread } from "./reducer.ts";
import type { Json, KeyBy, Obj, Workload } from "./workloads.ts";

enablePatches();

export type Step = (state: Obj, i: number) => Obj;

export interface Contender {
  name: string;
  /** Returns undefined when the contender cannot express the workload. */
  prepare(w: Workload): Step | undefined;
}

/** States after each step, from the reference reducer. */
export function trajectory(w: Workload): Obj[] {
  const states = [w.base()];
  w.steps.forEach((d) => states.push(spread(states.at(-1)!, d, w.keyBy)));
  return states;
}

// The same intent as a mutable recipe for immer and mutative.
function recipe(draft: Obj, delta: Obj, keyBy: KeyBy, path = ""): void {
  for (const [k, v] of Object.entries(delta)) {
    const p = path ? `${path}.${k}` : k;
    const key = keyBy[p];
    if (key && Array.isArray(v)) reconcileDraft(draft[k] as Obj[], v as Obj[], key);
    else if (isPlain(v) && isPlain(draft[k])) recipe(draft[k], v, keyBy, p);
    else draft[k] = v;
  }
}

function reconcileDraft(list: Obj[], items: Obj[], key: string): void {
  const index = new Map(list.map((it, i) => [it[key], i]));
  const removals: number[] = [];
  for (const it of items) {
    const i = index.get(it[key]);
    if (it.$delete) {
      if (i !== undefined) removals.push(i);
    } else if (i === undefined) list.push({ ...it });
    else Object.assign(list[i]!, it);
  }
  for (const i of removals.sort((a, b) => b - a)) list.splice(i, 1);
}

// --- wire-format derivations (untimed) -------------------------------------

type PathOp = { op: "add" | "remove" | "replace"; path: (string | number)[]; value?: Json };

// Minimal index-addressed patch for one delta. The producer must know the
// client's current list order to write it, which is the price of the format.
function indexPatch(prev: Obj, delta: Obj, keyBy: KeyBy, path: (string | number)[] = []): PathOp[] {
  const ops: PathOp[] = [];
  for (const [k, v] of Object.entries(delta)) {
    const p = [...path, k];
    const key = keyBy[p.join(".")];
    if (key && Array.isArray(v)) {
      const list = prev[k] as Obj[];
      const index = new Map(list.map((it, i) => [it[key], i]));
      const removals: number[] = [];
      const adds: PathOp[] = [];
      for (const it of v as Obj[]) {
        const i = index.get(it[key]);
        if (it.$delete) {
          if (i !== undefined) removals.push(i);
        } else if (i === undefined) adds.push({ op: "add", path: [...p, "-"], value: it });
        else ops.push(...indexPatch(list[i]!, it, {}, [...p, i]));
      }
      removals.sort((a, b) => b - a).forEach((i) => ops.push({ op: "remove", path: [...p, i] }));
      ops.push(...adds);
    } else if (isPlain(v) && isPlain(prev[k])) ops.push(...indexPatch(prev[k], v, keyBy, p));
    else ops.push({ op: Object.hasOwn(prev, k) ? "replace" : "add", path: p, value: v });
  }
  return ops;
}

// RFC 7396 cannot address list items, so a keyed list travels whole.
function mergePatch(next: Obj, delta: Obj, keyBy: KeyBy, path = ""): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(delta)) {
    const p = path ? `${path}.${k}` : k;
    if (keyBy[p] && Array.isArray(v)) out[k] = structuredClone(next[k]!);
    else if (isPlain(v)) out[k] = mergePatch(next[k] as Obj, v, keyBy, p);
    else out[k] = v;
  }
  return out;
}

// lodash merges arrays by index, so updates become sparse index-addressed
// arrays. It has no way to express inserts at an identity or removals.
function lodashDelta(prev: Obj, delta: Obj, keyBy: KeyBy, path = ""): Obj | undefined {
  const out: Obj = {};
  for (const [k, v] of Object.entries(delta)) {
    const p = path ? `${path}.${k}` : k;
    const key = keyBy[p];
    if (key && Array.isArray(v)) {
      const list = prev[k] as Obj[];
      const sparse: Json[] = [];
      for (const it of v as Obj[]) {
        const i = list.findIndex((b) => b[key] === it[key]);
        if (it.$delete || i < 0) return undefined;
        sparse[i] = it;
      }
      out[k] = sparse;
    } else if (isPlain(v)) {
      const nested = lodashDelta(prev[k] as Obj, v, keyBy, p);
      if (!nested) return undefined;
      out[k] = nested;
    } else out[k] = v;
  }
  return out;
}

// --- contenders ------------------------------------------------------------

// One adapter for every keyfold build, so compare.ts times a baseline build
// through exactly the code path the contender table uses.
export const keyfoldAdapter =
  (create: (options: MergeOptions) => (state: Obj, delta: Obj) => Obj) =>
  (w: Workload): Step => {
    const merge = create({ keyBy: w.keyBy });
    return (s, i) => merge(s, w.steps[i]!);
  };

export const contenders: Contender[] = [
  { name: "keyfold", prepare: keyfoldAdapter(createMerger<Obj>().with) },
  {
    name: "spread reducer (hand-written)",
    prepare: (w) => (s, i) => spread(s, w.steps[i]!, w.keyBy),
  },
  {
    name: "immer produce (recipe)",
    prepare: (w) => (s, i) => produce(s, (d) => recipe(d as Obj, w.steps[i]!, w.keyBy)),
  },
  {
    name: "immer applyPatches",
    prepare(w) {
      const states = trajectory(w);
      const patches = w.steps.map((d, i) => indexPatch(states[i]!, d, w.keyBy) as Patch[]);
      return (s, i) => applyPatches(s, patches[i]!);
    },
  },
  {
    name: "mutative create (recipe)",
    prepare: (w) => (s, i) =>
      create(s as object, (d) => recipe(d as Obj, w.steps[i]!, w.keyBy)) as Obj,
  },
  {
    name: "replaceEqualDeep (snapshot)",
    prepare(w) {
      const snapshots = trajectory(w)
        .slice(1)
        .map((s) => structuredClone(s));
      return (s, i) => replaceEqualDeep(s, snapshots[i]!);
    },
  },
  {
    name: "lodash.merge + structuredClone",
    prepare(w) {
      const states = trajectory(w);
      const deltas = w.steps.map((d, i) => lodashDelta(states[i]!, d, w.keyBy));
      if (deltas.some((d) => !d)) return undefined;
      return (s, i) => lodashMerge(structuredClone(s), deltas[i]);
    },
  },
  {
    name: "json-merge-patch + structuredClone",
    prepare(w) {
      const states = trajectory(w);
      const patches = w.steps.map((d, i) => mergePatch(states[i + 1]!, d, w.keyBy));
      return (s, i) => applyMergePatch(structuredClone(s), patches[i]) as Obj;
    },
  },
  {
    name: "fast-json-patch applyPatch",
    prepare(w) {
      const states = trajectory(w);
      const ops = w.steps.map((d, i) =>
        indexPatch(states[i]!, d, w.keyBy).map(
          (o) => ({ ...o, path: "/" + o.path.join("/") }) as Operation,
        ),
      );
      // mutateDocument=false: the library deep-clones the document itself.
      return (s, i) => applyPatch(s, ops[i]!, false, false).newDocument as Obj;
    },
  },
];
