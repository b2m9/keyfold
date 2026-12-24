# @b2m9/keyfold — agent guide

`@b2m9/keyfold` immutably folds partial deltas into plain state trees, with
identity-keyed list reconciliation, and derives the delta between two states.
The public contract and limits are in `README.md`; the type contract is in
`src/types.ts`; the executable invariants are in `test/invariants.test.ts`,
next to the executable reference model in `test/fuzz/model.ts`, which the fuzz
suite compares with the library on every generated delta sequence. Read those first.
This file records the constraints the compiler cannot enforce and how changes
are made here.

## Toolchain

ESM-only, Node >=22. The project uses Vite+ (`vp`) with pnpm. Run
`vp test run` while iterating and `vp run check` before handing off; the full
check verifies formatting, lints, type-checks, tests, builds, and validates the
published package and types.
The types support TypeScript 5.4 and later: CI compiles the type tests, and the
declarations a dependent emits from `test/consumer`, with each major's compiler.
The fuzz properties run `FUZZ_RUNS` cases each (2000 by default); a campaign is
`FUZZ_RUNS=1000000 vp test run --testTimeout=0`, and a reported failure replays
with the same `FUZZ_RUNS` plus `FUZZ_SEED=<seed>`.
`bench/` is a private, unpublished workspace package. Run
`vp run @b2m9/keyfold-bench#compare --baseline <main build>` for changes that
may affect performance; the method is in `docs/benchmarks.md`.

## Constraints to preserve

- **Zero runtime dependencies.** The published fold ships only its own code.
- **Immutable and failure-safe.** Never mutate the base or delta. A throw must
  not leave a partial write behind.
- **Structural sharing is observable.** Semantic no-ops return `base` by
  reference, and untouched sibling branches retain their references.
- **The fold stays deterministic and idempotent.** Reapplying a valid delta
  returns the previous result by reference. A separately decoded copy is
  reference-idempotent only when every replacement value is unchanged under
  `Object.is`; ordinary JSON parsing allocates fresh object and array
  replacements. Do not promise more than that.
- **The top-level delta is a plain object.** It is not a field, so anything
  else throws `KeyfoldMergeError` before any work, an operator throws too, and
  neither ever replaces the state.
- **Replacement is a boundary.** Unkeyed arrays, non-plain objects, and paths
  configured with `replace` swap wholesale. Do not traverse, clone, sanitize,
  or interpret operators inside them. The one operator read at a `replace` path
  is a field delete, a record that mentions `$delete: true` and nothing else;
  every other value there is data.
- **Keyed lists have stable order.** Match string and finite-number
  identities without coercion. `-0`, `NaN`, infinities, and other
  non-string, non-number identities throw `KeyfoldMergeError`, since matching,
  the scalar write, and JSON must agree on every identity. A patch list keeps
  surviving base order and appends inserts in delta order; `{ $all }` declares
  membership and order, removes by omission, and is the only plain object
  allowed at a keyed path besides a field delete. Only the complete form indexes
  the base; a patch list keeps its single base scan. Missing and duplicate
  identities throw, and so does a bare identity the base lacks.
- **Deletes remain explicit and scoped.** `undefined` means unmentioned at
  every interpreted position, keyed items and tombstones included.
  `{ $delete: true }`, exported as `DELETE`, removes an object field, keyed
  lists and `replace` paths included; with an identity it is a patch-list
  tombstone. It is matched by shape, never by reference: a record that mentions
  `$delete: true` and nothing else. So a JSON-safe delta means the same in
  memory and after a JSON round trip. On a direct `$all` entry it throws, since
  omission is the delete.
- **Operator names are reserved, never stored.** `$delete` and `$all` are
  operators or errors in every object the fold interprets: malformed or
  misplaced, they throw. Inside a replacement or an unkeyed array they are data,
  so a state that really holds such a field keeps the record under `replace`.
  The differ throws `KeyfoldDiffError` for a change that would spell one.
- **Policies compile once.** Reject malformed, contradictory, or unreachable
  path policy, and unknown options, when the merger is created. A keyed-list
  item edge is entered only through reconciliation. A `*` path segment is
  reserved, so it throws; in states and deltas `*` is an ordinary field.
- **An empty container is data; a missed operator is not.** An empty object or
  keyed list ensures its field exists, at every position; at a keyed path the
  only plain objects are operators, so `{}` throws there. An operator that
  finds nothing to do collapses to the base reference and never conjures a
  container. `{ $all: [] }` is data: it always leaves an empty list.
  Emptiness counts the fields the fold interprets, so a JSON-safe delta means
  the same thing in memory as it does after a round trip.
- **Unsafe keys are never followed.** Recursive object folds ignore
  `__proto__`, `constructor`, and `prototype` from deltas, including when
  deciding whether a container is empty. Never read one to reach that decision.
- **Never recursively traverse an unmentioned subtree,** or, in the differ, a
  subtree both states share by reference. Do not add a full-state traversal.
  Cost still scales with the containers touched: a recursively merged plain
  object whose result changes is shallow-copied across its own enumerable
  fields, and keyed reconciliation indexes every delta item, scans every base
  item, and builds a candidate list; the complete form also indexes the base.
  Both are deliberate; neither may grow into a state walk.
- **The differ inverts the fold.** For representable states,
  `merge(base, diff(base, next))` holds `next`'s data and keeps `base`'s
  reference wherever the data did not change. The differ reads only where
  references differ. It compares replacements by data, its one deliberate
  opening of a boundary, and still never interprets operators inside one. A
  patch list updates, appends, and tombstones removals while the survivors
  keep base order; a move or an insert before a survivor uses `{ $all }`, and
  so does a removal that `{ $all }` spells shorter in JSON. Which form it picks
  is not a guarantee. Its field deletes are always `DELETE`, so
  `JSON.stringify` alone carries a JSON-safe diff. It throws
  `KeyfoldDiffError`, never the merger's class, for a `next` that is not a
  plain object, for a changed value it cannot encode, and for a keyed list it
  reads that a merge would reject as a base. A semantic change to the fold
  updates the differ and the round-trip guarantee with it.

## Design principles

This library folds one authoritative delta. It is not a store, schema
validator, normalized cache, persistence layer, CRDT, operational transform,
or RFC 7396 implementation.

- Prefer removing code to adding it. A new option, operator, path feature, or
  public export must earn its maintenance cost.
- Compose behavior from `keyBy` and `replace` before adding a new primitive.
- Keep runtime behavior and `Delta<T, O>` honest about their different limits.
  Literal paths are checked as far as the state names its fields, not below an
  `unknown` one, where only `*` is refused, and the delta follows the policy
  they name. A policy the type cannot be sure of falls back to whole values;
  never let one pass as no policy. Do not claim static guarantees for other
  path strings, a `keyBy` map that holds one, consistency between policies, the
  base a delta meets, the variant it holds, parsed wire data, or complete
  inserted items.
- Preserve focused regression tests at semantic boundaries, and extend the
  invariant tests when a change affects a guarantee that holds across the
  library.
- A semantic change updates the reference model and its generators with the
  code.

## Comments

Match the comments already in `src/`:

- Explain why: the invariant being held or the failure being guarded, not a
  paraphrase of the code.
- Comment only at decision points such as a guard, non-obvious ordering, or
  deliberate no-op.
- Use terse, full sentences in the present tense. Imitate the nearest existing
  comment when in doubt.
