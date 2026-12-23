# @b2m9/keyfold

Fold partial deltas into a nested state tree: **JSON Merge Patch that understands your keyed lists.**

Partial payloads and arrays are an awkward combination. `lodash.merge` matches arrays by index, so this update:

```ts
const base = {
  items: [
    { id: "a", quantity: 1 },
    { id: "b", quantity: 3 },
  ],
};
const delta = { items: [{ id: "b", quantity: 5 }] };
```

can corrupt the list into two `b` items. JSON Merge Patch (RFC 7396) avoids the corruption only by treating every array as opaque and replacing it wholesale, so the standard abandons you the moment your state has keyed lists. `keyfold` matches configured lists by identity instead:

```ts
import { createMerger } from "@b2m9/keyfold";

const merge = createMerger<typeof base>({ keyBy: { items: "id" } });

merge(base, delta).items;
// [{ id: "a", quantity: 1 }, { id: "b", quantity: 5 }]
```

`keyfold` applies partial updates to plain state trees, immutably and with zero dependencies. Objects merge, keyed lists reconcile, unkeyed arrays and scalars replace, and deletes are explicit. A differ runs the other way: it derives the delta between two states.

Use it for websocket reducers, optimistic UI reconciliation, form autosave, configurator recalculation, and other places where partial updates from a single authoritative source land in nested, keyed state. Normalizing caches such as Apollo, Relay, and RTK Query already do this internally; `keyfold` is for the state they don't hold.

## Install

```sh
npm install @b2m9/keyfold
```

`keyfold` is a typed, tree-shakeable ESM package with no runtime dependencies.

## Usage

```ts
import { createMerger, DELETE, type CheckedMergeOptions } from "@b2m9/keyfold";

interface OrderState {
  order: {
    customer: { name: string; tier?: string };
    coupon?: string;
    items: Array<{
      id: string;
      sku: string;
      quantity: number;
      tags?: string[];
    }>;
  };
}

const options = {
  keyBy: { "order.items": "id" },
} satisfies CheckedMergeOptions<OrderState>;

const merge = createMerger<OrderState>(options);

const next = merge(state, {
  order: {
    customer: { tier: "platinum" },
    coupon: DELETE,
    items: [
      { id: "b", quantity: 5, tags: ["rush"] },
      { id: "a", $delete: true },
    ],
  },
});
```

Declaring options with `satisfies CheckedMergeOptions<OrderState>` checks their paths against the state type, so a misspelled `"order.itmes"` fails to compile. The original `state` is untouched. Unmentioned object fields and list items survive, matching items are folded at their existing positions, new items append, and tombstones remove whole items. Untouched sibling subtrees retain their references.

### Complete lists

A list delta patches the items it names. To declare the whole list instead, wrap its entries in `{ $all: [...] }`: the result holds exactly those items, in that order.

```ts
interface Board {
  cards: Array<{ id: number; title: string }>;
}

const boardOptions = { keyBy: { cards: "id" } } satisfies CheckedMergeOptions<Board>;
const mergeBoard = createMerger<Board>(boardOptions);

const board = {
  cards: [
    { id: 1, title: "A" },
    { id: 2, title: "B" },
    { id: 3, title: "C" },
  ],
};

mergeBoard(board, { cards: { $all: [3, 1, { id: 4, title: "D" }] } }).cards;
// [{ id: 3, title: "C" }, { id: 1, title: "A" }, { id: 4, title: "D" }]
```

That covers what a patch cannot say: a new order (a kanban column, a playlist), a full membership where the producer does not know which stale items the client holds (who is online, search results), and a clear, spelled `{ $all: [] }`.

- A bare identity (`3`) keeps that base item by reference. It must exist in the base, since it carries no item to insert.
- An object entry folds onto the base item with its identity, or inserts, exactly like a list-delta item. Nested lists inside it follow their own form, so a nested list delta still takes tombstones.
- Base items the entries omit are removed. A direct entry that mentions `$delete` throws, since omission already removes it.
- Duplicate identities, invalid identities, and any other entry throw `KeyfoldMergeError`.

`$all` must be the only field the wrapper mentions, and it must be an array; `undefined` fields and unsafe keys are unmentioned, as everywhere. At a keyed path, any other plain object except a delete throws, `{}` included: it is a mistyped operator, not data to merge. `DELETE` still removes the field, and `undefined` leaves it unmentioned. At any other position the fold interprets, a mentioned `$all` throws; inside a replacement or an unkeyed array it is data.

A complete list is data, not an operator that can miss: it always leaves an array at its field, materializing one over an absent or wrong-shaped value. It returns the base list by reference only when it restates every item in place.

### Diffing states

A differ inverts the merger: given the state a recipient holds and the state it should hold, it returns the delta that folds one into the other.

```ts
import { createDiffer, createMerger, type CheckedMergeOptions } from "@b2m9/keyfold";

const options = { keyBy: { cards: "id" } } satisfies CheckedMergeOptions<Board>;
const diff = createDiffer<Board>(options);
const merge = createMerger<Board>(options);

const next = merge(board, diff(board, snapshot));
```

`next` holds the same data as `snapshot`, and keeps `board`'s reference wherever the data did not change, so a UI that memoizes on references can skip the rows that stayed the same. That serves three uses:

- **Resync.** After a dropped connection, the client diffs its own state against the snapshot it receives and merges the result, rather than replacing its whole state.
- **Server push.** The server sends `diff(lastSent, current)` instead of the full state.
- **Debugging.** A diff shows what an action changed.

A delta is correct only against the data it was diffed from, so the recipient must hold `base`'s data. Diff against a version both sides agree on or, for resync, diff on the recipient itself. A client that missed an update and then receives `{ $all: [2, 1] }` keeps its stale row 1.

The delta mentions only what changed:

- Positions whose data did not change are unmentioned, so diffing a state against a deep copy of its plain data yields `{}`. A cloned `Date` or other opaque leaf is a new value and is sent.
- Objects are diffed field by field, and a removed field becomes `DELETE`. An empty object or list that must appear is sent as `{}` or `[]`.
- A changed scalar is sent as is. Non-plain values, unkeyed arrays and `replace` values are sent whole, by reference, when their data changed.
- A keyed list that only updates items and appends new ones becomes a patch list of just those entries. When items are removed, the differ may add a tombstone per removed item to the patch list, or send `{ $all: [...] }` with a bare identity for every unchanged item; it prefers the smaller JSON when both work. A move, or an insert before an existing item, always needs `{ $all }`, and a clear is `{ $all: [] }`. Which form a list takes is not part of the contract, only that the delta folds into `next`. Under item swap (`replace: ["list[]"]`), a changed item is sent whole, by reference.

Every operator is plain JSON, deletes included, so `JSON.stringify` alone carries the delta of JSON-safe states:

```ts
const frame = JSON.stringify(diff(lastSent, current));

merge(state, JSON.parse(frame));
```

The decoded delta keeps every guarantee when both states are representable (see Semantics) and JSON-safe: plain records, dense arrays, strings, booleans, `null`, and finite numbers other than `-0`. JSON writes `-0` as `0` and non-finite numbers as `null`, so a delta that carries them changes in transit.

The differ reads only where `base` and `next` differ by reference. Diffing a reducer's output, which shares its untouched subtrees, costs only the changed region; diffing against a separately decoded snapshot shares nothing, so in the worst case it reads the whole state, as `replaceEqualDeep` does. A keyed list whose items moved, or that gained one before an existing item, costs one `$all` entry per item in the resulting list: moving one row of 10,000 sends 10,000 entries.

A change that no delta can carry throws `KeyfoldDiffError` (see Errors); send a snapshot instead.

## API

### `createMerger<T, Atomic = never>(options?)`

Creates a reusable `(base: T, delta: Delta<T, Atomic>) => T` function. When the static type of `options` carries `keyBy`, the delta type is `Delta<T, Atomic> | Delta<T, Atomic, true>`, which also admits complete lists (see Limits); the union keeps a generic wrapper that passes a plain `Delta<T>` compiling.

The delta must be a plain object: the top level is not a field, so it is always an object merge, never a replacement or an operator. Any other delta, including `null`, an array, `undefined`, or a class instance, throws `KeyfoldMergeError` before any work, and an operator such as `DELETE` or `{ $all: [...] }` throws it too. `Delta<T>` cannot fully enforce this for an untyped merger, a structurally loose `T`, or parsed JSON, so the runtime check is the guarantee.

```ts
const merge = createMerger<State>({
  keyBy: {
    "order.items": "id",
    "order.items[].components": "sku",
  },
  replace: ["order.shippingAddress"],
});
```

`options` and `keyBy` must be plain objects from the current realm, or null-prototype records; `replace` must be a dense array of strings. Maps, class instances, foreign-realm records, and holes in `replace` all throw `KeyfoldConfigError` when the merger is created, so a `Map` of paths is rejected rather than read as an empty policy. Normalize foreign configuration with `structuredClone` first; a spread only reaches the outermost container. An option other than `keyBy` and `replace` throws too, so pass only the policy fields of a larger configuration object.

`keyBy` maps a list path to its identity field. Identity values must be stable, unique strings or finite numbers, so that they survive a JSON round trip unchanged. Matching is strict, so `1` and `"1"` are different items, while `0` and `""` are valid identities. Missing and duplicate identities throw, and so do `NaN`, `Infinity`, `-Infinity`, `-0`, and non-string/non-number values: JSON writes non-finite numbers as `null` and `-0` as `0`.

`replace` makes a path swap wholesale instead of deep-merging or reconciling. A wholesale swap never recurses, so `createMerger` rejects any policy nested below a replaced path. Keying and replacing the same path is rejected too: one says to enter the list and the other says it is opaque, so they contradict rather than nest. The `"order.items[]"` form is the item-swap idiom: the list still matches items by identity, but each matched item is replaced by its incoming value instead of merged:

```ts
const replaceItems = createMerger<State>({
  keyBy: { "order.items": "id" },
  replace: ["order.items[]"],
});
```

Once a replacement boundary is reached the value is taken verbatim and its
contents are never traversed. At `items[]` the enclosing reconciliation still
reads the item's identity and tombstone syntax first, because that is what
decides which item the boundary applies to.

The optional `Atomic` type parameter keeps custom non-plain values whole in the delta type, matching the runtime rule that class instances replace rather than merge:

```ts
class Money {
  readonly #nominal = true;

  constructor(readonly cents: number) {}
}

interface State {
  total: Money;
}

const mergeMoney = createMerger<State, Money>();
mergeMoney(state, { total: new Money(1999) });
```

Built-ins such as `Date`, `Error`, `Map`, `Set`, `RegExp`, and promises are already atomic. Declare custom classes and other application-specific opaque types explicitly; otherwise TypeScript cannot distinguish their instances from structural object types. `Atomic` only changes the delta type, and TypeScript matching stays structural, so give the class a private field, as above, when actual identity matters.

### `createDiffer<T, Atomic = never>(options?)`

Creates a reusable `(base: T, next: T) => Delta<T, Atomic>` function with no held state. It takes the same options as `createMerger` and validates them the same way, and its deltas are for a merger with the same options. `next` must be a plain object; a non-plain `base` is read as `{}`, as the merger reads it.

The return type splits on a static `keyBy`, as the merger's delta type does, but it widens rather than narrows. Only options whose static type rules `keyBy` out, such as none or `{ replace: ["blob"] }`, return `Delta<T, Atomic>`. Every other options value may emit complete lists and returns `Delta<T, Atomic, true>`, including one annotated `: MergeOptions`. Declare options once with `satisfies MergeOptions`, or `satisfies CheckedMergeOptions<T>` to check their paths, and pass them to both factories.

A differ's delta always folds correctly at runtime. Reading its fields through `Delta<T>` is reliable only where the delta type describes what the differ emits, and it does not always. Examples:

- a field that can disappear but is typed required, including a variant's fields when a discriminated union switches variant and a required `x: T | undefined` that becomes `undefined` (the differ emits `DELETE`);
- a keyed array whose element type is not a plain object type, such as `({ id: string } | null)[]` (the differ may emit `$all`);
- a structurally opaque type: a plain record whose type matches the built-in `Error` shape (`name`, `message`, optional `stack` and `cause`) is whole in `Delta<T>`, but the differ recurses into it and emits only changed fields;
- a `keyBy` hidden from the options' static type.

Passing the delta to a merger built from the same options always works at runtime. It type-checks when both options values carry `keyBy` in their static type, or both lack it, as with either `satisfies` form; a widened `MergeOptions` pair does not.

### `CheckedMergeOptions<T, Atomic = never>`

The options type checked against the state type `T`. Declare options with `satisfies` and pass them to the factories:

```ts
const options = {
  keyBy: { "order.items": "id" },
  replace: ["order.shippingAddress"],
} satisfies CheckedMergeOptions<State>;

const merge = createMerger<State>(options);
```

In a fresh object literal declared this way, each written path names a position of `T` with the right shape, as far as the state gives named fields. Each identity at a named list is a declared, required `string | number` field of every non-nullish item type at that path. It does not cover:

- consistency between policies, which the factories validate when created;
- spreads, computed strings, and options not declared with `satisfies`;
- open positions, where any continuation and identity passes (see Paths);
- dictionary entries: outside open positions, a path through an index signature's keys, or through a named field such a signature also matches, is rejected; the dictionary field itself is checked like any other. Use plain `MergeOptions` for such paths;
- an identity field typed `any`, which counts as `string | number`;
- runtime compatibility of every variant: a list that may hold `null` items, or a field that is a list in one variant and an object in another, is accepted and can still throw at merge.

The check costs compile time that grows with the state's width and depth. For a state too wide and deep for the compiler, which reports TS2589, declare plain `MergeOptions` instead; an untyped or `any` `T` gets plain `MergeOptions` too. The type is erased at runtime, and the factories still validate every path when created.

### Deletes

The three field operations are deliberately distinct:

```ts
merge(state, {
  coupon: DELETE, // remove the field
  note: null, // keep the field and set it to null
  title: undefined, // ignore this field
});
```

`DELETE` is a frozen `{ $delete: true }`, and writing that object yourself means the same thing. A delete is any plain object that mentions `$delete: true` and nothing else. It is matched by that shape, never by reference, so it survives `JSON.stringify`, `structuredClone` and `postMessage`:

```ts
const delta = JSON.parse('{"coupon":{"$delete":true}}') as Delta<State>;

merge(state, delta); // removes coupon
```

Code that inspects a delta must match the shape too, since a decoded or cloned delete is not `=== DELETE`. Test that `$delete: true` is the only field mentioned: testing `$delete` alone is wrong under `replace`, as shown below.

A delete works at every object field, keyed lists and `replace` paths included. It is the only operator a `replace` path reads, and every other value there is data, even one that mentions another field beside `$delete`:

```ts
const mergeBlob = createMerger<State>({ replace: ["blob"] });

mergeBlob(state, { blob: { $delete: true } }); // removes blob
mergeBlob(state, { blob: { $delete: true, value: "ok" } }); // stores the object
```

`$delete` and `$all` are reserved in every object the fold interprets, at the top level too: a mentioned one that is malformed or misplaced throws `KeyfoldMergeError` instead of becoming state. Inside a replacement or an unkeyed array both are data.

Deleting a missing field is a no-op all the way up the tree. For example,
deleting `profile.nickname` from `{}` returns the original `{}` instead of
creating `{ profile: {} }`.

Inside a keyed list delta, `{ id, $delete: true }` removes the whole item. A complete list removes by omission instead, and rejects `$delete` on its direct entries. Any mentioned `$delete` value other than `true` throws on a keyed item, and so does a tombstone carrying any further interpreted field. As during recursive object folding, unsafe keys are ignored and a field holding `undefined`, `$delete` included, is unmentioned, just as JSON drops it. Replacement values stay verbatim: a swapped-in item keeps an own `$delete: undefined` that JSON would drop.

An empty keyed-list delta performs no item operations, so an existing list
keeps its items and its reference. To empty an existing keyed list, send the
complete list `{ $all: [] }`.

### Errors

`createMerger` and `createDiffer` throw `KeyfoldConfigError` for malformed, unknown, or contradictory options. A merger throws `KeyfoldMergeError` for a delta that is not a plain object, for a `$delete` or `$all` that is malformed or misplaced, and for the keyed-list protocol violations it detects, such as invalid or duplicate identities, a plain object other than `{ $all: [...] }` or a delete at a keyed path, and complete-list entries that are invalid, duplicated, carry `$delete`, or keep an identity the base lacks. Other out-of-contract input is not necessarily detected, and some of it throws natively instead — a cycle the fold recurses through raises `RangeError`. A throw never leaves a partially merged tree behind.

A differ throws `KeyfoldDiffError` when it cannot encode `next` as a delta: `next` is not a plain object, or it holds a changed value no delta can carry. That is a plain object at a keyed path or, in an object the fold interprets, a field named `$delete`, `$all` or an unsafe key that was added, removed or changed. A changed replacement that would read as a delete, `{ $delete: true }` alone, throws too. Deeper inside a replacement or an unkeyed array, all of these are data. Fall back to sending a snapshot. An unchanged value is omitted, so it never throws. A differ also throws `KeyfoldMergeError` for a keyed list it reads, in `base` or `next`, that a merge would reject as a base, with the same check and message as a merge. Messages that name an item say `base` or `next`. Like the merger, it checks only what it reads, so a corrupt list both states share by reference passes.

All three classes are exported for `instanceof` matching.

## Paths

Paths are dot-separated property names. `[]` means “inside each keyed item of the preceding list”:

```ts
"order.items";
"order.items[].components";
"order.items[].components[]";
```

There are no wildcards, indices, root tokens, or escaping. Properties containing `.`, `[`, or `]` are not addressable. The root is always an object merge and cannot be keyed or replaced, so wrap a top-level array in a field: `createMerger<{ items: Item[] }>()`, not `createMerger<Item[]>()`.

All configuration is validated when the merger is created: bad grammar, unknown options, reserved names (`$delete`, `$all` and the unsafe keys), duplicates, `[]` segments under lists that have no key, policies made unreachable by a broader `replace`, and a path that is both keyed and replaced all throw. Those checks see only the paths, never `T` or runtime data.

Paths declared with `CheckedMergeOptions<T>` are also checked against `T` at compile time (see API), while consistency between policies and anything about runtime data stay runtime checks. A position the type leaves open accepts any continuation and identity: an `unknown` field, the items of an `unknown[]` list (though not fields of the list itself), a type already entered on the current path, and anything below depth 10. With `interface Tree { id: string; children: Tree[] }`, a misspelled `chlidren` is rejected but `children[].chlidren` passes. Outside open positions, a dictionary entry is not addressable in a checked declaration: for `byId: Record<string, …>`, `byId` is checked and `byId.k1.rows` is rejected; use plain `MergeOptions` for it.

## Semantics

- Plain objects deep-merge using own enumerable fields.
- Keyed lists reconcile by identity. A list delta patches the items it names: survivors retain base order and inserts append. A complete list `{ $all: [...] }` declares every member and their order.
- Unkeyed arrays, scalars, and non-plain objects replace wholesale.
- An empty object off a keyed path, or an empty keyed list delta, is data: it ensures the field exists, replacing an absent or wrong-shaped value with an empty container. A container is empty when it mentions no field the fold interprets, so `{}` and `{ field: undefined }` mean the same thing here and survive JSON alike. An empty list delta keeps an existing list, while `{ $all: [] }` always leaves an empty one. At a keyed path `{}` throws instead, since `{ $all }` and a delete are the only plain objects it takes.
- An operator that finds nothing to do is not data. Deleting an absent field, or tombstoning an absent item, preserves the original value and reference all the way up the tree, and never conjures a container to operate on.
- New keyed items are folded onto nothing, so they follow those same rules. A `replace` boundary or unkeyed array inside the item is taken verbatim.
- `__proto__`, `constructor`, and `prototype` keys in deltas are ignored wherever a delta object is folded, and never read. Inside a replaced value they are data like anything else.
- `$delete` and `$all` are operators or errors wherever a delta object is folded, never state.
- The base is never mutated. A throw cannot leave a partial write behind.
- A merge that changes nothing returns the base reference. Merged values count as unchanged when the recursive fold produces no change; wholesale replacements count as unchanged when `Object.is(base, delta)`, which for objects and arrays means the very same reference.
- A differ inverts the fold. Fix the options, `merge = createMerger(options)` and `diff = createDiffer(options)`. For representable `base` and `next`, `diff(base, next)` returns a delta `d`, and `merge(b, d)` holds the same data as `next` for any `b` that holds the same data as `base`. Wherever `next` holds the same data as `base`, `merge(base, d)` holds `base`'s value by reference: at an object field, at a keyed item matched by identity, and at a replacement as a whole. With JSON-safe states, both hold for the delta decoded from its JSON encoding too. The terms:
  - Two values hold the **same data** when they are equal under `Object.is`, arrays of equal length with the same data at each index, or plain records whose own enumerable fields that do not hold `undefined` match by key and hold the same data. A non-plain object holds the same data only as itself. This is looser than strict deep equality: `{ a: undefined }` and `{}` hold the same data, inside a replaced value too.
  - A state is **representable** when it is ordinary data (see Limits: plain records and plain arrays) whose root is a plain object; every keyed path holds a list a merge accepts as a base, or a value that is neither an array nor a plain object; no object field the fold interprets is named `$delete`, `$all`, `__proto__`, `constructor` or `prototype`; and no `replace` path holds a record that reads as a delete, one whose only mentioned field is `$delete: true`. Unsafe keys and fields holding `undefined` are unmentioned there too.

  Prototypes are not carried: a record in `next` arrives with whatever prototype the merge gives its container. Outside representable states the differ throws `KeyfoldDiffError` or `KeyfoldMergeError` for what it detects, and nothing more is promised.

- Every valid delta is deterministic and idempotent: re-applying the same delta object returns the previous result by reference. A separately decoded frame keeps that reference only when every replacement value is unchanged under `Object.is`. Ordinary JSON parsing satisfies that for primitives but allocates fresh objects and arrays, so a store can drop duplicate frames with one equality check only while none of them replace with an object or an array. Bare identities in a complete list keep that property.

Once a replacement boundary is reached, replaced values, unkeyed arrays, and non-plain objects are taken as-is and their contents are never traversed or sanitized; that is what keeps replacement cheap. A `$delete` or `$all` inside such a value is not an operator, just data the caller put there. The one exception is the value of a `replace` field itself: a record that mentions only `$delete: true` deletes the field. Before an `items[]` boundary, reconciliation still runs its normal item-shape, identity, uniqueness and tombstone checks, since that is what decides which item is being replaced.

## Limits

`keyfold` folds one authoritative delta into a state tree. It is last-delta-wins: not a CRDT, operational transform, store, normalized cache, schema validator, or persistence layer.

Nor is it an implementation of JSON Merge Patch; the tagline describes lineage, not wire compatibility. RFC 7396 spells deletion as `null`, which `keyfold` deliberately keeps as data, so feeding an actual merge-patch document to a merger sets fields to `null` instead of deleting them. If you need to consume real merge-patch documents, translate them before merging.

A merge recursively follows only the fields a delta names, so unmentioned subtrees are never traversed. Work still scales with the containers it touches. Every recursively merged plain object whose result changes is shallow-copied across its own enumerable fields, changed ancestors included, so changing one field of a five-hundred-field object copies five hundred. Keyed reconciliation indexes every delta item, scans every base item, and builds a candidate list, so updating one item in a list of ten thousand costs O(list), not O(1). A complete list also indexes the base; both forms cost O(base + delta). Unkeyed arrays and replacement contents are not traversed at all.

At runtime, config paths are trusted strings. Bad grammar and contradictory policies throw when the merger is created. At a `keyBy` path, an array delta patches the list and `{ $all: [...] }` declares it; both validate every delta item, and every base item too when the base is an array, treating a non-array base as empty. Any other plain object there throws, `{}` included, except a delete. `DELETE` removes the field, `undefined` leaves it alone, and every other value, `null` and scalars included, replaces the list wholesale. A typo such as `"order.itmes"` is valid syntax, so the real `order.items` stays unkeyed and quietly replaces wholesale. A `CheckedMergeOptions` declaration rejects it at compile time; plain options still degrade silently.

Validating wire input is the caller's job. `keyfold` checks that the delta itself is a plain object, and during keyed-list reconciliation it performs limited protocol checks — item shape, identity presence, type and uniqueness, tombstone form — and recursive object folds ignore unsafe keys and throw on reserved names, while replacement boundaries keep both as data. It does not validate your application schema and cannot make untrusted input trusted, so it is not a schema validator or a trust boundary. Validating a delta is also not the same as validating full state: deltas are partial and can carry operators.

`Delta<T>` keeps `DELETE` off required fields, as far as the field's type can tell it from data. It still passes at a required field typed `unknown`, `object`, `{}` or a broad `Atomic`, and at a required record whose own type admits `{ $delete: true }` alone, such as `{ $delete: boolean; value?: string }`. Nor does the protection hold for a differ's output, which emits `DELETE` at a required or variant field that disappears, and `$all` at a mixed keyed element union; see `createDiffer` for when its output type can be trusted.

A differ reads only where `base` and `next` differ by reference, never a subtree they share, and pays for what it visits. An object costs its own fields on both sides. A keyed list is indexed in full on both sides, reading every item's identity, though a shared item's payload is skipped. New content at interpreted positions is read and copied into the delta. Replacements, unkeyed arrays and unsafe-named fields are compared by data where their references differ, which can read both values in full: this is the one boundary the differ opens, which the merge never does, and it still interprets no operator inside one.

`Delta<T>` cannot know which arrays are keyed. It admits `$delete` on object array items, then runtime policy decides whether that operator is meaningful. A merger whose options literally carry `keyBy` also takes `Delta<T, Atomic, true>`, which admits `{ $all: [...] }` at every array of object elements, unless the element type is wholly `Atomic` or a known opaque type. Like `$delete`, it cannot say which arrays are keyed or whether each entry is a plain item, so the runtime checks every entry of a keyed list. Elsewhere `$all` throws in an object the fold interprets and is data in a replacement, so `{ $all: [] }` is stored at an unkeyed `replace` path. That needs a static options type that requires `keyBy`: declare options with `satisfies MergeOptions` or `satisfies CheckedMergeOptions<T>` rather than an annotation, which makes `keyBy` optional, or narrow dynamic ones and pass `{ ...opts, keyBy: opts.keyBy }`. Fresh literal paths are checked against the state only with `CheckedMergeOptions`, and only as far as the state gives named fields. Likewise, the type cannot prove that a newly inserted keyed item or a wholesale replacement contains every field your application needs.

Annotate an exported merger for a recursive state, as in `export const merge: (base: Node, delta: Delta<Node>) => Node = createMerger<Node>()`. Without the annotation, TypeScript's declaration emit elides the recursive part of the delta to `any`.

Identity fields are the caller's central responsibility: they must remain stable and unique within each list. They cannot be named `$delete` or `$all`.

Those two names are reserved in every object the fold interprets. A state with a real field of either name must keep the record that holds it under `replace`, where it travels whole; an item of a keyed list cannot mention `$delete` even then. A replaced record whose only mentioned field is `$delete: true` cannot be sent at all, since it reads as a delete, even if it also holds an unsafe key. A dictionary keyed by outside input must keep both names out, because a delta that carries one throws. `Delta<T>` rejects both names in an object's delta where TypeScript can see the key; a value typed as a plain dictionary or `object` can still carry one, and only the merger checks it. So a record type that declares one is written whole or without that field. It cannot see the policy, so it accepts the whole record even where the merger throws, and it rejects a dictionary that holds either name even under `replace`. A producer that spells deletes differently needs a translation layer.

Inputs are assumed to be finite, JSON-shaped trees of plain records and plain arrays (no subclasses, holes, or own properties beyond indices). A cycle the fold recurses through overflows the call stack, and `keyfold` spends no cycles detecting one. A cycle it never recurses through is simply data: one in a branch the delta leaves unmentioned, or inside a value taken verbatim, passes through untouched.

Inputs are also assumed to come from one JavaScript realm. A plain object is one carrying this realm's `Object.prototype`, or none at all; a record built in a `vm` context or an iframe carries that realm's `Object.prototype` instead, so `keyfold` reads it as an opaque value: at a field it replaces wholesale, dropping the fields the delta leaves unmentioned, and as the delta itself it throws `KeyfoldMergeError`. No test reliably separates such a record from a class instance, because every available signal is either realm-scoped or writable by the object's author. Pass foreign data through `structuredClone` to bring it into the receiving realm before merging.

## License

MIT © 2026 Bob Massarczyk
