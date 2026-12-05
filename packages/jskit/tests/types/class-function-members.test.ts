/**
 * @fileoverview What a class has for being a function: `Sub.name`,
 * `Sub.length`, `Sub.prototype`, and `Sub.toString`, and the classes
 * they are not answered for.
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

	it("is not answered for bind, call, and apply, nor for a function", () => {
		expect(
			statements(`class Sub {}
function f() {}
Sub.bind; Sub.call; Sub.apply; Sub.hasOwnProperty; f.name; f.prototype;
f.toString;`),
		).toEqual([
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
		]);
	});
});
