/**
 * @fileoverview What a spread leaves of the object literal's properties
 * written before it, and what a hole adds to an array literal. Every
 * expected type is `ts.TypeChecker`'s, except where a test says the
 * analysis claims nothing; the same programs are graded against it through
 * `fixtures/conformance.json`.
 */

import { describe, expect, it } from "vitest";
import { TYPE_NONE } from "../../src/index.js";
import { nodeOf, typesOf } from "./helpers.js";

/**
 * The type of the program's outermost member read.
 * @param code The program, whose first `MemberExpression` is the read.
 * @returns The type, spelled out, or `null` when nothing is claimed.
 */
function read(code: string): string | null {
	const fixture = typesOf(code);
	const node = nodeOf(fixture, "MemberExpression");

	return fixture.queries.getTypeId(node) === TYPE_NONE
		? null
		: fixture.queries.typeToString(node);
}

/**
 * The type of `a` in `{ a: "x", ...o }`.
 * @param type The declared type of `o`.
 * @param declarations What the type needs declared.
 * @returns The type, spelled out, or `null` when nothing is claimed.
 */
function over(type: string, declarations = ""): string | null {
	return read(
		`${declarations} declare const o: ${type}; ({ a: "x", ...o }).a;`,
	);
}

describe("a property written before an object spread", () => {
	it("takes the type of a member the spread always has", () => {
		expect(read(`({ a: "x", ...{ a: 1 } }).a;`)).toBe("number");
		expect(over("{ a: 1 }")).toBe("1");
		expect(over("{ a(): number }")).toBe("() => number");
		expect(over("{ get a(): number }")).toBe("number");
		expect(over("I<number>", "interface I<T> { a: T }")).toBe("number");
		expect(
			over("I", "interface B { a: number } interface I extends B {}"),
		).toBe("number");
	});

	it("does not answer for the type the spread replaced", () => {
		const code = `({ a: "x", ...{ a: 1 } }).a;`;
		const fixture = typesOf(code);
		const node = nodeOf(fixture, "MemberExpression");

		expect(fixture.queries.isTypeOf(node, "string")).toBe(false);
		expect(fixture.queries.isTypeOf(node, "number")).toBe(true);
	});

	it("is any after a spread of any", () => {
		const code = `function f(o: any) { return { a: "x", ...o }; } f(1).a;`;
		const fixture = typesOf(code);
		const node = nodeOf(fixture, "MemberExpression");

		expect(fixture.queries.typeToString(node)).toBe("any");
		expect(fixture.queries.isTypeOf(node, "string")).toBe(false);
	});

	it("is either type when the spread's member is optional", () => {
		expect(over("{ a?: 1 }")).toBe("string | 1");
		expect(over("{ a?: number | undefined }")).toBe("string | number");
		expect(over("{ a?: any }")).toBe("any");
		expect(over("{ a?: undefined }")).toBe("string");
		expect(over("{ a?: unknown }")).toBe(null);
	});

	it("is what each constituent of a union leaves", () => {
		expect(over("{ a: true } | { a: 1 }")).toBe("true | 1");
		expect(over("{ a: 1 } | undefined")).toBe("1 | string");
		expect(over("{ b: 1 } | null")).toBe("string");
		expect(over("{ a: 1 } | object")).toBe(null);
		expect(
			read(
				`declare const c: boolean; ({ a: "x", ...(c && { a: 1 }) }).a;`,
			),
		).toBe("string | number");
	});

	it("keeps its type when the spread certainly has no such member", () => {
		expect(over("{ b: 1 }")).toBe("string");
		expect(over("I", "interface I { b: 1 }")).toBe("string");
	});

	it("claims nothing when the spread may have the member", () => {
		expect(over("object")).toBe(null);
		expect(over("unknown")).toBe(null);
		expect(over("Elsewhere")).toBe(null);
		expect(over("{ [key: string]: number }")).toBe(null);
		expect(over("Record<string, number>")).toBe(null);
		expect(over("{ b: 1; [Symbol.iterator]: 1 }")).toBe(null);
		expect(over("{ a: 1 } & { b: 2 }")).toBe(null);
		expect(over("{ set a(value: number) }")).toBe(null);
		expect(
			read(
				`function f<T extends { a: 1 }>(o: T) { ({ a: "x", ...o }).a; }`,
			),
		).toBe(null);
	});

	it("claims nothing for what a library type may only inherit", () => {
		expect(read(`({ length: "x", ...[1] }).length;`)).toBe(null);
		expect(
			read(`declare const e: Error; ({ message: 1, ...e }).message;`),
		).toBe(null);
		expect(read(`declare const s: string; ({ 0: 1, ...s })["0"];`)).toBe(
			null,
		);
		expect(read(`declare const s: string; ({ a: 1, ...s }).a;`)).toBe(
			"number",
		);
	});

	it("takes a class's fields, and not its methods or accessors", () => {
		expect(over("C", "class C { a: number = 1 }")).toBe("number");
		expect(
			over("D", "class C { a: number = 1 } class D extends C {}"),
		).toBe("number");
		expect(over("C", "class C { a() {} }")).toBe("string");
		expect(over("C", "class C { get a() { return 1; } }")).toBe("string");
		expect(over("C", "class C { private a: number = 1 }")).toBe(null);
	});

	it("is replaced by each spread after it in turn", () => {
		expect(read(`({ a: "x", ...{ a: 1 }, ...{ a: true } }).a;`)).toBe(
			"boolean",
		);
		expect(read(`({ a: "x", ...{ a: 1 }, ...{ b: 2 } }).a;`)).toBe(
			"number",
		);
	});

	it("stops being an accessor when it is replaced", () => {
		const fixture = typesOf(
			`const o = { get a() { return "x"; }, ...{ a: 1 } }; o.a;`,
		);

		expect(
			fixture.queries.typeToString(nodeOf(fixture, "MemberExpression")),
		).toBe("number");
		expect(
			read(
				`declare const u: Elsewhere; const o = { get a() { return "x"; }, ...u }; o.a;`,
			),
		).toBe(null);
		expect(
			read(`const o = { get a() { return "x"; }, ...{ b: 1 } }; o.a;`),
		).toBe("string");
	});

	it("is replaced for a pattern and for `this` as well", () => {
		const pattern = typesOf(`const { a } = { a: "x", ...{ a: 1 } }; (a);`);

		expect(
			pattern.queries.typeToString(
				nodeOf(pattern, "ExpressionStatement") - 1,
			),
		).toBe("number");
		expect(
			read(`const o = { a: "x", ...{ a: 1 }, m() { return this.a; } };`),
		).toBe("number");
	});
});

describe("a property written after an object spread", () => {
	it("keeps its type whatever was spread", () => {
		expect(read(`({ ...{ a: 1 }, a: "x" }).a;`)).toBe("string");
		expect(read(`declare const o: any; ({ ...o, a: "x" }).a;`)).toBe(
			"string",
		);
		expect(read(`declare const o: Elsewhere; ({ ...o, a: "x" }).a;`)).toBe(
			"string",
		);
	});

	it("replaces the one of its name written before the spread", () => {
		expect(
			read(`declare const o: any; ({ b: 0, a: 1, ...o, a: "x" }).a;`),
		).toBe("string");
		expect(read(`({ a: 1, ...{ b: 1 }, a: "x" }).a;`)).toBe("string");
	});
});

describe("an accessor pair on both sides of an object spread", () => {
	const get = "get a(): number { return 1; }";
	const set = "set a(v: string | number) {}";

	it("stays a pair when the spread leaves it alone", () => {
		expect(read(`({ ${get}, ...{}, ${set} }).a;`)).toBe("number");
		expect(read(`({ ${set}, ...{}, ${get} }).a;`)).toBe("number");
		expect(read(`({ ${get}, ...{ b: 1 }, ${set} }).a;`)).toBe("number");
	});

	it("is broken by a spread that replaces the first half", () => {
		// The getter is gone, whatever the checker says.
		expect(read(`({ ${get}, ...{ a: true }, ${set} }).a;`)).toBe(
			"string | number",
		);
	});

	it("gives way to another accessor of the same kind", () => {
		expect(
			read(`({ ${get}, ...{}, get a(): string { return ""; } }).a;`),
		).toBe("string");
	});

	it("is not typed by the body of a getter that was replaced", () => {
		const typeOfRead = (code: string): string => {
			const fixture = typesOf(code);

			return fixture.queries.typeToString(
				nodeOf(fixture, "ExpressionStatement") - 1,
			);
		};

		expect(
			typeOfRead(
				`const o = { get a() { return this.b; }, b: "x", ...{ b: 1 }, get a() { return "z"; } }; o.a;`,
			),
		).toBe("string");
		expect(
			typeOfRead(
				`const o = { get a() { return 1; }, ...{}, set a(v) {}, ...{}, get a() { return "z"; } }; o.a;`,
			),
		).toBe("string");
	});
});

describe("an auto-accessor of a spread class instance", () => {
	it("is the prototype's and is left behind", () => {
		expect(over("C", "class C { accessor a = 1; }")).toBe("string");
		expect(
			over("D", "class C { accessor a = 1; } class D extends C {}"),
		).toBe("string");
		expect(
			over("C", "abstract class C { abstract accessor a: number; }"),
		).toBe("string");
	});

	it("does not keep a field from being carried over", () => {
		expect(over("C", "class C { accessor b = 1; a = 1; }")).toBe("number");
	});
});

describe("a hole in an array literal", () => {
	it("adds undefined to the element type", () => {
		const cases = [
			["[1, , 2];", "(number | undefined)[]"],
			["[, ,];", "undefined[]"],
			['["x" as const, ,];', '("x" | undefined)[]'],
			["[1, , ...[2]];", "(number | undefined)[]"],
		];

		for (const [code, type] of cases) {
			const fixture = typesOf(code);

			expect(
				fixture.queries.typeToString(
					nodeOf(fixture, "ArrayExpression"),
				),
			).toBe(type);
		}
	});

	it("is no longer iterated as the other elements alone", () => {
		const fixture = typesOf("for (const v of [1, , 2]) { v; }");
		const [, use] = [0, 1].map(nth => nodeOf(fixture, "Identifier", nth));

		expect(fixture.queries.isTypeOf(use, "number")).toBe(false);
		expect(fixture.queries.mayBeNullish(use)).toBe(true);
	});
});
