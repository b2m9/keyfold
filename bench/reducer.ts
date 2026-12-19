// The hand-written baseline: what an application writes without a library.
// Recursive spread for objects, filter/map/append by id for keyed lists, and
// no equality checks. Kept in its own module so size.ts can measure it.

import type { KeyBy, Obj } from "./workloads.ts";

export const isPlain = (v: unknown): v is Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v);

export function spread(state: Obj, delta: Obj, keyBy: KeyBy, path = ""): Obj {
  const next = { ...state };
  for (const [k, v] of Object.entries(delta)) {
    const p = path ? `${path}.${k}` : k;
    const key = keyBy[p];
    if (key && Array.isArray(v)) next[k] = reconcileList(state[k] as Obj[], v as Obj[], key);
    else if (isPlain(v) && isPlain(state[k])) next[k] = spread(state[k], v, keyBy, p);
    else next[k] = v;
  }
  return next;
}

function reconcileList(list: Obj[], items: Obj[], key: string): Obj[] {
  const byId = new Map(items.map((it) => [it[key], it]));
  const known = new Set(list.map((it) => it[key]));
  return [
    ...list
      .filter((it) => !byId.get(it[key])?.$delete)
      .map((it) => (byId.has(it[key]) ? { ...it, ...byId.get(it[key]) } : it)),
    ...items.filter((it) => !it.$delete && !known.has(it[key])),
  ];
}
