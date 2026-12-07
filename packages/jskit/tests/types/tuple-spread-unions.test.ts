/**
 * @fileoverview A tuple that spreads a union of tuples: `[1, ...U]`, for
 * a `type U = [2] | [3, 4]`, is `[1, 2] | [1, 3, 4]`, a tuple for each
 * the union holds, and the tuples it is left as written for. And a
 * tuple that spreads `typeof` a constant written as a tuple of
 * literals, `[0, ...typeof t]` for a `const t = [1, 2] as const`.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";

/**
 * The type of every expression statement of a program.
 * @param code The program's text.
 * @returns Each statement's type, as the queries print it.
 */
function statements(code: string): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "module" }));
	const queries = new Types(types, parsed);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
		}
	}

	return found;
}

describe("a tuple that spreads typeof a constant", () => {
	it("is the constant's elements, for a tuple of literals", () => {
		expect(
			statements(`const t = [1, 2] as const;
const s = ["a", true, null, 0] as const;
declare const a: [0, ...typeof t];
declare const b: [...typeof t, 0];
declare const c: [...typeof t, ...typeof t];
declare const d: [...typeof t];
declare const e: readonly [...typeof t];
declare const f: [0, ...typeof s];
a; a[0]; a[1]; a[2]; a.length; b; b[2]; c; c.length; d; d[0]; e;
f; f[1]; f[3];`),
		).toEqual([
			"[0, 1, 2]",
			"0",
			"1",
			"2",
			"3",
			"[1, 2, 0]",
			"0",
			"[1, 2, 1, 2]",
			"4",
			"[1, 2]",
			"1",
			"readonly [1, 2]",
			'[0, "a", true, null, 0]',
			'"a"',
			"null",
		]);
	});

	it("is read for a constant declared later, or in the scope around", () => {
		expect(
			statements(`type U = [...typeof t, ...typeof later];
const t = [1, 2] as const;
const later = ["z"] as const;
function g() { const t = ["in"] as const; let x!: [0, ...typeof t]; return x; }
declare const u: U;
u[2]; u.length; g(); t.length; t[0]; [...t];`),
		).toEqual(['"z"', "3", '[0, "in"]', "2", "1", "(1 | 2)[]"]);
	});

	it("is left as written where the constant may be narrowed", () => {
		// A query has the type the name is narrowed to where it stands.
		expect(
			statements(`const t = [1, 2] as const;
class X { x = 1 }
declare function isX(v: unknown): v is X;
declare function inside(): [0, ...typeof t];
if (isX(t)) { inside(); }
const u = [3, 4] as const;
const w = u;
declare const b: [0, ...typeof u];
const y = [6] as const;
for (const item of y) { item; }
declare const d: [0, ...typeof y];
b; d;`),
		).toEqual(["[0, ...typeof u]", "[0, ...typeof y]"]);
	});

	it("is left as written for any other constant", () => {
		expect(
			statements(`const big = [1.5, 0x10, 1n, -1] as const;
const nested = [[1], 2] as const;
const plain = [1, 2];
let mut = [1, 2] as const;
const annotated: readonly [1, 2] = [1, 2] as const;
const empty = [] as const;
const obj = { t: [1, 2] } as const;
const spread = [...plain, 1] as const;
declare const a: [0, ...typeof big];
declare const b: [0, ...typeof nested];
declare const c: [0, ...typeof plain];
declare const d: [0, ...typeof mut];
declare const e: [0, ...typeof annotated];
declare const f: [0, ...typeof empty];
declare const g: [0, ...typeof obj.t];
declare const h: [0, ...typeof spread];
function p(t: string[]) { let x!: [0, ...typeof t]; return x; }
a; b; c; d; e; f; g; h; p([]);`),
		).toEqual([
			"[0, ...typeof big]",
			"[0, ...typeof nested]",
			"[0, ...typeof plain]",
			"[0, ...typeof mut]",
			"[0, ...typeof annotated]",
			"[0, ...typeof empty]",
			"[0, ...typeof obj.t]",
			"[0, ...typeof spread]",
			"[0, ...typeof t]",
		]);
	});
});

describe("a tuple that spreads a union of tuples", () => {
	it("is a tuple for each tuple of the union", () => {
		expect(
			statements(`type U = [2] | [3, 4];
declare const a: [1, ...U];
declare const b: [...U, 1];
declare const e: [0, ...([2] | [3, 4])];
a; a.length; a[0]; a[1]; b; b.length; b[0]; e; e.length;`),
		).toEqual([
			"[1, 2] | [1, 3, 4]",
			"2 | 3",
			"1",
			"2 | 3",
			"[2, 1] | [3, 4, 1]",
			"2 | 3",
			"2 | 3",
			"[0, 2] | [0, 3, 4]",
			"2 | 3",
		]);
	});

	it("reads an array of the union as a rest of it", () => {
		expect(
			statements(`type U = [2, 3] | boolean[];
declare const a: [1, ...([2] | string[])];
declare const b: [0, ...U];
declare const c: readonly [1, ...([4] | Date[])];
declare const d: [1, ...([5] | readonly bigint[])];
declare const e: [1, ...([6] | Array<symbol>)];
declare const f: [1, ...(RegExp[] | Error[])];
a; a[0]; a[1]; a.length; b; b[1]; c; d; e; f; f[1];`),
		).toEqual([
			"[1, 2] | [1, ...string[]]",
			"1",
			"string | 2",
			"number",
			"[0, 2, 3] | [0, ...boolean[]]",
			"boolean | 2",
			"readonly [1, 4] | readonly [1, ...Date[]]",
			"[1, 5] | [1, ...bigint[]]",
			"[1, 6] | [1, ...symbol[]]",
			"[1, ...RegExp[]] | [1, ...Error[]]",
			"RegExp | Error",
		]);
	});

	it("spreads an interface that extends an array as the array", () => {
		expect(
			statements(`interface Strs extends Array<string> {}
declare const a: [1, ...([2] | Strs)];
a; a.length; a[0]; a[1];`),
		).toEqual(["[1, 2] | [1, ...string[]]", "number", "1", "string | 2"]);
	});

	it("leaves a union that holds anything else as it is written", () => {
		expect(
			statements(`interface Strs extends Array<string> { [n: number]: "a" }
declare const a: [1, ...([2] | Strs)];
a; a.length; a[0]; a[1];`),
		).toEqual(["[1, ...[2] | Strs]", "unknown", "1", "unknown"]);
	});

	it("spreads an array behind a name as the array", () => {
		expect(
			statements(`type A = string[];
type AA = A;
type R = readonly number[];
type G<T> = T[];
declare const a: [1, ...([2] | A)];
declare const b: [1, ...([2] | AA)];
declare const c: [1, ...([2] | R)];
declare const d: [1, ...([2] | G<boolean>)];
a; b; c; d; a[1]; c[1]; d[1]; a.length;`),
		).toEqual([
			"[1, 2] | [1, ...string[]]",
			"[1, 2] | [1, ...string[]]",
			"[1, 2] | [1, ...number[]]",
			"[1, 2] | [1, ...boolean[]]",
			"string | 2",
			"number",
			"boolean | 2",
			"number",
		]);

		// Alone, too, and before the name is declared.
		expect(
			statements(`declare const a: [1, ...A];
type A = string[];
type R = readonly number[];
type G<T> = T[];
declare const b: [1, ...R];
declare const c: [1, ...G<boolean>];
declare const d: [...A];
declare const e: [...A, 1];
declare const f: [...R];
declare const g: readonly [...A];
declare const h: [1, ...readonly number[]];
a; b; c; d; e; f; g; h; a[1]; b[1]; c[1]; e[0]; a.length;`),
		).toEqual([
			"[1, ...string[]]",
			"[1, ...number[]]",
			"[1, ...boolean[]]",
			"string[]",
			"[...string[], 1]",
			"number[]",
			"readonly string[]",
			"[1, ...number[]]",
			"string",
			"number",
			"boolean",
			"string | 1",
			"number",
		]);
	});

	it("spreads a union with an array in it before a fixed element", () => {
		expect(
			statements(`declare const a: [...([2] | string[]), 1];
declare const b: [0, ...([2] | string[]), 1, 3];
declare const c: [...([2] | [3, ...number[]]), 1];
declare const d: [...([2] | string[]), ...([3] | [4])];
a; b; c; d; a[1]; b[2]; c[0]; a.length;`),
		).toEqual([
			"[2, 1] | [...string[], 1]",
			"[0, 2, 1, 3] | [0, ...string[], 1, 3]",
			"[2, 1] | [3, ...number[], 1]",
			"[2, 3] | [2, 4] | [...string[], 3] | [...string[], 4]",
			"string | 1",
			"string | 1 | 3",
			"2 | 3",
			"number",
		]);

		// An optional element on either side of the rest is laid out again.
		expect(
			statements(`declare const a: [...([2?] | string[]), 1];
declare const b: [...([2] | string[]), 1?];
a; b; a.length; b.length;`),
		).toEqual([
			"[...[2?] | string[], 1]",
			"[...[2] | string[], 1?]",
			"unknown",
			"unknown",
		]);
	});

	it("has a length only where what it spreads is read", () => {
		expect(
			statements(`type O = [2?];
type Wrap<T extends unknown[]> = [0, ...T];
class C<T extends unknown[]> { x!: [0, ...T]; }
declare const a: [...[2?], 1];
declare const b: [...O, 1];
declare const c: [1?, ...[2]];
declare const d: Wrap<[1, 2]>;
declare const e: [1, ...[2, 3], ...[4]];
declare const f: [1, ...string[]];
function g<T extends unknown[]>(x: [0, ...T]) { return x.length; }
a.length; b.length; c.length; d.length; new C<[1, 2]>().x.length; e.length; f.length;`),
		).toEqual(["unknown", "unknown", "unknown", "3", "3", "4", "number"]);
	});

	it("turns the first union slowest where two are spread", () => {
		expect(
			statements(`type U = [2] | [3, 4];
type V = [5] | [6];
declare const d: [...U, ...V];
d; d.length;`),
		).toEqual(["[2, 5] | [2, 6] | [3, 4, 5] | [3, 4, 6]", "2 | 3"]);
	});

	it("holds a tuple two choices make once", () => {
		expect(
			statements(`type U = [1] | [1, 1];
declare const d: [...U, ...U];
d; d.length;`),
		).toEqual(["[1, 1] | [1, 1, 1] | [1, 1, 1, 1]", "2 | 3 | 4"]);
	});

	it("reads a name declared after it, a name for a name, and readonly", () => {
		expect(
			statements(`declare const a: [1, ...Later];
type Later = Inner | [9];
type Inner = [2] | readonly [3, 4];
declare const r: readonly [1, ...Later];
a; r; r.length;`),
		).toEqual([
			"[1, 2] | [1, 3, 4] | [1, 9]",
			"readonly [1, 2] | readonly [1, 3, 4] | readonly [1, 9]",
			"2 | 3",
		]);
	});

	it("keeps the markers of the tuples it spreads", () => {
		expect(
			statements(`type U = [2?] | [3, ...string[]];
declare const a: [1, ...U];
a; a.length;`),
		).toEqual(["[1, 2?] | [1, 3, ...string[]]", "number"]);
	});

	it("is the tuple a rest parameter is typed as", () => {
		expect(
			statements(`type U = [2] | [3, 4];
function h(...args: [1, ...U]) { return args; }
h(1, 2);`),
		).toEqual(["[1, 2] | [1, 3, 4]"]);
	});

	it("is left as written where a constituent is no tuple or array", () => {
		expect(
			statements(`type W = [2] | Arr;
interface Arr extends Array<number> { [n: number]: 1 }
declare const f: [1, ...W];
declare const g: [1, ...([2] | Arr)];
f; f.length; g;`),
		).toEqual(["[1, ...W]", "unknown", "[1, ...[2] | Arr]"]);
	});

	it("is left as written where one tuple would be laid out again", () => {
		expect(
			statements(`type U = [2] | [3?];
declare const a: [...U, 1];
a; a.length;`),
		).toEqual(["[...U, 1]", "unknown"]);
	});

	it("is left as written where there are too many tuples", () => {
		expect(
			statements(`type U = [1] | [2] | [3] | [4] | [5];
declare const a: [...U, ...U];
declare const b: [...U, 0, ...U];
a.length; b.length; b;`),
		).toEqual(["unknown", "unknown", "[...U, 0, ...U]"]);
	});
});

describe("a position past the end of a tuple in a union", () => {
	it("is not read as an element of the tuple", () => {
		expect(
			statements(`declare const u: [2] | [3, 4];
u[0]; u[1]; u.length;`),
		).toEqual(["2 | 3", "unknown", "1 | 2"]);
	});
});
