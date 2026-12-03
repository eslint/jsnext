/**
 * @fileoverview A member under a symbol the file made, `{ [key]: 1 }` for
 * a `key` that is a `unique symbol`: listed under the symbol's name,
 * `[key]`, for an object literal and a class, where one name tells the
 * symbol apart.
 */

import { describe, expect, it } from "vitest";
import { toAST } from "../../src/index.js";
import { typesOf } from "./helpers.js";

/**
 * What the queries list for every expression statement of a program.
 * @param code The source text.
 * @returns The property names of each, and its index signatures as
 *      `[key]: type`, in source order.
 */
function listed(
	code: string,
): { names: string[] | null; indexes: string[] | null }[] {
	const { queries, parsed } = typesOf(code);
	const found: { names: string[] | null; indexes: string[] | null }[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			const indexes = queries.getIndexSignatures(statement.expression);

			found.push({
				names: queries.getPropertyNames(statement.expression),
				indexes:
					indexes &&
					indexes.map(
						index =>
							`[${queries.typeToStringById(index.keyTypeId)}]: ${queries.typeToStringById(index.typeId)}`,
					),
			});
		}
	}

	return found;
}

/**
 * The property names of every expression statement of a program.
 * @param code The source text.
 * @returns The names of each, in source order.
 */
function namesOf(code: string): (string[] | null)[] {
	return listed(code).map(entry => entry.names);
}

describe("a member under a symbol the file made", () => {
	it("is listed by the symbol's name for an object literal", () => {
		expect(
			namesOf(
				`declare const key: unique symbol; const made = Symbol(); const viaFor = Symbol.for("x");
const o = { [key]: 1 }; const p = { [made]: "s", [viaFor]: 2 }; const q = { [key]: 1, [made]: 2, [Symbol.iterator]: 3 };
o; p; q;`,
			),
		).toEqual([
			["[key]"],
			["[made]", "[viaFor]"],
			["[key]", "[made]", "[Symbol.iterator]"],
		]);
	});

	it("is listed for a class, after the members it names", () => {
		expect(
			namesOf(
				`declare const key: unique symbol; const made = Symbol("m");
class C { [key] = 1; [made]() {} x = 1 }
declare const c: C; c;`,
			),
		).toEqual([["x", "[key]", "[made]"]]);
	});

	it("is listed beside a spread and through one", () => {
		expect(
			namesOf(
				`declare const key: unique symbol; const base = { [key]: 1, a: 2 };
const o = { ...base, b: 3 }; const p = { [key]: "x", ...base };
o; p;`,
			),
		).toEqual([
			["b", "a", "[key]"],
			["[key]", "a"],
		]);
	});

	it("types a symbol's index signature, and is no part of a string's", () => {
		expect(
			listed(
				`declare const key: unique symbol; declare const sym: symbol; declare const text: string;
const o = { [key]: 1, [sym]: "s" }; const p = { [key]: 1, [text]: true, a: null };
o; p;`,
			),
		).toEqual([
			{ names: ["[key]"], indexes: ["[symbol]: string | number"] },
			{ names: ["a", "[key]"], indexes: ["[string]: boolean | null"] },
		]);
	});

	it("is no member where the key is a copy of the symbol", () => {
		// A symbol kept in another name is a plain `symbol` there.
		expect(
			listed(
				`declare const key: unique symbol; const copy = key; let loose = Symbol(); const [first] = [Symbol()];
const a = { [copy]: 1 }; const b = { [loose]: 1 }; const c = { [first]: 1 };
a; b; c;`,
			),
		).toEqual([
			{ names: [], indexes: ["[symbol]: number"] },
			{ names: [], indexes: ["[symbol]: number"] },
			{ names: [], indexes: ["[symbol]: number"] },
		]);
	});

	it("is not listed where one name does not tell the symbol apart", () => {
		// Two symbols of one name, and a name written with an escape.
		expect(
			namesOf(
				`declare const key: unique symbol; function f() { const key = Symbol(); return { [key]: 1 }; }
const o = { [key]: 2 };
o; f();`,
			),
		).toEqual([null, null]);
		expect(
			namesOf(
				"declare const k\\u0065y: unique symbol; const o = { [k\\u0065y]: 1 }; o;",
			),
		).toEqual([null]);
	});

	it("is not listed for a symbol a class declares or a type's own key", () => {
		expect(
			namesOf(
				`class K { static readonly s: unique symbol = Symbol(); }
declare const key: unique symbol; interface I { [key]: 1 } type L = { [key]: 1 };
declare const i: I; declare const l: L; const o = { [K.s]: 1 };
o; i; l;`,
			),
		).toEqual([null, null, null]);
	});

	it("has no type of its own", () => {
		const code = `declare const key: unique symbol; const o = { [key]: 1 }; o;`;
		const { queries } = typesOf(code);
		const start = code.lastIndexOf("o;");
		const node = { type: "Identifier", start, end: start + 1 } as const;

		expect(queries.getPropertyNames(node)).toEqual(["[key]"]);
		expect(queries.getPropertyTypeId(node, "[key]")).toBe(0);
	});
});
