/**
 * @fileoverview What a property declared by a getter and a setter is read
 * as, whichever of the two is written first. Every expected type is
 * `ts.TypeChecker`'s, except where a test says the analysis claims nothing;
 * the same programs are graded against it through
 * `fixtures/conformance.json`.
 */

import { describe, expect, it } from "vitest";
import { NODE_A, TYPE_NONE } from "../../src/index.js";
import { nodeOf, typesOf } from "./helpers.js";

const SET = "set a(v: string | number) {}";
const GET = "get a(): number { return 1; }";
const GET_UNSTATED = "get a() { return 1; }";

/**
 * The type of the program's first expression statement.
 * @param code The program.
 * @returns The type, spelled out, or `null` when nothing is claimed.
 */
function read(code: string): string | null {
	const fixture = typesOf(code);
	const statement = nodeOf(fixture, "ExpressionStatement");
	const node = fixture.ast.field(statement, NODE_A);

	return fixture.queries.getTypeId(node) === TYPE_NONE
		? null
		: fixture.queries.typeToString(node);
}

describe("an accessor pair whose setter is written first", () => {
	it("is what its getter returns in an object literal", () => {
		expect(read(`({ ${SET}, ${GET} }).a;`)).toBe("number");
		expect(read(`({ ${SET}, b: 1, ${GET} }).a;`)).toBe("number");
		expect(
			read(
				`const o = { ${SET}, ${GET}, m() { return this.a; } }; o.m();`,
			),
		).toBe("number");
	});

	it("is what its getter returns in a class", () => {
		expect(read(`class C { ${SET} ${GET} } new C().a;`)).toBe("number");
		expect(read(`class C { static ${SET} static ${GET} } C.a;`)).toBe(
			"number",
		);
		expect(
			read(
				`abstract class C { abstract set a(v: string | number); abstract get a(): number; } declare const c: C; c.a;`,
			),
		).toBe("number");
	});

	it("is what its getter returns where it is inherited", () => {
		const base = `class C { ${SET} ${GET} static ${SET} static ${GET} }`;

		expect(read(`${base} class D extends C {} new D().a;`)).toBe("number");
		expect(read(`${base} class D extends C {} D.a;`)).toBe("number");

		// A setter alone hides the pair it overrides.
		expect(read(`${base} class D extends C { ${SET} } new D().a;`)).toBe(
			"string | number",
		);
	});

	it("is what its getter returns in an interface or a type literal", () => {
		const pair = "set a(v: string | number); get a(): number";

		expect(read(`interface I { ${pair} } declare const i: I; i.a;`)).toBe(
			"number",
		);
		expect(
			read(
				`interface I { ${pair} } interface J extends I {} declare const j: J; j.a;`,
			),
		).toBe("number");
		expect(read(`declare const t: { ${pair} }; t.a;`)).toBe("number");
		expect(
			read(
				"interface I { set a(v: string | number) } interface I { get a(): number } declare const i: I; i.a;",
			),
		).toBe("number");
	});

	it("is no pair of a private name and a public one spelled alike", () => {
		for (const modifier of ["", "static "]) {
			expect(
				read(
					`class C { ${modifier}set #a(v: string) {} ${modifier}get "#a"(): number { return 1; } ${modifier}f() { return this.#a; } } ${modifier === "" ? "new C()" : "C"}.f();`,
				),
			).toBe("string");
		}

		expect(
			read(
				`class C { set #a(v: string | number) {} get #a(): number { return 1; } f() { return this.#a; } } new C().f();`,
			),
		).toBe("number");
	});

	it("is written to the buffer with the getter first", () => {
		const { tree } = typesOf(`({ ${SET}, b: 1, ${GET} });`);
		const members = tree.types
			.flatMap(type => type.members ?? [])
			.map(member => `${member.name}: ${member.flags.join(" ")}`);

		expect(members).toEqual(["a: getter", "a: setter", "b: "]);
	});
});

describe("an accessor pair whose getter states no type", () => {
	it("is what its setter takes, in either order", () => {
		for (const pair of [
			[SET, GET_UNSTATED],
			[GET_UNSTATED, SET],
		]) {
			expect(read(`({ ${pair.join(", ")} }).a;`)).toBe("string | number");
			expect(read(`({ ${pair.join(", ...{}, ")} }).a;`)).toBe(
				"string | number",
			);
			expect(read(`class C { ${pair.join(" ")} } new C().a;`)).toBe(
				"string | number",
			);
			expect(
				read(
					`const o = { ${pair.join(", ")}, m() { return this.a; } }; o.m();`,
				),
			).toBe("string | number");
		}

		expect(
			read(
				"declare const t: { set a(v: string | number); get a() }; t.a;",
			),
		).toBe("string | number");
	});

	it("is what its body returns when the setter states none either", () => {
		for (const setter of [
			"set a(v) {}",
			"set a(v = 1) {}",
			"set a({ b }) {}",
			"set a() {}",
		]) {
			expect(read(`({ ${setter}, ${GET_UNSTATED} }).a;`)).toBe("number");
			expect(
				read(`class C { ${setter} ${GET_UNSTATED} } new C().a;`),
			).toBe("number");
		}
	});

	it("reads the annotation of a parameter with a default", () => {
		expect(
			read(`({ set a(v: string | number = 1) {}, ${GET_UNSTATED} }).a;`),
		).toBe("string | number");
	});
});

describe("an accessor written twice", () => {
	const first = "get a() { return 1; }";
	const second = 'get a() { return "x"; }';

	it("is the last getter's own property in an object literal", () => {
		for (const members of [
			[first, SET, second],
			[SET, first, second],
			[first, SET, "...{}", second],
			[first, "...{}", SET, second],
			[SET, "...{}", first, second],
			[first, "a: true", second],
		]) {
			expect(read(`({ ${members.join(", ")} }).a;`)).toBe("string");
		}
	});

	it("claims nothing when anything else follows a clash", () => {
		for (const members of [
			[first, second, SET],
			[SET, "set a(v: boolean) {}", GET_UNSTATED],
			[GET, second, "set a(v: boolean) {}"],
			[GET, SET, "...{}", SET],
			[GET, "...{ a: true }", second, GET, "set a(v: boolean) {}"],
			[GET, second, "a: 2", SET],
			["set a(v: boolean) {}", SET, "a: true", "...{}", second],
		]) {
			const literal = `{ ${members.join(", ")} }`;

			expect(read(`(${literal}).a;`), literal).toBeNull();
			expect(
				read(`const o = ${literal}; o.a;`),
				`const o = ${literal}`,
			).toBeNull();
		}
	});

	it("gives way to a value written last", () => {
		expect(read(`({ ${GET}, ${SET}, ${second}, a: 2 }).a;`)).toBe("number");
		expect(
			read(`({ ${first}, ${SET}, ...{}, ${second}, a: true }).a;`),
		).toBe("boolean");
		expect(read(`({ ${second}, a: true }).a;`)).toBe("boolean");
	});

	it("leaves the other properties alone", () => {
		expect(read(`({ ${first}, b: true, ${second}, ...{}, c: 1 }).b;`)).toBe(
			"boolean",
		);
	});

	it("is still one property in a class", () => {
		expect(read(`class C { ${first} ${SET} ${second} } new C().a;`)).toBe(
			"string | number",
		);
	});
});

describe("an accessor pair spread or inferred from", () => {
	const o = `const o = { ${SET}, ${GET} };`;

	it("spreads what its getter returns", () => {
		expect(read(`${o} ({ a: true, ...o }).a;`)).toBe("number");
		expect(
			read(`class C { ${SET} ${GET} } ({ a: true, ...new C() }).a;`),
		).toBe("boolean");
	});

	it("is the pair's own type when a spread may replace it", () => {
		expect(
			read(
				`declare const s: { a?: boolean }; ({ ${GET_UNSTATED}, ${SET}, ...s }).a;`,
			),
		).toBe("string | number | boolean");
	});

	it("gives way whole to a property written after it", () => {
		expect(
			read(`({ set a(v) {}, ...{}, ${GET_UNSTATED}, a: true }).a;`),
		).toBe("boolean");
		expect(read(`({ ${GET}, ...{}, ${SET}, a: true }).a;`)).toBe("boolean");
	});

	it("gives a type argument what its getter returns", () => {
		expect(read(`${o} declare function f<T>(o: { a: T }): T; f(o);`)).toBe(
			"number",
		);
		expect(
			read(
				`${o} declare function f<T>(o: { set a(v: T | string); get a(): T }): T; f(o);`,
			),
		).toBe("number");
	});

	it("takes no type argument from the setter of a pair", () => {
		expect(
			read(
				`${o} declare function f<T, U>(o: { set a(v: T); get a(): U }): T; f(o);`,
			),
		).toBe("unknown");

		// One with no getter is all there is to read.
		expect(
			read(
				`${o} declare function f<T>(o: { b?: 1; set a(v: T) }): T; f(o);`,
			),
		).toBe("number");
	});
});
