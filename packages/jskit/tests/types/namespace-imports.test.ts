/**
 * @fileoverview The names of a namespace import read as a value,
 * `import * as ns from "./other"`: every value the file exports, in the
 * order its buffer lists them, where `Types` is given the buffer.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	Types,
	TypesBufferReader,
	TYPES_F_TYPE_EXPORTS,
	TYPES_H_FLAGS,
} from "../../src/index.js";

type Buffers = Record<string, ArrayBufferLike | null>;

/**
 * Infers a module's types.
 * @param code The module's text.
 * @param imports The buffers of the files it imports.
 * @param globals The buffers of the files whose globals it reads.
 * @returns The parse buffer and the type buffer.
 */
function infer(
	code: string,
	imports: Buffers = {},
	globals: ArrayBufferLike[] = [],
): { parsed: ArrayBuffer; types: ArrayBuffer } {
	const parsed = parse(code, { source: true, sourceType: "module" });
	const types = inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		{
			imports,
			globals,
		},
	);

	return { parsed, types };
}

/**
 * The property names of every expression statement of a module.
 * @param code The module's text.
 * @param files The text of each file it imports, by specifier; each may
 *      import the ones before it.
 * @param given Whether `Types` is handed the buffers too.
 * @returns For each statement, its names.
 */
function names(
	code: string,
	files: Record<string, string>,
	given = true,
): (string[] | null)[] {
	const imports: Buffers = {};

	for (const [specifier, text] of Object.entries(files)) {
		imports[specifier] = infer(text, { ...imports }).types;
	}

	const { parsed, types } = infer(code, imports);
	const queries = new Types(types, parsed, given ? { imports } : {});
	const found: (string[] | null)[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.getPropertyNames(statement.expression));
		}
	}

	return found;
}

/**
 * Whether a module's buffer says it may export a name as a type alone.
 * @param code The module's text.
 * @param imports The buffers of the files it imports.
 * @returns `true` when the header's flag is set.
 */
function exportsTypes(code: string, imports: Buffers = {}): boolean {
	const reader = new TypesBufferReader(infer(code, imports).types);

	return (reader.words[TYPES_H_FLAGS] & TYPES_F_TYPE_EXPORTS) !== 0;
}

const MAIN = 'import * as ns from "./other";\nns;';

describe("the names of a namespace import", () => {
	it("lists the values a file exports, its functions first", () => {
		expect(
			names(MAIN, {
				"./other": `export const a = 1;
export function f() {}
export class C {}
export interface I {}
export type T = 1;
export namespace N { export const z = 1; }
export namespace Only { export interface Q {} }
export enum E { X }
export declare const enum CE { Y }
export default function () {}
export function g() {}
export let l = 1, v = 2;`,
			}),
		).toEqual([["f", "default", "g", "a", "C", "N", "E", "CE", "l", "v"]]);
	});

	it("lists a name under the one it is exported by", () => {
		expect(
			names(MAIN, {
				"./other": `const a = 1; function f() {} class C {} interface I {} type T = 1;
export { a as b, f, C, I, T };
export const z = 1;
export { a as default };`,
			}),
		).toEqual([["b", "f", "C", "z", "default"]]);
	});

	it("lists a name declared more than once where it is first bound", () => {
		expect(
			names(MAIN, {
				"./other": `export function f() {}
export namespace f { export const x = 1; }
export class K {}
export interface K { m(): void }
export const v = 1;
export type v = 1;
export declare function over(a: string): void;
export const mid = 1;
export declare function over(a: number): void;`,
			}),
		).toEqual([["f", "over", "K", "v", "mid"]]);
	});

	it("lists what an export * brings after the file's own", () => {
		expect(
			names('import * as ns from "./two";\nns;', {
				"./other": `export const a = 2;
export const b = 2;
export default 1;
export interface I {}
export function f() {}`,
				"./two": `export const a = 1;
export * from "./other";
export * as inner from "./other";
export function late() {}`,
			}),
		).toEqual([["late", "a", "inner", "f", "b"]]);
	});

	it("lists a name exported again from a file given", () => {
		expect(
			names('import * as ns from "./two";\nns;', {
				"./other":
					"export const a = 2;\nexport interface I {}\nexport function f() {}",
				"./two":
					'export { a, I, f as g } from "./other";\nimport { a as b } from "./other";\nexport { b };\nexport const own = 1;',
			}),
		).toEqual([["a", "g", "b", "own"]]);
	});

	it("answers once for each namespace import", () => {
		expect(
			names(
				'import * as one from "./one";\nimport * as two from "./two";\none; two; one;',
				{
					"./one": "export const a = 1;",
					"./two": "export const b = 1;",
				},
			),
		).toEqual([["a"], ["b"], ["a"]]);
	});

	it("is null where the file's buffer is not given", () => {
		const other = "export const a = 1;";

		expect(names(MAIN, { "./other": other }, false)).toEqual([null]);
		expect(names(MAIN, {})).toEqual([null]);

		const { parsed, types } = infer(MAIN, { "./other": null });

		expect(
			new Types(types, parsed, {
				imports: { "./other": null },
			}).getPropertyNames(
				(toAST(parsed).body[1] as { expression: never }).expression,
			),
		).toBeNull();
	});

	it("is null where a name may be exported as a type alone", () => {
		for (const other of [
			"class A {}\nexport type { A };\nexport const own = 1;",
			"class A {}\nexport { type A };\nexport const own = 1;",
			'export type * from "./base";\nexport const own = 1;',
			'export type * as all from "./base";\nexport const own = 1;',
			'import type { K } from "./base";\nexport { K };',
			'import { type K } from "./base";\nexport { K as L };',
			'import type D from "./base";\nexport default D;',
			'import type * as all from "./base";\nexport { all };',
			'import r = require("./base");\nexport { r };',
		]) {
			expect(
				names(MAIN, {
					"./base": "export class K {}\nexport default class {}",
					"./other": other,
				}),
			).toEqual([null]);
		}
	});

	it("is null where a file it exports from may do the same", () => {
		const base = "class K {}\nexport type { K };\nexport const v = 1;";

		for (const other of [
			'export { K } from "./base";',
			'export * from "./base";',
			'import { K } from "./base";\nexport { K };',
			'import D, * as all from "./base";\nexport default D;',
		]) {
			expect(names(MAIN, { "./base": base, "./other": other })).toEqual([
				null,
			]);
		}

		// The namespace is a value, whatever is in it.
		expect(
			names(MAIN, {
				"./base": base,
				"./other": 'export * as all from "./base";',
			}),
		).toEqual([["all"]]);
	});

	it("is null where an export is not known", () => {
		for (const other of [
			'export { a } from "pkg";\nexport const own = 1;',
			'export * from "pkg";\nexport const own = 1;',
			"namespace Inner { export const x = 1; }\nexport import req = Inner.x;",
		]) {
			expect(names(MAIN, { "./other": other })).toEqual([null]);
		}
	});

	it("lists what a file assigns to its exports as that value", () => {
		expect(
			names(MAIN, { "./other": "const o = { a: 1 };\nexport = o;" }),
		).toEqual([["a"]]);
	});

	it("is null where a module is declared by name", () => {
		const other = infer("export const own = 1;").types;
		const imports = { "./other": other };
		const read = (code: string, globals: ArrayBufferLike[]) => {
			const { parsed, types } = infer(code, imports, globals);
			const queries = new Types(types, parsed, { imports, globals });
			const body = toAST(parsed).body;
			const last = body[body.length - 1] as { expression: never };

			return queries.getPropertyNames(last.expression);
		};
		const adding = infer(
			'export {};\ndeclare module "./other" { export const more: 1; }',
		).types;
		const plain = infer("export {};\ndeclare global { const g: 1; }").types;

		expect(read(MAIN, [])).toEqual(["own"]);
		expect(read(MAIN, [plain])).toEqual(["own"]);
		expect(read(MAIN, [adding])).toBeNull();
		expect(
			read(
				'import * as ns from "./other";\ndeclare module "./other" { export const extra: number; }\nns;',
				[],
			),
		).toBeNull();
		expect(
			read(
				'import * as ns from "./other";\ndeclare global { const g: 1; }\nns;',
				[],
			),
		).toEqual(["own"]);
	});

	it("is null for a file that is no module", () => {
		const parsed = parse("const own = 1;", { source: true });
		const other = inferTypes(parsed, analyze(parsed));
		const main = infer(MAIN, { "./other": other });

		expect(
			new Types(main.types, main.parsed, {
				imports: { "./other": other },
			}).getPropertyNames(
				(toAST(main.parsed).body[1] as { expression: never })
					.expression,
			),
		).toBeNull();
	});

	it("leaves a name imported by name as it was", () => {
		expect(
			names('import { o } from "./other";\no;', {
				"./other": "export const o = { a: 1, b: 2 };",
			}),
		).toEqual([["a", "b"]]);
	});
});

describe("the flag for a type exported alone", () => {
	it("is set by export type and by a name imported as a type", () => {
		expect(exportsTypes("class A {}\nexport type { A };")).toBe(true);
		expect(exportsTypes("class A {}\nexport { type A };")).toBe(true);
		expect(exportsTypes('export type * from "./a";')).toBe(true);
		expect(
			exportsTypes('import type { A } from "./a";\nexport { A };'),
		).toBe(true);
		expect(exportsTypes('import a = require("./a");\nexport { a };')).toBe(
			true,
		);
	});

	it("is not set by a type import that is not exported", () => {
		expect(
			exportsTypes(
				'import type { A } from "./a";\nimport { type B, c } from "./a";\nexport const x: A | B = c;\nexport { c };\nexport default c;\nexport * from "./a";\nexport { d } from "./a";',
			),
		).toBe(false);
		expect(exportsTypes("export interface I {}\nexport type T = 1;")).toBe(
			false,
		);
		expect(exportsTypes("declare const v: 1;")).toBe(false);
	});

	it("passes from a file to one that exports from it", () => {
		const a = infer("class A {}\nexport type { A };").types;

		expect(exportsTypes('export * from "./a";', { "./a": a })).toBe(true);
		expect(exportsTypes('export { A } from "./a";', { "./a": a })).toBe(
			true,
		);
		expect(
			exportsTypes('import { A } from "./a";\nexport { A };', {
				"./a": a,
			}),
		).toBe(true);
		expect(exportsTypes('export * as all from "./a";', { "./a": a })).toBe(
			false,
		);
		expect(
			exportsTypes('import { A } from "./a";\nexport const x = 1;', {
				"./a": a,
			}),
		).toBe(false);
	});
});
