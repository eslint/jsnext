/**
 * @fileoverview Calls that take a function: the types a function written as
 * an argument takes for its parameters from the signature it is passed to,
 * and what the call returns once its own type parameters are read from the
 * arguments. Each program here is also graded against `ts.TypeChecker`
 * through `fixtures/conformance.json`.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";

/**
 * The type of every expression statement in a program, in source order.
 * @param code The source text.
 * @returns One entry for each statement: its own text, without its
 *      semicolon, then what `typeToString()` answers for the expression.
 */
function statements(code: string): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "module" }));
	const queries = new Types(types, parsed);
	const found: string[] = [];

	(function visit(value: unknown): void {
		if (value === null || typeof value !== "object") {
			return;
		}

		if (Array.isArray(value)) {
			value.forEach(visit);
			return;
		}

		const node = value as {
			type?: string;
			expression?: { start: number; end: number };
		};

		if (node.type === "ExpressionStatement" && node.expression) {
			const text = code.slice(node.expression.start, node.expression.end);

			found.push(
				`${text} => ${queries.typeToString(node.expression as never)}`,
			);
		}

		for (const key of Object.keys(node)) {
			visit((node as Record<string, unknown>)[key]);
		}
	})(toAST(parsed));

	return found;
}

describe("a function passed to a standard-library method", () => {
	it("takes its parameters' types from the method, and the call its type from what the function returns", () => {
		const code = `declare const a: string[]; declare const p: Promise<string>; declare const n: number[]; declare const m: Map<string, number>; declare const s: Set<number>;
a.map(x => x.length); a.map(x => x); a.map((x, i) => i); a.map(x => "k"); a.map(x => ({ v: x })); a.map(function (x) { return x.length; });
a.forEach(x => { x; }); a.some(x => x.length > 1); a.map(x => x.length).map(y => y + 1); a.flatMap(x => [x.length]); a.flatMap(x => x.length);
n.map(x => x * 2); n.map(x => x > 1); n.sort((x, y) => x - y); n.findIndex(x => x > 1);
m.forEach((v, k) => { v; k; }); s.forEach(v => { v; });
export {};`;

		expect(statements(code)).toEqual([
			"a.map(x => x.length) => number[]",
			"a.map(x => x) => string[]",
			"a.map((x, i) => i) => number[]",
			'a.map(x => "k") => string[]',
			"a.map(x => ({ v: x })) => { v: string }[]",
			"a.map(function (x) { return x.length; }) => number[]",
			"a.forEach(x => { x; }) => void",
			"x => string",
			"a.some(x => x.length > 1) => boolean",
			"a.map(x => x.length).map(y => y + 1) => number[]",
			"a.flatMap(x => [x.length]) => number[]",
			"a.flatMap(x => x.length) => number[]",
			"n.map(x => x * 2) => number[]",
			"n.map(x => x > 1) => boolean[]",
			"n.sort((x, y) => x - y) => number[]",
			"n.findIndex(x => x > 1) => number",
			"m.forEach((v, k) => { v; k; }) => void",
			"v => number",
			"k => string",
			"s.forEach(v => { v; }) => void",
			"v => number",
		]);
	});

	it("returns through a promise what it resolves to, one level of it", () => {
		const code = `declare const p: Promise<string>; declare const q: Promise<Promise<number>>;
p.then(v => v.length); p.then(v => v); p.then(v => 1); p.then(v => { v; }); p.then(v => null); p.catch(e => 1); p.finally(() => {});
p.then(v => v.length).then(w => w + 1); p.then(async v => v.length); p.then(v => q); p.then(v => [v]); p.then();
export {};`;

		expect(statements(code)).toEqual([
			"p.then(v => v.length) => Promise<number>",
			"p.then(v => v) => Promise<string>",
			"p.then(v => 1) => Promise<number>",
			"p.then(v => { v; }) => Promise<void>",
			"v => string",
			"p.then(v => null) => Promise<null>",
			"p.catch(e => 1) => Promise<string | number>",
			"p.finally(() => {}) => Promise<string>",
			"p.then(v => v.length).then(w => w + 1) => Promise<number>",
			"p.then(async v => v.length) => Promise<number>",
			"p.then(v => q) => Promise<Promise<number>>",
			"p.then(v => [v]) => Promise<string[]>",
			"p.then() => unknown",
		]);
	});
});

describe("a function passed to a generic function", () => {
	it("is typed after the arguments that say what the type parameters are", () => {
		const code = `declare const a: string[]; declare const n: number[];
declare function map<T, U>(list: T[], f: (x: T) => U): U[]; map(a, x => x.length); map(n, x => x); map([1, 2], x => x); map(a, (x): number => 1);
declare function call<T>(f: () => T): T; call(() => 1); call(() => a);
declare function pick<T>(v: T, f: (x: T) => void): T; pick(1, x => { x; }); pick("a", x => { x; }); pick(a, x => { x; });
declare function late<T>(f: (x: T) => void, v: T): void; late(x => { x; }, 1);
declare function written<T>(f: (x: T) => T): T; written<string>(x => x); written(x => x);
export {};`;

		expect(statements(code)).toEqual([
			"map(a, x => x.length) => number[]",
			"map(n, x => x) => number[]",
			"map([1, 2], x => x) => number[]",
			"map(a, (x): number => 1) => number[]",
			"call(() => 1) => number",
			"call(() => a) => string[]",
			"pick(1, x => { x; }) => number",
			"x => number",
			'pick("a", x => { x; }) => string',
			"x => string",
			"pick(a, x => { x; }) => string[]",
			"x => string[]",
			"late(x => { x; }, 1) => void",
			"x => number",
			"written<string>(x => x) => string",
			"written(x => x) => unknown",
		]);
	});
});

describe("a parameter of a function passed as an argument", () => {
	it("is given a type only where the signature says one for its position", () => {
		const code = `declare function opt(f?: (x: number, ...rest: string[]) => void): void; opt((x, y, z) => { x; y; z; });
declare function ann(f: (x: number, y: string) => void): void; ann((x: any, y) => { x; y; }); ann((x = 1) => { x; }); ann(({ }, y) => { y; }); ann((...r) => { r; });
declare function over(f: (x: number) => void): void; declare function over(f: (x: string) => void, k: 1): void; over(x => { x; });
declare function gen(f: <T>(x: T) => T): void; gen(x => x);
declare function th(f: (this: Date, x: number) => void): void; th(function (x) { x; });
declare function spread(...fs: ((x: number) => void)[]): void; spread(x => { x; });
declare function shadow(f: (x: number) => void): void; shadow(x => { x = 2; x; });
export {};`;

		expect(statements(code)).toEqual([
			"opt((x, y, z) => { x; y; z; }) => void",
			"x => number",
			"y => string",
			"z => string",
			"ann((x: any, y) => { x; y; }) => void",
			"x => any",
			"y => string",
			"ann((x = 1) => { x; }) => void",
			"x => unknown",
			"ann(({ }, y) => { y; }) => void",
			"y => string",
			"ann((...r) => { r; }) => void",
			"r => unknown",
			"over(x => { x; }) => void",
			"x => unknown",
			"gen(x => x) => void",
			"th(function (x) { x; }) => void",
			"x => number",
			"spread(x => { x; }) => void",
			"x => unknown",
			"shadow(x => { x = 2; x; }) => void",
			"x = 2 => 2",
			"x => number",
		]);
	});
});

describe("a type parameter that falls back to its default", () => {
	it("is left unknown when the default names a parameter of another declaration", () => {
		const code = `class P<T> { then<R = T>(f?: (v: T) => R): P<R> { return null!; } other<R extends T>(): R { return null!; } }
declare const p: P<string>; p.then(); p.other(); p.then(v => v.length);
declare function d<T, U = T[]>(v: T): U; d(1);
export {};`;

		expect(statements(code)).toEqual([
			"p.then() => unknown",
			"p.other() => unknown",
			"p.then(v => v.length) => P<number>",
			"d(1) => number[]",
		]);
	});
});
