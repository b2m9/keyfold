// Workload fixtures. Every workload is a base state plus a sequence of
// keyfold-shaped deltas; the other contenders' wire formats are derived from
// these in contenders.ts, outside the timed region.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Obj = { [key: string]: Json };
export type KeyBy = Record<string, string>;

export interface Workload {
  name: string;
  /** Builds a fresh, unshared copy of the base for each contender. */
  base: () => Obj;
  steps: readonly Obj[];
  keyBy: KeyBy;
  /**
   * Independent passes from the base per timed call. A pass that takes a few
   * microseconds is batched so the clock read stays negligible beside it.
   */
  batch: number;
  /**
   * The full trajectory, base first, for a workload the reference reducer
   * cannot run. Verification reads every adjacent pair of frames.
   */
  expected?: () => Obj[];
}

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
};

// --- catalog: a 10k keyed list (workloads 1, 2, 4) -------------------------

const LIST_SIZE = 10_000;

function item(i: number, rand: () => number): Obj {
  return {
    id: `sku-${i}`,
    name: `Item ${i}`,
    price: Math.round(rand() * 10_000) / 100,
    quantity: Math.floor(rand() * 20),
    tags: ["catalog", rand() > 0.5 ? "sale" : "regular"],
    meta: { createdAt: "2026-01-01T00:00:00Z", owner: { id: `u${i % 50}`, name: "Owner" } },
  };
}

function catalog(): Obj {
  const rand = rng(1);
  return {
    items: Array.from({ length: LIST_SIZE }, (_, i) => item(i, rand)),
    filter: { query: "", sort: "name", facets: { color: ["red"], size: [] } },
    page: { size: 50, cursor: null },
  };
}

const catalogBase = catalog();
const quantityOf = (id: string) =>
  ((catalogBase.items as Obj[]).find((it) => it.id === id) as Obj).quantity as number;

const updateOne: Workload = {
  name: "W1 update 1 of 10k",
  batch: 1,
  base: catalog,
  keyBy: { items: "id" },
  steps: deepFreeze([{ items: [{ id: "sku-5000", quantity: quantityOf("sku-5000") + 1 }] }]),
};

const churn: Workload = {
  name: "W2 +10 −10 ~50 of 10k",
  batch: 1,
  base: catalog,
  keyBy: { items: "id" },
  steps: deepFreeze([
    {
      items: [
        ...Array.from({ length: 50 }, (_, k) => ({ id: `sku-${k * 199 + 1}`, quantity: 99 })),
        ...Array.from({ length: 10 }, (_, k) => ({ id: `sku-${k * 997 + 7}`, $delete: true })),
        ...Array.from({ length: 10 }, (_, k) => item(LIST_SIZE + k, rng(100 + k))),
      ],
    },
  ]),
};

const restated: Workload = {
  name: "W4 no-op (restated values)",
  batch: 1,
  base: catalog,
  keyBy: { items: "id" },
  steps: deepFreeze([
    { items: [{ id: "sku-5000", quantity: quantityOf("sku-5000") }], page: { size: 50 } },
  ]),
};

// --- deep config: 6-way fan-out, 4 levels, 1296 leaf records (workload 3) ---

function config(): Obj {
  const rand = rng(2);
  const level = (depth: number): Obj =>
    Object.fromEntries(
      Array.from({ length: 6 }, (_, k) => [
        `s${depth}_${k}`,
        depth === 3
          ? {
              enabled: rand() > 0.5,
              threshold: Math.floor(rand() * 100),
              label: `leaf ${k}`,
              options: ["a", "b", "c"],
            }
          : level(depth + 1),
      ]),
    );
  return level(0);
}

const deepConfig: Workload = {
  name: "W3 deep config, 3 leaves",
  batch: 64,
  base: config,
  keyBy: {},
  steps: deepFreeze([
    {
      s0_0: { s1_1: { s2_2: { s3_3: { threshold: 101 } } } },
      s0_2: { s1_5: { s2_0: { s3_1: { threshold: 102 } } } },
      s0_5: { s1_0: { s2_4: { s3_2: { label: "changed" } } } },
    },
  ]),
};

// --- dashboard: 1000 websocket frames (workload 5) -------------------------

function dashboard(): Obj {
  const rand = rng(3);
  return {
    connection: { status: "open", lastSeq: 0, serverTime: 0 },
    widgets: Array.from({ length: 200 }, (_, i) => ({
      id: `w${i}`,
      title: `Widget ${i}`,
      value: Math.floor(rand() * 1000),
      status: "ok",
      series: Array.from({ length: 20 }, () => Math.floor(rand() * 1000)),
      thresholds: { warn: 700, crit: 900 },
    })),
    alerts: Array.from({ length: 30 }, (_, i) => ({
      id: `a${i}`,
      level: "info",
      message: `Alert ${i}`,
      at: i,
    })),
    user: { id: "u1", name: "Operator", prefs: { theme: "dark", density: "compact" } },
  };
}

function frames(count: number): Obj[] {
  const rand = rng(4);
  const alerts = Array.from({ length: 30 }, (_, i) => `a${i}`);
  const out: Obj[] = [];
  let seq = 0;
  for (let n = 0; n < count; n++) {
    const r = rand();
    // A fifth of the frames restate what the client already has, like a
    // heartbeat or a duplicate delivery.
    if (r < 0.2) {
      out.push({ connection: { status: "open" } });
      continue;
    }
    seq++;
    const connection = { lastSeq: seq, serverTime: seq * 100 };
    if (r < 0.8) {
      const value = Math.floor(rand() * 1000);
      const widget: Obj = {
        id: `w${Math.floor(rand() * 200)}`,
        value,
        status: value > 900 ? "crit" : value > 700 ? "warn" : "ok",
      };
      if (rand() < 0.33)
        widget.series = Array.from({ length: 20 }, () => Math.floor(rand() * 1000));
      out.push({ connection, widgets: [widget] });
    } else if (r < 0.9 || alerts.length === 0) {
      const id = `n${seq}`;
      alerts.push(id);
      out.push({ connection, alerts: [{ id, level: "warn", message: `Alert ${id}`, at: seq }] });
    } else {
      const [id] = alerts.splice(Math.floor(rand() * alerts.length), 1);
      out.push({ connection, alerts: [{ id: id as string, $delete: true }] });
    }
  }
  return out;
}

const stream: Workload = {
  name: "W5 1000-frame stream",
  batch: 1,
  base: dashboard,
  keyBy: { widgets: "id", alerts: "id" },
  steps: deepFreeze(frames(1000)),
};

export const workloads = [updateOne, churn, deepConfig, restated, stream];

// --- complete list: one { $all } over the 10k catalog (workload 6) ---------

const front = Array.from({ length: 10 }, (_, k) => item(LIST_SIZE + k, rng(100 + k)));
const patched = new Set(Array.from({ length: 50 }, (_, k) => `sku-${k * 199 + 1}`));
const omitted = new Set(Array.from({ length: 10 }, (_, k) => `sku-${k * 997 + 7}`));
// The last 10 base items move to the front, behind the inserts; the rest keep
// their order, minus the omitted ones.
const declaredOrder = (items: Obj[]) =>
  [...items.slice(-10), ...items.slice(0, -10)].filter((it) => !omitted.has(it.id as string));

const completeList: Workload = {
  name: "W6 complete list over 10k",
  batch: 1,
  base: catalog,
  keyBy: { items: "id" },
  steps: deepFreeze([
    {
      items: {
        $all: [
          ...front,
          ...declaredOrder(catalogBase.items as Obj[]).map((it) => {
            const id = it.id as string;
            return patched.has(id) ? { id, quantity: 99 } : id;
          }),
        ],
      },
    },
  ]),
  expected: () => {
    const base = catalog();
    const items = declaredOrder(base.items as Obj[]).map((it) =>
      patched.has(it.id as string) ? { ...it, quantity: 99 } : it,
    );
    return [base, { ...base, items: [...front, ...items] }];
  },
};

/** Workloads the reference reducer cannot run, so only compare.ts times them. */
export const completeLists: readonly Workload[] = [completeList];
