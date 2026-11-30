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
	query: "awaitedTypeIdById",
): string | null {
	const fixture = typesOf(code);
	const name = /^[\w$]+/u.exec(snippet)![0];
	const start = code.indexOf(snippet);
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
