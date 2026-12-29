/**
 * @fileoverview The exports section: what a type buffer says the file makes
 * visible to other files, read without the file's syntax tree.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	AstReader,
	EX_NAME,
	EX_PARAMETERS,
	EX_TYPE,
	EX_VALUE,
	inferTypes,
	N_Literal,
	parse,
	toTypeTree,
	Types,
	TypesBufferReader,
} from "../../src/index.js";

/**
 * Lists a program's exports.
 * @param code The source text.
 * @returns One entry for each export, in the order the buffer lists them:
 *      its name, then its value's type and the type it declares as text,
 *      `-` standing for none.
 */
function exportsOf(code: string): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "module" }));
	const reader = new TypesBufferReader(types);
	const queries = new Types(types, parsed);
	const listed: string[] = [];

	for (let i = 0; i < reader.exportCount; i++) {
		const value = reader.exportField(i, EX_VALUE);
		const type = reader.exportField(i, EX_TYPE);

		listed.push(
			`${reader.string(reader.exportField(i, EX_NAME))}: ${
				value === 0 ? "-" : queries.typeToStringById(value)
			} / ${type === 0 ? "-" : queries.typeToStringById(type)}`,
		);
	}

	return listed;
}

describe("a module's exports", () => {
	it("lists each declaration exported where it is declared", () => {
		expect(
			exportsOf(`export const a = 1, b: string = "";
export let c: number | null;
export function f(x: string): number { return 1; }
export class C { k = 1; }
export interface I { m: string }
export type T = string | number;
export enum E { A }
export declare function g(): void;
export const [d, e] = [1, 2];
const hidden = true;`),
		).toEqual([
			"a: 1 / -",
			"b: string / -",
			"c: number | null / -",
			"f: (string) => number / -",
			"C: typeof C / C",
			"I: - / I",
			"T: - / string | number",
			"E: E / E",
			"g: () => void / -",
		]);
	});

	it("lists a name exported after it is declared, under the name it is given", () => {
		expect(
			exportsOf(`const a = 1; function f() { return ""; } interface I { m: 1 } class C {}
import { z } from "z";
export { a, f as g, I, C as "quoted", z };
export { a as again };
export type { I as J };
export { missing } ;
export { "string" as named };`),
		).toEqual([
			"a: 1 / -",
			"g: () => string / -",
			"I: - / I",
			"quoted: typeof C / C",
			"z: z / z",
			"again: 1 / -",
			"J: - / I",
		]);
	});

	it("lists a default export as `default`", () => {
		expect(
			exportsOf(`export default function named(): string { return ""; }`),
		).toEqual(["default: () => string / -"]);
		expect(exportsOf(`export default class K {}`)).toEqual([
			"default: typeof K / K",
		]);
		expect(exportsOf(`const v = [1]; export default v;`)).toEqual([
			"default: number[] / -",
		]);
		expect(
			exportsOf(`export default function (): number { return 1; }`),
		).toEqual(["default: () => number / -"]);
		expect(exportsOf(`export default { k: 1 };`)).toEqual([
			"default: { k: number } / -",
		]);
		expect(exportsOf(`export default missing.x;`)).toEqual([
			"default: - / -",
		]);
	});

	it("lists a name once, by its first export, and nothing another file is to describe", () => {
		expect(
			exportsOf(`export const a = 1;
export { a };
export { b } from "b";
export * from "c";
export * as ns from "d";
export default 1;`),
		).toEqual(["a: 1 / -", "default: 1 / -"]);
	});

	it("lists a generic alias's type parameters", () => {
		const code = `export type Maybe<T, U = T> = T | U | null; export type Plain = string;`;
		const parsed = parse(code, { source: true });
		const scope = analyze(parsed, { sourceType: "module" });
		const types = inferTypes(parsed, scope);
		const tree = toTypeTree(types, parsed, scope);
		const reader = new TypesBufferReader(types);
		const queries = new Types(types, parsed);

		expect(tree.exports.map(entry => entry.name)).toEqual([
			"Maybe",
			"Plain",
		]);
		expect(
			tree.exports[0].parameters.map(id => queries.typeToStringById(id)),
		).toEqual(["T", "U"]);
		expect(tree.exports[1].parameters).toEqual([]);
		expect(reader.exportField(1, EX_PARAMETERS)).toBe(0);
		expect(queries.typeToStringById(tree.exports[0].type)).toBe(
			"T | U | null",
		);
	});
});

describe("a script's exports", () => {
	it("lists every name declared at its top level", () => {
		expect(
			exportsOf(`interface Box<T> { v: T }
interface Box<T> { w: T }
declare var Box: { make(): Box<string> };
declare function parse(text: string): number;
declare const limit: number;
type Key = string | number;
class Local {}
enum Mode { On }
declare namespace Space { const inner: number; }
declare module "elsewhere" { const hidden: number; }
{ const scoped = 1; }
if (limit) { var hoisted = 1; }`),
		).toEqual([
			"Box: { make: () => Box<string> } / Box",
			"parse: (string) => number / -",
			"limit: number / -",
			"Key: - / string | number",
			"Local: typeof Local / Local",
			"Mode: Mode / Mode",
			"Space: Space / -",
		]);
	});
});

describe("reading the exports section", () => {
	it("refuses a position past the end", () => {
		const parsed = parse(`export const a = 1;`, { source: true });
		const reader = new TypesBufferReader(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
		);

		expect(reader.exportCount).toBe(1);
		expect(() => reader.exportField(1, EX_NAME)).toThrow(RangeError);
		expect(() => reader.exportField(-1, EX_NAME)).toThrow(RangeError);
	});
});

/**
 * Lists the generic types a program's type-parameter index names.
 * @param code The source text.
 * @returns One entry for each: the type as text, then the run its entry
 *      names — how many type parameters one declaration has, then each
 *      parameter as text.
 */
function genericsOf(code: string): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "module" }));
	const reader = new TypesBufferReader(types);
	const queries = new Types(types, parsed);
	const listed: string[] = [];

	for (let type = 0; type < reader.typeCount; type++) {
		const run = reader.listItems(reader.typeParameters(type));

		if (run.length !== 0) {
			listed.push(
				`${queries.typeToStringById(type)}: ${run[0]} ${run
					.slice(1)
					.map(id => queries.typeToStringById(id))
					.join(" ")}`,
			);
		}
	}

	expect(listed.length).toBe(reader.typeParameterCount);

	return listed;
}

describe("the type-parameter index", () => {
	it("names the type parameters of a generic function, class, and interface", () => {
		expect(
			genericsOf(`function f<T, U>(x: T): U { return null!; }
interface Box<T> { v: T; m<V>(v: V): T }
interface Box<W> { w: W }
class K<A, B = A> { m<C>(c: C): A { return null!; } }
type Fn = <F>(x: F) => F;
const arrow = <Z,>(z: Z) => z;
function plain(x: string) {}
interface Plain { p: 1 }
class Local {}
type Alias<Q> = Box<Q>;`),
		).toEqual([
			"(T) => U: 2 T U",
			"(V) => T: 1 V",
			"Box: 1 T W",
			"K: 2 A B",
			"(C) => A: 1 C",
			"(F) => F: 1 F",
			"(Z) => Z: 1 Z",
		]);
	});

	it("keeps a method's own type parameters named when its class's are replaced", () => {
		expect(
			genericsOf(`interface Box<T> { m<V>(v: V): T }
declare const b: Box<string>;
b.m;`),
		).toEqual(["(V) => T: 1 V", "Box: 1 T", "(V) => string: 1 V"]);
	});
});

describe("a tuple's markers", () => {
	it("are in the record whenever an element is not at a fixed position", () => {
		const code = `type Fixed = [string, number];
type Open = [first: string, second?: number, ...rest: boolean[]];
type Maybe = [string?];`;
		const parsed = parse(code, { source: true });
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = toTypeTree(inferTypes(parsed, scope), parsed, scope);
		const tuples = tree.types.filter(type => type.shape.includes("tuple"));

		expect(tuples.map(type => type.text)).toEqual([
			"[string, number]",
			"[string, number?, ...boolean[]]",
			"[string?]",
		]);
		expect(tuples.map(type => type.data !== 0)).toEqual([
			false,
			true,
			true,
		]);
	});
});

describe("a function's parameter markers", () => {
	/**
	 * Lists the functions whose parameters are not all required.
	 * @param code The source text.
	 * @param imports The type buffers of the files it imports.
	 * @returns One entry for each such function type, in type ID order: its
	 *      text, then how it takes each argument.
	 */
	function markersOf(
		code: string,
		imports: Record<string, ArrayBuffer> = {},
	): string[] {
		const parsed = parse(code, { source: true });
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = toTypeTree(
			inferTypes(parsed, scope, { imports }),
			parsed,
			scope,
		);

		return tree.types
			.filter(type => type.parameters !== undefined)
			.map(type => `${type.text}: ${type.parameters?.join(" ")}`);
	}

	it("say which parameters are optional, rest, or `this`", () => {
		expect(
			markersOf(`function plain(a: string, b: number) {}
function open(a?: string, ...r: number[]) {}
function defaulted(a: string, b = 1) {}
function bound(this: Window, a: string) {}
type Fn = (a: string, b?: number) => void;
type Ctor = new (...args: unknown[]) => object;
interface I { m(a?: string): void; n(a: string): void }
class K { constructor(public p: string, private q?: number) {} }`),
		).toEqual([
			"(string | undefined, number[]) => void: optional rest",
			"(string, number) => void: required optional",
			"(Window, string) => void: this required",
			"(string, number | undefined) => void: required optional",
			"new () => object: rest",
			"(string | undefined) => void: optional",
			"(string, number | undefined) => void: required optional",
		]);
	});

	it("are absent for a function whose every parameter is required", () => {
		const parsed = parse("function plain(a: string, b: number) {}");
		const reader = new TypesBufferReader(
			inferTypes(parsed, analyze(parsed)),
		);

		for (let type = 0; type < reader.typeCount; type++) {
			expect(reader.parameterMarkers(type)).toBe(0);
		}
	});

	it("come with a function brought in from another file", () => {
		const exporting = parse(
			"export const fn = (a: number, b?: string, ...rest: string[]) => a;",
		);

		expect(
			markersOf(`import { fn } from "./b"; fn;`, {
				"./b": inferTypes(exporting, analyze(exporting)),
			}),
		).toEqual([
			"(number, string | undefined, string[]) => number: required optional rest",
		]);
	});
});

describe("a string that names an export", () => {
	it.each([
		["a name exported", "const x = 1; export { x as 'm' };", "m"],
		["a name re-exported", "export { 'm' as 'm' } from 'c';", "m"],
		["a name imported", "import { 'm' as b } from 'c';", "m"],
		["a namespace re-exported", "export * as 'm' from 'c';", "m"],
	])("has no type, being no value: %s", (_name, code, name) => {
		const parsed = parse(code, { source: true });
		const types = inferTypes(parsed, analyze(parsed));
		const queries = new Types(types, parsed);
		const ast = new AstReader(parsed);
		let found = 0;

		for (let node = 1; node < ast.nodeCount; node++) {
			if (
				ast.kind(node) === N_Literal &&
				code.slice(ast.start(node) + 1, ast.end(node) - 1) === name
			) {
				found++;
				expect(queries.isTypeOf(node, "string")).toBe(false);
			}
		}

		expect(found).toBeGreaterThan(0);
	});

	it("leaves the binding beside it typed", () => {
		expect(exportsOf("const x = 1; export { x as 'm' };")).toEqual([
			"m: 1 / -",
		]);
	});
});

describe("the order an overloaded function's signatures are tried in", () => {
	it("is written where it is not the order they are listed in", () => {
		const parsed =
			parse(`interface Events { on(name: string): 1; on(name: "ready"): 2 }
interface Later { m(a: string): 1 }
interface Later { m(a: number): 2 }
interface Plain { p(a: string): 1; p(a: number): 2 }`);
		const types = inferTypes(parsed, analyze(parsed));
		const reader = new TypesBufferReader(types);
		const queries = new Types(types, parsed);
		const ordered: string[] = [];

		for (let type = 0; type < reader.typeCount; type++) {
			const order = reader.listItems(reader.callOrder(type));

			if (order.length > 0) {
				ordered.push(
					order
						.map(id => queries.typeToStringById(id))
						.join(" then "),
				);
			}
		}

		expect(ordered).toEqual([
			'("ready") => 2 then (string) => 1',
			"(number) => 2 then (string) => 1",
		]);
	});
});
