import { KeyfoldDiffError } from "./errors.js";
import { enumerableOwnKeys, isPlainObject, isUnsafeKey } from "./objects.js";
import { compileOptions, fieldPath, ITEM, type PolicyNode } from "./paths.js";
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
 * keyed list that only updates and appends becomes a patch list. Removed items
 * become tombstones in that patch list or a `{ $all: [...] }` with bare
 * identities for unchanged items, preferring the smaller JSON when both work;
 * a move or an insert before an existing item always needs `{ $all }`. Which
 * form a list takes is not promised. Removed fields become `DELETE`.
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

    const at = fieldPath(path, key);
    // A merge never writes an unsafe key; it only copies one along with the
    // record that holds it.
    if (isUnsafeKey(key)) {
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
    if (isUnsafeKey(key)) {
      throw new KeyfoldDiffError(
        `'${fieldPath(path, key)}' was removed, and a merge never deletes that key`,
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

  const entries: unknown[] = [];
  for (const [id, item] of nextById) {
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

  // A patch list replays the base's survivors in their own order and then
  // appends, so it reaches `next` only when the survivors open next in base
  // order. Identities are unique, so whatever follows them is an insert.
  const nextIds = nextById.keys();
  let expected = nextIds.next();
  const lost: (string | number)[] = [];
  for (const id of baseById.keys()) {
    if (!expected.done && expected.value === id) expected = nextIds.next();
    else if (nextById.has(id)) return { $all: entries };
    else lost.push(id);
  }

  // Both forms carry the same changed and inserted entries, so they differ
  // only in the identities each spells out: a tombstone per lost item, or a
  // bare identity per unchanged survivor. Each is priced at its compact JSON
  // size, `{"<field>":<id>,"$delete":true},` against `<id>,` plus the
  // `{"$all":}` wrapper, and the count stops once `$all` is no shorter.
  const tombstone = jsonSize(identityField) + 19;
  let patchSize = 0;
  for (const id of lost) patchSize += jsonSize(id) + tombstone;
  let completeSize = 9;
  for (let i = 0; i < entries.length && completeSize < patchSize; i++) {
    const entry = entries[i];
    if (typeof entry !== "object") completeSize += jsonSize(entry as string | number) + 1;
  }
  if (completeSize < patchSize) return { $all: entries };

  const patch = entries.filter((entry) => typeof entry === "object");
  for (const id of lost) patch.push({ [identityField]: id, $delete: true });
  // An empty list is data, so it materializes where the base holds none.
  return patch.length > 0 || !Array.isArray(base) ? patch : undefined;
}

/** The UTF-8 size of a scalar's compact JSON, as `JSON.stringify` writes it. */
function jsonSize(value: string | number): number {
  if (typeof value === "number") return String(value).length;
  let size = 2;
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit < 0x20) {
      // \b \t \n \f \r have short escapes; other controls are written \uXXXX.
      size += unit >= 0x08 && unit <= 0x0d && unit !== 0x0b ? 2 : 6;
    } else if (unit === 0x22 || unit === 0x5c) size += 2;
    else if (unit < 0x80) size += 1;
    else if (unit < 0x800) size += 2;
    else if (unit < 0xd800 || unit >= 0xe000) size += 3;
    else {
      const low = value.charCodeAt(i + 1);
      // A valid pair is one four-byte character; a lone surrogate is escaped.
      if (unit < 0xdc00 && low >= 0xdc00 && low < 0xe000) {
        size += 4;
        i++;
      } else size += 6;
    }
  }
  return size;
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
