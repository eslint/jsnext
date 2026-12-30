/**
 * @fileoverview Tests for `parse()`'s `dialect` option — the third place two
 * readings of the same text are both valid, after `sourceType` and `jsx`.
 *
 * `f<A, B>(a + b)` is a call with explicit type arguments in TypeScript and
 * the two comparisons `(f < A)` and `(B > (a + b))` in JavaScript. No tree
 * stands for both, so phase one has to be told which language it is reading.
 */

import * as espree from "espree";
import { describe, expect, it } from "vitest";
import { parse, toAST, validate } from "../../src/index.js";
import type { ExpressionStatement, Node } from "../../src/index.js";

/**
 * Reduces the first expression of a program to a compact shape string, so a
 * test can state the tree it expects on one line.
 * @param code The source text to parse.
 * @param dialect Which language phase one should read the text as.
 * @returns The shape of the first statement's expression.
 */
function shape(code: string, dialect: "js" | "ts"): string {
	const ast = toAST(parse(code, { dialect }), { dialect });
	const statement = ast.body[0];

	if (statement.type !== "ExpressionStatement") {
		throw new TypeError(`${code} is not an expression statement.`);
	}

	/**
	 * Walks one node.
	 * @param node The node to describe.
	 * @returns Its shape.
	 */
	function describeNode(node: Node): string {
		switch (node.type) {
			case "Identifier":
				return node.name;

			case "Literal":
				return String(node.value);

			case "BinaryExpression":
				return `(${describeNode(node.left)} ${node.operator} ${describeNode(node.right)})`;

			case "SequenceExpression":
				return `seq[${node.expressions.map(describeNode).join(", ")}]`;

			case "CallExpression":
				return `call(${describeNode(node.callee)}${node.typeArguments ? "<>" : ""})`;

			case "NewExpression":
				return `new(${describeNode(node.callee)}${node.typeArguments ? "<>" : ""})`;

			case "TaggedTemplateExpression":
				return `tag(${describeNode(node.tag)}${node.typeArguments ? "<>" : ""})`;

			case "TSInstantiationExpression":
				return `inst(${describeNode(node.expression)}<>)`;

			default:
				return node.type;
		}
	}

	return describeNode(statement.expression);
}

describe("a `:` in the middle of a conditional", () => {
	it("begins a return type in TypeScript when another follows", () => {
		const code = "a ? (b) : c => d : e;";

		expect(() => parse(code, { dialect: "ts" })).not.toThrow();
		expect(() => parse(code, { dialect: "js" })).toThrow();
	});

	/*
	 * Valid JavaScript that TypeScript rejects, so these cannot be fixtures:
	 * the fixture files are read with the default dialect.
	 */
	for (const code of [
		"a ? b ? (c) : d => e : f;",
		"a ? (b) ? (c) : d => e : f => g;",
	]) {
		it(`matches espree in JavaScript only for "${code}"`, () => {
			const ast = toAST(parse(code, { dialect: "js" }), {
				dialect: "js",
			});
			const expected = espree.parse(code, {
				ecmaVersion: "latest",
				sourceType: "module",
			});

			expect(JSON.parse(JSON.stringify(ast.body))).toEqual(
				JSON.parse(JSON.stringify(expected.body)),
			);
			expect(() => parse(code, { dialect: "ts" })).toThrow();
		});
	}

	it("leaves no `await` context behind an abandoned async arrow", () => {
		const code = "a ? async (b) : c => await; await = 1;";

		for (const dialect of ["js", "ts"] as const) {
			expect(() =>
				parse(code, { dialect, sourceType: "script" }),
			).not.toThrow();
		}
	});

	it("does not take exponential time on nested arrows", () => {
		const code = `${"a ? (b) : c => ".repeat(60)}d`;

		for (const dialect of ["js", "ts"] as const) {
			expect(() => parse(code, { dialect })).not.toThrow();
		}
	});
});

describe("the dialect option", () => {
	describe("reads an ambiguous `<` as the named language does", () => {
		const cases: [string, string, string][] = [
			// [source, the JavaScript reading, the TypeScript reading]
			[
				"f < A , B > ( a + b )",
				"seq[(f < A), (B > (a + b))]",
				"call(f<>)",
			],
			["f < A > ( b )", "((f < A) > b)", "call(f<>)"],
			["f < 1 , 2 > ( 3 )", "seq[(f < 1), (2 > 3)]", "call(f<>)"],
			["f < A > `t`", "((f < A) > TemplateLiteral)", "tag(f<>)"],
			["new f < A > ( c )", "((new(f) < A) > c)", "new(f<>)"],
			["new f < A , B > ( c )", "seq[(new(f) < A), (B > c)]", "new(f<>)"],
		];

		for (const [code, js, ts] of cases) {
			it(`reads ${JSON.stringify(code)} as JavaScript`, () => {
				expect(shape(code, "js")).toBe(js);
			});

			it(`reads ${JSON.stringify(code)} as TypeScript`, () => {
				expect(shape(code, "ts")).toBe(ts);
			});
		}
	});

	describe("agrees with itself where the text is not ambiguous", () => {
		/*
		 * Nothing that can continue a call follows the `>`, so the type
		 * arguments cannot be what was meant and both dialects read
		 * comparisons. These are the cases that were already right, and the
		 * ones that prove `"ts"` narrows nothing on its own.
		 */
		const cases: [string, string][] = [
			["f < A , B > c", "seq[(f < A), (B > c)]"],
			["a < b , c > d", "seq[(a < b), (c > d)]"],
			["new f < A > c", "((new(f) < A) > c)"],
			["new f < A , B > c", "seq[(new(f) < A), (B > c)]"],

			// The `>` is part of a longer operator, so it closes nothing.
			["a<b>>c", "(a < (b >> c))"],
			["a<b>>>c", "(a < (b >>> c))"],
			["a<b>=c", "((a < b) >= c)"],
			["a<b<c>>>d", "((a < b) < (c >>> d))"],
			["a<(b|c)>>>d", "(a < ((b | c) >>> d))"],
			["new a<b>>>c", "(new(a) < (b >>> c))"],
			["new a<b>=c", "((new(a) < b) >= c)"],
			["a<b>>(c)", "(a < (b >> c))"],
			["a<b>>>(c)", "(a < (b >>> c))"],
			["a<b>=(c)", "((a < b) >= c)"],
			["a<b>>`t`", "(a < (b >> TemplateLiteral))"],
			["a<b,c>>>0", "seq[(a < b), (c >>> 0)]"],
			["new f<A>>>(c)", "(new(f) < (A >>> c))"],
			["new f<A>=(c)", "((new(f) < A) >= c)"],
		];

		for (const [code, expected] of cases) {
			it(`reads ${JSON.stringify(code)} the same either way`, () => {
				expect(shape(code, "js")).toBe(expected);
				expect(shape(code, "ts")).toBe(expected);
			});
		}
	});

	describe("rejects a token starting with `>` after a type argument list", () => {
		for (const operator of [">", ">>", ">>>", ">=", ">>=", ">>>="]) {
			it(`throws on "a<b> ${operator} c" in either dialect`, () => {
				const code = `a<b> ${operator} c`;

				expect(() => parse(code, { dialect: "js" })).toThrow(
					/Unexpected token/u,
				);
				expect(() => parse(code, { dialect: "ts" })).toThrow(
					/Unexpected token/u,
				);
			});
		}
	});

	it("rejects an assignment operator that a type argument list would split", () => {
		for (const code of ["a<c>>=0", "a<c>>>=0"]) {
			for (const dialect of ["js", "ts"] as const) {
				const run = () => {
					const problems = validate(parse(code, { dialect }), {
						dialect,
					});

					if (problems.length > 0) {
						throw new Error(problems[0].message);
					}
				};

				expect(run, `${code} as ${dialect}`).toThrow();
			}
		}
	});

	it("still splits an operator to close nested type argument lists", () => {
		expect(shape("f<A<B>>(x)", "ts")).toBe("call(f<>)");
		expect(shape("f<A<B<C>>>(x)", "ts")).toBe("call(f<>)");
		expect(shape("f<A<B<C>>>`t`", "ts")).toBe("tag(f<>)");
		expect(shape("new f<A<B<C>>>(x)", "ts")).toBe("new(f<>)");
		expect(shape("f<A<B<C>>>;", "ts")).toBe("inst(f<>)");
		expect(shape("f<A<B<C>>> = x", "ts")).toBe("AssignmentExpression");
	});

	it("keeps the type arguments before a separate `=`", () => {
		// The reference parser throws here, so no fixture can hold this one.
		const result = parse("a<b> = c;", { dialect: "ts" });
		const [statement] = toAST(result, { dialect: "ts" }).body;

		expect(statement).toMatchObject({
			expression: {
				type: "AssignmentExpression",
				left: { type: "TSInstantiationExpression" },
			},
		});
		expect(
			validate(result, { dialect: "ts" }).map(({ message }) => message),
		).toEqual(["Invalid assignment target."]);
	});

	it("defaults to the TypeScript reading", () => {
		const statement = toAST(parse("f < A , B > ( a + b )")).body[0];

		expect(statement.type).toBe("ExpressionStatement");
		expect((statement as ExpressionStatement).expression.type).toBe(
			"CallExpression",
		);
	});

	it("leaves unambiguous TypeScript syntax to validate()", () => {
		/*
		 * `dialect: "js"` decides one ambiguity; it does not turn phase one
		 * into a JavaScript-only parser. A type annotation still parses, and
		 * phase two is still the one to say it was not allowed.
		 */
		const result = parse("let x: number = 1;", { dialect: "js" });
		const problems = validate(result, { dialect: "js" });

		expect(problems.length).toBeGreaterThan(0);
		expect([...new Set(problems.map(problem => problem.message))]).toEqual([
			'TypeScript syntax is not allowed when the dialect is "js".',
		]);
	});

	it("reports no problem for a comparison chain read as JavaScript", () => {
		/*
		 * The regression this option exists for: read as TypeScript, the
		 * three identifiers become type references and phase two reports
		 * three problems against a program that is valid JavaScript.
		 */
		const code = "console.log(f < A , B > ( a + b ));";

		expect(
			validate(parse(code, { dialect: "js" }), { dialect: "js" }),
		).toEqual([]);
		expect(
			validate(parse(code, { dialect: "ts" }), { dialect: "ts" }),
		).toEqual([]);
	});
});

describe("decorators", () => {
	const NOT_ALLOWED = 'Decorators are not allowed when the dialect is "js".';

	/**
	 * Validates a program parsed and validated in one dialect.
	 * @param code The source text.
	 * @param dialect The dialect for both phases.
	 * @returns Each problem's message and column.
	 */
	function problems(code: string, dialect: "js" | "ts") {
		return validate(parse(code, { dialect }), { dialect }).map(problem => [
			problem.message,
			problem.column,
		]);
	}

	/*
	 * A decorator parses under either dialect, since the text reads only
	 * one way, but `"js"` refuses it the way it refuses TypeScript syntax:
	 * no engine runs decorators yet, and `espree` does not parse them.
	 */
	it.each([
		["@dec class C {}", [1]],
		["export @dec class C {}", [8]],
		["@a @b.c @(d()) class C {}", [1, 4, 9]],
		["const C = @dec class {};", [11]],
		["class C { @dec m() {} }", [11]],
		["class C { @dec accessor x = 1; }", [11]],
		["class C { @dec static y; }", [11]],
	])("reports each one in %j under js", (code, columns) => {
		expect(problems(code, "js")).toEqual(
			columns.map(column => [NOT_ALLOWED, column]),
		);
		expect(problems(code, "ts")).toEqual([]);
	});

	/*
	 * A parameter decorator is TypeScript's alone, and the `"js"` tree has
	 * no place to put it, so without this report it would vanish silently.
	 */
	it("reports a parameter decorator under js", () => {
		const code = "class C { m(@p x) {} }";

		expect(problems(code, "js")).toEqual([[NOT_ALLOWED, 13]]);
		expect(problems(code, "ts")).toEqual([]);
	});

	/*
	 * Only a `"js"` script has sloppy code at all — `"ts"` reads `yield` as
	 * reserved everywhere — so these set the decorator report itself aside.
	 */
	it("reads a class's decorators in the strictness around the class", () => {
		const others = (code: string) =>
			validate(parse(code, { dialect: "js", sourceType: "script" }), {
				dialect: "js",
				sourceType: "script",
			})
				.map(problem => problem.message)
				.filter(message => message !== NOT_ALLOWED);

		expect(others("var yield; @yield() class C {}")).toEqual([]);
		expect(others('"use strict"; @(yield) class C {}')).toEqual([
			"Unexpected reserved word 'yield' in strict mode.",
		]);
	});
});
