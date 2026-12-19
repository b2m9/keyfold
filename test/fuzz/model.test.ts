import fc from "fast-check";
import { expect, test } from "vite-plus/test";
import { createMerger, KeyfoldMergeError, type Delta } from "../../src/index.js";
import { armedRun, deepFreeze, fuzz, fuzzCase, mergeOptions } from "./arbitraries.js";
import { createModel, difference, ModelError } from "./model.js";

type Tree = Record<PropertyKey, unknown>;
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

function outcome(fold: () => unknown): Outcome {
  try {
    return { ok: true, value: armedRun(fold) };
  } catch (error) {
    return { ok: false, error };
  }
}

const isRecord = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null);

test("folds like the model over a sequence of deltas", () => {
  fc.assert(
    fc.property(fuzzCase, ({ policy, state, steps }) => {
      const options = mergeOptions(policy);
      const merge = createMerger<Tree>(options);
      const model = createModel(options);
      // Every input stays frozen, so a write by the fold throws, including a
      // partial write before a rejection, and earlier states stay checked.
      let current = deepFreeze(state);

      for (const step of steps) {
        const delta = deepFreeze(
          step.json && isRecord(step.delta)
            ? (JSON.parse(JSON.stringify(step.delta)) as unknown)
            : step.delta,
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
