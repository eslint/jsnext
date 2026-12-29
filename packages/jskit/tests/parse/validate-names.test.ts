/**
 * @fileoverview The validator on names and targets written the long way
 * around: spelled with an escape, bound inside a pattern, wrapped in a
 * TypeScript assertion, or reached from one class inside another.
 */

import { describe, expect, it } from "vitest";
import { parse, validate } from "../../src/index.js";

/**
 * Validates a source text and returns the messages.
 * @param code The source text to check.
 * @param jsx Whether the source is JSX.
 * @returns The message of every problem found.
 */
function messages(code: string, jsx = false): string[] {
	return validate(parse(code, { jsx }), { jsx }).map(
		problem => problem.message,
	);
}

describe("redeclarations", () => {
	it("compares what an escaped name spells, whichever comes first", () => {
		const problem = ["Identifier 'a' has already been declared."];

		expect(messages("let a; let \\u0061;")).toEqual(problem);
		expect(messages("let \\u0061; let a;")).toEqual(problem);
		expect(messages("let \\u0061; let \\u0061;")).toEqual(problem);
	});

	it("compares the name and not the annotation after it", () => {
		expect(messages("let a: number; let a: string;")).toEqual([
			"Identifier 'a' has already been declared.",
		]);
	});

	it("keeps the implementation when a signature follows it", () => {
		expect(
			messages("function f() {} function f(): void; function f() {}"),
		).toEqual(["Identifier 'f' has already been declared."]);
	});
});

describe("exported patterns", () => {
	it("accepts names bound at every depth", () => {
		expect(
			messages(
				"export const [a, , [b = 1, ...c], { d, e: f = 2, ...g }] = h;",
			),
		).toEqual([]);
	});

	it.each([
		"const a = 0; export { a }; export const [[b, ...c], { d: e }] = 1; export { a as b };",
		"const a = 0; export { a }; export const [[b, ...c], { d: e }] = 1; export { a as c };",
		"const a = 0; export { a }; export const [[b, ...c], { d: e }] = 1; export { a as e };",
		"const a = 0; export { a }; export const { b: c = 1 } = 1; export { a as c };",
	])("reports a second export of a name bound in %s", code => {
		const name = /as (\w)/u.exec(code)![1];

		expect(messages(code)).toEqual([`Duplicate export of '${name}'.`]);
	});
});

describe("module export names", () => {
	const problem = [
		"A module export name written as a string must be well-formed Unicode.",
	];

	it("reports a high surrogate with no low one after it", () => {
		expect(messages("let a; export { a as '\\ud800x' };")).toEqual(problem);
		expect(messages("let a; export { a as '\ud800x' };")).toEqual(problem);
	});

	it("accepts a surrogate pair", () => {
		expect(messages("let a; export { a as '\ud83d\ude00' };")).toEqual([]);
	});
});

describe("reserved words written with an escape", () => {
	it("reports the word the escape spells", () => {
		expect(messages("({ \\u0061wait } = b);")).toEqual([
			"'await' cannot be used as an identifier in a module.",
		]);
	});

	it("accepts an escaped name that spells no reserved word", () => {
		expect(messages("({ \\u0061b } = c); let \\u0061b: number;")).toEqual(
			[],
		);
	});
});

describe("assignment targets", () => {
	it.each([
		"(a!) = 1;",
		"(a as B) = 1;",
		"(a satisfies B) = 1;",
		"[a!, (b as C)] = d;",
		"for ((a as B) of c);",
	])("looks through the TypeScript wrapper in %s", code => {
		expect(messages(code)).toEqual([]);
	});
});

describe("arguments in nested classes", () => {
	const field = "'arguments' cannot be used in a class field initializer.";
	const block = "'arguments' cannot be used in a class static block.";

	it.each([
		["class A { a = class { b = arguments; }; }", [field]],
		["class A { a = class { [arguments] = 1; }; }", [field]],
		["class A { a = class { accessor [arguments] = 1; }; }", [field]],
		["class A { a = class { @arguments b; }; }", [field]],
		["class A { a = class { static { arguments; } }; }", [block]],
	])("reports %s once", (code, expected) => {
		expect(messages(code)).toEqual(expected);
	});
});

describe("JSX tag names", () => {
	it.each([
		"<a.b></a . b>;",
		"<a\u2028.b></a.\u2029b>;",
		"<a\ufeff.b></a.b>;",
		"<a:b></a : b>;",
	])("ignores the whitespace inside %j", code => {
		expect(messages(code, true)).toEqual([]);
	});

	it("still reports two different names", () => {
		expect(messages("<a . b></a.c>;", true)).toHaveLength(1);
	});
});
