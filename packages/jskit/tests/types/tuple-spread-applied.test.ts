/**
 * @fileoverview A tuple whose rest element spreads what only its use
 * settles: the type parameter of a generic alias, `Wrap<[1, 2]>` for a
 * `type Wrap<T extends unknown[]> = [0, ...T]`, which is `[0, 1, 2]`;
 * and an interface or a class that extends an array, `[0, ...Strs]` for
 * an `interface Strs extends Array<string> {}`, which is
 * `[0, ...string[]]`.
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

describe("a tuple that spreads a generic alias's parameter", () => {
	it("is the elements of the tuple the argument is", () => {
		expect(
			statements(`type Wrap<T extends readonly unknown[]> = [0, ...T];
type Pre<T extends unknown[]> = [...T, 0];
type Mid<T extends unknown[], U extends unknown[]> = [...T, 0, ...U];
type Two = [1, 2];
declare const a: Wrap<[1, 2]>;
declare const b: Wrap<Two>;
declare const c: Wrap<readonly [1, 2]>;
declare const e: Wrap<Wrap<[5]>>;
declare const f: Wrap<[]>;
declare const g: Pre<[1, 2]>;
declare const h: Mid<[1], [2, 3]>;
a[1]; a[2]; a.length; b[2]; b.length; c[1]; c.length; e[1]; e[2]; e.length;
f.length; g[2]; g.length; h[1]; h[3]; h.length;`),
		).toEqual([
			"1",
			"2",
			"3",
			"2",
			"3",
			"1",
			"3",
			"0",
			"5",
			"3",
			"1",
			"0",
			"3",
			"0",
			"3",
			"4",
		]);
	});

	it("keeps a rest element the argument has, and an array's", () => {
		expect(
			statements(`type Wrap<T extends unknown[]> = [0, ...T];
type Pre<T extends unknown[]> = [...T, 0];
declare const d: Wrap<[1, ...string[]]>;
declare const i: Wrap<string[]>;
declare const j: Pre<string[]>;
d[1]; d[2]; d.length; i[1]; i.length; i.slice(0); j[0]; j.length;`),
		).toEqual([
			"1",
			"string",
			"number",
			"string",
			"number",
			"(string | 0)[]",
			"string | 0",
			"number",
		]);
	});

	it("is read by position where it is destructured", () => {
		expect(
			statements(`type Wrap<T extends unknown[]> = [0, ...T];
declare const a: Wrap<[1, 2]>;
const [x0, x1, x2] = a;
x0; x1; x2;`),
		).toEqual(["0", "1", "2"]);
	});

	it("is laid out for a member of a class or an interface", () => {
		expect(
			statements(`class C<T extends unknown[]> { m!: [0, ...T]; f(): [...T, 0] { throw 0; } }
interface I<T extends unknown[]> { m: [0, ...T] }
declare const c: C<[1, 2]>;
declare const i: I<["a"]>;
declare const s: C<string[]>;
c.m; c.m[1]; c.m.length; c.f(); c.f()[2]; c.f().length; i.m; i.m[1]; i.m.length;
s.m; s.m[1]; s.m.length;`),
		).toEqual([
			"[0, 1, 2]",
			"1",
			"3",
			"[1, 2, 0]",
			"0",
			"3",
			'[0, "a"]',
			'"a"',
			"2",
			"[0, ...string[]]",
			"string",
			"number",
		]);
	});

	it("claims nothing where the checker lays the tuple out again", () => {
		expect(
			statements(`type Wrap<T extends unknown[]> = [0, ...T];
type Opt<T extends unknown[]> = [0?, ...T];
type Twice<T extends unknown[]> = [...T, ...T];
declare const a: Wrap<[1] | [2, 3?]>;
declare const b: Wrap<[1?]>;
declare const c: Opt<[1]>;
declare const d: Twice<[1, ...string[]]>;
declare const e: Wrap<[1] | readonly string[]>;
a[1]; a.length; b[1]; b.length; c[1]; c.length; d[1]; d.length; e[1]; e.length; a[0]; c[0];`),
		).toEqual([
			"1 | 2",
			"2 | 3",
			"1 | undefined",
			"1 | 2",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"0",
			"0 | undefined",
		]);

		// An element that has to be there after one that may be left out.
		expect(
			statements(`type Mid<T extends unknown[]> = [0, ...T, 9];
type Two<T extends unknown[], U extends unknown[]> = [...T, ...U];
declare const a: Mid<[1, 2?]>;
declare const b: Two<[1, 2?], [3]>;
a[1]; a.length; b[1]; b.length;`),
		).toEqual(["unknown", "unknown", "unknown", "unknown"]);
	});

	it("keeps an element the argument may leave out as one", () => {
		expect(
			statements(`type Wrap<T extends unknown[]> = [0, ...T];
type Two<T extends unknown[], U extends unknown[]> = [...T, ...U];
type Tail<T extends unknown[]> = [0, ...T, 9?];
declare const a: Wrap<[1, 2?]>;
declare const b: Two<[1, 2?], [3?]>;
declare const c: Tail<[1, 2?]>;
declare const d: Wrap<[1?, ...string[]]>;
declare const e: Wrap<[4] | [3, 2?]>;
declare const f: Wrap<Wrap<[1?]>>;
a; a.length; a[1]; a[2]; b.length; b[2]; c.length; c[3]; d; d.length; d[1]; d[2]; e.length; f; f.length;
const [x, y, z] = a; z;`),
		).toEqual([
			"Wrap<[1, 2?]>",
			"2 | 3",
			"1",
			"2 | undefined",
			"1 | 2 | 3",
			"3 | undefined",
			"2 | 3 | 4",
			"9 | undefined",
			"Wrap<[1?, ...string[]]>",
			"number",
			"1 | undefined",
			"string",
			"2 | 3",
			"Wrap<Wrap<[1?]>>",
			"2 | 3",
			"2 | undefined",
		]);

		// A member read through the arguments of its class or interface.
		expect(
			statements(`interface Box<T extends unknown[]> { all: [0, ...T] }
class K<T extends unknown[]> { all!: [0, ...T]; }
declare const b: Box<[1, 2?]>;
declare const k: K<[1?] | [2, 3?]>;
b.all; b.all.length; b.all[2]; k.all.length; k.all[1];`),
		).toEqual([
			"[0, 1, 2?]",
			"2 | 3",
			"2 | undefined",
			"1 | 2 | 3",
			"1 | 2 | undefined",
		]);
	});

	it("spreads an array of the union beside the tuples", () => {
		expect(
			statements(`type Wrap<T extends unknown[]> = [0, ...T];
type Mid<T extends unknown[]> = [...T, 9];
type Strs = string[];
declare const a: Wrap<[1] | string[]>;
declare const b: Wrap<string[] | number[]>;
declare const c: Wrap<[1] | Strs>;
declare const d: Mid<[1] | string[]>;
declare const e: Wrap<[1] | [2, 3] | boolean[]>;
declare const f: Wrap<[1?] | string[]>;
a[1]; a.length; a[0]; b[1]; b.length; c[1]; d[0]; e[1]; e.length; f[1];`),
		).toEqual([
			"string | 1",
			"number",
			"0",
			"string | number",
			"number",
			"string | 1",
			"string | 1 | 9",
			"boolean | 1 | 2",
			"number",
			"string | 1 | undefined",
		]);

		// Not a read-only array, which makes the whole tuple one, and
		// not an index one of the tuples does not reach.
		expect(
			statements(`type Wrap<T extends readonly unknown[]> = [0, ...T];
declare const a: Wrap<[1] | readonly string[]>;
declare const b: Wrap<[1] | string[]>;
a[1]; a.length; b[2];`),
		).toEqual(["unknown", "unknown", "unknown"]);
	});

	it("makes a tuple of each where the argument is a union of tuples", () => {
		expect(
			statements(`type Wrap<T extends unknown[]> = [0, ...T];
declare const a: Wrap<[1] | [2, 3]>;
declare const b: Wrap<[1] | [2] | [3, 4]>;
declare const c: Wrap<[1] | [1]>;
declare const d: Wrap<[] | [1]>;
declare const e: Wrap<readonly [1] | [2, 3]>;
declare const f: Wrap<[1, ...string[]] | [2]>;
a[0]; a[1]; a.length; b[1]; b.length; c[1]; c.length; d.length; e[1]; e.length; f[1]; f.length;
const [x, y] = b; x; y;`),
		).toEqual([
			"0",
			"1 | 2",
			"2 | 3",
			"1 | 2 | 3",
			"2 | 3",
			"1",
			"2",
			"1 | 2",
			"1 | 2",
			"2 | 3",
			"1 | 2",
			"number",
			"0",
			"1 | 2 | 3",
		]);

		// Behind a name, through another alias, and spread twice.
		expect(
			statements(`type Wrap<T extends unknown[]> = [0, ...T];
type Twice<T extends unknown[]> = [...T, ...T];
type Join<T extends unknown[], U extends unknown[]> = [...T, ...U];
type P = [1] | [2, 3];
declare const a: Wrap<P>;
declare const b: Wrap<Wrap<[1] | [2, 3]>>;
declare const c: Twice<[1] | [2, 3]>;
declare const d: Join<[1] | [2], [3] | [4, 5]>;
a[1]; a.length; b[1]; b[2]; b.length; c.length; c[0]; d[0]; d.length;`),
		).toEqual([
			"1 | 2",
			"2 | 3",
			"0",
			"1 | 2",
			"3 | 4",
			"2 | 3 | 4",
			"1 | 2",
			"1 | 2",
			"2 | 3",
		]);

		// A member read through the arguments of its class or interface.
		expect(
			statements(`class Box<T extends unknown[]> { v!: [0, ...T]; m(): [...T, 9] { return null!; } }
interface Pair<T extends unknown[]> { p: readonly [...T, ...T] }
declare const b: Box<[1] | [2, 3]>;
declare const i: Pair<[1] | [2, 3]>;
b.v[1]; b.v.length; b.m()[0]; b.m().length; i.p.length; i.p[0];`),
		).toEqual(["1 | 2", "2 | 3", "1 | 2", "2 | 3", "2 | 3 | 4", "1 | 2"]);
	});
});

describe("a tuple that spreads an interface that extends an array", () => {
	it("follows the array through the interfaces between", () => {
		expect(
			statements(`interface Strs extends Array<string> {}
interface Sub extends Strs {}
interface Deep extends Sub { extra: 1 }
interface Ro extends ReadonlyArray<number> {}
interface RoSub extends Ro {}
declare const a: [0, ...Sub];
declare const b: [0, ...Deep];
declare const c: [0, ...RoSub];
a; a[1]; a.length; b; b[1]; c; c[1];`),
		).toEqual([
			"[0, ...string[]]",
			"string",
			"number",
			"[0, ...string[]]",
			"string",
			"[0, ...number[]]",
			"number",
		]);

		// Not through one with an index signature, or one declared
		// after the tuple. A base after the first changes nothing.
		expect(
			statements(`interface Strs extends Array<string> {}
interface Ix extends Strs { [n: number]: string }
interface Other { o: 1 }
interface Two extends Strs, Other {}
interface OverIx extends Ix {}
interface OverTwo extends Two {}
interface G<T> extends Array<T> {}
interface OverG extends G<number> {}
declare const a: [0, ...OverIx];
declare const b: [0, ...OverTwo];
declare const c: [0, ...OverG];
declare const d: [0, ...Late];
interface Late extends Strs {}
a[1]; b[1]; c[1]; d[1];`),
		).toEqual(["unknown", "string", "number", "unknown"]);
	});

	it("reads the elements through the type arguments on the way", () => {
		expect(
			statements(`interface G<T> extends Array<T> {}
interface Over extends G<number> {}
interface Pair<A, B> extends Array<A | B> {}
interface PN extends Pair<1, string> {}
interface Deep<T> extends G<T[]> {}
interface DN extends Deep<string> {}
class CA<T> extends Array<T> {}
class CB extends CA<boolean> {}
interface Ro<T> extends ReadonlyArray<T> {}
interface RN extends Ro<2> {}
interface Fixed<T> extends Array<string> {}
interface FN extends Fixed<number> {}
declare const a: [0, ...Over];
declare const b: [0, ...PN];
declare const c: [0, ...DN];
declare const d: [0, ...CB];
declare const e: [0, ...RN];
declare const f: [0, ...FN];
a; a.length; a[1]; b[1]; c; c[1]; d[1]; e[1]; f[1];`),
		).toEqual([
			"[0, ...number[]]",
			"number",
			"number",
			"string | 1",
			"[0, ...string[][]]",
			"string[]",
			"boolean",
			"2",
			"string",
		]);

		// A type parameter left without an argument takes its default.
		expect(
			statements(`interface D<T = string> extends Array<T> {}
interface E<T, U = T> extends Array<U> {}
interface F<T = number, U = T[]> extends ReadonlyArray<U> {}
interface S extends D {}
interface S2 extends E<boolean> {}
class K<T = 1> extends Array<T> {}
interface C<T extends string = "a"> extends Array<T> {}
declare const a: [0, ...D];
declare const b: [0, ...E<number>];
declare const c: [0, ...F];
declare const d: [0, ...S];
declare const e: [0, ...S2];
declare const f: [0, ...D<number>];
declare const g: [0, ...K];
declare const h: [0, ...C];
declare const i: [0, ...E<number, string>];
declare const j: [0, ...F<string>];
a; a[1]; a.length; b; c; c[1]; d; e[1]; f; g[1]; h[1]; i; j;`),
		).toEqual([
			"[0, ...string[]]",
			"string",
			"number",
			"[0, ...number[]]",
			"[0, ...number[][]]",
			"number[]",
			"[0, ...string[]]",
			"boolean",
			"[0, ...number[]]",
			"1",
			'"a"',
			"[0, ...string[]]",
			"[0, ...string[][]]",
		]);

		// Not where a type parameter has neither an argument nor a
		// default, or the one with them has an index signature or a
		// second declaration. A base after the first changes nothing.
		expect(
			statements(`interface G<T> extends Array<T> {}
interface Def<T, U = string> extends Array<T | U> {}
interface DD extends Def {}
interface Idx<T> extends Array<T> { [n: number]: T }
interface IN extends Idx<number> {}
interface Two<T> extends Array<T>, Iterable<T> {}
interface TN extends Two<number> {}
interface G2<T> extends Array<T> {}
interface G2<T> { extra: T }
interface G2N extends G2<number> {}
declare const a: [0, ...DD];
declare const b: [0, ...IN];
declare const c: [0, ...TN];
declare const d: [0, ...Def];
declare const e: [0, ...G2N];
a[1]; b[1]; c[1]; d[1]; e[1];`),
		).toEqual(["unknown", "unknown", "number", "unknown", "unknown"]);
	});

	it("reads them through the arguments the name spread is given", () => {
		expect(
			statements(`interface G<T> extends Array<T> {}
interface H<A, B> extends Array<A | B> {}
interface R<T> extends ReadonlyArray<T> {}
interface Two<T> extends G<T[]> {}
class K<T> extends Array<T> {}
type A<T> = G<T>;
declare const a: [0, ...G<number>];
declare const b: [0, ...H<string, boolean>];
declare const c: [0, ...R<string>];
declare const d: [...G<number>, 1];
declare const e: [0, ...G<number>, 1];
declare const f: [0, ...Two<number>];
declare const g: [0, ...K<boolean>];
declare const h: [0, ...A<string>];
declare const i: [0, ...G<string | number>];
a; a[1]; a.length; b[1]; c[1]; d[0]; e[1]; f; f[1]; g[1]; h[1]; i[1];`),
		).toEqual([
			"[0, ...number[]]",
			"number",
			"number",
			"string | boolean",
			"string",
			"number",
			"number",
			"[0, ...number[][]]",
			"number[]",
			"boolean",
			"string",
			"string | number",
		]);

		// A type parameter in the arguments stays one.
		expect(
			statements(`interface G<T> extends Array<T> {}
type Al<T> = [0, ...G<T>];
declare const al: Al<string>;
al[1]; al.length;`),
		).toEqual(["string", "number"]);

		// Not where the interface has an index signature of its own or
		// is declared after the tuple. A second base changes nothing.
		expect(
			statements(`interface I<T> extends Array<T> { [n: number]: T }
interface W<T> extends Array<T>, Iterable<T> {}
declare const a: [0, ...I<number>];
declare const b: [0, ...W<number>];
declare const c: [0, ...Late<number>];
interface Late<T> extends Array<T> {}
a[1]; b[1]; c[1];`),
		).toEqual(["unknown", "number", "unknown"]);
	});

	it("reads the elements from the first base of several", () => {
		expect(
			statements(`type W<X extends unknown[]> = [0, ...X];
interface Named { name: string; length: string }
interface Ixd { [n: number]: number }
interface Two extends Array<string>, Iterable<string> {}
interface Three extends ReadonlyArray<boolean>, Named, Ixd, Array<number> {}
interface Sub extends Two, Named {}
interface G<T> extends Array<T>, PromiseLike<T> {}
declare const a: W<Two>;
declare const b: [0, ...Two];
declare const c: [0, ...Three];
declare const d: [0, ...Sub];
declare const e: W<G<bigint>>;
a[1]; a.length; b; b[1]; c[1]; d[1]; e[1];`),
		).toEqual([
			"string",
			"number",
			"[0, ...string[]]",
			"string",
			"boolean",
			"string",
			"bigint",
		]);

		// Not where the array comes after another base, which may have
		// the index, or a member the array has, first.
		expect(
			statements(`interface Named { name: string }
interface First extends Iterable<string>, Array<string> {}
interface Local extends Named, Array<string> {}
interface Like extends ArrayLike<string | number>, Array<string> {}
interface Sub extends Named, First {}
declare const a: [0, ...First];
declare const b: [0, ...Local];
declare const c: [0, ...Like];
declare const d: [0, ...Sub];
a[1]; a.length; b[1]; c[1]; d[1];`),
		).toEqual(new Array(5).fill("unknown"));
	});

	it("spreads the array the interface or the class extends", () => {
		expect(
			statements(`interface Strs extends Array<string> {}
interface Nums extends ReadonlyArray<number> { extra: 1 }
class K extends Array<boolean> { more = 1 }
interface Two extends Array<string> { 0: "x" }
declare const a: [0, ...Strs];
declare const b: [0, ...Nums];
declare const c: [0, ...K];
declare const d: [...Strs, 0];
declare const e: [0, ...Two];
declare const f: readonly [0, ...Strs];
a; a[1]; a.length; b; b[1]; c; c[1]; d; d[0]; e; e[1]; f; f[1];`),
		).toEqual([
			"[0, ...string[]]",
			"string",
			"number",
			"[0, ...number[]]",
			"number",
			"[0, ...boolean[]]",
			"boolean",
			"[...string[], 0]",
			"string | 0",
			"[0, ...string[]]",
			"string",
			"readonly [0, ...string[]]",
			"string",
		]);
	});

	it("spreads it where it is the argument of a generic alias", () => {
		expect(
			statements(`type W<X extends readonly unknown[]> = [0, ...X];
type V<Y extends unknown[]> = W<Y>;
type E<X extends unknown[]> = [...X, 1];
interface Strs extends Array<string> {}
interface Ro extends ReadonlyArray<number> {}
interface G<T = boolean> extends Array<T> {}
class K extends Array<bigint> {}
interface H<X extends unknown[]> { m: [0, ...X] }
declare const a: W<Strs>;
declare const b: W<Ro>;
declare const c: W<G<"g">>;
declare const d: W<G>;
declare const e: W<K>;
declare const f: V<Strs>;
declare const g: E<Strs>;
declare const h: H<Strs>;
declare const i: W<Strs | [1]>;
a[0]; a[1]; a.length; b[1]; c[1]; d[1]; e[1]; f[1]; g[0]; h.m; h.m[1]; i[1];`),
		).toEqual([
			"0",
			"string",
			"number",
			"number",
			'"g"',
			"boolean",
			"bigint",
			"string",
			"string | 1",
			"[0, ...string[]]",
			"string",
			"string | 1",
		]);
	});

	it("is left as written for an argument whose elements are read from elsewhere", () => {
		expect(
			statements(`type W<X extends unknown[]> = [0, ...X];
type Twice<X extends unknown[]> = [...X, ...X];
interface Strs extends Array<string> {}
interface Ix extends Array<string> { [n: number]: "a" }
interface M extends Array<string> {}
interface M { extra: 1 }
interface E { e: 1 }
interface Both extends E, Array<string> {}
declare const a: W<Ix>;
declare const b: W<M>;
declare const c: W<Both>;
declare const d: Twice<Strs>;
a[1]; a.length; b[1]; c[1]; d[1];`),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown"]);
	});

	it("is left as written where the elements are read from elsewhere", () => {
		expect(
			statements(`interface Ix extends Array<string> { [n: number]: "a" }
interface M extends Array<string> {}
interface M { extra: 1 }
interface Strs extends Array<string> {}
interface G<T> extends Array<T> {}
interface Sub extends G<string> {}
interface Both extends Array<string>, Strs {}
class KI extends Array<boolean> { [n: number]: true }
class KG<T> extends Array<T> {}
class KM extends Array<boolean> {}
interface KM { extra: 1 }
interface Mine<T> { a: T }
interface Other extends Mine<string> {}
declare const a: [0, ...Ix];
declare const b: [0, ...M];
declare const c: [0, ...Sub];
declare const d: [0, ...G<1>];
declare const e: [0, ...Both];
declare const f: [0, ...KI];
declare const g: [0, ...KG<1>];
declare const h: [0, ...KM];
declare const i: [0, ...Other];
declare const j: [0, ...Late];
interface Late extends Array<string> {}
declare const k: [0, ...G];
a[1]; b[1]; c[1]; d[1]; e[1]; f[1]; g[1]; h[1]; i[1]; j[1]; k[1]; a.length; a;`),
		).toEqual([
			"unknown",
			"unknown",
			"string",
			"1",
			"string",
			"unknown",
			"1",
			...new Array(4).fill("unknown"),
			"unknown",
			"[0, ...Ix]",
		]);
	});
});
