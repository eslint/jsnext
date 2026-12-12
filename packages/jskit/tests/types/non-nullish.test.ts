/**
 * @fileoverview `isNonNullish()`: the claim that a value is neither `null`
 * nor `undefined`, made only of a type read to its end — which
 * `mayBeNullish()` answering `false` is not — and what a namespace import
 * binds, a module's object.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";

type Buffers = Record<string, ArrayBufferLike | null>;

/**
 * Infers a module's types.
 * @param code The module's text.
 * @param imports The buffers of the files it imports.
 * @returns The parse buffer and the type buffer.
 */
function infer(
	code: string,
	imports: Buffers = {},
): { parsed: ArrayBuffer; types: ArrayBuffer } {
	const parsed = parse(code, { source: true, sourceType: "module" });
	const types = inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		{ imports },
	);

	return { parsed, types };
}

/**
 * Asks one question of every expression statement of a module.
 * @param code The module's text.
 * @param ask The question.
 * @param files The text of each file it imports, by specifier.
 * @param given Whether `Types` is handed the buffers too.
 * @returns Each statement's answer.
 */
function answers<Answer>(
	code: string,
	ask: (queries: Types, node: never) => Answer,
	files: Record<string, string> = {},
	given = true,
): Answer[] {
	const imports: Buffers = {};

	for (const [specifier, text] of Object.entries(files)) {
		imports[specifier] = infer(text).types;
	}

	const { parsed, types } = infer(code, imports);
	const queries = new Types(types, parsed, given ? { imports } : {});
	const found: Answer[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(ask(queries, statement.expression as never));
		}
	}

	return found;
}

const nonNullish = (queries: Types, node: never): boolean =>
	queries.isNonNullish(node);

describe("isNonNullish()", () => {
	it("claims a primitive, a literal, and an object", () => {
		expect(
			answers(
				`enum Color { Red }
interface Shape { side: number }
class Box {}
declare const s: string; declare const n: 1; declare const b: boolean;
declare const big: bigint; declare const sym: symbol; declare const o: object;
declare const color: Color; declare const shape: Shape; declare const box: Box;
declare const lit: { a: 1 }; declare const fn: () => void;
declare const list: string[]; declare const pair: [string, number];
declare const date: Date; declare const map: Map<string, number>;
s; n; b; big; sym; o; color; shape; box; lit; fn; list; pair; date; map;`,
				nonNullish,
			),
		).toEqual(new Array(15).fill(true));
	});

	it("claims a union none of whose constituents is nullish", () => {
		expect(
			answers(
				`declare const a: string | number; declare const b: Date | string[];
declare const c: string | undefined; declare const d: Date | null;
declare const e: string | void;
a; b; c; d; e;`,
				nonNullish,
			),
		).toEqual([true, true, false, false, false]);
	});

	it("claims an intersection by a constituent that is not nullish", () => {
		expect(
			answers(
				`type Brand = { brand: true };
declare const a: string & Brand; declare const b: Brand & { more: 1 };
a; b;`,
				nonNullish,
			),
		).toEqual([true, true]);
	});

	it("claims nothing of a nullish type, any, unknown, or never", () => {
		expect(
			answers(
				`declare const a: null; declare const b: undefined; declare const c: void;
declare const d: any; declare const e: unknown; declare const f: never;
a; b; c; d; e; f;`,
				nonNullish,
			),
		).toEqual(new Array(6).fill(false));
	});

	it("claims nothing of a type it did not read to its end", () => {
		expect(
			answers(
				`declare function getId(name: string): string | undefined;
type Strict = (code: string) => boolean | null | undefined;
interface Settings { strict: boolean | Strict; rest: Date | null }
declare let a: ReturnType<typeof getId>;
declare let b: Settings["strict"] | ReturnType<Strict>;
declare let c: Parameters<Strict>[0];
declare let d: Missing;
a; b; c; d;`,
				nonNullish,
			),
		).toEqual([false, false, false, false]);
	});

	it("is not what mayBeNullish() answering false says", () => {
		const code = `declare function getId(name: string): string | undefined;
declare let a: ReturnType<typeof getId>; declare let b: string;
a; b;`;

		// Neither has a nullish constituent recorded.
		expect(
			answers(code, (queries, node) => queries.mayBeNullish(node)),
		).toEqual([false, false]);

		// Only the one read to its end is known to have none.
		expect(answers(code, nonNullish)).toEqual([false, true]);
	});

	it("reads a type parameter by its constraint", () => {
		expect(
			answers(
				`function f<T, U extends string, V extends string | null>(t: T, u: U, v: V) {
	return [t, u, v];
}
function g<U extends string>(u: U) { return u; }
g;`,
				nonNullish,
			),
		).toEqual([true]);

		const parsed = parse(
			`function f<T, U extends string, V extends string | null>(t: T, u: U, v: V) { t; u; v; }`,
			{ source: true, sourceType: "module" },
		);
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const body = (
			toAST(parsed).body[0] as never as {
				body: { body: { expression: never }[] };
			}
		).body.body;

		expect(
			body.map(statement => queries.isNonNullish(statement.expression)),
		).toEqual([false, true, false]);
	});

	it("answers false for a node with no recorded type", () => {
		expect(answers(`missing;`, nonNullish)).toEqual([false]);
	});
});

describe("what a namespace import binds", () => {
	const other = `export const one = 1; export function two() {}`;

	it("is an object that is not nullish", () => {
		const code = `import * as ns from "./other"; ns;`;

		expect(answers(code, nonNullish, { "./other": other })).toEqual([true]);
		expect(
			answers(
				code,
				(queries, node) => [
					queries.isTypeOf(node, "object"),
					queries.isTypeOf(node, "function"),
				],
				{ "./other": other },
			),
		).toEqual([[true, false]]);
	});

	it("is so where an export * hides which names it has", () => {
		expect(
			answers(
				`import * as ns from "./other"; ns;`,
				(queries, node) => [
					queries.isNonNullish(node),
					queries.isTypeOf(node, "object"),
					queries.getPropertyNames(node),
				],
				{ "./other": `export * from "./more"; export const one = 1;` },
			),
		).toEqual([[true, true, null]]);
	});

	it("claims nothing of a file that assigns its exports", () => {
		expect(
			answers(
				`import * as ns from "./other"; ns;`,
				(queries, node) => [
					queries.isNonNullish(node),
					queries.isTypeOf(node, "object"),
				],
				{ "./other": `function make() {} export = make;` },
			),
		).toEqual([[false, false]]);
	});

	it("claims nothing where the file's buffer is not given", () => {
		const ask = (queries: Types, node: never): boolean[] => [
			queries.isNonNullish(node),
			queries.isTypeOf(node, "object"),
		];

		expect(
			answers(
				`import * as ns from "./other"; ns;`,
				ask,
				{ "./other": other },
				false,
			),
		).toEqual([[false, false]]);
		expect(answers(`import * as ns from "pkg"; ns;`, ask)).toEqual([
			[false, false],
		]);
	});

	it("claims nothing of a default or a named import", () => {
		expect(
			answers(
				`import one, { two } from "./other"; one; two;`,
				nonNullish,
				{
					"./other": `declare const one: Unknown; export default one; export declare const two: Unknown;`,
				},
			),
		).toEqual([false, false]);
	});
});
