/**
 * Thrown by `with` when options are malformed or contradictory, and by
 * `createMerger` or `createDiffer` when they are passed any argument.
 */
export class KeyfoldConfigError extends Error {
  override readonly name = "KeyfoldConfigError";
}

/** Thrown during a merge when base or delta data violates the contract. */
export class KeyfoldMergeError extends Error {
  override readonly name = "KeyfoldMergeError";
}

/** Thrown by a differ when it cannot encode `next` as a delta. */
export class KeyfoldDiffError extends Error {
  override readonly name = "KeyfoldDiffError";
}
