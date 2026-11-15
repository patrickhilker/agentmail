import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/cli.ts"],
  format: "esm",
  platform: "node",
  target: "node24",
  outDir: "dist",
  clean: true,
  // Single self-contained file: the release asset is installed without node_modules.
  deps: { alwaysBundle: [/.*/] },
  banner: { js: "import { createRequire as __kimCreateRequire } from 'node:module'; const require = __kimCreateRequire(import.meta.url);" },
});
