/** Keys a recursive merge must never follow. */
const UNSAFE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export function isUnsafeKey(key: PropertyKey): boolean {
  return typeof key === "string" && UNSAFE_KEYS.has(key);
}

/**
 * True for records that are safe to recurse into. Class instances and
 * built-ins are opaque values: replacing them is both safer and less
 * surprising than guessing at their internal structure.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** True for an own enumerable property, decided without reading it. */
export function isEnumerable(source: object, key: PropertyKey): boolean {
  return Object.prototype.propertyIsEnumerable.call(source, key);
}

/** Own enumerable string and symbol keys, matching object-spread semantics. */
export function enumerableOwnKeys(source: object): PropertyKey[] {
  return Reflect.ownKeys(source).filter((key) => isEnumerable(source, key));
}

/**
 * The value a field contributes at any position the fold interprets, or
 * undefined when it is unmentioned. A field holding undefined is unmentioned,
 * just as JSON drops it, so that spreading partials never clobbers.
 */
export function mentionedValue(record: object, key: PropertyKey): unknown {
  // Unsafe keys are rejected before the read: a key the fold refuses to
  // follow must not be followed to classify the delta either.
  if (isUnsafeKey(key)) return undefined;
  return Object.hasOwn(record, key) ? (record as Record<PropertyKey, unknown>)[key] : undefined;
}

/** Shallow-copy a plain record without changing its prototype. */
export function copyPlainObject(source: Record<string, unknown>): Record<string, unknown> {
  // Both forms create own data properties, so an own '__proto__' key stays
  // inert data: spread defines them by construction, and assign's writes find
  // no inherited setter on a null-prototype target.
  return Object.getPrototypeOf(source) === null
    ? Object.assign(Object.create(null) as Record<string, unknown>, source)
    : { ...source };
}
