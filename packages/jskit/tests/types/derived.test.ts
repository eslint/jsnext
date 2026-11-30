/**
 * @fileoverview The queries that answer with a type made from another:
 * what `await` makes of a type, a type without `null` and `undefined`,
 * and the primitive a literal type belongs to. A query reads the buffer
 * and cannot add a type to it, so each answers with a type the buffer
 * already holds, and with `TYPE_NONE` — "no idea" — where the answer is
 * a type it does not hold or cannot be known from one file.
 */

import { describe, expect, it } from "vitest";
import { TYPE_NONE } from "../../src/index.js";
import { typesOf } from "./helpers.js";

/**
 * Renders what a query makes of the type an identifier has.
 * @param code The source text.
 * @param snippet The identifier's text, with enough after it to be found.
 * @param query Which query to ask.
 * @returns The rendered answer, or `null` for `TYPE_NONE`.
 */
function derivedAt(
	code: string,
	snippet: string,
	query:
		| "awaitedTypeIdById"
		| "nonNullableTypeIdById"
		| "baseTypeOfLiteralIdById",
): string | null {
	const fixture = typesOf(code);
	const name = /^[\w$]+/u.exec(snippet)![0];

	// The name on its own, and not the end of a longer word.
	const start = new RegExp(`(?<![\\w$])${name};`, "u").exec(code)!.index;
	const type = fixture.queries.getTypeId({
		type: "Identifier",
		start,
		end: start + name.length,
	});
	const answer = fixture.queries[query](type);

	return answer === TYPE_NONE
		? null
		: fixture.queries.typeToStringById(answer);
}

describe("the type await makes of a type", () => {
	/**
	 * What `await` makes of the type an identifier has.
	 * @param code The source text.
	 * @param snippet The identifier's text.
	 * @returns The rendered type, or `null`.
	 */
	function awaitedAt(code: string, snippet: string): string | null {
		return derivedAt(code, snippet, "awaitedTypeIdById");
	}

	it("unwraps a promise, however deep", () => {
		const code = `declare const one: Promise<string>;
declare const two: Promise<Promise<number>>;
declare const like: PromiseLike<boolean>;
declare const none: Promise<void>;
one; two; like; none;`;

		expect(awaitedAt(code, "one;")).toBe("string");
		expect(awaitedAt(code, "two;")).toBe("number");
		expect(awaitedAt(code, "like;")).toBe("boolean");
		expect(awaitedAt(code, "none;")).toBe("void");
	});

	it("unwraps through an alias and to a type of the file", () => {
		const code = `interface Row { id: number }
type Pending = Promise<Row>;
type Later<T> = Promise<T>;
declare const pending: Pending;
declare const later: Later<string[]>;
pending; later;`;

		expect(awaitedAt(code, "pending;")).toBe("Row");
		expect(awaitedAt(code, "later;")).toBe("string[]");
	});

	it("answers with the type itself for what is no thenable", () => {
		const code = `interface Row { id: number }
class Box { value = 1; }
enum Color { Red }
declare const text: string;
declare const literal: "a";
declare const nothing: null;
declare const row: Row;
declare const list: Promise<string>[];
declare const pair: [number, string];
declare const map: Map<string, Promise<number>>;
declare const call: () => Promise<string>;
declare const color: Color;
declare const anything: any;
const box = new Box();
text; literal; nothing; row; list; pair; map; call; color; anything; box;`;

		expect(awaitedAt(code, "text;")).toBe("string");
		expect(awaitedAt(code, "literal;")).toBe('"a"');
		expect(awaitedAt(code, "nothing;")).toBe("null");
		expect(awaitedAt(code, "row;")).toBe("Row");
		expect(awaitedAt(code, "list;")).toBe("Promise<string>[]");
		expect(awaitedAt(code, "pair;")).toBe("[number, string]");
		expect(awaitedAt(code, "map;")).toBe("Map<string, Promise<number>>");
		expect(awaitedAt(code, "call;")).toBe("() => Promise<string>");
		expect(awaitedAt(code, "color;")).toBe("Color");
		expect(awaitedAt(code, "anything;")).toBe("any");
		expect(awaitedAt(code, "box;")).toBe("Box");
	});

	it("answers for a union that awaiting leaves alone or makes one type of", () => {
		const code = `declare const plain: string | number;
declare const either: string | Promise<string>;
declare const both: Promise<string> | PromiseLike<string>;
declare const mixed: Promise<string> | Promise<number>;
declare const partly: boolean | Promise<string>;
plain; either; both; mixed; partly;`;

		expect(awaitedAt(code, "plain;")).toBe("string | number");
		expect(awaitedAt(code, "either;")).toBe("string");
		expect(awaitedAt(code, "both;")).toBe("string");
		expect(awaitedAt(code, "mixed;")).toBeNull();
		expect(awaitedAt(code, "partly;")).toBeNull();
	});

	it("answers TYPE_NONE for what may be a thenable", () => {
		const code = `import { Far } from "./far.js";
interface Thenable { then(resolve: (value: string) => void): void }
interface Inherits extends Thenable { extra: number }
class Custom extends Promise<string> {}
declare const far: Far;
declare const missing: Missing;
declare const thenable: Thenable;
declare const inherits: Inherits;
declare const custom: Custom;
declare const bare: Promise;
declare const utility: ReturnType<() => Promise<string>>;
declare const crossed: { a: 1 } & { b: 2 };
function f<T>(open: T, wrapped: Promise<T>) { open; wrapped; }
far; missing; thenable; inherits; custom; bare; utility; crossed;
untyped;`;

		for (const name of [
			"far",
			"missing",
			"thenable",
			"inherits",
			"custom",
			"bare",
			"utility",
			"crossed",
			"open",
			"wrapped",
			"untyped",
		]) {
			expect(awaitedAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers by node as it does by type", () => {
		const code = `declare const one: Promise<string>;
one;`;
		const fixture = typesOf(code);
		const start = code.lastIndexOf("one;");
		const awaited = fixture.queries.getAwaitedTypeId({
			type: "Identifier",
			start,
			end: start + 3,
		});

		expect(fixture.queries.typeToStringById(awaited)).toBe("string");
	});
});

describe("a type without null and undefined", () => {
	/**
	 * The type an identifier has, without `null` and `undefined`.
	 * @param code The source text.
	 * @param snippet The identifier's text.
	 * @returns The rendered type, or `null`.
	 */
	function nonNullableAt(code: string, snippet: string): string | null {
		return derivedAt(code, snippet, "nonNullableTypeIdById");
	}

	it("answers with the one constituent left", () => {
		const code = `interface Row { id: number }
declare const a: string | null;
declare const b: Row | undefined;
declare const c: null | undefined | boolean;
declare const d: string[] | null;
type Maybe = Map<string, number> | undefined;
declare const e: Maybe;
function f(optional?: number) { optional; }
a; b; c; d; e;`;

		expect(nonNullableAt(code, "a;")).toBe("string");
		expect(nonNullableAt(code, "b;")).toBe("Row");
		expect(nonNullableAt(code, "c;")).toBe("boolean");
		expect(nonNullableAt(code, "d;")).toBe("string[]");
		expect(nonNullableAt(code, "e;")).toBe("Map<string, number>");
		expect(nonNullableAt(code, "optional;")).toBe("number");
	});

	it("answers never where nothing is left", () => {
		const code = `declare const a: null;
declare const b: undefined;
declare const c: null | undefined;
a; b; c;`;

		expect(nonNullableAt(code, "a;")).toBe("never");
		expect(nonNullableAt(code, "b;")).toBe("never");
		expect(nonNullableAt(code, "c;")).toBe("never");
	});

	it("answers with the type itself where it admits neither", () => {
		const code = `interface Row { id: number }
enum Color { Red }
declare const a: string;
declare const b: Row;
declare const c: string | number;
declare const d: () => void;
declare const e: Color;
declare const f: any;
declare const g: never;
declare const h: Promise<null>;
a; b; c; d; e; f; g; h;`;

		expect(nonNullableAt(code, "a;")).toBe("string");
		expect(nonNullableAt(code, "b;")).toBe("Row");
		expect(nonNullableAt(code, "c;")).toBe("string | number");
		expect(nonNullableAt(code, "d;")).toBe("() => void");
		expect(nonNullableAt(code, "e;")).toBe("Color");
		expect(nonNullableAt(code, "f;")).toBe("any");
		expect(nonNullableAt(code, "g;")).toBe("never");
		expect(nonNullableAt(code, "h;")).toBe("Promise<null>");
	});

	it("answers TYPE_NONE where several constituents are left", () => {
		const code = `declare const several: string | number | null;
several;`;
		const fixture = typesOf(code);
		const start = code.lastIndexOf("several;");
		const ref = { type: "Identifier", start, end: start + 7 };
		const type = fixture.queries.getTypeId(ref);

		expect(fixture.queries.getNonNullableTypeId(ref)).toBe(TYPE_NONE);

		// What is left is still there to be read, one at a time.
		expect(
			fixture.queries
				.constituentTypeIds(type)
				.filter(part => !fixture.queries.isNullishById(part))
				.map(part => fixture.queries.typeToStringById(part)),
		).toEqual(["string", "number"]);
	});

	it("answers TYPE_NONE for what may hide a nullable type", () => {
		const code = `import { Far } from "./far.js";
declare const a: Far;
declare const b: Far | null;
declare const c: Missing | undefined;
declare const d: unknown;
declare const e: void;
declare const f: string | void;
declare const g: NonNullable<string | null>;
declare const h: { a: 1 } & { b: 2 };
function k<T>(open: T, maybe: T | null) { open; maybe; }
a; b; c; d; e; f; g; h;
untyped;`;

		for (const name of [
			"a",
			"b",
			"c",
			"d",
			"e",
			"f",
			"g",
			"h",
			"open",
			"maybe",
			"untyped",
		]) {
			expect(nonNullableAt(code, `${name};`)).toBeNull();
		}
	});
});

describe("the type a literal type belongs to", () => {
	/**
	 * The type the type of an identifier widens to.
	 * @param code The source text.
	 * @param snippet The identifier's text.
	 * @returns The rendered type, or `null`.
	 */
	function baseAt(code: string, snippet: string): string | null {
		return derivedAt(code, snippet, "baseTypeOfLiteralIdById");
	}

	it("answers with the primitive a literal belongs to", () => {
		const code = [
			'declare const a: "a";',
			"declare const b: 1;",
			"declare const c: 1n;",
			"declare const d: true;",
			"declare const e: `id-${number}`;",
			'type Name = "x";',
			"declare const f: Name;",
			'const g = "inferred";',
			"a; b; c; d; e; f; g;",
		].join("\n");

		expect(baseAt(code, "a;")).toBe("string");
		expect(baseAt(code, "b;")).toBe("number");
		expect(baseAt(code, "c;")).toBe("bigint");
		expect(baseAt(code, "d;")).toBe("boolean");
		expect(baseAt(code, "e;")).toBe("string");
		expect(baseAt(code, "f;")).toBe("string");
		expect(baseAt(code, "g;")).toBe("string");
	});

	it("answers with the enum for one of its members", () => {
		const code = `enum Color { Red, Green }
enum Named { A = "a" }
declare const red: Color.Red;
declare const named: Named.A;
declare const color: Color;
red; named; color;`;

		expect(baseAt(code, "red;")).toBe("Color");
		expect(baseAt(code, "named;")).toBe("Named");
		expect(baseAt(code, "color;")).toBe("Color");
	});

	it("answers for a union that widens to one type or not at all", () => {
		const code = `declare const names: "a" | "b";
declare const digits: 1 | 2 | 3;
declare const plain: string | number;
declare const mixed: "a" | 1;
declare const partly: "a" | number;
names; digits; plain; mixed; partly;`;

		expect(baseAt(code, "names;")).toBe("string");
		expect(baseAt(code, "digits;")).toBe("number");
		expect(baseAt(code, "plain;")).toBe("string | number");
		expect(baseAt(code, "mixed;")).toBeNull();
		expect(baseAt(code, "partly;")).toBeNull();
	});

	it("answers with the type itself for what is no literal", () => {
		const code = `interface Row { id: number }
declare const a: string;
declare const b: Row;
declare const c: string[];
declare const d: null;
declare const e: () => "a";
function f<T extends "a">(constrained: T) { constrained; }
a; b; c; d; e;`;

		expect(baseAt(code, "a;")).toBe("string");
		expect(baseAt(code, "b;")).toBe("Row");
		expect(baseAt(code, "c;")).toBe("string[]");
		expect(baseAt(code, "d;")).toBe("null");
		expect(baseAt(code, "e;")).toBe('() => "a"');
		expect(baseAt(code, "constrained;")).toBe("T");
	});

	it("answers TYPE_NONE for a name that may be an alias of a literal", () => {
		const code = `import { Far } from "./far.js";
declare const a: Far;
declare const b: Missing;
declare const c: Far | "a";
declare const d: Uppercase<"a">;
a; b; c; d;
untyped;`;

		for (const name of ["a", "b", "c", "d", "untyped"]) {
			expect(baseAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers by node as it does by type", () => {
		const code = `declare const a: "a";
a;`;
		const fixture = typesOf(code);
		const start = code.lastIndexOf("a;");
		const base = fixture.queries.getBaseTypeOfLiteralId({
			type: "Identifier",
			start,
			end: start + 1,
		});

		expect(fixture.queries.typeToStringById(base)).toBe("string");
	});
});
