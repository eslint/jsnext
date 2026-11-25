/**
 * @fileoverview Namespaces: what a namespace exports, read as a member of its
 * value and as a qualified type name, for the namespaces a file declares and
 * the ones the standard library does. Each program here is also graded
 * against `ts.TypeChecker` through `fixtures/conformance.json`.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	EX_NAME,
	EX_TYPE,
	EX_VALUE,
	inferTypes,
	parse,
	TM_NAME,
	TM_TYPE,
	toAST,
	TY_MEMBER_COUNT,
	TY_MEMBER_FIRST,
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

describe("a namespace the file declares", () => {
	it("is read by what its declarations export, as values and as types", () => {
		const code = `namespace N { export const x = 1; export function f(): string { return ""; } export interface I { a: number } export class C { c = 1; static s = 2; } export namespace Inner { export const y = true; export interface Deep { d: string } } export enum E { A, B } export type T = string; const hidden = 1; export let v: I; export type G<X> = X[]; }
declare namespace D { const k: number; function g(): boolean; interface J { b: string } var J: JConstructor; interface JConstructor { new (n?: number): J; (n?: number): J; readonly prototype: J; of(): J } namespace Sub { const z: string; interface Z { zz: 1 } } }
namespace Twice { export const a = 1; } namespace Twice { export const b = "b"; export interface W { w: 1 } }
function merged() {} namespace merged { export const extra = 1; export interface Opts { o: 1 } }
N.x; N.f(); N.Inner.y; N.E.B; N.v; N.v.a; new N.C().c; N.C.s;
D.k; D.g(); new D.J(); new D.J().b; D.J.of().b; D.J(1); D.J.prototype; D.Sub.z;
Twice.a; Twice.b; merged.extra;
declare const i: N.I; i.a; declare const j: D.J; j.b; declare const t: N.T; t; declare const e: N.E; e; declare const c: N.C; c.c; declare const dp: N.Inner.Deep; dp.d; declare const z: D.Sub.Z; z.zz; declare const w: Twice.W; w.w; declare const g: N.G<string>; g; declare const op: merged.Opts; op.o;
export {};`;

		expect(statements(code)).toEqual([
			"N.x => 1",
			"N.f() => string",
			"N.Inner.y => true",
			"N.E.B => E.B",
			"N.v => I",
			"N.v.a => number",
			"new N.C().c => number",
			"N.C.s => number",
			"D.k => number",
			"D.g() => boolean",
			"new D.J() => J",
			"new D.J().b => string",
			"D.J.of().b => string",
			"D.J(1) => J",
			"D.J.prototype => J",
			"D.Sub.z => string",
			"Twice.a => 1",
			'Twice.b => "b"',
			"merged.extra => 1",
			"i.a => number",
			"j.b => string",
			"t => T",
			"e => E",
			"c.c => number",
			"dp.d => string",
			"z.zz => 1",
			"w.w => 1",
			"g => G<string>",
			"op.o => 1",
		]);
	});
});

describe("a namespace the standard library declares", () => {
	it("is read from the library's buffer, as values and as types", () => {
		const code = `new Intl.DateTimeFormat().format(new Date()); Intl.NumberFormat; new Intl.NumberFormat("en").format(1); Intl.getCanonicalLocales("en");
declare const fmt: Intl.DateTimeFormat; fmt.format(); fmt.resolvedOptions().locale; new Intl.Locale("en").language; new Intl.PluralRules().select(1); declare const opts: Intl.NumberFormatOptions; opts.style; declare const seg: Intl.Segments; seg;
Reflect.ownKeys({}); Reflect.has({}, "a"); Reflect.get({}, "a");
export {};`;

		expect(statements(code)).toEqual([
			"new Intl.DateTimeFormat().format(new Date()) => string",
			"Intl.NumberFormat => NumberFormatConstructor",
			'new Intl.NumberFormat("en").format(1) => string',
			'Intl.getCanonicalLocales("en") => string[]',
			"fmt.format() => string",
			"fmt.resolvedOptions().locale => string",
			'new Intl.Locale("en").language => string',
			'new Intl.PluralRules().select(1) => "zero" | "one" | "two" | "few" | "many" | "other"',
			"opts.style => ? | undefined",
			"seg => Segments",
			"Reflect.ownKeys({}) => (string | symbol)[]",
			'Reflect.has({}, "a") => boolean',
			'Reflect.get({}, "a") => ?',
		]);
	});
});

describe("what a namespace exports", () => {
	it("is written as the members of its object and of a record of its types", () => {
		const code = `export namespace N { export const x = 1; export interface I { a: number } export namespace Inner { export type T = string; const hidden = 1; } }
export namespace Empty { const hidden = 1; }`;
		const parsed = parse(code, { source: true });
		const scope = analyze(parsed, { sourceType: "module" });
		const types = inferTypes(parsed, scope);
		const reader = new TypesBufferReader(types);
		const queries = new Types(types, parsed);

		/**
		 * Lists a type's members.
		 * @param type The type's ID.
		 * @returns Each member's name and type, as text.
		 */
		function members(type: number): string[] {
			const first = reader.typeField(type, TY_MEMBER_FIRST);
			const count = reader.typeField(type, TY_MEMBER_COUNT);
			const listed: string[] = [];

			for (let i = 0; i < count; i++) {
				listed.push(
					`${reader.string(reader.memberField(first + i, TM_NAME))}: ${queries.typeToStringById(reader.memberField(first + i, TM_TYPE))}`,
				);
			}

			return listed;
		}

		const exported = new Map<string, number>();

		for (let i = 0; i < reader.exportCount; i++) {
			exported.set(reader.string(reader.exportField(i, EX_NAME)), i);
		}

		const n = exported.get("N") as number;
		const empty = exported.get("Empty") as number;
		const typeSide = reader.exportField(n, EX_TYPE);
		const inner = reader.memberField(
			reader.typeField(typeSide, TY_MEMBER_FIRST) + 1,
			TM_TYPE,
		);

		expect(members(reader.exportField(n, EX_VALUE))).toEqual([
			"x: 1",
			"Inner: Inner",
		]);
		expect(members(typeSide)).toEqual(["I: I", "Inner: Inner"]);
		expect(members(inner)).toEqual(["T: string"]);
		expect(members(reader.exportField(empty, EX_VALUE))).toEqual([]);
		expect(reader.exportField(empty, EX_TYPE)).toBe(0);
	});
});

describe("a namespace that merges with a function, a class, or an enum", () => {
	it("adds the values it exports to what the name holds", () => {
		const code = `function merged() { return 1; }
namespace merged { export const extra = 1; export let n: string; export function f(): boolean { return true; } }
merged.extra;
merged.n;
merged.f();
merged();
merged.missing;
class K { static s = 1; }
namespace K { export const more = "x"; export namespace In { export const deep = 2 } }
K.more;
K.s;
K.In.deep;
class L extends K {}
L.more;
enum E { A }
namespace E { export const z = true }
E.z;
E.A;
function ov(a: string): string;
function ov(a: number): number;
function ov(a: any): any { return a; }
namespace ov { export const tag = "t" }
ov.tag;
ov(1);
const same = merged;
same.extra;
function later() {}
later.before;
namespace later { export declare const before: number }`;

		expect(statements(code)).toEqual([
			"merged.extra => 1",
			"merged.n => string",
			"merged.f() => boolean",
			"merged() => number",
			"merged.missing => unknown",
			'K.more => "x"',
			"K.s => number",
			"K.In.deep => 2",
			'L.more => "x"',
			"E.z => true",
			"E.A => E.A",
			'ov.tag => "t"',
			"ov(1) => number",
			"same.extra => 1",
			"later.before => number",
		]);
	});
});
