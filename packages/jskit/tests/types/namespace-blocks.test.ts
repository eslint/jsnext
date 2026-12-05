/**
 * @fileoverview A namespace written in several blocks: an interface each
 * block exports is one interface, and a name one block reads may be what
 * another exports. The scope analysis reads each block by itself, so the
 * walk is what joins them.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";
import { typesOf } from "./helpers.js";

/**
 * The type of every expression statement of a program, in source order.
 * @param code The source text.
 * @returns What `typeToString()` answers for each expression.
 */
function statements(code: string): string[] {
	const { queries, parsed } = typesOf(code);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
		}
	}

	return found;
}

/**
 * The property names of the first expression statement of a program.
 * @param code The source text.
 * @returns What `getPropertyNames()` answers for it.
 */
function names(code: string): string[] | null {
	const { queries, parsed } = typesOf(code);

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			return queries.getPropertyNames(statement.expression as never);
		}
	}

	return null;
}

/**
 * Every identifier of a program that names something deprecated.
 * @param code The source text.
 * @returns One entry for each: the line it is on, then its text.
 */
function deprecated(code: string): string[] {
	const { queries, parsed } = typesOf(code);
	const found: string[] = [];

	(function visit(value: unknown): void {
		if (value === null || typeof value !== "object") {
			return;
		}

		if (Array.isArray(value)) {
			value.forEach(visit);
			return;
		}

		const node = value as { type?: string; start?: number; end?: number };

		if (
			node.type === "Identifier" &&
			typeof node.start === "number" &&
			queries.isDeprecated(node as never)
		) {
			found.push(
				`${code.slice(0, node.start).split("\n").length}: ${code.slice(node.start, node.end)}`,
			);
		}

		for (const key of Object.keys(node)) {
			visit((node as Record<string, unknown>)[key]);
		}
	})(toAST(parsed));

	return found;
}

/**
 * The property names of each expression statement of a program, read as
 * a declaration file or as one that is not.
 * @param code The source text.
 * @param declaration Whether the file is a declaration file; left out for
 *      a file nothing is said of.
 * @returns What `getPropertyNames()` answers for each.
 */
function namesIn(code: string, declaration?: boolean): (string[] | null)[] {
	const parsed = parse(code);
	const types = inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		{ declaration },
	);
	const queries = new Types(types, parsed, { declaration });
	const found: (string[] | null)[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.getPropertyNames(statement.expression as never));
		}
	}

	return found;
}

describe("a namespace of a declaration file", () => {
	const code = `namespace N { interface A { a: 1 } }
namespace N { interface A { b: 2 } export declare const v: A; }
export namespace M { interface A { a: 1 } }
export namespace M { interface A { b: 2 } }
declare const x: N.A; declare const y: M.A;
x; y; N.v;`;

	it("exports what it declares", () => {
		expect(namesIn(code, true)).toEqual([
			["a", "b"],
			["a", "b"],
			["a", "b"],
		]);
	});

	it("keeps it to itself in any other file", () => {
		// `N.A` and `M.A` are no types there, and each block's `A` is its own.
		expect(namesIn(code, false)).toEqual([null, null, ["b"]]);

		// A statement with neither `declare` nor `export` says so too.
		expect(namesIn(code)).toEqual([null, null, ["b"]]);
	});

	it("is what inferTypes() was told where the queries are told nothing", () => {
		/**
		 * The names of the type a program's last `v` is annotated with,
		 * with nothing said of the file to the queries.
		 * @param text The source text.
		 * @param declaration What `inferTypes()` is told of the file.
		 * @param asked What the queries are told, where they are.
		 * @returns What `getPropertyNames()` answers.
		 */
		function unsaid(
			text: string,
			declaration?: boolean,
			asked?: boolean,
		): string[] | null {
			const parsed = parse(text);
			const queries = new Types(
				inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
					declaration,
				}),
				parsed,
				asked === undefined ? {} : { declaration: asked },
			);
			const start = text.lastIndexOf("v: A") + 3;

			return queries.getPropertyNames({
				type: "TSTypeReference",
				start,
				end: start + 1,
			});
		}

		const blocks = `export namespace M { interface A { a: 1 } }
export namespace M { interface A { b: 2 } export declare const v: A; }`;

		// Told nothing, `inferTypes()` reads a file as no declaration file.
		expect(unsaid(blocks)).toEqual(["b"]);
		expect(unsaid(blocks, false)).toEqual(["b"]);
		expect(
			unsaid(`${blocks}\ninterface I {} type T = 1; declare const c: 1;`),
		).toEqual(["b"]);
		expect(unsaid(`${blocks}\nconst top = 1;`)).toEqual(["b"]);

		// Told it is one, the buffer says so, and the queries read it.
		expect(unsaid(blocks, true)).toEqual(["a", "b"]);

		// What the queries are told themselves comes first.
		expect(unsaid(blocks, false, true)).toEqual(["a", "b"]);
		expect(unsaid(`${blocks}\nM.v;`)).toEqual(["b"]);
		expect(unsaid(`${blocks}\nfunction f() {}`)).toEqual(["b"]);
		expect(unsaid(`${blocks}\nnamespace Bare {}`)).toEqual(["b"]);
		expect(unsaid(`${blocks}\nenum E { X }`)).toEqual(["b"]);

		// The caller's word stands over the text's.
		const parsed = parse(`${blocks}\nconst top = 1;`);
		const said = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				declaration: true,
			}),
			parsed,
			{ declaration: true },
		);
		const start = blocks.lastIndexOf("v: A") + 3;

		expect(
			said.getPropertyNames({
				type: "TSTypeReference",
				start,
				end: start + 1,
			}),
		).toEqual(["a", "b"]);
	});

	it("exports what a list names where a block has one", () => {
		const listed = `declare namespace N { export {}; interface A { a: 1 } const y: A; const hidden: A; export { y } }
declare namespace N { interface A { b: 2 } const z: A; }
declare const x: N.A;
x; N.y; N.z; N.hidden;`;

		expect(namesIn(listed)).toEqual([["b"], ["a"], ["b"], null]);

		// Under the name it is declared with only.
		const renamed = `declare namespace N { const a: { p: 1 }; const b: { q: 2 }; export { a as c, b } }
N.a; N.b; N.c;`;

		expect(namesIn(renamed)).toEqual([null, ["q"], null]);
	});

	it("is one namespace with a dotted name and without", () => {
		expect(
			namesIn(`declare namespace N.M { interface A { a: 1 } }
declare namespace N { namespace M { interface A { b: 2 } } }
declare namespace N.M { interface A { c: 3 } }
declare const x: N.M.A;
x;`),
		).toEqual([["a", "b", "c"]]);
	});
});

describe("an interface several blocks of a namespace declare", () => {
	it("is one interface with every block's members", () => {
		const code = `declare namespace N { interface A { a: 1 } }
declare namespace N { interface A { b: 2; m(x: string): void } }
declare namespace N { interface A { m(x: number): void } const v: A; }
declare const x: N.A;
x; x.a; x.b; x.m; N.v.a; N.v.b;`;

		expect(statements(code)).toEqual([
			"A",
			"1",
			"2",
			"{ (string): void; (number): void; }",
			"1",
			"2",
		]);
		expect(names(code)).toEqual(["a", "b", "m"]);
	});

	it("is one where each block exports it", () => {
		expect(
			statements(`namespace N { export interface A { a: 1 } }
namespace N { export interface A { b: 2 } export declare const y: A; }
declare const x: N.A;
x.a; x.b; N.y.a; N.y.b;`),
		).toEqual(["1", "2", "1", "2"]);

		// One a block keeps to itself is that block's alone.
		expect(
			statements(`namespace N { interface A { a: 1 } export declare const y: A; }
namespace N { interface A { b: 2 } export declare const z: A; }
N.y.a; N.y.b; N.z.b; N.z.a;`),
		).toEqual(["1", "unknown", "2", "unknown"]);

		// An ambient block exports what it declares, and merges with one that says so.
		expect(
			statements(`namespace N { export interface A { a: 1 } }
declare namespace N { interface A { b: 2 } }
declare const x: N.A;
x.a; x.b;`),
		).toEqual(["1", "2"]);
	});

	it("is not one where an ambient block has a list of exports", () => {
		expect(
			statements(`declare namespace N { export {}; interface A { a: 1 } const y: A; export { y } }
declare namespace N { interface A { b: 2 } const z: A; }
declare namespace N { interface A { c: 3 } const u: A; }
N.y.a; N.y.b; N.z.b; N.z.c; N.u.b;`),
		).toEqual(["1", "unknown", "2", "3", "2"]);
	});

	it("takes each declaration's type parameters", () => {
		expect(
			statements(`declare namespace N { interface A<T> { a: T } }
declare namespace N { interface A<T> extends B { b: T[] } interface B { base: 1 } const v: A<number>; }
declare const x: N.A<string>;
x; x.a; x.b; x.base; N.v.a; N.v.b;`),
		).toEqual([
			"A<string>",
			"string",
			"string[]",
			"1",
			"number",
			"number[]",
		]);
	});

	it("has every block's bases, signatures, and index signatures", () => {
		expect(
			statements(`declare namespace N { interface Base { base: 1 } interface A { a: 1 } }
declare namespace N { interface A extends Base { b: 2 } interface B extends A { c: 3 } }
declare const x: N.B;
x.a; x.b; x.base; x.c;`),
		).toEqual(["1", "2", "1", "3"]);

		expect(
			statements(`declare namespace N { interface F { (x: string): 1; m(x: string): 1 } }
declare namespace N { interface F { (x: number): 2; m(x: number): 2; new (x: string): F } const f: F; }
N.f("a"); N.f(1); new N.f("s"); N.f.m("a"); N.f.m(1);`),
		).toEqual(["1", "2", "F", "1", "2"]);

		expect(
			statements(`declare namespace N { interface A { a: 1 } }
declare namespace N { interface A { [key: string]: number; [Symbol.iterator](): Iterator<number> } }
declare const x: N.A;
x.zzz; x[Symbol.iterator];`),
		).toEqual(["number", "() => Iterator<number>"]);

		expect(
			statements(`declare namespace N { interface A { self(): this; a: 1 } }
declare namespace N { interface A { other(): this; b: 2 } }
declare const x: N.A;
x.self().b; x.other().a;`),
		).toEqual(["2", "1"]);
	});

	it("is one in a namespace inside a namespace", () => {
		expect(
			statements(`declare namespace N { namespace M { interface A { a: 1 } } }
declare namespace N { namespace M { interface A { b: 2 } interface B { c: 3 } } }
declare const x: N.M.A; declare const y: N.M.B;
x.a; x.b; y.c;`),
		).toEqual(["1", "2", "3"]);

		expect(
			statements(`declare namespace A { namespace B { namespace C { interface I { a: 1 } } } }
declare namespace A { namespace B { namespace C { interface I { b: 2 } } const c: C.I; } }
declare const x: A.B.C.I;
x.a; x.b; A.B.c.b;`),
		).toEqual(["1", "2", "2"]);

		// And in one a module declares as a global.
		expect(
			statements(`export {};
declare global { namespace G { interface A { a: 1 } }
namespace G { interface A { b: 2 } const v: A; } }
G.v.a; G.v.b;`),
		).toEqual(["1", "2"]);
	});

	it("keeps a variable of its name beside it", () => {
		expect(
			statements(`declare namespace N { interface A { a: 1 } var A: { new(): A; s: 1 }; }
declare namespace N { interface A { b: 2 } const v: A; }
new N.A().a; new N.A().b; N.A.s; N.v.a;`),
		).toEqual(["1", "2", "1", "1"]);

		expect(
			statements(`declare namespace N { interface A { a: 1 } }
declare namespace N { interface A { b: 2 } var A: { new(): A; s: 1 }; }
declare namespace N { const v: A; }
new N.A().a; new N.A().b; N.A.s; N.v.a; N.v.b;`),
		).toEqual(["1", "2", "1", "1", "2"]);
	});

	it("joins a class of the name with the interface, and no dotted name", () => {
		expect(
			statements(`declare namespace N { class A { a: 1 } }
declare namespace N { interface A { b: 2 } }
declare const x: N.A;
x.a; x.b;`),
		).toEqual(["1", "2"]);

		// A namespace written with a dotted name is read by itself.
		expect(
			statements(`declare namespace N.M { interface A { a: 1 } }
declare namespace N { namespace M { interface A { b: 2 } } }
declare const x: N.M.A;
x.a;`),
		).toEqual(["unknown"]);
	});

	it("is two where each block declares it twice", () => {
		expect(
			statements(`declare namespace N { interface A { a: 1 } interface A { b: 2 } }
declare namespace N { interface A { c: 3 } interface A { d: 4 } }
declare const x: N.A;
x.a; x.b; x.c; x.d;`),
		).toEqual(["1", "2", "3", "4"]);
	});
});

describe("a use of something deprecated in a namespace of several blocks", () => {
	it("is one where the name another block exports is deprecated", () => {
		expect(
			deprecated(`namespace N {
/** @deprecated */
export const old = 1;
export const fresh = 2; }
namespace N { export const b = old; export const c = fresh; }
N.b; N.old;`),
		).toEqual(["5: old", "6: old"]);

		// And not one where the name is the library's deprecated one.
		expect(
			deprecated(`namespace N { export function escape(s: string) { return s; } }
namespace N { export const b = escape("a"); }
escape("b");`),
		).toEqual(["3: escape"]);
	});

	it("is one where every block's declaration is deprecated", () => {
		expect(
			deprecated(`declare namespace N {
/** @deprecated */
interface A { a: 1 } }
declare namespace N {
/** @deprecated */
interface A { b: 2 } const v: A; }`),
		).toEqual(["6: A"]);

		for (const code of [
			`declare namespace N {
/** @deprecated */
interface A { a: 1 } }
declare namespace N { interface A { b: 2 } const v: A; }`,
			`declare namespace N { interface A { a: 1 } const u: A; }
declare namespace N {
/** @deprecated */
interface A { b: 2 } const v: A; }`,
			`declare namespace N {
/** @deprecated */
interface A { a: 1 } }
declare namespace N {
/** @deprecated */
interface A { b: 2 } var A: { new(): A }; const v: A; }
new N.A();`,
		]) {
			expect(deprecated(code)).toEqual([]);
		}
	});
});

describe("a name read in one block of a namespace", () => {
	it("is what another block exports", () => {
		expect(
			statements(`namespace N { export const a = 1; export function f(): string { return ""; } }
namespace N { export const b = a; export const c = f(); }
N.b; N.c;`),
		).toEqual(["1", "string"]);

		expect(
			statements(`declare namespace N { type T = { t: 1 }; enum E { X, Y } class C { c: 1 } }
declare namespace N { const t: T; const e: E; const c: C; const x: E.X; }
N.t.t; N.e; N.c.c; N.x;`),
		).toEqual(["1", "E", "1", "E.X"]);
	});

	it("is that before anything around the namespace", () => {
		expect(
			statements(`interface A { top: 1 } const a = "s";
declare namespace N { interface A { a: 1 } }
namespace N { export const a = 1; }
declare namespace N { const v: A; }
namespace N { export const b = a; }
N.v.a; N.v.top; N.b;`),
		).toEqual(["1", "unknown", "1"]);

		// A name of the library's among them.
		expect(
			statements(`declare namespace N { interface Date { mine: 1 } interface Promise<T> { p: T } }
declare namespace N { const d: Date; const p: Promise<string>; const m: Map<string, Date>; }
N.d.mine; N.p.p; N.m.get("a");`),
		).toEqual(["1", "string", "Date | undefined"]);
	});

	it("is what its own block declares first", () => {
		expect(
			statements(`namespace N { export const a = 1; export interface A { x: 1 } }
namespace N { const a = "s"; interface A { y: 2 } export const b = a; export declare const v: A; }
N.b; N.v.y; N.v.x;`),
		).toEqual(['"s"', "2", "unknown"]);

		// And what a function inside it declares.
		expect(
			statements(`namespace N { export const a = 1; export interface A { x: 1 } }
namespace N { export function f<A>(a: string, q: A) { return a; } }
N.f("s", true);`),
		).toEqual(["string"]);
	});

	it("is not what a block keeps to itself", () => {
		expect(
			statements(`interface A { top: 1 } const a = "s";
namespace N { interface A { x: 1 } const a = 1; export const keep = a; }
namespace N { export declare const v: A; export const b = a; }
N.v.top; N.b; N.keep;`),
		).toEqual(["1", '"s"', "1"]);
	});

	it("is read through the namespaces around it", () => {
		expect(
			statements(`declare namespace N { interface A { a: 1 } }
declare namespace N { namespace M { interface A { m: 1 } const first: A; } }
declare namespace N { namespace M { const v: A; } const o: A; }
N.M.v.m; N.o.a; N.M.first.m;`),
		).toEqual(["1", "1", "1"]);

		expect(
			statements(`namespace N { export namespace M { export const v = 1 } }
namespace N { export namespace M { export const w = v; } export const z = M.v; export const y = M.w; }
N.M.v; N.M.w; N.z; N.y;`),
		).toEqual(["1", "1", "1", "1"]);
	});
});
