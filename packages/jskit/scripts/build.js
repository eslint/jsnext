/**
 * @fileoverview Bundles the toolkit with esbuild.
 *
 * The three analyses are written as a set of small modules that reference each
 * other's constants heavily — the scope analyzer reads the parse buffer
 * through several hundred of the parser's constants, and the flow analyzer
 * reads both formats the same way. Bundling lets those constants collapse into
 * the same scope, which matters more here than it would for ordinary
 * application code.
 *
 * Everything ships as one entry point. Nothing is shared by identity across
 * the internal boundaries — each analysis builds its own readers over the
 * caller's buffers — and the package sets `sideEffects: false`, so a consumer
 * who imports only `analyzeTree()` still leaves the parser behind.
 */

import { build } from "esbuild";
import { readFile, rm } from "node:fs/promises";

const { version } = JSON.parse(await readFile("package.json", "utf8"));

await rm("dist", { recursive: true, force: true });

const shared = {
	entryPoints: ["src/index.ts"],
	bundle: true,
	platform: "neutral",
	target: "es2022",
	format: "esm",
	sourcemap: true,
	define: { __JSKIT_VERSION__: JSON.stringify(version) },
	logLevel: "info",
};

await build({
	...shared,
	outfile: "dist/jskit.js",
});

await build({
	...shared,
	outfile: "dist/jskit.min.js",
	minify: true,
	sourcemap: false,
});

/*
 * The Node entry differs from the neutral one only in trying to load the
 * native binding, which needs `node:module`. The binding package stays
 * external so that its `require()` runs at runtime, where it can miss —
 * loading falls back to the TypeScript implementation in the same bundle.
 */
await build({
	...shared,
	entryPoints: ["src/index-node.ts"],
	platform: "node",
	external: ["@eslint/jskit-native"],
	outfile: "dist/jskit-node.js",
});
