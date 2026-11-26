/**
 * @fileoverview Calls written above the function they call: a function declared further
 * down the file is typed when the call is reached, so the call and what is
 * worked out from it have its return type. Each program is also graded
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

describe("a call to a function declared further down", () => {
	it("types what is worked out from the call", () => {
		const code = `function uses() { const v = late(); return v; }
function chain() { return uses() + 1; }
function obj() { const o = { a: late2(), b: [late()] }; return o.a.length; }
const first = uses();
const late = () => 1;
function late2() { return "s"; }
export function exp() { return expLater().x; }
export const expLater = () => ({ x: 1 });
function deep0() { return deep1(); } function deep1() { return deep2(); } function deep2() { return 3; }
uses; chain; obj; first; exp; deep0;`;

		expect(statements(code)).toEqual([
			"uses => () => number",
			"chain => () => number",
			"obj => () => number",
			"first => number",
			"exp => () => number",
			"deep0 => () => number",
		]);
	});

	it("types the function again in its place where it read what the walk had not reached", () => {
		const code = `main();
const CONFIG = { x: 1, name: "s" };
class Later { v = 1; m() { return helper2(this); } }
enum E { A, B }
function main() { CONFIG.x; const l = new Later(); l.v; E.A; return cfgName(); }
function cfgName() { return CONFIG.name; }
function helper2(k: Later) { return k.v; }
function early() { return viaK(); }
const k = 5;
function viaK() { return k; }
main; cfgName; helper2; early; new Later().m;`;

		expect(statements(code)).toEqual([
			"main() => string",
			"CONFIG.x => number",
			"l.v => number",
			"E.A => E.A",
			"main => () => string",
			"cfgName => () => string",
			"helper2 => (Later) => number",
			"early => () => number",
			"new Later().m => () => number",
		]);
	});

	it("leaves functions that call themselves or each other to the late pass", () => {
		const code = `function rec(n: number): string { return n ? rec(n - 1) : mutA(); }
function mutA() { return mutB(); }
function mutB(): string { return mutA(); }
function again() { return 1 > 0 ? 1 : again(); }
let notConst = () => 1;
function nc() { return notConst(); }
function gen() { return id(1); }
function id<T>(x: T) { return x; }
rec; mutA; again; nc; gen;`;

		expect(statements(code)).toEqual([
			"rec => (number) => string",
			"mutA => () => string",
			"again => () => ?",
			"nc => () => number",
			"gen => () => number",
		]);
	});

	it("types it with nothing of where the call stands", () => {
		const code = `class K { v = 1; m() { const r = helper(this); return r; } }
function helper(k: K) { return k.v; }
function narrowed(x: string | null) { if (x !== null) { return len(x); } return 0; }
function len(s: string) { return s.length; }
declare const o: { p?: { q(): number } };
function chained() { return o.p?.q() ?? after(); }
function after() { return this; }
let counter = 0;
function bump() { counter = counter + step(); return counter; }
function step() { return 1; }
narrowed; chained; bump; new K().m;`;

		expect(statements(code)).toEqual([
			"counter = counter + step() => number",
			"narrowed => (string | null) => number",
			"chained => () => ?",
			"bump => () => number",
			"new K().m => () => number",
		]);
	});
});
