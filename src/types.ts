type Delete = typeof import("./sentinels.js").DELETE;

export interface MergeOptions {
  /**
   * Maps a list path to its identity field. Identity values must be strings
   * or finite numbers other than -0 and are matched without coercion.
   *
   * @example `{ "order.items": "id" }`
   */
  readonly keyBy?: Readonly<Record<string, string>>;

  /**
   * Paths that replace wholesale instead of merging. A trailing `[]` swaps
   * matched keyed-list items while preserving identity reconciliation.
   */
  readonly replace?: readonly string[];

  /** Interpret `DELETE_TOKEN` as a field delete at interpreted positions. */
  readonly wireDeletes?: boolean;
}

/**
 * A recursive partial update of `T`.
 *
 * `DELETE` is intentionally limited to optional properties: deleting a
 * required property would make the promised `T` return type untrue. The type
 * cannot know which arrays are keyed, so object array items admit tombstones;
 * merge-time validation applies the configured policy. Pass custom class and
 * opaque value types as `Atomic` so deltas require their complete value.
 *
 * `Keyed` admits `{ $all: [...] }` complete lists at every array of object
 * elements, unless the element type is wholly `Atomic` or a known opaque type.
 * Like `$delete`, it cannot say which arrays are keyed or whether each entry
 * is a plain item, so the runtime checks every entry; at an unkeyed path it
 * takes one as data and replaces the array with an object.
 */
export type Delta<T, Atomic = never, Keyed extends boolean = false> = T extends Atomic
  ? T
  : T extends readonly unknown[]
    ? DeltaArray<T, Atomic, Keyed>
    : IsKnownOpaque<T> extends true
      ? T
      : T extends object
        ? DeltaObject<T, Atomic, Keyed>
        : T;

type DeltaArray<ArrayType extends readonly unknown[], Atomic, Keyed extends boolean> =
  | (ArrayType extends (infer Element)[]
      ? DeltaItem<Element, Atomic, Keyed>[]
      : readonly DeltaItem<ArrayType[number], Atomic, Keyed>[])
  | (Keyed extends true ? CompleteList<ArrayType[number], Atomic> : never);

// A direct entry removes by omission, so it never carries a tombstone; the
// intersection also rejects one held in a variable, which excess-property
// checks miss.
type CompleteList<Element, Atomic> = [Element] extends [Atomic]
  ? never
  : IsKnownOpaque<Element> extends true
    ? never
    : [Element] extends [object]
      ? {
          readonly $all: readonly (
            | (Delta<Element, Atomic, true> & { readonly $delete?: undefined })
            | string
            | number
          )[];
        }
      : never;

type DeltaObject<T extends object, Atomic, Keyed extends boolean> = {
  readonly [Key in keyof T]?:
    | Delta<T[Key], Atomic, Keyed>
    | undefined
    | ({} extends Pick<T, Key> ? Delete : never);
};

type DeltaItem<Element, Atomic, Keyed extends boolean> = Element extends Atomic
  ? Element
  : IsKnownOpaque<Element> extends true
    ? Element
    : Element extends object
      ? Delta<Element, Atomic, Keyed> & { readonly $delete?: true | undefined }
      : Element;

/** Structurally distinctive built-ins that the runtime fold never enters. */
type KnownOpaque =
  | ((...args: never[]) => unknown)
  | ArrayBuffer
  | ArrayBufferView
  | Date
  | Promise<unknown>
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>
  | RegExp
  | WeakMap<object, unknown>
  | WeakSet<object>;

type IsKnownOpaque<T> = T extends KnownOpaque ? true : IsBuiltinError<T>;

// Error is unusually structural. Match its built-in surface exactly so plain
// error payload records keep their recursive delta shape.
type IsBuiltinError<T> = T extends Error
  ? Error extends T
    ? Exclude<keyof T, keyof Error> extends never
      ? Exclude<keyof Error, keyof T> extends never
        ? true
        : false
      : false
    : false
  : false;
