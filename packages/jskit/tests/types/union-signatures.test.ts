/**
 * @fileoverview The signature of a call through a union of functions:
 * one made of the constituents' signatures, as the checker makes one,
 * where they all take the same parameters. `getResolvedSignature()`
 * answers `TYPE_NONE` wherever that is not certain, and the conformance
 * run grades each one made against the checker's.
 */

import { describe, expect, it } from "vitest";
import {
	NODE_KIND_NAMES,
	TYPE_NONE,
	TYPE_STRING,
	TYPE_VOID,
} from "../../src/index.js";
import { typesOf, type TypesFixture } from "./helpers.js";

/**
 * The node index of the call whose text is given.
 * @param fixture The fixture holding the program.
 * @param code The source text.
 * @param text The call's text.
 * @returns The node index.
 */
function callAt(fixture: TypesFixture, code: string, text: string): number {
	const start = code.lastIndexOf(text);

	for (let node = 1; node < fixture.ast.nodeCount; node++) {
		if (
			NODE_KIND_NAMES[fixture.ast.kind(node)] === "CallExpression" &&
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
 * @returns The rendered signatures, `null` for a call with none.
 */
function signaturesOf(code: string, ...calls: string[]): (string | null)[] {
	const fixture = typesOf(code);

	return calls.map(text => {
		const node = callAt(fixture, code, text);
		const signature = fixture.queries.getResolvedSignature(node);

		// By position it answers as it does by index.
		expect(
			fixture.queries.getResolvedSignature({
				type: "CallExpression",
				start: fixture.ast.start(node),
				end: fixture.ast.end(node),
			}),
		).toBe(signature);

		return signature === TYPE_NONE
			? null
			: fixture.queries.typeToStringById(signature);
	});
}

describe("the signature of a call through a union", () => {
	it("returns the union of what each constituent returns", () => {
		const code = `declare const f: ((x: string) => void) | ((x: string) => number);
type F1 = (x: string, y?: number) => string;
type F2 = (x: string, y?: number) => boolean;
declare const k: F1 | F2;
declare const m: { go(): string } | { go(): 1 | null };
declare const r: ((...xs: number[]) => "a") | ((...xs: number[]) => string);
f("a");
k("a");
m.go();
r(1, 2);`;

		expect(
			signaturesOf(code, 'f("a")', 'k("a")', "m.go()", "r(1, 2)"),
		).toEqual([
			"(string) => void | number",
			"(string, number | undefined) => string | boolean",
			"() => string | 1 | null",
			"(number[]) => string",
		]);
	});

	it("is a signature like any other", () => {
		const code = `declare const f: ((x: string, y?: number) => void) | ((x: string, y?: number) => string);
f("a");
f("b");`;
		const fixture = typesOf(code);
		const queries = fixture.queries;
		const signature = queries.getResolvedSignature(
			callAt(fixture, code, 'f("a")'),
		);
		const again = queries.getResolvedSignature(
			callAt(fixture, code, 'f("b")'),
		);
		const [first, second] = queries.parameterTypeIdsById(signature);

		expect(signature).toBeGreaterThanOrEqual(fixture.reader.typeCount);
		expect(again).toBe(signature);
		expect(first).toBe(TYPE_STRING);
		expect(queries.typeToStringById(second)).toBe("number | undefined");
		expect(
			queries.constituentTypeIds(queries.returnTypeIdById(signature)),
		).toEqual([TYPE_VOID, TYPE_STRING]);
		expect(queries.callSignaturesById(signature)).toEqual([signature]);
	});

	it("is the first constituent's where all return one type", () => {
		const code = `interface Named { name: string }
declare const g: ((x: Named[]) => Named) | ((x: Named[]) => Named);
declare const h: ((x) => string) | ((x) => string);
g([]);
h(1);`;
		const fixture = typesOf(code);
		const signature = fixture.queries.getResolvedSignature(
			callAt(fixture, code, "g([])"),
		);

		expect(fixture.queries.typeToStringById(signature)).toBe(
			"(Named[]) => Named",
		);
		expect(signature).toBeLessThan(fixture.reader.typeCount);
		expect(signaturesOf(code, "h(1)")).toEqual(["(?) => string"]);
	});

	it("takes what every constituent's parameter takes", () => {
		const code = `declare const a: ((x: string) => 1) | ((x: number) => 2);
declare const b: ((x: "a") => 1) | ((x: string) => 2);
declare const c: ((x: string, y: number) => string) | ((x: string, y: 1) => number);
declare const d: ((x: null) => 1) | ((x: undefined) => 2);
declare const e: ((x: true) => 1) | ((x: boolean) => 2) | ((x: true) => 3);
declare const f: ((x: 16) => 1) | ((x: 0x10) => 2);
declare const s: string;
a(s as never);
b("a");
c(s, 1);
d(s as never);
e(true);
f(16);`;

		expect(
			signaturesOf(
				code,
				"a(s as never)",
				'b("a")',
				"c(s, 1)",
				"d(s as never)",
				"e(true)",
				"f(16)",
			),
		).toEqual([
			// Nothing is a string and a number.
			"(never) => 1 | 2",

			// A literal beside its primitive is the literal.
			'("a") => 1 | 2',
			"(string, 1) => string | number",
			"(never) => 1 | 2",
			"(true) => 1 | 2 | 3",

			// One number written two ways is one type.
			"(16) => 1 | 2",
		]);
	});

	it("is none where the signatures do not line up", () => {
		const code = `declare const a: ((x: { a: 1 }) => 1) | ((x: { b: 2 }) => 2);
declare const b: ((x: string) => 1) | ((x: string, y: string) => 2);
declare const c: ((x: string) => 1) | ((x?: string) => 2);
declare const d: ((x: string) => 1) | { (x: string): 2; (x: number): 3 };
declare const e: ((x: string) => 1) | (<T>(x: string) => T);
declare const f: ((this: Window, x: string) => 1) | ((this: Window, x: string) => 2);
declare const g: ((x: unknown) => x is string) | ((x: unknown) => boolean);
declare const h: ((x: string) => 1) | string;
declare const i: ((x: string) => 1) | ((x: string) => any) | ((x) => 2);
declare const j: (x: string) => 1;
declare const k: ((x: string | number) => 1) | ((x: string | boolean) => 2);
declare const l: ((x: string | number) => 1) | ((x: string) => 2);
declare const s: string;
a(s as never);
b(s, s);
c(s);
d(s);
e(s);
g(s);
i(s);
k(s);
l(s);
j(s);`;

		expect(
			signaturesOf(
				code,
				"a(s as never)",
				"b(s, s)",
				"c(s)",
				"d(s)",
				"e(s)",
				"g(s)",
				"i(s)",
				"k(s)",
				"l(s)",
			),
		).toEqual([null, null, null, null, null, null, null, null, null]);
		expect(signaturesOf(code, "j(s)")).toEqual(["(string) => 1"]);
	});

	it("is none where the return types may reduce by subtype", () => {
		const code = `import type { Other } from "./other.js";
interface Animal { name: string }
interface Dog extends Animal { bark(): void }
enum E { A, B }
declare const g: (() => Other) | (() => string);
declare const h: (() => Promise<string>) | (() => string);
declare const i: (() => Other) | (() => Other);
declare const a: (() => Animal) | (() => Dog);
declare const b: (() => void) | (() => undefined);
declare const c: (() => E) | (() => number);
declare const d: (() => { a: 1 }) | (() => 1);
declare const e: (() => string) | (() => any);
declare const f: (() => string) | (() => never);
a();
b();
c();
d();
e();
f();
g();
h();
i();`;

		expect(
			signaturesOf(code, "a()", "b()", "c()", "d()", "g()", "h()"),
		).toEqual([null, "() => void", null, null, null, null]);
		expect(signaturesOf(code, "e()", "f()", "i()")).toEqual([
			"() => any",
			"() => string",
			"() => Other",
		]);
	});

	it("reduces classes that return by what they extend", () => {
		const code = `declare function mix(): any;
class Animal { name = ""; }
class Dog extends Animal { bark() {} }
class Puppy extends Dog { small = true; }
class Cat extends Animal { name = "cat"; }
class Rock { name = ""; }
class Mixed extends mix() { m = 1; }
class Box<T> { value!: T; }
declare const a: (() => Animal) | (() => Dog);
declare const b: (() => Dog) | (() => Puppy) | (() => Animal);
declare const c: (() => Animal) | (() => Rock);
declare const d: (() => Dog) | (() => Cat);
declare const e: (() => Animal) | (() => Cat);
declare const f: (() => Animal) | (() => Mixed);
declare const g: (() => Dog) | (() => string);
declare const h: (() => Box<string>) | (() => Animal);
a(); b(); c(); d(); e(); f(); g(); h();`;

		expect(
			signaturesOf(
				code,
				"a()",
				"b()",
				"c()",
				"d()",
				"e()",
				"f()",
				"g()",
				"h()",
			),
		).toEqual([
			// A derived class is a subtype of what it extends.
			"() => Animal",
			"() => Animal",

			// Two classes are kept apart, however alike, unless one is derived.
			"() => Animal | Rock",
			"() => Dog | Cat",

			// A member declared again may not be the type it was.
			null,
			null,

			// A primitive may be a subtype of a class, and a generic one too.
			null,
			null,
		]);
	});

	it("answers for a new through a union of construct signatures", () => {
		const code = `class Animal { name = ""; }
class Dog extends Animal { bark() {} }
declare const A: (new () => Animal) | (new () => Dog);
class Rock { hard = true; }
declare const B: (new (x: string) => Dog) | (new (x: number) => Rock);
declare const C: typeof Dog | typeof Animal;
new A();
new B(null!);
new C();`;
		const fixture = typesOf(code);
		const rendered: (string | null)[] = [];

		for (let node = 1; node < fixture.ast.nodeCount; node++) {
			if (NODE_KIND_NAMES[fixture.ast.kind(node)] === "NewExpression") {
				const signature = fixture.queries.getResolvedSignature(node);

				expect(
					fixture.queries.getResolvedSignature({
						type: "NewExpression",
						start: fixture.ast.start(node),
						end: fixture.ast.end(node),
					}),
				).toBe(signature);
				rendered.push(
					signature === TYPE_NONE
						? null
						: fixture.queries.typeToStringById(signature),
				);
			}
		}

		// A class's own constructor is no signature its type lists.
		expect(rendered).toEqual([
			"new () => Animal",
			"new (never) => Dog | Rock",
			null,
		]);
	});

	it("is none for anything that is no plain call through one", () => {
		const code = `declare const f: ((x: string) => void) | ((x: string) => number);
declare const o: { f: typeof f } | undefined;
declare const C: (new () => string) | (new <T>() => T);
declare const untyped;
o?.f("a");
new C();
untyped();`;
		const fixture = typesOf(code);
		const queries = fixture.queries;

		expect(signaturesOf(code, 'o?.f("a")', "untyped()")).toEqual([
			null,
			null,
		]);

		for (let node = 1; node < fixture.ast.nodeCount; node++) {
			if (NODE_KIND_NAMES[fixture.ast.kind(node)] === "NewExpression") {
				expect(queries.getResolvedSignature(node)).toBe(TYPE_NONE);
			}
		}

		// A node that is no call has no signature.
		expect(queries.getResolvedSignature(1)).toBe(TYPE_NONE);
		expect(
			queries.getResolvedSignature({ type: "Identifier", start: 14 }),
		).toBe(TYPE_NONE);
	});
});
