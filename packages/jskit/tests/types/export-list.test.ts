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
	resolveTypeExport,
	toTypeTree,
	type TypeExportFile,
	typeExportsOf,
	Types,
	typeStarExportsOf,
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
 * @returns One `name: meaning` for each export, in the order listed,
 *      with `namespace` after the meaning of one that is a namespace.
 */
function meaningsOf(
	code: string,
	imports?: Record<string, ArrayBuffer>,
): string[] {
	return typeExportsOf(buffersOf(code, imports).types).map(entry => {
		let meaning = entry.isNamespace ? "neither" : "unknown";

		if (entry.isValue && entry.isType) {
			meaning = "both";
		} else if (entry.isValue) {
			meaning = "value";
		} else if (entry.isType) {
			meaning = "type";
		}

		return `${entry.name}: ${meaning}${entry.isNamespace ? " namespace" : ""}`;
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
			// The functions first, as the checker binds them.
			"f: value",
			"g: value",
			"a: value",
			"b: value",
			"c: value",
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

	it("reads a default export of a global name off the standard library", () => {
		expect(meaningsOf(`export default PromiseLike;`)).toEqual([
			"default: type",
		]);
		expect(meaningsOf(`export default Promise;`)).toEqual([
			"default: both",
		]);
		expect(meaningsOf(`export default Math;`)).toEqual(["default: both"]);
	});

	it("claims nothing for a default export of a name it cannot resolve", () => {
		expect(meaningsOf(`export default missing;`)).toEqual([
			"default: unknown",
		]);

		// With no library read, a global is a name like any other.
		const parsed = parse(`export default Promise;`, { source: true });
		const [only] = typeExportsOf(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				lib: false,
			}),
		);

		expect([only.isValue, only.isType]).toEqual([false, false]);
	});

	it("says what an alias of a namespace's member is, where that is a value", () => {
		const code = `namespace Values { export const a = 1; export interface I { n: 1 } const hidden = 2; }
import first = Values.a;
import second = Values.I;
import third = Values.hidden;
export { first, second, third };`;

		expect(meaningsOf(code)).toEqual([
			"first: value",
			"second: unknown",
			"third: unknown",
		]);
	});

	it("says whether anything in a namespace is a value", () => {
		const code = `export namespace Empty {}
export namespace Values { export const a = 1; }
export namespace Types { export interface A {} type B = string; }
export namespace Hidden { let local = 1; }
export namespace Outer { export namespace Inner { interface I {} } }
export namespace Deep { namespace Inner { function f() {} } }
export namespace Aliased { import first = Values.a; }
export namespace Reexported { export import first = Values.a; }
export namespace Constant { const enum Flag { On } }
export namespace Twice { type A = 1; }
export namespace Twice { export const b = 2; }`;

		expect(meaningsOf(code)).toEqual([
			"Empty: neither namespace",
			"Values: value namespace",
			"Types: neither namespace",
			"Hidden: value namespace",
			"Outer: neither namespace",
			"Deep: value namespace",
			"Aliased: neither namespace",
			"Reexported: value namespace",
			"Constant: value namespace",
			"Twice: value namespace",
		]);
	});

	it("has no value type for a namespace of types alone", () => {
		const listed = typeExportsOf(
			buffersOf(`export namespace Values { export const a = 1; }
export namespace Types { export interface A {} }`).types,
		);

		expect(listed[0].valueTypeId).not.toBe(0);
		expect(listed[1].valueTypeId).toBe(0);
		expect(listed[1].typeId).not.toBe(0);
	});

	it("follows the names a namespace exports by a list", () => {
		const code = `const outside = 1;
type Outside = 1;
export namespace OfValue { export { outside }; }
export namespace OfType { export { Outside }; }
export namespace Nearest { type outside = 1; export { outside }; }
export namespace Mixed { const a = 1; type T = 1; export { T }; }
export namespace Renamed { function f() {} export { f as g }; }
export namespace Missing { export { nothing }; }
export namespace Inner { namespace Types { export type T = 1; } export { Types }; }
export namespace Deep { export namespace Deeper { export { Outside, outside }; } }
export namespace Both { class C {} interface C { x: 1 } export { C }; }`;

		expect(meaningsOf(code)).toEqual([
			"OfValue: value namespace",
			"OfType: neither namespace",

			// The nearest block that declares the name says.
			"Nearest: neither namespace",

			// A value that is not exported makes the namespace one all the same.
			"Mixed: value namespace",
			"Renamed: value namespace",

			// A name nothing declares may be a value.
			"Missing: value namespace",
			"Inner: neither namespace",
			"Deep: value namespace",
			"Both: value namespace",
		]);
	});

	it("claims nothing for a namespace whose declarations do not say", () => {
		const code = `export declare namespace Bodiless;`;

		expect(meaningsOf(code)).toEqual(["Bodiless: unknown"]);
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
			"helper: value namespace",
			"Widget: both namespace",
			"Color: both namespace",
			"Shape: both namespace",
		]);
		expect(
			meaningsOf(`export interface Shape {}
export namespace Shape { export type Unit = 1; }`),
		).toEqual(["Shape: type namespace"]);

		// A value and a type besides, and one declaration that exports.
		expect(
			meaningsOf(`interface Tracker { a: 1 }
declare namespace Tracker { type T = 1; }
export declare const Tracker: { b: 2 };`),
		).toEqual(["Tracker: unknown"]);
	});

	it("means what its exported declarations make it, where one is a value and another a type", () => {
		const code = `type Local = { a: number };
export const Local = { a: 1 };
export interface Both { a: number }
export const Both = { a: 1 };
const Listed = 1;
type Listed = string;
export { Listed, Listed as Again };
export type First = number;
export const First = 2;
export const Second = 2;
export type Second = number;
function made() {}
interface made { m: 1 }
export { made as renamed };
export interface OnlyType { t: 1 }
const OnlyType = 1;`;
		const listed = typeExportsOf(buffersOf(code).types);

		expect(meaningsOf(code)).toEqual([
			"Local: value",
			"Both: both",
			"Listed: both",
			"Again: both",
			"First: both",
			"Second: both",
			"renamed: both",
			"OnlyType: type",
		]);

		// What is not exported has no type here either.
		expect(listed[0].valueTypeId).not.toBe(0);
		expect(listed[0].typeId).toBe(0);
		expect(listed[4].valueTypeId).not.toBe(0);
		expect(listed[4].typeId).not.toBe(0);
		expect(listed[5].valueTypeId).not.toBe(0);
		expect(listed[5].typeId).not.toBe(0);
		expect(listed[7].valueTypeId).toBe(0);
		expect(listed[7].typeId).not.toBe(0);
	});

	it("exports a default function or class as that declaration alone", () => {
		expect(
			meaningsOf(`interface main { m: 1 }
export default function main() {}`),
		).toEqual(["default: value"]);
		expect(
			meaningsOf(`const main = 1;
type main = string;
export default main;`),
		).toEqual(["default: both"]);
	});

	it("adds nothing to a name that is already whole", () => {
		const code = `export class Widget {}
export { Widget };
export const value = 1;
export { value, value as other };
export type Both = string;
export const Both = 1;
export { Both };`;

		expect(meaningsOf(code)).toEqual([
			"Widget: both",
			"value: value",
			"other: value",
			"Both: both",
		]);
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
			"default",
			"old",
			"value",
			"Shape",
			"Widget",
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
			"everything: value namespace",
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

	it("lists the names in the order the checker binds them", () => {
		// A function declaration first, exported where it is declared;
		// one a list names later is listed where the list is.
		expect(
			typeExportsOf(
				buffersOf(`export const a = 1;
export function f() {}
const z = 2; function late() {}
export { z, late };
export default function d() {}
export function over(x: string): void;
export function over(x: number): void;
export function over(x: unknown) {}
export class C {}
export const [p, { q, r: [s] }, ...rest] = [1, { q: 2, r: [3] }, 4];
export declare function g(): void;`).types,
			).map(entry => entry.name),
		).toEqual([
			"f",
			"default",
			"over",
			"g",
			"a",
			"z",
			"late",
			"C",
			"p",
			"q",
			"s",
			"rest",
		]);
	});

	/**
	 * The names of the object \`export * as whole\` makes of a module.
	 * @param module The module's source text.
	 * @returns The names \`getPropertyNames()\` lists, or \`null\`.
	 */
	function wholeOf(module: string): string[] | null {
		const code = `export * as whole from "./other.js";`;
		const { parsed, types } = buffersOf(code, {
			"./other.js": buffersOf(module).types,
		});
		const queries = new Types(types, parsed);

		return queries.propertyNamesById(
			typeExportsOf(types).find(entry => entry.name === "whole")!
				.valueTypeId,
		);
	}

	it("makes a module an object of every value it exports", () => {
		// A value whose type is not known is a member all the same.
		expect(
			wholeOf(`declare function anyOf(): any;
export const a = 1; export let w; export function f() {}
export const deep = anyOf().x.y; export interface I {} export type T = 1;
export enum E { A } export declare namespace OnlyTypes { type X = 1 }
export const [p, q] = [1, 2];`),
		).toEqual(["f", "a", "w", "deep", "E", "p", "q"]);
	});

	it("leaves a name exported as a type alone out of the object", () => {
		expect(
			wholeOf(
				"export const a = 1; class D {} enum E { x }\nexport type { D }; export { type E as T, E };",
			),
		).toEqual(["a", "E"]);

		// A name imported as a type alone is exported as one.
		expect(
			wholeOf(
				'import type { K } from "./far.js"; export { K }; export const a = 1;',
			),
		).toEqual(["a"]);

		// No record says which name it is, so the names are not all known.
		expect(
			wholeOf(
				'import K = require("./far.js"); export { K }; export const a = 1;',
			),
		).toBeNull();
	});

	it("says which names are exported as a type alone", () => {
		const { types } = buffersOf(
			"class D {} const v = 1; interface I {}\nexport type { D, I }; export { v, D as Made };",
		);

		expect(
			typeExportsOf(types).map(entry => [
				entry.name,
				entry.isValue,
				entry.isTypeOnly,
			]),
		).toEqual([
			["D", true, true],
			["I", false, true],
			["v", true, false],
			["Made", true, false],
		]);

		// It is passed on by a file that exports the name again.
		const again = buffersOf(
			'export { D as E, v } from "./other.js"; export * from "./other.js";',
			{ "./other.js": types },
		);

		expect(
			typeExportsOf(again.types).map(entry => [
				entry.name,
				entry.isTypeOnly,
			]),
		).toEqual([
			["E", true],
			["v", false],
			["D", true],
			["I", true],
			["Made", false],
		]);
	});

	it("does not list a module whose exports are not all known", () => {
		// What is assigned, what another file exports, and an alias.
		expect(wholeOf(`const api = { join() {} }; export = api;`)).toBeNull();
		expect(wholeOf(`export = { a: 1 };`)).toBeNull();
		expect(
			wholeOf(`export const a = 1; export * from "nowhere";`),
		).toBeNull();
		expect(
			wholeOf(`export const a = 1; export { x } from "nowhere";`),
		).toBeNull();
		expect(
			wholeOf(`export enum E { A } export import Alias = E;`),
		).toBeNull();
	});

	it("refuses a buffer that is no type buffer", () => {
		expect(() => typeExportsOf(new ArrayBuffer(64))).toThrow(TypeError);
		expect(() => typeStarExportsOf(new ArrayBuffer(64))).toThrow(TypeError);
	});
});

describe("where an exported name comes from", () => {
	const reexporting = `import { value as local, Shape } from "./other.js";
import main from "./other.js";
import * as whole from "./other.js";
const own = 1;
export { local as renamed, Shape, main, whole, own };
export { value as again, "quoted name" as quoted, own as "spaced out" } from "./other.js";
export * as everything from "./other.js";
export * as "whole thing" from "./other.js";
export * from "./other.js";
export * from "pkg";`;

	/**
	 * Each export's name and where it comes from.
	 * @param types The type buffer.
	 * @returns One `name < specifier#name` for each export with a source,
	 *      and the bare name for one the file declares.
	 */
	function sourcesOf(types: ArrayBuffer): string[] {
		return typeExportsOf(types).map(entry =>
			entry.source === null
				? entry.name
				: `${entry.name} < ${entry.source.specifier}#${entry.source.name}`,
		);
	}

	it("is listed whether or not the other file's buffer is given", () => {
		const { types } = buffersOf(reexporting);

		expect(sourcesOf(types)).toEqual([
			"renamed < ./other.js#value",
			"Shape < ./other.js#Shape",
			"main < ./other.js#default",
			"whole < ./other.js#*",
			"own",
			"again < ./other.js#value",
			"quoted < ./other.js#quoted name",
			"spaced out < ./other.js#own",
			"everything < ./other.js#*",
			"whole thing < ./other.js#*",
		]);
		expect(typeStarExportsOf(types)).toEqual(["./other.js", "pkg"]);
		expect(meaningsOf(reexporting)).toEqual([
			"renamed: unknown",
			"Shape: unknown",
			"main: unknown",
			"whole: value namespace",
			"own: value",
			"again: unknown",
			"quoted: unknown",
			"spaced out: unknown",
			"everything: value namespace",
			"whole thing: value namespace",
		]);
	});

	it("keeps the first export of a name another file is asked for too", () => {
		expect(
			sourcesOf(
				buffersOf(`export const a = 1;
export { a } from "./other.js";
export * as a from "./other.js";`).types,
			),
		).toEqual(["a"]);
	});

	it("is kept beside what the other file's buffer says of the name", () => {
		const other = buffersOf(`export const value = "a";
export interface Shape { area(): number }
export default function main() {}
export * from "./deeper.js";`).types;
		const { types } = buffersOf(reexporting, { "./other.js": other });

		expect(sourcesOf(types)).toEqual([
			"renamed < ./other.js#value",
			"Shape < ./other.js#Shape",
			"main < ./other.js#default",
			"whole < ./other.js#*",
			"own",
			"again < ./other.js#value",
			"quoted < ./other.js#quoted name",
			"spaced out < ./other.js#own",
			"everything < ./other.js#*",
			"whole thing < ./other.js#*",
			"value < ./other.js#value",
		]);
		expect(meaningsOf(reexporting, { "./other.js": other })).toEqual([
			"renamed: value",
			"Shape: type",
			"main: value",
			"whole: value namespace",
			"own: value",
			"again: value",
			"quoted: unknown",
			"spaced out: unknown",
			"everything: value namespace",
			"whole thing: value namespace",
			"value: value",
		]);

		// The other file has names of its own that it could not list.
		expect(typeStarExportsOf(types)).toEqual(["pkg", "./other.js"]);
		expect(typeStarExportsOf(other)).toEqual(["./deeper.js"]);
	});

	it("lists no star for a file whose every name is listed", () => {
		const other = buffersOf(`export const value = 1;`).types;
		const { types } = buffersOf(`export * from "./other.js";`, {
			"./other.js": other,
		});

		expect(sourcesOf(types)).toEqual(["value < ./other.js#value"]);
		expect(typeStarExportsOf(types)).toEqual([]);
	});
});

describe("following a name to the file that declares it", () => {
	const files: Record<string, string> = {
		"/src/index.ts": `export { value as renamed, Shape } from "./middle.js";
export * from "./star.js";
export * as everything from "./leaf.js";
export { missing } from "./nowhere.js";
export { looped } from "./loop.js";
export * from "./gone.js";`,
		"/src/middle.ts": `import { value, Shape } from "./leaf.js";
export { value, Shape };`,
		"/src/star.ts": `export * from "./leaf.js";
export const own = 1;`,
		"/src/leaf.ts": `/** @deprecated */
export const value = "a";
export interface Shape { area(): number }
export class Widget {}
export default function main() {}`,
		"/src/loop.ts": `export { looped } from "./index.js";`,
	};

	/** The buffer of each file, each walked with no other file's buffer. */
	const buffers = new Map(
		Object.keys(files).map(path => [path, buffersOf(files[path]).types]),
	);

	/** The specifiers `load` was asked for, with the file that wrote each. */
	let asked: string[] = [];

	/**
	 * Finds the file a specifier names, as a host would.
	 * @param specifier The specifier.
	 * @param importer The path of the file that writes it.
	 * @returns The file, or `null` for one with no buffer.
	 */
	function load(
		specifier: string,
		importer: string | null,
	): TypeExportFile<string> | null {
		const id = `/src/${specifier.slice(2).replace(/\.js$/u, ".ts")}`;
		const types = buffers.get(id);

		asked.push(`${importer} > ${specifier}`);

		return types === undefined ? null : { id, types };
	}

	/**
	 * Follows a name the entry file exports.
	 * @param name The name.
	 * @returns The file it led to, its name there, and what it means.
	 */
	function follow(name: string): string | null {
		asked = [];

		const found = resolveTypeExport(load, "./index.js", name, "/app.ts");

		if (found === null) {
			return null;
		}

		let meaning = "unknown";

		if (found.export.isNamespace) {
			meaning = "namespace";
		} else if (found.export.isValue) {
			meaning = found.export.isType ? "both" : "value";
		} else if (found.export.isType) {
			meaning = "type";
		}

		return `${found.id}#${found.name}: ${meaning}`;
	}

	it("goes through an import exported again", () => {
		expect(follow("renamed")).toBe("/src/leaf.ts#value: value");
		expect(asked).toEqual([
			"/app.ts > ./index.js",
			"/src/index.ts > ./middle.js",
			"/src/middle.ts > ./leaf.js",
		]);
		expect(follow("Shape")).toBe("/src/leaf.ts#Shape: type");
	});

	it("answers with what the declaring file's buffer says", () => {
		const found = resolveTypeExport(load, "./index.js", "renamed")!;
		const queries = new Types(
			buffers.get(found.id)!,
			buffersOf(files[found.id]).parsed,
		);

		expect(found.export.isDeprecated).toBe(true);
		expect(found.export.source).toBeNull();
		expect(queries.typeToStringById(found.export.valueTypeId)).toBe('"a"');
	});

	it("goes through export star", () => {
		expect(follow("Widget")).toBe("/src/leaf.ts#Widget: both");
		expect(follow("own")).toBe("/src/star.ts#own: value");

		// A default export is not one a star passes on.
		expect(follow("default")).toBeNull();
	});

	it("stops at a module taken whole, and at a file with no buffer", () => {
		expect(follow("everything")).toBe(
			"/src/index.ts#everything: namespace",
		);
		expect(follow("missing")).toBe("/src/index.ts#missing: unknown");
		expect(
			resolveTypeExport(load, "./index.js", "missing")!.export.source,
		).toEqual({ specifier: "./nowhere.js", name: "missing" });
	});

	it("answers null for a name nothing exports, a cycle, and a file with no buffer", () => {
		expect(follow("absent")).toBeNull();
		// As far as the cycle goes before it comes round.
		expect(follow("looped")).toBe("/src/loop.ts#looped: unknown");
		expect(resolveTypeExport(load, "./nowhere.js", "value")).toBeNull();
	});
});

describe("where an import comes from", () => {
	const leaf = `export const value = "a";
export interface Shape { area(): number }
export default function main() {}`;
	const code = `import main, { value, Shape as Form, "quoted-name" as quoted } from "./leaf.js";
import * as everything from './leaf.js';
import type { Shape } from "./leaf.js";
import "./side-effect.js";
import escaped from "./with\\u0041.js";
value; Form; everything;`;
	const buffers = buffersOf(code);
	const queries = new Types(buffers.types, buffers.parsed);

	/**
	 * A reference to the first node of a type whose text is given.
	 * @param type The node's type.
	 * @param text The node's text.
	 * @returns The reference.
	 */
	function at(
		type: string,
		text: string,
	): { type: string; start: number; end: number } {
		const start = code.indexOf(text);

		return { type, start, end: start + text.length };
	}

	it("answers for the name an import declares, and for its specifier", () => {
		expect(queries.getImportSource(at("Identifier", "value"))).toEqual({
			specifier: "./leaf.js",
			name: "value",
		});
		expect(
			queries.getImportSource(at("ImportSpecifier", "Shape as Form")),
		).toEqual({ specifier: "./leaf.js", name: "Shape" });
		expect(queries.getImportSource(at("Identifier", "Form"))).toEqual({
			specifier: "./leaf.js",
			name: "Shape",
		});

		// A name written as a string is the string.
		const quoted = code.indexOf("as quoted") + 3;

		expect(
			queries.getImportSource({
				type: "Identifier",
				start: quoted,
				end: quoted + 6,
			}),
		).toEqual({ specifier: "./leaf.js", name: "quoted-name" });
	});

	it("names a default import and a module taken whole", () => {
		expect(
			queries.getImportSource(at("ImportDefaultSpecifier", "main")),
		).toEqual({ specifier: "./leaf.js", name: "default" });
		expect(
			queries.getImportSource(
				at("ImportNamespaceSpecifier", "* as everything"),
			),
		).toEqual({ specifier: "./leaf.js", name: "*" });
		expect(queries.getImportSource(at("Identifier", "everything"))).toEqual(
			{ specifier: "./leaf.js", name: "*" },
		);
	});

	it("is what resolveTypeExport() takes", () => {
		const types = buffersOf(leaf).types;
		const source = queries.getImportSource(at("Identifier", "Form"))!;
		const found = resolveTypeExport(
			specifier =>
				specifier === "./leaf.js" ? { id: "/leaf.ts", types } : null,
			source.specifier,
			source.name,
			"/main.ts",
		);

		expect(found?.id).toBe("/leaf.ts");
		expect(found?.name).toBe("Shape");
		expect(found?.export.isType).toBe(true);
		expect(found?.export.isValue).toBe(false);
	});

	it("answers by node index as it does by position", () => {
		const reference = at("Identifier", "value");
		let node = 0;

		for (let index = 1; node === 0; index++) {
			if (
				queries.getImportSource(index) !== null &&
				queries.getImportSource(index)?.name === "value"
			) {
				node = index;
			}
		}

		expect(queries.getImportSource(node)).toEqual(
			queries.getImportSource(reference),
		);
	});

	it("answers null for anything that is no import's name", () => {
		const use = code.lastIndexOf("value;");

		// A use of the name is a reference, for the scope analysis to resolve.
		expect(
			queries.getImportSource({
				type: "Identifier",
				start: use,
				end: use + 5,
			}),
		).toBeNull();
		expect(
			queries.getImportSource(at("Literal", '"./leaf.js"')),
		).toBeNull();
		expect(queries.getImportSource(1)).toBeNull();

		// A specifier with an escape in it is the parser's to decode.
		expect(queries.getImportSource(at("Identifier", "escaped"))).toBeNull();
	});
});

describe("what a property is known by", () => {
	it("is one number for every read of one property", () => {
		const code = `interface Point { x: number; y: number }
class Base { shared = 1; }
class Derived extends Base { own = 2; }
declare const first: Point;
declare const second: Point;
declare const derived: Derived;
declare const base: Base;
declare const text: string;
first; second; derived; base; text;`;
		const { parsed, types } = buffersOf(code);
		const queries = new Types(types, parsed);

		/**
		 * The ID of a property of the type a name read at the end has.
		 * @param name The name.
		 * @param property The property's name.
		 * @returns The property's ID.
		 */
		const id = (name: string, property: string): number => {
			const start = code.lastIndexOf(`${name};`);

			return queries.getPropertyId(
				{ type: "Identifier", start, end: start + name.length },
				property,
			);
		};

		expect(id("first", "x")).toBe(id("second", "x"));
		expect(id("first", "x")).not.toBe(id("first", "y"));
		expect(id("derived", "shared")).toBe(id("base", "shared"));
		expect(id("derived", "own")).not.toBe(id("derived", "shared"));
		expect(id("first", "x")).toBeGreaterThanOrEqual(0);
		expect(id("text", "length")).toBeGreaterThanOrEqual(0);
		expect(id("first", "missing")).toBe(-1);
		expect(queries.propertyIdById(0, "x")).toBe(-1);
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

	it("says where a name comes from, and what a namespace is", () => {
		const { parsed, scope, types } =
			buffersOf(`import { far } from "./far.js";
export { far };
export namespace Values { export const a = 1; }
export * from "./all.js";`);

		expect(
			toTypeTree(types, parsed, scope).exports.map(entry => [
				entry.name,
				entry.meaning.join(),
				entry.from,
			]),
		).toEqual([
			["far", "", { specifier: "./far.js", name: "far" }],
			["Values", "value,namespace", null],
			["*", "", { specifier: "./all.js", name: null }],
		]);
	});
});
