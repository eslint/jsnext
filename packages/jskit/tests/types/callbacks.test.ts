/**
 * @fileoverview Calls that take a function, and calls through overloads: the
 * types a function written as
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
			"p.then() => Promise<string>",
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
			"x => number",
			"ann(({ }, y) => { y; }) => void",
			"y => string",
			"ann((...r) => { r; }) => void",
			"r => [number, string]",
			"over(x => { x; }) => void",
			"x => number",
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
	it("is the default rewritten for the reference the method is read through", () => {
		const code = `class P<T> { then<R = T>(f?: (v: T) => R): P<R> { return null!; } other<R extends T>(): R { return null!; } }
declare const p: P<string>; p.then(); p.other(); p.then(v => v.length);
declare function d<T, U = T[]>(v: T): U; d(1);
export {};`;

		expect(statements(code)).toEqual([
			"p.then() => P<string>",
			"p.other() => string",
			"p.then(v => v.length) => P<number>",
			"d(1) => number[]",
		]);
	});
});

describe("a call through overloads, one of which wants a type predicate", () => {
	it("goes through it when the function passed is one, and through the other when it certainly is none", () => {
		const code = `declare const a: string[]; declare const us: { id: number; name: string; on: boolean }[]; declare const mixed: (string | null)[];
a.find(x => true); a.find(x => x.length > 2); a.filter(x => x.length > 2); a.filter(() => true); a.every(x => x.length > 1);
us.find(u => u.id === 1); us.filter(u => u.on); us.find(u => u.name.startsWith("a")); us.filter(u => !u.on).map(u => u.name); us.findLast(u => u.on);
mixed.filter(x => x !== null); mixed.find(x => typeof x === "string"); a.filter(Boolean); a.find(function (x) { return x === "a"; }); us.filter(u => u.hasOwnProperty("id")); us.find(u => check(u));
declare function check(u: unknown): boolean;
declare function isShort(x: string): boolean; declare function isA(x: string): x is "a"; a.filter(isShort); a.filter(isA); a.find((x): boolean => x === "a");
export {};`;

		expect(statements(code)).toEqual([
			"a.find(x => true) => string | undefined",
			"a.find(x => x.length > 2) => string | undefined",
			"a.filter(x => x.length > 2) => string[]",
			"a.filter(() => true) => string[]",
			"a.every(x => x.length > 1) => boolean",
			"us.find(u => u.id === 1) => { id: number; name: string; on: boolean } | undefined",
			"us.filter(u => u.on) => { id: number; name: string; on: boolean }[]",
			'us.find(u => u.name.startsWith("a")) => { id: number; name: string; on: boolean } | undefined',
			"us.filter(u => !u.on).map(u => u.name) => string[]",
			"us.findLast(u => u.on) => { id: number; name: string; on: boolean } | undefined",
			"mixed.filter(x => x !== null) => string[]",
			'mixed.find(x => typeof x === "string") => string | undefined',
			"a.filter(Boolean) => string[]",
			'a.find(function (x) { return x === "a"; }) => unknown',
			'us.filter(u => u.hasOwnProperty("id")) => unknown',
			"us.find(u => check(u)) => unknown",
			"a.filter(isShort) => string[]",
			'a.filter(isA) => "a"[]',
			'a.find((x): boolean => x === "a") => string | undefined',
		]);
	});
});

describe("a call through overloads read from the standard library", () => {
	it("is typed by the signature the arguments select", () => {
		const code = `declare const a: string[]; declare const p: Promise<string>; declare const o: { a: number; b?: string }; declare const lit: { x: 1 };
Promise.resolve(1); Promise.resolve("a"); Promise.resolve(); Promise.resolve(p); Promise.resolve(a); Promise.reject(1); p.then(v => Promise.resolve(v.length));
Object.entries(o); Object.values(o); Object.entries(lit); Object.entries({ k: 1 }); Object.entries(a); Object.values({}); Object.keys(o);
interface Named { name: string } declare const named: Named; Object.entries(named); Object.values(named);
export {};`;

		expect(statements(code)).toEqual([
			"Promise.resolve(1) => Promise<number>",
			'Promise.resolve("a") => Promise<string>',
			"Promise.resolve() => Promise<void>",
			"Promise.resolve(p) => Promise<string>",
			"Promise.resolve(a) => Promise<string[]>",
			"Promise.reject(1) => Promise<never>",
			"p.then(v => Promise.resolve(v.length)) => Promise<number>",
			"Object.entries(o) => [string, number | string][]",
			"Object.values(o) => (number | string)[]",
			"Object.entries(lit) => [string, 1][]",
			"Object.entries({ k: 1 }) => [string, number][]",
			"Object.entries(a) => unknown",
			"Object.values({}) => unknown",
			"Object.keys(o) => string[]",
			"Object.entries(named) => unknown",
			"Object.values(named) => unknown",
		]);
	});
});

describe("a function passed to an overloaded function", () => {
	it("takes its parameters' types where one signature is left, all that are left pass the same, or the first one certainly fits", () => {
		const code = `declare function ov(f: (x: number) => void): void; declare function ov(f: (x: number) => void, k: string): void; ov(x => { x; });
declare function ov2(f: (x: number) => string): string; declare function ov2(f: (x: string) => number): number; ov2(x => { x; return "a"; });
declare function ov3(v: string, f: (x: string) => void): 1; declare function ov3(v: number, f: (x: number) => void): 2; ov3("a", x => { x; }); ov3(1, x => { x; });
declare function idf<T>(v: T): T; declare function idf(v: string, w: number): string; idf(1); idf("a", 1);
declare function con<T extends string>(x: T): 1; declare function con(x: number): 2; con(1); con("a");
declare function opt(a: string, b?: number): 1; declare function opt(a: string, ...r: string[]): 2; opt("a"); opt("a", 1); opt("a", "b", "c");
export {};`;

		expect(statements(code)).toEqual([
			"ov(x => { x; }) => void",
			"x => number",
			'ov2(x => { x; return "a"; }) => string',
			"x => number",
			'ov3("a", x => { x; }) => 1',
			"x => string",
			"ov3(1, x => { x; }) => 2",
			"x => number",
			"idf(1) => 1",
			'idf("a", 1) => string',
			"con(1) => unknown",
			'con("a") => 1',
			'opt("a") => 1',
			'opt("a", 1) => 1',
			'opt("a", "b", "c") => 2',
		]);
	});
});

describe("a method's own type parameter whose default names the class's", () => {
	it("is rewritten with the method for the reference it is read through", () => {
		const code = `class P<T> { declare then: <R = T>() => P<R>; other<R extends T>(): R { return null!; } th<R = T>(): P<R> { return null!; } two<A = T, B = A[]>(): [A, B] { return null!; } inside() { return this.th(); } }
declare const p: P<string>;
p.then();
p.other();
p.th();
p.two();
p.th<number>();
interface Q<T> { m<R = T>(f?: (x: T) => R): Q<R> }
declare const q: Q<number>;
q.m();
q.m(x => "a");
declare const pr: Promise<string>;
pr.then();
pr.then(v => v.length);
pr.catch();
pr.finally();
class Sub extends P<boolean> {}
new Sub().th();
new Sub().other();
export {};`;

		expect(statements(code)).toEqual([
			"p.then() => P<string>",
			"p.other() => string",
			"p.th() => P<string>",
			"p.two() => [string, string[]]",
			"p.th<number>() => P<number>",
			"q.m() => Q<number>",
			'q.m(x => "a") => Q<string>',
			"pr.then() => Promise<string>",
			"pr.then(v => v.length) => Promise<number>",
			"pr.catch() => Promise<string>",
			"pr.finally() => Promise<string>",
			"new Sub().th() => P<boolean>",
			"new Sub().other() => boolean",
		]);
	});
});

describe("a parameter of a function passed as an argument that is no plain name", () => {
	it("takes what the signature passes at its position", () => {
		const code = `declare function ann(f: (x: number, y: string) => void): void;
ann((x = 1) => { x; });
ann((x, y = "a") => { y; });
ann((...r) => { r; });
ann((x, ...r) => { r; });
ann(({ toFixed }) => { toFixed; });
declare function obj(f: (o: { a: number; b: string }, t: [boolean, number]) => void): void;
obj(({ a, b }) => { a; b; });
obj(({ a: z, ...rest }, [p, q]) => { z; rest; p; q; });
obj((o, [first]) => { first; });
declare function withThis(f: (this: Date, n: number) => void): void;
withThis(function (n) { this; n; this.getTime(); });
withThis(function () { this; });
declare function ov(f: (x: number) => void): void;
declare function ov(f: (x: number) => void, extra: string): void;
ov(x => { x; });
declare function un(f: ((x: number) => void) | ((x: number) => string)): void;
un(x => { x; });
declare function opt(f?: (x: boolean) => void): void;
opt(x => { x; });
declare function rest(f: (...xs: string[]) => void): void;
rest((a, b) => { a; b; });
rest((...all) => { all; });
declare const arr: string[];
arr.map((s = "d") => { s; });
arr.forEach((...args) => { args; });
arr.map(({ length }) => { length; });
ann(function (this: Date, a, b) { a; b; });
declare function optional(f: (x?: number, y?: string) => void): void;
optional((x = 1, ...more) => { x; more; });
optional((x, y) => { x; y; });`;

		expect(statements(code)).toEqual([
			"ann((x = 1) => { x; }) => void",
			"x => number",
			'ann((x, y = "a") => { y; }) => void',
			"y => string",
			"ann((...r) => { r; }) => void",
			"r => [number, string]",
			"ann((x, ...r) => { r; }) => void",
			"r => [string]",
			"ann(({ toFixed }) => { toFixed; }) => void",
			"toFixed => (number | undefined) => string",
			"obj(({ a, b }) => { a; b; }) => void",
			"a => number",
			"b => string",
			"obj(({ a: z, ...rest }, [p, q]) => { z; rest; p; q; }) => void",
			"z => number",
			"rest => { b: string }",
			"p => boolean",
			"q => number",
			"obj((o, [first]) => { first; }) => void",
			"first => boolean",
			"withThis(function (n) { this; n; this.getTime(); }) => void",
			"this => Date",
			"n => number",
			"this.getTime() => number",
			"withThis(function () { this; }) => void",
			"this => Date",
			"ov(x => { x; }) => void",
			"x => number",
			"un(x => { x; }) => void",
			"x => number",
			"opt(x => { x; }) => void",
			"x => boolean",
			"rest((a, b) => { a; b; }) => void",
			"a => string",
			"b => string",
			"rest((...all) => { all; }) => void",
			"all => string[]",
			'arr.map((s = "d") => { s; }) => void[]',
			"s => string",
			"arr.forEach((...args) => { args; }) => void",
			"args => [string, number, string[]]",
			"arr.map(({ length }) => { length; }) => void[]",
			"length => number",
			"ann(function (this: Date, a, b) { a; b; }) => void",
			"a => number",
			"b => string",
			"optional((x = 1, ...more) => { x; more; }) => void",
			"x => number",
			"more => unknown",
			"optional((x, y) => { x; y; }) => void",
			"x => number | undefined",
			"y => string | undefined",
		]);
	});
});

describe("a function passed where overloads pass it different things", () => {
	it("is typed from the first signature the other arguments certainly fit", () => {
		const code = `declare const n: number[];
declare const s: string[];
n.reduce((acc, x) => acc + x, 0);
n.reduce((acc, x) => acc + x);
s.reduce((acc, x) => acc + x.length, 0);
s.reduce((acc, x) => acc + x, "");
s.reduce((acc, x) => { acc.push(x.length); return acc; }, [] as number[]);
s.reduce((acc, x) => ({ ...acc, [x]: 1 }), {});
n.reduceRight((acc, x) => acc + x, 0);
s.reduce((acc, x, i) => acc + i, 0);
s.reduce((acc, x) => acc || x.length > 2, false);
declare function ov2(f: (x: number) => string): string;
declare function ov2(f: (x: string) => number): number;
ov2(x => "a");
ov2(x => x.toFixed());
declare function ov3(a: string, f: (x: string) => void): 1;
declare function ov3(a: number, f: (x: number) => void): 2;
ov3("a", x => { x; });
ov3(1, x => { x; });
declare const us: { id: number; name: string }[];
us.reduce((total, u) => total + u.id, 0);
us.reduce((names, u) => names.concat(u.name), [] as string[]);
us.reduce((best, u) => (u.id > best.id ? u : best));
us.map(u => u.id).reduce((a, b) => a + b, 0);
us.reduce((m, u) => m.set(u.id, u.name), new Map<number, string>());`;

		expect(statements(code)).toEqual([
			"n.reduce((acc, x) => acc + x, 0) => number",
			"n.reduce((acc, x) => acc + x) => number",
			"s.reduce((acc, x) => acc + x.length, 0) => number",
			's.reduce((acc, x) => acc + x, "") => string',
			"s.reduce((acc, x) => { acc.push(x.length); return acc; }, [] as number[]) => number[]",
			"acc.push(x.length) => number",
			"s.reduce((acc, x) => ({ ...acc, [x]: 1 }), {}) => unknown",
			"n.reduceRight((acc, x) => acc + x, 0) => number",
			"s.reduce((acc, x, i) => acc + i, 0) => number",
			"s.reduce((acc, x) => acc || x.length > 2, false) => boolean",
			'ov2(x => "a") => string',
			"ov2(x => x.toFixed()) => string",
			'ov3("a", x => { x; }) => 1',
			"x => string",
			"ov3(1, x => { x; }) => 2",
			"x => number",
			"us.reduce((total, u) => total + u.id, 0) => number",
			"us.reduce((names, u) => names.concat(u.name), [] as string[]) => unknown",
			"us.reduce((best, u) => (u.id > best.id ? u : best)) => { id: number; name: string }",
			"us.map(u => u.id).reduce((a, b) => a + b, 0) => number",
			"us.reduce((m, u) => m.set(u.id, u.name), new Map<number, string>()) => Map<number, string>",
		]);
	});
});

describe("a function that returns a test of its parameter", () => {
	it("is the type predicate the checker infers, where the test splits the parameter's type cleanly", () => {
		const code = `declare const list: (string | null)[];
declare const a: string[];
declare const mixed: (string | number)[];
declare const maybe: (number | undefined)[];
list.filter(x => x !== null);
list.filter(x => x != null);
list.filter(x => x === null);
list.filter(x => !!x);
list.filter(x => x);
list.filter(Boolean);
a.filter(Boolean);
a.filter(x => x.length > 0);
mixed.filter(x => typeof x === "string");
mixed.filter(x => typeof x === "number");
mixed.filter(x => typeof x !== "string");
maybe.filter(x => x !== undefined);
maybe.filter(x => x != undefined);
maybe.filter(x => x !== undefined && x > 1);
list.find(x => x !== null);
mixed.find(x => typeof x === "string");
list.filter((x): x is string => x !== null);
list.filter(x => { return x !== null; });
list.filter(function (x) { return x !== null; });
list.filter(x => x !== null).map(x => x.length);
list.some(x => x !== null);
list.every(x => x !== null);
declare const objs: ({ kind: "a"; a: number } | { kind: "b"; b: string })[];
objs.filter(o => o.kind === "a");
declare const insts: (Date | RegExp)[];
insts.filter(x => x instanceof Date);
list.filter(x => x !== null && x.length > 1);
list.filter(x => x === "a");
const isStr = (x: string | number) => typeof x === "string";
mixed.filter(isStr);
isStr;
function isNotNull(x: string | null) { return x !== null; }
list.filter(isNotNull);
mixed.findIndex(x => typeof x === "string");
mixed.filter(x => typeof x === "string" || typeof x === "number");
list.filter((x, i) => x !== null);
list.filter(y => list !== null);`;

		expect(statements(code)).toEqual([
			"list.filter(x => x !== null) => string[]",
			"list.filter(x => x != null) => string[]",
			"list.filter(x => x === null) => null[]",
			"list.filter(x => !!x) => unknown",
			"list.filter(x => x) => unknown",
			"list.filter(Boolean) => (string | null)[]",
			"a.filter(Boolean) => string[]",
			"a.filter(x => x.length > 0) => string[]",
			'mixed.filter(x => typeof x === "string") => string[]',
			'mixed.filter(x => typeof x === "number") => number[]',
			'mixed.filter(x => typeof x !== "string") => number[]',
			"maybe.filter(x => x !== undefined) => number[]",
			"maybe.filter(x => x != undefined) => number[]",
			"maybe.filter(x => x !== undefined && x > 1) => unknown",
			"list.find(x => x !== null) => string | undefined",
			'mixed.find(x => typeof x === "string") => string | undefined',
			"list.filter((x): x is string => x !== null) => string[]",
			"list.filter(x => { return x !== null; }) => string[]",
			"list.filter(function (x) { return x !== null; }) => string[]",
			"list.filter(x => x !== null).map(x => x.length) => number[]",
			"list.some(x => x !== null) => boolean",
			"list.every(x => x !== null) => boolean",
			'objs.filter(o => o.kind === "a") => { kind: "a"; a: number }[]',
			"insts.filter(x => x instanceof Date) => unknown",
			"list.filter(x => x !== null && x.length > 1) => unknown",
			'list.filter(x => x === "a") => unknown',
			"mixed.filter(isStr) => string[]",
			"isStr => (string | number) => boolean",
			"list.filter(isNotNull) => string[]",
			'mixed.findIndex(x => typeof x === "string") => number',
			'mixed.filter(x => typeof x === "string" || typeof x === "number") => unknown',
			"list.filter((x, i) => x !== null) => string[]",
			"list.filter(y => list !== null) => (string | null)[]",
		]);
	});
});

describe("a function weighed as a type predicate", () => {
	it("is one, is certainly none, or is left to the checker", () => {
		const code = `declare const list: (string | null)[];
function bare(x: string | null) { return; }
list.filter(bare);
const neg = (x: number) => -x;
neg(1);
function withThis(this: Date, x: string | null) { return x !== null; }
list.filter(withThis);
const patterned = ({ a }: { a: string | null }, y: string | null) => y !== null;
patterned({ a: null }, "y");
const written = (x: string | null, y = (x = null)) => x !== null;
written("a");
const falsy = (x: string | null) => !x;
list.filter(falsy);
const truthyDate = (x: Date | null) => !!x;
declare const dates: (Date | null)[];
dates.filter(truthyDate);
const flag = (x: boolean | null) => x !== null;
flag(true);
list.filter((x, i): i is number => true);
declare const typed: (x: string | null) => boolean;
list.filter(typed);
function declared(x: string | null): boolean { return x !== null; }
list.filter(declared);
declare const holder: { m(x: string | null): boolean };
list.filter(holder.m);
declare function tp(f: (this: unknown) => this is string): void;
tp(function () { return true; });
list.filter(function (this: Date, x) { return x !== null; });
list.filter("nope" as any);
enum Mixed { A = 1, B = "b" }
declare const mixed: Mixed;
mixed.toFixed;
mixed.length;`;

		expect(statements(code)).toEqual([
			"list.filter(bare) => (string | null)[]",
			"neg(1) => number",
			"list.filter(withThis) => (string | null)[]",
			'patterned({ a: null }, "y") => boolean',
			'written("a") => boolean',
			"list.filter(falsy) => unknown",
			"dates.filter(truthyDate) => unknown",
			"flag(true) => boolean",
			"list.filter((x, i): i is number => true) => (string | null)[]",
			"list.filter(typed) => (string | null)[]",
			"list.filter(declared) => (string | null)[]",
			"list.filter(holder.m) => (string | null)[]",
			"tp(function () { return true; }) => void",
			"list.filter(function (this: Date, x) { return x !== null; }) => (string | null)[]",
			'list.filter("nope" as any) => unknown',
			"mixed.toFixed => unknown",
			"mixed.length => unknown",
		]);
	});

	it("is ruled out by what its other arguments are", () => {
		const code = `declare function ob(a: { id: number }): 1;
declare function ob(a: bigint): 2;
ob(1n);
ob(true);
declare function up(a: string | number): 1;
declare function up(a: object): 2;
up([1]);
interface WithId { id: number }
declare function oi(a: WithId): 1;
declare function oi(a: number): 2;
oi(1);
declare function oo(a: { id?: number; [k: string]: unknown }): 1;
declare function oo(a: number, b?: 1): 2;
oo(1);
declare function om(a: { size: number }): 1;
declare function om(a: Map<string, number>, b?: 1): 2;
om(new Map<string, number>());
declare function same<T>(a: T, b: T): T;
declare function wrapped<T>(a: T, b: T): T[];
declare const n: number;
same([1], [2]);
same("a", 1);
wrapped("a", 1);
wrapped(1, n);
wrapped(n, 1);
wrapped("a", "b");
wrapped(true, false);
declare function g2<T>(f: (x: number) => T, k: number): T;
declare function g2<T>(f: (x: string) => T, k: number, extra?: string): T[];
g2(x => x + 1, 1);
declare function v2(f: (x: number) => void, k: number): 1;
declare function v2(f: (x: string) => void, k: number, e?: 1): 2;
v2(x => x, 1);
declare function v3(f: (x: number) => string, k: number): 1;
declare function v3(f: (x: string) => string, k: number, e?: 1): 2;
v3(x => { throw new Error("no"); }, 1);
v3(x => JSON.parse("1"), 1);
v3(x => x, 1);
v3(x => "a" as string, 1);
declare function t2(this: void, f: (x: number) => string, k: number): 1;
declare function t2(this: void, f: (x: string) => string, k: number, e?: 1): 2;
t2(x => "a", 1);
declare function r2(k: number, ...fs: ((x: number) => string)[]): 1;
declare function r2(k: number, f: (x: string) => string, z: 1): 2;
r2(1, x => "a");
declare function a2(f: (x: number) => number[], k: number): 1;
declare function a2(f: (x: string) => number[], k: number, e?: 1): 2;
a2(x => [x], 1);`;

		expect(statements(code)).toEqual([
			"ob(1n) => 2",
			"ob(true) => unknown",
			"up([1]) => 2",
			"oi(1) => 2",
			"oo(1) => 2",
			"om(new Map<string, number>()) => unknown",
			"same([1], [2]) => number[]",
			'same("a", 1) => unknown',
			'wrapped("a", 1) => unknown',
			"wrapped(1, n) => number[]",
			"wrapped(n, 1) => number[]",
			'wrapped("a", "b") => string[]',
			"wrapped(true, false) => boolean[]",
			"g2(x => x + 1, 1) => number",
			"v2(x => x, 1) => 2",
			'v3(x => { throw new Error("no"); }, 1) => 2',
			'v3(x => JSON.parse("1"), 1) => 2',
			"v3(x => x, 1) => 2",
			'v3(x => "a" as string, 1) => 2',
			't2(x => "a", 1) => unknown',
			'r2(1, x => "a") => 1',
			"a2(x => [x], 1) => unknown",
		]);
	});

	it("takes context, rows, and constrained type parameters only where they are certain", () => {
		const code = `declare function takesThis(f: (this: Date) => void): void;
takesThis(function () { const inner = function () { this; }; class C { m() { this; } } function d() { this; } inner; d; C; });
takesThis(function (this: Date) { this; });
takesThis(function () { return () => this; });
declare function rr(f: (...xs: [number, string]) => void): void;
rr((a, b) => { a; b; });
declare function u3(f: ((x: number) => void) | ((x: number, y: string) => void) | null): void;
u3(x => { x; });
declare function u4(f: ((x: number) => void) | string): void;
u4(x => { x; });
declare function u5(f: ((x: number) => void) | undefined | ((x: number) => string)): void;
u5(x => { x; });
declare function u6(f: ((x: number) => void) | ((x?: number) => void)): void;
u6(x => { x; });
declare function d3(f: (x?: number | string) => void): void;
d3((x = 1) => { x; });
declare function d4(f: (x: number | string) => void): void;
d4((x = 1) => { x; });
declare function rw<K, V>(...entries: (readonly [K, V])[][]): Map<K, V>;
rw([["a", 1]]);
declare function mk<K, V>(entries: readonly (readonly [K, V])[]): Map<K, V>;
mk([["a", 1], [2, 3]]);
declare function ma<T>(xs: T[]): T;
declare function ma(x: string): 1;
declare const ro: readonly number[];
ma(ro);
declare function mt<K>(e: readonly (readonly [K, string])[]): K;
declare function mt(x: 1): 1;
mt([["a", "b"]]);
new Map([["a", 1, 2]]);
declare const triples: [string, number, boolean][];
new Map(triples);
declare function mm<K, V>(e: [K, V][]): Map<K, V>;
declare function mm(x: 1): 1;
declare const rp: (readonly [string, number])[];
mm(rp);
new WeakMap([["a", 1]]);
declare function cc<T extends string>(xs: readonly T[]): T;
declare function cc(x: 1): 1;
cc([{}]);
declare function co<T extends object>(xs: readonly T[]): T;
declare function co(x: 1): 1;
co([{ a: 1 }]);
declare function g5<T>(x: T): T;
g5([["a", 1]]);
declare const pairs: [object, number][];
new WeakMap(pairs);
declare const tuple: [number, string];
new Set(tuple);
new Set(new Set([1]));
namespace L { export const v = 1; export class K {} }
class Q4 extends L.v {}
class Q5 extends L["K"] {}
class Q6 extends globalThis.Nope {}
new Q4();
new Q5();
new Q6();`;

		expect(statements(code)).toEqual([
			"takesThis(function () { const inner = function () { this; }; class C { m() { this; } } function d() { this; } inner; d; C; }) => void",
			"this => unknown",
			"this => this",
			"this => unknown",
			"inner => () => void",
			"d => () => void",
			"C => typeof C",
			"takesThis(function (this: Date) { this; }) => void",
			"this => unknown",
			"takesThis(function () { return () => this; }) => void",
			"rr((a, b) => { a; b; }) => void",
			"a => unknown",
			"b => unknown",
			"u3(x => { x; }) => void",
			"x => unknown",
			"u4(x => { x; }) => void",
			"x => unknown",
			"u5(x => { x; }) => void",
			"x => number",
			"u6(x => { x; }) => void",
			"x => unknown",
			"d3((x = 1) => { x; }) => void",
			"x => number | string",
			"d4((x = 1) => { x; }) => void",
			"x => number | string",
			'rw([["a", 1]]) => Map<string, number>',
			'mk([["a", 1], [2, 3]]) => unknown',
			"ma(ro) => number",
			'mt([["a", "b"]]) => string',
			'new Map([["a", 1, 2]]) => Map',
			"new Map(triples) => Map",
			"mm(rp) => Map<string, number>",
			'new WeakMap([["a", 1]]) => WeakMap<string, number>',
			"cc([{}]) => {}",
			"co([{ a: 1 }]) => { a: number }",
			'g5([["a", 1]]) => (string | number)[][]',
			"new WeakMap(pairs) => WeakMap<object, number>",
			"new Set(tuple) => Set<number | string>",
			"new Set(new Set([1])) => Set<number>",
			"new Q4() => Q4",
			"new Q5() => Q5",
			"new Q6() => Q6",
		]);
	});
});
