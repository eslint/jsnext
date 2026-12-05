/**
 * @fileoverview Which files of `globals` could name which, and so how
 * many times each has to be inferred.
 */

import { describe, expect, it } from "vitest";
import { parse } from "../parse/index.js";
import { analyze } from "../scope/index.js";
import { couldName, kept, planGlobals, writtenIn } from "./globals-plan.js";
import type { GlobalsPlan } from "./globals-plan.js";
import { declaredNamesOf } from "./program.js";
import type { ProgramFile, ProgramHost } from "./program.js";

/**
 * A host over some files. A specifier `./x` means the file `/x.ts`.
 * @param sources Each file's text, by path.
 * @returns The host.
 */
function hostOf(sources: Record<string, string>): ProgramHost<string> {
	return {
		resolve: specifier =>
			specifier.startsWith("./") ? `/${specifier.slice(2)}.ts` : null,
		read(id) {
			if (!(id in sources)) {
				return null;
			}

			const parsed = parse(sources[id], { source: true });

			return { parsed, scope: analyze(parsed, { sourceType: "module" }) };
		},
	};
}

/**
 * The plan for some files, in the order they are written.
 * @param sources Each file's text, by path.
 * @param cached The files a cache holds.
 * @param more Files that are not of `globals`, for those to import.
 * @returns The plan, without its pairs where no two import each other.
 */
function planOf(
	sources: Record<string, string>,
	cached: string[] = [],
	more: Record<string, string> = {},
): Partial<GlobalsPlan> | null {
	const plan = planGlobals(
		Object.keys(sources),
		hostOf({ ...sources, ...more }),
		new Map(cached.map(id => [id, {} as ProgramFile<string>])),
	);

	if (plan === null || plan.pair.some(other => other !== -1)) {
		return plan;
	}

	return { order: plan.order, late: plan.late, named: plan.named };
}

/**
 * How many times each file of a plan is inferred.
 * @param plan The plan.
 * @returns `2` for a file with a first-round buffer and a last, else `1`.
 */
function timesOf(plan: Partial<GlobalsPlan> | null): number[] {
	return plan!.late!.map((late, i) => (late && plan!.named![i] ? 2 : 1));
}

describe("declaredNamesOf()", () => {
	it("lists every name a declaration gives, at any depth", () => {
		const parsed = parse(
			`var a, b = 1; function f() { let inner; } declare function g(): void; class C {}
interface I {} type T = 1; enum E {} namespace N { const deep = 1; } import R = N;
export as namespace U; export default function () {}`,
			{ source: true },
		);

		expect(declaredNamesOf(parsed)).toEqual({
			names: [
				"a",
				"b",
				"f",
				"inner",
				"g",
				"C",
				"I",
				"T",
				"E",
				"N",
				"deep",
				"R",
				"U",
			],
			modules: [],
			unknown: false,
		});
	});

	it("lists a module declared by name apart, and reads no pattern", () => {
		expect(
			declaredNamesOf(
				parse(
					`declare module "pkg" { const v: 1; } declare global {}`,
					{
						source: true,
					},
				),
			),
		).toEqual({ names: ["v"], modules: ["pkg"], unknown: false });
		expect(
			declaredNamesOf(parse(`const { p } = { p: 1 };`, { source: true }))
				.unknown,
		).toBe(true);
		expect(
			declaredNamesOf(
				parse(`declare namespace A.B { const c: 1; }`, {
					source: true,
				}),
			).unknown,
		).toBe(true);
	});
});

describe("couldName()", () => {
	/**
	 * Whether one text could name what another declares.
	 * @param text The text that may name.
	 * @param declaring The text that declares.
	 * @returns What `couldName()` answers.
	 */
	function names(text: string, declaring: string): boolean {
		return couldName(
			writtenIn([{ parsed: parse(text, { source: true }) }]),
			declaredNamesOf(parse(declaring, { source: true })),
		);
	}

	it("answers by the words of the text", () => {
		expect(names("declare const x: Later;", "interface Later {}")).toBe(
			true,
		);
		expect(names("declare const x: Late;", "interface Later {}")).toBe(
			false,
		);

		// A comment and a string are text too.
		expect(names("// Later", "interface Later {}")).toBe(true);
	});

	it("does not count the name an interface is declared with", () => {
		expect(names("interface Later { a: 1 }", "interface Later {}")).toBe(
			false,
		);
		expect(
			names(
				"export {}; declare global { interface Later<T> { a: T } }",
				"interface Later<T> {}",
			),
		).toBe(false);

		// Declared twice, and written no more than that.
		expect(
			names(
				"interface Later { a: 1 } interface Later { b: 2 }",
				"interface Later {}",
			),
		).toBe(false);

		// Written again, it is read.
		expect(
			names(
				"interface Later { a: 1 } declare const l: Later;",
				"interface Later {}",
			),
		).toBe(true);
		expect(
			names("interface Later { next: Later }", "interface Later {}"),
		).toBe(true);

		// `this` inside it is all of it.
		expect(
			names("interface Later { m(): this }", "interface Later {}"),
		).toBe(true);

		// Any other declaration of the name counts as before.
		expect(names("declare class Later {}", "interface Later {}")).toBe(
			true,
		);
		expect(names("type Later = 1;", "interface Later {}")).toBe(true);
	});

	it("takes a name of the library's to be named by every file", () => {
		expect(names("declare const n: 1;", "interface Array<T> {}")).toBe(
			true,
		);
		expect(names("declare const n: 1;", "interface Thenable {}")).toBe(
			false,
		);
	});

	it("takes an escape to spell any name, where there is one to spell", () => {
		expect(names("declare const e: \\u0042;", "interface B {}")).toBe(true);
		expect(names("declare const e: \\u0042;", "")).toBe(false);
	});

	it("takes a pattern, a declaration it cannot read, and a module's name in the text", () => {
		expect(names("declare const n: 1;", "const { p } = { p: 1 };")).toBe(
			true,
		);
		expect(names("declare const n: 1;", "declare module '*.css' {}")).toBe(
			true,
		);
		expect(
			names(
				"declare const t: import('pkg').T;",
				"declare module 'pkg' {}",
			),
		).toBe(true);
		expect(names("declare const t: 1;", "declare module 'pkg' {}")).toBe(
			false,
		);
		expect(
			names("declare const t: '\\n';", "declare module 'pkg' {}"),
		).toBe(true);
	});
});

describe("planGlobals()", () => {
	it("infers once a file that names nothing after it", () => {
		const plan = planOf({
			"/b.ts": "interface Later { size: number }",
			"/a.ts": "declare const x: Later;",
		});

		expect(plan).toEqual({
			order: [0, 1],
			late: [false, false],
			named: [true, false],
		});
		expect(timesOf(plan)).toEqual([1, 1]);
	});

	it("infers once a file that names a later one and is named by none", () => {
		const plan = planOf({
			"/a.ts": "declare const x: Later;",
			"/b.ts": "interface Later { size: number }",
		});

		expect(plan).toEqual({
			order: [0, 1],
			late: [true, false],
			named: [false, true],
		});
		expect(timesOf(plan)).toEqual([1, 1]);
	});

	it("infers twice a file that names a later one and is named", () => {
		expect(
			timesOf(
				planOf({
					"/a.ts": "interface A { b: B }",
					"/b.ts": "interface B { a: A }",
				}),
			),
		).toEqual([2, 1]);
	});

	it("infers once two files that add to one interface", () => {
		expect(
			planOf({
				"/a.ts": "interface Settings { a: 1 }",
				"/b.ts": "interface Settings { b: 2 }",
			}),
		).toEqual({
			order: [0, 1],
			late: [false, false],
			named: [false, false],
		});

		// One imports the other, which goes first.
		expect(
			planOf({
				"/b.ts":
					"import { a } from './a'; declare global { interface Settings { b: typeof a } }",
				"/a.ts":
					"export const a = 1; declare global { interface Settings { a: 1 } }",
			}),
		).toEqual({
			order: [1, 0],
			late: [false, false],
			named: [false, true],
		});

		// One that reads the interface names the other's part of it.
		expect(
			timesOf(
				planOf({
					"/a.ts":
						"interface Settings { a: 1 } declare const s: Settings;",
					"/b.ts": "interface Settings { b: 2 }",
				}),
			),
		).toEqual([1, 1]);
		expect(
			planOf({
				"/a.ts":
					"interface Settings { a: 1 } declare const s: Settings;",
				"/b.ts": "interface Settings { b: 2 }",
			})!.late,
		).toEqual([true, false]);
	});

	it("follows a name through the files that lead to it", () => {
		// The second reads the first's `A`, whose member is the third's.
		const plan = planOf({
			"/k.ts": "interface A { b: B }",
			"/i.ts": "declare const a: A;",
			"/j.ts": "interface B { c: 1 }",
		});

		expect(plan!.late).toEqual([true, true, false]);
		expect(plan!.named).toEqual([true, false, true]);
		expect(timesOf(plan)).toEqual([2, 1, 1]);
	});

	it("reads what a file imports as part of the file", () => {
		const more = {
			"/m.ts": "import { deep } from './deep'; export const make = deep;",
			"/deep.ts": "export function deep(): Later { return null!; }",
		};

		// The name is two imports away, and in neither file of globals.
		expect(
			planOf(
				{
					"/a.ts":
						"import { make } from './m'; declare global { const x: ReturnType<typeof make> }",
					"/b.ts": "interface Later { size: number }",
				},
				[],
				more,
			),
		).toEqual({
			order: [0, 1],
			late: [true, false],
			named: [false, true],
		});
		expect(
			planOf(
				{
					"/b.ts": "interface Later { size: number }",
					"/a.ts":
						"import { make } from './m'; declare global { const x: ReturnType<typeof make> }",
				},
				[],
				more,
			),
		).toEqual({
			order: [0, 1],
			late: [false, false],
			named: [true, false],
		});

		// An import nothing uses is not followed, nor one that is not there.
		expect(
			planOf(
				{
					"/a.ts":
						"import { make } from './m'; import { gone } from './gone'; declare global { const x: typeof gone }",
					"/b.ts": "interface Later { size: number }",
				},
				[],
				more,
			),
		).toEqual({
			order: [0, 1],
			late: [false, false],
			named: [false, false],
		});

		// Files that import each other are each read once.
		expect(
			planOf(
				{
					"/a.ts":
						"import { one } from './one'; declare global { const x: typeof one }",
					"/b.ts": "interface Later { size: number }",
				},
				[],
				{
					"/one.ts":
						"import { two } from './two'; export const one = two;",
					"/two.ts":
						"import { one } from './one'; export const two: Later | typeof one = null!;",
				},
			),
		).toEqual({
			order: [0, 1],
			late: [true, false],
			named: [false, true],
		});
	});

	it("reads a file of globals as any file an import leads to", () => {
		const first =
			"export const b = 1; declare global { interface B { n: 1 } }";

		expect(
			planOf({
				"/b.ts": first,
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b; const y: B }",
			}),
		).toEqual({
			order: [0, 1],
			late: [false, false],
			named: [true, false],
		});

		// The imported file writes a name a later one declares.
		expect(
			planOf({
				"/b.ts": first,
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b }",
				"/c.ts": "declare const n: 1;",
			}),
		).toBeNull();

		// Through a file between, and with a later file to name.
		expect(
			planOf(
				{
					"/b.ts": first,
					"/a.ts":
						"import { m } from './m'; declare global { const x: typeof m; const l: Later }",
					"/c.ts": "interface Later { s: 1 }",
				},
				[],
				{ "/m.ts": "import { b } from './b'; export const m = b;" },
			),
		).toEqual({
			order: [0, 1, 2],
			late: [false, true, false],
			named: [true, false, true],
		});

		// Inferred again, its buffer when read is not the one it keeps.
		expect(
			planOf({
				"/b.ts":
					"export const b = 1; declare global { const early: Later }",
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b }",
				"/c.ts": "interface Later { s: 1 }",
			}),
		).toBeNull();
	});

	it("takes first a file of globals another imports, wherever it is listed", () => {
		const last = "export const b = 1; declare global { interface B {} }";

		expect(
			planOf({
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b }",
				"/b.ts": last,
			}),
		).toEqual({
			order: [1, 0],
			late: [false, false],
			named: [false, true],
		});

		// A chain, listed from its far end, and a file apart between.
		expect(
			planOf({
				"/a.ts":
					"import { m } from './m'; declare global { const x: typeof m }",
				"/lone.ts": "declare const lone: 1;",
				"/m.ts":
					"import { b } from './b'; export const m = b; declare global { const y: B }",
				"/b.ts": last,
			}),
		).toEqual({
			order: [3, 2, 0, 1],
			late: [false, false, false, false],
			named: [false, false, true, true],
		});

		// Late is by the turn taken: the first names what is made by then.
		expect(
			planOf({
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b; const y: B }",
				"/b.ts": last,
				"/c.ts": "interface Later { s: B }",
			}),
		).toEqual({
			order: [1, 0, 2],
			late: [false, false, false],
			named: [false, true, false],
		});
		expect(
			planOf({
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b; const y: Later }",
				"/b.ts": last,
				"/c.ts": "interface Later { s: 1 }",
			}),
		).toEqual({
			order: [1, 0, 2],
			late: [true, false, false],
			named: [false, true, true],
		});

		// The imported file could name what the importing one declares.
		expect(
			planOf({
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b; interface A {} }",
				"/b.ts": "export const b = 1; declare global { const a: A }",
			}),
		).toBeNull();
	});

	it("gives two files of globals that import each other one turn", () => {
		const a =
			"import { b } from './b'; export const a = 1; declare global { const x: typeof b }";
		const b =
			"import { a } from './a'; export const b = 1; declare global { const y: typeof a }";

		// The turn is the first listed one's, whichever that is.
		expect(planOf({ "/a.ts": a, "/b.ts": b })).toEqual({
			order: [0],
			pair: [1, 0],
			late: [false, false],
			named: [false, false],
		});
		expect(timesOf(planOf({ "/b.ts": b, "/a.ts": a }))).toEqual([1, 1]);

		// Among others: one they import, one that names them, one apart.
		expect(
			planOf({
				"/user.ts": "declare const u: typeof y;",
				"/a.ts": a,
				"/lone.ts": "interface Lone { l: 1 }",
				"/b.ts":
					"import { a } from './a'; import { base } from './base'; export const b = base; declare global { const y: typeof a }",
				"/base.ts":
					"export const base = 1; declare global { interface Base { n: 1 } }",
			}),
		).toEqual({
			order: [0, 4, 1, 2],
			pair: [-1, 3, -1, 1, -1],
			late: [true, false, false, false, false],
			named: [false, true, false, true, true],
		});

		// Through a file between, which is part of the one turn.
		expect(
			planOf(
				{
					"/a.ts":
						"import { m } from './m'; export const a = 1; declare global { const x: typeof m }",
					"/b.ts": b,
				},
				[],
				{ "/m.ts": "import { b } from './b'; export const m = b;" },
			),
		).toEqual({
			order: [0],
			pair: [1, 0],
			late: [false, false],
			named: [false, false],
		});

		// Either names what a file inferred after the two declares.
		expect(
			planOf({
				"/a.ts": a,
				"/b.ts":
					"import { a } from './a'; export const b = 1; declare global { const y: typeof a; const l: Later }",
				"/c.ts": "interface Later { s: 1 }",
			}),
		).toBeNull();

		// A third file of globals enters the two by another way.
		expect(
			planOf({
				"/lead.ts":
					"import { a } from './a'; declare global { const l: typeof a }",
				"/a.ts": a,
				"/b.ts": b,
			}),
		).toBeNull();

		// A ring of three, and a file in two pairs.
		expect(
			planOf({
				"/a.ts": a,
				"/b.ts":
					"import { c } from './c'; export const b = c; declare global { const y: 1 }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1 }",
			}),
		).toBeNull();
		expect(
			planOf({
				"/a.ts":
					"import { b } from './b'; import { c } from './c'; export const a = 1; declare global { const x: [typeof b, typeof c] }",
				"/b.ts": b,
				"/c.ts":
					"import { a } from './a'; export const c = 1; declare global { const z: typeof a }",
			}),
		).toBeNull();
		expect(
			planOf({
				"/a.ts": a,
				"/b.ts":
					"import { a } from './a'; import { c } from './c'; export const b = 1; declare global { const y: [typeof a, typeof c] }",
				"/c.ts":
					"import { b } from './b'; export const c = 1; declare global { const z: typeof b }",
			}),
		).toBeNull();
	});

	it("has no plan for a turn that is not known, or a file that is cached or cannot be read", () => {
		// One that leads to a file already inferred.
		expect(
			planOf(
				{
					"/a.ts":
						"import { m } from './m'; declare global { const x: typeof m }",
					"/b.ts": "interface B {}",
				},
				["/m.ts"],
				{ "/m.ts": "export const m = 1;" },
			),
		).toBeNull();

		// A module a file declares may be what another imports.
		for (const order of [
			["/a.ts", "/b.ts"],
			["/b.ts", "/a.ts"],
		]) {
			const sources: Record<string, string> = {
				"/a.ts":
					"import { m } from './m'; declare global { const x: typeof m }",
				"/b.ts": "declare module 'pkg' { export const v: 1; }",
			};

			expect(
				planGlobals(
					order,
					hostOf({ ...sources, "/m.ts": "export const m = 1;" }),
					new Map(),
				),
			).toBeNull();
		}

		expect(
			planOf({ "/a.ts": "interface A {}", "/b.ts": "interface B {}" }, [
				"/b.ts",
			]),
		).toBeNull();
		expect(
			planGlobals(
				["/a.ts", "/gone.ts"],
				hostOf({ "/a.ts": "" }),
				new Map(),
			),
		).toBeNull();
		expect(
			planGlobals(["/a.ts", "/a.ts"], hostOf({ "/a.ts": "" }), new Map()),
		).toBeNull();
	});
});

describe("kept()", () => {
	it("lists the buffers there are, but for one", () => {
		const a = new ArrayBuffer(1);
		const b = new ArrayBuffer(2);

		expect(kept([a, null, b], -1)).toEqual([a, b]);
		expect(kept([a, null, b], 0)).toEqual([b]);
	});
});
