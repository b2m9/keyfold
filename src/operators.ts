import { enumerableOwnKeys, isPlainObject, mentionedValue } from "./objects.js";

/**
 * Removes an object field when used as its delta value. The operator is the
 * shape, not this object, so a delta means the same after a JSON round trip.
 */
export const DELETE = Object.freeze({ $delete: true } as const);

/** Names reserved for operators wherever the fold interprets an object. */
export function isOperatorKey(key: PropertyKey): boolean {
  return key === "$delete" || key === "$all";
}

/** True for `{ $delete: true }`, which mentions nothing else but a keyed item's identity. */
export function isTombstone(value: unknown, identityField?: string): boolean {
  if (!isPlainObject(value) || mentionedValue(value, "$delete") !== true) return false;
  // Judged by the fields the fold interprets: symbol keys count, while unsafe
  // keys and undefined values are unmentioned everywhere, and a hidden marker
  // is no field, as in JSON.
  const mentioned = enumerableOwnKeys(value).filter(
    (key) => key !== identityField && mentionedValue(value, key) !== undefined,
  );
  return mentioned.length === 1 && mentioned[0] === "$delete";
}
