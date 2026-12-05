/**
 * @fileoverview A module a script declares more than once,
 * `declare module "pkg"` written twice: the declarations are the blocks
 * of one module, so an interface two of them declare is one interface,
 * read through an import of the module with every block's members.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferProgramTypes,
	parse,
	toAST,
	Types,
	type ProgramHost,
} from "../../src/index.js";

/**
 * The type of each expression statement of a file that imports from the
 * modules a script declares, and after a `/` the names
 * `getPropertyNames()` lists for it.
 * @param main The importing file's text.
 * @param shims The script's text.
 * @returns One line for each statement, in source order.
 */
function read(main: string, shims: string): string[] {
	const sources: Record<string, string> = {
		"/main.ts": main,
		"/shims.d.ts": shims,
	};
	const host: ProgramHost<string> = {
		resolve() {
			return null;
		},
		read(id) {
			const parsed = parse(sources[id], { source: true });
			const sourceType = id === "/main.ts" ? "module" : "script";

			return { parsed, scope: analyze(parsed, { sourceType }) };
		},
		globals: ["/shims.d.ts"],
	};
	const file = inferProgramTypes(["/main.ts"], host).get("/main.ts")!;
	const queries = new Types(file.types, file.parsed);
	const found: string[] = [];

	for (const statement of toAST(file.parsed).body) {
		if (statement.type === "ExpressionStatement") {
			const names = queries.getPropertyNames(statement.expression);

			found.push(
				`${queries.typeToString(statement.expression)} / ${
					names === null ? "null" : names.slice(0, 4).join(",")
				}`,
			);
		}
	}

	return found;
}

describe("the declarations of one ambient module", () => {
	it("make one interface of what two of them declare", () => {
		expect(
			read(
				`import { x, use, A } from "pkg";
declare const a: A; x; x.a; x.b; use(x); a; a.a; a.b;`,
				`declare module "pkg" { interface A { a: 1 } const x: A; function use(a: A): A; }
declare module "pkg" { interface A { b: 2 } }`,
			),
		).toEqual([
			"A / a,b",
			"1 / toString,toFixed,toExponential,toPrecision",
			"2 / toString,toFixed,toExponential,toPrecision",
			"A / a,b",
			"A / a,b",
			"1 / toString,toFixed,toExponential,toPrecision",
			"2 / toString,toFixed,toExponential,toPrecision",
		]);
	});

	it("join three of them, and the namespaces inside", () => {
		expect(
			read(
				`import { x, n } from "pkg"; x; x.c; n; n.q;`,
				`declare module "pkg" { interface A { a: 1 } const x: A; namespace NS { interface P { p: 1 } } const n: NS.P; }
declare module "pkg" { interface A { b: 2 } namespace NS { interface P { q: 2 } } }
declare module "pkg" { interface A { c: 3 } }`,
			),
		).toEqual([
			"A / a,b,c",
			"3 / toString,toFixed,toExponential,toPrecision",
			"P / p,q",
			"2 / toString,toFixed,toExponential,toPrecision",
		]);
	});

	it("read each declaration's members for the type arguments given", () => {
		expect(
			read(
				`import { G, y } from "pkg";
declare const g: G<string>; g; g.v; g.w; y.w;`,
				`declare module "pkg" { interface G<T> { v: T } const y: G<2>; }
declare module "pkg" { interface G<T> { w: T[] } }`,
			),
		).toEqual([
			"G<string> / v,w",
			"string / toString,charAt,charCodeAt,concat",
			"string[] / length,toString,toLocaleString,pop",
			"2[] / length,toString,toLocaleString,pop",
		]);
	});

	it("make one type of a class and the interface another declares", () => {
		expect(
			read(
				`import { K } from "pkg"; new K().k;`,
				`declare module "pkg" { class K { k: 1 } }
declare module "pkg" { interface K { j: 2 } }`,
			),
		).toEqual(["1 / toString,toFixed,toExponential,toPrecision"]);
	});

	it("keep the modules of other names apart", () => {
		expect(
			read(
				`import { x } from "pkg"; import { w } from "other"; x; w;`,
				`declare module "pkg" { interface A { a: 1 } const x: A; }
declare module "other" { interface A { d: 4 } const w: A; }
declare module "pkg" { interface A { b: 2 } }`,
			),
		).toEqual(["A / a,b", "A / d"]);
	});

	it("join a function two of them declare with a literal parameter", () => {
		expect(
			read(
				`import { f } from "pkg"; f;`,
				`declare module "pkg" { function f(a: 1): 1; }
declare module "pkg" { function f(a: 2): 2; }`,
			),
		).toEqual(["{ (1): 1; (2): 2; } / null"]);
	});

	it("do not join a declaration a list of exports keeps to its block", () => {
		// The second block's `A` is another interface, and `y` is its.
		expect(
			read(
				`import { x, y } from "pkg"; x; x.a; y; y.b;`,
				`declare module "pkg" { interface A { a: 1 } const x: A; export { x, A }; }
declare module "pkg" { interface A { b: 2 } const y: A; }`,
			),
		).toEqual([
			"A / a",
			"1 / toString,toFixed,toExponential,toPrecision",
			"A / b",
			"2 / toString,toFixed,toExponential,toPrecision",
		]);
	});
});
