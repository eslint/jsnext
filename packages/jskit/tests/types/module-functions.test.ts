/**
 * @fileoverview A function that several scripts declare in one ambient
 * module, each in a `declare module "pkg"` of its own: the declarations
 * are overloads of one function, read through an import of the module
 * with the signatures of every script, in the scripts' order.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferProgramTypes,
	parse,
	toAST,
	Types,
	type ProgramHost,
} from "../../src/index.js";

/**
 * The type of each expression statement of a file that imports from the
 * modules several scripts declare.
 * @param main The importing file's text.
 * @param shims Each script's text, in the order the program lists them.
 * @returns Each statement's type, in source order.
 */
function read(main: string, shims: string[]): string[] {
	const sources: Record<string, string> = { "/main.ts": main };
	const globals = shims.map((text, i) => {
		sources[`/shim${i}.d.ts`] = text;

		return `/shim${i}.d.ts`;
	});
	const host: ProgramHost<string> = {
		resolve() {
			return null;
		},
		read(id) {
			const parsed = parse(sources[id], { source: true });
			const sourceType = id === "/main.ts" ? "module" : "script";

			return { parsed, scope: analyze(parsed, { sourceType }) };
		},
		globals,
	};
	const file = inferProgramTypes(["/main.ts"], host).get("/main.ts")!;
	const queries = new Types(file.types, file.parsed);
	const found: string[] = [];

	for (const statement of toAST(file.parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression));
		}
	}

	return found;
}

describe("a function several scripts declare in one module", () => {
	it("is one function with the signatures of each, in their order", () => {
		expect(
			read(`import { f } from "pkg"; f; f(1); f("s");`, [
				`declare module "pkg" { export function f(a: string): string; }`,
				`declare module "pkg" { export function f(a: number): number; }`,
			]),
		).toEqual([
			"{ (string): string; (number): number; }",
			"number",
			"string",
		]);
	});

	it("joins the overloads one of them already writes, and a third's", () => {
		expect(
			read(`import { k } from "pkg"; k; k(1); k(true);`, [
				`declare module "pkg" { function k(a: number): 1; function k(a: string): 2; }`,
				`declare module "pkg" { function k(a: boolean): 3; }`,
				`declare module "pkg" { function k(a: symbol): 4; }`,
			]),
		).toEqual([
			"{ (number): 1; (string): 2; (boolean): 3; (symbol): 4; }",
			"1",
			"3",
		]);
	});

	it("leaves a function one script alone declares as that one's", () => {
		expect(
			read(`import { h, f } from "pkg"; h; f;`, [
				`declare module "pkg" { function h(): 1; function f(a: string): string; }`,
				`declare module "pkg" { function f(a: number): number; }`,
			]),
		).toEqual(["() => 1", "{ (string): string; (number): number; }"]);
	});

	it("joins a function a module adds to one a script declares", () => {
		const sources: Record<string, string> = {
			"/main.ts": `import { f } from "pkg"; f; f(1);`,
			"/shim.d.ts": `declare module "pkg" { function f(a: string): string; }`,
			"/aug.ts": `export {}; declare module "pkg" { function f(a: number): number; }`,
		};
		const host: ProgramHost<string> = {
			resolve() {
				return null;
			},
			read(id) {
				const parsed = parse(sources[id], { source: true });
				const sourceType = id === "/shim.d.ts" ? "script" : "module";

				return { parsed, scope: analyze(parsed, { sourceType }) };
			},
			globals: ["/shim.d.ts", "/aug.ts"],
		};
		const file = inferProgramTypes(["/main.ts"], host).get("/main.ts")!;
		const queries = new Types(file.types, file.parsed);

		expect(
			toAST(file.parsed)
				.body.filter(
					statement => statement.type === "ExpressionStatement",
				)
				.map(statement =>
					queries.typeToString(
						(statement as { expression: never }).expression,
					),
				),
		).toEqual(["{ (string): string; (number): number; }", "number"]);
	});

	it("is not joined where a parameter is typed as a literal", () => {
		expect(
			read(`import { lit } from "pkg"; lit; lit(1);`, [
				`declare module "pkg" { function lit(a: 1): 1; }`,
				`declare module "pkg" { function lit(a: 2): 2; }`,
			]),
		).toEqual(["lit", "unknown"]);
	});

	it("is not joined with anything but a function", () => {
		expect(
			read(`import { v, n, c } from "pkg"; v; n; c;`, [
				`declare module "pkg" { const v: 1; function n(): 1; function c(): 1; }`,
				`declare module "pkg" { const v: 2; namespace n { const x: 1; } interface c { a: 1 } }`,
			]),
		).toEqual(["v", "n", "c"]);
	});
});
