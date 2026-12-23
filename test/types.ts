import {
  createDiffer,
  createMerger,
  DELETE,
  type CheckedMergeOptions,
  type Delta,
  type MergeOptions,
} from "../src/index.js";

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

export const requiredDictionaryDelete: Delta<{ byId: Record<string, unknown> }> = {
  // @ts-expect-error a required dictionary cannot be deleted either
  byId: DELETE,
};

export const mixedDelete: Delta<{ extra?: { a?: string } }> = {
  // @ts-expect-error a field delete carries no other field
  extra: { $delete: true, a: "x" },
};

// A record that declares `$delete` belongs in a replacement: whole, or without it.
type Flagged = { blob: { $delete: boolean; value: string } };
export const flaggedWhole: Delta<Flagged> = { blob: { $delete: true, value: "x" } };
export const flaggedPartial: Delta<Flagged> = { blob: { value: "x" } };
export const flaggedDelete: Delta<Flagged> = {
  // @ts-expect-error the required record cannot be deleted
  blob: DELETE,
};
type Listed = { blob: { $all: boolean; value: string } };
export const listedWhole: Delta<Listed> = { blob: { $all: true, value: "x" } };
export const listedUnmarked: Delta<Listed> = { blob: { value: "x" } };
export const listedPartial: Delta<Listed> = {
  // @ts-expect-error under `replace` a partial record would drop its siblings
  blob: { $all: true },
};
type OpenListed = { blob: Record<string, unknown> & { $all?: boolean } };
export const openListedWhole: Delta<OpenListed> = { blob: { $all: true, value: "x" } };
export const openListedDelete: Delta<OpenListed> = {
  // @ts-expect-error declaring `$all` does not open a required dictionary to DELETE
  blob: DELETE,
};
type MarkedRow = { id: string; $delete?: boolean };
export const markedEntry: Delta<{ rows: MarkedRow[] }, never, true> = {
  // @ts-expect-error a complete list entry carries no marker, declared or not
  rows: { $all: [{ id: "a", $delete: true }] },
};

// A misplaced `$all` is no field, while one at a possible list stays open.
export const dictionaryAll: Delta<{ byId: Record<string, unknown> }> = {
  // @ts-expect-error a dictionary holds no operator name
  byId: { $all: [] },
};
const strayAll = { required: 1, $all: [] };
export const recordAll: Delta<Shape> = {
  // @ts-expect-error nor does a record, in a value that is not a fresh literal
  nested: strayAll,
};
type Rows = { rows: { id: string }[] | Record<string, { id: string }> };
export const listOrDictionaryAll: Delta<Rows, never, true> = {
  rows: { $all: ["a", { id: "b" }] },
};
export const openObject: Delta<{ meta: object }> = { meta: { x: 1 } };

export const literalDelete: Delta<Shape> = { optional: { $delete: true } };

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
const unkeyedDiff = createDiffer<Shape>({ replace: ["nested"] });
export const unkeyedDelta: Delta<Shape> = unkeyedDiff(shape, shape);
createMerger<Shape>({ replace: ["nested"] })(shape, unkeyedDiff(shape, shape));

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

// Checked options

interface Subtask {
  key: number;
  title: string;
  done: boolean;
}
interface Task {
  id: string;
  label?: string;
  title: string;
  tags: string[];
  subtasks: Subtask[];
  due?: Date;
}
interface Board {
  board: {
    name: string;
    tasks: Task[];
    columns: readonly { slug: string; width: number }[];
    meta?: { owner: string } | null;
    maybe: ({ id: string } | null)[];
  };
}
class Money {
  readonly brand = "money";
  constructor(readonly cents: number) {}
}
type Checked<T, A = never> = CheckedMergeOptions<T, A>;
declare const board: Board;

// A configuration the factories accept, admitting complete lists.
const checked = {
  keyBy: {
    "board.tasks": "id",
    "board.tasks[].subtasks": "key",
    "board.columns": "slug",
    "board.maybe": "id",
  },
  replace: ["board.meta", "board.tasks[].tags", "board.columns[]"],
} satisfies Checked<Board>;
createDiffer<Board>(checked);
createMerger<Board>(checked)(board, { board: { tasks: { $all: ["a"] } } });

// @ts-expect-error keyBy typo
export const e1 = { keyBy: { "board.taks": "id" } } satisfies Checked<Board>;
// @ts-expect-error identity typo
export const e2 = { keyBy: { "board.tasks": "idd" } } satisfies Checked<Board>;
// @ts-expect-error identity must be string|number
export const e3 = { keyBy: { "board.tasks[].subtasks": "done" } } satisfies Checked<Board>;
// @ts-expect-error identity must be required
export const e4 = { keyBy: { "board.tasks": "label" } } satisfies Checked<Board>;
// @ts-expect-error primitives cannot be keyed
export const e5 = { keyBy: { "board.tasks[].tags": "length" } } satisfies Checked<Board>;
// @ts-expect-error [] only after object arrays
export const e6 = { replace: ["board.name[]"] } satisfies Checked<Board>;
// @ts-expect-error replace typo
export const e7 = { replace: ["board.tasks[].tagz"] } satisfies Checked<Board>;
// @ts-expect-error no path into a Date
export const e8 = { replace: ["board.tasks[].due.getTime"] } satisfies Checked<Board>;
// @ts-expect-error stepping through a list needs []
export const e9 = { replace: ["board.tasks.title"] } satisfies Checked<Board>;
// @ts-expect-error a typo next to a valid path, in a fresh declaration
export const e10 = { keyBy: { "board.tasks": "id", "board.taks": "id" } } satisfies Checked<Board>;
// @ts-expect-error a no-list state has nothing to key
export const e11 = { keyBy: { nmae: "id" } } satisfies Checked<{ name: string }>;
// @ts-expect-error a key with a dot is not addressable
export const e12 = { keyBy: { "a.b.c": "id" } } satisfies Checked<{
  "a.b": { c: { id: string }[] };
}>;
// @ts-expect-error atomic is opaque
export const e13 = { replace: ["total.cents"] } satisfies Checked<{ total: Money }, Money>;
export const a13 = { replace: ["total"] } satisfies Checked<{ total: Money }, Money>;

// A misspelled sibling of an open field is still caught; below it, any continuation passes.
// @ts-expect-error sibling of an unknown field
export const s1 = { keyBy: { datastes: "id" } } satisfies Checked<{
  data: unknown;
  datasets: { id: string }[];
}>;
// @ts-expect-error sibling of an unknown field, replace
export const s2 = { replace: ["datastes"] } satisfies Checked<{
  data: unknown;
  datasets: { id: string }[];
}>;
export const s3 = {
  keyBy: { data: "id", "data.x": "id", "data[].y": "k" },
  replace: ["data[]"],
} satisfies Checked<{ data: unknown }>;

// Unions offer every variant's lists, and an identity must hold for every possible item.
type Identified = { id: string };
export const u1 = { keyBy: { rows: "id", cards: "id" } } satisfies Checked<
  { kind: "a"; rows: Identified[] } | { kind: "b"; cards: Identified[] }
>;
export const u2 = { keyBy: { "u.rows": "id", "u.cells": "ref" } } satisfies Checked<{
  u: { kind: "a"; rows: Identified[] } | { kind: "b"; cells: { ref: number }[] };
}>;
// @ts-expect-error an identity some array variant lacks
export const u3 = { keyBy: { rows: "id" } } satisfies Checked<{
  rows: { id: string }[] | { slug: string }[];
}>;
// @ts-expect-error an identity some item variant lacks
export const u4 = { keyBy: { rows: "id" } } satisfies Checked<{
  rows: ({ id: string } | { slug: string })[];
}>;
export const u5 = { keyBy: { rows: "id" } } satisfies Checked<{
  rows: ({ id: string; a: 1 } | { id: number; b: 2 })[];
}>;
export const u6 = { keyBy: { rows: "id", "rows[].subs": "k" } } satisfies Checked<{
  rows: ({ id: string; subs: { k: string }[] } | { id: string })[];
}>;
// @ts-expect-error one item variant has an optional id
export const v1 = { keyBy: { rows: "id" } } satisfies Checked<{
  rows: ({ id: string; a: 1 } | { id?: string; b: 2 })[];
}>;
// @ts-expect-error one item variant has a boolean id
export const v2 = { keyBy: { rows: "id" } } satisfies Checked<{
  rows: ({ id: string; a: 1 } | { id: boolean; b: 2 })[];
}>;
// @ts-expect-error root variants declare the same list with different items
export const v3 = { keyBy: { rows: "id" } } satisfies Checked<
  { kind: "a"; rows: { id: string }[] } | { kind: "b"; rows: { slug: string }[] }
>;
// @ts-expect-error the same under an item
export const v4 = { keyBy: { "xs[].rows": "id" } } satisfies Checked<{
  xs: ({ rows: { id: string }[] } | { rows: { slug: string }[] })[];
}>;

// Open records, numeric names and dictionaries.
export const r1 = { keyBy: { rows: "id" } } satisfies Checked<{
  rows: { id: string; [k: string]: unknown }[];
}>;
export const r2 = { keyBy: { rows: "0" } } satisfies Checked<{ rows: { 0: string }[] }>;
// @ts-expect-error reserved identity name
export const r3 = { keyBy: { rows: "constructor" } } satisfies Checked<{
  rows: { constructor: string; id: string }[];
}>;
// @ts-expect-error unaddressable identity name
export const r4 = { keyBy: { rows: "id.x" } } satisfies Checked<{
  rows: { "id.x": string; id: string }[];
}>;
// @ts-expect-error a dictionary entry is not addressable in a checked declaration
export const r5 = { keyBy: { "byId.k1.rows": "id" } } satisfies Checked<{
  byId: Record<string, { rows: { id: number }[] }>;
}>;
export const r6 = { keyBy: { "0.rows": "id" } } satisfies Checked<{
  0: { rows: { id: string }[] };
}>;
// @ts-expect-error a template index signature is not a required identity
export const r7 = { keyBy: { rows: "code_missing" } } satisfies Checked<{
  rows: { [k: `code_${string}`]: number }[];
}>;
// @ts-expect-error an empty field name is not addressable
export const z1 = { keyBy: { rows: "id" } } satisfies Checked<{ "": { rows: { id: string }[] } }>;
// @ts-expect-error an empty identity name is not addressable
export const z2 = { keyBy: { rows: "" } } satisfies Checked<{ rows: { "": string; id: string }[] }>;
// @ts-expect-error a numeric key with a dot is not addressable
export const n1 = { keyBy: { "1.5": "id" } } satisfies Checked<{ 1.5: { id: number }[] }>;
// @ts-expect-error a numeric identity with a dot is not addressable
export const n2 = { keyBy: { rows: "1.5" } } satisfies Checked<{ rows: { 1.5: number }[] }>;
// @ts-expect-error variants spell one key two ways and disagree on the identity
export const n3 = { keyBy: { "0": "id" } } satisfies Checked<
  { 0: { id: number }[] } | { "0": { slug: string }[] }
>;
export const n4 = { keyBy: { "0.rows": "id", rows: "0" } } satisfies Checked<{
  0: { rows: { id: string }[] };
  rows: { 0: string }[];
}>;
// @ts-expect-error nor is a numeric dictionary entry
export const n5 = { keyBy: { "byId.7.rows": "id" } } satisfies Checked<{
  byId: Record<number, { rows: { id: number }[] }>;
}>;

// Keys are compared by runtime spelling, so variants that agree on `0` and `"0"` pass.
export const n6 = { keyBy: { rows: "0" } } satisfies Checked<{
  rows: ({ 0: string; tag: "a" } | { "0": string; tag: "b" })[];
}>;
export const n7 = { keyBy: { "0": "id" } } satisfies Checked<
  { 0: { id: number }[] } | { "0": { id: string }[] }
>;
// An `any` identity counts as `string | number`.
export const anyIdentity = { keyBy: { rows: "id" } } satisfies Checked<{ rows: { id: any }[] }>;

// Dictionary entries are not addressable, nor is a named field a dictionary key also matches.
type Dictionaries = {
  byId: Record<string, { rows: { id: string }[] }> | { fixed: { rows: { slug: string }[] } };
};
// @ts-expect-error fixed shares its position with the string index
export const d1 = { keyBy: { "byId.fixed.rows": "slug" } } satisfies Checked<Dictionaries>;
// @ts-expect-error template dictionary entries are not addressable
export const d6 = { keyBy: { "m.axb.rows": "id" } } satisfies Checked<{
  m:
    | { [k: `a${string}`]: { rows: { id: string }[] } }
    | { [k: `${string}b`]: { rows: { slug: string }[] } };
}>;
// A template key matches dots, so it must not open a named sibling it does not cover.
type Entries = Record<`${string}_entry`, unknown>;
// @ts-expect-error a typo under a named sibling of a template-keyed dictionary
export const d7 = { keyBy: { "data.order.itmes_entry": "id" } } satisfies Checked<{
  data: Entries & { order: { items_entry: { id: string }[] } };
}>;
export const d8 = { keyBy: { "data.order.items_entry": "id" } } satisfies Checked<{
  data: Entries & { order: { items_entry: { id: string }[] } };
}>;
// The dictionary field itself stays addressable.
export const d9 = { replace: ["m", "s"] } satisfies Checked<{
  m: Record<number, { rows: { id: string }[] }>;
  s: Record<string, unknown>;
}>;
// @ts-expect-error the path to a dictionary is still checked
export const d2 = { keyBy: { "byid.k.rows": "id" } } satisfies Checked<Dictionaries>;
declare const brand: unique symbol;
type SlugRows = { rows: { slug: string }[] };
// @ts-expect-error a symbol field does not stand in for a missing identity
export const d3 = { keyBy: { rows: "id" } } satisfies Checked<SlugRows & { [brand]?: unknown }>;
// @ts-expect-error a numeric dictionary does not absorb "fixed", so it stays checked
export const d4 = { keyBy: { "m.fixed.rows": "id" } } satisfies Checked<{
  m: Record<number, unknown> | { fixed: SlugRows };
}>;
// @ts-expect-error nor does it hold a missing field
export const d5 = { replace: ["m.fixed.missing"] } satisfies Checked<{
  m: Record<number, unknown> | { fixed: SlugRows };
}>;

// The items of an open list are open, but the list itself is still a list.
// @ts-expect-error rows is a list, so rows.parts names nothing
export const o1 = { keyBy: { "rows.parts": "id" } } satisfies Checked<{ rows: unknown[] }>;
// @ts-expect-error a keyBy path cannot end in []
export const o2 = { keyBy: { "rows[]": "id" } } satisfies Checked<{ rows: unknown[] }>;
export const o3 = {
  keyBy: { rows: "anything", "rows[].parts": "id" },
  replace: ["rows[]", "rows[].x.y"],
} satisfies Checked<{ rows: unknown[] }>;
export const o4 = { keyBy: { rows: "k", "rows[].a.b": "c" } } satisfies Checked<{ rows: any[] }>;

// A repeated type is open below its first visit, so recursion past it passes.
interface Graph {
  id: string;
  label: string;
  c1: Graph[];
  c2: Graph[];
  c3: Graph[];
}
export const rec1 = {
  keyBy: {
    "root.c1": "id",
    "root.c1[].c2": "id",
    "root.c1[].c2[].c3": "id",
    "root.c1[].c2[].c3[].c1[].c2": "id",
  },
  replace: ["root.c1[].c2[]"],
} satisfies Checked<{ root: Graph }>;
// @ts-expect-error first-level typo in recursive type
export const rec2 = { keyBy: { "root.c7": "id" } } satisfies Checked<{ root: Graph }>;
interface Tree {
  id: string;
  children: Tree[];
}
// @ts-expect-error the first level is checked
export const t1 = { keyBy: { chlidren: "id" } } satisfies Checked<Tree>;
export const t2 = {
  keyBy: { children: "id", "children[].chlidren": "id" },
} satisfies Checked<Tree>;

// Untyped and `any` states, and plain MergeOptions, stay unchecked.
createMerger({ keyBy: { "any.thing": "id" }, replace: ["x.y"] });
export const anyState = { keyBy: { "any.thing": "id" } } satisfies Checked<any>;
export const loose = { keyBy: { "any.thing": "id" } } satisfies MergeOptions;

// The boundary: a value not declared with satisfies is not checked for extra keys.
const unchecked = { keyBy: { "board.tasks": "id", "board.taks": "id" } } as const;
createMerger<Board>(unchecked);

// A declared checked value forwards to both factories, template patterns included.
type OpenState = { rows: { id: string }[]; meta: unknown };
type Dictionary = { byId: Record<string, { rows: { id: number }[] }> };
type OpenList = { rows: unknown[] };
declare const openOptions: CheckedMergeOptions<OpenState>;
declare const treeOptions: CheckedMergeOptions<Tree>;
declare const dictionaryOptions: CheckedMergeOptions<Dictionary>;
declare const dictionariesOptions: CheckedMergeOptions<Dictionaries>;
declare const openListOptions: CheckedMergeOptions<OpenList>;
createMerger<OpenState>(openOptions);
createDiffer<OpenState>(openOptions);
createMerger<Tree>(treeOptions);
createDiffer<Tree>(treeOptions);
createMerger<Dictionary>(dictionaryOptions);
createDiffer<Dictionary>(dictionaryOptions);
createMerger<Dictionaries>(dictionariesOptions);
createDiffer<Dictionaries>(dictionariesOptions);
createMerger<OpenList>(openListOptions);
createDiffer<OpenList>(openListOptions);
export function wrap<T>(options: CheckedMergeOptions<T>) {
  createDiffer<T>(options);
  return createMerger<T>(options);
}

// MergeOptions stays an interface, so it is not a Record<string, unknown>.
declare function select(options: Record<string, unknown>): "dict";
declare function select(options: object): "object";
export const selected: "object" = select(widened);

// check:types reports declaration diagnostics because tsconfig.json sets
// `declaration`, so these fail if a private helper's name leaks.
interface EmitState {
  rows: { id: string }[];
}
export function forwardOptions(options?: MergeOptions) {
  return options;
}
export function forwardChecked(options?: CheckedMergeOptions<EmitState>) {
  return options;
}
export const inferredChecked = { keyBy: { rows: "id" } } satisfies CheckedMergeOptions<EmitState>;
export const inferredLoose = { keyBy: { rows: "id" } } satisfies MergeOptions;
