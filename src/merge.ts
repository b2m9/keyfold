import { copyPlainObject, enumerableOwnKeys, isPlainObject, mentionedValue } from "./objects.js";
import { compileOptions, ITEM, type PolicyNode } from "./paths.js";
import { reconcile, type FoldContext } from "./reconcile.js";
import { KeyfoldMergeError } from "./errors.js";
import { DELETE, DELETE_TOKEN } from "./sentinels.js";
import type { Delta, MergeOptions } from "./types.js";

/**
 * Reported by the object fold when the delta spelled no field it interprets.
 *
 * Such a delta is an empty container rather than an operation, so it is data:
 * it materializes its field instead of collapsing. One pass decides this,
 * because only the fold itself knows which keys it skipped and it must not
 * read a key twice to answer the question.
 */
const UNMENTIONED = Symbol("unmentioned");

/**
 * Configure an immutable delta fold for one state shape.
 *
 * The returned function has no held state. It builds a result before
 * returning, so invalid input can throw without ever partially mutating the
 * base tree, and a merge that changes nothing returns `base` by reference.
 *
 * The delta must be a plain object; anything else throws
 * `KeyfoldMergeError`. `Delta<T>` cannot fully enforce this for untyped or
 * structurally loose state types, or for parsed wire data.
 */
export function createMerger<T, Atomic = never>(
  options: MergeOptions = {},
): (base: T, delta: Delta<T, Atomic>) => T {
  const compiled = compileOptions(options);
  const context: FoldContext = {
    wireDeletes: compiled.wireDeletes,
    fold: (base, delta, policy, path) => fold(base, delta, policy, context, path),
  };

  return (base, delta) => {
    // The top level is not a field: replace or operator semantics here would
    // make the delta the entire new state, so it is always an object merge.
    if (!isPlainObject(delta)) {
      throw new KeyfoldMergeError("delta must be a plain object");
    }
    return fold(base, delta, compiled.root, context, "") as T;
  };
}

function fold(
  base: unknown,
  delta: unknown,
  policy: PolicyNode | undefined,
  context: FoldContext,
  path: string,
): unknown {
  // Replace is deliberately a pointer swap: no traversal or sanitizing pass.
  if (policy?.replace === true) return delta;

  if (Array.isArray(delta)) {
    if (policy?.keyField !== undefined) {
      const workingBase = Array.isArray(base) ? base : [];
      const folded = reconcile(
        workingBase,
        delta,
        policy.keyField,
        policy.children?.get(ITEM),
        context,
        path,
      );
      // A synthetic container is scaffolding, not a write, so item operations
      // that all found nothing collapse back to the original value. An empty
      // list is not a failed operation: it is data, and it materializes.
      return Object.is(folded, workingBase) && delta.length > 0 ? base : folded;
    }
    return delta;
  }

  if (isPlainObject(delta)) {
    const workingBase = isPlainObject(base) ? base : {};
    const folded = foldObject(workingBase, delta, policy, context, path);
    // An empty container is data, so it keeps the container it was folded
    // onto. Otherwise a synthetic container that took no write is scaffolding
    // from an operation that found nothing, and collapses back.
    if (folded === UNMENTIONED) return workingBase;
    return Object.is(folded, workingBase) ? base : folded;
  }

  return delta;
}

function foldObject(
  base: Record<string, unknown>,
  delta: Record<string, unknown>,
  policy: PolicyNode | undefined,
  context: FoldContext,
  path: string,
): Record<string, unknown> | typeof UNMENTIONED {
  const baseByKey = base as Record<PropertyKey, unknown>;
  // Copied lazily, on the first write that changes something, so a delta that
  // changes nothing returns the base object by reference.
  let next: Record<PropertyKey, unknown> | undefined;
  let mentioned = false;

  for (const key of enumerableOwnKeys(delta)) {
    const value = mentionedValue(delta, key);
    if (value === undefined) continue;

    // Past this guard the field is one the fold interprets, so the delta is
    // an operation rather than an empty container, however it turns out.
    mentioned = true;
    const hasBase = Object.hasOwn(base, key);
    if (value === DELETE || (context.wireDeletes && value === DELETE_TOKEN)) {
      if (hasBase) {
        next ??= copyPlainObject(base) as Record<PropertyKey, unknown>;
        delete next[key];
      }
      continue;
    }

    const childPolicy =
      // The policy ITEM edge is entered only by reconciliation. A literal
      // data key named '[]' and symbol keys must not inherit item policy.
      typeof key === "string" && key !== ITEM ? policy?.children?.get(key) : undefined;
    const baseValue = hasBase ? baseByKey[key] : undefined;
    const folded = fold(
      baseValue,
      value,
      childPolicy,
      context,
      typeof key === "string" ? (path === "" ? key : `${path}.${key}`) : `${path}[${String(key)}]`,
    );
    if (!Object.is(folded, baseValue)) {
      next ??= copyPlainObject(base) as Record<PropertyKey, unknown>;
      next[key] = folded;
    }
  }

  if (next !== undefined) return next;
  return mentioned ? base : UNMENTIONED;
}
