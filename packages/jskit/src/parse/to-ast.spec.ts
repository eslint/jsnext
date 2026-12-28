/**
 * @fileoverview Unit tests for the decoder behind `toAST()`.
 *
 * `tests/parse/to-ast-variants.test.ts` holds the four variants together
 * through the public entry points, where `eslintParser` validates before it
 * decodes. A program its dialect forbids never reaches the decoder there, so
 * this file hands the decoder such programs directly.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "./api.js";
import { readLineStarts } from "./binary.js";
import { LineIndex } from "./locations.js";
import { AstReader } from "./reader.js";
import { decodeTree } from "./to-ast.js";

/**
 * Copies a decoded tree without `range` and `loc`, checking both on the way.
 * @param value The tree, subtree, or leaf to copy.
 * @returns The copy.
 */
function withoutPositions(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(withoutPositions);
	}

	if (
		value === null ||
		typeof value !== "object" ||
		value instanceof RegExp
	) {
		return value;
	}

	const { range, loc, ...rest } = value as Record<string, unknown>;

	if (typeof rest.type === "string") {
		expect(range).toEqual([rest.start, rest.end]);
		expect(loc).toBeDefined();
	}

	return Object.fromEntries(
		Object.entries(rest).map(([key, child]) => [
			key,
			withoutPositions(child),
		]),
	);
}

describe("decodeTree()", () => {
	it.each([
		["javascript.json", false],
		["jsx.json", true],
		["typescript.json", false],
		["tsx.json", true],
	])("adds only positions to %s, in both dialects", (file, jsx) => {
		const sources: string[] = JSON.parse(
			readFileSync(
				new URL(`../../tests/parse/fixtures/${file}`, import.meta.url),
				"utf8",
			),
		);

		for (const code of sources) {
			const result = parse(code, { jsx });
			const lines = new LineIndex(readLineStarts(result));

			for (const typescript of [false, true]) {
				expect(
					withoutPositions(
						decodeTree(new AstReader(result), typescript, lines),
					),
					code,
				).toEqual(decodeTree(new AstReader(result), typescript, null));
			}
		}
	});
});
