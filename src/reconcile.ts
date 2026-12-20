import { KeyfoldMergeError } from "./errors.js";
import { enumerableOwnKeys, isPlainObject, mentionedValue } from "./objects.js";
import type { PolicyNode } from "./paths.js";
import { DELETE_TOKEN } from "./sentinels.js";

export interface FoldContext {
  readonly wireDeletes: boolean;
  fold(base: unknown, delta: unknown, policy: PolicyNode | undefined, path: string): unknown;
}

/** Which state a validated list came from: a merge's base, or a differ's base or next. */
type StateSource = "base" | "next";

interface Patch {
  item: Record<string, unknown>;
  tombstone: boolean;
}

/** Patch one keyed list while preserving base order and appending inserts. */
export function reconcile(
  base: readonly unknown[],
  delta: readonly unknown[],
  identityField: string,
  itemPolicy: PolicyNode | undefined,
  context: FoldContext,
  path: string,
): readonly unknown[] {
  // The delta is indexed and validated before any output exists: the
  // immutability guarantee is the failure guarantee.
  const patches = indexDelta(delta, identityField, context.wireDeletes, path);
  const seenBaseIds = new Set<string | number>();
  const next: unknown[] = [];
  let changed = false;

  for (const rawItem of base) {
    const { id, item } = readStateItem(rawItem, identityField, context.wireDeletes, path, "base");
    if (seenBaseIds.has(id)) {
      throw new KeyfoldMergeError(`duplicate identity ${show(id)} in base list at '${path}'`);
    }
    seenBaseIds.add(id);

    const patch = patches.get(id);
    if (patch === undefined) {
      next.push(item);
      continue;
    }

    patches.delete(id);
    if (patch.tombstone) {
      changed = true;
      continue;
    }
    const folded = context.fold(item, patch.item, itemPolicy, `${path}[]`);
    if (!Object.is(folded, item)) changed = true;
    next.push(folded);
  }

  for (const patch of patches.values()) {
    // A tombstone whose target is absent is a no-op; deletes stay idempotent.
    if (!patch.tombstone) {
      // An inserted item is folded onto nothing, so nested operators are
      // consumed by the same rules that apply to an existing item.
      next.push(context.fold(undefined, patch.item, itemPolicy, `${path}[]`));
      changed = true;
    }
  }

  // A delta that changes nothing keeps the base reference, but only after
  // the touched list has been validated: a cheap no-op must not hide
  // corrupt ids. Empty deltas, absent-target tombstones, and patches that
  // restate current values all count as no-ops.
  return changed ? next : base;
}

/** Rebuild one keyed list with exactly the members, in the order, that `$all` declares. */
export function reconcileAll(
  base: readonly unknown[],
  wrapper: Record<string, unknown>,
  identityField: string,
  itemPolicy: PolicyNode | undefined,
  context: FoldContext,
  path: string,
): readonly unknown[] {
  let entries: unknown;
  for (const key of enumerableOwnKeys(wrapper)) {
    const value = mentionedValue(wrapper, key);
    if (value === undefined) continue;
    if (key !== "$all") {
      throw new KeyfoldMergeError(`'$all' at '${path}' cannot be combined with other fields`);
    }
    entries = value;
  }
  if (!Array.isArray(entries)) {
    throw new KeyfoldMergeError(`keyed list at '${path}' takes an array or { $all: [...] }`);
  }

  // The base is indexed, and so validated, before any entry is read: a clear
  // must not hide a corrupt list any more than a no-op patch may.
  const baseById = indexList(base, identityField, context.wireDeletes, path, "base");

  const seen = new Set<string | number>();
  const next: unknown[] = [];
  let changed = false;
  for (const entry of entries as readonly unknown[]) {
    let id: string | number;
    let value: unknown;
    if (typeof entry === "string" || typeof entry === "number") {
      // A bare identity carries no item, so it can only keep one.
      id = readIdentity(entry, identityField, context.wireDeletes, path, "delta");
      value = baseById.get(id);
      if (value === undefined) {
        throw new KeyfoldMergeError(`'$all' at '${path}' keeps ${show(id)}, which the base lacks`);
      }
    } else {
      const read = readKeyedItem(entry, identityField, context.wireDeletes, path, "delta");
      id = read.id;
      // Omission is the delete here; a tombstone would be a second spelling
      // that could contradict it.
      if (mentionedValue(read.item, "$delete") !== undefined) {
        throw new KeyfoldMergeError(
          `'$all' at '${path}' removes by omission, so item ${show(id)} cannot carry '$delete'`,
        );
      }
      value = context.fold(baseById.get(id), read.item, itemPolicy, `${path}[]`);
    }
    if (seen.has(id)) {
      throw new KeyfoldMergeError(`duplicate identity ${show(id)} in delta list at '${path}'`);
    }
    seen.add(id);
    if (!Object.is(value, base[next.length])) changed = true;
    next.push(value);
  }

  // The declared list is data, so it never collapses to a non-array base;
  // only a position-for-position restatement keeps the base reference.
  return changed || next.length !== base.length ? next : base;
}

/** Validate a list as state, mapping each identity to its item in list order. */
export function indexList(
  list: readonly unknown[],
  identityField: string,
  wireDeletes: boolean,
  path: string,
  source: StateSource,
): Map<string | number, Record<string, unknown>> {
  const byId = new Map<string | number, Record<string, unknown>>();
  for (const rawItem of list) {
    const { id, item } = readStateItem(rawItem, identityField, wireDeletes, path, source);
    if (byId.has(id)) {
      throw new KeyfoldMergeError(`duplicate identity ${show(id)} in ${source} list at '${path}'`);
    }
    byId.set(id, item);
  }
  return byId;
}

function readStateItem(
  value: unknown,
  identityField: string,
  wireDeletes: boolean,
  path: string,
  source: StateSource,
): { id: string | number; item: Record<string, unknown> } {
  const read = readKeyedItem(value, identityField, wireDeletes, path, source);
  // A verbatim item swap may store an undefined marker; only a mentioned
  // one is a tombstone that leaked into state.
  if (mentionedValue(read.item, "$delete") !== undefined) {
    throw new KeyfoldMergeError(
      `${source} item ${show(read.id)} at '${path}' contains the reserved '$delete' field`,
    );
  }
  return read;
}

function indexDelta(
  delta: readonly unknown[],
  identityField: string,
  wireDeletes: boolean,
  path: string,
): Map<string | number, Patch> {
  const patches = new Map<string | number, Patch>();

  for (const rawItem of delta) {
    const { id, item } = readKeyedItem(rawItem, identityField, wireDeletes, path, "delta");
    if (patches.has(id)) {
      // No carve-out for tombstone+patch pairs: "delete then re-add" would
      // hinge on implicit ordering. The item-swap spelling is replace:
      // ['<list>[]'].
      throw new KeyfoldMergeError(`duplicate identity ${show(id)} in delta list at '${path}'`);
    }
    patches.set(id, { item, tombstone: isTombstone(item, identityField, path) });
  }

  return patches;
}

function readKeyedItem(
  value: unknown,
  identityField: string,
  wireDeletes: boolean,
  path: string,
  source: StateSource | "delta",
): { id: string | number; item: Record<string, unknown> } {
  if (!isPlainObject(value)) {
    throw new KeyfoldMergeError(
      `${source} item at '${path}' is not an object with identity field '${identityField}'`,
    );
  }
  const id = mentionedValue(value, identityField);
  if (id === undefined) {
    throw new KeyfoldMergeError(
      `${source} item at '${path}' has no identity field '${identityField}'`,
    );
  }
  return { id: readIdentity(id, identityField, wireDeletes, path, source), item: value };
}

function readIdentity(
  id: unknown,
  identityField: string,
  wireDeletes: boolean,
  path: string,
  source: StateSource | "delta",
): string | number {
  // Under the wire protocol the token cannot be an identity: the item fold
  // would consume it as a field delete and emit an item with no identity.
  if (wireDeletes && id === DELETE_TOKEN) {
    throw new KeyfoldMergeError(
      `identity field '${identityField}' at '${path}' cannot use the reserved wire token`,
    );
  }
  // An identity must match only the scalar its item already holds and survive
  // a JSON round trip. That rules out NaN, -0, which Map keying matches with 0
  // while the item fold tells them apart, and the infinities, which JSON
  // writes as null. What remains compares the same under SameValueZero, ===
  // and Object.is, so {id: 1} and {id: '1'} stay distinct items.
  if (
    typeof id === "string" ||
    (typeof id === "number" && Number.isFinite(id) && !Object.is(id, -0))
  ) {
    return id;
  }

  throw new KeyfoldMergeError(
    `identity field '${identityField}' of ${source} item at '${path}' must be a string or a finite number other than -0, got ${show(id)}`,
  );
}

function isTombstone(item: Record<string, unknown>, identityField: string, path: string): boolean {
  const marker = mentionedValue(item, "$delete");
  if (marker === undefined) return false;
  if (marker !== true) {
    throw new KeyfoldMergeError(
      `'$delete' at '${path}' is reserved and must be true, got ${show(marker)}`,
    );
  }

  // Purity is judged by the same rule the fold applies: symbol keys are
  // patch data, while unsafe keys and undefined values are unmentioned
  // everywhere and so cannot taint a tombstone.
  for (const key of enumerableOwnKeys(item)) {
    if (key === identityField || key === "$delete") continue;
    if (mentionedValue(item, key) === undefined) continue;
    throw new KeyfoldMergeError(
      `tombstone at '${path}' must contain only '${identityField}' and '$delete'`,
    );
  }

  return true;
}

// Rejected values reach here, so the rendering branches on typeof alone and
// never runs code the value owns, which could throw in place of the error.
function show(value: unknown): string {
  switch (typeof value) {
    case "string":
      return `'${value}'`;
    case "number":
      return Object.is(value, -0) ? "-0" : String(value);
    case "bigint":
      return `${value}n`;
    case "boolean":
    case "symbol":
      return String(value);
    case "object":
      return value === null ? "null" : "object";
    default:
      // Functions and undefined render as their type, and so does
      // document.all, an object whose typeof is "undefined" that String() runs.
      return typeof value;
  }
}
