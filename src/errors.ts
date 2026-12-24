/** The base of every error keyfold throws on purpose, so one `instanceof` check catches them all. */
export abstract class KeyfoldError extends Error {}

/**
 * Thrown by `with` when options are malformed or contradictory, and by
 * `createMerger` or `createDiffer` when they are passed any argument.
 */
export class KeyfoldConfigError extends KeyfoldError {
  override readonly name = "KeyfoldConfigError";
}

/** Thrown by a merger when base or delta data violates the contract. */
export class KeyfoldMergeError extends KeyfoldError {
  override readonly name = "KeyfoldMergeError";
}

/** Thrown by a differ when it cannot derive a delta from `base` to `next`. */
export class KeyfoldDiffError extends KeyfoldError {
  override readonly name = "KeyfoldDiffError";
}
