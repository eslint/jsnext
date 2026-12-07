/**
 * @fileoverview The order a call tries the signatures of a function
 * several files declare, where one has a parameter whose type is written
 * as a literal. The checker tries those first, and only a declaration's
 * own text says which they are, so a signature's record says it too.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	Types,
	TypesBufferReader,
	type InferTypesOptions,
} from "../../src/index.js";

/**
 * Infers the types of one program.
 * @param code The source text.
 * @param options How the types are inferred.
 * @returns The type buffer.
 */
function typesOf(code: string, options: InferTypesOptions = {}): ArrayBuffer {
	const parsed = parse(code, { source: true });

	return inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
}

/**
 * Every order a program's buffer records for a function's signatures.
 * @param code The source text.
 * @param options How the types are inferred.
 * @param least The fewest signatures an order has to be listed.
 * @returns Each order, its signatures as `typeToString()` answers them.
 */
function orders(
	code: string,
	options: InferTypesOptions = {},
	least = 1,
): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
	const reader = new TypesBufferReader(types);
	const queries = new Types(types, parsed);
	const found: string[] = [];

	for (let type = 0; type < reader.typeCount; type++) {
		const order = reader.listItems(reader.callOrder(type));

		if (order.length >= least) {
			found.push(
				order.map(id => queries.typeToStringById(id)).join(" then "),
			);
		}
	}

	return found;
}

/**
 * The type of every expression statement in a program, in source order.
 * @param code The source text.
 * @param options How the types are inferred.
 * @returns What `typeToString()` answers for each statement's expression.
 */
function statements(code: string, options: InferTypesOptions = {}): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
	const queries = new Types(types, parsed);

	return toAST(parsed)
		.body.filter(statement => statement.type === "ExpressionStatement")
		.map(statement =>
			queries.typeToString(
				(statement as { expression: never }).expression,
			),
		);
}

describe("a signature with a parameter written as a literal", () => {
	it("lists itself as the order it is tried in", () => {
		expect(
			orders(`declare function a(x: "x"): 1;
declare function o(x?: "o"): 2;
declare function n(x: string, y: null): 3;
interface I { m(x: 1): 4 }
type F = (x: true) => 5;
declare const k: { (x: -1): 6 };`),
		).toEqual([
			'("x") => 1',
			'("o" | undefined) => 2',
			"(string, null) => 3",
			"(1) => 4",
			"(true) => 5",
			"(-1) => 6",
		]);
	});

	it("does not where the literal is reached another way", () => {
		expect(
			orders(`type L = "l";
declare const c: "c";
declare enum E { A }
declare function a(x: L): 1;
declare function q(x: typeof c): 2;
declare function e(x: E.A): 3;
declare function u(x: "p" | "q"): 4;
declare function d(x: undefined): 5;
declare function s(x: string): 6;`),
		).toEqual([]);
	});
});

describe("a function two scripts declare, one with a literal parameter", () => {
	const one = typesOf(`type L = "al";
declare function lit(a: "x"): 1;
declare function late(a: string): 1;
declare function al(a: L): 1;
declare function un(a: "p" | "q"): 1;
declare function both(a: string): 1;
declare function both(a: "b"): 2;`);
	const two = typesOf(`declare function lit(a: string): 2;
declare function late(a: "y"): 2;
declare function al(a: string): 2;
declare function un(a: string): 2;
declare function both(a: number): 3;
declare function both(a: 1): 4;`);
	const using = `export {};
declare const s: string; declare const n: number;
lit; late; al; un; both; al("al"); un("p"); al(s); both(s); both(n);`;

	it("has the signatures of each, in the scripts' order", () => {
		expect(statements(using, { globals: [one, two] })).toEqual([
			'{ ("x"): 1; (string): 2; }',
			'{ (string): 1; ("y"): 2; }',
			'{ ("al"): 1; (string): 2; }',
			'{ ("p" | "q"): 1; (string): 2; }',
			'{ (string): 1; ("b"): 2; (number): 3; (1): 4; }',
			// A name for a literal is no literal: the later script's first.
			"2",
			"2",
			"2",
			// A literal an argument may be is not weighed.
			"unknown",
			"unknown",
		]);
	});

	it("tries the ones written as a literal first, then the later script's", () => {
		expect(orders(using, { globals: [one, two] }, 2)).toEqual([
			'("x") => 1 then (string) => 2',
			'("y") => 2 then (string) => 1',
			'(string) => 2 then ("al") => 1',
			'(string) => 2 then ("p" | "q") => 1',
			// Each script's own, and then the two together.
			'("b") => 2 then (string) => 1',
			"(1) => 4 then (number) => 3",
			'("b") => 2 then (1) => 4 then (number) => 3 then (string) => 1',
		]);
	});

	it("does the same for a function of a module's", () => {
		const first = typesOf(
			`declare module "pkg" { function f(a: string): 1; function f(a: "a"): 2; }`,
		);
		const second = typesOf(
			`declare module "pkg" { function f(a: number): 3; function f(a: 1): 4; }`,
		);
		const code = `import { f } from "pkg"; declare const n: number; f; f(n);`;

		expect(statements(code, { globals: [first, second] })).toEqual([
			'{ (string): 1; ("a"): 2; (number): 3; (1): 4; }',
			"unknown",
		]);
		expect(orders(code, { globals: [first, second] }, 2)).toEqual([
			'("a") => 2 then (string) => 1',
			"(1) => 4 then (number) => 3",
			'("a") => 2 then (1) => 4 then (number) => 3 then (string) => 1',
		]);
	});
});

describe("a function a script and the file's own block declare", () => {
	const script = typesOf(`declare function f(a: string): 1;
declare function g(a: string): 1;
declare function g(a: boolean): 3;
declare function lit(a: "x"): 1;
declare function v(a: string): 1;
declare const c: string;`);
	const using = `export {};
declare global {
	function f(a: number): 2;
	function g(a: number): 2;
	function lit(a: string): 2;
	function v(a: number): 2;
	namespace v { const x: 1; }
	const d: number;
}
declare const s: string;
f; g; lit; f("x"); f(1); g(1); g("z"); g(true); v; v(1); c; d; lit(s);`;

	it("is one function, the script's signatures first", () => {
		expect(statements(using, { globals: [script] })).toEqual([
			"{ (string): 1; (number): 2; }",
			"{ (string): 1; (boolean): 3; (number): 2; }",
			'{ ("x"): 1; (string): 2; }',
			"1",
			"2",
			"2",
			"1",
			"3",
			// A namespace of the name here is more than a function.
			"unknown",
			"unknown",
			"string",
			"number",
			"unknown",
		]);
	});

	it("joins two scripts' and its own", () => {
		const other = typesOf(`declare function f(a: boolean): 3;`);

		expect(
			statements(`${using} f(true);`, { globals: [script, other] }),
		).toEqual(
			expect.arrayContaining([
				"{ (string): 1; (boolean): 3; (number): 2; }",
				"3",
			]),
		);
	});

	it("joins the library's and its own, across two blocks", () => {
		expect(
			statements(`export {};
declare global { function parseInt(a: boolean): 1; }
declare global { function parseInt(a: symbol): 2; }
declare const b: boolean;
parseInt; parseInt(b); parseInt("1");`),
		).toEqual([
			"{ (string, number | undefined): number; (boolean): 1; (symbol): 2; }",
			"1",
			"number",
		]);
	});
});

describe("a method two declarations write, one with a literal parameter", () => {
	it("is one method where a class and an interface write it", () => {
		expect(
			statements(`declare class L { m(x: number): 1 }
interface L { m(x: 1): 2 }
declare const l: L; l.m; l.m(1); export {};`),
		).toEqual(["{ (number): 1; (1): 2; }", "unknown"]);
	});

	it("is one method where a script and the file's block write it", () => {
		const script = typesOf(
			`interface Settings { m(a: string): 1; k(a: "x"): 1 }`,
		);
		const code = `export {};
declare global { interface Settings { m(a: "x"): 2; k(a: string): 2 } }
declare const s: Settings; s.m; s.k;`;

		expect(statements(code, { globals: [script] })).toEqual([
			'{ (string): 1; ("x"): 2; }',
			'{ ("x"): 1; (string): 2; }',
		]);
		expect(orders(code, { globals: [script] }, 2)).toEqual([
			'("x") => 2 then (string) => 1',
			'("x") => 1 then (string) => 2',
		]);
	});
});
