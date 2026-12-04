/**
 * @fileoverview A member under a symbol the file made, `{ [key]: 1 }` for
 * a `key` that is a `unique symbol`: listed under the symbol's name,
 * `[key]`, where one name tells the symbol apart, with a type that a
 * read `o[key]` has too.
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
 * The type of every expression statement of a program, in source order.
 * @param code The source text.
 * @returns What `typeToString()` answers for each expression.
 */
function statements(code: string): string[] {
	const { queries, parsed } = typesOf(code);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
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

	it("is listed for an interface and a type literal, and not for a symbol a class declares", () => {
		expect(
			namesOf(
				`class K { static readonly s: unique symbol = Symbol(); }
declare const key: unique symbol; const made = Symbol("m"); interface I { [key]: 1; a: 2; [made](): void } type L = { [key]: 1 };
declare const i: I; declare const l: L; const o = { [K.s]: 1 };
o; i; l; o[K.s];`,
			),
		).toEqual([null, ["a", "[key]", "[made]"], ["[key]"], null]);
	});

	it("has a type of its own", () => {
		const code = `declare const key: unique symbol; interface I { readonly [key]?: string } declare const i: I; const o = { [key]: 1 }; o; i;`;
		const { queries } = typesOf(code);
		const at = (text: string) => {
			const start = code.lastIndexOf(text);

			return { type: "Identifier", start, end: start + 1 } as const;
		};

		expect(queries.getPropertyNames(at("o;"))).toEqual(["[key]"]);
		expect(
			queries.typeToStringById(
				queries.getPropertyTypeId(at("o;"), "[key]"),
			),
		).toBe("number");
		expect(
			queries.typeToStringById(
				queries.getPropertyTypeId(at("i;"), "[key]"),
			),
		).toBe("string");
		expect(
			queries.getPropertyDeclaration(at("i;"), "[key]"),
		).not.toBeNull();
	});

	it("is what a read by the symbol has", () => {
		expect(
			statements(
				`declare const key: unique symbol; const made = Symbol("m"); const viaFor = Symbol.for("f");
interface I { [key]: 1; a: 2; [made](): void } type L = { [key]: string; readonly [made]?: number }; class C { [key] = 1; [made]() { return "x"; } x = 1; static [viaFor] = 2 }
declare const i: I; declare const l: L; declare const c: C; const o = { [key]: 1, [made]: "s", a: true, [viaFor]() { return 1; } };
i[key]; i[made]; l[key]; l[made]; c[made]; o[key]; o[made]; o[viaFor];`,
			),
		).toEqual([
			"1",
			"() => void",
			"string",
			"number | undefined",
			"() => string",
			"number",
			"string",
			"() => number",
		]);
	});

	it("is read through a base, a type argument, and an intersection", () => {
		expect(
			statements(
				`declare const key: unique symbol; interface Base { [key]: 1 } interface Sub extends Base { s: 2 } interface G<T> { [key]: T }
declare const sub: Sub; declare const g: G<boolean>; declare const n: Base & { z: 1 };
sub[key]; g[key]; n[key];`,
			),
		).toEqual(["1", "boolean", "1"]);
	});

	it("is not read where the type has no member under the symbol", () => {
		// A member nothing declares, a class's static one, a field with no
		// annotation, and a symbol's index signature are all left alone.
		expect(
			statements(
				`declare const key: unique symbol; declare const other: unique symbol; const viaFor = Symbol.for("f");
interface I { [key]: 1 } class C { [key] = 1; static [viaFor] = 2 } interface Only { [k: symbol]: number }
declare const i: I; declare const c: C; declare const only: Only;
i[other]; i[viaFor]; C[viaFor]; c[key]; only[key];`,
			),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown"]);
	});

	it("is not read where one name does not tell the symbol apart", () => {
		expect(
			statements(
				`declare const key: unique symbol; interface I { [key]: 1 } declare const i: I;
function g() { const key = Symbol(); return { [key]: 2 }; }
const copy = key;
i[key]; i[copy];`,
			),
		).toEqual(["unknown", "unknown"]);
	});

	it("is not known once a spread is written after it", () => {
		// The spread may write over the member; one written after is kept.
		expect(
			statements(
				`declare const key: unique symbol; const base = { [key]: 1, a: 2, [Symbol.toStringTag]: 1 };
const before = { ...base, [key]: "x", [Symbol.toStringTag]: "t" }; const after = { [key]: "x", [Symbol.toStringTag]: "t", ...base }; const both = { [key]: true, ...base, [key]: null };
before[key]; before[Symbol.toStringTag]; after[key]; after[Symbol.toStringTag]; both[key];`,
			),
		).toEqual(["string", "string", "unknown", "unknown", "null"]);
	});
});
