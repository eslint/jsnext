/**
 * @fileoverview The type of the index signature a computed key gives an
 * object literal, where a property that types it is `null`, `undefined`,
 * or an instance of a class or an interface, and where a string's
 * signature sits beside a symbol's.
 */

import { describe, expect, it } from "vitest";
import { typesOf } from "./helpers.js";

const KEYS = `declare const k: string; declare const n: number; declare const s: symbol;
interface A { a: 1 } interface E {} class C { c = 1 } class Box<T> { v!: T }
class None {} class Stat { static s = 1 } class Sub extends C {}
declare const x: A; declare const y: A; declare const e: E; declare const p: C;
declare const b1: Box<string>; declare const b2: Box<string>; declare const b3: Box<number>;
declare const lit: 1;
interface Len { length: number; l: 1 } interface Opt { o?: 1 } interface Pusher { push(): void }
interface Named { name: string; apply: 1 } interface Called { (): number; z: 1 }
declare const named: Named; declare const called: Called;
declare const len: Len; declare const opt: Opt; declare const pusher: Pusher;
`;

/**
 * The index signatures of an object literal a variable `o` is made of.
 * @param literal The object literal's text.
 * @returns One `[key]: type` for each, `?` for a type that is not known,
 *      or `null`.
 */
function indexesOf(literal: string): string[] | null {
	const code = `${KEYS}const o = ${literal};\no;`;
	const fixture = typesOf(code);
	const start = code.lastIndexOf("o;");
	const found = fixture.queries.getIndexSignatures({
		type: "Identifier",
		start,
		end: start + 1,
	});

	return (
		found &&
		found.map(
			index =>
				`[${fixture.queries.typeToStringById(index.keyTypeId)}]: ${
					index.typeId === 0
						? "?"
						: fixture.queries.typeToStringById(index.typeId)
				}`,
		)
	);
}

describe("an object literal's index signature", () => {
	it("is typed with null and undefined as themselves", () => {
		expect(indexesOf(`{ [k]: 1, b: null }`)).toEqual([
			"[string]: number | null",
		]);
		expect(indexesOf(`{ [k]: undefined, c: "s" }`)).toEqual([
			"[string]: string | undefined",
		]);
		expect(indexesOf(`{ [n]: null, 5: 1 }`)).toEqual([
			"[number]: number | null",
		]);
		expect(indexesOf(`{ [s]: null, [n]: undefined }`)).toEqual([
			"[number]: undefined",
			"[symbol]: null",
		]);
		expect(indexesOf(`{ [k]: null }`)).toEqual(["[string]: null"]);
	});

	it("types a string's signature beside a symbol's by what is under no symbol", () => {
		expect(indexesOf(`{ [k]: 1, [s]: "s" }`)).toEqual([
			"[string]: number",
			"[symbol]: string",
		]);
		expect(indexesOf(`{ [k]: 1, [s]: "s", [n]: true }`)).toEqual([
			"[string]: number | boolean",
			"[number]: boolean",
			"[symbol]: string",
		]);
		expect(indexesOf(`{ [k]: 1, [Symbol.iterator]: "s" }`)).toEqual([
			"[string]: number",
		]);

		// A value under a symbol that is not known leaves the string's typed.
		expect(indexesOf(`{ [k]: 1, [s]: <T,>(a: T) => 1 }`)).toEqual([
			"[string]: number",
			"[symbol]: ?",
		]);
	});

	it("is typed by the one class or interface every property is", () => {
		expect(indexesOf(`{ [k]: x, b: y }`)).toEqual(["[string]: A"]);
		expect(indexesOf(`{ [n]: x, 5: y }`)).toEqual(["[number]: A"]);
		expect(indexesOf(`{ [k]: p, z: p }`)).toEqual(["[string]: C"]);

		// What `new` makes is not compared with a reference.
		expect(indexesOf(`{ [k]: p, z: new C() }`)).toEqual(["[string]: ?"]);
		expect(indexesOf(`{ [k]: x, z: null }`)).toEqual([
			"[string]: A | null",
		]);
		expect(indexesOf(`{ [k]: e, z: undefined }`)).toEqual([
			"[string]: E | undefined",
		]);
		expect(indexesOf(`{ [k]: b1, z: b2 }`)).toEqual([
			"[string]: Box<string>",
		]);
	});

	it("lists a class or an interface that declares a member after the primitives", () => {
		// No primitive is one of a type with a member of its own to have.
		expect(indexesOf(`{ [k]: x, b: 1 }`)).toEqual(["[string]: number | A"]);
		expect(indexesOf(`{ [k]: b1, b: "s", c: 1n }`)).toEqual([
			"[string]: string | bigint | Box<string>",
		]);
		expect(indexesOf(`{ [k]: p, b: true, c: null, d: undefined }`)).toEqual(
			["[string]: boolean | C | null | undefined"],
		);
		expect(indexesOf(`{ [n]: p, 5: 1 }`)).toEqual(["[number]: number | C"]);

		// What `new` makes of a class with a name is its instance.
		expect(indexesOf(`{ [k]: new C(), b: 1, c: new C() }`)).toEqual([
			"[string]: number | C",
		]);
		expect(indexesOf(`{ [k]: new C(), b: null }`)).toEqual([
			"[string]: C | null",
		]);
		expect(indexesOf(`{ [k]: new Box<string>(), b: 1 }`)).toEqual([
			"[string]: number | Box<string>",
		]);
		expect(indexesOf(`{ [k]: new Box(), b: 1 }`)).toEqual([
			"[string]: number | Box<unknown>",
		]);
		expect(indexesOf(`{ [s]: new C(), b: 1 }`)).toEqual(["[symbol]: C"]);

		// Not of a class with none.
		expect(indexesOf(`{ [k]: new (class { c = 1 })(), b: 1 }`)).toEqual([
			"[string]: ?",
		]);
	});

	it("declines an object type beside anything it may take in", () => {
		// A number is an `E`, which declares nothing: the checker compares.
		expect(indexesOf(`{ [k]: e, b: 1 }`)).toEqual(["[string]: ?"]);
		expect(indexesOf(`{ [k]: new None(), b: 1 }`)).toEqual(["[string]: ?"]);
		expect(indexesOf(`{ [k]: new Stat(), b: 1 }`)).toEqual(["[string]: ?"]);
		expect(indexesOf(`{ [k]: new Sub(), b: 1 }`)).toEqual(["[string]: ?"]);
		expect(indexesOf(`{ [k]: x, b: e }`)).toEqual(["[string]: ?"]);
		expect(indexesOf(`{ [k]: x, b: p }`)).toEqual(["[string]: ?"]);
		expect(indexesOf(`{ [k]: x, b: { a: 1 } }`)).toEqual(["[string]: ?"]);
		expect(indexesOf(`{ [k]: b1, b: b3 }`)).toEqual(["[string]: ?"]);

		// A class is not its instances.
		expect(indexesOf(`{ [k]: C }`)).toEqual(["[string]: ?"]);
	});

	it("is the empty object type where a property is one", () => {
		// Every type but `null` and `undefined` is a subtype of `{}`.
		expect(indexesOf(`{ [n]: 1, 5: {} }`)).toEqual(["[number]: {}"]);
		expect(indexesOf(`{ [k]: {}, z: "s", y: true, w: 1n }`)).toEqual([
			"[string]: {}",
		]);
		expect(indexesOf(`{ [k]: {}, z: x, y: {} }`)).toEqual(["[string]: {}"]);
		expect(indexesOf(`{ [k]: {}, y: () => 1, m() {} }`)).toEqual([
			"[string]: {}",
		]);
		expect(indexesOf(`{ [s]: {}, [Symbol.iterator]: 1, z: "s" }`)).toEqual([
			"[symbol]: {}",
		]);
		expect(indexesOf(`{ [k]: {}, z: null }`)).toEqual([
			"[string]: {} | null",
		]);
		expect(indexesOf(`{ [k]: {}, z: undefined, y: null }`)).toEqual([
			"[string]: {} | null | undefined",
		]);
	});

	it("lists an object literal of plain values beside the primitives", () => {
		expect(indexesOf(`{ [k]: 1, a: { b: 1 } }`)).toEqual([
			"[string]: number | { b: number }",
		]);
		expect(indexesOf(`{ [k]: "s", z: 1, a: { b: 1 } }`)).toEqual([
			"[string]: string | number | { b: number }",
		]);
		expect(
			indexesOf(`{ [k]: "s", a: { b: 1, c: { d: true, e: null } } }`),
		).toEqual([
			"[string]: string | { b: number; c: { d: boolean; e: null } }",
		]);
		expect(indexesOf(`{ [n]: 1, 0: { b: 2 } }`)).toEqual([
			"[number]: number | { b: number }",
		]);
		expect(indexesOf(`{ [k]: null, a: { b: k } }`)).toEqual([
			"[string]: { b: string } | null",
		]);
	});

	it("lists two object literals written alike once", () => {
		expect(indexesOf(`{ [k]: 1, a: { b: 1 }, c: { b: 2 } }`)).toEqual([
			"[string]: number | { b: number }",
		]);
		expect(indexesOf(`{ [k]: { x: 1 }, a: { x: 2 } }`)).toEqual([
			"[string]: { x: number }",
		]);
		expect(
			indexesOf(`{ [k]: 1, a: { b: { c: 1 } }, z: { b: { c: 2 } } }`),
		).toEqual(["[string]: number | { b: { c: number } }"]);
	});

	it("gives each of two object literals the members the other has", () => {
		expect(indexesOf(`{ [k]: 1, a: { b: 1 }, c: { d: "x" } }`)).toEqual([
			"[string]: number | { b: number; d?: undefined } | { d: string; b?: undefined }",
		]);
		expect(indexesOf(`{ [k]: { b: 1 }, c: { d: 2 } }`)).toEqual([
			"[string]: { b: number; d?: undefined } | { d: number; b?: undefined }",
		]);
		expect(
			indexesOf(`{ [n]: { b: 1 }, 0: { d: 2 }, c: { e: 1 } }`),
		).toEqual([
			"[number]: { b: number; d?: undefined } | { d: number; b?: undefined }",
		]);
		expect(
			indexesOf(`{ [s]: { b: 1 }, [Symbol.iterator]: { d: 2 } }`),
		).toEqual([
			"[symbol]: { b: number; d?: undefined } | { d: number; b?: undefined }",
		]);

		// One that has every member is listed as written.
		expect(indexesOf(`{ [k]: 1, a: { b: 1 }, c: { b: 1, d: 2 } }`)).toEqual(
			[
				"[string]: number | { b: number; d?: undefined } | { b: number; d: number }",
			],
		);
		expect(indexesOf(`{ [k]: { b: null }, c: { d: 1n } }`)).toEqual([
			"[string]: { b: null; d?: undefined } | { d: bigint; b?: undefined }",
		]);
	});

	it("adds the members in the order the literals first write them", () => {
		expect(
			indexesOf(
				`{ [k]: 1, a: { x: 1 }, b: { y: "s" }, c: { z: true, x: 2 } }`,
			),
		).toEqual([
			"[string]: number | { x: number; y?: undefined; z?: undefined } | " +
				"{ y: string; x?: undefined; z?: undefined } | " +
				"{ z: boolean; x: number; y?: undefined }",
		]);
		expect(
			indexesOf(
				`{ [k]: { b: 1 }, c: { d: 2 }, e: { b: 5 }, f: "s", g: null }`,
			),
		).toEqual([
			"[string]: string | { b: number; d?: undefined } | { d: number; b?: undefined } | null",
		]);
	});

	it("lists two object literals with the same members as they are written", () => {
		expect(indexesOf(`{ [k]: 1, a: { b: 1 }, c: { b: "s" } }`)).toEqual([
			"[string]: number | { b: number } | { b: string }",
		]);
		expect(
			indexesOf(`{ [k]: { a: 1, b: "s" }, c: { b: 1, a: "s" } }`),
		).toEqual([
			"[string]: { a: number; b: string } | { b: number; a: string }",
		]);

		// The same members of the same types in another order are one type.
		expect(
			indexesOf(`{ [k]: 1, a: { b: 1, c: 2 }, z: { c: 2, b: 1 } }`),
		).toEqual(["[string]: number | { b: number; c: number }"]);
		expect(
			indexesOf(
				`{ [k]: { a: 1, b: "s" }, c: { b: "t", a: 2 }, e: { z: 1 } }`,
			),
		).toEqual([
			"[string]: { a: number; b: string; z?: undefined } | { z: number; a?: undefined; b?: undefined }",
		]);
	});

	it("lists an object literal inside one as it is written", () => {
		expect(indexesOf(`{ [k]: { b: { n: 1 } }, c: { d: 2 } }`)).toEqual([
			"[string]: { b: { n: number }; d?: undefined } | { d: number; b?: undefined }",
		]);
		expect(
			indexesOf(`{ [k]: 1, a: { b: { n: 1 } }, c: { d: { m: "s" } } }`),
		).toEqual([
			"[string]: number | { b: { n: number }; d?: undefined } | { d: { m: string }; b?: undefined }",
		]);
		expect(indexesOf(`{ [k]: { b: { n: null } }, c: { d: 2 } }`)).toEqual([
			"[string]: { b: { n: null }; d?: undefined } | { d: number; b?: undefined }",
		]);

		// Beside a primitive of its name there is nothing to read it with.
		expect(indexesOf(`{ [k]: { a: { x: 1 } }, c: { a: 2 } }`)).toEqual([
			"[string]: { a: { x: number } } | { a: number }",
		]);
		expect(indexesOf(`{ [k]: { a: { x: 1 } }, c: { a: null } }`)).toEqual([
			"[string]: { a: { x: number } } | { a: null }",
		]);
	});

	it("reads two object literals inside two that are written alike", () => {
		expect(
			indexesOf(`{ [k]: { b: { n: 1 } }, c: { b: { n: 1 }, d: 2 } }`),
		).toEqual([
			"[string]: { b: { n: number }; d?: undefined } | { b: { n: number }; d: number }",
		]);

		// The same members in another order are the first.
		expect(
			indexesOf(
				`{ [k]: { b: { n: 1 }, z: 1 }, c: { z: 2, b: { n: 3 } } }`,
			),
		).toEqual(["[string]: { b: { n: number }; z: number }"]);
		expect(
			indexesOf(
				`{ [k]: { a: { x: 1 }, b: { y: 1 } }, c: { b: { y: 2 }, a: { x: 3 } }, d: { a: { x: 4 } } }`,
			),
		).toEqual([
			"[string]: { a: { x: number }; b: { y: number } } | { a: { x: number }; b?: undefined }",
		]);
	});

	it("reads together the object literals under one name inside them", () => {
		expect(
			indexesOf(`{ [k]: { a: { x: 1 } }, c: { a: { y: 2 } } }`),
		).toEqual([
			"[string]: { a: { x: number; y?: undefined } } | { a: { y: number; x?: undefined } }",
		]);
		expect(
			indexesOf(`{ [k]: { a: { x: 1 } }, c: { a: { x: 1, y: 2 } } }`),
		).toEqual([
			"[string]: { a: { x: number; y?: undefined } } | { a: { x: number; y: number } }",
		]);
		expect(
			indexesOf(`{ [k]: { a: { x: 1 }, b: 1 }, c: { a: { y: 2 } } }`),
		).toEqual([
			"[string]: { a: { x: number; y?: undefined }; b: number } | { a: { y: number; x?: undefined }; b?: undefined }",
		]);

		// Every object under the name, whichever literal holds it.
		expect(
			indexesOf(
				`{ [k]: { a: { x: 1 } }, c: { a: { y: 2 } }, d: { a: { z: 3 } } }`,
			),
		).toEqual([
			"[string]: { a: { x: number; y?: undefined; z?: undefined } } | { a: { y: number; x?: undefined; z?: undefined } } | { a: { z: number; x?: undefined; y?: undefined } }",
		]);
		expect(
			indexesOf(
				`{ [k]: { a: { x: 1 } }, c: { a: { y: 2 } }, d: { e: 1 } }`,
			),
		).toEqual([
			"[string]: { a: { x: number; y?: undefined }; e?: undefined } | { a: { y: number; x?: undefined }; e?: undefined } | { e: number; a?: undefined }",
		]);

		// A primitive under the name is read with nothing.
		expect(
			indexesOf(
				`{ [k]: { a: { x: 1 } }, c: { a: { y: 2 } }, d: { a: 5 } }`,
			),
		).toEqual([
			"[string]: { a: { x: number; y?: undefined } } | { a: { y: number; x?: undefined } } | { a: number }",
		]);
		expect(
			indexesOf(
				`{ [k]: 7, a: { a: { x: 1 } }, c: { a: { y: 2 } }, d: null }`,
			),
		).toEqual([
			"[string]: number | { a: { x: number; y?: undefined } } | { a: { y: number; x?: undefined } } | null",
		]);
	});

	it("lists once two that are one type when read together", () => {
		expect(
			indexesOf(
				`{ [k]: { a: { x: 1 } }, c: { a: { y: 2 } }, d: { a: { x: 9 } }, e: { a: { y: 8 } } }`,
			),
		).toEqual([
			"[string]: { a: { x: number; y?: undefined } } | { a: { y: number; x?: undefined } }",
		]);
		expect(
			indexesOf(
				`{ [k]: { a: { x: 1, y: 2 } }, c: { a: { y: 3 } }, d: { a: { y: 4, x: 5 } } }`,
			),
		).toEqual([
			"[string]: { a: { x: number; y: number } } | { a: { y: number; x?: undefined } }",
		]);
	});

	it("lists each of two with a member of one name typed unlike", () => {
		expect(
			indexesOf(`{ [k]: 1, a: { b: { c: 1 } }, z: { b: { c: "s" } } }`),
		).toEqual([
			"[string]: number | { b: { c: number } } | { b: { c: string } }",
		]);
		expect(
			indexesOf(
				`{ [k]: { a: { x: 1 } }, 1: { a: { x: "s" } }, c: { z: 1 } }`,
			),
		).toEqual([
			"[string]: { a: { x: number }; z?: undefined } | { a: { x: string }; z?: undefined } | { z: number; a?: undefined }",
		]);
	});

	it("reads an object literal with no property as one with every member to lack", () => {
		// Beside the object literals under its name.
		expect(indexesOf(`{ [k]: { a: { x: 1 } }, c: { a: {} } }`)).toEqual([
			"[string]: { a: { x: number } } | { a: { x?: undefined } }",
		]);
		expect(indexesOf(`{ [k]: { a: {} }, c: { a: { x: 1 } } }`)).toEqual([
			"[string]: { a: { x?: undefined } } | { a: { x: number } }",
		]);
		expect(
			indexesOf(
				`{ [k]: { a: { x: 1 } }, c: { a: {} }, d: { a: { y: "s" } } }`,
			),
		).toEqual([
			"[string]: { a: { x: number; y?: undefined } } | { a: { x?: undefined; y?: undefined } } | { a: { y: string; x?: undefined } }",
		]);
		expect(
			indexesOf(
				`{ [k]: { a: { x: 1 }, b: {} }, c: { a: {}, b: { y: 2 } } }`,
			),
		).toEqual([
			"[string]: { a: { x: number }; b: { y?: undefined } } | { a: { x?: undefined }; b: { y: number } }",
		]);

		// Two of them come to one type, listed once.
		expect(
			indexesOf(`{ [k]: { a: { x: 1 } }, c: { a: {} }, d: { a: {} } }`),
		).toEqual([
			"[string]: { a: { x: number } } | { a: { x?: undefined } }",
		]);
		expect(indexesOf(`{ [k]: { a: {} }, c: { a: {} } }`)).toEqual([
			"[string]: { a: {} }",
		]);
		expect(
			indexesOf(`{ [k]: { a: {}, b: {} }, c: { b: {}, a: {} } }`),
		).toEqual(["[string]: { a: {}; b: {} }"]);

		// With nothing under its name to be read beside, it is `{}`.
		expect(indexesOf(`{ [k]: { a: {} } }`)).toEqual([
			"[string]: { a: {} }",
		]);
		expect(indexesOf(`{ [k]: { b: {} }, c: { d: 2 } }`)).toEqual([
			"[string]: { b: {}; d?: undefined } | { d: number; b?: undefined }",
		]);
		expect(indexesOf(`{ [k]: { a: {} }, c: { a: null } }`)).toEqual([
			"[string]: { a: {} } | { a: null }",
		]);
		expect(
			indexesOf(`{ [k]: { a: {} }, c: { a: 1 }, d: { a: "s" } }`),
		).toEqual(["[string]: { a: {} } | { a: number } | { a: string }"]);

		// Beside a primitive, and beside `null`.
		expect(indexesOf(`{ [k]: 1, a: { b: {} } }`)).toEqual([
			"[string]: number | { b: {} }",
		]);
		expect(
			indexesOf(`{ [k]: "s", c: { a: {} }, d: { a: { x: 1 } } }`),
		).toEqual([
			"[string]: string | { a: { x?: undefined } } | { a: { x: number } }",
		]);
		expect(indexesOf(`{ [k]: null, c: { a: {} } }`)).toEqual([
			"[string]: { a: {} } | null",
		]);
	});

	it("declines two object literals it cannot read together", () => {
		for (const literal of [
			// One that holds more than plain values is not read with one.
			`{ [k]: { a: {} }, c: { a: [] } }`,
			// One that holds more than plain values is not listed.
			`{ [k]: { b: { n: [1] } }, c: { d: 2 } }`,
			`{ [k]: { b: { m() {} } }, c: { d: 2 } }`,
			`{ [k]: 1, a: { b: 1 }, c: x }`,
		]) {
			expect(indexesOf(literal)).toEqual(["[string]: ?"]);
		}
	});

	it("tells a member that is undefined from a missing one", () => {
		expect(indexesOf(`{ [k]: { b: undefined }, c: { d: 2 } }`)).toEqual([
			"[string]: { b: undefined; d?: undefined } | { d: number; b?: undefined }",
		]);
		expect(indexesOf(`{ [k]: { a: {} }, c: { a: undefined } }`)).toEqual([
			"[string]: { a: {} } | { a: undefined }",
		]);
		expect(
			indexesOf(`{ [k]: { a: undefined, b: 1 }, c: { b: 1 } }`),
		).toEqual([
			"[string]: { a: undefined; b: number } | { b: number; a?: undefined }",
		]);
		expect(
			indexesOf(`{ [k]: { a: { x: 1 } }, c: { a: { y: undefined } } }`),
		).toEqual([
			"[string]: { a: { x: number; y?: undefined } } | { a: { y: undefined; x?: undefined } }",
		]);
		expect(
			indexesOf(
				`{ [k]: { a: undefined }, c: { a: {} }, d: { a: { b: 1 } } }`,
			),
		).toEqual([
			"[string]: { a: undefined } | { a: { b?: undefined } } | { a: { b: number } }",
		]);
	});

	it("reads {} beside object literals as one with every member to lack", () => {
		expect(indexesOf(`{ [k]: {}, z: { a: 1 } }`)).toEqual([
			"[string]: { a?: undefined } | { a: number }",
		]);
		expect(indexesOf(`{ [k]: { a: 1 }, z: {}, y: {} }`)).toEqual([
			"[string]: { a: number } | { a?: undefined }",
		]);
		expect(indexesOf(`{ [k]: { a: undefined }, z: {} }`)).toEqual([
			"[string]: { a: undefined } | { a?: undefined }",
		]);
		expect(
			indexesOf(`{ [k]: {}, z: { a: 1 }, y: null, w: undefined }`),
		).toEqual([
			"[string]: { a?: undefined } | { a: number } | null | undefined",
		]);
		expect(indexesOf(`{ [k]: { a: 1 }, z: {}, y: { b: "s" } }`)).toEqual([
			"[string]: { a: number; b?: undefined } | { a?: undefined; b?: undefined } | { b: string; a?: undefined }",
		]);

		// The primitives beside them come first.
		expect(indexesOf(`{ [k]: {}, z: { a: 1 }, y: 1 }`)).toEqual([
			"[string]: number | { a?: undefined } | { a: number }",
		]);
		expect(indexesOf(`{ [k]: 1, z: { a: 1 }, y: {}, x: "s" }`)).toEqual([
			"[string]: string | number | { a: number } | { a?: undefined }",
		]);
		expect(
			indexesOf(
				`{ [k]: {}, z: { a: 1 }, y: { b: "s" }, x: true, w: null }`,
			),
		).toEqual([
			"[string]: boolean | { a?: undefined; b?: undefined } | { a: number; b?: undefined } | { b: string; a?: undefined } | null",
		]);
		expect(
			indexesOf(`{ [k]: {}, z: { a: { x: 1 } }, y: { a: {} }, x: 1n }`),
		).toEqual([
			"[string]: bigint | { a?: undefined } | { a: { x: number } } | { a: { x?: undefined } }",
		]);

		// A primitive with every member a literal has is kept all the same.
		expect(indexesOf(`{ [k]: {}, z: { length: 1 }, y: "s" }`)).toEqual([
			"[string]: string | { length?: undefined } | { length: number }",
		]);
		expect(indexesOf(`{ [k]: {}, z: { toFixed: 1 }, y: 1 }`)).toEqual([
			"[string]: number | { toFixed?: undefined } | { toFixed: number }",
		]);

		// Anything else beside them is compared by the checker.
		for (const literal of [
			`{ [k]: {}, z: { a: 1 }, y: x }`,
			`{ [k]: {}, z: { a: 1 }, y: () => 1 }`,
			`{ [k]: {}, z: { a: 1 }, y: { m() {} } }`,
		]) {
			expect(indexesOf(literal)).toEqual(["[string]: ?"]);
		}
	});

	it("keeps a primitive that has every member an object literal has", () => {
		// A string has a `length`, and every value a `valueOf`.
		expect(indexesOf(`{ [k]: "s", a: { length: 1 } }`)).toEqual([
			"[string]: string | { length: number }",
		]);
		expect(indexesOf(`{ [k]: 1, a: { toFixed: 1 } }`)).toEqual([
			"[string]: number | { toFixed: number }",
		]);
		expect(indexesOf(`{ [k]: true, a: { valueOf: 1 } }`)).toEqual([
			"[string]: boolean | { valueOf: number }",
		]);
		expect(
			indexesOf(`{ [k]: "s", a: { toString: 1, charAt: 2 } }`),
		).toEqual(["[string]: string | { toString: number; charAt: number }"]);
		expect(indexesOf(`{ [k]: "s", a: { length: 1, extra: 2 } }`)).toEqual([
			"[string]: string | { length: number; extra: number }",
		]);
		expect(indexesOf(`{ [k]: { length: {} }, c: "s" }`)).toEqual([
			"[string]: string | { length: {} }",
		]);
		expect(
			indexesOf(`{ [k]: 1, a: { valueOf: undefined }, b: null }`),
		).toEqual(["[string]: number | { valueOf: undefined } | null"]);

		// And the literals beside it are read together as they are alone.
		expect(
			indexesOf(`{ [k]: "s", a: { length: 1 }, c: { d: 2 } }`),
		).toEqual([
			"[string]: string | { length: number; d?: undefined } | { d: number; length?: undefined }",
		]);
		expect(
			indexesOf(
				`{ [k]: "s", a: { length: { length: 1 } }, b: { length: {} } }`,
			),
		).toEqual([
			"[string]: string | { length: { length: number } } | { length: { length?: undefined } }",
		]);
	});

	it("lists an array of one primitive before the object literals", () => {
		// The array is made before the literals are widened.
		expect(indexesOf(`{ [k]: "s", c: { length: 1 }, d: [1] }`)).toEqual([
			"[string]: string | number[] | { length: number }",
		]);
		expect(indexesOf(`{ [k]: { a: 1 }, c: ["a"] }`)).toEqual([
			"[string]: string[] | { a: number }",
		]);
		expect(indexesOf(`{ [k]: [1], c: { a: {} } }`)).toEqual([
			"[string]: number[] | { a: {} }",
		]);
		expect(
			indexesOf(`{ [k]: ["a"], c: { a: { b: 1 } }, d: 1, e: undefined }`),
		).toEqual([
			"[string]: number | string[] | { a: { b: number } } | undefined",
		]);
		expect(indexesOf(`{ [k]: [1, 2], c: { a: 1 }, d: [3] }`)).toEqual([
			"[string]: number[] | { a: number }",
		]);

		// Beside literals written unlike, and a {} read with them.
		expect(indexesOf(`{ [k]: [1], c: { a: 1 }, d: { b: "s" } }`)).toEqual([
			"[string]: number[] | { a: number; b?: undefined } | { b: string; a?: undefined }",
		]);
		expect(indexesOf(`{ [k]: {}, z: { a: 1 }, y: [1] }`)).toEqual([
			"[string]: number[] | { a?: undefined } | { a: number }",
		]);
		expect(indexesOf(`{ [k]: [1], c: {}, d: {} }`)).toEqual([
			"[string]: {}",
		]);
	});

	it("declines an object literal with more than plain values in it", () => {
		for (const literal of [
			// A name whose type is a literal may be widened or kept.
			`{ [k]: 1, a: { b: lit } }`,
			`{ [k]: 1, a: { b: [1] } }`,
			`{ [k]: 1, a: { m() {} } }`,
			`{ [k]: 1, a: { get b() { return 1; } } }`,
			`{ [k]: 1, a: { b: 1 as const } }`,
			`{ [k]: 1, a: { [k]: 1 } }`,
			`{ [k]: 1, a: { ...x } }`,
			`{ [k]: 1, a: { b: 1, b: 2 } }`,
			`{ [k]: 1, a: { b: 1 }, c: [1], d: ["a"] }`,
			`{ [k]: 1, a: { b: 1 }, c: [lit] }`,
			`{ [k]: 1, a: { b: 1 }, c: () => 1 }`,
		]) {
			expect(indexesOf(literal)).toEqual(["[string]: ?"]);
		}
	});

	it("declines beside a property that may not be a subtype of it", () => {
		// An accessor's value is what it returns.
		expect(indexesOf(`{ [k]: {}, get g() { return 1; } }`)).toEqual([
			"[string]: ?",
		]);
		expect(indexesOf(`{ [k]: {}, z: [1, "s"] }`)).toEqual(["[string]: ?"]);

		// An array of one primitive is a subtype of `{}` like any other.
		expect(indexesOf(`{ [k]: {}, z: [1] }`)).toEqual(["[string]: {}"]);

		// Two functions may be a subtype one of the other.
		for (const literal of [
			`{ [k]: 1, y: (a: string) => 1, z: (a: number, b: number) => 1 }`,
			`{ [k]: 1, y: (...b: number[]) => 1, z: (a: number, ...c: number[]) => 1 }`,
			`{ [k]: 1, y: () => 1, z: (a: number) => "s" }`,
			`{ [k]: 1, y: (a: string) => 1, z: (a: number) => 1 }`,
			`{ [k]: 1, y: (a) => 1 }`,
			`{ [k]: 1, y: (a = 1) => a }`,
			`{ [k]: 1, y: function* (a: string) { yield 1; } }`,
			`{ [k]: 1, y: () => 1, z: () => "s" }`,
			`{ [k]: 1, y: () => 1, z: () => {} }`,
			`{ [k]: 1, y: async () => 1 }`,
			`{ [k]: 1, y: <T,>() => 1 }`,
			`{ [k]: 1, y: (): 1 => 1 }`,
		]) {
			expect(indexesOf(literal)).toEqual(["[string]: ?"]);
		}

		// A function is a subtype of an object type with no member a
		// function lacks, and is read together with an object literal.
		for (const literal of [
			`{ [k]: () => 1, z: new None() }`,
			`{ [k]: () => 1, z: new Stat() }`,
			`{ [k]: () => 1, z: new Sub() }`,
			`{ [k]: () => 1, z: opt }`,
			`{ [k]: () => 1, z: named }`,
			`{ [k]: () => 1, z: called }`,
			`{ [k]: () => 1, z: { b: 1 } }`,
		]) {
			expect(indexesOf(literal)).toEqual(["[string]: ?"]);
		}
	});

	it("lists a function with parameters beside the primitives", () => {
		expect(indexesOf(`{ [k]: 1, c: (a: string) => a }`)).toEqual([
			"[string]: number | ((string) => string)",
		]);
		expect(indexesOf(`{ [k]: (x: number, y: string) => true }`)).toEqual([
			"[string]: (number, string) => boolean",
		]);
		expect(
			indexesOf(`{ [k]: 1, c: function (a: string) { return 1; } }`),
		).toEqual(["[string]: number | ((string) => number)"]);
		expect(indexesOf(`{ [k]: 1, c(a: string) { return a; } }`)).toEqual([
			"[string]: number | ((string) => string)",
		]);
		expect(indexesOf(`{ [k]: 1, c: (...a: string[]) => 1 }`)).toEqual([
			"[string]: number | ((string[]) => number)",
		]);
		expect(indexesOf(`{ [k]: 1, c: (a: C) => 1 }`)).toEqual([
			"[string]: number | ((C) => number)",
		]);

		// Two written alike are one type, whatever each parameter is named.
		expect(
			indexesOf(`{ [k]: 1, c: (a: string) => a, d: (b: string) => b }`),
		).toEqual(["[string]: number | ((string) => string)"]);

		// After an array, and before `null` and `undefined`.
		expect(indexesOf(`{ [k]: [1], c: (a: number) => a }`)).toEqual([
			"[string]: number[] | ((number) => number)",
		]);
		expect(
			indexesOf(`{ [k]: null, c: (a: string) => a, d: undefined }`),
		).toEqual(["[string]: ((string) => string) | null | undefined"]);
	});

	it("lists a function beside a class or an interface it lacks a member of", () => {
		expect(indexesOf(`{ [k]: 1, c: () => 1, d: p }`)).toEqual([
			"[string]: number | C | (() => number)",
		]);
		expect(indexesOf(`{ [k]: 1, d: new C(), c: () => 1 }`)).toEqual([
			"[string]: number | C | (() => number)",
		]);
		expect(indexesOf(`{ [k]: x, c: (a: string) => 1 }`)).toEqual([
			"[string]: A | ((string) => number)",
		]);

		expect(indexesOf(`{ [k]: () => 1, z: len }`)).toEqual([
			"[string]: Len | (() => number)",
		]);

		// Beside an array too, where the class is apart from that.
		expect(
			indexesOf(`{ [k]: p, c: (a: string) => 1, d: [1], e: "s" }`),
		).toEqual(["[string]: string | number[] | C | ((string) => number)"]);
	});

	it("lists the one of two functions whose parameters begin with the other's", () => {
		expect(
			indexesOf(`{ [k]: 1, y: (a: string) => a, z: () => "s" }`),
		).toEqual(["[string]: number | ((string) => string)"]);
		expect(
			indexesOf(`{ [k]: 1, z: () => "s", y: (a: string) => a }`),
		).toEqual(["[string]: number | ((string) => string)"]);

		// The longest of several, wherever it is written.
		expect(
			indexesOf(
				`{ [k]: 1, e: (a: string, b: number) => 3, d: () => 1, c: (a: string) => 2 }`,
			),
		).toEqual(["[string]: number | ((string, number) => number)"]);
		expect(
			indexesOf(
				`{ [k]: 1, d: () => 1, c: (a: string) => 2, e: (a: string, b: number) => 3 }`,
			),
		).toEqual(["[string]: number | ((string, number) => number)"]);

		// Beside an array and a class, as one function is.
		expect(
			indexesOf(`{ [k]: [1], c: (a: string) => 2, d: () => 1, s: "x" }`),
		).toEqual(["[string]: string | number[] | ((string) => number)"]);
		expect(
			indexesOf(`{ [k]: new C(), c: (a: string) => 2, d: () => 1 }`),
		).toEqual(["[string]: C | ((string) => number)"]);
	});

	it("lists the one of two functions an optional parameter makes the wider", () => {
		// One with no parameter is a subtype of one that may take one.
		expect(
			indexesOf(`{ [k]: 1, c: () => 2, e: (a?: number) => 3 }`),
		).toEqual(["[string]: number | ((number | undefined) => number)"]);
		expect(
			indexesOf(`{ [k]: 1, e: (a?: number) => 3, c: () => 2 }`),
		).toEqual(["[string]: number | ((number | undefined) => number)"]);

		// One that may leave it out is a subtype of one that may not.
		expect(
			indexesOf(`{ [k]: 1, c: (a: number) => 2, e: (a?: number) => 3 }`),
		).toEqual(["[string]: number | ((number) => number)"]);
		expect(
			indexesOf(`{ [k]: 1, c: (a?: number) => 2, e: (a: number) => 3 }`),
		).toEqual(["[string]: number | ((number) => number)"]);

		// The longer of two, whatever each may leave out.
		expect(
			indexesOf(
				`{ [k]: 1, c: () => 2, e: (a: number, b?: string) => 3 }`,
			),
		).toEqual([
			"[string]: number | ((number, string | undefined) => number)",
		]);

		// Two written alike are one type.
		expect(
			indexesOf(`{ [k]: 1, c: (a?: number) => 2, e: (a?: number) => 3 }`),
		).toEqual(["[string]: number | ((number | undefined) => number)"]);
		expect(
			indexesOf(
				`{ [k]: 1, c: (a?: number) => 2, e: (a?: number, b?: string) => 3 }`,
			),
		).toEqual([
			"[string]: number | ((number | undefined, string | undefined) => number)",
		]);
		expect(
			indexesOf(
				`{ [k]: 1, c: (a?: number) => 2, e: (a: number, b: string) => 3, f: () => 4 }`,
			),
		).toEqual(["[string]: number | ((number, string) => number)"]);
	});

	it("is not known for two functions neither of which is the wider", () => {
		for (const literal of [
			`{ [k]: 1, c: (a: number) => 2, e: (a?: number, b?: string) => 3 }`,
			`{ [k]: 1, c: (a: string) => 2, e: (a?: number) => 3 }`,
			`{ [k]: 1, c: (a: C) => 2, e: (a?: C) => 3 }`,
		]) {
			expect(indexesOf(literal), literal).toEqual(["[string]: ?"]);
		}
	});

	it("lists the one with a rest parameter that stands for the other's", () => {
		// Every parameter the other has is one of the rest's elements.
		for (const literal of [
			`{ [k]: 1, c: () => 2, e: (...a: number[]) => 3 }`,
			`{ [k]: 1, e: (...a: number[]) => 3, c: () => 2 }`,
			`{ [k]: 1, c: (a: number) => 2, e: (...a: number[]) => 3 }`,
			`{ [k]: 1, c: (a?: number) => 2, e: (...a: number[]) => 3 }`,
			`{ [k]: 1, c: () => 2, d: (a: number, b: number) => 2, e: (...a: number[]) => 3 }`,
			`{ [k]: 1, e: (...a: number[]) => 3, c: () => 2, d: (a: number) => 2 }`,
			`{ [k]: 1, e: (...a: number[]) => 3, f: (...b: number[]) => 4 }`,
		]) {
			expect(indexesOf(literal), literal).toEqual([
				"[string]: number | ((number[]) => number)",
			]);
		}

		// The ones before it are compared as any others are.
		for (const literal of [
			`{ [k]: 1, c: (a: number, b: number) => 2, e: (x: number, ...a: number[]) => 3 }`,
			`{ [k]: 1, c: (a?: number) => 2, e: (x: number, ...a: number[]) => 3 }`,
			`{ [k]: 1, e: (x: number, ...a: number[]) => 3, c: () => 2 }`,
		]) {
			expect(indexesOf(literal), literal).toEqual([
				"[string]: number | ((number, number[]) => number)",
			]);
		}

		expect(
			indexesOf(
				`{ [k]: 1, c: (a: number) => 2, e: (x: number, y: number, ...a: number[]) => 3 }`,
			),
		).toEqual([
			"[string]: number | ((number, number, number[]) => number)",
		]);
	});

	it("is not known beside a rest parameter that stands for another type", () => {
		for (const literal of [
			`{ [k]: 1, c: (a: string) => 2, e: (...a: number[]) => 3 }`,
			`{ [k]: 1, c: (a: number, b: string) => 2, e: (x: number, ...a: number[]) => 3 }`,
			`{ [k]: 1, c: (a: number) => 2, e: (x?: number, ...a: number[]) => 3 }`,
			`{ [k]: 1, c: () => "x", e: (...a: number[]) => 3 }`,
			`{ [k]: 1, e: (...a: number[]) => 3, f: (x: number, ...b: number[]) => 4 }`,
			`{ [k]: 1, f: (x: number, ...b: number[]) => 4, e: (...a: number[]) => 3 }`,
			`{ [k]: 1, c: () => 2, e: (...a: (number | string)[]) => 3 }`,
			`{ [k]: 1, c: (a: C) => 2, e: (...a: C[]) => 3 }`,
		]) {
			expect(indexesOf(literal), literal).toEqual(["[string]: ?"]);
		}
	});

	it("lists a function with no parameter beside the primitives", () => {
		expect(indexesOf(`{ [k]: 1, y: () => 1 }`)).toEqual([
			"[string]: number | (() => number)",
		]);
		expect(indexesOf(`{ [k]: () => 1 }`)).toEqual([
			"[string]: () => number",
		]);
		expect(indexesOf(`{ [k]: "a", y: function () { return 1; } }`)).toEqual(
			["[string]: string | (() => number)"],
		);
		expect(indexesOf(`{ [k]: 1, y() {} }`)).toEqual([
			"[string]: number | (() => void)",
		]);

		// Two that return the same are one type.
		expect(indexesOf(`{ [k]: 1, y: () => 1, z: () => 2 }`)).toEqual([
			"[string]: number | (() => number)",
		]);

		// After an array, and before `null` and `undefined`.
		expect(indexesOf(`{ [k]: [1], y: () => "s" }`)).toEqual([
			"[string]: number[] | (() => string)",
		]);
		expect(indexesOf(`{ [k]: null, y: () => true, z: undefined }`)).toEqual(
			["[string]: (() => boolean) | null | undefined"],
		);

		// Under a number and under a symbol as under a string.
		expect(indexesOf(`{ [n]: () => 1, 0: 2, z: "x" }`)).toEqual([
			"[number]: number | (() => number)",
		]);
		expect(indexesOf(`{ [k]: 1, [s]: () => 1 }`)).toEqual([
			"[string]: number",
			"[symbol]: () => number",
		]);

		// Beside `{}` it is a subtype of that, as it was.
		expect(indexesOf(`{ [k]: 1, y: () => 1, z: {} }`)).toEqual([
			"[string]: {}",
		]);
	});

	it("lists a class or an interface beside an array neither is a subtype of", () => {
		expect(indexesOf(`{ [k]: [1], z: new C() }`)).toEqual([
			"[string]: number[] | C",
		]);
		expect(indexesOf(`{ [k]: x, b: ["a"] }`)).toEqual([
			"[string]: string[] | A",
		]);
		expect(indexesOf(`{ [k]: [1], z: p, b: 2, c: null }`)).toEqual([
			"[string]: number | number[] | C | null",
		]);

		/*
		 * Not one an array may be a subtype of, which declares nothing
		 * an array lacks, nor one that may be a subtype of an array,
		 * which extends something or declares a `length`.
		 */
		for (const literal of [
			`{ [k]: [1], z: e }`,
			`{ [k]: [1], z: new None() }`,
			`{ [k]: [1], z: new Stat() }`,
			`{ [k]: [1], z: new Sub() }`,
			`{ [k]: [1], z: len }`,
			`{ [k]: [1], z: opt }`,
			`{ [k]: [1], z: pusher }`,
			`{ [k]: [1], z: p, b: x }`,
		]) {
			expect(indexesOf(literal)).toEqual(["[string]: ?"]);
		}
	});
});
