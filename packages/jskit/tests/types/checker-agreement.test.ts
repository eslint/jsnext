/**
 * @fileoverview Places where the analysis once answered differently from
 * `ts.TypeChecker` about a type the program states outright, and what it
 * answers now.
 */

import { describe, expect, it } from "vitest";
import {
	TYPE_NUMBER,
	TYPE_STRING,
	TYS_READONLY,
	TY_SHAPE,
} from "../../src/index.js";
import { typesOf, type TypesFixture } from "./helpers.js";

/**
 * A reference to the identifier a snippet starts at.
 * @param code The program.
 * @param snippet Text that begins with the identifier.
 * @returns The positional reference.
 */
function use(code: string, snippet: string): { type: string; start: number } {
	return { type: "Identifier", start: code.lastIndexOf(snippet) };
}

/**
 * The shape word of the type recorded at an identifier.
 * @param fixture The fixture holding the program.
 * @param code The program.
 * @param snippet Text that begins with the identifier.
 * @returns The `TYS_*` bits.
 */
function shapeAt(fixture: TypesFixture, code: string, snippet: string): number {
	return fixture.reader.typeField(
		fixture.queries.getTypeId(use(code, snippet)),
		TY_SHAPE,
	);
}

describe("readonly arrays", () => {
	it("records readonly T[] as an array of T", () => {
		const code = `let a: readonly number[]; a;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isArray(use(code, "a;"))).toBe(true);
		expect(fixture.queries.isTuple(use(code, "a;"))).toBe(false);
		expect(fixture.queries.getElementTypeId(use(code, "a;"))).toBe(
			TYPE_NUMBER,
		);
		expect(fixture.queries.mayBeNullish(use(code, "a;"))).toBe(false);
	});

	it("records it as the reference ReadonlyArray<T> spells", () => {
		const code = `let a: readonly string[]; let b: ReadonlyArray<string>; let c: string[]; a; b; c;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeName(use(code, "a;"))).toBe(
			"ReadonlyArray",
		);
		expect(fixture.queries.getTypeOrigin(use(code, "a;"))).toEqual({
			kind: "lib",
			specifier: null,
		});
		expect(shapeAt(fixture, code, "a;") & TYS_READONLY).toBe(TYS_READONLY);
		expect(shapeAt(fixture, code, "b;") & TYS_READONLY).toBe(TYS_READONLY);
		expect(shapeAt(fixture, code, "c;") & TYS_READONLY).toBe(0);
	});

	it("renders the way the checker does", () => {
		const code = `let a: readonly number[]; let b: readonly (string | number)[]; let c: ReadonlyArray<string>; let d: readonly string[][]; a; b; c; d;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			"readonly number[]",
		);
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe(
			"readonly (string | number)[]",
		);
		expect(fixture.queries.typeToString(use(code, "c;"))).toBe(
			"readonly string[]",
		);
		expect(fixture.queries.typeToString(use(code, "d;"))).toBe(
			"readonly string[][]",
		);
	});

	it("reads elements and loop variables through it", () => {
		const code = `declare const a: readonly string[];
const first = a[0];
for (const item of a) { item; }
first;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeId(use(code, "first;"))).toBe(
			TYPE_STRING,
		);
		expect(fixture.queries.getTypeId(use(code, "item;"))).toBe(TYPE_STRING);
	});

	it("normalizes a readonly tuple of one rest element to it", () => {
		const code = `let a: readonly [...string[]]; a;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isArray(use(code, "a;"))).toBe(true);
		expect(fixture.queries.isTuple(use(code, "a;"))).toBe(false);
		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			"readonly string[]",
		);
	});

	it("still defers the operators that compute a type", () => {
		const code = `let k: keyof { a: 1 }; declare const u: unique symbol; k; u;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isArray(use(code, "k;"))).toBe(false);
		expect(fixture.queries.isTypeOf(use(code, "k;"), "string")).toBe(false);
		expect(fixture.queries.isTypeOf(use(code, "u;"), "symbol")).toBe(false);
	});
});

describe("readonly tuples", () => {
	it("records readonly [A, B] as a tuple", () => {
		const code = `let t: readonly [number, string]; let m: [number, string]; t; m;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isTuple(use(code, "t;"))).toBe(true);
		expect(fixture.queries.isArray(use(code, "t;"))).toBe(false);
		expect(fixture.queries.isTypeOf(use(code, "t;"), "object")).toBe(true);
		expect(fixture.queries.mayBeNullish(use(code, "t;"))).toBe(false);
		expect(shapeAt(fixture, code, "t;") & TYS_READONLY).toBe(TYS_READONLY);
		expect(shapeAt(fixture, code, "m;") & TYS_READONLY).toBe(0);
	});

	it("renders it with its markers", () => {
		const code = `let t: readonly [a: number, b?: string, ...rest: boolean[]]; let e: readonly []; t; e;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "t;"))).toBe(
			"readonly [number, string?, ...boolean[]]",
		);
		expect(fixture.queries.typeToString(use(code, "e;"))).toBe(
			"readonly []",
		);
	});

	it("reads positions, length, and loop variables through it", () => {
		const code = `declare const t: readonly [number, string?];
const first = t[0];
const second = t[1];
const size = t.length;
for (const item of t) { item; }
first; second; size;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeId(use(code, "first;"))).toBe(
			TYPE_NUMBER,
		);
		expect(fixture.queries.typeToString(use(code, "second;"))).toBe(
			"string | undefined",
		);
		expect(fixture.queries.isTypeOf(use(code, "size;"), "number")).toBe(
			true,
		);
		expect(fixture.queries.typeToString(use(code, "item;"))).toBe(
			"number | string | undefined",
		);
	});
});
