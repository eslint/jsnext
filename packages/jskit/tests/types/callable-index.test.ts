/**
 * @fileoverview The index signatures of a type with a call or a construct
 * signature. Such a type's members are not listed, since a value of it is
 * a function with a function's members besides, and its index signatures
 * are its own all the same.
 */

import { describe, expect, it } from "vitest";
import { typesOf } from "./helpers.js";

const CODE = `interface F { (): void; [k: string]: 1 }
interface G { (): void; [k: symbol]: 1 }
interface H { new (): G; readonly [k: symbol]: 1; a: 2 }
type L = { (): void; [k: symbol]: 1; [k: \`x\${string}\`]: 2 };
interface I { (): void; [Symbol.iterator]: 1 }
interface J { (): void; a: 1 }
interface K extends G { [k: number]: 3 }
type Fn = () => void;
declare const f: F; declare const g: G; declare const h: H; declare const l: L;
declare const i: I; declare const j: J; declare const k: K; declare const m: Fn;
f; g; h; l; i; j; k; m;`;

const fixture = typesOf(CODE);

/**
 * A reference to a name where it is read alone, `name;`.
 * @param name The name.
 * @returns The reference.
 */
function use(name: string): { type: string; start: number; end: number } {
	const start = CODE.lastIndexOf(`${name};`);

	return { type: "Identifier", start, end: start + 1 };
}

/**
 * The index signatures of the type a name has, each rendered.
 * @param name The name.
 * @returns One `[key]: type` for each, after `readonly` where it is, or
 *      `null`.
 */
function indexesOf(name: string): string[] | null {
	const found = fixture.queries.getIndexSignatures(use(name));

	return (
		found &&
		found.map(
			index =>
				`${index.readonly ? "readonly " : ""}[${fixture.queries.typeToStringById(index.keyTypeId)}]: ${fixture.queries.typeToStringById(index.typeId)}`,
		)
	);
}

describe("the index signatures of a type with a call signature", () => {
	it("lists a signature the record holds", () => {
		expect(indexesOf("f")).toEqual(["[string]: 1"]);
	});

	it("lists a signature keyed by a symbol or a pattern", () => {
		expect(indexesOf("g")).toEqual(["[symbol]: 1"]);
		expect(indexesOf("l")).toEqual(["[symbol]: 1", "[`x${string}`]: 2"]);
	});

	it("lists one beside a construct signature", () => {
		expect(indexesOf("h")).toEqual(["readonly [symbol]: 1"]);
	});

	it("lists none for a type that declares none", () => {
		expect(indexesOf("i")).toEqual([]);
		expect(indexesOf("j")).toEqual([]);
	});

	it("lists those of a callable type it extends", () => {
		expect(indexesOf("k")).toEqual(["[number]: 3", "[symbol]: 1"]);
	});

	it("still lists no members for such a type", () => {
		for (const name of ["f", "g", "h", "i", "j", "k"]) {
			expect(fixture.queries.getPropertyNames(use(name))).toBeNull();
		}
	});

	it("declines a function type, which is no record of members", () => {
		expect(indexesOf("m")).toBeNull();
	});
});
