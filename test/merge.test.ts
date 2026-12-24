import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vite-plus/test";
import {
  createDiffer,
  createMerger,
  DELETE,
  KeyfoldConfigError,
  KeyfoldDiffError,
  KeyfoldError,
  KeyfoldMergeError,
  type Delta,
} from "../src/index.js";

interface Profile {
  name: string;
  nickname?: string;
  address: { line1: string; line2?: string; city: string };
  tags: string[];
  lastSeen: string | null;
}

function profile(): Profile {
  return {
    name: "Ada",
    nickname: "ada",
    address: { line1: "5 Main St", line2: "Attic", city: "Aarhus" },
    tags: ["admin"],
    lastSeen: "2026-07-01",
  };
}

describe("object folding", () => {
  const merge = createMerger<Profile>();

  test("deep-merges objects and preserves absent base fields", () => {
    const next = merge(profile(), {
      name: "Ada L.",
      address: { city: "Copenhagen" },
    });

    expect(next).toEqual({
      name: "Ada L.",
      nickname: "ada",
      address: { line1: "5 Main St", line2: "Attic", city: "Copenhagen" },
      tags: ["admin"],
      lastSeen: "2026-07-01",
    });
  });

  test("distinguishes DELETE, null, and undefined", () => {
    const next = merge(profile(), {
      nickname: DELETE,
      lastSeen: null,
      name: undefined,
    });

    expect(next).not.toHaveProperty("nickname");
    expect(next.lastSeen).toBeNull();
    expect(next.name).toBe("Ada");
  });

  test("replaces unkeyed arrays verbatim", () => {
    const tags = ["viewer", "editor"];
    expect(merge(profile(), { tags }).tags).toBe(tags);
  });

  test("replaces non-plain objects instead of recursing into them", () => {
    const mergeUnknown = createMerger<Record<string, unknown>>();
    const timestamp = new Date("2026-07-07");
    const next = mergeUnknown({ value: { year: 2025 } }, { value: timestamp });

    expect(next.value).toBe(timestamp);
  });

  test("replaces records built in another realm", () => {
    // Pins the documented realm limit rather than a desirable behavior. This
    // record is opaque only because its Object.prototype is not ours, and no
    // reliable test tells it apart from a class instance.
    const mergeUnknown = createMerger<Record<string, unknown>>();
    const foreign: unknown = runInNewContext("({ city: 'Copenhagen' })");
    const next = mergeUnknown(
      { address: { line1: "5 Main St", city: "Aarhus" } },
      { address: foreign },
    );

    expect(next.address).toBe(foreign);
  });

  test("passes a cycle through wherever the fold does not recurse", () => {
    // Pins the documented limit rather than a desirable behavior. Cyclic input
    // is outside the contract, but only a cycle the fold recurses through
    // costs anything; carrying one across adds no traversal.
    const mergeUnknown = createMerger<Record<string, unknown>>().with({ replace: ["cfg"] });
    const cyclic: Record<string, unknown> = { name: "c" };
    cyclic.self = cyclic;
    const unkeyed = [cyclic];

    expect(mergeUnknown({ cyclic, other: 1 }, { other: 2 }).cyclic).toBe(cyclic);
    expect(mergeUnknown({}, { cfg: cyclic } as Delta<Record<string, unknown>>).cfg).toBe(cyclic);
    expect(mergeUnknown({}, { unkeyed } as Delta<Record<string, unknown>>).unkeyed).toBe(unkeyed);
    expect(() => mergeUnknown({}, { deep: cyclic } as Delta<Record<string, unknown>>)).toThrow(
      RangeError,
    );
  });

  test("preserves and merges own enumerable symbol keys", () => {
    const metadata = Symbol("metadata");
    const mergeSymbols = createMerger<{
      name: string;
      [metadata]?: { kept: number; changed?: number };
    }>();
    const symbolValue = { kept: 1 };
    const base = { name: "before", [metadata]: symbolValue };

    expect(mergeSymbols(base, { name: "after" })[metadata]).toBe(symbolValue);
    expect(mergeSymbols(base, { [metadata]: { changed: 2 } })[metadata]).toEqual({
      kept: 1,
      changed: 2,
    });
  });

  test("folds a plain-object delta onto an empty object after a type mismatch", () => {
    const mergeUnknown = createMerger<Record<string, unknown>>();
    const next = mergeUnknown({ value: 5 }, { value: { kept: 1, removed: DELETE } } as Delta<
      Record<string, unknown>
    >);

    expect(next.value).toEqual({ kept: 1 });
  });

  test.each([
    ["an absent field", {}],
    ["an undefined field", { value: undefined }],
    ["a wrong-shaped field", { value: 5 }],
  ])(
    "does not materialize an object for an operator that finds nothing against %s",
    (_case, base) => {
      const mergeUnknown = createMerger<Record<string, unknown>>();
      const delta = { value: { removed: DELETE } } as Delta<Record<string, unknown>>;

      expect(mergeUnknown(base, delta)).toBe(base);
    },
  );

  test("does not materialize an object for a symbol-keyed operator that finds nothing", () => {
    // DELETE is interpreted at any merged object-field position, including an
    // own enumerable symbol key. A miss there is therefore an operation that
    // collapses, not the empty container that classifying a delta by its
    // string keys alone would see.
    const removed = Symbol("removed");
    type State = { value?: number | { [removed]?: string } };
    const mergeUnion = createMerger<State>();
    const delta: Delta<State> = { value: { [removed]: DELETE } };
    const absent: State = {};
    const wrongShaped: State = { value: 5 };

    expect(mergeUnion(absent, delta)).toBe(absent);
    // The miss must not swap a live value for the container it never wrote.
    expect(mergeUnion(wrongShaped, delta)).toBe(wrongShaped);
  });

  test.each([
    ["an absent field", {}],
    ["an undefined field", { value: undefined }],
    ["a wrong-shaped field", { value: 5 }],
  ])("materializes an explicitly empty object over %s", (_case, base) => {
    const mergeUnknown = createMerger<Record<string, unknown>>();
    // A container of only unmentioned fields is empty for the same reason a
    // literal '{}' is: JSON.stringify erases those fields on the way out, so
    // the wire form and the in-memory form must agree.
    const deltas = [{ value: {} }, { value: { unmentioned: undefined } }] as Delta<
      Record<string, unknown>
    >[];

    for (const delta of deltas) expect(mergeUnknown(base, delta)).toEqual({ value: {} });
  });
});

describe("top-level delta", () => {
  type State = { title?: string; tasks: { id: string }[] };
  const merge = createMerger<State>().with({ keyBy: { tasks: "id" } });

  class Task {
    id = "a";
  }

  test.each([
    ["null", null],
    ["an empty array", []],
    ["a keyed-looking array", [{ id: "a" }]],
    ["DELETE", DELETE],
    ["a complete list", { $all: [] }],
    ["undefined", undefined],
    ["a class instance", new Task()],
    ["a record built in another realm", runInNewContext("({ title: 'x' })") as unknown],
  ])("rejects %s without touching the base", (_case, delta) => {
    const base: State = { tasks: [{ id: "a" }] };
    const snapshot = structuredClone(base);

    expect(() => merge(base, delta as Delta<State>)).toThrow(KeyfoldMergeError);
    expect(base).toEqual(snapshot);
  });

  test("folds a null-prototype delta", () => {
    const delta = Object.assign(Object.create(null) as Delta<State>, { title: "x" });
    expect(merge({ tasks: [] }, delta)).toEqual({ title: "x", tasks: [] });
  });
});

describe("immutability and structural sharing", () => {
  const merge = createMerger<Profile>();

  test("does not mutate base and shares untouched subtrees", () => {
    const base = profile();
    const snapshot = structuredClone(base);
    const next = merge(base, { name: "Grace" });

    expect(base).toEqual(snapshot);
    expect(next.address).toBe(base.address);
    expect(next.tags).toBe(base.tags);
  });

  test("returns base itself for an empty object delta", () => {
    const base = profile();
    expect(merge(base, {})).toBe(base);
  });

  test("returns base itself when a delta restates current values", () => {
    const base = profile();
    const next = merge(base, {
      name: "Ada",
      nickname: undefined,
      address: { city: "Aarhus" },
      lastSeen: "2026-07-01",
    });

    expect(next).toBe(base);
  });
});

describe("replace paths", () => {
  test("materializes an explicitly replaced empty object", () => {
    const merge = createMerger<Record<string, unknown>>().with({ replace: ["settings"] });
    const settings = {};
    const next = merge({}, { settings });

    expect(next.settings).toBe(settings);
  });

  test("swap an object subtree wholesale", () => {
    const merge = createMerger<Profile>().with({ replace: ["address"] });
    const address = { line1: "1 New Road", city: "Berlin" };
    const next = merge(profile(), { address });

    expect(next.address).toBe(address);
    expect(next.address).not.toHaveProperty("line2");
  });

  test("copy nested operators verbatim in a replacement (documented UB)", () => {
    const merge = createMerger<Profile>().with({ replace: ["address"] });
    const address = { line1: "1 New Road", city: "Berlin", line2: DELETE };
    const next = merge(profile(), { address } as unknown as Profile);

    expect((next.address as Record<string, unknown>).line2).toBe(DELETE);
  });

  test("still interprets a field delete at the replace path itself", () => {
    const merge = createMerger<{ note?: { text: string } }>().with({ replace: ["note"] });
    expect(merge({ note: { text: "hello" } }, { note: DELETE })).toEqual({});
  });
});

describe("plain-object safety", () => {
  const merge = createMerger<Record<string, unknown>>();

  test("drops unsafe delta keys without altering prototypes", () => {
    const delta = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"x":1},"prototype":{"y":2},"ok":3}',
    ) as Delta<Record<string, unknown>>;
    const next = merge({ kept: 1 }, delta);

    expect(next).toEqual({ kept: 1, ok: 3 });
    expect(Object.getPrototypeOf(next)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test.each([
    ["Object.prototype", Object.prototype],
    ["null", null],
  ])("copies a changed record key for key with prototype %s", (_, prototype) => {
    // An own '__proto__' key is data, and copying it must neither drop it nor
    // turn it into the copy's prototype.
    const unsafe = { x: 1 };
    const tag = Symbol("tag");
    const tagged = { y: 2 };
    const base = Object.create(prototype) as Record<PropertyKey, unknown>;
    base.name = "Ada";
    Object.defineProperty(base, "__proto__", {
      configurable: true,
      enumerable: true,
      value: unsafe,
      writable: true,
    });
    base[tag] = tagged;

    const next = merge(base, { name: "Grace" });

    expect(Object.getPrototypeOf(next)).toBe(prototype);
    expect(Reflect.ownKeys(next)).toEqual(Reflect.ownKeys(base));
    expect(Object.getOwnPropertyDescriptor(next, "__proto__")?.value).toBe(unsafe);
    expect((next as Record<PropertyKey, unknown>)[tag]).toBe(tagged);
    expect(next.name).toBe("Grace");
  });

  test("materializes a container of only unsafe keys as a safe empty object", () => {
    // Unsafe keys are skipped wherever a delta object is folded, so a
    // container holding nothing else is empty and materializes like any
    // other. What lands is a clean object, never the prototype the delta
    // tried to smuggle in.
    const delta = JSON.parse('{"value":{"__proto__":{"polluted":true}}}') as Delta<
      Record<string, unknown>
    >;
    const next = merge({}, delta);

    expect(next).toEqual({ value: {} });
    expect(Object.getPrototypeOf(next.value)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("never reads an unsafe key, not even to decide whether a container is empty", () => {
    // Deciding emptiness must not become a second path that follows a key the
    // fold itself refuses to follow.
    let reads = 0;
    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, "__proto__", {
      configurable: true,
      enumerable: true,
      get: () => {
        reads += 1;
        return { polluted: true };
      },
    });

    expect(merge({}, { value: hostile } as Delta<Record<string, unknown>>)).toEqual({ value: {} });
    expect(reads).toBe(0);
  });

  test("does not treat inherited properties as base data", () => {
    const next = merge({}, { toString: { custom: true } } as Delta<Record<string, unknown>>);
    expect(next["toString"]).toEqual({ custom: true });
  });
});

describe("trusted config paths", () => {
  test("a typo silently leaves the real array unkeyed", () => {
    const merge = createMerger<Record<string, unknown>>().with({ keyBy: { itmes: "id" } });
    const next = merge({ items: [{ id: "a" }, { id: "b" }] }, { items: [{ id: "b", value: 2 }] });

    expect(next.items).toEqual([{ id: "b", value: 2 }]);
  });

  test("a keyBy policy landing on primitives fails at merge time", () => {
    const merge = createMerger<Record<string, unknown>>().with({ keyBy: { items: "id" } });
    expect(() => merge({ items: [1, 2] }, { items: [3] })).toThrow(/not an object/);
  });
});

test("a field named '*' is ordinary data in states and deltas", () => {
  type Starred = { "*"?: { a: number; tags: string[] }; box: { "*"?: number } };
  const options = { replace: ["box"] } as const;
  const merge = createMerger<Starred>().with(options);
  const diff = createDiffer<Starred>().with(options);
  const base: Starred = { "*": { a: 1, tags: ["x"] }, box: { "*": 1 } };

  expect(merge(base, { "*": { a: 2 } })).toEqual({ ...base, "*": { a: 2, tags: ["x"] } });
  expect(merge(base, { "*": DELETE })).toEqual({ box: { "*": 1 } });
  const changed: Starred = { "*": { a: 1, tags: ["y"] }, box: { "*": 2 } };
  const removed: Starred = { box: {} };
  for (const next of [changed, removed]) {
    const delta = JSON.parse(JSON.stringify(diff(base, next))) as typeof next;
    expect(merge(base, delta)).toStrictEqual(next);
  }
});

test("every keyfold error is a KeyfoldError that keeps its own class and name", () => {
  const faults = [
    [KeyfoldConfigError, () => createMerger().with({ replace: ["*"] } as never)],
    [KeyfoldMergeError, () => createMerger()({}, null)],
    [KeyfoldDiffError, () => createDiffer()({}, null)],
  ] as const;
  for (const [Class, fault] of faults) {
    expect(fault).toThrow(KeyfoldError);
    expect(fault).toThrow(Class);
    expect(fault).toThrow(expect.objectContaining({ name: Class.name }));
  }
});
