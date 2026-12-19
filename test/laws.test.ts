import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import {
  createMerger,
  DELETE_TOKEN,
  KeyfoldMergeError,
  type Delta,
  type MergeOptions,
} from "../src/index.js";
import { fuzz, jsonDelta, mergeOptions, policy, state, validState } from "./fuzz/arbitraries.js";

// Every generated case draws its own policy, so these laws hold across item
// swaps, wire deletes and wrong-shaped bases, not one fixed configuration.
// Exact results are checked against the reference model in test/fuzz.
type Tree = Record<PropertyKey, unknown>;

describe("laws", () => {
  test("a re-decoded frame keeps the reference only for Object.is-equal replacements", () => {
    // Pins the documented limit rather than a desirable behavior. Merged
    // values are judged by value, so re-decoding them costs nothing. A
    // replacement is unchanged only under Object.is, which ordinary JSON
    // parsing satisfies for primitives and never for objects or arrays.
    interface Shape {
      title?: string;
      meta: { version?: number };
      tags?: string[];
      items: Array<{ id: string }>;
    }
    const merge = createMerger<Shape>({ keyBy: { items: "id" }, replace: ["meta"] });
    const base: Shape = { meta: {}, items: [] };
    const reapply = (frame: string) => {
      const parse = () => JSON.parse(frame) as Delta<Shape>;
      const once = merge(base, parse());
      return { once, again: merge(once, parse()) };
    };

    const merged = reapply('{"title":"t","items":[{"id":"a"}]}');
    expect(merged.again).toBe(merged.once);

    // An unkeyed array and a configured replace path, so neither route to a
    // replacement can start comparing by value without failing here.
    for (const frame of ['{"tags":["x"]}', '{"meta":{"version":1}}']) {
      const { once, again } = reapply(frame);
      expect(again).not.toBe(once);
      expect(again).toEqual(once);
    }

    // A primitive replacement survives decoding, so the line falls at what
    // parsing allocates rather than at replacement itself.
    const mergePrimitive = createMerger<{ meta: string }>({ replace: ["meta"] });
    const parsePrimitive = () => JSON.parse('{"meta":"new"}') as Delta<{ meta: string }>;
    const primitive = mergePrimitive({ meta: "old" }, parsePrimitive());
    expect(mergePrimitive(primitive, parsePrimitive())).toBe(primitive);
  });

  test("a delta and its JSON form agree", () => {
    // Serializing erases the fields a delta leaves unmentioned, so a container
    // of nothing but those fields arrives as an empty one. Emptiness is judged
    // by the fields the fold interprets precisely so the two cannot diverge.
    const cases = policy.chain((drawn) => fc.tuple(fc.constant(drawn), state, jsonDelta(drawn)));
    fc.assert(
      fc.property(cases, ([drawn, base, delta]) => {
        const merge = createMerger<Tree>(mergeOptions(drawn));
        const decoded = JSON.parse(JSON.stringify(delta)) as Delta<Tree>;
        let expected: Tree;
        try {
          expected = merge(base, delta as Delta<Tree>);
        } catch (error) {
          expect(error).toBeInstanceOf(KeyfoldMergeError);
          expect(() => merge(base, decoded)).toThrow(KeyfoldMergeError);
          return;
        }
        expect(merge(base, decoded)).toStrictEqual(expected);
      }),
      fuzz,
    );
  });

  test("restating any projection of a state returns it by reference", () => {
    const cases = policy.chain((drawn) =>
      fc.tuple(fc.constant(drawn), validState(drawn), fc.infiniteStream(fc.boolean())),
    );
    fc.assert(
      fc.property(cases, ([drawn, base, coins]) => {
        const options = mergeOptions(drawn);
        const pick = () => coins.next().value === true;
        const delta = restate(base, "", options, pick) as Delta<Tree>;
        expect(createMerger<Tree>(options)(base, delta)).toBe(base);
      }),
      fuzz,
    );
  });
});

const UNSAFE = new Set<PropertyKey>(["__proto__", "constructor", "prototype"]);

/**
 * A delta that restates a random subset of the fields and keyed items of a
 * state that is valid for `options`. Keyed items keep their identity, values
 * that replace are restated by reference, and the wire token is skipped
 * under `wireDeletes`, where restating it would delete the field.
 */
function restate(value: unknown, path: string | null, options: MergeOptions, pick: () => boolean) {
  const replace = new Set(options.replace);
  const visit = (current: unknown, at: string | null): unknown => {
    if (at !== null && replace.has(at)) return current;
    const idField = at === null ? undefined : options.keyBy?.[at];
    if (idField !== undefined && Array.isArray(current)) {
      const itemPath = `${at}[]`;
      return current
        .filter(pick)
        .map((item: Tree) =>
          replace.has(itemPath) ? item : { ...fields(item, itemPath), [idField]: item[idField] },
        );
    }
    if (typeof current !== "object" || current === null) return current;
    const prototype: unknown = Object.getPrototypeOf(current);
    if (prototype !== Object.prototype && prototype !== null) return current;
    return fields(current as Tree, at);
  };
  const fields = (record: Tree, at: string | null) => {
    const restated: Tree = {};
    for (const key of Reflect.ownKeys(record)) {
      if (UNSAFE.has(key) || !Object.prototype.propertyIsEnumerable.call(record, key)) continue;
      if (!pick() || (options.wireDeletes === true && record[key] === DELETE_TOKEN)) continue;
      // No policy applies below a symbol key or a key that spells path syntax.
      const child =
        at === null || typeof key === "symbol" || /[.[\]]/.test(key)
          ? null
          : at === ""
            ? key
            : `${at}.${key}`;
      restated[key] = visit(record[key], child);
    }
    return restated;
  };
  return visit(value, path);
}
