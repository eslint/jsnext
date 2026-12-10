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
