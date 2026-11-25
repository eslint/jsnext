/**
 * @fileoverview What the analysis records of signatures and of the members
 * that declare them, and the queries that read it back.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	Types,
	TYPE_NONE,
} from "../../src/index.js";

/** A program's queries, and the expression its last statement is. */
interface Asked {
	queries: Types;
	node: never;
}

/**
 * Analyzes a program and finds the expression of one of its statements.
 * @param code The source text.
 * @param statement Which top-level statement to take, the last by default.
 * @returns The queries and the statement's expression.
 */
function ask(code: string, statement = -1): Asked {
	const parsed = parse(code, { source: true });
	const queries = new Types(
		inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
		parsed,
	);
	const body = toAST(parsed).body;
	const at = statement < 0 ? body.length + statement : statement;

	return {
		queries,
		node: (body[at] as unknown as { expression: never }).expression,
	};
}

/**
 * Renders signatures the way a function type is rendered.
 * @param queries The program's queries.
 * @param signatures The signatures' type IDs.
 * @returns One rendering for each.
 */
function rendered(queries: Types, signatures: number[]): string[] {
	return signatures.map(
		signature =>
			`(${queries
				.parameterTypeIdsById(signature)
				.map(type => queries.typeToStringById(type))
				.join(", ")}) => ${queries.typeToStringById(
				queries.returnTypeIdById(signature),
			)}`,
	);
}

describe("call signatures", () => {
	/**
	 * The call signatures of the last statement's expression.
	 * @param code The source text.
	 * @returns One rendering for each signature.
	 */
	function calls(code: string): string[] {
		const { queries, node } = ask(code);

		return rendered(queries, queries.getCallSignatures(node));
	}

	it("lists one signature for a function", () => {
		expect(calls(`function f(a: string): number { return 1; } f;`)).toEqual(
			["(string) => number"],
		);
		expect(calls(`const f = (a: boolean): void => {}; f;`)).toEqual([
			"(boolean) => void",
		]);
		expect(calls(`declare const f: (a: string) => number; f;`)).toEqual([
			"(string) => number",
		]);
	});

	it("lists every overload of an overloaded function, as written", () => {
		expect(
			calls(
				`function f(a: string): string;
				function f(a: number): number;
				function f(a: any): any { return a; }
				f;`,
			),
		).toEqual(["(string) => string", "(number) => number"]);
		expect(
			calls(
				`interface I { m(a: string): 1; m(a: number): 2; }
				declare const i: I;
				i.m;`,
			),
		).toEqual(["(string) => 1", "(number) => 2"]);
	});

	it("lists the call signatures of an interface and a type literal", () => {
		expect(
			calls(`interface F { (x: number): string } declare const f: F; f;`),
		).toEqual(["(number) => string"]);
		expect(
			calls(
				`type G = { (x: number): string; (x: string): number; p: number };
				declare const g: G;
				g;`,
			),
		).toEqual(["(number) => string", "(string) => number"]);
	});

	it("reads a name for a function type and an inherited signature", () => {
		expect(
			calls(`type Fn = (a: string) => number; declare const f: Fn; f;`),
		).toEqual(["(string) => number"]);
		expect(
			calls(
				`interface Base { (x: number): string }
				interface Derived extends Base { p: number }
				declare const d: Derived;
				d;`,
			),
		).toEqual(["(number) => string"]);
	});

	it("lists none for what is not known to be called", () => {
		expect(calls(`declare const o: { p: number }; o;`)).toEqual([]);
		expect(calls(`declare const s: string; s;`)).toEqual([]);
		expect(calls(`declare const u: unknown; u;`)).toEqual([]);
		expect(calls(`class C {} C;`)).toEqual([]);
		expect(
			calls(`interface I { p: number } declare const i: I; i;`),
		).toEqual([]);
		expect(
			calls(`declare const f: (() => string) | (() => number); f;`),
		).toEqual([]);
		expect(calls(`declare const m: Map<string, number>; m;`)).toEqual([]);
		expect(calls(`nothing;`)).toEqual([]);
	});

	it("says nothing of a type that is not one signature", () => {
		const { queries, node } = ask(
			`function f(a: string): string;
			function f(a: number): number;
			function f(a: any): any { return a; }
			f;`,
		);
		const overloaded = queries.getTypeId(node);

		expect(queries.parameterTypeIdsById(overloaded)).toEqual([]);
		expect(queries.returnTypeIdById(overloaded)).toBe(TYPE_NONE);
		expect(queries.parameterTypeIdsById(TYPE_NONE)).toEqual([]);
		expect(queries.returnTypeIdById(TYPE_NONE)).toBe(TYPE_NONE);
	});
});

describe("construct signatures", () => {
	/**
	 * The construct signatures of the last statement's expression.
	 * @param code The source text.
	 * @returns One rendering for each signature.
	 */
	function constructs(code: string): string[] {
		const { queries, node } = ask(code);

		return rendered(queries, queries.getConstructSignatures(node));
	}

	it("lists the construct signatures of an interface", () => {
		expect(
			constructs(
				`interface W { w: 1 }
				interface Maker { new (x: string): W; new (x: number): W }
				declare const m: Maker;
				m;`,
			),
		).toEqual(["(string) => W", "(number) => W"]);
	});

	it("lists a constructor type written out as its own signature", () => {
		expect(
			constructs(
				`interface W { w: 1 }
				declare const m: new (x: string) => W;
				m;`,
			),
		).toEqual(["(string) => W"]);
	});

	it("lists none for a function, a class, or a plain object", () => {
		expect(constructs(`function f() {} f;`)).toEqual([]);
		expect(constructs(`class C { constructor(a: string) {} } C;`)).toEqual(
			[],
		);
		expect(constructs(`declare const o: { p: number }; o;`)).toEqual([]);
		expect(
			constructs(
				`interface F { (x: number): string } declare const f: F; f;`,
			),
		).toEqual([]);
	});

	it("keeps a constructor type out of the call signatures", () => {
		const { queries, node } = ask(
			`interface W { w: 1 } declare const m: new (x: string) => W; m;`,
		);

		expect(queries.getCallSignatures(node)).toEqual([]);
	});
});

describe("a property read through type arguments", () => {
	/**
	 * The type of a property of the last statement's expression.
	 * @param code The source text.
	 * @param name The property's name.
	 * @returns The property's type, rendered.
	 */
	function property(code: string, name: string): string {
		const { queries, node } = ask(code);

		return queries.typeToStringById(queries.getPropertyTypeId(node, name));
	}

	it("answers with the argument written for a type parameter", () => {
		const box = `class Box<T, U = number> { value!: T; other!: U; list!: T[]; n!: number }`;

		expect(
			property(`${box} declare const b: Box<string>; b;`, "value"),
		).toBe("string");
		expect(
			property(
				`${box} declare const b: Box<string, boolean>; b;`,
				"other",
			),
		).toBe("boolean");
		expect(property(`${box} declare const b: Box<string>; b;`, "n")).toBe(
			"number",
		);
		expect(
			property(
				`interface I<T> { v: T } declare const i: I<"a" | "b">; i;`,
				"v",
			),
		).toBe(`"a" | "b"`);
	});

	it("answers with a default, and with nothing where there is none", () => {
		const box = `class Box<T, U = number> { value!: T; other!: U }`;

		expect(
			property(`${box} declare const b: Box<string>; b;`, "other"),
		).toBe("number");
		expect(property(`${box} const b = new Box(); b;`, "value")).toBe(
			"unknown",
		);
	});

	it("reads through a base written with arguments, and an alias", () => {
		expect(
			property(
				`class A<T> { v!: T }
				class B extends A<string> {}
				declare const b: B;
				b;`,
				"v",
			),
		).toBe("string");
		expect(
			property(
				`class A<U> { v!: U }
				class B<T> extends A<T> {}
				declare const b: B<number>;
				b;`,
				"v",
			),
		).toBe("number");
		expect(
			property(
				`class Box<T> { value!: T }
				type SB = Box<string>;
				declare const b: SB;
				b;`,
				"value",
			),
		).toBe("string");
		expect(
			property(
				`interface Inner<T> { v: T }
				type Outer<T> = Inner<T>;
				declare const o: Outer<boolean>;
				o;`,
				"v",
			),
		).toBe("boolean");
	});

	it("leaves a type that holds a parameter deeper as declared", () => {
		expect(
			property(
				`class Box<T> { list!: T[] } declare const b: Box<string>; b;`,
				"list",
			),
		).toBe("T[]");
	});

	it("still reads a plain member, a missing one, and no type at all", () => {
		expect(
			property(`interface P { k: string } declare const p: P; p;`, "k"),
		).toBe("string");
		expect(
			property(`interface P { k: string } declare const p: P; p;`, "z"),
		).toBe("unknown");
		expect(
			property(
				`interface Q { [key: string]: number; k: string }
				declare const q: Q;
				q;`,
				"k",
			),
		).toBe("string");
		expect(property(`nothing;`, "k")).toBe("unknown");
		expect(
			property(
				`class Box<T> { value!: T } class Box2<T> extends Box<T> {}
				declare const b: Box2<string>;
				b;`,
				"missing",
			),
		).toBe("unknown");
	});
});
