import {
  createDiffer,
  createMerger,
  DELETE,
  type Delta,
  type Differ,
  type MergeOptions,
  type Merger,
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

const keyed = { keyBy: { items: "id" } } as const;
export const valid: Delta<Shape, typeof keyed> = {
  required: undefined,
  requiredUndefined: undefined,
  optional: DELETE,
  nested: { optional: DELETE },
  items: [
    { id: "a", note: DELETE },
    { id: "b", $delete: true },
    { id: "c", $delete: undefined },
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

// A record that declares an operator name belongs under `replace`, where it is
// sent whole. Elsewhere the name is an operator, so the field is left out.
type Flagged = { blob: { $delete: boolean; value: string } };
type BlobSwap = { replace: ["blob"] };
export const flaggedWhole: Delta<Flagged, BlobSwap> = { blob: { $delete: true, value: "x" } };
export const flaggedPartial: Delta<Flagged> = { blob: { value: "x" } };
export const flaggedMerged: Delta<Flagged> = {
  // @ts-expect-error the merge throws on a field named $delete
  blob: { $delete: true, value: "x" },
};
export const flaggedDelete: Delta<Flagged> = {
  // @ts-expect-error the required record cannot be deleted
  blob: DELETE,
};
type Listed = { blob: { $all: boolean; value: string } };
export const listedWhole: Delta<Listed, BlobSwap> = { blob: { $all: true, value: "x" } };
export const listedUnmarked: Delta<Listed> = { blob: { value: "x" } };
export const listedPartial: Delta<Listed, BlobSwap> = {
  // @ts-expect-error under `replace` a partial record would drop its siblings
  blob: { $all: true },
};
type OpenListed = { blob: Record<string, unknown> & { $all?: boolean } };
export const openListedWhole: Delta<OpenListed, BlobSwap> = { blob: { $all: true, value: "x" } };
export const openListedDelete: Delta<OpenListed> = {
  // @ts-expect-error declaring `$all` does not open a required dictionary to DELETE
  blob: DELETE,
};
type MarkedRow = { id: string; $delete?: boolean };
export const markedEntry: Delta<{ rows: MarkedRow[] }, { keyBy: { rows: "id" } }> = {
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
export const listOrDictionaryAll: Delta<Rows, { keyBy: { rows: "id" } }> = {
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

export const atomicDelta: Delta<{ model: Model }, {}, Model> = { model: new Model(2) };

export const partialAtomicDelta: Delta<{ model: Model }, {}, Model> = {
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

export const atomicSubclassErrorDelta: Delta<{ error: HttpError }, {}, HttpError> = {
  // @ts-expect-error atomic errors must be supplied whole
  error: { status: 404 },
};

declare const shape: Shape;

const keyedMerge = createMerger<Shape>().with(keyed);
keyedMerge(shape, {
  items: { $all: ["a", { id: "b", value: 2 }, { id: "c", $delete: undefined }] },
});
keyedMerge(shape, valid);

const tombstone = { id: "a", $delete: true as const };
keyedMerge(shape, { items: [tombstone] });
// @ts-expect-error a complete list removes by omission, so it rejects a tombstone entry
keyedMerge(shape, { items: { $all: [tombstone] } });
// @ts-expect-error a patch names the item it changes
keyedMerge(shape, { items: [{ value: 2 }] });
// @ts-expect-error a tombstone carries nothing but the identity
keyedMerge(shape, { items: [{ id: "a", $delete: true, value: 2 }] });
// @ts-expect-error a bare identity has the identity field's type
keyedMerge(shape, { items: { $all: [1] } });

// An unkeyed list and a `replace` path take whole values and no operator.
const swapMerge = createMerger<Shape>().with({ replace: ["nested"] });
swapMerge(shape, { nested: { required: 1 }, items: [{ id: "a", value: 1 }] });
// @ts-expect-error a partial record would drop its siblings
swapMerge(shape, { nested: { optional: 1 } });
// @ts-expect-error a partial item would become the item
swapMerge(shape, { items: [{ id: "a" }] });
// @ts-expect-error a tombstone would become an item
swapMerge(shape, { items: [{ id: "a", $delete: true }] });
// @ts-expect-error a complete list would become the list
swapMerge(shape, { items: { $all: ["a"] } });

// A required dictionary would take DELETE as an entry, yet the merge removes it.
declare const flagged: { flags: Record<string, boolean>; codes?: Record<number, string> };
const flagSwap = createMerger<typeof flagged>().with({ replace: ["flags", "codes"] });
flagSwap(flagged, { flags: flagged.flags, codes: DELETE });
flagSwap(flagged, { flags: { active: true }, codes: { 1: "a" } });
// @ts-expect-error a required dictionary cannot be deleted
flagSwap(flagged, { flags: DELETE });
// @ts-expect-error nor under options that may replace it
createMerger<typeof flagged>().with({} as MergeOptions)(flagged, { flags: DELETE });

// Beside anything else the marker is data to a swap and an error to the fold.
type Swappable = {
  swapped?: { x: number; y: number };
  rows?: { id: string }[];
  model?: Model;
  error?: Error;
};
const swappableMerge = createMerger<Swappable, Model>().with({
  replace: ["swapped"],
  keyBy: { rows: "id" },
});
swappableMerge({}, { swapped: DELETE, rows: DELETE, model: DELETE, error: DELETE });
// TypeScript reports an extra field on a fresh literal alone, so a declared one is refused by name.
const mixedSwap = { $delete: true, x: 1 } as const;
// @ts-expect-error a partial value would be stored, marker included
swappableMerge({}, { swapped: mixedSwap });
const mixedList = { $delete: true, $all: [] } as const;
// @ts-expect-error a complete list carries no marker
swappableMerge({}, { rows: mixedList });
const mixedModel = { $delete: true, value: 1, read: () => 1 } as const;
// @ts-expect-error nor does an atomic value
swappableMerge({}, { model: mixedModel });
const mixedError = { $delete: true, name: "Error", message: "failed" } as const;
// @ts-expect-error a whole error carries no marker
swappableMerge({}, { error: mixedError });
const decodedDelete = { $delete: true } as const;
swappableMerge({}, { swapped: decodedDelete, rows: { $delete: true, $all: undefined } });
// A delete inherits what a class may declare.
createMerger<{ at?: Date; price?: { toString(): string } }>()({}, { at: DELETE, price: DELETE });
// A swapped type without known fields still takes any value it allows.
declare const open: { meta: object; payload: {}; raw: unknown; loose: any };
createMerger<typeof open>().with({ replace: ["meta", "payload", "raw", "loose"] })(open, {
  meta: { name: "a" },
  payload: "ok",
  raw: 1,
  loose: { $delete: true, x: 1 },
});
createMerger<typeof open>().with({} as MergeOptions)(open, { meta: { name: "a" }, payload: "ok" });

// A policy reaches the one list it names, at any depth.
interface Nested {
  root: { id: string; tag: string; at: { x: number; y: number }; kids: Nested["root"][] };
}
const nestedMerge = createMerger<Nested>().with({
  keyBy: { "root.kids": "id", "root.kids[].kids": "id" },
  replace: ["root.kids[].at"],
});
declare const nested: Nested;
nestedMerge(nested, {
  root: { at: { x: 1 }, kids: [{ id: "a", kids: [{ id: "b", $delete: true }] }] },
});
// @ts-expect-error the root's own `at` merges, but an item's is swapped
nestedMerge(nested, { root: { kids: [{ id: "a", at: { x: 1 } }] } });
nestedMerge(nested, {
  // @ts-expect-error the third level is not keyed
  root: { kids: [{ id: "a", kids: [{ id: "b", kids: [{ id: "c", $delete: true }] }] }] },
});

// A matched item under `replace` is sent whole, yet still removed by a tombstone.
const itemSwap = createMerger<Shape>().with({ keyBy: { items: "id" }, replace: ["items[]"] });
itemSwap(shape, { items: [{ id: "a", value: 1 }, tombstone] });
// @ts-expect-error a partial swap would drop the item's other fields
itemSwap(shape, { items: [{ id: "a", note: "x" }] });

// A delta patches one variant, and a union that switches variants belongs under
// `replace`, which takes the new variant whole.
type Result = { ok: true; value: string } | { ok: false; error: string };
type Job = { id: string; title: string } & (
  | { status: "open" }
  | { status: "done"; at: { day: number; hour: number } }
);
declare const result: Result;
const resultMerge = createMerger<Result>();
resultMerge(result, { error: "y" });
resultMerge(result, { ok: false, error: "y" });
// @ts-expect-error a variant takes no field of another
resultMerge(result, { ok: false, value: "x" });
// @ts-expect-error nor does it lose its own
resultMerge(result, { value: DELETE });
const jobMerge = createMerger<{ jobs: Job[] }>().with({ keyBy: { jobs: "id" } });
jobMerge(
  { jobs: [] },
  {
    jobs: [
      { id: "a", title: "x" },
      { id: "b", status: "done", at: { day: 1 } },
      { id: "c", $delete: true },
    ],
  },
);
const jobSwap = createMerger<{ jobs: Job[] }>().with({
  keyBy: { jobs: "id" },
  replace: ["jobs[]"],
});
jobSwap({ jobs: [] }, { jobs: [{ id: "a", title: "x", status: "open" }] });
// @ts-expect-error the new variant's own field is missing
jobSwap({ jobs: [] }, { jobs: [{ id: "a", title: "x", status: "done" }] });

// Dictionaries, tuples, nullable and optional records, and numeric identities.
interface Mixed {
  byId: Record<string, { name: string; age: number }>;
  pair: [number, number];
  frozen: readonly { a: number; b: number }[];
  maybe: { x: number; y: number } | null;
  rows?: { id: number; v: string }[];
}
const mixedMerge = createMerger<Mixed>().with({ keyBy: { rows: "id" } });
declare const mixed: Mixed;
mixedMerge(mixed, {
  byId: { a: { age: 2 }, b: DELETE },
  pair: [1, 2],
  frozen: [{ a: 1, b: 2 }],
  maybe: { x: 1 },
  rows: { $all: [1, { id: 2, v: "x" }] },
});
mixedMerge(mixed, { maybe: null, rows: DELETE });
// @ts-expect-error a tuple is replaced whole
mixedMerge(mixed, { pair: [1] });
// @ts-expect-error a readonly list is still a list of whole items
mixedMerge(mixed, { frozen: [{ a: 1 }] });
// @ts-expect-error identities match without coercion
mixedMerge(mixed, { rows: { $all: ["1"] } });

// The identity of a keyed item survives a numeric name, a nullable item and an
// open record.
const slotMerge = createMerger<{ rows: { 0: string; v: number }[] }>().with({
  keyBy: { rows: "0" },
});
// @ts-expect-error the item has no identity
slotMerge({ rows: [] }, { rows: [{ v: 2 }] });
const holedMerge = createMerger<{ rows: ({ id: string } | null)[] }>().with({
  keyBy: { rows: "id" },
});
holedMerge({ rows: [] }, { rows: { $all: ["a"] } });
// @ts-expect-error nor does the tombstone
holedMerge({ rows: [] }, { rows: [{ $delete: true }] });
createMerger<{ rows: { id: string; [k: string]: unknown }[] }>().with({ keyBy: { rows: "id" } })(
  { rows: [] },
  { rows: [{ id: "a", $delete: true }] },
);
createMerger<{ rows: [{ code: string }] | { id: string }[] }>().with(
  // @ts-expect-error every list the field may hold needs the identity
  { keyBy: { rows: "id" } },
);
type Slotted = { rows: ({ 0: string; k: "a" } | { "0": string; k: "b" })[] };
const slottedMerge = createMerger<Slotted>().with({ keyBy: { rows: "0" } });
slottedMerge({ rows: [] }, { rows: [{ 0: "a", $delete: true }] });
slottedMerge({ rows: [] }, { rows: { $all: ["a"] } });
// @ts-expect-error a tombstone names its item under either spelling
slottedMerge({ rows: [] }, { rows: [{ $delete: true }] });

// A policy that names one dictionary entry leaves the type unable to tell
// entries apart, so each is sent whole, which is right under either rule.
const entryMerge = createMerger<Mixed>().with({ replace: ["byId.a"] });
entryMerge(mixed, { byId: { a: { name: "x", age: 1 }, b: DELETE } });
// @ts-expect-error this could be the replaced entry
entryMerge(mixed, { byId: { b: { age: 1 } } });

// Options without a literal type could replace any path, so every field is sent
// whole: right whatever the options turn out to hold.
declare const widened: MergeOptions;
const widenedMerge = createMerger<Shape>().with(widened);
widenedMerge(shape, { optional: DELETE, nested: { required: 1 }, items: [{ id: "a", value: 1 }] });
// @ts-expect-error `nested` may be replaced
widenedMerge(shape, { nested: { optional: 1 } });
// @ts-expect-error `items` may not be keyed
widenedMerge(shape, { items: { $all: ["a"] } });
createMerger<Shape>().with({ ...widened, replace: [] })(shape, { nested: { optional: 1 } });
declare const maybeKeyed: { readonly keyBy: { readonly items: "id" } } | {};
// @ts-expect-error nor may a policy that only some options hold be counted on
createMerger<Shape>().with(maybeKeyed)(shape, { items: [tombstone] });
// An optional option is that one or none, so what holds for both is let through.
declare const optionalKey: { readonly keyBy?: { readonly items: "id" } };
createMerger<Shape>().with(optionalKey)(shape, { items: [{ id: "a", value: 1 }] });
// @ts-expect-error `items` may not be keyed
createMerger<Shape>().with(optionalKey)(shape, { items: [tombstone] });
declare const optionalSwap: { readonly replace?: readonly ["nested"] };
createMerger<Shape>().with(optionalSwap)(shape, { optional: DELETE, nested: { required: 1 } });
// @ts-expect-error `nested` may be replaced
createMerger<Shape>().with(optionalSwap)(shape, { nested: { optional: 1 } });
declare const otherSwap: { readonly replace?: readonly ["items"] };
createMerger<Shape>().with(otherSwap)(shape, { nested: { optional: 1 } });
declare const optionalTypo: { readonly keyBy?: { readonly items: "idd" } };
// @ts-expect-error its paths are checked like any other
createMerger<Shape>().with(optionalTypo);
declare const optionalSwapTypo: { readonly replace?: readonly ["nestde"] };
// @ts-expect-error for `replace` as well
createMerger<Shape>().with(optionalSwapTypo);
// Each member of a union of options is checked, however valid another is.
declare const eitherPolicy: { keyBy: { items: "id" } } | { replace: ["items"] } | {};
createMerger<Shape>().with(eitherPolicy);
declare const eitherPath: { keyBy: { items: "id" } } | { keyBy: { items: "id"; itmes: "id" } };
// @ts-expect-error a list that is not there
createMerger<Shape>().with(eitherPath);
type Lists = { 0: { id: string }[]; b: { id: string }[] };
declare const eitherIdentity: { keyBy: { b: "id" } } | { keyBy: { b: "id"; 0: "idd" } };
// @ts-expect-error an identity that its items lack
createMerger<Lists>().with(eitherIdentity);
declare const eitherList: { keyBy: { b: "id" } } | { keyBy: { b: "id"; 0: "id" } };
createMerger<Lists>().with(eitherList);
declare const eitherOption: { keyBy: { items: "id" } } | { keyBy: { items: "id" }; replce: [] };
// @ts-expect-error an option that does not exist
createMerger<Shape>().with(eitherOption);
declare const either: "id" | "slug";
createMerger<{ rows: { id: string; slug: string }[] }>().with({ keyBy: { rows: either } })(
  { rows: [] },
  // @ts-expect-error nor an identity that could be another
  { rows: { $all: ["a"] } },
);
// @ts-expect-error a later spread may name another identity
createMerger<Shape>().with({ keyBy: { items: "id" }, ...widened })(shape, { items: [tombstone] });
export function optional(options?: typeof keyed) {
  // @ts-expect-error a missing policy is not the one its type names
  return createMerger<Shape>().with(options);
}
// @ts-expect-error nor is an empty one
createMerger<Shape>().with<typeof keyed>({});
// @ts-expect-error nor another path
createMerger<Shape>().with<{ replace: ["items"] }>({ replace: ["nested"] });
// @ts-expect-error a misspelled option is refused next to a valid one
createMerger<Shape>().with({ keyBy: { items: "id" }, replce: ["nested"] });
const undeclared = { keyBy: { items: "id" } };
// @ts-expect-error a shared declaration needs `as const` to keep its identities
createMerger<Shape>().with(undeclared);
// @ts-expect-error options never go to the factory itself
createMerger<Shape>(keyed);
// @ts-expect-error nor does an atomic type stand where the options do
export type OldOrder = Delta<Shape, Model>;
export function fallback(options?: typeof keyed) {
  // @ts-expect-error the fallback alone would be the inferred policy
  return createMerger<Shape>().with(options ?? {});
}
export function forward(options: MergeOptions = {}) {
  return createMerger<Shape>().with(options);
}

// An annotation cannot hide a policy, though `{}` and `MergeOptions` are
// assignable to each other, and only a literal policy is assignable to itself.
export const annotated: Merger<Shape, typeof keyed> = keyedMerge;
export const handWritten: Merger<Shape> = (base) => base;
// @ts-expect-error the options may hold a policy
export const hidesWide: Merger<Shape> = widenedMerge;
// @ts-expect-error so may one of the two
export const hidesMaybe: Merger<Shape> = createMerger<Shape>().with(maybeKeyed);
declare const someKeys: { readonly keyBy: Readonly<Record<string, string>> };
// @ts-expect-error nor is a record of unknown paths an empty one
export const hidesPaths: Merger<Shape, { keyBy: {} }> = createMerger<Shape>().with(someKeys);
// @ts-expect-error the same for a differ
export const hidesDiffer: Differ<Shape> = createDiffer<Shape>().with(widened);
// @ts-expect-error an option the type only allows is not one it lacks
export const hidesOptional: Merger<Shape, typeof keyed> = createMerger<Shape>().with(
  {} as typeof keyed & { readonly replace?: readonly string[] },
);

// A generic wrapper takes the merger, or options it does not know.
export function store<T, O extends MergeOptions>(merge: Merger<T, O>, initial: T) {
  let state = initial;
  return (delta: Delta<T, O>): T => (state = merge(state, delta));
}
store(keyedMerge, shape)({ items: [tombstone] });
export function patch<T>(options: MergeOptions, state: T, delta: Delta<T, MergeOptions>): T {
  return createMerger<T>().with(options)(state, delta);
}
export function roundTrip<T>(options: { keyBy: Record<string, string> }, base: T, next: T): T {
  return createMerger<T>().with(options)(base, createDiffer<T>().with(options)(base, next));
}

createMerger<{ tags: string[]; models: Model[] }, Model>().with({
  // @ts-expect-error neither primitives nor atomic values can be keyed
  keyBy: { tags: "id", models: "value" },
});

// What a differ returns goes to a merger with the same policy and nowhere else.
const keyedDiff = createDiffer<Shape>().with(keyed);
const generated = keyedDiff(shape, shape);
keyedMerge(shape, generated);
createMerger<Shape>().with({ keyBy: { items: "id" } })(shape, generated);
swapMerge(shape, createDiffer<Shape>().with({ replace: ["nested"] })(shape, shape));
widenedMerge(shape, createDiffer<Shape>().with(widened)(shape, shape));
// @ts-expect-error a merger with another policy would read it differently
swapMerge(shape, generated);
// @ts-expect-error nor does a merger that knows less of the policy take it
widenedMerge(shape, generated);
const plainGenerated = createDiffer<Shape>()(shape, shape);
// @ts-expect-error no policy is not an unknown policy
widenedMerge(shape, plainGenerated);
// @ts-expect-error it is not a hand-written delta, whose fields could be read
export const readable: Delta<Shape, typeof keyed> = generated;
// The differ's own type members do not collide with a state's fields.
declare const named: { state: { x: number; y: number }; "~state": number };
const namedDiff = createDiffer<typeof named>()(named, named);
createMerger<typeof named>()(named, namedDiff);
const switched = createDiffer<Result>()(result, result);
// @ts-expect-error a field may hold a delete, so none is readable as its own type
export const unread: string | undefined = switched.value;
export function forwardDiffer(options: MergeOptions = {}) {
  return createDiffer<Shape>().with(options);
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
declare const board: Board;

// A configuration `with` accepts, admitting complete lists.
const checked = {
  keyBy: {
    "board.tasks": "id",
    "board.tasks[].subtasks": "key",
    "board.columns": "slug",
    "board.maybe": "id",
  },
  replace: ["board.meta", "board.tasks[].tags", "board.columns[]"],
} as const;
createDiffer<Board>().with(checked);
createMerger<Board>().with(checked)(board, { board: { tasks: { $all: ["a"] } } });

createMerger<Board>().with(
  // @ts-expect-error keyBy typo
  { keyBy: { "board.taks": "id" } },
);
createMerger<Board>().with(
  // @ts-expect-error identity typo
  { keyBy: { "board.tasks": "idd" } },
);
createMerger<Board>().with(
  // @ts-expect-error identity must be string|number
  { keyBy: { "board.tasks[].subtasks": "done" } },
);
createMerger<Board>().with(
  // @ts-expect-error identity must be required
  { keyBy: { "board.tasks": "label" } },
);
createMerger<Board>().with(
  // @ts-expect-error primitives cannot be keyed
  { keyBy: { "board.tasks[].tags": "length" } },
);
createMerger<Board>().with(
  // @ts-expect-error [] only after object arrays
  { replace: ["board.name[]"] },
);
createMerger<Board>().with(
  // @ts-expect-error replace typo
  { replace: ["board.tasks[].tagz"] },
);
createMerger<Board>().with(
  // @ts-expect-error no path into a Date
  { replace: ["board.tasks[].due.getTime"] },
);
createMerger<Board>().with(
  // @ts-expect-error stepping through a list needs []
  { replace: ["board.tasks.title"] },
);
createMerger<{ "a.b": { id: string }[] }>().with(
  // @ts-expect-error a field name with a dot is not addressable, as a list either
  { replace: ["a.b[]"] },
);
createMerger<{
  "a.b": { c: { id: string }[] };
}>().with(
  // @ts-expect-error a key with a dot is not addressable
  { keyBy: { "a.b.c": "id" } },
);
createMerger<{ total: Money }, Money>().with(
  // @ts-expect-error atomic is opaque
  { replace: ["total.cents"] },
);
createMerger<{ total: Money }, Money>().with({ replace: ["total"] });

// A misspelled sibling of an open field is still caught; below it, any continuation passes.
createMerger<{
  data: unknown;
  datasets: { id: string }[];
}>().with(
  // @ts-expect-error sibling of an unknown field
  { keyBy: { datastes: "id" } },
);
createMerger<{ data: unknown }>().with({
  keyBy: { data: "id", "data.x": "id", "data[].y": "k" },
  replace: ["data[]"],
});

// Unions offer every variant's lists, and an identity must hold for every possible item.
type Identified = { id: string };
createMerger<{ kind: "a"; rows: Identified[] } | { kind: "b"; cards: Identified[] }>().with({
  keyBy: { rows: "id", cards: "id" },
});
createMerger<{
  u: { kind: "a"; rows: Identified[] } | { kind: "b"; cells: { ref: number }[] };
}>().with({ keyBy: { "u.rows": "id", "u.cells": "ref" } });
createMerger<{
  rows: { id: string }[] | { slug: string }[];
}>().with(
  // @ts-expect-error an identity some array variant lacks
  { keyBy: { rows: "id" } },
);
createMerger<{
  rows: ({ id: string } | { slug: string })[];
}>().with(
  // @ts-expect-error an identity some item variant lacks
  { keyBy: { rows: "id" } },
);
createMerger<{
  rows: ({ id: string; a: 1 } | { id: number; b: 2 })[];
}>().with({ keyBy: { rows: "id" } });
createMerger<{
  rows: ({ id: string; subs: { k: string }[] } | { id: string })[];
}>().with({ keyBy: { rows: "id", "rows[].subs": "k" } });
createMerger<{
  rows: ({ id: string; a: 1 } | { id?: string; b: 2 })[];
}>().with(
  // @ts-expect-error one item variant has an optional id
  { keyBy: { rows: "id" } },
);
createMerger<{
  rows: ({ id: string; a: 1 } | { id: boolean; b: 2 })[];
}>().with(
  // @ts-expect-error one item variant has a boolean id
  { keyBy: { rows: "id" } },
);
createMerger<
  { kind: "a"; rows: { id: string }[] } | { kind: "b"; rows: { slug: string }[] }
>().with(
  // @ts-expect-error root variants declare the same list with different items
  { keyBy: { rows: "id" } },
);
createMerger<{
  xs: ({ rows: { id: string }[] } | { rows: { slug: string }[] })[];
}>().with(
  // @ts-expect-error the same under an item
  { keyBy: { "xs[].rows": "id" } },
);

// Numeric names, reserved names and dictionaries.
createMerger<{ 0: { id: string }[] }>().with({ keyBy: { 0: "id" } })(
  { 0: [] },
  { 0: [{ id: "a", $delete: true }] },
);
createMerger<{
  rows: { constructor: string; id: string }[];
}>().with(
  // @ts-expect-error reserved identity name
  { keyBy: { rows: "constructor" } },
);
createMerger<{
  rows: { "id.x": string; id: string }[];
}>().with(
  // @ts-expect-error unaddressable identity name
  { keyBy: { rows: "id.x" } },
);
createMerger<{
  byId: Record<string, { rows: { id: number }[] }>;
}>().with({ keyBy: { "byId.k1.rows": "id" } });
createMerger<{
  rows: { [k: `code_${string}`]: number }[];
}>().with(
  // @ts-expect-error a template index signature is not a required identity
  { keyBy: { rows: "code_missing" } },
);
createMerger<{ "": { rows: { id: string }[] } }>().with(
  // @ts-expect-error an empty field name is not addressable
  { keyBy: { rows: "id" } },
);
createMerger<{ rows: { "": string; id: string }[] }>().with(
  // @ts-expect-error an empty identity name is not addressable
  { keyBy: { rows: "" } },
);
createMerger<{ 1.5: { id: number }[] }>().with(
  // @ts-expect-error a numeric key with a dot is not addressable
  { keyBy: { "1.5": "id" } },
);
createMerger<{ rows: { 1.5: number }[] }>().with(
  // @ts-expect-error a numeric identity with a dot is not addressable
  { keyBy: { rows: "1.5" } },
);
createMerger<{ 0: { id: number }[] } | { "0": { slug: string }[] }>().with(
  // @ts-expect-error variants spell one key two ways and disagree on the identity
  { keyBy: { "0": "id" } },
);
createMerger<{
  0: { rows: { id: string }[] };
  rows: { 0: string }[];
}>().with({ keyBy: { "0.rows": "id", rows: "0" } });
createMerger<{
  byId: Record<number, { rows: { id: number }[] }>;
}>().with({ keyBy: { "byId.7.rows": "id" } });

// Keys are compared by runtime spelling, so variants that agree on `0` and `"0"` pass.
createMerger<{ 0: { id: number }[] } | { "0": { id: string }[] }>().with({ keyBy: { "0": "id" } });
// An `any` identity counts as `string | number`.
createMerger<{ rows: { id: any }[] }>().with({ keyBy: { rows: "id" } });

// An identity holds for every entry its path can reach, a named field included.
type Dictionaries = {
  byId: Record<string, { rows: { id: string }[] }> | { fixed: { rows: { slug: string }[] } };
};
createMerger<Dictionaries>().with(
  // @ts-expect-error fixed shares its position with the string index
  { keyBy: { "byId.fixed.rows": "slug" } },
);
createMerger<{
  m:
    | { [k: `a${string}`]: { rows: { id: string }[] } }
    | { [k: `${string}b`]: { rows: { slug: string }[] } };
}>().with(
  // @ts-expect-error both patterns match the entry and disagree on the identity
  { keyBy: { "m.axb.rows": "id" } },
);
// A template key matches dots, so it must not open a named sibling it does not cover.
type Entries = Record<`${string}_entry`, unknown>;
createMerger<{
  data: Entries & { order: { items_entry: { id: string }[] } };
}>().with(
  // @ts-expect-error a typo under a named sibling of a template-keyed dictionary
  { keyBy: { "data.order.itmes_entry": "id" } },
);
createMerger<{
  data: Entries & { order: { items_entry: { id: string }[] } };
}>().with({ keyBy: { "data.order.items_entry": "id" } });
// An entry is addressable whatever it holds, but only as what it is.
createMerger<{ byId: Record<string, null> }>().with({ replace: ["byId.a"] });
createMerger<{ byId: Record<string, number> }>().with(
  // @ts-expect-error a number holds no field
  { replace: ["byId.a.b"] },
);
createMerger<{ byId: Record<string, { a: 1 }> }>().with(
  // @ts-expect-error the entry is no list
  { replace: ["byId.a[]"] },
);
// The dictionary field itself stays addressable.
createMerger<{
  m: Record<number, { rows: { id: string }[] }>;
  s: Record<string, unknown>;
}>().with({ replace: ["m", "s"] });
createMerger<Dictionaries>().with(
  // @ts-expect-error the path to a dictionary is still checked
  { keyBy: { "byid.k.rows": "id" } },
);
declare const brand: unique symbol;
type SlugRows = { rows: { slug: string }[] };
createMerger<SlugRows & { [brand]?: unknown }>().with(
  // @ts-expect-error a symbol field does not stand in for a missing identity
  { keyBy: { rows: "id" } },
);
createMerger<{
  m: Record<number, unknown> | { fixed: SlugRows };
}>().with(
  // @ts-expect-error a numeric dictionary does not absorb "fixed", so it stays checked
  { keyBy: { "m.fixed.rows": "id" } },
);

// The items of an open list are open, but the list itself is still a list.
createMerger<{ rows: unknown[] }>().with(
  // @ts-expect-error rows is a list, so rows.parts names nothing
  { keyBy: { "rows.parts": "id" } },
);
createMerger<{ rows: unknown[] }>().with(
  // Items of an open list could be lists themselves; `with` rejects it when called.
  { keyBy: { "rows[]": "id" } },
);
createMerger<{ rows: unknown[] }>().with({
  keyBy: { rows: "anything", "rows[].parts": "id" },
  replace: ["rows[]", "rows[].x.y"],
});
createMerger<{ rows: any[] }>().with({ keyBy: { rows: "k", "rows[].a.b": "c" } });

// Only the written path is walked, so recursion is checked at every depth.
interface Graph {
  id: string;
  label: string;
  c1: Graph[];
  c2: Graph[];
  c3: Graph[];
}
createMerger<{ root: Graph }>().with({
  keyBy: {
    "root.c1": "id",
    "root.c1[].c2": "id",
    "root.c1[].c2[].c3": "id",
    "root.c1[].c2[].c3[].c1[].c2": "id",
  },
  replace: ["root.c1[].c2[]"],
});
interface Tree {
  id: string;
  children: Tree[];
}
createMerger<Tree>().with(
  // @ts-expect-error the first level is checked
  { keyBy: { chlidren: "id" } },
);
createMerger<Tree>().with(
  // @ts-expect-error and so is every other
  { keyBy: { children: "id", "children[].chlidren": "id" } },
);

// Untyped and `any` states stay unchecked.
createMerger().with({ keyBy: { "any.thing": "id" }, replace: ["x.y"] });
createMerger<any>().with({ keyBy: { "any.thing": "id" } });

// A shared declaration is checked like an inline one.
const mistyped = { keyBy: { "board.tasks": "id", "board.taks": "id" } } as const;
// @ts-expect-error a typo next to a valid path
createMerger<Board>().with(mistyped);

// `*` is held back for a wildcard, so no path may use it, even where any other name passes.
type Starred = {
  "*": { rows: { id: string }[] };
  byId: Record<string, { rows: { id: string }[] }>;
  open: unknown;
  tagged: { "*": string }[];
};
createMerger<Starred>().with(
  // @ts-expect-error not a declared field
  { replace: ["*"] },
);
createMerger<Starred>().with(
  // @ts-expect-error nor a dictionary entry
  { replace: ["byId.*"] },
);
createMerger<Starred>().with(
  // @ts-expect-error nor a step to a list
  { keyBy: { "byId.*.rows": "id" } },
);
createMerger<Starred>().with(
  // @ts-expect-error nor below an unknown field
  { replace: ["open.*[]"] },
);
declare const oneStarred: "byId.*" | "byId.a";
declare const oneStarredList: readonly ["byId.*"] | readonly ["byId.a"];
createMerger<{ byId: Record<string, null> }>().with(
  // @ts-expect-error nor as one of several paths
  { replace: [oneStarred] },
);
createMerger<{ byId: Record<string, null> }>().with(
  // @ts-expect-error nor in one of several lists
  { replace: oneStarredList },
);
// Part of a name is not reserved, and an identity is a field name rather than a path.
createMerger<Starred>().with({ keyBy: { tagged: "*" }, replace: ["byId.a*"] });
export const starred: Delta<Starred> = { "*": { rows: [] } };
