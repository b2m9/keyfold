/**
 * A second, deliberately naive implementation of the fold described in the
 * README, compared against the library on every generated case. It builds
 * every merged container fresh and leaves reference sharing to one rule in
 * `difference`. A disagreement is triaged against the README, not assumed to
 * be a library bug.
 */
import type { MergeOptions } from "../../src/index.js";

export class ModelError extends Error {}

type Key = string | symbol;
type Fields = Record<Key, unknown>;
type Identity = string | number;

/** A slot with no own field, distinct from a field that holds `undefined`. */
const ABSENT = Symbol("absent");
const UNSAFE = new Set<Key>(["__proto__", "constructor", "prototype"]);
/** Names reserved for operators in every object the fold interprets. */
export const OPERATORS = new Set<Key>(["$delete", "$all"]);

/** Every container the model builds, mapped to the base slot it was folded onto. */
const origins = new WeakMap<object, unknown>();

function built<T extends object>(container: T, origin: unknown): T {
  origins.set(container, origin);
  return container;
}

export function isPlain(value: unknown): value is Fields {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function ownKeys(value: object): Key[] {
  return Reflect.ownKeys(value).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(value, key),
  );
}

/** The fields a fold interprets. Unsafe names are skipped before they are read. */
export function mentioned(record: object): Map<Key, unknown> {
  const fields = new Map<Key, unknown>();
  for (const key of ownKeys(record)) {
    if (UNSAFE.has(key)) continue;
    const value = (record as Fields)[key];
    if (value !== undefined) fields.set(key, value);
  }
  return fields;
}

/** A field delete: a record that mentions `$delete: true` and nothing else. */
export function isDelete(value: unknown): boolean {
  // The marker is read alone first: without it the value may be a replacement,
  // whose other fields the fold never reads.
  return (
    isPlain(value) && mentionedField(value, "$delete") === true && mentionsOnly(value, "$delete")
  );
}

/**
 * The rule that gives every operator its shape. Reading stops at the first
 * other field, since the record may then be data the fold reads no further.
 */
function mentionsOnly(record: object, ...names: Key[]): boolean {
  return ownKeys(record).every(
    (key) => names.includes(key) || mentionedField(record, key) === undefined,
  );
}

/** One field's interpreted value, read without touching any other field. */
function mentionedField(record: object, key: Key): unknown {
  return Object.prototype.propertyIsEnumerable.call(record, key) && !UNSAFE.has(key)
    ? (record as Fields)[key]
    : undefined;
}

/**
 * The policy path of a field. It is null where no policy can apply: below a
 * symbol key, and below a key spelling path syntax, which would otherwise
 * alias a configured path.
 */
export function childPath(path: string | null, key: Key): string | null {
  if (path === null || typeof key === "symbol" || /[.[\]]/.test(key)) return null;
  return path === "" ? key : `${path}.${key}`;
}

function isIdentity(id: unknown): id is Identity {
  return (
    typeof id === "string" || (typeof id === "number" && Number.isFinite(id) && !Object.is(id, -0))
  );
}

export function define(record: Fields, key: Key, value: unknown): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function createModel(options: MergeOptions): (base: unknown, delta: unknown) => unknown {
  const keyBy = new Map(Object.entries(options.keyBy ?? {}));
  const replace = new Set(options.replace ?? []);

  function fold(slot: unknown, delta: unknown, path: string | null): unknown {
    if (path !== null && replace.has(path)) return delta;
    const idField = path === null ? undefined : keyBy.get(path);
    if (idField !== undefined && Array.isArray(delta)) {
      return reconcile(slot, delta, idField, `${path}[]`);
    }
    if (idField !== undefined && isPlain(delta)) {
      return complete(slot, delta, idField, `${path}[]`);
    }
    if (isPlain(delta)) return foldObject(slot, delta, path);
    return delta;
  }

  function foldObject(slot: unknown, delta: object, path: string | null): unknown {
    const target = isPlain(slot) ? slot : undefined;
    const fields = mentioned(delta);
    if (fields.size === 0) return target ?? built({}, slot);

    const writes = new Map<Key, unknown>();
    for (const [key, value] of fields) {
      if (OPERATORS.has(key)) throw new ModelError("a malformed or misplaced operator");
      const present = target !== undefined && Object.hasOwn(target, key);
      if (isDelete(value)) {
        if (present) writes.set(key, ABSENT);
        continue;
      }
      const folded = fold(present ? target[key] : ABSENT, value, childPath(path, key));
      if (folded !== ABSENT) writes.set(key, folded);
    }
    if (writes.size === 0) return slot;

    const result = Object.create(
      target ? Object.getPrototypeOf(target) : Object.prototype,
    ) as Fields;
    if (target) for (const key of ownKeys(target)) define(result, key, target[key]);
    for (const [key, value] of writes) {
      if (value === ABSENT) delete result[key];
      else define(result, key, value);
    }
    return built(result, slot);
  }

  function identity(item: unknown, idField: string): Identity {
    if (!isPlain(item)) throw new ModelError("keyed item is not a plain object");
    return validIdentity(mentionedField(item, idField));
  }

  function validIdentity(id: unknown): Identity {
    if (!isIdentity(id)) throw new ModelError("invalid identity");
    return id;
  }

  // Payload fields are read only to judge a tombstone's purity.
  function isTombstone(item: Fields, idField: string): boolean {
    const marker = mentionedField(item, "$delete");
    if (marker === undefined) return false;
    if (marker !== true) throw new ModelError("$delete must be true");
    if (!mentionsOnly(item, idField, "$delete")) throw new ModelError("tombstone carries a field");
    return true;
  }

  function reconcile(slot: unknown, delta: unknown[], idField: string, itemPath: string) {
    const patches = new Map<Identity, Fields>();
    const tombstones = new Set<Identity>();
    for (const item of delta) {
      const id = identity(item, idField);
      if (patches.has(id)) throw new ModelError("duplicate delta identity");
      patches.set(id, item as Fields);
      if (isTombstone(item as Fields, idField)) tombstones.add(id);
    }

    const { items, ids } = baseList(slot, idField);

    if (delta.length === 0) return Array.isArray(slot) ? slot : built([], slot);
    const survivors = items.flatMap((item, index) => {
      const id = ids[index] as Identity;
      if (!patches.has(id)) return [item];
      return tombstones.has(id) ? [] : [fold(item, patches.get(id), itemPath)];
    });
    const inserts = [...patches]
      .filter(([id]) => !ids.includes(id) && !tombstones.has(id))
      .map(([, patch]) => fold(ABSENT, patch, itemPath));
    // Tombstones alone over a missing list are missed operators, not data.
    if (!Array.isArray(slot) && inserts.length === 0) return slot;
    return built([...survivors, ...inserts], slot);
  }

  function baseList(slot: unknown, idField: string): { items: unknown[]; ids: Identity[] } {
    // Every slot is an item, so a hole is an invalid one.
    const items: unknown[] = Array.isArray(slot) ? Array.from(slot) : [];
    const ids = items.map((item) => identity(item, idField));
    if (items.some((item) => mentionedField(item as object, "$delete") !== undefined)) {
      throw new ModelError("base item mentions $delete");
    }
    if (new Set(ids).size !== ids.length) throw new ModelError("duplicate base identity");
    return { items, ids };
  }

  // The declared list is always built; `difference` demands the base
  // reference when it restates every position.
  function complete(slot: unknown, delta: object, idField: string, itemPath: string) {
    const entries = mentionsOnly(delta, "$all") ? mentionedField(delta, "$all") : undefined;
    if (!Array.isArray(entries)) throw new ModelError("not { $all: [...] }");
    const { items, ids } = baseList(slot, idField);
    const seen = new Set<Identity>();
    const result = Array.from(entries, (entry: unknown) => {
      const bare = typeof entry === "string" || typeof entry === "number";
      const id = bare ? validIdentity(entry) : identity(entry, idField);
      if (seen.has(id)) throw new ModelError("duplicate delta identity");
      seen.add(id);
      const at = ids.indexOf(id);
      if (bare) {
        if (at < 0) throw new ModelError("a bare identity the base lacks");
        return items[at];
      }
      if (mentionedField(entry as object, "$delete") !== undefined) {
        throw new ModelError("a complete list removes by omission");
      }
      return fold(at < 0 ? ABSENT : items[at], entry, itemPath);
    });
    return built(result, slot);
  }

  return (base, delta) => {
    if (!isPlain(delta)) throw new ModelError("the delta is not a plain object");
    return fold(base, delta, "");
  };
}

// ---------------------------------------------------------------------------
// The differ's contract, as the README states it

/**
 * The README's "same data": the same value, arrays of equal length holding the
 * same data at each index, or plain records whose own enumerable fields that
 * do not hold undefined match by key and hold the same data.
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => sameData(value, b[index]))
    );
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const held = (record: Fields) => ownKeys(record).filter((key) => record[key] !== undefined);
  const keys = held(a);
  const other = held(b);
  return (
    keys.length === other.length &&
    keys.every((key) => other.includes(key) && sameData(a[key], b[key]))
  );
}

/**
 * The README's representability: every keyed list is one a merge accepts as a
 * base, and no interpreted field holds a value no delta writes. Policy is
 * looked up by own property only, so a path such as `toString` never matches
 * an inherited value.
 */
export function representable(options: MergeOptions, tree: unknown): boolean {
  const keyBy = options.keyBy ?? {};
  const replace = new Set(options.replace ?? []);

  const visit = (value: unknown, path: string | null): boolean => {
    if (path !== null && replace.has(path)) return true;
    const idField = path !== null && Object.hasOwn(keyBy, path) ? keyBy[path] : undefined;
    if (idField !== undefined) {
      return Array.isArray(value) ? list(value, idField, `${path}[]`) : !isPlain(value);
    }
    if (!isPlain(value)) return true;
    return ownKeys(value).every((key) => {
      const field = value[key];
      if (field === undefined) return true;
      return (
        !UNSAFE.has(key) &&
        !OPERATORS.has(key) &&
        !isDelete(field) &&
        visit(field, childPath(path, key))
      );
    });
  };
  const list = (items: unknown[], idField: string, itemPath: string): boolean => {
    const seen = new Set<unknown>();
    // Every slot is an item, so a hole is an invalid one.
    return Array.from(items).every((item) => {
      if (!isPlain(item)) return false;
      const id = mentionedField(item, idField);
      if (!isIdentity(id) || seen.has(id)) return false;
      if (mentionedField(item, "$delete") !== undefined) return false;
      seen.add(id);
      return visit(item, itemPath);
    });
  };

  return isPlain(tree) && visit(tree, "");
}

/**
 * The first way the README's sharing guarantee fails, or undefined: wherever `next`
 * holds the same data as `base`, the merged `result` holds `base`'s value by
 * reference, at object fields, at keyed items matched by identity, and at
 * replacements as a whole.
 */
export function sharingFault(
  options: MergeOptions,
  base: unknown,
  result: unknown,
  next: unknown,
  path: string | null = "",
): string | undefined {
  if (sameData(base, next)) {
    return Object.is(result, base) ? undefined : `${path ?? "a field"} lost its reference`;
  }
  if (path !== null && new Set(options.replace).has(path)) return undefined;
  const keyBy = options.keyBy ?? {};
  const idField = path !== null && Object.hasOwn(keyBy, path) ? keyBy[path] : undefined;
  if (idField !== undefined) {
    if (!Array.isArray(base) || !Array.isArray(result) || !Array.isArray(next)) return undefined;
    const byId = (items: Fields[]) => new Map(items.map((item) => [item[idField], item]));
    const baseItems = byId(base as Fields[]);
    const resultItems = byId(result as Fields[]);
    for (const item of next as Fields[]) {
      const id = item[idField];
      if (!baseItems.has(id)) continue;
      const fault = sharingFault(
        options,
        baseItems.get(id),
        resultItems.get(id),
        item,
        `${path}[]`,
      );
      if (fault !== undefined) return fault;
    }
    return undefined;
  }
  if (!isPlain(base) || !isPlain(result) || !isPlain(next)) return undefined;
  for (const [key, value] of mentioned(next)) {
    if (!Object.hasOwn(base, key)) continue;
    const fault = sharingFault(options, base[key], result[key], value, childPath(path, key));
    if (fault !== undefined) return fault;
  }
  return undefined;
}

/**
 * The first way a library result differs from the model's, or undefined.
 * Anything the model did not build must be the very same value. A built
 * container must match by content, and must be the base slot itself whenever
 * every child of a compatible slot is unchanged: that is the README's sharing
 * contract, stated once instead of computed by the model. Like the README, it
 * covers JSON-shaped trees: an array with extra properties or an Array
 * subclass in the base is outside its domain, and no generator produces one.
 */
export function difference(actual: unknown, expected: unknown, path = "$"): string | undefined {
  if (typeof expected !== "object" || expected === null || !origins.has(expected)) {
    if (Object.is(actual, expected)) return undefined;
    const same = typeof actual === "object" && actual !== null ? " by reference" : "";
    return `${path}: expected ${describe(expected)}${same}, received ${describe(actual)}`;
  }
  if (
    typeof actual !== "object" ||
    actual === null ||
    Array.isArray(actual) !== Array.isArray(expected) ||
    Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)
  ) {
    return `${path}: expected ${describe(expected)}, received ${describe(actual)}`;
  }
  if (Array.isArray(actual) && actual.length !== (expected as unknown[]).length) {
    return `${path}: expected length ${(expected as unknown[]).length}, received ${actual.length}`;
  }
  const keys = ownKeys(expected);
  if (!sameKeys(actual, keys)) {
    return `${path}: expected keys [${keys.map(String).join()}], received [${ownKeys(actual).map(String).join()}]`;
  }
  for (const key of keys) {
    const step = Array.isArray(expected) ? `[${String(key)}]` : `.${String(key)}`;
    const found = difference((actual as Fields)[key], (expected as Fields)[key], path + step);
    if (found !== undefined) return found;
  }

  const origin = origins.get(expected);
  const unchanged =
    typeof origin === "object" &&
    origin !== null &&
    Array.isArray(origin) === Array.isArray(actual) &&
    Object.getPrototypeOf(origin) === Object.getPrototypeOf(actual) &&
    sameKeys(origin, keys) &&
    keys.every((key) => Object.is((origin as Fields)[key], (actual as Fields)[key]));
  if (unchanged && actual !== origin) {
    return `${path}: nothing changed, so the base container must be returned by reference`;
  }
  return undefined;
}

/** Compares keys by identity, so two symbols with one description never match. */
function sameKeys(value: object, keys: Key[]): boolean {
  const own = ownKeys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

function describe(value: unknown): string {
  if (Array.isArray(value)) return `an array of ${value.length}`;
  if (typeof value === "object" && value !== null) {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === null) return "a null-prototype record";
    return prototype === Object.prototype ? "a record" : Object.prototype.toString.call(value);
  }
  if (typeof value === "symbol") return value.toString();
  if (Object.is(value, -0)) return "-0";
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}
