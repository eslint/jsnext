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
			"((string | number | boolean | undefined)[]) => number",
			"() => string | number | boolean | undefined",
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

		expect(
			membersOf(`declare const t: [1, 2?, ...string[]]; t;`, ["length"]),
		).toEqual(["number"]);
	});

	it("reads the length of a tuple without one as each size it can have", () => {
		expect(membersOf(`declare const t: [1, 2]; t;`, ["length"])).toEqual([
			"2",
		]);
		expect(membersOf(`declare const t: []; t;`, ["length"])).toEqual(["0"]);
		expect(
			membersOf(
				`declare const t: readonly [string, number, boolean]; t;`,
				["length"],
			),
		).toEqual(["3"]);
		expect(
			membersOf(`const c = [1, "a"] as const; const t = c; t;`, [
				"length",
			]),
		).toEqual(["2"]);

		// The elements before the first optional one are always there.
		expect(
			membersOf(`declare const t: [a: string, b?: number]; t;`, [
				"length",
			]),
		).toEqual(["1 | 2"]);
		expect(
			membersOf(`declare const t: [a?: string, b?: number]; t;`, [
				"length",
			]),
		).toEqual(["0 | 1 | 2"]);
	});

	it("reads one length however often it is asked for", () => {
		const code = `declare const t: [1, 2]; t;`;
		const parsed = parse(code);
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const start = code.lastIndexOf("t;");
		const node = { type: "Identifier", start, end: start + 1 };

		expect(queries.getPropertyTypeId(node, "length")).toBe(
			queries.getPropertyTypeId(node, "length"),
		);
	});

	it("reads a tuple that spreads another as one tuple", () => {
		// The checker flattens the spread.
		expect(
			membersOf(`declare const t: [1, ...[2, 3]]; t;`, [
				"length",
				"0",
				"2",
			]),
		).toEqual(["3", "1", "3"]);
		expect(
			membersOf(`declare const t: [1, ...[2, ...[3, 4]], 5]; t;`, [
				"length",
				"3",
			]),
		).toEqual(["5", "4"]);
		expect(
			membersOf(`declare const t: [1, ...[2?, 3?]]; t;`, ["length"]),
		).toEqual(["1 | 2 | 3"]);
		expect(
			membersOf(`declare const t: [0, ...[1, ...string[]]]; t;`, [
				"length",
				"1",
			]),
		).toEqual(["number", "1"]);
		expect(
			membersOf(`declare const t: readonly [...[1, 2]]; t;`, [
				"length",
				"push",
			]),
		).toEqual(["2", null]);
		expect(
			membersOf(`declare const t: [...readonly [1, 2]]; t;`, ["length"]),
		).toEqual(["2"]);
	});

	it("is not read-only for the tuple it spreads being so", () => {
		expect(
			membersOf(`declare const t: [...readonly [1, 2]]; t;`, ["push"]),
		).not.toEqual([null]);
		expect(
			membersOf(`declare const t: [0, ...readonly [1, 2]]; t;`, ["push"]),
		).not.toEqual([null]);
	});

	it("declines the length of a tuple the checker lays out again", () => {
		// A required element after an optional one, and a second rest.
		expect(
			membersOf(`declare const t: [...[1?], 2]; t;`, ["length", "0"]),
		).toEqual([null, null]);
		expect(
			membersOf(`declare const t: [1?, ...[2, 3]]; t;`, ["length"]),
		).toEqual([null]);
		// A name that stands for itself, and one for no tuple.
		expect(
			membersOf(
				`declare const t: [1, ...Loop]; type Loop = [2, ...Loop]; t;`,
				["length", "1"],
			),
		).toEqual([null, null]);
		expect(
			membersOf(`type U = [1, 2] | [3]; declare const t: [0, ...U]; t;`, [
				"length",
				"1",
			]),
		).toEqual([null, null]);
		expect(
			membersOf(`type Opt = [a?: 1]; declare const t: [...Opt, 4]; t;`, [
				"length",
				"0",
			]),
		).toEqual([null, null]);
		expect(
			membersOf(`function f<T extends unknown[]>(t: [...T, 1]) { t; }`, [
				"length",
			]),
		).toEqual([null]);
	});

	it("reads a tuple that spreads one by its name as one tuple", () => {
		expect(
			membersOf(`type Rest = [2, 3]; declare const t: [1, ...Rest]; t;`, [
				"length",
				"1",
				"2",
			]),
		).toEqual(["3", "2", "3"]);
		expect(
			membersOf(
				`type Rest = [2, 3]; declare const t: [0, ...Rest, ...Rest, 4]; t;`,
				["length", "4", "5"],
			),
		).toEqual(["6", "3", "4"]);

		// Through a name for the name, and a generic one.
		expect(
			membersOf(
				`type A = [2, 3]; type B = A; type C = [1, ...B]; declare const t: [0, ...C]; t;`,
				["length", "3"],
			),
		).toEqual(["4", "3"]);
		expect(
			membersOf(
				`type Pair<T> = [T, T]; declare const t: [0, ...Pair<string>]; t;`,
				["length", "2"],
			),
		).toEqual(["3", "string"]);
		expect(
			membersOf(
				`namespace N { export type T2 = [1, 2]; } declare const t: [0, ...N.T2]; t;`,
				["length"],
			),
		).toEqual(["3"]);

		// With the optional and rest elements it has.
		expect(
			membersOf(
				`type Opt = [a?: 1, b?: 2]; declare const t: [0, ...Opt]; t;`,
				["length"],
			),
		).toEqual(["1 | 2 | 3"]);
		expect(
			membersOf(
				`type Var = [1, ...string[]]; declare const t: [0, ...Var]; t;`,
				["length", "1"],
			),
		).toEqual(["number", "1"]);

		// Read-only where the outer tuple is, not where the name's is.
		expect(
			membersOf(
				`type RO = readonly [7, 8]; declare const t: [0, ...RO]; t;`,
				["length", "push"],
			),
		).toEqual(["3", "((0 | 7 | 8)[]) => number"]);
		expect(
			membersOf(
				`type Rest = [2, 3]; declare const t: readonly [...Rest]; t;`,
				["length", "push"],
			),
		).toEqual(["2", null]);
	});

	it("does not read a type parameter's spread as the parameter", () => {
		expect(
			membersOf(`function f<T extends [1, 2]>(t: [...T]) { t; }`, [
				"length",
				"0",
			]),
		).toEqual([null, null]);
		expect(
			membersOf(`function f<T extends [1, 2]>(t: T) { t; }`, [
				"length",
				"0",
			]),
		).toEqual(["2", "1"]);
	});
});

describe("a tuple's members by name", () => {
	/**
	 * The names of the members of the last `t;` of a program.
	 * @param code The source text, which reads `t;` somewhere.
	 * @returns The names, or `null` where they are not known.
	 */
	function namesOf(code: string): string[] | null {
		const parsed = parse(code);
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const start = code.lastIndexOf("t;");

		return queries.getPropertyNames({
			type: "Identifier",
			start,
			end: start + 1,
		});
	}

	it("lists each element, then length, then the array's members", () => {
		const names = namesOf(`declare const t: [1, 2]; t;`)!;
		const array = namesOf(`declare const t: number[]; t;`)!;

		expect(names.slice(0, 4)).toEqual(["0", "1", "length", "toString"]);
		expect(names.slice(3)).toEqual(array.filter(name => name !== "length"));
		expect(names.filter(name => name === "length")).toHaveLength(1);
	});

	it("lists the read-only array's members for a read-only tuple", () => {
		const names = namesOf(`declare const t: readonly [1, 2]; t;`)!;

		expect(names.slice(0, 3)).toEqual(["0", "1", "length"]);
		expect(names).not.toContain("push");
		expect(names).toContain("indexOf");
	});

	it("lists an optional element and none from a rest element on", () => {
		expect(namesOf(`declare const t: [1, 2?]; t;`)!.slice(0, 3)).toEqual([
			"0",
			"1",
			"length",
		]);
		expect(
			namesOf(`declare const t: [1, ...string[], 2]; t;`)!.slice(0, 2),
		).toEqual(["0", "length"]);
		expect(namesOf(`declare const t: [...string[], 1]; t;`)![0]).toBe(
			"length",
		);
		expect(namesOf(`declare const t: []; t;`)![0]).toBe("length");
	});

	it("lists a literal under as const only where nothing types it", () => {
		expect(namesOf(`const t = [1, "a"] as const; t;`)!.slice(0, 3)).toEqual(
			["0", "1", "length"],
		);

		// The checker's literal is `[1, "a"]` here, with a `push`.
		const code = `const [a, b] = [1, "a"] as const;`;
		const parsed = parse(code);
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const start = code.indexOf("[1");

		expect(
			queries.getPropertyNames({
				type: "ArrayExpression",
				start,
				end: code.indexOf("]", start) + 1,
			}),
		).toBeNull();
	});

	it("lists a tuple that spreads another by its positions", () => {
		expect(
			namesOf(`declare const t: [1, ...[2, 3]]; t;`)!.slice(0, 4),
		).toEqual(["0", "1", "2", "length"]);
	});

	it("lists a tuple that spreads one by its name by its positions", () => {
		expect(
			namesOf(
				`type Rest = [2, 3]; declare const t: [1, ...Rest]; t;`,
			)!.slice(0, 4),
		).toEqual(["0", "1", "2", "length"]);
	});

	it("lists a tuple that spreads a name declared after it", () => {
		expect(
			namesOf(
				`declare const t: [1, ...Later]; type Later = [2, 3]; t;`,
			)!.slice(0, 4),
		).toEqual(["0", "1", "2", "length"]);
		expect(
			membersOf(
				`declare const t: [1, ...Later]; type Later = [2, 3]; t;`,
				["length", "1", "2"],
			),
		).toEqual(["3", "2", "3"]);
		// Through a name for the name, a generic alias, and optional ones.
		expect(
			membersOf(
				`declare const t: [1, ...A]; type A = B; type B = [2, 3]; t;`,
				["length", "2"],
			),
		).toEqual(["3", "3"]);
		expect(
			membersOf(
				`declare const t: [1, ...G<string>]; type G<T> = [T, T]; t;`,
				["length", "2"],
			),
		).toEqual(["3", "string"]);
		expect(
			membersOf(`declare const t: [1, ...Opt]; type Opt = [2?, 3?]; t;`, [
				"length",
			]),
		).toEqual(["1 | 2 | 3"]);
		expect(
			membersOf(
				`declare const t: readonly [...RO]; type RO = [1, 2]; t;`,
				["length"],
			),
		).toEqual(["2"]);
	});

	it("does not flatten a name that spreads itself", () => {
		const queries = (code: string): string => {
			const parsed = parse(code);
			const types = new Types(
				inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
				parsed,
			);
			const start = code.lastIndexOf("t;");

			return types.typeToString({
				type: "Identifier",
				start,
				end: start + 1,
			} as never);
		};

		expect(
			queries(
				`declare const t: [0, ...Loop]; type Loop = [1, ...Loop]; t;`,
			),
		).toBe("[0, ...Loop]");
		expect(
			queries(
				`type Loop = [1, ...Loop]; declare const t: [0, ...Loop]; t;`,
			),
		).toBe("[0, ...Loop]");
		expect(
			queries(
				`declare const t: [0, ...A]; type A = [1, ...B]; type B = [2, ...A]; t;`,
			),
		).toBe("[0, ...A]");
	});

	it("declines a tuple that spreads anything but an array or a tuple", () => {
		expect(
			namesOf(
				`declare const t: [1, ...Loop]; type Loop = [2, ...Loop]; t;`,
			),
		).toBeNull();
		expect(
			namesOf(
				`declare const t: [1, ...Later]; interface Later extends Array<number> {} t;`,
			),
		).toBeNull();
		expect(
			namesOf(`function f<T extends unknown[]>(t: [...T, 1]) { t; }`),
		).toBeNull();
	});

	it("lists what the file adds to the array's interface", () => {
		const names = namesOf(
			`interface Array<T> { extra: T } declare const t: [1, 2]; t;`,
		)!;

		expect(names.slice(0, 3)).toEqual(["0", "1", "length"]);
		expect(names.slice(-3)).toEqual([
			"extra",
			"[Symbol.iterator]",
			"[Symbol.unscopables]",
		]);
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
