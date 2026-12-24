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
 * A partial update of `T` for a merger with the options type `O`, as in
 * `Delta<State, typeof options>`. Declare shared options `as const`, since only
 * their literal type says which path a policy names.
 *
 * Objects take any subset of their fields. A `keyBy` list takes patches and
 * tombstones that carry the identity, or `{ $all: [...] }`. An unkeyed array, a
 * `replace` path and an `Atomic` value are sent whole. `DELETE` is limited to
 * optional fields, since deleting a required one would make `T` untrue.
 *
 * A delta patches one variant of a union, and which one the base holds stays
 * unchecked, as does the member of a union of list types that a patch list lands
 * on. Put a union that switches variants under `replace`: its delta is then the
 * whole new variant.
 *
 * Where the policy is unknown, as with a `MergeOptions` annotation, or names one
 * entry of a dictionary, each value it could reach is sent whole.
 *
 * It cannot know the base: a partial value folded onto an absent item, entry
 * or record leaves it incomplete.
 */
export type Delta<T, O extends MergeOptions = {}, Atomic = never> = unknown extends T
  ? T
  : ObjectDelta<Mergeable<T, Atomic>, Rules<O>, Atomic>;

/**
 * The delta a differ returns, for a merger with the same state and options
 * types. Its fields are not readable through the type: a differ may emit a
 * delete, `{ $all }`, or a partial record at any of them, whatever the field's
 * own type is.
 *
 * Share one literal options value between the two: types cannot tell apart two
 * values of a wider options type, such as `MergeOptions`.
 */
export declare class GeneratedDelta<T, O extends MergeOptions = {}> {
  // Protected members keep the type nominal and, unlike private ones, survive in
  // emitted declarations. Symbols keep them apart from the fields of any state.
  protected readonly [state]: (state: T) => T;
  protected readonly [policy]: (policy: Policy<O>) => Policy<O>;
}

declare const state: unique symbol;
declare const policy: unique symbol;

// Every option is spelled out, since `{}` and `MergeOptions` are assignable to
// each other yet are different policies, and `keyof` tells `keyBy: {}` from a
// record of unknown paths the same way. A missing option is `[]`, which no pair
// is assignable to even without strict null checks. The `-?` over `keyof O` makes
// TypeScript compare this result: it would otherwise take two mergers or differs
// for one type once their options are assignable.
type Policy<O> = O extends unknown
  ? {
      readonly [Option in keyof MergeOptions | keyof O]-?: Option extends keyof O
        ? [O[Option], keyof O[Option]]
        : [];
    }
  : never;

/** An immutable fold of one delta into one state. */
export interface Merger<T, O extends MergeOptions = {}, Atomic = never> {
  (base: T, delta: Delta<T, O, Atomic> | GeneratedDelta<T, O>): T;
}

/** A merger without options. */
export interface PlainMerger<T, Atomic = never> extends Merger<T, {}, Atomic> {
  /** Returns a new merger with the options. This one stays without. */
  readonly with: <const O extends MergeOptions>(
    options: CheckedOptions<T, O, Atomic>,
  ) => Merger<T, O, Atomic>;
}

/** Derives the delta that folds one state into another. */
export interface Differ<T, O extends MergeOptions = {}> {
  (base: T, next: T): GeneratedDelta<T, O>;
}

/** A differ without options. */
export interface PlainDiffer<T, Atomic = never> extends Differ<T> {
  /** Returns a new differ with the options. This one stays without. */
  readonly with: <const O extends MergeOptions>(
    options: CheckedOptions<T, O, Atomic>,
  ) => Differ<T, O>;
}

// --- Path checking ---------------------------------------------------------

/**
 * The options type `O` with each literal path checked against the state `T`,
 * as `with` takes it: a path names a position of `T`, and an identity is
 * a required `string | number` field of every item the list can hold. Paths
 * below an `unknown` field and paths without a literal type pass unchecked.
 *
 * Exported so that a consumer's emitted declarations can name it. Inlined, it
 * expands without end.
 */
export type CheckedOptions<T, O extends MergeOptions, Atomic = never> = [O] extends [never]
  ? O // Never taken: it is where TypeScript infers O, with its literals, from.
  : {
      readonly keyBy?: CheckedKeyBy<T, Option<O, "keyBy">, Atomic>;
      readonly replace?: CheckedReplace<T, Option<O, "replace">, Atomic>;
    } &
      // Every option `O` names must be passed, and a misspelled one is refused.
      { readonly [Option in keyof O]: unknown } & {
      readonly [Option in Exclude<KeyOf<O>, keyof MergeOptions>]?: never;
    };

// The keys of every member. A valid member of a union would otherwise hide a
// wrong path in another, which is assignable to it.
type KeyOf<V> = V extends unknown ? keyof V : never;

// What an option holds when it is there. One that `O` lacks has to be missing:
// `options ?? {}` has the type `{}`, which would otherwise hide a policy.
type Option<O, Name extends keyof MergeOptions> = O extends MergeOptions
  ? Name extends keyof O
    ? Exclude<O[Name], undefined>
    : never
  : never;

// Walks each written path instead of enumerating every path of `T`, so its cost
// follows the policy, and a recursive state needs no depth limit. Paths near a
// misspelled one join the keys, which is what editors complete from.
type CheckedKeyBy<T, K, Atomic> =
  IsExact<keyof K> extends true
    ? {
        readonly [P in keyof K]: CheckedIdentity<
          K[P],
          IdentityAt<T, `${P & (string | number)}`, Atomic>,
          NearPath<T, `${P & (string | number)}`, Atomic>
        >;
      } & {
        readonly [P in Exclude<Unlisted<T, keyof K, Atomic> | KeyOf<K>, keyof K>]?: IdentityAt<
          T,
          `${P & (string | number)}`,
          Atomic
        >;
      }
    : K;

type CheckedIdentity<Name, Allowed, Nearby> = [Allowed] extends [never]
  ? NoSuchList<Nearby>
  : [Name] extends [Allowed]
    ? Name
    : string extends Name
      ? NeedsAsConst<Allowed>
      : Allowed;

type Unlisted<T, P, Atomic> = P extends string
  ? [IdentityAt<T, P, Atomic>] extends [never]
    ? NearPath<T, P, Atomic>
    : never
  : never;

type CheckedReplace<T, Paths extends readonly unknown[], Atomic> = {
  readonly [I in keyof Paths]: CheckedPath<T, Paths[I], Atomic>;
};

type CheckedPath<T, P, Atomic> = P extends string
  ? IsExact<P> extends true
    ? [At<T, P, Atomic>] extends [never]
      ? NearPath<T, P, Atomic>
      : P
    : P
  : P;

/** Names the cause when shared options lost their literal types, for the compiler's message. */
interface NeedsAsConst<Identity> {
  readonly identity: Identity;
}

/** Names the paths near a `keyBy` path that is no list, for the compiler's message. */
interface NoSuchList<Nearby> {
  readonly nearby: Nearby;
}

type IdentityAt<T, Path extends string, Atomic> = IdentityField<
  ItemOf<At<T, Path, Atomic>, Atomic>
>;

// Every possible item holds the field as a required string or number: the
// merge throws on an item without its identity.
type IdentityField<Item, Name = NamedField<Item>> = [Item] extends [never]
  ? never
  : unknown extends Item
    ? string
    : Name extends string
      ? [Item] extends [Record<Name, string | number>]
        ? Name
        : never
      : never;

// An index signature is not a field every item holds, and would swallow the
// declared names of an open record.
type NamedField<V> = keyof {
  [K in keyof V as {} extends Record<K, 0> ? never : NameOf<K>]: 0;
};

type At<T, Path extends string, Atomic> = Path extends `${infer Head}.${infer Rest}`
  ? At<StepInto<T, Head, Atomic>, Rest, Atomic>
  : StepInto<T, Path, Atomic>;

type StepInto<T, Segment extends string, Atomic> = Segment extends `${infer Name}[]`
  ? ItemOf<FieldAt<T, Name, Atomic>, Atomic>
  : FieldAt<T, Segment, Atomic>;

// Unlike NonNullable, it leaves unknown unknown.
type Present<V> = Exclude<V, null | undefined>;

type FieldAt<T, Name extends string, Atomic> = unknown extends T
  ? T
  : FieldNamed<Mergeable<T, Atomic>, Name>;

/** The fields that a path or identity can mean: a string cannot tell `0` from `"0"`. */
type FieldNamed<V, Name extends string> = V extends unknown ? ValueAt<V, KeyNamed<V, Name>> : never;
type KeyNamed<V, Name extends string> = Extract<Spelling<Name>, keyof V>;
type Spelling<Name extends string> =
  | Name
  | (Name extends `${infer Index extends number}` ? Index : never);

// Distributes, since an index signature answers even a `never` key.
type ValueAt<V, K extends keyof V> = K extends unknown ? Present<V[K]> : never;

type ItemOf<List, Atomic> = unknown extends List
  ? List
  : (List extends readonly (infer Item)[] ? Present<Item> : never) extends infer Item
    ? [Item] extends [Mergeable<Item, Atomic>]
      ? Item
      : never
    : never;

/** Every path that shares the written one's deepest valid parent, itself included if valid. */
type NearPath<T, Path extends string, Atomic> = unknown extends T
  ? string
  : Path extends `${infer Head}.${infer Rest}`
    ? [Mergeable<StepInto<T, Head, Atomic>, Atomic>] extends [never]
      ? SegmentsOf<Mergeable<T, Atomic>, Atomic>
      : `${Head}.${NearPath<StepInto<T, Head, Atomic>, Rest, Atomic>}`
    : SegmentsOf<Mergeable<T, Atomic>, Atomic>;

type SegmentsOf<V, Atomic> = V extends unknown
  ? {
      [K in keyof V]-?: K extends string | number
        ? NameOf<K> | ([ItemOf<Present<V[K]>, Atomic>] extends [never] ? never : `${K}[]`)
        : never;
    }[keyof V]
  : never;

/** A field as a path spells it; the grammar has no escaping, and reserved names are never policy. */
type NameOf<K> = K extends string | number
  ? `${K}` extends
      | ""
      | `${string}${"." | "[" | "]"}${string}`
      | "__proto__"
      | "constructor"
      | "prototype"
      | "$delete"
      | "$all"
    ? never
    : `${K}`
  : never;

// --- Policy ----------------------------------------------------------------

// A policy is a union of paths, each spelled as dot-separated edges that end in
// the rule: `[by.<identity>` or `[swap`. A bracket never occurs in a field name,
// so neither ending collides with one. Walking a field strips its edge from the
// paths that share it, as the compiled policy tree does at run time. Below the
// last rule nothing is left, so a recursive state reaches a type it has already
// seen instead of a new one per path.
type Rules<O> = KeyRules<O> | ReplaceRules<O>;

// A rule the type cannot be sure of is left out: its list then takes whole items
// and no operator, which fits the state keyed or not, unless an item declares
// `$delete`. An optional `keyBy` counts as unsure. A record spread over a
// literal path goes unseen, since TypeScript types it as if it held nothing.
type KeyRules<O> = [O] extends [{ readonly keyBy: infer K }]
  ? false extends (K extends unknown ? IsExact<keyof K> : never)
    ? never
    : KeyRule<K, keyof K>
  : never;
type KeyRule<K, P extends keyof K> = P extends string | number
  ? IsSingle<K[P]> extends true
    ? `${Edges<`${P}`>}.[by.${K[P] & string}`
    : never
  : never;

// A path that may be replaced takes a whole value, so that a swap loses nothing.
// An unknown one could be any field, so `[open` swaps them all.
type ReplaceRules<O> = ReplaceRule<Option<O, "replace">>;
type ReplaceRule<Paths> = Paths extends readonly (infer P extends string)[]
  ? P extends unknown
    ? IsExact<P> extends true
      ? `${Edges<P>}.[swap`
      : "[open"
    : never
  : never;

/** False for `string` and template patterns, which name no single path. */
type IsExact<S> = S extends string | number ? ({} extends Record<S, 0> ? false : true) : false;

/** True for one literal, since a union of them does not say which one holds. */
type IsSingle<S, Each = S> = [S] extends [never]
  ? false
  : Each extends unknown
    ? [S] extends [Each]
      ? IsExact<S>
      : false
    : never;

type Edges<P extends string> = P extends `${infer Name}[]${infer Rest}`
  ? `${Name}.[]${Edges<Rest>}`
  : P;

/** The rest of each path, by its first edge. Indexed once, or every field would scan every path. */
type Tree<R extends string> = {
  [P in R as P extends `${infer Edge}.${string}` ? Edge : P]: P extends `${string}.${infer Rest}`
    ? Rest
    : never;
};

// An index signature stands for every key at once, so a rule on one entry makes
// the type unable to tell whether this entry has it.
type Step<R extends string, Edge extends string> = "[open" extends R
  ? "[swap"
  : IsExact<Edge> extends true
    ? Tree<R> extends { readonly [E in Edge]: infer Rest extends string }
      ? Rest
      : never
    : [Extract<keyof Tree<R>, Edge>] extends [never]
      ? never
      : "[swap";
type StepField<R extends string, K> = K extends string | number ? Step<R, `${K}`> : never;

// --- Positions -------------------------------------------------------------

type ValueDelta<V, R extends string, Atomic> = "[swap" extends R
  ? Whole<V>
  : unknown extends V
    ? V
    : V extends Leaf<Atomic>
      ? Whole<V>
      : V extends readonly (infer Item)[]
        ? [Step<R, "[by">] extends [never]
          ? V
          : ListDelta<Present<Item>, Step<R, "[]">, Step<R, "[by">, Atomic>
        : IsOpaque<V> extends true
          ? Whole<V>
          : [Step<R, "[by">] extends [never]
            ? Fields<V, R, Atomic>
            : never;

// A whole value beside DELETE. Beside other fields the marker would be stored as
// data, and a dictionary would take DELETE for one more entry. Only a record that
// declares `$delete` holds one, and a type with no known fields takes anything.
type Whole<V> = V extends Scalar | readonly unknown[]
  ? V
  : [keyof V] extends [never]
    ? V
    : "$delete" extends keyof V
      ? false extends IsExact<keyof V>
        ? V & Unmarked
        : V
      : V & Unmarked;

type Unmarked = { readonly $delete?: undefined };

type ObjectDelta<V, R extends string, Atomic> = V extends unknown ? Fields<V, R, Atomic> : never;

// A type with no known fields, such as `object`, takes any object.
type Fields<V, R extends string, Atomic> = [keyof V] extends [never]
  ? V
  : {
      readonly [K in keyof V]?:
        | ValueDelta<V[K], StepField<R, K>, Atomic>
        | undefined
        | ({} extends Pick<V, K> ? DeleteOf<V[K]> : never);
    } & NoOperator;

// A delete mentions nothing else. TypeScript reports an extra field only on a
// fresh literal, so the fields of a record are ruled out by name.
type DeleteOf<V> = Delete & { readonly [K in Lacking<V> | "$all"]?: undefined };
type Lacking<V> = V extends Scalar | readonly unknown[]
  ? never
  : keyof { [K in keyof V as Delete extends Record<K, unknown> ? never : K]: 0 };

// Operator names are never fields of a delta: without this, a required
// dictionary would accept DELETE, and any dictionary a misplaced `$all`.
type NoOperator = Unmarked & { readonly $all?: undefined };

type ListDelta<Item, R extends string, Id extends string, Atomic> =
  | readonly (ItemDelta<Item, R, Id, Atomic> | Tombstone<Item, Id>)[]
  | (Unmarked & {
      readonly $all: readonly (ItemDelta<Item, R, Id, Atomic> | FieldNamed<Item, Id>)[];
    });

// An item that is no object throws in a keyed list, so it is not offered. A
// direct `$all` entry removes by omission, so no entry carries a marker.
type ItemDelta<Item, R extends string, Id extends string, Atomic> = unknown extends Item
  ? Item
  : Item extends object
    ? "[swap" extends R
      ? Item & Unmarked
      : Item extends Atomic
        ? Item
        : Pick<Item, KeyNamed<Item, Id>> & Fields<Item, R, Atomic>
    : never;

type Tombstone<Item, Id extends string> = Item extends unknown
  ? Delete & { readonly [K in KeyNamed<Item, Id>]: Item[K] }
  : never;

type Scalar = string | number | boolean | bigint | symbol | null | undefined;
type Leaf<Atomic> = Scalar | KnownOpaque | Atomic;
type Mergeable<V, Atomic> = V extends Leaf<Atomic> | readonly unknown[]
  ? never
  : IsOpaque<V> extends true
    ? never
    : V;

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

// Error is unusually structural. Match its built-in fields exactly so plain
// error payload records keep their recursive delta shape.
type IsOpaque<V> = V extends Error
  ? [keyof V, keyof Error] extends [keyof Error, keyof V]
    ? true
    : false
  : false;
