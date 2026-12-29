/**
 * @fileoverview Unit tests for the native binding's registration and for the
 * dispatch in this directory that consults it, against a stand-in binding.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { collectProblems, parse } from "./api.js";
import { ParseError } from "./errors.js";
import { setNative, type NativeBinding } from "./native.js";

/**
 * Registers a binding with only the given functions.
 * @param functions What the binding implements.
 * @returns Nothing.
 */
function register(functions: Partial<NativeBinding>): void {
	setNative(functions as NativeBinding);
}

afterEach(() => setNative(null));

describe("parse()", () => {
	it("hands the code and options to a registered binding", () => {
		const buffer = parse("a;") as ArrayBuffer;
		const native = vi.fn(() => buffer);

		register({ parse: native });

		expect(parse("b;", { jsx: true })).toBe(buffer);
		expect(native).toHaveBeenCalledWith("b;", { jsx: true });
	});

	it("unpacks a syntax error into a ParseError", () => {
		register({
			parse() {
				throw new Error("ParseError\u00015\u00012\u00013\u0001Bad");
			},
		});

		let caught;

		try {
			parse("x");
		} catch (error) {
			caught = error;
		}

		expect(caught).toBeInstanceOf(ParseError);
		expect(caught).toMatchObject({
			index: 5,
			lineNumber: 2,
			column: 3,
		});
		expect((caught as ParseError).message).toContain("Bad");
	});

	it.each(["plain", "Other\u00011\u00012\u00013\u0001Bad"])(
		"passes an error shaped differently through: %j",
		message => {
			const error = new Error(message);

			register({
				parse() {
					throw error;
				},
			});

			expect(() => parse("x")).toThrow(error);
		},
	);

	it("goes back to TypeScript when the binding is removed", () => {
		register({
			parse() {
				throw new Error("called");
			},
		});
		setNative(null);

		expect(() => parse("a;")).not.toThrow();
	});
});

describe("collectProblems()", () => {
	it("hands the buffer, the text, and the options to the binding", () => {
		const parsed = parse("a;");
		const native = vi.fn(() => []);

		register({ validate: native });

		expect(collectProblems(parsed, "module", "ts", false, true)).toEqual(
			[],
		);
		expect(native).toHaveBeenCalledWith(parsed, "a;", {
			sourceType: "module",
			dialect: "ts",
			jsx: false,
			declaration: true,
		});
	});
});
