/**
 * @fileoverview The exports section: what a type buffer says the file makes
 * visible to other files, read without the file's syntax tree.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	EX_NAME,
	EX_PARAMETERS,
	EX_TYPE,
	EX_VALUE,
	inferTypes,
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
		expect(
			exportsOf(
				`declare function unknown(): any; export default unknown().x;`,
			),
		).toEqual(["default: - / -"]);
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
