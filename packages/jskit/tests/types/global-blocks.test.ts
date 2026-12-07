/**
 * @fileoverview Tests for a module's `declare global` blocks, which are
 * the blocks of one namespace: an interface two of them declare is one
 * type, read in the module itself and listed with every member. The
 * claims are checked against `ts.TypeChecker` through
 * `fixtures/conformance-programs.json`.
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
 * The type of each expression statement of a module, as text, and after
 * a `/` the names `getPropertyNames()` lists for it.
 * @param code The source text.
 * @returns One line for each statement, in source order.
 */
function read(code: string): string[] {
	const parsed = parse(code, { source: true });
	const queries = new Types(
		inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
		parsed,
	);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			const names = queries.getPropertyNames(statement.expression);

			found.push(
				`${queries.typeToString(statement.expression)} / ${
					names === null ? "null" : names.join(",")
				}`,
			);
		}
	}

	return found;
}

//-----------------------------------------------------------------------------
// Tests
//-----------------------------------------------------------------------------

describe("the declare global blocks of one module", () => {
	it("make one interface of what two of them declare", () => {
		expect(
			read(`export {};
declare global { interface A { a: 1 } }
declare global { interface A { b: 2 } }
declare const x: A; x; x.a; x.b;`),
		).toEqual([
			"A / a,b",
			"1 / toString,toFixed,toExponential,toPrecision,valueOf,toLocaleString",
			"2 / toString,toFixed,toExponential,toPrecision,valueOf,toLocaleString",
		]);
		expect(
			read(`export {};
declare global { interface A { a: 1 } }
declare global { interface A { b: 2 } }
declare global { interface A { c: 3 } }
declare const x: A; x;`),
		).toEqual(["A / a,b,c"]);
	});

	it("read what the interface extends, and its type parameters", () => {
		expect(
			read(`export {};
interface B { z: 0 }
declare global { interface A { a: 1 } }
declare global { interface A extends B { b: 2 } }
declare const x: A; x;
declare global { interface G<T> { a: T } }
declare global { interface G<T> { b: T[] } }
declare const g: G<string>; g; g.b;`).map(line =>
				line.startsWith("string[]") ? "string[]" : line,
			),
		).toEqual(["A / a,b,z", "G<string> / a,b", "string[]"]);
	});

	it("make one type of a class and an interface", () => {
		expect(
			read(`export {};
declare global { class A { a: 1 } }
declare global { interface A { b: 2 } }
declare const x: A; x; x.b;`).map(line => line.split(" / ")[0]),
		).toEqual(["A", "2"]);
		expect(
			read(`export {};
declare global { class A { a: 1 } }
declare global { interface A { b: 2 } }
declare const x: A; x;`),
		).toEqual(["A / a,b"]);
	});

	it("read the overloads two blocks declare", () => {
		expect(
			read(`export {};
declare global { interface A { m(a: string): string } }
declare global { interface A { m(a: number): number } }
declare const x: A; x.m; x.m(1);`).map(line => line.split(" / ")[0]),
		).toEqual(["{ (string): string; (number): number; }", "number"]);
	});

	it("read a name one block declares in another", () => {
		expect(
			read(`export {};
declare global { interface A { a: 1 } }
declare global { interface B { held: A } const made: B; }
made; made.held; made.held.a;`).map(line => line.split(" / ")[0]),
		).toEqual(["B", "A", "1"]);
	});

	it("join the namespaces two blocks declare", () => {
		expect(
			read(`export {};
declare global { namespace NS { interface I { a: 1 } const v: 1; } }
declare global { namespace NS { interface I { b: 2 } const w: I; } }
declare const x: NS.I; x; NS.w;`),
		).toEqual(["I / a,b", "I / a,b"]);
	});

	it("leave a name of the file's own to the file", () => {
		expect(
			read(`export {};
declare global { interface A { a: 1 } }
interface A { b: 2 }
declare const x: A; x;`),
		).toEqual(["A / b"]);
	});

	it("decline what two blocks declare that is no one type", () => {
		expect(
			read(`export {};
declare global { class A { a: 1 } function f(a: string): string; const c: 1; }
declare global { class A { b: 2 } function f(a: number): number; const c: 2; }
declare const x: A; x; f; c;`),
		).toEqual([
			"A / null",
			"{ (string): string; (number): number; } / null",
			"unknown / null",
		]);
	});

	it("join a function two blocks declare, in the blocks' order", () => {
		const types = (code: string): string[] =>
			read(code).map(text => text.split(" / ")[0]);

		expect(
			types(`export {};
declare global { function f(a: 1): 1; function g(a: string): 1; function h(): 1; function h(a: boolean): 2; }
declare global { function f(a: 2): 2; function g(a: number): 2; function h(a: string): 3; }
declare global { function g(a: boolean): 3; }
f; g; h; g("a"); g(1); g(true); h(); h(true); h("a");`),
		).toEqual([
			"{ (1): 1; (2): 2; }",
			"{ (string): 1; (number): 2; (boolean): 3; }",
			"{ (): 1; (boolean): 2; (string): 3; }",
			"1",
			"2",
			"3",
			"1",
			"2",
			"3",
		]);

		// A namespace or a variable of the name, and a name of the library's.
		expect(
			types(`export {};
declare global { function n(): 1; var v: 1; function parseInt(a: boolean): 1; }
declare global { namespace n { const x: 1; } var v: 1; function parseInt(a: symbol): 2; }
n; v; n(); parseInt;`),
		).toEqual([
			"unknown",
			"unknown",
			"unknown",
			"{ (string, number | undefined): number; (boolean): 1; (symbol): 2; }",
		]);

		// A block that lists its exports declares no global without one.
		expect(
			types(`export {};
declare global { function f(a: string): 1; export {}; }
declare global { function f(a: number): 2; }
f; f(1);`),
		).toEqual(["unknown", "unknown"]);
	});

	it("decline a block that lists its exports, and one inside a module", () => {
		expect(
			read(`export {};
declare global { interface A { a: 1 } export {}; }
declare global { interface A { b: 2 } }
declare const x: A; x;
declare module "pkg" { global { interface C { a: 1 } } }
declare global { interface C { b: 2 } }
declare const y: C; y;`),
		).toEqual(["A / null", "C / null"]);
	});
});
