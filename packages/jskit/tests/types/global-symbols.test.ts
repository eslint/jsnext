/**
 * @fileoverview Tests for what several scripts say of one global beside
 * its named members: the members under a symbol and the index signatures
 * each declaration adds.
 */

//-----------------------------------------------------------------------------
// Imports
//-----------------------------------------------------------------------------

import { describe, it, expect } from "vitest";
import { parse, toAST, analyze, inferTypes, Types } from "../../src/index.js";

//-----------------------------------------------------------------------------
// Helpers
//-----------------------------------------------------------------------------

interface Answer {
	type: string;
	names: string[] | null;
	indexes: string[] | null;
}

/**
 * The type buffer of a script.
 * @param code The source text.
 * @returns The buffer.
 */
function scriptOf(code: string): ArrayBuffer {
	const parsed = parse(code, { sourceType: "script" });

	return inferTypes(parsed, analyze(parsed, { sourceType: "script" }));
}

/**
 * What the queries say of each expression statement of a program.
 * @param code The source text.
 * @param scripts The source text of each script given as a global.
 * @returns One entry for each statement.
 */
function answers(code: string, scripts: string[]): Answer[] {
	const parsed = parse(code, { source: true });
	const queries = new Types(
		inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
			globals: scripts.map(scriptOf),
		}),
		parsed,
	);

	return toAST(parsed)
		.body.filter(statement => statement.type === "ExpressionStatement")
		.map(statement => {
			const node = statement.expression as never;
			const indexes = queries.getIndexSignatures(node);

			return {
				type: queries.typeToString(node),
				names: queries.getPropertyNames(node),
				indexes:
					indexes === null
						? null
						: indexes.map(
								info =>
									`${queries.typeToStringById(info.keyTypeId)}: ${queries.typeToStringById(info.typeId)}`,
							),
			};
		});
}

/**
 * The first answer: the one for the global itself.
 * @param code The source text.
 * @param scripts The source text of each script given as a global.
 * @returns The names and the index signatures.
 */
function listed(
	code: string,
	scripts: string[],
): Pick<Answer, "names" | "indexes"> {
	const { names, indexes } = answers(code, scripts)[0];

	return { names, indexes };
}

/**
 * The type of each expression statement.
 * @param code The source text.
 * @param scripts The source text of each script given as a global.
 * @returns The types, as text.
 */
function typed(code: string, scripts: string[]): string[] {
	return answers(code, scripts).map(answer => answer.type);
}

const USING = "export {};\ndeclare const s: Settings; s;";

//-----------------------------------------------------------------------------
// Tests
//-----------------------------------------------------------------------------

describe("the members under a symbol several scripts give a global", () => {
	it("lists every declaration's, after the members under a name", () => {
		expect(
			listed(USING, [
				"interface Settings { a: 1; [Symbol.iterator]: 2 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			]),
		).toEqual({
			names: ["a", "b", "[Symbol.iterator]", "[Symbol.toPrimitive]"],
			indexes: [],
		});
	});

	it("lists one a later declaration alone has", () => {
		expect(
			listed(USING, [
				"interface Settings { a: 1 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			]),
		).toEqual({
			names: ["a", "b", "[Symbol.toPrimitive]"],
			indexes: [],
		});
	});

	it("lists those of three declarations in the order declared", () => {
		expect(
			listed(USING, [
				"interface Settings { a: 1; [Symbol.iterator]: 2 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
				"interface Settings { [Symbol.asyncIterator]: 5; [key: `data-${string}`]: 6 }",
			]),
		).toEqual({
			names: [
				"a",
				"b",
				"[Symbol.iterator]",
				"[Symbol.toPrimitive]",
				"[Symbol.asyncIterator]",
			],
			indexes: ["`data-${string}`: 6"],
		});
	});

	it("lists a class's and an interface's together", () => {
		const scripts = [
			"interface Settings { a: 1; [Symbol.iterator]: 2 }",
			"declare class Settings { b: 3; [Symbol.toPrimitive]: 4 }",
		];

		expect(listed(USING, scripts).names).toEqual([
			"a",
			"b",
			"[Symbol.iterator]",
			"[Symbol.toPrimitive]",
		]);
		expect(listed(USING, scripts.reverse()).names).toEqual([
			"b",
			"a",
			"[Symbol.toPrimitive]",
			"[Symbol.iterator]",
		]);
	});

	it("lists a base's after them all", () => {
		expect(
			listed(USING, [
				"interface Base { [Symbol.asyncIterator]: 9; z: 1 }\ninterface Settings extends Base { a: 1; [Symbol.iterator]: 2 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			]).names,
		).toEqual([
			"a",
			"b",
			"[Symbol.iterator]",
			"[Symbol.toPrimitive]",
			"z",
			"[Symbol.asyncIterator]",
		]);
	});

	it("reads a member one declaration alone has", () => {
		expect(
			typed(
				"export {};\ndeclare const s: Settings; s[Symbol.iterator]; s[Symbol.toPrimitive]; s[Symbol.asyncIterator]; s.a; s.b;",
				[
					"interface Settings { a: 1; [Symbol.iterator]: 2 }",
					"interface Settings { b: 3; [Symbol.toPrimitive]?: 4 }",
				],
			),
		).toEqual(["2", "4 | undefined", "unknown", "1", "3"]);
	});

	it("reads one for the type arguments of a reference", () => {
		const scripts = [
			"interface Box<T> { a: T; [Symbol.iterator]: T }",
			"interface Box<T> { b: T[]; [Symbol.toPrimitive]?: T; [key: symbol]: T | undefined }",
		];
		const code =
			"export {};\ndeclare const s: Box<string>; s; s[Symbol.iterator]; s[Symbol.toPrimitive];";

		expect(answers(code, scripts)[0]).toEqual({
			type: "Box<string>",
			names: ["a", "b", "[Symbol.iterator]", "[Symbol.toPrimitive]"],
			indexes: ["symbol: string | undefined"],
		});
		expect(typed(code, scripts).slice(1)).toEqual([
			"string",
			"string | undefined",
		]);
	});

	it("does not list or read a member two declarations write", () => {
		const scripts = [
			"interface Settings { a: 1; [Symbol.iterator](): 2 }",
			"interface Settings { b: 3; [Symbol.iterator](x: 1): 2; [Symbol.toPrimitive]: 5 }",
		];

		expect(listed(USING, scripts)).toEqual({ names: null, indexes: null });
		expect(
			typed(
				"export {};\ndeclare const s: Settings; s[Symbol.iterator]; s[Symbol.toPrimitive];",
				scripts,
			),
		).toEqual(["unknown", "5"]);
	});

	it("does not list where a declaration has a member under a symbol it made", () => {
		const scripts = [
			"declare const mine: unique symbol;\ninterface Settings { a: 1; [mine]: 2 }",
			"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
		];

		expect(listed(USING, scripts)).toEqual({ names: null, indexes: null });
		expect(
			typed(
				"export {};\ndeclare const s: Settings; s[Symbol.toPrimitive];",
				scripts,
			),
		).toEqual(["4"]);
	});

	it("does not read a member a base has", () => {
		expect(
			typed(
				"export {};\ndeclare const s: Settings; s[Symbol.asyncIterator];",
				[
					"interface Base { [Symbol.asyncIterator]: 9 }\ninterface Settings extends Base { a: 1 }",
					"interface Settings { b: 3 }",
				],
			),
		).toEqual(["unknown"]);
	});
});

describe("the index signatures several scripts give a global", () => {
	it("lists one for each key, whichever declaration has it", () => {
		expect(
			listed(USING, [
				"interface Settings { a: 1; [key: number]: 2 }",
				"interface Settings { b: 1; [key: symbol]: 3 }",
			]),
		).toEqual({ names: ["a", "b"], indexes: ["number: 2", "symbol: 3"] });
	});

	it("lists a string's beside a number's", () => {
		expect(
			listed(USING, [
				"interface Settings { a: 1; [k: string]: 1 | 2 }",
				"interface Settings { [k: number]: 2 }",
			]),
		).toEqual({ names: ["a"], indexes: ["string: 1 | 2", "number: 2"] });
	});

	it("does not list where two declarations have one for a key", () => {
		for (const key of ["string", "number", "symbol"]) {
			expect(
				listed(USING, [
					`interface Settings { [k: ${key}]: 2 }`,
					`interface Settings { b: 2; [k: ${key}]: 2 }`,
				]),
			).toEqual({ names: null, indexes: null });
		}
	});

	it("does not list where two declarations have one for a pattern", () => {
		expect(
			listed(USING, [
				"interface Settings { [k: `a-${string}`]: 2 }",
				"interface Settings { [k: `b-${string}`]: 2 }",
			]),
		).toEqual({ names: null, indexes: null });
	});
});
