import { configurable } from "./configure.js";
import { KeyfoldMergeError } from "./errors.js";
import { copyPlainObject, enumerableOwnKeys, isPlainObject, mentionedValue } from "./objects.js";
import { isOperatorKey, isTombstone } from "./operators.js";
import { fieldPath, ITEM, type PolicyNode } from "./paths.js";
import { reconcile, reconcileAll } from "./reconcile.js";
import type { PlainMerger } from "./types.js";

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
 * The delta must be a plain object; anything else throws `KeyfoldMergeError`,
 * and so does a malformed or misplaced `$delete` or `$all` in an object the
 * fold interprets.
 *
 * `createMerger<State>()` merges without options, and
 * `createMerger<State>().with(options)` with them. They come in a second call
 * because TypeScript infers either all type arguments of a call or none, and
 * the delta type needs the options' own.
 */
export function createMerger<T, Atomic = never>(): PlainMerger<T, Atomic> {
  return configurable(arguments, (policy) => (base: T, delta: unknown) => {
    // The top level is not a field: replace or operator semantics here would
    // make the delta the entire new state, so it is always an object merge.
    if (!isPlainObject(delta)) {
      throw new KeyfoldMergeError("delta must be a plain object");
    }
    return fold(base, delta, policy, "") as T;
  }) as PlainMerger<T, Atomic>;
}

function fold(
  base: unknown,
  delta: unknown,
  policy: PolicyNode | undefined,
  path: string,
): unknown {
  // Replace is deliberately a pointer swap: no traversal or sanitizing pass.
  if (policy?.replace === true) return delta;

  if (policy?.keyField !== undefined) {
    const workingBase = Array.isArray(base) ? base : [];
    const itemPolicy = policy.children?.get(ITEM);
    if (Array.isArray(delta)) {
      const folded = reconcile(workingBase, delta, policy.keyField, itemPolicy, fold, path);
      // A synthetic container is scaffolding, not a write, so item operations
      // that all found nothing collapse back to the original value. An empty
      // list is not a failed operation: it is data, and it materializes.
      return Object.is(folded, workingBase) && delta.length > 0 ? base : folded;
    }
    // At a keyed path the object position is the complete-list operator. It
    // is data: it always leaves the list it declares, so it never collapses.
    if (isPlainObject(delta)) {
      return reconcileAll(workingBase, delta, policy.keyField, itemPolicy, fold, path);
    }
  }

  if (isPlainObject(delta)) {
    const workingBase = isPlainObject(base) ? base : {};
    const folded = foldObject(workingBase, delta, policy, path);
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
    // Every well-formed operator is consumed before its object is folded, so
    // one that arrives here is malformed or misplaced, never data.
    if (isOperatorKey(key)) {
      throw new KeyfoldMergeError(
        `'${fieldPath(path, key)}' is reserved: a field delete is exactly { $delete: true }, ` +
          `and { $all: [...] } needs a keyBy path`,
      );
    }

    // Past this guard the field is one the fold interprets, so the delta is
    // an operation rather than an empty container, however it turns out.
    mentioned = true;
    const hasBase = Object.hasOwn(base, key);
    if (isTombstone(value)) {
      if (hasBase) {
        next ??= copyPlainObject(base) as Record<PropertyKey, unknown>;
        delete next[key];
      }
      continue;
    }

    // Symbol keys never inherit policy. The '[]' item edge cannot be reached
    // here: only keyed nodes carry it, and they never enter the object fold.
    const childPolicy = typeof key === "string" ? policy?.children?.get(key) : undefined;
    const baseValue = hasBase ? baseByKey[key] : undefined;
    const folded = fold(baseValue, value, childPolicy, fieldPath(path, key));
    if (!Object.is(folded, baseValue)) {
      next ??= copyPlainObject(base) as Record<PropertyKey, unknown>;
      next[key] = folded;
    }
  }

  if (next !== undefined) return next;
  return mentioned ? base : UNMENTIONED;
}
