/**
 * @fileoverview The index signatures a member run has no place for —
 * one keyed by a symbol, a template pattern, a union, or a named type —
 * which the buffer lists beside the run, so that a type read from another
 * file's buffer answers for them as the file that declares it does.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	TMF_INDEX_KEYED,
	TMF_READONLY,
	toTypeTree,
	Types,
	TypesBufferReader,
} from "../../src/index.js";

/**
 * The buffer of a file other files import.
 * @param code The file's source text.
 * @returns Its type buffer.
 */
function bufferOf(code: string): ArrayBuffer {
	const parsed = parse(code);

	return inferTypes(parsed, analyze(parsed, { sourceType: "module" }));
}

/**
 * The queries over a file that imports `./far`.
 * @param far The imported file's source text.
 * @param code The importing file's source text.
 * @returns The queries, and a reference to a name where it is read alone.
 */
function importing(
	far: string,
	code: string,
): {
	queries: Types;
	use: (name: string) => { type: string; start: number; end: number };
} {
	const parsed = parse(code);
	const queries = new Types(
		inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
			imports: { "./far": bufferOf(far) },
		}),
		parsed,
	);

	return {
		queries,
		use(name) {
			const start = new RegExp(`(?<![\\w$])${name};`, "u").exec(
				code,
			)!.index;

			return { type: "Identifier", start, end: start + name.length };
		},
	};
}

/**
 * The index signatures of a name, spelled out.
 * @param fixture What `importing()` made.
 * @param name The name.
 * @returns Each signature as text, or `null`.
 */
function indexesOf(
	fixture: ReturnType<typeof importing>,
	name: string,
): string[] | null {
	const { queries } = fixture;
	const signatures = queries.getIndexSignatures(fixture.use(name));

	return signatures === null
		? null
		: signatures.map(
				signature =>
					`${signature.readonly ? "readonly " : ""}[${queries.typeToStringById(signature.keyTypeId)}]: ${queries.typeToStringById(signature.typeId)}`,
			);
}

const FAR = `declare const tag: unique symbol;
export interface Keyed { [key: symbol]: number; a: string }
export interface Pattern { readonly [key: \`data-\${string}\`]: string; b: 1 }
export interface Both { [key: string | number]: boolean }
export interface Named { [key: PropertyKey]: 1 }
export interface Mixed { [key: string]: unknown; [key: symbol]: 2; m: 1 }
export interface Sub extends Keyed { s: 1 }
export type Lit = { [key: symbol]: string; l: 1 };
export interface Gen<T> { [key: symbol]: T }
export class Kls { [key: symbol]: number; k = 1; static [key: symbol]: string }
export class Derived extends Kls { d = 1 }
export interface Called { (): void; [key: symbol]: number }
export interface Tagged { [tag]: number; [key: symbol]: number }
export interface Odd { [key: symbol | bigint]: number }
export class Loose extends (Object as any) { [key: symbol]: number }
export class Destructured { constructor(public [a]: number[]) {} [key: symbol]: number }
export function lit() { return null! as { [key: symbol]: number; x: 1 }; }`;

describe("an index signature keyed by anything but string or number", () => {
	it("is listed for a type read from another file's buffer", () => {
		const fixture = importing(
			FAR,
			`import { Keyed, Pattern, Both, Named, Mixed, Sub, Lit, Gen, Kls, Derived, lit } from "./far";
declare const keyed: Keyed; declare const pattern: Pattern; declare const both: Both; declare const named: Named;
declare const mixed: Mixed; declare const sub: Sub; declare const literal: Lit; declare const gen: Gen<string>;
declare const kls: Kls; declare const derived: Derived; const returned = lit();
keyed; pattern; both; named; mixed; sub; literal; gen; kls; derived; returned;`,
		);

		expect(indexesOf(fixture, "keyed")).toEqual(["[symbol]: number"]);
		expect(indexesOf(fixture, "pattern")).toEqual([
			"readonly [`data-${string}`]: string",
		]);

		// A union makes one for each constituent, and a name what it stands for.
		expect(indexesOf(fixture, "both")).toEqual([
			"[string]: boolean",
			"[number]: boolean",
		]);
		expect(indexesOf(fixture, "named")).toEqual([
			"[string]: 1",
			"[number]: 1",
			"[symbol]: 1",
		]);
		expect(indexesOf(fixture, "mixed")).toEqual([
			"[string]: unknown",
			"[symbol]: 2",
		]);

		// Through a base, a type literal, and a class.
		expect(indexesOf(fixture, "sub")).toEqual(["[symbol]: number"]);
		expect(indexesOf(fixture, "literal")).toEqual(["[symbol]: string"]);
		expect(indexesOf(fixture, "gen")).toEqual(["[symbol]: string"]);
		expect(indexesOf(fixture, "kls")).toEqual(["[symbol]: number"]);
		expect(indexesOf(fixture, "derived")).toEqual(["[symbol]: number"]);
		expect(indexesOf(fixture, "returned")).toEqual(["[symbol]: number"]);

		// The members beside it are listed as any are.
		expect(fixture.queries.getPropertyNames(fixture.use("keyed"))).toEqual([
			"a",
		]);
		expect(fixture.queries.getPropertyNames(fixture.use("sub"))).toEqual([
			"s",
			"a",
		]);
		expect(fixture.queries.getPropertyNames(fixture.use("kls"))).toEqual([
			"k",
		]);
		expect(
			fixture.queries.getPropertyNames(fixture.use("derived")),
		).toEqual(["d", "k"]);
	});

	it("is not listed where the declaration writes more than the list says", () => {
		const fixture = importing(
			FAR,
			`import { Called, Tagged, Odd, Loose, Destructured } from "./far";
declare const called: Called; declare const tagged: Tagged; declare const odd: Odd; declare const loose: Loose;
declare const destructured: Destructured;
called; tagged; odd; loose; destructured;`,
		);

		// A call signature, a key no name is read for, a key that is no key type.
		for (const name of [
			"called",
			"tagged",
			"odd",
			"loose",
			"destructured",
		]) {
			expect(indexesOf(fixture, name)).toBeNull();
			expect(
				fixture.queries.getPropertyNames(fixture.use(name)),
			).toBeNull();
		}
	});

	it("is on a list of its own in the buffer, under its key's type", () => {
		const code = `interface Keyed { readonly [key: symbol]: number; [key: string]: unknown; a: string }
type Open = { [Symbol.iterator](): Iterator<1>; [key: \`x\${string}\`]: 1; [made]: 2 };
declare const made: unique symbol;`;
		const parsed = parse(code);
		const scope = analyze(parsed, { sourceType: "module" });
		const types = inferTypes(parsed, scope);
		const reader = new TypesBufferReader(types);
		const tree = toTypeTree(types, parsed, scope);
		const keyed = tree.types.find(type => type.name === "Keyed")!;
		const open = tree.types.find(
			type => type.extra !== undefined && type.name === null,
		)!;

		expect(keyed.shape).toContain("inexact");
		expect(keyed.members.map(member => member.flags)).toEqual([
			["index-string"],
			[],
		]);
		expect(keyed.extraComplete).toBe(true);
		expect(keyed.extra).toEqual([
			{
				name: null,
				key: expect.any(Number),
				type: expect.any(Number),
				flags: ["readonly", "index-keyed"],
				node: expect.objectContaining({ type: "TSIndexSignature" }),
			},
		]);

		// A member under a key that names nothing leaves the list short.
		expect(open.extraComplete).toBe(false);
		expect(open.extra!.map(member => member.flags)).toEqual([
			["method", "symbol"],
			["index-keyed"],
		]);

		const words = reader.listItems(reader.extraMembers(keyed.typeId));

		expect(words).toHaveLength(5);
		expect(words[0]).toBe(1);
		expect(words[3]).toBe(TMF_INDEX_KEYED | TMF_READONLY);
		expect(reader.extraMembers(0)).toBe(0);
	});

	it("is carried by a type made from one with type arguments", () => {
		const code = `type Bag<T> = { [key: symbol]: T; [Symbol.iterator](): Iterator<T>; value: T };
declare const bag: Bag<string>;
bag;`;
		const parsed = parse(code);
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = toTypeTree(inferTypes(parsed, scope), parsed, scope);
		const lists = tree.types.filter(type => type.extra !== undefined);

		// The alias's own, and the one `string` stands in.
		expect(lists).toHaveLength(2);
		expect(lists[1].extraComplete).toBe(true);
		expect(
			tree.types.find(type => type.typeId === lists[1].extra![0].type)!
				.text,
		).toBe("string");
		expect(lists[1].members[0].type).toBe(lists[1].extra![0].type);
	});
});
