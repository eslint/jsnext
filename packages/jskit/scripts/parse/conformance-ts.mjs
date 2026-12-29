/**
 * @fileoverview Differential test of the TypeScript AST against
 * `@typescript-eslint/parser`.
 *
 * The counterpart to `conformance-js.mjs` for `dialect: "ts"`, with two
 * differences that come from the reference implementation rather than from
 * this one:
 *
 * - Every file is parsed as a module. TypeScript files in the wild are
 *   modules, and the reference parser's script mode differs in ways that have
 *   nothing to do with the syntax being checked.
 * - A property the reference parser leaves `undefined` is `null` here, so
 *   `stable()` folds the two together before comparing. That divergence is
 *   deliberate and documented.
 *
 * The other documented difference, the `cooked` value of a template escape
 * nothing can read, is absorbed by `asSpecifiedCooked()`. Everything else is a
 * defect.
 */

import { parse as tsParse } from "@typescript-eslint/parser";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse, toAST } from "../../dist/jskit.js";

/** How many distinct problems to print before giving up. */
const MAX_REPORTED = 20;

/**
 * Collects every TypeScript file under a directory.
 * @param dir The directory to walk.
 * @param out Where to collect the paths.
 * @param depth How deep the walk already is.
 * @returns The collected paths.
 */
function walk(dir, out = [], depth = 0) {
	if (depth > 7) {
		return out;
	}

	let entries;

	try {
		entries = readdirSync(dir);
	} catch {
		return out;
	}

	for (const name of entries) {
		const full = join(dir, name);
		let stats;

		try {
			stats = statSync(full);
		} catch {
			continue;
		}

		if (stats.isDirectory()) {
			walk(full, out, depth + 1);
		} else if (/\.(ts|mts|cts|tsx)$/u.test(name) && stats.size < 900_000) {
			out.push(full);
		}
	}

	return out;
}

/**
 * Matches template text whose every escape has a value in the specification.
 * The ones that do not are a decimal digit other than a lone `\0`, and a
 * malformed `\x` or `\u`.
 */
const READABLE_TEMPLATE =
	/^(?:[^\\]|\\(?:0(?!\d)|x[\da-fA-F]{2}|u[\da-fA-F]{4}|u\{0*(?:10|[\da-fA-F])?[\da-fA-F]{1,4}\}|[^\dxu]))*$/u;

/**
 * Restates the reference parser's template element the way this parser states
 * it.
 *
 * The reference gives an element whose escape it cannot read a `cooked` string
 * with that escape left as written, where `cooked` is `null` here. That is a
 * deliberate deviation. Whether an escape is readable is decided from the raw
 * text alone, so a `null` this parser produces for any other reason still shows
 * up in the diff. See `docs/deviations.md`.
 * @param value The `value` of a `TemplateElement`.
 * @returns The value with `cooked` as this parser has it.
 */
function asSpecifiedCooked(value) {
	return READABLE_TEMPLATE.test(value.raw)
		? value
		: { ...value, cooked: null };
}

/**
 * Reduces a tree to a form two parsers can be compared in.
 *
 * Beyond sorting keys, this reconciles the ways the two representations differ
 * without disagreeing: a `range` becomes the `start` and `end` this parser
 * emits, the fields that exist only to navigate the tree are dropped, and a
 * property that is `null`, `undefined`, or absent is dropped on both sides.
 * That last one is deliberate. This parser always spells "nothing here" as
 * `null` while the reference parsers sometimes leave the property off
 * entirely; see `docs/deviations.md`.
 * @param value The node, list, or leaf value to reduce.
 * @param isReference Whether the reference parser produced it.
 * @returns The same value in the shared form.
 */
function stable(value, isReference) {
	if (value === undefined) {
		return null;
	}

	if (value === null || typeof value !== "object") {
		return typeof value === "bigint" ? `#${value}` : value;
	}

	if (Array.isArray(value)) {
		return value.map(item => stable(item, isReference));
	}

	if (value instanceof RegExp) {
		return `re:${value.source}/${value.flags}`;
	}

	const flat = {};

	for (const key of Object.keys(value)) {
		if (["tokens", "comments", "loc", "range", "parent"].includes(key)) {
			continue;
		}

		// A property with no value compares the same as no property at all.
		if (value[key] === null || value[key] === undefined) {
			continue;
		}

		flat[key] =
			isReference && value.type === "TemplateElement" && key === "value"
				? asSpecifiedCooked(value[key])
				: value[key];
	}

	if (Array.isArray(value.range)) {
		flat.start = value.range[0];
		flat.end = value.range[1];
	}

	const out = {};

	for (const key of Object.keys(flat).sort()) {
		out[key] = stable(flat[key], isReference);
	}

	return out;
}

/**
 * Finds the offset at which two serialized trees first disagree.
 * @param expected The reference parser's tree, serialized.
 * @param actual This parser's tree, serialized.
 * @returns The index of the first differing character.
 */
function firstDifference(expected, actual) {
	let i = 0;

	while (i < expected.length && expected[i] === actual[i]) {
		i++;
	}

	return i;
}

const files = walk(process.argv[2] ?? "../../node_modules").slice(
	0,
	Number(process.argv[3] ?? 400),
);

/**
 * Restates a `Program`'s extent the way `@typescript-eslint/parser` states it.
 *
 * Both dialects report `espree`'s extent here — the first and last statement,
 * or the whole text for an empty program. `@typescript-eslint/parser` instead
 * gives every program the whole text. That is a deliberate deviation. A start
 * that is not `espree`'s answer becomes `-1`, which no tree carries, so that one
 * wrong by being `0` already still shows up in the diff. See
 * `docs/deviations.md`.
 * @param program The `Program` node this parser produced.
 * @param code The source text it was parsed from.
 * @returns A shallow copy carrying the reference parser's extent.
 */
function asReferenceProgramExtent(program, code) {
	const [first] = program.body;
	// Decorators before an `export` sit outside the export, not the program.
	const expectedStart = Math.min(
		first?.start ?? 0,
		first?.declaration?.decorators?.[0]?.start ?? Infinity,
	);

	return {
		...program,
		start: program.start === expectedStart ? 0 : -1,
		end: code.length,
	};
}

let ok = 0;
let mismatch = 0;
let threw = 0;
const seen = new Set();

for (const file of files) {
	const code = readFileSync(file, "utf8");
	const jsx = /\.tsx$/u.test(file);
	let expected;

	try {
		expected = tsParse(code, {
			sourceType: "module",
			range: true,
			loc: false,
			jsx,
		});
	} catch {
		continue;
	}

	let actual;

	try {
		actual = toAST(
			parse(code, { sourceType: "module", jsx, tokens: true }),
			{
				sourceType: "module",
				dialect: "ts",
			},
		);
	} catch (error) {
		threw++;

		const key = `T${error.message.replace(/\(\d+:\d+\)/u, "")}`;

		if (!seen.has(key)) {
			seen.add(key);
			console.log(`THROW ${file}: ${error.message}`);
		}

		continue;
	}

	const a = JSON.stringify(stable(expected, true));
	const b = JSON.stringify(
		stable(asReferenceProgramExtent(actual, code), false),
	);

	if (a === b) {
		ok++;
	} else {
		mismatch++;

		const at = firstDifference(a, b);
		const key = `D${a.slice(Math.max(0, at - 30), at + 40)}`;

		if (!seen.has(key)) {
			seen.add(key);

			const from = Math.max(0, at - 50);

			console.log(
				`DIFF ${file}\n   exp ${a.slice(from, at + 80)}\n` +
					`   got ${b.slice(from, at + 80)}`,
			);
		}
	}

	if (seen.size > MAX_REPORTED) {
		break;
	}
}

console.log(
	`files=${files.length} ok=${ok} mismatch=${mismatch} threw=${threw}`,
);

if (mismatch > 0 || threw > 0) {
	process.exitCode = 1;
}
