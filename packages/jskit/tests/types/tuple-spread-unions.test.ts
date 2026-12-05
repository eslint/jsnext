/**
 * @fileoverview A tuple that spreads a union of tuples: `[1, ...U]`, for
 * a `type U = [2] | [3, 4]`, is `[1, 2] | [1, 3, 4]`, a tuple for each
 * the union holds, and the tuples it is left as written for.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";

/**
 * The type of every expression statement of a program.
 * @param code The program's text.
 * @returns Each statement's type, as the queries print it.
 */
function statements(code: string): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "module" }));
	const queries = new Types(types, parsed);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
		}
	}

	return found;
}

describe("a tuple that spreads a union of tuples", () => {
	it("is a tuple for each tuple of the union", () => {
		expect(
			statements(`type U = [2] | [3, 4];
declare const a: [1, ...U];
declare const b: [...U, 1];
declare const e: [0, ...([2] | [3, 4])];
a; a.length; a[0]; a[1]; b; b.length; b[0]; e; e.length;`),
		).toEqual([
			"[1, 2] | [1, 3, 4]",
			"2 | 3",
			"1",
			"2 | 3",
			"[2, 1] | [3, 4, 1]",
			"2 | 3",
			"2 | 3",
			"[0, 2] | [0, 3, 4]",
			"2 | 3",
		]);
	});

	it("turns the first union slowest where two are spread", () => {
		expect(
			statements(`type U = [2] | [3, 4];
type V = [5] | [6];
declare const d: [...U, ...V];
d; d.length;`),
		).toEqual(["[2, 5] | [2, 6] | [3, 4, 5] | [3, 4, 6]", "2 | 3"]);
	});

	it("holds a tuple two choices make once", () => {
		expect(
			statements(`type U = [1] | [1, 1];
declare const d: [...U, ...U];
d; d.length;`),
		).toEqual(["[1, 1] | [1, 1, 1] | [1, 1, 1, 1]", "2 | 3 | 4"]);
	});

	it("reads a name declared after it, a name for a name, and readonly", () => {
		expect(
			statements(`declare const a: [1, ...Later];
type Later = Inner | [9];
type Inner = [2] | readonly [3, 4];
declare const r: readonly [1, ...Later];
a; r; r.length;`),
		).toEqual([
			"[1, 2] | [1, 3, 4] | [1, 9]",
			"readonly [1, 2] | readonly [1, 3, 4] | readonly [1, 9]",
			"2 | 3",
		]);
	});

	it("keeps the markers of the tuples it spreads", () => {
		expect(
			statements(`type U = [2?] | [3, ...string[]];
declare const a: [1, ...U];
a; a.length;`),
		).toEqual(["[1, 2?] | [1, 3, ...string[]]", "number"]);
	});

	it("is the tuple a rest parameter is typed as", () => {
		expect(
			statements(`type U = [2] | [3, 4];
function h(...args: [1, ...U]) { return args; }
h(1, 2);`),
		).toEqual(["[1, 2] | [1, 3, 4]"]);
	});

	it("is left as written where a constituent is no tuple", () => {
		expect(
			statements(`type W = [2] | string[];
interface Arr extends Array<number> {}
declare const f: [1, ...W];
declare const g: [1, ...([2] | Arr)];
f; f.length; g;`),
		).toEqual(["[1, ...W]", "number", "[1, ...[2] | Arr]"]);
	});

	it("is left as written where one tuple would be laid out again", () => {
		expect(
			statements(`type U = [2] | [3?];
declare const a: [...U, 1];
a; a.length;`),
		).toEqual(["[...U, 1]", "number"]);
	});

	it("is left as written where there are too many tuples", () => {
		expect(
			statements(`type U = [1] | [2] | [3] | [4] | [5];
declare const a: [...U, ...U];
declare const b: [...U, 0, ...U];
a.length; b.length; b;`),
		).toEqual(["number", "number", "[...U, 0, ...U]"]);
	});
});

describe("a position past the end of a tuple in a union", () => {
	it("is not read as an element of the tuple", () => {
		expect(
			statements(`declare const u: [2] | [3, 4];
u[0]; u[1]; u.length;`),
		).toEqual(["2 | 3", "unknown", "1 | 2"]);
	});
});
