/**
 * @fileoverview Unit tests for the generated decoder tables.
 *
 * `decodeTree()` has four variants, and one of them is out of reach from
 * outside: the located JavaScript decoder only ever runs for `eslintParser`,
 * which validates first and so refuses every program with TypeScript in it.
 * The decoder still has a branch for each TypeScript property, because phase
 * one accepts the syntax, and this is where those are held to the plain one.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "./api.js";
import { readLineStarts } from "./binary.js";
import { LineIndex } from "./locations.js";
import { AstReader } from "./reader.js";
import { decodeTree } from "./to-ast.js";

/**
 * Programs that phase one accepts and the reference parser does not, so they
 * cannot be fixtures: it is `validate()` that has something to say here.
 */
const UNVALIDATED = [
	"abstract class A { @d abstract b(): void; @d abstract c: D; abstract e; }",
	"abstract class A { @d abstract accessor b: C; abstract accessor d; }",
	"let a: import(B);",
];

/**
 * Serializes a tree without its positions, checking they were there.
 * @param tree The located tree.
 * @returns The serialized form.
 */
function withoutPositions(tree: unknown): string {
	return serialize(tree, (key, value) => {
		if (key === "range" || key === "loc") {
			return undefined;
		}

		if (
			value !== null &&
			typeof value === "object" &&
			typeof (value as { type?: unknown }).type === "string"
		) {
			const node = value as {
				start: number;
				end: number;
				range: unknown;
				loc: unknown;
			};

			expect(node.range).toEqual([node.start, node.end]);
			expect(node.loc).toBeDefined();
		}

		return value;
	});
}

/**
 * Serializes a tree with the values `JSON.stringify()` refuses made strings.
 * @param tree The tree to serialize.
 * @param replace What to do to each value first.
 * @returns The serialized form.
 */
function serialize(
	tree: unknown,
	replace: (key: string, value: unknown) => unknown = (_, value) => value,
): string {
	return JSON.stringify(tree, (key, value: unknown) =>
		typeof value === "bigint" || value instanceof RegExp
			? String(value)
			: replace(key, value),
	);
}

describe("decodeTree()", () => {
	for (const [file, jsx] of [
		["javascript.json", false],
		["jsx.json", true],
		["typescript.json", false],
		["tsx.json", true],
	] as const) {
		for (const typescript of [true, false]) {
			it(`adds only positions to ${file} with typescript: ${typescript}`, () => {
				const list: string[] = JSON.parse(
					readFileSync(
						new URL(
							`../../tests/parse/fixtures/${file}`,
							import.meta.url,
						),
						"utf8",
					),
				).concat(UNVALIDATED);
				let decoded = 0;

				for (const code of list) {
					let parsed;

					try {
						parsed = parse(code, { jsx });
					} catch {
						// A fixture for a script is not this test's to read.
						continue;
					}

					const reader = new AstReader(parsed);

					expect(
						withoutPositions(
							decodeTree(
								reader,
								typescript,
								new LineIndex(readLineStarts(parsed)),
							),
						),
						code,
					).toBe(serialize(decodeTree(reader, typescript, null)));
					decoded++;
				}

				expect(decoded).toBeGreaterThan(list.length / 2);
			});
		}
	}
});
