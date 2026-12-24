import { KeyfoldConfigError } from "./errors.js";
import { compileOptions, type PolicyNode } from "./paths.js";
import type { MergeOptions } from "./types.js";

/** The function without options, carrying a `with` that builds one with them. */
export function configurable<F extends object>(
  args: ArrayLike<unknown>,
  build: (policy: PolicyNode) => F,
): F & { with: (options: MergeOptions) => F } {
  // Options passed to the factory itself would be ignored, and with them the
  // policy, so an untyped caller hears about it here.
  if (args.length > 0) {
    throw new KeyfoldConfigError("the factory takes no arguments, pass options to .with(options)");
  }
  const configured = (options: MergeOptions) => build(compileOptions(options));
  return Object.assign(configured({}), { with: configured });
}
