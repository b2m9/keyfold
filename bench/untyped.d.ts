// The CommonJS contenders ship no types, and fast-json-patch types only its
// CommonJS entry, which Node cannot import by name.
declare module "json-merge-patch/lib/apply.js" {
  export default function apply(target: unknown, patch: unknown): unknown;
}

declare module "lodash.merge" {
  export default function merge<T>(object: T, ...sources: unknown[]): T;
}

declare module "fast-json-patch/index.mjs" {
  export * from "fast-json-patch";
}
