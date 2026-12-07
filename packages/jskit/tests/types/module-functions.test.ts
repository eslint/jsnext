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

	it("is joined where a parameter is typed as a literal", () => {
		expect(
			read(`import { lit } from "pkg"; lit; lit(1);`, [
				`declare module "pkg" { function lit(a: 1): 1; }`,
				`declare module "pkg" { function lit(a: 2): 2; }`,
			]),
		).toEqual(["{ (1): 1; (2): 2; }", "unknown"]);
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

describe("a function two blocks of one script declare in a module", () => {
	it("is one function with the signatures of each, in the blocks' order", () => {
		expect(
			read(`import { f } from "pkg"; f; f(1); f("s");`, [
				`declare module "pkg" { function f(a: number): 1; }
declare module "pkg" { export function f(a: string): 2; }`,
			]),
		).toEqual(["{ (number): 1; (string): 2; }", "1", "2"]);
	});

	it("tries a later block's signatures first", () => {
		expect(
			read(`import { f, h } from "pkg"; f("s"); h("s"); h(1); h(true);`, [
				`declare module "pkg" { function f(a: any): 1; function h(a: string): 1; function h(a: any): 2; }
declare module "pkg" { function f(a: string): 2; function h(a: number): 3; function h(a: any): 4; }`,
			]),
		).toEqual(["2", "4", "3", "4"]);
	});

	it("joins three blocks, and what another script and a module add", () => {
		expect(
			read(`import { f } from "pkg"; f; f("s"); f(1); f(true);`, [
				`declare module "pkg" { function f(a: any): 1; }
declare module "pkg" { function f(a: string): 2; }
declare module "pkg" { function f(a: number): 3; }`,
			]),
		).toEqual(["{ (any): 1; (string): 2; (number): 3; }", "2", "3", "1"]);
		expect(
			read(`import { f } from "pkg"; f; f(true);`, [
				`declare module "pkg" { function f(a: number): 1; }
declare module "pkg" { function f(a: string): 2; }`,
				`declare module "pkg" { function f(a: boolean): 3; }`,
			]),
		).toEqual(["{ (number): 1; (string): 2; (boolean): 3; }", "3"]);
	});

	it("is read through a namespace import, a default, and a pattern", () => {
		expect(
			read(
				`import * as ns from "pkg"; import d from "pkg"; import { g } from "x.css";
ns.f; ns.f("s"); d; d(1); g; g(1);`,
				[
					`declare module "pkg" { function f(a: number): 1; export default function d(a: number): 1; }
declare module "pkg" { function f(a: string): 2; export default function d(a: string): 2; }
declare module "*.css" { function g(a: number): 1; }
declare module "*.css" { function g(a: string): 2; }`,
				],
			),
		).toEqual([
			"{ (number): 1; (string): 2; }",
			"2",
			"{ (number): 1; (string): 2; }",
			"1",
			"{ (number): 1; (string): 2; }",
			"1",
		]);
	});

	it("is not joined with anything but a function, or a deprecated one", () => {
		expect(
			read(`import { v, w, n, c, dep } from "pkg"; v; w; n; c; dep;`, [
				`declare module "pkg" { const v: () => 1; function w(): 1; function n(): 1; function c(): 1;
	/** @deprecated */ function dep(a: number): 1; }
declare module "pkg" { const v: (a: string) => 2; const w: number; function n(a: string): 2; namespace n { const x: 1; }
	interface c { a: 1 } function c(a: string): 2; function dep(a: string): 2; }`,
			]),
		).toEqual(["v", "w", "n", "c", "dep"]);
	});

	it("is joined where a parameter is typed as a literal", () => {
		// The script's own text says which signatures a call tries first.
		expect(
			read(`import { lit, on, k } from "pkg"; lit; on; k; k(1); k(3);`, [
				`declare module "pkg" { function lit(a: 1): 1; function on(e: string): 1; function k(a: 1 | 2): 1; }
declare module "pkg" { function lit(a: 2): 2; function on(e: "close"): 2; function k(a: number): 2; }`,
			]),
		).toEqual([
			"{ (1): 1; (2): 2; }",
			'{ (string): 1; ("close"): 2; }',
			"{ (1 | 2): 1; (number): 2; }",
			"2",
			"2",
		]);
	});

	it("is not joined where a block lists what it exports", () => {
		expect(
			read(`import { f, g } from "pkg"; f; g;`, [
				`declare module "pkg" { function f(a: number): 1; function g(a: number): 1; export { f }; }
declare module "pkg" { function f(a: string): 2; function g(a: string): 2; export { f, g }; }`,
			]),
		).toEqual(["f", "(string) => 2"]);
	});
});
