/**
 * @fileoverview Tests for the ESLint-compatible parser object.
 */

import { readFileSync } from "node:fs";
import { ESLint, Linter } from "eslint";
import * as espree from "espree";
import { describe, expect, it } from "vitest";
import {
	ParseError,
	analyzeTree,
	eslintParser,
	parse,
	toAST,
	toScopeManager,
	type EsTreeNode,
} from "../../src/index.js";

/**
 * Lints a source text with the parser wired into ESLint.
 * @param code The source text to lint.
 * @param filename The name ESLint should treat the file as having.
 * @param rules The rules to run, if any.
 * @returns Every message ESLint produced.
 */
function lint(
	code: string,
	filename = "file.ts",
	rules: Record<string, string> = {},
): Linter.LintMessage[] {
	return new Linter().verify(
		code,
		[
			{
				files: ["**/*.js", "**/*.ts", "**/*.tsx"],
				languageOptions: { parser: eslintParser },
				rules,
			},
		],
		filename,
	) as Linter.LintMessage[];
}

describe("eslintParser.meta", () => {
	const { name, version } = JSON.parse(
		readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
	);

	it("names the package and its version", () => {
		expect(eslintParser.meta).toEqual({ name, version });
	});

	// `--cache` and `--print-config` fail outright on a config that cannot be.
	it("lets ESLint serialize a configuration that uses the parser", async () => {
		const eslint = new ESLint({
			overrideConfigFile: true,
			overrideConfig: [
				{
					files: ["**/*.ts"],
					languageOptions: { parser: eslintParser },
				},
			],
		});
		const config = await eslint.calculateConfigForFile("file.ts");
		const { languageOptions } = JSON.parse(JSON.stringify(config));

		expect(languageOptions.parser).toBe(`${name}@${version}`);
	});
});

describe("eslintParser.parse()", () => {
	it("returns the Program node directly", () => {
		const ast = eslintParser.parse("const a = 1;");

		expect(ast.type).toBe("Program");
		expect(ast.sourceType).toBe("module");
		expect((ast.body as unknown[]).length).toBe(1);
	});

	it("puts range and loc on every node", () => {
		const ast = eslintParser.parse("const a = 1;");
		const declaration = (ast.body as Record<string, unknown>[])[0];

		expect(declaration.range).toEqual([0, 12]);
		expect(declaration.loc).toEqual({
			start: { line: 1, column: 0 },
			end: { line: 1, column: 12 },
		});
	});

	it("puts range and loc on tokens and comments", () => {
		const ast = eslintParser.parse("// hi\nlet a;");
		const tokens = ast.tokens as Record<string, unknown>[];
		const comments = ast.comments as Record<string, unknown>[];

		expect(tokens[0].range).toEqual([6, 9]);
		expect(tokens[0].loc).toEqual({
			start: { line: 2, column: 0 },
			end: { line: 2, column: 3 },
		});
		expect(comments[0].range).toEqual([0, 5]);
		expect(comments[0].loc).toEqual({
			start: { line: 1, column: 0 },
			end: { line: 1, column: 5 },
		});
	});

	it("makes range and loc plain properties, as espree does", () => {
		const ast = eslintParser.parse("const a = 1;");
		const keys = Object.keys((ast.body as Record<string, unknown>[])[0]);

		expect(keys).toContain("range");
		expect(keys).toContain("loc");
	});

	it("leaves range and loc off the AST that toAST() returns", () => {
		const ast = toAST(parse("const a = 1;", { tokens: true }));

		expect(ast.range).toBeUndefined();
		expect(ast.loc).toBeUndefined();
		expect(
			(ast.body as Record<string, unknown>[])[0].range,
		).toBeUndefined();
	});

	it("throws a positioned error for a syntax error", () => {
		expect(() => eslintParser.parse("const a =\n  ;")).toThrow(ParseError);

		try {
			eslintParser.parse("const a =\n  ;");
		} catch (error) {
			expect((error as ParseError).lineNumber).toBe(2);
			expect((error as ParseError).column).toBe(3);
		}
	});

	it("throws a positioned error for a validation problem", () => {
		try {
			eslintParser.parse("let x;\nlet x;");
			expect.unreachable("should have thrown");
		} catch (error) {
			expect((error as ParseError).message).toMatch(
				/already been declared/u,
			);
			expect((error as ParseError).lineNumber).toBe(2);
			expect((error as ParseError).column).toBe(5);
		}
	});

	it("takes the dialect from the file name", () => {
		expect(() =>
			eslintParser.parse("let a: number;", { filePath: "a.ts" }),
		).not.toThrow();
		expect(() =>
			eslintParser.parse("let a: number;", { filePath: "a.js" }),
		).toThrow(/dialect is "js"/u);
	});

	it("takes JSX from the file name", () => {
		expect(() =>
			eslintParser.parse("<div/>;", { filePath: "a.tsx" }),
		).not.toThrow();
		expect(() =>
			eslintParser.parse("<div/>;", { filePath: "a.jsx" }),
		).not.toThrow();
		expect(() =>
			eslintParser.parse("<div/>;", { filePath: "a.js" }),
		).toThrow(/JSX syntax is not allowed/u);
	});

	it("lets an explicit ecmaFeatures.jsx option win over the file name", () => {
		expect(() =>
			eslintParser.parse("<div/>;", {
				filePath: "a.js",
				ecmaFeatures: { jsx: true },
			}),
		).not.toThrow();
		expect(() =>
			eslintParser.parse("<div/>;", {
				filePath: "a.jsx",
				ecmaFeatures: { jsx: false },
			}),
		).toThrow(/JSX syntax is not allowed/u);
	});

	it("falls back to the file name when ecmaFeatures omits jsx", () => {
		expect(() =>
			eslintParser.parse("<div/>;", {
				filePath: "a.jsx",
				ecmaFeatures: {},
			}),
		).not.toThrow();
		expect(() =>
			eslintParser.parse("<div/>;", {
				filePath: "a.js",
				ecmaFeatures: {},
			}),
		).toThrow(/JSX syntax is not allowed/u);
	});

	it("takes ambience from the file name", () => {
		expect(() =>
			eslintParser.parse("export const a: number;", {
				filePath: "a.d.ts",
			}),
		).not.toThrow();
		expect(() =>
			eslintParser.parse("export const a: number;", {
				filePath: "a.d.mts",
			}),
		).not.toThrow();
		expect(() =>
			eslintParser.parse("export const a: number;", {
				filePath: "a.ts",
			}),
		).toThrow(/Missing initializer/u);
	});

	it("lets an explicit declaration option win over the file name", () => {
		expect(() =>
			eslintParser.parse("export const a: number;", {
				filePath: "a.ts",
				declaration: true,
			}),
		).not.toThrow();
		expect(() =>
			eslintParser.parse("export const a: number;", {
				filePath: "a.d.ts",
				declaration: false,
			}),
		).toThrow(/Missing initializer/u);
	});

	it("lets an explicit dialect win over the file name", () => {
		expect(() =>
			eslintParser.parse("let a: number;", {
				filePath: "a.js",
				dialect: "ts",
			}),
		).not.toThrow();
	});

	it("allows top-level return in a commonjs file, as ESLint does", () => {
		expect(() =>
			eslintParser.parse("return 1;", { sourceType: "commonjs" }),
		).not.toThrow();
	});

	it("allows top-level return under ecmaFeatures.globalReturn", () => {
		expect(() =>
			eslintParser.parse("return 1;", {
				sourceType: "script",
				ecmaFeatures: { globalReturn: true },
			}),
		).not.toThrow();
		expect(() =>
			eslintParser.parse("return 1;", { sourceType: "script" }),
		).toThrow(/outside of function/u);
	});

	it("ignores ecmaFeatures.globalReturn in a module, as ESLint does", () => {
		expect(() =>
			eslintParser.parse("return 1;", {
				sourceType: "module",
				ecmaFeatures: { globalReturn: true },
			}),
		).toThrow(/outside of function/u);
	});

	it("honors the source type ESLint passes", () => {
		expect(() =>
			eslintParser.parse("import a from 'b';", { sourceType: "script" }),
		).toThrow(/'import'/u);
	});
});

describe("eslintParser.parseForESLint()", () => {
	it("returns the tree, the scope graph, and the visitor keys", () => {
		const result = eslintParser.parseForESLint("const a = 1;");

		expect(result.ast.type).toBe("Program");
		expect(result.scopeManager.scopes[0].type).toBe("global");
		expect(result.visitorKeys.Program).toEqual(["body"]);
	});

	it("builds the scope graph over the very nodes it returns", () => {
		const { ast, scopeManager } =
			eslintParser.parseForESLint("let a = 1; a;");
		const declarator = (
			(ast.body as Record<string, Record<string, unknown>[]>[])[0]
				.declarations as Record<string, unknown>[]
		)[0];
		const moduleScope = scopeManager.scopes[1];
		const variable = moduleScope.set.get("a")!;

		expect(variable.defs[0].name).toBe(declarator.id);
		expect(variable.references[0].identifier).toBe(declarator.id);
	});

	it("resolves a reference that only a type position makes", () => {
		const { scopeManager } = eslintParser.parseForESLint(
			"interface Thing {}\nlet a: Thing;",
			{ filePath: "a.ts" },
		);
		const variable = scopeManager.scopes[1].set.get("Thing")!;

		expect(variable.references).toHaveLength(1);
		expect(variable.references[0].isTypeReference).toBe(true);
	});

	it("wraps the program in a function scope for commonjs", () => {
		const { scopeManager } = eslintParser.parseForESLint("var a;", {
			sourceType: "commonjs",
		});

		expect(scopeManager.scopes[1].type).toBe("function");
	});

	it("honors ecmaFeatures.globalReturn, as eslint-scope does", () => {
		const { scopeManager } = eslintParser.parseForESLint("var a;", {
			sourceType: "script",
			ecmaFeatures: { globalReturn: true },
		});

		expect(scopeManager.scopes[1].type).toBe("function");
	});

	it("honors ecmaFeatures.impliedStrict, as eslint-scope does", () => {
		const { scopeManager } = eslintParser.parseForESLint("var a;", {
			sourceType: "script",
			ecmaFeatures: { impliedStrict: true },
		});

		expect(scopeManager.scopes[0].isStrict).toBe(true);
	});

	/*
	 * ESLint hands `eslint-scope` `ignoreEval: true`, so every rule reading
	 * the graph is written expecting a direct `eval` to leave the scopes it
	 * appears in static.
	 */
	it("leaves a scope containing a direct eval static, as ESLint asks for", () => {
		const { scopeManager } = eslintParser.parseForESLint(
			"function f() { eval('a'); }",
			{ sourceType: "script" },
		);
		const functionScope = scopeManager.scopes[1];

		expect(functionScope.type).toBe("function");
		expect(functionScope.dynamic).toBe(false);
	});

	it("throws the way parse() does", () => {
		expect(() => eslintParser.parseForESLint("const a =\n  ;")).toThrow(
			ParseError,
		);
	});

	/*
	 * The graph comes from the binary analysis, resolved through the table
	 * the decode filled, so it has to name the same objects `analyzeTree()`
	 * would over the same tree — including where one record decodes to two
	 * objects, and only the one the walk reads may stand for it.
	 */
	describe("node identity", () => {
		const cases: [string, string][] = [
			["shorthand import", 'import { a } from "x"; a;'],
			["shorthand export", "const a = 1; export { a };"],
			["shorthand property", "const a = 1; const o = { a };"],
			["shorthand pattern", "const { a } = o; a;"],
			["shorthand default", "const { a = 1 } = o; a;"],
			["computed key", "const k = 1; const o = { [k]: k };"],
			["renamed import", 'import { a as b } from "x"; b;'],
		];

		for (const [name, code] of cases) {
			it(`matches analyzeTree() for a ${name}`, () => {
				const { ast, scopeManager } = eslintParser.parseForESLint(code);
				const tree = toScopeManager(
					analyzeTree(ast as unknown as EsTreeNode),
					ast as unknown as EsTreeNode,
				);

				expect(scopeManager.scopes).toHaveLength(tree.scopes.length);

				for (let i = 0; i < tree.scopes.length; i++) {
					const expected = tree.scopes[i];
					const actual = scopeManager.scopes[i];

					expect(actual.block).toBe(expected.block);
					expect(actual.references).toHaveLength(
						expected.references.length,
					);

					for (let j = 0; j < expected.references.length; j++) {
						expect(actual.references[j].identifier).toBe(
							expected.references[j].identifier,
						);
					}

					for (let j = 0; j < expected.variables.length; j++) {
						const defs = expected.variables[j].defs;

						for (let k = 0; k < defs.length; k++) {
							const def = actual.variables[j].defs[k];

							expect(def.name).toBe(defs[k].name);
							expect(def.node).toBe(defs[k].node);
						}
					}
				}
			});
		}

		it("names the local identifier of a shorthand specifier", () => {
			const { ast, scopeManager } = eslintParser.parseForESLint(
				'import { a } from "x"; export { a };',
			);
			const [importDeclaration, exportDeclaration] =
				ast.body as unknown as {
					specifiers: { local: unknown }[];
				}[];
			const variable = scopeManager.scopes[1].set.get("a")!;

			expect(variable.defs[0].name).toBe(
				importDeclaration.specifiers[0].local,
			);
			expect(variable.references[0].identifier).toBe(
				exportDeclaration.specifiers[0].local,
			);
		});
	});
});

describe("eslintParser inside ESLint", () => {
	it("lints a TypeScript file without complaint", () => {
		expect(lint("export const a: number = 1;")).toEqual([]);
	});

	it("lints a JSX file without complaint", () => {
		expect(
			lint("export const a = <div x={1}>hi</div>;", "file.tsx"),
		).toEqual([]);
	});

	it("reports a syntax error as a fatal message", () => {
		const messages = lint("const a =\n  ;");

		expect(messages).toHaveLength(1);
		expect(messages[0].fatal).toBe(true);
		expect(messages[0].line).toBe(2);
		expect(messages[0].column).toBe(3);
	});

	it("reports TypeScript syntax in a .js file", () => {
		const messages = lint("const a: number = 1;", "file.js");

		expect(messages[0].fatal).toBe(true);
		expect(messages[0].message).toMatch(/dialect is "js"/u);
	});

	it("reports JSX in a file that is not a .jsx or .tsx file", () => {
		const messages = lint("const a = <div/>;", "file.js");

		expect(messages[0].fatal).toBe(true);
		expect(messages[0].message).toMatch(/JSX syntax is not allowed/u);
	});

	it("reports what espree reports, down to the fix range", () => {
		const code = "if (a == null) { b(); }";
		const rules = { eqeqeq: "error" };
		const run = (parser: unknown): Linter.LintMessage[] =>
			new Linter().verify(
				code,
				[
					{
						files: ["**/*.js"],
						languageOptions: {
							parser: parser as Linter.Parser,
							ecmaVersion: "latest",
						},
						rules,
					},
				],
				"file.js",
			) as Linter.LintMessage[];

		expect(run(eslintParser)).toEqual(run(espree));
	});

	it("takes the scope graph from the parser rather than eslint-scope", () => {
		const messages = lint(
			"interface Thing {}\nexport const a: Thing = {};",
			"file.ts",
			{ "no-unused-vars": "error" },
		);

		expect(messages).toEqual([]);
	});

	/*
	 * Without the visitor keys ESLint never walks into an `Identifier`'s
	 * `typeAnnotation`, so nothing under one is given a `parent` — and a rule
	 * reading `reference.identifier.parent` throws rather than misbehaving.
	 */
	it("walks into a type annotation, which needs the visitor keys", () => {
		const messages = lint(
			"interface Thing { a: string }\nconst x: Thing = { a: 'b' };\nexport { x };",
			"file.ts",
			{ "no-unused-vars": "error" },
		);

		expect(messages).toEqual([]);
	});

	it("supports scope analysis, which rules depend on", () => {
		const messages = lint(
			"function f() { var unused = 1; }\nf();",
			"f.js",
			{
				"no-unused-vars": "error",
			},
		);

		expect(messages).toHaveLength(1);
		expect(messages[0].message).toMatch(/'unused' is assigned/u);
	});
});
