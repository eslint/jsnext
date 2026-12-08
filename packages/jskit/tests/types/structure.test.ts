/**
 * @fileoverview The queries that list what a type holds, where a
 * `ts.TypeChecker` lists it: a type's properties, the types it extends,
 * its index signatures, and its type arguments. A list is a claim to be
 * complete, so each answers `null` — "no idea" — for a type whose
 * structure is not all in the buffer, and the conformance run grades
 * every list that is given against the checker's.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, Types } from "../../src/index.js";
import { typesOf } from "./helpers.js";

/**
 * The property names of the type an identifier has where it is read.
 * @param code The source text.
 * @param snippet The identifier's text, with enough after it to be found.
 * @returns The names, or `null`.
 */
function propertiesAt(code: string, snippet: string): string[] | null {
	const fixture = typesOf(code);
	const name = /^[\w$]+/u.exec(snippet)![0];
	const start = new RegExp(`(?<![\\w$])${name};`, "u").exec(code)!.index;

	return fixture.queries.getPropertyNames({
		type: "Identifier",
		start,
		end: start + name.length,
	});
}

describe("the properties of a type", () => {
	it("lists a member under a well-known symbol as it is written", () => {
		const code = `class It { [Symbol.iterator]() { return [1].values(); } a = 1; static [Symbol.hasInstance]() { return true; } }
declare const it1: It;
it1;
interface Tagged { readonly [Symbol.toStringTag]: string; [Symbol.asyncIterator](): AsyncIterator<number>; x: 1 }
declare const tagged: Tagged;
tagged;
const o = { [Symbol.iterator]: 1, a: 1 };
o;
const made = Symbol("made");`;

		expect(propertiesAt(code, "it1;")).toEqual(["a", "[Symbol.iterator]"]);
		expect(propertiesAt(code, "tagged;")).toEqual([
			"x",
			"[Symbol.toStringTag]",
			"[Symbol.asyncIterator]",
		]);
		expect(propertiesAt(code, "o;")).toEqual(["[Symbol.iterator]", "a"]);
	});

	it("lists the symbol members of a library type and of a primitive", () => {
		const code = `declare const text: string;
text;
declare const big: bigint;
big;
class Mine extends Map<string, number> { extra = 1; }
declare const mine: Mine;
mine;
declare const promise: Promise<number>;
promise;`;

		expect(propertiesAt(code, "text;")).toContain("[Symbol.iterator]");
		expect(propertiesAt(code, "text;")).toContain("charAt");
		expect(propertiesAt(code, "big;")).toEqual([
			"toString",
			"toLocaleString",
			"valueOf",
			"[Symbol.toStringTag]",
		]);
		expect(propertiesAt(code, "mine;")).toEqual([
			"extra",
			"clear",
			"delete",
			"forEach",
			"get",
			"has",
			"set",
			"size",
			"entries",
			"keys",
			"values",
			"[Symbol.iterator]",
			"[Symbol.toStringTag]",
		]);
		expect(propertiesAt(code, "promise;")).toEqual([
			"then",
			"catch",
			"finally",
			"[Symbol.toStringTag]",
		]);
	});

	it("lists no symbol member where Symbol may not be the global", () => {
		const shadowed = `const Symbol = { iterator: "x" } as const;
class It { [Symbol.iterator]() {} a = 1; }
declare const it1: It;
it1;`;
		const computed = `const key = "k";
class Keyed { [key] = 1; }
declare const keyed: Keyed;
keyed;
class Patterned { constructor(public [a]: number[]) {} }
declare const patterned: Patterned;
patterned;
class Indexed { [key: \`a\${string}\`]: number; }
declare const indexed: Indexed;
indexed;`;

		expect(propertiesAt(shadowed, "it1;")).toBeNull();
		expect(propertiesAt(computed, "keyed;")).toBeNull();
		expect(propertiesAt(computed, "patterned;")).toBeNull();

		// A pattern in a class's body is read as an interface's is.
		expect(propertiesAt(computed, "indexed;")).toEqual([]);
	});

	it("answers no index signatures for a library type that has one", () => {
		const code = `declare const text: string;
text;
declare const bytes: Uint8Array;
bytes;`;
		const fixture = typesOf(code);
		const at = (name: string): number =>
			code.indexOf(`
${name};`) + 1;

		for (const name of ["text", "bytes"]) {
			const node = {
				type: "Identifier",
				start: at(name),
				end: at(name) + name.length,
			};

			expect(fixture.queries.getPropertyNames(node)).not.toBeNull();
			expect(fixture.queries.getIndexSignatures(node)).toBeNull();
		}
	});

	it("names a member written with a numeric key by the number", () => {
		const code = `const o = { 0x10: 1, 1e3: 2, 1_000: 3, 0.50: 4, 7: 5 };
o;
interface I { 0b11: string; 1e21: number }
declare const i: I;
i;`;

		expect(propertiesAt(code, "o;")).toEqual(["16", "1000", "0.5", "7"]);
		expect(propertiesAt(code, "i;")).toEqual(["3", "1e+21"]);
	});

	it("lists what an interface declares, in order", () => {
		const code = `interface Point { x: number; y?: number; move(): void }
declare const point: Point;
point;`;

		expect(propertiesAt(code, "point;")).toEqual(["x", "y", "move"]);
	});

	it("lists the members of every interface a type extends, a name once", () => {
		const code = `interface A { a: string; shared: string }
interface B extends A { b: number; shared: "x" }
interface C extends B, A { c: boolean }
declare const value: C;
value;`;

		expect(propertiesAt(code, "value;")).toEqual(["c", "b", "shared", "a"]);
	});

	it("lists a class's fields, methods, accessors, and private names", () => {
		const code = `class Base { base = 1; }
class Box extends Base {
	value = 1;
	private hidden = 2;
	#secret = 3;
	static made = 4;
	constructor(public given: string) { super(); }
	get size() { return 1; }
	set size(next: number) {}
	read() { return this.#secret; }
}
const box = new Box("a");
box;`;

		expect(propertiesAt(code, "box;")).toEqual([
			"value",
			"hidden",
			"#secret",
			"given",
			"size",
			"read",
			"base",
		]);
	});

	it("lists the members of a type literal and of an object literal", () => {
		const code = `declare const typed: { a: string; readonly b: number };
const literal = { c: 1, d() {} };
typed; literal;`;

		expect(propertiesAt(code, "typed;")).toEqual(["a", "b"]);
		expect(propertiesAt(code, "literal;")).toEqual(["c", "d"]);
	});

	it("lists every declaration of an interface declared more than once", () => {
		const code = `interface Merged { p: string }
interface Merged { q: number }
declare const merged: Merged;
merged;`;

		expect(propertiesAt(code, "merged;")).toEqual(["p", "q"]);
	});

	it("follows an alias and a type parameter's constraint", () => {
		const code = `interface Point { x: number }
type Alias = Point;
declare const aliased: Alias;
function f<T extends Point>(constrained: T) { constrained; }
aliased;`;

		expect(propertiesAt(code, "aliased;")).toEqual(["x"]);
		expect(propertiesAt(code, "constrained;")).toEqual(["x"]);
	});

	it("leaves out an index signature", () => {
		const code = `interface Bag { [key: string]: unknown; size: number }
declare const bag: Bag;
bag;`;

		expect(propertiesAt(code, "bag;")).toEqual(["size"]);
	});

	it("lists the members of a base the standard library declares", () => {
		const code = `class FromLib extends Error { code = 1; }
class Deeper extends TypeError { more = 1; }
interface Thenable extends PromiseLike<string> { extra: number }
declare const a: FromLib;
declare const b: Deeper;
declare const c: Thenable;
declare const d: Error;
a; b; c; d;`;

		expect(propertiesAt(code, "a;")).toEqual([
			"code",
			"name",
			"message",
			"stack",
			"cause",
		]);
		expect(propertiesAt(code, "b;")).toEqual([
			"more",
			"name",
			"message",
			"stack",
			"cause",
		]);
		expect(propertiesAt(code, "c;")).toEqual(["extra", "then"]);
		expect(propertiesAt(code, "d;")).toEqual([
			"name",
			"message",
			"stack",
			"cause",
		]);
	});

	it("lists the members of what an expression after extends constructs", () => {
		const code = `declare function mixin<T>(base: T): T;
class Plain { plain = 1; }
const Alias = Plain;
class FromCall extends mixin(Plain) { own = 1; }
class FromAlias extends Alias { other = 1; }
declare const a: FromCall;
declare const b: FromAlias;
a; b;`;

		expect(propertiesAt(code, "a;")).toEqual(["own", "plain"]);
		expect(propertiesAt(code, "b;")).toEqual(["other", "plain"]);
	});

	it("answers null where a base is out of reach", () => {
		const code = `import { Far } from "./far.js";
declare function make(): unknown;
class Plain {}
class FromFile extends Far { own = 1; }
class FromCall extends make() { own = 1; }
class FromLib extends Map<string, number> { own = 1; }
class Renamed extends Error { own = 1; }
interface Error { added: number }
interface FromMissing extends Missing { own: number }
interface FromUtility extends Partial<Plain> { own: number }
interface FromArray extends Array<string> { own: number }
declare const a: FromFile;
declare const b: FromCall;
declare const c: FromLib;
declare const d: FromMissing;
declare const e: FromUtility;
declare const f: FromArray;
declare const g: Renamed;
declare const h: Intl.NumberFormat;
a; b; c; d; e; f; g; h;`;

		for (const name of ["a", "b", "d", "e", "g"]) {
			expect(propertiesAt(code, `${name};`)).toBeNull();
		}

		// One several blocks of a namespace of the library's add to is in reach.
		expect(propertiesAt(code, "h;")).toContain("formatToParts");

		// A base of the library's is in reach, symbol members and all.
		expect(propertiesAt(code, "c;")).toContain("[Symbol.iterator]");
		expect(propertiesAt(code, "f;")).toContain("push");
	});

	it("lists a class and an interface of one name together", () => {
		const code = `interface Extra { e: boolean }
class Base { base = 1; }
interface Both extends Extra { q: number }
class Both extends Base { p = 1; }
declare const both: Both;
both;`;

		expect(propertiesAt(code, "both;")).toEqual(["q", "p", "base", "e"]);
	});

	it("reads the declarations of one scope as the one type they are", () => {
		const code = `namespace N { export interface Twice { a: number } export class Both { c = 1; } }
namespace N { export interface Twice { b: number } export interface Both { i: number } }
namespace M { export namespace Deep { export interface D { x: 1 } } }
namespace M { export namespace Deep { export interface D { y: 2 } } }
function scoped() { class Local { x = 1; } let inner!: Local; inner; }
class Local { y = 2; }
{ interface Block { p: 1 } var first!: Block; }
{ interface Block { q: 1 } var second!: Block; }
switch (1) { default: { interface Block { r: 1 } var third!: Block; } }
class Held { static { interface Block { s: 1 } var fourth!: Block; fourth; } }
declare const twice: N.Twice;
declare const both: N.Both;
declare const deep: M.Deep.D;
declare const local: Local;
twice; both; deep; local; first; second; third;`;

		// A namespace written twice is one namespace.
		expect(propertiesAt(code, "twice;")).toEqual(["a", "b"]);
		expect(propertiesAt(code, "both;")).toEqual(["c", "i"]);
		expect(propertiesAt(code, "deep;")).toEqual(["x", "y"]);

		// A function and a block each have a scope of their own.
		expect(propertiesAt(code, "local;")).toEqual(["y"]);
		expect(propertiesAt(code, "inner;")).toEqual(["x"]);
		expect(propertiesAt(code, "first;")).toEqual(["p"]);
		expect(propertiesAt(code, "second;")).toEqual(["q"]);
		expect(propertiesAt(code, "third;")).toEqual(["r"]);
		expect(propertiesAt(code, "fourth;")).toEqual(["s"]);
	});

	it("merges what an ambient namespace exports without saying so", () => {
		const code = `declare namespace N { interface A { a: 1 } const made: A; namespace In { interface C { c1: 1 } } }
declare namespace N { interface A { b: 2 } namespace In { interface C { c2: 2 } } }
declare namespace Mixed { interface M { a: 1 } }
declare namespace Mixed { export interface M { b: 2 } }
declare namespace One { interface O { a: 1 } interface O { b: 2 } class K { k: 1 } interface K { more: 2 } }
declare namespace Half { interface H { a: 1 } }
namespace Half { export interface H { b: 2 } }
declare const a: N.A; declare const c: N.In.C; declare const m: Mixed.M;
declare const o: One.O; declare const k: One.K; declare const h: Half.H;
const read = N.made;
a; c; m; o; k; h; read;`;

		expect(propertiesAt(code, "a;")).toEqual(["a", "b"]);
		expect(propertiesAt(code, "read;")).toEqual(["a", "b"]);

		// A namespace inside an ambient one is ambient too.
		expect(propertiesAt(code, "c;")).toEqual(["c1", "c2"]);

		// One with what another body exports by saying so.
		expect(propertiesAt(code, "m;")).toEqual(["a", "b"]);
		expect(propertiesAt(code, "h;")).toEqual(["a", "b"]);
		expect(propertiesAt(code, "o;")).toEqual(["a", "b"]);
		expect(propertiesAt(code, "k;")).toEqual(["k", "more"]);
	});

	it("lists an interface a script declares under a name of the library's", () => {
		const code = `interface Date { stamp: number }
interface Date { again: number; stamp: number }
interface Error { code: number }
interface Promise<T> { settle(): void }
interface Mine { a: 1 }
interface Set<U> { other: U }
interface RegExp extends Date { r: 1 }
declare const d: Date; declare const e: Error; declare const te: TypeError;
declare const p: Promise<string>; declare const m: Mine;
declare const st: Set<string>; declare const re: RegExp;
d; e; te; p; m; st; re;`;

		// The library's, then the script's, then those under a symbol.
		expect(propertiesAt(code, "d;")!.slice(-4)).toEqual([
			"toJSON",
			"stamp",
			"again",
			"[Symbol.toPrimitive]",
		]);
		expect(propertiesAt(code, "e;")).toEqual([
			"name",
			"message",
			"stack",
			"cause",
			"code",
		]);
		expect(propertiesAt(code, "p;")).toEqual([
			"then",
			"catch",
			"finally",
			"settle",
			"[Symbol.toStringTag]",
		]);

		// What is added to a base is the base's.
		expect(propertiesAt(code, "te;")).toEqual([
			"name",
			"message",
			"stack",
			"cause",
			"code",
		]);

		// A name the library does not declare is the script's alone.
		expect(propertiesAt(code, "m;")).toEqual(["a"]);

		// Other type parameters, or a base, are more than names.
		expect(propertiesAt(code, "st;")).toBeNull();
		expect(propertiesAt(code, "re;")).toBeNull();
	});

	it("answers null where a declaration's scope is not known", () => {
		const code = `namespace N { interface Kept { a: number } export declare const one: Kept; }
namespace N { interface Kept { b: number } export declare const two: Kept; }
declare namespace Listed { interface X { a: 1 } export {}; }
declare namespace Listed { interface X { b: 1 } }
declare module "far" { interface Y { a: 1 } }
interface Y { b: 1 }
namespace A.B { export interface Z { a: 1 } }
namespace A.B { export interface Z { b: 1 } }
declare const x: Listed.X;
declare const y: Y;
declare const z: A.B.Z;
const one = N.one;
one; x; y; z;`;

		// Not exported, which is local to the body unless it is ambient.
		expect(propertiesAt(code, "one;")).toBeNull();

		// An ambient body with an export list exports what the list says.
		expect(propertiesAt(code, "x;")).toEqual(["b"]);
		expect(propertiesAt(code, "y;")).toBeNull();
		expect(propertiesAt(code, "z;")).toBeNull();
	});

	it("lists what an object literal spreads in and what it computes a key for", () => {
		const code = `interface Shape { s: string; method(): void }
declare const other: { z: number };
declare const shape: Shape;
const name = "named";
const spread = { ...other, a: 1 };
const twice = { ...spread, ...shape, b: 2 };
const computed = { [name]: 1, ["quoted"]: 2, [7]: 3, plain: 4 };
const again = { ...computed, more: 1 };
spread; twice; computed; again;`;

		expect(propertiesAt(code, "spread;")).toEqual(["a", "z"]);
		expect(propertiesAt(code, "twice;")).toEqual([
			"b",
			"s",
			"method",
			"a",
			"z",
		]);
		expect(propertiesAt(code, "computed;")).toEqual([
			"named",
			"quoted",
			"7",
			"plain",
		]);
		expect(propertiesAt(code, "again;")).toEqual([
			"more",
			"named",
			"quoted",
			"7",
			"plain",
		]);
	});

	it("lists an object literal with a key that is no one name", () => {
		const code = `declare const text: string;
declare const count: number;
declare const sym: symbol;
declare const ab: "a" | "b";
declare const anything: any;
const byString = { [text]: 1, a: "s" };
const byNumber = { [count]: 1, a: "s", 5: true };
const bySymbol = { [sym]: 1, a: "s" };
const byUnion = { [ab]: 1, c: 2 };
const byBoth = { [text]: 1, [count]: "x" };
const byAny = { [anything]: 1, c: 2 };
const constant = { [text]: 1 } as const;
declare function take(value: object): void;
take({ [text]: 1 });
byString; byNumber; bySymbol; byUnion; byBoth; byAny; constant;`;
		expect(propertiesAt(code, "byString;")).toEqual(["a"]);
		expect(propertiesAt(code, "byNumber;")).toEqual(["a", "5"]);
		expect(propertiesAt(code, "bySymbol;")).toEqual(["a"]);
		expect(propertiesAt(code, "byUnion;")).toEqual(["c"]);
		expect(propertiesAt(code, "byBoth;")).toEqual([]);

		// A string's is typed by every property, each one widened.
		expect(indexesAt(code, "byString;")).toEqual([
			"[string]: string | number",
		]);
		expect(indexesAt(code, "byUnion;")).toEqual(["[string]: number"]);

		// Any other is typed by those under a key of its kind.
		expect(indexesAt(code, "byNumber;")).toEqual([
			"[number]: number | boolean",
		]);
		expect(indexesAt(code, "bySymbol;")).toEqual(["[symbol]: number"]);
		expect(indexesAt(code, "byBoth;")).toEqual([
			"[string]: string | number",
			"[number]: string",
		]);

		// `any` may be a number, and a constant's signature is readonly.
		expect(propertiesAt(code, "byAny;")).toBeNull();
		expect(propertiesAt(code, "constant;")).toBeNull();
	});

	it("types a number's index signature by the properties under a number", () => {
		const code = `declare const text: string; declare const count: number; declare const sym: symbol;
declare const five: 5; declare const kept: "a"; declare const big: bigint;
const quoted = { [count]: 1, "5": "s", "5.0": true };
const written = { [count]: 1, 0x10: "s", 1_0: true, 5n: big };
const named = { [count]: 1, Infinity: "s", x: true };
const keyed = { [count]: 1, [five]: "s", ["x"]: true };
const escaped = { [count]: 1, "\\x35": "s" };
const method = { [count]: 1, 5() {} };
const literal = { [count]: 1, 5: kept };
const object = { [text]: 1, 5: {}, [count]: 1 };
const all = { [text]: 1, [count]: "x", [sym]: true };
const under = { [sym]: 1, [Symbol.iterator]: "s", 5: true };
const called = { [sym]: 1, [Symbol.iterator]() {} };
quoted; written; named; keyed; escaped; method; literal; object; all; under; called;`;

		// A name is a number's where a number reads back as it.
		expect(indexesAt(code, "quoted;")).toEqual([
			"[number]: string | number",
		]);
		expect(indexesAt(code, "written;")).toEqual([
			"[number]: string | number | boolean",
		]);
		expect(indexesAt(code, "named;")).toEqual([
			"[number]: string | number",
		]);
		expect(indexesAt(code, "keyed;")).toEqual([
			"[number]: string | number",
		]);

		// One whose name or type is not told leaves the signature untyped.
		expect(indexesAt(code, "escaped;")).toEqual(["[number]: unknown"]);
		expect(indexesAt(code, "literal;")).toEqual(["[number]: unknown"]);

		// A method with no parameter is a function the union lists.
		expect(indexesAt(code, "method;")).toEqual([
			"[number]: number | (() => void)",
		]);

		// Every one of those is a subtype of `{}`.
		expect(indexesAt(code, "object;")).toEqual([
			"[string]: {}",
			"[number]: {}",
		]);

		// A symbol's is typed by the members under a symbol alone.
		expect(indexesAt(code, "all;")).toEqual([
			"[string]: string | number",
			"[number]: string",
			"[symbol]: boolean",
		]);
		expect(indexesAt(code, "under;")).toEqual([
			"[symbol]: string | number",
		]);
		expect(indexesAt(code, "called;")).toEqual([
			"[symbol]: number | (() => void)",
		]);
	});

	it("types the index signature a computed key makes by the properties", () => {
		const code = `declare const text: string;
declare const flag: boolean;
declare const kept: "a";
let s = "z";
const own = "q";
const one = { [text]: 1 };
const same = { [text]: "a", x: "b" };
const every = { [text]: true, x: 1n, y: s, z: flag, w: 2 };
const method = { [text]: 1, m() {} };
const getter = { [text]: 1, get x() { return "a"; } };
const named = { [text]: 1, x: own };
const declared = { [text]: 1, x: kept };
const nothing = { [text]: 1, x: null };
const list = { [text]: 1, x: [1] };
const symbol = { [text]: 1, [Symbol.iterator]: 2 };
const negative = { [text]: -1 };
one; same; every; method; getter; named; declared; nothing; list; symbol; negative;`;

		expect(indexesAt(code, "one;")).toEqual(["[string]: number"]);
		expect(indexesAt(code, "same;")).toEqual(["[string]: string"]);

		// In the order the checker lists a union of them.
		expect(indexesAt(code, "every;")).toEqual([
			"[string]: string | number | bigint | boolean",
		]);

		// A property that is none of those, or may be widened or kept.
		for (const name of ["getter", "named", "declared", "negative"]) {
			expect(indexesAt(code, `${name};`)).toEqual(["[string]: unknown"]);
		}

		expect(indexesAt(code, "method;")).toEqual([
			"[string]: number | (() => void)",
		]);

		// An array of one primitive stands beside the primitives.
		expect(indexesAt(code, "list;")).toEqual([
			"[string]: number | number[]",
		]);

		// `null` is itself, and a member under a symbol is no part of it.
		expect(indexesAt(code, "nothing;")).toEqual([
			"[string]: number | null",
		]);
		expect(indexesAt(code, "symbol;")).toEqual(["[string]: number"]);
	});

	it("types an index signature by a property that is an array of one primitive", () => {
		const code = `declare const text: string; declare const count: number;
declare const numbers: number[]; declare const strings: string[];
declare const frozen: readonly number[]; declare const pair: [1, 2];
declare const one: 1; const own = 1; class K { k = 1 } declare const k: K;
const alone = { [text]: [1] };
const beside = { [text]: "x", a: [1], b: 2 };
const twice = { [text]: 1, a: [1], b: [2, 3] };
const named = { [text]: 1, a: numbers, b: [1] };
const called = { [text]: 1, a: numbers.slice() };
const nullish = { [text]: [true], a: null, b: undefined };
const under = { [count]: [1], 0: "s", a: ["t"] };
const empty = { [text]: 1, a: [1], b: {} };
const two = { [text]: 1, a: numbers, b: strings };
const readonly = { [text]: 1, a: frozen };
const tuple = { [text]: 1, a: pair };
const kept = { [text]: 1, a: [one] };
const widened = { [text]: 1, a: [own] };
const mixed = { [text]: 1, a: [1, "s"] };
const hole = { [text]: 1, a: [, 1] };
const none = { [text]: 1, a: [] };
const nested = { [text]: 1, a: [[1]] };
const spread = { [text]: 1, a: [...numbers] };
const object = { [text]: k, a: [1] };
const method = { [text]: 1, a: [1], m() {} };
const getter = { [text]: 1, get a() { return [1]; } };
alone; beside; twice; named; called; nullish; under; empty; two; readonly;
tuple; kept; widened; mixed; hole; none; nested; spread; object; method; getter;`;

		expect(indexesAt(code, "alone;")).toEqual(["[string]: number[]"]);

		// After the primitives, and before `null` and `undefined`.
		expect(indexesAt(code, "beside;")).toEqual([
			"[string]: string | number | number[]",
		]);
		expect(indexesAt(code, "nullish;")).toEqual([
			"[string]: boolean[] | null | undefined",
		]);

		// One type however many properties are that array.
		expect(indexesAt(code, "twice;")).toEqual([
			"[string]: number | number[]",
		]);
		expect(indexesAt(code, "named;")).toEqual([
			"[string]: number | number[]",
		]);
		expect(indexesAt(code, "called;")).toEqual([
			"[string]: number | number[]",
		]);

		// A number's is made of the properties under a number alone.
		expect(indexesAt(code, "under;")).toEqual([
			"[number]: string | number[]",
		]);

		// An array is a subtype of `{}` as everything else is.
		expect(indexesAt(code, "empty;")).toEqual(["[string]: {}"]);

		/*
		 * Two arrays are listed in the order the checker made them in; a
		 * `number[]` is a subtype of a read-only one; a tuple, a kept
		 * literal, a hole, and a union are no array of one primitive.
		 */
		for (const name of [
			"two",
			"readonly",
			"tuple",
			"kept",
			"widened",
			"mixed",
			"hole",
			"none",
			"nested",
			"spread",
			"getter",
		]) {
			expect(indexesAt(code, `${name};`)).toEqual(["[string]: unknown"]);
		}

		// A class with a member no array has, and a method beside both.
		expect(indexesAt(code, "object;")).toEqual(["[string]: number[] | K"]);
		expect(indexesAt(code, "method;")).toEqual([
			"[string]: number | number[] | (() => void)",
		]);
	});

	it("lists what an object literal spreads in of a class's instance", () => {
		const code = `class Point { x = 1; private hidden = 3; #secret = 4; protected kept = 5; move() {} get size() { return 1; } static origin = 0; constructor(public given: string) {} }
class Point3 extends Point { z = 3; }
interface Shape extends Point { area(): number }
declare const shape: Shape;
class Keyed { [Symbol.iterator]() {} a = 1; }
const point = { ...new Point("g") };
const deeper = { ...new Point3("g"), w: 1, x: "over" };
const shaped = { ...shape };
const clash = { hidden: 1, ...new Point("g") };
const keyed = { ...new Keyed() };
point; deeper; shaped; clash; keyed;`;

		// Fields, and no method, accessor, or private member.
		expect(propertiesAt(code, "point;")).toEqual(["x", "given"]);
		expect(propertiesAt(code, "deeper;")).toEqual(["w", "x", "z", "given"]);

		// An interface's method is a property like any other.
		expect(propertiesAt(code, "shaped;")).toEqual(["area", "x", "given"]);

		// A private member takes the literal's own of its name with it.
		expect(propertiesAt(code, "clash;")).toBeNull();

		// A method under a symbol is left behind as one under a name is.
		expect(propertiesAt(code, "keyed;")).toEqual(["a"]);
	});

	it("lists a class's fields under a symbol in a spread, and no accessor", () => {
		const code = `declare const key: unique symbol; const made = Symbol("m");
class K { k1 = 1; km() {} k2 = 2; [key] = 3 } declare const k: K;
class M { a = 1; [key]() {} get [made]() { return 1; } [Symbol.iterator] = 1; static [Symbol.species] = 2 }
declare const m: M;
class P { private [key] = 1; protected [made] = 2; pub = 3; accessor [Symbol.toStringTag] = "x" }
declare const p: P;
class B { [key] = 1; b = 1 } class D extends B { [made] = 2; [key] = 3; d = 1 } declare const d: D;
class S { set [key](v: number) {} get [key]() { return 1; } s = 1 } declare const s: S;
class Q { accessor a = 1; b = 2; static accessor c = 3; declare d: number; e?: string }
declare const q: Q; declare const loose: symbol; class Open { [loose] = 1; o = 2 } declare const opened: Open;
const s7 = { q: 1, ...k, r: 2 }; const sm = { ...m }; const sp = { ...p }; const sd = { z: 1, ...d };
const ss = { ...s }; const sq = { ...q }; const so = { ...opened };
s7; sm; sp; sd; ss; sq; so;`;

		expect(propertiesAt(code, "s7;")).toEqual([
			"r",
			"k1",
			"k2",
			"[key]",
			"q",
		]);
		expect(propertiesAt(code, "sm;")).toEqual(["a", "[Symbol.iterator]"]);
		expect(propertiesAt(code, "sp;")).toEqual(["pub"]);
		expect(propertiesAt(code, "sd;")).toEqual([
			"d",
			"[made]",
			"[key]",
			"b",
			"z",
		]);
		expect(propertiesAt(code, "ss;")).toEqual(["s"]);

		// A field written \`accessor\` is a getter and a setter.
		expect(propertiesAt(code, "sq;")).toEqual(["b", "d", "e"]);

		// A key with no name may be any member.
		expect(propertiesAt(code, "so;")).toBeNull();
	});

	it("lists what an object literal spreads in of a union", () => {
		const code = `interface A { a: 1; am(): void }
interface B { b: 2; a: 3 }
interface Named { toString(): string }
declare const either: A | B;
declare const maybe: A | undefined;
declare const three: A | B | null;
declare const named: A | Named;
declare const nothing: undefined;
const ofEither = { ...either, c: 1 };
const ofMaybe = { ...maybe, c: 1 };
const ofThree = { ...three };
const ofNamed = { ...named };
const ofNothing = { ...nothing, c: 1 };
const twice = { ...either, ...either };
ofEither; ofMaybe; ofThree; ofNamed; ofNothing; twice;`;

		// A union of what each constituent makes: the names all have.
		expect(propertiesAt(code, "ofEither;")).toEqual(["c", "a"]);

		// One object or nothing: its members, each optional.
		expect(propertiesAt(code, "ofMaybe;")).toEqual(["c", "a", "am"]);
		expect(propertiesAt(code, "ofThree;")).toEqual([]);
		expect(propertiesAt(code, "ofNothing;")).toEqual(["c"]);

		// Which is read first decides, and two unions multiply.
		expect(propertiesAt(code, "ofNamed;")).toBeNull();
		expect(propertiesAt(code, "twice;")).toBeNull();
	});

	it("carries an index signature over only by a lone spread", () => {
		const code = `declare const indexed: { readonly [key: string]: number; fixed: 1 };
declare const byNumber: { [key: number]: boolean };
declare const maybe: { [key: string]: number } | undefined;
declare const text: string;
const alone = { ...indexed };
const beside = { ...indexed, a: 1 };
const optional = { ...maybe };
const both = { ...byNumber, ...indexed };
const mixed = { [text]: 1, ...indexed };
alone; beside; optional; both; mixed;`;

		expect(indexesAt(code, "alone;")).toEqual(["[string]: number"]);
		expect(propertiesAt(code, "alone;")).toEqual(["fixed"]);
		expect(indexesAt(code, "beside;")).toEqual([]);
		expect(propertiesAt(code, "beside;")).toEqual(["a", "fixed"]);
		expect(indexesAt(code, "optional;")).toEqual([]);

		// Both sides of a spread may have a signature for one key.
		expect(indexesAt(code, "both;")).toBeNull();
		expect(indexesAt(code, "mixed;")).toBeNull();
	});

	it("answers null for a type whose members are not all written down", () => {
		const code = `declare const key: unique symbol;
declare const text: string;
declare const indexed: { [key: string]: number };
declare const either: { a: 1 } | { b: 2 };
declare const list: string[];
class Made { field = 1; method() {} }
interface Computed { [key]: number; a: string }
interface Quoted { ["q"]: number; a: string }
interface Method { [key](): void; a: string }
type Named = { [key: PropertyKey]: number; a: string };
const bySymbol = { [key]: 1 };
const byString = { [text]: 1 };
const byFloat = { [1.5]: 1 };
const ofClass = { ...new Made() };
const ofIndexed = { ...indexed };
const ofUnion = { ...either };
const ofList = { ...list };
const ofUnknown = { ...missing };
interface FromClass extends Made {}
declare const fromClass: FromClass;
const ofInterface = { ...fromClass };
class WithComputed { [key] = 1; a = 2; }
declare const withComputed: WithComputed;
declare const like: ArrayLike<string>;
declare const callable: { (x: number): string; extra: number };
declare const computed: Computed;
declare const quoted: Quoted;
declare const method: Method;
declare const named: Named;
computed; quoted; method; named; bySymbol; byString; byFloat; ofClass; ofIndexed; ofUnion; ofList; ofUnknown; ofInterface; withComputed; like; callable;`;

		for (const name of [
			"quoted",
			"byFloat",
			"ofList",
			"ofUnknown",
			"callable",
		]) {
			expect(propertiesAt(code, `${name};`)).toBeNull();
		}

		// Under a symbol the file made, which the symbol's name tells apart.
		expect(propertiesAt(code, "bySymbol;")).toEqual(["[key]"]);
		expect(propertiesAt(code, "computed;")).toEqual(["a", "[key]"]);
		expect(propertiesAt(code, "method;")).toEqual(["a", "[key]"]);
		expect(propertiesAt(code, "withComputed;")).toEqual(["a", "[key]"]);

		// Indexed by number, which is no property.
		expect(propertiesAt(code, "like;")).toEqual(["length"]);

		// Indexed by every key `PropertyKey` stands for.
		expect(propertiesAt(code, "named;")).toEqual(["a"]);

		// What a spread copies, and a key that makes an index signature.
		expect(propertiesAt(code, "byString;")).toEqual([]);
		expect(propertiesAt(code, "ofClass;")).toEqual(["field"]);
		expect(propertiesAt(code, "ofIndexed;")).toEqual([]);
		expect(propertiesAt(code, "ofUnion;")).toEqual([]);
		expect(propertiesAt(code, "ofInterface;")).toEqual(["field"]);
	});

	it("lists the names every constituent of a union has", () => {
		const code = `interface A { a: string; both: string; maybe?: number }
interface B { b: string; both: number; maybe: string }
class C { both = 1; private maybe = 2; protected a = 3; }
type Either = A | B;
declare const either: Either;
declare const three: A | B | C;
declare const literal: { both: 1; x: 2 } | A;
declare const apart: A | { other: 1 };
declare const withLib: A | Error;
class Mine extends Error {}
declare const errors: Mine | Error;
class Base { private secret = 1; protected kept = 2; shown = 3; }
class Derived extends Base { more = 4; }
class Alike { private secret = 1; shown = 3; }
declare const family: Base | Derived;
declare const strangers: Base | Alike;
either; three; literal; apart; withLib; errors; family; strangers;`;

		expect(propertiesAt(code, "either;")).toEqual(["both", "maybe"]);
		expect(propertiesAt(code, "three;")).toEqual(["both"]);
		expect(propertiesAt(code, "literal;")).toEqual(["both"]);
		expect(propertiesAt(code, "apart;")).toEqual([]);
		expect(propertiesAt(code, "withLib;")).toEqual([]);
		// A private member is the union's where it is one declaration.
		expect(propertiesAt(code, "family;")).toEqual([
			"secret",
			"kept",
			"shown",
		]);
		expect(propertiesAt(code, "strangers;")).toEqual(["shown"]);
		expect(propertiesAt(code, "errors;")).toEqual([
			"name",
			"message",
			"stack",
			"cause",
		]);
	});

	it("lists what the checker finds in every constituent of a union", () => {
		const code = `interface A { a: string; toFixed: 1 }
interface Indexed { [key: string]: string }
interface ByNumber { [key: number]: string; 5: "x"; n: string }
interface BySymbol { [key: symbol]: string; a: string; toFixed: 2 }
type F = () => void;
declare const nullable: A | undefined;
declare const orNull: A | null | number;
declare const orVoid: A | void;
declare const text: A | string;
declare const count: A | number;
declare const flagged: A | true;
declare const both: string | number;
declare const lists: string | string[];
declare const indexed: A | Indexed;
declare const byNumber: ByNumber | { 5: 1; 6: 2; n: 3 };
declare const bySymbol: A | BySymbol;
declare const callable: A | F;
declare const calls: F | (() => string);
nullable; orNull; orVoid; text; count; flagged; both; lists; indexed; byNumber; bySymbol; callable; calls;`;

		for (const name of [
			"nullable",
			"orNull",
			"orVoid",
			"callable",
			"calls",
		]) {
			expect(propertiesAt(code, `${name};`)).toEqual([]);
		}

		// What `Object` declares is in every object, and so in `A`.
		expect(propertiesAt(code, "text;")).toEqual(["toString", "valueOf"]);
		expect(propertiesAt(code, "count;")).toEqual([
			"toString",
			"toFixed",
			"valueOf",
			"toLocaleString",
		]);
		expect(propertiesAt(code, "flagged;")).toEqual(["valueOf"]);
		expect(propertiesAt(code, "both;")).toEqual([
			"toString",
			"valueOf",
			"toLocaleString",
		]);
		expect(propertiesAt(code, "lists;")).toContain("[Symbol.iterator]");
		expect(propertiesAt(code, "lists;")).not.toContain("charAt");

		// An index signature has any name, or any that is a number.
		expect(propertiesAt(code, "indexed;")).toEqual(["a", "toFixed"]);
		expect(propertiesAt(code, "byNumber;")).toEqual(["5", "n", "6"]);
		expect(propertiesAt(code, "bySymbol;")).toEqual(["a", "toFixed"]);
	});

	it("answers null for a union whose list turns on its order", () => {
		const code = `interface A { a: string }
interface Named { toString(): string; a: string }
interface Patterned { [key: \`x\${string}\`]: string; a: string }
enum Color { Red }
function fn() {}
declare const flag: boolean;
declare const named: A | Named;
declare const literal: A | "a";
declare const applied: { apply: 1 } | (() => void);
declare const patterned: A | Patterned;
declare const value: A | typeof fn;
declare const color: A | Color;
declare const wide: A | object;
const made = flag ? { a: 1 } : { b: 2 };
const spread = flag ? { ...{ a: 1 } } : { a: 1 };
named; literal; applied; patterned; value; color; wide; made; spread;`;

		for (const name of [
			"named",
			"literal",
			"applied",
			"patterned",
			"value",
			"color",
			"wide",
			"made",
			"spread",
		]) {
			expect(propertiesAt(code, `${name};`)).toBeNull();
		}

		expect(
			propertiesAt(
				`interface Object { more: 1 } interface A { a: 1 }
declare const text: A | string; text;`,
				"text;",
			),
		).toBeNull();
	});

	it("answers null for what is not one object type", () => {
		const code = `interface A { a: string }
interface B { b: string }
enum Color { Red }
declare const text: string;
declare const both: A & B;
declare const list: string[];
declare const pair: [string, number];
declare const call: () => void;
declare const color: Color;
declare const anything: any;
function f<T>(open: T) { open; }
class K { static s = 1; }
text; both; list; pair; call; color; anything; K;
untyped;`;

		// A primitive and an array are read as the library's interface.
		expect(propertiesAt(code, "text;")).toContain("charAt");
		expect(propertiesAt(code, "list;")).toContain("push");
		expect(propertiesAt(`const made = [1, 2]; made;`, "made;")).toContain(
			"push",
		);

		// With what a script adds, before the members under a symbol.
		expect(
			propertiesAt(
				`declare function take(x: [number, number]): void; take([1, 2]);
interface Array<T> { more: T } declare const list: string[]; list;`,
				"list;",
			)!.slice(-3),
		).toEqual(["more", "[Symbol.iterator]", "[Symbol.unscopables]"]);

		// Other type parameters are no declaration of the same interface.
		expect(
			propertiesAt(
				`interface Array<U> { more: U } declare const list: string[]; list;`,
				"list;",
			),
		).toBeNull();

		// An enum's value is a number or a string, as its members are.
		expect(propertiesAt(code, "color;")).toContain("toFixed");

		// A tuple's elements and its length, before the array's members.
		expect(propertiesAt(code, "pair;")!.slice(0, 4)).toEqual([
			"0",
			"1",
			"length",
			"toString",
		]);

		for (const name of [
			"both",
			"call",
			"anything",
			"K",
			"open",
			"untyped",
		]) {
			expect(propertiesAt(code, `${name};`)).toBeNull();
		}
	});

	it("reads each listed name with the property queries", () => {
		const code = `interface A { a: string }
interface B extends A { readonly b?: number }
declare const value: B;
value;`;
		const fixture = typesOf(code);
		const start = code.lastIndexOf("value;");
		const type = fixture.queries.getTypeId({
			type: "Identifier",
			start,
			end: start + 5,
		});
		const names = fixture.queries.propertyNamesById(type)!;

		expect(names).toEqual(["b", "a"]);
		expect(
			names.map(name =>
				fixture.queries.typeToStringById(
					fixture.queries.propertyTypeIdById(type, name),
				),
			),
		).toEqual(["number", "string"]);
	});

	it("lists a type's members in the checker's order", () => {
		const code = `declare const key: unique symbol; const made = Symbol("m");
interface I { [key]: 1; a: 2 } interface I { b: 3; [made]: 4; a2(): void }
declare const i: I;
interface Extra { e: boolean; [made]: 1 }
class Base { base = 1; [key] = 2; m() {} }
interface Both extends Extra { q: number }
class Both extends Base { p = 1; [Symbol.iterator]() { return [1].values(); } }
declare const both: Both;
interface A1 { x: 1; shared: 1 } interface A2 { y: 1; shared: 1 }
interface D extends A1, A2 { z: 1; y: 1 } declare const d: D;
class P { constructor(public first: number, private second: string) {} third = 1; get g() { return 1; } set g(v) {} over(a: string): void; over(a: number): void; over(a: any) {} static s = 1; fourth = 2 }
declare const p: P;
class C1 { a = 1; b = 2 } class C2 extends C1 { b = 3; c = 4 }
class C3 extends C2 { a = 5; d = 6 } declare const c3: C3;
interface FromClass extends C2 { e: 1 } declare const fc: FromClass;
type L = { [made]: 1; l1: 1; [key]: 2; l2: 2 }; declare const l: L;
i; both; d; p; c3; fc; l;`;

		// Every declaration's named members, then those under a symbol.
		expect(propertiesAt(code, "i;")).toEqual([
			"a",
			"b",
			"a2",
			"[key]",
			"[made]",
		]);
		expect(propertiesAt(code, "l;")).toEqual([
			"l1",
			"l2",
			"[made]",
			"[key]",
		]);

		// What the type declares, then what the class extends, then
		// what the interface does.
		expect(propertiesAt(code, "both;")).toEqual([
			"q",
			"p",
			"[Symbol.iterator]",
			"base",
			"m",
			"[key]",
			"e",
			"[made]",
		]);
		expect(propertiesAt(code, "d;")).toEqual(["z", "y", "x", "shared"]);
		expect(propertiesAt(code, "p;")).toEqual([
			"first",
			"second",
			"third",
			"g",
			"over",
			"fourth",
		]);

		// A name a subclass repeats stands where the subclass has it.
		expect(propertiesAt(code, "c3;")).toEqual(["a", "d", "b", "c"]);
		expect(propertiesAt(code, "fc;")).toEqual(["e", "b", "c", "a"]);
	});

	it("keeps a literal's order once a primitive's members are read", () => {
		const code = `const made = Symbol();
const p = { a: 1, [made]: "s", b: 2 };
made; p;`;
		const fixture = typesOf(code);
		const at = (
			name: string,
		): { type: "Identifier"; start: number; end: number } => {
			const start = code.lastIndexOf(`${name};`);

			return { type: "Identifier", start, end: start + name.length };
		};

		// Reading a symbol's members brings in the boxed interfaces.
		expect(fixture.queries.getPropertyNames(at("made"))).toContain(
			"description",
		);
		expect(fixture.queries.getPropertyNames(at("p"))).toEqual([
			"a",
			"[made]",
			"b",
		]);
	});

	it("lists what an object literal spreads in the checker's order", () => {
		const code = `declare const key: unique symbol; const made = Symbol("m");
const base = { [key]: 1, a: 2, [Symbol.toStringTag]: 1 };
const other = { z: 1, a: "o", y: 2 };
declare const maybe: { m1: 1; a: 2 } | undefined;
interface Shape { s: string; method(): void; opt?: number; [made]: 1 }
declare const shape: Shape;
const s1 = { ...base, b: 3 }; const s2 = { b: 3, ...base };
const s3 = { x: 1, ...other, w: 2, ...base, v: 3 };
const s4 = { ...other, ...base }; const s5 = { a: 0, ...maybe, c: 1 };
const s6 = { ...shape, s: 1, q: 2 }; const s9 = { ...{ n1: 1, n2: 2 }, n0: 0 };
const s10 = { [made]: 1, ...base, [key]: 2 };
s1; s2; s3; s4; s5; s6; s9; s10;`;

		// The last part's names come first, and each part before it
		// adds the names not yet listed.
		expect(propertiesAt(code, "s1;")).toEqual([
			"b",
			"[key]",
			"a",
			"[Symbol.toStringTag]",
		]);
		expect(propertiesAt(code, "s2;")).toEqual([
			"[key]",
			"a",
			"[Symbol.toStringTag]",
			"b",
		]);
		expect(propertiesAt(code, "s3;")).toEqual([
			"v",
			"[key]",
			"a",
			"[Symbol.toStringTag]",
			"w",
			"z",
			"y",
			"x",
		]);
		expect(propertiesAt(code, "s4;")).toEqual([
			"[key]",
			"a",
			"[Symbol.toStringTag]",
			"z",
			"y",
		]);
		expect(propertiesAt(code, "s5;")).toEqual(["c", "m1", "a"]);
		expect(propertiesAt(code, "s6;")).toEqual([
			"s",
			"q",
			"method",
			"opt",
			"[made]",
		]);
		expect(propertiesAt(code, "s9;")).toEqual(["n0", "n1", "n2"]);
		expect(propertiesAt(code, "s10;")).toEqual([
			"[key]",
			"a",
			"[Symbol.toStringTag]",
			"[made]",
		]);
	});
});

/**
 * The types the type of an identifier extends, each by name and origin.
 * @param code The source text.
 * @param snippet The identifier's text, with enough after it to be found.
 * @returns One `name@origin` for each base, or `null`.
 */
function basesAt(code: string, snippet: string): string[] | null {
	const fixture = typesOf(code);
	const name = /^[\w$]+/u.exec(snippet)![0];
	const start = new RegExp(`(?<![\\w$])${name};`, "u").exec(code)!.index;
	const bases = fixture.queries.getBaseTypeIds({
		type: "Identifier",
		start,
		end: start + name.length,
	});

	return (
		bases &&
		bases.map(
			base =>
				`${fixture.queries.typeToStringById(base)}@${fixture.queries.typeOriginById(base)?.kind}`,
		)
	);
}

describe("the types a type extends", () => {
	it("lists the class a class extends", () => {
		const code = `class Base { b = 1; }
class Generic<T> { g!: T; }
class Plain extends Base {}
class Applied extends Generic<string> {}
class Alone {}
declare const plain: Plain;
declare const applied: Applied;
declare const alone: Alone;
plain; applied; alone;`;

		expect(basesAt(code, "plain;")).toEqual(["Base@local"]);
		expect(basesAt(code, "applied;")).toEqual(["Generic<string>@local"]);
		expect(basesAt(code, "alone;")).toEqual([]);
	});

	it("lists a base the standard library or another file declares", () => {
		const code = `import { Far } from "./far.js";
class MyError extends Error { code = 1; }
class FromFile extends Far {}
declare const mine: MyError;
declare const far: FromFile;
mine; far;`;

		expect(basesAt(code, "mine;")).toEqual(["Error@lib"]);
		expect(basesAt(code, "far;")).toEqual(["Far@file"]);
	});

	it("lists every interface an interface extends, in order", () => {
		const code = `interface A { a: string }
interface B { b: string }
interface C extends A, B, Iterable<string> { c: string }
interface D extends C {}
interface D extends A {}
declare const c: C;
declare const d: D;
c; d;`;

		expect(basesAt(code, "c;")).toEqual([
			"A@local",
			"B@local",
			"Iterable<string>@lib",
		]);
		expect(basesAt(code, "d;")).toEqual(["C@local", "A@local"]);
	});

	it("leaves out what a class implements", () => {
		const code = `interface Shape { area(): number }
class Square implements Shape { area() { return 1; } }
declare const square: Square;
square;`;

		expect(basesAt(code, "square;")).toEqual([]);
	});

	it("walks up the chain one base at a time", () => {
		const code = `class A {}
class B extends A {}
class C extends B {}
declare const c: C;
c;`;
		const fixture = typesOf(code);
		const start = code.lastIndexOf("c;");
		const chain: string[] = [];
		let bases = fixture.queries.getBaseTypeIds({
			type: "Identifier",
			start,
			end: start + 1,
		});

		while (bases !== null && bases.length === 1) {
			chain.push(fixture.queries.typeToStringById(bases[0]));
			bases = fixture.queries.baseTypeIdsById(bases[0]);
		}

		expect(chain).toEqual(["B", "A"]);
		expect(bases).toEqual([]);
	});

	it("follows a base named through a namespace or made by an expression", () => {
		const code = `declare function mixin<T>(base: T): T;
namespace ns { export interface Inner { i: number } export namespace deep { export class Core {} } }
class Plain {}
class FromCall extends mixin(Plain) {}
interface FromQualified extends ns.Inner {}
interface FromDeep extends ns.deep.Core, ns.Inner {}
declare const a: FromCall;
declare const b: FromQualified;
declare const c: FromDeep;
a; b; c;`;

		expect(basesAt(code, "a;")).toEqual(["Plain@local"]);
		expect(basesAt(code, "b;")).toEqual(["Inner@local"]);
		expect(basesAt(code, "c;")).toEqual(["Core@local", "Inner@local"]);
	});

	it("lists the bases of a class and an interface of one name, the class's first", () => {
		const code = `class Plain {}
interface Extra { e: 1 }
interface Both extends Extra {}
class Both extends Plain {}
declare const both: Both;
both;`;

		expect(basesAt(code, "both;")).toEqual(["Plain@local", "Extra@local"]);
	});

	it("walks up through a class another file declares", () => {
		const far = typesOf(`declare function mix(): any;
export class Root { inherited = 1; }
export class Far extends Root { own = 1; }
export class FarError extends RangeError { code = 1; }
export class FarMap extends Map<string, number> { extra = 1; }
export class Mixed extends mix() { m = 1; }
export interface Shape extends Root { s: 1 }`).types;
		const code = `import { Far, FarError, FarMap, Mixed, Shape } from "./far.js";
class Mine extends Far { mine = 1; }
class Deep extends Mixed { deep = 1; }
declare const mine: Mine;
declare const far: Far;
declare const error: FarError;
declare const map: FarMap;
declare const mixed: Mixed;
declare const deep: Deep;
declare const shape: Shape;
mine; far; error; map; mixed; deep; shape;`;
		const parsed = parse(code);
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				imports: { "./far.js": far },
			}),
			parsed,
		);

		/**
		 * A reference to the name read at the end.
		 * @param name The name.
		 * @returns The reference.
		 */
		const at = (
			name: string,
		): { type: string; start: number; end: number } => {
			const start = code.lastIndexOf(`${name};`);

			return { type: "Identifier", start, end: start + name.length };
		};

		/**
		 * The bases of the type a name read at the end has, rendered.
		 * @param name The name.
		 * @returns The bases, or `null`.
		 */
		const bases = (name: string): string[] | null =>
			queries
				.getBaseTypeIds(at(name))
				?.map(base => queries.typeToStringById(base)) ?? null;

		expect(bases("far")).toEqual(["Root"]);
		expect(bases("error")).toEqual(["RangeError"]);
		expect(bases("map")).toEqual(["Map<string, number>"]);
		expect(bases("shape")).toEqual(["Root"]);
		expect(queries.getPropertyNames(at("mine"))).toEqual([
			"mine",
			"own",
			"inherited",
		]);
		expect(queries.getPropertyNames(at("error"))).toEqual([
			"code",
			"name",
			"message",
			"stack",
			"cause",
		]);
		expect(queries.getPropertyNames(at("map"))).toContain("extra");
		expect(queries.getPropertyNames(at("map"))).toContain("get");
		expect(queries.getPropertyNames(at("shape"))).toEqual([
			"s",
			"inherited",
		]);

		// A base that is an expression is one the copy does not have.
		expect(bases("mixed")).toBeNull();
		expect(queries.getPropertyNames(at("mixed"))).toBeNull();
		expect(queries.getPropertyNames(at("deep"))).toBeNull();
	});

	it("walks up the chain of a type of the standard library", () => {
		const code = `class Typed extends TypeError {}
declare const typed: Typed;
declare const aggregate: AggregateError;
declare const generator: Generator<number>;
declare const entries: ArrayIterator<string>;
declare const match: RegExpMatchArray;
declare const strings: TemplateStringsArray;
typed; aggregate; generator; entries; match; strings;`;
		const fixture = typesOf(code);

		/**
		 * The bases of the type a name read at the end has.
		 * @param name The name.
		 * @returns The bases' type IDs, or `null`.
		 */
		const at = (name: string): number[] | null => {
			const start = code.lastIndexOf(`${name};`);

			return fixture.queries.getBaseTypeIds({
				type: "Identifier",
				start,
				end: start + name.length,
			});
		};
		const queries = fixture.queries;
		const [typeError] = at("typed")!;
		const [error] = queries.baseTypeIdsById(typeError)!;

		// A reference made beside the buffer, read as any other is.
		expect(queries.typeToStringById(error)).toBe("Error");
		expect(queries.typeNameById(error)).toBe("Error");
		expect(queries.typeOriginById(error)).toEqual({
			kind: "lib",
			specifier: null,
		});
		expect(queries.baseTypeIdsById(error)).toEqual([]);
		expect(queries.propertyNamesById(error)).toEqual([
			"name",
			"message",
			"stack",
			"cause",
		]);
		expect(queries.baseTypeIdsById(typeError)).toEqual([error]);
		expect(at("aggregate")).toEqual([error]);

		// Type arguments are those the declaration writes, in its own terms.
		const [iterator] = at("generator")!;

		expect(queries.typeToStringById(iterator)).toBe(
			"IteratorObject<T, TReturn, TNext>",
		);
		expect(queries.typeOriginById(iterator)).toEqual({
			kind: "lib",
			specifier: null,
		});
		expect(
			queries
				.typeArgumentIdsById(iterator)!
				.map(id => queries.typeToStringById(id)),
		).toEqual(["T", "TReturn", "TNext"]);
		expect(queries.propertyNamesById(iterator)).toContain("map");
		expect(
			queries
				.baseTypeIdsById(iterator)!
				.map(id => queries.typeToStringById(id)),
		).toEqual(["Iterator<T, TReturn, TNext>", "Disposable"]);

		// One reference for one base, however often it is asked for.
		expect(at("generator")).toEqual([iterator]);
		expect(at("entries")!.map(id => queries.typeToStringById(id))).toEqual([
			"IteratorObject<T, BuiltinIteratorReturn, unknown>",
		]);

		// An array is an array, made beside the buffer as a reference is.
		const [array] = at("match")!;

		expect(queries.typeToStringById(array)).toBe("string[]");
		expect(queries.isArrayById(array)).toBe(true);
		expect(queries.typeNameById(array)).toBe("Array");
		expect(queries.propertyNamesById(array)).toContain("push");
		expect(at("match")).toEqual([array]);
		expect(at("strings")!.map(id => queries.typeToStringById(id))).toEqual([
			"readonly string[]",
		]);
	});

	it("ends the chain at a type of the standard library that extends nothing", () => {
		const code = `class Mine extends Error {}
class Typed extends TypeError {}
declare const mine: Mine;
declare const typed: Typed;
mine; typed;`;
		const fixture = typesOf(code);

		/**
		 * The bases of the type a name read at the end has.
		 * @param name The name.
		 * @returns The bases' type IDs, or `null`.
		 */
		const at = (name: string): number[] | null => {
			const start = code.lastIndexOf(`${name};`);

			return fixture.queries.getBaseTypeIds({
				type: "Identifier",
				start,
				end: start + name.length,
			});
		};
		const [error] = at("mine")!;
		const [typeError] = at("typed")!;

		expect(fixture.queries.typeToStringById(error)).toBe("Error");
		expect(fixture.queries.baseTypeIdsById(error)).toEqual([]);

		expect(fixture.queries.typeToStringById(typeError)).toBe("TypeError");
	});

	it("answers null where the heritage is not known", () => {
		const code = `import { Far } from "./far.js";
declare function make(): unknown;
namespace ns { export const value = 1; }
class Plain {}
type Conditional = Plain extends object ? { a: 1 } : { b: 2 };
class FromCall extends make() {}
class FromMissing extends Missing {}
interface FromQualified extends ns.Missing {}
interface FromConditional extends Conditional {}
function scoped() { class Twice {} }
class Twice {}
declare const a: FromCall;
declare const b: FromMissing;
declare const c: FromQualified;
declare const d: FromConditional;
declare const e: Twice;
declare const f: Far;
declare const g: Promise<string>;
a; b; c; d; e; f; g;`;

		for (const name of ["a", "b", "c", "d", "f"]) {
			expect(basesAt(code, `${name};`)).toBeNull();
		}

		// A class of the same name in a function is another class.
		expect(basesAt(code, "e;")).toEqual([]);

		// The library's `Promise` extends nothing.
		expect(basesAt(code, "g;")).toEqual([]);
	});

	it("answers null for what is neither a class nor an interface", () => {
		const code = `class K {}
declare const text: string;
declare const literal: { a: number };
declare const either: K | string;
declare const list: K[];
function f<T extends K>(constrained: T) { constrained; }
text; literal; either; list; K;
untyped;`;

		for (const name of [
			"text",
			"literal",
			"either",
			"list",
			"K",
			"constrained",
			"untyped",
		]) {
			expect(basesAt(code, `${name};`)).toBeNull();
		}
	});
});

/**
 * The index signatures of the type an identifier has, each rendered.
 * @param code The source text.
 * @param snippet The identifier's text, with enough after it to be found.
 * @returns One `[key]: type` for each, after `readonly` where it is, or
 *      `null`.
 */
function indexesAt(code: string, snippet: string): string[] | null {
	const fixture = typesOf(code);
	const name = /^[\w$]+/u.exec(snippet)![0];
	const start = new RegExp(`(?<![\\w$])${name};`, "u").exec(code)!.index;
	const found = fixture.queries.getIndexSignatures({
		type: "Identifier",
		start,
		end: start + name.length,
	});

	return (
		found &&
		found.map(
			index =>
				`${index.readonly ? "readonly " : ""}[${fixture.queries.typeToStringById(index.keyTypeId)}]: ${fixture.queries.typeToStringById(index.typeId)}`,
		)
	);
}

describe("the index signatures of a type", () => {
	it("lists string and number signatures, readonly or not", () => {
		const code = `interface Bag { [key: string]: unknown; size: number }
interface Row { readonly [index: number]: string }
declare const literal: { [key: string]: boolean; [index: number]: true };
declare const bag: Bag;
declare const row: Row;
bag; row; literal;`;

		expect(indexesAt(code, "bag;")).toEqual(["[string]: unknown"]);
		expect(indexesAt(code, "row;")).toEqual(["readonly [number]: string"]);
		expect(indexesAt(code, "literal;")).toEqual([
			"[string]: boolean",
			"[number]: true",
		]);
	});

	it("answers with an empty list for a type that declares none", () => {
		const code = `interface Point { x: number }
class Box { value = 1; }
declare const point: Point;
const box = new Box();
const literal = { a: 1 };
point; box; literal;`;

		expect(indexesAt(code, "point;")).toEqual([]);
		expect(indexesAt(code, "box;")).toEqual([]);
		expect(indexesAt(code, "literal;")).toEqual([]);
	});

	it("inherits a signature, and lets a nearer one hide it", () => {
		const code = `interface A { [key: string]: unknown; [index: number]: unknown }
interface B extends A { [key: string]: string }
class C { [key: string]: number }
class D extends C {}
declare const b: B;
declare const d: D;
b; d;`;

		expect(indexesAt(code, "b;")).toEqual([
			"[string]: string",
			"[number]: unknown",
		]);
		expect(indexesAt(code, "d;")).toEqual(["[string]: number"]);
	});

	it("reads an array by number", () => {
		const code = `declare const list: string[];
declare const fixed: readonly number[];
declare const generic: Array<boolean>;
function f<T extends string[]>(constrained: T) { constrained; }
list; fixed; generic;`;

		expect(indexesAt(code, "list;")).toEqual(["[number]: string"]);
		expect(indexesAt(code, "fixed;")).toEqual([
			"readonly [number]: number",
		]);
		expect(indexesAt(code, "generic;")).toEqual(["[number]: boolean"]);
		expect(indexesAt(code, "constrained;")).toEqual(["[number]: string"]);
	});

	it("leaves the elements of an array literal to what is around it", () => {
		const code = `type Kind = "a" | "b";
const free = ["a", "b"];
const given: Kind[] = ["a", "b"];
free;`;
		const fixture = typesOf(code);
		const start = code.lastIndexOf("[");
		const found = fixture.queries.getIndexSignatures({
			type: "ArrayExpression",
			start,
			end: start + '["a", "b"]'.length,
		})!;

		// `Kind` there to the checker, and `string` to the walk.
		expect(found.map(index => index.typeId)).toEqual([0]);

		// Nothing around this one gives it a type.
		expect(indexesAt(code, "free;")).toEqual(["[number]: string"]);
	});

	it("leaves a class's static signature to its constructor", () => {
		const code = `class K { [key: string]: unknown; static [key: string]: number }
const k = new K();
k;`;

		expect(indexesAt(code, "k;")).toEqual(["[string]: unknown"]);
	});

	it("lists a signature keyed by a symbol or a template pattern", () => {
		const code = `interface BySymbol { [key: symbol]: number; a: string }
interface ByPattern { readonly [key: \`data-\${string}\`]: number }
interface Base { [key: symbol]: unknown; [key: string]: unknown }
interface Derived extends Base { [key: symbol]: string }
interface Twice { [key: symbol]: 1 }
interface Twice { [key: number]: 2 }
type Literal = { [key: symbol]: boolean; [key: \`x\${number}\`]: 1; [index: number]: 2 };
declare const a: BySymbol;
declare const b: ByPattern;
declare const c: Derived;
declare const d: Twice;
declare const e: Literal;
a; b; c; d; e;`;

		expect(indexesAt(code, "a;")).toEqual(["[symbol]: number"]);
		expect(indexesAt(code, "b;")).toEqual([
			"readonly [`data-${string}`]: number",
		]);
		expect(indexesAt(code, "c;")).toEqual([
			"[string]: unknown",
			"[symbol]: string",
		]);
		expect(indexesAt(code, "d;")).toEqual(["[number]: 2", "[symbol]: 1"]);
		expect(indexesAt(code, "e;")).toEqual([
			"[number]: 2",
			"[symbol]: boolean",
			"[`x${number}`]: 1",
		]);
		expect(propertiesAt(code, "a;")).toEqual(["a"]);
	});

	it("lists one signature for each key a union or a name stands for", () => {
		const code = `type Key = string;
type Keys = string | number;
type Pattern = \`data-\${string}\`;
interface ByUnion { [key: string | number]: number }
interface WithSymbol { [key: string | symbol]: boolean; a: true }
interface ByName { [key: Key]: number }
interface ByNames { [key: Keys]: number }
interface ByAny { [key: PropertyKey]: unknown }
interface ByPattern { readonly [key: Pattern | number]: string }
interface Sub extends ByUnion { [key: symbol]: 3 }
class Held { [key: Keys]: number; q = 1; static [key: Key]: number }
declare const a: ByUnion;
declare const b: WithSymbol;
declare const c: ByName;
declare const d: ByNames;
declare const e: ByAny;
declare const f: ByPattern;
declare const g: Sub;
declare const h: Held;
a; b; c; d; e; f; g; h;`;

		expect(indexesAt(code, "a;")).toEqual([
			"[string]: number",
			"[number]: number",
		]);
		expect(indexesAt(code, "b;")).toEqual([
			"[string]: boolean",
			"[symbol]: boolean",
		]);
		expect(indexesAt(code, "c;")).toEqual(["[string]: number"]);
		expect(indexesAt(code, "d;")).toEqual([
			"[string]: number",
			"[number]: number",
		]);
		expect(indexesAt(code, "e;")).toEqual([
			"[string]: unknown",
			"[number]: unknown",
			"[symbol]: unknown",
		]);
		expect(indexesAt(code, "f;")).toEqual([
			"readonly [`data-${string}`]: string",
			"readonly [number]: string",
		]);

		// A nearer signature first, then those of what it extends.
		expect(indexesAt(code, "g;")).toEqual([
			"[symbol]: 3",
			"[string]: number",
			"[number]: number",
		]);
		expect(indexesAt(code, "h;")).toEqual([
			"[string]: number",
			"[number]: number",
		]);
		expect(propertiesAt(code, "h;")).toEqual(["q"]);
	});

	it("answers null for a key that is no key type", () => {
		const code = `enum Color { Red }
type Mixed = string | Color;
interface ByEnum { [key: Color]: number }
interface ByMixed { [key: Mixed]: number }
interface ByMissing { [key: Missing]: number }
declare const a: ByEnum;
declare const b: ByMixed;
declare const c: ByMissing;
a; b; c;`;

		for (const name of ["a", "b", "c"]) {
			expect(indexesAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers null where the structure is out of reach", () => {
		const code = `class FromLib extends Map<string, number> {}
type Mapped = { [K in "a" | "b"]: number };
declare const a: FromLib;
declare const b: Mapped;
declare const c: Record<string, number>;
declare const d: [string, number];
declare const e: string;
declare const f: { a: 1 } | { b: 2 };
a; b; c; d; e; f;
untyped;`;

		for (const name of ["b", "c", "d", "e", "f", "untyped"]) {
			expect(indexesAt(code, `${name};`)).toBeNull();
		}

		// `Map` declares none, and neither does the class.
		expect(indexesAt(code, "a;")).toEqual([]);
	});
});

/**
 * The type arguments of the type an identifier has, each rendered.
 * @param code The source text.
 * @param snippet The identifier's text, with enough after it to be found.
 * @returns The arguments, or `null`.
 */
function argumentsAt(code: string, snippet: string): string[] | null {
	const fixture = typesOf(code);
	const name = /^[\w$]+/u.exec(snippet)![0];
	const start = new RegExp(`(?<![\\w$])${name};`, "u").exec(code)!.index;
	const found = fixture.queries.getTypeArgumentIds({
		type: "Identifier",
		start,
		end: start + name.length,
	});

	return found && found.map(id => fixture.queries.typeToStringById(id));
}

describe("the type arguments of a type", () => {
	it("lists what a reference to the standard library writes", () => {
		const code = `declare const map: Map<string, number>;
declare const promise: Promise<boolean>;
declare const set: ReadonlySet<bigint>;
map; promise; set;`;

		expect(argumentsAt(code, "map;")).toEqual(["string", "number"]);
		expect(argumentsAt(code, "promise;")).toEqual(["boolean"]);
		expect(argumentsAt(code, "set;")).toEqual(["bigint"]);
	});

	it("lists what a reference to a class or an interface of the file writes", () => {
		const code = `class Box<T> { value!: T; }
interface Pair<A, B> { a: A; b: B }
class Plain {}
declare const box: Box<string>;
declare const pair: Pair<number, Box<boolean>>;
declare const plain: Plain;
box; pair; plain;`;

		expect(argumentsAt(code, "box;")).toEqual(["string"]);
		expect(argumentsAt(code, "pair;")).toEqual(["number", "Box<boolean>"]);
		expect(argumentsAt(code, "plain;")).toEqual([]);
	});

	it("answers with the element of an array and the elements of a tuple", () => {
		const code = `declare const list: string[];
declare const fixed: ReadonlyArray<number>;
declare const pair: [string, number];
declare const named: readonly [first: boolean, second: null];
list; fixed; pair; named;`;

		expect(argumentsAt(code, "list;")).toEqual(["string"]);
		expect(argumentsAt(code, "fixed;")).toEqual(["number"]);
		expect(argumentsAt(code, "pair;")).toEqual(["string", "number"]);
		expect(argumentsAt(code, "named;")).toEqual(["boolean", "null"]);
	});

	it("sees through an alias", () => {
		const code = `class Box<T> { value!: T; }
type Ids = Set<number>;
type Boxed<T> = Box<T>;
type Point = [number, number];
declare const ids: Ids;
declare const boxed: Boxed<string>;
declare const point: Point;
ids; boxed; point;`;

		expect(argumentsAt(code, "ids;")).toEqual(["number"]);
		expect(argumentsAt(code, "boxed;")).toEqual(["string"]);
		expect(argumentsAt(code, "point;")).toEqual(["number", "number"]);
	});

	it("answers with what a call was given or worked out", () => {
		const code = `class Box<T> { constructor(public value: T) {} }
const written = new Box<string>("a");
const inferred = new Box(1);
const map = new Map<string, boolean>();
written; inferred; map;`;

		expect(argumentsAt(code, "written;")).toEqual(["string"]);
		expect(argumentsAt(code, "inferred;")).toEqual(["number"]);
		expect(argumentsAt(code, "map;")).toEqual(["string", "boolean"]);
	});

	it("fills in the default of a type parameter left out", () => {
		const code = `class Box<T = string> { value!: T; }
interface Pair<A, B = A> { a: A; b: B }
interface Three<A, B = string, C = Map<A, B[]>> { a: A }
interface Twice<T> { a: T } interface Twice<T> { b: T }
declare const box: Box;
declare const pair: Pair<number>;
declare const three: Three<boolean>;
declare const twice: Twice<string>;
box; pair; three; twice;`;

		expect(argumentsAt(code, "box;")).toEqual(["string"]);
		expect(argumentsAt(code, "pair;")).toEqual(["number", "number"]);
		expect(argumentsAt(code, "three;")).toEqual([
			"boolean",
			"string",
			"Map<boolean, string[]>",
		]);
		expect(argumentsAt(code, "twice;")).toEqual(["string"]);
	});

	it("answers null where a type parameter left out has no default it can write", () => {
		const code = `class Box<T> { value!: T; }
interface Shaped<A, B = { a: A }> { a: A; b: B }
interface Uneven<A, B> { a: A } interface Uneven<A> { b: A }
declare const box: Box;
declare const shaped: Shaped<number>;
declare const many: Box<string, number>;
declare const uneven: Uneven<string, number>;
declare const bare: Map;
declare const extra: Map<string, number, boolean>;
box; shaped; many; uneven; bare; extra;`;

		// A default that is an object type is written out.
		expect(argumentsAt(code, "shaped;")).toEqual([
			"number",
			"{ a: number }",
		]);

		for (const name of ["box", "many", "uneven", "bare", "extra"]) {
			expect(argumentsAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers for every class and interface of the standard library", () => {
		const code = `declare const all: Generator<number, string, boolean>;
declare const some: Generator<number>;
declare const none: Generator;
declare const iterable: Iterable<string>;
declare const like: ArrayLike<bigint>;
declare const error: Error;
declare const typed: Uint8Array;
declare const utility: Partial<{ a: number }>;
declare const key: PropertyKey;
declare const format: Intl.NumberFormat;
declare const web: WebAssembly.Module;
all; some; none; iterable; like; error; typed; utility; key; format; web;
const segments = new Intl.Segmenter().segment("a");
segments;`;

		expect(argumentsAt(code, "all;")).toEqual([
			"number",
			"string",
			"boolean",
		]);
		expect(argumentsAt(code, "some;")).toEqual(["number", "any", "any"]);
		expect(argumentsAt(code, "none;")).toEqual(["unknown", "any", "any"]);
		expect(argumentsAt(code, "iterable;")).toEqual([
			"string",
			"any",
			"any",
		]);
		expect(argumentsAt(code, "like;")).toEqual(["bigint"]);
		expect(argumentsAt(code, "error;")).toEqual([]);

		// A default that is a name the library declares.
		expect(argumentsAt(code, "typed;")).toEqual(["ArrayBufferLike"]);

		// What is no interface.
		expect(argumentsAt(code, "utility;")).toBeNull();
		expect(argumentsAt(code, "key;")).toBeNull();

		// One inside a namespace of the library, written or worked out.
		expect(argumentsAt(code, "format;")).toEqual([]);
		expect(argumentsAt(code, "segments;")).toEqual([]);

		// A name the library's buffer does not hold.
		expect(argumentsAt(code, "web;")).toBeNull();
	});

	it("answers for an array or a tuple made of a literal nothing gives a type to", () => {
		const code = `const literal = ["a", 1];
const numbers = [1, 2];
const rows = [[1], [2]];
const constant = ["a", 1] as const;
const asserted = <const>[true, [1n]];
const spread = [...numbers, "z"] as const;
literal; numbers; rows; constant; asserted; spread;`;

		expect(argumentsAt(code, "literal;")).toEqual(["string | number"]);
		expect(argumentsAt(code, "numbers;")).toEqual(["number"]);
		expect(argumentsAt(code, "constant;")).toEqual(['"a"', "1"]);
		expect(argumentsAt(code, "asserted;")).toEqual([
			"true",
			"readonly [1n]",
		]);
		expect(argumentsAt(code, "spread;")).toEqual(["number", '"z"']);

		// The element is itself a literal nothing gives a type to.
		const fixture = typesOf(code);
		const start = code.lastIndexOf("rows");
		const [row] = fixture.queries.getTypeArgumentIds({
			type: "Identifier",
			start,
			end: start + 4,
		})!;
		const [first] = fixture.queries.constituentTypeIds(row);

		expect(
			fixture.queries
				.typeArgumentIdsById(first)!
				.map(id => fixture.queries.typeToStringById(id)),
		).toEqual(["number"]);
	});

	it("answers null for a literal typed by what is around it, or of unknown elements", () => {
		const code = `declare function pass<T>(value: T): T;
declare const anything;
const typed: [number, number] = [1, 2];
const passed = pass([1, 2]);
const held = { list: [1, 2] }.list;
const empty = [];
const unknown = [anything];
const [first] = [[1, 2]];
let later, other; later = [1, 2];
const frozen = { pair: [1, 2] } as const;
const inside = frozen.pair;
const Anonymous = class { a = 1; };
const made = new Anonymous();
typed; passed; held; empty; unknown; first; later; inside; made;`;

		expect(argumentsAt(code, "typed;")).toEqual(["number", "number"]);

		for (const name of [
			"passed",
			"held",
			"empty",
			"unknown",
			"first",
			"later",
			"inside",
			"made",
		]) {
			expect(argumentsAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers one argument for each element of a tuple", () => {
		const code = `type Rest = number[];
type Pair = [string, string];
declare const optional: [string, number?];
declare const rest: [string, ...number[]];
declare const named: [a: string, b?: number, ...c: boolean[]];
declare const leading: [...string[], number];
declare const twice: [string?, (number | undefined)?];
declare const aliased: [boolean, ...Rest];
declare const spread: [boolean, ...Pair];
function generic<T, U extends unknown[]>(maybe: [T?], variadic: [...U]) { maybe; variadic; }
optional; rest; named; leading; twice; aliased; spread;`;

		expect(argumentsAt(code, "optional;")).toEqual([
			"string",
			"number | undefined",
		]);
		expect(argumentsAt(code, "rest;")).toEqual(["string", "number"]);
		expect(argumentsAt(code, "named;")).toEqual([
			"string",
			"number | undefined",
			"boolean",
		]);
		expect(argumentsAt(code, "leading;")).toEqual(["string", "number"]);
		expect(argumentsAt(code, "twice;")).toEqual([
			"string | undefined",
			"number | undefined",
		]);
		expect(argumentsAt(code, "aliased;")).toEqual(["boolean", "number"]);

		expect(argumentsAt(code, "maybe;")).toEqual(["T | undefined"]);

		// A rest element that is no array.
		// A tuple spread by its name is its elements, as the checker has it.
		expect(argumentsAt(code, "spread;")).toEqual([
			"boolean",
			"string",
			"string",
		]);
		expect(argumentsAt(code, "variadic;")).toBeNull();
	});

	it("answers null for a name declared in a file no buffer was given for", () => {
		const code = `import { Far } from "./far.js";
declare const far: Far<string>;
declare const bare: Far;
declare const missing: Missing<string>;
far; bare; missing;`;

		for (const name of ["far", "bare", "missing"]) {
			expect(argumentsAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers for a class or an interface of a file whose buffer is given", () => {
		const far = typesOf(`export interface Far<T = boolean> { value: T }
export class Two<A, B> { a!: A; b!: B }
export interface Plain { p: 1 }
export type Alias<T> = { value: T };`).types;
		const code = `import { Far, Two, Plain, Alias } from "./far.js";
declare const far: Far<number>;
declare const bare: Far;
declare const two: Two<number, string>;
declare const plain: Plain;
declare const alias: Alias<number>;
declare const short: Two<number>;
far; bare; two; plain; alias; short;`;
		const parsed = parse(code);
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
			{ imports: { "./far.js": far } },
		);
		const queries = new Types(types, parsed);

		/**
		 * The type arguments of the type a name read at the end has.
		 * @param name The name.
		 * @returns The arguments, each rendered, or `null`.
		 */
		const at = (name: string): string[] | null => {
			const start = code.lastIndexOf(`${name};`);
			const found = queries.getTypeArgumentIds({
				type: "Identifier",
				start,
				end: start + name.length,
			});

			return found && found.map(id => queries.typeToStringById(id));
		};

		expect(at("far")).toEqual(["number"]);
		expect(at("bare")).toEqual(["boolean"]);
		expect(at("two")).toEqual(["number", "string"]);
		expect(at("plain")).toEqual([]);
		expect(at("alias")).toBeNull();
		expect(at("short")).toBeNull();
	});

	it("puts the type parameters of what a declaration is inside before its own", () => {
		const code = `function outer<T>() {
	class Inner<U> { t!: T; u!: U; }
	interface Shape<V = T> { v: V }
	class Plain {}
	const inner = new Inner<string>();
	let shape!: Shape<number>;
	let bare!: Shape;
	let plain!: Plain;
	inner; shape; bare; plain;
}
class Host<T> {
	method<Q>() { class InMethod<U> {} let method!: InMethod<string>; method; }
	static fixed<R>() { class InStatic {} let fixed!: InStatic; fixed; }
	get read() { interface InGetter<U> {} let read!: InGetter<T>; read; return 1; }
}
function plain() { class Local<U> {} interface Empty {} let local!: Local<string>; let empty!: Empty; local; empty; }
function first<A>() { function second<B>() { class Deep<U = B> {} let deep!: Deep; deep; } }`;

		expect(argumentsAt(code, "inner;")).toEqual(["T", "string"]);
		expect(argumentsAt(code, "shape;")).toEqual(["T", "number"]);
		expect(argumentsAt(code, "bare;")).toEqual(["T", "T"]);
		expect(argumentsAt(code, "plain;")).toEqual(["T"]);
		expect(argumentsAt(code, "method;")).toEqual(["T", "Q", "string"]);
		expect(argumentsAt(code, "fixed;")).toEqual(["T", "R"]);
		expect(argumentsAt(code, "read;")).toEqual(["T", "T"]);
		expect(argumentsAt(code, "local;")).toEqual(["string"]);
		expect(argumentsAt(code, "empty;")).toEqual([]);
		expect(argumentsAt(code, "deep;")).toEqual(["A", "B", "B"]);
	});

	it("answers null for a declaration inside a function that may be given a type", () => {
		const code = `const arrow = <T,>() => { class InArrow<U> {} let arrowed!: InArrow<string>; arrowed; };
const expression = function <T>() { class InExpression {} let expressed!: InExpression; expressed; };
const object = { method<T>() { interface InObject<U> {} let held!: InObject<T>; held; } };
class Host<T> { field = () => { class InField<U> {} let field!: InField<T>; field; }; }
function outer<T>() { return () => { class Deep<U> {} let deep!: Deep<T>; deep; }; }
const Expression = class<T> { value!: T; };
const made = new Expression<string>();
made;`;

		for (const name of [
			"arrowed",
			"expressed",
			"held",
			"field",
			"deep",
			"made",
		]) {
			expect(argumentsAt(code, `${name};`)).toBeNull();
		}
	});

	it("answers null for a class and an interface of one name", () => {
		const code = `class Both<T> { value!: T; }
interface Both<T> { other: T }
declare const both: Both<string>;
both;`;

		expect(argumentsAt(code, "both;")).toBeNull();
	});

	it("answers null for what is no reference", () => {
		const code = `declare const text: string;
declare const literal: { a: number };
declare const either: Map<string, number> | Set<string>;
declare const call: () => void;
type Maybe<T> = T | undefined;
declare const maybe: Maybe<string>;
function f<T extends Set<string>>(constrained: T) { constrained; }
text; literal; either; call; maybe;
untyped;`;

		for (const name of [
			"text",
			"literal",
			"either",
			"call",
			"maybe",
			"constrained",
			"untyped",
		]) {
			expect(argumentsAt(code, `${name};`)).toBeNull();
		}
	});
});
