import fc from "fast-check";
import { expect, test } from "vite-plus/test";
import {
  createDiffer,
  createMerger,
  KeyfoldDiffError,
  KeyfoldMergeError,
  type Delta,
} from "../../src/index.js";
import {
  armedRun,
  deepFreeze,
  evolve,
  fuzz,
  fuzzCase,
  mergeOptions,
  type Derivation,
} from "./arbitraries.js";
import { createModel, difference, isPlain, ModelError } from "./model.js";

type Tree = Record<PropertyKey, unknown>;
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

function outcome(fold: () => unknown): Outcome {
  try {
    return { ok: true, value: armedRun(fold) };
  } catch (error) {
    return { ok: false, error };
  }
}

test("folds like the model over a sequence of deltas", () => {
  fc.assert(
    fc.property(fuzzCase, ({ policy, state, steps }) => {
      const options = mergeOptions(policy);
      const merge = createMerger<Tree>().with(options);
      const diff = createDiffer<Tree>().with(options);
      const model = createModel(options);
      // Every input stays frozen, so a write by the fold throws, including a
      // partial write before a rejection, and earlier states stay checked.
      let current = deepFreeze(state);

      for (const step of steps) {
        let derivedDelta: unknown;
        if (step.toward) {
          // A differ delta toward an adversarial target. Only a keyfold error
          // skips the step: anything else is a differ bug.
          try {
            derivedDelta = diff(
              current,
              evolve(options, step.toward.g, current, step.toward.other) as Tree,
            );
          } catch (error) {
            if (error instanceof KeyfoldDiffError || error instanceof KeyfoldMergeError) continue;
            throw error;
          }
        }
        const delta = deepFreeze(
          derivedDelta ??
            (step.derived && derive(current, step.derived)) ??
            (step.json && isPlain(step.delta)
              ? (JSON.parse(JSON.stringify(step.delta)) as unknown)
              : step.delta),
        ) as Delta<Tree>;
        const expected = outcome(() => model(current, delta));
        const actual = outcome(() => merge(current, delta));
        if (!expected.ok) expect(expected.error).toBeInstanceOf(ModelError);
        if (!actual.ok) expect(actual.error).toBeInstanceOf(KeyfoldMergeError);
        expect(actual.ok, actual.ok ? "the model threw" : String(actual.error)).toBe(expected.ok);
        if (!actual.ok || !expected.ok) continue;

        expect(difference(actual.value, expected.value)).toBeUndefined();
        // A merger holds no state between calls.
        expect(
          difference(
            armedRun(() => merge(current, delta)),
            expected.value,
          ),
        ).toBeUndefined();
        const next = deepFreeze(actual.value as Tree);
        expect(armedRun(() => merge(next, delta))).toBe(next);
        current = next;
      }
    }),
    fuzz,
  );
});

// The model may read no more of a delta than the library, or the two disagree
// on data the fold leaves alone.
test.each([
  ["library", createMerger<Tree>().with],
  ["model", createModel],
])("the %s reads a replacement only until it is no delete", (_name, create) => {
  const unread = () => {
    throw new Error("the fold read a replacement");
  };
  const replacements = [
    Object.defineProperty({}, "a", { enumerable: true, get: unread }),
    Object.defineProperty({ $delete: true, a: 1 }, "b", { enumerable: true, get: unread }),
  ];
  for (const blob of replacements) {
    expect((create({ replace: ["blob"] })({}, { blob }) as Tree).blob).toBe(blob);
  }
});

/** A complete list over the current items, or undefined unless they are all plain objects with an own `id`. */
function derive(state: Tree, { ranks, value }: Derivation): unknown {
  const items = state.items;
  if (!Array.isArray(items) || !items.every((item) => isPlain(item) && Object.hasOwn(item, "id"))) {
    return undefined;
  }
  const entries = (items as Tree[])
    .map((item, index) => ({ id: item.id, rank: ranks[index % ranks.length]! }))
    .filter(({ rank }) => rank[1] !== "drop")
    .sort((x, y) => x.rank[0] - y.rank[0])
    .map(({ id, rank: [, mode] }) =>
      mode === "bare" ? id : mode === "stub" ? { id } : { id, a: value },
    );
  return { items: { $all: entries } };
}
