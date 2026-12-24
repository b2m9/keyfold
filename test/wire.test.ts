import { describe, expect, test } from "vite-plus/test";
import { createDiffer, createMerger, DELETE, KeyfoldMergeError, type Delta } from "../src/index.js";

interface State {
  note?: string;
  literal?: { value: unknown };
  tags: unknown[];
  items: Array<{ id: string; label?: string }>;
}

const base: State = {
  note: "remove me",
  literal: { value: "old" },
  tags: ["old"],
  items: [{ id: "a", label: "remove me" }],
};

const options = { keyBy: { items: "id" }, replace: ["literal"] } as const;
const merge = createMerger<State>().with(options);
const send = <T>(delta: T): T => JSON.parse(JSON.stringify(delta)) as T;

describe("deltas over JSON", () => {
  test("a diffed field delete survives plain JSON at every interpreted position", () => {
    const next: State = { tags: ["old"], items: [{ id: "a" }] };
    const delta = createDiffer<State>().with(options)(base, next);

    expect(JSON.stringify(delta)).toBe(
      '{"items":[{"id":"a","label":{"$delete":true}}],"note":{"$delete":true},"literal":{"$delete":true}}',
    );
    const once = merge(base, send(delta));
    expect(once).toEqual(next);
    expect(merge(once, send(delta))).toBe(once);
  });

  test("a delete is judged by shape, ignoring unmentioned fields", () => {
    const deletes = [
      DELETE,
      { $delete: true, extra: undefined },
      JSON.parse('{"$delete":true,"__proto__":{"x":1}}'),
      structuredClone(DELETE),
    ];
    for (const note of deletes) expect(merge(base, { note })).not.toHaveProperty("note");
  });

  test("a hidden marker is no operator, as JSON drops it", () => {
    const hidden = Object.defineProperty({}, "$delete", {
      get() {
        throw new Error("a hidden marker was read");
      },
    });
    const mergeBlob = createMerger<Record<string, unknown>>().with({ replace: ["blob"] });
    const next = mergeBlob({ a: 1, blob: 1 }, { a: hidden, blob: hidden });

    expect(next.a).toEqual({});
    expect(next.blob).toBe(hidden);
  });

  test("a hidden marker on a keyed item is never read, in a delta or in the state", () => {
    const hide = (item: object) =>
      Object.defineProperty(item, "$delete", {
        get() {
          throw new Error("a hidden marker was read");
        },
      }) as State["items"][number];
    const relabeled = [{ id: "a", label: "new" }];

    const patch = hide({ id: "a", label: "new" });
    expect(merge(base, { items: [patch] }).items).toEqual(relabeled);
    expect(merge(base, { items: { $all: [patch] } }).items).toEqual(relabeled);

    const marked: State = { ...base, items: [hide({ id: "a", label: "old" })] };
    expect(merge(marked, { items: [{ id: "a", label: "new" }] }).items).toEqual(relabeled);
    expect(createDiffer<State>().with(options)(marked, { ...base, items: relabeled })).toEqual({
      items: relabeled,
    });
  });

  test("a replacement or an unkeyed array holds operators as data", () => {
    const literal = { $delete: true, value: { $delete: true } };
    const tags = [{ $delete: true }];
    const next = merge(base, { literal, tags } as unknown as Delta<State, typeof options>);

    expect(next.literal).toBe(literal);
    expect(next.tags).toBe(tags);
  });

  test.each([
    ["a marker other than true", { note: { $delete: false } }],
    ["a delete with another field", { note: { $delete: true, extra: 1 } }],
    ["a delete with a symbol field", { note: { $delete: true, [Symbol("x")]: 1 } }],
    ["a malformed delete at a keyed path", { items: { $delete: true, extra: 1 } }],
    ["an operator beside a valid write", { tags: ["new"], note: { $delete: 1 } }],
  ])("rejects %s without touching the base", (_case, delta) => {
    const snapshot = structuredClone(base);
    expect(() => merge(base, delta as unknown as Delta<State, typeof options>)).toThrow(
      KeyfoldMergeError,
    );
    expect(base).toEqual(snapshot);
  });

  test("a decoded complete list of bare identities keeps items and replays by reference", () => {
    const listed = { ...base, items: [{ id: "a" }, { id: "b" }] };
    const parse = () => JSON.parse('{"items":{"$all":["b","a"]}}') as Delta<State, typeof options>;
    const once = merge(listed, parse());

    expect(once.items).toEqual([listed.items[1], listed.items[0]]);
    expect(once.items[0]).toBe(listed.items[1]);
    expect(merge(once, parse())).toBe(once);
  });
});
