/**
 * @fileoverview A symbol another file made, reached by two imports: the
 * symbol through a file that exports it again, under any name, and a
 * type with a member under it from the file that made it. The two are
 * the one symbol where the program is told which specifiers mean one
 * file, which `inferProgramTypes()` works out and `inferTypes()` takes
 * as `sameFiles`.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferProgramTypes,
	inferTypes,
	parse,
	toAST,
	Types,
} from "../../src/index.js";

/**
 * What the queries say of every expression statement of a file.
 * @param types The file's type buffer.
 * @param parsed Its parse buffer.
 * @returns For each statement, its type and its property names.
 */
function statements(
	types: ArrayBuffer,
	parsed: ArrayBuffer,
): { type: string; names: string[] | null }[] {
	const queries = new Types(types, parsed);
	const found: { type: string; names: string[] | null }[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push({
				type: queries.typeToString(statement.expression as never),
				names: queries.getPropertyNames(statement.expression),
			});
		}
	}

	return found;
}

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

	return statements(main.types, main.parsed as ArrayBuffer);
}

/**
 * The type of every expression statement of a program's `/main.ts`.
 * @param sources Each file's text, by path.
 * @returns The types, in order.
 */
function typesOf(sources: Record<string, string>): string[] {
	return answers(sources).map(answer => answer.type);
}

const MADE = `export const key = Symbol("k");
export interface I { [key]: 1; plain: 2 }`;

describe("a symbol reached through a file that exports it again", () => {
	it("is the symbol of a type from the file that made it", () => {
		expect(
			answers({
				"/main.ts": `import { key } from "./between"; import { I } from "./made";
declare const i: I; i[key]; i;`,
				"/between.ts": `export { key } from "./made";`,
				"/made.ts": MADE,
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
			{ type: "I", names: ["plain", "[key]"] },
		]);

		// Every name of the file, exported again.
		expect(
			typesOf({
				"/main.ts": `import { key } from "./between"; import { I } from "./made";
declare const i: I; i[key];`,
				"/between.ts": `export * from "./made";`,
				"/made.ts": MADE,
			}),
		).toEqual(["1"]);
	});

	it("is that symbol under another name", () => {
		const found = answers({
			"/main.ts": `import { theirs } from "./between"; import { I, key } from "./made";
declare const i: I; i[theirs]; i[key]; i;`,
			"/between.ts": `export { key as theirs } from "./made";`,
			"/made.ts": MADE,
		});

		expect(found.map(answer => answer.type)).toEqual(["1", "1", "I"]);
		expect(found[2].names).toEqual(["plain", "[key]"]);
	});

	it("is followed through every file between that the program imports", () => {
		expect(
			typesOf({
				"/main.ts": `import { c } from "./second"; import { b } from "./first";
import { I } from "./made";
declare const i: I; i[c]; i[b];`,
				"/second.ts": `export { b as c } from "./first";`,
				"/first.ts": `export { key as b } from "./made";`,
				"/made.ts": MADE,
			}),
		).toEqual(["1", "1"]);
	});

	it("is the symbol the name leads to, whatever else has the name", () => {
		const made = `export const a = Symbol("a"); export const b = Symbol("b");
export interface I { [a]: 1; [b]: 2 }`;

		// The other symbol's name.
		expect(
			typesOf({
				"/main.ts": `import { a } from "./between"; import { I, b } from "./made";
declare const i: I; i[a]; i[b];`,
				"/between.ts": `export { b as a } from "./made";`,
				"/made.ts": made,
			}),
		).toEqual(["2", "2"]);

		// Each under the other's.
		expect(
			typesOf({
				"/main.ts": `import { a, b } from "./between"; import { I } from "./made";
declare const i: I; i[a]; i[b];`,
				"/between.ts": `export { b as a, a as b } from "./made";`,
				"/made.ts": made,
			}),
		).toEqual(["2", "1"]);
	});

	it("names the members of this file's own types", () => {
		expect(
			typesOf({
				"/main.ts": `import { theirs } from "./between"; import { key } from "./made";
interface M { [theirs]: 4 } declare const m: M; m[key];
const o = { [theirs]: 1 as const, x: 3 }; o[key];`,
				"/between.ts": `export { key as theirs } from "./made";`,
				"/made.ts": MADE,
			}),
		).toEqual(["4", "1"]);
	});

	it("is read off a class and an object of the file that made it", () => {
		expect(
			typesOf({
				"/main.ts": `import { theirs } from "./between"; import { C, o } from "./made";
new C()[theirs]; o[theirs];`,
				"/between.ts": `export { key as theirs } from "./made";`,
				"/made.ts": `export const key = Symbol("k");
export class C { [key] = 1 as const }
export const o = { [key]: 2 as const };`,
			}),
		).toEqual(["1", "2"]);
	});

	it("is followed through files the program does not itself import", () => {
		// The file between the two is none the program imports.
		expect(
			typesOf({
				"/main.ts": `import { c } from "./second"; import { I } from "./made";
declare const i: I; i[c];`,
				"/second.ts": `export { b as c } from "./first";`,
				"/first.ts": `export { key as b } from "./made";`,
				"/made.ts": MADE,
			}),
		).toEqual(["1"]);

		// Nor is the file that made it, and the type comes the same way.
		expect(
			typesOf({
				"/main.ts": `import { again, I } from "./between";
declare const i: I; i[again]; again;`,
				"/between.ts": `import { key, I } from "./made";
export { key as again, I };`,
				"/made.ts": MADE,
			}),
		).toEqual(["1", "unique symbol"]);
		expect(
			typesOf({
				"/main.ts": `import { z, I } from "./far";
declare const i: I; i[z];`,
				"/far.ts": `import { again, I } from "./between";
export { again as z, I };`,
				"/between.ts": `import { key as k, I } from "./made";
export { k as again, I };`,
				"/made.ts": MADE,
			}),
		).toEqual(["1"]);
	});

	it("names the members of the file between, under any name it exports", () => {
		expect(
			typesOf({
				"/main.ts": `import d, { again, more, J, o } from "./between";
declare const j: J; j[again]; j[more]; j[d]; o[again];`,
				"/between.ts": `import { key } from "./made";
export { key as again, key as more, key as default };
export interface J { [key]: 1; x: 2 }
export const o = { [key]: 3 };`,
				"/made.ts": MADE,
			}),
		).toEqual(["1", "1", "1", "number"]);
	});

	it("is not another symbol of the name the file between has", () => {
		// One it imports, beside one it exports again without binding it.
		expect(
			typesOf({
				"/main.ts": `import { again, J } from "./between";
declare const j: J; j[again];`,
				"/between.ts": `import { key } from "./made";
export { key as again } from "./other";
export interface J { [key]: 1; x: 2 }`,
				"/made.ts": MADE,
				"/other.ts": MADE,
			}),
		).toEqual(["unknown"]);

		// One it makes itself.
		expect(
			typesOf({
				"/main.ts": `import { again, J } from "./between";
declare const j: J; j[again];`,
				"/between.ts": `export { key as again } from "./made";
const key = Symbol();
export interface J { [key]: 1; x: 2 }`,
				"/made.ts": MADE,
			}),
		).toEqual(["unknown"]);

		// Two it imports, of which it exports the other.
		expect(
			typesOf({
				"/main.ts": `import { again, J } from "./between";
declare const j: J; j[again];`,
				"/between.ts": `import { key } from "./made";
import { key as q } from "./other";
export { q as again };
export interface J { [key]: 1; x: 2 }`,
				"/made.ts": MADE,
				"/other.ts": MADE,
			}),
		).toEqual(["unknown"]);
	});

	it("is known through a file that exports it again without binding it", () => {
		expect(
			typesOf({
				"/main.ts": `import { theirs, I } from "./between";
declare const i: I; i[theirs];`,
				"/between.ts": `export { key as theirs, I } from "./made";`,
				"/made.ts": MADE,
			}),
		).toEqual(["1"]);

		// Through two such files, each under a name of its own.
		expect(
			typesOf({
				"/main.ts": `import { third, J } from "./further";
declare const j: J; j[third];`,
				"/further.ts": `export { theirs as third, I as J } from "./between";`,
				"/between.ts": `export { key as theirs, I } from "./made";`,
				"/made.ts": MADE,
			}),
		).toEqual(["1"]);
	});

	it("is one symbol where a file passes it on under two names", () => {
		expect(
			typesOf({
				"/main.ts": `import { theirs, more, I } from "./between";
declare const i: I; i[theirs]; i[more];`,
				"/between.ts": `export { key as theirs, key as more, I } from "./made";`,
				"/made.ts": MADE,
			}),
		).toEqual(["1", "1"]);

		// In two statements, beside a type the file writes itself.
		expect(
			typesOf({
				"/main.ts": `import { theirs, more, K } from "./between";
declare const k: K; k[theirs]; k[more];`,
				"/between.ts": `import { I } from "./made";
export { key as theirs } from "./made";
export { key as more } from "./made";
export interface K extends I { k: 3 }`,
				"/made.ts": MADE,
			}),
		).toEqual(["1", "1"]);

		// And once more as it is: still the one symbol.
		expect(
			typesOf({
				"/main.ts": `import { key, theirs, more, I } from "./between";
declare const i: I; i[theirs]; i[more]; i[key];`,
				"/between.ts": `export { key, key as theirs, key as more, I } from "./made";`,
				"/made.ts": MADE,
			}),
		).toEqual(["1", "1", "1"]);
		expect(
			typesOf({
				"/main.ts": `import { key, theirs, K } from "./between";
declare const k: K; k[theirs]; k[key];`,
				"/between.ts": `import { I } from "./made";
export { key as theirs } from "./made";
export { key } from "./made";
export interface K extends I { k: 3 }`,
				"/made.ts": MADE,
			}),
		).toEqual(["1", "1"]);

		// Two symbols of the name, from two files, are still two.
		expect(
			typesOf({
				"/main.ts": `import { theirs, more, I } from "./between";
declare const i: I; i[theirs]; i[more];`,
				"/between.ts": `export { key as theirs, I } from "./made";
export { key as more } from "./other";`,
				"/other.ts": `export const key = Symbol("o");`,
				"/made.ts": MADE,
			}),
		).toEqual(["unknown", "unknown"]);
	});

	it("is not known where the file between has two symbols of the name", () => {
		const main = `import { theirs, I } from "./between";
declare const i: I; i[theirs];`;

		for (const between of [
			// Passed on as it is through one file, renamed through another.
			`export { key, I } from "./made"; export { key as theirs } from "./via";`,
			// Another file's symbol of the name, passed on as it is.
			`export { key as theirs, I } from "./made"; export { key } from "./other";`,
			// And under another name.
			`export { key as theirs, I } from "./made"; export { key as more } from "./other";`,
			// One the file makes itself.
			`export { key as theirs, I } from "./made"; const key = Symbol(); export interface L { [key]: 7 }`,
		]) {
			expect(
				typesOf({
					"/main.ts": main,
					"/between.ts": between,
					"/other.ts": `export const key = Symbol("o");`,
					"/via.ts": `export { key } from "./made";`,
					"/made.ts": MADE,
				}),
			).toEqual(["unknown"]);
		}
	});

	it("is not a symbol of the name the file between keeps to itself", () => {
		const main = `import { key, L } from "./between";
declare const l: L; l[key];`;

		for (const between of [
			// Passed on as it is, beside one made in a namespace.
			`export { key } from "./made";
namespace N { export const key = Symbol(); export interface L { [key]: 7 } }
export type L = N.L;`,
			// Passed on with everything else, beside one made in a function.
			`export * from "./made";
function f() { const key = Symbol(); interface L { [key]: 7 } return null as any as L; }
declare const made: ReturnType<typeof f>; export type L = typeof made;`,
			// Passed on twice, beside one made in a namespace.
			`export { key, key as theirs } from "./made";
namespace N { export const key = Symbol(); export interface L { [key]: 7 } }
export type L = N.L;`,
		]) {
			expect(
				typesOf({
					"/main.ts": main,
					"/between.ts": between,
					"/made.ts": MADE,
				}),
			).toEqual(["unknown"]);
		}
	});

	it("is not another file's symbol of the name", () => {
		expect(
			typesOf({
				"/main.ts": `import { key as mine } from "./other"; import { I, key } from "./made";
declare const i: I; i[mine]; i[key];`,
				"/other.ts": `export const key = Symbol("o");`,
				"/made.ts": MADE,
			}),
		).toEqual(["unknown", "unknown"]);

		// A constant of this file with the name it has where it was made.
		expect(
			typesOf({
				"/main.ts": `import { theirs } from "./between"; import { I } from "./made";
const key = Symbol(); declare const i: I; i[theirs];`,
				"/between.ts": `export { key as theirs } from "./made";`,
				"/made.ts": MADE,
			}),
		).toEqual(["unknown"]);
	});

	it("is no symbol where the name leads to something else", () => {
		expect(
			typesOf({
				"/main.ts": `import { theirs } from "./between"; import { I } from "./made";
declare const i: I; i[theirs];`,
				"/between.ts": `export { other as theirs } from "./made";`,
				"/made.ts": `export const key = Symbol("k"); export const other = "x";
export interface I { [key]: 1; x: 3 }`,
			}),
		).toEqual(["3"]);
	});
});

describe("a symbol read off a namespace import", () => {
	const KEYED = `export const pub = Symbol();
const hid = Symbol();
export { hid as shown };
export interface I { [pub]: 1; [hid]: 2; x: 3 }
export class C { [pub] = "c" }
export const o = { [pub]: true };`;

	it("is the symbol of that file's types", () => {
		expect(
			typesOf({
				"/main.ts": `import * as ns from "./keys"; import { I, C, o } from "./keys";
declare const i: I; declare const n: ns.I;
i[ns.pub]; i[ns.shown]; n[ns.pub]; new C()[ns.pub]; o[ns.pub]; ns.o[ns.pub];`,
				"/keys.ts": KEYED,
			}),
		).toEqual(["1", "2", "1", "string", "boolean", "boolean"]);

		// Through a file that passes everything on.
		expect(
			typesOf({
				"/main.ts": `import * as ns from "./between"; import { I } from "./keys";
declare const i: I; declare const n: ns.I; i[ns.pub]; n[ns.pub]; i[ns.shown];`,
				"/between.ts": `export * from "./keys";`,
				"/keys.ts": KEYED,
			}),
		).toEqual(["1", "1", "2"]);
	});

	it("names a member this file declares under it", () => {
		expect(
			typesOf({
				"/main.ts": `import * as ns from "./keys";
interface J { [ns.pub]: 7 }
class D { [ns.pub] = 1; static [ns.shown] = "s" }
const ob = { [ns.pub]: 1 };
declare const j: J; j[ns.pub]; new D()[ns.pub]; D[ns.shown]; ob[ns.pub];`,
				"/keys.ts": KEYED,
			}),
		).toEqual(["7", "number", "string", "number"]);
	});

	it("is the symbol the file imports by name too", () => {
		expect(
			typesOf({
				"/main.ts": `import * as ns from "./keys"; import { I, pub } from "./keys";
declare const i: I; i[ns.pub]; i[pub];`,
				"/keys.ts": KEYED,
			}),
		).toEqual(["1", "1"]);
	});

	it("names nothing where the file has another symbol of the name", () => {
		const other = `export const pub = Symbol();
export interface O { [pub]: 5 }`;

		for (const main of [
			// One it makes itself.
			`import * as ns from "./keys"; import { I } from "./keys";
const pub = Symbol(); declare const i: I; i[ns.pub]; i[pub];`,
			// One a second namespace import reaches.
			`import * as ns from "./keys"; import * as os from "./other";
declare const i: ns.I; i[ns.pub]; i[os.pub];`,
			// One it passes on as it is, and under another name.
			`import * as ns from "./keys"; import { I } from "./keys";
export { pub } from "./other"; declare const i: I; i[ns.pub]; i[ns.pub];`,
			`import * as ns from "./keys"; import { I } from "./keys";
export { pub as again } from "./other"; declare const i: I; i[ns.pub]; i[ns.pub];`,
		]) {
			expect(
				typesOf({
					"/main.ts": main,
					"/keys.ts": KEYED,
					"/other.ts": other,
				}),
			).toEqual(["unknown", "unknown"]);
		}
	});

	it("is not known to a file that reads this one's types", () => {
		expect(
			typesOf({
				"/main.ts": `import { B, ns } from "./between"; import { pub } from "./keys";
declare const b: B; b[pub]; b[ns.pub];`,
				"/between.ts": `import * as ns from "./keys";
export interface B { [ns.pub]: 8; y: 1 }
export { ns };`,
				"/keys.ts": KEYED,
			}),
		).toEqual(["unknown", "unknown"]);
	});
});

describe("the sameFiles option of inferTypes()", () => {
	/**
	 * Infers a file.
	 * @param code Its text.
	 * @param options The options.
	 * @returns Its parse buffer and its type buffer.
	 */
	function infer(
		code: string,
		options: Parameters<typeof inferTypes>[2] = {},
	): { parsed: ArrayBuffer; types: ArrayBuffer } {
		const parsed = parse(code, { source: true });

		return {
			parsed,
			types: inferTypes(
				parsed,
				analyze(parsed, { sourceType: "module" }),
				options,
			),
		};
	}

	const made = infer(MADE).types;
	const between = infer(`export { key as theirs } from "../lib/made";`, {
		imports: { "../lib/made": made },
	}).types;
	const code = `import { theirs } from "./between"; import { I } from "./made";
declare const i: I; i[theirs];`;
	const imports = { "./between": between, "./made": made };

	it("joins a specifier an imported file writes to one of the program's", () => {
		const main = infer(code, {
			imports,
			sameFiles: { "./between": { "../lib/made": "./made" } },
		});

		expect(
			statements(main.types, main.parsed).map(answer => answer.type),
		).toEqual(["1"]);
	});

	it("leaves the two apart where nothing joins them", () => {
		for (const sameFiles of [
			undefined,
			{},
			{ "./between": {} },
			{ "./between": { "./made": "./made" } },
			{ "./between": { "../lib/made": "./gone" } },
			{ "./made": { "../lib/made": "./made" } },
		]) {
			const main = infer(code, { imports, sameFiles });

			expect(
				statements(main.types, main.parsed).map(answer => answer.type),
			).toEqual(["unknown"]);
		}
	});
});

describe("a symbol its file exports under another name", () => {
	const KEYS = `const key = Symbol();
export { key as pub };
export interface I { [key]: 1; plain: 2 }
export const o = { [key]: "s" };`;

	it("is the symbol of that file's types", () => {
		const found = answers({
			"/main.ts": `import { pub, I, o } from "./keys";
declare const i: I; i[pub]; o[pub]; pub; i;`,
			"/keys.ts": KEYS,
		});

		expect(found.map(answer => answer.type)).toEqual([
			"1",
			"string",
			"unique symbol",
			"I",
		]);

		// Named for the constant, as the file that made it names it.
		expect(found[3].names).toEqual(["plain", "[key]"]);
	});

	it("names a member this file declares under it", () => {
		expect(
			answers({
				"/main.ts": `import { pub } from "./keys";
interface J { [pub]: 4 } declare const j: J; j[pub]; j;
class C { [pub] = 1; } new C()[pub];`,
				"/keys.ts": KEYS,
			}).map(answer => [answer.type, answer.names?.at(-1)]),
		).toEqual([
			["4", "toLocaleString"],
			["J", "[key]"],
			["number", "toLocaleString"],
		]);
	});

	it("is the symbol as the default export", () => {
		expect(
			typesOf({
				"/main.ts": `import d, { I } from "./keys";
declare const i: I; i[d];`,
				"/keys.ts": `const key = Symbol();
export default key;
export interface I { [key]: 1 }`,
			}),
		).toEqual(["1"]);
		expect(
			typesOf({
				"/main.ts": `import d, { key, I } from "./keys";
declare const i: I; i[d]; i[key];`,
				"/keys.ts": `const inner: unique symbol = Symbol();
export const key = Symbol();
export { inner as default };
export interface I { [key]: 1; [inner]: 2 }`,
			}),
		).toEqual(["2", "1"]);
	});

	it("is one symbol under each name it is exported by", () => {
		expect(
			typesOf({
				"/main.ts": `import { a, b, key, I } from "./keys";
declare const i: I; i[a]; i[b]; i[key];`,
				"/keys.ts": `export const key = Symbol();
export { key as a, key as b };
export interface I { [key]: 1 }`,
			}),
		).toEqual(["1", "1", "1"]);
	});

	it("is told from a symbol exported under its name", () => {
		expect(
			typesOf({
				"/main.ts": `import { pub, key, I } from "./keys";
declare const i: I; i[pub]; i[key];`,
				"/keys.ts": `const key = Symbol();
const other = Symbol();
export { key as pub, other as key };
export interface I { [key]: 1; [other]: 2 }`,
			}),
		).toEqual(["1", "2"]);
	});

	it("says its constant in the export's record, and no file", () => {
		const parsed = parse(KEYS, { source: true });
		const types = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);

		expect(
			types.getExports().map(entry => [entry.name, entry.source]),
		).toEqual([
			["pub", null],
			["I", null],
			["o", null],
		]);
	});

	it("names nothing where this file has a symbol of the name", () => {
		expect(
			typesOf({
				"/main.ts": `import { pub, I } from "./keys";
const key = Symbol(); interface J { [key]: 7 }
declare const i: I; declare const j: J; i[pub]; j[key];`,
				"/keys.ts": KEYS,
			}),
		).toEqual(["unknown", "unknown"]);
	});

	it("names nothing for two symbols made under one name", () => {
		expect(
			typesOf({
				"/main.ts": `import { a, I } from "./keys"; import { b, J } from "./more";
declare const i: I; declare const j: J; i[a]; j[b]; i[b];`,
				"/keys.ts": `const key = Symbol();
export { key as a };
export interface I { [key]: 1 }`,
				"/more.ts": `const key = Symbol();
export { key as b };
export interface J { [key]: 2 }`,
			}),
		).toEqual(["unknown", "unknown", "unknown"]);
	});

	it("names a member of a file that imports and exports it", () => {
		expect(
			typesOf({
				"/main.ts": `import { pub, J } from "./mid"; import { I } from "./keys";
declare const j: J; declare const i: I; j[pub]; i[pub];`,
				"/mid.ts": `import { pub } from "./keys";
export { pub };
export interface J { [pub]: 1 }`,
				"/keys.ts": KEYS,
			}),
		).toEqual(["1", "1"]);
	});

	it("is no symbol where the constant is none", () => {
		expect(
			typesOf({
				"/main.ts": `import { pub, I } from "./keys";
declare const i: I; i[pub];`,
				"/keys.ts": `let key = Symbol();
export { key as pub };
export interface I { [k: symbol]: 1 }`,
			}),
		).toEqual(["unknown"]);
	});
});
