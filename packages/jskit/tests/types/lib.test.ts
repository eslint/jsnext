/**
 * @fileoverview The standard library: what the walk reads from the type
 * buffer built ahead of time from TypeScript's own `lib.*.d.ts` files. Each
 * program here is also graded against `ts.TypeChecker` through
 * `fixtures/conformance.json`.
 */

import { build } from "esbuild";
import { fileURLToPath } from "node:url";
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
 * The type of every expression statement in a program, in source order.
 * @param code The source text.
 * @param options How the types are inferred.
 * @returns One entry for each statement: its own text, without its
 *      semicolon, then what `typeToString()` answers for the expression.
 */
function statements(code: string, options: InferTypesOptions = {}): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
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

describe("a member of a standard-library type", () => {
	it("is typed as the library declares it, for the type arguments written", () => {
		const code = `declare const m: Map<string, number>; declare const s: Set<string>; declare const p: Promise<string>;
declare const a: string[]; declare const ro: readonly number[]; declare const d: Date; declare const r: RegExp;
declare const e: RangeError; declare const wm: WeakMap<object, string>; declare const u8: Uint8Array;
m.get("a"); m.has("a"); m.size; m.set("a", 1); m.delete("a"); m.keys(); m.entries(); m.keys().next();
s.has("x"); s.add("x"); s.size;
a.length; a.push("x"); a.includes("x"); a.join(","); a.indexOf("x"); a.slice(1); a.at(0); a.pop(); a.reverse(); a.sort(); a.entries(); a.concat(a);
ro.includes(1); ro.at(0); ro.slice();
d.getTime(); d.toISOString(); r.test("x"); r.source; r.exec("x"); e.message; e.stack; e.name;
wm.get(d); u8.length; u8.buffer; u8.subarray(1);
p.finally();
declare const el: HTMLElement; declare const pt: Partial<{ k: 1 }>; declare const f: PromiseFulfilledResult<number>;
el.id; pt.k; m.keys().nothing; f.status; f.value; d.toLocaleDateString(); a.flatMap;`;

		expect(statements(code)).toEqual([
			'm.get("a") => number | undefined',
			'm.has("a") => boolean',
			"m.size => number",
			'm.set("a", 1) => Map<string, number>',
			'm.delete("a") => boolean',
			"m.keys() => MapIterator<string>",
			"m.entries() => MapIterator<[string, number]>",
			"m.keys().next() => IteratorYieldResult<string> | IteratorReturnResult<?>",
			's.has("x") => boolean',
			's.add("x") => Set<string>',
			"s.size => number",
			"a.length => number",
			'a.push("x") => number',
			'a.includes("x") => boolean',
			'a.join(",") => string',
			'a.indexOf("x") => number',
			"a.slice(1) => string[]",
			"a.at(0) => string | undefined",
			"a.pop() => string | undefined",
			"a.reverse() => string[]",
			"a.sort() => string[]",
			"a.entries() => ArrayIterator<[number, string]>",
			"a.concat(a) => string[]",
			"ro.includes(1) => boolean",
			"ro.at(0) => number | undefined",
			"ro.slice() => number[]",
			"d.getTime() => number",
			"d.toISOString() => string",
			'r.test("x") => boolean',
			"r.source => string",
			'r.exec("x") => RegExpExecArray | null',
			"e.message => string",
			"e.stack => string | undefined",
			"e.name => string",
			"wm.get(d) => string | undefined",
			"u8.length => number",
			"u8.buffer => ArrayBufferTypes[?]",
			"u8.subarray(1) => Uint8Array<ArrayBufferTypes[?]>",
			"p.finally() => Promise<string>",
			"el.id => unknown",
			"pt.k => unknown",
			"m.keys().nothing => unknown",
			'f.status => "fulfilled"',
			"f.value => number",
			"d.toLocaleDateString() => string",
			"a.flatMap => ((This, string, number, string[]) => U | readonly U[], This | undefined) => U[]",
		]);
	});

	it("is not answered with a type parameter of its own", () => {
		const code = `declare const a: string[]; declare const p: Promise<string>; declare const m: Map<string, number>;
a.map(x => 1); a.map<number>(x => 1); a.find(x => true); a.filter(Boolean); a.reduce((x, y) => x);
p.then(v => v); p.then<number>(v => 1); p.catch(() => 1);
m.forEach((v, k) => {}); a.forEach(v => {}); a.some(v => true); a.every(v => true); a.findIndex(v => true); a.flat(); a.flatMap(v => [v]);
Promise.resolve(1); Promise.all([p]); Object.assign({}, {}); Array.from(a); Object.freeze(a);
a.missing; m.nothing;`;

		expect(statements(code)).toEqual([
			"a.map(x => 1) => number[]",
			"a.map<number>(x => 1) => number[]",
			"a.find(x => true) => string | undefined",
			"a.filter(Boolean) => string[]",
			"a.reduce((x, y) => x) => string",
			"p.then(v => v) => Promise<string>",
			"p.then<number>(v => 1) => Promise<number>",
			"p.catch(() => 1) => Promise<string | number>",
			"m.forEach((v, k) => {}) => void",
			"a.forEach(v => {}) => void",
			"a.some(v => true) => boolean",
			"a.every(v => true) => boolean",
			"a.findIndex(v => true) => number",
			"a.flat() => { done: unknown; recur: ? }[?][]",
			"a.flatMap(v => [v]) => string[]",
			"Promise.resolve(1) => Promise<number>",
			"Promise.all([p]) => unknown",
			"Object.assign({}, {}) => unknown",
			"Array.from(a) => unknown",
			"Object.freeze(a) => unknown",
			"a.missing => unknown",
			"m.nothing => unknown",
		]);
	});
});

describe("a standard-library global", () => {
	it("is typed as the library declares it, unless the program declares the name", () => {
		const code = `Math.max(1, 2); Math.PI; JSON.stringify(1); JSON.parse("1"); Object.keys({}); Object.entries({ a: 1 }); parseInt("1"); isNaN(1);
NaN; Infinity; Number.isInteger(1); Array.isArray(1); String.fromCharCode(1); Date.now(); Number.MAX_SAFE_INTEGER;
Symbol.iterator; Reflect.ownKeys({}); encodeURIComponent("a"); Object.defineProperty; String.raw;
new Date().getFullYear(); new Map<string, number>().get("a"); new Set<number>().has(1); new Map().size; new Map().get(1); new Error("x").message;
function shadow(Math: { max: string }, parseInt: number) { Math.max; parseInt; }`;

		expect(statements(code)).toEqual([
			"Math.max(1, 2) => number",
			"Math.PI => number",
			"JSON.stringify(1) => string",
			'JSON.parse("1") => any',
			"Object.keys({}) => string[]",
			"Object.entries({ a: 1 }) => [string, number][]",
			'parseInt("1") => number',
			"isNaN(1) => boolean",
			"NaN => number",
			"Infinity => number",
			"Number.isInteger(1) => boolean",
			"Array.isArray(1) => boolean",
			"String.fromCharCode(1) => string",
			"Date.now() => number",
			"Number.MAX_SAFE_INTEGER => number",
			"Symbol.iterator => ?",
			"Reflect.ownKeys({}) => (string | symbol)[]",
			'encodeURIComponent("a") => string',
			"Object.defineProperty => (T, string | number | symbol, PropertyDescriptor & ThisType<any>) => T",
			"String.raw => ({ raw: readonly string[] | ArrayLike<string> }, any[]) => string",
			"new Date().getFullYear() => number",
			'new Map<string, number>().get("a") => number | undefined',
			"new Set<number>().has(1) => boolean",
			"new Map().size => number",
			"new Map().get(1) => any",
			'new Error("x").message => string',
			"Math.max => string",
			"parseInt => number",
		]);
	});
});

describe("a call through overloads that return one type", () => {
	it("is that type, however many times it is written", () => {
		const code = `declare const s: string; declare const a: string[]; declare const o: { k: 1 };
function f(x: string): string[]; function f(x: number): string[]; function f(x: any): any { return []; }
function g(x: string): [string, number?]; function g(x: number): [string, number?]; function g(x: any): any { return []; }
function h(x: string): Map<string, number> | null; function h(x: number): Map<string, number> | null; function h(x: any): any { return null; }
function d(x: string): string[]; function d(x: number): number[]; function d(x: any): any { return []; }
function t(x: string): [string, number]; function t(x: number): [string, number?]; function t(x: any): any { return []; }
function u(x: string): Map<string, number>; function u(x: number): Map<number, number>; function u(x: any): any { return null; }
function v(x: string): [string, number]; function v(x: number): [string, number]; function v(x: any): any { return []; }
f(o); v(o); g(o); h(o); d(o); t(o); u(o);
s.split(","); s.match(/a/); Object.keys(o); Object.entries(o); a.concat(a); s.normalize();`;

		expect(statements(code)).toEqual([
			"f(o) => string[]",
			"v(o) => [string, number]",
			"g(o) => [string, number?]",
			"h(o) => Map<string, number> | null",
			"d(o) => unknown",
			"t(o) => unknown",
			"u(o) => unknown",
			's.split(",") => string[]',
			"s.match(/a/) => RegExpMatchArray | null",
			"Object.keys(o) => string[]",
			"Object.entries(o) => [string, 1][]",
			"a.concat(a) => string[]",
			"s.normalize() => string",
		]);
	});
});

describe("a member of a primitive", () => {
	it("is read from the library interface the primitive is boxed as", () => {
		const code = `declare const s: string; declare const n: number; declare const b: boolean; declare const g: bigint; declare const y: symbol;
declare const lit: "a" | "b"; declare const tpl: \`x\${string}\`; declare const t: [string, number]; declare const rt: readonly [string, boolean?];
declare const u: string | number; declare const o: { k: string };
s.length; s.toUpperCase(); s.trim(); s.startsWith("a"); s.charCodeAt(0); s.slice(1); s.replace("a", "b"); s.padStart(2); s.at(0); s.localeCompare("a"); s.split(","); s.match(/a/);
"abc".length; "abc".toUpperCase(); \`a\${s}\`.includes("a"); lit.length; tpl.endsWith("x");
n.toFixed(2); n.toString(); (1).toPrecision(2); g.toString(); 1n.toString(); b.valueOf(); true.valueOf(); y.description; y.toString();
t.length; t.includes("a"); t.join(","); t.indexOf("a"); t.slice(); rt.includes("a"); rt.at(0); [].length;
u.toString(); u.valueOf(); o.k.length; o.k.toUpperCase().length;
s.nothing; n.nothing; t.nothing;
const { length } = s; length;`;

		expect(statements(code)).toEqual([
			"s.length => number",
			"s.toUpperCase() => string",
			"s.trim() => string",
			's.startsWith("a") => boolean',
			"s.charCodeAt(0) => number",
			"s.slice(1) => string",
			's.replace("a", "b") => string',
			"s.padStart(2) => string",
			"s.at(0) => string | undefined",
			's.localeCompare("a") => number',
			's.split(",") => string[]',
			"s.match(/a/) => RegExpMatchArray | null",
			'"abc".length => number',
			'"abc".toUpperCase() => string',
			'`a${s}`.includes("a") => boolean',
			"lit.length => number",
			'tpl.endsWith("x") => boolean',
			"n.toFixed(2) => string",
			"n.toString() => string",
			"(1).toPrecision(2) => string",
			"g.toString() => string",
			"1n.toString() => string",
			"b.valueOf() => boolean",
			"true.valueOf() => boolean",
			"y.description => string | undefined",
			"y.toString() => string",
			"t.length => 2",
			't.includes("a") => boolean',
			't.join(",") => string',
			't.indexOf("a") => number',
			"t.slice() => (string | number)[]",
			'rt.includes("a") => boolean',
			"rt.at(0) => string | boolean | undefined",
			"[].length => number",
			"u.toString() => string",
			"u.valueOf() => string | number",
			"o.k.length => number",
			"o.k.toUpperCase().length => number",
			"s.nothing => unknown",
			"n.nothing => unknown",
			"t.nothing => unknown",
			"length => number",
		]);
	});
});

describe("reading without the standard library", () => {
	it("leaves a library type a name and nothing more", () => {
		const code = `declare const m: Map<string, number>; m.size; m.get("a"); Math.PI; parseInt("1"); undefined; "abc".length;`;

		expect(statements(code, { lib: false })).toEqual([
			"m.size => unknown",
			'm.get("a") => unknown',
			"Math.PI => unknown",
			'parseInt("1") => unknown',
			"undefined => undefined",
			'"abc".length => unknown',
		]);
		expect(statements(code, { lib: true })).toEqual(statements(code));
	});
});

describe("the standard library's buffer", () => {
	it("is left out of a bundle that infers no types", async () => {
		const dist = fileURLToPath(
			new URL("../../dist/jskit.js", import.meta.url),
		);

		/**
		 * Bundles a program that uses some of the package's exports.
		 * @param names The exports to import and use.
		 * @returns The bundled code.
		 */
		async function bundle(names: string[]): Promise<string> {
			const result = await build({
				stdin: {
					contents: `import { ${names.join(", ")} } from ${JSON.stringify(dist)};\nexport default [${names.join(", ")}];\n`,
					resolveDir: fileURLToPath(
						new URL("../..", import.meta.url),
					),
					sourcefile: "entry.js",
				},
				bundle: true,
				write: false,
				format: "esm",
				platform: "neutral",
			});

			return result.outputFiles[0].text;
		}

		// The buffer starts with its magic number, which base64 spells so.
		const marker = '"SlNUWQ';

		expect(await bundle(["inferTypes"])).toContain(marker);
		expect(await bundle(["parse", "analyze", "createGraph"])).not.toContain(
			marker,
		);
	});
});

describe("a member of an enum value", () => {
	it("is read through the primitive the enum's members are", () => {
		const code = `enum Mode { On, Off }
enum Color { Red = "r", Blue = "b" }
enum Mixed { A = 1, B = "b" }
declare const mode: Mode;
declare const color: Color;
declare const mixed: Mixed;
mode.toFixed();
color.toUpperCase();
Mode.On.toFixed();
Color.Red.length;
mixed.toString();
mixed.valueOf();
color.length;
mode.toFixed;
declare const on: Mode.On;
on.toFixed(2);
const enum CE { X = 1 }
declare const ce: CE;
ce.toFixed();
color.charAt(0);
\`\${color}\`;
declare const outside: any;
enum Loose { A = outside, B = 2, C = "x".length }
declare const loose: Loose;
loose.toFixed();
Loose.B.toFixed();
Loose.C.toFixed();
enum None {}
declare const none: None;
none.toFixed;
function g<T extends Color>(t: T) { t.toLowerCase(); }`;

		expect(statements(code)).toEqual([
			"mode.toFixed() => string",
			"color.toUpperCase() => string",
			"Mode.On.toFixed() => string",
			"Color.Red.length => number",
			"mixed.toString() => string",
			"mixed.valueOf() => string | number",
			"color.length => number",
			"mode.toFixed => (number | undefined) => string",
			"on.toFixed(2) => string",
			"ce.toFixed() => string",
			"color.charAt(0) => string",
			"`${color}` => string",
			"loose.toFixed() => unknown",
			"Loose.B.toFixed() => string",
			"Loose.C.toFixed() => unknown",
			"none.toFixed => unknown",
			"t.toLowerCase() => string",
		]);
	});
});
