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

/**
 * The type of each expression statement of a program, as text.
 * @param code The source text.
 * @returns The types, in source order.
 */
function types(code: string): string[] {
	return typed(code).map(text => text.split(" / ")[0]);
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

	it("answers a property both declare by the first, as an expression too", () => {
		// An error, which the checker reads as the first declaration.
		expect(
			typed(`class A { a = 1; f = () => 1 }
interface A { a: number; f: () => 2; z: 1 }
declare const x: A; x.a; x.f; x.z; export {};`),
		).toEqual(["number / number", "() => number / () => number", "1 / 1"]);
		expect(
			typed(`interface B { a: string } class B { readonly a: number = 1 }
declare const b: B; b.a;
interface C { a: number } interface C { a: number; b: string }
declare const c: C; c.a; c.b; export {};`),
		).toEqual(["string / string", "number / number", "string / string"]);
		expect(
			typed(`class W { a: 1 = 1; f() { return this.a; } }
interface W { a: number }
new W().a; new W().f();
namespace N { export class K { a = "s" } export interface K { a: string } }
declare const k: N.K; k.a; export {};`),
		).toEqual(["1 / 1", "number", "string / string"]);
	});

	it("types no read of a property the first does not write plainly", () => {
		expect(
			typed(`interface Mid { a: number } class Mid { a = 1 } interface Mid { a: number }
declare const mid: Mid; mid.a;
class Acc { get a() { return 1; } } interface Acc { a: number }
declare const acc: Acc; acc.a;
class Got { a = 1 } interface Got { get a(): number }
declare const got: Got; got.a;
class Mix { a() { return 1; } } interface Mix { a: number }
declare const mix: Mix; mix.a; export {};`),
		).toEqual([
			"unknown / unknown",
			"unknown / unknown",
			"unknown / unknown",
			// A method before a property is the method, read off the value.
			"() => number / unknown",
		]);
	});

	it("reads the first declaration's property, optional or not", () => {
		expect(
			typed(`class X { a?: number; b: string = ""; p = 1; o?: string }
interface X { a: number; b?: string; p(): 5; o?: number }
declare const x: X; x.a; x.b; x.p; x.o;
interface Y { a: number; b?: string }
class Y { a?: number; b: string = "" }
declare const y: Y; y.a; y.b; export {};`),
		).toEqual([
			"number | undefined / number",
			"string / string",
			"number / number",
			"string | undefined / string",
			"number / number",
			"string | undefined / string",
		]);
	});

	it("reads the first's property with type parameters and off the class", () => {
		expect(
			types(`class G<T> { v?: T; w!: T } interface G<T> { v: T[]; w?: T[] }
declare const g: G<string>; g.v; g.w;
abstract class Ab { abstract a?: number; static s?: number }
interface Ab { a: number; s: string }
declare const ab: Ab; ab.a; ab.s; Ab.s;
declare class P { m: () => void } interface P { m(x: string): string }
declare const p: P; p.m; p.m(); export {};`),
		).toEqual([
			"string | undefined",
			"string",
			"number | undefined",
			"string",
			"number | undefined",
			"() => void",
			"void",
		]);
	});

	it("answers a method both declare by name as it types the expression", () => {
		expect(
			typed(`class A { m(x: number): number { return 1; } }
interface A { m(x: string): string }
declare const x: A; x.m;
interface B { m(x: string): void }
declare class B { m(x: number): void; m(x: bigint): void }
declare const b: B; b.m; export {};`),
		).toEqual([
			"{ (number): number; (string): string; } / { (number): number; (string): string; }",
			"{ (string): void; (number): void; (bigint): void; } / { (string): void; (number): void; (bigint): void; }",
		]);

		// Asked twice, it is one type.
		const code = `class A { m(x: number): number { return 1; } }
interface A { m(x: string): string }
declare const x: A; x; export {};`;
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const start = code.lastIndexOf("x;");
		const node = { type: "Identifier", start, end: start + 1 };

		expect(queries.getPropertyTypeId(node, "m")).toBe(
			queries.getPropertyTypeId(node, "m"),
		);
		expect(queries.getPropertyTypeId(node, "m")).not.toBe(0);
	});

	it("writes the type arguments into each overload of a method", () => {
		expect(
			typed(`interface S<A> { m(a: A): 1; m(a: number): 2; n(a: A[]): A; n(): void; q(a: A): A; q(a: A, b: A): A[] }
class K<T> { m(a: T): 1; m(a: T, b: number): 2; m(a: T, b?: number): 1 | 2 { return 1; } }
interface Sub extends S<boolean> {}
declare const s: S<string>; declare const k: K<string>; declare const sub: Sub; declare const raw: S<any>;
s.m; s.n; s.q; k.m; sub.m; raw.m; export {};`),
		).toEqual([
			"{ (string): 1; (number): 2; } / { (string): 1; (number): 2; }",
			"{ (string[]): string; (): void; } / { (string[]): string; (): void; }",
			"{ (string): string; (string, string): string[]; } / { (string): string; (string, string): string[]; }",
			"{ (string): 1; (string, number): 2; } / { (string): 1; (string, number): 2; }",
			"{ (boolean): 1; (number): 2; } / { (boolean): 1; (number): 2; }",
			"{ (any): 1; (number): 2; } / { (any): 1; (number): 2; }",
		]);

		/*
		 * An argument that makes a parameter a literal or a union too:
		 * a call tries the signatures in the order they are declared
		 * in, whatever the arguments make of them.
		 */
		expect(
			typed(`interface S<A> { m(a: A): 1; m(a: number): 2 }
interface R<A, B> { m(a: number): B; m(a: A, b: B): A }
class K<A> { m(a: number): 2; m(a: A): 1; m(a: unknown): number { return 1; } }
declare const lit: S<"a">; declare const u: S<string | number>; declare const n: S<1 | 2>;
declare const r: R<5, "x" | "y">; declare const k: K<5>;
lit.m; u.m; n.m; r.m; k.m; export {};`),
		).toEqual([
			'{ ("a"): 1; (number): 2; } / { ("a"): 1; (number): 2; }',
			"{ (string | number): 1; (number): 2; } / { (string | number): 1; (number): 2; }",
			"{ (1 | 2): 1; (number): 2; } / { (1 | 2): 1; (number): 2; }",
			'{ (number): "x" | "y"; (5, "x" | "y"): 5; } / { (number): "x" | "y"; (5, "x" | "y"): 5; }',
			"{ (number): 2; (5): 1; } / { (number): 2; (5): 1; }",
		]);

		// A signature with type parameters of its own keeps them.
		expect(
			typed(`interface S<A> { p<U>(a: A, u: U): U; p(a: A): 1; one<U>(a: A, u: U): [A, U]; cb: <V>(v: V) => A }
class K<A> { q<U>(u: U): U; q(a: A): A; q(a: unknown): unknown { return a; } }
declare const s: S<string>; declare const k: K<number>;
s.p; s.one; s.cb; k.q; export {};`),
		).toEqual([
			"{ (string, U): U; (string): 1; } / { (string, U): U; (string): 1; }",
			"(string, U) => [string, U] / (string, U) => [string, U]",
			"(V) => string / (V) => string",
			"{ (U): U; (number): number; } / { (U): U; (number): number; }",
		]);

		// And where one of its own extends or defaults to one replaced.
		expect(
			typed(`interface S<A> { con<U extends A>(u: U, a: A): U; def<U = A>(u: U, a: A): U }
declare const s: S<string>;
s.con; s.def; export {};`),
		).toEqual([
			"(U, string) => U / (U, string) => U",
			"(U, string) => U / (U, string) => U",
		]);
	});

	it("writes the type arguments into what a method's own type parameter extends", () => {
		const code = `interface S<A> { con<U extends A>(u: U, a: A): U; two<U extends A, V extends U>(u: U, v: V): [U, V]; keep<U extends boolean, V extends A | number>(u: U, v: V): V; cb: <V extends A>(v: V) => V; hof<U extends A>(f: <W extends U>(w: W) => A): U; ov<U extends A>(u: U): U; ov(a: A): A }
class K<A> { m<U extends A[]>(u: U): U { return u; } }
declare const s: S<string>; declare const k: K<number>;
s.con; s.two; s.keep; s.cb; s.hof; s.ov; k.m; export {};`;
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const found: string[] = [];

		for (const statement of toAST(parsed).body) {
			if (
				statement.type !== "ExpressionStatement" ||
				statement.expression.type !== "MemberExpression"
			) {
				continue;
			}

			const member = statement.expression;
			const type = queries.getPropertyTypeId(
				member.object as never,
				(member.property as { name: string }).name,
			);

			// Each parameter, and what it is constrained to.
			found.push(
				queries
					.callSignaturesById(type)
					.map(signature =>
						queries
							.parameterTypeIdsById(signature)
							.map(
								parameter =>
									`${queries.typeToStringById(parameter)} extends ${queries.typeToStringById(
										queries.constrainedTypeIdById(
											parameter,
										),
									)}`,
							)
							.join(", "),
					)
					.join(" ; "),
			);
		}

		expect(found).toEqual([
			"U extends string, string extends string",
			"U extends string, V extends string",
			"U extends boolean, V extends string | number",
			"V extends string",
			"(W) => string extends (W) => string",
			"U extends string ; string extends string",
			"U extends number[]",
		]);
	});

	it("writes the type arguments under keyof and into an indexed access", () => {
		/**
		 * What `getPropertyTypeId()` answers for each member read.
		 * @param code The program.
		 * @returns Each answer, rendered.
		 */
		const named = (code: string): string[] =>
			typed(code).map(text => text.split(" / ")[1]);

		expect(
			named(`class K<A> { n<U extends keyof A>(k: U): A[U] { return null!; } m(k: keyof A): A[keyof A] { return null!; } p!: keyof A; r!: A[keyof A][]; o!: { v: keyof A }; s!: A["x"] }
declare const k: K<{ x: 1 }>;
k.n; k.m; k.p; k.r; k.o; k.s; export {};`),
		).toEqual([
			"(U) => { x: 1 }[U]",
			'("x") => 1',
			'"x"',
			"1[]",
			'{ v: "x" }',
			"1",
		]);

		// Each key in the order it is written, and an index signature's.
		expect(
			named(`interface G<A> { p: keyof A; n<U extends keyof A>(k: U): A[U]; f: (k: keyof A) => void }
declare const g: G<{ x: 1; y: "s"; m(): void }>;
declare const s: G<{ [key: string]: 1 }>;
declare const n: G<{ [index: number]: 1; a: 2 }>;
declare const e: G<{}>;
g.p; g.n; g.f; s.p; n.p; e.p; export {};`),
		).toEqual([
			'"x" | "y" | "m"',
			'(U) => { x: 1; y: "s"; m: () => void }[U]',
			'("x" | "y" | "m") => void',
			"string | number",
			'number | "a"',
			"never",
		]);

		// What the method's own type parameter extends is the keys.
		const code = `class K<A> { n<U extends keyof A>(k: U): A[U] { return null!; } }
declare const k: K<{ x: 1; y: 2 }>;
k.n; export {};`;
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const read = toAST(parsed).body[2] as unknown as {
			expression: { object: never };
		};
		const [signature] = queries.callSignaturesById(
			queries.getPropertyTypeId(read.expression.object, "n"),
		);
		const [parameter] = queries.parameterTypeIdsById(signature);

		expect(
			queries.typeToStringById(queries.constrainedTypeIdById(parameter)),
		).toBe('"x" | "y"');
	});

	it("leaves keyof as it is written where the keys are not all in a literal", () => {
		const named = (code: string): string[] =>
			typed(code).map(text => text.split(" / ")[1]);

		expect(
			named(`type O = { a: string };
interface I { a: 1 }
class K<A> { p!: keyof A; q!: A[keyof A]; n<U extends keyof A>(k: U): A[U] { return null!; }; w!: A extends string ? 1 : 2 }
declare const o: K<O>; declare const i: K<I>; declare const s: K<string>;
declare const d: K<{ 0: 1 }>; declare const h: K<{ "a-b": 1 }>;
declare const u: K<{ x?: 1 }>; declare const t: K<{ x: 1; y: 2 }>;
o.p; o.n; i.p; i.q; s.p; d.p; h.p; u.q; t.q; t.w; export {};`),
		).toEqual([
			"keyof A",
			"(U) => A[U]",
			"keyof A",
			"A[keyof A]",
			"keyof A",
			"keyof A",
			"keyof A",
			"A[keyof A]",
			"A[keyof A]",
			"A extends string ? 1 : 2",
		]);
	});

	it("answers a member of a name with type parameters by name", () => {
		expect(
			typed(`class X<T, U> { a!: T }
interface X<T, U> { c: U; e: [T, U] }
declare const x: X<boolean, string>; x.a; x.c; x.e;
interface Y<T = number> { c: T } class Y<T = number> { a!: T }
declare const y: Y; y.a; y.c; export {};`),
		).toEqual([
			"boolean / boolean",
			"string / string",
			"[boolean, string] / [boolean, string]",
			"number / number",
			"number / number",
		]);
	});

	it("declines by name what two declarations do not settle", () => {
		expect(
			typed(`declare class T2<T> { m(x: T): void }
interface T2<T> { m(x: T, y: T): T }
declare const t: T2<1>; t.m;
declare class L { m(x: number): 1 } interface L { m(x: 1 | 2): 2 }
declare const l: L; l.m;
declare class Q { q(): 1 } interface Q { q: 1 }
declare const q: Q; q.q;
declare class R { get v(): number } interface R { v: string }
declare const r: R; r.v;
declare class P { m(x: string): string } interface P { m: () => void }
declare const p: P; p.m; export {};`).map(text => text.split(" / ")[1]),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown"]);
	});

	it("answers by name for a method both declare with type parameters", () => {
		expect(
			typed(`class X<T> { m(a: T): 1 { return 1; } }
interface X<T> { m(): T }
declare const x: X<string>; x.m;
interface Z<T> { m(a: T): 1 } class Z<T> { m(): T { return null!; } }
declare const z: Z<boolean>; z.m;
class W<T> { m(a: T): 1 { return 1; } } interface W<T> { m?(): T }
declare const w: W<string>; w.m;
class V<T = number> { m(a: T): 1 { return 1; } }
interface V<T = number> { m(): T }
declare const v: V; v.m;
declare class O<T, U> { m(a: T): U; m(a: U[]): T } interface O<T, U> { m(): [T, U] }
declare const o: O<string, number>; o.m; export {};`),
		).toEqual([
			"{ (string): 1; (): string; } / { (string): 1; (): string; }",
			"{ (boolean): 1; (): boolean; } / { (boolean): 1; (): boolean; }",
			"{ (string): 1; (): string; } | undefined / { (string): 1; (): string; } | undefined",
			"{ (number): 1; (): number; } / { (number): 1; (): number; }",
			"{ (string): number; (number[]): string; (): [string, number]; } / { (string): number; (number[]): string; (): [string, number]; }",
		]);

		// An argument that is a literal makes a parameter one.
		expect(
			typed(`class Y<T, U> { m(a: T): U { return null!; } }
interface Y<T, U> { m(a: U): T }
declare const y: Y<1, 2>; y.m; export {};`).map(text => text.split(" / ")[1]),
		).toEqual(["unknown"]);

		// The checker reads the others' type parameters by name.
		expect(
			typed(`declare class M<T, U> { m(a: T): 1 } interface M<U, T> { m(a: U): 2 }
declare const m: M<string, number>; m.m;
declare class N<T> { m(a: T): 1 } interface N<T, U> { m(a: U): 2 }
declare const n: N<string>; n.m; export {};`),
		).toEqual([
			"{ (string): 1; (number): 2; } / { (string): 1; (number): 2; }",
			"unknown / unknown",
		]);

		// So a later declaration's stand for the first's of the same name.
		expect(
			typed(`class M<T, U> { m(a: T): 1 { return 1; } p!: T }
interface M<U, T> { m(a: U): 2; q: U; r: T; s(a: T): U }
declare const m: M<string, number>; m.m; m.p; m.q; m.r; m.s;
interface N<A, B> { m(a: A): 1; x: A }
interface N<B, A> { m(a: B): 2; y: [A, B] }
interface N<A, B> { m(a: B): 3; z: B }
declare const n: N<string, number>; n.x; n.y; n.z;
class D<T, U = boolean> { m(a: T): 1 { return 1; } }
interface D<U, T = bigint> { m(a: U, b: T): 2; d: T; e: U }
declare const d: D<string>; d.m; d.d; d.e; export {};`).map(
				text => text.split(" / ")[1],
			),
		).toEqual([
			"{ (string): 1; (number): 2; }",
			"string",
			"number",
			"string",
			"(string) => number",
			"string",
			"[string, number]",
			"number",
			"{ (string): 1; (boolean, string): 2; }",
			"string",
			"boolean",
		]);
	});

	it("declines an interface declared on both sides of the class", () => {
		// The checker lists each declaration's signatures in turn.
		expect(
			typed(`interface X { m(a: number): number; z: 1 }
class X { m(a: string): string { return a; } }
interface X { m(a: boolean): boolean }
declare const x: X; x.m; x.z; export {};`),
		).toEqual(["unknown / unknown", "1 / 1"]);
	});

	it("reads a method both declare as overloads, in the declarations' order", () => {
		expect(
			types(`class A { m(x: number): number { return 1; } }
interface A { m(x: string): string }
declare const x: A; x.m; x.m(1); x.m("s"); export {};`),
		).toEqual([
			"{ (number): number; (string): string; }",
			"number",
			"string",
		]);
		expect(
			types(`interface B { m(x: string): string }
declare class B { m(x: number): number }
declare const b: B; b.m; b.m(1); new B(); export {};`),
		).toEqual(["{ (string): string; (number): number; }", "number", "B"]);
	});

	it("tries a later declaration's signatures first", () => {
		expect(
			types(`declare class C { m(x: number): 1; m(x: string): 2 }
interface C { m(x: number): 3; m(x: boolean): 4 }
interface C { m(x: number): 5 }
declare const c: C; c.m; c.m(1); c.m(true); c.m("s"); export {};`),
		).toEqual([
			"{ (number): 1; (string): 2; (number): 3; (boolean): 4; (number): 5; }",
			"5",
			"4",
			"2",
		]);
	});

	it("reads the overloads through a class that extends the name", () => {
		expect(
			types(`declare class A { m(x: number): number }
interface A { m(x: string): string }
class D extends A {} declare const d: D; d.m; d.m("s"); export {};`),
		).toEqual(["{ (number): number; (string): string; }", "string"]);
	});

	it("reads overloads the checker orders by what is written", () => {
		// A parameter typed as a literal is tried before the others.
		expect(
			types(`declare class L { m(x: number): 1 }
interface L { m(x: 1): 2 }
declare const l: L; l.m; l.m(1); export {};`),
		).toEqual(["{ (number): 1; (1): 2; }", "2"]);
	});

	it("declines a method beside an accessor", () => {
		expect(
			types(`declare class R { get v(): number } interface R { v(): string }
declare const r: R; r.v;
declare class S { v?(): string } interface S { get v(): number }
declare const s: S; s.v; export {};`),
		).toEqual(["unknown", "unknown"]);
	});

	it("reads an optional method both declare as the overloads or undefined", () => {
		expect(
			types(`declare class O { m?(x: number): number } interface O { m(x: string): string }
declare const o: O; o.m; o.m?.("s"); o.m!(1);
interface P { m?(x: string): string } declare class P { m(x: number): number }
declare const p: P; p.m;
declare class B { m?(): 1 } interface B { m?(): 3 }
declare const b: B; b.m;
declare class G<T> { m?(x: T): 1 } interface G<T> { m(): T }
declare const g: G<string>; g.m; g.m?.(); export {};`),
		).toEqual([
			"{ (number): number; (string): string; } | undefined",
			"string | undefined",
			"number",
			"{ (string): string; (number): number; } | undefined",
			"{ (): 1; (): 3; } | undefined",
			"{ (string): 1; (): string; } | undefined",
			"string | undefined",
		]);
	});

	it("reads a method before a property as the methods before it", () => {
		expect(
			types(`declare class Q { q(): 1 } interface Q { q: 1 }
declare const q: Q; q.q;
declare class R { m(): 1 } interface R { m(x: string): 4 } interface R { m: string }
declare const r: R; r.m;
declare class S { m(): 1 } interface S { m: string } interface S { m(x: string): 4 }
declare const s: S; s.m;
interface T { m(x: string): 4; m: string } declare class T { m(): 1 }
declare const t: T; t.m; export {};`),
		).toEqual([
			"() => 1",
			"{ (): 1; (string): 4; }",
			"() => 1",
			"(string) => 4",
		]);
	});

	it("adds undefined for an optional property of the name, or a method before it", () => {
		expect(
			types(`declare class U { m(): 1 } interface U { m?: string }
declare const u: U; u.m;
declare class V { m?(): 1 } interface V { m: string }
declare const v: V; v.m;
declare class W { m(): 1 } interface W { m: string; m?(x: string): 4 }
declare const w: W; w.m; export {};`),
		).toEqual([
			"(() => 1) | undefined",
			"(() => 1) | undefined",
			"() => 1",
		]);
	});

	it("ends one declaration's own methods at a property of the name", () => {
		expect(
			types(`interface X { m(): 3; m: string; m(x: string): 4 } declare const x: X; x.m;
interface Y { m(): 3; m(x: number): 5 } interface Y { m?: string } declare const y: Y; y.m;
interface Z { m(): 3; m: string; m?(x: string): 4 } declare const z: Z; z.m;
declare const l: { m(): 3; m?: string }; l.m;
class C { m(): 1 { return 1; } m?: string } declare const c: C; c.m; export {};`),
		).toEqual([
			"() => 3",
			"{ (): 3; (number): 5; } | undefined",
			"() => 3",
			"(() => 3) | undefined",
			"(() => 1) | undefined",
		]);
	});

	it("answers by name for an optional method both declare", () => {
		expect(
			typed(`declare class O { m?(x: number): number } interface O { m(x: string): string }
declare const o: O; o.m;
class N { m(): 1 { return 1; } } interface N { m?(): 3 }
declare const n: N; n.m;
declare class B { m?(): 1 } interface B { m?(): 3 }
declare const b: B; b.m;
interface W { m(): 3 } declare class W { m?(): 1 }
declare const w: W; w.m;
declare class V { m?(a: string): 1; m?(a: number): 2 } interface V { m(): 3 }
declare const v: V; v.m; export {};`),
		).toEqual([
			"{ (number): number; (string): string; } | undefined / { (number): number; (string): string; } | undefined",
			"{ (): 1; (): 3; } | undefined / { (): 1; (): 3; } | undefined",
			"{ (): 1; (): 3; } | undefined / { (): 1; (): 3; } | undefined",
			"{ (): 3; (): 1; } | undefined / { (): 3; (): 1; } | undefined",
			"{ (string): 1; (number): 2; (): 3; } | undefined / { (string): 1; (number): 2; (): 3; } | undefined",
		]);
	});

	it("leaves a method before a property unanswered by name", () => {
		expect(
			typed(`declare class Q { q(): 1; q: 2 } interface Q { q(x: string): 3 }
declare const q: Q; q.q;
declare class G<T> { m?(x: T): 1 } interface G<T> { m(): T }
declare const g: G<string>; g.m;
declare class S { v?(): string } interface S { get v(): number }
declare const s: S; s.v; export {};`),
		).toEqual([
			"() => 1 / unknown",
			"{ (string): 1; (): string; } | undefined / { (string): 1; (): string; } | undefined",
			"unknown / unknown",
		]);
	});

	it("declines a method one declares and another inherits", () => {
		expect(
			types(`class Base { m(x: number): number { return x; } }
class D extends Base {} interface D { m(x: string): string }
declare const d: D; d.m;
interface I { m(x: boolean): boolean }
class F { m(x: number): number { return x; } } interface F extends I {}
declare const f: F; f.m; export {};`),
		).toEqual(["unknown", "unknown"]);
	});

	it("reads a member across declarations with type parameters", () => {
		expect(
			types(`class A<T> { a!: T } interface A<T> { b: T[]; n(): A<T> }
declare const x: A<string>; x.a; x.b; x.n(); x.n().b; export {};`),
		).toEqual(["string", "string[]", "A<string>", "string[]"]);
		expect(
			types(`interface H<T> { b: T } declare class H<T> { a: T[] }
declare const h: H<number>; h.a; h.b;
declare class K<T, U> { a: T } interface K<T, U> { b: U; c: [T, U] }
declare const k: K<1, 2>; k.b; k.c;
declare class D<T = string> { a: T } interface D<T = string> { b: T }
declare const d: D; d.b; export {};`),
		).toEqual(["number[]", "number", "2", "[1, 2]", "string"]);
	});

	it("reads it for the class's own type parameters inside the class", () => {
		expect(
			types(`class G<T> { a!: T; m(x: T): T { return x; }
	read() { this.b; this.m; return this.b; } }
interface G<T> { b: T[]; m(x: T[]): T[] }
new G<number>().read(); class E<T> extends G<T[]> {}
declare const e: E<string>; e.b; e.m; export {};`),
		).toEqual([
			"T[]",
			"{ (T): T; (T[]): T[]; }",
			"number[]",
			"string[][]",
			"{ (string[]): string[]; (string[][]): string[][]; }",
		]);
	});

	it("reads a generic method both declare as overloads", () => {
		expect(
			types(`declare class T2<T> { m(x: T): void }
interface T2<T> { m(x: T, y: T): T }
declare const t: T2<string>; t.m; t.m("a", "b");
declare class W { m<U>(x: U): U } interface W { m(x: string, y: number): string }
declare const w: W; w.m(1); w.m("a", 1); export {};`),
		).toEqual([
			"{ (string): void; (string, string): string; }",
			"string",
			"1",
			"string",
		]);
	});

	it("reads declarations whose type parameters differ by their names", () => {
		// An error, and the names share one list in the order first written.
		expect(
			types(`declare class M<T, U> { a: T } interface M<U, T> { b: U; c: T }
declare const m: M<1, 2>; m.a; m.b; m.c;
interface I<T, U> { a: T } interface I<U, T> { b: U; c: T }
declare const i: I<1, 2>; i.a; i.b; i.c;
interface J<A, B, C> { a: A } declare class J<B, C, A> { b: B } interface J<C, A, B> { c: C }
declare const j: J<1, 2, 3>; j.a; j.b; j.c;
declare class K<T, U> { a: U; m(x: T): 1 } interface K<U> { b: U; m(x: U): 2 }
declare const k: K<string, number>; k.a; k.b; k.m("a"); k.m(1); export {};`),
		).toEqual([
			"1",
			"2",
			"1",
			"1",
			"2",
			"1",
			"1",
			"2",
			"3",
			"number",
			"number",
			"1",
			"2",
		]);
	});

	it("declines a reference that does not take every name's argument", () => {
		// The checker has no type for it: the names add up to more.
		expect(
			types(`declare class N<T> { a: T } interface N<T, U> { b: U }
declare const n: N<1>; n.a; n.b;
declare class M<T, U> { a: T } interface M<T, V> { b: V; c: T }
declare const m: M<1, 2>; m.a; m.b; m.c;
interface O<T> { a: T } interface O<U, T> { b: U }
declare const o: O<1>; o.a; o.b; export {};`),
		).toEqual(new Array(7).fill("unknown"));
	});

	it("adds undefined to a class's optional method", () => {
		expect(
			types(`class A { m?(): 1; static s?(): 2; n?(x: number): number; n?(x: string): string }
declare const a: A; a.m; A.s; a.n; a.m?.();
abstract class B { abstract m?(): 1 } declare const b: B; b.m; export {};`),
		).toEqual([
			"(() => 1) | undefined",
			"(() => 2) | undefined",
			"{ (number): number; (string): string; } | undefined",
			"1 | undefined",
			"(() => 1) | undefined",
		]);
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
