/**
 * @fileoverview The edges of the queries that list what a type holds and
 * that make a signature: the inputs each declines, and the few it reads
 * another way. Each answer here is one the conformance run grades against
 * `ts.TypeChecker` wherever it is given, through
 * `fixtures/conformance.json`.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	NODE_KIND_NAMES,
	parse,
	TYPE_NONE,
	TYPE_NUMBER,
	typeExportsOf,
	Types,
} from "../../src/index.js";
import { typesOf, type TypesFixture } from "./helpers.js";

/**
 * A reference to the last use of a name as a statement of its own.
 * @param code The source text.
 * @param name The name.
 * @returns The reference.
 */
function use(
	code: string,
	name: string,
): { type: string; start: number; end: number } {
	const start = code.lastIndexOf(`${name};`);

	return { type: "Identifier", start, end: start + name.length };
}

/**
 * The property names of each of some names, where each is last used.
 * @param code The source text.
 * @param names The names.
 * @returns The names of each one's properties, or `null`.
 */
function propertiesOf(code: string, ...names: string[]): (string[] | null)[] {
	const fixture = typesOf(code);

	return names.map(name => fixture.queries.getPropertyNames(use(code, name)));
}

/**
 * The index signatures of each of some names, where each is last used.
 * @param code The source text.
 * @param names The names.
 * @returns Each one's signatures, rendered, or `null`.
 */
function indexesOf(code: string, ...names: string[]): (string[] | null)[] {
	const fixture = typesOf(code);
	const queries = fixture.queries;

	return names.map(
		name =>
			queries
				.getIndexSignatures(use(code, name))
				?.map(
					index =>
						`${index.readonly ? "readonly " : ""}[${queries.typeToStringById(index.keyTypeId)}]: ${
							index.typeId === TYPE_NONE
								? "?"
								: queries.typeToStringById(index.typeId)
						}`,
				) ?? null,
	);
}

/**
 * The signature each call or `new` of a program goes through, in source
 * order.
 * @param fixture The fixture holding the program.
 * @returns Each signature, rendered, or `null`.
 */
function signaturesIn(fixture: TypesFixture): (string | null)[] {
	const found: (string | null)[] = [];

	for (let node = 1; node < fixture.ast.nodeCount; node++) {
		const kind = NODE_KIND_NAMES[fixture.ast.kind(node)];

		if (kind === "CallExpression" || kind === "NewExpression") {
			const signature = fixture.queries.getResolvedSignature(node);

			found.push(
				signature === TYPE_NONE
					? null
					: fixture.queries.typeToStringById(signature),
			);
		}
	}

	return found;
}

/**
 * What each export of a module means.
 * @param code The source text.
 * @returns One `name: meaning` for each export.
 */
function meaningsOf(code: string): string[] {
	const parsed = parse(code);
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "module" }));

	return typeExportsOf(types).map(entry => {
		const meaning =
			entry.isValue && entry.isType
				? "both"
				: entry.isValue
					? "value"
					: entry.isType
						? "type"
						: entry.isNamespace
							? "neither"
							: "unknown";

		return `${entry.name}: ${meaning}`;
	});
}

describe("the parameters a union's signature takes", () => {
	it("compares two number literals by the number each spells", () => {
		const fixture =
			typesOf(`declare const a: ((x: -1) => 1) | ((x: -1.0) => 2);
declare const b: ((x: 1) => 1) | ((x: 2) => 2);
declare const c: ((x: 1e3) => 1) | ((x: 1000) => 2);
declare const d: ((x: 1n) => 1) | ((x: 2n) => 2);
declare const e: ((x: 1_000) => 1) | ((x: 1000) => 2);
a(-1); b(null!); c(1000); d(null!); e(null!);`);

		expect(signaturesIn(fixture)).toEqual([
			"(-1) => 1 | 2",
			"(never) => 1 | 2",
			"(1e3) => 1 | 2",

			// A bigint and a separator are not read here.
			null,
			null,
		]);
	});

	it("keeps a class that extends a type of the library apart from another", () => {
		const fixture = typesOf(`class Failed extends Error { code = 1; }
class Plain { name = ""; }
declare const f: (() => Failed) | (() => Plain);
f();`);

		expect(signaturesIn(fixture)).toEqual(["() => Failed | Plain"]);
	});
});

describe("the type arguments a call's signature is written with", () => {
	it("answers as declared for what it cannot hold against a parameter", () => {
		const fixture =
			typesOf(`declare function spread<A>(a: A, ...rest: number[]): void;
declare function shaped<T>(o: { value: T }): void;
type Called<A> = { (x: A): void };
declare function called<T>(p: Called<T>, x: T): T;
declare function keyed<T>(o: { [key: symbol]: T; value: T }, x: T): T;
declare const s: string; declare const ns: number[];
declare const wide: { value: string; more: 1 };
spread(s, ...ns);
shaped(wide);
called(null!, s);
keyed(null!, s);`);

		expect(signaturesIn(fixture)).toEqual([
			// A spread says nothing of where an argument lands.
			"(A, number[]) => void",

			// An object type with another member is another type.
			"({ value: T }) => void",

			// An alias of a call signature, and a record that leaves a member out.
			"(Called<T>, T) => T",
			"({ value: T }, T) => T",
		]);
	});
});

describe("the members of a type declared with computed keys", () => {
	it("reads a class's body past its constructor and its static members", () => {
		const code = `class Held {
	[Symbol.iterator]() { return [1].values(); }
	accessor [Symbol.asyncIterator] = 1;
	[Symbol.hasInstance] = 1;
	static [Symbol.species] = 1;
	constructor(public a: number, b: string, public c = 1) {}
}
abstract class Shaped {
	abstract [Symbol.iterator](): void;
	abstract [Symbol.toStringTag]: string;
	own = 1;
}
class Patterned { [Symbol.iterator]() {} constructor(public [first]: number[]) {} }
enum Color { Red }
class ByEnum { [key: Color]: number; own = 1; }
declare const held: Held; declare const shaped: Shaped;
declare const patterned: Patterned; declare const byEnum: ByEnum;
held; shaped; patterned; byEnum;`;

		expect(
			propertiesOf(code, "held", "shaped", "patterned", "byEnum"),
		).toEqual([
			[
				"a",
				"c",
				"[Symbol.iterator]",
				"[Symbol.asyncIterator]",
				"[Symbol.hasInstance]",
			],
			["own", "[Symbol.iterator]", "[Symbol.toStringTag]"],

			// A parameter property that is a pattern, and a key that is an enum.
			null,
			null,
		]);
	});

	it("names no member for a key that is no well-known symbol", () => {
		const code = `declare const a: { b: symbol }; declare const list: { b: symbol }[];
const Sym = Symbol;
const byMember = { [a.b]: 1, x: 1 };
const byIndex = { [list[0].b]: 1, x: 1 };
const byOther = { [Sym.iterator]: 1, x: 1 };
const byMissing = { [missing]: 1, x: 1 };
byMember; byIndex; byOther; byMissing;`;

		expect(
			propertiesOf(code, "byMember", "byIndex", "byOther", "byMissing"),
		).toEqual([null, null, null, null]);

		// A symbol a name holds is no symbol of its own, and makes an index.
		expect(
			propertiesOf(
				`declare const held: symbol; const byName = { [held]: 1, x: 1 }; const spread = { ...(held ? { k: 1 } : {}), y: 1 };
byName; spread;`,
				"byName",
				"spread",
			),
		).toEqual([["x"], null]);
	});

	it("lists an index signature written with no type", () => {
		const code = `interface Bare { [key: symbol]; a: 1 }
declare const bare: Bare;
bare;`;

		expect(indexesOf(code, "bare")).toEqual([["[symbol]: ?"]]);
	});

	it("answers null for a key named by an alias that is no key type", () => {
		const code = `interface ByBuffers { [key: ArrayBufferLike]: number }
interface ByConstructor { [key: PromiseConstructorLike]: number }
declare const a: ByBuffers; declare const b: ByConstructor;
a; b;`;

		expect(indexesOf(code, "a", "b")).toEqual([null, null]);
	});
});

describe("the members of what the library declares", () => {
	it("lists an array's by whether it is readonly", () => {
		const code = `declare const list: number[]; declare const fixed: readonly number[];
list; fixed;`;
		const [list, fixed] = propertiesOf(code, "list", "fixed");

		expect(list).toContain("push");
		expect(fixed).toContain("concat");
		expect(fixed).not.toContain("push");
	});

	it("answers null for a type of the library that is called", () => {
		const code = `declare const dates: DateConstructor; dates;`;

		expect(propertiesOf(code, "dates")).toEqual([null]);
	});

	it("boxes an enum with no members as nothing", () => {
		const code = `enum Empty {} declare const empty: Empty; empty;`;
		const fixture = typesOf(code);

		expect(
			fixture.queries.getPropertyTypeId(use(code, "empty"), "toFixed"),
		).toBe(TYPE_NONE);
	});
});

describe("what an object literal spreads in", () => {
	it("answers null for a union with an indexed constituent, and for a key of no type", () => {
		const code = `declare const either: { [key: string]: number } | { a: 1 };
const ofEither = { ...either };
const byMissing = { [missing]: 1 };
ofEither; byMissing;`;

		expect(propertiesOf(code, "ofEither", "byMissing")).toEqual([
			null,
			null,
		]);
	});

	it("answers null for a type of another file that leaves a member out", () => {
		const far = typesOf(
			`declare const tag: unique symbol;
export interface Tagged { [tag]: number; a: 1 }`,
		).types;
		const code = `import { Tagged } from "./far.js";
declare const tagged: Tagged;
tagged;`;
		const parsed = parse(code);
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				imports: { "./far.js": far },
			}),
			parsed,
		);

		expect(queries.getPropertyNames(use(code, "tagged"))).toBeNull();
		expect(queries.getIndexSignatures(use(code, "tagged"))).toBeNull();
	});
});

describe("a namespace that exports names by a list", () => {
	it("reads each kind of declaration a name may have", () => {
		expect(
			meaningsOf(`export namespace OfFunction { function f() {} export { f }; }
export namespace OfDeclared { declare function g(): void; export { g }; }
export namespace OfClass { class C {} export { C }; }
export namespace OfEnum { enum E { A } export { E }; }
export namespace OfNamespace { namespace Inner { export const v = 1; } export { Inner }; }
export namespace OfAlias { type T = 1; export { T }; }
export namespace OfInterface { interface I { x: 1 } export { I }; }
namespace Source { export const v = 1; }
export namespace OfImport { import V = Source.v; export { V }; }
export namespace OfPattern { const [p] = [1]; type p = 1; export { p }; }
export namespace FromModule { export { a } from "./a.js"; }`),
		).toEqual([
			"OfFunction: value",
			"OfDeclared: value",
			"OfClass: value",
			"OfEnum: value",
			"OfNamespace: value",
			"OfAlias: neither",
			"OfInterface: neither",
			"OfImport: value",

			// The pattern is a statement of its own, and a value.
			"OfPattern: value",

			// A list with a module is no declaration of a namespace's.
			"FromModule: unknown",
		]);
	});
});

describe("a sign written on a literal", () => {
	it("makes a literal only where nothing stands between the two", () => {
		const code = `const negative = -1;
const commented = -/* c */1;
const big = -2n;
const positiveBig = +2n;
const text = -"3";
negative; commented; big; positiveBig; text;`;
		const fixture = typesOf(code);

		expect(
			["negative", "commented", "big", "positiveBig", "text"].map(name =>
				fixture.queries.typeToString(use(code, name)),
			),
		).toEqual(["-1", "number", "-2n", "number", "number"]);
	});
});

describe("the rest of what a query declines or renders", () => {
	it("reads an abstract accessor under a symbol, and an alias of other types", () => {
		const code = `abstract class Held { abstract accessor [Symbol.toStringTag]: string; own = 1; }
interface BySettled { [key: PromiseSettledResult]: number }
interface ByLocale { [key: Intl.LocalesArgument]: number }
declare const held: Held; declare const a: BySettled; declare const b: ByLocale;
held; a; b;`;

		expect(propertiesOf(code, "held")).toEqual([
			["own", "[Symbol.toStringTag]"],
		]);
		expect(indexesOf(code, "a", "b")).toEqual([null, null]);
	});

	it("reads an array written with no element type", () => {
		const code = `declare const bare: Array; bare;`;
		const fixture = typesOf(code);
		const queries = fixture.queries;

		expect(queries.getIndexSignatures(use(code, "bare"))).toEqual([
			{ keyTypeId: TYPE_NUMBER, typeId: TYPE_NONE, readonly: false },
		]);
		expect(queries.getElementTypeId(use(code, "bare"))).toBe(TYPE_NONE);
		expect(queries.resolvedTypeFlagsById(TYPE_NONE)).toBe(0);
		expect(queries.typeFlagsById(TYPE_NONE)).toBe(0);
	});

	it("says what typeof makes of an intersection", () => {
		const code = `declare const objects: { a: 1 } & { b: 2 };
declare const branded: string & { brand: true };
declare const mixed: (() => void) & { tag: 1 };
objects; branded; mixed;`;
		const queries = typesOf(code).queries;

		expect(queries.isTypeOf(use(code, "objects"), "object")).toBe(true);
		expect(queries.isTypeOf(use(code, "objects"), "string")).toBe(false);
		expect(queries.isTypeOf(use(code, "branded"), "string")).toBe(true);
		expect(queries.isTypeOf(use(code, "mixed"), "function")).toBe(true);
	});

	it("awaits a class that extends Promise with no type argument", () => {
		const code = `class Bare extends Promise {}
declare const bare: Bare;
bare;`;
		const queries = typesOf(code).queries;

		expect(queries.getAwaitedTypeId(use(code, "bare"))).toBe(TYPE_NONE);
	});

	it("takes null out of a union with a unique symbol in it", () => {
		const code = `declare const tag: unique symbol;
declare const one: typeof tag | symbol | null;
declare const two: typeof tag | string | undefined;
one; two;`;
		const queries = typesOf(code).queries;

		// A unique symbol beside others is a union this does not make.
		expect(queries.getNonNullableTypeId(use(code, "two"))).toBe(TYPE_NONE);
		expect(queries.getNonNullableTypeId(use(code, "one"))).toBe(TYPE_NONE);
	});

	it("renders an assertion, and a tuple with an optional and a rest element", () => {
		const code = `declare function check(x: unknown): asserts x;
declare function isText(x: unknown): asserts x is string;
declare const tuple: [first: string, second?: number, ...rest: boolean[]];
declare const spread: [...string[], number];
check; isText; tuple; spread;`;
		const queries = typesOf(code).queries;

		expect(queries.typeToString(use(code, "check"))).toBe(
			"(unknown) => asserts x",
		);
		expect(queries.typeToString(use(code, "isText"))).toBe(
			"(unknown) => asserts x is string",
		);
		expect(queries.typeToString(use(code, "tuple"))).toBe(
			"[string, number?, ...boolean[]]",
		);
		expect(queries.typeToString(use(code, "spread"))).toBe(
			"[...string[], number]",
		);
	});
});

describe("more of what the walk and the queries read", () => {
	it("looks a listed name up among declarations written after the list", () => {
		expect(
			meaningsOf(`export namespace OfFunction { export { f }; function f() {} }
export namespace OfDeclared { export { g }; if (true) {} declare function g(): void; }
export namespace OfClass { export { C }; class C {} }
export namespace OfTypes { export { T, I }; type T = 1; interface I { x: 1 } }`),
		).toEqual([
			"OfFunction: value",
			"OfDeclared: value",
			"OfClass: value",
			"OfTypes: neither",
		]);
	});

	it("says an interface that inherits a call signature is a function", () => {
		const code = `interface Fn { (): void }
interface Sub extends Fn { tag: 1 }
declare const sub: Sub;
sub;`;
		const queries = typesOf(code).queries;

		expect(queries.isTypeOf(use(code, "sub"), "function")).toBe(true);
		expect(queries.isTypeOf(use(code, "sub"), "object")).toBe(false);

		// A name typeof never answers.
		expect(queries.isTypeOf(use(code, "sub"), "nothing" as never)).toBe(
			false,
		);
	});

	it("keeps two references apart that take a different number of arguments", () => {
		const code = `declare const one: Map<string, number> | Map<string> | null;
one;`;
		const queries = typesOf(code).queries;

		expect(
			queries.typeToStringById(
				queries.getNonNullableTypeId(use(code, "one")),
			),
		).toBe("Map<string, number> | Map<string>");
	});

	it("copies an index signature with the type another file declares", () => {
		const far = typesOf(
			`export interface Keyed { [key: string]: number; fixed: 1 }
export class Indexed { [index: number]: string; own = 1; }`,
		).types;
		const code = `import { Keyed, Indexed } from "./far.js";
declare const keyed: Keyed; declare const indexed: Indexed;
keyed; indexed;`;
		const parsed = parse(code);
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				imports: { "./far.js": far },
			}),
			parsed,
		);

		expect(queries.getPropertyNames(use(code, "keyed"))).toEqual(["fixed"]);
		expect(
			queries
				.getIndexSignatures(use(code, "keyed"))
				?.map(index => queries.typeToStringById(index.keyTypeId)),
		).toEqual(["string"]);
		expect(queries.getPropertyNames(use(code, "indexed"))).toEqual(["own"]);
		expect(
			queries
				.getIndexSignatures(use(code, "indexed"))
				?.map(index => queries.typeToStringById(index.typeId)),
		).toEqual(["string"]);
	});
});
