/**
 * @fileoverview The signature of a generic call with what the call made
 * of its type parameters in their place: `(string) => string` for
 * `id(s)` through `function id<T>(x: T): T`. The query makes it beside
 * the buffer, from the signature the walk recorded and the type the walk
 * recorded for the call, and answers the signature as declared wherever
 * that is not enough to write every parameter out. The conformance run
 * grades each one made against the checker's `getResolvedSignature()`.
 */

import { describe, expect, it } from "vitest";
import { NODE_KIND_NAMES, TYPE_NONE, TYPE_STRING } from "../../src/index.js";
import { typesOf, type TypesFixture } from "./helpers.js";

/**
 * The node index of the call or `new` whose text is given.
 * @param fixture The fixture holding the program.
 * @param code The source text.
 * @param text The call's text.
 * @returns The node index.
 */
function callAt(fixture: TypesFixture, code: string, text: string): number {
	const start = code.lastIndexOf(text);

	for (let node = 1; node < fixture.ast.nodeCount; node++) {
		const kind = NODE_KIND_NAMES[fixture.ast.kind(node)];

		if (
			(kind === "CallExpression" || kind === "NewExpression") &&
			fixture.ast.start(node) === start &&
			fixture.ast.end(node) === start + text.length
		) {
			return node;
		}
	}

	throw new Error(`No call ${text}`);
}

/**
 * The signature each of some calls goes through, rendered.
 * @param code The source text.
 * @param calls The text of each call, the last of that text.
 * @returns The rendered signatures, in the order asked.
 */
function signaturesOf(code: string, ...calls: string[]): string[] {
	const fixture = typesOf(code);

	return calls.map(text => {
		const node = callAt(fixture, code, text);
		const signature = fixture.queries.getResolvedSignature(node);

		// By position it answers as it does by index.
		expect(
			fixture.queries.getResolvedSignature({
				type: NODE_KIND_NAMES[fixture.ast.kind(node)],
				start: fixture.ast.start(node),
				end: fixture.ast.end(node),
			}),
		).toBe(signature);

		return fixture.queries.typeToStringById(signature);
	});
}

describe("a generic call's signature, with its type arguments applied", () => {
	it("replaces a type parameter with what the call inferred", () => {
		const code = `function id<T>(x: T): T { return x; }
declare const s: string;
id(s);
id("a");
id<number>(1);`;

		expect(signaturesOf(code, "id(s)", 'id("a")', "id<number>(1)")).toEqual(
			["(string) => string", '("a") => "a"', "(number) => number"],
		);
	});

	it("keeps the literal a signed number is", () => {
		const code = `function id<T>(x: T): T { return x; }
id(-1);
id(+2);
id(- 3);
id(-4n);
id(-(5));`;

		expect(
			signaturesOf(
				code,
				"id(-1)",
				"id(+2)",
				"id(- 3)",
				"id(-4n)",
				"id(-(5))",
			),
		).toEqual([
			"(-1) => -1",
			"(2) => 2",
			"(-3) => -3",
			"(-4n) => -4n",
			"(number) => number",
		]);
	});

	it("reads a parameter off an array, a tuple, and a type argument", () => {
		const code = `function wrap<T>(x: T): T[] { return [x]; }
function pair<A, B>(a: A, b: B): [A, B] { return [a, b]; }
function first<T>(xs: T[]): T { return xs[0]; }
declare function boxed<T>(x: T): Promise<T>;
declare function twice<T>(x: T, y: T): [T, T];
declare const s: string; declare const ns: number[];
wrap(s);
pair(s, ns);
first(ns);
boxed(s);
twice(s, s);`;

		expect(
			signaturesOf(
				code,
				"wrap(s)",
				"pair(s, ns)",
				"first(ns)",
				"boxed(s)",
				"twice(s, s)",
			),
		).toEqual([
			"(string) => string[]",
			"(string, number[]) => [string, number[]]",
			"(number[]) => number",
			"(string) => Promise<string>",
			"(string, string) => [string, string]",
		]);
	});

	it("writes out a callback, a union, and a generic alias", () => {
		const code = `type Pair<A> = [A, A];
declare function each<T, U>(xs: T[], f: (x: T, i?: number) => U): U[];
declare function maybe<T>(x: T | undefined, d?: T): T[];
declare function both<T>(p: Pair<T>, q: Promise<T> | null): T;
declare const ss: string[]; declare const s: string; declare const p: Pair<number>;
declare const arr: string[];
const lengths = arr.map(v => v.length);
maybe(s);
both(p, null);`;

		expect(
			signaturesOf(
				code,
				"arr.map(v => v.length)",
				"maybe(s)",
				"both(p, null)",
			),
		).toEqual([
			"((string, number, string[]) => number, any) => number[]",
			"(string | undefined, string | undefined) => string[]",
			"(Pair<number>, Promise<number> | null) => number",
		]);
	});

	it("follows a generic alias to what its arguments make of it", () => {
		const code = `type Pair<A> = [A, A];
declare function both<T>(p: Pair<T>): T;
declare const p: Pair<number>;
both(p);`;
		const fixture = typesOf(code);
		const queries = fixture.queries;
		const signature = queries.getResolvedSignature(
			callAt(fixture, code, "both(p)"),
		);
		const [parameter] = queries.parameterTypeIdsById(signature);

		expect(queries.typeToStringById(parameter)).toBe("Pair<number>");
		expect(queries.isTupleById(queries.resolveTypeId(parameter))).toBe(
			true,
		);
		expect(queries.typeToStringById(queries.resolveTypeId(parameter))).toBe(
			"[number, number]",
		);
	});

	it("applies a generic class's type arguments to its constructor", () => {
		const code = `class Box<T> { constructor(public value: T, other?: T[]) {} }
class Two<A, B> { constructor(a: A, b: B) {} }
declare const s: string;
new Box(s);
new Box<number>(1);
new Two(s, true);`;

		expect(
			signaturesOf(
				code,
				"new Box(s)",
				"new Box<number>(1)",
				"new Two(s, true)",
			),
		).toEqual([
			"new (string, string[] | undefined) => Box<string>",
			"new (number, number[] | undefined) => Box<number>",
			"new (string, boolean) => Two<string, boolean>",
		]);
	});

	it("keeps a type parameter of the function the call is written in", () => {
		const code = `function id<T>(x: T): T { return x; }
function outer<V>(v: V) { return id(v); }`;

		expect(signaturesOf(code, "id(v)")).toEqual(["(V) => V"]);
	});

	it("is a signature like any other", () => {
		const code = `function f<T>(this: Window, x: T, y?: number, ...rest: T[]): T { return x; }
declare const s: string;
f.call(window, s);
declare const w: { f: typeof f } & Window;
function id<T>(x: T): T { return x; }
id(s);
id(s);`;
		const fixture = typesOf(code);
		const queries = fixture.queries;
		const first = queries.getResolvedSignature(
			callAt(fixture, code, "id(s)"),
		);
		const again = queries.getResolvedSignature({
			type: "CallExpression",
			start: code.indexOf("id(s)"),
		});

		// One signature for the same types, however often it is made.
		expect(again).toBe(first);
		expect(first).toBeGreaterThanOrEqual(fixture.reader.typeCount);
		expect(queries.parameterTypeIdsById(first)).toEqual([TYPE_STRING]);
		expect(queries.returnTypeIdById(first)).toBe(TYPE_STRING);
		expect(queries.thisParameterTypeIdById(first)).toBe(TYPE_NONE);
		expect(queries.callSignaturesById(first)).toEqual([first]);
		expect(queries.isTypeOfById(first, "function")).toBe(true);
	});

	it("keeps how the signature takes its arguments", () => {
		const code = `declare function f<T>(this: Window, x: T, ...rest: T[]): T;
declare const o: { f: typeof f };
declare const s: string;
function call(this: Window) { return f.call(this, s); }
declare function g<T>(this: string, x: T): T;
declare const host: { g<T>(this: { g: unknown }, x: T): T };
host.g(s);`;
		const fixture = typesOf(code);
		const queries = fixture.queries;
		const signature = queries.getResolvedSignature(
			callAt(fixture, code, "host.g(s)"),
		);

		expect(queries.typeToStringById(signature)).toBe(
			"({ g: unknown }, string) => string",
		);
		expect(queries.parameterTypeIdsById(signature)).toEqual([TYPE_STRING]);
		expect(
			queries.typeToStringById(
				queries.thisParameterTypeIdById(signature),
			),
		).toBe("{ g: unknown }");
	});

	it("reads a type parameter off the argument where the return type does not say", () => {
		const code = `declare function log<T>(x: T): void;
declare function cb<T, U>(x: T, f: (v: T) => U): U;
declare function two<A, B>(a: A, b: B[]): A;
declare function same<T>(a: T, b: T): boolean;
declare function boxed<T>(x: Promise<T>): void;
declare function part<T>(x: T): [T | undefined, T];
declare function plain(x: string): string;
declare const s: string; declare const n: number; declare const ns: number[];
declare const sn: string | undefined; declare const p: Promise<Date>;
log(s);
log(ns);
log(sn);
log(sn!);
log(s as unknown);
log(new Date());
cb(s, v => v.length);
two(s, ns);
same(s, n);
boxed(p);
part(s);
plain(s);`;

		expect(
			signaturesOf(
				code,
				"log(s)",
				"log(ns)",
				"log(sn)",
				"log(sn!)",
				"log(s as unknown)",
				"log(new Date())",
				"cb(s, v => v.length)",
				"two(s, ns)",
				"same(s, n)",
				"boxed(p)",
				"part(s)",
				"plain(s)",
			),
		).toEqual([
			"(string) => void",
			"(number[]) => void",
			"(string | undefined) => void",
			"(string) => void",
			"(unknown) => void",
			"(Date) => void",
			"(string, (string) => number) => number",
			"(string, number[]) => string",
			"(string, string) => boolean",
			"(Promise<Date>) => void",
			"(string) => [string | undefined, string]",
			"(string) => string",
		]);
	});

	it("widens a literal written as the argument", () => {
		const code = `declare function log<T>(x: T): void;
declare function pair<T>(a: T, b: T): void;
declare function two<A, B>(a: A, b: B): void;
declare function wrap<T>(x: T): T[];
declare function either<T>(x: T): T | undefined;
declare function kept<const T>(x: T): void;
declare function bound<T extends string>(x: T): void;
declare function list<T>(xs: T[]): void;
declare function maybe<T>(x: T | undefined): void;
declare function mixed<T>(x: T, xs: T[]): void;
declare const s: string; declare const k: "a"; declare const sn: string | number;
log("a");
log(1);
log(true);
log(1n);
log(("a"));
pair("a", "b");
pair("a", s);
two("a", 1);
wrap("a");
log(null);
log(-1);
log(/re/u);
log("a" as const);
pair("a", 1);
pair("a", k);
pair("a", sn);
either("a");
kept("a");
bound("a");
list(["a"]);
maybe("a");
mixed("a", [s]);`;

		expect(
			signaturesOf(
				code,
				'log("a")',
				"log(1)",
				"log(true)",
				"log(1n)",
				'log(("a"))',
				'pair("a", "b")',
				'pair("a", s)',
				'two("a", 1)',
				'wrap("a")',
			),
		).toEqual([
			"(string) => void",
			"(number) => void",
			"(boolean) => void",
			"(bigint) => void",
			"(string) => void",
			"(string, string) => void",
			"(string, string) => void",
			"(string, number) => void",

			// Read off the type the call has.
			"(string) => string[]",
		]);

		expect(
			signaturesOf(
				code,
				"log(null)",
				"log(-1)",
				"log(/re/u)",
				'log("a" as const)',
				'pair("a", 1)',
				'pair("a", k)',
				'pair("a", sn)',
				'either("a")',
				'kept("a")',
				'list(["a"])',
				'maybe("a")',
				'mixed("a", [s])',
			),
		).toEqual([
			// No string, number, bigint, or boolean written there.
			"(T) => void",
			"(T) => void",
			"(T) => void",
			"(T) => void",

			// Another candidate that is not what the literal widens to.
			"(T, T) => void",
			"(T, T) => void",
			"(T, T) => void",

			// A type parameter the checker may keep the literal for.
			"(T) => T | undefined",
			"(T) => void",

			// And one that is not the whole of the parameter's type.
			"(T[]) => void",
			"(T | undefined) => void",
			"(T, T[]) => void",
		]);

		// One constrained to the literal's primitive keeps the literal.
		expect(signaturesOf(code, 'bound("a")')).toEqual(['("a") => void']);
	});

	it("keeps a literal for a type parameter constrained to its primitive", () => {
		const code = `declare function s<T extends string>(x: T): void;
declare function n<T extends number>(x: T): T;
declare function b<T extends boolean>(x: T): T[];
declare function g<T extends bigint>(x: T): void;
declare function mix<T extends string, U>(x: T, y: U): U;
declare function st<T extends string>(x: T, y: string): T;
declare function u<T extends string | number>(x: T): void;
declare function two<T extends string>(x: T, y: T): void;
declare function lit<T extends "a" | "b">(x: T): void;
declare function arr<T extends string>(x: T[]): void;
declare function un<T extends unknown>(x: T): void;
declare function rest<T extends string>(...x: T[]): void;
declare const str: string;
s("a"); n(1); b(true); b(false); g(1n); mix("a", str); st("a", "b");
u("a"); two("a", "a"); two("a", "b"); lit("a"); arr(["a"]); un("a"); s(1); rest("a");`;

		expect(
			signaturesOf(
				code,
				's("a")',
				"n(1)",
				"b(true)",
				"b(false)",
				"g(1n)",
				'mix("a", str)',
				'st("a", "b")',
			),
		).toEqual([
			'("a") => void',
			"(1) => 1",
			"(true) => true[]",
			"(false) => false[]",
			"(1n) => void",
			'("a", string) => string',
			'("a", string) => "a"',
		]);

		expect(
			signaturesOf(
				code,
				'u("a")',
				'two("a", "a")',
				'two("a", "b")',
				'lit("a")',
				'arr(["a"])',
				'un("a")',
				"s(1)",
				'rest("a")',
			),
		).toEqual([
			// A constraint that is more than the one primitive.
			"(T) => void",

			// A second candidate, which the checker would make a union with.
			"(T, T) => void",
			"(T, T) => void",

			// A constraint of literals, an element, and `unknown`.
			"(T) => void",
			"(T[]) => void",
			"(T) => void",

			// A literal the constraint does not take, and a rest parameter.
			"(T) => void",
			"(T[]) => void",
		]);
	});

	it("reads a type parameter off the type arguments a call writes", () => {
		const code = `declare function log<T>(x: T): void;
declare function two<A, B>(a: A, b: B): void;
declare const s: string; declare const n: number;
log<string>(s);
log<number | string>(n);
log<"a">("a");
two<string, number>(s, n);
two<string>(s, n);`;

		expect(
			signaturesOf(
				code,
				"log<string>(s)",
				"log<number | string>(n)",
				'log<"a">("a")',
				"two<string, number>(s, n)",
				"two<string>(s, n)",
			),
		).toEqual([
			"(string) => void",
			"(string | number) => void",
			'("a") => void',
			"(string, number) => void",

			// One too few is an error, and is read off the arguments.
			"(string, number) => void",
		]);
	});

	it("answers as declared where an argument may not be what the checker infers", () => {
		const code = `declare function log<T>(x: T): void;
declare function opt<T>(x?: T): T | undefined;
declare function is<T>(x: unknown, y: T): x is T;
declare function bound<T extends object>(x: T): void;
declare function rest<T>(...xs: T[]): void;
declare function back<T>(f: (x: T) => void): void;
declare function two<A, B>(a: A, b: B[]): A;
enum Color { Red }
declare const s: string; declare const ns: number[]; declare const k: "a";
declare const t: true; declare const key: unique symbol;
log(k);
log(t);
log(Color.Red);
log(key);
log([s]);
log({ s });
log(missing);
log(...ns);
opt(s);
opt();
is(s, s);
bound(ns);
rest(s, s);
back(log);
two(s, [1]);`;

		expect(
			signaturesOf(
				code,
				"log(k)",
				"log(t)",
				"log(Color.Red)",
				"log(key)",
				"log([s])",
				"log({ s })",
				"log(missing)",
				"log(...ns)",
				"opt(s)",
				"opt()",
				"is(s, s)",
				"bound(ns)",
				"rest(s, s)",
				"back(log)",
				"two(s, [1])",
			),
		).toEqual([
			// A literal may be the name's own, which the checker widens.
			"(T) => void",
			"(T) => void",
			"(T) => void",
			"(T) => void",

			// A literal written in place is typed by where it is.
			"(T) => void",
			"(T) => void",
			"(T) => void",
			"(T) => void",
			"(T | undefined) => T | undefined",
			"(T | undefined) => T | undefined",

			// A type predicate is no type the call has.
			"(unknown, T) => x is T",
			"(T) => void",
			"(T[]) => void",
			"((T) => void) => void",
			"(A, B[]) => A",
		]);
	});

	it("applies the type arguments of a call a ?. may stop short", () => {
		const code = `declare const o: { f<T>(x: T): T; g: { h<T>(x: T): void } } | undefined;
declare const s: string;
o?.f(s);
o?.g.h(s);
o!.f(s);
o?.f("a");`;

		expect(
			signaturesOf(code, "o?.f(s)", "o?.g.h(s)", "o!.f(s)", 'o?.f("a")'),
		).toEqual([
			// What it returns has the `undefined` the `?.` adds.
			"(string) => string | undefined",
			"(string) => void | undefined",
			"(string) => string",
			"(T) => T",
		]);
	});

	it("writes a type argument into an object type", () => {
		const code = `declare function pick<T>(o: { value: T }): T;
declare function wrap<T>(x: T): { value: T; list: T[] };
declare function deep<T>(o: { a: { b: T }; c?: T }): T;
declare function keyed<T>(o: { [key: string]: T }): T;
declare function sink<T>(o: { value: T; f(x: T): void }): void;
declare function called<T>(o: { (x: T): void; tag: T }, x: T): T;
declare function both<T>(o: { value: T } & { other: T }, x: T): T;
declare const s: string; declare const sv: { value: string };
declare const idx: { [key: string]: number };
declare const nested: { a: { b: number }; c?: number };
pick({ value: 1 });
pick(sv);
wrap(s);
deep(nested);
keyed(idx);
sink(sv as { value: string; f(x: string): void });
called(null!, s);
both(null!, s);`;

		expect(
			signaturesOf(
				code,
				"pick({ value: 1 })",
				"pick(sv)",
				"wrap(s)",
				"deep(nested)",
				"keyed(idx)",
				"sink(sv as { value: string; f(x: string): void })",
				"called(null!, s)",
				"both(null!, s)",
			),
		).toEqual([
			"({ value: number }) => number",
			"({ value: string }) => string",
			"(string) => { value: string; list: string[] }",
			"({ a: { b: number }; c?: number }) => number",
			"({ [key: string]: number }) => number",

			// A method's parameter, a call signature, and an intersection.
			"({ value: T; f: (T) => void }) => void",
			"({ tag: T }, T) => T",
			"({ value: T } & { other: T }, T) => T",
		]);
	});

	it("answers as declared where a parameter cannot be written out", () => {
		const code = `declare function member<T>(o: { value: T }): T;
declare function key<T>(k: keyof T): T;
declare function both<T>(x: T & { a: 1 }): T;
declare function made<T>(f: <V>(v: V) => T): T;
declare function over<T>(f: { (x: T): void; (x: T, y: T): void }): T;
declare function test<T>(f: (x: unknown) => x is T): T;
declare function text<T extends string>(t: \`a\${T}\`): T;
declare function deep<T>(x: T[][][][][][][][][]): T;
class Thing {}
declare function query<T>(x: T, c: typeof Thing): T;
declare const s: string;
declare const v: { value: string };
const a: string = member(v);
const b: string = key<string>("length");
const c: string = both<string>(null!);
const d: string = made<string>(null!);
const e: string = over<string>(null!);
const g: string = test<string>(null!);
const h: string = text<string>(null!);
const i: string = deep<string>(null!);
const j: string = query(s, Thing);`;

		expect(
			signaturesOf(
				code,
				"member(v)",
				'key<string>("length")',
				"both<string>(null!)",
				"made<string>(null!)",
				"over<string>(null!)",
				"test<string>(null!)",
				"text<string>(null!)",
				"deep<string>(null!)",
				"query(s, Thing)",
			),
		).toEqual([
			// An object type is written out, and so is a function with
			// type parameters of its own. The rest is not.
			"({ value: string }) => string",
			"(keyof T) => T",
			"(T & { a: 1 }) => T",
			"((V) => string) => string",
			"({}) => T",
			"((unknown) => x is T) => T",
			"(`a${T}`) => T",
			"(T[][][][][][][][][]) => T",
			// A class under typeof is its constructor, which is written out.
			"(string, typeof Thing) => string",
		]);
	});

	it("leaves a parameter that mentions no type parameter as it is", () => {
		const code = `interface Named { name: string }
declare function f<T>(
	x: T,
	o: { a: string; go(): void },
	n: Named,
	g: (v: string) => v is "a",
	t: \`a\${string}\`,
	i: Named & { b: 1 },
	h: { (x: string): void; (x: number): void },
	k: [string, ...number[]],
): T;
declare const s: string; declare const a: any;
f(s, a, a, a, a, a, a, a);`;
		const [signature] = signaturesOf(code, "f(s, a, a, a, a, a, a, a)");

		expect(signature).toBe(
			'(string, { a: string; go: () => void }, Named, (string) => v is "a", `a${string}`, Named & { b: 1 }, {}, [string, ...number[]]) => string',
		);
	});

	it("writes out a callback whose result alone changes", () => {
		const code = `class Thing {}
declare function lazy<T>(f: () => T): T;
function dflt<T>(x: T, y = new Thing()): T { return x; }
declare function same<T>(x: T): [T[], T[]];
declare const s: string;
lazy(() => s);
dflt(s);
same(s);`;

		expect(
			signaturesOf(code, "lazy(() => s)", "dflt(s)", "same(s)"),
		).toEqual([
			"(() => string) => string",
			"(string, Thing) => string",
			"(string) => [string[], string[]]",
		]);
	});

	it("answers as declared where the walk did not type the call", () => {
		const code = `enum E { A, B }
type W<A> = { value: A };
declare function noReturn<T>(x: T);
declare function part<T>(x: T): [T | undefined, T];
declare function en<T>(y: T, x?: T | E): T;
declare function wrapped<T>(p: W<T>): T;
declare function gen<T>(f: <V>(v: V, t: T) => void): T;
declare const s: string; declare const n: number; declare const a: any;
noReturn(s);
part(s);
en(n);
const w: string = wrapped<string>(a);
const g: string = gen<string>(a);`;

		expect(
			signaturesOf(
				code,
				"noReturn(s)",
				"part(s)",
				"en(n)",
				"wrapped<string>(a)",
				"gen<string>(a)",
			),
		).toEqual([
			"(string) => ?",
			"(string) => [string | undefined, string]",
			"(T, T | E | undefined) => T",
			"(W<string>) => string",
			"((V, string) => void) => string",
		]);
	});

	it("answers by position for a call before one with a signature", () => {
		const code = `declare const unknownThing: unknown;
declare function id<T>(x: T): T;
(unknownThing as any)(1);
id("a");`;
		const fixture = typesOf(code);

		expect(
			fixture.queries.getResolvedSignature({
				type: "CallExpression",
				start: code.indexOf("(unknownThing"),
			}),
		).toBe(TYPE_NONE);
	});

	it("answers as declared where a new made no known instance", () => {
		const code = `class Box<T> { constructor(value?: T) {} }
interface Box<T> { extra: T }
class Plain { constructor(x: string) {} }
declare const Ctor: new <T>(x: T) => Map<string, T>;
declare const s: string;
new Box();
new Plain("a");
new Ctor(s);`;

		expect(
			signaturesOf(code, "new Box()", 'new Plain("a")', "new Ctor(s)"),
		).toEqual([
			"new (T | undefined) => Box",
			"new (string) => Plain",
			"new (T) => Map<string, T>",
		]);
	});

	it("has unknown for a class's type parameter nothing bears on", () => {
		const code = `class Box<T> { constructor(value?: T) {} }
class P<A, B> { constructor(a: A) {} }
declare const s: string;
new Box();
new P(s);`;

		expect(signaturesOf(code, "new Box()", "new P(s)")).toEqual([
			"new (unknown) => Box<unknown>",
			"new (string) => P<string, unknown>",
		]);
	});
});
