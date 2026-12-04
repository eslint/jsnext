/**
 * @fileoverview A read under a well-known symbol, `made[Symbol.iterator]`:
 * the member's type where the object's type is one the file declares, and
 * where it is one the standard library declares, an array and a primitive
 * among them.
 */

import { describe, expect, it } from "vitest";
import { toAST } from "../../src/index.js";
import { typesOf } from "./helpers.js";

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

const DECLARED = `interface Listed { [Symbol.iterator](): Iterator<string>; readonly [Symbol.toStringTag]: string; [Symbol.asyncIterator]?: () => AsyncIterator<number>; "[Symbol.iterator]": 1 }
class Made<T> { [Symbol.iterator](): Iterator<T> { return null!; } get [Symbol.toStringTag](): string { return "x"; } static [Symbol.hasInstance](value: unknown): boolean { return true; } }
class Sub extends Made<number> {}
interface Gen<T> { [Symbol.iterator](): Iterator<T> } interface Deep extends Gen<boolean> {}
type Lit = { [Symbol.iterator](): Iterator<1>; [key: string]: unknown };
declare const listed: Listed; declare const made: Made<string>; declare const sub: Sub; declare const deep: Deep; declare const lit: Lit;
declare const arr: string[]; declare const m: Map<string, number>; declare const u: Listed | Made<1>; declare const a: any; declare const o: { x: 1 };
declare const key: unique symbol; declare const sym: symbol; declare const pair: [1, 2];
`;

describe("a read under a well-known symbol", () => {
	it("is the member's type", () => {
		expect(
			statements(
				`${DECLARED}listed[Symbol.iterator]; listed[Symbol.toStringTag]; listed[Symbol.asyncIterator]; listed["[Symbol.iterator]"]; listed[Symbol.iterator]();`,
			),
		).toEqual([
			"() => Iterator<string>",
			"string",
			"(() => AsyncIterator<number>) | undefined",
			"1",
			"Iterator<string>",
		]);
	});

	it("has the type arguments of the reference it is read off", () => {
		expect(
			statements(
				`${DECLARED}made[Symbol.iterator]; made[Symbol.iterator](); made[Symbol.toStringTag]; sub[Symbol.iterator]; deep[Symbol.iterator]; lit[Symbol.iterator]; listed?.[Symbol.iterator];`,
			),
		).toEqual([
			"() => Iterator<string>",
			"Iterator<string>",
			"string",
			"() => Iterator<number>",
			"() => Iterator<boolean>",
			"() => Iterator<1>",
			"() => Iterator<string>",
		]);
	});

	it("is what every declaration and the nearest class says", () => {
		expect(
			statements(
				`${DECLARED}interface Twice { [Symbol.toStringTag]: "a" } interface Twice { [Symbol.iterator](): Iterator<2> } declare const twice: Twice;
interface Over { [Symbol.iterator](): Iterator<1>; [Symbol.iterator](x: number): Iterator<2> } declare const over: Over;
class Hides extends Made<1> { [Symbol.iterator](): Iterator<1> & { extra: 1 } { return null!; } } declare const hides: Hides;
twice[Symbol.iterator]; twice[Symbol.toStringTag]; over[Symbol.iterator]; hides[Symbol.iterator];
if (listed[Symbol.asyncIterator]) { listed[Symbol.asyncIterator]; }`,
			),
		).toEqual([
			"() => Iterator<2>",
			'"a"',
			"{ (): Iterator<1>; (number): Iterator<2>; }",
			"() => Iterator<1> & { extra: 1 }",
		]);
	});

	it("is read through a type parameter's constraint", () => {
		expect(
			statements(
				`${DECLARED}function f<T extends Listed>(value: T) { return value[Symbol.toStringTag]; }
f(listed);`,
			),
		).toEqual(["string"]);
	});

	it("is anything off an any", () => {
		expect(statements(`${DECLARED}a[Symbol.iterator];`)).toEqual(["any"]);
	});

	it("is not claimed for a type that does not declare the member", () => {
		expect(
			statements(
				`${DECLARED}listed[Symbol.match]; o[Symbol.iterator]; Made[Symbol.iterator]; made[Symbol.hasInstance]; arr[Symbol.asyncIterator];`,
			),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown"]);
	});

	it("is read off a tuple as off an array of its elements", () => {
		expect(
			statements(
				`declare const t: [1, 2]; declare const e: readonly [string]; declare const o: [a: 1, b?: 2]; declare const r: [1, ...string[]]; declare const n: [];
const c = [1, "a"] as const; function f<T extends [1, 2]>(x: T) { return x[Symbol.iterator]; }
t[Symbol.iterator]; e[Symbol.iterator]; o[Symbol.iterator]; r[Symbol.iterator]; n[Symbol.iterator]; c[Symbol.iterator]; t[Symbol.iterator](); t[Symbol.asyncIterator]; f;`,
			),
		).toEqual([
			"() => ArrayIterator<1 | 2>",
			"() => ArrayIterator<string>",
			"() => ArrayIterator<1 | 2 | undefined>",
			"() => ArrayIterator<1 | string>",
			"() => ArrayIterator<never>",
			'() => ArrayIterator<1 | "a">',
			"ArrayIterator<1 | 2>",
			"unknown",
			"(T) => () => ArrayIterator<1 | 2>",
		]);
	});

	it("is what any constituent of an intersection has, and all of them at once", () => {
		expect(
			statements(
				`interface A { [Symbol.iterator](): Iterator<1>; a: 1 } interface B { b: 2 } interface C { [Symbol.iterator](): Iterator<2> }
declare const ab: A & B; declare const ac: A & C; declare const sa: string[] & B; declare const sb: string & B; declare const ma: Map<string, 1> & A;
ab[Symbol.iterator]; ac[Symbol.iterator]; sa[Symbol.iterator]; sb[Symbol.iterator]; ma[Symbol.iterator];`,
			),
		).toEqual([
			"() => Iterator<1>",
			"(() => Iterator<1>) & (() => Iterator<2>)",
			"() => ArrayIterator<string>",
			"() => StringIterator<string>",
			"(() => MapIterator<[string, 1]>) & (() => Iterator<1>)",
		]);
	});

	it("is not claimed for an intersection with a constituent that may have the member unseen", () => {
		// No constituent has it; an index signature, a call signature, a
		// computed key, and a base of another file may each be where it is.
		expect(
			statements(
				`interface A { [Symbol.iterator](): Iterator<1> } interface B { b: 2 } interface Ix { [key: string]: 1 } interface Fn { (): void }
declare const k: string; const lit = { [k]: 1 }; interface Ext extends Iterable<1> {} interface Far extends Missing {}
declare const none: B & { c: 3 }; declare const ix: A & Ix; declare const fn: A & Fn; declare const li: A & typeof lit; declare const far: A & Far;
none[Symbol.iterator]; ix[Symbol.iterator]; fn[Symbol.iterator]; li[Symbol.iterator]; far[Symbol.iterator];`,
			),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown"]);
	});

	it("is a member an object literal writes", () => {
		expect(
			statements(
				`const o = { [Symbol.iterator]() { return [1][Symbol.iterator](); }, a: 1, [Symbol.toStringTag]: "x", get [Symbol.toPrimitive]() { return 1; } };
const q = { [Symbol.iterator]: 1 as const, [Symbol.iterator]: 2 as const }; const c = { [Symbol.toStringTag]: "x", [Symbol.match]: [1] } as const;
const acc = { get [Symbol.toStringTag]() { return "g"; }, set [Symbol.toStringTag](value: string) {} };
o[Symbol.iterator]; o[Symbol.toStringTag]; o[Symbol.toPrimitive]; q[Symbol.iterator]; c[Symbol.toStringTag]; c[Symbol.match]; acc[Symbol.toStringTag]; o[Symbol.asyncIterator];`,
			),
		).toEqual([
			"() => ArrayIterator<number>",
			"string",
			"number",
			"2",
			'"x"',
			"readonly [1]",
			"string",
			"unknown",
		]);
	});

	it("is not claimed for an object literal's member under any other key, or for a spread", () => {
		expect(
			statements(
				`declare const key: string; declare function Symbol(): { iterator: "i" };
const o = { [key]: 1, [Symbol.iterator]: 2 }; const base = { [key]: 1 }; const p = { ...base };
o[Symbol.iterator]; p[Symbol.iterator];`,
			),
		).toEqual(["unknown", "unknown"]);
	});

	it("is read off the library's record for an array, a primitive, and a library type", () => {
		expect(
			statements(
				`${DECLARED}declare const ro: readonly number[]; declare const set: Set<boolean>; declare const d: Date; declare const r: RegExp; declare const y: symbol;
arr[Symbol.iterator]; ro[Symbol.iterator]; [1, 2][Symbol.iterator]; m[Symbol.iterator]; set[Symbol.iterator]; m[Symbol.toStringTag];
"s"[Symbol.iterator]; y[Symbol.toPrimitive]; d[Symbol.toPrimitive]; r[Symbol.match]; arr[Symbol.iterator]();`,
			),
		).toEqual([
			"() => ArrayIterator<string>",
			"() => ArrayIterator<number>",
			"() => ArrayIterator<number>",
			"() => MapIterator<[string, number]>",
			"() => SetIterator<boolean>",
			"string",
			"() => StringIterator<string>",
			"(string) => symbol",
			'{ ("default"): string; ("string"): string; ("number"): number; (string): string | number; }',
			"(string) => RegExpMatchArray | null",
			"ArrayIterator<string>",
		]);
	});

	it("is read through a base, a constraint, and every constituent of a union", () => {
		expect(
			statements(
				`class Mine extends Map<string, number> { extra = 1 } interface It extends Iterable<string> { a: 1 } class Arr extends Array<number> {}
declare const mine: Mine; declare const it: It; declare const list: Arr; declare const u: string[] | Set<string>; declare const w: string | string[]; declare const v: string | number;
function f<T extends string[]>(x: T) { return x[Symbol.iterator]; } function h<K, V>(x: Map<K, V>) { return x[Symbol.iterator]; }
mine[Symbol.iterator]; it[Symbol.iterator]; list[Symbol.iterator]; u[Symbol.iterator]; w[Symbol.iterator]; v[Symbol.iterator]; f; h;`,
			),
		).toEqual([
			"() => MapIterator<[string, number]>",
			"() => Iterator<string, any, any>",
			"() => ArrayIterator<number>",
			"(() => ArrayIterator<string>) | (() => SetIterator<string>)",
			"(() => StringIterator<string>) | (() => ArrayIterator<string>)",
			"unknown",
			"(T) => () => ArrayIterator<string>",
			"(Map<K, V>) => () => MapIterator<[K, V]>",
		]);
	});

	it("is not read off a global the file itself adds to", () => {
		// At the top of a script the declaration is the global's.
		expect(
			statements(
				`interface Array<T> { [Symbol.iterator](): 1 } interface String { extra: 1 }
declare const a: string[]; declare const m: Map<string, 1>; a[Symbol.iterator]; "s"[Symbol.iterator]; m[Symbol.iterator];`,
			),
		).toEqual(["unknown", "unknown", "() => MapIterator<[string, 1]>"]);

		expect(
			statements(
				`export {};
declare global { interface Array<T> { extra: 1 } interface Map<K, V> { [Symbol.iterator](): 1 } }
declare const a: string[]; declare const m: Map<string, 1>; declare const s: Set<1>; a[Symbol.iterator]; m[Symbol.iterator]; s[Symbol.iterator];`,
			),
		).toEqual(["unknown", "unknown", "() => SetIterator<1>"]);
	});

	it("is not claimed for a number, a bare type parameter, or an import", () => {
		expect(
			statements(
				`import { Far } from "./far"; declare const far: Far; declare const n: number; declare const nothing: null;
function bare<T>(value: T) { return value[Symbol.iterator]; }
n[Symbol.iterator]; far[Symbol.iterator]; bare(1); nothing?.[Symbol.iterator];`,
			),
		).toEqual(["unknown", "unknown", "unknown", "unknown"]);
	});

	it("is not an array's element, under any symbol", () => {
		expect(
			statements(
				`${DECLARED}arr[key]; arr[sym]; listed[key]; lit[sym]; arr[0];`,
			),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "string"]);
	});

	it("is not read under a Symbol the file declares", () => {
		expect(
			statements(
				`const Symbol = { iterator: "x" } as const; declare const listed: { x: 2 };
listed[Symbol.iterator];`,
			),
		).toEqual(["2"]);
	});
});
