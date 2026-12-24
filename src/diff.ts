import { configurable } from "./configure.js";
import { KeyfoldDiffError, KeyfoldMergeError } from "./errors.js";
import { enumerableOwnKeys, isEnumerable, isPlainObject } from "./objects.js";
import { DELETE, isReservedKey, isTombstone } from "./operators.js";
import { fieldPath, ITEM, type PolicyNode } from "./paths.js";
import { indexList } from "./reconcile.js";
import type { PlainDiffer } from "./types.js";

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
 * identities for unchanged items, preferring the shorter JSON when both work;
 * a move or an insert before an existing item always needs `{ $all }`. Which
 * form a list takes is not promised. Removed fields become `DELETE`, which is
 * plain JSON, so `JSON.stringify` alone carries the delta of JSON-safe states.
 *
 * Throws `KeyfoldDiffError` when no delta can express `next`, or when it reads
 * a keyed list, in either state, that a merge would reject as a base.
 *
 * `createDiffer<State>()` diffs without options, and
 * `createDiffer<State>().with(options)` with them, for a merger with the same ones.
 */
export function createDiffer<T, Atomic = never>(): PlainDiffer<T, Atomic> {
  return configurable(arguments, (policy) => (base: T, next: T): unknown => {
    // A delta's top level is always an object merge, so only a plain object
    // can be its target.
    if (!isPlainObject(next)) {
      throw new KeyfoldDiffError("next must be a plain object");
    }
    try {
      return diff(base, next, policy, "") ?? {};
    } catch (error) {
      // The list checks are the merge's own. Their error is renamed here, so a
      // caller that falls back on a failed diff has one class to catch.
      if (error instanceof KeyfoldMergeError) {
        throw new KeyfoldDiffError(error.message, { cause: error });
      }
      throw error;
    }
  }) as PlainDiffer<T, Atomic>;
}

/** The delta for one position, or undefined when it needs no mention. */
function diff(base: unknown, next: unknown, policy: PolicyNode | undefined, path: string): unknown {
  // A shared reference holds the same data, so nothing below it is read.
  if (Object.is(base, next)) return undefined;

  if (policy?.replace !== true) {
    if (policy?.keyField !== undefined) {
      if (Array.isArray(next)) {
        return diffList(base, next, policy.keyField, policy.children?.get(ITEM), path);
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
      if (isPlainObject(base)) return diffObject(base, next, policy, path);
      // An empty container is data, so it must materialize over an absent
      // or wrong-shaped value.
      return diffObject({}, next, policy, path) ?? {};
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
    // A merge never writes a reserved key; it only copies one along with the
    // record that holds it.
    if (isReservedKey(key)) {
      if (sameData(baseValue, value)) continue;
      throw new KeyfoldDiffError(`'${at}' changed, and a merge never writes that key`);
    }

    // Symbol keys never inherit policy, and the '[]' item edge cannot be
    // reached here, just as in the object fold.
    const childPolicy = typeof key === "string" ? policy?.children?.get(key) : undefined;
    const change = diff(baseValue, value, childPolicy, at);
    if (change === undefined) continue;
    // Only a replacement can be sent as one: folded objects never hold the key.
    if (isTombstone(change)) {
      throw new KeyfoldDiffError(
        `'${at}' holds { $delete: true }, which a delta reads as a delete`,
      );
    }
    (delta ??= {})[key] = change;
  }

  for (const key of enumerableOwnKeys(base)) {
    if (base[key] === undefined || isPresent(next, key)) continue;
    if (isReservedKey(key)) {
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
  path: string,
): unknown {
  const nextById = indexList(next, identityField, path, "next");
  // A merge folds a list onto a missing or wrong-shaped value as onto an
  // empty one, so every item is an insert.
  const baseById = indexList(Array.isArray(base) ? base : [], identityField, path, "base");

  const entries: unknown[] = [];
  for (const [id, item] of nextById) {
    const baseItem = baseById.get(id);
    const change = diff(baseItem, item, itemPolicy, `${path}[]`);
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
  const tombstones: Fields[] = [];
  for (const id of baseById.keys()) {
    if (!expected.done && expected.value === id) expected = nextIds.next();
    else if (nextById.has(id)) return { $all: entries };
    else tombstones.push({ [identityField]: id, $delete: true });
  }

  // Both forms carry the same changed and inserted entries, so a loss compares
  // only the identities each spells out: its tombstones, or a bare identity per
  // unchanged survivor. The form is not promised, so string length stands in for
  // bytes on the wire.
  if (tombstones.length > 0) {
    const kept = entries.filter((entry) => typeof entry !== "object");
    if (JSON.stringify({ $all: kept }).length < JSON.stringify(tombstones).length) {
      return { $all: entries };
    }
  }

  const patch = [...entries.filter((entry) => typeof entry === "object"), ...tombstones];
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
  return isEnumerable(record, key) && (record as Fields)[key] !== undefined;
}
