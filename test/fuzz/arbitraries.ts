import fc from "fast-check";
import { DELETE, DELETE_TOKEN, type MergeOptions } from "../../src/index.js";

type Fields = Record<PropertyKey, unknown>;

function integerFromEnv(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(value)) {
    throw new Error(`${name} must be an integer, received ${JSON.stringify(raw)}`);
  }
  return value;
}

const runs = integerFromEnv("FUZZ_RUNS");
if (runs !== undefined && runs < 1) throw new Error(`FUZZ_RUNS must be positive, received ${runs}`);
const seed = integerFromEnv("FUZZ_SEED");

/**
 * Parameters for every fuzz property. `FUZZ_RUNS` sets the volume of a
 * campaign and `FUZZ_SEED` replays a reported failure at the same volume.
 * Trees stay small so cases collide often; volume comes from runs, not size.
 */
export const fuzz: { readonly numRuns: number; readonly seed?: number } = {
  numRuns: runs ?? 2000,
  ...(seed === undefined ? {} : { seed }),
};

// ---------------------------------------------------------------------------
// Policy

/** Policy toggles over the fixed state positions, valid by construction. */
export interface Policy {
  readonly itemsKeyed: boolean;
  readonly partsKeyed: boolean;
  readonly itemSwap: boolean;
  readonly opaqueReplaced: boolean;
  readonly blobReplaced: boolean;
  readonly wireDeletes: boolean;
}

export const policy: fc.Arbitrary<Policy> = fc
  .record({
    itemsKeyed: fc.boolean(),
    partsKeyed: fc.boolean(),
    itemSwap: fc.boolean(),
    opaqueReplaced: fc.boolean(),
    blobReplaced: fc.boolean(),
    wireDeletes: fc.boolean(),
  })
  .map((toggles) => {
    // Policies below a swapped item are unreachable, so they are dropped
    // rather than generated: config validation has its own tests.
    const itemsFolded = toggles.itemsKeyed && !toggles.itemSwap;
    return {
      itemsKeyed: toggles.itemsKeyed,
      itemSwap: toggles.itemsKeyed && toggles.itemSwap,
      partsKeyed: itemsFolded && toggles.partsKeyed,
      opaqueReplaced: itemsFolded && toggles.opaqueReplaced,
      blobReplaced: toggles.blobReplaced,
      wireDeletes: toggles.wireDeletes,
    };
  });

export function mergeOptions(policy: Policy): MergeOptions {
  const keyBy: Record<string, string> = {};
  const replace: string[] = [];
  if (policy.itemsKeyed) keyBy.items = "id";
  if (policy.partsKeyed) keyBy["items[].parts"] = "sku";
  if (policy.itemSwap) replace.push("items[]");
  if (policy.opaqueReplaced) replace.push("items[].opaque");
  if (policy.blobReplaced) replace.push("blob");
  return { keyBy, replace, wireDeletes: policy.wireDeletes };
}

// ---------------------------------------------------------------------------
// Traps and freezing

const UNSAFE_KEYS = ["__proto__", "constructor", "prototype"];
let armed = false;

/** Runs a fold with traps armed, so only reads made by the fold fail. */
export function armedRun<T>(fn: () => T): T {
  armed = true;
  try {
    return fn();
  } finally {
    armed = false;
  }
}

// An own enumerable getter, so every key enumeration still sees the field. It
// stays inert outside a fold so JSON encoding and failure reports can read it.
function trap(record: Fields, key: string): void {
  Object.defineProperty(record, key, {
    enumerable: true,
    configurable: true,
    get() {
      if (armed) throw new Error(`the fold read the unsafe key ${key}`);
      return "trap";
    },
  });
}

// An own data field, as `JSON.parse` creates for an unsafe name.
function unsafeData(record: Fields, key: string): void {
  Object.defineProperty(record, key, {
    value: { polluted: true },
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Freezes every object reachable through own data properties, symbol keys
 * included, so any write the fold makes throws. Getters are never called.
 */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && "value" in descriptor) deepFreeze(descriptor.value);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Values

const SYMBOL_KEY = Symbol("field");

class Opaque {
  constructor(readonly value: number) {}
}

const atomic = fc.constantFrom<unknown>(new Opaque(1), new Date(0));
const memoryScalar = fc.oneof(
  fc.integer({ min: -2, max: 2 }),
  fc.constantFrom<unknown>(-0, Number.NaN, Infinity, null, true, false, "", "x", DELETE_TOKEN),
);
const jsonScalar = fc.oneof(
  fc.integer({ min: -2, max: 2 }),
  fc.constantFrom<unknown>(null, true, false, "", "x", DELETE_TOKEN),
);
const depth = { depthSize: "small", maxDepth: 3, withCrossShrink: true } as const;

/**
 * A small identity alphabet so deltas collide with base items. The wire token
 * is rarer, since it is not an identity under `wireDeletes`.
 */
function identity(withToken: boolean): fc.Arbitrary<unknown> {
  const common = fc.constantFrom<unknown>("a", "b", "", "0", 0, 1);
  if (!withToken) return common;
  return fc.oneof(
    { weight: 12, arbitrary: common },
    { weight: 1, arbitrary: fc.constant(DELETE_TOKEN) },
  );
}

/**
 * Copies a generated record, so the decorations never land on a value
 * fast-check reuses while shrinking, then adds what its records lack: an own
 * symbol key and own fields with unsafe names. Freezing still reaches shared
 * descendants, such as the fixed atomic values, which nothing writes to.
 */
function extend(
  records: fc.Arbitrary<Fields>,
  symbolValue: fc.Arbitrary<unknown> | undefined,
  addUnsafe: (record: Fields, key: string) => void,
): fc.Arbitrary<Fields> {
  const symbol = symbolValue
    ? fc.oneof(
        { weight: 4, arbitrary: fc.constant([]) },
        { weight: 1, arbitrary: fc.tuple(symbolValue) },
      )
    : fc.constant([]);
  const unsafe = fc.oneof(
    { weight: 3, arbitrary: fc.constant([]) },
    { weight: 1, arbitrary: fc.subarray(UNSAFE_KEYS, { minLength: 1 }) },
  );
  return fc.tuple(records, symbol, unsafe).map(([record, symbolField, unsafeKeys]) => {
    const copy = Object.assign(
      Object.create(Object.getPrototypeOf(record) as object | null),
      record,
    );
    if (symbolField.length > 0) copy[SYMBOL_KEY] = symbolField[0];
    for (const key of unsafeKeys) addUnsafe(copy, key);
    return copy;
  });
}

/**
 * A non-empty valid keyed list with one protocol violation inserted: a
 * duplicate of its first entry, or one of the given bad entries.
 */
function broken<T>(
  list: fc.Arbitrary<T[]>,
  duplicate: (entries: T[]) => unknown,
  bad: fc.Arbitrary<unknown>,
): fc.Arbitrary<unknown[]> {
  const violation = fc.oneof(
    fc.constant(duplicate),
    bad.map((entry) => () => entry),
  );
  return fc.tuple(list, violation, fc.nat()).map(([entries, make, at]) => {
    const result: unknown[] = [...entries];
    result.splice(at % (entries.length + 1), 0, make(entries));
    return result;
  });
}

/** A stub that repeats the identity of a list's first item. */
const stubOfFirst = (idField: string) => (items: Fields[]) => ({ [idField]: items[0]?.[idField] });

function uniqueList(item: fc.Arbitrary<Fields>, idField: string, minLength = 0) {
  return fc.uniqueArray(item, { minLength, maxLength: 4, selector: (entry) => entry[idField] });
}

// ---------------------------------------------------------------------------
// States

const baseValue = fc.letrec<{ value: unknown; record: Fields }>((tie) => ({
  value: fc.oneof(
    depth,
    memoryScalar,
    tie("record"),
    fc.array(tie("value"), { maxLength: 3 }),
    atomic,
  ),
  record: extend(
    fc.dictionary(fc.constantFrom("a", "b", "c", "[]"), tie("value"), { maxKeys: 3 }),
    tie("value"),
    unsafeData,
  ),
})).value;

/**
 * A root record over the positions `{ a, b, items, blob, "[]" }`, plus a
 * literal key spelling a configured path, where items
 * are `{ id, a, label, parts, opaque }` and parts are `{ sku, a, b }`. Every
 * position sometimes holds a generic value instead. Given a policy, the state
 * is valid for it: keyed lists are well formed and keyed paths hold no other
 * array. Otherwise a keyed list is occasionally corrupt.
 */
function stateFor(validFor?: Policy): fc.Arbitrary<Fields> {
  const id = identity(validFor?.wireDeletes !== true);
  const keyedList = (item: fc.Arbitrary<Fields>, idField: string) => {
    const valid = uniqueList(item, idField);
    if (validFor) return valid;
    const bad = fc.oneof(
      fc
        .constantFrom<unknown>(-0, Number.NaN, Infinity, null, true, {})
        .map((v) => ({ [idField]: v })),
      fc.constantFrom<unknown>(null, 5, [], new Date(0)),
      id.map((v) => ({ [idField]: v, $delete: true })),
    );
    // Rare, since a corrupt base list rejects every later step that reaches it.
    return fc.oneof(
      { weight: 9, arbitrary: valid },
      {
        weight: 1,
        arbitrary: broken(uniqueList(item, idField, 1), stubOfFirst(idField), bad),
      },
    );
  };
  // A generic value in place of a keyed list. A valid state keeps arrays out of
  // keyed paths, since reconciling one would validate its items.
  const wrongShaped = (keyed: boolean) =>
    validFor && keyed ? baseValue.filter((value) => !Array.isArray(value)) : baseValue;

  const part = fc.record({ sku: id, a: baseValue, b: baseValue }, { requiredKeys: ["sku"] });
  const item = fc.record(
    {
      id,
      a: baseValue,
      label: baseValue,
      parts: fc.oneof(
        { weight: 3, arbitrary: keyedList(part, "sku") },
        { weight: 1, arbitrary: wrongShaped(validFor?.partsKeyed === true) },
      ),
      opaque: baseValue,
      // A swapped-in item keeps an own `$delete: undefined`, which is valid.
      $delete: fc.constant(undefined),
    },
    { requiredKeys: ["id"] },
  );
  const root = fc.record(
    {
      a: baseValue,
      b: baseValue,
      items: fc.oneof(
        { weight: 4, arbitrary: keyedList(item, "id") },
        { weight: 1, arbitrary: fc.record({ "[]": item }) },
        { weight: 1, arbitrary: wrongShaped(validFor?.itemsKeyed === true) },
      ),
      blob: baseValue,
      "[]": baseValue,
      "items[].opaque": baseValue,
    },
    { requiredKeys: [] },
  );
  return extend(root, baseValue, unsafeData);
}

export const state: fc.Arbitrary<Fields> = stateFor();

export function validState(policy: Policy): fc.Arbitrary<Fields> {
  return stateFor(policy);
}

// ---------------------------------------------------------------------------
// Deltas

/**
 * A delta over the state positions with operators mixed in. In memory it
 * carries anything: symbols, `DELETE`, trapped unsafe keys, class instances,
 * non-finite numbers, violations and, rarely, a root that is not a plain
 * object. For JSON it carries only what means the same after a round trip
 * under `policy`: `undefined` only as a field the fold interprets, never in
 * an array slot or a verbatim subtree.
 */
function deltaFor(memory: boolean, policy?: Policy): fc.Arbitrary<unknown> {
  // Positions whose content the fold interprets. Without a policy every
  // position is generated as interpreted, which in memory means anything goes.
  const interprets = {
    itemList: policy?.itemsKeyed ?? true,
    items: policy ? policy.itemsKeyed && !policy.itemSwap : true,
    parts: policy?.partsKeyed ?? true,
    opaque: policy ? !policy.opaqueReplaced : true,
    blob: policy ? !policy.blobReplaced : true,
  };
  const scalar = memory ? memoryScalar : jsonScalar;
  const operator = memory
    ? fc.constantFrom<unknown>(DELETE, DELETE_TOKEN, undefined)
    : fc.constantFrom<unknown>(DELETE_TOKEN, undefined);
  const id = identity(true);
  const decorate = (records: fc.Arbitrary<Fields>, symbolValue?: fc.Arbitrary<unknown>) =>
    memory ? extend(records, symbolValue, trap) : records;
  const record = (
    fields: Record<string, fc.Arbitrary<unknown>>,
    requiredKeys: string[],
    symbolValue?: fc.Arbitrary<unknown>,
  ) => decorate(fc.record(fields, { requiredKeys, noNullPrototype: !memory }), symbolValue);
  const dictionary = (values: fc.Arbitrary<unknown>) =>
    fc.dictionary(fc.constantFrom("a", "b", "c", "[]", "$delete", "$all"), values, {
      maxKeys: 3,
      noNullPrototype: !memory,
    });

  const { field, value, data } = fc.letrec<{ field: unknown; value: unknown; data: unknown }>(
    (tie) => ({
      // A record field, where operators are interpreted.
      field: fc.oneof({ weight: 1, arbitrary: operator }, { weight: 3, arbitrary: tie("value") }),
      value: fc.oneof(
        depth,
        scalar,
        decorate(dictionary(tie("field")), tie("field")),
        fc.array(tie("data"), { maxLength: 3 }),
        ...(memory ? [atomic] : []),
      ),
      // Verbatim content, where operators are only data.
      data: memory
        ? fc.oneof(fc.constant({ $delete: true }), tie("field"))
        : fc.oneof(
            depth,
            scalar,
            fc.constant({ $delete: true }),
            dictionary(tie("data")),
            fc.array(tie("data"), { maxLength: 3 }),
          ),
    }),
  );
  /** A field whose content is verbatim unless `interpreted`; the field itself is always interpreted. */
  const slot = (interpreted: boolean) =>
    interpreted
      ? field
      : fc.oneof({ weight: 1, arbitrary: operator }, { weight: 3, arbitrary: data });

  const keyedPatches = (
    idField: string,
    fields: Record<string, fc.Arbitrary<unknown>>,
    listKeyed: boolean,
    itemsFolded: boolean,
  ) => {
    const upsert = record(
      { [idField]: id, ...fields, ...(itemsFolded ? { $delete: fc.constant(undefined) } : {}) },
      [idField],
      itemsFolded ? field : undefined,
    );
    // Undefined fields leave a tombstone pure, as JSON would drop them.
    const tombstone = record(
      {
        [idField]: id,
        $delete: fc.constant(true),
        ...(listKeyed ? { a: fc.constant(undefined) } : {}),
      },
      [idField, "$delete"],
    );
    const entry = fc.oneof({ weight: 3, arbitrary: upsert }, { weight: 2, arbitrary: tombstone });
    const bad = fc.oneof(
      {
        weight: 6,
        arbitrary: (memory
          ? fc.constantFrom<unknown>(-0, Number.NaN, Infinity, -Infinity, null, true, {})
          : fc.constantFrom<unknown>(null, true, {})
        ).map((v) => ({ [idField]: v })),
      },
      { weight: 1, arbitrary: fc.constant({ a: 1 }) },
      {
        weight: 3,
        arbitrary: fc
          .tuple(id, fc.constantFrom<unknown>(false, null, 1))
          .map(([v, marker]) => ({ [idField]: v, $delete: marker })),
      },
      { weight: 1, arbitrary: id.map((v) => ({ [idField]: v, $delete: true, a: 1 })) },
      {
        weight: 1,
        arbitrary: fc.constantFrom<unknown>(
          null,
          5,
          "a",
          [],
          ...(memory ? [DELETE, new Date(0)] : []),
        ),
      },
    );
    // A complete list mixes upserts with bare identities. Its violations add
    // tombstones, markers and invalid bare identities to the patch-list ones.
    const member = fc.oneof({ weight: 3, arbitrary: upsert }, { weight: 1, arbitrary: id });
    const members = (minLength: number) =>
      fc.uniqueArray(member, {
        minLength,
        maxLength: 4,
        selector: (entry) => (typeof entry === "object" ? (entry as Fields)[idField] : entry),
      });
    const badMember = fc.oneof(
      bad,
      tombstone,
      id.map((v) => ({ [idField]: v, $delete: false })),
      memory
        ? fc.constantFrom<unknown>(-0, Number.NaN, Infinity, null, true)
        : fc.constantFrom<unknown>(null, true),
    );
    const wrapper = (entries: fc.Arbitrary<unknown>) =>
      decorate(fc.record({ $all: entries }, { noNullPrototype: !memory }), field);
    const complete = fc.oneof(
      { weight: 4, arbitrary: wrapper(members(0)) },
      { weight: 1, arbitrary: fc.constant({ $all: [] }) },
      { weight: 1, arbitrary: wrapper(broken(members(1), (entries) => entries[0], badMember)) },
      {
        weight: 1,
        // An undefined `$all` is memory-only: verbatim at an unkeyed
        // position, it would be data that JSON rewrites.
        arbitrary: fc.constantFrom<unknown>(
          { $all: [], a: 1 },
          { $all: {} },
          { $all: "a" },
          {},
          ...(memory ? [{ $all: undefined }] : []),
        ),
      },
    );
    return fc.oneof(
      { weight: 3, arbitrary: uniqueList(entry, idField) },
      {
        weight: 1,
        arbitrary: broken(uniqueList(entry, idField, 1), stubOfFirst(idField), bad),
      },
      { weight: 2, arbitrary: complete },
    );
  };

  const parts = keyedPatches(
    "sku",
    { a: interprets.parts ? field : data, b: interprets.parts ? field : data },
    interprets.parts,
    interprets.parts,
  );
  const items = keyedPatches(
    "id",
    interprets.items
      ? {
          a: field,
          label: field,
          parts: fc.oneof({ weight: 3, arbitrary: parts }, { weight: 1, arbitrary: field }),
          opaque: slot(interprets.opaque),
        }
      : { a: data, label: data, parts: fc.oneof(parts, data), opaque: data },
    interprets.itemList,
    interprets.items,
  );
  // Keys that spell path syntax are data, so no policy applies below them,
  // whether one is a literal `[]` below items or spells a configured path.
  const dataParts = keyedPatches("sku", { a: data, b: data }, false, false);
  const literal = record(
    {
      "[]": record(
        {
          id,
          a: field,
          label: field,
          parts: fc.oneof(dataParts, field),
          opaque: field,
        },
        [],
      ),
    },
    ["[]"],
  );
  const root = record(
    {
      a: field,
      b: field,
      items: fc.oneof(
        { weight: 1, arbitrary: operator },
        { weight: 5, arbitrary: items },
        { weight: 1, arbitrary: literal },
        { weight: 2, arbitrary: value },
      ),
      blob: slot(interprets.blob),
      "[]": field,
      "items[]": field,
      "items[].parts": fc.oneof(dataParts, field),
      "items[].opaque": field,
    },
    [],
    field,
  );
  if (!memory) return root;

  // The top level is not a field, so none of these is a delta.
  const notADelta = fc.constantFrom<unknown>(
    null,
    undefined,
    [],
    [{}],
    DELETE,
    DELETE_TOKEN,
    0,
    new Opaque(2),
    new Date(0),
    Object.assign(Object.create({ inherited: true }) as object, { a: 1 }),
  );
  return fc.oneof({ weight: 30, arbitrary: root }, { weight: 1, arbitrary: notADelta });
}

const delta = deltaFor(true);

/** Deltas that mean the same thing after a JSON round trip under `policy`. */
export function jsonDelta(policy: Policy): fc.Arbitrary<unknown> {
  return deltaFor(false, policy);
}

/**
 * Draws for a complete list derived from the state a step meets, since steps
 * are generated without seeing it and independent bare identities rarely
 * match a base item: per item a sort rank and whether it is dropped, kept by
 * bare identity, restated as a stub, or patched with `value`.
 */
const derivation = fc.record({
  ranks: fc.array(fc.tuple(fc.nat(), fc.constantFrom("drop", "bare", "stub", "patch")), {
    minLength: 4,
    maxLength: 4,
  }),
  value: jsonScalar,
});

export type Derivation = typeof derivation extends fc.Arbitrary<infer T> ? T : never;

/**
 * A policy, a state, and 1–8 steps, each a delta, whether it arrives through
 * JSON, and sometimes a derivation that replaces it.
 */
export const fuzzCase = fc.record({
  policy,
  state,
  steps: fc.array(
    fc.record({
      derived: fc.oneof(
        { weight: 3, arbitrary: fc.constant(undefined) },
        { weight: 1, arbitrary: derivation },
      ),
      delta,
      json: fc.oneof(
        { weight: 3, arbitrary: fc.constant(false) },
        { weight: 1, arbitrary: fc.constant(true) },
      ),
    }),
    { minLength: 1, maxLength: 8 },
  ),
});
