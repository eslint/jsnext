/**
 * @fileoverview The queries that answer with a type made from another:
 * what `await` makes of a type, a type without `null` and `undefined`,
 * and the primitive a literal type belongs to. A query reads the buffer
 * and cannot add a type to it, so each answers with a type the buffer
 * already holds where it can, with a union it makes for itself where
 * the answer is one the buffer has no record of, and with `TYPE_NONE` —
 * "no idea" — where the answer cannot be known from one file.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	TYPE_NONE,
	Types,
} from "../../src/index.js";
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
		expect(awaitedAt(code, "mixed;")).toBe("string | number");
		expect(awaitedAt(code, "partly;")).toBe("string | boolean");
	});

	it("makes the union of what each constituent awaits to", () => {
		const code = `interface Row { id: number }
enum Color { Red, Green }
declare const nested: Promise<string | number> | boolean;
declare const deep: Promise<Promise<string> | number> | null;
declare const rows: Promise<Row> | Promise<Row[]> | undefined;
declare const sides: Promise<true> | Promise<false>;
declare const one: Promise<true> | Promise<false> | boolean;
declare const digits: Promise<1> | Promise<2>;
declare const covered: Promise<"a"> | Promise<1> | string;
declare const anything: Promise<any> | string;
declare const unknowable: Promise<unknown> | string;
declare const nothing: Promise<never> | string | number;
declare const empty: Promise<void> | Promise<undefined>;
nested; deep; rows; sides; one; digits; covered; anything; unknowable;
nothing; empty;`;

		expect(awaitedAt(code, "nested;")).toBe("string | number | boolean");
		expect(awaitedAt(code, "deep;")).toBe("string | number | null");
		expect(awaitedAt(code, "rows;")).toBe("Row | Row[] | undefined");

		// As the checker reduces a union it maps.
		expect(awaitedAt(code, "sides;")).toBe("boolean");
		expect(awaitedAt(code, "one;")).toBe("boolean");
		expect(awaitedAt(code, "digits;")).toBe("1 | 2");
		expect(awaitedAt(code, "covered;")).toBe("string | 1");
		expect(awaitedAt(code, "anything;")).toBe("any");
		expect(awaitedAt(code, "unknowable;")).toBe("unknown");
		expect(awaitedAt(code, "nothing;")).toBe("string | number");
		expect(awaitedAt(code, "empty;")).toBe("void | undefined");
	});

	it("lists one type once, however often it was written", () => {
		const code = `interface Row { id: number }
interface Box<T> { value: T }
declare const rows: Row[] | Promise<Row[]> | null;
declare const lists: readonly Row[] | Promise<readonly Row[]>;
declare const boxes: Box<string> | Promise<Box<string>> | Promise<Box<number>>;
declare const nested: Box<Row[]> | Promise<Box<Row[]>> | undefined;
declare const literals: { a: 1 } | Promise<{ a: 1 }>;
rows; lists; boxes; nested; literals;`;

		expect(awaitedAt(code, "rows;")).toBe("Row[] | null");
		expect(awaitedAt(code, "lists;")).toBe("readonly Row[]");

		// One name with other type arguments is another type.
		expect(awaitedAt(code, "boxes;")).toBe("Box<string> | Box<number>");
		expect(awaitedAt(code, "nested;")).toBe("Box<Row[]> | undefined");

		// Two object types written out are two types to the checker too.
		expect(awaitedAt(code, "literals;")).toBe("{ a: 1 } | { a: 1 }");
	});

	it("answers TYPE_NONE for a union the checker may reduce further", () => {
		const code = `enum Color { Red, Green }
declare const sym: unique symbol;
declare const member: Promise<Color.Red> | Color;
declare const members: Promise<Color.Red> | Promise<Color.Green>;
declare const numeric: Promise<Color> | number;
declare const matched: Promise<\`a\${string}\`> | Promise<"ab">;
declare const spelled: Promise<1> | Promise<1.0>;
declare const big: Promise<1n> | Promise<0x1n>;
declare const unique: Promise<typeof sym> | symbol;
member; members; numeric; matched; spelled; big; unique;`;

		for (const name of [
			"member",
			"members",
			"numeric",
			"matched",
			"spelled",
			"big",
			"unique",
		]) {
			expect(awaitedAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers with one union however often it is asked", () => {
		const code = `declare const a: Promise<string> | Promise<number>;
declare const b: Promise<string> | number;
declare const c: Promise<number> | string;
a; b; c;`;
		const fixture = typesOf(code);
		const awaited = (name: string): number => {
			const start = code.lastIndexOf(`${name};`);

			return fixture.queries.getAwaitedTypeId({
				type: "Identifier",
				start,
				end: start + 1,
			});
		};

		expect(awaited("a")).not.toBe(TYPE_NONE);
		expect(awaited("a")).toBe(awaited("a"));
		expect(awaited("b")).toBe(awaited("a"));

		// The same constituents in another order are another union.
		expect(awaited("c")).not.toBe(awaited("a"));
		expect(fixture.queries.typeToStringById(awaited("c"))).toBe(
			"string | number",
		);
	});

	it("answers every query about a union it made", () => {
		const code = `declare const a: Promise<string> | Promise<number> | Promise<null>;
a;`;
		const fixture = typesOf(code);
		const { queries } = fixture;
		const start = code.lastIndexOf("a;");
		const made = queries.getAwaitedTypeId({
			type: "Identifier",
			start,
			end: start + 1,
		});

		expect(queries.typeToStringById(made)).toBe("string | number | null");
		expect(
			queries
				.constituentTypeIds(made)
				.map(part => queries.typeToStringById(part)),
		).toEqual(["string", "number", "null"]);
		expect(queries.mayBeNullishById(made)).toBe(true);
		expect(queries.isNullishById(made)).toBe(false);
		expect(queries.isTypeOfById(made, "string")).toBe(false);
		expect(queries.resolveTypeId(made)).toBe(made);
		expect(queries.awaitedTypeIdById(made)).toBe(made);
		expect(queries.typeNameById(made)).toBeNull();

		// And a query asked of it answers with another.
		expect(
			queries.typeToStringById(queries.nonNullableTypeIdById(made)),
		).toBe("string | number");
	});

	it("answers with a type parameter whose constraint admits no thenable", () => {
		const code = `enum Level { Low, High }
function f<S extends string, N extends number | boolean, L extends "a" | "b", E extends Level, Q extends S>(
	text: S, either: N, letter: L, level: E, chained: Q,
) { text; either; letter; level; chained; }`;

		expect(awaitedAt(code, "text;")).toBe("S");
		expect(awaitedAt(code, "either;")).toBe("N");
		expect(awaitedAt(code, "letter;")).toBe("L");
		expect(awaitedAt(code, "level;")).toBe("E");
		expect(awaitedAt(code, "chained;")).toBe("Q");
	});

	it("answers TYPE_NONE for a type parameter that may be given a promise", () => {
		const code = `interface Row { id: number }
function f<T, O extends {}, U extends unknown, P extends Promise<string>, A extends string[], R extends Row, M extends string | Row>(
	open: T, empty: O, anything: U, promise: P, list: A, row: R, mixed: M,
) { open; empty; anything; promise; list; row; mixed; }`;

		for (const name of [
			"open",
			"empty",
			"anything",
			"promise",
			"list",
			"row",
			"mixed",
		]) {
			expect(awaitedAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers with what a then of the type's own fulfills with", () => {
		const code = `interface Thenable { then(done: (value: string) => void): void }
interface Inherits extends Thenable { extra: number }
interface Generic<T> { then(done: (value: T) => void, fail?: (error: unknown) => void): void }
interface Optional { then(done?: ((value: number) => void) | null): void }
interface Chained { then(done: (value: Promise<boolean>) => void): void }
type Literal = { then(done: (value: 1) => void): void };
declare const thenable: Thenable;
declare const inherits: Inherits;
declare const generic: Generic<string>;
declare const nested: Generic<Promise<string>>;
declare const optional: Optional;
declare const chained: Chained;
declare const literal: Literal;
thenable; inherits; generic; nested; optional; chained; literal;`;

		expect(awaitedAt(code, "thenable;")).toBe("string");
		expect(awaitedAt(code, "inherits;")).toBe("string");
		expect(awaitedAt(code, "generic;")).toBe("string");
		expect(awaitedAt(code, "nested;")).toBe("string");
		expect(awaitedAt(code, "optional;")).toBe("number");
		expect(awaitedAt(code, "chained;")).toBe("boolean");
		expect(awaitedAt(code, "literal;")).toBe("1");
	});

	it("answers TYPE_NONE for a then it cannot read one value off", () => {
		const code = `interface Thenable { then(done: (value: string) => void): void }
interface NoCallback { then(): void }
interface NotCalled { then: number }
interface Overloaded { then(done: (value: string) => void): void; then(done: (value: number) => void, extra: number): void }
interface OptionalValue { then(done: (value?: string) => void): void }
interface RestValue { then(done: (...value: string[]) => void): void }
interface RestCallback { then(...done: ((value: string) => void)[]): void }
interface WithThis { then(this: Thenable, done: (value: string) => void): void }
interface CallbackThis { then(done: (this: Thenable, value: string) => void): void }
interface NoValue { then(done: () => void): void }
interface Either { then(done: ((value: string) => void) | ((value: number) => void)): void }
interface Unbound<T> { then(done: (value: T) => void): void }
declare const noCallback: NoCallback;
declare const notCalled: NotCalled;
declare const overloaded: Overloaded;
declare const optionalValue: OptionalValue;
declare const restValue: RestValue;
declare const restCallback: RestCallback;
declare const withThis: WithThis;
declare const callbackThis: CallbackThis;
declare const noValue: NoValue;
declare const either: Either;
declare const unbound: Unbound;
noCallback; notCalled; overloaded; optionalValue; restValue; restCallback;
withThis; callbackThis; noValue; either; unbound;`;

		for (const name of [
			"noCallback",
			"notCalled",
			"overloaded",
			"optionalValue",
			"restValue",
			"restCallback",
			"withThis",
			"callbackThis",
			"noValue",
			"either",
			"unbound",
		]) {
			expect(awaitedAt(code, `${name};`)).toBeNull();
		}
	});

	it("awaits a class that extends Promise as its base", () => {
		const code = `class Task<T> extends Promise<T> {}
class Fixed extends Promise<string> {}
class Sub<X> extends Task<X> {}
class Counted extends Task<number> {}
class Twice extends Promise<Promise<number>> {}
class Rows extends Promise<string[]> {}
interface Like<T> extends PromiseLike<T> {}
declare const task: Task<string>;
declare const fixed: Fixed;
declare const sub: Sub<boolean>;
declare const counted: Counted;
declare const twice: Twice;
declare const rows: Rows;
declare const like: Like<number>;
declare const inner: Task<Task<number>>;
task; fixed; sub; counted; twice; rows; like; inner;`;

		expect(awaitedAt(code, "task;")).toBe("string");
		expect(awaitedAt(code, "fixed;")).toBe("string");
		expect(awaitedAt(code, "sub;")).toBe("boolean");
		expect(awaitedAt(code, "counted;")).toBe("number");
		expect(awaitedAt(code, "twice;")).toBe("number");
		expect(awaitedAt(code, "rows;")).toBe("string[]");
		expect(awaitedAt(code, "like;")).toBe("number");
		expect(awaitedAt(code, "inner;")).toBe("number");
	});

	it("answers TYPE_NONE for a Promise subclass it cannot follow", () => {
		const code = `class Listed<T> extends Promise<T[]> {}
class Boxed<T> extends Promise<{ value: T }> {}
class Overridden<T> extends Promise<T> { then(): any { return 1; } }
class Merged<T> extends Promise<T> {}
interface Merged<T> { extra: number }
class Bare<T> extends Promise<T> {}
interface Two<T> extends PromiseLike<T>, Iterable<T> {}
class Mixed extends mixin(Promise) {}
declare const listed: Listed<string>;
declare const boxed: Boxed<string>;
declare const overridden: Overridden<string>;
declare const merged: Merged<string>;
declare const bare: Bare;
declare const two: Two<number>;
declare const mixed: Mixed;
listed; boxed; overridden; merged; bare; two; mixed;`;

		for (const name of [
			"listed",
			"boxed",
			"overridden",
			"merged",
			"bare",
			"two",
			"mixed",
		]) {
			expect(awaitedAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers TYPE_NONE for what may be a thenable", () => {
		const code = `import { Far } from "./far.js";
declare const far: Far;
declare const missing: Missing;
declare const bare: Promise;
declare const utility: ReturnType<() => Promise<string>>;
declare const crossed: { a: 1 } & { b: 2 };
function f<T>(open: T, wrapped: Promise<T>) { open; wrapped; }
far; missing; bare; utility; crossed;
untyped;`;

		for (const name of [
			"far",
			"missing",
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

	it("awaits a name from another file whose buffer is given", () => {
		const other = `export type Pending = Promise<string>;
export type Either = string | Promise<string>;
export interface Thenable { then(done: (value: number) => void): void }
export interface Row { id: number }
export class Task<T> extends Promise<T> {}`;
		const code = `import { Pending, Either, Thenable, Row, Task } from "./other.js";
declare const pending: Pending;
declare const either: Either;
declare const thenable: Thenable;
declare const row: Row;
declare const task: Task<string>;
pending; either; thenable; row; task;`;

		/**
		 * What `await` makes of an identifier's type in the importing file.
		 * @param name The identifier.
		 * @param given Whether the other file's buffer is given.
		 * @returns The rendered type, or `null`.
		 */
		function importedAt(name: string, given: boolean): string | null {
			const exporting = parse(other);
			const parsed = parse(code);
			const options = { sourceType: "module" as const };
			const types = new Types(
				inferTypes(
					parsed,
					analyze(parsed, options),
					given
						? {
								imports: {
									"./other.js": inferTypes(
										exporting,
										analyze(exporting, options),
									),
								},
							}
						: {},
				),
				parsed,
			);
			const start = code.lastIndexOf(`${name};`);
			const awaited = types.getAwaitedTypeId({
				type: "Identifier",
				start,
				end: start + name.length,
			});

			return awaited === TYPE_NONE
				? null
				: types.typeToStringById(awaited);
		}

		expect(importedAt("pending", true)).toBe("string");
		expect(importedAt("either", true)).toBe("string");
		expect(importedAt("thenable", true)).toBe("number");
		expect(importedAt("row", true)).toBe("Row");

		// A class is copied with the `Promise` it extends, and is followed.
		expect(importedAt("task", true)).toBe("string");

		for (const name of ["pending", "either", "thenable", "row", "task"]) {
			expect(importedAt(name, false)).toBeNull();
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

	it("makes the union of the constituents left", () => {
		const code = `enum Color { Red, Green, Blue }
interface Row { id: number }
type Maybe = string | null;
type Name = "a" | undefined;
declare const several: string | number | null;
declare const both: string | number | undefined | null;
declare const members: Color.Red | Color.Green | null;
declare const rows: Row | Row[] | undefined;
declare const named: Maybe | number;
declare const names: Maybe | Name | number;
declare const whole: Maybe;
several; both; members; rows; named; names; whole;`;

		expect(nonNullableAt(code, "several;")).toBe("string | number");
		expect(nonNullableAt(code, "both;")).toBe("string | number");
		expect(nonNullableAt(code, "members;")).toBe("Color.Red | Color.Green");
		expect(nonNullableAt(code, "rows;")).toBe("Row | Row[]");

		// A union behind a name gives up its constituents.
		expect(nonNullableAt(code, "named;")).toBe("string | number");
		expect(nonNullableAt(code, "names;")).toBe("string | number");
		expect(nonNullableAt(code, "whole;")).toBe("string");
	});

	it("keeps apart one name written with other type arguments", () => {
		const code = `interface Unary<T extends string> { operator: T }
type Minus = Unary<"-">;
type Plus = Unary<"+">;
type Sign = Minus | Plus;
type Left = "a" | (string & {});
type Right = "b" | (string & {});
declare const sign: Sign | number | null;
declare const side: Left | Right;
sign; side;`;

		expect(nonNullableAt(code, "sign;")).toBe("number | Minus | Plus");

		// And the empty object type, written twice, is listed once.
		expect(derivedAt(code, "side;", "baseTypeOfLiteralIdById")).toBe(
			"string | (string & {})",
		);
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
		expect(baseAt(code, "mixed;")).toBe("string | number");
		expect(baseAt(code, "partly;")).toBe("string | number");
	});

	it("makes the union of what each constituent belongs to", () => {
		const code = `enum Color { Red, Green }
enum Side { Left = "l", Right = "r" }
interface Row { id: number }
type Name = "x" | "y";
declare const many: "a" | "b" | 1 | 2;
declare const nullable: "a" | 1 | null;
declare const flag: true | 1;
declare const big: 1n | "a";
declare const object: Row | "a" | 1;
declare const enums: Color.Red | Side.Left;
declare const named: Name | 1;
many; nullable; flag; big; object; enums; named;`;

		expect(baseAt(code, "many;")).toBe("string | number");
		expect(baseAt(code, "nullable;")).toBe("string | number | null");
		expect(baseAt(code, "flag;")).toBe("number | boolean");
		expect(baseAt(code, "big;")).toBe("string | bigint");
		expect(baseAt(code, "object;")).toBe("string | number | Row");
		expect(baseAt(code, "enums;")).toBe("Color | Side");
		expect(baseAt(code, "named;")).toBe("string | number");
	});

	it("answers TYPE_NONE for an enum beside string or number", () => {
		const code = `enum Color { Red, Green }
declare const a: Color.Red | "a";
declare const b: Color.Red | 1;
a; b;`;

		// A numeric enum is dropped beside number, and which it is is unread.
		expect(baseAt(code, "a;")).toBeNull();
		expect(baseAt(code, "b;")).toBeNull();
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
