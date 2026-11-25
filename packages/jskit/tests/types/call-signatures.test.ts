/**
 * @fileoverview Call and construct signatures: what a value of an object
 * type is when it is called, and what `new` of it makes. Each program here
 * is also graded against `ts.TypeChecker` through
 * `fixtures/conformance.json`.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	toTypeTree,
	Types,
	TypesBufferReader,
} from "../../src/index.js";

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

describe("a value whose type declares call and construct signatures", () => {
	it("is called and constructed through them", () => {
		const code = `interface J { b: string }
interface JC { new (n?: number): J; (n?: number): J; readonly prototype: J; of(): J }
declare var JV: JC;
new JV(); new JV().b; JV(1); JV(1).b; JV.of().b; JV.prototype;
interface GC { new <T>(v: T): T[]; new (): number[]; <T>(v: T): T }
declare var GV: GC; new GV(1); new GV(); new GV<string>("a"); GV(1); GV("a");
declare var Anon: { new (): J; (): string }; new Anon(); Anon();
interface Base { (x: number): string } interface Derived extends Base { extra: 1 } declare const d: Derived; d(1); d.extra;
interface Fn<T> { (x: T): T; new (x: T): T[] } declare const f: Fn<string>; f("a"); new f("a");
type Obj<T> = { (x: T): T; tag: string }; declare const o: Obj<number>; o(1); o.tag;
interface Merged { (a: string): 1 } interface Merged { (a: number): 2 } declare const mg: Merged; mg("a"); mg(1);
declare const either: JC | GC; declare const maybe: JC | null; declare const plain: J; either(1); plain; maybe;
export {};`;

		expect(statements(code)).toEqual([
			"new JV() => J",
			"new JV().b => string",
			"JV(1) => J",
			"JV(1).b => string",
			"JV.of().b => string",
			"JV.prototype => J",
			"new GV(1) => number[]",
			"new GV() => unknown",
			'new GV<string>("a") => string[]',
			"GV(1) => 1",
			'GV("a") => "a"',
			"new Anon() => J",
			"Anon() => string",
			"d(1) => string",
			"d.extra => 1",
			'f("a") => string',
			'new f("a") => string[]',
			"o(1) => number",
			"o.tag => string",
			'mg("a") => 1',
			"mg(1) => 2",
			"either(1) => unknown",
			"plain => J",
			"maybe => JC | null",
		]);
	});
});

describe("a standard-library value", () => {
	it("is called and constructed through the signatures its interface declares", () => {
		const code = `String(1); Number("1"); Boolean(0); Symbol("x"); BigInt(1); Date(); Array(3); Object(1); Error("x"); RegExp("a");
new Date(); new Map(); new Map<string, number>(); new Map().get(1); new Set<number>(); new Error("x"); new Error("x").message; new RegExp("a"); new Object(); new Number(1); new String("a"); new Boolean(1); new Function("a");
new Promise<number>(r => r(1)); new Uint8Array(4).length; new Array<string>(3).length; [1, 2].map(x => String(x)); ["1"].map(x => Number(x));
new Map([["a", 1]]); new Set([1]); new WeakMap(); new Array(1, 2); new Proxy({}, {}); [1, 2].map(String);
export {};`;

		expect(statements(code)).toEqual([
			"String(1) => string",
			'Number("1") => number',
			"Boolean(0) => boolean",
			'Symbol("x") => symbol',
			"BigInt(1) => bigint",
			"Date() => string",
			"Array(3) => any[]",
			"Object(1) => any",
			'Error("x") => Error',
			'RegExp("a") => RegExp',
			"new Date() => Date",
			"new Map() => Map<any, any>",
			"new Map<string, number>() => Map<string, number>",
			"new Map().get(1) => any",
			"new Set<number>() => Set<number>",
			'new Error("x") => Error',
			'new Error("x").message => string',
			'new RegExp("a") => RegExp',
			"new Object() => Object",
			"new Number(1) => Number",
			'new String("a") => String',
			"new Boolean(1) => Boolean",
			'new Function("a") => Function',
			"new Promise<number>(r => r(1)) => Promise<number>",
			"new Uint8Array(4).length => number",
			"new Array<string>(3).length => number",
			"[1, 2].map(x => String(x)) => string[]",
			'["1"].map(x => Number(x)) => number[]',
			'new Map([["a", 1]]) => Map<string, number>',
			"new Set([1]) => Set<number>",
			"new WeakMap() => WeakMap",
			"new Array(1, 2) => number[]",
			"new Proxy({}, {}) => {}",
			"[1, 2].map(String) => unknown",
		]);
	});
});

describe("the signatures an object type declares", () => {
	it("are in the type index, not among its members", () => {
		const code = `interface Both { (a: string): number; new (a: string): Date; name: string }
interface Many { (a: string): 1; (a: number): 2 }
interface Neither { name: string }`;
		const parsed = parse(code, { source: true });
		const scope = analyze(parsed);
		const types = inferTypes(parsed, scope);
		const reader = new TypesBufferReader(types);
		const tree = toTypeTree(types, parsed, scope);
		const queries = new Types(types, parsed);

		expect(
			tree.types
				.filter(type => type.shape.includes("interface"))
				.map(type => ({
					name: type.name,
					members: type.members.map(member => member.name),
					call:
						type.call === undefined
							? null
							: queries.typeToStringById(type.call),
					construct:
						type.construct === undefined
							? null
							: queries.typeToStringById(type.construct),
				})),
		).toEqual([
			{
				name: "Both",
				members: ["name"],
				call: "(string) => number",
				construct: "(string) => Date",
			},
			{
				name: "Many",
				members: [],
				call: "{ (string): 1; (number): 2; }",
				construct: null,
			},
			{ name: "Neither", members: ["name"], call: null, construct: null },
		]);
		expect(reader.callSignature(0)).toBe(0);
		expect(reader.constructSignature(0)).toBe(0);
	});
});

describe("new of a typed array", () => {
	it("ends the signatures that may take the arguments at the first that certainly does", () => {
		const code = `declare const iter: Set<number>;
declare const names: string[];
declare const maybe: number | undefined;
declare const buf: ArrayBuffer;
new Uint8Array(4);
new Uint8Array([1, 2]);
new Uint8Array();
new Float64Array(8);
new Uint8Array(iter);
new Uint8Array(new Set([1]));
new Uint8Array(buf, 0, 4);
new Uint8Array(4).subarray(1);
new Set(undefined);
new Set(null);
new Uint8Array(names);
new Uint8Array(maybe);
new WeakSet(null);`;

		expect(statements(code)).toEqual([
			"new Uint8Array(4) => Uint8Array<ArrayBuffer>",
			"new Uint8Array([1, 2]) => Uint8Array<ArrayBuffer>",
			"new Uint8Array() => Uint8Array<ArrayBuffer>",
			"new Float64Array(8) => Float64Array<ArrayBuffer>",
			"new Uint8Array(iter) => Uint8Array<ArrayBuffer>",
			"new Uint8Array(new Set([1])) => Uint8Array<ArrayBuffer>",
			"new Uint8Array(buf, 0, 4) => Uint8Array<ArrayBuffer>",
			"new Uint8Array(4).subarray(1) => Uint8Array<ArrayBuffer>",
			"new Set(undefined) => Set<unknown>",
			"new Set(null) => Set<unknown>",
			"new Uint8Array(names) => Uint8Array",
			"new Uint8Array(maybe) => Uint8Array",
			"new WeakSet(null) => WeakSet",
		]);
	});
});

describe("new of a standard-library collection", () => {
	it("infers its type arguments from an array, an iterable, or rows written out", () => {
		const code = `new Map([["a", 1]]);
new Map<string, number>();
new Map();
new Map([["a", 1], ["b", 2]]);
declare const pairs: [string, boolean][];
new Map(pairs);
declare const roPairs: readonly (readonly [number, string])[];
new Map(roPairs);
new Set([1]);
new Set(["a", "b"]);
new Set();
declare const strs: string[];
new Set(strs);
declare const other: Set<number>;
new Set(other);
declare const m: Map<string, number>;
new Map(m);
new Map(m.entries());
new WeakMap([[{}, 1]]);
new WeakSet([{}]);
new Proxy({}, {});
declare const target: { a: number };
new Proxy(target, {});
new Array(3);
new Array<string>(3);
new Array("a", "b");
new Promise<number>(resolve => resolve(1));
new Promise(resolve => resolve(1));
new Error("x");
new Date(0);
new RegExp("a");
new Map([[1, "a"]]).get(1);
new Set([1]).has(1);
new Map(null);
new Set(null);
new Uint8Array(4);
new Uint8Array([1, 2]);
new WeakRef(target);
new Boolean(1);
new Number("1");
new String(1);
new Object();
new Int32Array(new ArrayBuffer(8));
declare function mk<K, V>(entries?: readonly (readonly [K, V])[] | null): Map<K, V>;
mk(pairs);
mk(roPairs);
mk([["a", 1]]);
mk([["a", 1], ["b", 2]]);
mk();
mk(null);
declare function st<T>(values?: readonly T[] | null): Set<T>;
st([1]);
st(strs);
st(["a", "b"]);
st([1, "a"]);
st();
st(null);
declare function it<T>(iterable?: Iterable<T> | null): Set<T>;
it(other);
it(strs);
it("abc");
declare function itm<K, V>(iterable?: Iterable<readonly [K, V]> | null): Map<K, V>;
itm(m);
itm(m.entries());
itm(pairs);
declare function px<T extends object>(target: T, handler: ProxyHandler<T>): T;
px({}, {});
px(target, {});`;

		expect(statements(code)).toEqual([
			'new Map([["a", 1]]) => Map<string, number>',
			"new Map<string, number>() => Map<string, number>",
			"new Map() => Map<any, any>",
			'new Map([["a", 1], ["b", 2]]) => Map<string, number>',
			"new Map(pairs) => Map<string, boolean>",
			"new Map(roPairs) => Map<number, string>",
			"new Set([1]) => Set<number>",
			'new Set(["a", "b"]) => Set<string>',
			"new Set() => Set<unknown>",
			"new Set(strs) => Set<string>",
			"new Set(other) => Set<number>",
			"new Map(m) => Map<string, number>",
			"new Map(m.entries()) => Map<string, number>",
			"new WeakMap([[{}, 1]]) => WeakMap<{}, number>",
			"new WeakSet([{}]) => WeakSet<{}>",
			"new Proxy({}, {}) => {}",
			"new Proxy(target, {}) => { a: number }",
			"new Array(3) => any[]",
			"new Array<string>(3) => string[]",
			'new Array("a", "b") => string[]',
			"new Promise<number>(resolve => resolve(1)) => Promise<number>",
			"new Promise(resolve => resolve(1)) => Promise<unknown>",
			'new Error("x") => Error',
			"new Date(0) => Date",
			'new RegExp("a") => RegExp',
			'new Map([[1, "a"]]).get(1) => string | undefined',
			"new Set([1]).has(1) => boolean",
			"new Map(null) => Map<unknown, unknown>",
			"new Set(null) => Set<unknown>",
			"new Uint8Array(4) => Uint8Array<ArrayBuffer>",
			"new Uint8Array([1, 2]) => Uint8Array<ArrayBuffer>",
			"new WeakRef(target) => WeakRef<{ a: number }>",
			"new Boolean(1) => Boolean",
			'new Number("1") => Number',
			"new String(1) => String",
			"new Object() => Object",
			"new Int32Array(new ArrayBuffer(8)) => Int32Array<ArrayBuffer>",
			"mk(pairs) => Map<string, boolean>",
			"mk(roPairs) => Map<number, string>",
			'mk([["a", 1]]) => Map<string, number>',
			'mk([["a", 1], ["b", 2]]) => Map<string, number>',
			"mk() => Map<unknown, unknown>",
			"mk(null) => Map<unknown, unknown>",
			"st([1]) => Set<number>",
			"st(strs) => Set<string>",
			'st(["a", "b"]) => Set<string>',
			'st([1, "a"]) => Set<number | string>',
			"st() => Set<unknown>",
			"st(null) => Set<unknown>",
			"it(other) => Set<number>",
			"it(strs) => Set<string>",
			'it("abc") => Set<string>',
			"itm(m) => Map<string, number>",
			"itm(m.entries()) => Map<string, number>",
			"itm(pairs) => Map<string, boolean>",
			"px({}, {}) => {}",
			"px(target, {}) => { a: number }",
		]);
	});
});

describe("a call or a construction through overloads that the arguments settle", () => {
	it("counts written type arguments, rules out by a missing member, and reconciles what two arguments say", () => {
		const code = `declare const s: string[];
declare const us: { id: number; name: string }[];
declare const key: { k: number };
s.reduce<Record<string, number>>((acc, x) => acc, {});
s.reduce<number>((acc, x) => acc + x.length, 0);
us.reduce((m, u) => m.set(u.id, u.name), new Map<number, string>());
us.reduce((set, u) => set.add(u.name), new Set<string>());
s.map<number>(x => x.length);
new WeakMap([[key, 1]]);
new WeakSet([key]);
new WeakMap([[{}, 1]]);
new Map(null);
new Set(null);
new Array("a", "b");
new Array(1, 2, 3);
Array.of("a", "b");
new Uint8Array(4);
new Uint8Array([1, 2]);
new Int32Array(new ArrayBuffer(8));
new Map<string, number>();
new Map<string, number>([["a", 1]]);
new Set<string>(s);
declare function pick<T>(...xs: T[]): T;
pick("a", "b");
declare function wrap<T>(...xs: T[]): T[];
wrap("a", "b");
declare function two<A>(a: A): A;
declare function two<A, B>(a: A, b?: B): [A, B];
two<string>("x");
two<string, number>("x");
new Promise<string>(resolve => resolve("a"));`;

		expect(statements(code)).toEqual([
			"s.reduce<Record<string, number>>((acc, x) => acc, {}) => Record<string, number>",
			"s.reduce<number>((acc, x) => acc + x.length, 0) => number",
			"us.reduce((m, u) => m.set(u.id, u.name), new Map<number, string>()) => Map<number, string>",
			"us.reduce((set, u) => set.add(u.name), new Set<string>()) => Set<string>",
			"s.map<number>(x => x.length) => number[]",
			"new WeakMap([[key, 1]]) => WeakMap<{ k: number }, number>",
			"new WeakSet([key]) => WeakSet<{ k: number }>",
			"new WeakMap([[{}, 1]]) => WeakMap<{}, number>",
			"new Map(null) => Map<unknown, unknown>",
			"new Set(null) => Set<unknown>",
			'new Array("a", "b") => string[]',
			"new Array(1, 2, 3) => number[]",
			'Array.of("a", "b") => string[]',
			"new Uint8Array(4) => Uint8Array<ArrayBuffer>",
			"new Uint8Array([1, 2]) => Uint8Array<ArrayBuffer>",
			"new Int32Array(new ArrayBuffer(8)) => Int32Array<ArrayBuffer>",
			"new Map<string, number>() => Map<string, number>",
			'new Map<string, number>([["a", 1]]) => Map<string, number>',
			"new Set<string>(s) => Set<string>",
			'pick("a", "b") => unknown',
			'wrap("a", "b") => string[]',
			'two<string>("x") => string',
			'two<string, number>("x") => [string, number]',
			'new Promise<string>(resolve => resolve("a")) => Promise<string>',
		]);
	});
});
