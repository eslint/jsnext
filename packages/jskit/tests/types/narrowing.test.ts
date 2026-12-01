/**
 * @fileoverview Narrowing: what a test says of a name in the code that runs
 * only when the test went one way. Every type here is one the checker
 * agrees with or is narrower than — a narrowing only ever takes
 * constituents out of a union that the checker takes out too — and each
 * program is also graded against `ts.TypeChecker` through
 * `fixtures/conformance.json`.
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

describe("narrowing on null and undefined", () => {
	it("takes out what a comparison rules out", () => {
		const code = `declare const a: string | null; declare const u: number | undefined; declare const n: string | null | undefined;
if (a !== null) { a; } else { a; }
if (null === a) { a; } else { a; }
if (u !== undefined) { u; } else { u; }
if (n != null) { n; } else { n; }
if (n == undefined) { n; } else { n; }
if (n !== null) { n; }`;

		expect(statements(code)).toEqual([
			"a => string",
			"a => null",
			"a => null",
			"a => string",
			"u => number",
			"u => undefined",
			"n => string",
			"n => null | undefined",
			"n => null | undefined",
			"n => string",
			"n => string | undefined",
		]);
	});

	it("leaves what a comparison does not sort", () => {
		const code = `type N = string | null; declare const al: N; declare const k: unknown; declare const one: null; declare const s: string;
declare const a: string | null; declare const m: Map<string, number> | null; declare const no: null | undefined;
function f<T>(p: T | null, undefined: number, v: string | undefined) {
	if (p !== null) { p; } if (p === null) { p; } if (v !== undefined) { v; }
}
if (al !== null) { al; }
if (k !== null) { k; }
if (one === null) { one; }
if (a === s) { a; }
if (a === 1) { a; }
if (m === null) { m; } else { m; }
if (a!.length !== null) { a; }
if (no != null) { no; }
if (globalThis === null) { a; }
try { a; } catch (e) { if (e === null) { e; } }`;

		expect(statements(code)).toEqual([
			"p => T",
			"p => T | null",
			"v => string | undefined",
			"al => string",
			"k => unknown",
			"one => null",
			"a => string | null",
			"a => never",
			"m => Map<string, number> | null",
			"m => Map<string, number>",
			"a => string | null",
			"no => never",
			"a => string | null",
			"a => string | null",
			"e => unknown",
		]);
	});

	it("reads `!`, `&&`, `||`, and `?:`", () => {
		const code = `import { imp } from "x";
declare const a: string | null; declare const b: number | undefined;
if (a !== null && b !== undefined) { a; b; } else { a; b; }
if (a === null || b === undefined) { a; b; } else { a; b; }
if (!(a === null)) { a; } else { a; }
if ((a ?? b) !== null) { a; }
a !== null && a;
a === null || a;
a !== null ? a : 0;
a === null ? 0 : a;
(a !== null && b !== undefined) ? [a, b] : 0;
(a === null || b === undefined) ? 0 : [a, b];
a !== null ? imp() : 0;
a !== null && imp();`;

		expect(statements(code)).toEqual([
			"a => string",
			"b => number",
			"a => string | null",
			"b => number | undefined",
			"a => string | null",
			"b => number | undefined",
			"a => string",
			"b => number",
			"a => string",
			"a => null",
			"a => string | null",
			"a !== null && a => false | string",
			"a === null || a => true | string",
			"a !== null ? a : 0 => string | 0",
			"a === null ? 0 : a => 0 | string",
			"(a !== null && b !== undefined) ? [a, b] : 0 => (string | number)[] | 0",
			"(a === null || b === undefined) ? 0 : [a, b] => 0 | (string | number)[]",
			"a !== null ? imp() : 0 => unknown",
			"a !== null && imp() => unknown",
		]);
	});

	it("narrows what follows an `if` that leaves", () => {
		const code = `function f(x: string | null, y: number | undefined, z: string | null) {
	if (x === null) return;
	x;
	if (y === undefined) { throw new Error(); }
	y;
	for (;;) { if (z === null) break; z; }
	for (;;) { if (z === null) { continue; } z; }
	if (z !== null) { z; } else { return; }
	z;
}
function g(x: string | null) { if (x === null) { x; } x; if (x === null) { return; } else { return; } }
function h(x: string | null) { if (x === null) {} x; if (x !== null) { x; return; } x; }
function i(x: string | null) { if (x === null) return; }
function j(x: string | null) { if (x === null) { return; } else { x; } x; }
declare const t: string | null;
if (t === null) { throw new Error(); }
t;
namespace NS { t; }`;

		expect(statements(code)).toEqual([
			"x => string",
			"y => number",
			"z => string",
			"z => string",
			"z => string | null",
			"z => string | null",
			"x => null",
			"x => string | null",
			"x => string | null",
			"x => string",
			"x => null",
			"x => string",
			"x => string",
			"t => string",
			"t => string | null",
		]);
	});
});

describe("a narrowed name", () => {
	it("is read as declared from the first write on", () => {
		const code = `function f(x: string | null, c: boolean) {
	if (x !== null) { x; x = null; x; }
	if (x !== null) { while (c) { x; x = null; } }
	if (x !== null) { x; for (const i of [1]) { x; } do { x; } while (c); for (;;) { x; break; } }
	if (x !== null) { for (x of []) { x; } x; }
	if (x !== null) { for (const i in {}) { x; x = null; } do { x; x = null; } while (c); }
	if (x === null) return;
	x;
	x = null;
	x;
}
function w(x: string | null) { const set = () => { x = null; }; if (x !== null) { x; } }
function v() { var x: string | null = null as string | null; if (x !== null) { x; var x: string | null = null; x; } }`;

		expect(statements(code)).toEqual([
			"x => string",
			"x = null => null",
			"x => null",
			"x => string | null",
			"x = null => null",
			"x => string",
			"x => string",
			"x => string",
			"x => string",
			"x => string | null",
			"x => string | null",
			"x => string | null",
			"x = null => null",
			"x => string | null",
			"x = null => null",
			"x => string",
			"x = null => null",
			"x => null",
			"x = null => null",
			"x => string | null",
			"x => string",
			"x => null",
		]);
	});

	it("stays narrowed in a function expression only when nothing writes it", () => {
		const code = `function f(p: string | null, q: string | null) {
	q = q;
	if (p !== null && q !== null) {
		const arrow = () => { p; q; };
		const expression = function () { p; q; };
		function declared() { p; q; }
		class C { m() { p; } f = p; static { p; } }
		const o = { m() { p; } };
		const nested = () => () => { p; };
	}
}
declare const t: string | null; let v: string | null = t; const c: string | null = t;
if (t !== null && v !== null && c !== null) { const arrow = () => { t; v; c; }; }
function twice() { var d: string | null = t; var d: string | null; if (d !== null) { const g = () => { d; }; d; } }`;

		expect(statements(code)).toEqual([
			"q = q => string | null",
			"p => string",
			"q => string | null",
			"p => string",
			"q => string | null",
			"p => string | null",
			"q => string | null",
			"p => string | null",
			"p => string | null",
			"p => string",
			"p => string",
			"t => string",
			"v => string | null",
			"c => string",
			"d => string | null",
			"d => string",
		]);
	});

	it("is not narrowed in code that may never run", () => {
		const code = `declare const c: boolean; declare function fail(): never; declare function ok(): void; declare const k: 1 | 2;
function d1(x: string | null) { return; if (x !== null) { x; } }
function d2(x: string | null) { if (x === null) return; x; throw 1; x; }
function d3(x: string | null) { if (x === null) return; if (c) { return; } else { throw 1; } x; }
function d4(x: string | null) { if (x === null) return; for (;;) {} x; }
function d5(x: string | null) { if (x === null) return; for (;;) { if (c) break; } x; }
function d6(x: string | null) { if (x === null) return; while (true) { if (c) { break; } } x; }
function d7(x: string | null) { if (x === null) return; while (true) { switch (k) { case 1: break; } } x; }
function d8(x: string | null) { if (x === null) return; do { return; } while (c); x; }
function d9(x: string | null) { if (x === null) return; fail(); x; }
function d10(x: string | null) { if (x === null) return; ok(); x; }
function d11(x: string | null) { if (x === null) return; try { return; } finally {} x; }
function d12(x: string | null) { if (x === null) return; try { ok(); } catch { return; } x; }
function d13(x: string | null) { if (x === null) return; switch (k) { case 1: return; case 2: return; } x; }
function d14(x: string | null) { if (x === null) return; switch (k) { case 1: return; default: ok(); } x; }
function d15(x: string | null) { if (x === null) return; lbl: { break lbl; } x; }
function d16(x: string | null) { if (x !== null) { if (false) { x; } if (true) { x; } else { x; } while (false) { x; } for (; false; ) { x; } true ? x : x; false ? x : x; false && x; true || x; true && x; } }
function d17(x: string | null) { if (x === null) return; if (true) { return; } x; }
function d18(x: string | null) { if (x === null) return; { return; } x; }
function d19(x: string | null) { switch (k) { case 1: if (x === null) break; x; return; x; } }
function d20(x: string | null) { if (x === null) return; while (true) { return; break; } x; }
function d21(x: string | null) { if (x === null) return; do { if (c) break; } while (true); x; }
function d22(x: string | null) { if (x === null) return; for (;;) { if (c) { ok(); } else { break; } } x; }
function d23(x: string | null) { if (x === null) return; with (c) { return; } x; }
function d24(x: string | null) { if (x === null) return; switch (k) {} for (; c; ) { return; } while (c) { return; } x; }
function d25(x: string | null) { if (x === null) return; if (c) fail(); else return; x; }
function d26(x: string | null) { if (x === null) return; for (;;) { if (true) break; } x; }
function d27(x: string | null) { if (x === null) return; try { ok(); } catch { ok(); } finally { return; } x; }
function d28(x: string | null) { if (x === null) return; try { ok(); } finally { ok(); } x; }`;

		expect(statements(code)).toEqual([
			"x => string | null",
			"x => string",
			"x => string | null",
			"x => string | null",
			"x => string | null",
			"x => string",
			"x => string",
			"x => string | null",
			"x => string | null",
			"fail() => never",
			"x => string | null",
			"ok() => void",
			"x => string",
			"x => string | null",
			"ok() => void",
			"x => string | null",
			"x => string | null",
			"ok() => void",
			"x => string",
			"x => string | null",
			"x => string | null",
			"x => string",
			"x => string | null",
			"x => string | null",
			"x => string | null",
			"true ? x : x => string | null",
			"false ? x : x => string | null",
			"false && x => false | string | null",
			"true || x => true | string | null",
			"true && x => string",
			"x => string | null",
			"x => string | null",
			"x => string",
			"x => string | null",
			"x => string | null",
			"x => string",
			"ok() => void",
			"x => string",
			"x => string | null",
			"x => string",
			"fail() => never",
			"x => string | null",
			"x => string | null",
			"ok() => void",
			"ok() => void",
			"x => string | null",
			"ok() => void",
			"ok() => void",
			"x => string",
		]);
	});
});

describe("narrowing on typeof", () => {
	it("keeps the constituents `typeof` answers that way for", () => {
		const code = `declare const b: string | number | undefined; declare const o: { k: number } | null | string;
declare const f: (() => void) | string; declare const t: boolean | bigint | symbol;
declare const arr: string[] | [number] | string; declare const one: string;
if (typeof b === "string") { b; } else { b; }
if ("number" !== typeof b) { b; } else { b; }
if (typeof b == "undefined") { b; } else { b; }
if (typeof o === "object") { o; } else { o; }
if (typeof f === "function") { f; } else { f; }
if (typeof t === "boolean") { t; } else { t; }
if (typeof t === "bigint") { t; } else if (typeof t === "symbol") { t; } else { t; }
if (typeof arr === "object") { arr; } else { arr; }
if (typeof b === "nothing") { b; }
if (typeof b === 1) { b; }
if (typeof b === typeof o) { b; }
if (typeof o.length === "number") { o; }
if (typeof one === "number") { one; }
if (typeof b === "string" && typeof o === "string") { b; o; } else { b; o; }
if (typeof b === "string" || typeof b === "number") { b; } else { b; }
if (typeof window === "undefined") { b; }`;

		expect(statements(code)).toEqual([
			"b => string",
			"b => number | undefined",
			"b => string | undefined",
			"b => number",
			"b => undefined",
			"b => string | number",
			"o => { k: number } | null",
			"o => string",
			"f => () => void",
			"f => string",
			"t => boolean",
			"t => bigint | symbol",
			"t => bigint",
			"t => symbol",
			"t => boolean",
			"arr => string[] | [number]",
			"arr => string",
			"b => string | number | undefined",
			"b => string | number | undefined",
			"b => string | number | undefined",
			"o => { k: number } | null | string",
			"one => string",
			"b => string",
			"o => string",
			"b => string | number | undefined",
			"o => { k: number } | null | string",
			"b => string | number",
			"b => undefined",
			"b => string | number | undefined",
		]);
	});

	it("sorts a constituent only when all its values are of one kind", () => {
		const code = `import { Base } from "x";
interface I { a: 1 } interface J extends I { b: 2 } interface Call { (): void } interface Out extends Array<string> { x: 1 }
interface Lost extends Base { y: 1 } interface Box<T> { v: T } type Arr<T> = T[]; type Same<T> = T; type Fn = () => void;
class K { k = 1 } class L extends K { l = 1 } enum E { A } declare const u: unique symbol; type Str = "a" | \`b\${string}\`;
declare const v1: I | J | string; declare const v2: Call | K | L | 1; declare const v3: Out | Lost | string;
declare const v4: E | string | {}; declare const v5: Str | 1 | 1n | number; declare const v6: typeof u | string;
declare const v7: object | string; declare const v8: typeof K | string; declare const v9: Box<string> | string;
declare const v10: Arr<number> | Same<number> | string; declare const v11: Fn | Base | string; declare const v12: I[] | readonly string[] | Map<string, number> | string;
if (typeof v1 === "string") { v1; } else { v1; }
if (typeof v2 === "object") { v2; } else { v2; }
if (typeof v3 === "string") { v3; } else { v3; }
if (typeof v4 === "string") { v4; } else { v4; }
if (typeof v5 === "string") { v5; } else if (typeof v5 === "number") { v5; } else { v5; }
if (typeof v6 === "symbol") { v6; } else { v6; }
if (typeof v7 === "string") { v7; } else { v7; }
if (typeof v8 === "function") { v8; } else { v8; }
if (typeof v9 === "object") { v9; } else { v9; }
if (typeof v10 === "string") { v10; } else { v10; }
if (typeof v11 === "function") { v11; } else { v11; }
if (typeof v12 === "object") { v12; } else { v12; }`;

		expect(statements(code)).toEqual([
			"v1 => string",
			"v1 => I | J",
			"v2 => K | L",
			"v2 => Call | 1",
			"v3 => Out | Lost | string",
			"v3 => Out | Lost",
			"v4 => E | string | {}",
			"v4 => E | {}",
			"v5 => Str",
			"v5 => Str | number",
			"v5 => Str | 1n",
			"v6 => typeof u",
			"v6 => typeof u | string",
			"v7 => object | string",
			"v7 => object",
			"v8 => typeof K",
			"v8 => typeof K | string",
			"v9 => Box<string>",
			"v9 => string",
			"v10 => Same<number> | string",
			"v10 => Arr<number> | Same<number>",
			"v11 => Fn | Base",
			"v11 => Base | string",
			"v12 => I[] | readonly string[] | Map<string, number>",
			"v12 => Map<string, number> | string",
		]);
	});
});

describe("narrowing on truth", () => {
	it("takes out what is never true, or never false", () => {
		const code = `declare const a: string | null; declare const o: { k: 1 } | undefined | 0; declare const t: boolean;
declare const m: string | boolean | null; declare const y: symbol | (() => void) | "" | false | true;
declare const s: string; declare const al: Flag; type Flag = boolean;
if (a) { a; } else { a; }
if (o) { o; } else { o; }
if (t) { t; } else { t; }
if (!m) { m; } else { m; }
if (y) { y; } else { y; }
if (s) { s; } else { s; }
if (al) { al; } else { al; }
a && a; a || a; a ? a : 0; !a || a;
function f(x?: string, z?: { q: 1 }) { if (!x) return; x; if (z) { z; } else { z; } }
function g<T>(p: T | null) { if (p) { p; } else { p; } }`;

		expect(statements(code)).toEqual([
			"a => string",
			"a => string | null",
			"o => { k: 1 } | 0",
			"o => undefined | 0",
			"t => true",
			"t => false",
			"m => string | false | null",
			"m => string | true",
			'y => symbol | (() => void) | "" | true',
			'y => "" | false',
			"s => string",
			"s => string",
			"al => true",
			"al => false",
			"a && a => string | null",
			"a || a => string | null",
			"a ? a : 0 => string | 0",
			"!a || a => true | string",
			"x => string",
			"z => { q: 1 }",
			"z => undefined",
			"p => T",
			"p => T | null",
		]);
	});
});

describe("a getter that states no type", () => {
	it("is what its body returns", () => {
		const code = `class C { get v() { return 1; } get s() { return "a" as string; } static get st() { return true; } get both() { return this.v; } set both(x) {} get later() { return this.helper(); } helper() { return 1; } get ann(): string { return ""; } }
new C().v;
new C().s;
C.st;
new C().both;
new C().later;
new C().ann;
const o = { get g() { return 1; }, get h() { return [1]; } };
o.g;
o.h;
class D extends C { get w() { return this.v; } }
new D().w;`;

		expect(statements(code)).toEqual([
			"new C().v => number",
			"new C().s => string",
			"C.st => boolean",
			"new C().both => number",
			"new C().later => unknown",
			"new C().ann => string",
			"o.g => number",
			"o.h => number[]",
			"new D().w => number",
		]);
	});
});

describe("narrowing on a comparison with one value", () => {
	it("keeps what could be the value, and takes it out where it is not", () => {
		const code = `declare const x: "a" | "b" | number;
if (x === "a") { x; } else { x; }
if (x !== "a") { x; } else { x; }
if (x == "a") { x; }
if ("b" === x) { x; }
declare const n: 1 | 2 | 3;
if (n === 1) { n; } else { n; }
declare const s: string | number;
if (s === "a") { s; } else { s; }
declare const b: boolean | string;
if (b === true) { b; } else { b; }
declare const u: "a" | undefined;
if (u === "a") { u; } else { u; }
enum E { A, B }
declare const e: E | string;
if (e === E.A) { e; } else { e; }
declare const y: "a" | "b";
const k = "a";
if (y === k) { y; } else { y; }
declare const big: 1n | 2n;
if (big === 1n) { big; } else { big; }
if (x === "a" || x === "b") { x; } else { x; }
if (n === 1 || n === 2) { n; } else { n; }
declare const t: "a" | "b" | "c";
if (t !== "a" && t !== "b") { t; } else { t; }
if (x === 1) { x; } else { x; }`;

		expect(statements(code)).toEqual([
			'x => "a"',
			'x => "b" | number',
			'x => "b" | number',
			'x => "a"',
			'x => "a" | "b" | number',
			'x => "b"',
			"n => 1",
			"n => 2 | 3",
			's => "a"',
			"s => string | number",
			"b => true",
			"b => false | string",
			'u => "a"',
			"u => undefined",
			"e => E.A | string",
			"e => E | string",
			'y => "a"',
			'y => "b"',
			"big => 1n",
			"big => 2n",
			'x => "a" | "b"',
			"x => number",
			"n => 1 | 2",
			"n => 3",
			't => "c"',
			't => "a" | "b"',
			"x => 1",
			'x => "a" | "b" | number',
		]);
	});
});

describe("narrowing on instanceof and in", () => {
	it("takes out only what certainly is, or certainly is not, an instance or a holder of the member", () => {
		const code = `declare const x: Date | string;
if (x instanceof Date) { x; } else { x; }
class A { a = 1 } class B { b = 2 } class A2 extends A { c = 3 }
declare const ab: A | B;
if (ab instanceof A) { ab; ab.a; } else { ab; }
declare const aa: A | A2 | B;
if (aa instanceof A) { aa; } else { aa; }
if (aa instanceof A2) { aa; } else { aa; }
declare const v: { a: 1 } | { b: 2 };
if ("a" in v) { v; } else { v; }
declare const w: { a: 1 } | { b: 2; a?: 3 } | { c: 3 };
if ("a" in w) { w; } else { w; }
declare const un: unknown;
if (un instanceof Date) { un; }
declare const e: Error | string | null;
if (e instanceof Error) { e; e.message; } else { e; }
if (!(x instanceof Date)) { x; } else { x; }
declare const arr: string[] | string;
if (arr instanceof Array) { arr; } else { arr; }
declare const m: Map<string, number> | Set<string>;
if (m instanceof Map) { m; } else { m; }`;

		expect(statements(code)).toEqual([
			"x => Date",
			"x => string",
			"ab => A",
			"ab.a => number",
			"ab => B",
			"aa => A | A2",
			"aa => B",
			"aa => A2",
			"aa => A | B",
			"v => { a: 1 }",
			"v => { b: 2 }",
			"w => { a: 1 } | { b: 2; a?: 3 }",
			"w => { b: 2; a?: 3 } | { c: 3 }",
			"un => Date",
			"e => Error",
			"e.message => string",
			"e => string | null",
			"x => string",
			"x => Date",
			"arr => string[]",
			"arr => string",
			"m => Map<string, number>",
			"m => Set<string>",
		]);
	});
});

describe("narrowing by a member that tells constituents apart", () => {
	it("keeps the constituents whose member may still be what the test leaves", () => {
		const code = `declare const s: { kind: "a"; x: number } | { kind: "b"; y: string };
if (s.kind === "a") { s; s.x; } else { s; s.y; }
if (s.kind !== "a") { s; } else { s; }
type R = { ok: true; value: number } | { ok: false; error: string };
declare const r: R;
if (r.ok) { r; r.value; } else { r; r.error; }
if (!r.ok) { r.error; } else { r.value; }
if (r.ok === true) { r; } else { r; }
declare const t: { type: 1; a: string } | { type: 2; b: number } | { type: 3; c: boolean };
if (t.type === 1) { t; } else { t; }
if (t.type === 1 || t.type === 2) { t; } else { t; }
declare const n: { kind: "a"; x: number } | { kind: string; z: boolean };
if (n.kind === "a") { n; } else { n; }
declare const o: { v: string } | { v: undefined };
if (o.v === undefined) { o; } else { o; }
if (o.v) { o; } else { o; }
interface Sq { kind: "sq"; size: number } interface Ci { kind: "ci"; r: number }
declare const sh: Sq | Ci;
if (sh.kind === "sq") { sh; sh.size; } else { sh; sh.r; }`;

		expect(statements(code)).toEqual([
			's => { kind: "a"; x: number }',
			"s.x => number",
			's => { kind: "b"; y: string }',
			"s.y => string",
			's => { kind: "b"; y: string }',
			's => { kind: "a"; x: number }',
			"r => { ok: true; value: number }",
			"r.value => number",
			"r => { ok: false; error: string }",
			"r.error => string",
			"r.error => string",
			"r.value => number",
			"r => { ok: true; value: number }",
			"r => { ok: false; error: string }",
			"t => { type: 1; a: string }",
			"t => { type: 2; b: number } | { type: 3; c: boolean }",
			"t => { type: 1; a: string } | { type: 2; b: number }",
			"t => { type: 3; c: boolean }",
			'n => { kind: "a"; x: number } | { kind: string; z: boolean }',
			'n => { kind: "a"; x: number } | { kind: string; z: boolean }',
			"o => { v: undefined }",
			"o => { v: string }",
			"o => { v: string }",
			"o => { v: string } | { v: undefined }",
			"sh => Sq",
			"sh.size => number",
			"sh => Ci",
			"sh.r => number",
		]);
	});
});

describe("narrowing by a call through a type predicate", () => {
	it("narrows the argument the predicate is about, in a test and after an assertion", () => {
		const code = `declare function isString(v: unknown): v is string;
declare function assertString(v: unknown): asserts v is string;
declare function assertTruthy(v: unknown): asserts v;
declare const x: string | number;
if (isString(x)) { x; } else { x; }
declare const y: string | number;
assertString(y);
y;
declare const z: string | null;
assertTruthy(z);
z;
declare const u: unknown;
if (isString(u)) { u; } else { u; }
declare const arr: string[] | string;
if (Array.isArray(arr)) { arr; } else { arr; }
class K { isReady(): this is K & { ready: true } { return true; } }
const isNum = (v: string | number) => typeof v === "number";
declare const w: string | number;
if (isNum(w)) { w; } else { w; }
if (!isString(x)) { x; } else { x; }
declare const q: string | number | null;
if (isString(q) || q === null) { q; } else { q; }
declare function isA(v: string | number): v is "a";
if (isA(x)) { x; } else { x; }`;

		expect(statements(code)).toEqual([
			"x => string",
			"x => number",
			"assertString(y) => void",
			"y => string",
			"assertTruthy(z) => void",
			"z => string",
			"u => string",
			"u => unknown",
			"arr => string[]",
			"arr => string",
			"w => number",
			"w => string",
			"x => number",
			"x => string",
			"q => string | null",
			"q => number",
			'x => "a"',
			"x => string | number",
		]);
	});
});

describe("narrowing a property read", () => {
	it("narrows the read wherever it is written the same way, up to the first write", () => {
		const code = `declare const o: { v: string | null; n: { d: number | undefined } };
if (o.v !== null) { o.v; } else { o.v; }
if (o.n.d !== undefined) { o.n.d; }
if (typeof o.v === "string") { o.v; }
if (o.v) { o.v; }
class C { v: string | null = null; m() { if (this.v !== null) { this.v; } else { this.v; } if (this.v) { this.v; } } }
declare let mo: { v: string | null };
if (mo.v !== null) { mo.v; mo = { v: null }; mo.v; }
if (o.v !== null) { f(); o.v; }
declare function f(): void;
declare const arr: (string | null)[];
if (arr[0] !== null) { arr[0]; }
declare const key: string;
declare const rec: Record<string, string | null>;
if (rec[key] !== null) { rec[key]; }
if (o.v !== null && o.v.length > 1) { o.v; }
declare const p: { v: string | null };
if (p.v !== null) { p.v = null; p.v; }`;

		expect(statements(code)).toEqual([
			"o.v => string",
			"o.v => null",
			"o.n.d => number",
			"o.v => string",
			"o.v => string",
			"this.v => string",
			"this.v => null",
			"this.v => string",
			"mo.v => string",
			"mo = { v: null } => { v: null }",
			"mo.v => string | null",
			"f() => void",
			"o.v => string",
			"arr[0] => string",
			"rec[key] => unknown",
			"o.v => string",
			"p.v = null => null",
			"p.v => null",
		]);
	});
});

describe("a narrowing carried past the code its test guards", () => {
	it("follows an assignment, a loop's test, and what two branches leave", () => {
		const code = `declare let x: string | null;
if (x === null) { x = ""; }
x;
declare let w: string | null;
while (w !== null) { w; w = null; }
w;
let a: string | null = "a";
a;
let b: string | number = 1;
b;
b = "s";
b;
declare let c: string | null;
if (c === null) { c = "d"; } else { c; }
c;
declare const d: "a" | "b" | "c";
switch (d) { case "a": d; break; case "b": d; break; default: d; }
declare let e: string | null;
for (; e !== null; ) { e; break; }
do { e; } while (e !== null);
declare let g: string | number | null;
if (typeof g === "string") { g; } else if (g === null) { g; } else { g; }
g;
declare let h: string | null;
if (h === null) { throw new Error(); }
h;
declare let i: string | undefined;
i = "x";
i;
i = undefined;
i;
declare let j: string | null;
j ??= "d";
j;
declare let k: string | null;
if (!k) { k = "z"; }
k;
declare let m: string | number | null;
if (typeof m === "string") { m = 1; } else if (m === null) { m = 2; }
m;
declare let q: string | null;
for (let i = 0; q !== null && i < 3; i++) { q; }
do { q = null; } while (q !== null);
q;
declare let r: string | null;
while (r !== null) { if (r.length > 2) { break; } r = null; }
r;`;

		expect(statements(code)).toEqual([
			'x = "" => ""',
			"x => string",
			"w => string",
			"w = null => null",
			"w => null",
			"a => string",
			"b => number",
			'b = "s" => "s"',
			"b => string",
			'c = "d" => "d"',
			"c => string",
			"c => string",
			'd => "a"',
			'd => "b"',
			'd => "c"',
			"e => string",
			"e => string | null",
			"g => string",
			"g => null",
			"g => number",
			"g => string | number | null",
			"h => string",
			'i = "x" => "x"',
			"i => string",
			"i = undefined => undefined",
			"i => undefined",
			'j ??= "d" => string',
			"j => string",
			'k = "z" => "z"',
			"k => string",
			"m = 1 => 1",
			"m = 2 => 2",
			"m => number",
			"q => string",
			"q = null => null",
			"q => null",
			"r = null => null",
			"r => string | null",
		]);
	});

	it("narrows each clause of a switch by its case", () => {
		const code = `declare const s: { kind: "a"; x: number } | { kind: "b"; y: string };
declare const x: "a" | "b" | number;
switch (x) { case "a": x; break; case "b": x; break; default: x; }
switch (x) { case "a": case "b": x; break; case 1: x; default: x; }
x;
switch (s.kind) { case "a": s; s.x; break; case "b": s; s.y; break; }`;

		expect(statements(code)).toEqual([
			'x => "a"',
			'x => "b"',
			"x => number",
			'x => "a" | "b"',
			"x => 1",
			"x => number",
			'x => "a" | "b" | number',
			's => { kind: "a"; x: number }',
			"s.x => number",
			's => { kind: "b"; y: string }',
			"s.y => string",
		]);
	});
});

describe("narrowing that never says less than the checker", () => {
	it("narrows to a class that may be a kind of the value, and leaves alone what a test leaves nothing of", () => {
		const code = `class A { a = 1; }
class C extends A { c = true; }
interface HasA { a: number }
declare const ad: A | Date;
declare const sized: { size: number } | string[];
declare const h: HasA | string;
declare const a: A;
declare function isC(v: unknown): v is C;
if (ad instanceof C) { ad; } else { ad; }
if (sized instanceof Map) { sized; } else { sized; }
if (h instanceof C) { h; } else { h; }
if (a instanceof C) { a; } else { a; }
if (isC(ad)) { ad; } else { ad; }
if (sized instanceof Array) { sized; } else { sized; }
if ("length" in sized) { sized; } else { sized; }
if ("size" in sized) { sized; } else { sized; }`;

		expect(statements(code)).toEqual([
			"ad => C",
			"ad => A | Date",
			"sized => Map",
			"sized => { size: number } | string[]",
			"h => C",
			"h => HasA | string",
			"a => C",
			"a => A",
			"ad => C",
			"ad => A | Date",
			"sized => string[]",
			"sized => { size: number }",
			"sized => string[]",
			"sized => { size: number }",
			"sized => { size: number }",
			"sized => string[]",
		]);
	});

	it("stays as wide as it was where instanceof, in, or a predicate leaves no constituent", () => {
		const code = `class A { a = 1; }
class B { b = "x"; }
class C extends A { c = true; }
declare const ab: A | B;
declare const o: { p: A | B; q?: { r: string | null }; list: (string | null)[] };
declare const s: string | number;
declare const d: Date | string[] | Map<string, number>;
declare const t: { kind: "a"; v: number } | { kind: "b"; w: string };
declare const flag: boolean;
declare const u: { x: string } | { y: number } | { [k: string]: boolean };
declare function isA(v: unknown): v is A;
declare function both(first: number, v: A | B): v is A;
class Box { isFull(): this is Full { return true; } }
class Full extends Box { content = 1; }
declare const box: Box;
if (ab instanceof A) { if (ab instanceof B) { ab; } }
if (!(ab instanceof A) && !(ab instanceof B)) { ab; }
if (o.p instanceof A) { o.p; }
if (ab instanceof C) { ab; } else { ab; }
if (d instanceof Date) { d; } else { d; }
if (d instanceof Array) { d; } else { d; }
if (d instanceof Map) { d; } else { d; }
if (d instanceof Object) { d; }
if (s instanceof Object) { s; }
if ("a" in ab) { ab; } else { ab; }
if ("zzz" in ab) { ab; } else { ab; }
if ("toString" in ab) { ab; }
if ("x" in u) { u; } else { u; }
if ("kind" in t) { t; } else { t; }
if (t.kind === "a") { if (t.kind === "b") { t; } }
if (t.kind !== "a" && t.kind !== "b") { t; }
if (flag === true) { flag; } else { flag; }
if (flag !== false) { flag; } else { flag; }
if (isA(ab)) { ab; } else { ab; }
if (both(1, ab)) { ab; } else { ab; }
if (isA(o.p)) { o.p; }
if (box.isFull()) { box; } else { box; }
if (o.q?.r !== null) { o.q?.r; }
if (o["p"] instanceof A) { o["p"]; }
if (o.q !== undefined) { o.q; if (o.q.r !== null) { o.q.r; delete o.q; o.q; } }
if (o.q !== undefined && o.q.r !== null) { ({ q: o.q } = { q: undefined }); o.q; }
if (o.q !== undefined) { [o.q] = [undefined]; o.q; }
if (o.q !== undefined) { ({ ...o.q } = { r: "" }); o.q; }
if (o.q !== undefined) { ({ q: o.q = undefined } = {}); o.q; }
if (o.q !== undefined) { [...o.list] = []; o.q; }
if (o.q !== undefined) { o.q = undefined; o.q; }
if (o.q !== undefined) { for (o.q of [undefined]) { o.q; } o.q; }
if (typeof s === "string") { s; } else if (typeof s === "number") { s; } else { s; }
if (s === 1 || s === "a") { s; } else { s; }`;

		expect(statements(code)).toEqual([
			"ab => A",
			"ab => never",
			"o.p => A",
			"ab => C",
			"ab => A | B",
			"d => Date",
			"d => string[] | Map<string, number>",
			"d => string[]",
			"d => Date | Map<string, number>",
			"d => Map<string, number>",
			"d => Date | string[]",
			"d => Date | string[] | Map<string, number>",
			"s => string | number",
			"ab => A",
			"ab => B",
			"ab => A | B",
			"ab => A | B",
			"ab => A | B",
			"u => { x: string } | { [key: string]: boolean }",
			"u => { y: number } | { [key: string]: boolean }",
			't => { kind: "a"; v: number } | { kind: "b"; w: string }',
			"t => never",
			't => { kind: "a"; v: number }',
			't => { kind: "b"; w: string }',
			"flag => true",
			"flag => false",
			"flag => true",
			"flag => false",
			"ab => A",
			"ab => B",
			"ab => A",
			"ab => B",
			"o.p => A",
			"box => Full",
			"box => Box",
			"o.q?.r => string | undefined",
			'o["p"] => A',
			"o.q => { r: string | null }",
			"o.q.r => string",
			"delete o.q => boolean",
			"o.q => { r: string | null } | undefined",
			"{ q: o.q } = { q: undefined } => { q: undefined }",
			"o.q => { r: string | null } | undefined",
			"[o.q] = [undefined] => [undefined]",
			"o.q => { r: string | null } | undefined",
			'{ ...o.q } = { r: "" } => { r: string }',
			"o.q => { r: string | null } | undefined",
			"{ q: o.q = undefined } = {} => {}",
			"o.q => { r: string | null } | undefined",
			"[...o.list] = [] => unknown[]",
			"o.q => { r: string | null }",
			"o.q = undefined => undefined",
			"o.q => undefined",
			"o.q => { r: string | null } | undefined",
			"o.q => { r: string | null } | undefined",
			"s => string",
			"s => number",
			"s => number",
			's => 1 | "a"',
			"s => string | number",
		]);
	});
});

describe("narrowing an any", () => {
	it("makes it the primitive typeof names", () => {
		const code = `declare const v: any; declare let w: any; declare const o: { p: any };
if (typeof v === "string") { v; v.length; } else { v; }
if (typeof v === "number") { v; }
if (typeof v === "boolean") { v; }
if (typeof v === "bigint") { v; }
if (typeof v === "symbol") { v; }
if (typeof v === "undefined") { v; }
if (typeof v !== "string") { v; } else { v; }
if (typeof w === "string") { w; }
if (typeof o.p === "string") { o.p; }
if (typeof v === "string" || typeof v === "number") { v; }
if (typeof v === "string" && v) { v; }
function g(x: any) { if (typeof x === "string") { x; return; } x; }`;

		expect(statements(code)).toEqual([
			"v => string",
			"v.length => number",
			"v => any",
			"v => number",
			"v => boolean",
			"v => bigint",
			"v => symbol",
			"v => undefined",
			"v => any",
			"v => string",
			"w => string",
			"o.p => string",
			"v => string | number",
			"v => string",
			"x => string",
			"x => any",
		]);
	});

	it("makes it the instance instanceof names", () => {
		const code = `declare const v: any; class C { c = 1; }
if (v instanceof C) { v; v.c; } else { v; }
if (v instanceof Date) { v; }
if (v instanceof Error) { v; }`;

		expect(statements(code)).toEqual([
			"v => C",
			"v.c => number",
			"v => any",
			"v => Date",
			"v => Error",
		]);
	});

	it("leaves it any under every other test", () => {
		const code = `declare const v: any;
if (typeof v === "object") { v; }
if (typeof v === "function") { v; }
if (v instanceof Object) { v; }
if (v instanceof Function) { v; }
if (v === null) { v; } else { v; }
if (v === undefined) { v; }
if (v == null) { v; } else { v; }
if (v) { v; } else { v; }
if (v === "a") { v; }
if ("a" in v) { v; }`;

		expect(statements(code)).toEqual([
			"v => any",
			"v => any",
			"v => any",
			"v => any",
			"v => any",
			"v => any",
			"v => any",
			"v => any",
			"v => any",
			"v => any",
			"v => any",
			"v => any",
			"v => any",
		]);
	});
});

describe("narrowing by a switch on typeof", () => {
	it("reads each case as a typeof comparison", () => {
		const code = `declare const x: string | number | null | (() => void) | { a: 1 };
switch (typeof x) { case "string": x; break; case "number": x; break; case "object": x; break; default: x; }
x;
switch (typeof x) { default: x; break; case "string": x; }`;

		expect(statements(code)).toEqual([
			"x => string",
			"x => number",
			"x => null | { a: 1 }",
			"x => () => void",
			"x => string | number | null | (() => void) | { a: 1 }",
			"x => number | null | (() => void) | { a: 1 }",
			"x => string",
		]);
	});

	it("narrows an any and a property read", () => {
		const code = `declare const v: any; declare const o: { p: string | number | boolean };
switch (typeof v) { case "string": v; break; case "number": v; break; default: v; }
switch (typeof o.p) { case "string": o.p; break; case "number": o.p; break; default: o.p; }`;

		expect(statements(code)).toEqual([
			"v => string",
			"v => number",
			"v => any",
			"o.p => string",
			"o.p => number",
			"o.p => boolean",
		]);
	});

	it("says nothing more than its cases do", () => {
		const code = `declare const x: string | number | null; declare const k: string;
switch (typeof x) { case "string": case "number": x; break; default: x; }
switch (typeof x) { case "string": x; case "number": x; break; }
switch (typeof x) { case "nope": x; break; case k: x; break; case 1 as any: x; break; default: x; }`;

		expect(statements(code)).toEqual([
			"x => string | number",
			"x => null",
			"x => string",
			"x => string | number",
			"x => string | number | null",
			"x => string | number | null",
			"x => string | number | null",
			"x => string | number | null",
		]);
	});
});

describe("narrowing a property read by instanceof, in, and a type predicate", () => {
	it("narrows the read wherever it is written the same way", () => {
		const code = `class A { a = 1; } class B { b = ""; }
declare const o: { p: A | B; q: string | number | null; r: { k: 1 } | { j: 2 }; deep: { p: A | B } };
declare function isA(x: unknown): x is A;
declare function isStr(x: unknown): x is string;
if (o.p instanceof A) { o.p; o.p.a; } else { o.p; }
if (isA(o.p)) { o.p; } else { o.p; }
if (isStr(o.q)) { o.q; } else { o.q; }
if ("k" in o.r) { o.r; } else { o.r; }
if (o.deep.p instanceof B) { o.deep.p; }
if (!(o.p instanceof A)) { o.p; }
if (o.p instanceof A && o.q) { o.p; o.q; }`;

		expect(statements(code)).toEqual([
			"o.p => A",
			"o.p.a => number",
			"o.p => B",
			"o.p => A",
			"o.p => B",
			"o.q => string",
			"o.q => number | null",
			"o.r => { k: 1 }",
			"o.r => { j: 2 }",
			"o.deep.p => B",
			"o.p => B",
			"o.p => A",
			"o.q => string | number",
		]);
	});

	it("narrows it after a call that asserts", () => {
		const code = `class A { a = 1; } class B { b = ""; }
declare const o: { p: A | B; q: string | number | null };
declare function assertA(x: unknown): asserts x is A;
declare function assertOk(x: unknown): asserts x;
function f() { assertA(o.p); o.p; }
function g() { assertOk(o.q); o.q; }`;

		expect(statements(code)).toEqual([
			"assertA(o.p) => void",
			"o.p => A",
			"assertOk(o.q) => void",
			"o.q => string | number",
		]);
	});

	it("ends with a write to the property", () => {
		const code = `class A { a = 1; } class B { b = ""; }
declare function isA(x: unknown): x is A;
function h(m: { p: A | B }) { if (m.p instanceof A) { m.p; m.p = new B(); } if (isA(m.p)) { m = { p: new B() }; m.p; } }`;

		expect(statements(code)).toEqual([
			"m.p => A",
			"m.p = new B() => B",
			"m = { p: new B() } => { p: B }",
			"m.p => A | B",
		]);
	});
});

describe("narrowing the receiver of a this predicate", () => {
	it("narrows what the method is called on", () => {
		const code = `class Box { v = 1; isFull(): this is Full { return true; } }
class Full extends Box { w = 2; }
interface Sh { isSq(): this is Sq; } interface Sq extends Sh { side: number }
declare const box: Box; declare const h2: { box: Box }; declare const sh: Sh;
if (box.isFull()) { box; box.w; } else { box; }
if (h2.box.isFull()) { h2.box; }
if (!box.isFull()) { box; } else { box; }
if (sh.isSq()) { sh; sh.side; }
box;`;

		expect(statements(code)).toEqual([
			"box => Full",
			"box.w => number",
			"box => Box",
			"h2.box => Full",
			"box => Box",
			"box => Full",
			"sh => Sq",
			"sh.side => number",
			"box => Box",
		]);
	});

	it("narrows nothing it is not called on by name", () => {
		const code = `class Box { v = 1; isFull(): this is Full { return true; } }
class Full extends Box { w = 2; }
declare const box: Box; declare function mk(): Box; declare const list: Box[];
if (mk().isFull()) { box; }
if (list[0].isFull()) { list[0]; }
const full = box.isFull;
if (full()) { box; }`;

		expect(statements(code)).toEqual([
			"box => Box",
			"list[0] => Full",
			"box => Box",
		]);
	});

	it("says the declared type again after both branches", () => {
		const code = `class A { v = 1; }
class C extends A { w = 2; }
declare const a: A;
if (a instanceof C) { a; } else { a; }
a;`;

		expect(statements(code)).toEqual(["a => C", "a => A", "a => A"]);
	});
});

describe("narrowing a property read by an assignment to it", () => {
	it("leaves the property what was assigned", () => {
		const code = `class A { a = 1; } class B { b = ""; }
declare const o: { q?: string; p: string | number; r: A | B; n: { d: string | null }; arr: (string | number)[] };
function f1() { o.q = undefined; o.q; }
function f2() { o.p = 1; o.p; o.p = "x"; o.p; }
function f3() { o.r = new B(); o.r; }
function f4() { o.n.d = null; o.n.d; }
function f9() { o["p"] = 1; o.p; o["p"]; }
function f10() { o.arr[0] = 1; o.arr[0]; }
class K { v: string | null = null; set() { this.v = "x"; this.v; } }
function f15() { let x: { p: string | number } = { p: 1 }; x.p = "s"; x.p; }`;

		expect(statements(code)).toEqual([
			"o.q = undefined => undefined",
			"o.q => undefined",
			"o.p = 1 => 1",
			"o.p => number",
			'o.p = "x" => "x"',
			"o.p => string",
			"o.r = new B() => B",
			"o.r => B",
			"o.n.d = null => null",
			"o.n.d => null",
			'o["p"] = 1 => 1',
			"o.p => number",
			'o["p"] => number',
			"o.arr[0] = 1 => 1",
			"o.arr[0] => number",
			'this.v = "x" => "x"',
			"this.v => string",
			'x.p = "s" => "s"',
			"x.p => string",
		]);
	});

	it("ends where the property or what it goes through is written again", () => {
		const code = `declare const o: { p: string | number; n: { d: string | null }; s: string };
function f4() { o.n.d = null; o.n = { d: "x" }; o.n.d; }
function f7() { o.p = 1; if (o.s) { o.p; } o.p; }
function f8() { o.p = 1; const g = () => o.p; g; }
function f11(m: { p: string | number }) { m.p = 1; m.p; m = { p: "s" }; m.p; }
function f13() { if (typeof o.p === "string") { o.p; o.p = 1; o.p; } o.p; }`;

		expect(statements(code)).toEqual([
			"o.n.d = null => null",
			'o.n = { d: "x" } => { d: string }',
			"o.n.d => string | null",
			"o.p = 1 => 1",
			"o.p => number",
			"o.p => number",
			"o.p = 1 => 1",
			"g => () => string | number",
			"m.p = 1 => 1",
			"m.p => number",
			'm = { p: "s" } => { p: string }',
			"m.p => string | number",
			"o.p => string",
			"o.p = 1 => 1",
			"o.p => number",
			"o.p => number",
		]);
	});

	it("says nothing where the value could be any of the property's types", () => {
		const code = `declare const o: { p: string | number; s: string };
declare function mk(): string | number;
function f5() { o.p = mk(); o.p; }
function f6() { o.s = "x"; o.s; }
function f14() { o.p = 1 as any; o.p; }`;

		expect(statements(code)).toEqual([
			"o.p = mk() => string | number",
			"o.p => string | number",
			'o.s = "x" => "x"',
			"o.s => string",
			"o.p = 1 as any => any",
			"o.p => string | number",
		]);
	});
});

describe("narrowing by a compound assignment", () => {
	it("leaves the target what ??=, ||=, and &&= make of it", () => {
		const code = `declare const o: { p: string | null; c?: number[] };
function f1(n: string | null) { n ??= "d"; n; }
function f2(n: string | null | undefined) { n ||= "d"; n; }
function f3(n: string | null) { n &&= "d"; n; }
function f4(n: number | undefined) { n ??= 0; n; }
function f5() { o.p ??= "d"; o.p; }
function f6() { o.c ??= []; o.c; }
function f7(n: string | null, m: string | null) { n ??= m; n; }
function f13(x: { a: 1 } | null) { x ||= { a: 1 }; x; x &&= null; x; }
function g8(s: string | undefined, d: string) { s ||= d; s; }
function g9(n: string | null) { n = null; n ??= "d"; n; }`;

		expect(statements(code)).toEqual([
			'n ??= "d" => string',
			"n => string",
			'n ||= "d" => string',
			"n => string",
			'n &&= "d" => string | null',
			"n => string | null",
			"n ??= 0 => number",
			"n => number",
			'o.p ??= "d" => string',
			"o.p => string",
			"o.c ??= [] => number[]",
			"o.c => number[]",
			"n ??= m => string | null",
			"n => string | null",
			"x ||= { a: 1 } => { a: 1 }",
			"x => { a: 1 }",
			"x &&= null => null",
			"x => null",
			"s ||= d => string",
			"s => string",
			"n = null => null",
			'n ??= "d" => string',
			"n => string",
		]);
	});

	it("types the arithmetic ones by the target as it stands", () => {
		const code = `function g6() { let t = 1; t -= 1; t; t **= 2; t; }
function g7(k: string) { k += 1; k; }
function g5(x: bigint | null) { x ??= 1n; x; x *= 2n; x; }
function g10(m: { p: string | number }) { m.p = 1; m.p += 1; m.p; if (typeof m.p === "number") { m.p -= 1; m.p; } }
function g11(n: number | null) { if (n !== null) { n += 1; n; } }
function g12(n: number | string) { n += 1; n; }`;

		expect(statements(code)).toEqual([
			"t -= 1 => number",
			"t => number",
			"t **= 2 => number",
			"t => number",
			"k += 1 => string",
			"k => string",
			"x ??= 1n => bigint",
			"x => bigint",
			"x *= 2n => bigint",
			"x => bigint",
			"m.p = 1 => 1",
			"m.p += 1 => number",
			"m.p => number",
			"m.p -= 1 => number",
			"m.p => number",
			"n += 1 => number",
			"n => number",
			"n += 1 => unknown",
			"n => number | string",
		]);
	});

	it("makes a boolean the one assigned", () => {
		const code = `declare const o: { f: boolean };
function g1() { let b: boolean = true; b; b = false; b; }
function g2(b: boolean) { b = true; b; if (b) { b; } }
function g3() { o.f = true; o.f; }
function f8(b: boolean) { b ||= true; b; b &&= false; b; }`;

		expect(statements(code)).toEqual([
			"b => true",
			"b = false => false",
			"b => false",
			"b = true => true",
			"b => true",
			"b => true",
			"o.f = true => true",
			"o.f => true",
			"b ||= true => true",
			"b => true",
			"b &&= false => false",
			"b => false",
		]);
	});

	it("reads one made inside an expression, and says nothing of a target it cannot type", () => {
		const code = `declare const o: { c?: number[] };
function f9(n: string | null) { const r = (n ??= "d"); r; n; }
function f6() { (o.c ??= []).push(1); o.c; }
function f15(u: unknown) { u ??= 1; u; }
function f16(a: any) { a ??= 1; a; }
function f18() { missing ??= 1; other += 1; }`;

		expect(statements(code)).toEqual([
			"r => string",
			"n => string",
			"(o.c ??= []).push(1) => number",
			"o.c => number[]",
			"u ??= 1 => unknown",
			"u => unknown",
			"a ??= 1 => any",
			"a => any",
			"missing ??= 1 => unknown",
			"other += 1 => unknown",
		]);
	});
});

describe("narrowing through an optional chain", () => {
	it("narrows the read, and what a ?. follows where the chain ran", () => {
		const code = `declare const o: { q?: { r: string | null; s?: { t: number | undefined } } };
if (o.q?.r !== null) { o.q?.r; o.q; }
if (o.q?.r !== undefined) { o.q; o.q.r; o.q?.r; }
if (o.q?.r === undefined) { o.q; } else { o.q; o.q.r; }
if (o.q?.r) { o.q; o.q.r; } else { o.q; }
if (typeof o.q?.r === "string") { o.q; o.q.r; o.q?.r; }
if (o.q?.r === "x") { o.q; o.q.r; }
if (o.q?.r != null) { o.q; o.q.r; }
if (o.q?.r == null) { o.q; }
if (o.q?.r === null) { o.q; o.q?.r; }
if (o.q?.s?.t !== undefined) { o.q; o.q.s; o.q.s.t; }`;

		expect(statements(code)).toEqual([
			"o.q?.r => string | undefined",
			"o.q => { r: string | null; s?: { t: number | undefined } } | undefined",
			"o.q => { r: string | null; s?: { t: number | undefined } }",
			"o.q.r => string | null",
			"o.q?.r => string | null",
			"o.q => { r: string | null; s?: { t: number | undefined } } | undefined",
			"o.q => { r: string | null; s?: { t: number | undefined } }",
			"o.q.r => string | null",
			"o.q => { r: string | null; s?: { t: number | undefined } }",
			"o.q.r => string",
			"o.q => { r: string | null; s?: { t: number | undefined } } | undefined",
			"o.q => { r: string | null; s?: { t: number | undefined } }",
			"o.q.r => string",
			"o.q?.r => string",
			"o.q => { r: string | null; s?: { t: number | undefined } }",
			'o.q.r => "x"',
			"o.q => { r: string | null; s?: { t: number | undefined } }",
			"o.q.r => string",
			"o.q => { r: string | null; s?: { t: number | undefined } } | undefined",
			"o.q => { r: string | null; s?: { t: number | undefined } }",
			"o.q?.r => null",
			"o.q => { r: string | null; s?: { t: number | undefined } }",
			"o.q.s => { t: number | undefined }",
			"o.q.s.t => number",
		]);
	});

	it("narrows the name a chain starts at", () => {
		const code = `declare const u: { a: string; b?: { c: number } } | undefined;
declare const n: { k: "x"; v: number } | { k: "y"; w: string } | null;
if (u?.a) { u; } else { u; }
if (u?.a !== undefined) { u; }
if (u?.a === "z") { u; u.a; }
if (typeof u?.a === "string") { u; }
if (u?.a.length) { u; }
if (u?.a instanceof Object) { u; }
if (u?.b?.c === 1) { u; u.b; u.b.c; } else { u; }
if (n?.k === "x") { n; n.v; } else { n; }
if (u?.["a"]) { u; }
function f(p?: { z: { y: string | null } }) { if (p?.z.y) { p; p.z.y; } if (p?.z.y === null) { p; } }`;

		expect(statements(code)).toEqual([
			"u => { a: string; b?: { c: number } }",
			"u => { a: string; b?: { c: number } } | undefined",
			"u => { a: string; b?: { c: number } }",
			"u => { a: string; b?: { c: number } }",
			'u.a => "z"',
			"u => { a: string; b?: { c: number } }",
			"u => { a: string; b?: { c: number } }",
			"u => { a: string; b?: { c: number } }",
			"u => { a: string; b?: { c: number } }",
			"u.b => { c: number }",
			"u.b.c => 1",
			"u => { a: string; b?: { c: number } } | undefined",
			'n => { k: "x"; v: number }',
			"n.v => number",
			'n => { k: "y"; w: string } | null',
			"u => { a: string; b?: { c: number } }",
			"p => { z: { y: string | null } }",
			"p.z.y => string",
			"p => { z: { y: string | null } }",
		]);
	});

	it("says nothing of the chain where undefined goes the same way", () => {
		const code = `declare const u: { a: string } | undefined;
if (u?.a !== "z") { u; }
if (u?.a === undefined) { u; }
if (u?.a == undefined) { u; }
if (!u?.a) { u; }
if (typeof u?.a !== "string") { u; }
if (typeof u?.a === "undefined") { u; } else { u; }
switch (u?.a) { case "z": u; break; case undefined: u; break; default: u; }`;

		expect(statements(code)).toEqual([
			"u => { a: string } | undefined",
			"u => { a: string } | undefined",
			"u => { a: string } | undefined",
			"u => { a: string } | undefined",
			"u => { a: string } | undefined",
			"u => { a: string } | undefined",
			"u => { a: string }",
			"u => { a: string }",
			"u => { a: string } | undefined",
			"u => { a: string } | undefined",
		]);
	});

	it("reads a call at the end of a chain", () => {
		const code = `declare const o: { m?: () => string | null; arr?: (string | null)[]; f?: { g(): number | undefined } };
class Box { isFull(): this is Full { return true; } } class Full extends Box { w = 1; }
declare const box: Box | undefined;
if (o.m?.()) { o.m; } else { o.m; }
if (o.arr?.[0]) { o.arr; o.arr[0]; }
if (o.f?.g() !== undefined) { o.f; } else { o.f; }
if (o.f?.g() === 1) { o.f; }
if (o.f?.g() === undefined) { o.f; }
if (box?.isFull()) { box; } else { box; }`;

		expect(statements(code)).toEqual([
			"o.m => () => string | null",
			"o.m => (() => string | null) | undefined",
			"o.arr => (string | null)[]",
			"o.arr[0] => string",
			"o.f => { g: () => number | undefined }",
			"o.f => { g: () => number | undefined } | undefined",
			"o.f => { g: () => number | undefined }",
			"o.f => { g: () => number | undefined } | undefined",
			"box => Full",
			"box => Box | undefined",
		]);
	});
});

describe("a member that tells constituents apart, read through an optional chain", () => {
	it("leaves the constituents the chain stops short on where undefined goes the same way", () => {
		const code = `declare const n: { k: "x"; v: number } | { k: "y"; w: string } | null;
declare const m: { k: "x"; v: number } | { k: "y"; w: string } | { k?: undefined; z: 1 } | undefined;
if (n?.k !== "x") { n; } else { n; }
if (n?.k === undefined) { n; } else { n; }
if (n?.k == null) { n; } else { n; }
if (m?.k === undefined) { m; } else { m; }
if (m?.k !== "y") { m; } else { m; }
if (typeof n?.k === "undefined") { n; } else { n; }
switch (n?.k) { case "x": n; break; case "y": n; break; default: n; }`;

		expect(statements(code)).toEqual([
			'n => { k: "y"; w: string } | null',
			'n => { k: "x"; v: number }',
			"n => null",
			'n => { k: "x"; v: number } | { k: "y"; w: string }',
			"n => null",
			'n => { k: "x"; v: number } | { k: "y"; w: string }',
			"m => { k?: undefined; z: 1 } | undefined",
			'm => { k: "x"; v: number } | { k: "y"; w: string }',
			'm => { k: "x"; v: number } | { k?: undefined; z: 1 } | undefined',
			'm => { k: "y"; w: string }',
			"n => null",
			'n => { k: "x"; v: number } | { k: "y"; w: string }',
			'n => { k: "x"; v: number }',
			'n => { k: "y"; w: string }',
			'n => { k: "y"; w: string } | null',
		]);
	});
});

describe("narrowing this", () => {
	it("narrows it by the tests that narrow a name", () => {
		const code = `class A { v: string | null = null; }
class B extends A { b: number = 1; }
function f(this: string | null) { if (this !== null) { this; } else { this; } this; }
function g(this: A | B | number) { if (typeof this === "number") { this; } else { this; } if (this instanceof B) { this; this.b; } }
function h(this: { k: "x"; v: number } | { k: "y"; w: string }) { if (this.k === "x") { this; this.v; } }
function i(this: string | undefined) { if (this) { this; } if (!this) return; this; }
function j(this: A | null) { if (this?.v) { this; } switch (typeof this) { case "object": this; } }
function k(this: number | string) { if (typeof this === "string") return; this; }
function l(this: "a" | "b" | null) { if (this === "a") { this; } else { this; } }`;

		expect(statements(code)).toEqual([
			"this => string",
			"this => null",
			"this => string | null",
			"this => number",
			"this => A | B",
			"this => B",
			"this.b => number",
			'this => { k: "x"; v: number }',
			"this.v => number",
			"this => string",
			"this => string",
			"this => A",
			"this => A | null",
			"this => number",
			'this => "a"',
			'this => "b" | null',
		]);
	});

	it("narrows a class's own this by instanceof and a this predicate", () => {
		const code = `class A { v: string | null = null;
  isB(): this is B { return true; }
  m() { if (this instanceof B) { this; this.b; } else { this; } this; }
  n() { if (this.isB()) { this; this.b; } this; }
  o() { if (this.v !== null) { this.v; this; } if (this) { this; } }
  static s() { if (this === A) { this; } }
}
class B extends A { b: number = 1; }`;

		expect(statements(code)).toEqual([
			"this => B",
			"this.b => number",
			"this => this",
			"this => this",
			"this => B",
			"this.b => number",
			"this => this",
			"this.v => string",
			"this => this",
			"this => this",
			"this => typeof A",
		]);
	});

	it("keeps it in an arrow function and nowhere else another this begins", () => {
		const code = `function f(this: string | null) {
  if (this !== null) {
    this;
    class In { x = this; m() { this; } }
    const o = { m() { this; }, a: () => this };
    function inner() { this; }
    const fe = function (this: string | null) { this; };
    o.a;
  }
}`;

		expect(statements(code)).toEqual([
			"this => string",
			"this => this",
			"this => { m: () => void; a: () => string }",
			"this => unknown",
			"this => string | null",
			"o.a => () => string",
		]);
	});
});

describe("narrowing a switch clause the one before runs on into", () => {
	it("joins what the clause before was entered with and what the case says", () => {
		const code = `declare const u: "a" | "b" | "c" | 1; declare const o: { p: string | number | boolean };
function f1(x: string | number | null) { switch (typeof x) { case "string": x; case "number": x; } }
function f2() { switch (u) { case "a": u; case "b": u; break; case "c": u; case 1: u; default: u; } }
function f5() { switch (typeof o.p) { case "string": o.p; case "number": o.p; break; default: o.p; } }
function f6(y: "a" | "b" | "c") { switch (y) { case "a": y; default: y; case "b": y; } }
function f7(y: string | number | null) { switch (typeof y) { case "string": case "number": y; case "object": y; } }
function f9(y: string | number | null) { switch (typeof y) { case "string": { y; } case "number": { y; break; } case "object": y; } }`;

		expect(statements(code)).toEqual([
			"x => string",
			"x => string | number",
			'u => "a"',
			'u => "a" | "b"',
			'u => "c"',
			'u => "c" | 1',
			'u => "c" | 1',
			"o.p => string",
			"o.p => string | number",
			"o.p => boolean",
			'y => "a"',
			'y => "a" | "c"',
			'y => "a" | "c" | "b"',
			"y => string | number",
			"y => string | number | null",
			"y => string",
			"y => string | number",
			"y => null",
		]);
	});

	it("carries nothing of a name the clause before writes, or narrows further", () => {
		const code = `declare const c: boolean;
function f3(y: string | number | null) { switch (typeof y) { case "string": y = 1; case "number": y; } }
function f4(y: string | number | null) { switch (typeof y) { case "string": if (c) break; y; case "object": y; } }
function f8(y: string | number | null, z: string | null) { switch (typeof y) { case "string": if (z === null) return; z; case "number": y; z; } }`;

		expect(statements(code)).toEqual([
			"y = 1 => 1",
			"y => string | number | null",
			"y => string",
			"y => string | null",
			"z => string",
			"y => string | number",
			"z => string | null",
		]);
	});
});

describe("narrowing by a switch on true", () => {
	it("reads each case as a condition that held, and failed for the clauses after", () => {
		const code = `declare const x: string | number | null; declare const o: { p: string | number };
function f1() { switch (true) { case typeof x === "string": x; break; case x === null: x; break; default: x; } }
function f2() { switch (true) { case typeof x === "string": case typeof x === "number": x; break; default: x; } }
function f3() { switch (true) { case typeof o.p === "string": o.p; break; default: o.p; } }
function f4() { switch (true) { case x !== null && typeof x === "string": x; default: x; } }
function f5() { switch (true) { default: x; break; case x === null: x; } }
function f7(y: unknown) { switch (true) { case y instanceof Date: y; break; case Array.isArray(y): y; break; } }`;

		expect(statements(code)).toEqual([
			"x => string",
			"x => null",
			"x => number",
			"x => string | number",
			"x => null",
			"o.p => string",
			"o.p => number",
			"x => string",
			"x => string | null | number",
			"x => string | number",
			"x => null",
			"y => Date",
			"y => any[]",
		]);
	});

	it("reads nothing into a switch on anything else", () => {
		const code = `declare const x: string | number | null; declare const t: boolean;
function f6() { switch (false) { case typeof x === "string": x; break; default: x; } }
function f8() { switch (t) { case typeof x === "string": x; break; default: x; } }
function f9() { switch (true) { case (() => x === null)(): x; break; case x: x; break; } }`;

		expect(statements(code)).toEqual([
			"x => string | number | null",
			"x => string | number | null",
			"x => string | number | null",
			"x => string | number | null",
			"x => string | number | null",
			"x => string | number",
		]);
	});
});

describe("narrowing by an assignment inside a larger expression", () => {
	it("reads every assignment the statement certainly makes", () => {
		const code = `declare const o: { c?: number[]; p: string | number }; declare function use(...a: unknown[]): void;
function f1() { (o.c ??= []).push(1); o.c; }
function f2(n: string | null) { const r = (n ??= "d"); r; n; }
function f3(n: string | null, m: string | null) { n = m = "x"; n; m; }
function f4(n: string | number) { use(n = 1); n; }
function f7(n: string | number) { const a = [n = 1, 2]; n; a; }
function f10() { use(o.p = 1); o.p; use(o.p = "s", o.p = 2); o.p; }
function f12(n: string | number) { let z = (n = 1) + 1; n; z; }
function f16(n: string | number) { n = 1; n = "s"; n; }
function f17(n: string | null) { use(n ??= "d", (n = null)); n; }`;

		expect(statements(code)).toEqual([
			"(o.c ??= []).push(1) => number",
			"o.c => number[]",
			"r => string",
			"n => string",
			'n = m = "x" => "x"',
			"n => string",
			"m => string",
			"use(n = 1) => void",
			"n => number",
			"n => number",
			"a => number[]",
			"use(o.p = 1) => void",
			"o.p => number",
			'use(o.p = "s", o.p = 2) => void',
			"o.p => number",
			"n => number",
			"z => number",
			"n = 1 => 1",
			'n = "s" => "s"',
			"n => string",
			'use(n ??= "d", (n = null)) => void',
			"n => null",
		]);
	});

	it("reads none the statement may not make, or may undo", () => {
		const code = `declare const o: { c?: number[] }; declare const cond: boolean; declare function use(...a: unknown[]): void;
function f5(n: string | number) { cond && (n = 1); n; }
function f6(n: string | number) { n = 1, cond && (n = "s"); n; }
function f8(n: string | number) { cond ? (n = 1) : (n = "s"); n; }
function f11(n: string | number) { o?.c?.push(n = 1); n; }
function f13(n: string | number) { use(n = 1, n++); n; }
function f18(n: string | number) { use(() => { n = 1; }); n; }
function f19(n: string | number, k: string | null) { k ??= (n = 1, "s"); n; k; }
function f20(n: string | number) { o.c?.[n = 1]; n; use\`\${(n = 1)}\`; n; }`;

		expect(statements(code)).toEqual([
			"cond && (n = 1) => false | 1",
			"n => string | number",
			'n = 1, cond && (n = "s") => false | "s"',
			"n => string | number",
			'cond ? (n = 1) : (n = "s") => 1 | "s"',
			"n => string | number",
			"o?.c?.push(n = 1) => number | undefined",
			"n => string | number",
			"use(n = 1, n++) => void",
			"n => string | number",
			"use(() => { n = 1; }) => void",
			"n = 1 => 1",
			"n => string | number",
			'k ??= (n = 1, "s") => string',
			"n => string | number",
			"k => string",
			"o.c?.[n = 1] => number | undefined",
			"n => string | number",
			"use`${(n = 1)}` => void",
			"n => number",
		]);
	});
});

describe("a test that writes a name", () => {
	it("drops what the left of && or || said of a name the right writes", () => {
		const code = `declare function f(): string | null;
declare const cond: boolean;
function and(x: string | number) { if (typeof x === "string" && (x = 5)) { x; } x; }
function or(x: string | number | null) { if (x === null || (x = 5)) { x; } else { x; } x; }
function member(o: { p: string | number }) { if (typeof o.p === "string" && (o.p = 5)) { o.p; } }
function kept(x: string | number, y: number) { if (typeof x === "string" && (y = 5)) { x; } }
function inner(x: string | number) { if (typeof x === "string") { if ((x = 5) > 0) { x; } x; } }
function joined(x: string | null) { if (x !== null) { if (cond && (x = f())) { x; } x; } }
and; or; member; kept; inner; joined;`;

		expect(statements(code)).toEqual([
			"x => number",
			"x => number",
			"x => null | number",
			"x => number",
			"x => null | number",
			"o.p => string | number",
			"x => string",
			"x => string | number",
			"x => string | number",
			"x => string",
			"x => string | null",
			"and => (string | number) => void",
			"or => (string | number | null) => void",
			"member => ({ p: string | number }) => void",
			"kept => (string | number, number) => void",
			"inner => (string | number) => void",
			"joined => (string | null) => void",
		]);
	});

	it("reads an assignment tested as a test of the name assigned", () => {
		const code = `declare function f(): string | null;
declare function g(): string | number | null;
declare function isS(v: unknown): v is string;
declare const cond: boolean;
class C { c = 1; }
function truthy() { let x: string | null; if ((x = f())) { x; } else { x; } x; }
function equal() { let x: string | number | null; if ((x = f()) === null) { x; return; } x; }
function kind() { let x: string | number | null; if (typeof (x = g()) === "string") { x; } else { x; } x; }
function instance() { let x: C | string; if ((x = cond ? new C() : "s") instanceof C) { x; } else { x; } }
function predicate() { let x: string | number; if (isS((x = cond ? "a" : 1))) { x; } else { x; } }
function unit() { let x: "a" | "b" | null; if ((x = cond ? "a" : "b") === "a") { x; } else { x; } }
function switched() { let x: "a" | "b"; switch ((x = cond ? "a" : "b")) { case "a": x; break; default: x; } }
function chained() { let o: { v: number } | null; if ((o = cond ? { v: 1 } : null)?.v) { o; } else { o; } }
function negated() { let x: string | null; if (!(x = f())) { x; return; } x; }
function ternary() { let x: string | null; const r = (x = f()) ? x : "none"; r; x; }
function both() { let x: string | null; let y: string | null; if ((x = f()) !== null && (y = f()) !== null) { x; y; } }
truthy; equal; kind; instance; predicate; unit; switched; chained; negated; ternary; both;`;

		expect(statements(code)).toEqual([
			"x => string",
			"x => string | null",
			"x => string | null",
			"x => null",
			"x => string",
			"x => string",
			"x => number | null",
			"x => string | number | null",
			"x => C",
			"x => string",
			"x => string",
			"x => number",
			'x => "a"',
			'x => "b"',
			'x => "a"',
			'x => "b"',
			"o => { v: number }",
			"o => { v: number } | null",
			"x => string | null",
			"x => string",
			"r => string",
			"x => string | null",
			"x => string",
			"y => string",
			"truthy => () => void",
			"equal => () => void",
			"kind => () => void",
			"instance => () => void",
			"predicate => () => void",
			"unit => () => void",
			"switched => () => void",
			"chained => () => void",
			"negated => () => void",
			"ternary => () => void",
			"both => () => void",
		]);
	});

	it("keeps what the assignment itself leaves, whichever way the test goes", () => {
		const code = `declare function f(): string | null;
declare function g(): string | number | null;
function reduced() { let x: string | number | null; if ((x = f()) !== null) { x; } else { x; } x; }
function untested() { let x: string | number | null; if ((x = "a") !== null) { x; } x; }
function prior(x: string | number | null) { if (typeof x === "string") { if ((x = g())) { x; } x; } }
function compound() { let x: string | null = f(); if ((x ??= "d") !== null) { x; } }
function written() { let x: string | null; const w = () => { x = null; }; if ((x = f()) !== null) { x; } w; }
function property(o: { p: string | null }) { if ((o.p = f()) !== null) { o.p; } }
reduced; untested; prior; compound; written; property;`;

		expect(statements(code)).toEqual([
			"x => string",
			"x => null",
			"x => string | null",
			"x => string",
			"x => string",
			"x => string | number",
			"x => string | number | null",
			"x => string | null",
			"x = null => null",
			"x => string | null",
			"w => () => void",
			"o.p => string | null",
			"reduced => () => void",
			"untested => () => void",
			"prior => (string | number | null) => void",
			"compound => () => void",
			"written => () => void",
			"property => ({ p: string | null }) => void",
		]);
	});

	it("narrows a loop's body by an assignment in its test", () => {
		const code = `declare function f(): string | null;
declare const re: RegExp;
function matches(s: string) { let m: RegExpExecArray | null; while ((m = re.exec(s)) !== null) { m; m.index; } m; }
function truthy(s: string) { let m: RegExpExecArray | null; while ((m = re.exec(s))) { m; } m; }
function head() { let n: string | null; for (; (n = f()) !== null; ) { n; } n; }
function tail() { let n: string | null; do { 1; } while ((n = f()) !== null); n; }
function broken() { let n: string | null; while ((n = f()) !== null) { if (n === "q") { break; } } n; }
matches; truthy; head; tail; broken;`;

		expect(statements(code)).toEqual([
			"m => RegExpExecArray",
			"m.index => number",
			"m => RegExpExecArray | null",
			"m => RegExpExecArray",
			"m => RegExpExecArray | null",
			"n => string",
			"n => null",
			"1 => 1",
			"n => null",
			"n => string | null",
			"matches => (string) => void",
			"truthy => (string) => void",
			"head => () => void",
			"tail => () => void",
			"broken => () => void",
		]);
	});
});
