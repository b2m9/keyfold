import { describe, expect, test } from "vite-plus/test";
import {
  createDiffer,
  createMerger,
  DELETE,
  KeyfoldDiffError,
  KeyfoldMergeError,
  type MergeOptions,
} from "../src/index.js";
import { deepFreeze } from "./fuzz/arbitraries.js";

interface Row {
  id: number;
  title: string;
  note?: string;
}

interface Board {
  title: string;
  subtitle?: string;
  meta: { owner: string; version: number };
  settings: { theme: string };
  rows: Row[];
  tags: string[];
  blob: { raw: number[] };
}

type Tree = Record<PropertyKey, unknown>;

const options = { keyBy: { rows: "id" }, replace: ["blob"] } as const;
const swap = { keyBy: { rows: "id" }, replace: ["rows[]"] } as const;

const diff = createDiffer<Board>().with(options);
const merge = createMerger<Board>().with(options);

const decode = <T>(delta: T): T => JSON.parse(JSON.stringify(delta)) as T;

function board(): Board {
  return {
    title: "Board",
    subtitle: "draft",
    meta: { owner: "ada", version: 1 },
    settings: { theme: "dark" },
    rows: [
      { id: 1, title: "A" },
      { id: 2, title: "B" },
    ],
    tags: ["a"],
    blob: { raw: [1] },
  };
}

/** A board of 40 rows, where a sparse removal costs less as tombstones. */
function longBoard(): Board {
  const rows = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, title: `R${i + 1}` }));
  return { ...board(), rows };
}

/** A copy of the board's rows by identity, so unchanged rows match by data alone. */
function withRows(base: Board, ...rows: (number | Row)[]): Board {
  const copy = structuredClone(base);
  copy.rows = rows.map((row) =>
    typeof row === "number" ? structuredClone(base.rows.find((r) => r.id === row)!) : row,
  );
  return copy;
}

/** Expects `{ $all: rows }` from `base`, folding back with every unchanged row shared. */
function expectComplete(base: Board, rows: (number | Row)[]): void {
  const next = withRows(base, ...rows);
  const delta = diff(base, next);
  expect(delta).toEqual({ rows: { $all: rows } });
  const result = merge(base, delta);
  expect(result).toEqual(next);
  for (const row of result.rows) {
    if (rows.includes(row.id)) expect(row).toBe(base.rows.find((r) => r.id === row.id));
  }
}

describe("createDiffer", () => {
  test("updates and appends give a patch list, and untouched siblings keep their reference", () => {
    const base = board();
    const { subtitle: _removed, ...rest } = structuredClone(base);
    const next: Board = {
      ...rest,
      meta: { owner: "ada", version: 2 },
      rows: [{ id: 1, title: "A2" }, structuredClone(base.rows[1]!), { id: 3, title: "C" }],
    };

    const delta = diff(base, next);
    expect(delta).toEqual({
      subtitle: DELETE,
      meta: { version: 2 },
      rows: [
        { id: 1, title: "A2" },
        { id: 3, title: "C" },
      ],
    });

    const result = merge(base, delta);
    expect(result).toEqual(next);
    expect(result.settings).toBe(base.settings);
    expect(result.rows[1]).toBe(base.rows[1]);
  });

  test("a removal that keeps survivor order sends tombstones", () => {
    const base = longBoard();
    const updated: Row = { id: 5, title: "E" };
    const inserted: Row = { id: 41, title: "new" };
    const kept = base.rows.flatMap(({ id }) => (id === 10 || id === 20 ? [] : [id]));
    const next = withRows(base, ...kept.map((id) => (id === 5 ? updated : id)), inserted);

    for (const listOptions of [options, swap] as MergeOptions[]) {
      const delta = createDiffer<Board>().with(listOptions)(base, next);
      expect(delta).toEqual({
        rows: [updated, inserted, { id: 10, $delete: true }, { id: 20, $delete: true }],
      });
      const result = createMerger<Board>().with(listOptions)(base, decode(delta));
      expect(result).toEqual(next);
      for (const row of result.rows) {
        if (row.id !== 5 && row.id !== 41) expect(row).toBe(base.rows[row.id - 1]);
      }
    }
  });

  test("a reorder or an insert before a survivor needs { $all }, even beside a loss", () => {
    const small = board();
    const long = longBoard();
    const c: Row = { id: 3, title: "C" };
    const inserted: Row = { id: 41, title: "new" };
    // One tombstone would cost far less than 39 bare identities.
    const kept = long.rows.flatMap(({ id }) => (id === 20 ? [] : [id]));
    const swapped = kept.map((id) => (id === 19 ? 21 : id === 21 ? 19 : id));
    const filled = kept.flatMap((id) => (id === 21 ? [inserted, id] : [id]));
    const cases: [Board, (number | Row)[]][] = [
      [small, [2, 1]],
      [small, [c, 1, 2]],
      [long, swapped],
      [long, filled],
    ];

    for (const [base, rows] of cases) expectComplete(base, rows);
  });

  test("a removal is sent as { $all } when that is smaller", () => {
    const small = board();
    const long = longBoard();
    const c: Row = { id: 3, title: "C" };
    const cases: [Board, (number | Row)[]][] = [
      [small, [2]],
      [small, [1, c]],
      [small, []],
      [long, [1, 2, 3, 4, 5]],
    ];

    for (const [base, rows] of cases) expectComplete(base, rows);
  });

  test("a removal is priced at the UTF-8 size of its identities in JSON", () => {
    const differ = createDiffer<{ rows: { id: string }[] }>().with({ keyBy: { rows: "id" } });
    const survivors = Array.from({ length: 24 }, (_, i) => ({
      id: `s${String(i).padStart(2, "0")}`,
    }));
    // Four tombstones of eight 3-byte or escaped characters cost 200 or 168 B
    // against 153 B for `$all`; counted in UTF-16 units they would cost 136 B.
    for (const char of ["行", "\t"]) {
      const lost = Array.from({ length: 4 }, (_, i) => ({ id: char.repeat(8) + i }));
      const delta = differ({ rows: [...survivors, ...lost] }, { rows: structuredClone(survivors) });
      expect(delta).toEqual({ rows: { $all: survivors.map(({ id }) => id) } });
    }
  });

  test("bare identities keep unchanged items by reference through JSON, under item swap too", () => {
    for (const listOptions of [options, swap] as MergeOptions[]) {
      const base = board();
      const next = withRows(base, 2, { id: 1, title: "A2" }, { id: 3, title: "C" });
      const result = createMerger<Board>().with(listOptions)(
        base,
        decode(createDiffer<Board>().with(listOptions)(base, next)),
      );
      expect(result).toEqual(next);
      expect(result.rows[0]).toBe(base.rows[1]);
    }
  });

  test("under item swap a changed item is sent and merged by reference", () => {
    const base = board();
    const changed: Row = { id: 2, title: "B2" };
    const next = withRows(base, 1, changed);

    const delta = createDiffer<Board>().with(swap)(base, next);
    expect(delta).toEqual({ rows: [changed] });
    expect((delta as unknown as Board).rows[0]).toBe(changed);

    const result = createMerger<Board>().with(swap)(base, delta);
    expect(result.rows[0]).toBe(base.rows[0]);
    expect(result.rows[1]).toBe(changed);
  });

  test("replacements and unkeyed arrays are unmentioned when equal and sent whole when changed", () => {
    const base = board();
    expect(diff(base, { ...base, tags: ["a"], blob: { raw: [1] } })).toEqual({});

    const next = { ...base, tags: ["a", "b"], blob: { raw: [1, 2] } };
    const delta = diff(base, next);
    expect(delta).toEqual({ tags: next.tags, blob: next.blob });
    expect((delta as unknown as Board).tags).toBe(next.tags);
    expect((delta as unknown as Board).blob).toBe(next.blob);
  });

  test("empty containers materialize over absent and wrong-shaped values", () => {
    const diffTree = createDiffer<Tree>().with(options);
    const mergeTree = createMerger<Tree>().with(options);
    const next = { settings: {}, rows: [] };

    for (const base of [{}, { settings: 5, rows: "none" }]) {
      const delta = diffTree(base, next);
      expect(delta).toEqual({ settings: {}, rows: [] });
      expect(mergeTree(base, delta)).toEqual(next);
    }
  });

  test("an unchanged state diffs to {}", () => {
    const base = board();
    expect(Reflect.ownKeys(diff(base, base))).toEqual([]);
    expect(Reflect.ownKeys(diff(base, structuredClone(base)))).toEqual([]);
  });

  test("throws KeyfoldDiffError for a change no delta can carry", () => {
    const diffTree = createDiffer<Tree>().with(options);
    const unencodable: [typeof diffTree, Tree, unknown][] = [
      [diffTree, {}, null],
      [diffTree, {}, []],
      [diffTree, { rows: [] }, { rows: { q: 1 } }],
      [diffTree, { a: 1 }, { a: DELETE }],
      [diffTree, { a: {} }, { a: { $all: [] } }],
      [diffTree, { $delete: 1 }, {}],
      [diffTree, {}, { blob: DELETE }],
      [diffTree, {}, JSON.parse('{"__proto__":{"x":1}}')],
      [diffTree, JSON.parse('{"prototype":1}'), {}],
      [diffTree, JSON.parse('{"constructor":1}'), JSON.parse('{"constructor":2}')],
    ];
    for (const [differ, base, next] of unencodable) {
      expect(() => differ(base, next as Tree)).toThrow(KeyfoldDiffError);
    }
  });

  test("omits unchanged values that a delta could not carry", () => {
    const diffTree = createDiffer<Tree>().with(options);
    expect(diffTree({ t: { $delete: 1 }, z: 1 }, { t: { $delete: 1 }, z: 2 })).toEqual({ z: 2 });
    expect(diffTree({ rows: { q: 1 }, z: 1 }, { rows: { q: 1 }, z: 2 })).toEqual({ z: 2 });
    expect(
      diffTree(
        JSON.parse('{"constructor":{"a":1},"z":1}'),
        JSON.parse('{"constructor":{"a":1},"z":2}'),
      ),
    ).toEqual({ z: 2 });
  });

  test("a delete inside an unkeyed array or a replacement round-trips as data", () => {
    const base: Tree = { tags: ["a"], blob: { raw: [1] } };
    const next: Tree = { tags: [DELETE], blob: { raw: DELETE, $delete: "x" } };
    const delta = decode(createDiffer<Tree>().with(options)(base, next));
    expect(createMerger<Tree>().with(options)(base, delta)).toEqual(next);
  });

  test("throws KeyfoldDiffError for a keyed list a merge would reject", () => {
    const base = board();
    const duplicated = withRows(base, 1, 1);
    expect(() => diff(base, duplicated)).toThrow(KeyfoldDiffError);
    expect(() => diff(duplicated, base)).toThrow(KeyfoldDiffError);
  });

  test("a rejected list carries the merge's error, and native errors pass through", () => {
    const base = board();
    const duplicated = withRows(base, 1, 1);
    const message = "duplicate identity 1 in base list at 'rows'";
    expect(() => merge(duplicated, { rows: [] })).toThrow(message);
    expect(() => diff(duplicated, base)).toThrow(
      expect.objectContaining({ message, cause: expect.any(KeyfoldMergeError) }),
    );

    const cycle = (): Tree => {
      const tree: Tree = {};
      tree.self = tree;
      return tree;
    };
    expect(() => createDiffer<Tree>()(cycle(), cycle())).toThrow(RangeError);
  });

  test("throws KeyfoldDiffError for an identity that cannot describe itself", () => {
    const base = board();
    for (const id of [Object.create(null), JSON.parse('{"toString":0}')]) {
      const invalid = withRows(base, { id, title: "X" } as unknown as Row);
      expect(() => diff(base, invalid)).toThrow(KeyfoldDiffError);
      expect(() => diff(invalid, base)).toThrow(KeyfoldDiffError);
    }
  });

  test("never reads a value both states share by reference", () => {
    const trap = {
      get boom(): never {
        throw new Error("read a shared value");
      },
    };
    const diffTree = createDiffer<Tree>().with(options);
    expect(diffTree({ trap, x: 1 }, { trap, x: 2 })).toEqual({ x: 2 });

    const shared = Object.defineProperty({ id: 1 }, "title", {
      enumerable: true,
      get: (): never => {
        throw new Error("read a shared item's payload");
      },
    });
    const inserted = { id: 2, title: "B" };
    expect(diffTree({ rows: [shared] }, { rows: [shared, inserted] })).toEqual({
      rows: [inserted],
    });
    expect(diffTree({ rows: [shared] }, { rows: [inserted, shared] })).toEqual({
      rows: { $all: [inserted, 1] },
    });
  });

  test("an own toString is a field and an inherited one is not", () => {
    const diffTree = createDiffer<Tree>();
    const mergeTree = createMerger<Tree>();
    const base = { toString: "own", a: 1 };

    const removed = diffTree(base, { a: 1 });
    expect(removed).toEqual({ toString: DELETE });
    expect(Object.hasOwn(mergeTree(base, removed), "toString")).toBe(false);

    expect(Reflect.ownKeys(diffTree({ a: 1 }, {}))).toEqual(["a"]);
    expect(diffTree({}, { toString: 1 })).toEqual({ toString: 1 });
  });

  test("diffs deep-frozen states without writing to them", () => {
    const base = deepFreeze(board());
    const next = deepFreeze({
      ...withRows(base, 2, { id: 1, title: "A2" }),
      meta: { owner: "bob", version: 1 },
    });
    expect(merge(base, diff(base, next))).toEqual(next);
  });

  test("-0 and Infinity round-trip in memory but lie outside the JSON domain", () => {
    const diffTree = createDiffer<Tree>().with(options);
    const mergeTree = createMerger<Tree>().with(options);
    const base = { zero: 0, limit: 1 };
    const next = { zero: -0, limit: Infinity };

    const delta = diffTree(base, next);
    const result = mergeTree(base, delta);
    expect(Object.is(result.zero, -0)).toBe(true);
    expect(result.limit).toBe(Infinity);
    // JSON writes -0 as 0 and Infinity as null, so the wire guarantee excludes them.
    expect(mergeTree(base, decode(delta))).toEqual({ zero: 0, limit: null });
  });
});
