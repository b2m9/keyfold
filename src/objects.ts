/** Keys a recursive merge must never follow. */
export const UNSAFE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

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

/** Own enumerable string and symbol keys, matching object-spread semantics. */
export function enumerableOwnKeys(source: object): PropertyKey[] {
  return Reflect.ownKeys(source).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(source, key),
  );
}

/**
 * The value a field contributes at any position the fold interprets, or
 * undefined when it is unmentioned. A field holding undefined is unmentioned
 * so that spreading partials never clobbers, and a field JSON drops means
 * nothing in memory either.
 */
export function mentionedValue(record: object, key: PropertyKey): unknown {
  // Unsafe keys are rejected before the read: a key the fold refuses to
  // follow must not be followed to classify the delta either.
  if (typeof key === "string" && UNSAFE_KEYS.has(key)) return undefined;
  return Object.hasOwn(record, key) ? (record as Record<PropertyKey, unknown>)[key] : undefined;
}

/** Shallow-copy a plain record without changing its prototype. */
export function copyPlainObject(source: Record<string, unknown>): Record<string, unknown> {
  const target = Object.create(Object.getPrototypeOf(source)) as Record<string, unknown>;
  const sourceByKey = source as Record<PropertyKey, unknown>;

  for (const key of enumerableOwnKeys(source)) {
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: true,
      value: sourceByKey[key],
      writable: true,
    });
  }

  return target;
}
