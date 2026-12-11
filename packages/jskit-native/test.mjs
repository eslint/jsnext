/**
 * @fileoverview Parity tests: the native binding must produce byte-identical
 * buffers to the TypeScript implementation, through the public entry point.
 *
 * When the binding has not been built — no Rust toolchain on this machine —
 * the suite reports itself skipped rather than failing, the same way the
 * build script skips. The differential corpus runs in
 * `tools/diff-parse.mjs`, `tools/diff-analyze.mjs`, and
 * `tools/diff-graph.mjs` are the exhaustive version of what this checks.
 */

import assert from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const binding = require("./index.js");

test("the standard library's buffer is one buffer", () => {
	const here = fileURLToPath(new URL(".", import.meta.url));
	const native = readFileSync(
		`${here}crates/jskit-core/src/types/lib_types.b64`,
		"utf8",
	);
	const script = readFileSync(
		`${here}../jskit/src/types/lib-buffer.ts`,
		"utf8",
	);

	// Both walks must read the same bytes to write the same buffers.
	assert.ok(native.length > 0);
	assert.ok(script.includes(`"${native}"`));
});

if (binding === null) {
	test(
		"native binding",
		{ skip: "binding not built on this machine" },
		() => {},
	);
} else {
	const jskit = await import("@eslint/jskit");

	/**
	 * The source files the parity checks run over.
	 * @returns The path and text of each sample.
	 */
	function samples() {
		const here = fileURLToPath(new URL(".", import.meta.url));
		const files = [
			"../jskit/src/parse/parser-expressions.ts",
			"../jskit/src/scope/referencer.ts",
			"../jskit/src/flow/flow-walker.ts",
		];

		return files.map(file => ({
			file,
			text: readFileSync(new URL(file, `file://${here}`), "utf8"),
		}));
	}

	/**
	 * Runs a producer under the native binding and again under the
	 * TypeScript implementation, and asserts the buffers are identical.
	 * @param produce Builds the buffer through the public API.
	 * @returns Nothing.
	 */
	function assertParity(produce) {
		const nativeBuffer = Buffer.from(produce());

		jskit.setNative(null);

		try {
			const tsBuffer = Buffer.from(produce());

			assert.strictEqual(Buffer.compare(nativeBuffer, tsBuffer), 0);
		} finally {
			jskit.setNative(binding);
		}
	}

	/**
	 * Runs `validate()` under the native binding and again under the
	 * TypeScript implementation, and asserts the problem lists are identical.
	 * @param buffer The parse buffer to validate.
	 * @param options The validation options.
	 * @returns Nothing.
	 */
	function assertValidateParity(buffer, options) {
		const nativeProblems = JSON.stringify(jskit.validate(buffer, options));

		jskit.setNative(null);

		try {
			const tsProblems = JSON.stringify(jskit.validate(buffer, options));

			assert.strictEqual(nativeProblems, tsProblems);
		} finally {
			jskit.setNative(binding);
		}
	}

	for (const { file, text } of samples()) {
		test(`parse parity: ${file}`, () => {
			assertParity(() =>
				jskit.parse(text, { tokens: true, parents: true }),
			);
		});

		test(`validate parity: ${file}`, () => {
			const parsed = jskit.parse(text);

			assertValidateParity(parsed, {});
			assertValidateParity(parsed, { dialect: "js" });
		});

		test(`analyze parity: ${file}`, () => {
			const parsed = jskit.parse(text);

			assertParity(() => jskit.analyze(parsed, { globals: ["window"] }));
			assertParity(() => jskit.analyze(parsed, { lib: [] }));
			assertParity(() =>
				jskit.analyze(parsed, { libReferences: "types" }),
			);
			assertParity(() =>
				jskit.analyze(parsed, {
					lib: ["ES5", "dom"],
					globals: ["Promise"],
				}),
			);
		});

		test(`createGraph parity: ${file}`, () => {
			const parsed = jskit.parse(text);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.createGraph(parsed, scope));
		});

		test(`inferTypes parity: ${file}`, () => {
			const parsed = jskit.parse(text);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.inferTypes(parsed, scope));
		});
	}

	test("inferTypes parity: a namespace written in several blocks", () => {
		const parsed = jskit.parse(
			`namespace N { interface A { a: 1 } export interface B<T> { b: T } }
namespace N { interface A { c: 3 } export interface B<T> { d: T[] } export declare const v: A; }
declare namespace L { export {}; interface X { a: 1 } const y: X; export { y } }
declare namespace L { interface X { b: 2 } const z: X; }
declare const x: N.A; declare const b: N.B<string>;
x; b.d; N.v; L.y; L.z;`,
		);
		const scope = jskit.analyze(parsed);

		assertParity(() => jskit.inferTypes(parsed, scope));
		assertParity(() =>
			jskit.inferTypes(parsed, scope, { declaration: true }),
		);

		// A declaration file's namespaces export what they declare.
		assert.notStrictEqual(
			Buffer.compare(
				Buffer.from(jskit.inferTypes(parsed, scope)),
				Buffer.from(
					jskit.inferTypes(parsed, scope, { declaration: true }),
				),
			),
			0,
		);
	});

	test("inferTypes parity: a name imported from another file", () => {
		const exporting = jskit.parse(
			[
				"export interface Shape { name: string; area(): number; self(): this }",
				"export interface Box<T> { value: T; get(): T }",
				"export type Maybe<T> = T | null;",
				"export class Point { x = 0; norm(): number { return 0; } }",
				"export function parse(text: string): Shape { return null!; }",
				"export const limit = 10, names: string[] = [];",
				'import { Far } from "./c";',
				"interface Hidden { secret: number; next(): Hidden; box: Box<Far> }",
				"export function hidden(): Hidden { return null!; }",
				"export enum Mode { On, Off, Same = On, Sum = On + 1, Long = 'x'.length }",
				"export enum Color { Red = 'r', Green = 'g' }",
				"enum Secret { Yes, No }",
				"export function secret(): Secret { return Secret.Yes; }",
				"export const mode = Mode.On;",
				"export interface WithMode { mode: Mode; pick(c: Color): Mode | Color }",
				"export class Root { static shared = 1; static create(): Root { return new Root(); } }",
				"export class Leaf<T> extends Root { static of<U>(v: U): Leaf<U> { return null!; } static zero = 0; item!: T; }",
				"export const ctor = Leaf; export const make: new () => Root = Root;",
				"declare function mix(): any;",
				"export class FarError extends RangeError { code = 1; }",
				"export class FarMap extends Map<string, number> { extra = 1; }",
				"export class Mixed extends mix() { m = 1; }",
				"export declare class Split { c: 1; cm(): 1 }",
				"export interface Split { n(): 1; p: 2; cm(a: string): 2 }",
				"export interface Late { n(): 1; [k: string]: unknown }",
				"export declare class Late extends Root { c?: 1 }",
				"export declare class GSplit<T> { c: T }",
				"export interface GSplit<T> { n(): T }",
			].join("\n"),
		);
		const exported = jskit.inferTypes(exporting, jskit.analyze(exporting));
		const parsed = jskit.parse(
			[
				'import { Shape, Box, Maybe, Point, parse, limit, names, hidden } from "./b";',
				'import * as ns from "./b";',
				'import { other } from "./c";',
				"declare const maybe: Maybe<Shape>; declare const box: Box<string>;",
				'parse("x").area(); parse("x").self(); new Point().norm(); maybe;',
				"box.get(); limit; names.length; ns.limit; ns.parse; other;",
				"hidden().secret; hidden().next().box.value; hidden().next().next();",
				'import { Mode, Color, secret, mode, WithMode } from "./b";',
				"declare const m: Mode; declare const w: WithMode;",
				"Mode.On; Mode.Same; Mode.Long; Color.Red; m + 1; mode; secret();",
				"w.mode; w.pick(Color.Green); ns.Mode.Sum; enum Local { P = Mode.Off }",
				'import { Root, Leaf, ctor, make } from "./b";',
				"Leaf.zero; Leaf.shared; Leaf.create(); Leaf.of<string>('a').item; Root.nothing;",
				"new ctor(); ctor.zero; new make(); ns.Leaf.zero; new ns.Leaf<number>().item;",
				'import { FarError, FarMap, Mixed } from "./b";',
				"declare const fe: FarError; declare const fm: FarMap; declare const mx: Mixed;",
				"fe.message; fe.code; fm.get('a'); fm.extra; mx.m; mx.other;",
				"class Sub extends FarError {} new Sub().code; class Sub2 extends Mixed {} new Sub2().m;",
				'import { Split, GSplit, Late } from "./b";',
				"declare const sp: Split; declare const gs: GSplit<string>; declare const lt: Late;",
				"sp.c; sp.n; sp.p; sp.cm; sp.none; new Split().n; gs.c; gs.n; lt.n; lt.c; lt.other;",
				"class SubSplit extends Split {} new SubSplit().p; new SubSplit().cm; ns.Split;",
				"interface MoreSplit extends Split { more: 1 } declare const ms: MoreSplit; ms.n; ms.c;",
				'export { Split as Again, Late } from "./b"; export { sp };',
			].join("\n"),
		);
		const scope = jskit.analyze(parsed);

		assertParity(() =>
			jskit.inferTypes(parsed, scope, { imports: { "./b": exported } }),
		);
		assert.throws(
			() =>
				jskit.inferTypes(parsed, scope, {
					imports: { "./b": new ArrayBuffer(8) },
				}),
			/not a type buffer/u,
		);
	});

	test("inferTypes parity: a name exported from another file", () => {
		const first = jskit.parse(
			[
				"export interface Shape { name: string; twin: Shape }",
				"export interface Box<T> { value: T; shape: Shape }",
				"export class Base { id = 1; }",
				"export class Point extends Base { x = 0; }",
				"export class List<T> extends Array<T> { first(): T { return this[0]; } }",
				"export function parse(text: string): Shape { return null!; }",
				"export function boxed(): Box<string> { return null!; }",
				"export type Maybe<T> = T | null;",
				"export const clash = 1;",
				"export default function main(): string { return ''; }",
			].join("\n"),
		);
		const second = jskit.parse("export const clash = 2, only = true;");
		const middle = jskit.parse(
			[
				'import { Shape as Mine, boxed } from "./c";',
				"export { Mine, boxed };",
				'export { parse as read, default as entry } from "./c";',
				'export * from "./c";',
				'export * from "./d";',
				'export * as all from "./d";',
				'export { missing } from "./nowhere";',
			].join("\n"),
		);
		const last = jskit.parse(
			[
				'import { Mine, boxed, read, entry, Point, List, Maybe, all } from "./b";',
				"declare const mine: Mine; declare const maybe: Maybe<Point>;",
				"mine.twin.name; boxed().shape.name; read('x').twin; entry();",
				"new Point().id; new List<string>().first(); maybe; all.only;",
			].join("\n"),
		);
		const c = jskit.inferTypes(first, jskit.analyze(first));
		const d = jskit.inferTypes(second, jskit.analyze(second));
		const scope = jskit.analyze(middle);
		const imports = { "./c": c, "./d": d };

		assertParity(() => jskit.inferTypes(middle, scope, { imports }));

		const b = jskit.inferTypes(middle, scope, { imports });

		assertParity(() =>
			jskit.inferTypes(last, jskit.analyze(last), {
				imports: { "./b": b },
			}),
		);
	});

	test("inferTypes parity: the files of a program, each with the others' buffers", () => {
		const programs = [
			// A class a file names twice, and exports under no name.
			{
				"/a.ts":
					'import { fns } from "./b";\nexport default class Parser { x = 1; run() { return fns; } }',
				"/b.ts":
					'import type Parser from "./a";\nexport type Ctx = { name: string; parser: Parser };\nexport type Spec = { handler?: (context: Ctx) => void };\nexport const fns: Record<string, Spec> = {};',
				"/main.ts":
					'import { fns } from "./b";\nconst functions = fns;\nexport default functions; functions.x.handler;',
			},
			// A base named with type arguments, kept by the copy.
			{
				"/base.ts":
					"export interface Matchers<R, T> { toBe(expected: T): R; size: number }\nexport interface Negated<T> { not: Assertion<T> }\ntype Both<T> = Negated<T> & ((value: T) => void);\nexport interface Assertion<T> extends Matchers<void, T>, Negated<T> { own: T }\nexport interface Called<T> extends Both<T> { b: T }\nexport class Box<T> { value!: T }\nexport class Named<T> extends Box<T[]> { name = 'n' }",
				"/mid.ts":
					'import type { Assertion, Called } from "./base";\nimport { Named } from "./base";\nexport declare function check<T>(value: T): Assertion<T>;\nexport declare function call<T>(value: T): Called<T>;\nexport declare function make<T>(value: T): Named<T>;\nexport type { Assertion, Called };\nexport { Named };',
				"/main.ts":
					'import { check, call, make } from "./mid";\ndeclare const s: string;\ncheck(s); check(s).own; check(s).size; check(s).toBe("a"); check(s).not.size; call(1).b; make(1).value; make(1).name;',
			},
			// A call through an intersection another file declares.
			{
				"/api.ts":
					'interface Run<C> { (name: string, fn?: (context: C) => void): void }\ninterface More { skipIf(condition: boolean): number }\ntype Chain<T extends string, F> = F & { [x in T]: Chain<T, F> } & { fn: () => void };\nexport type API<C = object> = Chain<"only", Run<C>> & More & { each: number };\nexport declare const test: API;',
				"/main.ts":
					'import { test } from "./api";\ntest("x"); test("x", () => {}); test.each; test.skipIf(true); test.only("x");',
			},
		];

		for (const sources of programs) {
			const host = {
				resolve: specifier => `/${specifier.slice(2)}.ts`,
				read(id) {
					const parsed = jskit.parse(sources[id], {
						sourceType: "module",
					});

					return { parsed, scope: jskit.analyze(parsed) };
				},
			};

			for (const id of Object.keys(sources)) {
				assertParity(
					() =>
						jskit.inferProgramTypes(["/main.ts"], host).get(id)
							.types,
				);
			}
		}
	});

	test("inferTypes parity: a function a function returns", () => {
		const text = [
			"type Handler = (event: Date, n: number) => void;",
			"type Gen<T> = (value: T, key: string) => T;",
			"function make(): Handler { return (e, n) => { e; n; }; }",
			"function pick(flag: boolean): Handler { if (flag) { return e => { e; }; } return function (e, n) { e; n; }; }",
			"const arrow = (): Gen<string> => (value, key) => { value; key; return value; };",
			"class C { m(): Handler { return (e, n) => { e; n; }; } get g(): Handler { return e => { e; }; } }",
			"const o = { m(): Handler { return e => { e; }; } };",
			"function maybe(): Handler | undefined { return e => { e; }; }",
			"const stated: () => Handler = () => { return (e, n) => { e; n; }; };",
			"const curried: (a: string) => (b: number) => (c: boolean) => void = a => b => c => { a; b; c; };",
			"let late: (a: string) => Handler; late = a => e => { a; e; };",
			"async function later(): Promise<Handler> { return e => { e; }; }",
			"function* gen(): Generator<number, Handler> { return e => { e; }; }",
			"function none() { return e => { e; }; }",
			"function inner(): Handler { const f = () => { return q => { q; }; }; return e => { e; }; }",
			"function many(): Handler { return (a, b, c) => { a; b; c; }; }",
			"function own(): <T>(x: T) => T { return x => { x; return x; }; }",
			"interface Issue { code: string }",
			"interface Plain { (issue: Issue): string }",
			"interface Kid extends Plain { tag?: string }",
			"interface Defaulted<T extends Issue = Issue> { (issue: T): string }",
			"interface Two { (a: string): void; (a: number, b: number): void }",
			"interface Own { <T>(a: T): T }",
			"interface Made { new (a: string): Date }",
			'const a: Plain = issue => { issue; return ""; };',
			'const b: Kid = issue => { issue; return ""; };',
			'const c: Plain & { tag?: 1 } = issue => { issue; return ""; };',
			'const d: Defaulted<Issue> = issue => { issue; return ""; };',
			'const e: () => Plain = () => issue => { issue; return ""; };',
			'class F { on: Plain | undefined = issue => { issue; return ""; }; }',
			'const g: Defaulted = issue => { issue; return ""; };',
			"const h: Two = first => { first; };",
			"const i: Own = first => { first; return first; };",
			"const j: Made = first => { first; };",
		].join("\n");
		const parsed = jskit.parse(text);
		const scope = jskit.analyze(parsed);

		assertParity(() => jskit.inferTypes(parsed, scope));
	});

	test("inferTypes parity: a function written in an object literal", () => {
		const text = [
			"type Handler = (event: Date, n: number) => void;",
			"interface Options { on: Handler; off?: Handler; nested: { deep: (s: string) => void }; name: string; each(item: boolean, i: number): void }",
			"interface Spec<N extends string> { type: N; handler: (context: Date, args: string[]) => N; build?: (group: N[], options: number) => void }",
			"declare function configure(options: Options): void;",
			"declare function define<N extends string>(spec: Spec<N>): void;",
			"declare function second(name: string, options?: Options): void;",
			"declare function over(options: Options): void;",
			"declare function over(name: string, options: Options): void;",
			"declare function rest(...all: Options[]): void;",
			'const a: Options = { on(e, n) { e; n; }, off: e => { e; }, nested: { deep: s => { s; } }, name: "x", each(item, i) { item; i; } };',
			'function make(): Options { return { on(e) { e; }, nested: { deep(s) { s; } }, name: "", each: function (item) { item; } }; }',
			'let b: Options; b = { on: e => { e; }, nested: { deep: s => { s; } }, name: "", each() {} };',
			'({ on(e) { e; }, nested: { deep: s => { s; } }, name: "", each() {} }) as Options;',
			'configure({ on: (e, n) => { e; n; }, nested: { deep(s) { s; } }, name: "x", each(item = true) { item; } });',
			'second("x", { on(e) { e; }, nested: { deep: s => { s; } }, name: "", each() {} });',
			'define({ type: "a", handler: (context, args) => { context; args; return "a"; }, build(group, options) { group; options; } });',
			'define<"q">({ type: "q", handler(context) { context; return "q"; }, build: (group, options) => { group; options; } });',
			'over({ on(e) { e; }, nested: { deep: s => { s; } }, name: "", each() {} });',
			'rest({ on(e) { e; }, nested: { deep: s => { s; } }, name: "", each() {} });',
			'const c: Options = { ["on"]: e => { e; }, other: z => { z; }, get name() { return ""; } } as any;',
			"const u: Options | { on: (x: string) => void } = { on(e) { e; } } as any;",
			"const plain = { on(e) { e; } };",
		].join("\n");
		const parsed = jskit.parse(text);
		const scope = jskit.analyze(parsed);

		assertParity(() => jskit.inferTypes(parsed, scope));
	});

	test("inferTypes parity: a type parameter an object literal settles", () => {
		const text = [
			'type Nodes = { accent: { type: "accent"; label: string; base: number }; op: { type: "op"; limits: boolean } };',
			"type Kind = keyof Nodes;",
			"type NodeOf<T extends Kind> = Nodes[T];",
			"type Build<N extends Kind> = (group: NodeOf<N>, options: number) => string;",
			'type Handle<N extends Kind> = (context: Date, args: string[]) => NodeOf<"op"> | NodeOf<N>;',
			"type Spec<N extends Kind> = { type: N; names: string[]; handler?: Handle<N> | null; build?: Build<N> };",
			"declare function define<N extends Kind>(spec: Spec<N>): void;",
			"declare function wide<N>(spec: { type: N; cb: (x: N) => void }): void;",
			"declare function str<N extends string>(spec: { type: N; cb: (x: N[]) => void }): void;",
			"declare function num<N extends number>(spec: { type: N; cb: (x: N) => void }): void;",
			"declare function two<N extends string>(spec: { type: N; again: N; cb: (x: N) => void }): void;",
			"declare function made<N extends string>(spec: { type: N; make: () => N; cb: (x: N) => void }): void;",
			"declare function named<N extends string>(name: N, spec: { type: N; cb: (x: N) => void }): void;",
			'declare function held<N extends "a" | "b">(spec: { type: N; cb: (x: N) => void }): void;',
			"declare function back<N extends string>(spec: { type: N; cb: (x: N) => N }): void;",
			"declare function pair<N extends string, M>(spec: { type: N; m: M; cb: (x: N, y: M) => void }): void;",
			'define({ type: "accent", names: [], build(group, options) { group.label; options; return ""; } });',
			'define({ type: "op", names: [], handler: null, build: group => { group.limits; return ""; } });',
			'define({ type: "op", names: [], handler(context, args) { context; args; return { type: "op", limits: true }; }, build(group) { group.limits; return ""; } });',
			'wide({ type: "a", cb(x) { x; } });',
			"wide({ type: 1, cb: x => { x; } });",
			'str({ type: "a", cb(x) { x; } });',
			"num({ type: 3, cb(x) { x; } });",
			'held({ type: "a", cb(x) { x; } });',
			'held({ type: "c" as any, cb(x) { x; } });',
			'two({ type: "a", again: "a", cb(x) { x; } });',
			'two({ type: "a", again: "b", cb(x) { x; } });',
			'made({ type: "a", make: () => "b", cb(x) { x; } });',
			'named("q", { type: "a", cb(x) { x; } });',
			'back({ type: "a", cb(x) { x; return "b"; } });',
			'pair({ type: "a", m: 1, cb(x, y) { x; y; } });',
			'const sp = { type: "b" as const };',
			'str({ type: "a", ...sp, cb(x) { x; } });',
			'str({ ["type"]: "a", cb(x) { x; } });',
		].join("\n");
		const parsed = jskit.parse(text);
		const scope = jskit.analyze(parsed);

		assertParity(() => jskit.inferTypes(parsed, scope));
	});

	test("inferTypes parity: an indexed access type read by a type parameter", () => {
		const text = [
			"type Table = { a: number; b: string; d: Date };",
			"type At<K extends keyof Table> = Table[K];",
			"type Id<T> = T;",
			"type Elem<T extends unknown[]> = T[number];",
			"type Deep<T> = { v: T }['v'];",
			'declare const at: At<"b">; at.length;',
			'declare const d: At<"d">; d.getTime();',
			"declare const e: Elem<Date[]>; e.getTime();",
			"declare const t: Elem<[string, number]>; t;",
			"declare const deep: Deep<Date>; deep.getTime();",
			"declare function prop<K extends keyof Table>(k: K): Table[K];",
			'prop("a"); prop("d");',
			"declare function get<T, K extends keyof T>(o: T, k: K): T[K];",
			'get({ a: 1 }, "a");',
			"declare const a: Id<{ label: string }>; a.label;",
			"declare const c: Id<string[]>; c.length;",
			"function inner<K extends keyof Table>(k: K, v: At<K>, w: Table[K]) { v; w; }",
			"declare const u8: Uint8Array; u8.buffer; [[1]].flat();",
		].join("\n");
		const parsed = jskit.parse(text);
		const scope = jskit.analyze(parsed);

		assertParity(() => jskit.inferTypes(parsed, scope));
	});

	test("inferTypes parity: a call through a generic type named alone", () => {
		const text = [
			"interface Coll<E = object> { name: string; ctx: E }",
			"type Factory<E = object> = (test: Coll<E>) => void;",
			"interface One<E = object> { <O extends E = E>(name: string, fn?: Factory<O>): Coll<O> }",
			"interface Simple<E = object> { (name: string): Coll<E>; m(): E; p: E }",
			"type Lit<E = object> = { (name: string): Coll<E>; p: E };",
			"type Fn<E = object> = (name: string) => E;",
			"type Bare<E> = (name: string) => E;",
			"type Opt<T = string> = T | undefined;",
			"type Cond<T = string> = { a: T; c: T extends string ? 1 : 2 };",
			"interface Callable<E = object> {",
			"<O extends E = E>(name: string, fn: Factory<O>, options: number): Coll<O>;",
			"<O extends E = E>(name: string, fn?: Factory<O>, options?: number): Coll<O>;",
			"<O extends E = E>(name: string, options: { a: 1 }, fn?: Factory<O>): Coll<O>;",
			"}",
			"interface Mixed { (name: string, fn: () => void, options: number): string;",
			"(name: string, fn?: () => void, options?: number): number }",
			"type Chain<T> = T & { skip: T; only: T };",
			"type API<E = object> = Chain<Callable<E>> & { skipIf: (c: any) => Chain<Callable<E>> };",
			"declare const one: One; declare const simple: Simple; declare const dated: Simple<Date>;",
			"declare const lit: Lit; declare const fn: Fn; declare const bare: Bare;",
			"declare const opt: Opt; declare const cond: Cond; declare const condS: Cond<number>;",
			"declare const call: Callable; declare const mixed: Mixed; declare const api: API;",
			'one("x"); one("x", () => {}); simple("x"); simple.m(); simple.p; dated("x");',
			'lit("x"); lit.p; fn("x"); bare("x"); opt; cond.a; cond.c; condS.a;',
			'call("x"); call("x", () => {}); call("x", () => {}, 1); call("x", { a: 1 }, () => {});',
			'mixed("x"); mixed("x", () => {}); mixed("x", () => {}, 1);',
			'api("x"); api("x", () => {}); api.skip("x", () => {}); api.skipIf(true)("x", () => {});',
		].join("\n");
		const parsed = jskit.parse(text);
		const scope = jskit.analyze(parsed);

		assertParity(() => jskit.inferTypes(parsed, scope));
	});

	test("inferTypes parity: a call through an intersection", () => {
		const text = [
			"interface Opts { timeout?: number }",
			"interface Callable { (name: string): void; (name: string, options: Opts): number }",
			"interface Extra { each: number }",
			"interface Other { (): string }",
			"interface Based extends Opts { x: number }",
			"class K { m = 1 }",
			"type Chain<T extends string, F> = F & { [x in T]: Chain<T, F> } & { fn: () => void };",
			"type Cond<T> = T extends string ? { a: 1 } : () => number;",
			"declare const a: Callable & Extra; declare const b: Extra & Callable;",
			"declare const fn: ((a: number) => string) & { tag: string };",
			"declare const gen: (<T>(a: T) => T[]) & Extra;",
			"declare const made: (new () => Date) & { tag: string };",
			"declare const mixed: ((a: number) => string) & (new () => Date);",
			'declare const test: Chain<"only" | "skip", Callable> & Extra;',
			'declare const mapped: Callable & { [K in "a" | "b"]: number };',
			"declare const two: Callable & Other; declare const cond: Callable & Cond<number>;",
			"declare const based: Callable & Based; declare const cls: Callable & K;",
			'a("x"); a("x", {}); b("x"); fn(1); gen("a"); new made(); made(); mixed(1); new mixed();',
			'test("x"); test("x", {}); test.only("x"); mapped("x"); two("x"); cond("x"); based("x"); cls("x");',
		].join("\n");
		const parsed = jskit.parse(text);
		const scope = jskit.analyze(parsed);

		assertParity(() => jskit.inferTypes(parsed, scope));
		assertParity(() =>
			jskit.inferTypes(parsed, scope, { declaration: true }),
		);
	});

	test("inferTypes parity: typeof a class, written as a type", () => {
		const programs = [
			"class Plain { a = 1 }\ndeclare const M: typeof Plain; M[Symbol.hasInstance]; Plain[Symbol.hasInstance]; M; new M(); M.prototype; M.name;\nfunction take(c: typeof Plain) { c[Symbol.hasInstance]; }\nconst alias = Plain; alias[Symbol.hasInstance];\nlet held: typeof Plain = Plain; held[Symbol.hasInstance];",
			"class S { static [Symbol.hasInstance](v: unknown): v is S { return true; } static [Symbol.species] = 1 }\ndeclare const M: typeof S; M[Symbol.hasInstance]; M[Symbol.species]; M[Symbol.iterator];",
			"class Base { static [Symbol.species] = 1 }\nclass D extends Base {}\ndeclare const M: typeof D; M[Symbol.species]; M[Symbol.hasInstance]; D[Symbol.species];",
			"declare const key: symbol; declare const k2: unique symbol;\nclass O { static [key] = 1 }\nclass P { static [k2] = 1 }\ndeclare const M: typeof O; declare const N: typeof P; M[Symbol.hasInstance]; N[Symbol.hasInstance]; N[k2];",
			"class E extends Error {}\ndeclare const M: typeof E; M[Symbol.hasInstance]; E[Symbol.hasInstance]; declare const A: typeof Array; A[Symbol.species]; A[Symbol.hasInstance]; Array[Symbol.species]; Array[Symbol.hasInstance]; Promise[Symbol.species]; Map[Symbol.hasInstance];",
			"class G<T> { v!: T }\ndeclare const M: typeof G; M[Symbol.hasInstance]; declare const I: typeof G<string>; I[Symbol.hasInstance];",
			"abstract class Ab { a = 1 }\ndeclare const M: typeof Ab; M[Symbol.hasInstance]; Ab[Symbol.hasInstance];\ndeclare const C: new () => Ab; C[Symbol.hasInstance]; declare const AC: abstract new () => Ab; AC[Symbol.hasInstance];",
			"function f() {}\nf[Symbol.hasInstance]; declare function g(): void; g[Symbol.hasInstance]; const arrow = () => 1; arrow[Symbol.hasInstance]; declare const fnv: () => void; fnv[Symbol.hasInstance]; declare const fty: Function; fty[Symbol.hasInstance];",
			"declare const M: typeof Late; M; new M(); M.make(); M.count;\nclass Late { static count = 1; static make(): Late { return new Late(); } v = 1 }\nnew M().v;",
			"class G<T> { constructor(public v: T) {} static of<U>(u: U): G<U> { return new G(u); } }\ndeclare const M: typeof G; new M(1); new M<string>('a'); new M<string>('a').v; M.of(1); M.of;",
			"class A { a = 1 }\nnamespace A { export const x = 1; export interface I { i: 1 } }\ninterface A { extra: 2 }\ndeclare const M: typeof A; M; M.x; new M(); new M().extra; new M().a;",
			"const K = class { k = 1; static s = 2 };\ndeclare const M: typeof K; M; new M(); new M().k; M.s;\nconst N = class Named { n = 1 }; declare const O: typeof N; new O().n; new O();",
			"class A { a = 1 } class B extends A { b = 2 }\nlet held = A; held = B; declare const M: typeof held; M; new M();\nfunction f(c: typeof A) { c = B; let d: typeof c = c; d; new d(); return new c(); } f(A);\nvar v: typeof A | typeof B = A; declare const U: typeof v; U;",
			"class A { a = 1 }\nfunction f() { class A { inner = 2 } const m: typeof A = A; m; return new m(); }\nf(); function g<A>(x: A) { let q: typeof x; q = x; q; }\nfunction h(A: number) { let z: typeof A = 1; z; }",
			"enum E { X } function fn() {} const obj = { a: 1 }; let n = 1;\ndeclare const e: typeof E; e; e.X; declare const f2: typeof fn; f2; declare const o: typeof obj; o; o.a; declare const nn: typeof n; nn;\ndeclare const imp: typeof import('x'); imp; declare const q: typeof obj.a; q;",
			"abstract class Ab { abstract m(): number; static s = 1 }\ndeclare const M: typeof Ab; M; M.s; M.prototype;\nclass Priv { private constructor() {} static make() { return new Priv(); } }\ndeclare const P: typeof Priv; P; P.make();",
			"class A { a = 1; static s = 'x'; static m() { return 1; } }\ninterface Holder { ctor: typeof A; make(c: typeof A): typeof A }\ndeclare const h: Holder; h.ctor; new h.ctor(); h.ctor.s; h.make(A); new (h.make(A))(); type T = typeof A; declare const t: T; t; new t().a; t.m();\ntype Inst = InstanceType<typeof A>; declare const i: Inst; i;",
			"class A { a = 1 }\ndeclare const M: typeof A; declare const u: unknown; declare const ab: A | string;\nif (u instanceof M) { u; } if (ab instanceof M) { ab; } else { ab; }\nclass Sub extends (M) { s = 1 } new Sub(); new Sub().a;",
		];

		for (const code of programs) {
			const parsed = jskit.parse(code);

			assertParity(() => jskit.inferTypes(parsed, jskit.analyze(parsed)));
		}
	});

	test("inferTypes parity: a declaration file says so in the header", () => {
		const text =
			"export namespace M { interface A { a: 1 } }\nexport namespace M { interface A { b: 2 } export const v: A; }";

		for (const declaration of [true, false, undefined]) {
			const parsed = jskit.parse(text);
			const scope = jskit.analyze(parsed, { sourceType: "module" });
			const flags = new Uint32Array(
				jskit.inferTypes(parsed, scope, { declaration }),
			)[2];

			assertParity(() =>
				jskit.inferTypes(parsed, scope, { declaration }),
			);

			assert.strictEqual((flags & 2) !== 0, declaration === true);
		}
	});

	test("inferTypes parity: an ambient module declared more than once", () => {
		const programs = [
			'declare module "pkg" { interface A { a: 1 } const x: A; function use(a: A): A; function f(a: 1): 1; class K { k: 1 } }\ndeclare module "pkg" { interface A { b: 2 } function f(a: 2): 2; interface K { j: 2 } }',
			'declare module "pkg" { interface A { a: 1 } const x: A; interface G<T> { v: T } namespace NS { interface P { p: 1 } } const n: NS.P; const g: G<1>; }\ndeclare module "pkg" { interface A { b: 2 } interface G<T> { w: T[] } namespace NS { interface P { q: 2 } } }\ndeclare module "pkg" { interface A { c: 3 } }\ndeclare module "other" { interface A { d: 4 } const w: A; export { w }; }',
			'declare module "pkg" { interface A { a: 1 } const x: A; export { x, A }; }\ndeclare module "pkg" { interface A { b: 2 } const y: A; }\ndeclare module "pkg" { interface D<T> { t: T } const z: D<1>; }\ndeclare module "pkg" { interface D<U> { u: U } }\ndeclare module "*.css" { const s: string; export default s; }\ndeclare module "*.css" { interface Sheet { a: 1 } }',
			'export {};\ndeclare module "./lib" { interface B { b: 2 } }\ndeclare module "./lib" { interface B { c: 3 } const v: B; }\ndeclare namespace N { interface G<T> { v: T } }\ndeclare namespace N { interface G<T> { w: T[] } const y: G<2>; }\nN.y.w;',
		];

		for (const code of programs) {
			const parsed = jskit.parse(code);

			assertParity(() => jskit.inferTypes(parsed, jskit.analyze(parsed)));
		}
	});

	test("inferTypes parity: a class and an interface of one name", () => {
		const programs = [
			"class X { a: number = 1; own = 's'; m(a: number): number { return a; } } interface X { a: number; b: boolean; m(a: string): string } declare const x: X; x.a; x.own; x.b; x.m; const y = new X(); y.a; class Y { a = 1; f() { return this.a; } } interface Y { a: number; b: 2 } new Y().f(); interface Z { a: string } class Z { a = 's' } declare const z: Z; z.a; class W { a: 1 = 1 } interface W { a: number } declare const w: W; w.a; export {};",
			"class G<T> { v!: T; n = 1 } interface G<T> { v: T; n: number } declare const g: G<string>; g.v; g.n; interface Mid { a: number } class Mid { a = 1 } interface Mid { a: number } declare const mid: Mid; mid.a; class Acc { get a() { return 1; } } interface Acc { a: number } declare const acc: Acc; acc.a; class Opt { a?: number } interface Opt { a: number } declare const opt: Opt; opt.a; class Mix { a() { return 1; } } interface Mix { a: number } declare const mix: Mix; mix.a; class Base { a = 1 } class Der extends Base {} interface Der { a: number } declare const der: Der; der.a; class Ro { readonly a: 2 = 2 } interface Ro { a: number } declare const ro: Ro; ro.a; namespace N { export class K { a = 's' } export interface K { a: string; z: 1 } } declare const k: N.K; k.a; k.z; export {};",
			'class X { a?: number; b: string = ""; p = 1; o?: string; m?(): 1; n(): 2 { return 2; } }\ninterface X { a: number; b?: string; p(): 5; o?: number; m(): 3; n?(): 4 }\ndeclare const x: X; x.a; x.b; x.p; x.o; x.m; x.n;\ninterface Y { a: number; b?: string } class Y { a?: number; b: string = "" }\ndeclare const y: Y; y.a; y.b;\nclass G<T> { v?: T; w!: T } interface G<T> { v: T[]; w?: T[] }\ndeclare const g: G<string>; g.v; g.w;\nabstract class Ab { abstract a?: number; static s?: number } interface Ab { a: number; s: string }\ndeclare const ab: Ab; ab.a; ab.s; Ab.s;\ndeclare class P { m: () => void } interface P { m(x: string): string }\ndeclare const p: P; p.m; p.m();\nclass Got { a = 1; k(): 1 { return 1; } } interface Got { get a(): number; k: number }\ndeclare const got: Got; got.a; got.k;',
			"declare namespace N { class A { a: 1 } interface A { b: 2 } }\ndeclare const x: N.A; x.a; x.b; x; new N.A().b; N.A;",
			"declare namespace N { class A { a: 1 } }\ndeclare namespace N { interface A { b: 2 } }\ndeclare const x: N.A; x.a; x.b; x; new N.A().b; new N.A(); N.A;",
			"declare namespace N { interface A { b: 2 } }\ndeclare namespace N { class A { a: 1 } }\ndeclare const x: N.A; x.a; x.b; x; new N.A().b; new N.A();",
			"declare class A { a: 1 } interface A { b: 2 }\ndeclare const x: A; x.a; x.b; x; new A().b; export {};",
			"interface A { b: 2 }\ndeclare const x: A; x.a; x.b; x; new A().b; declare class A { a: 1 }\nexport {};",
			"namespace N { export class A { a = 1 } }\nnamespace N { export interface A { b: 2 } }\ndeclare const x: N.A; x.a; x.b; x; new N.A().b;",
			"declare namespace N { interface A { b: 2 } }\ndeclare namespace N { namespace A { const v: 1 } }\ndeclare const x: N.A; x.b; x; N.A.v; N.A;",
			"class A { a = 1; m() { return this.b; } } interface A { b?: 2; c: string; n(): void }\ndeclare const x: A; x.a; x.b; x.c; x.n; x.n(); x; new A().b; new A().m(); export {};",
			"class A { a = 1; m(x: number): number { return 1; } } interface A { a: number; m(x: string): string; z: 1 }\ndeclare const x: A; x.a; x.m; x.m(1); x.m('s'); x.z; export {};",
			"class A<T> { a!: T } interface A<T> { b: T }\ndeclare const x: A<string>; x.a; x.b; export {};",
			"declare class C { m(x: number): 1; m(x: string): 2 }\ninterface C { m(x: number): 3; m(x: boolean): 4 }\ninterface C { m(x: number): 5 }\ndeclare const c: C; c.m; c.m(1); c.m(true); c.m('s'); class D extends C {} new D().m; export {};",
			"interface B { m(x: string): string }\ndeclare class B { m(x: number): number }\ndeclare const b: B; b.m; b.m(1); new B();\ndeclare class L { m(x: number): 1 } interface L { m(x: 1): 2 }\ndeclare const l: L; l.m; l.m(1); export {};",
			"declare class Q { q: 1; f: () => 1 } interface Q { q(): 1; f: () => 2 }\ndeclare const q: Q; q.q; q.f;\ndeclare class R { get v(): number } interface R { v(): string }\ndeclare const r: R; r.v;\ndeclare class O { m?(x: number): number } interface O { m(x: string): string }\ndeclare const o: O; o.m;\ninterface P { m?(x: string): string } declare class P { m(x: number): number }\ndeclare const p: P; p.m; export {};",
			"class Base { m(x: number): number { return x; } }\nclass D extends Base {} interface D { m(x: string): string }\ndeclare const d: D; d.m;\ninterface I { m(x: boolean): boolean }\nclass F { m(x: number): number { return x; } } interface F extends I {}\ndeclare const f: F; f.m; export {};",
			"class G<T> { a!: T; m(x: T): T { return x; } read() { this.b; this.m; return this.b; } }\ninterface G<T> { b: T[]; m(x: T[]): T[]; n(): G<T> }\ndeclare const g: G<string>; g.b; g.m; g.m(['s']); g.n(); g.n().a; new G<number>().read(); class E<T> extends G<T[]> {}\ndeclare const e: E<string>; e.b; e.m; export {};",
			"interface H<T> { b: T } declare class H<T> { a: T[] }\ndeclare const h: H<number>; h.a; h.b;\ndeclare class K<T, U> { a: T } interface K<T, U> { b: U; c: [T, U] }\ndeclare const k: K<1, 2>; k.b; k.c;\ndeclare class D<T = string> { a: T } interface D<T = string> { b: T }\ndeclare const d: D; d.b;\ndeclare class M<T, U> { a: T } interface M<U, T> { b: U }\ndeclare const m: M<1, 2>; m.a; m.b;\ndeclare class N<T> { a: T } interface N<T, U> { b: U }\ndeclare const n: N<1>; n.b; export {};",
			"declare class T2<T> { m(x: T): void } interface T2<T> { m(x: T, y: T): T }\ndeclare const t: T2<string>; t.m; t.m('a', 'b');\ndeclare class W { m<U>(x: U): U } interface W { m(x: string, y: number): string }\ndeclare const w: W; w.m; w.m(1); w.m('a', 1); export {};",
			"class A { m?(): 1; static s?(): 2; private p?(): 3; n?(x: number): number; n?(x: string): string }\ndeclare const a: A; a.m; A.s; a.n; a.m?.(); a;\nabstract class B { abstract m?(): 1 } declare const b: B; b.m; class C extends A {} new C().m; export {};",
			"class Base { base = 1 } interface Base { extra: 2 } class D extends Base { d = 3 } interface I extends Base { i: 4 }\ndeclare const d: D; d.extra; d.base; d.d; declare const i: I; i.extra; i.base; d; i; export {};",
			"class A { a = 1 } interface A { b: 2 } interface A { c: 3 }\ndeclare const x: A; x.a; x.b; x.c; x; export {};",
			"declare class O { m?(x: number): number } interface O { m(x: string): string }\ndeclare const o: O; o.m; o.m?.('s'); o.m!(1);\ninterface P { m?(x: string): string } declare class P { m(x: number): number }\ndeclare const p: P; p.m;\ndeclare class G<T> { m?(x: T): 1 } interface G<T> { m(): T }\ndeclare const g: G<string>; g.m; g.m?.();\ndeclare class Q { q(): 1 } interface Q { q: 1 }\ndeclare const q: Q; q.q;\ndeclare class R { m(): 1 } interface R { m(x: string): 4 } interface R { m: string }\ndeclare const r: R; r.m;\ndeclare class S { m(): 1 } interface S { m: string } interface S { m(x: string): 4 }\ndeclare const s: S; s.m;\ninterface T { m(x: string): 4; m: string } declare class T { m(): 1 }\ndeclare const t: T; t.m;\ndeclare class U { m(): 1 } interface U { m?: string }\ndeclare const u: U; u.m;\ndeclare class W { m(): 1 } interface W { m: string; m?(x: string): 4 }\ndeclare const w: W; w.m; export {};",
			"interface X { m(): 3; m: string; m(x: string): 4 } declare const x: X; x.m;\ninterface Y { m(): 3; m(x: number): 5 } interface Y { m?: string } declare const y: Y; y.m;\ninterface Z { m(): 3; m: string; m?(x: string): 4; m?: number } declare const z: Z; z.m;\ndeclare const l: { m(): 3; m?: string }; l.m;\nclass C { m(): 1 { return 1; } m?: string } declare const c: C; c.m;\ndeclare class V { get v(): number } interface V { v?(): string }\ndeclare const v: V; v.v; export {};",
			"interface Q { q: 9 } class A { a = 1 } interface A extends Q { b: 2 }\ndeclare const x: A; x.q; x.b; x; class Z extends A {} new Z().q; export {};",
			"function f() { class A { a = 1 } interface A { b: 2 } const x: A = new A(); x.b; return x; } f().b; f(); class A { top = 1 } declare const y: A; y.top; export {};",
			"class A { a = 1 } interface A { b: 2 }\ndeclare const k: keyof A; k; declare const x: A; const { b, a } = x; b; a; const s = { ...x }; s; x['b']; export {};",
			"abstract class A { abstract a: number } interface A { b: 2 }\ndeclare const x: A; x.b; class C extends A { a = 1 } new C().b; export {};",
			"class A { static s = 1; a = 1 } interface A { b: 2; s: string }\nA.s; declare const x: A; x.s; export {};",
			"declare namespace N { class A { a: 1 } }\ndeclare namespace N { interface A { b: 2 } }\ndeclare namespace N { const held: A; function make(): A; }\nN.held.b; N.held.a; N.held; N.make().b;",
			"namespace N { class A { a = 1 } export const made = new A(); }\nnamespace N { export interface A { b: 2 } }\ndeclare const x: N.A; x.b; x; N.made; N.made.a;",
			"declare namespace O { namespace N { class A { a: 1 } } }\ndeclare namespace O { namespace N { interface A { b: 2 } interface B extends A { c: 3 } } }\ndeclare const x: O.N.A; x.a; x.b; declare const y: O.N.B; y.a; y.b; y.c;",
			"export declare namespace N { class A { a: 1; static s: 5 } }\nexport declare namespace N { interface A { b: 2 } }\ndeclare const x: N.A; x.a; x.b; N.A.s; class Sub extends N.A { own = 1 } new Sub().b; new Sub().a; new Sub().own;",
			"declare namespace N { interface A { b: 2 } }\ndeclare namespace N { class A { a: 1 } }\ndeclare namespace N { interface A { c: 3 } }\ndeclare const x: N.A; x.a; x.b; x.c; x; new N.A().c; new N.A().a;",
			"declare namespace N { interface A { b: 2 } var A: { new (): A } }\ndeclare namespace N { interface A { c: 3 } }\ndeclare const x: N.A; x.b; x.c; new N.A().b; new N.A().c;",
		];

		for (const code of programs) {
			const parsed = jskit.parse(code);

			assertParity(() => jskit.inferTypes(parsed, jskit.analyze(parsed)));
		}
	});

	test("inferTypes parity: functions two blocks declare with a literal parameter", () => {
		const scripts = [
			'declare module "pkg" { function lit(a: 1): 1; function on(e: string): 1; function k(a: 1 | 2): 1; function n(a: null): 1; }\ndeclare module "pkg" { function lit(a: 2): 2; function on(e: "close"): 2; function on(e: "open"): 3; function k(a: number): 2; function n(a?: 1): 2; }\ndeclare module "pkg" { function on(e: number): 4; function lit(a: string): 3; }',
		];

		for (const code of scripts) {
			const parsed = jskit.parse(code);

			assertParity(() =>
				jskit.inferTypes(
					parsed,
					jskit.analyze(parsed, { sourceType: "script" }),
				),
			);
		}
	});

	test("inferTypes parity: a tuple that only spreads", () => {
		const programs = [
			"declare const a: [1, ...Later]; type Later = [2, 3]; a.length; a[1]; a; declare const b: [1, ...A]; type A = B; type B = [2, 3]; b.length; b[2]; b; declare const c: [...Cyc]; type Cyc = [1, ...Cyc]; c; declare const g: [1, ...G<string>]; type G<T> = [T, T]; g.length; g; declare const r: readonly [...RO]; type RO = [1, 2]; r.length; r; declare const s: [...Arr, 1]; type Arr = string[]; s; s.length; declare const o: [1, ...Opt]; type Opt = [2?, 3?]; o.length; o;",
			'export {}; declare global { function f(a: 1): 1; function g(a: string): 1; function h(): 1; function n(): 1; var v: 1; } declare global { function f(a: 2): 2; function g(a: number): 2; function h(a: string): 3; namespace n { const x: 1; } var v: 1; } declare global { function g(a: boolean): 3; } f; g; h; n; v; g("a"); g(1); g(true); h(); h("a"); f(1); const k = g; k(1);',
			"export {}; declare global { function f(a: string): 1; export {}; } declare global { function f(a: number): 2; } f; f(1);",
			"type A = string[]; type AA = A; type R = readonly number[]; type G<T> = T[]; type O = [2?]; type Wrap<T extends unknown[]> = [0, ...T]; class C<T extends unknown[]> { x!: [0, ...T]; } declare const a: [1, ...([2] | AA)]; declare const b: [1, ...R]; declare const c: [...G<boolean>, 1]; declare const d: [...A]; declare const e: readonly [...R]; declare const f: [...([2] | string[]), 1, 3]; declare const g: [...([2?] | A), 1]; declare const h: [...O, 1]; declare const i: Wrap<[1, 2]>; declare const j: [1, ...Later]; type Later = bigint[]; a; b; c; d; e; f; g; h; i; j; a[1]; b[1]; c[0]; f[1]; a.length; f.length; g.length; h.length; i.length; new C<[1, 2]>().x.length; j[1];",
			"type Wrap<T extends unknown[]> = [0, ...T];\ntype Mid<T extends unknown[]> = [0, ...T, 9];\ntype Two<T extends unknown[], U extends unknown[]> = [...T, ...U];\ntype Opt<T extends unknown[]> = [0?, ...T];\ntype Tail<T extends unknown[]> = [0, ...T, 9?];\ndeclare const a: Mid<[1, 2?]>;\ndeclare const b: Two<[1, 2?], [3?]>;\ndeclare const c: Two<[1, 2?], [3]>;\ndeclare const d: Opt<[1?]>;\ndeclare const e: Opt<[1]>;\ndeclare const f: Tail<[1, 2?]>;\ndeclare const g: Wrap<[1?, ...string[]]>;\ndeclare const h: Wrap<[a: 1, b?: 2]>;\ndeclare const i: Wrap<[1, undefined?]>;\ndeclare const j: Wrap<readonly [1, 2?]>;\ndeclare const k: Wrap<[]>;\ndeclare const l: Wrap<[1?]>;\na; a.length; a[1]; b; b.length; b[1]; b[2]; c; c.length; c[1]; d; d.length; d[0]; d[1]; e; e.length; f; f.length; f[2]; f[3]; g; g.length; g[1]; g[2]; h; h.length; h[2]; i; i.length; i[2]; j; j.length; k; k.length; l; l.length; l[1];\nexport {};",
			"interface Box<T extends unknown[]> { all: [0, ...T]; m(): [...T, ...T] }\nclass K<T extends unknown[]> { all!: [0, ...T]; }\ndeclare const b: Box<[1, 2?]>;\ndeclare const k: K<[1?] | [2, 3?]>;\nfunction f<T extends unknown[]>(...a: T): [0, ...T] { return null!; }\nb.all; b.all.length; b.all[2]; b.m(); b.m().length; k.all; k.all.length; k.all[1]; k.all[2];\nconst [p, q, r] = b.all;\np; q; r;\nfor (const x of b.all) { x; }\nexport {};",
			"type Wrap<T extends unknown[]> = [0, ...T];\ntype W2<T extends unknown[]> = Wrap<[5, ...T]>;\ntype Arr<T extends unknown[]> = Wrap<T>[];\ndeclare const a: W2<[1, 2?]>;\ndeclare const b: Arr<[1, 2?]>;\ndeclare const c: Wrap<Wrap<[1?]>>;\ndeclare const d: Wrap<[1, 2?]> | Wrap<[3]>;\na; a.length; a[3]; b; b[0]; b[0].length; c; c.length; c[2]; d; d.length; d[1];\nlet e: Wrap<[1, 2?]> = [0, 1];\ne; e.length; e.slice; e.concat([]);\nexport {};",
			"interface G<T> extends Array<T> {}\ninterface Over extends G<number> {}\ninterface Pair<A, B> extends Array<A | B> {}\ninterface PN extends Pair<1, string> {}\ninterface Deep<T> extends G<T[]> {}\ninterface DN extends Deep<string> {}\nclass CA<T> extends Array<T> {}\nclass CB extends CA<boolean> {}\ninterface Ro<T> extends ReadonlyArray<T> {}\ninterface RN extends Ro<2> {}\ninterface Fixed<T> extends Array<string> {}\ninterface FN extends Fixed<number> {}\ndeclare const a: [0, ...Over];\ndeclare const b: [0, ...PN];\ndeclare const c: [0, ...DN];\ndeclare const d: [0, ...CB];\ndeclare const e: [0, ...RN];\ndeclare const f: [0, ...FN];\na; a.length; a[1]; b; b[1]; c; c[1]; d; d[1]; e; e[1]; f; f[1]; a[0];\nexport {};",
			'interface G<T> extends Array<T> {}\ninterface Def<T = string> extends Array<T> {}\ninterface DD extends Def {}\ninterface Idx<T> extends Array<T> { [n: number]: T }\ninterface IN extends Idx<number> {}\ninterface Two<T> extends Array<T>, Iterable<T> {}\ninterface TN extends Two<number> {}\ninterface Con<T extends string> extends Array<T> {}\ninterface CN extends Con<"a"> {}\ninterface Self<T> extends G<Self<T>> {}\ninterface SN extends Self<1> {}\ninterface G2<T> extends Array<T> {}\ninterface G2<T> { extra: T }\ninterface G2N extends G2<number> {}\ndeclare const a: [0, ...DD];\ndeclare const b: [0, ...IN];\ndeclare const c: [0, ...TN];\ndeclare const d: [0, ...CN];\ndeclare const e: [0, ...G<number>];\ndeclare const f: [0, ...SN];\ndeclare const g: [0, ...G2N];\na; a[1]; b; b[1]; c; c[1]; d; d[1]; e; e[1]; f; f[1]; g; g[1];\nfunction fn<U>() { interface L extends G<U> {} let x!: [0, ...L]; return x[1]; }\nfn<string>();\nexport {};',
			"type Wrap<T extends unknown[]> = [0, ...T];\ntype Twice<T extends unknown[]> = [...T, ...T];\ntype Join<T extends unknown[], U extends unknown[]> = [...T, ...U];\ntype P = [1] | [2, 3];\nclass Box<T extends unknown[]> { v!: [0, ...T]; m(): [...T, 9] { return null!; } }\ndeclare const a: Wrap<[1] | [2, 3]>; declare const b: Wrap<P>; declare const c: Wrap<Wrap<[1] | [2, 3]>>; declare const d: Twice<[1] | [2, 3]>; declare const e: Join<[1] | [2], [3] | [4, 5]>; declare const f: Wrap<[1] | [2, 3?]>; declare const g: Wrap<[1] | string[]>; declare const h: Wrap<[1, ...string[]] | [2]>; declare const k: Box<[1] | [2, 3]>;\na; a[0]; a[1]; a.length; b[1]; c[2]; c.length; d.length; e[0]; e.length; f[1]; f.length; g[1]; h[1]; h.length; k.v[1]; k.m().length; const [x, y] = a; x; y;",
			'interface D<T = string> extends Array<T> {}\ninterface E<T, U = T> extends Array<U> {}\ninterface F<T = number, U = T[]> extends ReadonlyArray<U> {}\ninterface S extends D {}\ninterface S2 extends E<boolean> {}\nclass K<T = 1> extends Array<T> {}\ninterface C<T extends string = "a"> extends Array<T> {}\ninterface Q<T, U = string> extends Array<T | U> {}\ninterface QQ extends Q {}\ndeclare const a: [0, ...D]; declare const b: [0, ...E<number>]; declare const c: [0, ...F]; declare const d: [0, ...S]; declare const e: [0, ...S2]; declare const f: [0, ...D<number>]; declare const g: [0, ...K]; declare const h: [0, ...C]; declare const i: [0, ...E<number, string>]; declare const j: [0, ...F<string>]; declare const k: [0, ...QQ]; declare const l: [0, ...Q]; declare const m: [0, ...E<1, 2, 3>];\na; a[1]; a.length; b; c; c[1]; d; e[1]; f; g[1]; h[1]; i; j; k; l; m;',
			'type W<X extends readonly unknown[]> = [0, ...X];\ntype V<Y extends unknown[]> = W<Y>;\ntype E<X extends unknown[]> = [...X, 1];\ntype Twice<X extends unknown[]> = [...X, ...X];\ninterface Strs extends Array<string> {}\ninterface Ro extends ReadonlyArray<number> {}\ninterface G<T = boolean> extends Array<T> {}\nclass K extends Array<bigint> {}\ninterface Ix extends Array<string> { [n: number]: "a" }\ninterface H<X extends unknown[]> { m: [0, ...X] }\ndeclare const a: W<Strs>; declare const b: W<Ro>; declare const c: W<G<"g">>; declare const d: W<G>; declare const e: W<K>; declare const f: V<Strs>; declare const g: E<Strs>; declare const h: H<Strs>; declare const i: W<Strs | [1]>; declare const j: W<Ix>; declare const k: Twice<Strs>;\na[0]; a[1]; a.length; b[1]; c[1]; d[1]; e[1]; f[1]; g[0]; h.m; h.m[1]; i[1]; j[1]; k[1];',
			'declare function f(a: "a"): 1;\ndeclare function f(a: string): 2;\ndeclare function fail(): never;\ndeclare const s: string; declare const t: string;\nif (s === "a") { f(s); } else { f(s); }\nf(s);\nif (t === "a") {} else if (t === "b") {} else { let n = 1; n++; }\nf(t);\nfunction g(p: string) { if (p === "a") {} else { return; } f(p); }\nfunction h(p: string) { if (p === "a") {} else { throw 1; } f(p); }\nfunction i(p: string) { if (p === "a") {} else { fail(); } f(p); }\nfunction j(p: string) { for (;;) { if (p === "a") {} else { break; } f(p); } }\nfunction l(p: string) { if (p === "a") {} else { while (true) {} } f(p); }\nfunction n(p: string) { if (p === "a") { return; } else { p.length; } f(p); }',
			"type W<X extends unknown[]> = [0, ...X];\ninterface Named { name: string; length: string }\ninterface Ixd { [n: number]: number }\ninterface Two extends Array<string>, Iterable<string> {}\ninterface Three extends ReadonlyArray<boolean>, Named, Ixd, Array<number> {}\ninterface Sub extends Two, Named {}\ninterface G<T> extends Array<T>, PromiseLike<T> {}\ninterface First extends Iterable<string>, Array<string> {}\ninterface Local extends Named, Array<string> {}\ndeclare const a: W<Two>; declare const b: [0, ...Two]; declare const c: [0, ...Three]; declare const d: [0, ...Sub]; declare const e: W<G<bigint>>; declare const f: [0, ...First]; declare const g: [0, ...Local];\na[1]; a.length; b; b[1]; c[1]; d[1]; e[1]; f[1]; g[1];",
			'declare function f(a: "a"): 1;\ndeclare function f(a: string): 2;\ndeclare function fail(): never;\ndeclare const s: string; declare const t: string; declare const u: string; declare const v: string;\nif (s !== "a") {}\nconst a = f(s);\nif (t !== "a") {} else {}\nconst b = f(t);\nif (u != "a") { u.length; } else { fail(); }\nconst c = f(u);\nif ("a" !== v) { let n = 1; n++; } else if (v === "a") {}\nconst d = f(v);\nfunction g(p: string) { if (p !== "a") { return; } return f(p); }\nfunction h(p: string) { if (p !== "a") {} else { return 0; } return f(p); }\nfunction i(p: string) { if (p !== "a") { fail(); } return f(p); }\nfunction j(p: string) { for (;;) { if (p !== "a") { break; } const r = f(p); r; } }\nfunction k(p: string) { if (p !== "a") { throw 1; } const r = f(p); r; }\nfunction l(p: string) { if (p !== "a") { while (true) {} } const r = f(p); r; }\nfunction m(p: string) { if (p !== "a") { const q = f(p); q; } const r = f(p); r; }\nfunction n(p: string, c: boolean) { if (p !== "a") { if (c) { return; } } const r = f(p); r; }\nfunction o(p: string) { if (p !== "a") {} else { const q = f(p); q; } const r = f(p); r; }\na; b; c; d;',
			"interface Strs extends Array<string> {}\ninterface Sub extends Strs {}\ninterface Deep extends Sub { extra: 1 }\ninterface Ro extends ReadonlyArray<number> {}\ninterface RoSub extends Ro {}\ninterface Ix extends Strs { [n: number]: string }\ninterface OverIx extends Ix {}\ninterface G<T> extends Array<T> {}\ninterface OverG extends G<number> {}\nclass Cl extends Array<boolean> {}\nclass Cl2 extends Cl {}\ndeclare const a: [0, ...Sub]; declare const b: [0, ...Deep]; declare const c: [0, ...RoSub]; declare const d: [0, ...OverIx]; declare const e: [0, ...OverG]; declare const f: [0, ...Cl2]; declare const g: [0, ...Late];\ninterface Late extends Strs {}\na; a[1]; a.length; b[1]; c; c[1]; d[1]; e[1]; f[1]; g[1];",
			'function f(a: "a"): 1;\nfunction f(a: string): 2;\nfunction f(a: string): 1 | 2 { return 1; }\ndeclare function g(a: 1): 1;\ndeclare function g(a: number): 2;\ndeclare function h(a: "a" | 1 | undefined, b: number): 1;\ndeclare function h(a: string | number, b: number): 2;\ndeclare function k(a: 1n): 1;\ndeclare function k(a: bigint): 2;\ntype Lit = "x" | "y";\ndeclare function m(a: Lit): 1;\ndeclare function m(a: string): 2;\ndeclare function t(a: true): 1;\ndeclare function t(a: boolean): 2;\ndeclare function e(a: "a" | number): 1;\ndeclare function e(a: string): 2;\ndeclare function p<T extends "a">(a: T): 1;\ndeclare function p(a: string): 2;\ndeclare const s: string; declare const n: number; declare const big: bigint; declare const x: unknown; declare const lit: "a"; declare let i: number; declare const any1: any;\nclass C { m(a: "a"): 1; m(a: string): 2; m(a: string): 1 | 2 { return 1; } }\ndeclare const c: C;\nf(s + "a"); f("a" + "b"); f(s as string); f(x as string); f(lit as string); f("a" as string); f(s + n); f(lit + lit);\ng(n + 1); g(n * 2); g(i++); g(--i); g(n as number); g(1 + 1); g(n - n); g(n | 0);\nh(s + "a", 1); h(n + 1, 1); k(big + 1n); k(big as bigint); m(s + "x"); m(s as string);\nt(n > 1); t(s === "a"); e(s + "a"); p(s + "a"); c.m(s + "a"); c.m(s as string); new C().m(s + s);\nf(s as "a"); f("a" as const); f(s as any); f(any1 + "a"); f(s satisfies string); f((s + "a")); f(`${s}a`); f(s.trim()); f(s);\nexport {};',
			'declare function f(a: "a"): 1;\ndeclare function f(a: string): 2;\ndeclare function n(a: 1): "one";\ndeclare function n(a: 2): "two";\ndeclare function n(a: number): "num";\ndeclare function b(a: true): "t";\ndeclare function b(a: false): "f";\ndeclare function g(a: 1n): "one";\ndeclare function g(a: bigint): "big";\ndeclare function u(a: "a" | "b" | undefined): 1;\ndeclare function u(a: string): 2;\ntype A = "a";\ndeclare function al(a: A): 1;\ndeclare function al(a: string): 2;\ndeclare function opt(a?: "a"): 1;\ndeclare function opt(a: string): 2;\ndeclare function mix(a: 1 | "a"): 1;\ndeclare function mix(a: number | string): 2;\ndeclare function tp(a: "a" | `b${string}`): 1;\ndeclare function tp(a: string): 2;\nenum E { A = 1 }\ndeclare function en(a: 1 | E): 1;\ndeclare function en(a: number): 2;\nconst c = "a"; declare const s: string;\nf("a"); f("b"); f(c); f(s); n(1); n(2); n(3); n(-1); n(1.0); n(0x1); n(10); b(true); b(false); b(!0); g(1n); g(2n); g(0x1n); u("b"); u("c"); al("a"); al("b"); opt("a"); opt("b"); mix("a"); mix(2); mix("b"); mix(1); tp("bz"); tp("a"); en(1); en(2);\ninterface I { m(a: "x"): 1; m(a: string): 2; (a: "x"): 3; (a: string): 4; new (a: "x"): Date; new (a: string): RegExp }\ndeclare const i: I; i.m("x"); i.m("y"); i("x"); i("y"); new i("x"); new i("y");',
			"function f<T extends unknown[]>(x: [1, ...T], y: [0, ...In]) { type In = [5]; return y.length; } declare const i: [1, ...I]; interface I extends Array<number> {} i.length; function h(...args: [1, ...Tail]) { return args.length; } type Tail = ['a', 'b']; h; namespace N { export declare const b: [1, ...L]; type L = [2]; } N.b.length; N.b; declare const u: [1, ...U]; type U = [2] | [3, 4]; u.length; class C { p!: [1, ...CP]; m() { return this.p.length; } } type CP = [2, 3, 4]; new C().p.length;",
			"type Rest = [2, 3]; type Opt = [a?: 1, b?: 2]; type Var = [1, ...string[]]; type RO = readonly [7, 8]; type A = Rest; type C = [1, ...A]; type Pair<T> = [T, T]; type U = [1, 2] | [3]; type Loop = [1, ...Loop]; namespace N { export type T2 = [1, 2]; } interface I extends Array<number> {}\ndeclare const a: [1, ...Rest]; declare const b: [...Rest, 4]; declare const c: [...Rest, ...Rest]; declare const d: [0, ...Opt]; declare const e: [0, ...Var]; declare const f: [0, ...RO]; declare const g: readonly [0, ...Rest]; declare const h: [0, ...C]; declare const i: [0, ...Pair<string>]; declare const j: [0, ...U]; declare const k: [...Opt, 4]; declare const l: [0, ...Later]; declare const m: [...Rest]; declare const n: readonly [...RO]; declare const o: [...RO]; declare const p: [0, ...N.T2]; declare const q: [0, ...I]; declare const r: Loop; declare const s: [first: 1, ...rest: Rest];\ntype Later = [5];\nfunction fn<T>(x: [0, ...Pair<T>], ...args: [1, ...Rest]) { x; x.length; args; args.length; }\na; a.length; a[1]; a[2]; b; b.length; c; c.length; d; d.length; e; e.length; f; f.length; g; g.length; h; h[2]; i; i.length; j; j.length; k; l; l.length; m; m.length; n; o; p; p.length; q; r; s; s[2];",
			"function g<T extends [1, 2]>(x: [...T], y: T) { x[0]; x.length; x; y[0]; y.length; y; const [a] = x; a; }\nfunction h<T extends string[]>(x: [...T], y: readonly [...T]) { x[0]; x.length; x; y; y.length; }",
			"declare const a: [...string[]]; a; a.length; declare const r: readonly [...string[]]; r; declare const s: [...[1, 2]]; s; s.length; s[0];\ntype A = number[]; declare const al: [...A]; al; type G<T extends unknown[]> = [...T]; declare const g: G<[1, 2]>; g; declare const ga: G<string[]>; ga;",
			"interface X { m(a: number): number; z: 1 }\nclass X { m(a: string): string { return a; } }\ninterface X { m(a: boolean): boolean; y: 2 }\ndeclare const x: X; x.m; x.z; x.y; x.m(1);\ninterface Y { m(a: number): number }\ninterface Y { m(a: boolean): boolean }\nclass Y { m(a: string): string { return a; } }\ndeclare const y: Y; y.m; y.m(true);\nclass Z { m(a: string): string { return a; } }\ninterface Z { m(a: number): number }\ninterface Z { m(a: boolean): boolean }\ndeclare const z: Z; z.m; z.m(1); export {};",
			'export {};\ninterface B { z: 0 }\ndeclare global { interface A { a: 1; m(a: string): string } class K { k: 1 } namespace NS { interface I { a: 1 } const v: 1; } function f(a: string): string; const c: 1; interface G<T> { a: T } class Z { a: 1 } }\ndeclare global { interface A extends B { b: 2; m(a: number): number } interface K { j: 2 } namespace NS { interface I { b: 2 } const w: I; } function f(a: number): number; const c: 2; interface G<T> { b: T[] } class Z { b: 2 } const made: A; }\ndeclare global { interface A { c: 3 } export {}; }\ndeclare module "pkg" { global { interface A { d: 4 } } }\ndeclare const x: A; declare const k: K; declare const i: NS.I; declare const g: G<string>; declare const z: Z;\nx; x.a; x.b; x.c; x.z; x.m; x.m(1); k; k.k; k.j; i; i.b; NS.w; f; c; g; g.b; z; made; made.b;',
			"declare const a: [1, ...[2, ...[3, 4]], 5]; a; a.length; a[3]; declare const b: [...[1, 2], ...[3]]; b; declare const c: [1, ...[2?, 3?]]; c; c.length; declare const d: [0, ...[1, ...string[]]]; d; d[1]; declare const e: readonly [...[1, 2]]; e; e.length; declare const f: [...readonly [1, 2]]; f; declare const g: [0, ...readonly [1, 2]]; g; declare const h: [...[]]; h; declare const i: [1, ...[]]; i; i.length;\ndeclare const o1: [...[1?], 2]; o1; o1.length; declare const o2: [1?, ...[2, 3]]; o2; declare const o3: [...[1, ...string[]], ...[2]]; o3; declare const o4: [...string[], ...[1, 2]]; o4; declare const o5: [...[1, ...string[]], 2?]; o5; declare const o6: [...[1, ...string[]], ...number[]]; o6; type Rest = [2, 3]; declare const n: [1, ...Rest]; n; n.length; declare const l: [x: 1, ...rest: [y: 2, z?: 3]]; l; l.length; const [p, ...q] = a; p; q;",
			'const t = [1, 2] as const; const s = ["a", true, null, 0] as const; const big = [1.5, 0x10, 1n, -1, 01] as const; const nested = [[1], 2] as const; const plain = [1, 2]; let mut = [1, 2] as const; const annotated: readonly [1, 2] = [1, 2] as const; const empty = [] as const; const obj = { t: [1, 2] } as const; const sp = [...plain, 1] as const; const hole = [1, , 2] as const;\ntype U = [...typeof t, ...typeof later]; const later = ["z"] as const;\ndeclare const a: [0, ...typeof t]; declare const b: [...typeof t, 0]; declare const c: [...typeof t, ...typeof t]; declare const d: [...typeof t]; declare const e: readonly [...typeof t]; declare const f: [x: 0, ...rest: typeof s]; declare const g: [0, ...typeof big]; declare const h: [0, ...typeof nested]; declare const i: [0, ...typeof plain]; declare const j: [0, ...typeof mut]; declare const k: [0, ...typeof annotated]; declare const l: [0, ...typeof empty]; declare const m: [0, ...typeof obj.t]; declare const n: [0, ...typeof sp]; declare const o: [0, ...typeof hole]; declare const u: U; declare const q: [0, ...typeof missing]; declare const r: [0, ...typeof t<string>];\nfunction fn(t: string[]) { const inner = ["in"] as const; let x!: [0, ...typeof t]; let y!: [0, ...typeof inner]; return [x, y]; }\na; a[1]; a.length; b; c; d; e; f; g; h; i; j; k; l; m; n; o; u; u[2]; q; r; fn([]); t.length; t[0]; [...t]; s[0];',
			"const t = [1, 2] as const; const u = [3, 4] as const; const v = [5] as const; const y = [6] as const; const z = [7] as const;\nclass X { x = 1 }\ndeclare function isX(v: unknown): v is X; declare function use(v: unknown): void;\nif (isX(t)) { const inside: [0, ...typeof t] = null as any; inside; }\nuse(u); const w = v; for (const item of y) { item; } if (z instanceof X) { z; }\ndeclare const a: [0, ...typeof t]; declare const b: [0, ...typeof u]; declare const c: [0, ...typeof v]; declare const d: [0, ...typeof y]; declare const e: [0, ...typeof z];\na; b; c; d; e;",
			"type U = [2] | [3, 4]; type V = [5] | [6]; type Same = [1] | [1, 1]; type Opt = [2?] | [3, ...string[]]; type Bad = [2] | [3?]; type W = [2] | string[]; type Many = [1] | [2] | [3] | [4] | [5]; type G<T> = [T, ...U];\ndeclare const a: [1, ...U]; declare const b: [...U, 1]; declare const c: [...U, ...V]; declare const d: [...Same, ...Same]; declare const e: [0, ...([2] | [3, 4])]; declare const f: [1, ...Opt]; declare const g: [...Bad, 1]; declare const h: [1, ...W]; declare const i: [...Many, ...Many]; declare const j: [...Many, 0, ...Many]; declare const k: readonly [1, ...Later]; declare const l: G<5>; declare const m: [2] | [3, 4];\ntype Later = Inner | [9]; type Inner = [2] | readonly [3, 4];\nfunction fn(...args: [1, ...U]) { return args; }\na; a.length; a[0]; a[1]; a[2]; b; b[0]; c; c.length; d; d.length; e; f; f.length; g; g.length; h; i; i.length; j; k; k.length; l; l.length; m[0]; m[1]; fn; fn(1, 2);",
			"type U = [2, 3] | boolean[]; declare const a: [1, ...([2] | string[])]; declare const b: [0, ...U]; declare const c: readonly [1, ...([4] | Date[])]; declare const d: [1, ...([5] | readonly bigint[])]; declare const e: [1, ...([6] | Array<symbol>)]; declare const f: [1, ...(RegExp[] | Error[])]; declare const g: [...([7] | string[]), 8]; interface Strs extends Array<string> {} declare const h: [1, ...([2] | Strs)]; a; a[0]; a[1]; a.length; b; b[1]; c; c[1]; d; e; f; f[1]; g; h;",
			"declare const spread: [1, ...[2, 3]]; spread; spread.length; spread[0];\nfunction f<T extends unknown[]>(x: [...T, 1], y: [0, ...T]) { x.length; x; y; y[0]; }\nclass K<T extends unknown[]> { args!: [...T]; m(...rest: [...T]) { rest; this.args; } }",
		];

		for (const code of programs) {
			const parsed = jskit.parse(code);

			assertParity(() => jskit.inferTypes(parsed, jskit.analyze(parsed)));
		}
	});

	test("inferTypes parity: a module's exports in the order they are bound", () => {
		const modules = [
			"export const a = 1; export function f() {} export class C {} export const b = 2; export function g() {} export enum E { X } export namespace Inner { export const i = 1 } export let c = 3; export interface I { x: 1 } export type T = 1; export default function d() {}",
			"const a = 1; function f() {} function g() {} const z = 2; export { z, a as renamed, g }; export { f }; export function h() {} export const [p, q] = [1, 2]; export const { r, s: t } = { r: 1, s: 2 }; export function over(a: string): void; export function over(a: number): void; export function over(a: any) {} export declare function dec(): void; export async function* gen() {} export var v = 1, w = 2;",
			"export namespace N { export const a = 1; export function f() {} export class C {} export function g() {} export const b = 2 } export declare namespace D { const a: 1; function f(): void; const b: 2; function g(): void; class K {} } if (true) { } export function late() {} export const first = 1; export namespace N { export function h() {} export const c = 3 }",
			'declare function anyFn(): any; export const a = 1; export const u = anyFn().foo.bar; export let w; export const fnres = (() => { if (a) return 1; return "s"; })(); export var later = w;',
			'export const a = 1; export { x } from "nowhere"; export * from "nowhere2"; import { y } from "nowhere3"; export { y }; import * as ns from "nowhere4"; export { ns }; import type { T } from "nowhere5"; export { T };',
			"export const a = 1; export type { Foo }; interface Foo { x: 1 } export declare namespace OnlyTypes { type X = 1 } export declare namespace Empty {} export enum E { A } export declare const enum CE { A } export import Alias = E; export default 1;",
			'const api = { join() {}, sep: "/" }; export = api;',
			"enum E { A } class C { static s = 1 } namespace N { export const v = 1 }\nimport AE = E; import AC = C; import AN = N; import AV = N.v;\nAE.A; AC.s; AN.v; AV; AE;",
		];

		for (const code of modules) {
			const parsed = jskit.parse(code);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.inferTypes(parsed, scope));

			const whole = jskit.parse('export * as whole from "./other";');
			const imports = { "./other": jskit.inferTypes(parsed, scope) };

			assertParity(() =>
				jskit.inferTypes(whole, jskit.analyze(whole), { imports }),
			);
		}
	});

	test("inferTypes parity: the symbols and index signatures of a merged global", () => {
		const programs = [
			[
				"declare const s: Settings; s; s[Symbol.iterator]; s[Symbol.toPrimitive]; s.a; s.b;",
				"interface Settings { a: 1; [Symbol.iterator]: 2 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			],
			[
				"declare const s: Settings; s; s[Symbol.toPrimitive]; s.a; s.b;",
				"interface Settings { a: 1 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			],
			[
				"declare const s: Settings; s; s[1]; s.zzz; s.a;",
				"interface Settings { a: 1; [key: number]: 2 }",
				"interface Settings { b: 1; [key: symbol]: 3 }",
			],
			[
				"declare const s: Settings; s; s[1]; s.zzz; s.a;",
				"interface Settings { a: 1 }",
				"interface Settings { b: 1; [key: string]: 1 }",
			],
			[
				"declare const s: Settings; s; s[Symbol.iterator]; s[Symbol.toPrimitive]; s[Symbol.asyncIterator];",
				"interface Settings { a: 1; [Symbol.iterator]: 2 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			],
			[
				"declare const s: Settings; s; s[Symbol.iterator]; s[Symbol.toPrimitive];",
				"interface Settings { a: 1; [Symbol.iterator]: 2 }",
				"declare class Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			],
			[
				"declare const s: Settings; s; s[Symbol.iterator];",
				"interface Settings { a: 1; [Symbol.iterator]: 2 }",
				"interface Settings { b: 3; [Symbol.iterator]: 2 }",
			],
			[
				"declare const s: Box<string>; s; s[Symbol.iterator]; s[Symbol.toPrimitive]; s.a; s.b; s[Symbol.asyncIterator];",
				"interface Box<T> { a: T; [Symbol.iterator]: T }",
				"interface Box<T> { b: T[]; [Symbol.toPrimitive]?: T; [key: symbol]: T | undefined }",
			],
			[
				"declare const s: Settings; s; s[Symbol.iterator]; s[Symbol.toPrimitive];",
				"interface Settings { a: 1; [Symbol.iterator](): 2 }",
				"interface Settings { b: 3; [Symbol.iterator](x: 1): 2; [Symbol.toPrimitive]: 5 }",
			],
			[
				"declare const s: Settings; s; s[1]; s.a; s.zz;",
				"interface Settings { a: 1; [k: string]: 1 | 2 }",
				"interface Settings { [k: number]: 2 }",
			],
			[
				"declare const s: Settings; s; s[Symbol.iterator]; s[Symbol.toPrimitive]; s[Symbol.asyncIterator];",
				"interface Base { [Symbol.asyncIterator]: 9; z: 1 } interface Settings extends Base { a: 1; [Symbol.iterator]: 2 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			],
			[
				"declare const s: Settings; s; s[Symbol.toPrimitive];",
				"declare const mine: unique symbol; interface Settings { a: 1; [mine]: 2 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			],
			[
				"declare const s: Settings; s; s[Symbol.iterator]; s[Symbol.toPrimitive]; Settings; Settings[Symbol.hasInstance];",
				"declare class Settings { a: 1; [Symbol.iterator]: 2; static [Symbol.species]: 1 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			],
			[
				"interface Settings { c: 1; [Symbol.asyncIterator]: 7 } declare const s: Settings; s; s[Symbol.iterator]; s[Symbol.asyncIterator];",
				"interface Settings { a: 1; [Symbol.iterator]: 2 }",
				"interface Settings { b: 3; [Symbol.toPrimitive]: 4 }",
			],
			[
				'export {};\ndeclare const s: string; declare const n: number;\nlit; late; al; un; both; opt; nul; tpl; en; al("al"); un("p"); al(s); both(s); both(n); lit(s); en(n);',
				'type L = "al";\ndeclare function lit(a: "x"): 1;\ndeclare function late(a: string): 1;\ndeclare function al(a: L): 1;\ndeclare function un(a: "p" | "q"): 1;\ndeclare function both(a: string): 1;\ndeclare function both(a: "b"): 2;\ndeclare function opt(a?: "o"): 1;\ndeclare function nul(a: null): 1;\ndeclare function tpl(a: `t`): 1;\ndeclare enum E { A }\ndeclare function en(a: E.A): 1;',
				'declare function lit(a: string): 2;\ndeclare function late(a: "y"): 2;\ndeclare function al(a: string): 2;\ndeclare function un(a: string): 2;\ndeclare function both(a: number): 3;\ndeclare function both(a: 1): 4;\ndeclare function opt(a?: string): 2;\ndeclare function nul(a: null | string): 2;\ndeclare function tpl(a: string): 2;\ndeclare function en(a: number): 2;',
			],
			[
				'export {};\ndeclare global { function f(a: number): 2; function g(a: number): 2; function lit(a: string): 2; function k(a: number): 2; function k(a: 1): 3; function v(a: number): 2; namespace v { const x: 1; } const d: number; function parseInt(a: boolean): 1; interface Settings { m(a: "x"): 2; j(a: number): 3; j(a: 1): 4 } }\ndeclare global { function parseInt(a: symbol): 2; }\ndeclare const s: string; declare const b: boolean; declare const t: Settings;\nf; g; lit; k; f("x"); f(1); g(1); g("z"); g(true); v; v(1); c; d; lit(s); k(s); k(2); parseInt; parseInt(b); parseInt("1"); t.m; t.j; t.m(s); t.j(s);',
				'declare function f(a: string): 1;\ndeclare function g(a: string): 1;\ndeclare function g(a: boolean): 3;\ndeclare function lit(a: "x"): 1;\ndeclare function k(a: string): 1;\ndeclare function v(a: string): 1;\ndeclare const c: string;\ninterface Settings { m(a: string): 1; j(a: string): 1; j(a: "j"): 2 }',
				"declare function f(a: boolean): 3;\ndeclare function lit(a: 1): 3;",
			],
			[
				'import { f } from "pkg"; declare const n: number; f; f(n); f("a");\ndeclare class L { m(x: number): 1 }\ninterface L { m(x: 1): 2 }\ndeclare const l: L; l.m; l.m(1); l.m(n);\ntype F = (a: "x") => 1; declare const fn: F; fn;',
				'declare module "pkg" { function f(a: string): 1; function f(a: "a"): 2; }',
				'declare module "pkg" { function f(a: number): 3; function f(a: 1): 4; }',
			],
		];

		for (const [main, ...declared] of programs) {
			const globals = declared.map(code => {
				const parsed = jskit.parse(code);

				return jskit.inferTypes(parsed, jskit.analyze(parsed));
			});

			for (const given of [globals, globals.toReversed()]) {
				const parsed = jskit.parse(main);

				assertParity(() =>
					jskit.inferTypes(parsed, jskit.analyze(parsed), {
						globals: given,
					}),
				);
			}
		}
	});

	test("inferTypes parity: a global another file declares", () => {
		const ambient = jskit.parse(
			[
				"interface Shape { area(): number; name: string }",
				"interface Wide extends Shape { extra: boolean }",
				"interface GBox<T> { value: T; get(): T }",
				"declare class Point { x: number; static origin: Point; dist(other: Point): number }",
				"declare class Late extends Point { late: string }",
				"declare const config: { debug: boolean; level: number };",
				"declare function load(path: string): Promise<string>;",
				"type Id = string | number; type Many<T> = T[];",
				"declare enum Color { Red, Green }",
				"declare namespace NS { interface Inner { v: string } class Hidden { h: number } const made: Hidden }",
				"declare const hid: NS.Hidden;",
				"interface Outer extends NS.Inner { o: 1 }",
			].join("\n"),
		);
		const twice = jskit.parse(
			"interface Shape { more: 1 } declare const only: 2;",
		);
		const module = jskit.parse(
			"export interface Wide { nope: 1 } export const config = 1;",
		);
		const using = jskit.parse(
			[
				"declare const shape: Shape; declare const wide: Wide; declare const box: GBox<string>;",
				"declare const id: Id; declare const many: Many<string>; declare const color: Color;",
				"declare const inner: NS.Inner; declare const far: NS.Hidden;",
				"class Mine extends Point { z = 1; } interface Deep extends Wide { deep: 1 }",
				"declare const deep: Deep;",
				"shape.area(); wide.extra; wide.name; box.get(); id; many; color; Color.Red;",
				"inner.v; far.h; NS.made.h; hid.h; config.debug; load('x'); only;",
				"new Point().x; Point.origin.dist(new Point()); new Mine().x; new Late().late;",
				"deep.name; nothing; Math.PI;",
				"declare const outer: Outer; outer.o; outer.v;",
				"export function make(): Wide { return null!; }",
				"export { Mine }; export default config;",
			].join("\n"),
		);
		const first = jskit.inferTypes(ambient, jskit.analyze(ambient));
		const second = jskit.inferTypes(twice, jskit.analyze(twice));
		const third = jskit.inferTypes(module, jskit.analyze(module));
		const scope = jskit.analyze(using);

		// A module's buffer says it is one; a script's does not.
		assertParity(() => jskit.inferTypes(module, jskit.analyze(module)));
		assertParity(() => jskit.inferTypes(ambient, jskit.analyze(ambient)));

		for (const globals of [
			[first],
			[first, second],
			[third, first],
			[third],
		]) {
			assertParity(() => jskit.inferTypes(using, scope, { globals }));
			assertParity(() =>
				jskit.inferTypes(using, scope, { globals, lib: false }),
			);
		}

		const exporting = jskit.inferTypes(using, scope, { globals: [first] });
		const importing = jskit.parse(
			'import { make, Mine } from "./a"; make().extra; new Mine().x; new Mine().z;',
		);

		for (const globals of [[first], []]) {
			assertParity(() =>
				jskit.inferTypes(importing, jskit.analyze(importing), {
					imports: { "./a": exporting },
					globals,
				}),
			);
		}

		assert.throws(
			() =>
				jskit.inferTypes(using, scope, {
					globals: [new ArrayBuffer(8)],
				}),
			/not a type buffer/u,
		);
	});

	test("inferTypes parity: a global several files declare", () => {
		const one = jskit.parse(
			[
				"interface Merged { a: string; shared(): number }",
				"interface Wide2 extends Merged { w: boolean }",
				"declare class Klass { k: number; static make(): Klass }",
				"interface Split { s: string }",
				"type Many<T> = T[]; type Pair<A, B = A> = { first: A; second: B };",
				"interface Over { m(a: string): string }",
				"interface GenM<T> { g: T }",
				"interface BaseA { fromA: 1; both: 1; same: string }",
				"interface Deriv extends BaseA { own: 1 }",
				"declare function twice(a: string): string;",
				"declare namespace Spread { const one: 1 }",
				"interface Keyed { named: 1 } interface Indexed { [key: string]: number }",
				"interface Called { (): 1 } interface Short { [Symbol.iterator]: 1 }",
				"declare enum Color { Red } type Alias = 1;",
			].join("\n"),
		);
		const two = jskit.parse(
			[
				"interface Merged { b: number }",
				"interface Klass { extra: string }",
				"declare const Split: { create(): Split };",
				"interface Over { m(a: number): number }",
				"interface GenM<T> { h: T }",
				"interface BaseB { fromB: 2; both: 2; same: string }",
				"interface Deriv extends BaseB { other: 2 }",
				"declare function twice(a: number): number;",
				"declare namespace Spread { const two: 2 }",
				"interface Keyed { [key: string]: number } interface Indexed { [key: number]: 1 }",
				"interface Called { (): 2; c: 1 } interface Short { s: 1 }",
				"interface Color { c: 1 } interface Alias { a: 1 }",
			].join("\n"),
		);
		const three = jskit.parse(
			"declare class Merged { c: boolean; static count: number }",
		);
		const using = jskit.parse(
			[
				"declare const merged: Merged; declare const wide: Wide2; declare const over: Over;",
				"declare const gen: GenM<string>; declare const deriv: Deriv; declare const many: Many<string>;",
				"declare const pair: Pair<number>; declare const keyed: Keyed; declare const indexed: Indexed;",
				"declare const called: Called; declare const short: Short; declare const color: Color; declare const alias: Alias;",
				"merged.a; merged.b; merged.c; merged.shared(); merged.none; wide.b; wide.a; wide.w;",
				"new Klass().k; new Klass().extra; Klass.make().extra; Split.create().s;",
				"over.m; gen.g; gen.h; deriv.own; deriv.other; deriv.fromA; deriv.fromB; deriv.both; deriv.same;",
				"many; pair.first; pair.second; twice; Spread.one; keyed.named; keyed.other; indexed; called; short; color; alias;",
				"class Mine extends Klass { z = 1; } new Mine().extra; new Mine().k; new Merged(); Merged.count;",
				"export function make(): Merged { return null!; }",
				"export function wider(): Wide2 { return null!; }",
				"export { Mine }; export default Split;",
			].join("\n"),
		);
		const first = jskit.inferTypes(one, jskit.analyze(one));
		const second = jskit.inferTypes(two, jskit.analyze(two));
		const third = jskit.inferTypes(three, jskit.analyze(three));
		const scope = jskit.analyze(using);

		for (const globals of [
			[first, second],
			[second, first],
			[first, second, third],
			[third, second, first],
			[second],
		]) {
			assertParity(() => jskit.inferTypes(using, scope, { globals }));
			assertParity(() =>
				jskit.inferTypes(using, scope, { globals, lib: false }),
			);
		}

		const exporting = jskit.inferTypes(using, scope, {
			globals: [first, second],
		});
		const importing = jskit.parse(
			'import { make, wider, Mine } from "./a"; make().b; wider().b; new Mine().extra;',
		);

		for (const globals of [[first, second], [first], []]) {
			assertParity(() =>
				jskit.inferTypes(importing, jskit.analyze(importing), {
					imports: { "./a": exporting },
					globals,
				}),
			);
		}
	});

	test("inferTypes parity: the ambient modules a script declares", () => {
		const one = jskit.parse(
			[
				'declare module "pkg" {',
				"	export const version: string; function make(): Options;",
				"	interface Options { depth: number; nested: Options }",
				"	enum Kind { A, B } namespace ns { const inner: boolean; namespace deep { const d: 1 } }",
				"	class Box<T> { value: T; static of(): Box<number> }",
				"	type Id = string | number; type Many<T> = T[];",
				"}",
				'declare module "def" { export default class D { n: number } export function f(): D; }',
				'declare module "explicit" { const hidden: number; const shown: string; export { shown }; export function g(): 1; }',
				'declare module "expression" { const d: number; function unlisted(): 1; export default d; }',
				'declare module "assigned" { const x: { y: number }; export = x; }',
				'declare module "starred" { const kept: 1; export * from "elsewhere"; export * as ns from "pkg"; export { version } from "pkg"; }',
				'declare module "twice" { export const first: 1; interface Shared { a: 1 } function over(a: string): string; }',
				'declare module "twice" { export const second: 2; interface Shared { b: 2 } function over(a: number): number; }',
				'declare module "bare";',
				'declare module "split" { export const s: 1 }',
				'module "undeclared" { export const u: 1 }',
				'declare const made: import("pkg").Options;',
				"declare const globalThing: number; /** @deprecated */ declare const old: 1;",
			].join("\n"),
		);
		const two = jskit.parse(
			'declare module "split" { export const t: 2 }\ndeclare module "user" { import { Options } from "pkg"; export const o: Options; export { Options } }',
		);
		const using = jskit.parse(
			[
				'import { version, make, Options, Kind, ns, Box, Id, Many } from "pkg"; import * as all from "pkg";',
				'import D, { f } from "def"; import { shown, hidden, g } from "explicit";',
				'import d, { unlisted } from "expression"; import { x } from "assigned"; import { kept, ns as inner } from "starred";',
				'import { first, second, Shared, over } from "twice"; import bare from "bare"; import { s, t } from "split";',
				'import { o } from "user"; import { u } from "undeclared"; import { there } from "./pkg";',
				"declare const opts: Options; declare const b: Box<string>; declare const id: Id; declare const many: Many<boolean>;",
				"declare const shared: Shared;",
				"version; make(); make().depth; opts.nested.nested.depth; Kind.A; ns.inner; ns.deep.d;",
				"b.value; Box.of().value; new Box<number>().value; id; many; all; all.version; all.make().depth;",
				"new D().n; f().n; shown; hidden; g(); d; unlisted; x; kept; inner; first; second; shared.a; over;",
				"bare; s; t; o; o.depth; u; there; globalThing; old;",
				"class Mine extends Box<string> { z = 1 } new Mine().value;",
				'export { make as again } from "pkg"; export * from "def"; export * as whole from "pkg"; export { Box, D };',
			].join("\n"),
		);
		const first = jskit.inferTypes(one, jskit.analyze(one));
		const scope = jskit.analyze(using);
		const file = jskit.parse(
			"export const version = 1; export const there = 2;",
		);
		const imports = {
			pkg: jskit.inferTypes(file, jskit.analyze(file)),
			"./pkg": jskit.inferTypes(file, jskit.analyze(file)),
		};

		assertParity(() => jskit.inferTypes(one, jskit.analyze(one)));
		assertParity(() =>
			jskit.inferTypes(one, jskit.analyze(one), { lib: false }),
		);

		const second = jskit.inferTypes(two, jskit.analyze(two), {
			globals: [first],
		});

		assertParity(() =>
			jskit.inferTypes(two, jskit.analyze(two), { globals: [first] }),
		);

		for (const globals of [[first], [first, second], [second, first], []]) {
			assertParity(() => jskit.inferTypes(using, scope, { globals }));
			assertParity(() =>
				jskit.inferTypes(using, scope, { globals, imports }),
			);
			assertParity(() =>
				jskit.inferTypes(using, scope, { globals, lib: false }),
			);
		}

		const exporting = jskit.inferTypes(using, scope, { globals: [first] });
		const importing = jskit.parse(
			'import { again, f, whole, Box, D } from "./a"; again().depth; f().n; whole.version; new Box<string>().value; new D().n;',
		);

		assertParity(() =>
			jskit.inferTypes(importing, jskit.analyze(importing), {
				imports: { "./a": exporting },
			}),
		);
	});

	test("inferTypes parity: the globals a module declares", () => {
		const augment = jskit.parse(
			[
				"export const own = 1; const hiddenInModule = 2;",
				"declare global {",
				"	interface Settings { locale: string } interface Once { o: string } interface Fresh { f: boolean }",
				"	const config: { debug: boolean }; function load(): Once;",
				"	class Point { x: number; static origin: Point }",
				"	namespace NS { const k: number; interface Inner { v: string } namespace deep { const d: 1 } }",
				"	type Alias = string | number; type Many<T> = T[];",
				"	interface Array<T> { extraOnArray: T }",
				"}",
				"declare global { interface Fresh { g: 1 } const again: 2; }",
				"declare namespace global { const notGlobal: 1 }",
			].join("\n"),
		);
		const script = jskit.parse(
			"interface Settings { theme: string }\ninterface Fresh { h: 1 }",
		);
		const using = jskit.parse(
			[
				"declare const s: Settings; declare const f: Fresh; declare const one: Once; declare const a: Alias;",
				"declare const m: Many<string>; declare const inner: NS.Inner;",
				"s.theme; s.locale; f.f; f.g; f.h; one.o; config.debug; load().o; new Point().x; Point.origin.x;",
				"NS.k; NS.deep.d; inner.v; a; m; again; own; hiddenInModule; notGlobal; [1].extraOnArray;",
				"class Mine extends Point { z = 1 } new Mine().x;",
				"export function make(): Once { return null!; } export { Mine };",
			].join("\n"),
		);
		const first = jskit.inferTypes(augment, jskit.analyze(augment));
		const second = jskit.inferTypes(script, jskit.analyze(script));
		const scope = jskit.analyze(using);

		assertParity(() => jskit.inferTypes(augment, jskit.analyze(augment)));
		assertParity(() =>
			jskit.inferTypes(augment, jskit.analyze(augment), { lib: false }),
		);
		assertParity(() =>
			jskit.inferTypes(augment, jskit.analyze(augment), {
				globals: [second],
			}),
		);

		for (const globals of [[first], [first, second], [second, first]]) {
			assertParity(() => jskit.inferTypes(using, scope, { globals }));
			assertParity(() =>
				jskit.inferTypes(using, scope, { globals, lib: false }),
			);
		}
	});

	test("inferTypes parity: the globals a module declares, in the module", () => {
		const own = jskit.parse(
			[
				"export {};",
				"declare global {",
				"\tconst g: number; const cfg: { debug: boolean }; function load(): Once; let mine: string | number;",
				"\tinterface Once { o: string } interface Settings { locale: string } interface GBox<T> { value: T; get(): T }",
				"\tclass Point { x: number; static origin: Point }",
				"\tnamespace NS { const k: number; interface Inner { v: string } class C { c: 1 } }",
				"\ttype Alias = string | number; type Many<T> = T[]; enum Color { Red }",
				"\t/** @deprecated */",
				"\tconst old: 1;",
				"\tconst twice: 1; interface Twice { a: 1 } interface Array<T> { extra: T }",
				"\tconst shared: 1; interface Shared { own: 1 }",
				"}",
				"declare global { const twice: 2; interface Twice { b: 1 } }",
				"declare const s: Settings; declare const a: Alias; declare const m: Many<string>; declare const inner: NS.Inner;",
				"declare const c: Color; declare const t: Twice; declare const b: GBox<number>; declare const sh: Shared;",
				"g; cfg.debug; load(); load().o; new Point().x; Point.origin.x; NS.k; new NS.C().c; Color.Red; old; twice; mine;",
				"s.locale; a; m; inner.v; c; t.a; b.value; b.get(); shared; sh.own; sh.other;",
				"class Mine extends Point { z = 1 }",
				"new Mine().x; new Mine().z;",
				"function f(p: Settings) { return p.locale; } f(s);",
				"{ const g = 'shadow'; g; }",
			].join("\n"),
		);
		const script = jskit.parse(
			"declare const shared: 2; interface Shared { other: 2 }",
		);
		const early = jskit.parse(
			[
				"declare const early: Late; early.l; export {};",
				"declare global { interface Late { l: 1 } }",
				"declare const late: Late; late.l;",
			].join("\n"),
		);
		const inScript = jskit.parse(
			"declare global { const inScript: 1 } inScript;",
		);
		const globals = [jskit.inferTypes(script, jskit.analyze(script))];

		assertParity(() => jskit.inferTypes(own, jskit.analyze(own)));
		assertParity(() =>
			jskit.inferTypes(own, jskit.analyze(own), { lib: false }),
		);
		assertParity(() =>
			jskit.inferTypes(own, jskit.analyze(own), { globals }),
		);
		assertParity(() => jskit.inferTypes(early, jskit.analyze(early)));
		assertParity(() => jskit.inferTypes(inScript, jskit.analyze(inScript)));
	});

	test("inferTypes parity: export =, patterns, and what adds to a module", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const assigned =
			'declare module "m" { const x: { y: number }; export = x; }\ndeclare module "fn" { function f(): string; namespace f { const extra: 1; interface Opts { deep: 2 } } export = f; }\ndeclare module "esm" { export const a: 1; export interface T { t: 3 } }\ndeclare module "cls" { class C { c: number } export = C; }\ndeclare module "expr" { export = 1; }';
		const assigning =
			'import x = require("m"); import f = require("fn"); import ns = require("esm"); import C = require("cls");\nimport none = require("nothing"); import rel = require("./file"); import expr = require("expr");\nimport * as star from "m"; import d from "m"; import alias = Local.Inner;\nnamespace Local { export namespace Inner { export const v = 1; } }\ndeclare const o: f.Opts; declare const i: C; declare const n: ns.T;\nx.y; f(); f.extra; ns.a; new C().c; o.deep; i.c; n.t; none; rel.z; expr; star; d;\nclass Mine extends C { m = 1 } new Mine().c;\nexport { x as again };';
		const patterns =
			'declare module "*.css" { const classes: { a: string }; export default classes; }\ndeclare module "*.svg" { export const svg: 1; }\ndeclare module "x*" { const v: 1; export default v; }\ndeclare module "x.*" { const v: 2; export default v; }\ndeclare module "ab-*" { const v: 3; export default v; }\ndeclare module "ab-*-cd" { const v: 4; export default v; }\ndeclare module "tie-*" { const v: 5; export default v; }\ndeclare module "a*b*" { const v: 6; export default v; }\ndeclare module "split" { export const s: 1; export const both: 1; interface Sh { a: 1 } }';
		const more =
			'declare module "split" { export const t: 2; export const both: 2; interface Sh { b: 1 } const unlisted: 1; class Hidden { h: 1 } export function make(): Hidden; export {}; }\ndeclare module "tie-*" { const v: 7; export default v; }';
		const adding =
			'export {};\ndeclare module "pkg" { export const added: 2; interface Req { user: string } interface Extra { x: boolean } }\ndeclare module "augOnly" { export const only: 3; }\ndeclare module "./rel" { export const relAdded: 4; }\ndeclare module "split" { export const third: 3; }';
		const matching =
			'import css from "./a.css"; import { svg } from "pic.svg"; import txt from "x.txt"; import both from "ab-x-cd"; import tie from "tie-x";\nimport short from "x"; import twoStars from "a1b2"; import known from "./known.css"; import held from "./held.css";\nimport { s, t, both as twice, Sh, make } from "split"; import * as whole from "split"; import { third } from "split";\nimport { base, added, Req, Extra } from "pkg"; import * as all from "pkg"; import { only } from "augOnly"; import { rel, relAdded } from "./rel";\ndeclare const r: Req; declare const e: Extra; declare const sh: Sh;\ncss.a; svg; txt; both; tie; short; twoStars; known; held; s; t; twice; sh.a; make().h; whole; third;\nbase; added; r.own; r.user; e.x; all.base; all.added; only; rel; relAdded;';
		const file = "declare const z: { z: number }; export = z;";

		for (const code of [assigned, patterns, more, adding, file]) {
			assertParity(() => typesOf(code));
			assertParity(() => typesOf(code, { lib: false }));
		}

		assertParity(() => typesOf(assigning));
		assertParity(() =>
			typesOf(assigning, {
				globals: [typesOf(assigned)],
				imports: { "./file": typesOf(file) },
			}),
		);
		assertParity(() =>
			typesOf('export * from "./file"; export * as ns from "./file";', {
				imports: { "./file": typesOf(file) },
			}),
		);

		const globals = [typesOf(patterns), typesOf(more), typesOf(adding)];
		const imports = {
			pkg: typesOf(
				"export const base = 1; export interface Req { own: number }",
			),
			"./rel": typesOf("export const rel = 1;"),
			"./known.css": typesOf('const file = "file"; export default file;'),
			"./held.css": null,
		};

		assertParity(() => typesOf(matching));
		assertParity(() => typesOf(matching, { globals }));
		assertParity(() => typesOf(matching, { globals, imports }));
		assertParity(() =>
			typesOf(matching, { globals: globals.slice().reverse(), imports }),
		);
		assertParity(() => typesOf(matching, { globals, imports, lib: false }));
	});

	test("inferTypes parity: a module that may export a type alone", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const base = typesOf(
			"class K {}\nexport type { K };\nexport const v = 1;",
		);
		const plain = typesOf("export class K {}\nexport default class {}");

		for (const code of [
			"class A {}\nexport type { A };\nexport const own = 1;",
			"class A {}\nexport { type A };\nexport const own = 1;",
			'export type * from "./base";\nexport const own = 1;',
			'export type { K } from "./plain";\nexport const own = 1;',
			'export { type K as L, default as made } from "./plain";',
			'export type { K } from "./gone";\nexport { type J } from "./gone";',
			"enum E { x }\nclass D {}\nexport { type D, E, type E as T };\nexport { D as Made };",
			"namespace N { export const v = 1 }\nfunction f() {}\ninterface I {}\nexport type { N, f, I, f as default };",
			"class A {}\nfunction A2() {}\nexport { A2 as B };\nexport type { A as B };",
			'import { K } from "./base";\nexport type { K };\nexport * as inner from "./base";',
			'export type * as all from "./base";',
			'export type * from "./base";\nexport type * from "./plain";',
			'export type * from "./base";\nexport * from "./plain";',
			'export type * from "./stars";\nexport const top = 1;',
			'export * from "./stars";',
			'export { own } from "./stars";',
			'import { own } from "./stars";\nexport { own };',
			'export * as all from "./base";',
			'export * from "./base";',
			'export { K } from "./base";',
			'export { K as L, v } from "./plain";',
			'import type { K } from "./plain";\nexport { K };',
			'import { type K } from "./plain";\nexport { K as L };',
			'import type D from "./plain";\nexport default D;',
			'import D, * as all from "./base";\nexport default D;\nexport { all };',
			'import type * as all from "./plain";\nexport { all };',
			'import r = require("./plain");\nexport { r };',
			'import { K } from "./base";\nexport { K };',
			'import { K } from "./base";\nexport const x = 1;',
			'import type { K } from "./plain";\nimport { type K as B } from "./plain";\nexport const x: K | B = null!;\nexport * from "./plain";',
			"declare const v: 1;",
		]) {
			assertParity(() => typesOf(code));
			assertParity(() =>
				typesOf(code, {
					imports: {
						"./base": base,
						"./plain": plain,
						"./stars": typesOf(
							'export type * from "./base";\nexport const own = 1;',
							{ imports: { "./base": base } },
						),
					},
				}),
			);
		}
	});

	test("inferTypes parity: a generic global several scripts declare", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const one = typesOf(
			"interface Base<B> { base: B }\ninterface Box<T> extends Base<T> { value: T; own: string }\ninterface Pair<A, B> { first: A }\ndeclare class Kls<T> { k: T; constructor(k: T); }\ninterface Diff<T> { a: T }\ninterface Defaulted<T = string> { d: T }\ninterface Twice<T> { one: T } interface Twice<T> { two: T }\ninterface Odd<T> { o1: T } interface Odd<O> { o2: O }\ninterface Renamed<T> { r1: T }\ninterface Plain { p: 1 }",
		);
		const two = typesOf(
			"interface Box<T> { extra: T | null; list: T[] }\ninterface Pair<A, B> { second: B; swap(): Pair<B, A> }\ninterface Kls<T> extends Iterable<T> { added: T[] }\ninterface Diff<T, U> { b: U }\ninterface Renamed<R> { r2: R }\ninterface Defaulted<T = string> { e: T }\ninterface Twice<T> { three: T }\ninterface Odd<T> { o3: T }\ninterface Plain<T> { q: T }",
		);
		const using =
			'declare const b: Box<number>; declare const p: Pair<string, boolean>; declare const d: Diff<number>;\ndeclare const def: Defaulted; declare const tw: Twice<1>; declare const plain: Plain; declare let bare: Box; declare const odd: Odd<1>; declare const re: Renamed<1>;\nclass Mine extends Kls<number> { z = 1 }\nfunction through<T>(x: Box<T>) { return x.extra; }\nb.value; b.extra; b.list; b.own; b.base; p.first; p.second; p.swap(); p.swap().second;\nnew Kls<string>("a").k; new Kls<string>("a").added; new Mine(1).added; new Mine(1).k;\ndef.d; def.e; tw.one; tw.two; tw.three; through(b);\nd.a; d.b; plain.p; plain.q; bare.value; odd.o1; odd.o3; re.r1; re.r2;\nb; p; new Mine(1); tw;\nexport function boxed(): Box<string> { return null!; }\nexport { Mine };';
		const importing =
			'import { boxed, Mine } from "./a"; boxed().value; boxed().extra; boxed().list; new Mine(1).added; new Mine(1).z;';

		for (const globals of [[one, two], [two, one], [one], [two]]) {
			assertParity(() => typesOf(using, { globals }));
			assertParity(() => typesOf(using, { globals, lib: false }));

			const imports = { "./a": typesOf(using, { globals }) };

			assertParity(() => typesOf(importing, { imports, globals }));
			assertParity(() => typesOf(importing, { imports }));
		}
	});

	test("inferTypes parity: what a module adds to a global another file declares", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const script = typesOf(
			"interface Settings { theirs: 2; both: 1 }\ninterface GBox<T> { value: T }\ninterface Other<U> { o: U }\ninterface One { a: 1 }",
		);
		const second = typesOf("interface One { b: 2 }");
		const code =
			"export {};\ndeclare global {\n\tinterface Settings { mine: 1; both: 2;\n/** @deprecated */ gone: 3 }\n\tinterface GBox<T> { extra: T[]; pair(): [T, T] }\n\tinterface Other<T> { renamed: T }\n\tinterface Array<T> { mine: T; concat(x: 1): 1 }\n\tinterface Promise<T> { done: T }\n\tinterface One { c: 3 }\n\tinterface Alone { x: 1 }\n}\ndeclare const settings: Settings; declare const box: GBox<string>; declare const other: Other<number>;\ndeclare const a: Array<string>; declare const p: Promise<number>; declare const one: One; declare const alone: Alone;\nsettings.mine; settings.theirs; settings.both; settings.gone; box.extra; box.pair(); box.value; other.renamed; other.o;\na.mine; [1].mine; a.length; a.concat; p.done; one.a; one.b; one.c; alone.x;";

		for (const globals of [
			[script, second],
			[second, script],
			[script],
			[],
		]) {
			assertParity(() => typesOf(code, { globals }));
			assertParity(() => typesOf(code, { globals, lib: false }));
		}
	});

	test("inferTypes parity: a method a block and a script both write", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const scripts = [
			"interface Settings { m(a: number): 1; p: 5; only(a: number): 7 }",
			"interface Settings { m(a: number | string): 1; m(a: symbol): 4 }",
			"interface Settings { m?(a: number): 1; n: (a: number) => 1 }",
			"declare class Settings { m(a: number): 1 }",
			"interface Base { m(a: number): 1 }\ninterface Settings extends Base { q: 1 }\ninterface Box<T> { m(a: number): T[] }",
			"interface Settings { p: string; own?: 1; n: 1; readonly m: 2 }\ninterface Box<T> { m(a: T): T; p: T; q: T[]; r?: T }\ninterface Base { a: 1 }",
			"declare class Settings { p: 1; get own(): 9 }\ndeclare class Box<T = string> { m<U>(a: U): [T, U]; p: T; q: this }",
			"interface Settings { m?(a: number): 1; n?(a: number): 1; p?: 1; own: 2; only?: 3 }\ninterface Box<T> { m?(a: T): 1; p?: T; q: T; r?(): T }",
			"interface Settings { get m(): number; set m(v: number); get p(): 1; set own(v: 2); get own(): 2; n(): 1; only?(): 2; set q(v: 3) }\ninterface Box<T> { get m(): T; p(a: T): T; get q(): T[]; set q(v: T[]); r: T }",
			"class Settings { a = 1 }\ninterface Settings { m(): 1; p: 1 }\ninterface Box<T> { z: T }\ndeclare class Box<T> { m(): T }",
			"interface Base { m(a: number): 1; p: 1; n(): 1; own: 2; only(): 2; q: 1 }\ninterface Settings extends Base { z: 1 }\ninterface Wide<T> { m(): T; p: T; q: T; r: T }\ninterface Box<T> extends Wide<T> { z: T }",
			"interface Settings { m(): 1; n(): 1; p(): 1; only?(): 1; own(): 2 }\ninterface Box<T> { m(): T; p(): T }",
			"declare class Settings { c: 1; m(a: number): 1 }\ninterface Settings { n(): 1; p: 5; only?(a: number): 7 }",
			"interface Settings { n(): 1; p: 5; m(): 1 }\ndeclare class Settings { c: 1; m(a: number): 1 }\ninterface Box<T> { m(): T }\ndeclare class Box<T> { p: T }",
			"interface Base { m(): 1 }\ndeclare class Settings { c: 1 }\ninterface Settings extends Base { n(): 1 }",
		].map(code => typesOf(code));
		const other = typesOf(
			"export {};\ndeclare global { interface Settings { m(a: boolean): 3 } }",
		);
		const sources = [
			'export {};\ndeclare global { interface Settings { m(a: string): 2; own: 9; n(a: string): 2 } }\ndeclare const s: Settings; s.m; s.m(1); s.m("a"); s.p; s.own; s.n; s.only(1); s;',
			"export {};\ndeclare global { interface Settings { m(a: string): 2 } }\ndeclare global { interface Settings { m(a: boolean): 3; m(a: number): 6 } }\ndeclare const s: Settings; s.m; s.m(1); s.m(true);",
			'export {};\ndeclare global { interface Settings { m(a: "x"): 2; m?(b: 1): 1 } interface Box<T> { m(a: string): T } interface Array<T> { at(a: string): 2 } }\ndeclare const s: Settings; declare const b: Box<5>; declare const a: number[]; s.m; b.m; b.m(1); a.at; a.at("x");',
			'export {};\ndeclare global { interface Settings { p: number; own: 9; n: 1; m: 2 } interface Box<T> { m(a: string): T[]; p: T; q: T; r: T } }\ndeclare const s: Settings; declare const b: Box<boolean>; declare const l: Box<"x">; s.p; s.own; s.n; s.m; b.m; b.m(true); b.m("a"); b.p; b.q; b.r; l.m("x"); l.p; const { p, q } = b; p; q; s; b;',
			"export {};\ndeclare global { interface Box<U> { m(a: string): U; p: U } interface Box2<T> { p: T } }\ndeclare const b: Box<1>; b.m; b.p; b.q;",
			'export {};\ndeclare global { interface Box<T = string> { m<V>(a: V, b: V): T; p: T; q: T } }\ndeclare const b: Box; declare const c: Box<number>; b.m(1, 2); b.m(1); c.m("a"); b.p; c.p; b.q; c.q;',
			'export {};\ndeclare global { interface Settings { m?(a: string): 2; n(a: string): 2; p?: 1; own?: 2; only?(): 3 } interface Box<T> { m?(a: T[]): 2; p: T; q?: T; r?: () => T } }\ndeclare const s: Settings; declare const b: Box<string>; s.m; s.m!(1); s.m?.("a"); s.n; s.n!("a"); s.p; s.own; s.only; b.m; b.m!(["a"]); b.p; b.q; b.r;',
			'export {};\ndeclare global { interface Settings { m: number; n?: (a: string) => 2; p(): 1; own?(): 2; only?: 3; get q(): 1 } interface Box<T> { m?: T; p(): T; q?(): T; r: T; r(): T } }\ndeclare const s: Settings; declare const b: Box<string>; s.m; s.m!(1); s.n; s.n!("a"); s.p; s.own; s.only; s.q; b.m; b.m!("a"); b.p; b.q; b.r;',
			'export {};\ndeclare global { interface Settings { get m(): 1; set p(v: string); get own(): 9; get n(): number; set n(v: number); get only(): 1; only(): 3; q: 4; get fresh(): 5 } interface Box<T> { m: number; get p(): T; q(): T; get r(): T; set r(v: T) } }\ndeclare const s: Settings; declare const b: Box<string>; s.m; s.p; s.own; s.n; s.n(); s.only; s.q; s.fresh; b.m; b.p; b.p("a"); b.q; b.r; s; b;',
			"export {};\ndeclare global { interface Settings { m(a: string): 2; m: number; n: 1; n(a: string): 2; p?: 1; p(): 2; only(a: 1): 3; only?: 2; only(): 4; own(a: string): 3 } interface Settings { own: 1; own(a: number): 4 } interface Box<T> { m(a: T): 2; m?: T; p: T; p(): T; a: 1 } }\ndeclare const s: Settings; declare const b: Box<string>; s.m; s.n; s.p; s.only; s.own; s.a; s.z; b.m; b.p; b.q; b.z; b.a; s; b;",
		];

		for (const code of sources) {
			for (const globals of [
				...scripts.map(script => [script]),
				[scripts[0], scripts[1]],
				[scripts[0], other],
				[other],
				[],
			]) {
				assertParity(() => typesOf(code, { globals }));
				assertParity(() => typesOf(code, { globals, lib: false }));
			}
		}
	});

	test("inferTypes parity: what a class has for being a function", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const script = typesOf(
			"interface Function { toString(): 5; extra: 6 }",
		);
		const sources = [
			"type Nums = number[];\ntype Pair = [number, string];\ninterface Arr extends Array<number> {}\ndeclare function z(a: string, ...rest: Nums): 2;\ndeclare function p(a: string, ...rest: Pair): 3;\ndeclare function r(a: string, ...rest: readonly number[]): 4;\ndeclare function ra(a: string, ...rest: ReadonlyArray<number>): 5;\ndeclare function g(a: string, ...rest: Array<number>): 6;\nz.bind(null, 'a'); z.bind(null); z.bind(null, 'a', 1); p.bind(null, 'a'); p.bind(null, 'a', 1); r.bind(null, 'a'); ra.bind(null, 'a'); g.bind(null, 'a'); g.bind(null, 'a', 1);\nz.call(null, 'a', 1); z.apply(null, ['a', 1]);\nexport {};",
			"declare function pt(this: void, x: unknown): x is string;\ndeclare function pn(this: { k: 1 }, x: unknown): x is number;\ndeclare function as(this: void, x: unknown): asserts x is string;\npt.call(null, 1); pt.call(undefined, 1); pt.apply(null, [1]); pt.bind(null); pt.bind(null, 1); pn.call({ k: 1 }, 1); pn.apply({ k: 1 }, [1]); pn.bind({ k: 1 }); pn.bind({ k: 1 }, 2); as.call(undefined, 1); as.bind(undefined);\nexport {};",
			"class K { is(this: K, x: unknown): x is string { return true; } me(): this is K { return true; } }\ndeclare const k: K;\nk.is.call(k, 1); k.is.bind(k); k.me.call(k); k.me.bind(k);\ndeclare function ov(this: void, x: unknown): x is string;\ndeclare function ov(this: void, x: unknown, y: number): x is number;\nov.call(undefined, 1); ov.bind(undefined);\ndeclare function gp<T>(this: void, x: T): x is T & string;\ngp.call(undefined, 1); gp.bind(undefined);\nconst arrow = (x: unknown): x is string => true;\narrow.call(null, 1); arrow.bind(null, 1);\nfunction pt(this: void, x: unknown): x is string { return true; }\npt.bind(null).call(null, 1); pt.call(); pt.bind();\nexport {};",
			'declare function m(...r: [number, ...string[], boolean]): 7;\ndeclare function n(a: string, ...r: [number, ...string[], boolean]): 8;\ndeclare function q(...r: [number, ...string[], boolean, number]): 5;\ntype R = [number, ...string[], boolean];\ndeclare function al(a: string, ...r: R): 9;\ndeclare function g(a: string, ...r: [number, number, ...string[], boolean]): 4;\ndeclare function lead(...r: [...string[], boolean]): 3;\nm.bind(null, 1); n.bind(null, "a"); n.bind(null, "a", 1); q.bind(null, 1); al.bind(null, "a"); al.bind(null, "a", 1); g.bind(null, "a", 1); g.bind(null, "a", 1, 2);\nm.bind(null, 1)("a", true); g.bind(null, "a", 1)(2, true);\nm.bind(null, 1, "x"); n.bind(null, "a", 1, "x", true); g.bind(null, "a", 1, 2, "s"); lead.bind(null, "s"); lead.bind(null, true);',
			'declare function m(...r: [number, ...string[], boolean]): 7;\ndeclare function q(...r: [number, ...string[], boolean, number]): 5;\ndeclare function lit(...r: [1, ...("a" | "b")[], 2]): 1;\ndeclare function same(...r: [number, ...string[], "lit"]): 4;\ndeclare function any(...r: [number, ...any[], boolean]): 2;\ntype Lead = [...string[], number];\ndeclare function v(...rest: Lead): 7;\nm.bind(null, 1, "x"); m.bind(null, 1, "x", true); q.bind(null, 1, "x"); lit.bind(null, 1, "a"); same.bind(null, 1, "x"); any.bind(null, 1, 2); v.bind(null, 1); q.bind(null, 1, "x")(true, 1);',
			'declare function e(a: string, ...rest: [number, ...string[]]): 5;\ndeclare function o(...rest: [number, boolean?, ...string[]]): 6;\ndeclare function m(...rest: [number, ...string[], boolean]): 7;\ndeclare function r(...rest: [number, ...readonly string[]]): 8;\ntype V = [number, ...string[]];\ndeclare function v(a: string, ...rest: V): 9;\ndeclare function l(...rest: [...string[]]): 10;\ndeclare function g(...rest: [number, ...Array<string>]): 11;\ndeclare function u(...rest: [number, ...(string | number)[]]): 12;\ndeclare function lead(...rest: [...string[], number]): 13;\ne.bind(null, "a"); e.bind(null, "a", 1); e.bind(null, "a", 1, "x"); e.bind(null, "a", 1, "x", "y"); e.bind(null); o.bind(null, 1); o.bind(null, 1, true); o.bind(null, 1, true, "s"); m.bind(null, 1); r.bind(null, 1); v.bind(null, "a"); v.bind(null, "a", 1, "x"); l.bind(null, "a"); g.bind(null, 1); u.bind(null, 1); u.bind(null); lead.bind(null, "a");\ne.bind(null, "a")(1); e.bind(null, "a")(1, "x"); o.bind(null, 1).length;\nexport {};',
			"function pred(x: unknown): x is string { return true; }\ndeclare function p2(a: number, b: unknown): b is string;\nconst arrow = (x: unknown): x is number => true;\nclass K { is(x: unknown): x is 1 { return true; } isThis(): this is K { return true; } }\ndeclare const k: K;\npred.call(null, 1); pred.apply(null, [1]); pred.bind(null, 1); pred.bind(null, 1)(); p2.bind(null, 1);\narrow.call(null, 1); k.is.call(k, 1); k.isThis.call(k);\ndeclare function must(x: unknown): asserts x is string;\ndeclare function sure(x: unknown): asserts x;\nmust.call(null, 1); must.apply(null, [1]); sure.call(null, 1);\ndeclare function pt(this: unknown, a: unknown): a is string;\ndeclare function ov(a: string): 1;\ndeclare function ov(a: unknown): a is number;\npt.call(null, 1); pt.bind(null, 1); ov.call(null, 1);\nexport {};",
			'declare function q(a: string, ...rest: readonly number[]): 2;\ndeclare function g(...rest: ReadonlyArray<string>): 3;\nq.bind(null, "a"); q.bind(null, "a", 1); q.bind(null, "a")(1); g.bind(null, "a"); q.call(null, "a", 1);\ntype Nums = number[];\ndeclare function z(a: string, ...rest: Nums): 2;\ndeclare function rt(...rest: readonly [number, string]): 4;\nz.bind(null, "a"); rt.bind(null, 1);\nexport {};',
			"class Box<T> { v!: T; get(): T { return this.v; } }\nclass Two<A, B> { a!: A; b!: B }\nabstract class Abs<T> { abstract m(): T }\nclass Kid extends Box<string> {}\nBox.prototype; Box.prototype.v; Box.prototype.get(); Two.prototype; Two.prototype.b; Abs.prototype; Kid.prototype; Kid.prototype.v;",
			"const E = class<T> { v!: T };\nconst N = class Named<T> { v!: T };\nclass Outer<T> { static In = class<U> { u!: U } }\nfunction f<T>() { class L<U> { u!: U; t!: T } return L.prototype; }\nnamespace Space { export class Held<T> { v!: T } }\nE.prototype; N.prototype; Outer.In.prototype; f(); Space.Held.prototype; Outer.prototype;",
			'class Plain { x = 1 }\nclass Base { static toString(): 7 { return 7; } }\nclass Kid extends Base {}\nclass Grand extends Kid {}\nclass Gen<T> { v!: T }\nclass GenKid extends Gen<string> {}\nPlain.toString; Plain.toString(); Plain["toString"](); Plain.caller; Plain.arguments; Plain.extra; Kid.toString(); Grand.toString(); Grand.arguments; GenKid.toString(); Plain.bind; Plain.call; Plain.apply; Plain.hasOwnProperty;',
			"declare function mix<T>(b: T): T;\ndeclare const k: string;\nclass Arr extends Array<number> {}\nclass M extends mix(Object) {}\nclass N {}\nnamespace N { export const toString = 1 }\nclass O { static [k] = 1 }\nclass P extends O {}\nArr.toString(); M.toString(); N.toString; O.toString; P.toString;",
			'class C { a = 1 }\ninterface Function { toString(): 5 }\ninterface String { charAt(): 5 }\nC.toString(); C.toString; "a".charAt(); (1).toFixed();',
			'export {};\nclass C { a = 1 }\ndeclare global { interface Function { toString(): 5 } interface String { charAt(): 5 } }\nC.toString(); "a".charAt(); (1).toFixed();',
			"export class Box<T> { v!: T }\nexport default class Def<T> { v!: T }\nBox.prototype; Def.prototype; Box.toString();",
			'class Plain { static s = 1 }\nclass Base { static valueOf(): 5 { return 5; } }\nclass Kid extends Base {}\nclass Gen<T> { v!: T }\nconst E = class {};\nPlain.hasOwnProperty; Plain.hasOwnProperty("a"); Plain.valueOf(); Plain.constructor; Plain.isPrototypeOf; Plain.propertyIsEnumerable("a"); Plain.toLocaleString(); Kid.valueOf(); Kid.hasOwnProperty; Gen.constructor; E.valueOf(); Plain.nothing;',
			'function f(a: string): number { return 1; }\nconst g = (a: number) => a;\nconst h = function (this: Date, a: string) { return a; };\ndeclare function d(a: string): 1;\ndeclare function d(a: number): 2;\nasync function af() {}\nfunction* gf() {}\nf.name; f.length; f.toString(); f.toString; f.prototype; f.caller; f.arguments; f.hasOwnProperty("a"); f.valueOf; f.constructor; f.bind; f.call(null, "a"); f.apply; f.nothing; g.name; g.length; h.name; d.name; d.length; af.name; gf.valueOf(); (function () {}).name; (() => 1).length; const { name, length } = f; name; length;',
			"class A { m(a: string) { return 1; } static s() {} }\nconst o = { m(a: string) { return 1; }, a: () => 1 };\ndeclare const cb: (a: string) => void;\ntype Fn = () => void;\ndeclare const fn: Fn;\ndeclare const ctor: new () => Date;\ndeclare const obj: { (a: string): void; name: 5 };\ninterface Callable { (): void; valueOf(): 3 }\ndeclare const c: Callable;\nfunction outer<T>(given: (a: T) => void) { return given.name; }\nnew A().m.name; A.s.length; o.m.name; o.a.valueOf(); cb.name; cb.toString(); fn.name; fn.valueOf(); outer(cb); ctor.name; obj.name; obj.length; c.valueOf; c.name;",
			"function f() {}\nconst g = () => 1;\nf.extra = 1; f.valueOf = 5; g.hasOwnProperty = 7;\nf.valueOf; g.hasOwnProperty; g.valueOf; f.hasOwnProperty; f.name; f.extra;",
			'function f(a: string, b?: number): number { return 1; }\nfunction none(): void {}\nconst arrow = (a: string): boolean => true;\ndeclare const typed: (...a: number[]) => string;\nclass C { m(a: string): this { return this; } static s(a: number): string { return ""; } }\nclass Box<T> { v!: T; get(): T { return this.v; } }\nconst o = { m(a: string) { return 1; } };\ndeclare const b: Box<string>;\nfunction outer<T>(cb: (a: T) => T, x: T) { cb.bind(null); return cb.call(null, x); }\nconst bound = f.bind(null);\nf.call(null, "a"); f.apply(null, ["a"]); none.call(null); arrow.call(null, "a"); typed.call(null, 1, 2); C.s.call(null, 1); new C().m.call(new C(), "a"); b.get.call(b); o.m.apply(o, ["a"]); f.call(...([null, "a"] as const));\nf.bind(null); bound; bound("a"); f.bind(null)("a", 1); new C().m.bind(new C()); typed.bind(null); f.bind(null, "a"); f.bind(); f.bind(...[null]); bound.length; b.get.bind(b);',
			'function gen<T>(a: T): T { return a; }\nfunction over(a: string): 1;\nfunction over(a: number): 2;\nfunction over(a: any): any { return a; }\nfunction self(this: { x: 1 }, a: string): number { return 1; }\nfunction pred(x: unknown): x is string { return true; }\nfunction own(): number { return 1; }\nfunction merged(): number { return 1; }\nnamespace merged { export const v = 1; }\ntype Fn = (a: string) => number;\ndeclare const aliased: Fn;\ndeclare const called: { (a: string): number };\ndeclare const either: (() => 1) | (() => 2);\ndeclare const opt: { m?(): number };\nown.call = (): string => "";\ngen.call(null, 1); gen.bind(null); over.call(null, "a"); over.bind(null); self.call({ x: 1 }, "a"); self.bind({ x: 1 }); pred.call(null, 1); pred.bind(null); own.call(null); own.apply(null); merged.call(null); aliased.call(null, "a"); called.call(null, "a"); either.call(null); opt.m?.call(opt); opt.m!.call(opt); f2["call"](null); f2.call<null, [], number>(null); f2.call(null);\nfunction f2(): number { return 1; }',
			'function f(a: string): number { return 1; }\ninterface CallableFunction { extra: 1 }\nf.call(null, "a"); f.bind(null); f.apply(null);',
			'export {};\nfunction f(a: string): number { return 1; }\ndeclare global { interface Function { extra: 1 } }\nf.call(null, "a"); f.bind(null); f.apply(null);',
			'function g(a: string, b: number, c?: boolean): 1 { return 1; }\nfunction r(a: string, ...rest: number[]): 2 { return 2; }\nfunction d(a: string, b = 1): 3 { return 3; }\nconst bound = g.bind(null, "a");\ng.bind(null, "a"); g.bind(null, "a", 1); g.bind(null, "a", 1, true); g.bind(null, "a", 1, true, 4); bound(1);\nr.bind(null, "a"); d.bind(null, "a"); g.bind(null, ...["a"]); g.bind(null, 1);',
			'function over(a: string): 1;\nfunction over(a: number): 2;\nfunction over(a: any): any { return a; }\ndeclare function gen(a: string): 1;\ndeclare function gen<T>(a: T[]): T;\ninterface I { m(a: string): 1; m(a: number): 2 }\ndeclare const i: I;\nover.call(null, "a"); over.apply(null, [1]); over.bind(null); over.bind(null, 1); gen.call(null, "a"); i.m.call(i, "a");',
			'function over(a: string): 1;\nfunction over(a: number, b: boolean): 2;\nfunction over(a: any): any { return a; }\ndeclare function gen(a: string): 1;\ndeclare function gen<T>(a: T[]): T;\ndeclare function self(a: string): 1;\ndeclare function self(this: { x: 1 }, a: number): 2;\ndeclare function pred(a: string): boolean;\ndeclare function pred(a: unknown): a is number;\ninterface I { m(a: string): 1; m(a: number): 2 }\ndeclare const i: I;\nconst bound = over.bind(null);\nbound; bound("a"); bound(1, true); over.bind(null)(1, true); over.bind(null, 1); over.bind(null, 1, true); over.bind(null, 1, true, 2); over.bind(...[null]);\ngen.bind(null); self.bind({ x: 1 }); pred.bind(null); i.m.bind(i); i.m.bind(i)(1); i.m.bind(i, 1); bound.length;',
			'function r(a: string, ...rest: number[]): 2 { return 2; }\ndeclare const typed: (...a: number[]) => string;\ndeclare function opt(a: string, b?: number, ...rest: boolean[]): 3;\ndeclare function t(a: string, ...rest: [number, boolean]): 2;\ndeclare function q(a: string, ...rest: readonly number[]): 2;\ntype Nums = number[];\ndeclare function z(a: string, ...rest: Nums): 2;\ndeclare function w(a: string, ...rest: Array<number>): 2;\nr.bind(null, "a"); r.bind(null, "a", 1); r.bind(null, "a", 1, 2); r.bind(null, "a")(1, 2); typed.bind(null, 1); opt.bind(null, "a"); opt.bind(null, "a", 1); opt.bind(null, "a", 1, true);\nt.bind(null, "a"); q.bind(null, "a"); z.bind(null, "a"); w.bind(null, "a"); r.bind(null); r.bind(null, "a", ...[1]);',
			'declare function t(a: string, ...rest: [number, boolean]): 2;\ndeclare function u(...rest: [a: number, b?: string]): 3;\ndeclare function tr(this: string, a: number, ...rest: [boolean, string?]): 2;\ndeclare function a(x: string, y?: number, ...rest: [boolean, string]): 1;\ndeclare function b(...rest: [number, ...string[]]): 2;\ndeclare function c(...rest: readonly [number, string]): 3;\ndeclare function e(...rest: []): 5;\nt.bind(null, "a"); t.bind(null); t.bind(null, "a", 1); t.bind(null, "a", 1, true); t.bind(null, "a", 1, true, 2); t.bind(null, "a")(1, true); u.bind(null, 1); u.bind(null, 1)(); u.bind(null, 1, "a"); tr.bind("s", 1); tr.bind("s", 1, true); tr.bind("s"); a.bind(null, "x"); a.bind(null, "x", 1, true); b.bind(null, 1); c.bind(null, 1); e.bind(null, 1); e.bind(null); t.bind(null, "a"); u.bind(null, 1);',
			'function id<T>(a: T): T { return a; }\nconst arrow = <T,>(a: T, b: T[]): T[] => b;\ndeclare function gd<T = string>(a?: T): T;\ndeclare function gp<T>(a: unknown): a is T;\nfunction pred(x: unknown): x is string { return true; }\ndeclare function tg<T>(this: T, a: T): T;\ndeclare function th(this: { x: 1 }, a: number): 1;\nclass K<T> { m<U>(this: K<T>, a: T, b: U): [T, U] { return [a, b]; } n(this: K<T>, a: number): string { return ""; } }\ndeclare const k: K<string>;\nconst bound = id.bind(null);\nbound; bound("x"); id.bind(null); arrow.bind(null)(1, [2]); gd.bind(null)(); gp.bind(null); pred.bind(null); pred.call(null, 1); id.bind(null, 1); id.call(null, 1); tg.bind(1); k.m.bind(k); k.n.bind(k); k.n.call(k, 1); k.n.bind(k, 1); th.bind({ x: 1 }); th.bind({ x: 1 }, 1); th.call({ x: 1 }, 1); th.apply({ x: 1 }, [1]); th.bind({ x: 1 })(2); th.call(); th.bind(null); id.bind(null).bind(null);',
			'interface Strs extends Array<string> {}\ninterface Nums extends ReadonlyArray<number> { extra: 1 }\nclass K extends Array<boolean> { more = 1 }\ninterface Two extends Array<string> { 0: "x" }\ndeclare const a: [0, ...Strs];\ndeclare const b: [0, ...Nums];\ndeclare const c: [0, ...K];\ndeclare const d: [...Strs, 0];\ndeclare const e: [0, ...Two];\ndeclare const f: readonly [0, ...Strs];\na; a[1]; a.length; b; b[1]; c; c[1]; d; d[0]; e; e[1]; f; f[1];\nexport {};\n',
			'interface Ix extends Array<string> { [n: number]: "a" }\ninterface M extends Array<string> {}\ninterface M { extra: 1 }\ninterface Strs extends Array<string> {}\ninterface Sub extends Strs {}\ninterface G<T> extends Array<T> {}\ninterface Both extends Array<string>, Strs {}\nclass KI extends Array<boolean> { [n: number]: true }\nclass KG<T> extends Array<T> {}\nclass KM extends Array<boolean> {}\ninterface KM { extra: 1 }\ninterface Mine<T> { a: T }\ninterface Other extends Mine<string> {}\ndeclare const a: [0, ...Ix];\ndeclare const b: [0, ...M];\ndeclare const c: [0, ...Sub];\ndeclare const d: [0, ...G<1>];\ndeclare const e: [0, ...Both];\ndeclare const f: [0, ...KI];\ndeclare const g: [0, ...KG<1>];\ndeclare const h: [0, ...KM];\ndeclare const i: [0, ...Other];\ndeclare const j: [0, ...Late];\ninterface Late extends Array<string> {}\ndeclare const k: [0, ...G];\na[1]; b[1]; c[1]; d[1]; e[1]; f[1]; g[1]; h[1]; i[1]; j[1]; k[1]; a.length;\nexport {};\n',
			"type Wrap<T extends unknown[]> = [0, ...T];\ndeclare const a: Wrap<[1] | string[]>;\ndeclare const b: Wrap<[1] | [2, 3]>;\ndeclare const c: Wrap<[1, 2?] | boolean[]>;\ndeclare const d: Wrap<[1]>;\na; a[0]; a[1]; a.length; b; b[1]; b[2]; b.length; c; c.length; d;\nexport {};",
			"interface G<T> extends Array<T> {}\ninterface H<T, U> extends Array<U> {}\ninterface R<T> extends ReadonlyArray<T> {}\ndeclare const a: [0, ...G<number>];\ndeclare const b: [0, ...H<string, boolean>];\ndeclare const c: [0, ...R<string>];\ndeclare const d: [...G<number>, 1];\na; a[0]; a[1]; a.length; b; b[1]; c; c[1]; d; d[0];\nexport {};",
			"type Wrap<T extends readonly unknown[]> = [0, ...T];\ntype Mid<T extends unknown[]> = [...T, 9];\ntype Strs = string[];\ndeclare const a: Wrap<string[] | number[]>;\ndeclare const b: Wrap<[1] | readonly string[]>;\ndeclare const c: Wrap<[1] | Strs>;\ndeclare const d: Mid<[1] | string[]>;\ndeclare const e: Wrap<[1, 2] | string[] | [boolean]>;\ndeclare const f: Wrap<[1] | Array<number>>;\ndeclare const g: Wrap<[1?] | string[]>;\ndeclare const h: Wrap<[1] | string>;\na; a[1]; a.length; b; b[1]; b.length; c; c[1]; d; d[0]; d[1]; d.length; e; e[1]; e[2]; e.length; f[1]; g[1]; g.length; h;\nconst [x, y] = a; x; y;\nexport {};",
			"interface G<T> extends Array<T> {}\ninterface D<T = string> extends Array<T> {}\ninterface Two<T> extends G<T[]> {}\nclass K<T> extends Array<T> {}\ninterface I<T> extends Array<T> { [n: number]: T }\ninterface W<T> extends Array<T>, Iterable<T> {}\ntype A<T> = G<T>;\ndeclare const a: [0, ...D<number>];\ndeclare const b: [0, ...D];\ndeclare const c: [0, ...Two<number>];\ndeclare const d: [0, ...K<boolean>];\ndeclare const e: [0, ...I<number>];\ndeclare const f: [0, ...W<number>];\ndeclare const g: [0, ...G<number>, 1];\ndeclare const h: [0, ...A<string>];\ndeclare const i: [0, ...G<string | number>];\ndeclare const j: [0, ...Late<number>];\ninterface Late<T> extends Array<T> {}\na; a[1]; b; b[1]; c; c[1]; d; d[1]; e; e[1]; f; f[1]; g; g[1]; g.length; h; h[1]; i; i[1]; j; j[1];\nfunction fn<T>(x: [0, ...G<T>]) { return x[1]; }\nfn;\nexport {};",
			"interface G<T> extends Array<T> {}\nfunction fn<T>(x: [0, ...G<T>]) { x; x[1]; x.length; return x[1]; }\nfn; fn([0, 1]);\ntype Al<T> = [0, ...G<T>];\ndeclare const al: Al<string>; al; al[1];\nexport {};",
			'declare function f(a: "a"): 1;\ndeclare function f(a: string): 2;\ndeclare const s: string; declare const t: string; declare const u: string; declare const v: string;\ndeclare const w: string; declare const x: string; declare const y: string;\nf(s);\nif (s === "a") { f(s); }\nf(s);\nif (t === "a") {} else {}\nf(t);\nif (u !== "a") {}\nf(u);\nif (v == "a") { throw 1; }\nf(v);\nif (w === "a" && true) {}\nf(w);\nif (x === "a") f(x);\nf(x);\nconst c = y === "a";\nf(y);\nfunction h(p: string, q: string, r: string) { if (p === q) {} f(p); f(q); while (r) { f(r); if ("a" === r) { break; } f(r); } }',
			'declare function f(a: "a"): 1;\ndeclare function f(a: string): 2;\ndeclare function g(a: 1): "one";\ndeclare function g(a: number): "num";\ndeclare const s: string; let t: string = "a"; let u: string; u = "a"; let v = "a"; const w: string = "a"; let n: number = 1; let m = 1;\nf(s); f(t); f(u); f(v); f(w); g(n); g(m);\nfunction h(p: string, q = "a", ...r: string[]) { f(p); f(q); f(r[0]); }\nfor (const e of ["a", "b"]) { f(e); }\nlet x: string = "a"; x ||= "a"; f(x); let y: string = "b"; y = "a"; f(y); y += "c"; f(y);\nexport {};',
			'declare function f(a: "a"): 1;\ndeclare function f(a: string): 2;\ndeclare function isA(x: string): x is "a";\ndeclare function assertA(x: string): asserts x is "a";\ndeclare const a: string; declare const b: string; declare const c: string; declare const d: string; declare const e: string; declare const g: string; declare const h: string; declare const i: string;\nif (a === "a") { f(a); }\nif (isA(b)) { f(b); }\nassertA(c); f(c);\nswitch (d) { case "a": f(d); }\nconst same = e === "a"; if (same) { f(e); }\nif ("a" == g) { f(g); }\nif (h !== "a") { } else { f(h); }\nif (i! === "a") { f(i); }\nf(a); f(b); f(d); f(e);\nexport {};',
			'declare function f(a: "a"): 1;\ndeclare function f(a: string): 2;\ndeclare function p(a: "a"): 1;\ndeclare function p(a: unknown): a is "a";\ndeclare function q(a: "a"): 1;\ndeclare function q(a: string): asserts a is "a";\ndeclare function other(a: string): void;\ndeclare const o: { is(x: string): x is "a"; f(a: "a"): 1; f(a: string): 2 };\ndeclare const a: string; declare const b: string; declare const c: string; declare const d: string; declare const e: string; declare const g: string; declare const h: string; declare const i: string; declare const j: string; declare const k: string; declare const l: number;\nif (p(a)) { f(a); p(a); }\nq(b); q(b);\nother(c); f(c);\nif (o.is(d)) { f(d); }\nf?.(e);\nif (f(g) === 2) { f(g); }\nconst fn = () => { if (h === "a") {} }; f(h);\nf(i!); f(i);\no.f(j); f(j);\nclass K { constructor(x: string) {} m(s: string) { return f(s); } n(s: string) { if (s === "a") { return f(s); } return f(s); } }\nnew K(k); f(k);\ndeclare function g2(a: 1): "one";\ndeclare function g2(a: number): "num";\ng2(l); g2(l + 1);\nfunction outer(s: string) { function inner() { return f(s); } return inner(); }\nfunction sh(s: string) { { const s: string = "x"; if (s === "a") {} } return f(s); }\nfunction two(s: string, t: string) { return [f(s), f(t), f(s)]; }\nfunction gen<T extends string>(s: T, u: string) { return [f(s), f(u)]; }\nfunction dflt(s: string = "a") { return f(s); }\nfunction opt(s?: string) { return s === undefined ? 0 : f(s); }\nfunction tpl(s: string) { return f(`${s}`); }\nfunction sat(s: string) { return f(s satisfies string); }\nexport {};',
			'declare function f(a: "a"): 1;\ndeclare function f(a: string): 2;\ndeclare function one(a: string): 2;\nfunction m(x: string) { return f(x); }\nfunction w(x: string) { return f(x + ""); }\nfunction o(x: string) { return one(x); }\nconst arrow = (x: string) => f(x);\nfunction outer(s: string) { function inner() { return f(s); } return inner(); }\nfunction sh(s: string) { { const s: string = "x"; if (s === "a") {} } return f(s); }\nfunction two(s: string, t: string) { return [f(s), f(t), f(s)]; }\nfunction gen<T extends string>(s: T, u: string) { return [f(s), f(u)]; }\nfunction dflt(s: string = "a") { return f(s); }\nfunction opt(s?: string) { return s === undefined ? 0 : f(s); }\nfunction tpl(s: string) { return f(`${s}`); }\nfunction sat(s: string) { return f(s satisfies string); }\nclass K { m(s: string) { return f(s); } n(s: string) { if (s === "a") { return f(s); } return f(s); } }\ndeclare const k: K;\nm; w; o; arrow; m("x"); w("x"); o("x"); arrow("x"); outer("x"); sh("x"); two("x", "y"); gen("x", "y"); dflt(); opt(); tpl("x"); sat("x"); k.m("x"); k.n("x");\nexport {};',
			"type Wrap<T extends readonly unknown[]> = [0, ...T];\ntype Pre<T extends unknown[]> = [...T, 0];\ntype Mid<T extends unknown[], U extends unknown[]> = [...T, 0, ...U];\ntype Two = [1, 2];\ndeclare const a: Wrap<[1, 2]>;\ndeclare const b: Wrap<Two>;\ndeclare const c: Wrap<readonly [1, 2]>;\ndeclare const d: Wrap<[1, ...string[]]>;\ndeclare const e: Wrap<Wrap<[5]>>;\ndeclare const f: Wrap<[]>;\ndeclare const g: Pre<[1, 2]>;\ndeclare const h: Mid<[1], [2, 3]>;\ndeclare const i: Wrap<string[]>;\ndeclare const j: Pre<string[]>;\na[1]; a[2]; a.length; b[2]; b.length; c[1]; c.length; d[1]; d[2]; d.length; e[1]; e[2]; e.length; f.length; g[2]; g.length; h[1]; h[3]; h.length; i[1]; i.length; i.slice(0); j[0]; j.length;\nconst [x0, x1, x2] = a;\nx0; x1; x2;\nexport {};\n",
			"type Wrap<T extends unknown[]> = [0, ...T];\ntype Opt<T extends unknown[]> = [0?, ...T];\ntype Twice<T extends unknown[]> = [...T, ...T];\ndeclare const a: Wrap<[1] | [2, 3]>;\ndeclare const b: Wrap<[1?]>;\ndeclare const c: Opt<[1]>;\ndeclare const d: Twice<[1, ...string[]]>;\ndeclare const e: Twice<string[]>;\nfunction f<T extends unknown[]>(x: Wrap<T>) { return x.length; }\na[1]; a.length; b[1]; b.length; c[1]; c.length; d[1]; d.length; e.length; a[0]; c[0];\nexport {};\n",
			'export {};\nclass M<T, U> { m(a: T): 1 { return 1; } p!: T; }\ninterface M<U, T> { m(a: U): 2; q: U; r: T }\ndeclare const m: M<string, number>;\nm.m; m.p; m.q; m.r; m.m("a"); m.m(1);\n',
			'export {};\ninterface M<U, T> { m(a: U): 2; q: U; r: T }\nclass M<T, U> { m(a: T): 1 { return 1; } p!: T; }\ndeclare const m: M<string, number>;\nm.m; m.p; m.q; m.r; m.m("a"); m.m(1);\n',
			"export {};\ninterface M<T, U> { m(a: T): 1; p: T }\ninterface M<U, T> { m(a: U): 2; q: U; r: T }\ndeclare const m: M<string, number>;\nm.m; m.p; m.q; m.r;\n",
			"export {};\nclass M<T, U> { m(a: T): 1 { return 1; } p!: T; }\ninterface M<T, V> { m(a: V): 2; q: V; r: T }\ndeclare const m: M<string, number>;\nm.m; m.p; m.q; m.r;\n",
			"export {};\nclass M<T, U> { m(a: T): 1 { return 1; } p!: U; }\ninterface M<U> { m(a: U): 2; q: U }\ndeclare const m: M<string, number>;\nm.m; m.p; m.q;\nclass N<T> { m(a: T): 1 { return 1; } p!: T; }\ninterface N<U, T> { m(a: U): 2; q: U; r: T }\ndeclare const n: N<string>;\nn.m; n.p; n.q; n.r;\n",
			'export {};\ninterface M<A, B, C> { a: A; m(x: A): 1 }\nclass M<B, C, A> { b!: B; m(x: B): 2 { return 2; } }\ninterface M<C, A, B> { c: C; m(x: C): 3 }\ndeclare const m: M<1, 2, 3>;\nm.a; m.b; m.c; m.m;\nclass K<T extends string, U> { m(a: T): 1 { return 1; } }\ninterface K<U, T extends string> { m(a: U): 2; q: T }\ndeclare const k: K<"a", number>;\nk.m; k.q;\n',
			"declare class M<T, U> { m(a: T): 1 } interface M<U, T> { m(a: U): 2 }\ndeclare const m: M<string, number>; m.m;\ndeclare class N<T> { m(a: T): 1 } interface N<T, U> { m(a: U): 2 }\ndeclare const n: N<string>; n.m; export {};\n",
			"export {};\nclass M<T, U> { m(a: T): 1 { return 1; } p!: T; }\ninterface M<U, T> { m(a: U): 2; q: U; r: T }\ndeclare const m: M<string, number>;\nm;\ninterface I<T, U> { m(a: T): 1; p: T }\ninterface I<U, T> { m(a: U): 2; q: U; r: T }\ndeclare const i: I<string, number>;\ni;\ninterface J<A, B, C> { a: A; m(x: A): 1 }\nclass J<B, C, A> { b!: B; m(x: B): 2 { return 2; } }\ninterface J<C, A, B> { c: C; m(x: C): 3 }\ndeclare const j: J<1, 2, 3>;\nj; j.m;\nclass E<T, U> extends M<U, T> {}\ndeclare const e: E<1, 2>;\ne.p; e.q; e.r;\nfor (const x of ({} as It<string, number>)) x;\ninterface It<T, U> { [Symbol.iterator](): Iterator<T> }\ninterface It<U, T> { extra: U }\n",
			"export {};\ndeclare class N<T> { a: T }\ninterface N<T, U> { b: U }\ndeclare const n: N<1>;\nn.a; n.b;\ndeclare const n2: N<1, 2>;\nn2.a; n2.b;\ninterface D<T = string> { a: T }\ninterface D<T = string> { b: T }\ndeclare const d: D;\nd.a; d.b;\ninterface F<T, U = T> { a: U }\ninterface F<T, U = T> { b: U }\ndeclare const f: F<1>;\nf.a; f.b;\n",
			'class C<T extends unknown[]> { m!: [0, ...T]; f(): [...T, 0] { throw 0; } }\ninterface I<T extends unknown[]> { m: [0, ...T] }\ndeclare const c: C<[1, 2]>;\ndeclare const i: I<["a"]>;\ndeclare const s: C<string[]>;\nc.m; c.m[1]; c.m.length; c.f(); c.f()[2]; c.f().length; i.m; i.m[1]; i.m.length; s.m; s.m[1]; s.m.length;\nexport {};\n',
			"function f() {}\ndeclare const k: string;\nconst o: Record<string, number> = {};\no[k] = 1;\nf.name; f.valueOf;",
			"function f() {}\nnamespace f { export const valueOf = 1; export const other = 2 }\nfunction g() {}\nf.valueOf; f.other; f.name; f.hasOwnProperty; g.name; g.valueOf;",
			"function f() {}\nclass K {}\ninterface Object { valueOf(a: number): 2 }\nf.valueOf; K.valueOf; f.name; K.hasOwnProperty; f.toString;",
			"export {};\nfunction f() {}\nclass K {}\ndeclare global { interface Object { valueOf(a: number): 2 } }\nf.valueOf; K.valueOf; f.name; K.hasOwnProperty;",
		];

		const objects = typesOf(
			"interface Object { valueOf(a: number): 2 }\ndeclare function gf(a: string): void;\ndeclare namespace f { const name: 5 }",
		);

		for (const code of sources) {
			for (const globals of [[], [script], [objects]]) {
				assertParity(() => typesOf(code, { globals }));
				assertParity(() => typesOf(code, { globals, lib: false }));
			}
		}
	});

	test("inferTypes parity: every import of a module that ends in export =", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const ambient = typesOf(
			'declare module "fn" { function make(a: string): number; export = make; }\ndeclare module "cls" { class Thing { x: number; static s: string } export = Thing; }\ndeclare module "ns" { namespace N { const a: 1; function f(): 2; interface I { i: 3 } } export = N; }\ndeclare module "obj" { const o: { a: 1; default: 2 }; export = o; }\ndeclare module "named" { interface Shape { a: 1 } const o: Shape; export = o; }\ndeclare module "plain" { const p: { a: 1 }; export = p; }\ndeclare module "both" { const d: 1; export default d; }\ndeclare module "merged" { function m(): 1; namespace m { const extra: 2 } export = m; }',
		);
		const local = typesOf(
			"declare class Local { y: string } export = Local;",
		);
		const code =
			'import make from "fn"; import Thing from "cls"; import N from "ns"; import o from "obj"; import p from "plain"; import d from "both";\nimport * as sfn from "fn"; import * as scls from "cls"; import * as sns from "ns"; import * as sp from "plain"; import m from "merged";\nimport Local from "./local"; import * as sLocal from "./local"; import named from "named"; import { a as one } from "ns";\nmake("a"); new Thing().x; Thing.s; N.a; N.f(); o; p.a; d;\nsfn; scls; sns.a; sns.f(); sp.a; m(); m.extra; new Local().y; sLocal; named; one;\ndeclare const t: Thing; t.x; declare const i: N.I; i.i; declare const j: sns.I; j.i;';

		assertParity(() =>
			typesOf(code, {
				globals: [ambient],
				imports: { "./local": local },
			}),
		);
		assertParity(() => typesOf(code, { globals: [ambient] }));
		assertParity(() => typesOf(code, { imports: { "./local": local } }));
		assertParity(() => typesOf(code));
	});

	test("inferTypes parity: a function several buffers of a module declare", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const scripts = [
			'declare module "pkg" { function f(a: string): string; function k(a: number): 1; function k(a: string): 2; function h(): 1; const v: 1; function n(): 1; function lit(a: 1): 1; function c(): 1; export default function d(a: string): 1; }',
			'declare module "pkg" { function f(a: number): number; function k(a: boolean): 3; const v: 2; namespace n { const x: 1 } function lit(a: 2): 2; interface c { a: 1 } }',
			'declare module "pkg" { function f(a: boolean): boolean; export default function d(a: number): 2; }',
			'declare module "pkg" { function f(a: any): 1; function k(a: string): 1; function k(a: any): 2; const v: () => 1; function n(): 1; function c(): 1; /** @deprecated */ function h(a: number): 1; function lit(a: 1): 1; export default function d(a: number): 1; }\ndeclare module "pkg" { function f(a: string): 2; function k(a: number): 3; const v: (a: string) => 2; function n(a: string): 2; namespace n { const x: 1 } interface c { a: 1 } function h(a: string): 2; function lit(a: 2): 2; export default function d(a: string): 2; }\ndeclare module "pkg" { function f(a: number): 3; }',
			'declare module "pkg" { function f(a: number): 1; function k(a: number): 1; export { f }; }\ndeclare module "pkg" { function f(a: string): 2; function k(a: string): 2; export { f, k }; }',
		].map(code => typesOf(code));
		const augment = typesOf(
			'export {};\ndeclare module "pkg" { function f(a: symbol): symbol; function h(a: 1): 2; }',
		);
		const file = typesOf(
			"export declare function f(a: bigint): bigint;\nexport declare function h(): 1;",
		);
		const code =
			'import d, { f, k, h, v, n, lit, c } from "pkg";\nimport * as ns from "pkg";\nf; f(1); f("s"); f(true); k; k(1); k(true); h; h(); v; n; lit; lit(1); c; d; d(1); ns.f; ns.f(1);\nexport { f as again } from "pkg";';

		for (const options of [
			{ globals: [scripts[0], scripts[1]] },
			{ globals: [scripts[1], scripts[0]] },
			{ globals: scripts },
			{ globals: [scripts[0]] },
			{ globals: [scripts[0], augment] },
			{ globals: [scripts[0], scripts[2], augment] },
			{ globals: [augment], imports: { pkg: file } },
			{ globals: [augment] },
			{ globals: [scripts[3]] },
			{ globals: [scripts[3], scripts[0], augment] },
			{ globals: [scripts[4]] },
		]) {
			assertParity(() => typesOf(code, options));
			assertParity(() => typesOf(code, { ...options, lib: false }));
		}
	});

	test("inferTypes parity: a symbol a file imports and exports under another name", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(
				parsed,
				jskit.analyze(parsed, { sourceType: "module" }),
				options,
			);
		};
		const made = typesOf(
			'export const key = Symbol("k");\nexport interface I { [key]: 1; plain: 2 }',
		);
		const other = typesOf('export const key = Symbol("k");');
		const betweens = [
			'import { key, I } from "./made";\nexport { key as again, key as more, key as default, I };\nexport interface J { [key]: 1; x: 2 }\nexport const o = { [key]: 3 };',
			'import { key as k, I } from "./made";\nexport { k as again, I };',
			'import { key } from "./made";\nexport { key as again } from "./other";\nexport interface J { [key]: 1; x: 2 }',
			'export { key as again, I } from "./made";\nconst key = Symbol();\nexport interface J { [key]: 1; x: 2 }',
			'export { key as again, I } from "./made";',
			'export { key as again, key as more, I } from "./made";',
			'import { I } from "./made";\nexport { key as again } from "./made";\nexport { key as more } from "./made";\nexport interface J extends I { x: 2 }',
			'export { key, key as again, key as more, I } from "./made";',
			'import { I } from "./made";\nexport { key as again } from "./made";\nexport { key } from "./made";\nexport interface J extends I { x: 2 }',
			'export { key, key as again, I } from "./made";\nnamespace N { export const key = Symbol(); export interface L { [key]: 7 } }\nexport type L = N.L;',
			'export { key, I } from "./made";\nnamespace N { export const key = Symbol(); export interface L { [key]: 7 } }\nexport type L = N.L;',
			'export * from "./made";\nfunction f() { const key = Symbol(); interface L { [key]: 7 } return null as any as L; }\nexport const l = f();',
			'export { key, I } from "./made";\nexport { key as again } from "./other";',
			'export { key as again, key as more, I } from "./made";\nexport { key as third } from "./other";',
			'export { key as again, I } from "./made";\nexport { key } from "./other";',
			'export { key as again, I } from "./made";\nexport { key as more } from "./other";',
			'import { key } from "./made";\nimport { key as q } from "./other";\nexport { q as again };\nexport interface J { [key]: 1; x: 2 }',
			'import * as ns from "./made";\nimport { I } from "./made";\nexport interface J { [ns.key]: 1; x: 2 }\ndeclare const i: I; declare const n: ns.I; i[ns.key]; n[ns.key];\nexport const o = { [ns.key]: 3 };\nclass D { [ns.key] = 1 } new D()[ns.key];',
			'import * as ns from "./made";\nimport * as os from "./other";\nimport { I } from "./made";\ndeclare const i: I; i[ns.key]; i[os.key];',
			'import * as ns from "./made";\nimport { key, I } from "./made";\ndeclare const i: I; i[ns.key]; i[key];',
			'import * as ns from "./made";\nexport { key } from "./other";\nimport { I } from "./made";\ndeclare const i: I; i[ns.key];',
			'import * as ns from "./made";\nexport { key as again } from "./other";\nimport { I } from "./made";\ndeclare const i: I; i[ns.key];',
			'import * as ns from "./made";\nimport { I } from "./made";\nconst key = Symbol(); export interface J { [key]: 1; x: 2 }\ndeclare const i: I; i[ns.key]; i[key];',
		];
		const code =
			'import d, { again, more, I, J, o } from "./between";\ndeclare const i: I; declare const j: J; i[again]; i[more]; j[again]; j[d]; o[again]; again;';

		for (const text of betweens) {
			const inner = { imports: { "./made": made, "./other": other } };

			assertParity(() => typesOf(text, inner));

			const between = typesOf(text, inner);

			for (const options of [
				{ imports: { "./between": between } },
				{
					imports: { "./between": between, "<made>": made },
					sameFiles: { "./between": { "./made": "<made>" } },
				},
				{
					imports: {
						"./between": between,
						"<made>": made,
						"<other>": other,
					},
					sameFiles: {
						"./between": {
							"./made": "<made>",
							"./other": "<other>",
						},
					},
				},
			]) {
				assertParity(() => typesOf(code, options));
				assertParity(() => typesOf(code, { ...options, lib: false }));
			}
		}
	});

	test("inferTypes parity: a module imported whole by import = and exported", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(
				parsed,
				jskit.analyze(parsed, { sourceType: "module" }),
				options,
			);
		};
		const fars = [
			"export const f = 1;\nexport interface T { a: 1 }",
			"export interface T { a: 1 }",
			"interface V { a: 1 }\nexport = V;",
			"const v = { a: 1 };\nexport = v;",
		];
		const script = jskit.parse("declare const f: 1;");
		const others = [
			'import far = require("./far");\nexport { far };\nexport const own = 2;',
			'import far = require("./far");\nexport default far;\nexport { far as again };',
			'import type far = require("./far");\nexport { far };',
			'import type far = require("./far");\nexport default far;\nexport const own = 1;',
			'import type D from "./far";\nexport default D;\nexport const own = 1;',
			"namespace N { export const v = 1; export class C {} }\nimport type r = N;\nimport two = r;\nimport three = two;\nimport q = N;\nimport c = r.C;\nexport { two, three, q };\nexport default two;\nexport const own = 1;",
			'import type { V } from "./far";\nimport two = V;\nexport { two };\nexport const own = 1;',
			'import type * as B from "./far";\nexport default B;\nexport const own = 1;',
			"namespace N { export const v = 1 }\nimport type r = N;\nexport default r;\nexport const own = 1;",
			'import { type V } from "./far";\nexport const d = 1;\nexport { d as default };\nexport default V;',
			"namespace N { export class M {} export const v = 1; export namespace D { export const d = 1 } }\nimport type r = N.M; import type v = N.v; import type d = N.D; import type n = N; import q = N;\nexport { r, v, d, n as far, q };\nexport const own = 1;",
			"class C {}\nenum E { A }\nfunction f() {}\nimport type c = C; import type e = E; import type g = f;\nexport { c, e, g, c as far };\nexport const own = 1;",
			'import far = require("./far");\nexport type { far };\nexport const own = 2;',
			'import far = require("./gone");\nimport near = require("./far");\nexport { far, near };',
			'namespace N { export const a = 1; }\nimport al = N;\nimport far = require("./far");\nexport { al, far };',
			"namespace N { export const a = 1; }\nimport al = N;\nexport { al, al as again };\nexport const own = 1;",
			"namespace N { export class Only { m = 1 } export const v = 'a'; export function f(a: number): string { return ''; } export enum E { A, B } export interface I { q: 1 } class Hidden {} export interface X { q: 1 } export const X: { s: 2 } = null!; export namespace B { export class D<T> { constructor(public t: T) {} } } }\nimport only = N.Only;\nimport v = N.v;\nimport f = N.f;\nimport e = N.E;\nimport i = N.I;\nimport h = N.Hidden;\nimport x = N.X;\nimport d = N.B.D;\nclass C {}\nimport c = C;\nexport { only, v, f, e, x, d, d as again };\nexport const own = new only();",
			"namespace N { export class Only { m = 1 } export interface I { q: 1 } }\nimport only = N.Only;\nimport i = N.I;\nexport { only, i };",
			"namespace N { export class Only { m = 1 } }\nimport only = N.Only;\nexport default only;",
			"import al = N;\nexport { al };\nnamespace N { export interface I { a: 1 } }",
			"namespace N { export namespace M { export const v = 1; export namespace K { export type T = 1 } } namespace P { export const p = 1 } export class Q {} export namespace Q { export const q = 1 } }\nimport deep = N.M;\nimport deeper = N.M.K;\nimport hid = N.P;\nimport both = N.Q;\nimport val = N.M.v;\nexport { deep, deep as again, deeper, hid, both, val };\nexport const own = 1;",
			"declare namespace N { namespace M { namespace K { function f(): 1 } } }\nimport deep = N.M.K;\nexport { deep };",
			"namespace N { export const a = 1; }\nimport al = N;\nexport type { al };\nexport default al;",
			"function F(): 1 { return 1 }\nnamespace F { export const v = 2 }\nenum E { A }\nnamespace E { export const w = 3 }\nclass C { c = 4 }\nnamespace C { export type T = 6 }\nimport f = F;\nimport e = E;\nimport c = C;\nexport { f, e, c, c as again };\nexport import direct = C;",
			"class A { a = 1 }\nnamespace A { export namespace B { export const v = 1 } export class Only {} export interface I { i: 1 } export namespace I { export const iv = 2 } }\nimport ab = A.B;\nimport only = A.Only;\nimport i = A.I;\nexport { ab, only, i };",
			"namespace N { export class Q { q = 1 } export namespace Q { export namespace R { export const v = 3 } } }\nimport inner = N.Q.R;\nimport both = N.Q;\nexport { inner, both };",
			"namespace N { export const a = 1; export namespace M { export const b = 1 } }\nimport type al = N;\nimport two = al;\nimport deep = N.M;\nfunction F() {}\nnamespace F { export const x = 1 }\nimport fa = F;\nexport { al, two, deep, fa };",
		];
		const code =
			'import * as ns from "./other";\nimport d, { far } from "./other";\nns; ns.far; far; d;';

		for (const text of [...fars, null]) {
			const far =
				text === null
					? jskit.inferTypes(script, jskit.analyze(script))
					: typesOf(text);

			for (const other of others) {
				const inner = { imports: { "./far": far } };

				assertParity(() => typesOf(other, inner));
				assertParity(() =>
					typesOf(other, { imports: { "./far": null } }),
				);
				assertParity(() =>
					typesOf(code, {
						imports: { "./other": typesOf(other, inner) },
					}),
				);
			}
		}
	});

	test("inferTypes parity: what another file adds to an interface of a module", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const file = typesOf(
			"export interface Request { url: string; send(a: string): 1 }\nexport interface Box<T> { value: T }\nexport interface Base { b: 1 }\nexport interface Derived extends Base { d: 2 }\nexport class Kls { k: number; m(a: string): 1 }\nexport declare function make(): Request;\nexport interface Other<U> { o: U }",
		);
		const ambient = typesOf(
			'declare module "pkg" {\nexport interface Request { url: string; send(a: string): 1 }\nexport interface Box<T> { value: T }\nexport interface Base { b: 1 }\nexport interface Derived extends Base { d: 2 }\nexport class Kls { k: number; m(a: string): 1 }\nexport function make(): Request;\nexport interface Other<U> { o: U }\n}',
		);
		const augment = typesOf(
			'export {};\ndeclare module "pkg" { interface Request { user: string; send(a: number): 2 } interface Box<T> { more: T[] } interface Base { extra: 3 } interface Kls { added: 1; m(a: number): 2 } interface Other<T> { renamed: T } interface Fresh { f: 1 } }',
		);
		const script = typesOf(
			'declare module "pkg" { interface Request { fromScript: 4 } }',
		);
		const code =
			'import { Request, Box, Derived, Kls, make, Other, Fresh } from "pkg";\ndeclare const r: Request; declare const b: Box<string>; declare const d: Derived; declare const o: Other<number>; declare const f: Fresh;\nr.url; r.user; r.send("a"); r.send(1); b.value; b.more; d.d; d.b; d.extra; new Kls().k; new Kls().added; new Kls().m(1);\nmake().user; o.o; o.renamed; f.f; r; b;';

		for (const options of [
			{ globals: [augment], imports: { pkg: file } },
			{ globals: [augment, script], imports: { pkg: file } },
			{ globals: [ambient, augment] },
			{ globals: [augment, ambient, script] },
			{ imports: { pkg: file } },
			{ globals: [augment] },
		]) {
			assertParity(() => typesOf(code, options));
		}
	});

	test("inferTypes parity: a method another file's class and interface both write", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const others = [
			"export class Box { cm(): 1 { return 1; } own = 1; p = 'c' }\nexport interface Box { cm(a: string): 2; im(): 3; p: string }\n",
			"export interface Box { cm(a: string): 2; cm(a: number): 4 }\nexport class Box { cm(): 1 { return 1; } }\nexport interface Box { cm(a: boolean): 5 }\n",
			"export interface Box { im(): 3 }\nexport class Box { own = 1; static sm(): 1 { return 1; } pm(): 2 { return 2; } }\nexport interface Box { p?: string; readonly gm: 4 }\n",
			"class Base { bm(): 5 { return 5; } }\ninterface IB { im(): 3 }\nexport class Box extends Base { own = 1 }\nexport interface Box extends IB { p: string }\n",
			"export class Box { own = 1 }\nexport interface Box { [key: string]: unknown; p: string }\n",
			"export class Box { m(): 1 { return 1; } x = 1 }\nexport interface Box { m(a: string): 2; y: 2 }\n",
			"class Base { b = 0 }\nexport interface Box { n(): 5; y: 2; m(a: string): 2 }\nexport class Box extends Base { a = 0; m(): 1 { return 1; } n(q: number): 2 { return 2; } x = 1 }\n",
			"export class Box { p = 1; m(): 1 { return 1; } }\nexport interface Box { p: number; m(a: string): 2 }\n",
			"export interface Box { cm(a: string): 2 }\nexport class Box { cm(): 1 { return 1; } }\n",
			"export class Box { cm(): 1 { return 1; } }\nexport interface Box { cm(a: string): 2 }\nexport interface Box { cm(a: boolean): 5 }\n",
			"export class Box { cm(a: string): 1; cm(a: 'k'): 9; cm(a: string): 1 | 9 { return 1; } }\nexport interface Box { cm(a: 'lit'): 2; cm(a: number): 3 }\n",
			"export class Box { cm?(): 1; pm(): 1 { return 1; } gm(): 1 { return 1; } static sm(): 1 { return 1; } sm(): 7 { return 7; } }\nexport interface Box { cm(a: string): 2; pm: string; gm?(a: string): 2; sm(a: string): 8 }\n",
			"export class Box { cm<T>(a: T): T { return a; } am = 1 }\nexport interface Box { cm(a: string, b: number): 2; im<U>(u: U): U[] }\n",
			"export interface Box { cm(a: string): 2; im(): 3 }\nexport class Box { cm(a: string | number): 1 { return 1; } }\n",
			"export interface Box { cm(a: string): 2 }\nexport class Box { cm(a: string | number): 1 { return 1; } }\nexport interface Box { cm(a: string | boolean): 5 }\n",
			"export interface Box { cm(a: string): 2 }\nexport class Box { cm(a: string | number): 1 { return 1; } }\nexport interface Box { im(): 3 }\n",
			"export interface Box { cm(a: string): 2 }\nexport interface Box { cm(a: string | boolean): 5 }\nexport class Box { cm(a: string | number): 1 { return 1; } }\n",
			"export interface Box { cm(a: 'x'): 1 }\nexport class Box { cm(a: string): 2 { return 2; } }\n",
			"export interface Box { cm<T>(a: T): T }\nexport class Box { cm(): 1 { return 1; } }\n",
			"class Base { cm(a: boolean): 0 { return 0; } bm(): 5 { return 5; } }\nexport class Box extends Base { cm(): 1 { return 1; } }\nexport interface Box { cm(a: string): 2 }\nexport class Sub extends Box {}\n",
		];
		const code =
			'import { Box } from "./other";\ndeclare const b: Box;\nb.cm; b.cm(); b.cm("x"); b.cm(1); b.cm(true); b.im(); b.own; b.p; b.pm; b.gm; b.sm; b.sm("x"); Box.sm(); b.bm(); new Box().cm("x"); b;';
		const script = typesOf(
			"declare class G { gm(): 1; own: 1 }\ninterface G { gm(a: string): 2; im(): 3 }",
		);

		for (const other of others) {
			assertParity(() =>
				typesOf(code, { imports: { "./other": typesOf(other) } }),
			);
		}

		assertParity(() =>
			typesOf('declare const g: G; g.gm; g.gm(); g.gm("x"); g.im(); g;', {
				globals: [script],
			}),
		);
	});

	test("inferTypes parity: a function several scripts declare", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const one = typesOf(
			'declare function f(a: string): string;\ndeclare function g(a: string): 1;\ndeclare function g(a: boolean): 2;\ndeclare function h(): void; declare const k: number;\ndeclare function v(a: string): string;\ndeclare function wide(a: string | number): "first";\ndeclare function lit(a: "x"): 1;\ninterface I { m(a: string): 1; n(a: string | number): "one"; p: 1; q(a: "k"): 1 }\ninterface G<T> { m(a: T): T }\ninterface Array<T> { concat(x: boolean): "mine"; indexOf(x: string, y: string, z: string): "three" }\ndeclare class K { m(a: string): 1 }',
		);
		const two = typesOf(
			'declare function f(a: number): number;\ndeclare function g(a: number): 3;\ninterface h { x: 1 }\ndeclare function k(): void;\ndeclare namespace v { const x: 1 }\ndeclare function wide(a: number): "second";\ndeclare function lit(a: string): 2;\ninterface I { m(a: number): 2; n(a: number): "two"; p: 2; q(a: string): 2 }\ninterface G<T> { m(a: T, b: T): T[] }\ninterface K { m(a: number): 2 }',
		);
		const using =
			'f(1); f("a"); f; g(1); g(true); g("s"); h(); k; v("a"); f(null as any); wide(1); wide("s"); lit("x"); lit;\ndeclare const i: I; i.m(1); i.m("s"); i.n(1); i.n("s"); i.p; i.q("k");\ndeclare const gg: G<string>; gg.m("a"); gg.m("a", "b"); [1].concat(true); [1].concat; [1].indexOf("a", "b", "c"); [1].indexOf(1);\nnew K().m(1);';

		for (const globals of [[one, two], [two, one], [one], [two]]) {
			assertParity(() => typesOf(using, { globals }));
			assertParity(() => typesOf(using, { globals, lib: false }));
		}
	});

	test("inferTypes parity: what a script adds to the standard library", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const adding = typesOf(
			'interface Array<T> { added: T; last(): T | undefined; concat(x: 1): 1; twice: 1 }\ninterface ReadonlyArray<T> { r: T }\ninterface String { shout(): string }\ninterface Number { n: 5 }\ninterface Math { extra: 2 }\ninterface JSON { more: 3 }\ninterface Map<K, V> { first: V; pair(): [K, V] }\ninterface Promise<T> { done: T }\ninterface TypeError { name: "TypeError"; code: 1 }\ninterface Set<Item> { renamed: Item }\ninterface RegExp { /** @deprecated */ old: 1 }',
		);
		const module = typesOf(
			"export {};\ndeclare global { interface Array<T> { twice: 2; viaModule: T[] } interface Date { stamp(): number } }",
		);
		const using =
			'declare const a: Array<number>; declare const s: string; declare const ro: readonly string[];\ndeclare const p: Promise<string>; declare const e: TypeError; declare const set: Set<number>;\nclass List extends Array<string> {}\na.added; [1].added; a.last(); ro.r; "x".shout(); s.shout(); (1).n; Math.extra; JSON.more;\nnew Map<string, number>().first; new Map<string, number>().pair(); p.done; new List().added;\ne.name; e.code; e.message; a.viaModule; new Date().stamp();\na.length; a.includes; s.length; Math.PI;\na.concat; a.twice; set.renamed; /x/.old;';

		for (const globals of [
			[adding, module],
			[module, adding],
			[adding],
			[module],
		]) {
			assertParity(() => typesOf(using, { globals }));
			assertParity(() => typesOf(using, { globals, lib: false }));
		}

		assertParity(() => typesOf(using));
	});

	test("inferTypes parity: a read under a well-known symbol", () => {
		const sources = [
			"declare const t: [1, 2]; declare const e: readonly [string]; declare const o: [a: 1, b?: 2]; declare const r: [1, ...string[]]; declare const n: []; declare const g: [1, [2]];\nt[Symbol.iterator]; e[Symbol.iterator]; o[Symbol.iterator]; r[Symbol.iterator]; n[Symbol.iterator]; g[Symbol.iterator]; t[Symbol.unscopables]; t[Symbol.asyncIterator]; t[Symbol.iterator]();",
			"function f<T extends [1, 2]>(x: T) { x[Symbol.iterator]; } declare const u: [1] | string[]; u[Symbol.iterator]; type P = [x: number, y: number]; declare const p: P; p[Symbol.iterator]; const c = [1, 'a'] as const; c[Symbol.iterator];",
			"interface A { [Symbol.iterator](): Iterator<1>; a: 1 } interface B { b: 2 } interface C { [Symbol.iterator](): Iterator<2> }\ndeclare const ab: A & B; declare const ac: A & C; declare const bb: B & { c: 3 }; declare const sa: string[] & B; declare const sb: string & B; declare const ma: Map<string, 1> & A;\nab[Symbol.iterator]; ac[Symbol.iterator]; bb[Symbol.iterator]; sa[Symbol.iterator]; sb[Symbol.iterator]; ma[Symbol.iterator];",
			'enum E { A, B } declare const e: E; enum S { A = "a" } declare const s: S; enum M { A, B = "b" } declare const m: M; declare const ea: E.A; declare const sa: S.A;\ne[Symbol.iterator]; s[Symbol.iterator]; E[Symbol.iterator]; m[Symbol.iterator]; ea[Symbol.iterator]; sa[Symbol.iterator]; s[Symbol.toPrimitive]; e[Symbol.toPrimitive];',
			"const o = { [Symbol.iterator]() { return [1][Symbol.iterator](); }, a: 1, [Symbol.toStringTag]: 'x', get [Symbol.toPrimitive]() { return 1; } };\no[Symbol.iterator]; o[Symbol.toStringTag]; o[Symbol.toPrimitive]; o[Symbol.asyncIterator]; const p = { ...o }; p[Symbol.iterator]; const q = { [Symbol.iterator]: 1 as const, [Symbol.iterator]: 2 as const }; q[Symbol.iterator];",
			"class Made { static [Symbol.hasInstance](x: unknown): boolean { return true; } static readonly [Symbol.toStringTag] = 'm'; [Symbol.iterator](): Iterator<1> { return null!; } }\nMade[Symbol.hasInstance]; Made[Symbol.toStringTag]; Made[Symbol.iterator]; new Made()[Symbol.iterator]; class Sub extends Made {} Sub[Symbol.hasInstance];",
			"type R = Record<string, 1>; declare const r: R; r[Symbol.iterator]; type Pk = Pick<Map<string, 1>, 'size'>; declare const pk: Pk; pk[Symbol.iterator]; declare const ro: Readonly<string[]>; ro[Symbol.iterator]; declare const pa: Partial<Map<string, 1>>; pa[Symbol.iterator];",
			'const q = { [Symbol.iterator]: 1 as const, [Symbol.iterator]: 2 as const }; const c = { [Symbol.toStringTag]: "x", [Symbol.match]: [1] } as const;\nconst acc = { get [Symbol.toStringTag]() { return "g"; }, set [Symbol.toStringTag](value: string) {} }; const sg = { set [Symbol.toStringTag](value: string) {}, get [Symbol.toStringTag]() { return "g"; } }; const so = { set [Symbol.toStringTag](value: number) {} };\nc[Symbol.toStringTag]; c[Symbol.match]; acc[Symbol.toStringTag]; sg[Symbol.toStringTag]; so[Symbol.toStringTag]; c; acc; q;',
			"const m = { [Symbol.iterator]: function* () { yield 1; }, async *[Symbol.asyncIterator]() { yield 's'; }, [Symbol.toPrimitive]: (hint: string) => 1, n: null, [Symbol.species]: null, [Symbol.match]: undefined };\nm[Symbol.iterator]; m[Symbol.asyncIterator]; m[Symbol.toPrimitive]; m[Symbol.species]; m[Symbol.match]; for (const x of m) { x; } m;",
		];

		for (const code of sources) {
			const parsed = jskit.parse(code);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.inferTypes(parsed, scope));
			assertParity(() => jskit.inferTypes(parsed, scope, { lib: false }));
		}
	});

	test("inferTypes parity: a member under a symbol the file made", () => {
		const sources = [
			'declare const key: unique symbol; const made = Symbol("m"); const viaFor = Symbol.for("f");\ninterface I { [key]: 1; a: 2; [made](): void } type L = { [key]: string; readonly [made]?: number }; class C { [key] = 1; [made]() { return "x"; } x = 1; static [viaFor] = 2 }\ndeclare const i: I; declare const l: L; declare const c: C; const o = { [key]: 1, [made]: "s", a: true, [viaFor]() { return 1; } };\ni[key]; i[made]; l[key]; l[made]; c[key]; c[made]; o[key]; o[made]; o[viaFor]; i[viaFor]; C[viaFor]; i; l; c; o;',
			'declare const key: unique symbol; interface I { [key]: 1 } declare const i: I;\nfunction f(key: string) { return i[key as never]; } function g() { const key = Symbol(); const o = { [key]: 2 }; return o[key]; } function h() { const key = "a"; type T = { [key]: 3 }; const t: T = null!; return t[key]; }\ni[key]; f; g; h;',
			'declare const key: unique symbol; declare const other: unique symbol; interface S { [k: symbol]: number; [key]: "m" } declare const s: S; interface Only { [k: symbol]: number } declare const only: Only;\ns[key]; s[other]; only[key]; const copy = key; s[copy]; let loose = Symbol(); only[loose];',
			'declare const key: unique symbol; interface Base { [key]: 1 } interface Sub extends Base { s: 2 } class K { [key] = "k" } class D extends K {} interface G<T> { [key]: T }\ndeclare const sub: Sub; declare const d: D; declare const g: G<boolean>; declare const u: Base | K; declare const n: Base & { z: 1 };\nsub[key]; d[key]; g[key]; u[key]; n[key]; function f<T extends Base>(x: T) { return x[key]; } f;',
			"const made = Symbol(); const o = { [made]: 1 }; o[made] = 2; o[made]++; const { [made]: got } = o; got; delete (o as any)[made]; made in o; o;",
			'declare const key: unique symbol; interface Base { [key]: 1; a: 2; [Symbol.toStringTag]: "t" } declare const b: Base; const o = { [key]: 1 };\nfunction f1(x: Base) { return x[key]; } function f2(x: Base) { return x.a; } function f3(x: Base) { return x[Symbol.toStringTag]; } function f4<T extends Base>(x: T) { return x.a; } function f5() { return o[key]; }\nconst v1 = b[key]; let v2 = b[key]; let v3 = b.a; let v4 = b[Symbol.toStringTag]; const arrow = () => b[key];\nf1; f2; f3; f4; f5; v1; v2; v3; v4; arrow;',
			'declare const key: unique symbol; const base = { [key]: 1, a: 2, [Symbol.toStringTag]: 1 };\nconst before = { ...base, [key]: "x", [Symbol.toStringTag]: "t" }; const after = { [key]: "x", [Symbol.toStringTag]: "t", ...base }; const both = { [key]: true, ...base, [key]: null };\nbefore[key]; before[Symbol.toStringTag]; after[key]; after[Symbol.toStringTag]; both[key]; before; after; both;',
			"namespace N { export const key = Symbol(); export const typed: unique symbol = Symbol(); const hid = Symbol(); export let loose = Symbol(); export namespace In { export const deep = Symbol(); } }\ninterface M { [N.key]: 3; [N.typed]: 4; x: 1 }\nclass C { [N.key] = 'c'; static [N.key] = 5 }\nconst o = { [N.key]: true };\ndeclare const m: M;\nm[N.key]; m[N.typed]; new C()[N.key]; C[N.key]; o[N.key]; m; o;\nfunction f(a: M) { return a[N.key]; }\nf(m);\nconst { [N.key]: took } = m; took;\nexport {};",
			"namespace N { export const key = Symbol(); }\nnamespace P { export const key = Symbol(); }\nconst top = Symbol();\nnamespace Q { export const top = Symbol(); }\ninterface M { [N.key]: 3; [P.key]: 4; [top]: 5; [Q.top]: 6 }\ndeclare const m: M;\nm[N.key]; m[P.key]; m[top]; m[Q.top];\nexport {};",
			"namespace N { export const key = Symbol(); }\nnamespace N { export const other = Symbol(); export interface I { [key]: 1; [other]: 2 } }\ninterface M { [N.key]: 3; [N.other]: 4 }\ndeclare const m: M; declare const i: N.I;\nm[N.key]; m[N.other]; i[N.key]; i[N.other];\nnamespace N { export function g(a: M) { return a[key]; } }\nN.g(m);\nexport {};",
			"declare namespace D { const key: unique symbol; export const k2: unique symbol; }\ninterface M { [D.key]: 3; [D.k2]: 4 }\ndeclare const m: M;\nm[D.key]; m[D.k2];\nenum E { a }\nnamespace Symbol2 { export const iterator = Symbol(); }\ninterface Z { [Symbol2.iterator]: 1; [Symbol.iterator]: 2 }\ndeclare const z: Z; z[Symbol2.iterator]; z[Symbol.iterator];\nexport {};",
		];

		for (const code of sources) {
			const parsed = jskit.parse(code);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.inferTypes(parsed, scope));
			assertParity(() => jskit.inferTypes(parsed, scope, { lib: false }));
		}
	});

	test("inferTypes parity: a symbol read off a class that extends a library class", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const added = typesOf(
			"interface ErrorConstructor { [Symbol.hasInstance]: 1 } interface SetConstructor { extra: 1 }",
		);
		const sources = [
			"class Arr extends Array<number> {} class P extends Promise<number> {} class M extends Map<string, number> {} class S extends Set<number> {} class R extends RegExp {} class G<T> extends Array<T> {} class AB extends ArrayBuffer {}\nArr[Symbol.species]; P[Symbol.species]; M[Symbol.species]; S[Symbol.species]; R[Symbol.species]; G[Symbol.species]; AB[Symbol.species]; Arr[Symbol.hasInstance]; G[Symbol.hasInstance];",
			"class Sub extends Error {} class Deep extends Sub {} class E2 extends TypeError {} class D extends Date {} class O extends Object {} class F extends Function {} class U8 extends Uint8Array {} class St extends String {} class WM extends WeakMap<object, 1> {}\nSub[Symbol.hasInstance]; Deep[Symbol.hasInstance]; E2[Symbol.hasInstance]; D[Symbol.hasInstance]; D[Symbol.species]; O[Symbol.hasInstance]; F[Symbol.hasInstance]; U8[Symbol.species]; U8[Symbol.hasInstance]; St[Symbol.iterator]; WM[Symbol.species];",
			"class Own extends Array<number> { static [Symbol.hasInstance](v: unknown) { return true; } } class Under extends Own {} class Sp extends Array<number> { static get [Symbol.species]() { return Array; } } const made = Symbol(); class K extends Map<1, 2> { static [made] = 1 }\nOwn[Symbol.hasInstance]; Own[Symbol.species]; Under[Symbol.hasInstance]; Under[Symbol.species]; Sp[Symbol.species]; K[made]; K[Symbol.species]; Own[made];",
			"interface ErrorConstructor { [Symbol.hasInstance]: 1 } interface Function { [Symbol.species]: 2 } class Sub extends Error {} class A extends Date {}\nSub[Symbol.hasInstance]; A[Symbol.species]; A[Symbol.hasInstance];",
			"export {};\nclass Error { static [Symbol.hasInstance] = 1 as const } class Sub extends Error {} declare const Map: { new (): { a: 1 } }; class M extends Map {} declare const Promise: { new (): Promise<1>; [Symbol.species]: 7 }; class P extends Promise {}\nSub[Symbol.hasInstance]; M[Symbol.species]; M[Symbol.hasInstance]; P[Symbol.species];",
		];

		for (const code of sources) {
			for (const options of [
				undefined,
				{ lib: false },
				{ globals: [added] },
			]) {
				assertParity(() => typesOf(code, options));
			}
		}
	});

	test("inferTypes parity: a symbol reached by two imports", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const made = typesOf(
			'export const key = Symbol("k"); export const a = Symbol("a"); export const b = Symbol("b"); export const other = "x";\nexport interface I { [key]: 1; plain: 2; [a]: 3; [b]: 4; x: 5 } export class C { [key] = 1 as const } export const o = { [key]: 2 as const };',
		);
		const first = typesOf(
			'export { key as theirs, b as a, a as b, other as not } from "../lib/made"; export { key } from "../lib/made";',
			{ imports: { "../lib/made": made } },
		);
		const second = typesOf(
			'export { theirs as far, I } from "./first"; export * from "./first";',
			{ imports: { "./first": first } },
		);
		const twin = typesOf('export const key = Symbol("t");');
		const sources = [
			'import { theirs, key as again, a, b, not } from "./first"; import { I, C, o, key } from "./made";\ndeclare const i: I; i[theirs]; i[again]; i[key]; i[a]; i[b]; i[not]; new C()[theirs]; o[theirs]; i; interface M { [theirs]: 4 } declare const m: M; m[key]; m; export { theirs, M };',
			'import { far, theirs } from "./second"; import { I } from "./made"; import "./first";\ndeclare const i: I; i[far]; i[theirs]; i;',
			'import { far } from "./second"; import { theirs } from "./first"; import { I } from "./made";\ndeclare const i: I; i[far]; i[theirs]; i;',
			'import { far, I as J } from "./second"; import { I } from "./made";\ndeclare const i: I; declare const j: J; i[far]; j[far]; j;',
			'import { theirs } from "./first"; import { key as mine } from "./twin"; import { I } from "./made";\ndeclare const i: I; i[theirs]; i[mine]; const key = Symbol(); i[key];',
			'import { theirs } from "./first"; import { I } from "./made";\nconst key = Symbol(); declare const i: I; i[theirs]; i;',
			'export { theirs, key } from "./first"; export { I } from "./made"; import { theirs as t } from "./first"; import { I } from "./made"; declare const i: I; i[t];',
		];
		const imports = {
			"./first": first,
			"./second": second,
			"./made": made,
			"./twin": twin,
		};

		for (const code of sources) {
			for (const sameFiles of [
				undefined,
				{},
				{ "./first": { "../lib/made": "./made" } },
				{
					"./first": { "../lib/made": "./made" },
					"./second": { "./first": "./first" },
				},
				{ "./second": { "./first": "./first" } },
				{ "./first": { "../lib/made": "./twin" } },
				{ "./first": { "../lib/made": "./gone" }, "./gone": {} },
				{ "./second": { "./first": "./second" } },
			]) {
				for (const lib of [undefined, false]) {
					assertParity(() =>
						typesOf(code, { lib, imports, sameFiles }),
					);
				}
			}
		}
	});

	test("inferTypes parity: a symbol its file exports under another name", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const keys = typesOf(
			"const key = Symbol(); const other: unique symbol = Symbol(); const inner = Symbol(); let loose = Symbol();\nexport { key as pub, key as too, other as key, loose as free }; export default inner;\nexport interface I { [key]: 1; [other]: 2; [inner]: 3; plain: 4 } export const o = { [key]: 5 }; export class C { static [other] = 6; [inner] = 7 }",
		);
		const more = typesOf(
			"const key = Symbol();\nexport { key as theirs }; export interface J { [key]: 8 }",
		);
		const ambient = typesOf(
			'declare module "pkg" { const key: unique symbol; export { key as pub }; export default key; export interface I { [key]: 1 } }',
		);
		const mid = typesOf(
			'import { pub } from "./keys"; export { pub }; export interface M { [pub]: 9 } export * from "./keys"; export { pub as again, default as inner } from "./keys";',
			{ imports: { "./keys": keys } },
		);
		const sources = [
			'import d, { pub, too, key, free, I, o, C } from "./keys";\ndeclare const i: I; i[pub]; i[too]; i[key]; i[d]; i[free]; o[pub]; C[key]; new C()[d]; i; pub; d; interface L { [pub]: 1; [d]: 2 } declare const l: L; l[too]; l; export { pub, d as default };',
			'import { pub, I } from "./keys"; import { theirs, J } from "./more";\ndeclare const i: I; declare const j: J; i[pub]; j[theirs]; i[theirs];',
			'import { pub, I } from "./keys";\nconst key = Symbol(); declare const i: I; i[pub]; i;',
			'import { pub, again, inner, M } from "./mid"; import { I } from "./keys";\ndeclare const i: I; declare const m: M; i[pub]; i[again]; i[inner]; m[pub]; m;',
			'import d, { pub, I } from "pkg";\ndeclare const i: I; i[pub]; i[d]; i;',
			'import * as ns from "./keys";\ndeclare const i: ns.I; i[ns.pub]; i[ns.default];',
		];
		const imports = { "./keys": keys, "./more": more, "./mid": mid };

		for (const code of sources) {
			for (const sameFiles of [
				undefined,
				{ "./mid": { "./keys": "./keys" } },
				{ "./mid": { "./keys": "./more" } },
			]) {
				for (const lib of [undefined, false]) {
					assertParity(() =>
						typesOf(code, {
							lib,
							imports,
							sameFiles,
							globals: [ambient],
						}),
					);
				}
			}
		}

		for (const buffer of [keys, more, ambient, mid]) {
			assert.ok(buffer.byteLength > 0);
		}
	});

	test("inferTypes parity: a member under a symbol another file made", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const keys =
			'export const theirs: unique symbol = Symbol(); export const made = Symbol("m"); const inner = Symbol(); export { inner as outer, inner }; export let loose = Symbol();';
		const other = typesOf(
			`${keys}\nexport interface I { [theirs]: 1; plain: 2; [made]: 3; [k: symbol]: 1 | 2 | 3 } export type T = { [theirs]: 1; a: 2 };\nexport class C { [theirs] = "x"; static [theirs] = 5; m() {} } export interface G<V> { [theirs]?: V; g: V } export interface In { [inner]: 1 }`,
		);
		const between = typesOf(
			'import { theirs } from "./other"; export { theirs, I } from "./other"; export { theirs as again }; export interface J { [theirs]: 7; q: 1 }',
			{ imports: { "./other": other } },
		);
		const twin = typesOf(
			"export const theirs: unique symbol = Symbol(); export interface I { [theirs]: 1 }",
		);
		const pure = typesOf(
			'export { theirs, I, T, C, made as renamed } from "./other"; export { theirs as again } from "./other"; export interface K { q: 1 }',
			{ imports: { "./other": other } },
		);
		const star = typesOf(
			'export * from "./other"; export * from "./twin"; export const made = "s";',
			{ imports: { "./other": other, "./twin": twin } },
		);
		const outer = typesOf('export * from "./pure";', {
			imports: { "./pure": pure },
		});
		const sources = [
			'import { theirs, renamed, again, I, T, C } from "./pure";\ndeclare const i: I; declare const t: T; i[theirs]; i[renamed]; i[again]; t[theirs]; new C()[theirs]; C[theirs]; class D extends C {} new D()[theirs]; i; t; interface J extends I { [theirs]: 1 } declare const j: J; j[theirs]; j; export { theirs, J };',
			'import { theirs, made, I, T } from "./star";\ndeclare const i: I; declare const t: T; i[theirs]; i[made]; t[theirs]; i; t;',
			'import { theirs, I, T } from "./outer"; import { theirs as direct } from "./other";\ndeclare const i: I; declare const t: T; i[theirs]; i[direct]; t[theirs]; i;',
			'import { theirs as mine, T } from "./other";\ndeclare const t: T; t[mine]; t[Symbol.iterator]; const theirs = Symbol(); t[theirs];',
			'export { theirs, I } from "./other"; export * from "./twin"; import { T } from "./other"; declare const t: T; t; export interface Q extends T { q: 1 }',
			'export * from "./other"; const theirs = Symbol(); export interface Q { [theirs]: 1 } import { I } from "./other"; declare const i: I; i;',
			'import { theirs, made, I, T, C, G } from "./other";\ndeclare const i: I; declare const t: T; declare const g: G<string>; class D extends C {} interface J extends I { z: 1 } declare const j: J; const o = { [theirs]: 5, q: 1 }; type L = { [theirs]: "l"; [made]: 2 }; declare const l: L;\ni[theirs]; i[made]; i.plain; t[theirs]; new C()[theirs]; C[theirs]; new D()[theirs]; g[theirs]; j[theirs]; o[theirs]; l[theirs]; l[made]; i; t; new C(); new D(); g; j; o; l; theirs; const copy = theirs; copy; i[copy];',
			'import { theirs as t, outer, inner, loose, I, In } from "./other";\ndeclare const i: I; declare const n: In; i[t]; n[outer]; n[inner]; i[loose]; i; n; t; outer; inner;',
			'import { theirs, I } from "./other";\nfunction f() { const theirs = Symbol(); return { [theirs]: 1 }; } declare const i: I; i[theirs]; i; f();',
			'import { theirs as t, made as m, I, C, T } from "./other";\ndeclare const i: I; interface J { [t]: 2; j: 1 } declare const j: J; interface E extends I { e: 1 } declare const e: E; const o = { [t]: 3 }; class K { [t] = 4; static [t] = "s" } declare const tt: T;\ni[t]; i[m]; j[t]; e[t]; o[t]; new C()[t]; C[t]; new K()[t]; K[t]; tt[t]; i; j; e; o; new K(); t; export { t as again };',
			'import { theirs as t, I } from "./other";\nconst theirs = Symbol(); declare const i: I; i[t]; interface J { [t]: 2; [theirs]: 3 } declare const j: J; j[t]; j[theirs]; j;',
			'import { theirs as t, theirs, I } from "./other";\ndeclare const i: I; i[t]; i[theirs]; interface J { [t]: 2 } declare const j: J; j[theirs]; j;',
			'import { theirs as a, I } from "./other"; import { theirs as b } from "./twin";\ndeclare const i: I; i[a]; i[b]; interface J { [a]: 1; [b]: 2 } declare const j: J; j[a]; j;',
			'import { outer as t, In } from "./other";\ndeclare const n: In; n[t]; n; interface J { [t]: 2 } declare const j: J; j[t]; j;',
			'import { theirs, again, I, J } from "./mid";\ndeclare const i: I; declare const j: J; i[theirs]; j[theirs]; j[again]; i; j;',
			'import { theirs } from "./other"; import { I, J } from "./mid";\ndeclare const i: I; declare const j: J; i[theirs]; j[theirs]; i; j;',
			'import { theirs } from "./twin"; import { I } from "./other";\ndeclare const i: I; i[theirs]; i; interface Mine { [theirs]: "m" } declare const m: Mine; m[theirs]; m;',
			'import { theirs, I } from "./other"; export { theirs }; export interface K extends I { [theirs]: 1 } export const own: unique symbol = Symbol(); export type O = { [own]: 1 };',
		];

		for (const code of sources) {
			for (const lib of [undefined, false]) {
				assertParity(() =>
					typesOf(code, {
						lib,
						imports: {
							"./other": other,
							"./mid": between,
							"./twin": twin,
							"./pure": pure,
							"./star": star,
							"./outer": outer,
						},
					}),
				);
			}
		}

		// A member under a symbol that is the first string of a file.
		for (const code of [
			"declare const k: unique symbol;\ntype T = { [k]: 1; a: 2 };\ndeclare const t: T; t; t[k];",
			"interface I { [Symbol.iterator]: 1; a: 2 } declare const i: I; i; i[Symbol.iterator];",
			"declare const k: unique symbol; declare const t: { [k]: 1 }; t;",
		]) {
			assertParity(() => typesOf(code));
			assertParity(() => typesOf(code, { lib: false }));
		}
	});

	test("inferTypes parity: a symbol's static members, fields, and index signatures", () => {
		const sources = [
			"class Arr extends Array<number> { own = 1; static mine = 2; static of(): 1 { return 1; } } class P extends Promise<number> {} class D extends Date {} class O extends Object {} class U extends Uint8Array {} class R extends RegExp {} class M extends Map<string, number> {} class A extends Array<string> { static a = 1 } class B extends A { static b = 2 } class E extends Error {} class Plain {} class Sub extends Plain {}\nArr.from; Arr.isArray; Arr.of; Arr.mine; Arr.name; Arr.prototype; Arr.length; Arr.from([1]); Arr.isArray(1); Arr.of(); P.resolve; P.all; P.resolve(1); D.now; D.now(); D.parse; D.UTC; O.keys; O.keys({}); U.from; U.BYTES_PER_ELEMENT; U.of; R.lastMatch; R.prototype; M.groupBy; M.prototype; B.from; B.a; B.b; B.of; E.captureStackTrace; E.prototype; E.name; Plain.name; Sub.prototype; Arr.nothing;",
			'declare const key: unique symbol; const made = Symbol("m");\nclass K { k1 = 1; km() {} k2 = 2; [key] = 3 } declare const k: K;\nclass M { a = 1; [key]() {} get [made]() { return 1; } [Symbol.iterator] = 1; static [Symbol.species] = 2 } declare const m: M;\nclass P { private [key] = 1; protected [made] = 2; pub = 3; accessor [Symbol.toStringTag] = "x" } declare const p: P;\nclass B { [key] = 1; b = 1 } class D extends B { [made] = 2; [key] = 3; d = 1 } declare const d: D;\nclass O { [key]?: number; readonly [made] = 1; declare [Symbol.iterator]: number } declare const o: O;\nclass S { set [key](v: number) {} get [key]() { return 1; } s = 1 } declare const s: S;\nconst s7 = { q: 1, ...k, r: 2 }; const sm = { ...m }; const sp = { ...p, [key]: 5 }; const sd = { z: 1, ...d }; const so = { ...o }; const ss = { ...s }; const sn = { ...new K(), k1: 2 };\ns7; sm; sp; sd; so; ss; sn;',
			"class Q { accessor a = 1; b = 2; static accessor c = 3; declare d: number; e?: string } declare const q: Q; const sq = { ...q }; sq;",
			"declare const key: unique symbol; declare const loose: symbol; class P { private [key] = 1; pub = 3 } declare const p: P; class Open { [loose] = 1; o = 2 } declare const opened: Open; class Q { accessor a = 1; b = 2; get g() { return 1; } } class Q2 extends Q { accessor z = 1; y = 2 } declare const q2: Q2; abstract class Ab { abstract accessor aa: number; abstract f: number } declare const ab: Ab;\nconst sp = { ...p }; const so = { ...opened }; const s2 = { ...q2 }; const sa = { ...ab }; sp; so; s2; sa; q2; ab;",
			"class Plain {} class Sub extends Plain { static [Symbol.iterator]() { return 1; } } class Deep extends Sub {} function f() {} const arrow = () => 1; declare const ctor: typeof Plain; declare const fn: Function; declare const callable: { (): void }; declare const newable: new () => Plain; class Mixed extends (Plain as any) {} class Arr extends Array<number> {} class Own { static [Symbol.hasInstance](v: unknown) { return true; } } class OwnSub extends Own {} const expr = class {}; abstract class Abs {} class Stat { static [Symbol.metadata]: null } enum E { A } namespace Plain2 {} class Merged {} namespace Merged { export const x = 1 } interface Stat2 {} \nPlain[Symbol.hasInstance]; Sub[Symbol.hasInstance]; Deep[Symbol.hasInstance]; Deep[Symbol.iterator]; f[Symbol.hasInstance]; arrow[Symbol.hasInstance]; ctor[Symbol.hasInstance]; fn[Symbol.hasInstance]; callable[Symbol.hasInstance]; newable[Symbol.hasInstance]; Mixed[Symbol.hasInstance]; Arr[Symbol.hasInstance]; Own[Symbol.hasInstance]; OwnSub[Symbol.hasInstance]; expr[Symbol.hasInstance]; Abs[Symbol.hasInstance]; Plain[Symbol.metadata]; Stat[Symbol.metadata]; Plain[Symbol.iterator]; E[Symbol.hasInstance]; Merged[Symbol.hasInstance]; Arr[Symbol.species]; Plain[Symbol.species]; f[Symbol.metadata]; Plain[Symbol.toStringTag];",
			'declare const fn: Function; declare const unknownKey: symbol; declare function mixin<T>(b: T): T; const alias = Symbol.hasInstance; class Open { static [unknownKey] = 1 } class Alias { static [alias](v: unknown) { return false; } } class Str { static ["a"] = 1; static b = 2 } class Base {} class ViaMixin extends mixin(Base) {} class Gen<T> { v!: T } class GenSub extends Gen<string> {} class WithIface {} interface WithIface extends Other {} interface Other { o: 1 } class Impl implements Other { o = 1 as const } const made = Symbol(); class Made { static [made] = 1 } function outer() { class Inner {} return Inner[Symbol.hasInstance]; } class Self { static check() { return this[Symbol.hasInstance]; } m() { return Self[Symbol.metadata]; } } declare class Decl { } declare const inst: Base;\nfn[Symbol.metadata]; Open[Symbol.hasInstance]; Alias[Symbol.hasInstance]; Str[Symbol.hasInstance]; ViaMixin[Symbol.hasInstance]; Gen[Symbol.hasInstance]; GenSub[Symbol.hasInstance]; WithIface[Symbol.hasInstance]; Impl[Symbol.hasInstance]; Made[Symbol.hasInstance]; Made[made]; Base[made]; outer(); Self.check(); new Self().m(); Decl[Symbol.hasInstance]; inst.constructor[Symbol.hasInstance]; Base[Symbol.hasInstance](1); Base[Symbol.hasInstance].length;',
			'declare const key: unique symbol; const made = Symbol("m");\nclass C { [key] = 1; [Symbol.toStringTag] = "x"; readonly [made] = 2 as const; [Symbol.species] = [1]; plain = 1 } declare const c: C; class D extends C {} declare const d: D;\nc[key]; c[Symbol.toStringTag]; c[made]; c[Symbol.species]; d[key]; c.plain; c; d;',
			'declare const key: unique symbol; const made = Symbol("m"); declare const sym: symbol;\ninterface Only { [k: symbol]: number } interface Both { [k: symbol]: number; [key]: 1 } interface Str { [k: string]: boolean } interface Sub extends Only { a: 1 } type Lit = { [k: symbol]: string; [k: string]: unknown }; class K { [k: symbol]: bigint }\ndeclare const only: Only; declare const both: Both; declare const str: Str; declare const sub: Sub; declare const lit: Lit; declare const k: K;\nonly[key]; only[made]; only[Symbol.iterator]; only[sym]; both[key]; both[made]; str[key]; sub[key]; lit[key]; lit[Symbol.iterator]; k[key];',
			'declare const key: unique symbol; const made = Symbol("m");\nclass Made { static [Symbol.hasInstance](v: unknown): boolean { return true; } static [key] = 1; static readonly [made]: 2 = 2; static get [Symbol.species]() { return Made; } static named = 1; [Symbol.iterator]() { return [1][Symbol.iterator](); } }\nclass Sub extends Made {} class Plain { a = 1 } abstract class Abs { static [Symbol.toStringTag]: string }\nMade[Symbol.hasInstance]; Made[key]; Made[made]; Made[Symbol.species]; Sub[Symbol.hasInstance]; Sub[key]; Plain[Symbol.hasInstance]; Made[Symbol.iterator]; Abs[Symbol.toStringTag]; Made.named; Made; Sub; Plain;',
			'declare const key: unique symbol; const made = Symbol("m");\nconst o = { [key]: 1, a: 2, [Symbol.iterator]: 3, b: 4, [made]: 5 }; interface I { [key]: 1; a: 2; [Symbol.iterator]: 3; b: 4 } declare const i: I; class C { [key] = 1; a = 2; [Symbol.iterator]() {} b = 4 } declare const c: C; type L = { x: 1; [made]: 2; y: 3 }; declare const l: L;\no; i; c; l;',
			'enum E { A, B } enum S { A = "a" } declare const e: E; type M = { [K in "a" | "b"]: K }; declare const m: M; type MS = { [K in typeof Symbol.iterator]: 1 }; declare const ms: MS; import * as ns from "./x"; import def from "./x";\nE[Symbol.iterator]; e[Symbol.toPrimitive]; m[Symbol.iterator]; ms[Symbol.iterator]; ns[Symbol.iterator]; def[Symbol.iterator]; S[Symbol.toStringTag];',
			'declare const key: unique symbol; declare const other: unique symbol;\ninterface Far extends Missing { [k: symbol]: number } class Ext extends Unknown { [k: symbol]: number } interface G<T> { [k: symbol]: T } interface Call { (): void; [k: string]: number } interface L extends Array<string> { [k: symbol]: number }\ninterface Twice { [k: symbol]: number } interface Twice { [key]: "m" } interface Wide { [k: string | symbol]: bigint } interface Pat { [k: `x${string}`]: 1; [k: symbol]: 2 } interface Num { [k: number]: 1 }\ninterface BaseM { [key]: "base" } interface SubI extends BaseM { [k: symbol]: number } interface BaseI { [k: symbol]: "b" } interface SubS extends BaseI { [k: string]: unknown } interface Opt { [key]?: 1; [k: symbol]: number }\ndeclare const far: Far; declare const ext: Ext; declare const g: G<string>; declare const call: Call; declare const l: L; declare const twice: Twice; declare const wide: Wide; declare const pat: Pat; declare const num: Num; declare const subI: SubI; declare const subS: SubS; declare const opt: Opt;\nconst o = { a: 1 }; const o2: { [k: string]: number } = {}; declare const rec: Record<string, number>; declare const u: G<1> | G<2>; declare const n: G<1> & { a: 1 };\nfar[key]; ext[key]; g[key]; call[key]; l[key]; l[Symbol.iterator]; twice[key]; twice[other]; wide[key]; pat[key]; num[key]; subI[key]; subI[other]; subS[key]; opt[key]; opt[other]; o[key]; o2[key]; rec[key]; u[key]; n[key];',
			"declare const key: unique symbol; interface Only { [k: symbol]: number } declare const only: Only; class K { [k: symbol]: string; m() { return this[key]; } n() { return this[Symbol.iterator]; } } declare const k: K;\nonly[key] = 1; only[key]++; only[key] += 2; delete only[key]; k.m(); k.n(); only?.[key]; const { [key]: got } = only; got; function f<T extends Only>(x: T) { return x[key]; } f;",
			'declare const key: unique symbol; const made = Symbol("m");\nclass A { static get [Symbol.species]() { return 1; } static [key] = [1]; static [Symbol.iterator]<T>(x: T): T { return x; } static accessor [made] = "s"; static { } [key] = "inst"; }\nclass G<T> { static [key]: number; value!: T } class SubG extends G<string> { static [made] = true } class Over extends A { static [key] = "over" } const Expr = class { static [key] = 1 }; declare class Decl { static [key]: bigint; static readonly [made]: unique symbol }\nclass ExtU extends Unknown { static [made] = 1 } class Dup { static [key](x: string): string; static [key](x: number): number; static [key](x: any) { return x; } }\ndeclare const M: typeof A; declare const a: A;\nA[Symbol.species]; A[key]; A[Symbol.iterator]; A[made]; a[key]; SubG[key]; SubG[made]; Over[key]; Over[Symbol.species]; Expr[key]; Decl[key]; ExtU[made]; ExtU[key]; Dup[key]; M[key]; new A()[key]; A; SubG; Decl;',
			'declare const key: unique symbol; const made = Symbol("m"); const third = Symbol.for("t");\nclass F { readonly [key] = 1; [made] = () => 1; [third] = this.plain; plain = "p"; [Symbol.iterator] = null; [Symbol.match]?: string; [Symbol.search]!: number; get [Symbol.toStringTag]() { return "x"; } get [Symbol.species]() { return 1; } set [Symbol.species](v: number) {} accessor [Symbol.split] = 1; [Symbol.replace] = undefined; [Symbol.unscopables] = { a: 1 } as const }\nclass Twice { [key] = 1; [key] = "x" } class P { private [key] = 1; protected [made] = 2; m() { return this[key]; } } class Sub extends F { [made] = () => 2 }\ndeclare const f: F; declare const t: Twice; declare const p: P; declare const s: Sub;\nf[key]; f[made]; f[third]; f[Symbol.iterator]; f[Symbol.match]; f[Symbol.search]; f[Symbol.toStringTag]; f[Symbol.species]; f[Symbol.split]; f[Symbol.replace]; f[Symbol.unscopables]; p.m(); s[made]; s[key]; f; s;',
		];

		for (const code of sources) {
			const parsed = jskit.parse(code);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.inferTypes(parsed, scope));
			assertParity(() => jskit.inferTypes(parsed, scope, { lib: false }));
		}
	});

	test("inferTypes parity: a class's name, length, and prototype", () => {
		const sources = [
			"class Base { static s = 1; b = 1 } class Sub extends Base { static t = 2; c = 2 } abstract class A { abstract m(): void } declare class D { d: 1 } const K = class Inner {}; Base.name; Base.length; Sub.name; Sub.length; A.name; D.name; K.name; Base.prototype; Sub.prototype; A.prototype; D.prototype; K.prototype; Sub.bind; Sub.call; Sub.apply; Sub.toString;",
			"class Arr extends Array<number> {} class E extends Error {} class I { a = 1 } interface I { b: 2 } class Box<T> { v!: T } Arr.prototype; Arr.name; Arr.length; E.name; E.prototype; I.prototype; I.name; Box.prototype; Box.name; Box.length;",
			"class Sub { m() { return 1 } } const p = Sub.prototype; const n = Sub.name.length; p.m(); Sub.prototype.m(); n; Sub.name.toUpperCase(); function f() {} f.name; f.prototype;",
			"class A { static length = 'x' as const } class B extends A {} class C extends B { static override name = 'c' } class Own { static length = 5; static name = 'x' } B.length; C.length; C.name; B.name; Own.length; Own.name; C.prototype;",
			"declare const k: string; class O { static [k] = 1 } class P extends O {} O.name; O.prototype; O.length; P.name; P.length; P.prototype; class N {} namespace N { export const extra = 1 } N.name; N.prototype; N.length; N.extra;",
			"declare function mix<T>(b: T): T; declare const Unknown: any; class M extends mix(Object) {} class U extends Unknown {} M.name; M.prototype; U.name; U.prototype;",
		];

		for (const code of sources) {
			const parsed = jskit.parse(code);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.inferTypes(parsed, scope));
			assertParity(() => jskit.inferTypes(parsed, scope, { lib: false }));
		}
	});

	test("inferTypes parity: what a member run leaves out", () => {
		const typesOf = (code, options) => {
			const parsed = jskit.parse(code);

			return jskit.inferTypes(parsed, jskit.analyze(parsed), options);
		};
		const far =
			'declare const tag: unique symbol;\nexport const key = Symbol("key"); export const named = Symbol.for("n"); export let loose = Symbol(); export const copy = key;\nexport interface Keyed { [key: symbol]: number; a: string }\nexport interface Pattern { readonly [key: `data-${string}`]: string; b: 1 }\nexport interface Both { [key: string | number]: boolean }\nexport interface Named { [key: PropertyKey]: 1 }\nexport interface Sub extends Keyed { s: 1 }\nexport type Lit = { [key: symbol]: string; l: 1 };\nexport interface Gen<T> { [key: symbol]: T; [Symbol.iterator](): Iterator<T> }\nexport class Kls { [key: symbol]: number; k = 1; static [key: symbol]: string; protected [Symbol.match]?: string }\nexport class Derived extends Kls { d = 1 }\nexport interface Called { (): void; [key: symbol]: number }\nexport interface Tagged { [tag]: number; [key: symbol]: number; [tag](): void }\nexport interface Odd { [key: symbol | bigint]: number }\nexport class Loose extends (Object as any) { [key: symbol]: number }\nexport class Destructured { constructor(public [a]: number[]) {} [key: symbol]: number; [tag] = 1; [tag]() {} }\nexport interface Listed { [Symbol.iterator](): Iterator<string>; c: 1; readonly [Symbol.toStringTag]: string; [Symbol.asyncIterator]?: () => AsyncIterator<number>; get [Symbol.unscopables](): object }\nexport class Made { [Symbol.iterator](): Iterator<number> { return null!; } get [Symbol.toStringTag](): string { return "Made"; } readonly [Symbol.species] = 1; d = 1; static [Symbol.hasInstance](x: unknown) { return true; } static [Symbol.species] = 2; }\nexport class Behind { [Symbol.split](value: string): string; [Symbol.split](value: number): number; [Symbol.split](value: unknown): unknown { return value; } "[Symbol.split]"(): 1 { return 1; } }\nexport interface Twice { [Symbol.replace](v: string): string; [Symbol.replace](v: number): number; "[Symbol.replace]"(): 1 }\nexport interface Merged { [Symbol.search](value: string): 1 }\nexport interface Merged { [Symbol.search](value: number): 2; m: 1 }\nexport type Bag<T> = { [key: symbol]: T; [Symbol.iterator](): Iterator<T>; value: T };\nexport function lit() { return null! as { [key: symbol]: number; x: 1 }; }\nexport declare const bag: Bag<string>;\nfunction inner() { const Symbol = { iterator: "x" } as const; interface Shadowed { [Symbol.iterator](): 1 } const made = Symbol; return made; }';
		const using =
			'import { Keyed, Pattern, Both, Named, Sub, Lit, Gen, Kls, Derived, Called, Tagged, Odd, Loose, Destructured, Listed, Made, Behind, Twice, Merged, Bag, lit, bag, key, named, loose, copy } from "./far";\ndeclare const keyed: Keyed; declare const pattern: Pattern; declare const both: Both; declare const nam: Named; declare const sub: Sub; declare const literal: Lit; declare const gen: Gen<string>;\ndeclare const kls: Kls; declare const derived: Derived; declare const called: Called; declare const tagged: Tagged; declare const odd: Odd; declare const lo: Loose; declare const des: Destructured;\ndeclare const listed: Listed; declare const made: Made; declare const behind: Behind; declare const twice: Twice; declare const merged: Merged; declare const mine: Bag<number>;\nclass Local extends Made { own = 1 } interface Mine extends Listed, Keyed { mine: 1 }\nconst returned = lit(); const o = { [key]: 1, [named]: 2, [loose]: 3, [copy]: 4 }; let kept = key; const again = key;\nkeyed; pattern; both; nam; sub; literal; gen; kls; derived; called; tagged; odd; lo; des; listed; made; behind; twice; merged; mine; bag; returned; o; kept; again; [key, named]; for (const x of listed) x; [...made];';

		assertParity(() => typesOf(far));
		assertParity(() => typesOf(far, { lib: false }));

		const imports = { "./far": typesOf(far) };

		assertParity(() => typesOf(using, { imports }));
		assertParity(() => typesOf(using, { imports, lib: false }));
		assertParity(() => typesOf(using));

		// As globals, where several scripts declare one interface.
		const one = typesOf(
			"interface Short { [Symbol.iterator](): Iterator<1>; [key: symbol]: 1 } interface Open { [Symbol.iterator]: 1 } declare class G { [Symbol.toStringTag]: string }",
		);
		const two = typesOf(
			"interface Short { s: 1; [Symbol.iterator](x: number): Iterator<2> } interface Open { (): void } interface G { g: 1 }",
		);
		const reading =
			"declare const short: Short; declare const opened: Open; declare const g: G; short; short.s; open; g; g.g;";

		for (const globals of [[one, two], [two, one], [one], [two]]) {
			assertParity(() => typesOf(reading, { globals }));
			assertParity(() => typesOf(reading, { globals, lib: false }));
		}
	});

	test("parse errors carry ParseError fields", () => {
		assert.throws(
			() => jskit.parse("const ="),
			error =>
				error.name === "ParseError" &&
				error.index === 6 &&
				error.lineNumber === 1 &&
				error.column === 7,
		);
	});

	test("parse error parity: JSX without the jsx option", () => {
		for (const code of [
			"const a = <div />;",
			"const f = (p: P): JSX.Element => <div>{p.x}</div>;",
			"const a = <any>;",
			"const a = <div />;\nconst b = ;",
		]) {
			const describe = () => {
				try {
					jskit.parse(code);
				} catch (error) {
					return [error.message, error.index, error.lineNumber];
				}

				return null;
			};
			const native = describe();

			jskit.setNative(null);

			try {
				assert.deepStrictEqual(native, describe(), code);
				assert.notStrictEqual(native, null, code);
			} finally {
				jskit.setNative(binding);
			}
		}
	});
}
