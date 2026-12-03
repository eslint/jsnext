/**
 * @fileoverview The order a global's declarations merge in: every
 * script's, in the order the buffers are given, and then what each
 * module's `declare global` block adds, wherever its buffer is.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	Types,
	type InferTypesOptions,
} from "../../src/index.js";

/**
 * Infers the types of one file.
 * @param code The source text.
 * @param options How the types are inferred.
 * @returns The type buffer.
 */
function typesOf(code: string, options: InferTypesOptions = {}): ArrayBuffer {
	const parsed = parse(code, { source: true });

	return inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
}

/**
 * What the queries answer for each expression statement of a program.
 * @param code The source text.
 * @param globals The source of each file whose globals it can name.
 * @returns The type and the property names of each, in source order.
 */
function answers(
	code: string,
	globals: string[],
): { type: string; names: string[] | null }[] {
	const buffers = globals.map(text => typesOf(text));
	const parsed = parse(code, { source: true });
	const queries = new Types(typesOf(code, { globals: buffers }), parsed, {
		globals: buffers,
	});
	const found: { type: string; names: string[] | null }[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push({
				type: queries.typeToString(statement.expression),
				names: queries.getPropertyNames(statement.expression),
			});
		}
	}

	return found;
}

const USING = "export {};\ndeclare const s: Settings; s;";

describe("the order a global's declarations merge in", () => {
	it("lists a script's members before a module's block, given first", () => {
		expect(
			answers(USING, [
				"export {};\ndeclare global { interface Settings { others: 1 } }",
				"interface Settings { theirs: 2 }",
			])[0].names,
		).toEqual(["theirs", "others"]);
	});

	it("lists the scripts in their order, then the blocks in theirs", () => {
		expect(
			answers(USING, [
				"export {};\ndeclare global { interface Settings { two: 1 } }",
				"interface Settings { theirs: 2 }",
				"export {};\ndeclare global { interface Settings { one: 1 } }",
				"interface Settings { last: 2 }",
			])[0].names,
		).toEqual(["theirs", "last", "two", "one"]);
	});

	it("lists a class's members where the class is declared", () => {
		expect(
			answers(
				"export {};\ndeclare const s: Settings; s; new Settings();",
				[
					"export {};\ndeclare global { interface Settings { others: 1 } }",
					"interface Settings { theirs: 2 }",
					"declare class Settings { cls: 1 }",
				],
			),
		).toEqual([
			{ type: "Settings", names: ["theirs", "cls", "others"] },
			{ type: "Settings", names: ["theirs", "cls", "others"] },
		]);
	});

	it("lists what is added to a library interface the same way", () => {
		const names = answers("export {};\ndeclare const d: Date; d;", [
			"export {};\ndeclare global { interface Date { block: 1 } }",
			"interface Date { script: 1 }",
		])[0].names;

		expect(names?.slice(-3)).toEqual([
			"script",
			"block",
			"[Symbol.toPrimitive]",
		]);
	});

	it("puts a script's overload before a block's", () => {
		expect(
			answers("export {};\nf;", [
				"export {};\ndeclare global { function f(x: string): 1; }",
				"declare function f(x: number): 2;",
			])[0].type,
		).toBe("{ (number): 2; (string): 1; }");
	});
});
