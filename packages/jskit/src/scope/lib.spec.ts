/**
 * @fileoverview Unit tests for `lib` resolution.
 */

import { describe, expect, it } from "vitest";
import { DEFAULT_LIB, resolveLib } from "./lib.js";
import { LIB_TABLE } from "./lib-tables.js";

/**
 * A global's characteristics in a resolved list.
 * @param lib The `lib` names.
 * @param name The global's name.
 * @returns Its characteristics, or `undefined` when the list lacks it.
 */
function characteristicsOf(lib: string[], name: string): number | undefined {
	const resolved = resolveLib(lib);
	const index = resolved.names.indexOf(name);

	return index === -1 ? undefined : resolved.characteristics[index];
}

describe("the lib tables", () => {
	it("are sorted by name, one entry per name", () => {
		const names = LIB_TABLE.map(entry => entry.split(" ")[0]);

		expect(names).toEqual([...new Set(names)].sort());
	});

	it("reference only names they define", () => {
		const names = new Set(LIB_TABLE.map(entry => entry.split(" ")[0]));

		for (const entry of LIB_TABLE) {
			for (const token of entry.split(" ").slice(1)) {
				if (token.startsWith("@")) {
					expect(names).toContain(token.slice(1));
				} else {
					expect(token).toMatch(/^[1-7][$\w]+$/u);
				}
			}
		}
	});
});

describe("resolveLib()", () => {
	it("defaults to esnext", () => {
		expect(DEFAULT_LIB).toEqual(["esnext"]);
	});

	it("puts what a lib pulls in before its own globals", () => {
		const { names } = resolveLib(["es2015.promise"]);

		expect(names).toEqual(["PromiseConstructor", "Promise"]);

		const es5 = resolveLib(["es5"]).names;
		const es2015 = resolveLib(["es2015"]).names;

		expect(es2015.slice(0, es5.length)).toEqual(es5);
	});

	it("unions a name's characteristics across libs", () => {
		// `interface Promise<T>` in es5, `declare var Promise` in es2015.promise.
		expect(characteristicsOf(["es5"], "Promise")).toBe(2);
		expect(characteristicsOf(["es2015.promise"], "Promise")).toBe(5);
		expect(characteristicsOf(["es5", "es2015.promise"], "Promise")).toBe(7);
	});

	it("classifies each kind of declaration", () => {
		expect(characteristicsOf(["es5"], "NaN")).toBe(5); // declare var
		expect(characteristicsOf(["es5"], "parseInt")).toBe(1); // function
		expect(characteristicsOf(["es5"], "PropertyKey")).toBe(2); // type
		expect(characteristicsOf(["es5"], "Intl")).toBe(3); // namespace
		expect(characteristicsOf(["es5"], "Object")).toBe(7);
	});

	it("reads only the declare global block of a module lib", () => {
		const names = resolveLib(["esnext.iterator"]).names;

		expect(names).toContain("IteratorObject");
		expect(characteristicsOf(["esnext.iterator"], "Iterator")).toBe(7);
		expect(names).not.toContain("IteratorObjectConstructor");
	});

	it("follows an alias to the file it names", () => {
		expect(resolveLib(["es6"]).names).toEqual(resolveLib(["es2015"]).names);
	});

	it("visits a lib once however often it is reached", () => {
		const { names } = resolveLib(["es2015", "es5", "es2015"]);

		expect(new Set(names).size).toBe(names.length);
	});

	it("returns the same object for the same list", () => {
		expect(resolveLib(["es5", "dom"])).toBe(resolveLib(["ES5", "Dom"]));
	});

	it("resolves an empty list to nothing", () => {
		expect(resolveLib([]).names).toEqual([]);
	});

	it("throws on an unknown name", () => {
		expect(() => resolveLib(["es2015", "nope"])).toThrow(
			new TypeError('Unknown lib "nope".'),
		);
	});
});
