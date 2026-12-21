import { createDiffer, createMerger, DELETE, type Delta, type MergeOptions } from "../src/index.js";

interface Shape {
  required: string;
  requiredUndefined: string | undefined;
  optional?: string;
  nested: { required: number; optional?: number };
  items: Array<{ id: string; value: number; note?: string }>;
}

interface ErrorPayload {
  name: string;
  message: string;
  code?: number;
}

class Model {
  constructor(readonly value: number) {}

  read(): number {
    return this.value;
  }
}

export const valid: Delta<Shape> = {
  required: undefined,
  requiredUndefined: undefined,
  optional: DELETE,
  nested: { optional: DELETE },
  items: [
    { id: "a", note: DELETE },
    { id: "b", $delete: true },
    { id: "c", $delete: undefined },
    { id: "d", $delete: true, note: undefined },
  ],
};

export const requiredDelete: Delta<Shape> = {
  // @ts-expect-error required properties cannot be deleted
  required: DELETE,
};

export const requiredUndefinedDelete: Delta<Shape> = {
  // @ts-expect-error a required key stays required even when its value includes undefined
  requiredUndefined: DELETE,
};

export const nestedRequiredDelete: Delta<Shape> = {
  nested: {
    // @ts-expect-error nested required properties cannot be deleted
    required: DELETE,
  },
};

const readonlyTags = ["a", "b"] as const;
export const readonlyArrayDelta: Delta<{ tags: readonly string[] }> = { tags: readonlyTags };

export const mutableArrayDelta: Delta<{ tags: string[] }> = {
  // @ts-expect-error a readonly replacement cannot be returned as a mutable array
  tags: readonlyTags,
};

export const atomicDelta: Delta<{ model: Model }, Model> = { model: new Model(2) };

export const partialAtomicDelta: Delta<{ model: Model }, Model> = {
  // @ts-expect-error caller-declared atomic values must be supplied whole
  model: { value: 2 },
};

export const errorDelta: Delta<{ error: Error }> = { error: new Error("updated") };

export const partialErrorDelta: Delta<{ error: Error }> = {
  // @ts-expect-error built-in errors must be supplied whole
  error: { message: "updated" },
};

export const structuralErrorPayload: Delta<{ error: ErrorPayload }> = {
  error: { message: "updated" },
};

class HttpError extends Error {
  status = 500;
}

// Structural typing cannot tell a subclass with extra members from a payload
// record, so partial deltas remain accepted; declare such classes as Atomic.
export const subclassErrorDelta: Delta<{ error: HttpError }> = { error: { status: 404 } };

export const atomicSubclassErrorDelta: Delta<{ error: HttpError }, HttpError> = {
  // @ts-expect-error atomic errors must be supplied whole
  error: { status: 404 },
};

declare const shape: Shape;

// Complete lists are admitted only by a merger whose options statically carry keyBy.
const keyedMerge = createMerger<Shape>({ keyBy: { items: "id" } });
keyedMerge(shape, {
  items: { $all: ["a", { id: "b", value: 2 }, { id: "c", $delete: undefined }] },
});
keyedMerge(shape, valid);

// A generic wrapper passes a plain Delta<T> to a keyed merger; the compiler
// cannot relate it to the keyed delta type for an unresolved T.
export function patchGeneric<T extends object>(s: T, d: Delta<T>) {
  return createMerger<T>({ keyBy: { items: "id" } })(s, d);
}
export function patchUnconstrained<T>(s: T, d: Delta<T>) {
  return createMerger<T>({ keyBy: { items: "id" } })(s, d);
}

const tombstone = { id: "a", $delete: true as const };
// @ts-expect-error a complete list removes by omission, so it rejects a tombstone entry
keyedMerge(shape, { items: { $all: [tombstone] } });

// @ts-expect-error a merger without keyBy admits no complete list
createMerger<Shape>()(shape, { items: { $all: ["a"] } });

const widened: MergeOptions = { keyBy: { items: "id" } };
// @ts-expect-error a MergeOptions annotation drops keyBy from the static type
createMerger<Shape>(widened)(shape, { items: { $all: ["a"] } });

const declared = { keyBy: { items: "id" } } satisfies MergeOptions;
createMerger<Shape>(declared)(shape, { items: { $all: ["a"] } });
if (widened.keyBy !== undefined) {
  createMerger<Shape>({ ...widened, keyBy: widened.keyBy })(shape, { items: { $all: ["a"] } });
}

export function forward(options?: MergeOptions): (base: Shape, delta: Delta<Shape>) => Shape {
  return createMerger<Shape>(options);
}
export const inferred: ReturnType<typeof createMerger<Shape>> = createMerger<Shape>();

const keyedAny = createMerger<{ tags: string[]; models: Model[] }, Model>({
  keyBy: { tags: "id" },
});
// @ts-expect-error primitive elements have no complete-list form
keyedAny({ tags: [], models: [] }, { tags: { $all: ["a"] } });
// @ts-expect-error atomic elements have no complete-list form
keyedAny({ tags: [], models: [] }, { models: { $all: [] } });

// A differ widens where a merger narrows: only options whose static type rules
// out keyBy promise output without complete lists.
const unkeyedDiff = createDiffer<Shape>({ wireDeletes: true });
export const unkeyedDelta: Delta<Shape> = unkeyedDiff(shape, shape);
createMerger<Shape>({ wireDeletes: true })(shape, unkeyedDiff(shape, shape));

const keyedDiff = createDiffer<Shape>({ keyBy: { items: "id" } });
keyedMerge(shape, keyedDiff(shape, shape));
// @ts-expect-error a keyed differ may emit complete lists
export const keyedItems: Delta<Shape>["items"] = keyedDiff(shape, shape).items;

export const widenedDelta: Delta<Shape, never, true> = createDiffer<Shape>(widened)(shape, shape);
// @ts-expect-error a widened differ may still carry keyBy, so it may emit complete lists
export const widenedItems: Delta<Shape>["items"] = createDiffer<Shape>(widened)(shape, shape).items;

createMerger<Shape>(declared)(shape, createDiffer<Shape>(declared)(shape, shape));
const declaredUnkeyed = { replace: ["nested"] } satisfies MergeOptions;
createMerger<Shape>(declaredUnkeyed)(shape, createDiffer<Shape>(declaredUnkeyed)(shape, shape));

export function forwardDiffer(options?: MergeOptions) {
  return createDiffer<Shape>(options);
}
export const inferredDiffer: ReturnType<typeof createDiffer<Shape>> = createDiffer<Shape>(widened);

export function roundTrip<T>(options: { keyBy: Record<string, string> }, base: T, next: T): T {
  return createMerger<T>(options)(base, createDiffer<T>(options)(base, next));
}
