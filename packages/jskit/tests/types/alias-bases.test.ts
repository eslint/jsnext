/**
 * @fileoverview A base written as an alias of a named type is that type,
 * as a `ts.TypeChecker`'s `getBaseTypes()` has it: `_Worker` of
 * `type _Worker = Worker` is `Worker`.
 */

import { describe, expect, it } from "vitest";
import { typesOf } from "./helpers.js";

/**
 * The bases of the interface a program declares after `extends _W`.
 * @param code The source text.
 * @returns Each base, spelled out, or `null`.
 */
function basesOf(code: string): string[] | null {
	const fixture = typesOf(code);
	const end = code.lastIndexOf(" extends _W");
	const start = code.lastIndexOf(" ", end - 1) + 1;
	const type = fixture.queries.getTypeId({ type: "Identifier", start, end });
	const bases = fixture.queries.baseTypeIdsById(type);

	return bases && bases.map(base => fixture.queries.typeToStringById(base));
}

describe("a base written as an alias", () => {
	it("is the class or interface the alias names", () => {
		expect(
			basesOf(`class W { a = 1 } type _W = W; interface X extends _W {}`),
		).toEqual(["W"]);
		expect(basesOf(`type _W = Error; interface X extends _W {}`)).toEqual([
			"Error",
		]);
		expect(
			basesOf(
				`type M = Map<string, number>; type _W = M; interface X extends _W {}`,
			),
		).toEqual(["M"]);
	});

	it("is the alias where it names a type with type arguments", () => {
		// The checker names what `Box<string>` makes there for the alias.
		expect(
			basesOf(
				`class Box<T> { v!: T } type _W = Box<string>; interface X extends _W {}`,
			),
		).toEqual(["_W"]);
		expect(
			basesOf(
				`type _W = Record<"a" | "b", number>; interface X extends _W {}`,
			),
		).toEqual(["_W"]);
	});

	it("is the first alias of a type with no name of its own", () => {
		expect(
			basesOf(
				`type A = { a: 1 }; type _W = A; interface X extends _W {}`,
			),
		).toEqual(["A"]);
		expect(
			basesOf(`type _W = { a: 1 }; interface X extends _W {}`),
		).toEqual(["_W"]);
	});

	it("is the alias where the alias is given type arguments", () => {
		expect(
			basesOf(
				`class Box<T> { v!: T } type _W<T> = Box<T>; interface X extends _W<string> {}`,
			),
		).toEqual(["_W<string>"]);

		// One that names a class with no type arguments has nowhere to put them.
		expect(
			basesOf(
				`class W { a = 1 } type _W<T> = W; interface X extends _W<string> {}`,
			),
		).toBeNull();
	});

	it("reads a class and an interface a module's block merges", () => {
		// The shape of \`@types/node\`'s \`cluster.Worker\`.
		expect(
			basesOf(
				`declare module "m" { class W { a: 1 } interface W { b: 2 } type _W = W; namespace c { interface W extends _W {} } export = c; }`,
			),
		).toEqual(["W"]);
	});
});
