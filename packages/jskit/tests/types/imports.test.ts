/**
 * @fileoverview Imports: what the walk reads from the type buffer of a file
 * the program imports, when `inferTypes()` is handed one. The conformance
 * run grades one file at a time, so these expectations were checked against
 * `ts.TypeChecker` over both files by hand.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	TMF_ACCESSOR,
	toAST,
	Types,
	type InferTypesOptions,
} from "../../src/index.js";

/** The file imported: `./b`. */
const EXPORTING = `import { Elsewhere, helper } from "elsewhere";
export interface Shape { name: string; area(): number; self(): this; from: Elsewhere }
export interface Box<T> { value: T; map<U>(f: (v: T) => U): Box<U>; get(): T }
export class Point { x = 0; y = 0; static origin(): Point { return new Point(); } norm(): number { return 0; } }
export class Holder<T> { item!: T; take(): T { return this.item; } }
export type Id = string | number;
export type Maybe<T> = T | null;
export type Pair<A, B = A> = [A, B?];
export type Named = Shape;
export type Label = \`id-\${string}\`;
export enum Mode { On, Off }
export const limit = 10;
export const names: string[] = [];
export let config: { debug: boolean; level?: number; nested: { deep: Id } } = { debug: false, nested: { deep: 1 } };
export function parse(text: string): Shape { return null!; }
export function wrap<T>(value: T): Box<T> { return null!; }
export function over(a: string): string; export function over(a: number): number; export function over(a: any): any { return a; }
export function check(v: unknown): v is string { return true; }
export default function main(): Id { return 1; }
interface Hidden { secret: number }
export function hidden(): Hidden { return null!; }
export const point = new Point();
export const mode = Mode.On;
export const fn = (a: number, ...rest: string[]) => a;
export const passed = helper;
export const ctor = Point;
export interface CycA extends CycB { a: 1 }
export interface CycB extends CycA { b: 1 }
export interface Ext extends Elsewhere { own: 1 }
export interface WithMode { mode: Mode; list: Mode[] }
export const cond: string extends number ? 1 : 2 = null!;
export const anon = new (class { k = 1; })();`;

/** The file that imports it. */
const IMPORTING = `import main, { passed, ctor, CycA, Ext, WithMode, cond, anon, Shape, Box, Point, Holder, Id, Maybe, Pair, Named, Label, Mode, limit, names, config, parse, wrap, over, check, hidden, point, mode, fn } from "./b";
import * as ns from "./b";
import { other } from "./c";
import type { Shape as S2 } from "./b";
declare const shape: Shape; declare const box: Box<string>; declare const id: Id; declare const maybe: Maybe<Shape>;
declare const pair: Pair<string>; declare const holder: Holder<number>; declare const m: Mode; declare const s2: S2;
declare const named: Named; declare const label: Label;
limit; names; names.length; config.debug; config.level; config.nested.deep; parse("x"); parse("x").name; parse("x").area(); shape.self(); shape.from;
wrap(1); wrap<string>("a"); wrap<string>("a").value; box.value; box.get(); box.map; over("a"); check(1); main(); hidden(); hidden().secret; point; point.x; mode; fn(1);
id; maybe; pair; pair[0]; pair.length; holder.item; holder.take(); m; s2.name; named.name; label; label.length;
new Point(); new Point().norm(); new Holder<string>().take(); new Holder().item; Point.origin(); Point.name;
ns.limit; ns.parse("x"); ns.Point; ns.nothing; other; other();
declare const un: Unknown; declare const cyc: CycA; declare const ext: Ext; declare const withMode: WithMode;
un.x; passed; passed.x; new ctor(); new Mode(); cyc.a; cyc.nope; ext.own; ext.far; withMode.mode; withMode.list; cond; anon;`;

/**
 * Infers the types of one program.
 * @param code The source text.
 * @param options How the types are inferred.
 * @returns The type buffer.
 */
function typesOf(code: string, options: InferTypesOptions = {}): ArrayBuffer {
	const parsed = parse(code, { source: true });

	return inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
}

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

describe("a member under a symbol another file made", () => {
	it("is under no symbol of this file, whatever this file calls its own", () => {
		const apart = `import { I, K } from "./far"; declare const key: unique symbol;
interface Mine extends I { [key]: 2 } declare const m: Mine; class Sub extends K { [key]: 3 = 3 } declare const s: Sub;
m[key]; s[key];`;

		const far = `export declare const key: unique symbol; export interface I { [key]: 1; a: 2 } export const o = { [key]: "far" }; export class K { [key]: boolean = true; b = 1 }`;
		const code = `import { I, key as theirs, o, K } from "./far"; declare const key: unique symbol; declare const i: I; declare const k: K;
interface Mine extends I { [key]: 2 } declare const m: Mine; class Sub extends K { [key]: 3 = 3 } declare const s: Sub; const own = { [key]: 4, ...o };
i[key]; i[theirs]; o[key]; o[theirs]; m[key]; m[theirs]; s[key]; s[theirs]; k[key]; own[key];`;

		expect(
			statements(code, { imports: { "./far": typesOf(far) } }),
		).toEqual([
			"i[key] => unknown",
			"i[theirs] => unknown",
			"o[key] => unknown",
			"o[theirs] => unknown",
			// That file's `key` and this one's are two symbols of one name.
			"m[key] => unknown",
			"m[theirs] => unknown",
			"s[key] => unknown",
			"s[theirs] => unknown",
			"k[key] => unknown",
			"own[key] => unknown",
		]);

		// With that file's symbol not imported, this file's is the one.
		expect(
			statements(apart, { imports: { "./far": typesOf(far) } }),
		).toEqual(["m[key] => 2", "s[key] => 3"]);
	});
});

describe("a name imported from a file whose buffer is given", () => {
	it("is what the file exports under it", () => {
		expect(
			statements(IMPORTING, { imports: { "./b": typesOf(EXPORTING) } }),
		).toEqual([
			"limit => 10",
			"names => string[]",
			"names.length => number",
			"config.debug => boolean",
			"config.level => number | undefined",
			"config.nested.deep => string | number",
			'parse("x") => Shape',
			'parse("x").name => string',
			'parse("x").area() => number',
			"shape.self() => Shape",
			"shape.from => Elsewhere",
			"wrap(1) => Box<number>",
			'wrap<string>("a") => Box<string>',
			'wrap<string>("a").value => string',
			"box.value => string",
			"box.get() => string",
			"box.map => ((string) => U) => Box<U>",
			'over("a") => string',
			"check(1) => boolean",
			"main() => string | number",
			"hidden() => Hidden",
			"hidden().secret => number",
			"point => Point",
			"point.x => number",
			"mode => Mode.On",
			"fn(1) => number",
			"id => Id",
			"maybe => Maybe<Shape>",
			"pair => Pair<string>",
			"pair[0] => string",
			"pair.length => 1 | 2",
			"holder.item => number",
			"holder.take() => number",
			"m => Mode",
			"s2.name => string",
			"named.name => string",
			"label => Label",
			"label.length => number",
			"new Point() => Point",
			"new Point().norm() => number",
			"new Holder<string>().take() => string",
			"new Holder().item => unknown",
			"Point.origin() => Point",
			"Point.name => unknown",
			"ns.limit => 10",
			'ns.parse("x") => Shape',
			"ns.Point => typeof Point",
			"ns.nothing => unknown",
			"other => other",
			"other() => unknown",
			"un.x => unknown",
			"passed => passed",
			"passed.x => unknown",
			"new ctor() => Point",
			"new Mode() => unknown",
			"cyc.a => 1",
			"cyc.nope => unknown",
			"ext.own => 1",
			"ext.far => unknown",
			"withMode.mode => Mode",
			"withMode.list => Mode[]",
			"cond => cond",
			"anon => ",
		]);
	});

	it("stays a name when no buffer is given for its file", () => {
		const alone = statements(IMPORTING);
		const empty = statements(IMPORTING, { imports: {} });
		const other = statements(IMPORTING, {
			imports: { "./elsewhere": typesOf(EXPORTING) },
		});
		const given = statements(IMPORTING, {
			imports: { "./b": typesOf(EXPORTING) },
		});

		expect(empty).toEqual(alone);
		expect(other).toEqual(alone);
		expect(
			given.filter((line, index) => line !== alone[index]).length,
		).toBe(46);
	});

	it("reads one buffer for every file that imports it", () => {
		const exporting = typesOf(EXPORTING);
		const first = typesOf(IMPORTING, { imports: { "./b": exporting } });
		const second = typesOf(IMPORTING, { imports: { "./b": exporting } });

		expect(new Uint8Array(second)).toEqual(new Uint8Array(first));
	});

	it("refuses a buffer that is no type buffer", () => {
		expect(() =>
			typesOf(IMPORTING, { imports: { "./b": new ArrayBuffer(8) } }),
		).toThrow(TypeError);
	});
});

describe("a type an imported file declares and does not export", () => {
	const exporting = `import { Shape } from "./c";
interface Hidden { secret: number; next(): Hidden; box: Wrap<string> }
interface Wrap<T> { value: T }
class Inner { depth = 1; twin(): Inner { return this; } }
export function hidden(): Hidden { return null!; }
export function inner(): Inner { return new Inner(); }
export function make() { interface Local { inner: number } const v: Local = { inner: 1 }; return v; }
export interface Local { outer: string }
export function shape(): Shape { return null!; }`;

	it("is followed through the value that has it", () => {
		const code = `import { hidden, inner } from "./b";
hidden(); hidden().secret; hidden().next().secret; hidden().box; hidden().box.value; inner().depth; inner().twin().depth;`;

		expect(
			statements(code, { imports: { "./b": typesOf(exporting) } }),
		).toEqual([
			"hidden() => Hidden",
			"hidden().secret => number",
			"hidden().next().secret => number",
			"hidden().box => Wrap<string>",
			"hidden().box.value => string",
			"inner().depth => number",
			"inner().twin().depth => number",
		]);
	});

	it("is followed by the queries to the copy the walk made", () => {
		const code = `import { hidden, inner } from "./b"; hidden(); inner();`;
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				imports: { "./b": typesOf(exporting) },
			}),
			parsed,
		);
		const [hidden, inner] = toAST(parsed)
			.body.slice(1)
			.map(
				statement =>
					(statement as { expression: unknown }).expression as never,
			);

		expect(queries.getPropertyNames(hidden)).toEqual([
			"secret",
			"next",
			"box",
		]);
		expect(queries.getPropertyNames(inner)).toEqual(["depth", "twin"]);
	});

	it("keeps what a spread leaves behind of a class of another file", () => {
		const far = `export class Far { accessor a = 1; b = 2; [Symbol.iterator]() { return [1].values(); } get g() { return 1; } [Symbol.toStringTag] = "far" }`;
		const code = `import { Far } from "./far"; declare const far: Far; ({ ...far, c: 1 }); far;`;
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				imports: { "./far": typesOf(far) },
			}),
			parsed,
		);
		const [spread, whole] = toAST(parsed)
			.body.slice(2)
			.map(
				statement =>
					(statement as { expression: unknown }).expression as never,
			);

		// A field written \`accessor\` is no field to a spread, there or here.
		expect(queries.getPropertyFlags(whole, "a")).toBe(TMF_ACCESSOR);

		expect(queries.getPropertyNames(spread)).toEqual([
			"c",
			"b",
			"[Symbol.toStringTag]",
		]);
	});

	it("is not the export that has its name", () => {
		const code = `import { make, Local } from "./b"; declare const local: Local;
make(); make().inner; make().outer; local.outer; local.inner;`;

		expect(
			statements(code, { imports: { "./b": typesOf(exporting) } }),
		).toEqual([
			"make() => Local",
			"make().inner => number",
			"make().outer => unknown",
			"local.outer => string",
			"local.inner => unknown",
		]);
	});

	it("is followed into the imported file's copy when that file read it from a third", () => {
		const third = typesOf("export interface Shape { name: string }");
		const code = `import { shape } from "./b"; import { Shape } from "./c"; declare const mine: Shape;
shape(); shape().name; mine.name;`;

		expect(
			statements(code, {
				imports: {
					"./b": typesOf(exporting, { imports: { "./c": third } }),
					"./c": third,
				},
			}),
		).toEqual([
			"shape() => Shape",
			"shape().name => string",
			"mine.name => string",
		]);
	});
});

describe("a name a file exports from another file", () => {
	it("is described by the buffer of the file that exports it again", () => {
		const d = typesOf(
			`export const clash = 1;
export const only = true;
export interface Deep { deep: string }`,
			{ imports: {} },
		);
		const c = typesOf(
			`export interface Shape { name: string; area(): number; self(): this; twin: Shape }
export interface Box<T> { value: T; get(): T; shape: Shape }
export class Base { id = 1; who(): string { return ""; } }
export class Point extends Base { x = 0; norm(): number { return 0; } }
export class List<T> extends Array<T> { first(): T { return this[0]; } }
export function parse(text: string): Shape { return null!; }
export function wrap<T>(value: T): Box<T> { return null!; }
export function boxed(): Box<string> { return null!; }
export const limit = 10;
export const clash = "c";
export type Maybe<T> = T | null;
export type Named = Shape;
export default function main(): string { return ""; }`,
			{ imports: { "./d": d } },
		);
		const b = typesOf(
			`import { Shape as Mine, limit, wrap } from "./c";
import def from "./c";
export { Mine, limit as max, wrap, def };
export { parse as read, Box, default as entry } from "./c";
export * from "./c";
export * from "./d";
export * as all from "./d";
export const local = 1;
export function parse(): number { return 1; }`,
			{ imports: { "./d": d, "./c": c } },
		);
		const code = `import { Mine, max, wrap, def, read, Box, entry, local, parse, Point, Base, List, Maybe, Named, limit, clash, only, Deep, all, boxed, Shape } from "./b";
declare const mine: Mine; mine.name; mine.self(); mine.twin.area(); max; wrap(1); wrap<string>("a").value; def(); entry();
read("x"); read("x").twin.name; declare const box: Box<number>; box.value; box.get(); box.shape.name; local; parse();
new Point().x; new Point().id; new Point().who(); new Base().id; new List<string>().first(); new List<string>().length;
declare const maybe: Maybe<string>; maybe; declare const named: Named; named; named.name; limit; clash; only;
declare const deep: Deep; deep.deep; all; all.only; boxed(); boxed().value; boxed().shape.name; declare const shape: Shape; shape.area();`;

		expect(
			statements(code, { imports: { "./d": d, "./c": c, "./b": b } }),
		).toEqual([
			"mine.name => string",
			"mine.self() => Mine",
			"mine.twin.area() => number",
			"max => 10",
			"wrap(1) => Box<number>",
			'wrap<string>("a").value => string',
			"def() => string",
			"entry() => string",
			'read("x") => Shape',
			'read("x").twin.name => string',
			"box.value => number",
			"box.get() => number",
			"box.shape.name => string",
			"local => 1",
			"parse() => number",
			"new Point().x => number",
			"new Point().id => number",
			"new Point().who() => string",
			"new Base().id => number",
			"new List<string>().first() => string",
			"new List<string>().length => unknown",
			"maybe => Maybe<string>",
			"named => Named",
			"named.name => string",
			"limit => 10",
			"clash => clash",
			"only => true",
			"deep.deep => string",
			"all => { readonly clash: 1; readonly only: true }",
			"all.only => true",
			"boxed() => Box<string>",
			"boxed().value => string",
			"boxed().shape.name => string",
			"shape.area() => number",
		]);
	});
});

describe("a file that exports from a file no buffer was given for", () => {
	it("is written as it always was", () => {
		const code = `export { parse } from "./c"; export * from "./d"; export * as all from "./e"; export const own = 1;`;
		const other = typesOf("export const parse = 1;");

		expect(typesOf(code, { imports: { "./elsewhere": other } })).toEqual(
			typesOf(code),
		);
		expect(typesOf(code, { imports: {} })).toEqual(typesOf(code));
	});
});

describe("an enum imported from a file whose buffer is given", () => {
	it("is the enum, with its members, and not a name", () => {
		const b = typesOf(
			`export enum Mode { On, Off }
export enum Color { Red = "r", Green = "g", Crimson = "r" }
export enum Mixed { A = 1, B = "b", C = A + 1, D = "x".length }
export const enum Flag { None = 0, Read = 1 << 0, Write = 1 << 1 }
enum Secret { Yes, No }
export function secret(): Secret { return Secret.Yes; }
export const mode = Mode.On;
export let current: Mode = Mode.Off;
export interface WithMode { mode: Mode; list: Mode[]; pick(c: Color): Mode | Color }
export type Either = Mode | Color;
export declare enum Ambient { X, Y }`,
			{ imports: {} },
		);
		const code = `import { Mode, Color, Mixed, Flag, secret, mode, current, WithMode, Either, Ambient } from "./b";
import * as ns from "./b";
Mode; Mode.On; Mode.Off; Mode.Nope; Color.Red; Color.Crimson; Mixed.A; Mixed.B; Mixed.C; Mixed.D; Flag.Read; Ambient.X;
declare const m: Mode; declare const c: Color; declare const w: WithMode; declare const e: Either; declare const mx: Mixed;
m; c; mode; current; w.mode; w.list; w.list[0]; w.pick(Color.Red); e; mx; secret();
typeof m; m + 1; c + "!"; \`\${c}\`; m === Mode.On; !m; [m, c]; m.toFixed(); c.length; c.toUpperCase();
ns.Mode.Off; ns.mode; Mode[0]; Mode["On"];
const copy = Mode.On; copy; let wide = Mode.On; wide; const obj = { k: Color.Red }; obj.k;
enum Local { P = Mode.On, Q = Color.Red, R } Local.P; Local.Q;
function f(x: Mode | string) { if (typeof x === "string") { x; } else { x; } }`;

		expect(statements(code, { imports: { "./b": b } })).toEqual([
			"Mode => Mode",
			"Mode.On => Mode.On",
			"Mode.Off => Mode.Off",
			"Mode.Nope => unknown",
			"Color.Red => Color.Red",
			"Color.Crimson => Color.Red",
			"Mixed.A => Mixed.A",
			"Mixed.B => Mixed.B",
			"Mixed.C => Mixed.C",
			"Mixed.D => Mixed.D",
			"Flag.Read => Flag.Read",
			"Ambient.X => Ambient.X",
			"m => Mode",
			"c => Color",
			"mode => Mode.On",
			"current => Mode",
			"w.mode => Mode",
			"w.list => Mode[]",
			"w.list[0] => Mode",
			"w.pick(Color.Red) => Mode | Color",
			"e => Either",
			"mx => Mixed",
			"secret() => Secret",
			"typeof m => string",
			"m + 1 => number",
			'c + "!" => string',
			"`${c}` => string",
			"m === Mode.On => boolean",
			"!m => boolean",
			"[m, c] => (Mode | Color)[]",
			"m.toFixed() => string",
			"c.length => number",
			"c.toUpperCase() => string",
			"ns.Mode.Off => Mode.Off",
			"ns.mode => Mode.On",
			"Mode[0] => unknown",
			'Mode["On"] => Mode.On',
			"copy => Mode.On",
			"wide => Mode",
			"obj.k => Color",
			"Local.P => Local.P",
			"Local.Q => Local.Q",
			"x => string | Mode",
			"x => Mode",
		]);
	});
});

describe("a static member of a class imported from a file whose buffer is given", () => {
	it("is read from what the class is as a value there", () => {
		const c = typesOf(
			`export class Far { static make(): Far { return new Far(); } static tag = "far"; z = 0; }`,
			{ imports: {} },
		);
		const b = typesOf(
			`export { Far, Far as Renamed } from "./c";
export class Base { static shared = 1; static create(): Base { return new Base(); } id = 0; }
export class Point extends Base { static origin(): Point { return new Point(); } static zero = 0; static readonly unit: Point = new Point(); static #hidden = 1; x = 0; norm(): number { return 0; } }
export class Holder<T> { static of<U>(value: U): Holder<U> { return null!; } static empty: Holder<never>; item!: T; take(): T { return this.item; } }
export abstract class Shape { static count: number; abstract area(): number; }
export const ctor = Point;
export const make: new () => Point = Point;
export const makeAny: new (a: string) => { made: boolean } = null!;
export default class Main { static run(): string { return ""; } }`,
			{ imports: { "./c": c } },
		);
		const code = `import Main, { Point, Holder, Shape, ctor, make, makeAny, Base, Far, Renamed } from "./b";
import * as ns from "./b";
Point.origin(); Point.zero; Point.unit; Point.unit.x; Point.origin().norm(); Point.nothing; Point.shared; Point.create();
Holder.of(1); Holder.of<string>("a").take(); Holder.empty; Shape.count; Main.run(); Base.shared; Base.create().id;
new Point(); new Point().x; new Holder<string>().take(); new ctor(); new ctor().x; ctor.zero; ctor.origin();
new make().x; new makeAny("a").made; make; 
ns.Point.zero; ns.Point.origin().x; new ns.Point().x; new ns.Holder<string>().take(); ns.Holder.empty;
Far.make().z; Far.tag; Renamed.make(); new Far().z; new Renamed().z;
class Mine extends Point { own = 1; } new Mine().x; Mine.zero; new Mine().own;
Point.prototype; Point.name; Point.length; typeof Point; Point;`;

		expect(statements(code, { imports: { "./c": c, "./b": b } })).toEqual([
			"Point.origin() => Point",
			"Point.zero => number",
			"Point.unit => Point",
			"Point.unit.x => number",
			"Point.origin().norm() => number",
			"Point.nothing => unknown",
			"Point.shared => number",
			"Point.create() => Base",
			"Holder.of(1) => Holder<number>",
			'Holder.of<string>("a").take() => string',
			"Holder.empty => Holder<never>",
			"Shape.count => number",
			"Main.run() => string",
			"Base.shared => number",
			"Base.create().id => number",
			"new Point() => Point",
			"new Point().x => number",
			"new Holder<string>().take() => string",
			"new ctor() => Point",
			"new ctor().x => number",
			"ctor.zero => number",
			"ctor.origin() => Point",
			"new make().x => number",
			'new makeAny("a").made => boolean',
			"make => new () => Point",
			"ns.Point.zero => number",
			"ns.Point.origin().x => number",
			"new ns.Point().x => number",
			"new ns.Holder<string>().take() => string",
			"ns.Holder.empty => Holder<never>",
			"Far.make().z => number",
			"Far.tag => string",
			"Renamed.make() => Far",
			"new Far().z => number",
			"new Renamed().z => number",
			"new Mine().x => number",
			"Mine.zero => number",
			"new Mine().own => number",
			"Point.prototype => unknown",
			"Point.name => unknown",
			"Point.length => unknown",
			"typeof Point => string",
			"Point => typeof Point",
		]);
	});
});

describe("a namespace merged with a value an imported file exports", () => {
	it("is read off the function, the class, or the enum", () => {
		const b = typesOf(
			`export function merged() { return 1; }
export namespace merged { export const extra = 1; export interface I { a: number } }
export class K { static s = 1; }
export namespace K { export const more = "x"; }
export enum E { A }
export namespace E { export const z = true }`,
			{ imports: {} },
		);
		const code = `import { merged, K, E } from "./b";
merged.extra;
merged();
K.more;
K.s;
E.z;
E.A;`;

		expect(statements(code, { imports: { "./b": b } })).toEqual([
			"merged.extra => 1",
			"merged() => number",
			'K.more => "x"',
			"K.s => number",
			"E.z => true",
			"E.A => E.A",
		]);
	});
});

describe("a member of a value of an imported enum", () => {
	it("is read through the primitive the enum's members are", () => {
		const b = typesOf(
			`export enum Mode { On, Off }
export enum Color { Red = "r", Blue = "b" }
export enum Mixed { A = 1, B = "b" }
declare const outside: any;
export enum Loose { A = outside, B = 2 }
export const enum CE { X = 1 }`,
			{ imports: {} },
		);
		const code = `import { Mode, Color, Mixed, Loose, CE } from "./b";
declare const mode: Mode;
declare const color: Color;
declare const mixed: Mixed;
declare const loose: Loose;
mode.toFixed();
color.toUpperCase();
Mode.On.toFixed();
Color.Red.length;
mixed.valueOf();
loose.toFixed();
Loose.A.toFixed();
Loose.B.toFixed();
CE.X.toFixed();`;

		expect(statements(code, { imports: { "./b": b } })).toEqual([
			"mode.toFixed() => string",
			"color.toUpperCase() => string",
			"Mode.On.toFixed() => string",
			"Color.Red.length => number",
			"mixed.valueOf() => string | number",
			"loose.toFixed() => string",
			"Loose.A.toFixed() => string",
			"Loose.B.toFixed() => string",
			"CE.X.toFixed() => string",
		]);
	});
});

describe("an imported enum with a member the file does not settle", () => {
	it("is not read as a primitive", () => {
		const c = typesOf(
			`export const s = "x";
export const n = 1;`,
			{ imports: {} },
		);
		const b = typesOf(
			`import { s, n } from "./c";
export enum L { A = s, B = n, C = 3 }
L.A;`,
			{ imports: { "./c": c } },
		);
		const code = `import { L } from "./b";
declare const l: L;
L.A.toFixed();
L.A.length;
L.B.toFixed();
L.C.toFixed();
l.toFixed();
l.toString();`;

		expect(statements(code, { imports: { "./c": c, "./b": b } })).toEqual([
			"L.A.toFixed() => unknown",
			"L.A.length => unknown",
			"L.B.toFixed() => unknown",
			"L.C.toFixed() => string",
			"l.toFixed() => unknown",
			"l.toString() => unknown",
		]);
	});
});

describe("a class that extends an imported class", () => {
	it("inherits its instance members and its static members", () => {
		const b = typesOf(
			`export class Point { x = 0; static zero = 0; static make(): Point { return new Point(); } dist(o: Point): number { return 0; } self(): this { return this; } }
export class Box<T> { value!: T; static of<U>(u: U): Box<U> { return new Box<U>(); } map<R>(f: (t: T) => R): Box<R> { return null!; } }
export interface Shape { name: string; area(): number }
export abstract class Base { abstract id: string; protected p = 1; }
class Hidden { h = true }
export class Sub extends Hidden { s = 1 }
export default class Def { d = "d" }`,
			{ imports: {} },
		);
		const code = `import Def, { Point, Box, Shape, Base, Sub } from "./b";
class Mine extends Point { y = 1; }
new Mine().x;
new Mine().y;
Mine.zero;
Mine.make();
new Mine().dist(new Mine());
new Mine().self();
class Deep extends Mine {}
new Deep().x;
Deep.zero;
class NumBox extends Box<number> {}
new NumBox().value;
new NumBox().map(n => "s");
NumBox.of("a");
class Gen<T> extends Box<T[]> {}
new Gen<string>().value;
interface Named extends Shape { extra: boolean }
declare const named: Named;
named.name;
named.area();
named.extra;
class Impl extends Base { id = "i"; m() { return this.p; } }
new Impl().id;
new Impl().m();
class S2 extends Sub {}
new S2().s;
new S2().h;
class D2 extends Def {}
new D2().d;
class Over extends Point { x = 5; }
new Over().x;
declare const mine: Mine;
mine.x;
const E = class extends Point {};
new E().x;`;

		expect(statements(code, { imports: { "./b": b } })).toEqual([
			"new Mine().x => number",
			"new Mine().y => number",
			"Mine.zero => number",
			"Mine.make() => Point",
			"new Mine().dist(new Mine()) => number",
			"new Mine().self() => Mine",
			"new Deep().x => number",
			"Deep.zero => number",
			"new NumBox().value => number",
			'new NumBox().map(n => "s") => Box<string>',
			'NumBox.of("a") => Box<string>',
			"new Gen<string>().value => string[]",
			"named.name => string",
			"named.area() => number",
			"named.extra => boolean",
			"new Impl().id => string",
			"new Impl().m() => number",
			"new S2().s => number",
			"new S2().h => boolean",
			"new D2().d => string",
			"new Over().x => number",
			"mine.x => number",
			"new E().x => number",
		]);
	});
});

describe("a qualified name that starts at an import", () => {
	it("is looked up in the buffer given for the file", () => {
		const b = typesOf(
			`export class Point { x = 0; static zero = 0; }
export class Box<T> { value!: T }
export interface Shape { name: string }
export type Id = string;
export type Pair<T> = [T, T];
export function merged() {}
export namespace merged { export interface I { a: number } export namespace Deep { export class C { c = true } } }
export namespace N { export interface J { j: string } export type T = number; export const v = 1 }
export enum E { A, B }`,
			{ imports: {} },
		);
		const code = `import * as ns from "./b";
import { merged, N } from "./b";
declare const p: ns.Point;
p.x;
declare const b: ns.Box<string>;
b.value;
declare const s: ns.Shape;
s.name;
declare const id: ns.Id;
id;
declare const pair: ns.Pair<number>;
pair;
declare const i: merged.I;
i.a;
declare const c: merged.Deep.C;
c.c;
declare const j: N.J;
j.j;
declare const t: N.T;
t;
declare const nj: ns.N.J;
nj.j;
declare const e: ns.E;
e;
declare const ea: ns.E.A;
ea;
declare const missing: ns.Nope;
missing;
class N2 extends ns.Point { own = 1 }
new N2().x;
new N2().own;
N2.zero;
class B2 extends ns.Box<number> {}
new B2().value;
class C2 extends merged.Deep.C {}
new C2().c;
namespace L { export class K { k = 1; static s = "s" } }
class K2 extends L.K {}
new K2().k;
K2.s;`;

		expect(statements(code, { imports: { "./b": b } })).toEqual([
			"p.x => number",
			"b.value => string",
			"s.name => string",
			"id => string",
			"pair => [number, number]",
			"i.a => number",
			"c.c => boolean",
			"j.j => string",
			"t => number",
			"nj.j => string",
			"e => E",
			"ea => E.A",
			"missing => ns.Nope",
			"new N2().x => number",
			"new N2().own => number",
			"N2.zero => number",
			"new B2().value => number",
			"new C2().c => boolean",
			"new K2().k => number",
			"K2.s => string",
		]);
	});
});

describe("a type that reaches a file through two files or more", () => {
	it("is followed into the copy the imported file's buffer holds", () => {
		const d = typesOf(
			`export interface Deep { depth: number }
export class Root { root = "r" }`,
			{ imports: {} },
		);
		const c = typesOf(
			`import { Deep, Root } from "./d";
export interface Shape { name: string; deep: Deep; self(): Shape }
export class Animal extends Root { legs = 4; static kinds = 2 }
export class Box<T> { value!: T; get(): T { return this.value; } }
export type Id = string;
export type Pair<T> = [T, T];
export enum Mode { On, Off }
interface Hidden { h: boolean }
export function hidden(): Hidden { return null!; }
export function deep(): Deep { return null!; }`,
			{ imports: { "./d": d } },
		);
		const b = typesOf(
			`import { Shape, Animal, Box, Id, Pair, Mode, hidden, deep } from "./c";
import * as cns from "./c";
export function shape(): Shape { return null!; }
export function animal(): Animal { return new Animal(); }
export function box(): Box<number> { return null!; }
export function id(): Id { return ""; }
export function pair(): Pair<number> { return [1, 2]; }
export function mode(): Mode { return Mode.On; }
export const h = hidden();
export const dp = deep();
export class Dog extends Animal { bark = true }
export interface Wrapper { shape: Shape; boxes: Box<Shape>[] }
export declare const w: Wrapper;
export function viaNs(): cns.Animal { return null!; }
export const maybe: Shape | undefined = undefined;`,
			{ imports: { "./d": d, "./c": c } },
		);
		const code = `import { shape, animal, box, id, pair, mode, h, dp, Dog, w, viaNs, maybe, Wrapper } from "./b";
shape().name;
shape().deep.depth;
shape().self().name;
animal().legs;
animal().root;
box().value;
box().get();
id();
pair();
mode();
mode().toFixed();
h.h;
dp.depth;
new Dog().bark;
new Dog().legs;
new Dog().root;
w.shape.name;
w.boxes[0].value.name;
viaNs().legs;
maybe?.name;
declare const mine: Wrapper;
mine.shape.deep.depth;`;

		expect(statements(code, { imports: { "./b": b } })).toEqual([
			"shape().name => string",
			"shape().deep.depth => number",
			"shape().self().name => string",
			"animal().legs => number",
			"animal().root => string",
			"box().value => number",
			"box().get() => number",
			"id() => string",
			"pair() => [number, number]",
			"mode() => Mode",
			"mode().toFixed() => string",
			"h.h => boolean",
			"dp.depth => number",
			"new Dog().bark => boolean",
			"new Dog().legs => number",
			"new Dog().root => string",
			"w.shape.name => string",
			"w.boxes[0].value.name => string",
			"viaNs().legs => number",
			"maybe?.name => string | undefined",
			"mine.shape.deep.depth => number",
		]);
	});
});

describe("a static member of a class that extends one its file imported", () => {
	it("is read from the constructor copied with the base", () => {
		const c = typesOf(
			`export class Animal { legs = 4; static kinds = 2; static make(): Animal { return new Animal(); } }`,
			{ imports: {} },
		);
		const b = typesOf(
			`import { Animal } from "./c";
export class Dog extends Animal { bark = true }
export { Animal as Beast };`,
			{ imports: { "./c": c } },
		);
		const code = `import { Dog, Beast } from "./b";
Dog.kinds;
Dog.make();
new Dog().legs;
Beast.kinds;
new Beast().legs;`;

		expect(statements(code, { imports: { "./b": b } })).toEqual([
			"Dog.kinds => number",
			"Dog.make() => Animal",
			"new Dog().legs => number",
			"Beast.kinds => number",
			"new Beast().legs => number",
		]);
	});
});

describe("a qualified name through an import that leads nowhere or takes arguments", () => {
	it("is applied where its parameters are listed and kept as text otherwise", () => {
		const b = typesOf(
			`export class Point { x = 0 }
export type Id = string;
export type Opt<T, U = T[]> = [T, U];
export enum E { A, B }
export namespace N { export type Pair<T> = [T, T]; export interface J { j: string } }
export default class Def { d = 1 }`,
			{ imports: {} },
		);
		const code = `import Def, * as ns from "./b";
import { N } from "./b";
declare const opt: ns.Opt<number>;
opt;
declare const both: ns.Opt<number, string>;
both;
declare const id: ns.Id<number>;
id;
declare const nope: ns.E.Nope;
nope;
declare const deep: ns.Missing.X;
deep;
declare const np: N.Pair<number>;
np;
declare const nj: N.J;
nj.j;
declare const dd: Def.Inner;
dd;
declare const ea: ns.E.A;
ea;
class Q extends ns["Point"] {}
new Q();
class Q2 extends ns.Nope {}
new Q2();
class Q3 extends ns.N.J {}
new Q3();`;

		expect(statements(code, { imports: { "./b": b } })).toEqual([
			"opt => [number, number[]]",
			"both => [number, string]",
			"id => ns.Id<number>",
			"nope => ns.E.Nope",
			"deep => ns.Missing.X",
			"np => N.Pair<number>",
			"nj.j => string",
			"dd => Def.Inner",
			"ea => E.A",
			"new Q() => Q",
			"new Q2() => Q2",
			"new Q3() => Q3",
		]);
	});
});

describe("a method another file's class and interface of one name both write", () => {
	it("is the overloads of both, the class's first", () => {
		const other =
			typesOf(`export class Box { cm(): 1 { return 1; } own = 1; lit(a: string): 1; lit(a: "k"): 9; lit(a: string): 1 | 9 { return 1; } gen<T>(a: T): T { return a; } }
export interface Box { cm(a: string): 2; im(): 3; lit(a: "lit"): 2; lit(a: number): 3; gen(a: string, b: number): 2 }
export class Sub extends Box {}`);

		expect(
			statements(
				`import { Box, Sub } from "./other"; declare const b: Box; declare const s: Sub;
b.cm; b.cm(); b.cm("x"); b.im(); b.own; b.lit("q"); b.lit("lit"); b.lit("k"); b.lit(1); b.gen(1); b.gen("x", 1); s.cm("x"); new Box().cm("x");`,
				{ imports: { "./other": other } },
			),
		).toEqual([
			"b.cm => { (): 1; (string): 2; }",
			"b.cm() => 1",
			'b.cm("x") => 2',
			"b.im() => 3",
			"b.own => number",
			'b.lit("q") => 1',
			'b.lit("lit") => 2',
			'b.lit("k") => 9',
			"b.lit(1) => 3",
			"b.gen(1) => 1",
			'b.gen("x", 1) => 2',
			's.cm("x") => 2',
			'new Box().cm("x") => 2',
		]);
	});

	it("is the overloads of both for a global, and for the interface where that is the name exported", () => {
		const script = typesOf(
			"declare class G { gm(): 1 }\ninterface G { gm(a: string): 2 }",
		);

		expect(
			statements('declare const g: G; g.gm(); g.gm("x"); export {};', {
				globals: [script],
			}),
		).toEqual(["g.gm() => 1", 'g.gm("x") => 2']);

		const other = typesOf(
			"class Box { cm(): 1 { return 1; } }\ninterface Box { cm(a: string): 2 }\nexport type { Box };\nexport declare const made: Box;",
		);

		expect(
			statements(
				'import { made } from "./other"; made.cm(); made.cm("x");',
				{ imports: { "./other": other } },
			),
		).toEqual(["made.cm() => 1", 'made.cm("x") => 2']);
	});

	it("is the overloads of both in the order they are written, the interface's first where it is", () => {
		const other =
			typesOf(`export interface Box { cm(a: string): 2; only(): 3 }
export class Box { cm(): 1 { return 1; } }
export interface A { m(a: string): 2 }
export class A { m(a: string | number): 1 { return 1; } }
export class B { m(a: string | number): 1 { return 1; } }
export interface B { m(a: string): 2 }
export interface Lit { m(a: "a"): 1 }
export class Lit { m(a: string): 2 { return 2; } }
export interface Two { m(a: string): 2 }
export interface Two { m(a: string | boolean): 5; z(): 1 }
export class Two { m(a: string | number): 1 { return 1; } }
export interface Apart { m(a: string): 2 }
export class Apart { m(a: string | number): 1 { return 1; } }
export interface Apart { z(): 1 }`);

		expect(
			statements(
				`import { Box, A, B, Lit, Two, Apart } from "./other"; declare const b: Box; declare const x: A; declare const y: B; declare const l: Lit; declare const t: Two; declare const p: Apart;
b.cm; b.cm(); b.cm("a"); b.only(); x.m; x.m("x"); x.m(1); y.m; y.m("x"); y.m(1); l.m("a"); l.m("b"); t.m("a"); t.m(true); p.m("a"); p.z();`,
				{ imports: { "./other": other } },
			),
		).toEqual([
			"b.cm => { (string): 2; (): 1; }",
			"b.cm() => 1",
			'b.cm("a") => 2',
			"b.only() => 3",
			"x.m => { (string): 2; (string | number): 1; }",
			// The later declaration is the one tried first.
			'x.m("x") => 1',
			"x.m(1) => 1",
			"y.m => { (string | number): 1; (string): 2; }",
			'y.m("x") => 2',
			"y.m(1) => 1",
			'l.m("a") => 1',
			'l.m("b") => 2',
			't.m("a") => 1',
			"t.m(true) => 5",
			'p.m("a") => 1',
			"p.z() => 1",
		]);
	});

	it("is not read where the interface writes it on both sides of the class, or the name is more than a method", () => {
		for (const text of [
			"export interface Box { cm(a: string): 2 }\nexport class Box { cm(): 1 { return 1; } }\nexport interface Box { cm(a: boolean): 5 }",
			"export interface Box { cm(a: string): 2 }\nexport class Box { cm(a: string | number): 1 { return 1; } }\nexport interface Box { cm(a: string | boolean): 5 }",
			"export class Box { cm?(): 1 }\nexport interface Box { cm(a: string): 2 }",
			"export class Box { cm(): 1 { return 1; } }\nexport interface Box { cm?(a: string): 2 }",
			"export class Box { cm(): 1 { return 1; } }\nexport interface Box { cm: string }",
			"export class Box { get cm(): 1 { return 1; } }\nexport interface Box { cm(a: string): 2 }",
			"export class Box<T> { cm(): 1 { return 1; } }\nexport interface Box<T> { cm(a: T): 2 }",
		]) {
			expect(
				statements(
					'import { Box } from "./other"; declare const b: Box; b.cm;',
					{ imports: { "./other": typesOf(text) } },
				),
				text,
			).toEqual(["b.cm => unknown"]);
		}
	});
});
