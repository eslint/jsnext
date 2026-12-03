/**
 * @fileoverview A read under a well-known symbol, `made[Symbol.iterator]`:
 * the member's type where the object's type is one the file declares, and
 * no claim where it is declared anywhere else.
 */

import { describe, expect, it } from "vitest";
import { toAST } from "../../src/index.js";
import { typesOf } from "./helpers.js";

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

const DECLARED = `interface Listed { [Symbol.iterator](): Iterator<string>; readonly [Symbol.toStringTag]: string; [Symbol.asyncIterator]?: () => AsyncIterator<number>; "[Symbol.iterator]": 1 }
class Made<T> { [Symbol.iterator](): Iterator<T> { return null!; } get [Symbol.toStringTag](): string { return "x"; } static [Symbol.hasInstance](value: unknown): boolean { return true; } }
class Sub extends Made<number> {}
interface Gen<T> { [Symbol.iterator](): Iterator<T> } interface Deep extends Gen<boolean> {}
type Lit = { [Symbol.iterator](): Iterator<1>; [key: string]: unknown };
declare const listed: Listed; declare const made: Made<string>; declare const sub: Sub; declare const deep: Deep; declare const lit: Lit;
declare const arr: string[]; declare const m: Map<string, number>; declare const u: Listed | Made<1>; declare const a: any; declare const o: { x: 1 };
declare const key: unique symbol; declare const sym: symbol; declare const pair: [1, 2];
`;

describe("a read under a well-known symbol", () => {
	it("is the member's type", () => {
		expect(
			statements(
				`${DECLARED}listed[Symbol.iterator]; listed[Symbol.toStringTag]; listed[Symbol.asyncIterator]; listed["[Symbol.iterator]"]; listed[Symbol.iterator]();`,
			),
		).toEqual([
			"() => Iterator<string>",
			"string",
			"(() => AsyncIterator<number>) | undefined",
			"1",
			"Iterator<string>",
		]);
	});

	it("has the type arguments of the reference it is read off", () => {
		expect(
			statements(
				`${DECLARED}made[Symbol.iterator]; made[Symbol.iterator](); made[Symbol.toStringTag]; sub[Symbol.iterator]; deep[Symbol.iterator]; lit[Symbol.iterator]; listed?.[Symbol.iterator];`,
			),
		).toEqual([
			"() => Iterator<string>",
			"Iterator<string>",
			"string",
			"() => Iterator<number>",
			"() => Iterator<boolean>",
			"() => Iterator<1>",
			"() => Iterator<string>",
		]);
	});

	it("is what every declaration and the nearest class says", () => {
		expect(
			statements(
				`${DECLARED}interface Twice { [Symbol.toStringTag]: "a" } interface Twice { [Symbol.iterator](): Iterator<2> } declare const twice: Twice;
interface Over { [Symbol.iterator](): Iterator<1>; [Symbol.iterator](x: number): Iterator<2> } declare const over: Over;
class Hides extends Made<1> { [Symbol.iterator](): Iterator<1> & { extra: 1 } { return null!; } } declare const hides: Hides;
twice[Symbol.iterator]; twice[Symbol.toStringTag]; over[Symbol.iterator]; hides[Symbol.iterator];
if (listed[Symbol.asyncIterator]) { listed[Symbol.asyncIterator]; }`,
			),
		).toEqual([
			"() => Iterator<2>",
			'"a"',
			"{ (): Iterator<1>; (number): Iterator<2>; }",
			"() => Iterator<1> & { extra: 1 }",
		]);
	});

	it("is read through a type parameter's constraint", () => {
		expect(
			statements(
				`${DECLARED}function f<T extends Listed>(value: T) { return value[Symbol.toStringTag]; }
f(listed);`,
			),
		).toEqual(["string"]);
	});

	it("is anything off an any", () => {
		expect(statements(`${DECLARED}a[Symbol.iterator];`)).toEqual(["any"]);
	});

	it("is not claimed for a type the file does not declare the member of", () => {
		expect(
			statements(
				`${DECLARED}listed[Symbol.match]; arr[Symbol.iterator]; m[Symbol.iterator]; u[Symbol.iterator]; o[Symbol.iterator]; "s"[Symbol.iterator]; pair[Symbol.iterator]; Made[Symbol.iterator]; made[Symbol.hasInstance];`,
			),
		).toEqual([
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
		]);
	});

	it("is not claimed for a primitive, a bare type parameter, or an import", () => {
		expect(
			statements(
				`import { Far } from "./far"; declare const far: Far; declare const n: number; declare const nothing: null;
function bare<T>(value: T) { return value[Symbol.iterator]; }
n[Symbol.iterator]; far[Symbol.iterator]; bare(1); nothing?.[Symbol.iterator];`,
			),
		).toEqual(["unknown", "unknown", "unknown", "unknown"]);
	});

	it("is not an array's element, under any symbol", () => {
		expect(
			statements(
				`${DECLARED}arr[key]; arr[sym]; listed[key]; lit[sym]; arr[0];`,
			),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "string"]);
	});

	it("is not read under a Symbol the file declares", () => {
		expect(
			statements(
				`const Symbol = { iterator: "x" } as const; declare const listed: { x: 2 };
listed[Symbol.iterator];`,
			),
		).toEqual(["2"]);
	});
});
