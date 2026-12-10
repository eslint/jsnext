/**
 * @fileoverview The type of an element read off a type the standard
 * library declares with an index signature: `words[i]` for an
 * `Int32Array`, `found[0]` for a `RegExpMatchArray`.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";

/**
 * The type of every expression statement of a program.
 * @param code The program's text.
 * @returns Each statement's type, as the queries print it.
 */
function statements(code: string): string[] {
	const parsed = parse(code, { source: true, sourceType: "script" });
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "script" }));
	const queries = new Types(types, parsed);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
		}
	}

	return found;
}

const KEYS = `declare const i: number; declare const s: string;
`;

describe("an element of a type the standard library declares", () => {
	it("is what a typed array's index signature says", () => {
		expect(
			statements(`${KEYS}declare const w: Int32Array; declare const u8: Uint8Array;
declare const f64: Float64Array; declare const b64: BigInt64Array; declare const cl: Uint8ClampedArray;
w[i]; w[0]; u8[i]; f64[i + 1]; b64[i]; cl[i]; new Int32Array(4)[0]; Float64Array.from([1])[i];`),
		).toEqual([
			"number",
			"number",
			"number",
			"number",
			"bigint",
			"number",
			"number",
			"number",
		]);
	});

	it("is the signature's type for the reference's type arguments", () => {
		expect(
			statements(`${KEYS}declare const al: ArrayLike<string>; declare const pl: ArrayLike<Promise<number>>;
declare const nested: ArrayLike<ArrayLike<string>>;
al[i]; al[0]; pl[0]; nested[0]; nested[0][i];`),
		).toEqual([
			"string",
			"string",
			"Promise<number>",
			"ArrayLike<string>",
			"string",
		]);
	});

	it("is found in a base the library's interface extends", () => {
		expect(
			statements(`${KEYS}declare const m: RegExpMatchArray; declare const tsa: TemplateStringsArray;
declare const args: IArguments;
m[0]; m[i]; m["0"]; tsa[0]; tsa[i]; args[0]; args[i]; "abc".match(/b/)![0]; /b/.exec("abc")![i];`),
		).toEqual([
			"string",
			"string",
			"string",
			"string",
			"string",
			"any",
			"any",
			"string",
			"string",
		]);
	});

	it("is found through a class or an interface that extends the library's", () => {
		expect(
			statements(`${KEYS}interface Mine extends Int32Array { extra: 1 }
class Bytes extends Uint8Array { more = 1 }
declare const mine: Mine; declare const bytes: Bytes;
function f<T extends Uint16Array>(t: T) { return t[i]; }
mine[i]; mine[0]; mine.extra; bytes[i]; bytes[0]; f;`),
		).toEqual([
			"number",
			"number",
			"1",
			"number",
			"number",
			"(T) => number",
		]);
	});

	it("is read through a union and an optional chain", () => {
		expect(
			statements(`${KEYS}declare const u: Int32Array | string[]; declare const o: Int32Array | undefined;
u[i]; u[0]; o?.[i]; o?.[0];`),
		).toEqual([
			"string | number",
			"string | number",
			"number | undefined",
			"number | undefined",
		]);
	});

	it("types what is bound to it and what is written to it", () => {
		expect(
			statements(`${KEYS}declare const w: Int32Array;
const y = w[i]; let z = w[0]; const [a] = w;
y; z; a; w[i]++; w[0] += 2; w[i] + 1; w[i] ?? 0;`),
		).toEqual([
			"number",
			"number",
			"number",
			"number",
			"number",
			"number",
			"number",
		]);
	});

	it("is unknown where no signature covers the key", () => {
		expect(
			statements(`${KEYS}declare const w: Int32Array; declare const map: Map<string, number>;
declare const dv: DataView; declare const g: Generator<number>;
w[s]; w[-1]; w[1.5]; map[0]; dv[0]; g[0]; w["length"];`),
		).toEqual([
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"unknown",
			"number",
		]);
	});
});
