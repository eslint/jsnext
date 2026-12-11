/**
 * @fileoverview The parameters of a function written where a function
 * type is stated: the value of an annotated variable or field, what is
 * assigned to a target declared as a function, and the operand of an
 * assertion.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";

const TYPES = `type Handler = (event: Date, n: number) => void;
type Gen<T> = (value: T, key: string) => T;
type Rest = (first: string, ...more: number[]) => void;
`;

/**
 * The type of every expression statement of a program, however deep.
 * @param code The program's text, after the shared type declarations.
 * @returns Each statement's text and type, as the queries print it.
 */
function statements(code: string): string[] {
	const text = TYPES + code;
	const parsed = parse(text, { source: true, sourceType: "script" });
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "script" }));
	const queries = new Types(types, parsed);
	const found: string[] = [];

	/**
	 * Visits a node and everything under it.
	 * @param node The node, a list of nodes, or anything else.
	 * @returns Nothing.
	 */
	function visit(node: unknown): void {
		if (node === null || typeof node !== "object") {
			return;
		}

		if (Array.isArray(node)) {
			node.forEach(visit);
			return;
		}

		const record = node as {
			type?: string;
			expression?: { start: number; end: number };
		};

		if (record.type === "ExpressionStatement" && record.expression) {
			const expression = record.expression;

			if (expression.end - expression.start < 12) {
				found.push(
					`${text.slice(expression.start, expression.end)}: ${queries.typeToString(expression as never)}`,
				);
			}
		}

		for (const key of Object.keys(record)) {
			if (key !== "type") {
				visit((record as Record<string, unknown>)[key]);
			}
		}
	}

	visit(toAST(parsed).body);

	return found;
}

describe("a function written where a function type is stated", () => {
	it("takes its parameters from an annotated variable", () => {
		expect(
			statements(`const h: Handler = (e, n) => { e; n; };
let l: Handler = function (e) { e; };
const i: (a: string, b?: number) => void = (a, b) => { a; b; };
const g: Gen<number> = (value, key) => { value; key; return value; };
const o: Handler | undefined = (e, n) => { e; n; };`),
		).toEqual([
			"e: Date",
			"n: number",
			"e: Date",
			"a: string",
			"b: number | undefined",
			"value: number",
			"key: string",
			"e: Date",
			"n: number",
		]);
	});

	it("takes a rest, a default, a pattern, and `this` as a callback does", () => {
		expect(
			statements(`const r: Rest = (first, ...more) => { first; more; };
const s: Rest = (first, a, b) => { first; a; b; };
const d: Handler = (e, n = 1) => { e; n; };
const p: (pair: [string, number], o: { a: 1 }) => void = ([s1, n1], { a }) => { s1; n1; a; };
const t: (this: Date, x: number) => void = function (x) { this; x; };`),
		).toEqual([
			"first: string",
			"more: number[]",
			"first: string",
			"a: number",
			"b: number",
			"e: Date",
			"n: number",
			"s1: string",
			"n1: number",
			"a: 1",
			"this: Date",
			"x: number",
		]);
	});

	it("takes its parameters from an annotated field", () => {
		expect(
			statements(`class K {
	handler: Handler = (e, n) => { e; n; };
	static s: Gen<string> = (value) => { value; return value; };
	plain = (q) => { q; };
}`),
		).toEqual(["e: Date", "n: number", "value: string", "q: unknown"]);
	});

	it("takes its parameters from what it is assigned to", () => {
		expect(
			statements(`interface Inst { check: (payload: string) => void; parse?: (payload: number, ctx: boolean) => number; plain: string }
declare const inst: Inst; declare const deep: { inner: Inst };
let later: Handler; later = (e, n) => { e; n; };
let inferred = (a: number, b: string) => {}; inferred = (a, b) => { a; b; };
inst.check = payload => { payload; };
inst.parse = function (payload, ctx) { payload; ctx; return 1; };
deep.inner.check = payload => { payload; };
class K { later?: Handler; constructor() { this.later = (e, n) => { e; n; }; } }`),
		).toEqual([
			"e: Date",
			"n: number",
			"a: number",
			"b: string",
			"payload: string",
			"payload: number",
			"ctx: boolean",
			"payload: string",
			"e: Date",
			"n: number",
		]);
	});

	it("takes its parameters from an assertion", () => {
		expect(
			statements(`const a = ((e, n) => { e; n; }) as Handler;
const s = ((e, n) => { e; n; }) satisfies Handler;
const u = (function (e) { e; }) as Handler | null;`),
		).toEqual(["e: Date", "n: number", "e: Date", "n: number", "e: Date"]);
	});

	it("is typed by nothing where the type passes fewer than it must be", () => {
		expect(
			statements(`declare function run(cb: (a: string, b: number) => void): void;
const e1: Handler = (e, n, z) => { e; n; z; };
const e2: Handler = (e, n, z?) => { e; n; };
const e3: Rest = (a, b, c, d) => { a; d; };
run((a, b, c) => { a; b; });
run((a, b, c = 1) => { a; b; });`),
		).toEqual([
			"e: unknown",
			"n: unknown",
			"z: unknown",
			"e: Date",
			"n: number",
			"a: string",
			"d: number",
			"a: unknown",
			"b: unknown",
			"a: string",
			"b: number",
		]);
	});

	it("is typed by nothing where no one function type is stated", () => {
		expect(
			statements(`type Over = { (a: string): void; (a: number, b: number): void };
type Generic = <T>(x: T) => T;
type Either = ((x: string) => void) | ((x: number) => void);
interface Inst { plain: string }
declare const inst: Inst;
const ov: Over = (a) => { a; };
const ge: Generic = x => { x; return x; };
const ei: Either = x => { x; };
const an: any = (q) => { q; };
const c = ((w) => { w; }) as const;
var untyped; untyped = (v) => { v; };
inst.plain = (zz) => { zz; };
const typed: Handler = (e: Date, n: string) => { e; n; };`),
		).toEqual([
			"a: unknown",
			"x: unknown",
			"x: unknown",
			"q: unknown",
			"w: unknown",
			"v: unknown",
			"zz: unknown",
			"e: Date",
			"n: string",
		]);
	});
});

describe("a function a function returns", () => {
	it("takes its parameters from the return type stated", () => {
		expect(
			statements(`function make(): Handler { return (e, n) => { e; n; }; }
function pick(flag: boolean): Handler { if (flag) { return e => { e; }; } return function (e, n) { e; n; }; }
const arrow = (): Gen<string> => (value, key) => { value; key; return value; };
class C { m(): Handler { return (e, n) => { e; n; }; } get g(): Rest { return (first, ...more) => { first; more; }; } }
const o = { m(): Handler { return e => { e; }; } };
function maybe(): Handler | undefined { return e => { e; }; }`),
		).toEqual([
			"e: Date",
			"n: number",
			"e: Date",
			"e: Date",
			"n: number",
			"value: string",
			"key: string",
			"e: Date",
			"n: number",
			"first: string",
			"more: number[]",
			"e: Date",
			"e: Date",
		]);
	});

	it("takes them from the function type stated for the one around it", () => {
		expect(
			statements(`const stated: () => Handler = () => { return (e, n) => { e; n; }; };
const short: () => Handler = () => (e, n) => { e; n; };
const curried: (a: string) => (b: number) => (c: boolean) => void = a => b => c => { a; b; c; };
let late: (a: string) => Handler; late = a => e => { a; e; };`),
		).toEqual([
			"e: Date",
			"n: number",
			"e: Date",
			"n: number",
			"a: string",
			"b: number",
			"c: boolean",
			"a: string",
			"e: Date",
		]);
	});

	it("takes nothing where the return type is not what is returned", () => {
		expect(
			statements(`async function later(): Promise<Handler> { return e => { e; }; }
function* gen(): Generator<number, Handler> { return e => { e; }; }
function none() { return e => { e; }; }
function inner(): Handler { const f = () => { return q => { q; }; }; return e => { e; }; }
function many(): Handler { return (a, b, c) => { a; b; c; }; }
function own(): <T>(x: T) => T { return x => { x; return x; }; }`),
		).toEqual([
			"e: unknown",
			"e: unknown",
			"e: unknown",
			"q: unknown",
			"e: Date",
			"a: unknown",
			"b: unknown",
			"c: unknown",
			"x: unknown",
		]);
	});
});

describe("a function written where an object type with a call signature is stated", () => {
	it("takes its parameters from the signature", () => {
		expect(
			statements(`interface Issue { code: string }
interface Plain { (issue: Issue): string }
interface Kid extends Plain { tag?: string }
interface Defaulted<T extends Issue = Issue> { (issue: T): string }
interface Two { (a: string): void; (a: number, b: number): void }
interface Own { <T>(a: T): T }
interface Made { new (a: string): Date }
const a: Plain = issue => { issue; return ""; };
const b: Kid = issue => { issue; return ""; };
const c: Plain & { tag?: 1 } = issue => { issue; return ""; };
const d: Defaulted<Issue> = issue => { issue; return ""; };
const e: () => Plain = () => issue => { issue; return ""; };
class F { on: Plain | undefined = issue => { issue; return ""; }; }
const g: Defaulted = issue => { issue; return ""; };
const h: Two = first => { first; };
const i: Own = first => { first; return first; };
const j: Made = first => { first; };`),
		).toEqual([
			"issue: Issue",
			"issue: Issue",
			"issue: Issue",
			"issue: Issue",
			"issue: Issue",
			"issue: Issue",
			// A type parameter left at its default is not read.
			"issue: unknown",
			// Nor are overloads, a signature's own parameters, or `new`.
			"first: unknown",
			"first: unknown",
			"first: unknown",
		]);
	});
});

describe("a function written in an object literal", () => {
	const declarations = `interface Options { on: Handler; off?: Handler; nested: { deep: (s: string) => void }; name: string; each(item: boolean, i: number): void }
interface Spec<N extends string> { type: N; handler: (context: Date, args: string[]) => N; build?: (group: N[], options: number) => void }
declare function configure(options: Options): void;
declare function define<N extends string>(spec: Spec<N>): void;
declare function second(name: string, options?: Options): void;
declare function over(options: Options): void;
declare function over(name: string, options: Options): void;
declare function rest(...all: Options[]): void;
`;

	it("takes its parameters from the type stated for the literal", () => {
		expect(
			statements(`${declarations}const a: Options = { on(e, n) { e; n; }, off: e => { e; }, nested: { deep: s => { s; } }, name: "x", each(item, i) { item; i; } };
function make(): Options { return { on(e) { e; }, nested: { deep(s) { s; } }, name: "", each: function (item) { item; } }; }
let b: Options; b = { on: e => { e; }, nested: { deep: s => { s; } }, name: "", each() {} };
({ on(e) { e; }, nested: { deep: s => { s; } }, name: "", each() {} }) as Options;`),
		).toEqual([
			"e: Date",
			"n: number",
			"e: Date",
			"s: string",
			"item: boolean",
			"i: number",
			"e: Date",
			"s: string",
			"item: boolean",
			"e: Date",
			"s: string",
			"e: Date",
			"s: string",
		]);
	});

	it("takes them from the parameter the literal is passed to", () => {
		expect(
			statements(`${declarations}configure({ on: (e, n) => { e; n; }, nested: { deep(s) { s; } }, name: "x", each(item) { item; } });
second("x", { on(e) { e; }, nested: { deep: s => { s; } }, name: "", each() {} });`),
		).toEqual([
			"e: Date",
			"n: number",
			"s: string",
			"item: boolean",
			"e: Date",
			"s: string",
		]);
	});

	it("takes nothing that mentions a type parameter the call has yet to settle", () => {
		expect(
			statements(`${declarations}define({ type: "a", handler: (context, args) => { context; args; return "a"; }, build(group, options) { group; options; } });
define<"q">({ type: "q", handler(context) { context; return "q"; }, build: (group, options) => { group; options; } });`),
		).toEqual([
			"context: Date",
			"args: string[]",
			"group: unknown",
			"options: number",
			"context: Date",
			'group: "q"[]',
			"options: number",
		]);
	});

	it("takes nothing where the type or the member is not certain", () => {
		expect(
			statements(`${declarations}over({ on(e) { e; }, nested: { deep: s => { s; } }, name: "", each() {} });
rest({ on(e) { e; }, nested: { deep: s => { s; } }, name: "", each() {} });
const c: Options = { ["on"]: e => { e; }, other: z => { z; } } as any;
const u: Options | { on: (x: string) => void } = { on(e) { e; } } as any;
const plain = { on(e) { e; } };`),
		).toEqual([
			"e: unknown",
			"s: unknown",
			"e: unknown",
			"s: unknown",
			"e: unknown",
			"z: unknown",
			"e: unknown",
			"e: unknown",
		]);
	});
});

describe("a type parameter an object literal's own member settles", () => {
	const nodes = `type Nodes = { accent: { type: "accent"; label: string; base: number }; op: { type: "op"; lim: boolean } };
type Kind = keyof Nodes;
type NodeOf<T extends Kind> = Nodes[T];
type Build<N extends Kind> = (group: NodeOf<N>, options: number) => string;
type Handle<N extends Kind> = (context: Date, args: string[]) => NodeOf<"op"> | NodeOf<N>;
type Spec<N extends Kind> = { type: N; names: string[]; handler?: Handle<N> | null; build?: Build<N> };
declare function define<N extends Kind>(spec: Spec<N>): void;
`;
	const edges = `declare function wide<N>(spec: { type: N; cb: (x: N) => void }): void;
declare function str<N extends string>(spec: { type: N; cb: (x: N[]) => void }): void;
declare function num<N extends number>(spec: { type: N; cb: (x: N) => void }): void;
declare function two<N extends string>(spec: { type: N; again: N; cb: (x: N) => void }): void;
declare function made<N extends string>(spec: { type: N; make: () => N; cb: (x: N) => void }): void;
declare function named<N extends string>(name: N, spec: { type: N; cb: (x: N) => void }): void;
declare function held<N extends "a" | "b">(spec: { type: N; cb: (x: N) => void }): void;
declare function back<N extends string>(spec: { type: N; cb: (x: N) => N }): void;
declare function pair<N extends string, M>(spec: { type: N; m: M; cb: (x: N, y: M) => void }): void;
`;

	it("is what the literal writes for the member declared as it", () => {
		expect(
			statements(`${nodes}define({ type: "accent", names: [], build(group, options) { group.label; group.base; options; return ""; } });
define({ type: "op", names: [], handler: null, build: group => { group.lim; return ""; } });
define({ type: "op", names: [], handler(context, args) { context; args; return { type: "op", lim: true }; }, build(group) { group.lim; return ""; } });`),
		).toEqual([
			"group.label: string",
			"group.base: number",
			"options: number",
			"group.lim: boolean",
			"context: Date",
			"args: string[]",
			"group.lim: boolean",
		]);
	});

	it("is a literal where the constraint holds one, and is widened where there is none", () => {
		expect(
			statements(`${edges}wide({ type: "a", cb(x) { x; } });
wide({ type: 1, cb: x => { x; } });
str({ type: "a", cb(x) { x; } });
num({ type: 3, cb(x) { x; } });
held({ type: "a", cb(x) { x; } });
two({ type: "a", again: "a", cb(x) { x; } });
pair({ type: "a", m: 1, cb(x, y) { x; y; } });`),
		).toEqual([
			"x: string",
			"x: number",
			'x: "a"[]',
			"x: 3",
			'x: "a"',
			'x: "a"',
			'x: "a"',
			"y: number",
		]);
	});

	it("is left unsaid where anything else bears on it", () => {
		expect(
			statements(`${edges}two({ type: "a", again: "b", cb(x) { x; } });
made({ type: "a", make: () => "b", cb(x) { x; } });
named("q", { type: "a", cb(x) { x; } });
held({ type: "c" as any, cb(x) { x; } });
back({ type: "a", cb(x) { x; return "b"; } });
const k = "a";
str({ type: k, cb(x) { x; } });
const sp = { type: "b" as const };
str({ type: "a", ...sp, cb(x) { x; } });
str({ ["type"]: "a", cb(x) { x; } });
str({ type: \`a\`, cb(x) { x; } });`),
		).toEqual([
			"x: unknown",
			"x: unknown",
			"x: unknown",
			"x: unknown",
			"x: unknown",
			"x: unknown",
			"x: unknown",
			"x: unknown",
			"x: unknown",
		]);
	});
});

describe("an indexed access type read by a type parameter", () => {
	const table = `type Table = { a: number; b: string; d: Date };
type At<K extends keyof Table> = Table[K];
type Id<T> = T;
type Elem<T extends unknown[]> = T[number];
`;

	it("is read once the parameter is replaced", () => {
		expect(
			statements(`${table}declare const at: At<"b">;
at.length;
declare const d: At<"d">;
d.getTime();
declare const e: Elem<Date[]>;
e.getTime();
declare function prop<K extends keyof Table>(k: K): Table[K];
prop("a");
prop("d");
const on: (v: At<"d">) => void = v => { v.getTime(); };`),
		).toEqual([
			"at.length: number",
			"d.getTime(): number",
			"e.getTime(): number",
			'prop("a"): number',
			'prop("d"): Date',
			"v.getTime(): number",
		]);
	});

	it("reads a member through an alias that is its own parameter", () => {
		expect(
			statements(`${table}declare const a: Id<{ label: string }>;
a.label;
declare const b: Id<Date>;
b.getTime();
declare const c: Id<string[]>;
c.length;`),
		).toEqual([
			"a.label: string",
			"b.getTime(): number",
			"c.length: number",
		]);
	});

	it("stays unread while the parameter is one", () => {
		expect(
			statements(
				`${table}function inner<K extends keyof Table>(k: K, v: At<K>, w: Table[K]) { v; w; }`,
			),
		).toEqual(["v: At<K>", "w: Table[K]"]);
	});
});
