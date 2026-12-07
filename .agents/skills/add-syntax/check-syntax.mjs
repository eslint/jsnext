/**
 * @fileoverview Checks a list of programs that exercise one piece of syntax
 * against everything that has an opinion about them.
 *
 * Adding syntax is mostly a matter of finding out where the parser is wrong,
 * and the corpus cannot tell you: `node_modules` holds working code, so it
 * has nothing in it that should be rejected and little that uses anything
 * new. This takes the programs you write down — the valid ones and the ones
 * that must be refused — and for each of them checks:
 *
 * - the verdict of `parse()` and `validate()` against the one you stated;
 * - the native implementation: the same verdict, the same messages, and
 *   byte-identical parse, scope, flow, and type buffers;
 * - the reference parser: whether it agrees about validity, and whether the
 *   two trees match;
 * - the scope analyzer: both entry points produce the same graph.
 *
 *     node .agents/skills/add-syntax/check-syntax.mjs <cases.json>
 *     node .agents/skills/add-syntax/check-syntax.mjs <cases.json> --emit <dir>
 *
 * Run from the repository root, after `npm run build`. The cases file is a
 * JSON array; see `cases.example.json` beside this file.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const ROOT = new URL("../../../", import.meta.url);
const require = createRequire(new URL("package.json", ROOT));

/**
 * Imports a module by its path under the repository root.
 * @param {string} path The path, relative to the root.
 * @returns {Promise<object>} The module namespace.
 */
function load(path) {
	return import(new URL(path, ROOT).href);
}

const args = process.argv.slice(2);
const emitIndex = args.indexOf("--emit");
const emitDir = emitIndex === -1 ? null : args[emitIndex + 1];
const casesPath = args.find(
	(arg, index) =>
		!arg.startsWith("--") && (emitIndex === -1 || index !== emitIndex + 1),
);

if (!casesPath || (emitIndex !== -1 && !emitDir)) {
	console.error(
		"usage: node .agents/skills/add-syntax/check-syntax.mjs <cases.json> [--emit <dir>]",
	);
	process.exit(2);
}

const cases = JSON.parse(readFileSync(casesPath, "utf8")).map(item => ({
	sourceType: "module",
	dialect: "js",
	jsx: false,
	expect: "valid",
	...item,
}));

/*
 * The Node entry is the one that can switch implementations: `setNative()`
 * registers the binding or clears it, which is how the differential tools in
 * `packages/jskit-native/tools/` compare the two.
 */
const jskit = await load("packages/jskit/dist/jskit-node.js");
const binding = require("./packages/jskit-native/index.js");
const { serializeBinary, serializeReference, firstDifference } = await load(
	"packages/jskit/scripts/scope/serialize.mjs",
);

/** What the JavaScript scope conformance run compares. */
const JS_FLAGS = { index: true, partial: true, typeRefs: false };

/** What the TypeScript run compares. */
const TS_FLAGS = {
	index: false,
	partial: false,
	typeRefs: true,
	dropLibVariables: true,
};

/**
 * Runs one implementation over a case, as far as it gets.
 * @param {object} item The case.
 * @param {object|null} native The binding to register, or `null` for the
 *      TypeScript implementation.
 * @returns {object} The verdict, what produced it, and every buffer.
 */
function run(item, native) {
	const { code, sourceType, dialect, jsx } = item;
	const out = {
		verdict: "valid",
		phase: null,
		detail: "",
		parsed: null,
		scope: null,
		flow: null,
		types: null,
	};

	jskit.setNative(native);

	try {
		try {
			out.parsed = jskit.parse(code, { sourceType, dialect, jsx });
		} catch (error) {
			out.verdict = "invalid";
			out.phase = "parse";
			out.detail = error.message;

			return out;
		}

		const problems = jskit.validate(out.parsed, {
			sourceType,
			dialect,
			jsx,
		});

		if (problems.length > 0) {
			out.verdict = "invalid";
			out.phase = "validate";
			out.detail = JSON.stringify(problems);

			return out;
		}

		out.scope = jskit.analyze(out.parsed, { sourceType, dialect });
		out.flow = jskit.createGraph(out.parsed, out.scope);
		out.types = jskit.inferTypes(out.parsed, out.scope);

		return out;
	} finally {
		jskit.setNative(binding);
	}
}

/**
 * Whether two buffers hold the same bytes.
 * @param {ArrayBufferLike} a One buffer.
 * @param {ArrayBufferLike} b The other.
 * @returns {boolean} `true` when they are identical.
 */
function sameBytes(a, b) {
	return Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
}

/**
 * Reduces a tree so that two parsers' output can be compared.
 * @param {unknown} value The value to reduce.
 * @returns {unknown} The value with positional and navigational fields
 *      removed, and `undefined` read as `null`.
 */
function stable(value) {
	if (value === undefined) {
		return null;
	}

	if (value === null || typeof value !== "object") {
		return typeof value === "bigint" ? `#${value}` : value;
	}

	if (Array.isArray(value)) {
		return value.map(stable);
	}

	if (value instanceof RegExp) {
		return String(value);
	}

	const flat = {};

	for (const key of Object.keys(value)) {
		if (!["tokens", "comments", "loc", "range", "parent"].includes(key)) {
			flat[key] = value[key];
		}
	}

	if (Array.isArray(value.range)) {
		flat.start = value.range[0];
		flat.end = value.range[1];
	}

	const out = {};

	for (const key of Object.keys(flat).sort()) {
		out[key] = stable(flat[key]);
	}

	return out;
}

/**
 * Finds the first place two reduced trees differ.
 * @param {unknown} ours This parser's tree.
 * @param {unknown} theirs The reference parser's tree.
 * @param {string} path Where in the tree the two values sit.
 * @returns {string|null} A description of the difference, or `null`.
 */
function treeDifference(ours, theirs, path) {
	if (ours === theirs) {
		return null;
	}

	if (
		ours === null ||
		theirs === null ||
		typeof ours !== "object" ||
		typeof theirs !== "object"
	) {
		return `${path}: ours ${JSON.stringify(ours)}, reference ${JSON.stringify(theirs)}`;
	}

	for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
		if (!(key in ours)) {
			// `dialect: "js"` omits what the reference leaves null.
			if (theirs[key] === null) {
				continue;
			}

			return `${path}.${key}: missing from ours`;
		}

		if (!(key in theirs)) {
			if (ours[key] === null) {
				continue;
			}

			return `${path}.${key}: missing from the reference`;
		}

		const found = treeDifference(ours[key], theirs[key], `${path}.${key}`);

		if (found !== null) {
			return found;
		}
	}

	return null;
}

/**
 * Parses a case with the parser this one replaces for its dialect.
 * @param {object} item The case.
 * @returns {{tree: object|null, message: string}} The tree, or why not.
 */
function reference(item) {
	const { code, sourceType, dialect, jsx } = item;

	try {
		if (dialect === "ts") {
			return {
				tree: require("@typescript-eslint/parser").parse(code, {
					sourceType,
					range: true,
					loc: false,
					ecmaFeatures: { jsx },
				}),
				message: "",
			};
		}

		return {
			tree: require("espree").parse(code, {
				ecmaVersion: "latest",
				sourceType,
				range: true,
				ecmaFeatures: { jsx },
			}),
			message: "",
		};
	} catch (error) {
		return { tree: null, message: error.message };
	}
}

/**
 * The file extension that makes the differential tools read a case the way
 * it was written.
 * @param {object} item The case.
 * @returns {string} The extension, with its dot.
 */
function extensionOf(item) {
	if (item.dialect === "ts") {
		return item.jsx
			? ".tsx"
			: item.sourceType === "module"
				? ".mts"
				: ".cts";
	}

	return item.jsx ? ".jsx" : item.sourceType === "module" ? ".mjs" : ".cjs";
}

let failures = 0;
let notes = 0;

if (binding === null) {
	console.log(
		"note  the native binding is not built, so the two implementations are not compared\n",
	);
}

for (const [index, item] of cases.entries()) {
	const label = `#${index} [${item.dialect} ${item.sourceType}] ${JSON.stringify(item.code)}`;
	const lines = [];
	const fail = message => {
		failures++;
		lines.push(`  FAIL  ${message}`);
	};
	const note = message => {
		notes++;
		lines.push(`  note  ${message}`);
	};
	const ours = run(item, null);

	if (ours.verdict !== item.expect) {
		fail(
			ours.verdict === "valid"
				? "accepted, but the case says it must be rejected"
				: `rejected by ${ours.phase}(), but the case says it is valid: ${ours.detail}`,
		);
	}

	if (binding !== null) {
		const theirs = run(item, binding);

		if (theirs.verdict !== ours.verdict || theirs.phase !== ours.phase) {
			fail(
				`native disagrees: ${theirs.verdict}${theirs.phase ? ` in ${theirs.phase}()` : ""}`,
			);
		} else if (theirs.detail !== ours.detail) {
			fail(
				`native reports differently:\n        ts     ${ours.detail}\n        native ${theirs.detail}`,
			);
		} else {
			for (const name of ["parsed", "scope", "flow", "types"]) {
				if (
					ours[name] !== null &&
					!sameBytes(ours[name], theirs[name])
				) {
					fail(`native ${name} buffer differs`);
				}
			}
		}
	}

	const theirs = reference(item);
	const referenceName =
		item.dialect === "ts" ? "@typescript-eslint/parser" : "espree";

	if (ours.verdict === "valid" && theirs.tree === null) {
		note(
			`${referenceName} rejects it, so no tree was compared: ${theirs.message}`,
		);
	} else if (ours.verdict === "invalid" && theirs.tree !== null) {
		note(`${referenceName} accepts it; read why before trusting either`);
	}

	if (ours.verdict === "valid") {
		const ast = jskit.toAST(ours.parsed, {
			sourceType: item.sourceType,
			dialect: item.dialect,
		});

		if (theirs.tree !== null) {
			// Only the body: a `Program`'s own extent is a recorded deviation.
			const difference = treeDifference(
				stable(ast.body),
				stable(theirs.tree.body),
				"body",
			);

			if (difference !== null) {
				fail(`tree differs from ${referenceName} at ${difference}`);
			}
		}

		const options = { sourceType: item.sourceType, dialect: item.dialect };
		const flags = item.dialect === "ts" ? TS_FLAGS : JS_FLAGS;

		try {
			const difference = firstDifference(
				serializeBinary(
					jskit.toScopeManager(ours.scope, ours.parsed),
					item.dialect === "ts"
						? { ...flags, tsProgramExtent: true }
						: flags,
				),
				serializeReference(
					jskit.toScopeManager(jskit.analyzeTree(ast, options), ast),
					flags,
				),
			);

			if (difference !== null) {
				fail(`scope entry points disagree: ${difference}`);
			}
		} catch (error) {
			fail(`scope analysis threw: ${error.message}`);
		}
	}

	if (lines.length > 0) {
		console.log(label);
		console.log(lines.join("\n"));
	}
}

if (emitDir !== null) {
	const directory = resolve(emitDir);

	mkdirSync(directory, { recursive: true });

	for (const [index, item] of cases.entries()) {
		writeFileSync(
			join(directory, `case-${index}${extensionOf(item)}`),
			item.code,
		);
	}

	console.log(`\nwrote ${cases.length} file(s) to ${directory}`);
}

console.log(`\ncases=${cases.length} failures=${failures} notes=${notes}`);
process.exit(failures > 0 ? 1 : 0);
