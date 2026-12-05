/**
 * @fileoverview A member under a well-known symbol read off a class
 * that extends a class of the standard library,
 * `Sub[Symbol.hasInstance]` for a `class Sub extends Error`: what the
 * library's constructor declares, and what `Function` does where it
 * declares none.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	Types,
	type InferTypesOptions,
} from "../../src/index.js";

/**
 * The type of every expression statement of a program.
 * @param code The program's text.
 * @param options How the types are inferred.
 * @returns Each statement's type, as the queries print it.
 */
function statements(code: string, options: InferTypesOptions = {}): string[] {
	const sourceType = /^(?:import|export)\b/mu.test(code)
		? "module"
		: "script";
	const parsed = parse(code, { source: true, sourceType });
	const types = inferTypes(parsed, analyze(parsed, { sourceType }), options);
	const queries = new Types(types, parsed);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
		}
	}

	return found;
}

describe("a name read off a class that extends a library class", () => {
	it("is what the library's constructor declares", () => {
		expect(
			statements(`class Arr extends Array<number> { own = 1; static mine = 2 }
class P extends Promise<number> {}
class D extends Date {}
class O extends Object {}
class U extends Uint8Array {}
class R extends RegExp {}
Arr.isArray; Arr.of; Arr.mine; Arr.isArray(1); Arr.of(1, 2);
P.resolve(1); D.now; D.now(); D.parse; O.keys({}); U.BYTES_PER_ELEMENT; R.lastMatch;`),
		).toEqual([
			"(any) => boolean",
			"(T[]) => T[]",
			"number",
			"boolean",
			"number[]",
			"Promise<number>",
			"() => number",
			"number",
			"(string) => number",
			"string[]",
			"number",
			"string",
		]);
	});

	it("is the same as it is off the library's class", () => {
		const read = statements(`class Arr extends Array<number> {}
class M extends Map<string, number> {}
class P extends Promise<number> {}
Arr.from; Array.from; M.groupBy; Map.groupBy; P.all; Promise.all; P.resolve; Promise.resolve;`);

		for (let i = 0; i < read.length; i += 2) {
			expect(read[i]).not.toBe("unknown");
			expect(read[i]).toBe(read[i + 1]);
		}
	});

	it("is the class's own where it declares the name", () => {
		expect(
			statements(`class Arr extends Array<number> { static from(): 1 { return 1; } static isArray = 5 }
Arr.from; Arr.isArray; Arr.of;`),
		).toEqual(["() => 1", "number", "(T[]) => T[]"]);
	});

	it("is found through a class of the file in between", () => {
		expect(
			statements(`class A extends Array<string> { static a = 1 }
class B extends A { static b = 2 }
B.of; B.a; B.b; B.isArray(1);`),
		).toEqual(["(T[]) => T[]", "number", "number", "boolean"]);
	});

	it("is what a script adds to the library's constructor", () => {
		const parsed = parse(
			"interface ArrayConstructor { extra(): 7 }\ninterface Array<T> { last(): T }",
			{ source: true },
		);
		const globals = [inferTypes(parsed, analyze(parsed))];

		expect(
			statements(
				"export {};\nclass Arr extends Array<number> {}\nArr.extra(); Array.extra(); Arr.isArray(1);",
				{ globals },
			),
		).toEqual(["7", "7", "boolean"]);
	});

	it("is not known for a name of Function's, a member no one declares, or without the library", () => {
		expect(
			statements(`class Arr extends Array<number> {}
class Plain {}
class Sub extends Plain {}
Arr.prototype; Arr.name; Arr.nothing; Plain.name; Sub.prototype;`),
		).toEqual(["Arr", "unknown", "unknown", "string", "Sub"]);
		expect(
			statements(
				"class Arr extends Array<number> {}\nArr.isArray; Arr.of;",
				{ lib: false },
			),
		).toEqual(["unknown", "unknown"]);
	});
});

describe("a symbol read off a class that extends a library class", () => {
	it("is what the library's constructor declares", () => {
		expect(
			statements(`class Arr extends Array<number> {}
class P extends Promise<number> {}
class M extends Map<string, number> {}
class S extends Set<number> {}
class R extends RegExp {}
class G<T> extends Array<T> {}
Arr[Symbol.species]; P[Symbol.species]; M[Symbol.species]; S[Symbol.species]; R[Symbol.species]; G[Symbol.species];`),
		).toEqual([
			"ArrayConstructor",
			"PromiseConstructor",
			"MapConstructor",
			"SetConstructor",
			"RegExpConstructor",
			"ArrayConstructor",
		]);
	});

	it("is what Function declares where the constructor declares none", () => {
		expect(
			statements(`class Sub extends Error {}
class Deep extends Sub {}
class E2 extends TypeError {}
class Arr extends Array<number> {}
class D extends Date {}
class O extends Object {}
class F extends Function {}
Sub[Symbol.hasInstance]; Deep[Symbol.hasInstance]; E2[Symbol.hasInstance]; Arr[Symbol.hasInstance]; D[Symbol.hasInstance]; O[Symbol.hasInstance]; F[Symbol.hasInstance];`),
		).toEqual(new Array(7).fill("(any) => boolean"));
	});

	it("is the class's own member first", () => {
		expect(
			statements(`class Own extends Array<number> { static [Symbol.hasInstance](v: unknown) { return true; } }
class Under extends Own {}
Own[Symbol.hasInstance]; Own[Symbol.species]; Under[Symbol.hasInstance]; Under[Symbol.species];`),
		).toEqual([
			"(unknown) => boolean",
			"ArrayConstructor",
			"(unknown) => boolean",
			"ArrayConstructor",
		]);
	});

	it("is not claimed for a symbol neither declares", () => {
		expect(
			statements(`class D extends Date {}
class U8 extends Uint8Array {}
class St extends String {}
D[Symbol.species]; U8[Symbol.species]; St[Symbol.iterator];`),
		).toEqual(["unknown", "unknown", "unknown"]);
	});

	it("is not claimed where the file adds to the constructor", () => {
		expect(
			statements(`interface ErrorConstructor { [Symbol.hasInstance]: 1 }
class Sub extends Error {}
Sub[Symbol.hasInstance];`),
		).toEqual(["unknown"]);
		expect(
			statements(`interface Function { [Symbol.species]: 2 }
class A extends Date {}
A[Symbol.species]; A[Symbol.hasInstance];`),
		).toEqual(["unknown", "unknown"]);
	});

	it("is not claimed where a global adds to the constructor", () => {
		const added = parse(
			"interface ErrorConstructor { [Symbol.hasInstance]: 1 }",
			{ source: true },
		);
		const globals = [inferTypes(added, analyze(added))];

		expect(
			statements(
				`class Sub extends Error {}\nclass Arr extends Array<number> {}\nSub[Symbol.hasInstance]; Arr[Symbol.species];`,
				{ globals },
			),
		).toEqual(["unknown", "ArrayConstructor"]);
	});

	it("is not read off the library for a name the file declares", () => {
		expect(
			statements(`export {};
class Error { static [Symbol.hasInstance] = 1 as const }
class Sub extends Error {}
declare const Map: { new (): { a: 1 } };
class M extends Map {}
declare const Promise: { new (): Promise<1>; [Symbol.species]: 7 };
class P extends Promise {}
Sub[Symbol.hasInstance]; M[Symbol.species]; M[Symbol.hasInstance]; P[Symbol.species];`),
		).toEqual(["1", "unknown", "unknown", "unknown"]);
	});

	it("is not read where the library is not", () => {
		expect(
			statements(
				`class Sub extends Error {}\nclass Arr extends Array<number> {}\nSub[Symbol.hasInstance]; Arr[Symbol.species];`,
				{ lib: false },
			),
		).toEqual(["unknown", "unknown"]);
	});

	it("is not read under a symbol the file made", () => {
		expect(
			statements(`const made = Symbol();
class Arr extends Array<number> {}
Arr[made];`),
		).toEqual(["unknown"]);
	});
});
