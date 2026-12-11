/**
 * @fileoverview What one file settles without a checker: the types a
 * program states somewhere other than at the expression that reads them —
 * on the class around a `this`, on the source of a destructuring, on the
 * constituents of a union. Each program here is also graded against
 * `ts.TypeChecker` through `fixtures/conformance.json`.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	toTypeTree,
	Types,
} from "../../src/index.js";

/**
 * The type of every expression statement in a program, as text.
 * @param code The source text.
 * @returns Each statement's own text, without its semicolon, mapped to what
 *      `typeToString()` answers for the expression.
 */
function statementTypes(code: string): Record<string, string> {
	const parsed = parse(code, { source: true });
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "module" }));
	const queries = new Types(types, parsed);
	const found: Record<string, string> = {};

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
			found[code.slice(node.expression.start, node.expression.end)] =
				queries.typeToString(node.expression as never);
		}

		for (const key of Object.keys(node)) {
			visit((node as Record<string, unknown>)[key]);
		}
	})(toAST(parsed));

	return found;
}

describe("this inside a class", () => {
	it("is the instance in a method, an accessor, and a constructor", () => {
		const types = statementTypes(`class C {
	x: string = "";
	o?: number;
	m(): number { this; this.x; this.m(); this.o; return 1; }
	get g(): string { this.g; return ""; }
	constructor() { this.m; }
}`);

		expect(types).toEqual({
			this: "this",
			"this.x": "string",
			"this.m()": "number",
			"this.o": "number | undefined",
			"this.g": "string",
			"this.m": "() => number",
		});
	});

	it("is the instance in a field initializer and in an arrow function", () => {
		const types = statementTypes(`class C {
	x: string = "";
	y = () => { this.x; };
	m() { const f = () => { this.m; }; }
}`);

		expect(types).toEqual({ "this.x": "string", "this.m": "() => void" });
	});

	it("reads a private member apart from a public one of its name", () => {
		const types = statementTypes(`class C {
	#p: number = 1;
	p: string = "";
	m() { this.#p; this.p; }
}`);

		expect(types).toEqual({ "this.#p": "number", "this.p": "string" });
	});

	it("reaches an inherited member and an abstract one", () => {
		const types =
			statementTypes(`abstract class A { abstract k: number; f(): string { return ""; } }
class B extends A { k: number = 1; m() { this.k; this.f(); } }`);

		expect(types).toEqual({ "this.k": "number", "this.f()": "string" });
	});

	it("is the innermost class's", () => {
		const types = statementTypes(`class C {
	x: string = "";
	m() { class D { q: number = 1; n() { this.q; this.x; } } }
}`);

		expect(types).toEqual({ "this.q": "number", "this.x": "unknown" });
	});

	it("is the constructor in a static member and a static block", () => {
		const types = statementTypes(`class C {
	static count: number = 0;
	value: boolean = true;
	static make(): C { this.count; this.make(); this.make().value; this.value; return new C(); }
	static get size(): number { this.size; return 0; }
	static twice = () => { this.make; };
	static { this.count; }
}`);

		expect(types).toEqual({
			"this.count": "number",
			"this.make()": "C",
			"this.make().value": "boolean",
			"this.value": "unknown",
			"this.size": "number",
			"this.make": "() => C",
		});
	});

	it("reaches an inherited static member through it", () => {
		const types =
			statementTypes(`class A { static n: number = 1; i: string = ""; }
class B extends A { static m() { this.n; this.i; } }`);

		expect(types).toEqual({ "this.n": "number", "this.i": "unknown" });
	});

	it("is nothing where a function of its own rebinds it", () => {
		const types = statementTypes(`class C {
	x: string = "";
	w = function () { this.x; };
	m() { function g() { this; } const o: { k(): void } = { k() { this.m; } }; }
}`);

		expect(types).toEqual({
			"this.x": "unknown",
			this: "unknown",
			"this.m": "unknown",
		});
	});

	it("is nothing outside a class, in a computed key, and in a namespace", () => {
		const types = statementTypes(`this;
class C { x: string = ""; [(this, "k")]() {} m() { namespace N { this.x; } } }`);

		expect(types).toEqual({ this: "unknown", "this.x": "unknown" });
	});
});

describe("a class's name inside its own body", () => {
	it("is the class, as a value and as a type", () => {
		const types = statementTypes(`class A {
	x: string = "";
	m() { new A(); new A().x; let a!: A; a.x; }
}`);

		expect(types).toEqual({
			"new A()": "A",
			"new A().x": "string",
			"a.x": "string",
		});
	});

	it("is the same type inside and outside", () => {
		const types = statementTypes(`class A {
	m(inner: A) { [inner, outer]; }
}
declare const outer: A;`);

		expect(types).toEqual({ "[inner, outer]": "A[]" });
	});
});

describe("static members", () => {
	it("reads an annotated static member off the class", () => {
		const types = statementTypes(`class A {
	static n: number = 1;
	static readonly tag?: string;
	static make(): A { return new A(); }
	static get g(): string { return ""; }
}
A.n; A.tag; A.make(); A.g; A.make;`);

		expect(types).toEqual({
			"A.n": "number",
			"A.tag": "string | undefined",
			"A.make()": "A",
			"A.g": "string",
			"A.make": "() => A",
		});
	});

	it("resolves a call through overloaded static methods", () => {
		const types = statementTypes(`class A {
	static over(x: string): string;
	static over(x: number): number;
	static over(x: any): any { return x; }
}
A.over("a"); A.over(1);`);

		expect(types).toEqual({
			'A.over("a")': "string",
			"A.over(1)": "number",
		});
	});

	it("inherits through the base class's constructor", () => {
		const types =
			statementTypes(`class A { static n: number = 1; static make(): A { return new A(); } }
class B extends A { static own: string = ""; }
class D extends B { static make(): D { return new D(); } }
B.n; B.make(); B.own; D.make(); D.n;`);

		expect(types).toEqual({
			"B.n": "number",
			"B.make()": "A",
			"B.own": "string",
			"D.make()": "D",
			"D.n": "number",
		});
	});

	it("keeps static and instance members apart", () => {
		const types =
			statementTypes(`class A { static s: number = 1; i: string = ""; }
declare const a: A;
A.i; a.s; A.s; a.i;`);

		expect(types).toEqual({
			"A.i": "unknown",
			"a.s": "unknown",
			"A.s": "number",
			"a.i": "string",
		});
	});

	it("reads them inside the class, and off a class expression", () => {
		const types =
			statementTypes(`class A { static n: number = 1; static #p: bigint = 1n; m() { A.n; A.#p; } }
const E = class { static z: number = 1; };
E.z;`);

		expect(types).toEqual({
			"A.n": "number",
			"A.#p": "bigint",
			"E.z": "number",
		});
	});

	it("claims nothing the class does not declare", () => {
		const types =
			statementTypes(`class A { static ["k"]: number = 1; static u = 1; }
declare const ctor: new () => A;
A.k; A.u; A.name; A.prototype; ctor.n;`);

		expect(types).toEqual({
			"A.k": "unknown",
			"A.u": "number",
			"A.name": "unknown",
			"A.prototype": "unknown",
			"ctor.n": "unknown",
		});
	});
});

describe("constructor parameter properties", () => {
	it("are instance members, typed by their annotations", () => {
		const types = statementTypes(`class P {
	constructor(readonly x: string, public y: number, z: boolean, private w?: bigint, protected v: string = "") {}
	m() { this.w; this.v; this.z; }
}
declare const p: P;
p.x; p.y; new P("", 1, true).x;`);

		expect(types).toEqual({
			"this.w": "bigint | undefined",
			"this.v": "string",
			"this.z": "unknown",
			"p.x": "string",
			"p.y": "number",
			'new P("", 1, true).x': "string",
		});
	});

	it("are inherited", () => {
		const types =
			statementTypes(`class P { constructor(readonly x: string) {} }
class Q extends P { m() { this.x; } }`);

		expect(types).toEqual({ "this.x": "string" });
	});

	it("leave the class exact", () => {
		const parsed = parse("class P { constructor(readonly x: string) {} }");
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = JSON.stringify(
			toTypeTree(inferTypes(parsed, scope), parsed, scope),
		);

		expect(tree).not.toContain("inexact");
	});

	it("take the type of a default when they have no annotation", () => {
		const types = statementTypes(`class P { constructor(public u = 1) {} }
declare const p: P;
p.u;`);

		expect(types).toEqual({ "p.u": "number" });
	});
});

describe("object destructuring", () => {
	const prelude = `interface O { name: string; count?: number; nested: { deep: boolean }; "quoted-key": bigint; 0: string; tag: "x" | "y" }
declare const o: O;
`;

	it("binds a property to the member of its name", () => {
		const types =
			statementTypes(`${prelude}const { name, count, "quoted-key": quoted, 0: zero, tag: renamed } = o;
name; count; quoted; zero; renamed;`);

		expect(types).toEqual({
			name: "string",
			count: "number | undefined",
			quoted: "bigint",
			zero: "string",
			renamed: '"x" | "y"',
		});
	});

	it("destructures a nested pattern from what its position reads", () => {
		const types =
			statementTypes(`${prelude}const { nested: { deep }, nested } = o;
deep; nested;`);

		expect(types).toEqual({ deep: "boolean", nested: "{ deep: boolean }" });
	});

	it("widens nothing on a mutable binding", () => {
		const types = statementTypes(`${prelude}let { tag } = o;
var { a } = { a: 1 } as const;
tag; a;`);

		expect(types).toEqual({ tag: '"x" | "y"', a: "1" });
	});

	it("reads the pattern's annotation ahead of its initializer", () => {
		const types = statementTypes(`declare const anything: any;
const { x }: { x: number } = anything;
x;`);

		expect(types).toEqual({ x: "number" });
	});

	it("binds a destructured parameter from its annotation", () => {
		const types =
			statementTypes(`${prelude}function f({ name, nested: { deep } }: O) { name; deep; }
const g = ({ late }: Later) => { late; };
interface Later { late: boolean }
class K { constructor({ tag }: O) { tag; } m({ count }: O) { count; } }`);

		expect(types).toEqual({
			name: "string",
			deep: "boolean",
			late: "boolean",
			tag: '"x" | "y"',
			count: "number | undefined",
		});
	});

	it("binds a for-of head from what the loop iterates", () => {
		const types = statementTypes(`${prelude}declare const list: O[];
for (const { name, count } of list) { name; count; }`);

		expect(types).toEqual({ name: "string", count: "number | undefined" });
	});

	it("binds a name with a default only where undefined cannot reach it", () => {
		const types =
			statementTypes(`${prelude}const { name = "d", count = 1 } = o;
name; count;`);

		expect(types).toEqual({ name: "string", count: "number" });
	});

	it("types the default itself", () => {
		const types = statementTypes(`declare const o: { a?: number };
const { a = (1, "s") } = o;`);

		expect(types).toEqual({});

		const all = statementTypes(`declare const o: { a?: number };
function f() { return 1; }
const { a = f() } = o; f();`);

		expect(all).toEqual({ "f()": "number" });
	});

	it("binds nothing for an interface's rest element, a missing member, or an unknown source", () => {
		const types = statementTypes(`${prelude}const key = "name";
declare const unknownSource: Elsewhere;
const { ...rest } = o;
const { [key]: computed } = o;
const { missing } = o;
const { a } = unknownSource;
rest; computed; missing; a;`);

		expect(types).toEqual({
			rest: "unknown",
			computed: "string",
			missing: "unknown",
			a: "unknown",
		});
	});
});

describe("array destructuring", () => {
	it("reads a tuple position by position", () => {
		const types =
			statementTypes(`declare const t: [number, string, boolean?];
type Pair = [bigint, { a: string }];
declare const p: Pair;
const [x, y, z, past] = t;
const [b, { a }] = p;
x; y; z; past; b; a;`);

		expect(types).toEqual({
			x: "number",
			y: "string",
			z: "boolean | undefined",
			past: "unknown",
			b: "bigint",
			a: "string",
		});
	});

	it("gives every position of an array its element", () => {
		const types = statementTypes(`declare const arr: string[];
declare const ro: readonly number[];
const [h, , t, ...others] = arr;
const [r, ...rest] = ro;
h; t; others; r; rest;`);

		expect(types).toEqual({
			h: "string",
			t: "string",
			others: "string[]",
			r: "number",
			rest: "number[]",
		});
	});

	it("reads what any other iterable yields", () => {
		const types = statementTypes(`declare const set: Set<number>;
declare const map: Map<string, boolean>;
const [c] = "text";
const [m] = set;
const [[k, v]] = map;
for (const [key, value] of map) { key; value; }
c; m; k; v;`);

		expect(types).toEqual({
			c: "string",
			m: "number",
			k: "string",
			v: "boolean",
			key: "string",
			value: "boolean",
		});
	});

	it("reads a tuple with a rest element", () => {
		const types = statementTypes(`declare const t: [number, ...string[]];
const [n, s, ...tail] = t;
n; s; tail;`);

		expect(types).toEqual({ n: "number", s: "string", tail: "unknown" });

		const whole = statementTypes(`declare const t: [number, ...string[]];
const [n, ...strings] = t;
strings;`);

		expect(whole).toEqual({ strings: "string[]" });
	});

	it("binds a destructured parameter from its annotation", () => {
		const types = statementTypes(
			`function f([a, b]: [string, number], [c]: boolean[]) { a; b; c; }`,
		);

		expect(types).toEqual({ a: "string", b: "number", c: "boolean" });
	});

	it("reads an array literal it destructures directly as a tuple", () => {
		const types =
			statementTypes(`const [a, b, c] = [1, "x" as const, { k: true }];
let [d, e] = [1n, [2, 3]];
const [f, , g, ...h] = [null, 2, undefined, 4];
declare const arr: string[];
const [i, j] = [...arr, 1];
a; b; c; d; e; f; g; h; i; j;`);

		expect(types).toEqual({
			a: "number",
			b: '"x"',
			c: "{ k: boolean }",
			d: "bigint",
			e: "number[]",
			f: "null",
			g: "undefined",
			h: "[number]",
			i: "string | number",
			j: "string | number",
		});
	});

	it("reads a literal under a pattern inside the pattern as a tuple too", () => {
		const types = statementTypes(`const [[a, b], c] = [[1, "x"], true];
const [[...d], [e, [f]]] = [[1, "x"], [1n, [null]]];
a; b; c; d; e; f;`);

		expect(types).toEqual({
			a: "number",
			b: "string",
			c: "boolean",
			d: "(string | number)[]",
			e: "bigint",
			f: "null",
		});
	});

	it("binds from a literal the pattern reaches deeper in, and nothing through a spread", () => {
		const types = statementTypes(`declare const cond: boolean;
const [d] = cond ? [1, "x"] : [2];
const { p: [e], q: { r: [f] }, s } = { p: [1, "x"], q: { r: [true, 1] }, s: [1, "x"] };
const { p: [g] } = cond ? { p: [1, "x"] } : { p: [2, "y"] };
const { p: [h] } = { ...{ p: [1, "x"] } };
d; e; f; s; g; h;`);

		expect(types).toEqual({
			d: "number",
			e: "number",
			f: "boolean",
			s: "(string | number)[]",
			g: "number",
			h: "unknown",
		});
	});

	it("still reads a literal's property through a name", () => {
		const types = statementTypes(`const o = { p: [1, "x"] };
const { p: [a] } = o;
a;`);

		expect(types).toEqual({ a: "string | number" });
	});

	it("binds a name with a default only where undefined cannot reach it", () => {
		const types = statementTypes(`declare const t: [string, number?];
const [a = "d", b = 5] = t;
a; b;`);

		expect(types).toEqual({ a: "string", b: "number" });
	});
});

describe("a computed member read", () => {
	it("reads an array's element through an index and a member through a name", () => {
		const types = statementTypes(`declare const arr: string[];
declare const n: number;
declare const key: "length";
arr[0]; arr[n]; arr["length"]; arr[key];`);

		expect(types).toEqual({
			"arr[0]": "string",
			"arr[n]": "string",
			'arr["length"]': "number",
			"arr[key]": "number",
		});
	});
});

describe("a member read through a union", () => {
	it("is the union of what every constituent declares", () => {
		const types =
			statementTypes(`interface A { k: string; same: boolean; opt?: number }
interface B { k: number; same: boolean; opt: number }
declare const u: A | B | { k: bigint; same: boolean; opt: number };
u.k; u.same; u.opt;`);

		expect(types).toEqual({
			"u.k": "string | number | bigint",
			"u.same": "boolean",
			"u.opt": "number | undefined",
		});
	});

	it("is nothing when a constituent that is there declares nothing for the name", () => {
		const types =
			statementTypes(`declare const u: { k: string } | { j: number };
declare const n: { k: string } | undefined;
declare const f: { k: string } | Elsewhere;
u.k; n.k; f.k;`);

		expect(types).toEqual({
			"u.k": "unknown",
			"n.k": "string",
			"f.k": "unknown",
		});
	});

	it("reads through a named union and a union of classes", () => {
		const types =
			statementTypes(`class Cat { sound: "meow" = "meow"; legs: number = 4; }
class Bird { sound: "tweet" = "tweet"; legs: number = 2; }
type Pet = Cat | Bird;
declare const pet: Pet;
pet.sound; pet.legs;
const { legs } = pet;
legs;`);

		expect(types).toEqual({
			"pet.sound": '"meow" | "tweet"',
			"pet.legs": "number",
			legs: "number",
		});
	});

	it("reads the length of a union of arrays", () => {
		const types =
			statementTypes(`declare const a: string[] | [number, number];
a.length;`);

		expect(types).toEqual({ "a.length": "number" });
	});
});

describe("a member read through an intersection", () => {
	it("is what the constituent that declares it says", () => {
		const types =
			statementTypes(`declare const v: { k: string } & { j: number };
type Branded = string & { __brand: "id" };
declare const b: Branded;
v.k; v.j; v.missing; b.__brand;`);

		expect(types).toEqual({
			"v.k": "string",
			"v.j": "number",
			"v.missing": "unknown",
			"b.__brand": '"id"',
		});
	});

	it("intersects what several constituents declare", () => {
		const types =
			statementTypes(`interface A { k: string | number; o?: string; same: boolean; x: string }
interface B { k: number | bigint; o: string; same: boolean; x: number }
declare const v: A & B;
v.k; v.o; v.same; v.x;`);

		expect(types).toEqual({
			"v.k": "number",
			"v.o": "string",
			"v.same": "boolean",
			"v.x": "never",
		});
	});

	it("reads through an intersection beside a type it cannot see into", () => {
		const types =
			statementTypes(`declare const v: { k: string } & Elsewhere;
const { k } = v;
v.k; k;`);

		expect(types).toEqual({ "v.k": "string", k: "string" });
	});
});

describe("an index signature", () => {
	it("is recorded only for a string or a number key", () => {
		const types =
			statementTypes(`interface BySymbol { [key: symbol]: number; named: string }
interface ByPattern { [key: \`data-\${string}\`]: boolean }
interface ByString { [key: string]: number }
interface ByNumber { [index: number]: string }
declare const a: BySymbol; declare const b: ByPattern; declare const c: ByString; declare const d: ByNumber;
const all = { a, b, c, d };
a.named;`);

		expect(types).toEqual({ "a.named": "string" });

		const parsed = parse(
			"let o: { [key: symbol]: number; [key: string]: 1; [index: number]: 1 };",
		);
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = JSON.stringify(
			toTypeTree(inferTypes(parsed, scope), parsed, scope),
		);

		expect(tree.match(/index-string/gu)).toHaveLength(1);
		expect(tree.match(/index-number/gu)).toHaveLength(1);
		expect(tree).toContain("inexact");
	});
});

describe("a read through an index signature", () => {
	const prelude = `declare const key: string;
declare const n: number;
`;

	it("answers for a name no member has", () => {
		const types =
			statementTypes(`${prelude}declare const rec: { [k: string]: number; named: 1 };
rec.foo; rec.named; rec["bar"]; rec[key]; rec[0]; rec[n];
const { other } = rec;
other;`);

		expect(types).toEqual({
			"rec.foo": "number",
			"rec.named": "1",
			'rec["bar"]': "number",
			"rec[key]": "number",
			"rec[0]": "number",
			"rec[n]": "number",
			other: "number",
		});
	});

	it("never answers for a member every object has", () => {
		const types =
			statementTypes(`declare const rec: { [k: string]: number };
rec.toString; rec.constructor; rec.hasOwnProperty;`);

		expect(types).toEqual({
			"rec.toString": "unknown",
			"rec.constructor": "unknown",
			"rec.hasOwnProperty": "unknown",
		});
	});

	it("covers a number key by a number signature first", () => {
		const types =
			statementTypes(`${prelude}interface Both { [k: string]: string | number; [i: number]: string }
interface OnlyNumber { [i: number]: boolean; length: number }
declare const both: Both; declare const only: OnlyNumber;
both[0]; both[n]; both.x; both[key]; only[1]; only["2"]; only.x; only[key];`);

		expect(types).toEqual({
			"both[0]": "string",
			"both[n]": "string",
			"both.x": "string | number",
			"both[key]": "string | number",
			"only[1]": "boolean",
			'only["2"]': "boolean",
			"only.x": "unknown",
			"only[key]": "unknown",
		});
	});

	it("reads one a base declares, and one a class does", () => {
		const types = statementTypes(`interface Base { [k: string]: boolean }
interface Derived extends Base { own: true }
class Bag { [k: string]: bigint; fixed: bigint = 1n; m() { this.anything; } }
declare const d: Derived; declare const bag: Bag;
d.own; d.other; bag.x; bag.fixed;`);

		expect(types).toEqual({
			"this.anything": "bigint",
			"d.own": "true",
			"d.other": "boolean",
			"bag.x": "bigint",
			"bag.fixed": "bigint",
		});
	});

	it("reads through a union and an intersection", () => {
		const types =
			statementTypes(`declare const u: { [k: string]: number } | { [k: string]: string };
declare const mixed: { a: string } | { [k: string]: number };
declare const i: { [k: string]: number } & { a: 1 };
u.a; mixed.a; mixed.b; i.a; i.b;`);

		expect(types).toEqual({
			"u.a": "string | number",
			"mixed.a": "string | number",
			"mixed.b": "unknown",
			"i.a": "1",
			"i.b": "number",
		});
	});

	it("claims nothing on a callable, where Function's members come first", () => {
		const types =
			statementTypes(`declare const fn: { (): void; [k: string]: number };
fn.name; fn.x;`);

		expect(types).toEqual({ "fn.name": "unknown", "fn.x": "unknown" });
	});
});

describe("a computed read through a literal key", () => {
	it("names the member the key spells", () => {
		const types =
			statementTypes(`declare const o: { a: string; "b-c": number; 0: boolean };
const lit = "a"; declare const k: "b-c"; declare const either: "a" | "b-c"; declare const key: string;
o["a"]; o["b-c"]; o[0]; o["0"]; o[lit]; o[k]; o[either]; o[key];`);

		expect(types).toEqual({
			'o["a"]': "string",
			'o["b-c"]': "number",
			"o[0]": "boolean",
			'o["0"]': "boolean",
			"o[lit]": "string",
			"o[k]": "number",
			"o[either]": "unknown",
			"o[key]": "unknown",
		});
	});

	it("reads a tuple and an array by an index written as a name", () => {
		const types =
			statementTypes(`declare const t: [number, string]; type Pair = [boolean, bigint];
declare const p: Pair; declare const arr: string[]; declare const n: number;
t["0"]; t[n]; t["length"]; p[1]; arr["0"];`);

		expect(types).toEqual({
			't["0"]': "number",
			"t[n]": "string | number",
			't["length"]': "2",
			"p[1]": "bigint",
			'arr["0"]': "string",
		});
	});
});

describe("optional chains", () => {
	const prelude = `interface In { b: string; deep: { c: number }; m(): boolean; opt?: { z: bigint }; list: string[]; self?: In }
declare const o: { a?: In; req: In; nul: In | null };
declare const x: In;
declare const y: In | undefined;
declare const f: ((n: number) => string) | undefined;
declare const g: (n: number) => string;
`;

	it("reads a member off an optional one, with undefined", () => {
		const types = statementTypes(
			`${prelude}o.a?.b; o.nul?.b; y?.b; y?.["b"]; x.opt?.z; o.a?.m; o.a?.m();`,
		);

		expect(types).toEqual({
			"o.a?.b": "string | undefined",
			"o.nul?.b": "string | undefined",
			"y?.b": "string | undefined",
			'y?.["b"]': "string | undefined",
			"x.opt?.z": "bigint | undefined",
			"o.a?.m": "(() => boolean) | undefined",
			"o.a?.m()": "boolean | undefined",
		});
	});

	it("carries undefined to the end of a chain that may stop short", () => {
		const types = statementTypes(
			`${prelude}o.a?.deep.c; o.a?.list[0]; o.a?.list.length; o.a?.self?.self?.b; y?.deep!.c;`,
		);

		expect(types).toEqual({
			"o.a?.deep.c": "number | undefined",
			"o.a?.list[0]": "string | undefined",
			"o.a?.list.length": "number | undefined",
			"o.a?.self?.self?.b": "string | undefined",
			"y?.deep!.c": "number | undefined",
		});
	});

	it("adds nothing where the object can be neither null nor undefined", () => {
		const types = statementTypes(
			`${prelude}x?.b; x?.deep.c; x?.m(); o?.req.b; o.req?.b; g?.(1); x.m?.();`,
		);

		expect(types).toEqual({
			"x?.b": "string",
			"x?.deep.c": "number",
			"x?.m()": "boolean",
			"o?.req.b": "string",
			"o.req?.b": "string",
			"g?.(1)": "string",
			"x.m?.()": "boolean",
		});
	});

	it("adds undefined where the object's type is unknown", () => {
		const types =
			statementTypes(`declare const e: Elsewhere; declare const n: { k: number };
[e?.k, n]; e?.[n.k];`);

		expect(types).toEqual({
			"[e?.k, n]": "unknown[]",
			"e?.[n.k]": "unknown",
		});
	});

	it("calls through an optional callee", () => {
		const types = statementTypes(
			`${prelude}f?.(1); f?.(y?.deep.c ?? 0); g(x?.deep.c);`,
		);

		expect(types).toEqual({
			"f?.(1)": "string | undefined",
			"f?.(y?.deep.c ?? 0)": "string | undefined",
			"g(x?.deep.c)": "string",
		});
	});

	it("keeps an argument, a key and a parenthesized chain apart", () => {
		const types =
			statementTypes(`${prelude}y?.list[x.deep.c]; (y?.deep).c; y?.b!;
function take(n: number) { n; }
y?.m.call(x.deep.c);`);

		expect(types).toEqual({
			"y?.list[x.deep.c]": "string | undefined",
			"(y?.deep).c": "number",
			"y?.b!": "string",
			n: "number",
			"y?.m.call(x.deep.c)": "unknown",
		});
	});

	it("reads a plain member off a value that may be undefined", () => {
		const types = statementTypes(`${prelude}if (y) { y.b; y.deep.c; y.m(); }
if (f) { f(1); }`);

		expect(types).toEqual({
			"y.b": "string",
			"y.deep.c": "number",
			"y.m()": "boolean",
			"f(1)": "string",
		});
	});
});

describe("an arrow function's inferred return type", () => {
	it("is the type of its expression body, one literal widened", () => {
		const types = statementTypes(`const f = () => 1;
const g = (x: number) => x > 1;
const lit = () => "a" as const;
const obj = () => ({ a: 1 });
const nul = () => null;
const tpl = (n: number) => \`n\${n}\`;
f(); f; g(2); lit(); obj().a; nul(); tpl(1);`);

		expect(types).toEqual({
			"f()": "number",
			f: "() => number",
			"g(2)": "boolean",
			"lit()": '"a"',
			"obj().a": "number",
			"nul()": "null",
			"tpl(1)": "string",
		});
	});

	it("keeps a union of literals as it stands", () => {
		const types = statementTypes(`const u = (c: boolean) => (c ? 1 : "a");
u(true);`);

		expect(types).toEqual({ "u(true)": '1 | "a"' });
	});

	it("wraps an async arrow's in a Promise", () => {
		const types = statementTypes(`const a = async () => 1;
const b = async (p: Promise<string>) => p;
declare const p: Promise<string>;
a(); b(p);`);

		expect(types).toEqual({
			"a()": "Promise<number>",
			"b(p)": "Promise<string>",
		});
	});

	it("reaches a nested arrow, a property, and a call in place", () => {
		const types = statementTypes(`const nested = () => () => 1n;
const o = { m: () => true };
nested()(); o.m(); ((a: number) => a + 1)(2);`);

		expect(types).toEqual({
			"nested()()": "bigint",
			"o.m()": "boolean",
			"((a: number) => a + 1)(2)": "number",
		});
	});

	it("leaves an annotation and an annotated variable alone", () => {
		const types =
			statementTypes(`const annotated = (): string | number => 1;
const block = () => { return 1; };
const ctx: () => string | number = () => 1;
annotated(); block(); ctx();`);

		expect(types).toEqual({
			"annotated()": "string | number",
			"block()": "number",
			"ctx()": "string | number",
		});
	});

	it("is not known to a call typed before the arrow", () => {
		const types = statementTypes(`function early() { late(); }
const late = () => 1;
late();`);

		expect(types).toEqual({ "late()": "number" });
	});
});

describe("type predicates", () => {
	/**
	 * The predicate of the function a program's last statement names.
	 * @param code The source text, ending in `name;`.
	 * @returns What `getTypePredicate()` answers, the asserted type as text.
	 */
	function predicateOf(code: string): object | null {
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const body = toAST(parsed).body;
		const last = body[body.length - 1] as unknown as {
			expression: never;
		};
		const predicate = queries.getTypePredicate(last.expression);

		return (
			predicate && {
				parameterIndex: predicate.parameterIndex,
				asserts: predicate.asserts,
				type: queries.typeToStringById(predicate.typeId),
			}
		);
	}

	it("records which parameter a predicate is about and what it asserts", () => {
		expect(
			predicateOf(
				`function f(x: unknown): x is string { return true; } f;`,
			),
		).toEqual({ parameterIndex: 0, asserts: false, type: "string" });
		expect(
			predicateOf(
				`function f(a: number, b: unknown): b is number[] { return true; } f;`,
			),
		).toEqual({ parameterIndex: 1, asserts: false, type: "number[]" });
		expect(
			predicateOf(`const f = (x: unknown): x is 1 => true; f;`),
		).toEqual({ parameterIndex: 0, asserts: false, type: "1" });
	});

	it("records an assertion, with and without a type", () => {
		expect(
			predicateOf(`function f(v: unknown): asserts v is bigint {} f;`),
		).toEqual({ parameterIndex: 0, asserts: true, type: "bigint" });
		expect(
			predicateOf(`function f(u: 1, v: unknown): asserts v {} f;`),
		).toEqual({ parameterIndex: 1, asserts: true, type: "unknown" });
	});

	it("records a predicate about this, and one in a type", () => {
		expect(
			predicateOf(`class A { is(): this is B { return false; } }
class B extends A {}
declare const a: A;
a.is;`),
		).toEqual({ parameterIndex: -1, asserts: false, type: "B" });
		expect(
			predicateOf(`declare const g: (v: unknown) => v is Date; g;`),
		).toEqual({ parameterIndex: 0, asserts: false, type: "Date" });
		expect(
			predicateOf(`interface H { check(value: unknown): value is string }
declare const h: H;
h.check;`),
		).toEqual({ parameterIndex: 0, asserts: false, type: "string" });
	});

	it("answers null for a signature with none", () => {
		expect(
			predicateOf(`function f(x: unknown): boolean { return true; } f;`),
		).toBeNull();
		expect(predicateOf(`const n = 1; n;`)).toBeNull();
		expect(predicateOf(`declare const u: Elsewhere; u;`)).toBeNull();
		expect(
			predicateOf(`declare function o(x: string): x is "a";
declare function o(x: number): x is 1;
o;`),
		).toBeNull();
	});

	it("types a call as the plain value and renders the signature as written", () => {
		const types =
			statementTypes(`function isS(x: unknown): x is string { return true; }
function must(v: unknown): asserts v is bigint {}
declare const opt: ((x: unknown) => x is string) | undefined;
isS; isS(1); must; must(1n); opt?.(1);`);

		expect(types).toEqual({
			isS: "(unknown) => x is string",
			"isS(1)": "boolean",
			must: "(unknown) => asserts v is bigint",
			"must(1n)": "void",
			"opt?.(1)": "boolean | undefined",
		});
	});

	it("reads a predicate record as the value a call returns", () => {
		const parsed = parse(
			"function f(x: unknown): x is string { return true; }",
		);
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = JSON.stringify(
			toTypeTree(inferTypes(parsed, scope), parsed, scope),
		);

		expect(tree).toContain("predicate");
	});
});

describe("template literal types", () => {
	/**
	 * The type an annotation denotes, as text.
	 * @param type The type as written.
	 * @param prelude Declarations it needs.
	 * @returns What `typeToString()` answers for a variable annotated so.
	 */
	function written(type: string, prelude = ""): string {
		return statementTypes(`${prelude}declare const v: ${type}; v;`).v;
	}

	const TM = "type Tm = `a${string}`; ";

	it("keeps the pattern, and is a string literal when it has no placeholder", () => {
		expect(written("`a${string}`")).toBe("`a${string}`");
		expect(written("`${string}-${number}`")).toBe("`${string}-${number}`");
		expect(written("`abc`")).toBe('"abc"');
		expect(written("`a${string}` | `b${string}`")).toBe(
			"`a${string}` | `b${string}`",
		);
		expect(written("`a${string}` | `a${string}`")).toBe("`a${string}`");
	});

	it("narrows to a literal the pattern matches", () => {
		expect(written('Tm & "ab"', TM)).toBe('"ab"');
		expect(written('Tm & "a"', TM)).toBe('"a"');
		expect(written('`${string}` & "anything"')).toBe('"anything"');
		expect(written('`a\\n${string}` & "a\\nb"')).toBe('"a\nb"');
	});

	it("is never beside a literal the pattern does not match", () => {
		expect(written('Tm & "xy"', TM)).toBe("never");
		expect(written('Tm & ""', TM)).toBe("never");
		expect(written('`ab${string}ba` & "aba"')).toBe("never");
	});

	it("matches the parts between in order", () => {
		expect(written('`${string}-${string}` & ("a-b" | "ab" | "-")')).toBe(
			'"a-b" | "-"',
		);
		expect(
			written(
				'`a${string}b${string}c` & ("abc" | "axbyc" | "ac" | "abxc" | "abcbc")',
			),
		).toBe('"abc" | "axbyc" | "abxc" | "abcbc"');
		expect(
			written('`${string}.ts` & ("a.ts" | ".ts" | "ts" | "a.tsx")'),
		).toBe('"a.ts" | ".ts"');
	});

	it("drops from a union a literal its template covers", () => {
		expect(written('Tm | "ab"', TM)).toBe("`a${string}`");
		expect(written('Tm | "xy"', TM)).toBe('`a${string}` | "xy"');
		expect(written('"ab" | "b" | `a${string}`')).toBe('"b" | `a${string}`');
	});

	it("leaves a pattern with any other placeholder undecided", () => {
		expect(written('`v${number}` & "v1"')).toBe('`v${number}` & "v1"');
		expect(written('`v${number}` | "v1"')).toBe('`v${number}` | "v1"');
		expect(written("`a${string}` & `${string}b`")).toBe(
			"`a${string}` & `${string}b`",
		);
	});

	it("still reads as a string", () => {
		const parsed = parse("declare const v: `a${string}`; v;", {
			source: true,
		});
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const body = toAST(parsed).body;
		const use = (body[1] as unknown as { expression: never }).expression;

		expect(queries.isTypeOf(use, "string")).toBe(true);
	});
});

describe("type operators", () => {
	/**
	 * The type an annotation denotes, as text.
	 * @param type The type as written.
	 * @param prelude Declarations it needs.
	 * @returns What `typeToString()` answers for a variable annotated so.
	 */
	function written(type: string, prelude = ""): string {
		return statementTypes(`${prelude}declare const v: ${type}; v;`).v;
	}

	const A = 'type A = { a: 1; b?: string; 0: boolean; "x-y": bigint }; ';

	it("evaluates keyof over a type literal and an alias of one", () => {
		expect(written("keyof A", A)).toBe('"a" | "b" | 0 | "x-y"');
		expect(written("keyof A & string", A)).toBe('"a" | "b" | "x-y"');
		expect(written("keyof {}")).toBe("never");
		expect(written("keyof { get g(): 1; set g(v: 1) }")).toBe('"g"');
	});

	it("leaves keyof an interface deferred, since another file can add to it", () => {
		const prelude =
			"interface I { m(): void; n: number } interface J extends I { o: string } ";

		expect(written("keyof I", prelude)).toBe("keyof I");
		expect(written("keyof J", prelude)).toBe("keyof J");
	});

	it("reads an index signature as the keys it admits", () => {
		expect(written("keyof { [k: string]: number; named: 1 }")).toBe(
			"string | number",
		);
		expect(written("keyof { [i: number]: string }")).toBe("number");
	});

	it("defers keyof where the keys are not all stated", () => {
		expect(
			written("keyof C", 'class C { pub = 1; private priv = ""; } '),
		).toBe("keyof C");
		expect(
			written("keyof Box<string>", "interface Box<T> { value: T } "),
		).toBe("keyof Box<string>");
		expect(
			written(
				"keyof M",
				"interface M { one: 1 } interface M { two: 2 } ",
			),
		).toBe("keyof M");
		expect(written("keyof Elsewhere")).toBe("keyof Elsewhere");
		expect(written("keyof { [Symbol.iterator]: 1 }")).toBe(
			"keyof { [Symbol.iterator]: 1 }",
		);
		expect(written("keyof { 1.5: 1 }")).toBe("keyof { 1.5: 1 }");
		expect(
			statementTypes(
				"declare const v: keyof Later; interface Later { z: 1 } v;",
			).v,
		).toBe("keyof Later");
		expect(statementTypes("function f<T>(k: keyof T) { k; }").k).toBe(
			"keyof T",
		);
	});

	it("evaluates an indexed access by a literal key", () => {
		expect(written('A["a"]', A)).toBe("1");
		expect(written('A["b"]', A)).toBe("string | undefined");
		expect(written("A[0]", A)).toBe("boolean");
		expect(written('A["x-y"]', A)).toBe("bigint");
		expect(written("A[K]", `${A}type K = "a"; `)).toBe("1");
		expect(written('{ deep: { er: bigint } }["deep"]["er"]')).toBe(
			"bigint",
		);
	});

	it("evaluates an indexed access by a union of keys", () => {
		expect(written('A["a" | "b"]', A)).toBe("string | 1 | undefined");
		expect(written("A[keyof A]", A)).toBe(
			"string | bigint | boolean | 1 | undefined",
		);
	});

	it("evaluates an indexed access through an index signature, an array, and a tuple", () => {
		expect(written("{ [k: string]: number }[string]")).toBe("number");
		expect(written("{ [i: number]: string }[number]")).toBe("string");
		expect(written("string[][number]")).toBe("string");
		expect(written("[number, string][0]")).toBe("number");
		expect(written("[number, string][number]")).toBe("string | number");
	});

	it("defers an indexed access it cannot settle", () => {
		expect(written('A["missing"]', A)).toBe('A["missing"]');
		expect(written("A[Elsewhere]", A)).toBe("A[Elsewhere]");
		expect(
			statementTypes(
				"function f<T, K extends keyof T>(o: T, k: K): T[K] { return o[k]; } f;",
			).f,
		).toBe("(T, K) => T[K]");
	});

	it("types unique symbol as a symbol of its own", () => {
		const code =
			"declare const a: unique symbol; declare const b: unique symbol; [a, b]; a; const made = Symbol(); const named = Symbol.for('n'); let loose = Symbol(); const copy = a; let kept = made; made; named; loose; copy; kept;";
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const body = toAST(parsed).body;
		const use = (body[3] as unknown as { expression: never }).expression;

		expect(queries.isTypeOf(use, "symbol")).toBe(true);
		expect(queries.typeToString(use)).toBe("unique symbol");

		// Kept anywhere but the name it was made for, it is a `symbol`.
		expect(statementTypes(code)).toEqual({
			"[a, b]": "symbol[]",
			a: "unique symbol",
			made: "unique symbol",
			named: "unique symbol",
			loose: "symbol",
			copy: "symbol",
			kept: "symbol",
		});
	});

	it("takes a symbol for one of its own only where the global makes it", () => {
		expect(
			statementTypes(
				"function inner() { const Symbol = () => 1; const local = Symbol(); local; } const fromNew = String(1); fromNew; const other = Symbol.keyFor(Symbol.iterator); other;",
			),
		).toEqual({
			local: "number",
			fromNew: "string",
			other: "string | undefined",
		});
	});
});

describe("rendering a class's constructor", () => {
	it("names it by its class", () => {
		const types = statementTypes(`class C { static s: number = 1; }
const E = class {};
declare const ctor: new () => C;
C; E; ctor; [C];`);

		expect(types).toEqual({
			C: "typeof C",
			E: "typeof (Anonymous class)",
			ctor: "new () => C",
			"[C]": "(typeof C)[]",
		});
	});
});

describe("rendering a function type inside another type", () => {
	it("brackets it in a union and an intersection", () => {
		const types =
			statementTypes(`declare const a: (() => string) | undefined;
declare const b: (() => string) | ((n: number) => number);
declare const c: (() => void) & { tag: 1 };
declare const d: (new () => Date) | null;
class K {}
declare const e: typeof K | null;
a; b; c; d; e;`);

		expect(types).toEqual({
			a: "(() => string) | undefined",
			b: "(() => string) | ((number) => number)",
			c: "(() => void) & { tag: 1 }",
			d: "(new () => Date) | null",
			e: "typeof K | null",
		});
	});
});

describe("a call through a named function type", () => {
	it("returns what the type the name stands for returns", () => {
		const types = statementTypes(`type Fn = (n: number) => string;
type Again = Fn;
type Guard = (v: unknown) => v is Date;
type Make = new () => { made: true };
declare const f: Fn; declare const a: Again; declare const g: Guard; declare const m: Make;
declare const o: { run: Fn; maybe?: Fn };
f(1); a(1); g(1); new m(); new m().made; o.run(1); o.maybe?.(1);`);

		expect(types).toEqual({
			"f(1)": "string",
			"a(1)": "string",
			"g(1)": "boolean",
			"new m()": "{ made: true }",
			"new m().made": "true",
			"o.run(1)": "string",
			"o.maybe?.(1)": "string | undefined",
		});
	});

	it("resolves overloads a named type does not hide", () => {
		const types = statementTypes(`declare function over(x: string): string;
declare function over(x: number): number;
type Fn = () => bigint;
declare const f: Fn | undefined;
over("a"); f?.();`);

		expect(types).toEqual({
			'over("a")': "string",
			"f?.()": "bigint | undefined",
		});
	});

	it("follows a name with type arguments, and not one from elsewhere", () => {
		const types = statementTypes(`type Gen<T> = () => T;
declare const g: Gen<string>; declare const e: Elsewhere;
g(); e();`);

		expect(types).toEqual({ "g()": "string", "e()": "unknown" });
	});
});

describe("a template literal type with literal placeholders", () => {
	/**
	 * The type an annotation denotes, as text.
	 * @param type The type as written.
	 * @param prelude Declarations it needs.
	 * @returns What `typeToString()` answers for a variable annotated so.
	 */
	function written(type: string, prelude = ""): string {
		return statementTypes(`${prelude}declare const v: ${type}; v;`).v;
	}

	const NAMES = 'type Side = "left" | "right"; type Size = 1 | 2; ';

	it("is the union of the strings it spells", () => {
		expect(written('`x${"a" | "b"}`')).toBe('"xa" | "xb"');
		expect(written("`v${1}`")).toBe('"v1"');
		expect(written("`${Side}-${Size}`", NAMES)).toBe(
			'"left-1" | "left-2" | "right-1" | "right-2"',
		);
		expect(written("`is-${boolean}`")).toBe('"is-false" | "is-true"');
		expect(written('`${"a"}${"b"}${"c"}`')).toBe('"abc"');
	});

	it("narrows like the literals it is", () => {
		expect(written('`p${Side}` & "pleft"', NAMES)).toBe('"pleft"');
		expect(written('`p${Side}` & "pup"', NAMES)).toBe("never");
	});

	it("stays a pattern beside any other placeholder, or past the cap", () => {
		expect(written("`n${1.5}`")).toBe("`n${1.5}`");
		expect(written("`${Side}${string}`", NAMES)).toBe("`${Side}${string}`");
		expect(written("`${D}${D}`", "type D = 0 | 1 | 2 | 3 | 4; ")).toBe(
			"`${D}${D}`",
		);
	});
});

describe("a parameter with a default and no annotation", () => {
	it("takes the default's type, widened", () => {
		const types =
			statementTypes(`function f(x = 1, s = "a", b = true, n = null, o = { k: 1 }, arr = [1, 2], lit = "x" as const) {
	x; s; b; n; o.k; arr; lit;
}`);

		expect(types).toEqual({
			x: "number",
			s: "string",
			b: "boolean",
			n: "null",
			"o.k": "number",
			arr: "number[]",
			lit: '"x"',
		});
	});

	it("is typed in an arrow function, a method, and a constructor", () => {
		const types =
			statementTypes(`const g = (count = 0, label = \`n\${count}\`) => { count; label; };
const h = (a = 1) => a;
class K { constructor(w = "w") { w; } m(step = 1n, from = this.id()) { step; from; } id(): boolean { return true; } }
const o = { m(q = 1) { q; } };
h();`);

		expect(types).toEqual({
			count: "number",
			label: "string",
			w: "string",
			step: "bigint",
			from: "boolean",
			q: "number",
			"h()": "number",
		});
	});

	it("reads the parameters before it", () => {
		const types =
			statementTypes(`function f(a = 1, b = a, c = later) { b; c; }
const later = 1;`);

		expect(types).toEqual({ b: "number", c: "unknown" });
	});

	it("leaves an annotated parameter to its annotation", () => {
		const types = statementTypes(
			`function f(a: string | number = 1, b?: string) { a; b; }`,
		);

		expect(types).toEqual({
			a: "string | number",
			b: "string | undefined",
		});
	});

	it("binds nothing from a pattern's default alone", () => {
		const types = statementTypes(
			`function f({ a = 1 } = {}, [b = 2] = []) { a; b; }`,
		);

		expect(types).toEqual({ a: "unknown", b: "unknown" });
	});
});

describe("a destructured name with a default", () => {
	const prelude = `declare const o: { a?: number; b?: string; c?: "x"; d: string | undefined; e?: { k: 1 }; f?: number | null; g: unknown; h?: boolean };
`;

	it("loses undefined and gains its default's type", () => {
		const types =
			statementTypes(`${prelude}const { a = 1, b = 2, c = "y", d = "s", f = 0, h = false } = o;
a; b; c; d; f; h;`);

		expect(types).toEqual({
			a: "number",
			b: "string | 2",
			c: '"x" | "y"',
			d: "string",
			f: "number | null",
			h: "boolean",
		});
	});

	it("widens the default for a binding that can be assigned", () => {
		const types = statementTypes(`${prelude}let { b = 2, c = "y" } = o;
function p({ a = 1, c = "x" as const }: { a?: string; c?: "x" | "y" }, [q = 1]: [boolean?]) { a; c; q; }
b; `);

		expect(types).toEqual({
			b: "string | number",
			a: "string | number",
			c: '"x" | "y"',
			q: "number | boolean",
		});
	});

	it("reads a tuple's optional positions the same way", () => {
		const types =
			statementTypes(`declare const t: [string, number?, (boolean | undefined)?];
const [t0 = "d", t1 = 5, t2 = "z"] = t;
t0; t1; t2;`);

		expect(types).toEqual({
			t0: "string",
			t1: "number",
			t2: 'boolean | "z"',
		});
	});

	it("binds nothing where the answer is the checker's to work out", () => {
		const types = statementTypes(`${prelude}declare function make(): number;
const { e = { k: 1 }, g = 1, a = make() } = o;
const { b: { deep = 1 } = {} } = {} as { b?: { deep?: number } };
e; g; a; deep;`);

		expect(types).toEqual({
			e: "unknown",
			g: "unknown",
			a: "number",
			deep: "unknown",
		});
	});
});

describe("a class field with no annotation", () => {
	it("has its initializer's type, widened", () => {
		const types = statementTypes(`class C {
	n = 1; label = "a"; flag = true; list = [1, 2]; obj = { k: 1 }; nul = null; #priv = 1n; accessor acc = 5;
	m() { this.n; this.label; this.flag; this.list; this.obj.k; this.nul; this.#priv; this.acc; }
}
declare const c: C;
c.n; c.label;`);

		expect(types).toEqual({
			"this.n": "number",
			"this.label": "string",
			"this.flag": "boolean",
			"this.list": "number[]",
			"this.obj.k": "number",
			"this.nul": "null",
			"this.#priv": "bigint",
			"this.acc": "number",
			"c.n": "number",
			"c.label": "string",
		});
	});

	it("keeps a literal on a readonly field and after an assertion", () => {
		const types =
			statementTypes(`class C { readonly fixed = 2; asserted = "x" as const; static readonly tag = "t"; static s = "s"; }
declare const c: C;
c.fixed; c.asserted; C.tag; C.s;`);

		expect(types).toEqual({
			"c.fixed": "2",
			"c.asserted": '"x"',
			"C.tag": '"t"',
			"C.s": "string",
		});
	});

	it("is read by a method written above it, and by an arrow field", () => {
		const types = statementTypes(`class C {
	early() { this.n; this.fn; }
	n = 1;
	fn = () => this.n;
	late() { this.fn(); }
}`);

		expect(types).toEqual({
			"this.n": "number",
			"this.fn": "() => number",
			"this.fn()": "number",
		});
	});

	it("overrides an inherited member's type, and is inherited", () => {
		const types =
			statementTypes(`class A { n: string | number = 1; label = "a"; }
class B extends A { n = 2; r() { this.n; this.label; } }`);

		expect(types).toEqual({ "this.n": "number", "this.label": "string" });
	});

	it("fills in a parameter property with a default", () => {
		const types = statementTypes(
			`class C { constructor(public u = true, readonly v = 2, w = "w") {} m() { this.u; this.v; this.w; } }`,
		);

		expect(types).toEqual({
			"this.u": "boolean",
			"this.v": "number",
			"this.w": "unknown",
		});
	});

	it("leaves an annotation, a field with no initializer, and a computed key alone", () => {
		const types = statementTypes(
			`class C { annotated: string | number = 1; declared!: bigint; bare; ["computed"] = 1; m() { this.annotated; this.declared; this.bare; this.computed; } }`,
		);

		expect(types).toEqual({
			"this.annotated": "string | number",
			"this.declared": "bigint",
			"this.bare": "unknown",
			"this.computed": "unknown",
		});
	});

	it("is not known to code typed before the class", () => {
		const types = statementTypes(`function early(c: C) { c.n; }
class C { n = 1; }`);

		expect(types).toEqual({ "c.n": "unknown" });
	});
});

describe("this inside an object literal", () => {
	it("is the literal in a method, an accessor, and a function property", () => {
		const types = statementTypes(`const o = {
	n: 1,
	m() { this.n; this.later; this.m2(); },
	get g() { this.label; return 1; },
	f: function () { this.m2; },
	later: true,
	label: "a",
	m2(): bigint { return 1n; },
};`);

		expect(types).toEqual({
			"this.n": "number",
			"this.later": "boolean",
			"this.m2()": "bigint",
			"this.label": "string",
			"this.m2": "() => bigint",
		});
	});

	it("is the nested literal's own inside a nested literal", () => {
		const types = statementTypes(
			`let o = { n: 1, inner: { deep: "d", read() { this.deep; this.n; } } };`,
		);

		expect(types).toEqual({ "this.deep": "string", "this.n": "unknown" });
	});

	it("stays the outer this in an arrow function", () => {
		const types = statementTypes(
			`class K { v = 1; m() { const o = { w: "w", arrow: () => { this.v; }, read() { this.w; this.v; } }; } }`,
		);

		expect(types).toEqual({ "this.v": "unknown", "this.w": "string" });
	});

	it("is nothing where something else says what the literal is to be", () => {
		const types =
			statementTypes(`interface Shape { n: string | number; m(): void }
const typed: Shape = { n: 1, m() { this.n; } };
function take(v: Shape) {}
take({ n: 2, m() { this.m; } });
const frozen = { k: 1, read() { this.k; } } as const;
const list = [{ j: 1, read() { this.j; } }];`);

		expect(types).toEqual({
			"this.n": "unknown",
			"this.m": "unknown",
			"take({ n: 2, m() { this.m; } })": "void",
			"this.k": "unknown",
			"this.j": "unknown",
		});
	});

	it("reads only what the literal spells out", () => {
		const types = statementTypes(`declare const base: { b: number };
const o = { ...base, own: 1, read() { this.own; this.b; } };`);

		expect(types).toEqual({ "this.own": "number", "this.b": "unknown" });
	});
});

describe("a rest element in a pattern", () => {
	it("collects the members an object pattern did not take", () => {
		const types =
			statementTypes(`declare const o: { a: string; b: number; c?: boolean; readonly d: bigint; m(): void };
const { a, ...rest } = o;
const { ...all } = o;
rest.b; rest.c; rest.d; rest.m; rest.a; all.a;`);

		expect(types).toEqual({
			"rest.b": "number",
			"rest.c": "boolean | undefined",
			"rest.d": "bigint",
			"rest.m": "() => void",
			"rest.a": "unknown",
			"all.a": "string",
		});
	});

	it("reads through an alias, an object literal, and a parameter", () => {
		const types = statementTypes(`type A = { x: 1; y: 2; z: 3 };
declare const al: A;
const { x, y, ...left } = al;
const { p, ...lit } = { p: 1, q: "s", r: true };
function f({ a, ...others }: { a: 1; b: 2 }) { others; }
left; lit;`);

		expect(types).toEqual({
			left: "{ z: 3 }",
			lit: "{ q: string; r: boolean }",
			others: "{ b: 2 }",
		});
	});

	it("drops readonly from what it collects", () => {
		const code =
			"declare const o: { readonly a: 1; readonly b: 2 }; const { a, ...rest } = o; rest;";
		const parsed = parse(code);
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = toTypeTree(inferTypes(parsed, scope), parsed, scope);
		const text = JSON.stringify(tree.types[tree.types.length - 1]);

		expect(text).toContain('"b"');
		expect(text).not.toContain("readonly");
	});

	it("leaves an object open to more members untyped", () => {
		const types = statementTypes(`interface I { i: 1; j: 2 }
class K { k = 1; l = 2 }
declare const i: I; declare const acc: { get g(): 1; h: 2 };
const { i: ii, ...irest } = i;
const { k, ...krest } = new K();
const { h, ...arest } = acc;
irest; krest; arest;`);

		expect(types).toEqual({
			irest: "unknown",
			krest: "unknown",
			arest: "unknown",
		});
	});

	it("collects the rest of a tuple as a shorter tuple", () => {
		const types =
			statementTypes(`declare const t: [number, string, boolean];
declare const opt: readonly [number, string?, boolean?];
const [n, ...tail] = t;
const [, , ...last] = t;
const [o1, ...orest] = opt;
const [a, b, c, ...none] = t;
for (const [k, ...vs] of [] as [string, number, boolean][]) { vs; }
tail; tail[0]; tail[1]; last; orest; none;`);

		expect(types).toEqual({
			vs: "[number, boolean]",
			tail: "[string, boolean]",
			"tail[0]": "string",
			"tail[1]": "boolean",
			last: "[boolean]",
			orest: "[string?, boolean?]",
			none: "unknown",
		});
	});

	it("collects the rest of a readonly array as a mutable one", () => {
		const types = statementTypes(`declare const ro: readonly number[];
const [first, ...rest] = ro;
rest; rest[0];`);

		expect(types).toEqual({ rest: "number[]", "rest[0]": "number" });
	});
});

describe("a pattern property with a computed key", () => {
	it("reads a member through a constant key", () => {
		const types =
			statementTypes(`declare const o: { a: string; b: number; c: boolean; 0: bigint };
const key = "a";
const zero = 0;
const { [key]: viaName, ["b"]: viaLiteral, [zero]: viaNumber, ...other } = o;
viaName; viaLiteral; viaNumber; other;`);

		expect(types).toEqual({
			viaName: "string",
			viaLiteral: "number",
			viaNumber: "bigint",
			other: "{ c: boolean }",
		});
	});

	it("binds nothing through a key only running the program settles", () => {
		const types = statementTypes(`declare const o: { a: string; b: number };
declare const dyn: string;
let changing = "a";
const { [dyn]: viaDyn, [changing]: viaLet, ...rest } = o;
viaDyn; viaLet; rest;`);

		expect(types).toEqual({
			viaDyn: "unknown",
			viaLet: "unknown",
			rest: "unknown",
		});
	});
});

describe("a call through a union of functions", () => {
	it("returns the union of what each returns", () => {
		const types = statementTypes(`type Fn = () => bigint;
declare const f: (() => string) | ((n: number) => number);
declare const g: Fn | (() => bigint) | undefined;
declare const p: ((v: unknown) => v is string) | (() => number);
declare const u: { k: () => string } | { k: () => null };
f(); g?.(); p(1); u.k();`);

		expect(types).toEqual({
			"f()": "string | number",
			"g?.()": "bigint | undefined",
			"p(1)": "number | boolean",
			"u.k()": "string | null",
		});
	});

	it("is nothing when a constituent is no single signature with a return", () => {
		const types = statementTypes(`declare function over(x: string): string;
declare function over(x: number): number;
declare const a: (() => string) | { n: 1 };
declare const b: (() => string) | typeof over;
declare const c: (() => string) | (new () => Date);
a(); c();`);

		expect(types).toEqual({ "a()": "unknown", "c()": "unknown" });
	});
});

describe("a static index signature", () => {
	it("answers for a name read off the class", () => {
		const types =
			statementTypes(`class S { static [k: string]: number | string; static known: string = ""; [k: string]: boolean; static m() { this.other; } }
S.anything; S.known; S["x-y"]; new S().inst;`);

		expect(types).toEqual({
			"this.other": "string | number",
			"S.anything": "string | number",
			"S.known": "string",
			'S["x-y"]': "string | number",
			"new S().inst": "boolean",
		});
	});

	it("answers a member a function has of its own before the signature", () => {
		const types = statementTypes(`class S { static [k: string]: number }
declare const f: { (): void; [k: string]: number };
S.name; S.prototype; S.call; S.toString; f.x;`);

		expect(types).toEqual({
			"S.name": "string",
			"S.prototype": "S",
			"S.call": "unknown",
			"S.toString": "() => string",
			"f.x": "unknown",
		});
	});
});

describe("a tuple's length", () => {
	it("is the number of elements it has", () => {
		const types =
			statementTypes(`declare const fixed: [number, string]; declare const none: [];
type Pair = [bigint, bigint]; declare const alias: Pair;
const lit = [1, "a", true] as const;
fixed.length; none.length; alias.length; lit.length;`);

		expect(types).toEqual({
			"fixed.length": "2",
			"none.length": "0",
			"alias.length": "2",
			"lit.length": "3",
		});
	});

	it("is each length it can have, and number with a rest element", () => {
		const types =
			statementTypes(`declare const opt: [number, string?, boolean?];
declare const rest: [number, ...string[]];
declare const mixed: string[] | [number, number];
opt.length; rest.length; mixed.length;`);

		expect(types).toEqual({
			"opt.length": "1 | 2 | 3",
			"rest.length": "number",
			"mixed.length": "number",
		});
	});
});

describe("a defaulted parameter of a function typed by its surroundings", () => {
	it("binds nothing from the default, and takes what a call passes it", () => {
		const types =
			statementTypes(`interface World { nest(block?: string | number, flag?: boolean): void }
function make(): World {
	return { nest: (block = 1, flag = false) => { block; flag; } };
}
declare function each(cb: (n?: bigint | number) => void): void;
each((n = 1) => { n; });
const typed: World = { nest(b = 2) { b; } };`);

		// A member of an object literal takes what its type passes it.
		expect(types).toEqual({
			block: "string | number",
			flag: "boolean",
			n: "number | bigint",
			"each((n = 1) => { n; })": "void",
			b: "string | number",
		});
	});

	it("still binds in a function nothing else types", () => {
		const types = statementTypes(`const arrow = (a = 1) => { a; };
const o = { m(b = "s") { b; }, f: (c = true) => { c; } };
class K { field = (d = 1n) => { d; }; method(e = 1) { e; } }`);

		expect(types).toEqual({
			a: "number",
			b: "string",
			c: "unknown",
			d: "bigint",
			e: "number",
		});
	});
});

describe("a union whose constituent is a name for a local alias", () => {
	const aliases = `type L = "a";
type N = 1;
type B = true;
type Tm = \`a\${string}\`;
type LL = L;
type U = "a" | "b";
type Str = string;
type Wide = U | "c";
type Obj = { a: 1 };
type G<T> = "a";
`;

	it("is reduced as what the name names", () => {
		const types =
			statementTypes(`${aliases}declare const a1: L | string; a1;
declare const a2: Tm | string; a2;
declare const a3: Tm | \`a\${string}\`; a3;
declare const a4: N | number; a4;
declare const a5: B | boolean; a5;
declare const a6: LL | string; a6;
declare const a7: L | Str; a7;
declare const a8: L | "a"; a8;
declare const a9: L | LL; a9;
declare const a10: L | "b"; a10;
declare const a11: N | 1; a11;
declare const a12: Fwd | string; a12;
type Fwd = "f";`);

		expect(types).toEqual({
			a1: "string",
			a2: "string",
			a3: "`a${string}`",
			a4: "number",
			a5: "boolean",
			a6: "string",
			a7: "string",
			a8: '"a"',
			a9: '"a"',
			a10: '"a" | "b"',
			a11: "1",
			a12: "string",
		});
	});

	it("reduces a named union, and keeps the name when all of it is left", () => {
		const types =
			statementTypes(`${aliases}declare const u1: U | string; u1;
declare const u2: U | "a"; u2;
declare const u3: "a" | U; u3;
declare const u4: U | "c"; u4;
declare const u5: Wide | string; u5;
declare const u6: Wide | number; u6;
declare const u7: Wide | "a"; u7;
declare const u8: U | null; u8;`);

		expect(types).toEqual({
			u1: "string",
			u2: "U",
			u3: "U",
			u4: 'U | "c"',
			u5: "string",
			u6: "number | Wide",
			u7: "Wide",
			u8: "U | null",
		});
	});

	it("leaves a name for anything else as the name", () => {
		const types =
			statementTypes(`${aliases}declare const o1: Obj | string; o1;
declare const o2: G<number> | string; o2;
type Self = Self | string;
declare const o3: Self | "a"; o3;`);

		expect(types.o1).toBe("string | Obj");
		expect(types.o2).toBe("string | G<number>");
		expect(typeof types.o3).toBe("string");
	});
});

describe("the modifiers on an object type's members", () => {
	it("are rendered as they were written", () => {
		const types =
			statementTypes(`declare const m1: { a?: number; readonly b: string }; m1;
declare const m2: { readonly a?: number; m?(): void }; m2;
declare const m3: { nested: { readonly deep?: string } }; m3;
declare const m4: { q?: () => void; u?: "a" | "b"; v?: number | undefined }; m4;
function f(p: { a?: number }, q?: { readonly b: 1 }) { p; q; }`);

		expect(types).toEqual({
			m1: "{ a?: number; readonly b: string }",
			m2: "{ readonly a?: number; m?: () => void }",
			m3: "{ nested: { readonly deep?: string } }",
			m4: '{ q?: () => void; u?: "a" | "b"; v?: number | undefined }',
			p: "{ a?: number }",
			q: "{ readonly b: 1 } | undefined",
		});
	});

	it("are rendered on what a const assertion makes readonly", () => {
		const types =
			statementTypes(`const o = { a: 1, n: { t: true } } as const; o;
const plain = { a: 1 }; plain;`);

		expect(types).toEqual({
			o: "{ readonly a: 1; readonly n: { readonly t: true } }",
			plain: "{ a: number }",
		});
	});

	it("leave a read of the member as it was", () => {
		const types =
			statementTypes(`declare const m: { a?: number; readonly b: string };
m.a; m.b;`);

		expect(types).toEqual({ "m.a": "number | undefined", "m.b": "string" });
	});
});

describe("a template literal expression", () => {
	it("is the string it spells when every substitution folds", () => {
		const types = statementTypes(`const t1 = \`a\${1}\`; t1;
const t2 = \`plain\`; t2;
const t3 = \`a\${1.5}\${-1}\${0x10}\`; t3;
const t4 = \`a\${t1}\`; t4;
const t5 = \`a\${\`b\${1}\`}\`; t5;
const t6 = \`a\${1 + 1}\${"x" + 2}\`; t6;
enum E { A, B = "b" }
const t7 = \`a\${E.A}\${E.B}\`; t7;
const t8 = true ? \`a\${1}\` : \`b\${2}\`; t8;
const t9 = \`\`; t9;
const t10 = \`a\${-0}\${1e21}\${1 / 3}\`; t10;`);

		expect(types).toEqual({
			t1: '"a1"',
			t2: '"plain"',
			t3: '"a1.5-116"',
			t4: '"aa1"',
			t5: '"ab1"',
			t6: '"a2x2"',
			t7: '"a0b"',
			t8: '"a1" | "b2"',
			t9: '""',
			t10: '"a01e+210.3333333333333333"',
		});
	});

	it("widens where a string literal widens", () => {
		const types = statementTypes(`let t1 = \`a\${1}\`; t1;
var t2 = \`a\${1}\`; t2;
const t3 = [\`a\${1}\`, \`b\`]; t3;
const t4 = { p: \`a\${1}\` }; t4.p;
const t5 = () => \`a\${1}\`; t5();
class K { f = \`a\${1}\`; readonly g = \`a\${1}\`; }
declare const k: K; k.f; k.g;`);

		expect(types).toEqual({
			t1: "string",
			t2: "string",
			t3: "string[]",
			"t4.p": "string",
			"t5()": "string",
			"k.f": "string",
			"k.g": '"a1"',
		});
	});

	it("is a string when a substitution does not fold", () => {
		const types = statementTypes(`declare const s: string;
const c: "q" = "q";
let l = 1;
const t1 = \`a\${s}\`; t1;
const t2 = \`a\${c}\`; t2;
const t3 = \`a\${l}\`; t3;
const t4 = \`a\${true}\`; t4;
const t5 = \`a\${1n}\`; t5;
const t6 = \`a\${null}\${undefined}\`; t6;
const t7 = \`a\${later}\`; t7;
const later = 1;
const t8 = \`\${""}\`; t8;`);

		expect(types).toEqual({
			t1: "string",
			t2: "string",
			t3: "string",
			t4: "string",
			t5: "string",
			t6: "string",
			t7: "string",
			t8: "string",
		});
	});

	it("is a string under a tag", () => {
		const parsed = parse(
			"declare function tag(s: TemplateStringsArray, ...v: unknown[]): number;\ntag`a${1}`; (tag`x`)`y${2}`;",
			{ source: true },
		);
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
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

			const node = value as { type?: string };

			if (node.type === "TemplateLiteral") {
				found.push(queries.typeToString(node as never));
			}

			Object.values(value).forEach(visit);
		})(toAST(parsed));

		expect(found).toEqual(["string", "string", "string"]);
	});
});

describe("a readonly index signature", () => {
	it("is rendered with the modifier, and read as before", () => {
		const types =
			statementTypes(`declare const a: { readonly [k: string]: number }; a; a.x; a["y"];
declare const b: { readonly [n: number]: string; [s: string]: unknown }; b; b[0]; b.x;
interface I { readonly [k: string]: boolean }
declare const c: I; c.x;
class K { readonly [k: string]: number; static readonly [k: string]: string }
declare const d: K; d.x; K.y;`);

		expect(types).toEqual({
			a: "{ readonly [key: string]: number }",
			"a.x": "number",
			'a["y"]': "number",
			b: "{ readonly [key: number]: string; [key: string]: unknown }",
			"b[0]": "string",
			"b.x": "unknown",
			"c.x": "boolean",
			"d.x": "number",
			"K.y": "string",
		});
	});

	it("records the flag on the member", () => {
		const parsed = parse(
			"interface I { readonly [k: string]: boolean; [n: number]: boolean }",
			{ source: true },
		);
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = JSON.stringify(
			toTypeTree(inferTypes(parsed, scope), parsed, scope),
		);

		expect(tree).toContain('"readonly"');
	});
});

describe("accessors in a rendered object type", () => {
	it("are one property a pair, readonly with no setter", () => {
		const types =
			statementTypes(`declare const a: { get g(): number; set s(v: number); get gs(): number; set gs(v: number); f(): void }; a;
declare const b: { set sg(v: string); get sg(): string; a: 1 }; b;
const c = { a: 1, get g(): number { return 1; }, set s(v: number) {}, get p(): string { return ""; }, set p(v: string) {} }; c;
declare const d: { get w(): number; set w(v: number | string) }; d;`);

		expect(types).toEqual({
			a: "{ readonly g: number; s: number; gs: number; f: () => void }",
			b: "{ sg: string; a: 1 }",
			c: "{ a: number; readonly g: number; s: number; p: string }",
			d: "{ w: number }",
		});
	});
});

describe("a member read through type arguments", () => {
	it("takes the argument written for its parameter", () => {
		const types =
			statementTypes(`interface Box<T> { value: T; arr: T[]; opt?: T; nested: Box<T>; u: T | null }
declare const b: Box<string>;
b.value; b.arr; b.opt; b.nested; b.nested.value; b.u;
declare const bb: Box<Box<number>>; bb.value.value;
declare const un: Box<string> | Box<number>; un.value;`);

		expect(types).toEqual({
			"b.value": "string",
			"b.arr": "string[]",
			"b.opt": "string | undefined",
			"b.nested": "Box<string>",
			"b.nested.value": "string",
			"b.u": "string | null",
			"bb.value.value": "number",
			"un.value": "string | number",
		});
	});

	it("takes a parameter's default, and nothing without one", () => {
		const types = statementTypes(`class C<T, U = number> { a!: T; b!: U }
declare const c: C<boolean>; c.a; c.b;
type Dflt<T, U = T[]> = { u: U }; declare const df: Dflt<string>; df.u;
interface NoArg<T> { v: T; n: number } declare const na: NoArg; na.n; na.v;`);

		expect(types).toEqual({
			"c.a": "boolean",
			"c.b": "number",
			"df.u": "string[]",
			"na.n": "number",
			"na.v": "unknown",
		});
	});

	it("reaches into an alias, an object type, and an index signature", () => {
		const types =
			statementTypes(`type Deep<T> = { inner: { k: T; t: [T, T] }; rec: Record<string, T>; idx: { [k: string]: T } };
declare const dp: Deep<1>; dp.inner; dp.inner.k; dp.inner.t; dp.rec; dp.idx.foo; dp.idx["x"];
interface Dict<T> { [k: string]: T } declare const di: Dict<bigint>; di.x;
declare const v: Deep<string>["inner"]["k"]; v;
declare const w: Dict<Dict<number>>[string][string]; w;`);

		expect(types).toEqual({
			"dp.inner": "{ k: 1; t: [1, 1] }",
			"dp.inner.k": "1",
			"dp.inner.t": "[1, 1]",
			"dp.rec": "Record<string, 1>",
			"dp.idx.foo": "1",
			'dp.idx["x"]': "1",
			"di.x": "bigint",
			v: "string",
			w: "number",
		});
	});

	it("goes through heritage and a second declaration", () => {
		const types = statementTypes(`interface Box<T> { value: T; arr: T[] }
interface P<T> extends Box<T[]> { own: T }
declare const p: P<number>; p.value; p.own; p.arr;
interface M<T> { a: T } interface M<T> { b: T[] }
declare const m: M<string>; m.a; m.b;
class C<T, U = number> { a!: T; b!: U; static make(): number { return 1; } }
class D extends C<string> {} declare const d: D; d.a; d.b; D.make();`);

		expect(types).toEqual({
			"p.value": "number[]",
			"p.own": "number",
			"p.arr": "number[][]",
			"m.a": "string",
			"m.b": "string[]",
			"d.a": "string",
			"d.b": "number",
			"D.make()": "number",
		});
	});

	it("is what new makes of a class written with them", () => {
		const types = statementTypes(`class C<T, U = number> { a!: T; b!: U }
const n = new C<string, bigint>(); n; n.a; n.b;
function outer<T>() { class K<U> { t!: T; u!: U } const k = new K<string>(); k.u; k.t; }
const { a, b: second } = n; a; second;`);

		expect(types).toEqual({
			n: "C<string, bigint>",
			"n.a": "string",
			"n.b": "bigint",
			"k.u": "string",
			"k.t": "T",
			a: "string",
			second: "bigint",
		});
	});
});

describe("a method called through type arguments", () => {
	const BOX = `interface Box<T> { get(): T; f: (x: T) => T; map(fn: (v: T) => T): Box<T>; is(x: unknown): x is T; pair(): [T, T]; opt?(): T;
	over(x: string): T; over(x: number): T[]; same(x: string): T; same(x: number): T; own<U>(u: U): [T, U]; cb: () => () => T }
declare const b: Box<string>;`;

	it("returns what the arguments make of its return type", () => {
		const types = statementTypes(`${BOX}
b.get(); b.f; b.f("a"); b.map; b.map(x => x).get(); b.pair(); b.own; b.cb()(); b.opt; b.opt?.();
declare const bb: Box<Box<number>>; bb.get; bb.get().get();
declare const un: Box<string> | Box<number>; un.get();`);

		expect(types).toEqual({
			"b.get()": "string",
			"b.f": "(string) => string",
			'b.f("a")': "string",
			"b.map": "((string) => string) => Box<string>",
			"b.map(x => x).get()": "string",
			"b.pair()": "[string, string]",
			"b.own": "(U) => [string, U]",
			"b.cb()()": "string",
			"b.opt": "(() => string) | undefined",
			"b.opt?.()": "string | undefined",
			"bb.get": "() => Box<number>",
			"bb.get().get()": "number",
			"un.get()": "string | number",
		});
	});

	it("chooses an overload among the rewritten signatures", () => {
		const types = statementTypes(`${BOX}
b.over; b.over("a"); b.over(1); b.same(1);`);

		expect(types).toEqual({
			"b.over": "{ (string): string; (number): string[]; }",
			'b.over("a")': "string",
			"b.over(1)": "string[]",
			"b.same(1)": "string",
		});
	});

	it("rewrites what a type predicate asserts", () => {
		const code = `${BOX}
b.is; b.is(1);`;
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const body = toAST(parsed).body;
		const read = (body[2] as unknown as { expression: never }).expression;
		const predicate = queries.getTypePredicate(read);

		expect(predicate?.parameterIndex).toBe(0);
		expect(queries.typeToStringById(predicate?.typeId ?? 0)).toBe("string");
		expect(statementTypes(code)["b.is(1)"]).toBe("boolean");
	});

	it("goes through a class, an accessor, an alias, and a base", () => {
		const types =
			statementTypes(`class C<T, U = number> { m(): [T, U] { return null!; } arrow = (): T => null!; get acc(): T { return null!; } }
declare const c: C<boolean>; c.m(); c.m; c.arrow(); c.acc;
type Fn<T> = { call: (a: T) => Promise<T> }; declare const fn: Fn<number>; fn.call(1);
class D extends C<string> {} new D().m();
declare const arr: Array<C<bigint>>; arr[0].m();`);

		expect(types).toEqual({
			"c.m()": "[boolean, number]",
			"c.m": "() => [boolean, number]",
			"c.arrow()": "boolean",
			"c.acc": "boolean",
			"fn.call(1)": "Promise<number>",
			"new D().m()": "[string, number]",
			"arr[0].m()": "[bigint, number]",
		});
	});
});

describe("the constraint of a type parameter", () => {
	const code = `function f<T extends string, U, V extends T, X extends T | number, Y extends { a: 1 }>(t: T, u: U, v: V, x: X, y: Y, n: number, tn: T | null, ta: T[]) { t; u; v; x; y; n; tn; ta; }`;
	const parsed = parse(code, { source: true });
	const queries = new Types(
		inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
		parsed,
	);
	const statements = (
		toAST(parsed).body[0] as unknown as {
			body: { body: { expression: never }[] };
		}
	).body.body;

	/**
	 * What a statement's expression is constrained to, as text.
	 * @param index The statement's position in the function's body.
	 * @returns The rendered type.
	 */
	function constrained(index: number): string {
		return queries.typeToStringById(
			queries.getConstrainedTypeId(statements[index].expression),
		);
	}

	it("is what the parameter extends, through another parameter", () => {
		expect(constrained(0)).toBe("string");
		expect(constrained(2)).toBe("string");
		expect(constrained(3)).toBe("number | T");
		expect(constrained(4)).toBe("{ a: 1 }");
		expect(
			queries.isTypeOfById(
				queries.getConstrainedTypeId(statements[0].expression),
				"string",
			),
		).toBe(true);
		// A predicate asks the constraint: every `T` here is a string.
		expect(queries.isTypeOf(statements[0].expression, "string")).toBe(true);
		expect(queries.isTypeOf(statements[1].expression, "string")).toBe(
			false,
		);
	});

	it("is the type itself with no constraint, or no parameter", () => {
		expect(constrained(1)).toBe("U");
		expect(constrained(5)).toBe("number");
		expect(constrained(6)).toBe("T | null");
		expect(constrained(7)).toBe("T[]");
		expect(queries.constrainedTypeIdById(0)).toBe(0);
	});
});

describe("the polymorphic this type", () => {
	it("is the type a member is read through", () => {
		const types =
			statementTypes(`class A { self(): this { return this; } me!: this; list(): this[] { return []; } cb(f: (x: this) => void): void {} }
class B extends A { b = 1; }
new B().self(); new B().self().b; new A().self();
declare const a: A; declare const b: B;
a.self(); b.self(); b.self; b.me; b.list(); b.cb; b.self().self().b; b["self"]();
declare const opt: B | undefined; opt?.self();`);

		expect(types).toEqual({
			"new B().self()": "B",
			"new B().self().b": "number",
			"new A().self()": "A",
			"a.self()": "A",
			"b.self()": "B",
			"b.self": "() => B",
			"b.me": "B",
			"b.list()": "B[]",
			"b.cb": "((B) => void) => void",
			"b.self().self().b": "number",
			'b["self"]()': "B",
			"opt?.self()": "B | undefined",
		});
	});

	it("goes through an interface, its heritage, and type arguments", () => {
		const types =
			statementTypes(`interface Chain { next(): this; and(o: this): this }
interface Sub extends Chain { extra: string }
declare const ch: Chain; declare const sub: Sub;
ch.next(); sub.next(); sub.next().extra; sub.and(sub).next();
class Q<T> { where(): this { return this; } first(): T { return null!; } }
declare const q: Q<string>; q.where(); q.where().first();`);

		expect(types).toEqual({
			"ch.next()": "Chain",
			"sub.next()": "Sub",
			"sub.next().extra": "string",
			"sub.and(sub).next()": "Sub",
			"q.where()": "Q<string>",
			"q.where().first()": "string",
		});
	});

	it("stays this inside the class, and constrained to it", () => {
		const code =
			"class A { self(): this { this.self(); this.self; return this; } }";
		const types = statementTypes(code);

		expect(types).toEqual({
			"this.self()": "this",
			"this.self": "() => this",
		});

		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const method = (
			toAST(parsed).body[0] as unknown as {
				body: { body: { value: { body: { body: never[] } } }[] };
			}
		).body.body[0].value.body.body;
		const call = (method[0] as { expression: never }).expression;

		expect(
			queries.typeToStringById(queries.getConstrainedTypeId(call)),
		).toBe("A");
		// A predicate asks the constraint, which is the class.
		expect(queries.isTypeOf(call, "object")).toBe(true);
		expect(
			queries.isTypeOfById(queries.getConstrainedTypeId(call), "object"),
		).toBe(true);
	});

	it("is deferred where no declaration owns it", () => {
		const types =
			statementTypes(`interface Lit { m: { inner: this } } declare const lit: Lit; lit.m.inner;
function f(this: number): this { return this; } f;`);

		expect(types).toEqual({
			"lit.m.inner": "this",
			f: "(number) => this",
		});
	});
});

describe("a member read through a type parameter", () => {
	it("is read through the constraint", () => {
		const types = statementTypes(`interface Box<T> { value: T; get(): T }
interface Dict { [k: string]: number }
class A { self(): this { return this; } n = 1 }
function f<T extends Box<string>, U extends T, D extends Dict, X extends A, N>(t: T, u: U, d: D, x: X, n: N, k: string) {
	t.value; t.get(); u.value; d.anything; d[k]; x.n; x.self(); n.value;
}`);

		expect(types).toEqual({
			"t.value": "string",
			"t.get()": "string",
			"u.value": "string",
			"d.anything": "number",
			"d[k]": "number",
			"x.n": "number",
			"x.self()": "X",
			"n.value": "unknown",
		});
	});
});

describe("type arguments written on a call", () => {
	it("stand in for the signature's own type parameters", () => {
		const types =
			statementTypes(`interface Box<T> { value: T; own<U>(u: U): [T, U] }
function id<T>(x: T): T { return x; }
declare function pair<A, B = boolean>(a: A): [A, B];
declare function dflt<A, B = A[]>(a: A): B;
declare function ret<T>(): T;
declare function plain(x: number): string;
const arrow = <T,>(x: T): T[] => [x];
declare const fnType: <T>(x: T) => Box<T>;
declare const b: Box<string>;
class G<T> { v!: T; static of<U>(u: U): G<U> { return new G<U>(); } }
id<string>("a"); id<number[]>([1]); pair<string>("a"); pair<string, number>("a"); dflt<string>("a");
ret<bigint>(); plain<string>(1); arrow<number>(1); fnType<boolean>(true).value; b.own<number>(1);
G.of<number>(1); G.of<number>(1).v;`);

		expect(types).toEqual({
			'id<string>("a")': "string",
			"id<number[]>([1])": "number[]",
			'pair<string>("a")': "[string, boolean]",
			'pair<string, number>("a")': "[string, number]",
			'dflt<string>("a")': "string[]",
			"ret<bigint>()": "bigint",
			"plain<string>(1)": "string",
			"arrow<number>(1)": "number[]",
			"fnType<boolean>(true).value": "boolean",
			"b.own<number>(1)": "[string, number]",
			"G.of<number>(1)": "G<number>",
			"G.of<number>(1).v": "number",
		});
	});
});

describe("a reference to a generic alias", () => {
	it("is called, iterated and read as what its arguments make it", () => {
		const types =
			statementTypes(`type Fn<T> = () => T; declare const fn: Fn<string>; fn();
type Fn2<T> = (x: T) => T[]; declare const fn2: Fn2<number>; fn2(1); fn2;
type L<T> = T[]; declare const l: L<string>; l[0]; l.length; for (const e of l) { e; }
declare const fnu: Fn<string> | Fn<number>; fnu();
type Pair<A, B = A> = [A, B]; declare const pr: Pair<string>; pr[1]; const [x0, x1] = pr; x1;
type Obj<T> = { a: T }; declare const o: Obj<string>; const { a } = o; a; o;
declare const nn: Maybe<string> & {}; nn; type Maybe<T> = T | undefined;`);

		expect(types).toEqual({
			"fn()": "string",
			"fn2(1)": "number[]",
			fn2: "Fn2<number>",
			"l[0]": "string",
			"l.length": "number",
			e: "string",
			"fnu()": "string | number",
			"pr[1]": "string",
			x1: "string",
			a: "string",
			o: "Obj<string>",
			nn: "string",
		});
	});

	it("is applied again where the alias names itself, or is declared later", () => {
		const types =
			statementTypes(`type Late = After<number>; declare const late: Late; late.k; type After<T> = { k: T };
type Tree<T> = { v: T; kids: Tree<T>[]; f: Fn<T> }; type Fn<T> = () => T;
declare const t: Tree<number>; t.kids[0].v; t.kids[0].kids; t.f(); t.kids[0].f(); t.kids[0].kids[0].f();`);

		expect(types).toEqual({
			"late.k": "number",
			"t.kids[0].v": "number",
			"t.kids[0].kids": "Tree<number>[]",
			"t.f()": "number",
			"t.kids[0].f()": "number",
			"t.kids[0].kids[0].f()": "number",
		});
	});

	it("resolves to the type its arguments make", () => {
		const code = `type Maybe<T> = T | undefined; type Obj<T> = { a: T }; interface Box<T> { value: T }
declare const mb: Maybe<string>; declare const o: Obj<number>; declare const b: Box<string>; function g<T>(m: Maybe<T>) { m; }
mb; o; b;`;
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const body = toAST(parsed).body as unknown as { expression: never }[];
		const [mb, o, b] = body
			.slice(-3)
			.map(statement => statement.expression);

		expect(queries.typeToString(mb)).toBe("Maybe<string>");
		expect(queries.typeToStringById(queries.getResolvedTypeId(mb))).toBe(
			"string | undefined",
		);
		expect(queries.mayBeNullish(mb)).toBe(true);
		expect(queries.isNullish(mb)).toBe(false);
		expect(queries.typeToStringById(queries.getResolvedTypeId(o))).toBe(
			"{ a: number }",
		);
		expect(
			queries.typeToStringById(queries.getPropertyTypeId(o, "a")),
		).toBe("number");
		expect(queries.typeToStringById(queries.getResolvedTypeId(b))).toBe(
			"Box",
		);
	});
});

describe("await, ?. and ! through an alias", () => {
	it("read the type the alias names", () => {
		const types =
			statementTypes(`type PN = Promise<number>; declare const pn: PN; type P<T> = Promise<T>; declare const p: P<string>;
type PU = Promise<string> | number; declare const pu: PU; type SN = string | number; declare const sn: SN;
type MU = string[] | undefined; declare const mu: MU; type Maybe<T> = T | undefined; declare const mg: Maybe<{ a: number }>;
interface O { a: number } type MO = O | null; declare const mo: MO; type Nul = null; declare const nul: Nul;
async function w() { const r = await pn; r; const s = await p; s; const u = await pu; u; const k = await sn; k; }
mu?.[0]; mu?.length; mg?.a; mo?.a; mu![0]; mo!.a; mo!; sn!; nul!;`);

		expect(types).toEqual({
			r: "number",
			s: "string",
			u: "string | number",
			k: "SN",
			"mu?.[0]": "string | undefined",
			"mu?.length": "number | undefined",
			"mg?.a": "number | undefined",
			"mo?.a": "number | undefined",
			"mu![0]": "string",
			"mo!.a": "number",
			"mo!": "O",
			"sn!": "SN",
			"nul!": "never",
		});
	});
});

describe("iterating through type arguments", () => {
	it("yields the element the arguments make", () => {
		const types =
			statementTypes(`class Pairs<K, V> { [Symbol.iterator](): Iterator<[K, V]> { return null!; } }
declare const ps: Pairs<string, number>; for (const v of ps) { v; } [...ps];
interface It<T> extends Iterable<T[]> {} declare const it: It<number>; for (const w of it) { w; }
class Sub<T> extends Pairs<T, T[]> {} declare const sb: Sub<boolean>; for (const x of sb) { x; }
class Feed<T> { [Symbol.asyncIterator](): AsyncIterator<T | null> { return null!; } }
declare const fd: Feed<bigint>; async function f() { for await (const y of fd) { y; } }`);

		expect(types).toEqual({
			v: "[string, number]",
			"[...ps]": "[string, number][]",
			w: "number[]",
			x: "[boolean, boolean[]]",
			y: "bigint | null",
		});
	});
});

describe("type arguments inferred from a call's arguments", () => {
	const DECLARED = `interface Box<T> { value: T; own<U>(u: U): [T, U]; map<U>(f: (v: T) => U): Box<U> }
declare function id<T>(x: T): T;
declare function wrap<T>(x: T): Box<T>;
declare function arr<T>(x: T): T[];
declare function strs<T extends string>(x: T): T[];
declare function first<T>(xs: T[]): T;
declare function dflt<T = string>(x?: T): T;
declare function con<T extends number>(): T;
declare function ret<T>(): T;
declare function rest<T>(...xs: T[]): T[];
declare function tup<A, B>(t: [A, B]): [B, A];
declare function prom<T>(p: Promise<T>): T;
declare function fnr<T>(f: () => T): T[];
declare function fnp<T>(f: (x: T) => void, v: T): T;
declare function ob<T>(o: { v: T }): T[];
declare function nul<T>(x: T | null): T;
declare function two<T>(a: T, b: T): T;
declare function over<T>(x: T, y: string): T; declare function over<T>(x: T, y: number): T[];
declare const s: string; declare const n: number; declare const lit: "a"; declare const b: Box<string>;
declare const sn: string | null; declare const tu: [string, number]; declare const ps: Promise<number>; enum E { A, B }`;

	it("reads a type parameter from the argument it stands for", () => {
		const types = statementTypes(`${DECLARED}
id(s); id(n); id(b); id([s]); id({ a: 1 }); first([s]); first([1, 2]); wrap(s); wrap(n).value;
tup(tu); prom(ps); fnr(() => s); fnr(() => "a"); fnp(x => {}, s); ob({ v: s }); nul(sn); nul(s);
rest(s); rest(s, s); two(s, s); over(s, "a"); over(s, 1); b.own(s); b.map(() => n);
id(id(s)); wrap(wrap(n)).value.value; arr(arr(s));`);

		expect(types).toEqual({
			"id(s)": "string",
			"id(n)": "number",
			"id(b)": "Box<string>",
			"id([s])": "string[]",
			"id({ a: 1 })": "{ a: number }",
			"first([s])": "string",
			"first([1, 2])": "number",
			"wrap(s)": "Box<string>",
			"wrap(n).value": "number",
			"tup(tu)": "[number, string]",
			"prom(ps)": "number",
			"fnr(() => s)": "string[]",
			'fnr(() => "a")': "string[]",
			"fnp(x => {}, s)": "string",
			"ob({ v: s })": "string[]",
			"nul(sn)": "string",
			"nul(s)": "string",
			"rest(s)": "string[]",
			"rest(s, s)": "string[]",
			"two(s, s)": "string",
			'over(s, "a")': "string",
			"over(s, 1)": "string[]",
			"b.own(s)": "[string, string]",
			"b.map(() => n)": "Box<number>",
			"id(id(s))": "string",
			"wrap(wrap(n)).value.value": "number",
			"arr(arr(s))": "string[][]",
		});
	});

	it("keeps or widens a literal as the checker does", () => {
		const types = statementTypes(`${DECLARED}
id("a"); id(1); id(true); id(null); id(lit); id(E.A); id(1n);
wrap("a"); wrap(1); wrap(true); arr("a"); b.own(1); strs("a"); strs(lit);
const kept = id("a"); kept; let widened = id("a"); widened;`);

		expect(types).toEqual({
			'id("a")': '"a"',
			"id(1)": "1",
			"id(true)": "true",
			"id(null)": "null",
			"id(lit)": '"a"',
			"id(E.A)": "E.A",
			"id(1n)": "1n",
			'wrap("a")': "Box<string>",
			"wrap(1)": "Box<number>",
			"wrap(true)": "Box<boolean>",
			'arr("a")': "string[]",
			"b.own(1)": "[string, number]",
			'strs("a")': '"a"[]',
			"strs(lit)": '"a"[]',
			kept: '"a"',
			widened: "string",
		});
	});

	it("falls back to a default, a constraint, and unknown", () => {
		const types = statementTypes(`${DECLARED}
dflt(); dflt(n); con(); ret(); rest();`);

		expect(types).toEqual({
			"dflt()": "string",
			"dflt(n)": "number",
			"con()": "number",
			"ret()": "unknown",
			"rest()": "unknown[]",
		});
	});

	it("records nothing where the arguments do not settle it", () => {
		const types = statementTypes(`${DECLARED}
declare const anything: Elsewhere; declare const spread: string[];
two(s, n); two(1, 2); wrap(lit); wrap(E.A); arr(lit); rest(...spread); tup([s, n]); nul(null);
fnp((x: string) => {}, s); fnr(function (p?) { return p; });`);

		for (const [text, type] of Object.entries(types)) {
			expect(type, text).toBe("unknown");
		}
	});

	it("infers through a method, an arrow function, and an enclosing type parameter", () => {
		const types = statementTypes(`${DECLARED}
function inner<T>(x: T, y: T[]) { id(x); wrap(x); arr(y); first(y); }
class K<T> { m<U>(u: U): [T, U] { return null!; } static of<V>(v: V): K<V> { return null!; } }
declare const k: K<string>; k.m(n); k.m(k); K.of(s); K.of(s).m(n);
const f2 = <T,>(x: T) => x; f2(s);`);

		expect(types).toEqual({
			"id(x)": "T",
			"wrap(x)": "Box<T>",
			"arr(y)": "T[][]",
			"first(y)": "T",
			"k.m(n)": "[string, number]",
			"k.m(k)": "[string, K<string>]",
			"K.of(s)": "K<string>",
			"K.of(s).m(n)": "[string, number]",
			"f2(s)": "string",
		});
	});
});

describe("type arguments inferred at new", () => {
	it("come from the constructor's arguments", () => {
		const types =
			statementTypes(`class G<T> { v!: T; constructor(x?: T) {} m(): T { return this.v; } }
declare const s: string; declare const n: number;
new G(1); new G(1).v; new G("a").m(); new G(s); new G(s).v;
class P<A, B = A[]> { constructor(public a: A, public b?: B) {} } new P(s); new P(s).a; new P(s).b; new P(s, n);
class W<T> { constructor(xs: T[], f: () => T) {} v!: T } new W([s], () => s).v; new W([1], () => 2);
const g = new G(n); g.v; g.m();`);

		expect(types).toEqual({
			"new G(1)": "G<number>",
			"new G(1).v": "number",
			'new G("a").m()': "string",
			"new G(s)": "G<string>",
			"new G(s).v": "string",
			"new P(s)": "P<string, string[]>",
			"new P(s).a": "string",
			"new P(s).b": "string[] | undefined",
			"new P(s, n)": "P<string, number>",
			"new W([s], () => s).v": "string",
			"new W([1], () => 2)": "W<number>",
			"g.v": "number",
			"g.m()": "number",
		});
	});

	it("fall back to a default, a constraint, and unknown", () => {
		const types =
			statementTypes(`class G<T> { v!: T; constructor(x?: T) {} }
class N<T> { v!: T; n = 1 } class D<T = string, U extends number = number> { t!: T; u!: U }
new G(); new G().v; new N(); new N().v; new N().n; new D(); new D().t; new D().u;
class NG { x = 1 } new NG(); new NG().x;`);

		expect(types).toEqual({
			"new G()": "G<unknown>",
			"new G().v": "unknown",
			"new N()": "N<unknown>",
			"new N().v": "unknown",
			"new N().n": "number",
			"new D()": "D<string, number>",
			"new D().t": "string",
			"new D().u": "number",
			"new NG()": "NG",
			"new NG().x": "number",
		});
	});

	it("leave a member untyped where the arguments do not say", () => {
		const code = `class G<T> { v!: T; n = 1; constructor(x?: T) {} m(): T { return this.v; } }
declare const s: string; declare const n: number; declare const lit: "a";
class H<T> extends G<T[]> {}
class O<T> { constructor(x: T); constructor(x: T, y: T); constructor(x: T, y?: T) {} v!: T; k = "" }
class W<T> { constructor(xs: T[], f: () => T) {} v!: T }
new G(lit).v; new G(lit).n; new H(s).v; new H(s).n; new O(s).v; new O(s).k; new W([s], () => n).v;`;
		const types = statementTypes(code);

		expect(types).toEqual({
			"new G(lit).v": "unknown",
			"new G(lit).n": "number",
			"new H(s).v": "unknown",
			"new H(s).n": "number",
			"new O(s).v": "unknown",
			"new O(s).k": "string",
			"new W([s], () => n).v": "unknown",
		});

		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const body = toAST(parsed).body as unknown as {
			expression: { object: never };
		}[];
		const made = body[7].expression.object;

		// `new G(lit)` is an object whose one type argument is unknown.
		expect(queries.isTypeOf(made, "object")).toBe(true);
		// The query answers as the read does: not with the class's own `T`.
		expect(queries.getPropertyTypeId(made, "v")).toBe(0);
		expect(queries.getPropertyTypeId(made, "n")).not.toBe(0);
	});
});

describe("a tagged template", () => {
	it("is what its tag returns", () => {
		const types =
			statementTypes(`declare function tag(s: TemplateStringsArray, ...v: unknown[]): number;
declare function gen<T>(s: TemplateStringsArray, ...v: T[]): T[];
declare function plain<T>(s: TemplateStringsArray): string;
declare function over(s: TemplateStringsArray): boolean; declare function over(s: TemplateStringsArray, a: number): boolean;
declare function diff(s: TemplateStringsArray): boolean; declare function diff(s: TemplateStringsArray, a: number): string;
type Tag = (s: TemplateStringsArray) => bigint; declare const aliased: Tag;
declare const o: { t(s: TemplateStringsArray): string[] }; declare const nothing: Elsewhere;
tag\`a\${1}\`; gen<string>\`a\`; gen\`a\${1}\`; plain\`a\`; over\`a\`; diff\`a\`; aliased\`a\`; o.t\`a\`; nothing\`a\`;
const made = tag\`b\`; made;`);

		expect(types).toEqual({
			"tag`a${1}`": "number",
			"gen<string>`a`": "string[]",
			"gen`a${1}`": "unknown",
			"plain`a`": "string",
			"over`a`": "boolean",
			"diff`a`": "unknown",
			"aliased`a`": "bigint",
			"o.t`a`": "string[]",
			"nothing`a`": "unknown",
			made: "number",
		});
	});
});

describe("a let initialized from an annotated name", () => {
	it("keeps the literal type the name was declared with", () => {
		const types =
			statementTypes(`declare const lit: "a"; declare const lits: "a" | 1; declare const yes: true;
const inferred = "a"; const asserted = "a" as const;
let a = lit; a; let b = lits; b; let c = yes; c; var d = lit; d;
let e = inferred; e; let f = asserted; f; let g = "a"; g;
function h(p: 2, q = 3) { let i = p; i; let j = q; j; }`);

		expect(types).toEqual({
			a: '"a"',
			b: '"a" | 1',
			c: "true",
			d: '"a"',
			e: "string",
			f: "string",
			g: "string",
			i: "2",
			j: "number",
		});
	});
});

describe("a type parameter outside its declaration", () => {
	it("is never what a call or a member answers with", () => {
		const types =
			statementTypes(`declare const fu: (<T>(x: T) => T) | (() => string); fu(1);
declare const fs: (<T>(x: T) => number) | (() => string); fs(1);
const CE = class<T> { v!: T; n = 1; get(): T[] { this.v; return [this.v]; } };
new CE().v; new CE().n; new CE().get(); new CE().get;`);

		expect(types).toEqual({
			"fu(1)": "unknown",
			"fs(1)": "string | number",
			"this.v": "T",
			"new CE().v": "unknown",
			"new CE().n": "number",
			"new CE().get()": "unknown",
			"new CE().get": "unknown",
		});
	});
});

describe("a function with a block for a body", () => {
	it("returns what its return statements do", () => {
		const types =
			statementTypes(`declare function fnr<T>(cb: () => T): T[]; declare const c: boolean; declare const s: string; declare function fail(): never;
function f(c: boolean) { if (c) { return 1; } return "a"; }
function g() {}
function h(c: boolean) { if (c) return 1; }
function one() { return 1; }
function lit() { return "a" as const; }
function two(c: boolean) { if (c) return true; return false; }
function same(c: boolean) { if (c) return 1; return 1; }
function bare(c: boolean) { if (c) return; return s; }
function thrower() { throw new Error(); }
const arrowThrower = () => { throw new Error(); };
const expression = function () { throw new Error(); };
const spin = () => { for (;;) {} };
const loops = () => { while (true) { if (c) return 1; } };
const breaks = () => { for (;;) { if (c) break; } };
async function as() { return 1; }
async function av() {}
function nested() { const inner = () => { return "x"; }; return inner; }
function untyped(p: any) { return p.q.r; }
function both(c: boolean) { if (c) { return 1; } else { return s; } }
function tried() { try { return 1; } catch { return 2; } }
function fin() { try { s; } finally { return 1; } }
function sw(k: 1 | 2) { switch (k) { case 1: return "a"; case 2: return "b"; } }
function* gen() { return 1; }
function annotated(): number { return 1; }
function nul() { return null; }
function und() { return undefined; }
class C { m() { return 1; } n() { throw new Error(); } get v() { return 1; } static s() { return s; } constructor() { return; } }
const o = { m() { return 1; }, n() { throw new Error(); }, a: () => { return s; } };
function tf() { try { return 1; } finally { s; } }
const sw2 = (k: 1 | 2) => { while (true) { switch (k) { case 1: break; default: return 1; } } };
const ft = () => { for (; true; ) { if (c) { return s; } } };
function wl() { while (c) { return 1; } }
function lb() { out: for (;;) { for (;;) { break out; } } }
const tc = () => { try { throw new Error(); } catch { throw new Error(); } };
tf(); sw2(1); ft(); wl(); lb(); tc();
f(true); g(); h(true); one(); lit(); two(c); same(c); bare(c); thrower(); arrowThrower(); expression(); spin(); loops(); breaks();
as(); av(); nested(); untyped(1); both(c); tried(); fin(); sw(1); gen(); annotated(); nul(); und();
new C().m(); new C().n(); C.s(); o.m(); o.n(); o.a();
fnr(function () { return 1; }); fnr(() => { return s; });`);

		delete types.s;
		expect(types).toEqual({
			"tf()": "number",
			"sw2(1)": "1 | undefined",
			"ft()": "string",
			"wl()": "1 | undefined",
			"lb()": "void",
			"tc()": "never",
			"f(true)": '1 | "a"',
			"g()": "void",
			"h(true)": "1 | undefined",
			"one()": "number",
			"lit()": '"a"',
			"two(c)": "boolean",
			"same(c)": "number",
			"bare(c)": "string | undefined",
			"thrower()": "void",
			"arrowThrower()": "never",
			"expression()": "never",
			"spin()": "never",
			"loops()": "number",
			"breaks()": "void",
			"as()": "Promise<number>",
			"av()": "Promise<void>",
			"nested()": "() => string",
			"untyped(1)": "any",
			"both(c)": "string | 1",
			"tried()": "1 | 2",
			"fin()": "number",
			"sw(1)": '"a" | "b" | undefined',
			"gen()": "unknown",
			"annotated()": "number",
			"nul()": "null",
			"und()": "undefined",
			"new C().m()": "number",
			"new C().n()": "void",
			"C.s()": "string",
			"o.m()": "number",
			"o.n()": "never",
			"o.a()": "string",
			"fnr(function () { return 1; })": "number[]",
			"fnr(() => { return s; })": "string[]",
		});
	});
});

describe("the name undefined", () => {
	it("is typed as the value it names, unless the program declares it", () => {
		const types =
			statementTypes(`declare const c: boolean; declare const s: string | undefined;
const u = undefined; let v = undefined; const w = c ? "a" : undefined;
function f() { return undefined; }
function g(c: boolean) { if (c) return 1; return undefined; }
function h(undefined: number) { undefined; }
const o = { undefined, k: undefined };
u; v; w; f(); g(c); o.k; o.undefined; s ?? undefined; [undefined, 1]; void 0;`);

		expect(types).toEqual({
			undefined: "number",
			u: "undefined",
			v: "unknown",
			w: '"a" | undefined',
			"f()": "undefined",
			"g(c)": "1 | undefined",
			"o.k": "undefined",
			"o.undefined": "undefined",
			"s ?? undefined": "string | undefined",
			"[undefined, 1]": "(number | undefined)[]",
			"void 0": "undefined",
		});
	});
});
