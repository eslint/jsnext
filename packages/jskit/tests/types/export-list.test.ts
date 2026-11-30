/**
 * @fileoverview The list of what a file exports, and what each name
 * means: a value, a type, or both. It is how a name is followed from one
 * file into another without a checker — the importing file names the
 * specifier and the name, and the exporting file's buffer says what
 * that name is. A meaning is claimed only where the file settles it, and
 * the conformance run grades each one against the flags of the checker's
 * symbol.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toTypeTree,
	typeExportsOf,
	Types,
} from "../../src/index.js";

/**
 * The type buffer of a program, with the buffers it was built from.
 * @param code The source text.
 * @param imports The buffers of the files it imports, by specifier.
 * @returns The parse buffer, the scope buffer, and the type buffer.
 */
function buffersOf(
	code: string,
	imports?: Record<string, ArrayBuffer>,
): { parsed: ArrayBuffer; scope: ArrayBuffer; types: ArrayBuffer } {
	const parsed = parse(code, { source: true });
	const scope = analyze(parsed, { sourceType: "module" });
	const types = inferTypes(
		parsed,
		scope,
		imports === undefined ? {} : { imports },
	);

	return { parsed, scope, types };
}

/**
 * What each export of a program means.
 * @param code The source text.
 * @param imports The buffers of the files it imports, by specifier.
 * @returns One `name: meaning` for each export, in the order listed.
 */
function meaningsOf(
	code: string,
	imports?: Record<string, ArrayBuffer>,
): string[] {
	return typeExportsOf(buffersOf(code, imports).types).map(entry => {
		let meaning = "unknown";

		if (entry.isValue && entry.isType) {
			meaning = "both";
		} else if (entry.isValue) {
			meaning = "value";
		} else if (entry.isType) {
			meaning = "type";
		}

		return `${entry.name}: ${meaning}`;
	});
}

describe("what an exported name means", () => {
	it("is a value for a variable, a function, and an enum member's holder", () => {
		const code = `export const a = 1;
export let b: string;
export var c;
export function f() {}
export declare function g(): void;
export const arrow = () => 1;`;

		expect(meaningsOf(code)).toEqual([
			"a: value",
			"b: value",
			"c: value",
			"f: value",
			"g: value",
			"arrow: value",
		]);
	});

	it("is a type for an interface and a type alias", () => {
		const code = `export interface Shape { area(): number }
export type Name = string;
export type Box<T> = { value: T };`;

		expect(meaningsOf(code)).toEqual([
			"Shape: type",
			"Name: type",
			"Box: type",
		]);
	});

	it("is both for a class and an enum", () => {
		const code = `export class Widget {}
export abstract class Base {}
export enum Color { Red }
export const enum Flag { On }`;

		expect(meaningsOf(code)).toEqual([
			"Widget: both",
			"Base: both",
			"Color: both",
			"Flag: both",
		]);
	});

	it("follows a specifier to the name it exports", () => {
		const code = `const value = 1;
interface Shape { area(): number }
class Widget {}
export { value, Shape as Renamed, Widget, value as "quoted name" };`;

		expect(meaningsOf(code)).toEqual([
			"value: value",
			"Renamed: type",
			"Widget: both",
			"quoted name: value",
		]);
	});

	it("reads a default export by what is exported", () => {
		expect(meaningsOf(`export default 1;`)).toEqual(["default: value"]);
		expect(meaningsOf(`export default function () {}`)).toEqual([
			"default: value",
		]);
		expect(meaningsOf(`export default function named() {}`)).toEqual([
			"default: value",
		]);
		expect(meaningsOf(`export default class {}`)).toEqual([
			"default: both",
		]);
		expect(meaningsOf(`export default class Named {}`)).toEqual([
			"default: both",
		]);
		expect(meaningsOf(`export default interface Shape {}`)).toEqual([
			"default: type",
		]);
		expect(meaningsOf(`const a = 1; export default a;`)).toEqual([
			"default: value",
		]);
	});

	it("reads a default export of a name by what the name is", () => {
		expect(meaningsOf(`interface Shape {} export default Shape;`)).toEqual([
			"default: type",
		]);
		expect(meaningsOf(`class Widget {} export default Widget;`)).toEqual([
			"default: both",
		]);
	});

	it("claims nothing for a default export of a name it cannot resolve", () => {
		expect(meaningsOf(`export default missing;`)).toEqual([
			"default: unknown",
		]);
	});

	it("claims nothing for a namespace on its own", () => {
		const code = `export namespace Empty {}
export namespace Values { export const a = 1; }
export namespace Types { export interface A {} }`;

		expect(meaningsOf(code)).toEqual([
			"Empty: unknown",
			"Values: unknown",
			"Types: unknown",
		]);
	});

	it("keeps what a declaration says where a namespace joins it", () => {
		const code = `export class Widget {}
export namespace Widget { export const made = 1; }
export function helper() {}
export namespace helper { export const extra = 1; }
export enum Color { Red }
export namespace Color { export const names = []; }
export interface Shape {}
export namespace Shape { export const unit = 1; }`;

		expect(meaningsOf(code)).toEqual([
			"Widget: both",
			"helper: value",
			"Color: both",
			"Shape: unknown",
		]);
	});

	it("claims nothing where one declaration is a value and another a type", () => {
		const code = `type Local = { a: number };
export const Local = { a: 1 };
export interface Both { a: number }
export const Both = { a: 1 };`;

		expect(meaningsOf(code)).toEqual(["Local: unknown", "Both: unknown"]);
	});

	it("claims nothing for a name imported with no buffer and exported again", () => {
		const code = `import { far } from "./far.js";
import type { Far } from "./far.js";
export { far, Far };`;

		expect(meaningsOf(code)).toEqual(["far: unknown", "Far: unknown"]);
	});

	it("lists a script's top-level names", () => {
		const code = `const a = 1;
interface Shape {}
class Widget {}`;

		expect(meaningsOf(code)).toEqual([
			"a: value",
			"Shape: type",
			"Widget: both",
		]);
	});
});

describe("following a name into another file", () => {
	const other = `/** @deprecated */
export const old = 1;
export const value = "a";
export interface Shape { area(): number }
export class Widget { size = 1; }
export default function main() {}`;

	it("reads what the name is from the other file's buffer alone", () => {
		const exported = typeExportsOf(buffersOf(other).types);
		const byName = new Map(exported.map(entry => [entry.name, entry]));

		expect([...byName.keys()]).toEqual([
			"old",
			"value",
			"Shape",
			"Widget",
			"default",
		]);
		expect(byName.get("old")!.isDeprecated).toBe(true);
		expect(byName.get("value")!.isDeprecated).toBe(false);
		expect(byName.get("Shape")!.isValue).toBe(false);
		expect(byName.get("Shape")!.isType).toBe(true);
		expect(byName.get("Widget")!.isValue).toBe(true);
		expect(byName.get("Widget")!.isType).toBe(true);
	});

	it("answers for its types through a Types over that file", () => {
		const { parsed, types } = buffersOf(other);
		const queries = new Types(types, parsed);
		const byName = new Map(
			queries.getExports().map(entry => [entry.name, entry]),
		);

		expect(queries.getExports()).toEqual(typeExportsOf(types));
		expect(queries.typeToStringById(byName.get("value")!.valueTypeId)).toBe(
			'"a"',
		);
		expect(queries.typeToStringById(byName.get("Shape")!.typeId)).toBe(
			"Shape",
		);
		expect(queries.propertyNamesById(byName.get("Widget")!.typeId)).toEqual(
			["size"],
		);
		expect(byName.get("Shape")!.valueTypeId).toBe(0);
	});

	it("carries a meaning through a file that exports the name again", () => {
		const first = buffersOf(other).types;
		const middle = `export { value, Shape, Widget as Renamed } from "./other.js";
export * as everything from "./other.js";
import { old } from "./other.js";
export { old };`;

		expect(meaningsOf(middle, { "./other.js": first })).toEqual([
			"value: value",
			"Shape: type",
			"Renamed: both",
			"everything: value",
			"old: value",
		]);
		expect(
			typeExportsOf(
				buffersOf(middle, { "./other.js": first }).types,
			).find(entry => entry.name === "old")!.isDeprecated,
		).toBe(true);
	});

	it("carries a meaning through export star", () => {
		const first = buffersOf(other).types;
		const middle = `export * from "./other.js";`;

		expect(meaningsOf(middle, { "./other.js": first })).toEqual([
			"old: value",
			"value: value",
			"Shape: type",
			"Widget: both",
		]);
	});

	it("refuses a buffer that is no type buffer", () => {
		expect(() => typeExportsOf(new ArrayBuffer(64))).toThrow(TypeError);
	});
});

describe("the JSON view of an export", () => {
	it("spells the meaning out", () => {
		const { parsed, scope, types } = buffersOf(`export class Widget {}
export interface Shape {}
export const value = 1;
import { far } from "./far.js";
export { far };`);

		expect(
			toTypeTree(types, parsed, scope).exports.map(
				entry => `${entry.name}: ${entry.meaning}`,
			),
		).toEqual([
			"Widget: value,type",
			"Shape: type",
			"value: value",
			"far: ",
		]);
	});
});
