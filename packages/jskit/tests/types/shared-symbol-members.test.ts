/**
 * @fileoverview A member under a symbol another file made,
 * `interface I { [key]: 1 }` for a `key` that file exports: read and
 * listed in a file that imports the symbol from the file that made it,
 * under its own name or another.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferProgramTypes,
	parse,
	toAST,
	toTypeTree,
	Types,
} from "../../src/index.js";

/**
 * What the queries say of every expression statement of a program's
 * `/main.ts`.
 * @param sources Each file's text, by path. A specifier `./x` means the
 *      file `/x.ts`.
 * @returns For each statement, its type and its property names.
 */
function answers(
	sources: Record<string, string>,
): { type: string; names: string[] | null }[] {
	const files = inferProgramTypes(["/main.ts"], {
		resolve(specifier) {
			return specifier.startsWith("./")
				? `/${specifier.slice(2)}.ts`
				: null;
		},
		read(id) {
			if (!(id in sources)) {
				return null;
			}

			const parsed = parse(sources[id], { source: true });

			return { parsed, scope: analyze(parsed, { sourceType: "module" }) };
		},
	});
	const main = files.get("/main.ts")!;
	const queries = new Types(main.types, main.parsed);
	const found: { type: string; names: string[] | null }[] = [];

	for (const statement of toAST(main.parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push({
				type: queries.typeToString(statement.expression as never),
				names: queries.getPropertyNames(statement.expression),
			});
		}
	}

	return found;
}

const KEYS = `export const theirs: unique symbol = Symbol(); export const made = Symbol("m");`;

describe("a member under a symbol another file made", () => {
	it("is read and listed for an interface of that file", () => {
		expect(
			answers({
				"/main.ts": `import { theirs, made, I } from "./other";
declare const i: I; i[theirs]; i[made]; i.plain; i;`,
				"/other.ts": `${KEYS}
export interface I { [theirs]: 1; plain: 2; [made]: 3 }`,
			}),
		).toEqual([
			{ type: "1", names: expect.any(Array) },
			{ type: "3", names: expect.any(Array) },
			{ type: "2", names: expect.any(Array) },
			{ type: "I", names: ["plain", "[theirs]", "[made]"] },
		]);
	});

	it("is read for a class, a class that extends it, and a generic interface", () => {
		expect(
			answers({
				"/main.ts": `import { theirs, C, G } from "./other";
class D extends C {} declare const g: G<string>;
new C()[theirs]; new D()[theirs]; g[theirs]; new C(); new D(); g;`,
				"/other.ts": `${KEYS}
export class C { [theirs] = "x"; m() {} }
export interface G<V> { [theirs]?: V; g: V }`,
			}).map(answer => [answer.type, answer.names?.at(-1) ?? null]),
		).toEqual([
			["string", expect.any(String)],
			["string", expect.any(String)],
			["string | undefined", null],
			["C", "[theirs]"],
			["D", "[theirs]"],
			["G<string>", "[theirs]"],
		]);
	});

	it("names a member this file declares under it", () => {
		expect(
			answers({
				"/main.ts": `import { theirs } from "./other";
interface J { [theirs]: 1; p: 2 } declare const j: J; const o = { [theirs]: 5, q: 1 };
type L = { [theirs]: "l" }; declare const l: L;
j[theirs]; o[theirs]; l[theirs]; j; o; l; theirs;`,
				"/other.ts": KEYS,
			}).map(answer => [answer.type, answer.names]),
		).toEqual([
			["1", expect.any(Array)],
			["number", expect.any(Array)],
			['"l"', expect.any(Array)],
			["J", ["p", "[theirs]"]],
			["{ q: number }", ["[theirs]", "q"]],
			["L", ["[theirs]"]],
			["unique symbol", expect.any(Array)],
		]);
	});

	it("comes before an index signature, which reads any other symbol", () => {
		const [member, , whole] = answers({
			"/main.ts": `import { theirs, made, I } from "./other";
declare const i: I; i[theirs]; i[made]; i;`,
			"/other.ts": `${KEYS}
export interface I { [theirs]: 1; [k: symbol]: 1 | 2 }`,
		});

		expect(member.type).toBe("1");
		expect(whole.names).toEqual(["[theirs]"]);
	});

	it("is read and listed under the name that file exports, whatever the import calls it", () => {
		expect(
			answers({
				"/main.ts": `import { theirs as t, made as m, I, C } from "./other";
declare const i: I; interface J { [t]: 2; j: 1 } declare const j: J;
interface E extends I { e: 1 } declare const e: E;
const o = { [t]: 3 }; class K { [t] = 4; static [t] = "s" }
i[t]; i[m]; j[t]; e[t]; o[t]; new C()[t]; new K()[t]; K[t]; i; j; e; o; new K();`,
				"/other.ts": `${KEYS}
export interface I { [theirs]: 1; plain: 2; [made]: 3 }
export class C { [theirs] = "x" }`,
			}).map(answer => [answer.type, answer.names]),
		).toEqual([
			["1", expect.any(Array)],
			["3", expect.any(Array)],
			["2", expect.any(Array)],
			["1", expect.any(Array)],
			["number", expect.any(Array)],
			["string", expect.any(Array)],
			["number", expect.any(Array)],
			["string", expect.any(Array)],
			["I", ["plain", "[theirs]", "[made]"]],
			["J", ["j", "[theirs]"]],
			["E", ["e", "plain", "[theirs]", "[made]"]],
			[expect.any(String), ["[theirs]"]],
			["K", ["[theirs]"]],
		]);
	});

	it("is not known where the name it is exported by names two symbols here", () => {
		const other = `${KEYS}
export interface I { [theirs]: 1; plain: 2 }`;
		const unknown = [
			{ type: "unknown", names: null },
			{ type: "I", names: null },
		];

		// A constant of this file with the exported name.
		expect(
			answers({
				"/main.ts": `import { theirs as t, I } from "./other";
const theirs = Symbol(); declare const i: I; i[t]; i;`,
				"/other.ts": other,
			}),
		).toEqual(unknown);

		// The one symbol imported twice is one symbol all the same.
		expect(
			answers({
				"/main.ts": `import { theirs as t, theirs, I } from "./other";
declare const i: I; i[t]; i;`,
				"/other.ts": other,
			}),
		).toEqual([
			{
				type: "1",
				names: [
					"toString",
					"toFixed",
					"toExponential",
					"toPrecision",
					"valueOf",
					"toLocaleString",
				],
			},
			{ type: "I", names: ["plain", "[theirs]"] },
		]);

		// Two files' symbols of one name.
		expect(
			answers({
				"/main.ts": `import { theirs as a, I } from "./other";
import { theirs as b } from "./third"; const kept = { [b]: 1 };
declare const i: I; i[a]; i;`,
				"/other.ts": other,
				"/third.ts": KEYS,
			}),
		).toEqual(unknown);
	});

	it("is read through a file that exports the symbol again under its name", () => {
		const other = `${KEYS}
export interface I { [theirs]: 1; plain: 2 }
export type T<V> = { [theirs]: V; a: 2 };`;
		const main = `import { theirs, I, T } from "./mid";
declare const i: I; declare const t: T<string>; i[theirs]; i; t[theirs];`;
		const known = [
			{ type: "1", names: expect.any(Array) },
			{ type: "I", names: ["plain", "[theirs]"] },
			{ type: "string", names: expect.any(Array) },
		];

		// By name, with `export *`, and by an import exported again.
		for (const mid of [
			`export { theirs, I, T } from "./other";`,
			`export * from "./other";`,
			`import { theirs, I, T } from "./other"; export { theirs, I, T };`,
			`import { theirs as mine } from "./other"; export { mine as theirs }; export { I, T } from "./other";`,
		]) {
			expect(
				answers({
					"/main.ts": main,
					"/mid.ts": mid,
					"/other.ts": other,
				}),
			).toEqual(known);
		}

		// And through two of them.
		expect(
			answers({
				"/main.ts": main,
				"/mid.ts": `export * from "./inner";`,
				"/inner.ts": `export { theirs, I, T } from "./other";`,
				"/other.ts": other,
			}),
		).toEqual(known);

		// A member the file between declares under it is under it too.
		expect(
			answers({
				"/main.ts": `import { theirs, K } from "./mid";
declare const k: K; k[theirs]; k;`,
				"/mid.ts": `import { theirs } from "./other"; export { theirs };
export interface K { [theirs]: 3 }`,
				"/other.ts": other,
			}),
		).toEqual([
			{ type: "3", names: expect.any(Array) },
			{ type: "K", names: ["[theirs]"] },
		]);
	});

	it("is read off a type alias of the file that made the symbol", () => {
		const other = `${KEYS}
export type T = { [theirs]?: 1; a: 2 }; export type U = { [theirs]: 1 } | { [theirs]: 2 };
export type W = { [Symbol.toPrimitive]: 1 };`;

		expect(
			answers({
				"/main.ts": `import { theirs as mine, T, U, W } from "./other";
declare const t: T; declare const u: U; declare const w: W;
t[mine]; u[mine]; w[Symbol.toPrimitive];`,
				"/other.ts": other,
			}).map(answer => answer.type),
		).toEqual(["1 | undefined", "1 | 2", "unknown"]);

		// Not under a symbol of this file's own.
		expect(
			answers({
				"/main.ts": `import { T } from "./other";
const theirs: unique symbol = Symbol(); declare const t: T; t[theirs];`,
				"/other.ts": other,
			}).map(answer => answer.type),
		).toEqual(["unknown"]);
	});

	it("is not known through another file, though it is under a name the file exports it by besides its own", () => {
		const other = `${KEYS}
export interface I { [theirs]: 1; plain: 2 }`;
		const unknown = [
			{ type: "unknown", names: null },
			{ type: "I", names: null },
		];

		// Exported under another name by the file that made it.
		expect(
			answers({
				"/main.ts": `import { pub as t, I } from "./other";
declare const i: I; i[t]; i;`,
				"/other.ts": `${other}\nexport { theirs as pub };`,
			}),
		).toEqual([
			{
				type: "1",
				names: [
					"toString",
					"toFixed",
					"toExponential",
					"toPrecision",
					"valueOf",
					"toLocaleString",
				],
			},
			{ type: "I", names: ["plain", "[theirs]"] },
		]);

		// Exported again under another name by a file between.
		expect(
			answers({
				"/main.ts": `import { pub, I } from "./mid";
declare const i: I; i[pub]; i;`,
				"/mid.ts": `export { theirs as pub, I } from "./other";`,
				"/other.ts": other,
			}).map(answer => [answer.type, answer.names?.at(-1)]),
		).toEqual([
			["1", "toLocaleString"],
			["I", "[theirs]"],
		]);

		// A file between that makes a symbol of the name itself.
		expect(
			answers({
				"/main.ts": `import { theirs, I } from "./mid";
declare const i: I; i[theirs]; i;`,
				"/mid.ts": `export { I } from "./other";
export const theirs: unique symbol = Symbol();`,
				"/other.ts": other,
			}),
		).toEqual(unknown);

		// Two files between that the name comes through.
		expect(
			answers({
				"/main.ts": `import { theirs, I } from "./mid";
declare const i: I; i[theirs]; i;`,
				"/mid.ts": `export * from "./other"; export * from "./twin";`,
				"/other.ts": other,
				"/twin.ts": `export const theirs: unique symbol = Symbol();`,
			}),
		).toEqual(unknown);

		// The symbol from the file that made it, the type from another.
		expect(
			answers({
				"/main.ts": `import { theirs } from "./other"; import { I } from "./mid";
declare const i: I; i[theirs]; i;`,
				"/mid.ts": `import { theirs } from "./other";
export interface I { [theirs]: 1; [k: symbol]: 2 }`,
				"/other.ts": KEYS,
			}),
		).toEqual(unknown);

		// Another symbol of the name in this file.
		expect(
			answers({
				"/main.ts": `import { theirs, I } from "./other";
function f() { const theirs = Symbol(); return theirs; }
declare const i: I; i[theirs]; i;`,
				"/other.ts": other,
			}),
		).toEqual(unknown);
	});

	it("is not the symbol of its name in a third file", () => {
		expect(
			answers({
				"/main.ts": `import { key } from "./a"; import { I } from "./b";
declare const i: I; i[key]; i;`,
				"/a.ts": `export const key: unique symbol = Symbol();`,
				"/b.ts": `export const key: unique symbol = Symbol();
export interface I { [key]: 1; [k: symbol]: 1 | 2 }`,
			}),
		).toEqual([
			{ type: "unknown", names: null },
			{ type: "I", names: null },
		]);
	});

	it("is named for its constant by an export under another symbol's name", () => {
		expect(
			answers({
				"/main.ts": `import { theirs, I } from "./other";
declare const i: I; i[theirs]; i;`,
				"/other.ts": `const hidden: unique symbol = Symbol();
export function f() { const theirs: unique symbol = Symbol(); return theirs; }
export { hidden as theirs };
export interface I { [hidden]: 1 }`,
			}),
		).toEqual([
			{
				type: "1",
				names: [
					"toString",
					"toFixed",
					"toExponential",
					"toPrecision",
					"valueOf",
					"toLocaleString",
				],
			},
			{ type: "I", names: ["[hidden]"] },
		]);
	});
});

describe("an export that is a symbol the file made", () => {
	/**
	 * The meaning each export of a file is listed with.
	 * @param code The file's text.
	 * @param far The text of the file it imports from.
	 * @returns Each export's name, to its meaning.
	 */
	function meanings(
		code: string,
		far = `export const far: unique symbol = Symbol();`,
	): Record<string, string[]> {
		const parsed = parse(code, { source: true });
		const scope = analyze(parsed, { sourceType: "module" });
		const files = inferProgramTypes(["/main.ts"], {
			resolve: specifier => `/${specifier.slice(2)}.ts`,
			read: id =>
				id === "/main.ts"
					? { parsed, scope }
					: (() => {
							const other = parse(far, { source: true });

							return {
								parsed: other,
								scope: analyze(other, { sourceType: "module" }),
							};
						})(),
		});
		const tree = toTypeTree(files.get("/main.ts")!.types, parsed, scope);

		return Object.fromEntries(
			tree.exports.map(entry => [entry.name, entry.meaning]),
		);
	}

	it("says so under the symbol's own name alone", () => {
		expect(
			meanings(
				`export const own: unique symbol = Symbol(); const inner = Symbol(); export { inner as outer, inner };
export const plain = 1; export let loose = Symbol(); import { far } from "./far"; export { far };`,
			),
		).toEqual({
			own: ["value", "symbol"],
			outer: ["value"],
			inner: ["value", "symbol"],
			plain: ["value"],
			loose: ["value"],
			far: ["value", "symbol"],
		});
	});

	it("says so for one exported again, under the name it has there", () => {
		const far = `export const far: unique symbol = Symbol(); export const near: unique symbol = Symbol();
export const dup: unique symbol = Symbol();`;

		expect(
			meanings(
				`export { far, near as other } from "./far"; const dup = Symbol(); export { dup as mine };
export { dup } from "./far";`,
				far,
			),
		).toEqual({
			far: ["value", "symbol"],
			other: ["value"],
			mine: ["value"],
			dup: ["value"],
		});
	});
});

describe("a member under a symbol that is a file's first string", () => {
	it("is listed", () => {
		const code = `declare const k: unique symbol;
type T = { [k]: 1; a: 2 };
declare const t: T; t;`;
		const parsed = parse(code);
		const scope = analyze(parsed, { sourceType: "module" });
		const files = inferProgramTypes(["/main.ts"], {
			resolve: () => null,
			read: () => ({ parsed, scope }),
		});
		const queries = new Types(files.get("/main.ts")!.types, parsed);
		const start = code.lastIndexOf("t;");

		expect(
			queries.getPropertyNames({
				type: "Identifier",
				start,
				end: start + 1,
			}),
		).toEqual(["a", "[k]"]);
	});
});
