// Usage: node size.ts
// Minified and gzipped size of each contender's entry point, bundled for the
// browser with tree shaking. Each entry imports what contenders.ts calls, so
// unused exports are shaken out.

import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { rolldown } from "vite/rolldown";

const entries: Record<string, string> = {
  "keyfold createMerger": `export { createMerger } from "@b2m9/keyfold";`,
  "keyfold createDiffer": `export { createDiffer } from "@b2m9/keyfold";`,
  "spread reducer (hand-written)": `export { spread } from "./reducer.ts";`,
  "immer produce": `export { produce } from "immer";`,
  "immer applyPatches + enablePatches": `import { applyPatches, enablePatches } from "immer"; enablePatches(); export { applyPatches };`,
  "mutative create": `export { create } from "mutative";`,
  "replaceEqualDeep (@tanstack/query-core)": `export { replaceEqualDeep } from "@tanstack/query-core";`,
  "lodash.merge": `export { default } from "lodash.merge";`,
  "json-merge-patch apply": `export { default } from "json-merge-patch/lib/apply.js";`,
  "fast-json-patch applyPatch": `export { applyPatch } from "fast-json-patch/index.mjs";`,
};

const ENTRY = "\0entry";
const DIST = resolve(import.meta.dirname, "../dist") + "/";
const kib = (bytes: number) => `${(bytes / 1024).toFixed(2)} KiB`;

console.log("| entry point | min | min+gz |\n| --- | ---: | ---: |");
for (const [name, contents] of Object.entries(entries)) {
  const bundle = await rolldown({
    input: ENTRY,
    cwd: import.meta.dirname,
    platform: "browser",
    // Without a tsconfig, keyfold resolves through its package exports to
    // the shipped dist rather than the src paths mapping in tsconfig.json.
    tsconfig: false,
    transform: { define: { "process.env.NODE_ENV": '"production"' } },
    plugins: [
      {
        name: "entry",
        resolveId: (id) => (id === ENTRY ? id : null),
        load: (id) => (id === ENTRY ? contents : null),
      },
    ],
  });
  const { output } = await bundle.generate({ format: "esm", minify: true });
  await bundle.close();
  const [chunk] = output;
  if (
    name.startsWith("keyfold") &&
    !chunk.moduleIds.every((id) => id === ENTRY || id.startsWith(DIST))
  ) {
    throw new Error(`keyfold was bundled from ${chunk.moduleIds.join(", ")}, not ${DIST}`);
  }
  const code = Buffer.from(chunk.code);
  console.log(`| ${name} | ${kib(code.length)} | ${kib(gzipSync(code, { level: 9 }).length)} |`);
}
