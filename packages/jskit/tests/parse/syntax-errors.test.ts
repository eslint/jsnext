/**
 * @fileoverview Programs `parse()` refuses, and what it says about them.
 *
 * Every other suite in this directory is about programs that parse, so the
 * branch that ends in an error is the one nothing else takes. Each program
 * here is also refused by `@typescript-eslint/parser`; what is pinned is the
 * message and the position, which are this parser's own.
 */

import { describe, expect, it } from "vitest";
import { parse, ParseError } from "../../src/index.js";

/**
 * Parses a program that is expected to fail.
 * @param code The source text.
 * @param jsx Whether to read it as JSX.
 * @returns The message, with the position it carries.
 */
function failure(code: string, jsx: boolean): string {
	try {
		parse(code, { jsx });
	} catch (error) {
		expect(error).toBeInstanceOf(ParseError);

		return (error as ParseError).message;
	}

	return "parsed";
}

/**
 * Declares one `it()` per program, asserting how each is refused.
 * @param cases The programs and the messages expected.
 * @param jsx Whether to read them as JSX.
 * @returns Nothing.
 */
function refuses(cases: [string, string][], jsx = false): void {
	for (const [code, message] of cases) {
		it(`refuses ${JSON.stringify(code)}`, () => {
			expect(failure(code, jsx)).toBe(message);
		});
	}
}

describe("literals and names", () => {
	refuses([
		["\\u00zz", "Invalid escape sequence in identifier (1:1)"],
		["1e", "Invalid number (1:1)"],
		["1e+", "Invalid number (1:1)"],
		["1_;", "Numeric separator must be between two digits (1:2)"],
		["1__0", "Numeric separator must be between two digits (1:2)"],
		["0b1_2", "Identifier directly after number (1:4)"],
		["/a\nb/", "Unterminated regular expression (1:1)"],
		["a.#1", "Unexpected character '#' (1:3)"],
		[
			"var v\\u0061r;",
			"Keyword 'var' cannot be written with an escape sequence. (1:5)",
		],
	]);
});

describe("expressions and statements", () => {
	refuses([
		["`${a b}`", "Unexpected token 'b' (1:6)"],
		["throw\na;", "Illegal newline after throw (2:1)"],
		["new a?.()", "Unexpected token '(' (1:8)"],
		["@d export const a = 1;", "Decorators are not valid here (1:23)"],
		["@d export {};", "Decorators are not valid here (1:14)"],
	]);
});

describe("types", () => {
	refuses([
		["type T = `${A B}`;", "Unexpected token 'B' (1:15)"],
		["type A = B<C", "Expected '>' but found 'end of input' (1:13)"],
		["let a: B<", "Expected '>' but found 'end of input' (1:10)"],
	]);
});

describe("JSX", () => {
	refuses(
		[
			["<a b=c/>", "Expected a JSX attribute value (1:6)"],
			["<a {b}/>", "Expected '...' in a JSX spread attribute (1:5)"],
			["<a {...b c}/>", "Expected '}' to close the JSX attribute (1:10)"],
			["<a>{b c}</a>", "Expected '}' to close the JSX expression (1:7)"],
			["<a / b>", "Expected '>' to close the JSX element (1:6)"],
			["<a></a b>", "Expected '>' to close the JSX closing tag (1:8)"],
			["<a b='", "Unterminated JSX attribute value (1:6)"],
			["<a", "Expected '>' to close the JSX element (1:3)"],
			["<a>", "Unterminated JSX element (1:4)"],
		],
		true,
	);
});
