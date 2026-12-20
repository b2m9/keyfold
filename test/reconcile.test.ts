import { describe, expect, test } from "vite-plus/test";
import { createMerger, DELETE, DELETE_TOKEN, KeyfoldMergeError, type Delta } from "../src/index.js";

interface Component {
  sku: string | number;
  label?: string;
  enabled?: boolean;
}

interface Item {
  id: string | number;
  sku: string;
  quantity: number;
  note?: string;
  components?: Component[];
}

interface State {
  items: Item[];
  untouched: { stable: true };
}

function state(): State {
  return {
    items: [
      {
        id: "a",
        sku: "WIDGET",
        quantity: 1,
        note: "fragile",
        components: [
          { sku: "CPU", label: "Old", enabled: true },
          { sku: "RAM", label: "16 GB", enabled: true },
        ],
      },
      { id: "b", sku: "GADGET", quantity: 3 },
    ],
    untouched: { stable: true },
  };
}

const merge = createMerger<State>({
  keyBy: { items: "id", "items[].components": "sku" },
});

describe("keyed-list reconciliation", () => {
  test("updates, deletes, and appends without disturbing survivor order", () => {
    const next = merge(state(), {
      items: [
        { id: "b", quantity: 5 },
        { id: "a", $delete: true },
        { id: "c", sku: "NEW", quantity: 1 },
      ],
    });

    expect(next.items).toEqual([
      { id: "b", sku: "GADGET", quantity: 5 },
      { id: "c", sku: "NEW", quantity: 1 },
    ]);
  });

  test("matches string and numeric ids strictly while accepting 0 and empty string", () => {
    const mergeIds = createMerger<{ items: Array<{ id: string | number; value: number }> }>({
      keyBy: { items: "id" },
    });
    const base = {
      items: [
        { id: 1, value: 1 },
        { id: "1", value: 2 },
        { id: 0, value: 3 },
        { id: "", value: 4 },
      ],
    };

    expect(
      mergeIds(base, {
        items: [
          { id: 1, value: 10 },
          { id: "1", value: 20 },
          { id: 0, value: 30 },
          { id: "", value: 40 },
        ],
      }).items,
    ).toEqual([
      { id: 1, value: 10 },
      { id: "1", value: 20 },
      { id: 0, value: 30 },
      { id: "", value: 40 },
    ]);
  });

  test("keeps the base when a JSON-decoded delta restates zero, fractional, and string ids", () => {
    const mergeIds = createMerger<{ items: Array<{ id: string | number; value: number }> }>({
      keyBy: { items: "id" },
    });
    const base = {
      items: [
        { id: 0, value: 1 },
        { id: -1.5, value: 2 },
        { id: "x", value: 3 },
      ],
    };

    expect(mergeIds(base, JSON.parse(JSON.stringify(base)))).toBe(base);
  });

  test("shares unmentioned items and sibling subtrees", () => {
    const base = state();
    const next = merge(base, { items: [{ id: "b", quantity: 8 }] });

    expect(next.items[0]).toBe(base.items[0]);
    expect(next.untouched).toBe(base.untouched);
  });

  test("reconciles nested keyed lists relative to their parent item", () => {
    const base = state();
    const next = merge(base, {
      items: [
        {
          id: "a",
          components: [
            { sku: "CPU", label: "New" },
            { sku: "RAM", $delete: true },
            { sku: "SSD", label: "1 TB", enabled: true },
          ],
        },
      ],
    });

    expect(next.items[0]?.components).toEqual([
      { sku: "CPU", label: "New", enabled: true },
      { sku: "SSD", label: "1 TB", enabled: true },
    ]);
    expect(next.items[1]).toBe(base.items[1]);
  });

  test("folds inserts so nested operators cannot leak", () => {
    const next = merge(state(), {
      items: [
        {
          id: "c",
          sku: "NEW",
          quantity: 1,
          note: DELETE,
          components: [
            { sku: "MISSING", $delete: true },
            { sku: "CPU", label: "3.8 GHz" },
          ],
        },
      ],
    });

    expect(next.items.at(-1)).toEqual({
      id: "c",
      sku: "NEW",
      quantity: 1,
      components: [{ sku: "CPU", label: "3.8 GHz" }],
    });
  });

  test("preserves explicit empty containers in inserted items", () => {
    const mergeUnknown = createMerger<Record<string, unknown>>({
      keyBy: { items: "id", "items[].components": "sku" },
    });
    const next = mergeUnknown({ items: [] }, {
      items: [{ id: "a", metadata: {}, components: [] }],
    } as Delta<Record<string, unknown>>);

    expect(next.items).toEqual([{ id: "a", metadata: {}, components: [] }]);
  });

  test("does not materialize a container an inserted item only empties", () => {
    // An inserted item is folded onto nothing, so deleting a field that was
    // never there leaves no container behind. Only the empty container the
    // caller actually spelled survives.
    const mergeUnknown = createMerger<Record<string, unknown>>({
      keyBy: { items: "id", "items[].components": "sku" },
    });
    const next = mergeUnknown({ items: [] }, {
      items: [
        {
          id: "a",
          spelled: {},
          emptied: { absent: DELETE },
          components: [{ sku: "MISSING", $delete: true }],
        },
      ],
    } as Delta<Record<string, unknown>>);

    expect(next.items).toEqual([{ id: "a", spelled: {} }]);
  });

  test("a keyed path takes a list, { $all }, or a wholesale value", () => {
    // The object position at a keyed path is the complete-list operator, so
    // any other plain object is a mistyped one, not data to merge.
    const mergeUnknown = createMerger<Record<string, unknown>>({ keyBy: { items: "id" } });
    const base = { items: [{ id: "a" }] };

    expect(() =>
      mergeUnknown({ items: { a: 1 } }, { items: { b: 2 } } as Delta<Record<string, unknown>>),
    ).toThrow(KeyfoldMergeError);
    expect(() => mergeUnknown(base, { items: { b: 2 } } as Delta<Record<string, unknown>>)).toThrow(
      KeyfoldMergeError,
    );
    expect(mergeUnknown(base, { items: null })).toEqual({ items: null });
    expect(mergeUnknown(base, { items: "gone" })).toEqual({ items: "gone" });
    expect(mergeUnknown(base, { items: DELETE })).toEqual({});
  });

  test("reconciles a keyed delta against an empty list after a type mismatch", () => {
    const mergeUnknown = createMerger<Record<string, unknown>>({ keyBy: { items: "id" } });
    const next = mergeUnknown({ items: "wrong shape" }, {
      items: [
        { id: "a", value: 1 },
        { id: "missing", $delete: true },
      ],
    } as Delta<Record<string, unknown>>);

    expect(next.items).toEqual([{ id: "a", value: 1 }]);
  });

  const [itemA, itemB] = state().items;
  test.each([
    [
      "a tombstone with an undefined field",
      [{ id: "a", $delete: true, quantity: undefined }],
      [itemB],
    ],
    [
      "a tombstone with an undefined symbol field",
      [{ id: "a", $delete: true, [Symbol("patch")]: undefined }],
      [itemB],
    ],
    [
      "a patch with an undefined marker",
      [{ id: "b", $delete: undefined, quantity: 5 }],
      [itemA, { id: "b", sku: "GADGET", quantity: 5 }],
    ],
    [
      "an insert with an undefined marker",
      [{ id: "c", $delete: undefined, sku: "NEW", quantity: 1 }],
      [itemA, itemB, { id: "c", sku: "NEW", quantity: 1 }],
    ],
  ])("treats an undefined field on %s as unmentioned", (_case, items, expected) => {
    // An undefined field is erased by serialization, so the in-memory delta
    // must mean exactly what its JSON form means.
    const delta = { items } as Delta<State>;
    const next = merge(state(), delta);

    expect(next.items).toEqual(expected);
    expect(next.items.some((item) => Object.hasOwn(item, "$delete"))).toBe(false);
    expect(merge(state(), JSON.parse(JSON.stringify(delta)) as Delta<State>)).toEqual(next);
  });
});

describe("complete lists", () => {
  interface Card {
    id: number;
    title: string;
  }
  interface Board {
    cards: Card[];
    meta: { name: string };
  }
  const mergeBoard = createMerger<Board>({ keyBy: { cards: "id" } });
  const board = (): Board => ({
    cards: [
      { id: 1, title: "A" },
      { id: 2, title: "B" },
      { id: 3, title: "C" },
    ],
    meta: { name: "board" },
  });

  test("keeps, inserts, reorders and drops in the declared order", () => {
    const base = board();
    const [a, , c] = base.cards;
    const next = mergeBoard(base, { cards: { $all: [3, 1, { id: 4, title: "D" }] } });

    expect(next.cards).toEqual([c, a, { id: 4, title: "D" }]);
    expect(next.cards[0]).toBe(c);
    expect(next.cards[1]).toBe(a);
    expect(next.meta).toBe(base.meta);
  });

  test("folds an object entry onto the base item it names", () => {
    const base = board();
    const next = mergeBoard(base, { cards: { $all: [{ id: 2, title: "B2" }, 1] } });

    expect(next.cards).toEqual([{ id: 2, title: "B2" }, base.cards[0]]);
    expect(next.cards[1]).toBe(base.cards[0]);
  });

  test("returns base only when every position is restated", () => {
    const base = board();

    expect(mergeBoard(base, { cards: { $all: [1, 2, 3] } })).toBe(base);
    expect(mergeBoard(base, { cards: { $all: [{ id: 1 }, { id: 2, title: "B" }, 3] } })).toBe(base);

    const reordered = mergeBoard(base, { cards: { $all: [2, 1, 3] } });
    expect(reordered.cards).not.toBe(base.cards);
    expect(reordered.cards.map((card) => base.cards.indexOf(card))).toEqual([1, 0, 2]);
  });

  test("clears an existing list and materializes a missing one", () => {
    const mergeUnknown = createMerger<Record<string, unknown>>({ keyBy: { items: "id" } });
    const clear = { items: { $all: [] } } as Delta<Record<string, unknown>>;

    expect(mergeBoard(board(), { cards: { $all: [] } }).cards).toEqual([]);
    for (const base of [{}, { items: undefined }, { items: "wrong shape" }, { items: { a: 1 } }]) {
      expect(mergeUnknown(base, clear)).toEqual({ items: [] });
    }
    const empty = { items: [] };
    expect(mergeUnknown(empty, clear)).toBe(empty);
  });

  test("lets a nested list inside an entry follow its own form", () => {
    const base = state();
    const next = merge(base, {
      items: {
        $all: [
          "b",
          {
            id: "a",
            components: [
              { sku: "RAM", $delete: true },
              { sku: "SSD", label: "1 TB" },
            ],
          },
        ],
      },
    });
    expect(next.items[0]).toBe(base.items[1]);
    expect(next.items[1]?.components).toEqual([
      { sku: "CPU", label: "Old", enabled: true },
      { sku: "SSD", label: "1 TB" },
    ]);

    const nested = merge(base, {
      items: { $all: [{ id: "a", components: { $all: ["RAM"] } }] },
    });
    expect(nested.items).toHaveLength(1);
    expect(nested.items[0]?.components).toEqual([base.items[0]?.components?.[1]]);
  });

  test("keeps bare items and swaps object entries verbatim under item replacement", () => {
    const replaceItems = createMerger<State>({ keyBy: { items: "id" }, replace: ["items[]"] });
    const base = state();
    const swapped = { id: "a", sku: "SWAPPED", quantity: 0 };
    const next = replaceItems(base, { items: { $all: ["b", swapped] } });

    expect(next.items[0]).toBe(base.items[1]);
    expect(next.items[1]).toBe(swapped);
    expect(() =>
      replaceItems(base, {
        items: { $all: [{ id: "a", $delete: true }] },
      } as unknown as Delta<State>),
    ).toThrow(KeyfoldMergeError);
  });

  test("ignores unsafe and undefined siblings of $all without reading them", () => {
    let reads = 0;
    const wrapper: Record<string, unknown> = { $all: [2], other: undefined };
    Object.defineProperty(wrapper, "__proto__", {
      enumerable: true,
      get: () => {
        reads += 1;
        return [];
      },
    });

    expect(mergeBoard(board(), { cards: wrapper } as unknown as Delta<Board>).cards).toEqual([
      { id: 2, title: "B" },
    ]);
    expect(reads).toBe(0);
  });

  test.each([
    ["a bare identity the base lacks", { $all: [9] }],
    ["a duplicate bare identity", { $all: [1, 1] }],
    ["a bare identity duplicating an object entry", { $all: [{ id: 1 }, 1] }],
    ["a tombstone entry", { $all: [{ id: 1, $delete: true }] }],
    ["a false $delete marker", { $all: [{ id: 1, $delete: false }] }],
    ["a -0 bare identity", { $all: [-0] }],
    ["a NaN bare identity", { $all: [Number.NaN] }],
    ["an Infinity bare identity", { $all: [Infinity] }],
    ["a null entry", { $all: [null] }],
    ["an undefined entry", { $all: [undefined] }],
    ["a boolean entry", { $all: [true] }],
    ["an array entry", { $all: [[1]] }],
    ["a non-plain entry", { $all: [new Date(0)] }],
    ["a sibling field", { $all: [1], extra: 1 }],
    ["a symbol sibling", { $all: [1], [Symbol("extra")]: 1 }],
    ["a non-array $all", { $all: { 0: 1 } }],
    ["an empty object", {}],
    ["an undefined $all", { $all: undefined }],
    ["a plain object without $all", { b: 2 }],
  ])("throws for %s without mutating base", (_case, cards) => {
    // Item 0 is what a -0 would match if the identity rule did not apply.
    const base = board();
    base.cards.push({ id: 0, title: "zero" });
    const snapshot = structuredClone(base);

    expect(() => mergeBoard(base, { cards } as unknown as Delta<Board>)).toThrow(KeyfoldMergeError);
    expect(base).toEqual(snapshot);
  });

  test("rejects the wire token as a bare identity under wireDeletes", () => {
    const wireMerge = createMerger<Board>({ keyBy: { cards: "id" }, wireDeletes: true });
    expect(() => wireMerge(board(), { cards: { $all: [DELETE_TOKEN] } })).toThrow(/wire token/);
  });

  test("validates a touched base list even for a clear", () => {
    const base = board();
    base.cards.push({ id: 1, title: "duplicate" });
    expect(() => mergeBoard(base, { cards: { $all: [] } })).toThrow(/duplicate identity/);
  });

  test("is data outside a keyed path", () => {
    const mergeUnknown = createMerger<Record<string, unknown>>({
      keyBy: { items: "id" },
      replace: ["blob"],
    });
    const blob = { $all: [] };
    const next = mergeUnknown({ list: [1], blob: [2] }, {
      list: { $all: [1] },
      blob,
    } as Delta<Record<string, unknown>>);

    expect(next).toEqual({ list: { $all: [1] }, blob });
    expect(next.blob).toBe(blob);
  });
});

describe("item replacement", () => {
  const replaceItems = createMerger<State>({
    keyBy: { items: "id" },
    replace: ["items[]"],
  });

  test("swaps matched items, preserves unmentioned items, and copies inserts verbatim", () => {
    const base = state();
    const inserted = { id: "c", sku: "NEW", quantity: 1 };
    const next = replaceItems(base, {
      items: [{ id: "b", quantity: 9 }, inserted],
    });

    expect(next.items[0]).toBe(base.items[0]);
    expect(next.items[1]).toEqual({ id: "b", quantity: 9 });
    expect(next.items[2]).toBe(inserted);
  });

  test("stores an undefined marker verbatim and replays to the same reference", () => {
    // A swapped-in item is never sanitized, so the base check must accept the
    // unmentioned marker it may carry or reapplying the delta would throw.
    const inserted = { id: "c", $delete: undefined, sku: "NEW", quantity: 1 };
    const delta: Delta<State> = { items: [inserted] };
    const once = replaceItems(state(), delta);

    expect(once.items.at(-1)).toBe(inserted);
    expect(replaceItems(once, delta)).toBe(once);
    expect(Object.hasOwn(inserted, "$delete")).toBe(true);
  });

  test("preserves DELETE as inert data inside a verbatim insert (documented UB)", () => {
    const next = replaceItems(state(), {
      items: [{ id: "c", sku: "NEW", quantity: 1, note: DELETE }],
    });

    expect(next.items.at(-1)?.note).toBe(DELETE);
  });

  test.each([
    ["a missing identity", [{ sku: "NEW", quantity: 1 }]],
    ["a duplicate identity", [{ id: "c" }, { id: "c" }]],
    ["a malformed tombstone", [{ id: "a", $delete: 1 }]],
  ])("validates %s before an item reaches its replacement boundary", (_case, items) => {
    // Replacement is verbatim only once reconciliation has settled which item
    // it applies to, so identity, uniqueness and tombstone syntax are checked
    // first and no item can bypass them by being replaced.
    expect(() => replaceItems(state(), { items } as unknown as Delta<State>)).toThrow(
      KeyfoldMergeError,
    );
  });

  test("still honours a tombstone rather than swapping it in", () => {
    const next = replaceItems(state(), { items: [{ id: "a", $delete: true }] } as Delta<State>);

    expect(next.items).toEqual([{ id: "b", sku: "GADGET", quantity: 3 }]);
  });
});

describe("ambiguity and failure safety", () => {
  test.each([
    ["missing identity", [{ quantity: 1 }]],
    ["null identity", [{ id: null }]],
    ["undefined identity", [{ id: undefined }]],
    ["NaN identity", [{ id: Number.NaN }]],
    ["-0 identity", [{ id: -0 }]],
    ["Infinity identity", [{ id: Infinity }]],
    ["-Infinity identity", [{ id: -Infinity }]],
    ["object identity", [{ id: {} }]],
    ["null-prototype identity", [{ id: Object.create(null) }]],
    ["identity with a non-callable toString", [{ id: { toString: 0 } }]],
    ["duplicate delta identity", [{ id: "a" }, { id: "a" }]],
    [
      "tombstone then patch",
      [
        { id: "a", $delete: true },
        { id: "a", quantity: 2 },
      ],
    ],
    ["mixed tombstone", [{ id: "a", $delete: true, quantity: 2 }]],
    ["mixed tombstone with symbol-keyed field", [{ id: "a", $delete: true, [Symbol("patch")]: 2 }]],
    ["non-true tombstone", [{ id: "a", $delete: false }]],
    ["tombstone marker with a non-callable toString", [{ id: "a", $delete: { toString: 0 } }]],
  ])("throws for %s without mutating base", (_case, items) => {
    const base = state();
    const snapshot = structuredClone(base);

    expect(() => merge(base, { items } as unknown as Delta<State>)).toThrow(KeyfoldMergeError);
    expect(base).toEqual(snapshot);
  });

  test("describes a rejected identity without running its code", () => {
    let coercions = 0;
    const id = {
      [Symbol.toPrimitive]: () => {
        coercions += 1;
        return "a";
      },
    };

    expect(() => merge(state(), { items: [{ id }] } as unknown as Delta<State>)).toThrow(
      KeyfoldMergeError,
    );
    expect(coercions).toBe(0);
  });

  test.each([-0, Infinity, -Infinity])(
    "rejects %s as an identity in a touched base list without mutating it",
    (id) => {
      const base = state();
      base.items.push({ id, sku: "UNSAFE", quantity: 1 });
      const snapshot = structuredClone(base);

      expect(() => merge(base, { items: [] })).toThrow(KeyfoldMergeError);
      expect(base).toEqual(snapshot);
    },
  );

  test("detects duplicate ids in a touched base list, even for an empty list delta", () => {
    const base = state();
    base.items.push({ id: "a", sku: "DUPLICATE", quantity: 1 });

    expect(() => merge(base, { items: [] })).toThrow(/duplicate identity/);
  });

  test("detects nested duplicate ids while folding an inserted item", () => {
    expect(() =>
      merge(state(), {
        items: [
          {
            id: "c",
            sku: "NEW",
            quantity: 1,
            components: [
              { sku: "CPU", label: "first" },
              { sku: "CPU", label: "second" },
            ],
          },
        ],
      }),
    ).toThrow(/duplicate identity/);
  });

  test("deleting an absent item is a no-op that keeps the base reference", () => {
    const base = state();
    expect(merge(base, { items: [{ id: "missing", $delete: true }] })).toBe(base);
  });

  test.each([
    ["an absent field", {}],
    ["an undefined field", { items: undefined }],
    ["a wrong-shaped field", { items: "wrong shape" }],
  ])("preserves %s when a tombstone finds nothing to delete", (_case, base) => {
    const mergeUnknown = createMerger<Record<string, unknown>>({ keyBy: { items: "id" } });
    const items = [{ id: "missing", $delete: true }];

    expect(mergeUnknown(base, { items } as Delta<Record<string, unknown>>)).toBe(base);
  });

  test.each([
    ["an absent field", {}],
    ["an undefined field", { items: undefined }],
    ["a wrong-shaped field", { items: "wrong shape" }],
  ])("materializes an explicitly empty keyed list over %s", (_case, base) => {
    const mergeUnknown = createMerger<Record<string, unknown>>({ keyBy: { items: "id" } });

    expect(mergeUnknown(base, { items: [] } as Delta<Record<string, unknown>>)).toEqual({
      items: [],
    });
  });

  test("keeps an existing keyed list untouched for an empty delta", () => {
    // Materializing an absent list must not become a way to clear a real one:
    // clearing is spelled { $all: [] }.
    const base = state();

    expect(merge(base, { items: [] })).toBe(base);
  });

  test("materializes an absent keyed list for a real insert", () => {
    const mergeUnknown = createMerger<Record<string, unknown>>({ keyBy: { items: "id" } });
    const base = {};
    const delta = { items: [{ id: "a", value: 1 }] } as Delta<Record<string, unknown>>;

    expect(mergeUnknown(base, delta)).toEqual({ items: [{ id: "a", value: 1 }] });
  });

  test("ignores unsafe keys on a tombstone like on any other delta object", () => {
    const base = state();
    const wireTombstone: unknown = JSON.parse('{"id":"a","$delete":true,"__proto__":{"x":1}}');
    const next = merge(base, {
      items: [wireTombstone, { id: "b", $delete: true, constructor: { x: 1 } }],
    } as unknown as Delta<State>);

    expect(next.items).toEqual([]);
  });

  test("rejects the reserved tombstone field in base data", () => {
    const base = state();
    (base.items[0] as unknown as Record<string, unknown>).$delete = false;
    expect(() => merge(base, { items: [{ id: "b", quantity: 4 }] })).toThrow(/reserved/);
  });
});
