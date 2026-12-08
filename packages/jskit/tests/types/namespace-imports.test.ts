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
	TYPES_F_TYPE_NAMES,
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

/**
 * Whether a module's buffer says it may export a name as a type alone
 * by something other than `export type * from`.
 * @param code The module.
 * @param imports The buffer of each file it imports, by specifier.
 * @returns `true` when the header's bit is set.
 */
function exportsTypeNames(code: string, imports: Buffers = {}): boolean {
	const reader = new TypesBufferReader(infer(code, imports).types);

	return (reader.words[TYPES_H_FLAGS] & TYPES_F_TYPE_NAMES) !== 0;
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

	it("leaves out a name written as a type alone", () => {
		const base = "export class K {}\nexport default class {}";

		for (const [other, listed] of [
			["class A {}\nexport type { A };\nexport const own = 1;", ["own"]],
			["class A {}\nexport { type A };\nexport const own = 1;", ["own"]],

			// Functions first, as the checker binds them.
			[
				"export class C {}\nexport const a = 1;\nclass D {}\nexport type { D };\nexport function f() {}",
				["f", "C", "a"],
			],

			// One name of a list, and a value under another name too.
			[
				"enum E { x }\nclass D {}\nexport { type D, E, type E as T };\nexport { D as Made };",
				["E", "Made"],
			],
			[
				"namespace N { export const v = 1 }\nfunction f() {}\nconst c = 1;\nexport type { N, f, c };\nexport const z = 2;",
				["z"],
			],
			[
				"class D {}\nexport type { D as default };\nexport const z = 2;",
				["z"],
			],
			[
				"interface I {}\ntype A = 1;\nexport type { I, A };\nexport const z = 2;",
				["z"],
			],

			// From another file, which says what the names are.
			[
				'export type { K } from "./base";\nexport const own = 1;',
				["own"],
			],
			[
				'export { type K as L, default as made } from "./base";',
				["made"],
			],
		] as const) {
			expect(
				names(MAIN, { "./base": base, "./other": other }),
				other,
			).toEqual([listed]);
		}

		// With no buffer for the other file, the name is still no member.
		expect(
			names(MAIN, {
				"./other":
					'export type { K } from "./gone";\nexport const own = 1;',
			}),
		).toEqual([["own"]]);
	});

	it("lists a module a file imports whole by import = and exports", () => {
		const far = "export const f = 1;\nexport interface T { a: 1 }";

		// Where the list writes it, and under the name it is given.
		expect(
			names(MAIN, {
				"./far": far,
				"./other":
					'import far = require("./far");\nexport { far };\nexport const own = 2;',
			}),
		).toEqual([["far", "own"]]);
		expect(
			names(MAIN, {
				"./far": far,
				"./other":
					'export const own = 2;\nimport far = require("./far");\nexport function fn() {}\nexport { far as again };',
			}),
		).toEqual([["fn", "own", "again"]]);
		expect(
			names(MAIN, {
				"./far": far,
				"./other":
					'import far = require("./far");\nexport default far;\nexport const own = 2;',
			}),
		).toEqual([["default", "own"]]);

		// A module of types alone is an object all the same.
		expect(
			names(MAIN, {
				"./far": "export interface T { a: 1 }",
				"./other":
					'import far = require("./far");\nexport { far };\nexport const own = 2;',
			}),
		).toEqual([["far", "own"]]);

		// Exported as a type alone, it is left out as any name is.
		expect(
			names(MAIN, {
				"./far": far,
				"./other":
					'import far = require("./far");\nexport type { far };\nexport const own = 2;',
			}),
		).toEqual([["own"]]);

		// Through files that export it again.
		expect(
			names(MAIN, {
				"./far": far,
				"./base":
					'import far = require("./far");\nexport { far };\nexport const own = 2;',
				"./other": 'export * from "./base";\nexport const mine = 3;',
			}),
		).toEqual([["mine", "far", "own"]]);

		// What a module assigns may be a type, and a script is no module.
		for (const assigned of [
			"interface V { a: 1 }\nexport = V;",
			"const v = { a: 1 };\nexport = v;",
			"declare const f: 1;",
		]) {
			expect(
				names(MAIN, {
					"./far": assigned,
					"./other":
						'import far = require("./far");\nexport { far };\nexport const own = 2;',
				}),
				assigned,
			).toEqual([null]);
		}
	});

	it("is null where a name may be exported as a type alone and no record says", () => {
		for (const other of [
			'export type * as all from "./base";\nexport const own = 1;',
			'import r = require("./gone");\nexport { r };',
			"namespace N { export const v = 1; export class C {} }\nimport type r = N;\nimport c = r.C;\nexport { c };",
			"namespace N { export const v = 1 }\nimport r = N;\nexport default r;",
			"namespace N { export const v = 1 }\nimport r = N;\nimport two = r;\nexport { two };",
			"namespace N { namespace M { export const v = 1 } }\nimport r = N.M;\nexport { r };",
			"namespace N { interface M { m: 1 } }\nimport r = N.M;\nexport { r };",
			"interface M { m: 1 }\nimport r = M;\nexport { r };",
			"namespace N { class M {} }\nimport r = N.M;\nexport { r };",
			"namespace N { export class M {} }\nimport r = N.M;\nexport default r;",
			"namespace N { class M {} namespace M { export const v = 1 } }\nimport r = N.M;\nexport { r };",
			"class C {}\nnamespace C { export const v = 1 }\nexport import r = C;",
			"namespace N { const v = 1 }\nimport r = N.v;\nexport { r };",
			"class C {}\nimport r = C;\nexport { r };",
			"namespace N.M { export const v = 1 }\nimport r = N.M;\nexport { r };",
			"function F() {}\nimport r = F;\nexport { r };",
		]) {
			expect(
				names(MAIN, {
					"./base": "export class K {}\nexport default class {}",
					"./other": other,
				}),
			).toEqual([null]);
		}
	});

	it("leaves out a default the file imported as a type alone", () => {
		for (const other of [
			'import type D from "./base";\nexport default D;\nexport const own = 1;',
			'import type { K } from "./base";\nexport default K;\nexport const own = 1;',
			'import { type K } from "./base";\nexport default K;\nexport const own = 1;',
			'import type * as B from "./base";\nexport default B;\nexport const own = 1;',
			'import type r = require("./base");\nexport default r;\nexport const own = 1;',
			"namespace N { export const v = 1 }\nimport type r = N;\nexport default r;\nexport const own = 1;",
		]) {
			expect(
				names(MAIN, {
					"./base": "export class K {}\nexport default class {}",
					"./other": other,
				}),
				other,
			).toEqual([["own"]]);
		}

		// With nothing else, and beside what export type * from exports.
		expect(
			names(MAIN, {
				"./base": "export class K {}\nexport default class {}",
				"./other": 'import type D from "./base";\nexport default D;',
			}),
		).toEqual([[]]);
		expect(
			names(MAIN, {
				"./base": "export class K {}\nexport default class {}",
				"./other":
					'export type * from "./base";\nimport type D from "./base";\nexport default D;',
			}),
		).toEqual([["K"]]);

		// Through a file that exports all of it again.
		expect(
			names(MAIN, {
				"./base": "export class K {}\nexport default class {}",
				"./mid":
					'import type D from "./base";\nexport default D;\nexport const own = 1;',
				"./other": 'export * from "./mid";\nexport const mine = 3;',
			}),
		).toEqual([["mine", "own"]]);

		// One imported as a value is a member.
		expect(
			names(MAIN, {
				"./base": "export class K {}\nexport default class {}",
				"./other":
					'import D from "./base";\nexport default D;\nexport const own = 1;',
			}),
		).toEqual([["default", "own"]]);
	});

	it("leaves out another name for one imported as a type alone", () => {
		for (const other of [
			"namespace N { export const v = 1 }\nimport type r = N;\nimport two = r;\nexport default two;\nexport const own = 1;",
			"namespace N { export const v = 1 }\nimport type r = N;\nimport two = r;\nexport { two, two as again };\nexport const own = 1;",
			"namespace N { export const v = 1 }\nimport type r = N;\nimport two = r;\nimport three = two;\nexport { three };\nexport const own = 1;",
			'import type { K } from "./base";\nimport two = K;\nexport { two };\nexport const own = 1;',
		]) {
			expect(
				names(MAIN, {
					"./base": "export class K {}\nexport default class {}",
					"./other": other,
				}),
				other,
			).toEqual([["own"]]);
		}

		// Beside one that is no type alone.
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export const v = 1 }\nimport type r = N;\nimport two = r;\nimport q = N;\nexport { two, q };\nexport const own = 1;",
			}),
		).toEqual([["q", "own"]]);
	});

	it("leaves out a name import type = gives, whatever it names", () => {
		for (const other of [
			'import type r = require("./base");\nexport { r };\nexport const own = 1;',
			"namespace N { export const v = 1 }\nimport type r = N;\nexport { r };\nexport const own = 1;",
			"namespace N { export const v = 1 }\nimport type r = N;\nexport { r as x, r as y };\nexport const own = 1;",
			"namespace N { export class M {} export const v = 1; export namespace D { export const d = 1 } }\nimport type r = N.M; import type v = N.v; import type d = N.D;\nexport { r, v, d };\nexport const own = 1;",
			"class C {}\nenum E { A }\nfunction f() {}\nimport type c = C; import type e = E; import type g = f;\nexport { c, e, g };\nexport const own = 1;",
		]) {
			expect(
				names(MAIN, {
					"./base": "export class K {}\nexport default class {}",
					"./other": other,
				}),
				other,
			).toEqual([["own"]]);
		}

		// Beside one that is no type alone, and through a file between.
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export const v = 1 }\nimport type r = N; import q = N;\nexport { r, q };\nexport const own = 1;",
			}),
		).toEqual([["q", "own"]]);
		expect(
			names(MAIN, {
				"./base":
					"namespace N { export const v = 1 }\nimport type r = N;\nexport { r };\nexport const own = 1;",
				"./other": 'export * from "./base";\nexport const mine = 3;',
			}),
		).toEqual([["mine", "own"]]);
	});

	it("lists a namespace of the file under the name import = gives it", () => {
		// Where the list writes it, as the namespace itself would be.
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export const v = 1 }\nimport al = N;\nexport { al };\nexport const own = 1;",
			}),
		).toEqual([["al", "own"]]);
		expect(
			names(MAIN, {
				"./other":
					"import al = N;\nexport { al, al as again };\nexport const own = 1;\nexport namespace N { export const v = 1 }\nnamespace N { export const w = 2 }\nexport function f() {}",
			}),
		).toEqual([["f", "al", "again", "own", "N"]]);

		// A namespace inside another, however deep.
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export namespace M { export const v = 1 } }\nimport deep = N.M;\nexport { deep };\nexport const own = 1;",
			}),
		).toEqual([["deep", "own"]]);
		expect(
			names(MAIN, {
				"./other":
					"declare namespace N { namespace M { namespace K { function f(): 1 } } }\nimport deep = N.M.K;\nexport { deep, deep as again };\nexport const own = 1;",
			}),
		).toEqual([["deep", "again", "own"]]);
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export namespace M { export namespace K { export type T = 1 } } }\nimport deep = N.M;\nimport deeper = N.M.K;\nexport { deep, deeper };\nexport const own = 1;",
			}),
		).toEqual([["own"]]);

		// A class, a function, or an enum besides is a value at that.
		expect(
			names(MAIN, {
				"./other":
					"function F(): 1 { return 1 }\nnamespace F { export const v = 2 }\nenum E { A }\nnamespace E { export const w = 3 }\nclass C { c = 4 }\nnamespace C { export type T = 6 }\nimport f = F;\nimport e = E;\nimport c = C;\nexport { f, e, c, c as again };\nexport const own = 1;",
			}),
		).toEqual([["f", "e", "c", "again", "own"]]);
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export class Q { q = 1 } export namespace Q { export const v = 3 } }\nimport both = N.Q;\nexport { both };\nexport const own = 1;",
			}),
		).toEqual([["both", "own"]]);

		// An interface of the name changes nothing.
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export interface M { m: 1 } export namespace M { export const v = 1 } }\nimport r = N.M;\nexport { r };",
			}),
		).toEqual([["r"]]);

		// The last name may be a type alone, which is no member.
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export interface I { a: 1 } export type T = 2; export type G<X> = X | null; export namespace Types { export interface X { x: 1 } } export namespace In { export interface Deep { d: 1 } } }\nimport i = N.I;\nimport t = N.T;\nimport g = N.G;\nimport ty = N.Types;\nimport deep = N.In.Deep;\nexport { i, t, g as again, ty, deep };\nexport const own = 1;",
			}),
		).toEqual([["own"]]);
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export interface M { m: 1 } }\nimport r = N.M;\nexport { r, r as default };\nexport function f() {}",
			}),
		).toEqual([["f"]]);

		// The last name may be a value with no namespace of its name.
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export class Only { m = 1 } export const v = 1; export function f(): 1 { return 1 } export enum E { A } export let l = 2; }\nimport only = N.Only;\nimport v = N.v;\nimport f = N.f;\nimport e = N.E;\nimport l = N.l;\nexport { only, v, f, e, l as again };\nexport const own = 1;",
			}),
		).toEqual([["only", "v", "f", "e", "again", "own"]]);
		expect(
			names(MAIN, {
				"./other":
					"namespace A { export namespace B { export class D { m = 1 } } }\nimport d = A.B.D;\nexport { d };",
			}),
		).toEqual([["d"]]);

		// A value and an interface of one name are both exported.
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export interface X { q: 1 } export const X: { s: 2 } = null!; }\nimport x = N.X;\nexport { x };",
			}),
		).toEqual([["x"]]);

		// And so may each name on the way be.
		expect(
			names(MAIN, {
				"./other":
					"class A { a = 1 }\nnamespace A { export namespace B { export const v = 1 } }\nfunction G(): 1 { return 1 }\nnamespace G { export namespace H { export const w = 2 } }\nimport ab = A.B;\nimport gh = G.H;\nexport { ab, gh };",
			}),
		).toEqual([["ab", "gh"]]);
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export class Q { q = 1 } export namespace Q { export namespace R { export const v = 3 } } }\nimport inner = N.Q.R;\nexport { inner };",
			}),
		).toEqual([["inner"]]);

		// One of types alone is no member, under any name.
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export interface I { a: 1 } }\nimport al = N;\nexport { al };\nexport const own = 1;",
			}),
		).toEqual([["own"]]);

		// Nor is one exported as a type alone.
		expect(
			names(MAIN, {
				"./other":
					"namespace N { export const v = 1 }\nimport al = N;\nexport type { al };\nexport const own = 1;",
			}),
		).toEqual([["own"]]);

		// Through a file that exports it again.
		expect(
			names('import * as ns from "./mid";\nns;', {
				"./other":
					"namespace N { export const v = 1 }\nimport al = N;\nexport { al };\nexport const own = 1;",
				"./mid":
					'export { al, al as b } from "./other";\nexport * from "./other";',
			}),
		).toEqual([["al", "b", "own"]]);
	});

	it("lists what export type * exports, which is a member all the same", () => {
		const base =
			"const v = 2;\nclass H {}\nexport type { v, H };\nexport const far = 2;\nexport class K {}\nexport interface T { a: 1 }\nexport default 4;\nexport function f() {}";
		const other = 'export type * from "./base";\nexport const own = 1;';

		expect(names(MAIN, { "./base": base, "./other": other })).toEqual([
			["own", "f", "far", "K"],
		]);

		// A name of the file's own comes first, and is the one listed.
		expect(
			names(MAIN, {
				"./base": base,
				"./other":
					'export type * from "./base";\nexport const far = "mine";\nexport const own = 1;',
			}),
		).toEqual([["far", "own", "f", "K"]]);

		// Through a file that does the same, and one that exports all of it.
		expect(
			names(MAIN, {
				"./base": base,
				"./between": other,
				"./other":
					'export type * from "./between";\nexport const top = 0;',
			}),
		).toEqual([["top", "own", "f", "far", "K"]]);
		expect(
			names(MAIN, {
				"./base": base,
				"./between": other,
				"./other": 'export * from "./between";\nexport const top = 0;',
			}),
		).toEqual([["top", "own", "f", "far", "K"]]);

		// With no buffer for the file, what it exports is not known.
		expect(names(MAIN, { "./other": other })).toEqual([null]);
	});

	it("is null where export type * is one of two that export all of a file", () => {
		const base = "export const same = 1;\nexport const far = 2;";
		const deep = "export const same = 2;\nexport const deep = 3;";

		// The checker lists `same` for these, and for two plain ones not.
		for (const other of [
			'export type * from "./base";\nexport type * from "./deep";',
			'export type * from "./base";\nexport * from "./deep";',
			'export * from "./base";\nexport type * from "./base";',
		]) {
			expect(
				names(MAIN, {
					"./base": base,
					"./deep": deep,
					"./other": other,
				}),
				other,
			).toEqual([null]);
		}

		// Nor through a file that exports by name from one that does it.
		const between = 'export type * from "./base";\nexport const own = 1;';

		expect(
			names(MAIN, {
				"./base": base,
				"./between": between,
				"./other": 'export { far, own } from "./between";',
			}),
		).toEqual([null]);
		expect(
			names(MAIN, {
				"./base": base,
				"./between": between,
				"./other":
					'import { far, own } from "./between";\nexport { far, own };',
			}),
		).toEqual([null]);
	});

	it("leaves out a name the file imported as a type alone", () => {
		for (const [other, listed] of [
			['import type { K } from "./base";\nexport { K };', []],
			[
				'import { type K } from "./base";\nexport { K as L };\nexport const own = 1;',
				["own"],
			],
			[
				'import type D from "./base";\nexport { D };\nexport function f() {}',
				["f"],
			],
			['import type * as all from "./base";\nexport { all };', []],
			[
				'import type { K } from "./base";\nimport { K as R } from "./base";\nexport { R as K, K as L };',
				["K"],
			],
			[
				'import type { K } from "./base";\nexport { K as default };\nexport const own = 1;',
				["own"],
			],
		] as const) {
			expect(
				names(MAIN, {
					"./base": "export class K {}\nexport default class {}",
					"./other": other,
				}),
				other,
			).toEqual([listed]);
		}

		// A file that was given no buffer for the import.
		expect(
			names(MAIN, {
				"./other":
					'import type { K } from "./gone";\nexport { K };\nexport const own = 1;',
			}),
		).toEqual([["own"]]);
	});

	it("leaves out a name a file it exports from writes as a type alone", () => {
		const base = "class K {}\nexport type { K };\nexport const v = 1;";

		for (const [other, listed] of [
			['export { K, v } from "./base";', ["v"]],
			[
				'export { K as L } from "./base";\nexport const own = 1;',
				["own"],
			],
			['export * from "./base";\nexport const own = 1;', ["own", "v"]],
			['import { K, v } from "./base";\nexport { K, v };', ["v"]],
		] as const) {
			expect(
				names(MAIN, { "./base": base, "./other": other }),
				other,
			).toEqual([listed]);
		}

		// Through a file between, and then another.
		expect(
			names(MAIN, {
				"./base": base,
				"./mid": 'export * from "./base";',
				"./other": 'export * from "./mid";\nexport const own = 1;',
			}),
		).toEqual([["own", "v"]]);
	});

	it("leaves out a name a file it exports from imported as a type alone", () => {
		const said =
			'import type { K } from "./far";\nexport { K };\nexport const v = 1;';

		for (const [other, listed] of [
			['export { K } from "./base";', []],
			['export * from "./base";', ["v"]],
			['import { K } from "./base";\nexport { K };', []],
			['import { K, v } from "./base";\nexport { K, v };', ["v"]],
		] as const) {
			expect(
				names(MAIN, {
					"./far": "export class K {}",
					"./base": said,
					"./other": other,
				}),
				other,
			).toEqual([listed]);
		}
	});

	it("is null where a file it exports from may export a type alone and no record says", () => {
		const unsaid =
			'import K = require("./far");\nexport { K };\nexport const v = 1;';

		for (const other of [
			'export { K } from "./base";',
			'export * from "./base";',
			'import { K } from "./base";\nexport { K };',
		]) {
			expect(
				names(MAIN, {
					"./far": "interface K { a: 1 }\nexport = K;",
					"./base": unsaid,
					"./other": other,
				}),
				other,
			).toEqual([null]);
		}

		const base = "class K {}\nexport type { K };\nexport const v = 1;";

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
	it("is set by export type *, and by import =", () => {
		expect(exportsTypes('export type * from "./a";')).toBe(true);
		expect(exportsTypes('import a = require("./a");\nexport { a };')).toBe(
			true,
		);
	});

	it("says apart whether anything but export type * sets it", () => {
		const stars = infer('export type * from "./a";').types;
		const names = infer('import a = require("./a");\nexport { a };').types;

		expect(exportsTypeNames('export type * from "./a";')).toBe(false);
		expect(exportsTypeNames('export type * as all from "./a";')).toBe(true);
		expect(
			exportsTypeNames('import a = require("./a");\nexport { a };'),
		).toBe(true);
		expect(
			exportsTypeNames(
				'export type * from "./a";\nexport type * from "./b";',
			),
		).toBe(true);
		expect(
			exportsTypeNames('export type * from "./a";\nexport * from "./b";'),
		).toBe(true);
		expect(
			exportsTypeNames(
				"class A {}\nexport const a = 1;\nexport { A as a2, a as b };\nexport type { A as b };",
			),
		).toBe(
			exportsTypes(
				"class A {}\nexport const a = 1;\nexport { A as a2, a as b };\nexport type { A as b };",
			),
		);

		// All of a file that only does that, and of one that does more.
		for (const [code, all, more] of [
			['export * from "./s";', true, false],
			['export type * from "./s";', true, false],
			['export * from "./n";', true, true],
			['export type * from "./n";', true, true],
			['export { x } from "./s";', true, true],
			['import { x } from "./s";\nexport { x };', true, true],
			['import { x } from "./s";\nexport const y = x;', false, false],
		] as const) {
			const imports = { "./s": stars, "./n": names };

			expect(exportsTypes(code, imports), code).toBe(all);
			expect(exportsTypeNames(code, imports), code).toBe(more);
		}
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

	it("is not set by a name whose record says it is a type alone", () => {
		expect(
			exportsTypes('import type { A } from "./a";\nexport default A;'),
		).toBe(false);
		expect(
			exportsTypes('import { type A } from "./a";\nexport default A;'),
		).toBe(false);
		expect(
			exportsTypes('import type { A } from "./a";\nexport { A };'),
		).toBe(false);
		expect(
			exportsTypes(
				'import { type A } from "./a";\nimport type D from "./a";\nimport type * as N from "./a";\nexport { A as B, D, N };',
			),
		).toBe(false);
		expect(exportsTypes("class A {}\nexport type { A };")).toBe(false);
		expect(exportsTypes("class A {}\nexport { type A };")).toBe(false);
		expect(exportsTypes('export type { A } from "./a";')).toBe(false);

		const a = infer("class A {}\nexport type { A };").types;

		expect(exportsTypes('export * from "./a";', { "./a": a })).toBe(false);
		expect(exportsTypes('export { A } from "./a";', { "./a": a })).toBe(
			false,
		);
	});

	it("is set where a name written twice has no record to say so on", () => {
		expect(
			exportsTypes(
				"class A {}\nfunction A2() {}\nexport { A2 as B };\nexport type { A as B };",
			),
		).toBe(true);
		expect(
			exportsTypes(
				'import type { A } from "./a";\nfunction A2() {}\nexport { A2 as B };\nexport { A as B };',
			),
		).toBe(true);
	});

	it("passes from a file to one that exports from it", () => {
		const a = infer('import A = require("./far");\nexport { A };').types;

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

describe("the names of a class another file declares with an interface", () => {
	const main = 'import { Box } from "./other";\ndeclare const b: Box;\nb;';

	it("lists the members of a class that is the whole of its type", () => {
		expect(
			names(main, {
				"./other": "export class Box { a = 1; n(): 1 { return 1 } }",
			}),
		).toEqual([["a", "n"]]);
	});

	it("lists the members of both where an interface of the name holds the rest", () => {
		// Each declaration has a record, and the file exports the first.
		expect(
			names(main, {
				"./other":
					"export class Box { a = 1 }\nexport interface Box { n(): 1; p: 1 }",
			}),
		).toEqual([["a", "n", "p"]]);

		// In the order they are written in, whichever is the class.
		expect(
			names(main, {
				"./other":
					"export interface Box { n(): 1; p: 1 }\nexport class Box { a = 1 }",
			}),
		).toEqual([["n", "p", "a"]]);
		expect(
			names(main, {
				"./other":
					"export interface Box { n(): 1 }\nexport class Box { a = 1; static s = 2 }\nexport interface Box { p?: 1 }",
			}),
		).toEqual([["n", "a", "p"]]);

		// After its own, what a base of either has.
		expect(
			names(main, {
				"./other":
					"class Base { base = 0 }\nexport class Box extends Base { e = 1 }\nexport interface Box { f: 2 }",
			}),
		).toEqual([["e", "f", "base"]]);

		// Through a file that exports it again.
		expect(
			names('import { Box } from "./mid";\ndeclare const b: Box;\nb;', {
				"./other":
					"export class Box { a = 1 }\nexport interface Box { n(): 1 }",
				"./mid": 'export { Box } from "./other";',
			}),
		).toEqual([["a", "n"]]);
	});

	it("lists a method the class and the interface both write where it is first written", () => {
		expect(
			names(main, {
				"./other":
					"export class Box { m(): 1 { return 1; } x = 1 }\nexport interface Box { m(a: string): 2; y: 2 }",
			}),
		).toEqual([["m", "x", "y"]]);
		expect(
			names(main, {
				"./other":
					"export interface Box { y: 2; m(a: string): 2 }\nexport class Box { x = 1; m(): 1 { return 1; } z = 3 }",
			}),
		).toEqual([["y", "m", "x", "z"]]);

		// Two of them, and what a base has after.
		expect(
			names(main, {
				"./other":
					"class Base { b = 0 }\nexport class Box extends Base { a = 0; m(): 1 { return 1; } n(q: number): 2 { return 2; } x = 1 }\nexport interface Box { n(): 5; y: 2; m(a: string): 2 }",
			}),
		).toEqual([["a", "m", "n", "x", "y", "b"]]);
	});

	it("is null where the class and the interface both write a name that is not read", () => {
		// A property, an optional method, and an interface on both sides.
		for (const other of [
			"export class Box { p = 1; x = 1 }\nexport interface Box { p: number; y: 2 }",
			"export class Box { m(): 1 { return 1; } x = 1 }\nexport interface Box { m?(a: string): 2; y: 2 }",
			"export interface Box { m(a: string): 2; y: 2 }\nexport class Box { m(): 1 { return 1; } x = 1 }\nexport interface Box { m(a: number): 3; w: 4 }",
		]) {
			expect(names(main, { "./other": other }), other).toEqual([null]);
		}

		expect(
			names(main, {
				"./other":
					"export class Box<T> { a = 1 }\nexport interface Box<T> { n: T }",
			}),
		).toEqual([null]);
	});

	it("still lists an interface written twice, which is one record", () => {
		expect(
			names(main, {
				"./other":
					"export interface Box { a: 1 }\nexport interface Box { n(): 1 }",
			}),
		).toEqual([["a", "n"]]);
	});
});
