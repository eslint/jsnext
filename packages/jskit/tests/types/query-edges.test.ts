/**
 * @fileoverview What the `Types` queries answer at their edges: a node with
 * no type, a name no `typeof` gives, a heritage that is
 * out of reach.
 */

import { describe, expect, it } from "vitest";
import { TYPE_NONE, TYPE_STRING, Types } from "../../src/index.js";
import { typesOf } from "./helpers.js";

/**
 * The type of the last mention of a name, which must be followed by `;`.
 * @param code The program.
 * @param name The name.
 * @returns The queries over the program and the type's ID.
 */
function typeAt(code: string, name: string): { queries: Types; type: number } {
	const { queries } = typesOf(code);

	return {
		queries,
		type: queries.getTypeId({
			type: "Identifier",
			start: code.lastIndexOf(`${name};`),
		}),
	};
}

describe("a node with no type", () => {
	const { queries } = typesOf("a;");

	it("has no flags, predicate, or members", () => {
		expect(queries.typeFlagsById(TYPE_NONE)).toBe(0);
		expect(queries.typePredicateById(TYPE_NONE)).toBeNull();
		expect(queries.isTypeOfById(TYPE_NONE, "string")).toBe(false);
	});
});

describe("isTypeOfById()", () => {
	it("is false for a name `typeof` never gives", () => {
		expect(
			typesOf("a;").queries.isTypeOfById(TYPE_STRING, "nope" as never),
		).toBe(false);
	});

	it("finds a call signature through a chain of interfaces", () => {
		const code =
			"interface A { (): void } interface B extends A {} interface C extends B {} declare const c: C; c;";
		const { queries, type } = typeAt(code, "c");

		expect(queries.isTypeOfById(type, "function")).toBe(true);
		expect(queries.isTypeOfById(type, "object")).toBe(false);
	});

	it("claims an object when every interface behind it is plain", () => {
		const code =
			"interface A { a: 1 } interface B extends A {} interface C extends B {} declare const c: C; c;";
		const { queries, type } = typeAt(code, "c");

		expect(queries.isTypeOfById(type, "object")).toBe(true);
	});

	it("claims nothing when the heritage is out of reach", () => {
		const code =
			"import type { A } from 'a'; interface B extends A {} interface C extends B {} declare const c: C; c;";
		const { queries, type } = typeAt(code, "c");

		expect(queries.isTypeOfById(type, "object")).toBe(false);
		expect(queries.isTypeOfById(type, "function")).toBe(false);
	});

	it("claims nothing for an enum of strings and numbers", () => {
		const code = "enum E { a = 1, b = 'b' } declare const e: E; e;";
		const { queries, type } = typeAt(code, "e");

		expect(queries.isTypeOfById(type, "string")).toBe(false);
		expect(queries.isTypeOfById(type, "number")).toBe(false);
	});
});

describe("getPropertyTypeId()", () => {
	it("looks past a base without the member to the next", () => {
		const code =
			"interface A { a: 1 } interface B { b: string } interface C extends A, B {} declare const c: C; c;";
		const { queries } = typesOf(code);
		const node = { type: "Identifier", start: code.lastIndexOf("c;") };

		expect(queries.getPropertyTypeId(node, "b")).toBe(TYPE_STRING);
		expect(queries.getPropertyTypeId(node, "nope")).toBe(TYPE_NONE);
	});
});
