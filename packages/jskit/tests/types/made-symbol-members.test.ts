/**
 * @fileoverview A member under a symbol the file made, `{ [key]: 1 }` for
 * a `key` that is a `unique symbol`: listed under the symbol's name,
 * `[key]`, where one name tells the symbol apart, with a type that a
 * read `o[key]` has too.
 */

import { describe, expect, it } from "vitest";
import { toAST } from "../../src/index.js";
import { typesOf } from "./helpers.js";

/**
 * What the queries list for every expression statement of a program.
 * @param code The source text.
 * @returns The property names of each, and its index signatures as
 *      `[key]: type`, in source order.
 */
function listed(
	code: string,
): { names: string[] | null; indexes: string[] | null }[] {
	const { queries, parsed } = typesOf(code);
	const found: { names: string[] | null; indexes: string[] | null }[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			const indexes = queries.getIndexSignatures(statement.expression);

			found.push({
				names: queries.getPropertyNames(statement.expression),
				indexes:
					indexes &&
					indexes.map(
						index =>
							`[${queries.typeToStringById(index.keyTypeId)}]: ${queries.typeToStringById(index.typeId)}`,
					),
			});
		}
	}

	return found;
}

/**
 * The type of every expression statement of a program, in source order.
 * @param code The source text.
 * @returns What `typeToString()` answers for each expression.
 */
function statements(code: string): string[] {
	const { queries, parsed } = typesOf(code);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
		}
	}

	return found;
}

/**
 * The property names of every expression statement of a program.
 * @param code The source text.
 * @returns The names of each, in source order.
 */
function namesOf(code: string): (string[] | null)[] {
	return listed(code).map(entry => entry.names);
}

describe("a member under a symbol the file made", () => {
	it("is listed by the symbol's name for an object literal", () => {
		expect(
			namesOf(
				`declare const key: unique symbol; const made = Symbol(); const viaFor = Symbol.for("x");
const o = { [key]: 1 }; const p = { [made]: "s", [viaFor]: 2 }; const q = { [key]: 1, [made]: 2, [Symbol.iterator]: 3 };
o; p; q;`,
			),
		).toEqual([
			["[key]"],
			["[made]", "[viaFor]"],
			["[key]", "[made]", "[Symbol.iterator]"],
		]);
	});

	it("is listed for a class, after the members it names", () => {
		expect(
			namesOf(
				`declare const key: unique symbol; const made = Symbol("m");
class C { [key] = 1; [made]() {} x = 1 }
declare const c: C; c;`,
			),
		).toEqual([["x", "[key]", "[made]"]]);
	});

	it("is listed beside a spread and through one", () => {
		expect(
			namesOf(
				`declare const key: unique symbol; const base = { [key]: 1, a: 2 };
const o = { ...base, b: 3 }; const p = { [key]: "x", ...base };
o; p;`,
			),
		).toEqual([
			["b", "[key]", "a"],
			["[key]", "a"],
		]);
	});

	it("types a symbol's index signature, and is no part of a string's", () => {
		expect(
			listed(
				`declare const key: unique symbol; declare const sym: symbol; declare const text: string;
const o = { [key]: 1, [sym]: "s" }; const p = { [key]: 1, [text]: true, a: null };
o; p;`,
			),
		).toEqual([
			{ names: ["[key]"], indexes: ["[symbol]: string | number"] },
			{ names: ["[key]", "a"], indexes: ["[string]: boolean | null"] },
		]);
	});

	it("is no member where the key is a copy of the symbol", () => {
		// A symbol kept in another name is a plain `symbol` there.
		expect(
			listed(
				`declare const key: unique symbol; const copy = key; let loose = Symbol(); const [first] = [Symbol()];
const a = { [copy]: 1 }; const b = { [loose]: 1 }; const c = { [first]: 1 };
a; b; c;`,
			),
		).toEqual([
			{ names: [], indexes: ["[symbol]: number"] },
			{ names: [], indexes: ["[symbol]: number"] },
			{ names: [], indexes: ["[symbol]: number"] },
		]);
	});

	it("is not listed where one name does not tell the symbol apart", () => {
		// Two symbols of one name, and a name written with an escape.
		expect(
			namesOf(
				`declare const key: unique symbol; function f() { const key = Symbol(); return { [key]: 1 }; }
const o = { [key]: 2 };
o; f();`,
			),
		).toEqual([null, null]);
		expect(
			namesOf(
				"declare const k\\u0065y: unique symbol; const o = { [k\\u0065y]: 1 }; o;",
			),
		).toEqual([null]);
	});

	it("is listed for an interface and a type literal, and not for a symbol a class declares", () => {
		expect(
			namesOf(
				`class K { static readonly s: unique symbol = Symbol(); }
declare const key: unique symbol; const made = Symbol("m"); interface I { [key]: 1; a: 2; [made](): void } type L = { [key]: 1 };
declare const i: I; declare const l: L; const o = { [K.s]: 1 };
o; i; l; o[K.s];`,
			),
		).toEqual([null, ["a", "[key]", "[made]"], ["[key]"], null]);
	});

	it("has a type of its own", () => {
		const code = `declare const key: unique symbol; interface I { readonly [key]?: string } declare const i: I; const o = { [key]: 1 }; o; i;`;
		const { queries } = typesOf(code);
		const at = (text: string) => {
			const start = code.lastIndexOf(text);

			return { type: "Identifier", start, end: start + 1 } as const;
		};

		expect(queries.getPropertyNames(at("o;"))).toEqual(["[key]"]);
		expect(
			queries.typeToStringById(
				queries.getPropertyTypeId(at("o;"), "[key]"),
			),
		).toBe("number");
		expect(
			queries.typeToStringById(
				queries.getPropertyTypeId(at("i;"), "[key]"),
			),
		).toBe("string");
		expect(
			queries.getPropertyDeclaration(at("i;"), "[key]"),
		).not.toBeNull();
	});

	it("is what a read by the symbol has", () => {
		expect(
			statements(
				`declare const key: unique symbol; const made = Symbol("m"); const viaFor = Symbol.for("f");
interface I { [key]: 1; a: 2; [made](): void } type L = { [key]: string; readonly [made]?: number }; class C { [key] = 1; [made]() { return "x"; } x = 1; static [viaFor] = 2 }
declare const i: I; declare const l: L; declare const c: C; const o = { [key]: 1, [made]: "s", a: true, [viaFor]() { return 1; } };
i[key]; i[made]; l[key]; l[made]; c[made]; o[key]; o[made]; o[viaFor];`,
			),
		).toEqual([
			"1",
			"() => void",
			"string",
			"number | undefined",
			"() => string",
			"number",
			"string",
			"() => number",
		]);
	});

	it("is read through a base, a type argument, and an intersection", () => {
		expect(
			statements(
				`declare const key: unique symbol; interface Base { [key]: 1 } interface Sub extends Base { s: 2 } interface G<T> { [key]: T }
declare const sub: Sub; declare const g: G<boolean>; declare const n: Base & { z: 1 };
sub[key]; g[key]; n[key];`,
			),
		).toEqual(["1", "boolean", "1"]);
	});

	it("is not read where the type has no member under the symbol", () => {
		// A member nothing declares, and a static one off an instance.
		expect(
			statements(
				`declare const key: unique symbol; declare const other: unique symbol; const viaFor = Symbol.for("f");
interface I { [key]: 1 } class C { static [viaFor] = 2 }
declare const i: I; declare const c: C;
i[other]; i[viaFor]; c[viaFor]; C[key];`,
			),
		).toEqual(["unknown", "unknown", "unknown", "unknown"]);
	});

	it("has its initializer's type for a field that states none", () => {
		// Widened, unless the field is `readonly` or an assertion says.
		expect(
			statements(
				`declare const key: unique symbol; const made = Symbol("m"); const third = Symbol.for("t");
class F { readonly [key] = 1; [made] = () => 1; [Symbol.iterator] = null; [Symbol.match]?: string; get [Symbol.toStringTag]() { return "x"; } get [Symbol.species]() { return 1; } set [Symbol.species](v: number) {} accessor [Symbol.split] = 1; [Symbol.unscopables] = { a: 1 } as const; [third] = [1] }
class Sub extends F { [made] = () => 2 } class P { private [key] = 1; m() { return this[key]; } }
declare const f: F; declare const s: Sub; declare const p: P;
f[key]; f[made]; f[Symbol.iterator]; f[Symbol.match]; f[Symbol.toStringTag]; f[Symbol.species]; f[Symbol.split]; f[Symbol.unscopables]; f[third]; s[made]; s[key]; p.m();`,
			),
		).toEqual([
			"1",
			"() => number",
			"null",
			"string | undefined",
			"string",
			"number",
			"number",
			"{ readonly a: 1 }",
			"number[]",
			"() => number",
			"1",
			"number",
		]);
	});

	it("is read off the class itself for a static member, and off the classes it extends", () => {
		expect(
			statements(
				`declare const key: unique symbol; const made = Symbol("m");
class A { static get [Symbol.species]() { return 1; } static [key] = [1]; static accessor [made] = "s"; static [Symbol.hasInstance](v: unknown): boolean { return true; } [key] = "inst" }
class G<T> { static [key]: number; value!: T } class SubG extends G<string> { static [made] = true } class Over extends A { static [key] = "over" } const Expr = class { static [key] = 1 }; declare class Decl { static [key]: bigint }
declare const a: A;
A[Symbol.species]; A[key]; A[made]; A[Symbol.hasInstance]; a[key]; SubG[key]; SubG[made]; Over[key]; Over[Symbol.species]; Expr[key]; Decl[key]; new A()[key];`,
			),
		).toEqual([
			"number",
			"number[]",
			"string",
			"(unknown) => boolean",
			"string",
			"number",
			"boolean",
			"string",
			"number",
			"number",
			"bigint",
			"string",
		]);
	});

	it("is not read off a class for a member it may have unseen", () => {
		// A base this file does not declare, and a symbol neither the
		// class nor `Function` has. A class reached through `typeof` is
		// the class.
		expect(
			statements(
				`declare const key: unique symbol; class Plain { a = 1 } class A { static [key] = 1 } class ExtU extends Unknown { static [Symbol.species] = 1 }
declare const M: typeof A;
ExtU[key]; M[key]; A[Symbol.iterator]; Plain[key]; ExtU[Symbol.hasInstance]; M[Symbol.hasInstance];`,
			),
		).toEqual([
			"unknown",
			"number",
			"unknown",
			"unknown",
			"unknown",
			"(any) => boolean",
		]);
	});

	it("is read off Function for a class that declares none", () => {
		// A class is a function, and so are the classes that extend it.
		expect(
			statements(
				`const made = Symbol("m");
class Plain { a = 1 } class Sub extends Plain { static [Symbol.iterator]() { return 1; } } class Deep extends Sub {}
class Gen<T> { v!: T } class GenSub extends Gen<string> {} const Expr = class {}; abstract class Abs {} declare class Decl {}
class Made { static [made] = 1 } class Own { static [Symbol.hasInstance](v: unknown) { return true; } } class OwnSub extends Own {}
function outer() { class Inner { static check() { return this[Symbol.hasInstance]; } } return Inner.check(); }
Plain[Symbol.hasInstance]; Sub[Symbol.hasInstance]; Deep[Symbol.hasInstance]; Deep[Symbol.iterator]; GenSub[Symbol.hasInstance]; Expr[Symbol.hasInstance]; Abs[Symbol.hasInstance]; Decl[Symbol.hasInstance]; Made[Symbol.hasInstance]; OwnSub[Symbol.hasInstance]; outer(); Plain[Symbol.hasInstance](1);`,
			),
		).toEqual([
			"(any) => boolean",
			"(any) => boolean",
			"(any) => boolean",
			"() => number",
			"(any) => boolean",
			"(any) => boolean",
			"(any) => boolean",
			"(any) => boolean",
			"(any) => boolean",
			"(unknown) => boolean",
			"(any) => boolean",
			"boolean",
		]);
	});

	it("is not read off Function where a static member may be under the symbol", () => {
		// A key the walk has no name for, a base it has no class for,
		// and a function, which an assignment may give a member.
		expect(
			statements(
				`declare const loose: symbol; const alias = Symbol.hasInstance; declare function mixin<T>(base: T): T;
class Open { static [loose] = 1 } class Alias { static [alias](v: unknown) { return false; } } class Base {}
class ViaMixin extends mixin(Base) {} class Arr extends Array<number> { static [loose] = 1 } function f() {}
Open[Symbol.hasInstance]; Alias[Symbol.hasInstance]; ViaMixin[Symbol.hasInstance]; Arr[Symbol.hasInstance]; Arr[Symbol.species]; f[Symbol.hasInstance];`,
			),
		).toEqual([
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
		]);
	});

	it("is read by an index signature where no member is under the symbol", () => {
		// A signature keyed by `symbol`, and a string's where none is.
		expect(
			statements(
				`declare const key: unique symbol; const made = Symbol("m"); declare const other: unique symbol;
interface Only { [k: symbol]: number } interface Both { [k: symbol]: number; [key]: 1 } interface Str { [k: string]: boolean } interface Sub extends Only { a: 1 } type Lit = { [k: symbol]: string; [k: string]: unknown }; class K { [k: symbol]: bigint }
interface G<T> { [k: symbol]: T } interface BaseM { [key]: "base" } interface SubI extends BaseM { [k: symbol]: number } interface Twice { [k: symbol]: number } interface Twice { [key]: "m" }
declare const only: Only; declare const both: Both; declare const str: Str; declare const sub: Sub; declare const lit: Lit; declare const k: K; declare const g: G<string>; declare const subI: SubI; declare const twice: Twice;
only[key]; only[made]; only[Symbol.iterator]; both[key]; both[made]; str[key]; sub[key]; lit[key]; lit[Symbol.iterator]; k[key]; g[key]; subI[key]; subI[other]; twice[key]; twice[other]; only[key] = 1; only?.[key];`,
			),
		).toEqual([
			"number",
			"number",
			"number",
			"1",
			"number",
			"boolean",
			"number",
			"string",
			"string",
			"bigint",
			"string",
			'"base"',
			"number",
			'"m"',
			"number",
			"1",
			"number",
		]);
	});

	it("is not read by an index signature where a member may be there unseen", () => {
		// A base no file declares, a key that is a union or a pattern, a
		// call signature, a type of the library, and a field with no type.
		expect(
			statements(
				`declare const key: unique symbol; declare const sym: symbol;
interface Far extends Missing { [k: symbol]: number } class Ext extends Unknown { [k: symbol]: number } interface Call { (): void; [k: string]: number } interface L extends Array<string> { [k: symbol]: number }
interface Wide { [k: string | symbol]: bigint } interface Pat { [k: \`x\${string}\`]: 1; [k: symbol]: 2 } interface Num { [k: number]: 1 } class Bare { [key]; [k: symbol]: number } interface Only { [k: symbol]: number }
declare const far: Far; declare const ext: Ext; declare const call: Call; declare const l: L; declare const wide: Wide; declare const pat: Pat; declare const num: Num; declare const bare: Bare; declare const only: Only;
const o = { a: 1 }; declare const rec: Record<string, number>;
far[key]; ext[key]; call[key]; l[key]; wide[key]; pat[key]; num[key]; bare[key]; o[key]; rec[key]; only[sym];`,
			),
		).toEqual([
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
		]);
	});

	it("is listed where it is written in an object literal", () => {
		// Source order, a name written twice where it is first written.
		expect(
			namesOf(
				`declare const key: unique symbol; const made = Symbol("m"); declare const text: string;
const a = { [key]: 1, a: 2, [Symbol.iterator]: 3, b: 4, [made]: 5 }; const b = { ["x"]: 1, y: 2, [1]: 3, z: 4 }; const c = { a: 1, b: 2, [key]: 0, a: 3 }; const d = { [key]: 1, a: 2, [key]: 3 };
const e = { m() {}, [key]() {}, get g() { return 1; }, [made]: 1, set g(v: number) {} }; const f = { [key]: 1, [text]: 2, a: 3 }; const j = { get [key]() { return 1; }, a: 2, set [key](v: number) {} };
a; b; c; d; e; f; j;`,
			),
		).toEqual([
			["[key]", "a", "[Symbol.iterator]", "b", "[made]"],
			["x", "y", "1", "z"],
			["a", "b", "[key]"],
			["[key]", "a"],
			["m", "[key]", "g", "[made]"],
			["[key]", "a"],
			["[key]", "a"],
		]);
	});

	it("is not read where one name does not tell the symbol apart", () => {
		expect(
			statements(
				`declare const key: unique symbol; interface I { [key]: 1 } declare const i: I;
function g() { const key = Symbol(); return { [key]: 2 }; }
const copy = key;
i[key]; i[copy];`,
			),
		).toEqual(["unknown", "unknown"]);
	});

	it("is named for a symbol a namespace of the file exports", () => {
		expect(
			statements(
				`namespace N { export const key = Symbol(); export const typed: unique symbol = Symbol(); }
namespace N { export const other = Symbol(); export interface I { [key]: 1; [other]: 2 } }
declare namespace D { const amb: unique symbol; }
interface M { [N.key]: 3; [N.typed]: 4; [N.other]: 5; [D.amb]: 6 } class C { [N.key] = "c"; static [N.key] = 5 } const o = { [N.key]: true };
declare const m: M; declare const i: N.I;
m[N.key]; m[N.typed]; m[N.other]; m[D.amb]; new C()[N.key]; C[N.key]; o[N.key]; i[N.key]; i[N.other];
export {};`,
			),
		).toEqual([
			"3",
			"4",
			"5",
			"6",
			"string",
			"number",
			"boolean",
			"1",
			"2",
		]);
	});

	it("is not named where a namespace's symbol shares its name with another", () => {
		expect(
			statements(
				`namespace N { export const key = Symbol(); } namespace P { export const key = Symbol(); }
const top = Symbol(); namespace Q { export const top = Symbol(); }
namespace R { export let loose = Symbol(); const hid = Symbol(); }
interface M { [N.key]: 3; [P.key]: 4; [top]: 5; [Q.top]: 6 } declare const m: M;
m[N.key]; m[P.key]; m[top]; m[Q.top]; m[R.loose];
export {};`,
			),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown"]);
	});

	it("is not known once a spread is written after it", () => {
		// The spread may write over the member; one written after is kept.
		expect(
			statements(
				`declare const key: unique symbol; const base = { [key]: 1, a: 2, [Symbol.toStringTag]: 1 };
const before = { ...base, [key]: "x", [Symbol.toStringTag]: "t" }; const after = { [key]: "x", [Symbol.toStringTag]: "t", ...base }; const both = { [key]: true, ...base, [key]: null };
before[key]; before[Symbol.toStringTag]; after[key]; after[Symbol.toStringTag]; both[key];`,
			),
		).toEqual(["string", "string", "unknown", "unknown", "null"]);
	});
});
