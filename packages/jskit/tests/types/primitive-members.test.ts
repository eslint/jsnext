/**
 * @fileoverview The members of a primitive, read by the queries: the
 * members of the interface the standard library boxes it as, from the
 * buffer built ahead of time. What the walk writes for a member the program
 * reads is checked against `ts.TypeChecker` through
 * `fixtures/conformance.json`, which holds the program that buffer is the
 * walk's record of.
 */

import { describe, expect, it } from "vitest";
import {
	TMF_DEPRECATED,
	TMF_METHOD,
	TMF_READONLY,
	TYPE_NONE,
	TYPE_NUMBER,
	TYPE_STRING,
} from "../../src/index.js";
import { typesOf } from "./helpers.js";
import type { TypesFixture } from "./helpers.js";

/**
 * The type of a name written on its own as a statement.
 * @param fixture The fixture holding the program.
 * @param code The program.
 * @param name The name.
 * @returns The type ID.
 */
function typeAt(fixture: TypesFixture, code: string, name: string): number {
	// The name on its own, and not the end of a longer word.
	const start = new RegExp(`(?<![\\w$])${name};`, "u").exec(code)!.index;

	return fixture.queries.getTypeId({
		type: "Identifier",
		start,
		end: start + name.length,
	});
}

/**
 * The type of a property of a name's value, as text.
 * @param code The program.
 * @param name The name, written on its own as a statement.
 * @param property The property's name.
 * @returns The type as text, `null` for `TYPE_NONE`.
 */
function propertyAt(
	code: string,
	name: string,
	property: string,
): string | null {
	const fixture = typesOf(code);
	const type = fixture.queries.propertyTypeIdById(
		typeAt(fixture, code, name),
		property,
	);

	return type === TYPE_NONE ? null : fixture.queries.typeToStringById(type);
}

const PRIMITIVES = `
declare const s: string; s;
declare const n: number; n;
declare const b: boolean; b;
declare const i: bigint; i;
declare const y: symbol; y;
`;

describe("the type of a primitive's member", () => {
	it("answers a method of each boxing interface", () => {
		expect(propertyAt(PRIMITIVES, "s", "toUpperCase")).toBe("() => string");
		expect(propertyAt(PRIMITIVES, "n", "toFixed")).toBe(
			"(number | undefined) => string",
		);
		expect(propertyAt(PRIMITIVES, "b", "valueOf")).toBe("() => boolean");
		expect(propertyAt(PRIMITIVES, "i", "valueOf")).toBe("() => bigint");
		expect(propertyAt(PRIMITIVES, "y", "valueOf")).toBe("() => symbol");
	});

	it("answers a property that is no method", () => {
		const fixture = typesOf(PRIMITIVES);

		expect(
			fixture.queries.propertyTypeIdById(
				typeAt(fixture, PRIMITIVES, "s"),
				"length",
			),
		).toBe(TYPE_NUMBER);
		expect(propertyAt(PRIMITIVES, "y", "description")).toBe(
			"string | undefined",
		);
	});

	it("answers a method with overloads, and lists its signatures", () => {
		const fixture = typesOf(PRIMITIVES);
		const queries = fixture.queries;
		const normalize = queries.propertyTypeIdById(
			typeAt(fixture, PRIMITIVES, "s"),
			"normalize",
		);

		expect(queries.typeToStringById(normalize)).toBe(
			'{ ("NFC" | "NFD" | "NFKC" | "NFKD"): string; (string | undefined): string; }',
		);
		expect(
			queries
				.callSignaturesById(normalize)
				.map(signature => queries.typeToStringById(signature)),
		).toEqual([
			'("NFC" | "NFD" | "NFKC" | "NFKD") => string',
			"(string | undefined) => string",
		]);
	});

	it("names the library's types a member mentions", () => {
		const fixture = typesOf(PRIMITIVES);
		const queries = fixture.queries;
		const matchAll = queries.propertyTypeIdById(
			typeAt(fixture, PRIMITIVES, "s"),
			"matchAll",
		);

		expect(queries.typeToStringById(matchAll)).toBe(
			"(RegExp) => RegExpStringIterator<RegExpExecArray>",
		);

		const returned = queries.returnTypeIdById(matchAll);

		expect(queries.typeNameById(returned)).toBe("RegExpStringIterator");
		expect(queries.typeOriginById(returned)).toEqual({
			kind: "lib",
			specifier: null,
		});
	});

	it("answers TYPE_NONE for a name the interface does not declare", () => {
		expect(propertyAt(PRIMITIVES, "s", "nothing")).toBe(null);
		expect(propertyAt(PRIMITIVES, "n", "toUpperCase")).toBe(null);
	});

	it("reads a literal, a template literal type, and a unique symbol as their primitive", () => {
		const code = `
			const lit = "a"; lit;
			const one = 1; one;
			const yes = true; yes;
			const big = 1n; big;
			declare const pattern: \`a\${string}\`; pattern;
			const unique = Symbol(); unique;
		`;

		expect(propertyAt(code, "lit", "trim")).toBe("() => string");
		expect(propertyAt(code, "one", "valueOf")).toBe("() => number");
		expect(propertyAt(code, "yes", "valueOf")).toBe("() => boolean");
		expect(propertyAt(code, "big", "valueOf")).toBe("() => bigint");
		expect(propertyAt(code, "pattern", "trim")).toBe("() => string");
		expect(propertyAt(code, "unique", "valueOf")).toBe("() => symbol");
	});

	it("reads a name for a primitive, and a type parameter constrained to one", () => {
		const code = `
			type Text = string;
			declare const named: Text; named;
			function f<T extends number>(given: T) { given; }
		`;

		expect(propertyAt(code, "named", "trim")).toBe("() => string");
		expect(propertyAt(code, "given", "valueOf")).toBe("() => number");
	});

	it("boxes an enum as its members are", () => {
		const code = `
			enum Count { One, Two = 2, Size = "ab".length }
			enum Name { First = "a", Last = "b" }
			enum Mixed { One = 1, Name = "n" }
			declare const count: Count; count;
			const one = Count.One; one;
			declare const name: Name; name;
			const last = Name.Last; last;
			declare const mixed: Mixed; mixed;
			const part = Mixed.Name; part;
		`;

		expect(propertyAt(code, "count", "toFixed")).toBe(
			"(number | undefined) => string",
		);
		expect(propertyAt(code, "one", "toFixed")).toBe(
			"(number | undefined) => string",
		);
		expect(propertyAt(code, "name", "trim")).toBe("() => string");
		expect(propertyAt(code, "last", "trim")).toBe("() => string");
		expect(propertyAt(code, "count", "trim")).toBe(null);
		expect(propertyAt(code, "count", "One")).toBe(null);

		// Numbers and strings together are boxed as neither.
		expect(propertyAt(code, "mixed", "toFixed")).toBe(null);
		expect(propertyAt(code, "mixed", "valueOf")).toBe(null);
		expect(propertyAt(code, "part", "trim")).toBe("() => string");
	});

	it("answers TYPE_NONE for a union and an intersection", () => {
		const code = `
			declare const either: string | number; either;
			declare const branded: string & { brand: true }; branded;
		`;

		expect(propertyAt(code, "either", "valueOf")).toBe(null);
		expect(propertyAt(code, "branded", "trim")).toBe(null);
	});

	it("answers TYPE_NONE where the file declares the interface too", () => {
		const code = `
			declare global { interface String { extra(): void } }
			declare const s: string; s;
			declare const n: number; n;
		`;

		expect(propertyAt(code, "s", "trim")).toBe(null);
		expect(propertyAt(code, "s", "extra")).toBe(null);
		expect(propertyAt(code, "n", "toFixed")).toBe(
			"(number | undefined) => string",
		);
	});

	it("answers the same type however often it is asked, and after a union is made", () => {
		const code = `
			declare const maybe: string | number | null; maybe;
			declare const s: string; s;
		`;
		const fixture = typesOf(code);
		const queries = fixture.queries;
		const made = queries.nonNullableTypeIdById(
			typeAt(fixture, code, "maybe"),
		);
		const first = queries.propertyTypeIdById(
			typeAt(fixture, code, "s"),
			"trim",
		);

		expect(queries.typeToStringById(made)).toBe("string | number");
		expect(queries.typeToStringById(first)).toBe("() => string");
		expect(
			queries.propertyTypeIdById(typeAt(fixture, code, "s"), "trim"),
		).toBe(first);
		expect(first).toBeGreaterThanOrEqual(fixture.reader.typeCount);

		// A union made after the mount is still told from what was mounted.
		const at = queries.returnTypeIdById(
			queries.propertyTypeIdById(typeAt(fixture, code, "s"), "at"),
		);

		expect(queries.typeToStringById(at)).toBe("string | undefined");
		expect(queries.nonNullableTypeIdById(at)).toBe(TYPE_STRING);
		expect(
			queries.typeToStringById(
				queries.baseTypeOfLiteralIdById(
					queries.parameterTypeIdsById(
						queries.callSignaturesById(
							queries.propertyTypeIdById(
								typeAt(fixture, code, "s"),
								"normalize",
							),
						)[0],
					)[0],
				),
			),
		).toBe("string");
	});
});

describe("how a primitive's member was declared", () => {
	it("answers the flags the library declares it with", () => {
		const fixture = typesOf(PRIMITIVES);
		const queries = fixture.queries;
		const s = typeAt(fixture, PRIMITIVES, "s");

		expect(queries.propertyFlagsById(s, "trim")).toBe(TMF_METHOD);
		expect(queries.propertyFlagsById(s, "length")).toBe(TMF_READONLY);
		expect(queries.propertyFlagsById(s, "substr")).toBe(
			TMF_METHOD | TMF_DEPRECATED,
		);
		expect(queries.propertyFlagsById(s, "nothing")).toBe(0);
	});

	it("has no node for the declaration, which is in the library", () => {
		const fixture = typesOf(PRIMITIVES);

		expect(
			fixture.queries.propertyDeclarationById(
				typeAt(fixture, PRIMITIVES, "s"),
				"trim",
			),
		).toBe(null);
	});
});

describe("the list of a primitive's members", () => {
	it("lists the members of Number and of Boolean", () => {
		const fixture = typesOf(PRIMITIVES);
		const queries = fixture.queries;

		expect(
			queries.propertyNamesById(typeAt(fixture, PRIMITIVES, "n")),
		).toEqual([
			"toString",
			"toFixed",
			"toExponential",
			"toPrecision",
			"valueOf",
			"toLocaleString",
		]);
		expect(
			queries.propertyNamesById(typeAt(fixture, PRIMITIVES, "b")),
		).toEqual(["valueOf"]);
		expect(
			queries.indexSignaturesById(typeAt(fixture, PRIMITIVES, "n")),
		).toEqual([]);
	});

	it("lists the member an interface declares under a symbol", () => {
		const fixture = typesOf(PRIMITIVES);
		const queries = fixture.queries;
		const symbols: Record<string, string> = {
			s: "[Symbol.iterator]",
			i: "[Symbol.toStringTag]",
			y: "[Symbol.toPrimitive]",
		};

		for (const name of ["s", "i", "y"]) {
			expect(
				queries.propertyNamesById(typeAt(fixture, PRIMITIVES, name)),
			).toContain(symbols[name]);
		}

		// `String` is indexed by number, to a type with no ID here.
		expect(
			queries.indexSignaturesById(typeAt(fixture, PRIMITIVES, "s")),
		).toBe(null);
		expect(
			queries.indexSignaturesById(typeAt(fixture, PRIMITIVES, "i")),
		).toEqual([]);
	});

	it("lists what a script adds to the interface after the library's", () => {
		const code = `
			interface Number { extra(): void; toFixed(a: string, b: string): string }
			interface Number { more: string }
			declare const n: number; n;
		`;
		const fixture = typesOf(code);

		expect(
			fixture.queries.propertyNamesById(typeAt(fixture, code, "n")),
		).toEqual([
			"toString",
			"toFixed",
			"toExponential",
			"toPrecision",
			"valueOf",
			"toLocaleString",
			"extra",
			"more",
		]);

		// A member that is added has a name and no type.
		expect(
			fixture.queries.propertyTypeIdById(
				typeAt(fixture, code, "n"),
				"extra",
			),
		).toBe(0);
	});

	it("answers null where what a script adds is more than names", () => {
		for (const added of [
			"interface Number { [key: string]: unknown }",
			"interface Number extends Date {}",
			"interface Number { (): void }",
			"class Number {}",
			"interface Number { a: 1 } function f() { interface Number { b: 2 } }",
		]) {
			const code = `${added}\ndeclare const n: number; n;`;
			const fixture = typesOf(code);

			expect(
				fixture.queries.propertyNamesById(typeAt(fixture, code, "n")),
			).toBe(null);
		}
	});

	it("reads the library's interface where the file declares another of its name", () => {
		const local = `
			export {};
			interface Number { extra(): void }
			function scoped() { class String { own = 1; } return new String(); }
			declare const n: number; n;
			declare const s: string; s;
		`;
		const global = `
			export {};
			declare global { interface Number { extra(): void } }
			declare const n: number; n;
		`;
		const fixture = typesOf(local);
		const augmented = typesOf(global);

		// A module's own `Number` is another type, and adds nothing.
		expect(
			fixture.queries.propertyNamesById(typeAt(fixture, local, "n")),
		).toEqual([
			"toString",
			"toFixed",
			"toExponential",
			"toPrecision",
			"valueOf",
			"toLocaleString",
		]);
		expect(
			fixture.queries.propertyNamesById(typeAt(fixture, local, "s")),
		).toContain("charAt");

		// One in `declare global` adds to the library's.
		expect(
			augmented.queries.propertyNamesById(typeAt(augmented, global, "n")),
		).toBe(null);
	});
});
