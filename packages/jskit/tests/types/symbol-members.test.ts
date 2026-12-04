/**
 * @fileoverview The members a class, an interface, or a type literal
 * declares under a well-known symbol, `[Symbol.iterator]`: each has a
 * type, flags, and a declaration as a member under a name has, and a type
 * read from another file's buffer lists them.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	TMF_GETTER,
	TMF_METHOD,
	TMF_OPTIONAL,
	TMF_READONLY,
	TMF_SYMBOL,
	Types,
} from "../../src/index.js";
import { typesOf } from "./helpers.js";

/**
 * A reference to a name where it is read alone, `name;`.
 * @param code The source text.
 * @param name The name.
 * @returns The reference.
 */
function use(
	code: string,
	name: string,
): { type: string; start: number; end: number } {
	const start = new RegExp(`(?<![\\w$])${name};`, "u").exec(code)!.index;

	return { type: "Identifier", start, end: start + name.length };
}

/**
 * The type of a member of a name, spelled out.
 * @param queries The queries.
 * @param code The source text.
 * @param name The name.
 * @param member The member's name.
 * @returns The type as text, `null` for a member with none.
 */
function memberOf(
	queries: Types,
	code: string,
	name: string,
	member: string,
): string | null {
	const type = queries.getPropertyTypeId(use(code, name), member);

	return type === 0 ? null : queries.typeToStringById(type);
}

describe("a member under a well-known symbol", () => {
	it("has a type, flags, and a declaration on an object literal", () => {
		const code = `const o = {
	[Symbol.iterator]() { return [1][Symbol.iterator](); },
	a: 1,
	get [Symbol.toStringTag]() { return "x"; },
	[Symbol.species]: 1,
	[Symbol.species]: "later",
};
const fixed = { [Symbol.match]: [1] } as const;
declare const key: string; const open = { [key]: 1, [Symbol.search]: 2 };
o; fixed; open;`;
		const { queries } = typesOf(code);

		expect(queries.getPropertyNames(use(code, "o"))).toEqual([
			"a",
			"[Symbol.iterator]",
			"[Symbol.toStringTag]",
			"[Symbol.species]",
		]);
		expect(memberOf(queries, code, "o", "[Symbol.iterator]")).toBe(
			"() => ArrayIterator<number>",
		);
		expect(memberOf(queries, code, "o", "[Symbol.toStringTag]")).toBe(
			"string",
		);
		expect(memberOf(queries, code, "o", "[Symbol.species]")).toBe("string");
		expect(memberOf(queries, code, "o", "[Symbol.match]")).toBeNull();
		expect(memberOf(queries, code, "fixed", "[Symbol.match]")).toBe(
			"readonly [1]",
		);
		expect(
			queries.getPropertyDeclaration(use(code, "o"), "[Symbol.iterator]"),
		).not.toBeNull();

		// Beside a key that names nothing, the member is still read.
		expect(memberOf(queries, code, "open", "[Symbol.search]")).toBe(
			"number",
		);
	});

	it("has a type, flags, and a declaration", () => {
		const code = `interface Listed {
	[Symbol.iterator](): Iterator<string>;
	readonly [Symbol.toStringTag]: string;
	[Symbol.asyncIterator]?: () => AsyncIterator<number>;
	get [Symbol.unscopables](): object;
	plain: 1;
}
class Made {
	[Symbol.iterator](): Iterator<number> { return null!; }
	get [Symbol.toStringTag](): string { return "Made"; }
	readonly [Symbol.species] = 1;
	protected [Symbol.match]?: string;
	static [Symbol.hasInstance](value: unknown) { return true; }
}
type Literal = { [Symbol.iterator](): Iterator<boolean>; l: 1 };
declare const listed: Listed; declare const made: Made; declare const literal: Literal;
listed; made; literal;`;
		const { queries, ast } = typesOf(code);

		expect(memberOf(queries, code, "listed", "[Symbol.iterator]")).toBe(
			"() => Iterator<string>",
		);
		expect(memberOf(queries, code, "listed", "[Symbol.toStringTag]")).toBe(
			"string",
		);
		expect(
			memberOf(queries, code, "listed", "[Symbol.asyncIterator]"),
		).toBe("() => AsyncIterator<number>");
		expect(memberOf(queries, code, "listed", "[Symbol.unscopables]")).toBe(
			"object",
		);
		expect(memberOf(queries, code, "made", "[Symbol.iterator]")).toBe(
			"() => Iterator<number>",
		);
		expect(memberOf(queries, code, "made", "[Symbol.toStringTag]")).toBe(
			"string",
		);
		expect(memberOf(queries, code, "literal", "[Symbol.iterator]")).toBe(
			"() => Iterator<boolean>",
		);

		// A static one is the constructor's, and no instance has it.
		expect(
			memberOf(queries, code, "made", "[Symbol.hasInstance]"),
		).toBeNull();
		expect(memberOf(queries, code, "listed", "[Symbol.split]")).toBeNull();
		expect(memberOf(queries, code, "listed", "[plain]")).toBeNull();

		expect(
			queries.getPropertyFlags(use(code, "listed"), "[Symbol.iterator]"),
		).toBe(TMF_METHOD | TMF_SYMBOL);
		expect(
			queries.getPropertyFlags(
				use(code, "listed"),
				"[Symbol.toStringTag]",
			),
		).toBe(TMF_READONLY | TMF_SYMBOL);
		expect(
			queries.getPropertyFlags(
				use(code, "listed"),
				"[Symbol.asyncIterator]",
			),
		).toBe(TMF_OPTIONAL | TMF_SYMBOL);
		expect(
			queries.getPropertyFlags(
				use(code, "listed"),
				"[Symbol.unscopables]",
			),
		).toBe(TMF_GETTER | TMF_SYMBOL);
		expect(
			queries.getPropertyFlags(use(code, "made"), "[Symbol.species]"),
		).toBe(TMF_READONLY | TMF_SYMBOL);
		expect(
			queries.getPropertyFlags(use(code, "made"), "[Symbol.split]"),
		).toBe(0);

		const declaration = queries.getPropertyDeclaration(
			use(code, "listed"),
			"[Symbol.iterator]",
		)!;

		expect(code.slice(ast.start(declaration), ast.end(declaration))).toBe(
			"[Symbol.iterator](): Iterator<string>;",
		);
		expect(
			queries.getPropertyDeclaration(use(code, "made"), "[Symbol.split]"),
		).toBeNull();
	});

	it("is found through a base, with the arguments a reference wrote", () => {
		const code = `interface Base<T> { [Symbol.iterator](): Iterator<T>; readonly [Symbol.toStringTag]: T }
interface Sub extends Base<string> { own: 1 }
class Root { [Symbol.iterator](): Iterator<number> { return null!; } }
class Leaf extends Root { leaf = 1; }
declare const base: Base<number>; declare const sub: Sub; declare const leaf: Leaf;
base; sub; leaf;`;
		const { queries } = typesOf(code);

		expect(memberOf(queries, code, "base", "[Symbol.toStringTag]")).toBe(
			"number",
		);
		expect(memberOf(queries, code, "sub", "[Symbol.toStringTag]")).toBe(
			"string",
		);
		expect(memberOf(queries, code, "leaf", "[Symbol.iterator]")).toBe(
			"() => Iterator<number>",
		);
		expect(
			queries.getPropertyFlags(use(code, "leaf"), "[Symbol.iterator]"),
		).toBe(TMF_METHOD | TMF_SYMBOL);
		expect(
			queries.getPropertyFlags(use(code, "sub"), "[Symbol.toStringTag]"),
		).toBe(TMF_READONLY | TMF_SYMBOL);
	});

	it("folds the signatures of one into overloads, apart from a name's", () => {
		const code = `interface Twice {
	[Symbol.replace](value: string): string;
	[Symbol.replace](value: number): number;
	"[Symbol.replace]"(): 1;
}
interface Merged { [Symbol.search](value: string): 1 }
interface Merged { [Symbol.search](value: number): 2; m: 1 }
class Behind {
	[Symbol.split](value: string): string;
	[Symbol.split](value: number): number;
	[Symbol.split](value: unknown): unknown { return value; }
	plain(): void {}
}
declare const twice: Twice; declare const merged: Merged; declare const behind: Behind;
twice; merged; behind;`;
		const { queries } = typesOf(code);

		// The member under the name is found first, as it is one.
		expect(memberOf(queries, code, "twice", "[Symbol.replace]")).toBe(
			"() => 1",
		);
		expect(memberOf(queries, code, "merged", "[Symbol.search]")).toBe(
			"{ (string): 1; (number): 2; }",
		);

		// The implementation is behind the overloads, and no signature.
		expect(memberOf(queries, code, "behind", "[Symbol.split]")).toBe(
			"{ (string): string; (number): number; }",
		);
		expect(queries.getPropertyNames(use(code, "merged"))).toEqual([
			"m",
			"[Symbol.search]",
		]);
	});

	it("is listed for a type read from another file's buffer", () => {
		const farCode = `export interface Listed { [Symbol.iterator](): Iterator<string>; c: 1; readonly [Symbol.toStringTag]: string }
export class Made { [Symbol.iterator](): Iterator<number> { return null!; } d = 1; static [Symbol.hasInstance](x: unknown) { return true; } }
export class Leaf extends Made { leaf = 1; }
export type Literal = { [Symbol.asyncIterator](): AsyncIterator<1>; l: 1 };
export interface Both { [key: symbol]: number; [Symbol.iterator](): Iterator<1> }`;
		const farParsed = parse(farCode);
		const far = inferTypes(
			farParsed,
			analyze(farParsed, { sourceType: "module" }),
		);
		const code = `import { Listed, Made, Leaf, Literal, Both } from "./far";
declare const listed: Listed; declare const made: Made; declare const leaf: Leaf; declare const literal: Literal; declare const both: Both;
listed; made; leaf; literal; both;`;
		const parsed = parse(code);
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				imports: { "./far": far },
			}),
			parsed,
		);

		expect(queries.getPropertyNames(use(code, "listed"))).toEqual([
			"c",
			"[Symbol.iterator]",
			"[Symbol.toStringTag]",
		]);
		expect(queries.getPropertyNames(use(code, "made"))).toEqual([
			"d",
			"[Symbol.iterator]",
		]);
		expect(queries.getPropertyNames(use(code, "leaf"))).toEqual([
			"leaf",
			"d",
			"[Symbol.iterator]",
		]);
		expect(queries.getPropertyNames(use(code, "literal"))).toEqual([
			"l",
			"[Symbol.asyncIterator]",
		]);
		expect(queries.getPropertyNames(use(code, "both"))).toEqual([
			"[Symbol.iterator]",
		]);
		expect(queries.getIndexSignatures(use(code, "both"))).toEqual([
			expect.objectContaining({ readonly: false }),
		]);

		expect(memberOf(queries, code, "listed", "[Symbol.iterator]")).toBe(
			"() => Iterator<string>",
		);
		expect(memberOf(queries, code, "leaf", "[Symbol.iterator]")).toBe(
			"() => Iterator<number>",
		);
		expect(
			queries.getPropertyFlags(
				use(code, "listed"),
				"[Symbol.toStringTag]",
			),
		).toBe(TMF_READONLY | TMF_SYMBOL);

		// It was declared in another file, which this one has no node of.
		expect(
			queries.getPropertyDeclaration(
				use(code, "listed"),
				"[Symbol.iterator]",
			),
		).toBeNull();
	});

	it("is not read where Symbol may not be the global", () => {
		const code = `const Symbol = { iterator: "x" } as const;
interface Shadowed { [Symbol.iterator](): 1; a: 1 }
class Kept { [Symbol.iterator] = 1; b = 1; }
declare const shadowed: Shadowed; declare const kept: Kept;
shadowed; kept;`;
		const { queries, tree } = typesOf(code);

		expect(
			memberOf(queries, code, "shadowed", "[Symbol.iterator]"),
		).toBeNull();
		expect(memberOf(queries, code, "kept", "[Symbol.iterator]")).toBeNull();
		expect(tree.types.some(type => type.extra !== undefined)).toBe(false);
	});
});
