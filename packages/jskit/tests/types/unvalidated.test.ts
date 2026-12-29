/**
 * @fileoverview Programs `parse()` accepts and either `validate()` or only the
 * checker rejects, valid programs whose types keep growing, and programs read
 * without the standard library. The walk reads the first two kinds as well,
 * since nothing makes a caller validate, and what it answers there has to be a
 * plain reading of the text or nothing.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	Types,
	validate,
	type AnyNode,
	type InferTypesOptions,
} from "../../src/index.js";

/**
 * What the last statement of a program, an expression, is.
 * @param code The program.
 * @param options What the walk is given beside it.
 * @returns The type as `typeToString()` spells it.
 */
function lastType(code: string, options: InferTypesOptions = {}): string {
	const parsed = parse(code);
	const types = inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
	const last = toAST(parsed).body.at(-1) as { expression: AnyNode };

	return new Types(types, parsed).typeToString(last.expression);
}

describe("programs validate() rejects", () => {
	it.each([
		[
			"a pattern as a parameter property",
			"class A { constructor(private { a }: any, public b = 1) {} } declare const x: A; x.b;",
			"number",
		],
		[
			"a rest parameter property",
			"class A { constructor(public ...a: string[]) {} } declare const x: A; x;",
			"A",
		],
		[
			"a predicate about a parameter property",
			"class A { m(public x: unknown): x is string { return true; } } declare const a: A; a.m(1);",
			"boolean",
		],
		[
			"an overload with a parameter property",
			"class A { m(public x: 'a'): 1; m(public x: string): 2; m(x: any): any {} } declare const a: A; a.m('b' as string);",
			"unknown",
		],
		[
			"two constants of one name",
			"const k = 1; const k = 2; enum F { a = k } F.a;",
			"F.a",
		],
		["a constant with no value", "const a; a;", "unknown"],
		["an implementation with no name", "class { a = 1 } 1;", "1"],
		["an old octal literal", "declare const a: 010 & 8; a;", "010"],
		["a decimal that looks octal", "declare const a: 09 & 9; a;", "09"],
		[
			"two defaults exported",
			"export default 1; export default function f() {} export default class {} 1;",
			"1",
		],
		[
			"await in a parameter",
			"async function f(x = await 1) { return x; } f();",
			"Promise<number>",
		],
		["a delete of a name", "let a = 1; delete a;", "boolean"],
		["a computed enum member", "enum E { [k] = 1, b } E.b;", "E.b"],
	])("reads %s", (_name, code, expected) => {
		expect(
			validate(parse(code), { sourceType: "module" }),
		).not.toHaveLength(0);
		expect(lastType(code)).toBe(expected);
	});
});

describe("programs only the checker rejects", () => {
	it.each([
		[
			"a predicate about no parameter",
			"declare function f(x: unknown): y is string; f(1);",
			"boolean",
		],
		[
			"an overload with a default",
			"declare function f(x: 'a' = 'a'): 1; declare function f(x: string = 'b'): 2; f('a');",
			"unknown",
		],
		[
			"readonly on a name",
			"declare const a: readonly Date; a;",
			"readonly Date",
		],
		[
			"readonly on a parenthesized array",
			"declare const a: readonly (string[]); a;",
			"readonly string[]",
		],
		[
			"a static index signature by an object",
			"class A { static [k: Date]: string; [k: Date]: string; a = 1 } declare const a: A; a.a;",
			"number",
		],
		[
			"an untyped index signature",
			"interface I { [k]: string; a: 1 } declare const i: I; i.a;",
			"1",
		],
		[
			"a setter of no parameter",
			"interface I { set a(); b: 1 } declare const i: I; i.a;",
			"unknown",
		],
		[
			"a class and a type of one name",
			"class A { a = 1 } type A = string; declare const a: A; a;",
			"A",
		],
		[
			"two aliases of one name",
			"type A = string; type A = number; declare const a: A; a;",
			"A",
		],
		[
			"an enum and a constant of one name",
			"enum E { a } const E = 1; enum F { a = E.a } F.a;",
			"F.a",
		],
		[
			"a field and a method of one name",
			"interface I { a: 1; a(): 2; a(): 3 } declare const i: I; i.a;",
			"1",
		],
		[
			"a member named twice in an enum",
			"enum E { a, a = 'x', b } E.a;",
			"E.a",
		],
		[
			"an extends list that names no interface",
			"interface A extends B.C, string {} declare const a: A; a;",
			"A",
		],
		[
			"type arguments that are too many",
			"type A<T> = T; declare const a: A<1, 2>; a;",
			"A<1, 2>",
		],
		[
			"type arguments on a plain name",
			"type A = 1; declare const a: A<1>; a;",
			"A<1>",
		],
		["an alias of itself", "type A = A; declare const a: A; a;", "A"],
		[
			"an interface of itself",
			"interface A extends A { a: 1 } declare const a: A; a.a;",
			"1",
		],
		[
			"a class of itself",
			"class A extends A { a = 1 } new A().a;",
			"number",
		],
		[
			"a base that is a value",
			"const B = 1; class A extends B { a = 1 } new A().a;",
			"number",
		],
		["a call of a string", "'a'();", "unknown"],
		[
			"a new of a function",
			"function f() { return 1; } new f();",
			"unknown",
		],
		["a call of a class", "class A {} A();", "unknown"],
		["a tag that is a string", "'a'`b`;", "unknown"],
		[
			"a call with too few arguments",
			"declare function f<T>(x: T, y: T): T; f();",
			"unknown",
		],
		[
			"a call with too many arguments",
			"declare function f<T>(x: T): T; f(1, 2, 3);",
			"unknown",
		],
		[
			"type arguments of an overload past its own",
			"declare function f(x: 1): 1; declare function f<T>(x: T): T; f<1, 2, 3>(1);",
			"unknown",
		],
	])("reads %s", (_name, code, expected) => {
		expect(lastType(code)).toBe(expected);
	});
});

describe("valid programs whose types keep growing", () => {
	it("reads an alias that grows without end", () => {
		expect(
			lastType(
				"type A<T> = { v: T; n: A<T[]> }; declare const a: A<1>; a.n.n.n.n.n.n.n.n.n.n.n.n.v;",
			),
		).toBe("1[][][][][][][][][][][][]");
	});
});

describe("programs read without the standard library", () => {
	it.each([
		["a member of a string", "'a'.length;", "unknown"],
		["a member of an array", "[1].map(x => x);", "unknown"],
		["an element of an array", "[1, 2][0];", "number"],
		[
			"a member of a library type",
			"declare const d: Date; d.getTime();",
			"unknown",
		],
		[
			"an instance of a library class",
			"declare const e: unknown; const f = e instanceof Error ? e : null; f;",
			"unknown",
		],
		["a library class's instance", "new Date();", "Date"],
		[
			"an iteration of a set",
			"declare const s: Set<string>; const [a] = s; a;",
			"string",
		],
		[
			"a predicate from the library",
			"[1, null].filter(Boolean);",
			"unknown",
		],
		[
			"a member tested with in",
			"declare const a: Date | { b: 1 }; const c = 'b' in a ? a : null; c;",
			"Date | { b: 1 } | null",
		],
		[
			"a class of the file",
			"class A { a = 1; m() { return this.a; } } new A().m();",
			"number",
		],
		[
			"a class that extends the library's",
			"class A extends Map<string, 1> { a = 1 } new A().get('x');",
			"unknown",
		],
		[
			"an overload that weighs a library type",
			"declare function f(x: { a: 1 }): 1; declare function f(x: Date): 2; declare const d: Date; f(d);",
			"unknown",
		],
		[
			"a promise awaited",
			"declare const p: Promise<string>; await p;",
			"string",
		],
	])("reads %s", (_name, code, expected) => {
		expect(lastType(code, { lib: false })).toBe(expected);
	});
});
