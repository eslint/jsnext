/**
 * @fileoverview What an operator makes of its operands' types. Every type here is one the
 * checker agrees with or is narrower than, and each program is also graded
 * against `ts.TypeChecker` through `fixtures/conformance.json`.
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

describe("the left operand of a logical operator", () => {
	it("passes no null or undefined through ??", () => {
		const code = `declare const s: string | null; declare const n: number | null | undefined; declare const v: void | string; declare const nul: null;
type Al = string | null; declare const al: Al; enum E { A, B } declare const e: E | undefined;
declare const lit: "a" | "" | 0 | false | null;
s ?? "x";
n ?? "d";
v ?? 1;
nul ?? 1;
al ?? 1;
e ?? "q";
lit ?? "z";
s ?? n ?? 1;`;

		expect(statements(code)).toEqual([
			's ?? "x" => string',
			'n ?? "d" => number | "d"',
			"v ?? 1 => string | 1",
			"nul ?? 1 => 1",
			"al ?? 1 => string | 1",
			'e ?? "q" => E | "q"',
			'lit ?? "z" => "a" | "" | 0 | false | "z"',
			"s ?? n ?? 1 => string | number",
		]);
	});

	it("passes nothing that is never true through ||", () => {
		const code = `declare const s: string | null; declare const u: string | undefined; declare const b: boolean; declare const nul: null;
declare const o: { a: 1 } | null; declare const lit: "a" | "" | 0 | false | null;
s || "x";
u || 1;
b || 1;
nul || 1;
o || 1;
lit || "z";
s || u || 1;`;

		expect(statements(code)).toEqual([
			's || "x" => string',
			"u || 1 => string | 1",
			"b || 1 => true | 1",
			"nul || 1 => 1",
			"o || 1 => { a: 1 } | 1",
			'lit || "z" => "a" | "" | 0 | "z"',
			"s || u || 1 => string | 1",
		]);
	});

	it("passes nothing that is never false through &&", () => {
		const code = `declare const s: string | null; declare const b: boolean; declare const o: { a: 1 } | null; declare const f: () => void;
declare const whole: { a: 1 };
b && 1;
o && 1;
s && 1;
f && 1;
whole && "x";`;

		expect(statements(code)).toEqual([
			"b && 1 => false | 1",
			"o && 1 => null | 1",
			"s && 1 => string | null | 1",
			"f && 1 => 1",
			'whole && "x" => "x"',
		]);
	});

	it("leaves what may go either way", () => {
		const code = `declare const un: unknown; declare const an: any; declare const str: string; declare let m: string | null;
function g<T extends string | null>(t: T, w: T | undefined) { t ?? 1; t || 1; w ?? 1; }
un ?? 1;
un || 1;
an ?? 1;
an || 1;
str || 1;
(m = null) ?? 1;`;

		expect(statements(code)).toEqual([
			"t ?? 1 => T | 1",
			"t || 1 => T | 1",
			"w ?? 1 => T | 1",
			"un ?? 1 => unknown",
			"un || 1 => unknown",
			"an ?? 1 => any",
			"an || 1 => any",
			"str || 1 => string | 1",
			"(m = null) ?? 1 => 1",
		]);
	});
});

describe("an array literal under an array pattern", () => {
	it("is a tuple where it is assigned to the pattern", () => {
		const code = `let a = 1; let b = "x"; let c: number | undefined; let rest: number[] = [];
declare const tup: [number, string]; declare const arr: number[];
[a, b] = [1, "x"];
[a, ...rest] = [1, 2, 3];
[a, [b]] = [1, ["x"]];
[a = 5, b] = [1, "x"];
[c] = [];
[, b] = [1, "x"];
[a] = [1, "extra"];
[a, b] = [1 as const, "x"];
[a, b] = [...tup];
[a, b] = [...arr, "s"];
[a, , b] = [1, , "x"];`;

		expect(statements(code)).toEqual([
			'[a, b] = [1, "x"] => [number, string]',
			"[a, ...rest] = [1, 2, 3] => [number, number, number]",
			'[a, [b]] = [1, ["x"]] => [number, [string]]',
			'[a = 5, b] = [1, "x"] => [number, string]',
			"[c] = [] => []",
			'[, b] = [1, "x"] => [number, string]',
			'[a] = [1, "extra"] => [number, string]',
			'[a, b] = [1 as const, "x"] => [1, string]',
			"[a, b] = [...tup] => [number, string]",
			'[a, b] = [...arr, "s"] => [...number[], string]',
			'[a, , b] = [1, , "x"] => [number, undefined, string]',
		]);
	});

	it("stays an array where the pattern has no position to read", () => {
		const code = `let rest: number[] = []; let a = 1; declare const arr: number[]; declare const tup: [number, string];
[...rest] = [1, 2];
[a] = [...arr];
[a] = arr;
[a] = tup;
[] = [1, "x"];`;

		expect(statements(code)).toEqual([
			"[...rest] = [1, 2] => number[]",
			"[a] = [...arr] => number[]",
			"[a] = arr => number[]",
			"[a] = tup => [number, string]",
			'[] = [1, "x"] => (number | string)[]',
		]);
	});

	it("binds the names of a declaration from the tuple", () => {
		const code = `declare const arr: string[]; declare const tup: [number, string];
const [k, ...r] = [1, 2, 3];
const [f, g] = [...tup];
const [i, j] = [...arr, 1];
const [h1, , h3] = [1, , "x"];
const [t1, ...t2] = [...tup];
const [...all] = [1, "x"];
const [[...in1], in2] = [[1, "x"], true];
let [m1, [m2]] = [1, ["x"]];
k; r; f; g; i; j; h1; h3; t1; t2; all; in1; in2; m1; m2;`;

		expect(statements(code)).toEqual([
			"k => number",
			"r => [number, number]",
			"f => number",
			"g => string",
			"i => string | number",
			"j => string | number",
			"h1 => number",
			"h3 => string",
			"t1 => number",
			"t2 => [string]",
			"all => (number | string)[]",
			"in1 => (number | string)[]",
			"in2 => boolean",
			"m1 => number",
			"m2 => string",
		]);
	});
});
