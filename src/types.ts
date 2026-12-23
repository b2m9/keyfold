type Delete = typeof import("./operators.js").DELETE;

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
}

/**
 * `MergeOptions` checked against the state type `T`, for a declaration
 * written `const options = { ... } satisfies CheckedMergeOptions<State>`.
 *
 * In a fresh object literal, each written path names a position of `T` with
 * the right shape, as far as the state gives named fields. Each identity at a
 * named list is a declared, required `string | number` field of every
 * non-nullish item type at that path. It does not cover:
 *
 * - consistency between policies, which the factories validate when created;
 * - spreads, computed strings, and options not declared with `satisfies`;
 * - open positions, where any continuation and identity passes: an `unknown`
 *   field; the items of an `unknown[]` list (though not fields of the list
 *   itself); a type already entered on the current path; and depth 10;
 * - dictionary entries: outside open positions, a path through an index
 *   signature's keys, or through a named field such a signature also matches,
 *   is rejected; the dictionary field itself is checked like any other. Use
 *   plain `MergeOptions` for such paths;
 * - an identity field typed `any`, which counts as `string | number`;
 * - an `undefined` identity written at a named list, which only
 *   `exactOptionalPropertyTypes` rejects;
 * - runtime compatibility of every variant: a list that may hold `null`
 *   items, or a field that is a list in one variant and an object in another,
 *   is accepted and can still throw at merge;
 * - states too wide and deep for the compiler, where the escape is plain
 *   `MergeOptions`.
 *
 * The factories still validate every path when they are created.
 */
export type CheckedMergeOptions<T, Atomic = never> =
  // Untyped and `any` states have no fields to check against.
  unknown extends T ? MergeOptions : CheckedOptions<T, Atomic>;

// Object type aliases, not interfaces: a private interface would leak into a
// consumer's emitted declarations by a name it cannot import.
type CheckedOptions<T, Atomic> = {
  readonly keyBy?: KeyByOf<PolicyPath<T, Atomic>>;
  readonly replace?: readonly ReplacePath<PolicyPath<T, Atomic>>[];
};

/** One path a policy may name, with the identity fields it offers as a list. */
type PolicyPathEntry<Path extends string, Id> = { readonly path: Path; readonly id: Id };

// Below an unknown or truncated position any continuation is open, but only
// past a real boundary, so a misspelled sibling of the field is still caught.
type OpenPath<Path extends string> = PolicyPathEntry<
  Path | `${Path}.${string}` | `${Path}[]` | `${Path}[].${string}`,
  string
>;

// Enumeration is exponential in a recursive type's branching, so it enters an
// object type once per path and stops at a fixed depth. Below that, paths are
// open rather than rejected: truncation stops checking but never refuses a
// valid path.
type Depth = [never, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

// A state with no object arrays offers no list to key; an empty mapped type
// would read as `{}` and accept any record. Finite paths are optional keys,
// but template patterns stay required index signatures: an optional one adds
// `undefined` to its values, which the factories refuse, so a declared value
// would no longer forward to them.
type KeyByOf<E> = [KeyedPath<E>] extends [never]
  ? Readonly<Record<string, never>>
  : {
      readonly [Entry in E as Exclude<KeyedPath<Entry>, Pattern<KeyedPath<Entry>>>]?: IdOf<Entry>;
    } & {
      readonly [Entry in E as Pattern<KeyedPath<Entry>>]: IdOf<Entry>;
    };
type Pattern<P extends string> = P extends unknown
  ? {} extends Record<P, never>
    ? P
    : never
  : never;
type KeyedPath<E> =
  E extends PolicyPathEntry<infer Path, infer Id> ? ([Id] extends [never] ? never : Path) : never;
type IdOf<E> = E extends PolicyPathEntry<string, infer Id> ? Id : never;
type ReplacePath<E> = E extends PolicyPathEntry<infer Path, unknown> ? Path : never;

type PolicyPath<T, Atomic> = ObjectPaths<T, Atomic, "", 10, never>;

// An open element is still inside a list: only the items are open, and `[]`
// itself can be replaced but not keyed.
type OpenItem<Path extends string> =
  | PolicyPathEntry<Path, never>
  | PolicyPathEntry<`${Path}.${string}`, string>;

type Join<Path extends string, Key extends string | number> = Path extends ""
  ? `${Key}`
  : `${Path}.${Key}`;

// A field's possible values are walked as one set across union variants, so
// a path appears once and its identity must hold for every possible item.
type ObjectPaths<T, Atomic, Path extends string, D extends number, Seen> = [D] extends [never]
  ? OpenPath<Path>
  : VariantPaths<Mergeable<T, Atomic>, Atomic, Path, D, Seen>;

type VariantPaths<V, Atomic, Path extends string, D extends number, Seen> = [V] extends [never]
  ? never
  : | (true extends IsSeen<V, Seen> ? OpenPath<Path> : never)
    | FieldsOf<Unseen<V, Seen>, Atomic, Path, D, Seen>;

// An index signature's keys are not offered: a template can match dots, so its
// pattern would also match paths into named siblings, and which named fields a
// pattern covers is not decided here. A named field the signature absorbs goes
// with it.
type FieldsOf<V, Atomic, Path extends string, D extends number, Seen> = [V] extends [never]
  ? never
  : {
      [Key in VariantKey<V>]-?: Key extends Unaddressable
        ? never
        : {} extends Record<Key, never>
          ? never
          : FieldPaths<
              Exclude<ValueAt<V, Key>, null | undefined>,
              Atomic,
              Join<Path, Key>,
              Depth[D],
              Seen | V
            >;
    }[VariantKey<V>];

type Mergeable<T, Atomic> = T extends unknown
  ? IsMergeable<T, Atomic> extends true
    ? T
    : never
  : never;
type Unseen<V, Seen> = V extends unknown ? (true extends IsSeen<V, Seen> ? never : V) : never;
// Keys are compared by their runtime spelling, as the merge reads them, so `0`
// and `"0"` are one field.
type VariantKey<V> = V extends unknown ? Spelling<keyof V> : never;
type Spelling<Key> = Key extends string | number ? `${Key}` : never;
// A named key reads only the field it spells.
type ValueAt<V, Key extends string> = V extends unknown
  ? Key extends keyof Named<V>
    ? Named<V>[Key]
    : never
  : never;
type Named<V> = { [K in keyof V as Spelling<K>]: V[K] };

// The path grammar has no escaping, and the merger rejects reserved names.
type Unaddressable =
  | ""
  | `${string}${"." | "[" | "]"}${string}`
  | "__proto__"
  | "constructor"
  | "prototype"
  | "$delete"
  | "$all";

type FieldPaths<Value, Atomic, Path extends string, D extends number, Seen> =
  | PolicyPathEntry<Path, never>
  | (unknown extends Value
      ? OpenPath<Path>
      : | ItemPaths<Exclude<ElementOf<Value>, null | undefined>, Atomic, Path, D, Seen>
        | ObjectPaths<Exclude<Value, readonly unknown[]>, Atomic, Path, D, Seen>);

/** Every item any array variant of the field can hold. */
type ElementOf<Value> = Value extends readonly (infer Item)[] ? Item : never;

type ItemPaths<Item, Atomic, Path extends string, D extends number, Seen> = [Item] extends [never]
  ? never
  : unknown extends Item
    ? PolicyPathEntry<Path, string> | OpenItem<`${Path}[]`>
    : [IsMergeable<Item, Atomic>] extends [true]
      ? | PolicyPathEntry<Path, IdentityField<Item>>
        | PolicyPathEntry<`${Path}[]`, never>
        | ObjectPaths<Item, Atomic, `${Path}[]`, D, Seen>
      : never;

type IsSeen<T, Seen> = T extends unknown ? IsSeenOne<T, Seen> : never;
type IsSeenOne<T, Seen> = Seen extends unknown
  ? [T] extends [Seen]
    ? [Seen] extends [T]
      ? true
      : false
    : false
  : false;

/**
 * Declared fields every possible item holds as a required string or number:
 * the merge throws on an item without its identity. It resolves through
 * `infer` so that an error lists the candidate fields, not this alias's name.
 */
type IdentityField<Item> = {
  [Key in DeclaredKey<Item>]-?: Key extends Unaddressable
    ? never
    : [Item] extends [Record<Key, string | number>]
      ? Key
      : never;
}[DeclaredKey<Item>] extends infer Field
  ? Field
  : never;

// An index signature, template patterns included, is not a field every item
// holds, and would swallow the declared keys of an open record.
type DeclaredKey<T> = keyof {
  [Key in keyof T as {} extends Record<Key, never> ? never : Spelling<Key>]: 0;
};

type IsMergeable<Value, Atomic> = Value extends Atomic
  ? false
  : IsKnownOpaque<Value> extends true
    ? false
    : Value extends readonly unknown[]
      ? false
      : Value extends object
        ? true
        : false;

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
 * is a plain item, so the runtime checks every entry of a keyed list. Elsewhere
 * `$all` throws in an object the fold interprets and is data in a replacement.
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

// A direct entry removes by omission, so it never carries a tombstone, not even
// where the item type declares the field.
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

type DeltaObject<T extends object, Atomic, Keyed extends boolean> =
  | ({
      readonly [Key in keyof T]?:
        | Delta<T[Key], Atomic, Keyed>
        | undefined
        | ({} extends Pick<T, Key> ? Delete : never);
    } & OperatorFree<T>)
  // A record that declares an operator name lives in a replacement, so it is
  // sent whole, still without a name it does not declare.
  | (Extract<OperatorName, DeclaredKey<T>> extends never
      ? never
      : T & { readonly [Name in Exclude<OperatorName, DeclaredKey<T>>]?: undefined });

type OperatorName = "$delete" | "$all";

// Operator names are never fields of a delta: without this, a required
// dictionary would accept DELETE, and any dictionary a misplaced `$all`. A type
// with no known fields takes any object and stays open.
type OperatorFree<T> = [keyof T] extends [never]
  ? unknown
  : { readonly [Name in OperatorName]?: undefined };

// The type cannot know which field is the identity, so it admits them all;
// the runtime requires exactly the identity.
type ItemDelete<Element> = { readonly [Key in keyof Element]?: Element[Key] | undefined } & Delete;

type DeltaItem<Element, Atomic, Keyed extends boolean> = Element extends Atomic
  ? Element
  : IsKnownOpaque<Element> extends true
    ? Element
    : Element extends object
      ? Delta<Element, Atomic, Keyed> | ItemDelete<Element>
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
