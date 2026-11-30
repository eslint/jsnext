/**
 * @fileoverview The queries that list what a type holds, where a
 * `ts.TypeChecker` lists it: a type's properties, the types it extends,
 * its index signatures, and its type arguments. A list is a claim to be
 * complete, so each answers `null` — "no idea" — for a type whose
 * structure is not all in the buffer, and the conformance run grades
 * every list that is given against the checker's.
 */

import { describe, expect, it } from "vitest";
import { typesOf, refAt } from "./helpers.js";

/**
 * The property names of the type an identifier has where it is read.
 * @param code The source text.
 * @param snippet The identifier's text, with enough after it to be found.
 * @returns The names, or `null`.
 */
function propertiesAt(code: string, snippet: string): string[] | null {
	const fixture = typesOf(code);
	const name = /^[\w$]+/u.exec(snippet)![0];
	const ref = refAt(fixture, code, "Identifier", snippet);

	return fixture.queries.getPropertyNames({
		type: "Identifier",
		start: ref.start,
		end: ref.start + name.length,
	});
}

describe("the properties of a type", () => {
	it("lists what an interface declares, in order", () => {
		const code = `interface Point { x: number; y?: number; move(): void }
declare const point: Point;
point;`;

		expect(propertiesAt(code, "point;")).toEqual(["x", "y", "move"]);
	});

	it("lists the members of every interface a type extends, a name once", () => {
		const code = `interface A { a: string; shared: string }
interface B extends A { b: number; shared: "x" }
interface C extends B, A { c: boolean }
declare const value: C;
value;`;

		expect(propertiesAt(code, "value;")).toEqual(["c", "b", "shared", "a"]);
	});

	it("lists a class's fields, methods, accessors, and private names", () => {
		const code = `class Base { base = 1; }
class Box extends Base {
	value = 1;
	private hidden = 2;
	#secret = 3;
	static made = 4;
	constructor(public given: string) { super(); }
	get size() { return 1; }
	set size(next: number) {}
	read() { return this.#secret; }
}
const box = new Box("a");
box;`;

		expect(propertiesAt(code, "box;")).toEqual([
			"value",
			"hidden",
			"#secret",
			"given",
			"size",
			"read",
			"base",
		]);
	});

	it("lists the members of a type literal and of an object literal", () => {
		const code = `declare const typed: { a: string; readonly b: number };
const literal = { c: 1, d() {} };
typed; literal;`;

		expect(propertiesAt(code, "typed;")).toEqual(["a", "b"]);
		expect(propertiesAt(code, "literal;")).toEqual(["c", "d"]);
	});

	it("lists every declaration of an interface declared more than once", () => {
		const code = `interface Merged { p: string }
interface Merged { q: number }
declare const merged: Merged;
merged;`;

		expect(propertiesAt(code, "merged;")).toEqual(["p", "q"]);
	});

	it("follows an alias and a type parameter's constraint", () => {
		const code = `interface Point { x: number }
type Alias = Point;
declare const aliased: Alias;
function f<T extends Point>(constrained: T) { constrained; }
aliased;`;

		expect(propertiesAt(code, "aliased;")).toEqual(["x"]);
		expect(propertiesAt(code, "constrained;")).toEqual(["x"]);
	});

	it("leaves out an index signature", () => {
		const code = `interface Bag { [key: string]: unknown; size: number }
declare const bag: Bag;
bag;`;

		expect(propertiesAt(code, "bag;")).toEqual(["size"]);
	});

	it("answers null where a base is out of reach", () => {
		const code = `import { Far } from "./far.js";
declare function mixin<T>(base: T): T;
class Plain {}
class FromLib extends Error { code = 1; }
class FromFile extends Far { own = 1; }
class FromCall extends mixin(Plain) { own = 1; }
interface FromMissing extends Missing { own: number }
interface FromUtility extends Partial<Plain> { own: number }
declare const a: FromLib;
declare const b: FromFile;
declare const c: FromCall;
declare const d: FromMissing;
declare const e: FromUtility;
a; b; c; d; e;`;

		for (const name of ["a", "b", "c", "d", "e"]) {
			expect(propertiesAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers null where another declaration may add members", () => {
		const code = `class Both { p = 1; }
interface Both { q: number }
namespace N { export interface Twice { a: number } }
namespace N { export interface Twice { b: number } }
declare const both: Both;
declare const twice: N.Twice;
both; twice;`;

		expect(propertiesAt(code, "both;")).toBeNull();
		expect(propertiesAt(code, "twice;")).toBeNull();
	});

	it("answers null for a type whose members are not all written down", () => {
		const code = `declare const key: unique symbol;
declare const other: { z: number };
interface Computed { [key]: number; a: string }
const spread = { ...other, a: 1 };
declare const callable: { (x: number): string; extra: number };
declare const computed: Computed;
computed; spread; callable;`;

		expect(propertiesAt(code, "computed;")).toBeNull();
		expect(propertiesAt(code, "spread;")).toBeNull();
		expect(propertiesAt(code, "callable;")).toBeNull();
	});

	it("answers null for what is not one object type", () => {
		const code = `interface A { a: string }
interface B { b: string }
enum Color { Red }
declare const text: string;
declare const either: A | B;
declare const both: A & B;
declare const list: string[];
declare const pair: [string, number];
declare const call: () => void;
declare const color: Color;
declare const anything: any;
function f<T>(open: T) { open; }
class K { static s = 1; }
text; either; both; list; pair; call; color; anything; K;
untyped;`;

		for (const name of [
			"text",
			"either",
			"both",
			"list",
			"pair",
			"call",
			"color",
			"anything",
			"K",
			"open",
			"untyped",
		]) {
			expect(propertiesAt(code, `${name};`)).toBeNull();
		}
	});

	it("reads each listed name with the property queries", () => {
		const code = `interface A { a: string }
interface B extends A { readonly b?: number }
declare const value: B;
value;`;
		const fixture = typesOf(code);
		const start = code.lastIndexOf("value;");
		const type = fixture.queries.getTypeId({
			type: "Identifier",
			start,
			end: start + 5,
		});
		const names = fixture.queries.propertyNamesById(type)!;

		expect(names).toEqual(["b", "a"]);
		expect(
			names.map(name =>
				fixture.queries.typeToStringById(
					fixture.queries.propertyTypeIdById(type, name),
				),
			),
		).toEqual(["number", "string"]);
	});
});
