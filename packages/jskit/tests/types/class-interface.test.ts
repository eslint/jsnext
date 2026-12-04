/**
 * @fileoverview Tests for a class and an interface of one name, which are
 * one type: a member either declares is read off a value of it, in one
 * scope and across the blocks of a namespace. The claims are checked
 * against `ts.TypeChecker` through `fixtures/conformance.json`.
 */

//-----------------------------------------------------------------------------
// Imports
//-----------------------------------------------------------------------------

import { describe, it, expect } from "vitest";
import { parse, toAST, analyze, inferTypes, Types } from "../../src/index.js";

//-----------------------------------------------------------------------------
// Helpers
//-----------------------------------------------------------------------------

/**
 * The type of each expression statement of a program, as text, and for
 * one that reads a member by name, what `getPropertyTypeId()` answers
 * for the member after a `/`.
 * @param code The source text.
 * @returns The types, in source order.
 */
function typed(code: string): string[] {
	const parsed = parse(code, { source: true });
	const queries = new Types(
		inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
		parsed,
	);
	const found: string[] = [];

	(function visit(value: unknown): void {
		if (Array.isArray(value)) {
			value.forEach(visit);

			return;
		}

		if (value === null || typeof value !== "object") {
			return;
		}

		const node = value as {
			type?: string;
			expression?: {
				type: string;
				computed?: boolean;
				object: never;
				property: { name: string };
			};
		};

		if (node.type === "ExpressionStatement") {
			const expression = node.expression!;
			let text = queries.typeToString(expression as never);

			if (
				expression.type === "MemberExpression" &&
				!expression.computed
			) {
				text += ` / ${queries.typeToStringById(
					queries.getPropertyTypeId(
						expression.object,
						expression.property.name,
					),
				)}`;
			}

			found.push(text);
		}

		Object.values(value).forEach(visit);
	})(toAST(parsed));

	return found;
}

//-----------------------------------------------------------------------------
// Tests
//-----------------------------------------------------------------------------

describe("a class and an interface of one name", () => {
	it("reads what the interface adds off the class's instances", () => {
		expect(
			typed(`class A { a = 1 } interface A { b: 2; n(): void }
declare const x: A; x.a; x.b; x.n(); new A().b; export {};`),
		).toEqual(["number / number", "2 / 2", "void", "2 / 2"]);
	});

	it("reads what the class adds where the interface comes first", () => {
		expect(
			typed(`interface A { b: 2 }
declare const x: A; x.a; x.b; declare class A { a: 1 }
export {};`),
		).toEqual(["1 / 1", "2 / 2"]);
	});

	it("reads every interface of the name", () => {
		expect(
			typed(`class A { a = 1 } interface A { b: 2 } interface A { c: 3 }
declare const x: A; x.b; x.c; export {};`),
		).toEqual(["2 / 2", "3 / 3"]);
	});

	it("adds undefined to an optional member", () => {
		expect(
			typed(`class A { a = 1 } interface A { b?: 2 }
declare const x: A; x.b; export {};`)[0],
		).toMatch(/^2 \| undefined/u);
	});

	it("reads what the interface adds through a class that extends it", () => {
		expect(
			typed(`class Base { base = 1 } interface Base { extra: 2 }
class D extends Base { d = 3 } interface I extends Base { i: 4 }
declare const d: D; d.extra; declare const i: I; i.extra; export {};`),
		).toEqual(["2 / 2", "2 / 2"]);
	});

	it("reads what the interface extends", () => {
		expect(
			typed(`interface Q { q: 9 } class A { a = 1 } interface A extends Q { b: 2 }
declare const x: A; x.q; class Z extends A {} new Z().q; export {};`).map(
				text => text.split(" / ")[0],
			),
		).toEqual(["9", "9"]);
	});

	it("reads them in the scope they are declared in", () => {
		expect(
			typed(`function f() { class A { a = 1 } interface A { b: 2 } const x: A = new A(); x.b; }
class A { top = 1 } declare const y: A; y.top; y.b; export {};`),
		).toEqual(["2 / 2", "number / number", "unknown / unknown"]);
	});

	it("declines a member both declare", () => {
		// An error for a property, and overloads for a method.
		expect(
			typed(`class A { a = 1; m(x: number): number { return 1; } }
interface A { a: number; m(x: string): string; z: 1 }
declare const x: A; x.a; x.m; x.z; export {};`),
		).toEqual(["unknown / unknown", "unknown / unknown", "1 / 1"]);
	});

	it("declines a name with type parameters", () => {
		// Each declaration's are its own.
		expect(
			typed(`class A<T> { a!: T } interface A<T> { b: T }
declare const x: A<string>; x.a; x.b; export {};`),
		).toEqual(["string / string", "unknown / unknown"]);
	});

	it("leaves the class's own members to the class", () => {
		expect(
			typed(`class A { static s = 1; a = 1 } interface A { b: 2; s: string }
A.s; A.b; declare const x: A; x.s; export {};`),
		).toEqual(["number / number", "unknown / unknown", "string / string"]);
	});
});

describe("a class and an interface in two blocks of a namespace", () => {
	it("reads the interface's members where the class comes first", () => {
		expect(
			typed(`declare namespace N { class A { a: 1 } }
declare namespace N { interface A { b: 2 } }
declare const x: N.A; x.a; x.b; new N.A().b;`),
		).toEqual(["1 / 1", "2 / 2", "2 / 2"]);
	});

	it("reads the class's members where the interface comes first", () => {
		expect(
			typed(`declare namespace N { interface A { b: 2 } }
declare namespace N { class A { a: 1 } }
declare const x: N.A; x.a; x.b;`),
		).toEqual(["1 / 1", "2 / 2"]);
	});

	it("reads them where each block exports its own", () => {
		expect(
			typed(`namespace N { export class A { a = 1 } }
namespace N { export interface A { b: 2 } }
declare const x: N.A; x.a; x.b; new N.A().b;`),
		).toEqual(["number / number", "2 / 2", "2 / 2"]);
	});

	it("reads them from inside a third block", () => {
		expect(
			typed(`declare namespace N { class A { a: 1 } }
declare namespace N { interface A { b: 2 } }
declare namespace N { const held: A; }
N.held.b; N.held.a;`).map(text => text.split(" / ")[0]),
		).toEqual(["2", "1"]);
	});

	it("leaves a class one block does not export to its block", () => {
		expect(
			typed(`namespace N { class A { a = 1 } }
namespace N { export interface A { b: 2 } }
declare const x: N.A; x.b; x.a;`).map(text => text.split(" / ")[0]),
		).toEqual(["2", "unknown"]);
	});

	it("declines a name with type parameters, and one two blocks give a class", () => {
		expect(
			typed(`declare namespace N { class A<T> { a: T } }
declare namespace N { interface A<T> { b: T } }
declare const x: N.A<string>; x.b;
declare namespace M { class B { a: 1 } }
declare namespace M { class B { b: 2 } }
declare const y: M.B; y.b;`).map(text => text.split(" / ")[0]),
		).toEqual(["unknown", "unknown"]);
	});
});
