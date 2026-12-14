/**
 * @fileoverview What a class has for being a function: `Sub.name`,
 * `Sub.length`, `Sub.prototype`, `Sub.toString`, and what `Function`
 * inherits from `Object`; the same members of a function the file
 * writes; and the classes and functions they are not answered for.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";

/**
 * The type of every expression statement of a program.
 * @param code The program's text.
 * @returns Each statement's type, as the queries print it.
 */
function statements(code: string): string[] {
	const parsed = parse(code, { source: true, sourceType: "script" });
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "script" }));
	const queries = new Types(types, parsed);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
		}
	}

	return found;
}

describe("a member a class has for being a function", () => {
	it("is Function's name and length", () => {
		expect(
			statements(`class Base { static s = 1; b = 1 }
class Sub extends Base { static t = 2; c = 2 }
abstract class A { abstract m(): void }
declare class D { d: 1 }
const K = class Inner {};
Base.name; Base.length; Sub.name; Sub.length; A.name; D.name; K.name;`),
		).toEqual([
			"string",
			"number",
			"string",
			"number",
			"string",
			"string",
			"string",
		]);
	});

	it("is the class's instances for prototype", () => {
		expect(
			statements(`class Base { static s = 1; b = 1 }
class Sub extends Base { static t = 2; c = 2 }
abstract class A { abstract m(): void }
declare class D { d: 1 }
const K = class Inner {};
class Arr extends Array<number> {}
class I { a = 1 }
interface I { b: 2 }
Base.prototype; Sub.prototype; A.prototype; D.prototype; K.prototype;
Arr.prototype; I.prototype;`),
		).toEqual(["Base", "Sub", "A", "D", "Inner", "Arr", "I"]);
	});

	it("reads on from what it answers", () => {
		expect(
			statements(`class Sub { m() { return 1 } }
const p = Sub.prototype;
const n = Sub.name.length;
p.m(); Sub.prototype.m(); n; Sub.name.toUpperCase();`),
		).toEqual(["number", "number", "number", "string"]);
	});

	it("is a static member of the name where the class or a base has one", () => {
		expect(
			statements(`class A { static length = 'x' as const }
class B extends A {}
class C extends B { static override name = 'c' }
class Own { static length = 5; static name = 'x' }
B.length; C.length; C.name; B.name; Own.length; Own.name;`),
		).toEqual(['"x"', '"x"', "string", "string", "number", "string"]);
	});

	it("is a prototype with any for each type parameter of the class", () => {
		expect(
			statements(`class Box<T> { v!: T; get(): T { return this.v; } }
class Two<A, B> { a!: A; b!: B }
abstract class Abs<T> { abstract m(): T }
class Kid extends Box<string> {}
Box.prototype; Box.prototype.v; Box.prototype.get(); Two.prototype;
Two.prototype.b; Abs.prototype; Kid.prototype; Kid.prototype.v;
Box.name; Box.length;`),
		).toEqual([
			"Box<any>",
			"any",
			"any",
			"Two<any, any>",
			"any",
			"Abs<any>",
			"Kid",
			"string",
			"string",
			"number",
		]);
	});

	it("is not a prototype for a generic class that is not at the top level", () => {
		expect(
			statements(`const E = class<T> { v!: T };
const N = class Named<T> { v!: T };
class Outer<T> { static In = class<U> { u!: U } }
function f<T>() { class L<U> { u!: U; t!: T } return L.prototype; }
namespace Space { export class Held<T> { v!: T } }
E.prototype; N.prototype; Outer.In.prototype; f(); Space.Held.prototype;
Outer.prototype;`),
		).toEqual([
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"Outer<any>",
		]);
	});

	it("is what Function declares for a name no class on the way does", () => {
		expect(
			statements(`class Plain { x = 1 }
class Base { static toString(): 7 { return 7; } }
class Kid extends Base {}
class Grand extends Kid {}
class Gen<T> { v!: T }
class GenKid extends Gen<string> {}
Plain.toString; Plain.toString(); Plain["toString"](); Plain.caller;
Plain.arguments; Kid.toString(); Grand.toString(); Grand.arguments;
GenKid.toString();`),
		).toEqual([
			"() => string",
			"string",
			"string",
			"Function",
			"any",
			"7",
			"7",
			"any",
			"string",
		]);
	});

	it("is not what Function declares where a base is not of the file", () => {
		expect(
			statements(`declare function mix<T>(b: T): T;
class Arr extends Array<number> {}
class M extends mix(Object) {}
class N {}
namespace N { export const toString = 1 }
Arr.toString(); M.toString(); N.toString; Arr.nope;`),
		).toEqual(["unknown", "unknown", "1", "unknown"]);
	});

	it("is not what Function declares where the file adds to Function", () => {
		expect(
			statements(`class C { a = 1 }
interface Function { toString(): 5 }
interface String { charAt(): 5 }
C.toString(); C.toString; "a".charAt(); (1).toFixed();`),
		).toEqual(["unknown", "unknown", "unknown", "string"]);
	});

	it("is not answered where a static member may be under the name", () => {
		expect(
			statements(`declare const k: string;
class O { static [k] = 1 }
class P extends O {}
O.name; O.prototype; O.length; P.name; P.length; P.prototype;`),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown", "P"]);
	});

	it("is not answered where a namespace merges with the class", () => {
		expect(
			statements(`class N {}
namespace N { export const extra = 1 }
N.name; N.prototype; N.length; N.extra;`),
		).toEqual(["unknown", "unknown", "unknown", "1"]);
	});

	it("is not a name or a length where a base is not of the file", () => {
		expect(
			statements(`declare function mix<T>(b: T): T;
declare const Unknown: any;
class Arr extends Array<number> {}
class E extends Error {}
class M extends mix(Object) {}
class U extends Unknown {}
Arr.name; Arr.length; E.name; E.length; M.name; M.prototype; U.name; U.prototype;`),
		).toEqual([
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

	it("is not answered for bind, call, and apply read and not called", () => {
		expect(
			statements(`class Sub {}
function f() {}
Sub.bind; Sub.call; Sub.apply; f.bind; f.call; f.apply; Sub.call(null); Sub.bind(null);`),
		).toEqual([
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

	it("is what the function returns for a call of call or apply", () => {
		expect(
			statements(`function f(a: string): number { return 1; }
function none(): void {}
const arrow = (a: string): boolean => true;
declare const typed: (...a: number[]) => string;
class C { m(a: string): this { return this; } static s(a: number): string { return ""; } }
class Box<T> { v!: T; get(): T { return this.v; } }
const o = { m(a: string) { return 1; } };
declare const b: Box<string>;
function outer<T>(cb: (a: T) => T, x: T) { return cb.call(null, x); }
f.call(null, "a"); f.apply(null, ["a"]); none.call(null); none.apply(null); arrow.call(null, "a");
typed.call(null, 1, 2); C.s.call(null, 1); new C().m.call(new C(), "a"); b.get.call(b); o.m.apply(o, ["a"]);
outer(f as never, 1 as never); f.call(...([null, "a"] as const));`),
		).toEqual([
			"number",
			"number",
			"void",
			"void",
			"boolean",
			"string",
			"string",
			"C",
			"string",
			"number",
			"unknown",
			"number",
		]);
	});

	it("is the function again for bind of the this alone", () => {
		expect(
			statements(`function f(a: string, b?: number): number { return 1; }
class C { m(a: string): this { return this; } }
declare const typed: (...a: number[]) => string;
const bound = f.bind(null);
f.bind(null); bound; bound("a"); f.bind(null)("a", 1); new C().m.bind(new C()); typed.bind(null);
f.bind(null, "a"); f.bind(); f.bind(...[null]); bound.length;`),
		).toEqual([
			"(string, number | undefined) => number",
			"(string, number | undefined) => number",
			"number",
			"number",
			"(string) => C",
			"(number[]) => string",
			"(number | undefined) => number",
			"unknown",
			"unknown",
			"unknown",
		]);
	});

	it("is a function of the parameters left for bind with arguments", () => {
		expect(
			statements(`function g(a: string, b: number, c?: boolean): 1 { return 1; }
function d(a: string, b = 1): 2 { return 2; }
const arrow = (a: string, b: number): 5 => 5;
declare function dec(a: "lit", b: 1 | 2): 6;
class C { m(a: string, b: number): this { return this; } }
const bound = g.bind(null, "a");
g.bind(null, "a"); g.bind(null, "a", 1); g.bind(null, "a", 1, true); bound; bound(1); g.bind(null, "a", 1)();
d.bind(null, "a", 2); arrow.bind(null, "a"); dec.bind(null, "lit"); dec.bind(null, "lit", 1);
new C().m.bind(new C(), "a"); g.bind(null, "a").length;`),
		).toEqual([
			"(number, boolean | undefined) => 1",
			"(boolean | undefined) => 1",
			"() => 1",
			"(number, boolean | undefined) => 1",
			"1",
			"1",
			"() => 2",
			"(number) => 5",
			"(1 | 2) => 6",
			"() => 6",
			"(number) => C",
			"unknown",
		]);

		// Whatever the arguments are: one that does not fit is reported,
		// and its parameter is dropped all the same.
		expect(
			statements(`function g(a: string, b: number): 1 { return 1; }
declare const u: string | number;
g.bind(null, 1); g.bind(null, u); g.bind(null, {});`),
		).toEqual(["(number) => 1", "(number) => 1", "(number) => 1"]);

		// More arguments than parameters drop no more than there are.
		expect(
			statements(`function g(a: string, b: number): 1 { return 1; }
declare function o(a?: string): 2;
g.bind(null, "a", 1, 2); o.bind(null, "a", "b");`),
		).toEqual(["() => 1", "() => 2"]);

		// A spread among the arguments.
		expect(
			statements(`function g(a: string, b: number): 1 { return 1; }
g.bind(null, ...["a"]); g.bind(null, "a", ...[1]);`),
		).toEqual(["unknown", "unknown"]);
	});

	it("leaves a rest parameter as it is for bind with arguments", () => {
		// However many arguments it takes up.
		expect(
			statements(`function r(a: string, ...rest: number[]): 2 { return 2; }
declare const typed: (...a: number[]) => string;
declare function opt(a: string, b?: number, ...rest: boolean[]): 3;
r.bind(null, "a"); r.bind(null, "a", 1); r.bind(null, "a", 1, 2); r.bind(null, "a")(1, 2);
typed.bind(null, 1); opt.bind(null, "a"); opt.bind(null, "a", 1); opt.bind(null, "a", 1, true);`),
		).toEqual([
			"(number[]) => 2",
			"(number[]) => 2",
			"(number[]) => 2",
			"2",
			"(number[]) => string",
			"(number | undefined, boolean[]) => 3",
			"(boolean[]) => 3",
			"(boolean[]) => 3",
		]);

		// A read-only array is written as one that is not.
		expect(
			statements(`declare function q(a: string, ...rest: readonly number[]): 2;
declare function g(...rest: ReadonlyArray<string>): 3;
q.bind(null, "a"); q.bind(null, "a", 1); q.bind(null, "a")(1); g.bind(null, "a"); q.call(null, "a", 1);`),
		).toEqual([
			"(number[]) => 2",
			"(number[]) => 2",
			"2",
			"(string[]) => 3",
			"2",
		]);

		// An array behind a name is written as the array, through any
		// number of names, and left under its name where nothing is bound.
		expect(
			statements(`type Nums = number[]; type Chain = Mid; type Mid = boolean[]; type RO = readonly string[];
declare function z(a: string, ...rest: Nums): 2;
declare function c(a: string, ...rest: Chain): 3;
declare function ro(a: string, ...rest: RO): 4;
z.bind(null, "a"); z.bind(null, "a", 1); z.bind(null); c.bind(null, "a"); ro.bind(null, "a");`),
		).toEqual([
			"(number[]) => 2",
			"(number[]) => 2",
			"(string, Nums) => 2",
			"(boolean[]) => 3",
			"(string[]) => 4",
		]);

		// A name with type arguments or for an interface is not read
		// through.
		expect(
			statements(`type G<T> = T[]; interface Arr extends Array<number> {}
declare function g(a: string, ...rest: G<number>): 5;
declare function i(a: string, ...rest: Arr): 6;
g.bind(null, "a"); i.bind(null, "a");`),
		).toEqual(["unknown", "unknown"]);
	});

	it("writes out a read-only tuple as one that is not", () => {
		expect(
			statements(`declare function c(...a: readonly [number, string]): 3;
declare function d(x: boolean, ...a: readonly [number, string?]): 4;
declare function e(...a: readonly [number, ...string[]]): 5;
declare function g(...a: readonly [number, ...string[], boolean]): 6;
declare function r(x: boolean, ...a: readonly [number, ...string[], boolean]): 6;
type RT = readonly [number, string];
declare function h(...a: RT): 7;
c.bind(null, 1); c.bind(null, 1, "s"); d.bind(null, true); d.bind(null, true, 1);
e.bind(null, 1); e.bind(null, 1, "s"); g.bind(null, 1); g.bind(null, 1, "s");
r.bind(null, true); h.bind(null, 1);`),
		).toEqual([
			"(string) => 3",
			"() => 3",
			"(number, string | undefined) => 4",
			"(string | undefined) => 4",
			"(string[]) => 5",
			"(string[]) => 5",
			"([...string[], boolean]) => 6",
			"((string | boolean)[]) => 6",
			"([number, ...string[], boolean]) => 6",
			"(string) => 7",
		]);

		// One that binds the this alone is the function as it is.
		expect(
			statements(`declare function c(...a: readonly [number, string]): 3;
c.bind(null);`),
		).toEqual(["(readonly [number, string]) => 3"]);
	});

	it("produces a boolean for a type predicate that is called, applied or bound with arguments", () => {
		// What it asserts is no part of what the call produces.
		expect(
			statements(`function pred(x: unknown): x is string { return true; }
declare function p2(a: number, b: unknown): b is string;
const arrow = (x: unknown): x is number => true;
class K { is(x: unknown): x is 1 { return true; } isThis(): this is K { return true; } }
declare const k: K;
pred.call(null, 1); pred.apply(null, [1]); pred.bind(null, 1); pred.bind(null, 1)(); p2.bind(null, 1);
arrow.call(null, 1); k.is.call(k, 1); k.isThis.call(k);`),
		).toEqual([
			"boolean",
			"boolean",
			"() => boolean",
			"boolean",
			"(unknown) => boolean",
			"boolean",
			"boolean",
			"boolean",
		]);

		// One that asserts produces nothing.
		expect(
			statements(`declare function must(x: unknown): asserts x is string;
declare function sure(x: unknown): asserts x;
must.call(null, 1); must.apply(null, [1]); sure.call(null, 1);`),
		).toEqual(["void", "void", "void"]);

		// With a this parameter every use produces the plain value, a
		// bind of the this alone too, which drops the parameter.
		expect(
			statements(`declare function pt(this: unknown, a: unknown): a is string;
declare function as(this: void, x: unknown): asserts x is string;
class P { is(this: P, x: unknown): x is string { return true; } }
declare const p: P;
pt.call(null, 1); pt.apply(null, [1]); pt.bind(null, 1); pt.bind(null); as.call(undefined, 1); as.bind(undefined); p.is.call(p, 1); p.is.bind(p);`),
		).toEqual([
			"boolean",
			"boolean",
			"() => boolean",
			"(unknown) => boolean",
			"void",
			"(unknown) => void",
			"boolean",
			"(unknown) => boolean",
		]);

		// Not as one overload of several, with type parameters, or with
		// no argument to fill the this parameter.
		expect(
			statements(`declare function pt(this: unknown, a: unknown): a is string;
declare function ov(a: string): 1;
declare function ov(a: unknown): a is number;
declare function gp<T>(this: void, x: T): x is T & string;
ov.call(null, 1); gp.call(undefined, 1); gp.bind(undefined); pt.call(); pt.bind();`),
		).toEqual(new Array(5).fill("unknown"));
	});

	it("writes out a rest parameter that is a tuple for bind with arguments", () => {
		// A parameter for each element, and each argument takes one.
		expect(
			statements(`declare function t(a: string, ...rest: [number, boolean]): 2;
t.bind(null, "a"); t.bind(null, "a", 1); t.bind(null, "a", 1, true); t.bind(null, "a")(1, true);`),
		).toEqual(["(number, boolean) => 2", "(boolean) => 2", "() => 2", "2"]);

		// One that may be left out is an optional parameter.
		expect(
			statements(`declare function u(...rest: [a: number, b?: string]): 3;
declare function tr(this: string, a: number, ...rest: [boolean, string?]): 2;
u.bind(null, 1); u.bind(null, 1)(); u.bind(null, 1, "a"); tr.bind("s", 1); tr.bind("s", 1, true);`),
		).toEqual([
			"(string | undefined) => 3",
			"3",
			"() => 3",
			"(boolean, string | undefined) => 2",
			"(string | undefined) => 2",
		]);

		// An optional parameter before the elements has to be given.
		expect(
			statements(`declare function a(x: string, y?: number, ...rest: [boolean, string]): 1;
a.bind(null, "x"); a.bind(null, "x", 1, true); a.bind(null, "x", 1, true, "s");`),
		).toEqual([
			"(number | undefined, boolean, string) => 1",
			"(string) => 1",
			"() => 1",
		]);

		// With no argument bound it is the function again.
		expect(
			statements(`declare function t(a: string, ...rest: [number, boolean]): 2;
t.bind(null);`),
		).toEqual(["(string, [number, boolean]) => 2"]);

		// A tuple behind a name is written out as one written in place.
		expect(
			statements(`type Pair = [number, string]; type Opt = [number, string?];
declare function f(...rest: Pair): 6;
declare function o(x: string, ...rest: Opt): 7;
f.bind(null, 1); f.bind(null); o.bind(null, "a"); o.bind(null, "a", 1);`),
		).toEqual([
			"(string) => 6",
			"(Pair) => 6",
			"(number, string | undefined) => 7",
			"(string | undefined) => 7",
		]);

		// A last element that spreads an array is a rest parameter, which
		// takes every argument past the elements before it.
		expect(
			statements(`declare function e(a: string, ...rest: [number, ...string[]]): 5;
declare function o(...rest: [number, boolean?, ...string[]]): 6;
type Var = [number, ...string[]];
declare function v(...rest: Var): 7;
declare function l(...rest: [...(string | number)[]]): 8;
e.bind(null, "a"); e.bind(null, "a", 1); e.bind(null, "a", 1, "x", "y"); o.bind(null, 1); o.bind(null, 1, true, "s"); v.bind(null); v.bind(null, 1); l.bind(null, 1);
e.bind(null, "a")(1, "x");`),
		).toEqual([
			"(number, string[]) => 5",
			"(string[]) => 5",
			"(string[]) => 5",
			"(boolean | undefined, string[]) => 6",
			"(string[]) => 6",
			"(Var) => 7",
			"(string[]) => 7",
			"((string | number)[]) => 8",
			"5",
		]);

		// A rest element with elements after it leaves one rest
		// parameter, a tuple of what the arguments do not take. An
		// argument past the elements before it takes from the rest,
		// and what is left is an array of all the rest may hold.
		expect(
			statements(`declare function m(...r: [number, ...string[], boolean]): 7;
declare function n(a: string, ...r: [number, ...string[], boolean]): 8;
declare function q(...r: [number, ...string[], boolean, number]): 5;
type R = [number, ...string[], boolean];
declare function al(a: string, ...r: R): 9;
declare function g(a: string, ...r: [number, number, ...string[], boolean]): 4;
declare function lead(...r: [...string[], boolean]): 3;
m.bind(null, 1); n.bind(null, "a"); n.bind(null, "a", 1); q.bind(null, 1); al.bind(null, "a"); al.bind(null, "a", 1); g.bind(null, "a", 1); g.bind(null, "a", 1, 2);
m.bind(null, 1)("a", true); g.bind(null, "a", 1)(2, true);
m.bind(null, 1, "x"); n.bind(null, "a", 1, "x", true); g.bind(null, "a", 1, 2, "s"); lead.bind(null, "s"); lead.bind(null, true);`),
		).toEqual([
			"([...string[], boolean]) => 7",
			"([number, ...string[], boolean]) => 8",
			"([...string[], boolean]) => 8",
			"([...string[], boolean, number]) => 5",
			"([number, ...string[], boolean]) => 9",
			"([...string[], boolean]) => 9",
			"([number, ...string[], boolean]) => 4",
			"([...string[], boolean]) => 4",
			"7",
			"4",
			"((string | boolean)[]) => 7",
			"((string | boolean)[]) => 8",
			"((string | boolean)[]) => 4",
			"((string | boolean)[]) => 3",
			"((string | boolean)[]) => 3",
		]);
		expect(
			statements(`declare function q(...r: [number, ...string[], boolean, number]): 5;
declare function lit(...r: [1, ...("a" | "b")[], 2]): 1;
declare function same(...r: [number, ...string[], "lit"]): 4;
declare function any(...r: [number, ...any[], boolean]): 2;
q.bind(null, 1, "x"); lit.bind(null, 1, "a"); same.bind(null, 1, "x"); any.bind(null, 1, 2);
q.bind(null, 1, "x")(true, 1); lit.bind(null, 1, "a")("b", 2);`),
		).toEqual([
			"((string | number | boolean)[]) => 5",
			'(("a" | "b" | 2)[]) => 1',
			"(string[]) => 4",
			"(any[]) => 2",
			"5",
			"1",
		]);

		// An argument too many and a union of tuples, in place or
		// behind a name.
		expect(
			statements(`declare function a(x: string, ...rest: [boolean]): 1;
declare function b(...rest: [number, ...string[], boolean]): 2;
declare function c(...rest: readonly [number, string]): 3;
declare function k(...rest: readonly [number, string] | readonly [boolean]): 9;
declare function d(...rest: [number, string] | [boolean]): 4;
type Pair = [number, string]; type Lead = [...string[], number]; type U = [1] | [2, 3];
declare function f(...rest: Pair): 6;
declare function v(...rest: Lead): 7;
declare function u(...rest: U): 8;
a.bind(null, "x", true, 5); c.bind(null, 1, "x", 2); d.bind(null, 1); f.bind(null, 1, "x", 2); u.bind(null, 1); k.bind(null, 1); b.bind(null, 1, "x"); v.bind(null, 1);`),
		).toEqual([
			...new Array(6).fill("unknown"),
			"((string | boolean)[]) => 2",
			"((string | number)[]) => 7",
		]);
	});

	it("is the function again for bind of the this alone of a generic function", () => {
		expect(
			statements(`function id<T>(a: T): T { return a; }
const arrow = <T,>(a: T, b: T[]): T[] => b;
declare function gd<T = string>(a?: T): T;
declare function gp<T>(a: unknown): a is T;
function pred(x: unknown): x is string { return true; }
class C<T> { m<U>(a: T, b: U): [T, U] { return [a, b]; } }
declare const c: C<string>;
const bound = id.bind(null);
bound; bound("x"); arrow.bind(null)(1, [2]); gd.bind(null)(); gp.bind(null); pred.bind(null); c.m.bind(c)("a", 1);`),
		).toEqual([
			"(T) => T",
			'"x"',
			"number[]",
			"string",
			"(unknown) => a is T",
			"(unknown) => x is string",
			"[string, number]",
		]);

		// With an argument bound, a call, an apply, or a this parameter.
		expect(
			statements(`function id<T>(a: T): T { return a; }
declare function tg<T>(this: T, a: T): T;
declare function tp(this: unknown, a: unknown): a is string;
function pred(x: unknown): x is string { return true; }
id.bind(null, 1); id.call(null, 1); id.apply(null, [1]); tg.bind(1); tg.call(1, 2); id.bind(null).bind(null);`),
		).toEqual(new Array(6).fill("unknown"));
	});

	it("fills a this parameter with the first argument", () => {
		// It is none of the parameters left, and none a call passes.
		expect(
			statements(`declare function th(this: { x: 1 }, a: number): 1;
function own(this: { n: number }, k: number) { return this.n + k; }
class K { m(this: K, a: number): string { return ""; } static s(this: typeof K, a: 1): 2 { return 2; } }
declare const k: K;
const o = { f(this: { y: 2 }, a: string): 3 { return 3; } };
const fe = function (this: Date, a: number): 5 { return 5; };
th.bind({ x: 1 }); th.bind({ x: 1 }, 1); th.call({ x: 1 }, 1); th.apply({ x: 1 }, [1]); th.bind({ x: 1 })(2);
own.bind({ n: 1 }); own.call({ n: 1 }, 2); k.m.bind(k); k.m.call(k, 1); K.s.bind(K); o.f.bind({ y: 2 }, "a"); fe.bind(new Date()); fe.apply(new Date(), [1]);`),
		).toEqual([
			"(number) => 1",
			"() => 1",
			"1",
			"1",
			"1",
			"(number) => number",
			"number",
			"(number) => string",
			"string",
			"(1) => 2",
			"() => 3",
			"(number) => 5",
			"5",
		]);

		// Whatever the argument is: the checker reports one that does
		// not fit and types the call all the same.
		expect(
			statements(`declare function th(this: { x: 1 }, a: number): 1;
th.bind({ y: 2 }); th.bind(null); th.call(null, 1); th.bind(null, 1);`),
		).toEqual(["(number) => 1", "(number) => 1", "1", "() => 1"]);

		// Not of overloads, and not with no argument for it.
		expect(
			statements(`declare function self(a: string): 1;
declare function self(this: { x: 1 }, a: number): 2;
declare function th(this: { x: 1 }, a: number): 1;
self.call({ x: 1 }, 1); self.bind({ x: 1 }); th.call(); th.bind();`),
		).toEqual(new Array(4).fill("unknown"));
	});

	it("is the function again for bind of the this alone of overloads", () => {
		expect(
			statements(`function over(a: string): 1;
function over(a: number): 2;
function over(a: any): any { return a; }
const bound = over.bind(null);
bound; bound("a"); bound(1); over.bind(null)(1);`),
		).toEqual(["{ (string): 1; (number): 2; }", "1", "2", "2"]);

		// With arguments, it is the last signature's parameters left.
		expect(
			statements(`declare function over(a: string): 1;
declare function over(a: number, b: boolean): 2;
over.bind(null, 1); over.bind(null, "a"); over.bind(null, 1, true);`),
		).toEqual(["(boolean) => 2", "(boolean) => 2", "() => 2"]);

		// A signature that is generic, takes a this, or is a predicate;
		// a function a namespace merges with; and an object's signatures.
		expect(
			statements(`declare function gen(a: string): 1;
declare function gen<T>(a: T[]): T;
declare function self(a: string): 1;
declare function self(this: { x: 1 }, a: number): 2;
declare function first(this: { x: 1 }, a: number): 2;
declare function first(a: string): 1;
declare function pred(a: string): boolean;
declare function pred(a: unknown): a is number;
function merged(a: string): 1;
function merged(a: number): 2;
function merged(a: any): any { return a; }
namespace merged { export const v = 1; }
interface I { m(a: string): 1; m(a: number): 2 }
declare const i: I;
declare const o: { (a: string): 1; (a: number): 2 };
gen.bind(null); self.bind({ x: 1 }); first.bind({ x: 1 }); pred.bind(null);
merged.bind(null); o.bind(null); over.bind(...[null]);
declare function over(a: string): 1;
declare function over(a: number): 2;`),
		).toEqual(new Array(7).fill("unknown"));

		// A method an interface overloads is one all the same.
		expect(
			statements(`interface I { m(a: string): 1; m(a: number): 2 }
declare const i: I;
i.m.bind(i); i.m.bind(i)(1); i.m.bind(i, 1);`),
		).toEqual(["{ (string): 1; (number): 2; }", "2", "() => 2"]);
	});

	it("is what the last signature returns for call and apply of overloads", () => {
		expect(
			statements(`function over(a: string): 1;
function over(a: number): 2;
function over(a: any): any { return a; }
declare function last(a: string): 1;
declare function last(a: number, b: number): 2;
declare function genFirst<T>(a: T[]): T;
declare function genFirst(a: string): 1;
interface I { m(a: string): 1; m(a: number): 2 }
declare const i: I;
over.call(null, "a"); over.call(null, 1); over.apply(null, ["a"]); last.call(null, "a");
genFirst.call(null, [1]); i.m.call(i, "a"); i.m.apply(i, [1]);`),
		).toEqual(["2", "2", "2", "2", "1", "2", "2"]);

		// A last signature that is generic, takes a this, or is a predicate.
		expect(
			statements(`declare function gen(a: string): 1;
declare function gen<T>(a: T[]): T;
declare function self(a: string): 1;
declare function self(this: { x: 1 }, a: number): 2;
declare function pred(a: string): boolean;
declare function pred(a: unknown): a is number;
declare const o: { (a: string): 1; (a: number): 2 };
gen.call(null, "a"); self.call({ x: 1 }, 1); pred.call(null, 1);
o.call(null, 1); gen.bind(null, "a"); pred.bind(null, 1);`),
		).toEqual(new Array(6).fill("unknown"));
	});

	it("is not answered for a function that is more than the one signature", () => {
		expect(
			statements(`function gen<T>(a: T): T { return a; }
function over(a: string): 1;
function over(a: number): 2;
function over(a: any): any { return a; }
function self(this: { x: 1 }, a: string): number { return 1; }
function pred(x: unknown): x is string { return true; }
function own(): number { return 1; }
function merged(): number { return 1; }
namespace merged { export const v = 1; }
type Fn = (a: string) => number;
declare const aliased: Fn;
declare const called: { (a: string): number };
declare const either: (() => 1) | (() => 2);
declare const opt: { m?(): number };
own.call = (): string => "";
gen.call(null, 1); gen.bind(null); over.call(null, "a"); gen.bind(null, 1); self.call({ x: 1 }, "a"); self.bind({ x: 1 });
pred.call(null, 1); pred.bind(null); own.call(null); merged.call(null); aliased.call(null, "a"); called.call(null, "a");
either.call(null); opt.m?.call(opt); f2["call"](null); f2.call<null, [], number>(null);
function f2(): number { return 1; }`).slice(1),
		).toEqual([
			"unknown",
			"(T) => T",
			"unknown",
			"unknown",
			"unknown",
			"(string) => number",
			"unknown",
			"(unknown) => x is string",
			...new Array(8).fill("unknown"),
		]);
	});

	it("is not answered where Function is added to", () => {
		for (const added of [
			"interface Function { extra: 1 }",
			"interface CallableFunction { extra: 1 }",
		]) {
			expect(
				statements(
					`function f(a: string): number { return 1; }\n${added}\nf.call(null, "a"); f.bind(null);`,
				),
				added,
			).toEqual(["unknown", "unknown"]);
		}
	});

	it("is Object's where Function declares no such name", () => {
		expect(
			statements(`class Plain { static s = 1 }
class Kid extends Plain {}
class Gen<T> { v!: T }
const E = class {};
Plain.hasOwnProperty; Plain.hasOwnProperty("a"); Plain.valueOf();
Plain.constructor; Plain.isPrototypeOf; Plain.propertyIsEnumerable("a");
Plain.toLocaleString(); Kid.hasOwnProperty("s"); Kid.valueOf;
Gen.constructor; E.valueOf();`),
		).toEqual([
			"(string | number | symbol) => boolean",
			"boolean",
			"Object",
			"Function",
			"(Object) => boolean",
			"boolean",
			"string",
			"boolean",
			"() => Object",
			"Function",
			"Object",
		]);
	});

	it("is a static member's where a class on the way declares the name", () => {
		expect(
			statements(`class Base { static valueOf(): 5 { return 5; } }
class Kid extends Base {}
Base.valueOf(); Kid.valueOf(); Kid.hasOwnProperty("a");`),
		).toEqual(["5", "5", "boolean"]);
	});
});

describe("a member a function has for being one", () => {
	it("is Function's, and Object's where Function declares no such name", () => {
		expect(
			statements(`function f(a: string): number { return 1; }
const g = (a: number) => a;
const h = function (this: Date, a: string) { return a; };
declare function d(a: string): 1;
declare function d(a: number): 2;
async function af() {}
function* gf() {}
f.name; f.length; f.toString(); f.toString; f.prototype; f.caller;
f.arguments; f.hasOwnProperty("a"); f.valueOf; f.constructor;
g.name; g.length; h.name; d.name; d.length; af.name; gf.valueOf();
(function () {}).name; (() => 1).length;`),
		).toEqual([
			"string",
			"number",
			"string",
			"() => string",
			"any",
			"Function",
			"any",
			"boolean",
			"() => Object",
			"Function",
			"string",
			"number",
			"string",
			"string",
			"number",
			"string",
			"Object",
			"string",
			"number",
		]);
	});

	it("is read off a method, and off a value typed as a function", () => {
		expect(
			statements(`class A { m(a: string) { return 1; } static s() {} }
const o = { m(a: string) { return 1; }, a: () => 1 };
declare const cb: (a: string) => void;
type Fn = () => void;
declare const fn: Fn;
function outer<T>(given: (a: T) => void) { return given.name; }
new A().m.name; A.s.length; o.m.name; o.a.valueOf(); cb.name;
cb.toString(); fn.name; fn.valueOf(); outer(cb);`),
		).toEqual([
			"string",
			"number",
			"string",
			"Object",
			"string",
			"string",
			"string",
			"Object",
			"string",
		]);
	});

	it("is not answered for a name the file assigns to as a member", () => {
		// An assignment declares a property of a function.
		expect(
			statements(`function f() {}
const g = () => 1;
f.extra = 1; f.valueOf = 5; g.hasOwnProperty = 7;
f.valueOf; g.hasOwnProperty; g.valueOf; f.hasOwnProperty; f.name;`).slice(3),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "string"]);

		// Under a computed key, any name may be the one assigned.
		expect(
			statements(`function f() {}
declare const k: string;
const o: Record<string, number> = {};
o[k] = 1;
f.name; f.valueOf;`).slice(1),
		).toEqual(["unknown", "unknown"]);
	});

	it("is not answered where a namespace or the file adds to it", () => {
		expect(
			statements(`function f() {}
namespace f { export const valueOf = 1; export const other = 2 }
f.valueOf; f.other; f.name; f.hasOwnProperty;`),
		).toEqual(["1", "2", "unknown", "unknown"]);
		expect(
			statements(`function f() {}
class K {}
interface Function { extra: 1 }
f.name; f.valueOf; K.valueOf; K.toString;`),
		).toEqual(["unknown", "unknown", "unknown", "unknown"]);
		expect(
			statements(`function f() {}
class K {}
interface Object { valueOf(a: number): 2 }
f.valueOf; K.valueOf; f.name; K.hasOwnProperty;`),
		).toEqual(["unknown", "unknown", "string", "unknown"]);
	});

	it("is not answered for a callable object or a constructor type", () => {
		expect(
			statements(`declare const ctor: new () => Date;
declare const obj: { (a: string): void; name: 5 };
interface Callable { (): void; valueOf(): 3 }
declare const c: Callable;
ctor.name; obj.name; obj.length; c.valueOf; c.name;`),
		).toEqual(["unknown", "5", "unknown", "() => 3", "unknown"]);
	});
});
