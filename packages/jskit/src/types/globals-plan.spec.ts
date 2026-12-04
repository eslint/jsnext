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
 * A host over some files, each a script.
 * @param sources Each file's text, by path.
 * @returns The host.
 */
function hostOf(sources: Record<string, string>): ProgramHost<string> {
	return {
		resolve: () => null,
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
 * @returns The plan.
 */
function planOf(
	sources: Record<string, string>,
	cached: string[] = [],
): GlobalsPlan | null {
	return planGlobals(
		Object.keys(sources),
		hostOf(sources),
		new Map(cached.map(id => [id, {} as ProgramFile<string>])),
	);
}

/**
 * How many times each file of a plan is inferred.
 * @param plan The plan.
 * @returns `2` for a file with a first-round buffer and a last, else `1`.
 */
function timesOf(plan: GlobalsPlan | null): number[] {
	return plan!.late.map((late, i) => (late && plan!.named[i] ? 2 : 1));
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
		).toEqual({ names: ["v", "global"], modules: ["pkg"], unknown: false });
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

		expect(plan).toEqual({ late: [false, false], named: [true, false] });
		expect(timesOf(plan)).toEqual([1, 1]);
	});

	it("infers once a file that names a later one and is named by none", () => {
		const plan = planOf({
			"/a.ts": "declare const x: Later;",
			"/b.ts": "interface Later { size: number }",
		});

		expect(plan).toEqual({ late: [true, false], named: [false, true] });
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

	it("has no plan for a file that reads another, is cached, or cannot be read", () => {
		expect(
			planOf({
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b }",
				"/b.ts": "interface B {}",
			}),
		).toBeNull();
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
