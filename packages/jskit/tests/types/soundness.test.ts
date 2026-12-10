/**
 * @fileoverview The claims the checker differential proved out: every case
 * here is a pattern where an earlier walk either claimed something
 * `ts.TypeChecker` contradicts or stayed silent where it could speak.
 * `scripts/types/conformance-ts.mjs` checks the same claims over the
 * corpus; these pin the fixes.
 */

import { describe, expect, it } from "vitest";
import { TYPE_NONE, TYPE_VOID } from "../../src/index.js";
import { nodeOf, refAt, typesOf } from "./helpers.js";

/**
 * A start-anchored reference to the identifier a snippet begins with.
 * @param code The source text.
 * @param snippet The snippet whose first occurrence marks the identifier.
 * @returns The positional reference.
 */
function identAt(
	code: string,
	snippet: string,
): { type: string; start: number } {
	return { type: "Identifier", start: code.indexOf(snippet) };
}

describe("optionality admits undefined", () => {
	it("widens an optional parameter to include undefined", () => {
		const code = `function f(x?: string) { x; }`;
		const fixture = typesOf(code);
		const use = identAt(code, "x;");

		expect(fixture.queries.isTypeOf(use, "string")).toBe(false);
		expect(fixture.queries.mayBeNullish(use)).toBe(true);
		expect(fixture.queries.typeToString(use)).toBe("string | undefined");
	});

	it("keeps a required parameter exact", () => {
		const code = `function f(x: string) { x; }`;
		const fixture = typesOf(code);
		const use = identAt(code, "x;");

		expect(fixture.queries.isTypeOf(use, "string")).toBe(true);
		expect(fixture.queries.mayBeNullish(use)).toBe(false);
	});

	it("reads an optional member as possibly undefined", () => {
		const code = `let o: { a?: number }; o.a;`;
		const fixture = typesOf(code);
		const access = nodeOf(fixture, "MemberExpression");

		expect(fixture.queries.isTypeOf(access, "number")).toBe(false);
		expect(fixture.queries.mayBeNullish(access)).toBe(true);
	});
});

describe("callable object types", () => {
	it("classifies a callable interface as a function", () => {
		const code = `interface F { (x: number): string; extra: boolean }
let f: F; f;`;
		const fixture = typesOf(code);
		const use = identAt(code, "f;");

		expect(fixture.queries.isTypeOf(use, "function")).toBe(true);
		expect(fixture.queries.isTypeOf(use, "object")).toBe(false);
	});

	it("classifies a construct-signature literal as a function", () => {
		const code = `let w: { new (): object }; w;`;
		const fixture = typesOf(code);
		const use = identAt(code, "w;");

		expect(fixture.queries.isTypeOf(use, "function")).toBe(true);
		expect(fixture.queries.isTypeOf(use, "object")).toBe(false);
	});

	it("claims nothing for an interface with an unknowable base", () => {
		const code = `import { Base } from "elsewhere";
interface I extends Base {} let i: I; i;`;
		const fixture = typesOf(code);
		const use = identAt(code, "i;");

		expect(fixture.queries.isTypeOf(use, "object")).toBe(false);
		expect(fixture.queries.isTypeOf(use, "function")).toBe(false);
	});

	it("claims nothing for a qualified heritage name either", () => {
		const code = `import * as React from "react";
interface J extends React.FC {} let j: J; j;`;
		const fixture = typesOf(code);
		const use = identAt(code, "j;");

		expect(fixture.queries.isTypeOf(use, "object")).toBe(false);
		expect(fixture.queries.isTypeOf(use, "function")).toBe(false);
	});

	it("still calls a self-contained interface an object", () => {
		const code = `interface P { x: number } let p: P; p;`;
		const fixture = typesOf(code);
		const use = identAt(code, "p;");

		expect(fixture.queries.isTypeOf(use, "object")).toBe(true);
	});

	it("inherits callability through a chain of bases", () => {
		const code = `interface Fn { (): void }
interface Mid extends Fn {}
interface Top extends Mid {}
let t: Top; t;`;
		const fixture = typesOf(code);
		const use = identAt(code, "t;");

		expect(fixture.queries.isTypeOf(use, "function")).toBe(true);
		expect(fixture.queries.isTypeOf(use, "object")).toBe(false);
	});

	it("keeps a chain of plain bases an object", () => {
		const code = `interface Leaf { x: number }
interface Mid extends Leaf {}
interface Top extends Mid {}
let t: Top; t;`;
		const fixture = typesOf(code);
		const use = identAt(code, "t;");

		expect(fixture.queries.isTypeOf(use, "object")).toBe(true);
	});
});

describe("names of the standard library", () => {
	/**
	 * What `typeof` answers for a binding of each type, by `isTypeOf()`.
	 * @param types The types, as written.
	 * @param more Declarations to go before the bindings.
	 * @returns `"object"`, `"function"`, or `"-"` for neither, for each.
	 */
	function answers(types: string[], more = ""): string[] {
		const code = `${more}\n${types
			.map((type, i) => `declare let v${i}: ${type};`)
			.join("\n")}\n${types.map((_, i) => `v${i};`).join(" ")}`;
		const fixture = typesOf(code);

		return types.map((_, i): string => {
			const use = identAt(code, `v${i};`);

			if (fixture.queries.isTypeOf(use, "object")) {
				return "object";
			}

			return fixture.queries.isTypeOf(use, "function") ? "function" : "-";
		});
	}

	it("are objects where the library declares nothing to call", () => {
		expect(
			answers([
				"Map<string, number>",
				"Set<number>",
				"Date",
				"RegExp",
				"Int32Array",
				"Promise<number>",
				"TypeError",
				"Generator<number>",
				"Date | null",
				"Map<string, number> | Set<number>",
				"Date & { x: 1 }",
			]),
		).toEqual(new Array(11).fill("object"));
	});

	it("are objects where they are arrays and tuples", () => {
		expect(
			answers([
				"string[]",
				"readonly string[]",
				"Array<number>",
				"ReadonlyArray<number>",
				"[number, string]",
			]),
		).toEqual(new Array(5).fill("object"));
	});

	it("are functions where the library declares a signature", () => {
		expect(
			answers([
				"ObjectConstructor",
				"DateConstructor",
				"PromiseConstructor",
				"Date | DateConstructor",
			]),
		).toEqual(["function", "function", "function", "-"]);
	});

	it("claim nothing where the name does not say", () => {
		// A function has no signature written, and a string is an `Object`.
		expect(
			answers([
				"Function",
				"CallableFunction",
				"NewableFunction",
				"Object",
				"String",
				"Number",
				"Boolean",
				"Symbol",
				"BigInt",
			]),
		).toEqual(new Array(9).fill("-"));

		// An alias of the library's is no class or interface.
		expect(
			answers(["Record<string, number>", "Partial<Date>", "Elsewhere"]),
		).toEqual(["-", "-", "-"]);
	});

	it("are the file's own where a module declares the name", () => {
		expect(
			answers(["Date", "RegExp"], `interface Date { (): void }`),
		).toEqual(["function", "object"]);
	});

	it("are what an interface that extends them is", () => {
		expect(
			answers(
				["A", "B", "C", "D", "E"],
				`interface A extends Date { extra: 1 }
interface B extends Array<number> { extra: 1 }
interface C extends DateConstructor { extra: 1 }
interface D extends Function { extra: 1 }
interface E extends A { more: 1 }`,
			),
		).toEqual(["object", "object", "function", "-", "object"]);
	});
});

describe("intersections", () => {
	it("lets a primitive constituent pin typeof", () => {
		const code = `let b: string & {}; b;`;
		const fixture = typesOf(code);
		const use = identAt(code, "b;");

		expect(fixture.queries.isTypeOf(use, "string")).toBe(true);
		expect(fixture.queries.isTypeOf(use, "object")).toBe(false);
	});

	it("lets a callable constituent make the whole a function", () => {
		const code = `let g: { kind: 1 } & (() => void); g;`;
		const fixture = typesOf(code);
		const use = identAt(code, "g;");

		expect(fixture.queries.isTypeOf(use, "function")).toBe(true);
		expect(fixture.queries.isTypeOf(use, "object")).toBe(false);
	});

	it("claims nothing when a constituent commits to nothing", () => {
		const code = `import { Mixin } from "elsewhere";
let u: { a: 1 } & Mixin; u;`;
		const fixture = typesOf(code);
		const use = identAt(code, "u;");

		expect(fixture.queries.isTypeOf(use, "object")).toBe(false);
		expect(fixture.queries.isTypeOf(use, "function")).toBe(false);
	});

	it("still calls an all-object intersection an object", () => {
		const code = `let m: { a: 1 } & { b: 2 }; m;`;
		const fixture = typesOf(code);
		const use = identAt(code, "m;");

		expect(fixture.queries.isTypeOf(use, "object")).toBe(true);
	});
});

describe("evolving bindings", () => {
	it("leaves a nullish-initialized let untyped", () => {
		const code = `let x = null; x = compute(); x;`;
		const fixture = typesOf(code);
		const use = identAt(code, "x;");

		expect(fixture.queries.getTypeId(use)).toBe(TYPE_NONE);
		expect(fixture.queries.isNullish(use)).toBe(false);
	});

	it("keeps a nullish const nullish", () => {
		const code = `const y = null; y;`;
		const fixture = typesOf(code);
		const use = identAt(code, "y;");

		expect(fixture.queries.isNullish(use)).toBe(true);
	});
});

describe("loop variables", () => {
	/**
	 * The rendered type of the loop variable's read in the loop body.
	 * @param code The source text, whose body reads the variable as `v;`.
	 * @returns The rendered type, `"unknown"` when nothing is recorded.
	 */
	function bodyType(code: string): string {
		return typesOf(code).queries.typeToString(identAt(code, "v;"));
	}

	it("binds an array's element type", () => {
		expect(
			bodyType(`declare const xs: number[]; for (const v of xs) v;`),
		).toBe("number");
	});

	it("does not widen a literal element under let", () => {
		expect(
			bodyType(`declare const xs: (1 | 2)[]; for (let v of xs) v;`),
		).toBe("1 | 2");
	});

	it("binds the union of a tuple's elements, spreading a rest", () => {
		expect(
			bodyType(`declare const t: [1, "a"]; for (const v of t) v;`),
		).toBe('1 | "a"');
		expect(
			bodyType(
				`declare const t: [number, ...boolean[]]; for (const v of t) v;`,
			),
		).toBe("number | boolean");
		expect(bodyType(`declare const t: []; for (const v of t) v;`)).toBe(
			"never",
		);
	});

	it("admits undefined for a tuple's optional element", () => {
		// The checker's answer under `strict`, as for an optional parameter.
		expect(
			bodyType(
				`declare const t: [number, string?]; for (const v of t) v;`,
			),
		).toBe("string | number | undefined");
		expect(
			bodyType(
				`declare const t: [a: number, b?: string]; for (const v of t) v;`,
			),
		).toBe("string | number | undefined");
	});

	it("spreads a labeled rest element", () => {
		expect(
			bodyType(
				`declare const t: [a: number, ...rest: boolean[]]; for (const v of t) v;`,
			),
		).toBe("number | boolean");
	});

	it("binds string from a string and any from any", () => {
		expect(bodyType(`declare const s: "ab"; for (const v of s) v;`)).toBe(
			"string",
		);
		expect(bodyType(`declare const a: any; for (const v of a) v;`)).toBe(
			"any",
		);
	});

	it("binds each union member's element type", () => {
		expect(
			bodyType(
				`declare const u: string | number[]; for (const v of u) v;`,
			),
		).toBe("string | number");
	});

	it("binds what a standard-library iterable yields", () => {
		expect(
			bodyType(`declare const s: Set<number>; for (const v of s) v;`),
		).toBe("number");
		expect(
			bodyType(
				`declare const u: string[] | ReadonlySet<number>; for (const v of u) v;`,
			),
		).toBe("string | number");
		expect(
			bodyType(
				`declare const i: Iterable<boolean>; for (const v of i) v;`,
			),
		).toBe("boolean");
		expect(
			bodyType(
				`declare function g(): Generator<"g", void, unknown>; for (const v of g()) v;`,
			),
		).toBe('"g"');
	});

	it("binds a pair for a map, and an element for a typed array", () => {
		expect(
			bodyType(
				`declare const m: Map<string, number>; for (const v of m) v;`,
			),
		).toBe("[string, number]");
		expect(
			bodyType(
				`declare const m: ReadonlyMap<"k", boolean>; for (const v of m) v;`,
			),
		).toBe('["k", boolean]');
		expect(
			bodyType(
				`declare const u: number[] | Map<string, number>; for (const v of u) v;`,
			),
		).toBe("number | [string, number]");
		expect(
			bodyType(`declare const b: Uint8Array; for (const v of b) v;`),
		).toBe("number");
		expect(
			bodyType(`declare const b: BigUint64Array; for (const v of b) v;`),
		).toBe("bigint");
		expect(
			bodyType(
				`declare const i: MapIterator<symbol>; for (const v of i) v;`,
			),
		).toBe("symbol");
	});

	it("reads a position of the pair a map yields", () => {
		const code = `declare const m: Map<string, number>; for (const e of m) { const k = e[0]; const v = e[1]; k; v; }`;
		const fixture = typesOf(code);
		const at = (snippet: string): { type: string; start: number } => ({
			type: "Identifier",
			start: code.lastIndexOf(snippet),
		});

		expect(fixture.queries.typeToString(at("k;"))).toBe("string");
		expect(fixture.queries.typeToString(at("v;"))).toBe("number");
	});

	it("draws from an async iterable only in for await", () => {
		expect(
			bodyType(
				`declare const a: AsyncIterable<number>; async function f() { for await (const v of a) v; }`,
			),
		).toBe("number");
		expect(
			bodyType(
				`declare const a: AsyncGenerator<Promise<string>>; async function f() { for await (const v of a) v; }`,
			),
		).toBe("string");
		expect(
			bodyType(
				`declare const a: AsyncIterable<number>; for (const v of a) v;`,
			),
		).toBe("unknown");
	});

	it("iterates a class by the iterator it declares", () => {
		expect(
			bodyType(
				`class Own { [Symbol.iterator](): Iterator<number> { return null!; } } declare const o: Own; for (const v of o) v;`,
			),
		).toBe("number");
		expect(
			bodyType(
				`class Gen { *[Symbol.iterator](): Generator<string> {} } for (const v of new Gen()) v;`,
			),
		).toBe("string");
		expect(
			bodyType(
				`class Own { [Symbol.iterator](): Iterator<number> { return null!; } } class Sub extends Own {} declare const s: Sub; for (const v of s) v;`,
			),
		).toBe("number");
	});

	it("iterates an interface by the iterator it declares or inherits", () => {
		expect(
			bodyType(
				`interface I { [Symbol.iterator](): IterableIterator<"q">; } interface J extends I { j: 1 } declare const j: J; for (const v of j) v;`,
			),
		).toBe('"q"');
		expect(
			bodyType(
				`interface E extends Iterable<boolean> {} declare const e: E; for (const v of e) v;`,
			),
		).toBe("boolean");
		expect(
			bodyType(
				`interface A { a: 1 } interface A { [Symbol.iterator](): Iterator<bigint>; } declare const a: A; for (const v of a) v;`,
			),
		).toBe("bigint");
	});

	it("iterates a class through the library class it extends", () => {
		expect(
			bodyType(
				`class Sub extends Set<bigint> {} declare const s: Sub; for (const v of s) v;`,
			),
		).toBe("bigint");
		expect(
			bodyType(
				`class Stack extends Array<number> {} declare const s: Stack; for (const v of s) v;`,
			),
		).toBe("number");
		expect(
			bodyType(
				`class Table extends Map<string, number> {} declare const t: Table; for (const v of t) v;`,
			),
		).toBe("[string, number]");
	});

	it("iterates an alias as what it is an alias of", () => {
		expect(
			bodyType(
				`type L = number[]; declare const l: L; for (const v of l) v;`,
			),
		).toBe("number");
		expect(
			bodyType(
				`type S = Set<string>; type SS = S; declare const s: SS; for (const v of s) v;`,
			),
		).toBe("string");
	});

	it("puts a type argument in the place of a class's own parameter", () => {
		expect(
			bodyType(
				`class Coll<T> { [Symbol.iterator](): Iterator<T> { return null!; } } declare const c: Coll<string>; for (const v of c) v;`,
			),
		).toBe("string");
		expect(
			bodyType(
				`interface G<T> extends Iterable<T> {} declare const g: G<null>; for (const v of g) v;`,
			),
		).toBe("null");
		expect(
			bodyType(
				`class Fixed<T> { t!: T; [Symbol.iterator](): Iterator<number> { return null!; } } declare const f: Fixed<string>; for (const v of f) v;`,
			),
		).toBe("number");
	});

	it("claims nothing where a type argument is missing", () => {
		expect(
			bodyType(
				`class Coll<T> { [Symbol.iterator](): Iterator<T> { return null!; } } declare const c: Coll; for (const v of c) v;`,
			),
		).toBe("unknown");
	});

	it("claims nothing for an iterator it cannot read", () => {
		expect(
			bodyType(
				`class Bare { *[Symbol.iterator]() { yield 1; } } declare const b: Bare; for (const v of b) v;`,
			),
		).toBe("unknown");
		expect(
			bodyType(
				`const Symbol = { iterator: "i" } as const; class Own { [Symbol.iterator](): Iterator<number> { return null!; } } declare const o: Own; for (const v of o) v;`,
			),
		).toBe("unknown");
		expect(
			bodyType(
				`class Other { [Symbol.hasInstance](): Iterator<number> { return null!; } } declare const o: Other; for (const v of o) v;`,
			),
		).toBe("unknown");
		expect(
			bodyType(
				`interface I extends I {} declare const i: I; for (const v of i) v;`,
			),
		).toBe("unknown");
	});

	it("draws from an async iterator only in for await", () => {
		const prelude = `class A { [Symbol.asyncIterator](): AsyncIterator<symbol> { return null!; } } declare const a: A; `;

		expect(
			bodyType(
				`${prelude}async function f() { for await (const v of a) v; }`,
			),
		).toBe("symbol");
		expect(bodyType(`${prelude}for (const v of a) v;`)).toBe("unknown");
		expect(
			bodyType(
				`interface AI extends AsyncIterable<number> {} declare const i: AI; async function f() { for await (const v of i) v; }`,
			),
		).toBe("number");
	});

	it("claims nothing for iterables it does not model", () => {
		expect(
			bodyType(`declare const m: Map<string>; for (const v of m) v;`),
		).toBe("unknown");
		expect(
			bodyType(
				`class Set<T> { x!: T } declare const s: Set<number>; for (const v of s) v;`,
			),
		).toBe("unknown");
		expect(
			bodyType(
				`declare const u: number[] | WeakMap<object, number>; for (const v of u) v;`,
			),
		).toBe("unknown");
		expect(bodyType(`for (const v of unknownThing) v;`)).toBe("unknown");
	});

	it("awaits each element under for await", () => {
		expect(
			bodyType(
				`declare const ps: Promise<number>[]; async function f() { for await (const v of ps) v; }`,
			),
		).toBe("number");
	});

	it("binds string keys from a non-generic object", () => {
		expect(
			bodyType(
				`declare const r: Record<string, number>; for (const v in r) v;`,
			),
		).toBe("string");
		expect(
			bodyType(`declare const xs: number[]; for (const v in xs) v;`),
		).toBe("string");
	});

	it("claims nothing for keys of a possibly generic object", () => {
		// The checker types these as `Extract<keyof T, string>`.
		expect(bodyType(`function f<T>(t: T) { for (const v in t) v; }`)).toBe(
			"unknown",
		);
		expect(
			bodyType(
				`function f<T>(r: Record<keyof T, 1>) { for (const v in r) v; }`,
			),
		).toBe("unknown");
		expect(
			bodyType(
				`function f<T>() { type M = { [K in keyof T]: 1 }; let m!: M; for (const v in m) v; }`,
			),
		).toBe("unknown");
		expect(bodyType(`for (const v in unknownThing) v;`)).toBe("unknown");
	});

	it("types the loop's binding, not an Annex B initializer", () => {
		expect(
			bodyType(
				`declare const r: Record<string, number>; for (var v = 0 in r) v;`,
			),
		).toBe("string");
	});

	it("leaves an assignment target loop untouched", () => {
		const code = `let v: number; for (v of ["a"]) v;`;

		expect(bodyType(code)).toBe("number");
	});
});

describe("what + produces", () => {
	/**
	 * Renders the type of the binding `r` a program declares and names.
	 * @param code The source text, ending in `r;`.
	 * @returns The rendered type, `"unknown"` when nothing is recorded.
	 */
	function sum(code: string): string {
		return typesOf(code).queries.typeToString({
			type: "Identifier",
			start: code.lastIndexOf("r;"),
		});
	}

	it("is a string once one operand is all string", () => {
		expect(sum(`declare const s: string; let r = s + 1; r;`)).toBe(
			"string",
		);
		expect(sum(`declare const x: Unknown; let r = x + "s"; r;`)).toBe(
			"string",
		);
		expect(sum(`declare const u: "a" | "b"; let r = 1 + u; r;`)).toBe(
			"string",
		);
		expect(
			sum(`type S = string; declare const s: S; let r = s + 1; r;`),
		).toBe("string");
		expect(
			sum(`enum E { A = "a" } declare const e: E; let r = e + 1; r;`),
		).toBe("string");
	});

	it("is a number or a bigint when both operands are", () => {
		expect(sum(`declare const n: number; let r = n + 1; r;`)).toBe(
			"number",
		);
		expect(sum(`declare const n: 1 | 2; let r = n + n; r;`)).toBe("number");
		expect(
			sum(`enum E { A, B } declare const e: E; let r = e + 1; r;`),
		).toBe("number");
		expect(sum(`declare const b: bigint; let r = b + 1n; r;`)).toBe(
			"bigint",
		);
	});

	it("claims nothing for an operand that is only sometimes a string", () => {
		expect(sum(`declare const u: string | number; let r = u + 1; r;`)).toBe(
			"unknown",
		);
		expect(sum(`declare const u: number | null; let r = u + 1; r;`)).toBe(
			"unknown",
		);
		expect(sum(`declare const a: any; let r = a + 1; r;`)).toBe("unknown");
		expect(sum(`declare const x: Unknown; let r = x + 1; r;`)).toBe(
			"unknown",
		);
		expect(
			sum(
				`declare const n: number; declare const b: bigint; let r = (n as any) + b; r;`,
			),
		).toBe("unknown");
	});
});

describe("declarations that bind a value and a type", () => {
	it("types the enum object as an object and its members by base", () => {
		const code = `enum E { A, B } E; E.A; let e: E; e;`;
		const fixture = typesOf(code);
		const object = identAt(code, "E;");
		const member = nodeOf(fixture, "MemberExpression");
		const annotated = identAt(code, "e;");

		expect(fixture.queries.isTypeOf(object, "object")).toBe(true);
		expect(fixture.queries.isTypeOf(object, "number")).toBe(false);
		expect(fixture.queries.isTypeOf(member, "number")).toBe(true);
		expect(fixture.queries.isTypeOf(annotated, "number")).toBe(true);
	});

	it("keeps a merged namespace's value the function it merges with", () => {
		const code = `function fn(): void {}
namespace fn { export const x = 1; }
fn;`;
		const fixture = typesOf(code);
		const use = identAt(code, "fn;");
		const declaration = nodeOf(fixture, "TSModuleDeclaration");

		expect(fixture.queries.isTypeOf(use, "function")).toBe(true);
		expect(fixture.queries.isTypeOf(declaration, "function")).toBe(true);
		expect(fixture.queries.isTypeOf(declaration, "object")).toBe(false);
	});

	it("still types a plain namespace as an object", () => {
		const code = `namespace N { export const x = 1; }`;
		const fixture = typesOf(code);
		const declaration = nodeOf(fixture, "TSModuleDeclaration");

		expect(fixture.queries.isTypeOf(declaration, "object")).toBe(true);
	});

	it("resolves a merged namespace's type reference to the type", () => {
		const code = `namespace MarkupKind { export const PlainText = "plaintext"; }
type MarkupKind = "plaintext" | "markdown";
let k: MarkupKind; k;`;
		const fixture = typesOf(code);
		const use = identAt(code, "k;");

		expect(fixture.queries.isTypeOf(use, "string")).toBe(true);
		expect(fixture.queries.isTypeOf(use, "object")).toBe(false);
	});
});

describe("names are not expressions", () => {
	it("records nothing for a type-only export's identifier", () => {
		const code = `class C {} export type { C };`;
		const fixture = typesOf(code);
		const specifier = nodeOf(fixture, "Identifier", 1);

		expect(fixture.queries.getTypeId(specifier)).toBe(TYPE_NONE);
	});

	it("still types a value export's identifier", () => {
		const code = `class C {} export { C };`;
		const fixture = typesOf(code);
		const specifier = nodeOf(fixture, "Identifier", 1);

		expect(fixture.queries.isTypeOf(specifier, "function")).toBe(true);
	});

	it("records nothing for a module declaration's name literal", () => {
		const code = `declare module "*.css" { const css: string; }`;
		const fixture = typesOf(code);
		const name = nodeOf(fixture, "Literal");

		expect(fixture.queries.getTypeId(name)).toBe(TYPE_NONE);
	});

	it("records nothing for a class member's literal key", () => {
		const code = `class K { "a"() {} }`;
		const fixture = typesOf(code);
		const key = nodeOf(fixture, "Literal");

		expect(fixture.queries.getTypeId(key)).toBe(TYPE_NONE);
	});

	it("does not read an annotation identifier as a value", () => {
		const code = `class Wanted {}
function g(): Wanted { return new Wanted(); }`;
		const fixture = typesOf(code);
		const annotation = refAt(
			fixture,
			code,
			"Identifier",
			"Wanted { return",
		);

		expect(
			fixture.queries.getTypeId({
				type: "Identifier",
				start: annotation.start,
				end: annotation.start + "Wanted".length,
			}),
		).toBe(TYPE_NONE);
	});
});

describe("shapes the checker normalizes", () => {
	it("reads a rest-only tuple as the array it spreads", () => {
		const code = `let t: [...string[]]; t;`;
		const fixture = typesOf(code);
		const use = identAt(code, "t;");

		expect(fixture.queries.isArray(use)).toBe(true);
		expect(fixture.queries.isTuple(use)).toBe(false);
	});

	it("keeps a mixed tuple a tuple", () => {
		const code = `let t: [number, ...string[]]; t;`;
		const fixture = typesOf(code);
		const use = identAt(code, "t;");

		expect(fixture.queries.isTuple(use)).toBe(true);
	});

	it("types an asserting predicate as returning nothing", () => {
		const code = `declare function assertFoo(x: unknown): asserts x is string;
assertFoo(1);`;
		const fixture = typesOf(code);
		const call = nodeOf(fixture, "CallExpression");

		expect(fixture.queries.getTypeId(call)).toBe(TYPE_VOID);
	});

	it("types a plain predicate as returning a boolean", () => {
		const code = `declare function isFoo(x: unknown): x is string;
isFoo(1);`;
		const fixture = typesOf(code);
		const call = nodeOf(fixture, "CallExpression");

		expect(fixture.queries.isTypeOf(call, "boolean")).toBe(true);
	});

	it("has no element type for an empty tuple", () => {
		const code = `let e: []; e;`;
		const fixture = typesOf(code);
		const use = identAt(code, "e;");

		expect(fixture.queries.isTuple(use)).toBe(true);
		expect(fixture.queries.getElementTypeId(use)).toBe(TYPE_NONE);
	});
});

describe("interfaces declared more than once", () => {
	it("types a property only a later declaration has", () => {
		const code = `interface A { p: string }
interface A { q: number }
declare const a: A;
a.q;
a.p;`;
		const fixture = typesOf(code);

		expect(
			fixture.queries.isTypeOf(
				nodeOf(fixture, "MemberExpression", 0),
				"number",
			),
		).toBe(true);
		expect(
			fixture.queries.isTypeOf(
				nodeOf(fixture, "MemberExpression", 1),
				"string",
			),
		).toBe(true);
	});

	it("gives every declaration the one merged type", () => {
		const code = `interface A { p: string }
interface A { q: number }
interface A { r: boolean }`;
		const fixture = typesOf(code);
		const first = fixture.queries.getTypeId(
			nodeOf(fixture, "TSInterfaceDeclaration", 0),
		);

		expect(first).not.toBe(TYPE_NONE);
		expect(
			fixture.queries.getTypeId(
				nodeOf(fixture, "TSInterfaceDeclaration", 1),
			),
		).toBe(first);
		expect(
			fixture.queries.getTypeId(
				nodeOf(fixture, "TSInterfaceDeclaration", 2),
			),
		).toBe(first);
		expect(fixture.queries.typeToStringById(first)).toBe("A");
	});

	it("inherits through a base only a later declaration names", () => {
		const code = `interface Base { b: string }
interface A { p: number }
interface A extends Base { q: number }
declare const a: A;
a.b;`;
		const fixture = typesOf(code);

		expect(
			fixture.queries.isTypeOf(
				nodeOf(fixture, "MemberExpression"),
				"string",
			),
		).toBe(true);
	});

	it("is callable when only a later declaration has a call signature", () => {
		const code = `interface A { p: string }
interface A { (x: number): string }
declare const a: A;
a;`;
		const fixture = typesOf(code);
		const use = identAt(code, "a;");

		expect(fixture.queries.isTypeOf(use, "function")).toBe(true);
		expect(fixture.queries.isTypeOf(use, "object")).toBe(false);
	});

	it("leaves a class that owns the name as it was", () => {
		const code = `class A { p: string = ""; }
interface A { q: number }
declare const a: A;
a.p;`;
		const fixture = typesOf(code);

		expect(
			fixture.queries.isTypeOf(
				nodeOf(fixture, "MemberExpression"),
				"string",
			),
		).toBe(true);
	});
});

describe("overloaded calls resolved by argument count", () => {
	/**
	 * The recorded type of each call in a program, as text.
	 * @param code The program.
	 * @returns One entry per `CallExpression`, `null` where none is recorded.
	 */
	function callTypes(code: string): (string | null)[] {
		const fixture = typesOf(code);
		const calls: (string | null)[] = [];

		for (let i = 0; ; i++) {
			let call;

			try {
				call = nodeOf(fixture, "CallExpression", i);
			} catch {
				return calls;
			}

			calls.push(
				fixture.queries.getTypeId(call) === TYPE_NONE
					? null
					: fixture.queries.typeToString(call),
			);
		}
	}

	it("picks the one signature that takes the count", () => {
		expect(
			callTypes(`declare function o(): string;
declare function o(x: number): number;
declare function o(x: number, y: number, z: number): boolean;
o();
o(1);
o(1, 2, 3);`),
		).toEqual(["string", "number", "boolean"]);
	});

	it("counts optional and rest parameters", () => {
		expect(
			callTypes(`declare function o(x: number, y?: string): string;
declare function o(x: number, y: string, z: boolean): number;
declare function p(x: string): string;
declare function p(...r: number[]): number;
o(1);
o(1, "a", true);
o(1, "a");
p();
p(1, 2);
p(1);`),
		).toEqual(["string", "number", "string", "number", "number", "number"]);
	});

	it("takes the first signature a call with no arguments fits", () => {
		expect(
			callTypes(`declare function o(): string;
declare function o(x?: number): number;
declare function p(x?: number): number;
declare function p(): string;
o();
p();`),
		).toEqual(["string", "number"]);
	});

	it("tries a later interface declaration's signatures first", () => {
		expect(
			callTypes(`interface A { m(): 1 }
interface A { m(x?: number): 2 }
interface B { m(x?: number): 2 }
interface B { m(): 1 }
declare const a: A;
declare const b: B;
a.m();
b.m();`),
		).toEqual(["2", "1"]);
	});

	it("tries a signature with a literal parameter before the rest", () => {
		expect(
			callTypes(`interface A { m(x?: string): 1; m(x?: 1): 2; m(x?: number): 3 }
interface B { m(x?: string): 1; m(x?: 1 | 2): 2 }
interface C { m(): 1; m(x?: string): 2 }
interface C { m(x?: number): 3; m(x?: boolean): 4 }
interface C { m(x?: "a"): 5 }
declare const a: A;
declare const b: B;
declare const c: C;
a.m();
b.m();
c.m();`),
		).toEqual(["2", "1", "5"]);
	});

	it("resolves class methods and skips their implementation", () => {
		expect(
			callTypes(`class C {
	m(): string;
	m(x: number): number;
	m(x?: any): any { return x; }
}
new C().m();
new C().m(1);`),
		).toEqual(["string", "number"]);
	});

	it("lets a parameter that may be void go without an argument", () => {
		expect(
			callTypes(`type V = void;
declare function o(x: void): string;
declare function o(): number;
declare function p(x: V): string;
declare function p(): number;
declare function q<T>(x: T): string;
declare function q(): number;
o();
p();
q();`),
		).toEqual([null, null, null]);
	});

	it("rules out a signature whose missing parameter is never void", () => {
		expect(
			callTypes(`interface I { k: 1 }
declare function o(x: I): string;
declare function o(): number;
declare function p(x: undefined): string;
declare function p(): number;
o();
p();`),
		).toEqual(["number", "number"]);
	});

	it("claims nothing past a this parameter or a spread, and counts written type arguments", () => {
		expect(
			callTypes(`declare function o(this: Window): string;
declare function o(): number;
declare function p(x: string): string;
declare function p<T>(): T;
declare function q(x: string): string;
declare function q(x: number, y: number): number;
declare const r: [number, number];
o();
p<number>();
q(...r);`),
		).toEqual([null, "number", null]);
	});
});

describe("overloaded calls resolved by argument type", () => {
	/**
	 * The recorded type of each call in a program, as text.
	 * @param code The program.
	 * @returns One entry per `CallExpression`, `null` where none is recorded.
	 */
	function callTypes(code: string): (string | null)[] {
		const fixture = typesOf(code);
		const calls: (string | null)[] = [];

		for (let i = 0; ; i++) {
			let call;

			try {
				call = nodeOf(fixture, "CallExpression", i);
			} catch {
				return calls;
			}

			calls.push(
				fixture.queries.getTypeId(call) === TYPE_NONE
					? null
					: fixture.queries.typeToString(call),
			);
		}
	}

	it("picks the signature whose parameter is the argument's primitive", () => {
		expect(
			callTypes(`function o(x: string): string;
function o(x: number): number;
function o(x: any): any { return x; }
o(1);
o("s");
o(\`t\${1}\`);`),
		).toEqual(["number", "string", "string"]);
	});

	it("does the same for class and interface methods, merged or not", () => {
		expect(
			callTypes(`class C {
	m(x: string): string;
	m(x: number): number;
	m(x: any): any { return x; }
}
interface I { m(x: string): string; m(x: number): number }
interface A { m(x: string): string }
interface A { m(x: number): number }
declare const i: I;
declare const a: A;
new C().m(1);
i.m("s");
a.m(1);`),
		).toEqual(["number", "string", "number"]);
	});

	it("compares every argument", () => {
		expect(
			callTypes(`declare function o(x: string, y: number): 1;
declare function o(x: number, y: string): 2;
declare function o(x: number, y: number): 3;
declare const s: string;
declare const n: number;
o(s, n);
o(n, s);
o(n, n);`),
		).toEqual(["1", "2", "3"]);
	});

	it("takes the first signature that fits, in the checker's order", () => {
		expect(
			callTypes(`declare function o(x: any): 1;
declare function o(x: string): 2;
declare function p(x: string): 1;
declare function p(x: unknown): 2;
interface A { m(x: string): 1 }
interface A { m(x: any): 2 }
declare const a: A;
o("s");
p("s");
p(1);
a.m("s");`),
		).toEqual(["1", "1", "2", "2"]);
	});

	it("looks inside a union or optional parameter", () => {
		expect(
			callTypes(`declare function o(x: string | null): 1;
declare function o(x?: number): 2;
declare function p(x: string | number, y: string): 1;
declare function p(x: number, y: number): 2;
o(1);
o("s");
p(1, 2);
p(1, "s");`),
		).toEqual(["2", "1", "2", "1"]);
	});

	it("claims nothing when an earlier signature might take the argument", () => {
		expect(
			callTypes(`enum E { A }
declare function o(x: {}): 1;
declare function o(x: number): 2;
declare function q(x: E): 1;
declare function q(x: number): 2;
declare function r(x: 1): 1;
declare function r(x: number): 2;
declare const n: number;
o(1);
q(1);
r(n);
r(1.0);
r(0x1);`),
		).toEqual([null, null, "2", null, null]);
	});

	it("tells a literal argument from a parameter typed as another", () => {
		expect(
			callTypes(`declare function f(a: "a"): 1;
declare function f(a: string): 2;
declare function n(a: 1): "one";
declare function n(a: 2): "two";
declare function n(a: number): "num";
declare function b(a: true): "t";
declare function b(a: false): "f";
declare function g(a: 1n): "one";
declare function g(a: bigint): "big";
declare function u(a: "a" | "b" | undefined): 1;
declare function u(a: string): 2;
type A = "a";
declare function al(a: A): 1;
declare function al(a: string): 2;
declare function opt(a?: "a"): 1;
declare function opt(a: string): 2;
const c = "a";
f("a");
f("b");
f(c);
n(1);
n(2);
n(3);
n(-1);
b(true);
b(false);
g(1n);
g(2n);
u("b");
u("c");
al("a");
al("b");
opt("a");
opt("b");`),
		).toEqual([
			"1",
			"2",
			"1",
			'"one"',
			'"two"',
			'"num"',
			null,
			'"t"',
			'"f"',
			'"one"',
			'"big"',
			"1",
			"2",
			"1",
			"2",
			"1",
			"2",
		]);
	});

	it("passes a literal parameter for an argument no narrowing reaches", () => {
		// What an operator makes, and what an assertion says.
		expect(
			callTypes(`declare function f(a: "a"): 1;
declare function f(a: string): 2;
declare function g(a: 1): 1;
declare function g(a: number): 2;
declare function h(a: "a" | 1 | undefined, b: number): 1;
declare function h(a: string | number, b: number): 2;
declare function k(a: 1n): 1;
declare function k(a: bigint): 2;
type Lit = "x" | "y";
declare function m(a: Lit): 1;
declare function m(a: string): 2;
declare const s: string; declare const n: number; declare const big: bigint;
declare const x: unknown; declare let i: number;
f(s + "a");
f("a" + "b");
f(s as string);
f(x as string);
g(n + 1);
g(i++);
g(--i);
g(n as number);
h(s + "a", 1);
h(n + 1, 1);
k(big + 1n);
m(s + "x");`),
		).toEqual(new Array(12).fill("2"));

		/*
		 * A member and a template may be narrowed where the walk has
		 * the keyword, and a call's result may be inferred from the
		 * parameter. A boolean may be the two literals of a union, and
		 * a parameter with more than literals in it may take the
		 * argument.
		 */
		expect(
			callTypes(`declare function f(a: "a"): 1;
declare function f(a: string): 2;
declare function t(a: true): 1;
declare function t(a: boolean): 2;
declare function e(a: "a" | number): 1;
declare function e(a: string): 2;
declare function p<T extends "a">(a: T): 1;
declare function p(a: string): 2;
declare const s: string; declare const n: number; declare const o: { p: string };
f(s);
f(o.p);
f(\`\${s}a\`);
f(s satisfies string);
t(n > 1);
e(s + "a");
p(s + "a");`),
		).toEqual(["2", null, null, null, null, null, null]);
	});

	it("passes a literal parameter for a name nothing in the file narrows", () => {
		// Declared with a type, whatever is assigned to it after.
		expect(
			callTypes(`declare function f(a: "a"): 1;
declare function f(a: string): 2;
declare function g(a: 1): "one";
declare function g(a: number): "num";
declare const s: string; let t: string = "a"; let u: string; u = "a"; const w: string = "a";
let n: number = 1; let x: string = "a"; x ||= "a";
function h(p: string) { f(p); }
f(s);
f(t);
f(u);
f(w);
g(n);
f(x);
f?.(s);
f(s);`),
		).toEqual(["2", "2", "2", "2", "2", '"num"', "2", "2", "2"]);

		/*
		 * Not a name that is compared or switched on anywhere, or that
		 * is passed to another function, which may be a type predicate
		 * or assert: the name is the literal where one of those holds,
		 * as the walk has it there, and is left alone everywhere else.
		 */
		expect(
			callTypes(`declare function f(a: "a"): 1;
declare function f(a: string): 2;
declare function isA(x: string): x is "a";
declare function other(x: string): void;
declare const o: { f(a: "a"): 1; f(a: string): 2 };
declare const a: string; declare const b: string; declare const c: string; declare const d: string;
declare const e: string; declare const g: string; declare const h: string;
if (a === "a") { f(a); }
f(a);
if (isA(b)) { f(b); }
f(b);
other(c);
f(c);
switch (d) { case "a": f(d); }
f(d);
const fn = () => { if (e !== "a") { return; } };
f(e);
if (g! == "a") {}
f(g);
o.f(h);
f(h);`),
		).toEqual([
			"1",
			"2",
			"boolean",
			"1",
			null,
			"void",
			null,
			"1",
			null,
			null,
			null,
			null,
			null,
		]);

		/*
		 * A comparison that is all of an `if` with no `else` narrows
		 * nothing once the statement has ended, whatever its block
		 * does, and neither does one with an `else` that runs to its
		 * end, nor one written with `!==` whose block does. One
		 * that is part of a test may.
		 */
		expect(
			callTypes(`declare function f(a: "a"): 1;
declare function f(a: string): 2;
declare const s: string; declare const t: string; declare const u: string; declare const v: string;
declare const w: string; declare const x: string; declare const y: string;
f(s);
if (s === "a") { f(s); }
f(s);
if (t === "a") {} else {}
f(t);
if (u !== "a") {}
f(u);
if (v == "a") { throw 1; }
f(v);
if (w === "a" && true) {}
f(w);
if (x === "a") f(x);
f(x);
const c = y === "a";
f(y);
function h(p: string, q: string, r: string) { if (p === q) {} f(p); f(q); while (r) { f(r); if ("a" === r) { break; } f(r); } }`),
		).toEqual([
			"2",
			"1",
			"2",
			"2",
			"2",
			"2",
			null,
			"1",
			"2",
			null,
			"2",
			"2",
			"2",
			"2",
		]);

		/*
		 * A test by `!==` or `!=` leaves the name as declared where
		 * its block runs to its end, whatever an `else` does, and one
		 * whose block may not is left alone.
		 */
		expect(
			callTypes(`declare function f(a: "a"): 1;
declare function f(a: string): 2;
declare function fail(): never;
declare const s: string; declare const t: string; declare const u: string; declare const v: string;
if (s !== "a") {}
f(s);
if (t !== "a") {} else {}
f(t);
if (u != "a") { u.length; } else { fail(); }
f(u);
if ("a" !== v) { let n = 1; n++; } else if (v === "a") {}
f(v);
function h(p: string) { if (p !== "a") {} else { return; } f(p); }
function i(p: string) { if (p !== "a") { fail(); } f(p); }
function m(p: string) { if (p !== "a") { f(p); } f(p); }
function n(p: string, c: boolean) { if (p !== "a") { if (c) { return; } } f(p); }
function l(p: string) { if (p !== "a") { while (true) {} } f(p); }`),
		).toEqual([
			"2",
			"2",
			"never",
			"2",
			"2",
			"2",
			"never",
			null,
			null,
			null,
			null,
			null,
		]);

		/*
		 * An `else` that may not run to its end leaves the name what
		 * the test made it: one that returns, throws, breaks,
		 * continues, loops, or calls anything, which may return
		 * `never`. A call inside either branch is left alone.
		 */
		expect(
			callTypes(`declare function f(a: "a"): 1;
declare function f(a: string): 2;
declare function fail(): never;
declare const s: string; declare const t: string;
if (s === "a") { f(s); } else { f(s); }
f(s);
if (t === "a") {} else if (t === "b") {} else { let n = 1; n++; }
f(t);
function g(p: string) { if (p === "a") {} else { return; } f(p); }
function h(p: string) { if (p === "a") {} else { throw 1; } f(p); }
function i(p: string) { if (p === "a") {} else { fail(); } f(p); }
function j(p: string) { for (;;) { if (p === "a") {} else { break; } f(p); } }
function k(p: string) { for (;;) { if (p === "a") {} else { continue; } f(p); } }
function l(p: string) { if (p === "a") {} else { while (true) {} } f(p); }
function m(p: string, c: boolean) { if (p === "a") {} else { if (c) { return; } } f(p); }
function n(p: string) { if (p === "a") { return; } else { p.length; } f(p); }`),
		).toEqual([
			"1",
			null,
			null,
			"2",
			"1",
			"1",
			"never",
			null,
			"1",
			"1",
			null,
			null,
			"2",
		]);

		// Not a name declared with no type written, or a destructured one.
		expect(
			callTypes(`declare function f(a: "a"): 1;
declare function f(a: string): 2;
declare const pair: { v: string };
let v = "a"; const { v: w } = pair;
function h(q = "a") { f(q); }
for (const e of ["a", "b"]) { f(e); }
f(v);
f(w);`),
		).toEqual([null, null, null, null]);

		// Not where a signature of the function is a type predicate or
		// asserts, which a call of it may narrow the name by.
		expect(
			callTypes(`declare function p(a: "a"): 1;
declare function p(a: unknown): a is "a";
declare function q(a: "a"): 1;
declare function q(a: string): asserts a is "a";
declare const a: string; declare const b: string;
if (p(a)) { p(a); }
q(b);
q(b);`),
		).toEqual([null, null, null, null]);

		// An assertion to a literal is that literal.
		expect(
			callTypes(`declare function f(a: "a"): 1;
declare function f(a: string): 2;
declare const s: string;
f(s as "a");
f("a" as const);`),
		).toEqual(["1", "1"]);
	});

	it("takes a signature whose parameter is its own type parameter", () => {
		expect(
			callTypes(`declare function p<T>(x: T): 1;
declare function p(x: number): 2;
declare function c<T extends string>(x: T): 1;
declare function c(x: number): 2;
declare const unknown: Elsewhere;
p(1);
p(unknown);
c(1);
c("a");`),
		).toEqual(["1", "1", null, "1"]);
	});

	it("claims nothing for an argument that is not a plain primitive", () => {
		expect(
			callTypes(`declare function o(x: string): 1;
declare function o(x: number): 2;
declare const u: string | number;
declare const y: any;
let z: string | number = 1;
o(u);
o(y);
o(z);
o(null);`),
		).toEqual([null, null, "2", null]);
	});

	it("does not compare what a rest or object parameter takes", () => {
		expect(
			callTypes(`declare function o(x: string, ...r: number[]): 1;
declare function o(x: string, y: string): 2;
declare function p(cb: () => void): 1;
declare function p(x: number): 2;
o("a", 1);
o("a", "b");
p(1);`),
		).toEqual(["1", null, null]);
	});
});

describe("overloaded functions", () => {
	it("claims no result when the signatures return different types", () => {
		const code = `function o(x: string): string;
function o(x: number): number;
function o(x: any): any { return x; }
declare const u: any;
o(u);`;
		const fixture = typesOf(code);
		const call = nodeOf(fixture, "CallExpression");

		expect(fixture.queries.getTypeId(call)).toBe(TYPE_NONE);
		expect(fixture.queries.isTypeOf(call, "string")).toBe(false);
	});

	it("keeps the result every signature shares", () => {
		const code = `declare function o(x: string): boolean;
declare function o(x: number): boolean;
declare function o(x: bigint): boolean;
o(1);`;
		const fixture = typesOf(code);
		const call = nodeOf(fixture, "CallExpression");

		expect(fixture.queries.isTypeOf(call, "boolean")).toBe(true);
	});

	it("drops the shared result when a third signature differs", () => {
		const code = `declare function o(x: string): boolean;
declare function o(x: number): boolean;
declare function o(x: bigint): string;
declare const u: any;
o(u);`;
		const fixture = typesOf(code);
		const call = nodeOf(fixture, "CallExpression");

		expect(fixture.queries.getTypeId(call)).toBe(TYPE_NONE);
	});

	it("still classifies the function and lists its signatures", () => {
		const code = `function o(x: string): string;
function o(x: number): number;
function o(x: any): any { return x; }
o;`;
		const fixture = typesOf(code);
		const use = identAt(code, "o;");

		expect(fixture.queries.isTypeOf(use, "function")).toBe(true);
		expect(fixture.queries.typeToString(use)).toBe(
			"{ (string): string; (number): number; }",
		);
	});

	it("reads one signature and its implementation as that signature", () => {
		const code = `function o(x: string): string;
function o(x: any): any { return x; }
o("a");`;
		const fixture = typesOf(code);
		const call = nodeOf(fixture, "CallExpression");

		expect(fixture.queries.isTypeOf(call, "string")).toBe(true);
	});

	it("claims no result for an overloaded interface method", () => {
		const code = `interface I { m(x: string): string; p: number; m(x: number): Promise<number>; }
declare const i: I;
declare const u: any;
i.m(u);`;
		const fixture = typesOf(code);
		const call = nodeOf(fixture, "CallExpression");

		expect(fixture.queries.getTypeId(call)).toBe(TYPE_NONE);
		expect(
			fixture.queries.isTypeOf(identAt(code, "i.m(u)"), "object"),
		).toBe(true);
		expect(
			fixture.queries.getPropertyTypeId(identAt(code, "i.m(u)"), "p"),
		).not.toBe(TYPE_NONE);
	});

	it("reads a method overloaded across interface declarations as one", () => {
		const code = `interface A { m(x: string): string }
interface A { m(x: number): number }
declare const a: A;
declare const u: any;
a.m(1);
a.m(u);`;
		const fixture = typesOf(code);
		const call = nodeOf(fixture, "CallExpression");

		expect(fixture.queries.isTypeOf(call, "number")).toBe(true);
		expect(fixture.queries.isTypeOf(call, "string")).toBe(false);
		expect(
			fixture.queries.getTypeId(nodeOf(fixture, "CallExpression", 1)),
		).toBe(TYPE_NONE);
		expect(
			fixture.queries.typeToStringById(
				fixture.queries.getPropertyTypeId(identAt(code, "a.m(1)"), "m"),
			),
		).toBe("{ (string): string; (number): number; }");
	});

	it("keeps the result interface declarations share", () => {
		const code = `interface A { m(x: string): boolean; n(): string }
interface A { m(x: number): boolean }
interface A { m(x: bigint): boolean }
declare const a: A;
a.m(1);
a.n();`;
		const fixture = typesOf(code);

		expect(
			fixture.queries.isTypeOf(
				nodeOf(fixture, "CallExpression", 0),
				"boolean",
			),
		).toBe(true);
		expect(
			fixture.queries.isTypeOf(
				nodeOf(fixture, "CallExpression", 1),
				"string",
			),
		).toBe(true);
	});

	it("claims no result for an overloaded class method", () => {
		const code = `class C {
	m(x: string): string;
	m(x: number): number;
	m(x: any): any { return x; }
	n(): boolean { return true; }
}
const c = new C();
declare const u: any;
c.m(u);
c.n();`;
		const fixture = typesOf(code);

		expect(
			fixture.queries.getTypeId(nodeOf(fixture, "CallExpression", 0)),
		).toBe(TYPE_NONE);
		expect(
			fixture.queries.isTypeOf(
				nodeOf(fixture, "CallExpression", 1),
				"boolean",
			),
		).toBe(true);
	});

	it("hides a class method's implementation behind its one signature", () => {
		const code = `class C {
	m(x: string): string;
	m(x: any): any { return x; }
}
new C().m("a");`;
		const fixture = typesOf(code);
		const call = nodeOf(fixture, "CallExpression");

		expect(fixture.queries.isTypeOf(call, "string")).toBe(true);
	});

	it("claims no result for overloaded abstract methods", () => {
		const code = `abstract class C {
	abstract m(x: string): string;
	abstract m(x: number): number;
}
declare const c: C;
declare const u: any;
c.m(u);`;
		const fixture = typesOf(code);
		const call = nodeOf(fixture, "CallExpression");

		expect(fixture.queries.getTypeId(call)).toBe(TYPE_NONE);
	});

	it("leaves a getter and setter of one name apart", () => {
		const code = `class C {
	get v(): string { return ""; }
	set v(value: string) {}
}
new C().v;`;
		const fixture = typesOf(code);
		const access = nodeOf(fixture, "MemberExpression");

		expect(fixture.queries.isTypeOf(access, "string")).toBe(true);
	});
});
