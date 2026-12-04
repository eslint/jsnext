/**
 * @fileoverview Tests for `typeof Name` written as a type, which is the
 * constructor's type where the name is a class of the file. The claims
 * are checked against `ts.TypeChecker` through
 * `fixtures/conformance.json`.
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
 * The type of each expression statement of a program, as text.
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

		const node = value as { type?: string; expression?: never };

		if (node.type === "ExpressionStatement") {
			found.push(queries.typeToString(node.expression as never));
		}

		Object.values(value).forEach(visit);
	})(toAST(parsed));

	return found;
}

//-----------------------------------------------------------------------------
// Tests
//-----------------------------------------------------------------------------

describe("typeof a class, written as a type", () => {
	it("is the class's constructor", () => {
		expect(
			typed(
				"class A { a = 1; static s = 'x'; static m() { return 1; } }\ndeclare const M: typeof A; M; new M(); new M().a; M.s; M.m();",
			),
		).toEqual(["typeof A", "A", "number", "string", "number"]);
	});

	it("is read wherever a type is written", () => {
		expect(
			typed(
				"class A { a = 1 }\ninterface Holder { ctor: typeof A; make(c: typeof A): typeof A }\ndeclare const h: Holder; new h.ctor(); new (h.make(A))();\ntype T = typeof A; declare const t: T; new t().a;\nfunction take(c: typeof A) { new c(); }\nlet held: typeof A = A; new held();",
			),
		).toEqual(["A", "A", "number", "A", "A"]);
	});

	it("reads a static member under a symbol, and Function's where there is none", () => {
		expect(
			typed(
				"class S { static [Symbol.species] = 1 }\nclass D extends S {}\ndeclare const M: typeof D; M[Symbol.species]; M[Symbol.hasInstance];",
			),
		).toEqual(["number", "(any) => boolean"]);
	});

	it("makes a generic class's instances", () => {
		expect(
			typed(
				"class G<T> { constructor(public v: T) {} static of<U>(u: U): G<U> { return new G(u); } }\ndeclare const M: typeof G; new M(1); new M<string>('a').v; M.of(1);",
			),
		).toEqual(["G<number>", "string", "G<number>"]);
	});

	it("narrows by instanceof", () => {
		expect(
			typed(
				"class A { a = 1 }\ndeclare const M: typeof A; declare const u: unknown;\nif (u instanceof M) { u; }",
			),
		).toEqual(["A"]);
	});

	it("is the class the name means where it is written", () => {
		expect(
			typed(
				"class A { a = 1 }\nfunction f() { class A { inner = 2 } const m: typeof A = A; return new m(); }\nf().inner;",
			),
		).toEqual(["number"]);
	});

	it("is the type of a name that holds a class", () => {
		expect(
			typed(
				"class A { a = 1 } class B extends A { b = 2 }\nfunction f(c: typeof A) { c = B; let d: typeof c = c; new d(); }",
			),
		).toEqual(["typeof B", "A"]);
	});

	it("is not read for a class declared after the query", () => {
		expect(
			typed(
				"declare const M: typeof Late; M; new M();\nclass Late { v = 1 }",
			),
		).toEqual(["typeof Late", "unknown"]);
	});

	it("is not read for anything but a class", () => {
		expect(
			typed(
				"enum E { X } function fn() {} const obj = { a: 1 }; let n = 1;\ndeclare const e: typeof E; e.X; declare const f2: typeof fn; f2; declare const o: typeof obj; o.a; declare const nn: typeof n; nn; declare const q: typeof obj.a; q;",
			),
		).toEqual([
			"unknown",
			"typeof fn",
			"unknown",
			"typeof n",
			"typeof obj.a",
		]);
	});

	it("is not read with type arguments, or for a name of another meaning", () => {
		expect(
			typed(
				"class G<T> { v!: T }\ndeclare const I: typeof G<string>; new I();\nfunction h(G: number) { let z: typeof G = 1; z; }",
			),
		).toEqual(["unknown", "typeof G"]);
	});
});
