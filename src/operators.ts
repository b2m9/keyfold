import {
  enumerableOwnKeys,
  isEnumerable,
  isPlainObject,
  isUnsafeKey,
  mentionedValue,
} from "./objects.js";

/**
 * Removes an object field when used as its delta value. The operator is the
 * shape, not this object, so a JSON-safe delta means the same after a JSON
 * round trip.
 */
export const DELETE = Object.freeze({ $delete: true } as const);

/** Names reserved for operators wherever the fold interprets an object. */
export function isOperatorKey(key: PropertyKey): boolean {
  return key === "$delete" || key === "$all";
}

/** Names a merge never writes or deletes as a field, whatever a delta says. */
export function isReservedKey(key: PropertyKey): boolean {
  return isUnsafeKey(key) || isOperatorKey(key);
}

/** True for `{ $delete: true }`, which mentions nothing else but a keyed item's identity. */
export function isTombstone(value: unknown, identityField?: string): boolean {
  // Nearly every value holds no marker, and ownership is the cheaper test.
  if (!isPlainObject(value) || !Object.hasOwn(value, "$delete")) return false;
  // A hidden marker is no field, as in JSON, so it is never read: a replacement
  // may define one as a getter.
  if (!isEnumerable(value, "$delete") || value.$delete !== true) return false;
  // Judged by the fields the fold interprets: symbol keys count, while unsafe
  // keys and undefined values are unmentioned everywhere.
  return enumerableOwnKeys(value).every(
    (key) => key === "$delete" || key === identityField || mentionedValue(value, key) === undefined,
  );
}
