/**
 * @fileoverview The order a union's members are printed in. A
 * `ts.TypeChecker` orders them by when it made their types: the
 * primitives before anything a program writes, and `null` and
 * `undefined` printed last. `typeToString()` prints those where the
 * checker does and leaves the rest in the order they are recorded.
 * Every expectation here is what the checker prints, but one the test
 * of what is left says is not.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";

/**
 * The type of every expression statement of a program, as text.
 * @param code The program.
 * @returns The types, in order.
 */
function printed(code: string): string[] {
	const parsed = parse(code, { source: true });
	const queries = new Types(
		inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
		parsed,
	);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
		}
	}

	return found;
}

const DECLARED = `declare const a: {
	n: string[] | null; t: string; u: number | undefined; o: { x: 1 };
	b: boolean; k: 1 | 2; s: "a"; f: () => void; big: bigint; sym: symbol;
};
declare const c: boolean;
`;

describe("the order a union is printed in", () => {
	it("puts the primitives of a conditional's branches first", () => {
		expect(
			printed(
				`${DECLARED}c ? a.n : a.t; c ? a.o : a.t; c ? a.k : a.t; c ? a.f : a.t; c ? [1] : a.t; c ? {} : a.t;`,
			),
		).toEqual([
			"string | string[] | null",
			"string | { x: 1 }",
			"string | 1 | 2",
			"string | (() => void)",
			"string | number[]",
			"string | {}",
		]);
	});

	it("orders the primitives as the checker makes them", () => {
		expect(
			printed(
				`${DECLARED}c ? a.u : a.t; c ? a.b : a.t; c ? a.b : a.u; c ? a.big : a.u; c ? a.sym : a.big; c ? a.sym : a.t; c ? a.s : a.b;`,
			),
		).toEqual([
			"string | number | undefined",
			"string | boolean",
			"number | boolean | undefined",
			"number | bigint | undefined",
			"bigint | symbol",
			"string | symbol",
			'boolean | "a"',
		]);
	});

	it("prints null and undefined last, in that order", () => {
		expect(
			printed(
				`${DECLARED}c ? a.n : a.u; c ? undefined : a.o; c ? null : a.t; a.n ?? a.u;
declare const d: null | void | undefined | string; d;
declare const i: (string | undefined)[] | undefined | number; i;`,
			),
		).toEqual([
			"number | string[] | null | undefined",
			"{ x: 1 } | undefined",
			"string | null",
			"number | string[] | undefined",
			"string | void | null | undefined",
			"number | (string | undefined)[] | undefined",
		]);
	});

	it("orders a union as it is declared, too", () => {
		expect(
			printed(
				`declare const a: undefined | null | object | void | symbol | true | bigint | number | string; a;
declare const b: object | false | symbol; b;
declare const l: (object & { a: 1 }) | void | object; l;
declare const d: string[] | null | string; d;`,
			),
		).toEqual([
			"string | number | bigint | true | symbol | void | object | null | undefined",
			"false | symbol | object",
			"void | object | (object & { a: 1 })",
			"string | string[] | null",
		]);
	});

	it("prints true and false together as boolean, in its place", () => {
		expect(
			printed(
				`declare const c: void | false | object | true | symbol; c;
declare const e: true | "x" | false | number; e;`,
			),
		).toEqual([
			"boolean | symbol | void | object",
			'number | boolean | "x"',
		]);
	});

	it("orders the union a function returns and the one an array holds", () => {
		expect(
			printed(`${DECLARED}const g = () => c ? a.n : a.t; g; [a.o, a.t];`),
		).toEqual(["() => string | string[] | null", "(string | { x: 1 })[]"]);
	});

	it("leaves every other member where it is recorded", () => {
		// The checker prints the object first in both: it made it first.
		// The second is the one expectation here that is not its answer.
		expect(printed(`${DECLARED}c ? a.o : a.f; c ? a.f : a.o;`)).toEqual([
			"{ x: 1 } | (() => void)",
			"(() => void) | { x: 1 }",
		]);
		expect(printed(`${DECLARED}c ? a.o : a.k; c ? a.o : a.s;`)).toEqual([
			"{ x: 1 } | 1 | 2",
			'{ x: 1 } | "a"',
		]);
	});

	it("leaves an intersection as it is written", () => {
		expect(
			printed(
				`declare const x: { a: 1 } & object; x; declare const y: { b: 2 } & { a: 1 }; y;`,
			),
		).toEqual(["{ a: 1 } & object", "{ b: 2 } & { a: 1 }"]);
	});
});
