import { KeyfoldDiffError } from "./errors.js";
import { enumerableOwnKeys, isPlainObject, UNSAFE_KEYS } from "./objects.js";
import { compileOptions, ITEM, type PolicyNode } from "./paths.js";
import { indexList } from "./reconcile.js";
import { DELETE, DELETE_TOKEN } from "./sentinels.js";
import type { Delta, MergeOptions } from "./types.js";

type Fields = Record<PropertyKey, unknown>;

/**
 * Configure the inverse of a merger for one state shape: the returned function
 * derives the delta that folds `base` into `next`.
 *
 * For a merger with the same options, `merge(base, diff(base, next))` holds
 * the same data as `next` and keeps `base`'s reference wherever the data did
 * not change. Positions both states share by reference are never read. A
 * keyed list that only updates and appends becomes a patch list; any other
 * change becomes `{ $all: [...] }`, with bare identities for unchanged items.
 * Removed fields become `DELETE`.
 *
 * Throws `KeyfoldDiffError` when no delta can express `next`, and
 * `KeyfoldMergeError` for a keyed list a merge would reject as a base.
 *
 * Only options whose static type rules out `keyBy` return `Delta<T, Atomic>`;
 * any other options may emit complete lists.
 */
export function createDiffer<T, Atomic = never>(
  options?: MergeOptions & { readonly keyBy?: undefined },
): (base: T, next: T) => Delta<T, Atomic>;
/** Options that may carry `keyBy` may emit complete lists. */
export function createDiffer<T, Atomic = never>(
  options?: MergeOptions,
): (base: T, next: T) => Delta<T, Atomic, true>;
export function createDiffer<T, Atomic = never>(
  options: MergeOptions = {},
): (base: T, next: T) => Delta<T, Atomic, true> {
  const { root, wireDeletes } = compileOptions(options);

  return (base, next) => {
    // A delta's top level is always an object merge, so only a plain object
    // can be its target.
    if (!isPlainObject(next)) {
      throw new KeyfoldDiffError("next must be a plain object");
    }
    return (diff(base, next, root, wireDeletes, "") ?? {}) as Delta<T, Atomic, true>;
  };
}

/** The delta for one position, or undefined when it needs no mention. */
function diff(
  base: unknown,
  next: unknown,
  policy: PolicyNode | undefined,
  wireDeletes: boolean,
  path: string,
): unknown {
  // A shared reference holds the same data, so nothing below it is read.
  if (Object.is(base, next)) return undefined;

  if (policy?.replace !== true) {
    if (policy?.keyField !== undefined) {
      if (Array.isArray(next)) {
        return diffList(base, next, policy.keyField, policy.children?.get(ITEM), wireDeletes, path);
      }
      // A delta reads any plain object at a keyed path as `{ $all }`, so one
      // can stand there only if it need not travel.
      if (isPlainObject(next)) {
        if (sameData(base, next)) return undefined;
        throw new KeyfoldDiffError(
          `keyed list at '${path}' holds a plain object, which a delta reads as { $all }`,
        );
      }
    } else if (isPlainObject(next)) {
      if (isPlainObject(base)) return diffObject(base, next, policy, wireDeletes, path);
      // An empty container is data, so it must materialize over an absent
      // or wrong-shaped value.
      return diffObject({}, next, policy, wireDeletes, path) ?? {};
    }
  }

  // Every other value is taken verbatim. It is compared by data, the one
  // boundary the differ opens, because resending an equal copy would cost
  // the merge `base`'s reference.
  return sameData(base, next) ? undefined : next;
}

function diffObject(
  base: Fields,
  next: Fields,
  policy: PolicyNode | undefined,
  wireDeletes: boolean,
  path: string,
): Fields | undefined {
  let delta: Fields | undefined;

  for (const key of enumerableOwnKeys(next)) {
    const value = next[key];
    if (value === undefined) continue;
    const baseValue = Object.hasOwn(base, key) ? base[key] : undefined;
    // Change is checked before any value is rejected: an unchanged field is
    // omitted, and an omitted field folds correctly whatever it holds.
    if (Object.is(baseValue, value)) continue;

    const at = pathTo(path, key);
    // A merge never writes an unsafe key; it only copies one along with the
    // record that holds it.
    if (isUnsafe(key)) {
      if (sameData(baseValue, value)) continue;
      throw new KeyfoldDiffError(`'${at}' changed, and a merge never writes that key`);
    }
    if (value === DELETE || (wireDeletes && value === DELETE_TOKEN)) {
      throw new KeyfoldDiffError(`'${at}' holds a delete operator, which a delta cannot carry`);
    }

    // Symbol keys never inherit policy, and the '[]' item edge cannot be
    // reached here, just as in the object fold.
    const childPolicy = typeof key === "string" ? policy?.children?.get(key) : undefined;
    const change = diff(baseValue, value, childPolicy, wireDeletes, at);
    if (change !== undefined) (delta ??= {})[key] = change;
  }

  for (const key of enumerableOwnKeys(base)) {
    if (base[key] === undefined || isPresent(next, key)) continue;
    if (isUnsafe(key)) {
      throw new KeyfoldDiffError(
        `'${pathTo(path, key)}' was removed, and a merge never deletes that key`,
      );
    }
    (delta ??= {})[key] = DELETE;
  }

  return delta;
}

function diffList(
  base: unknown,
  next: readonly unknown[],
  identityField: string,
  itemPolicy: PolicyNode | undefined,
  wireDeletes: boolean,
  path: string,
): unknown {
  const nextById = indexList(next, identityField, wireDeletes, path, "next");
  // A merge folds a list onto a missing or wrong-shaped value as onto an
  // empty one, so every item is an insert.
  const baseById = indexList(
    Array.isArray(base) ? base : [],
    identityField,
    wireDeletes,
    path,
    "base",
  );

  // A patch list replays the base's survivors in their own order and then
  // appends, so it can reach `next` only when the base's identity sequence
  // opens next's.
  const baseIds = baseById.keys();
  let prefix = nextById.size >= baseById.size;
  const entries: unknown[] = [];
  for (const [id, item] of nextById) {
    const kept = baseIds.next();
    if (!kept.done && kept.value !== id) prefix = false;

    const baseItem = baseById.get(id);

    const change = diff(baseItem, item, itemPolicy, wireDeletes, `${path}[]`);
    if (change === undefined) {
      entries.push(id);
    } else if (baseItem === undefined || itemPolicy?.replace === true) {
      // An insert is whole, and so is a swapped item, which is sent by
      // reference and never cloned; both already carry their identity.
      entries.push(change);
    } else {
      entries.push({ [identityField]: id, ...(change as Fields) });
    }
  }

  if (!prefix) return { $all: entries };
  const patch = entries.filter((entry) => typeof entry === "object");
  // An empty list is data, so it materializes where the base holds none.
  return patch.length > 0 || !Array.isArray(base) ? patch : undefined;
}

/**
 * True when two values hold the same data: the same value, arrays of equal
 * length with the same data at each index, or plain records whose fields
 * that do not hold undefined match by key and hold the same data.
 */
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => sameData(value, b[index]))
    );
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = definedKeys(a);
  return (
    keys.length === definedKeys(b).length &&
    keys.every((key) => isPresent(b, key) && sameData((a as Fields)[key], (b as Fields)[key]))
  );
}

/** Own enumerable keys whose value is not undefined: the fields a record holds. */
function definedKeys(record: object): PropertyKey[] {
  return enumerableOwnKeys(record).filter((key) => (record as Fields)[key] !== undefined);
}

// Presence is decided by ownership and enumerability, never by a plain read,
// so an inherited `toString` is not a field.
function isPresent(record: object, key: PropertyKey): boolean {
  return (
    Object.prototype.propertyIsEnumerable.call(record, key) && (record as Fields)[key] !== undefined
  );
}

function isUnsafe(key: PropertyKey): boolean {
  return typeof key === "string" && UNSAFE_KEYS.has(key);
}

function pathTo(path: string, key: PropertyKey): string {
  if (typeof key !== "string") return `${path}[${String(key)}]`;
  return path === "" ? key : `${path}.${key}`;
}
