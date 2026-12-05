/**
 * @fileoverview The names of a namespace read as a value,
 * `namespace N { export const a = 1; export function f() {} }`: what
 * its blocks export that is a value, the functions of each block first.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";

/**
 * The property names of every expression statement of a program.
 * @param code The program's text.
 * @param globals The text of each script whose globals the program
 *      reads.
 * @returns For each statement, its names.
 */
function names(code: string, globals: string[] = []): (string[] | null)[] {
	const others = globals.map(text => {
		const parsed = parse(text, { source: true });

		return inferTypes(parsed, analyze(parsed, { sourceType: "script" }));
	});
	const sourceType = /^(?:import|export)\b/mu.test(code)
		? "module"
		: "script";
	const parsed = parse(code, { source: true, sourceType });
	const types = inferTypes(parsed, analyze(parsed, { sourceType }), {
		globals: others,
	});
	const queries = new Types(types, parsed, { globals: others });
	const found: (string[] | null)[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.getPropertyNames(statement.expression));
		}
	}

	return found;
}

describe("the names of a namespace", () => {
	it("lists the functions of a block before the rest", () => {
		expect(
			names(`namespace N {
	export const a = 1;
	export function f() {}
	export class C {}
	export enum E { X }
	export function g() {}
	export let b = 2, c = 3;
}
N;`),
		).toEqual([["f", "g", "a", "C", "E", "b", "c"]]);
	});

	it("lists block by block, a name where it is first bound", () => {
		expect(
			names(`namespace M { export const a = 1; export function g(): void; export function g() {} }
namespace M { export const b = 2; export function h() {} }
M;`),
		).toEqual([["g", "a", "h", "b"]]);
	});

	it("leaves out what a block does not export", () => {
		expect(
			names(`namespace A {
	export abstract class Ab {}
	export declare const dc: 1;
	export declare function df(): void;
	const hidden = 1;
	function hf() {}
	class Own {}
}
A;`),
		).toEqual([["df", "Ab", "dc"]]);
	});

	it("leaves out a type, and a namespace that holds only types", () => {
		expect(
			names(`namespace T {
	export interface I {}
	export type U = 1;
	export namespace Types { export interface J {} export namespace Deep { export type V = 1 } }
	export namespace Values { export namespace Deep { export const v = 1 } }
	export const enum CE { X }
	;
}
T;`),
		).toEqual([["Values", "CE"]]);
	});

	it("lists everything an ambient block declares", () => {
		expect(
			names(`declare namespace B {
	const a: 1;
	function f(): void;
	class C {}
	interface I {}
	namespace In { const z: 1 }
	let x: 1, y: 2;
	export const e: 1;
}
B;`),
		).toEqual([["f", "a", "C", "In", "x", "y", "e"]]);
	});

	it("lists a namespace inside another", () => {
		expect(
			names(`export namespace Outer {
	export namespace Mid { export const m = 1; export function mf() {} }
	namespace Own { export const o = 1 }
}
Outer; Outer.Mid;`),
		).toEqual([["Mid"], ["mf", "m"]]);
	});

	it("lists a namespace beside an interface of its name", () => {
		expect(
			names(`namespace W { export const w = 1 }
interface W { q: 1 }
W;`),
		).toEqual([["w"]]);
	});

	it("lists one that exports nothing as empty", () => {
		expect(names(`namespace E { const own = 1; own; }\nE;`)).toEqual([[]]);
	});

	it("has no list where the names are bound some other way", () => {
		expect(
			names(`namespace P { export const { a, b } = { a: 1, b: 2 } }
P;
namespace L { const a = 1; export { a } }
L;
namespace I { export import y = P.a }
I;
namespace Q.R { export const deep = 1 }
Q;
namespace U { export const \\u0061b = 1 }
U;
namespace S { export namespace In { const a = 1; export { a } } }
S;`),
		).toEqual([null, null, null, null, null, null]);
	});

	it("has no list for a namespace that is one with something else", () => {
		expect(
			names(`function fn() {}
namespace fn { export const extra = 1 }
fn;
class K { static s = 1 }
namespace K { export const t = 1 }
K;
enum En { A }
namespace En { export const more = 1 }
En;`),
		).toEqual([null, null, null]);
	});

	it("has no list for a script's namespace the library declares too", () => {
		expect(
			names(`namespace Intl { export const mine = 1 }
Intl;
namespace Reflect { export namespace In { export const r = 1 } }
Reflect; Reflect.In;
namespace Mine { export const m = 1 }
Mine;`),
		).toEqual([null, null, null, ["m"]]);
	});

	it("lists a module's own namespace of the library's name", () => {
		expect(
			names(`export {};
namespace Intl { export const mine = 1 }
Intl;`),
		).toEqual([["mine"]]);
	});

	it("has no list for a script's namespace a global declares too", () => {
		expect(
			names(`namespace M { export const a = 1 }\nM;`, [
				`namespace M { export const b = 2 }`,
			]),
		).toEqual([null]);
	});

	it("lists what a file told to be no declaration file exports", () => {
		const listed = [
			`export namespace D { const a: 1; export const b: 2; }`,
			`declare namespace D { const a: 1; export const b: 2; }`,
			`export namespace D { export const b: 2; }`,
		].map(text => {
			const parsed = parse(`${text}\nexport default D;`, {
				source: true,
				sourceType: "module",
			});
			const types = inferTypes(
				parsed,
				analyze(parsed, { sourceType: "module" }),
			);
			const body = toAST(parsed).body as unknown as {
				declaration: never;
			}[];

			return new Types(types, parsed).getPropertyNames(
				body[1].declaration,
			);
		});

		expect(listed).toEqual([["b"], ["a", "b"], ["b"]]);
	});
});
