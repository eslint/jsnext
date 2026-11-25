/**
 * @fileoverview Generates the standard library's type buffer.
 *
 * The type analysis reads one file. What it knows of `Map`, `Promise`, or
 * `String` it reads from a type buffer built ahead of time from
 * TypeScript's own `lib.*.d.ts` files — this script builds it, by running
 * the library's text through `parse()`, `analyze()`, and `inferTypes()` as
 * the script it is, where every top-level declaration is a global and so an
 * export of the buffer.
 *
 * The buffer is written twice, base64-encoded both times: as
 * `src/types/lib-buffer.ts` for the TypeScript walk and as
 * `crates/jskit-core/src/types/lib_types.b64` for the Rust one, which must
 * read the same bytes to write the same buffers. The node-type index is
 * left out of both: nothing reads the library by its nodes.
 *
 * The buffer is a product of the walk, so it has to be regenerated whenever
 * the walk changes what it writes for a declaration file, and whenever the
 * TypeScript dependency moves. `tests/types/lib.test.ts` fails when it is
 * stale. `npm run build:lib` builds the package, runs this, and builds
 * again.
 */

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { analyze, inferTypes, parse } from "../../dist/jskit.js";
import { libSource, withoutNodeTypes } from "./lib-source.mjs";

const parsed = parse(libSource(), { source: true });

// `lib: []` and `lib: false`: the library is read as itself, not through one.
const types = withoutNodeTypes(
	inferTypes(parsed, analyze(parsed, { sourceType: "script", lib: [] }), {
		lib: false,
	}),
);
const encoded = Buffer.from(types).toString("base64");

writeFileSync(
	fileURLToPath(new URL("../../src/types/lib-buffer.ts", import.meta.url)),
	`/**
 * @fileoverview The standard library's type buffer, base64-encoded. Generated
 * by \`scripts/types/generate-lib.mjs\`; do not edit by hand.
 */

export const LIB_TYPES: string =
	"${encoded}";
`,
);
writeFileSync(
	fileURLToPath(
		new URL(
			"../../../jskit-native/crates/jskit-core/src/types/lib_types.b64",
			import.meta.url,
		),
	),
	encoded,
);

console.log(`bytes=${types.byteLength}`);
