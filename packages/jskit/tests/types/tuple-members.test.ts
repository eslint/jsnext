/**
 * @fileoverview The members a tuple has from the array it extends, read
 * by type: `push` on a `[1, 2]` is `(...items: (1 | 2)[]) => number`. A
 * tuple is an `Array` of the union of its elements, or a `ReadonlyArray`
 * of it, and what it declares itself — `length`, and a member for each
 * position — is not the array's to say.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, Types } from "../../src/index.js";

/**
 * The type of each member of `t`, spelled out.
 * @param code The source text, which reads `t;` somewhere.
 * @param members The members' names.
 * @returns Each member's type as text, `null` for a member with none.
 */
function membersOf(code: string, members: string[]): (string | null)[] {
	const parsed = parse(code);
	const queries = new Types(
		inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
		parsed,
	);
	const start = code.lastIndexOf("t;");
	const node = { type: "Identifier", start, end: start + 1 };

	return members.map(member => {
		const type = queries.getPropertyTypeId(node, member);

		return type === 0 ? null : queries.typeToStringById(type);
	});
}

describe("a tuple's members by type", () => {
	it("reads the array's members with the elements between them", () => {
		expect(
			membersOf(`declare const t: [1, 2]; t;`, [
				"push",
				"indexOf",
				"at",
				"pop",
			]),
		).toEqual([
			"((1 | 2)[]) => number",
			"(1 | 2, number | undefined) => number",
			"(number) => 1 | 2 | undefined",
			"() => 1 | 2 | undefined",
		]);
	});

	it("reads one type for elements that are one type", () => {
		expect(
			membersOf(
				`type P = [x: number, y: number]; declare const t: P; t;`,
				["push", "join"],
			),
		).toEqual(["(number[]) => number", "(string | undefined) => string"]);

		// A literal beside its primitive is the primitive.
		expect(membersOf(`declare const t: [1, number]; t;`, ["pop"])).toEqual([
			"() => number | undefined",
		]);
	});

	it("reads an optional element with undefined and a rest element's elements", () => {
		expect(
			membersOf(`declare const t: [string, number?, ...boolean[]]; t;`, [
				"push",
				"pop",
			]),
		).toEqual([
			"((string | number | undefined | boolean)[]) => number",
			"() => string | number | undefined | boolean",
		]);
	});

	it("reads a readonly tuple as a readonly array", () => {
		expect(
			membersOf(`declare const t: readonly [a: string, b: number]; t;`, [
				"push",
				"indexOf",
				"slice",
			]),
		).toEqual([
			null,
			"(string | number, number | undefined) => number",
			"(number | undefined, number | undefined) => (string | number)[]",
		]);
	});

	it("reads an empty tuple as an array of nothing", () => {
		expect(membersOf(`declare const t: []; t;`, ["push", "pop"])).toEqual([
			"(never[]) => number",
			"() => undefined",
		]);
	});

	it("reads elements that are types of the file", () => {
		expect(
			membersOf(
				`interface A { a: 1 } interface B { b: 2 } declare const t: [A, B]; t;`,
				["pop"],
			),
		).toEqual(["() => A | B | undefined"]);
	});

	it("reads the member at a position off the tuple's elements", () => {
		expect(
			membersOf(`declare const t: readonly [1, [2, 3]]; t;`, [
				"0",
				"1",
				"2",
			]),
		).toEqual(["1", "[2, 3]", null]);

		// An optional element may be absent.
		expect(
			membersOf(`declare const t: [a: string, b?: number]; t;`, [
				"0",
				"1",
			]),
		).toEqual(["string", "number | undefined"]);

		// From a rest element on, a position is no member.
		expect(
			membersOf(`declare const t: [string, number?, ...boolean[]]; t;`, [
				"0",
				"1",
				"2",
				"3",
			]),
		).toEqual(["string", "number | undefined", null, null]);
		expect(
			membersOf(`declare const t: [...string[], number]; t;`, ["0", "1"]),
		).toEqual([null, null]);

		// Only a name a position is written as.
		expect(
			membersOf(`declare const t: [1, 2]; t;`, [
				"1.0",
				"-1",
				"1.5",
				"nope",
			]),
		).toEqual([null, null, null, null]);
	});

	it("reads the length of a tuple with a rest element", () => {
		expect(
			membersOf(`declare const t: [string, ...boolean[]]; t;`, [
				"length",
			]),
		).toEqual(["number"]);

		// `2`, and `1 | 2`: a literal for each size, which nothing here makes.
		expect(membersOf(`declare const t: [1, 2]; t;`, ["length"])).toEqual([
			null,
		]);
		expect(
			membersOf(`declare const t: [a: string, b?: number]; t;`, [
				"length",
			]),
		).toEqual([null]);
	});

	it("declines a tuple whose elements make no one type here", () => {
		expect(
			membersOf(`function f<T extends unknown[]>(t: [...T, 1]) { t; }`, [
				"pop",
			]),
		).toEqual([null]);
	});

	it("declines where the file declares the array's interface", () => {
		expect(
			membersOf(
				`interface Array<T> { extra: T } declare const t: [1, 2]; t;`,
				["push"],
			),
		).toEqual([null]);
	});
});
