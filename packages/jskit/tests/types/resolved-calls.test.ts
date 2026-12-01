/**
 * @fileoverview The signature a call goes through: the one a function
 * has, or the one of an overloaded function's that the arguments select
 * beyond doubt. `getResolvedSignature()` answers `TYPE_NONE` wherever
 * the walk did not settle it, and the conformance run grades every
 * answer against the checker's `getResolvedSignature()`.
 */

import { describe, expect, it } from "vitest";
import {
	NODE_KIND_NAMES,
	RC_NODE,
	RC_SIGNATURE,
	TYPE_NONE,
	toTypeTree,
} from "../../src/index.js";
import { typesOf } from "./helpers.js";

/**
 * The signature each call of a program goes through, rendered.
 * @param code The source text.
 * @returns One entry for each call expression, in source order: the
 *      call's text, then its signature or `null`.
 */
function signaturesOf(
	code: string,
	kind: "CallExpression" | "NewExpression" = "CallExpression",
): [string, string | null][] {
	const fixture = typesOf(code);
	const calls: [number, string, string | null][] = [];

	for (let node = 1; node < fixture.ast.nodeCount; node++) {
		if (NODE_KIND_NAMES[fixture.ast.kind(node)] !== kind) {
			continue;
		}

		const start = fixture.ast.start(node);
		const end = fixture.ast.end(node);
		const signature = fixture.queries.getResolvedSignature(node);

		// By position it answers as it does by index.
		expect(
			fixture.queries.getResolvedSignature({
				type: kind,
				start,
				end,
			}),
		).toBe(signature);

		calls.push([
			start,
			code.slice(start, end),
			signature === TYPE_NONE
				? null
				: fixture.queries.typeToStringById(signature),
		]);
	}

	return calls
		.sort((a, b) => a[0] - b[0])
		.map(([, text, signature]) => [text, signature]);
}

describe("the signature a call goes through", () => {
	it("is the function's own for a function with one", () => {
		const code = `function plain(a: string): number { return 1; }
const arrow = (a: boolean) => a;
plain("a");
arrow(true);`;

		expect(signaturesOf(code)).toEqual([
			['plain("a")', "(string) => number"],
			["arrow(true)", "(boolean) => boolean"],
		]);
	});

	it("is the overload the arguments select", () => {
		const code = `function over(x: string): string;
function over(x: number): number;
function over(x: unknown) { return x; }
over("a");
over(1);`;

		expect(signaturesOf(code)).toEqual([
			['over("a")', "(string) => string"],
			["over(1)", "(number) => number"],
		]);
	});

	it("is the overload the argument count selects", () => {
		const code = `declare function count(): void;
declare function count(a: string): string;
declare function count(a: string, b: string): number;
count();
count("a");
count("a", "b");`;

		expect(signaturesOf(code)).toEqual([
			["count()", "() => void"],
			['count("a")', "(string) => string"],
			['count("a", "b")', "(string, string) => number"],
		]);
	});

	it("is the overload selected even where every overload returns one type", () => {
		const code = `function same(x: string): void;
function same(x: number, y: number): void;
function same(x: any, y?: any) {}
same("a");
same(1, 2);`;

		expect(signaturesOf(code)).toEqual([
			['same("a")', "(string) => void"],
			["same(1, 2)", "(number, number) => void"],
		]);
	});

	it("is a method's, through an interface and a class", () => {
		const code = `interface Api {
	get(id: string): string;
	get(id: number): number;
	put(value: boolean): void;
}
class Impl {
	run(): void;
	run(times: number): number;
	run(times?: number) { return times; }
}
declare const api: Api;
const impl = new Impl();
api.get("a");
api.get(1);
api.put(true);
impl.run();
impl.run(2);`;

		expect(signaturesOf(code)).toEqual([
			['api.get("a")', "(string) => string"],
			["api.get(1)", "(number) => number"],
			["api.put(true)", "(boolean) => void"],
			["impl.run()", "() => void"],
			["impl.run(2)", "(number) => number"],
		]);
	});

	it("has what the call made of its type parameters in their place", () => {
		const code = `declare function identity<T>(value: T): T;
identity("a");
identity<number>(1);`;

		expect(signaturesOf(code)).toEqual([
			['identity("a")', '("a") => "a"'],
			["identity<number>(1)", "(number) => number"],
		]);
	});

	it("is one the standard library declares", () => {
		const code = `"text".slice(1);
Math.max(1, 2);`;
		const found = signaturesOf(code);

		expect(found.map(call => call[0])).toEqual([
			'"text".slice(1)',
			"Math.max(1, 2)",
		]);
		expect(found[0][1]).not.toBeNull();
		expect(found[1][1]).not.toBeNull();
	});

	it("answers TYPE_NONE where the arguments leave a doubt", () => {
		const code = `function over(x: string): string;
function over(x: number): number;
function over(x: unknown) { return x; }
declare const unknownValue: unknown;
declare const either: string | number;
declare const list: string[];
over(unknownValue);
over(either);
over(...list);`;

		expect(signaturesOf(code)).toEqual([
			["over(unknownValue)", null],
			["over(either)", null],
			["over(...list)", null],
		]);
	});

	it("answers TYPE_NONE for what is called through no one signature", () => {
		const code = `declare const anything: any;
declare const union: ((a: string) => void) | ((a: number) => void);
declare const uneven: ((a: string) => void) | ((a: string, b: string) => void);
anything(1);
union("a");
uneven("a");
missing(1);`;

		expect(signaturesOf(code)).toEqual([
			["anything(1)", null],

			// One made of the two: what is a string and a number is nothing.
			['union("a")', "(never) => void"],
			['uneven("a")', null],
			["missing(1)", null],
		]);
	});

	it("answers TYPE_NONE for a node that is no call", () => {
		const code = `class Box { value = "a"; }
function plain() {}
new Box();
plain;`;
		const fixture = typesOf(code);

		for (let node = 1; node < fixture.ast.nodeCount; node++) {
			expect(fixture.queries.getResolvedSignature(node)).toBe(TYPE_NONE);
		}

		expect(
			fixture.queries.getResolvedSignature({
				type: "NewExpression",
				start: code.indexOf("new Box"),
			}),
		).toBe(TYPE_NONE);
	});

	it("finds a call by its position, with or without its end", () => {
		const code = `declare function f(a: string): number;
f("a");`;
		const fixture = typesOf(code);
		const start = code.lastIndexOf("f(");
		const whole = fixture.queries.getResolvedSignature({
			type: "CallExpression",
			start,
			end: start + 6,
		});

		expect(fixture.queries.typeToStringById(whole)).toBe(
			"(string) => number",
		);
		expect(
			fixture.queries.getResolvedSignature({
				type: "CallExpression",
				start,
			}),
		).toBe(whole);
		expect(
			fixture.queries.getResolvedSignature({
				type: "CallExpression",
				start,
				end: start + 5,
			}),
		).toBe(TYPE_NONE);
		expect(
			fixture.queries.getResolvedSignature({
				type: "Identifier",
				start,
			}),
		).toBe(TYPE_NONE);
	});

	it("reads its parameters and return type like any signature", () => {
		const code = `function over(x: string): string;
function over(x: number, y: boolean): number;
function over(x: unknown, y?: boolean) { return x; }
over(1, true);`;
		const fixture = typesOf(code);
		const start = code.lastIndexOf("over(");
		const signature = fixture.queries.getResolvedSignature({
			type: "CallExpression",
			start,
		});

		expect(
			fixture.queries
				.parameterTypeIdsById(signature)
				.map(id => fixture.queries.typeToStringById(id)),
		).toEqual(["number", "boolean"]);
		expect(
			fixture.queries.typeToStringById(
				fixture.queries.returnTypeIdById(signature),
			),
		).toBe("number");
	});
});

describe("the signature a new goes through", () => {
	/**
	 * The signature each `new` of a program goes through, rendered.
	 * @param code The source text.
	 * @returns One entry for each `new`, in source order.
	 */
	function constructionsOf(code: string): [string, string | null][] {
		return signaturesOf(code, "NewExpression");
	}

	it("is the one constructor a class declares, making the class", () => {
		const code = `class Point { constructor(x: number, y?: number) {} }
class Box<T> { constructor(public value: T, ...rest: string[]) {} }
abstract class Base { constructor(protected id: number) {} }
class Derived extends Base { constructor() { super(1); } }
const Local = class { constructor(public flag: boolean) {} };
new Point(1);
new Point(1, 2);
new Box("a");
new Box<number>(1, "x");
new Derived();
new Local(true);`;

		expect(constructionsOf(code)).toEqual([
			["new Point(1)", "new (number, number | undefined) => Point"],
			["new Point(1, 2)", "new (number, number | undefined) => Point"],
			['new Box("a")', "new (string, string[]) => Box<string>"],
			[
				'new Box<number>(1, "x")',
				"new (number, string[]) => Box<number>",
			],
			["new Derived()", "new () => Derived"],
			["new Local(true)", "new (boolean) => "],
		]);
	});

	it("is one signature for every new of the class", () => {
		const code = `class Point { constructor(x: number) {} }
new Point(1);
new Point(2);`;
		const fixture = typesOf(code);
		const first = fixture.queries.getResolvedSignature({
			type: "NewExpression",
			start: code.indexOf("new Point(1)"),
		});

		expect(first).not.toBe(TYPE_NONE);
		expect(
			fixture.queries.getResolvedSignature({
				type: "NewExpression",
				start: code.indexOf("new Point(2)"),
			}),
		).toBe(first);
		expect(
			fixture.queries
				.parameterTypeIdsById(first)
				.map(type => fixture.queries.typeToStringById(type)),
		).toEqual(["number"]);
		expect(
			fixture.queries.typeToStringById(
				fixture.queries.returnTypeIdById(first),
			),
		).toBe("Point");
	});

	it("is a construct signature an object type declares", () => {
		const code = `class Made {}
interface Maker { new (name: string): Made }
interface Makers { new (name: string): Made; new (x: number, y: number): Made }
declare const maker: Maker;
declare const makers: Makers;
declare const written: new (size: number) => Made;
new maker("a");
new makers(1, 2);
new written(1);`;

		expect(constructionsOf(code)).toEqual([
			['new maker("a")', "(string) => Made"],
			["new makers(1, 2)", "(number, number) => Made"],
			["new written(1)", "new (number) => Made"],
		]);
	});

	it("answers TYPE_NONE where there is no one constructor to name", () => {
		const code = `class Empty {}
class Base { constructor(x: number) {} }
class Inherits extends Base {}
class Over { constructor(x: string); constructor(x: number); constructor(x: any) {} }
declare const either: typeof Empty | typeof Base;
declare const anything: any;
new Empty();
new Empty;
new Inherits(1);
new Over(1);
new either(1);
new anything();
new Missing();`;

		for (const [, signature] of constructionsOf(code)) {
			expect(signature).toBeNull();
		}
	});
});

describe("the resolved calls in the buffer", () => {
	it("are listed in handle order and read back by the reader", () => {
		const code = `declare function f(a: string): number;
declare function g(): void;
g(); f("a");`;
		const fixture = typesOf(code);
		const reader = fixture.reader;

		expect(reader.resolvedCallCount).toBe(2);
		expect(reader.resolvedCallField(0, RC_NODE)).toBeLessThan(
			reader.resolvedCallField(1, RC_NODE),
		);
		expect(
			reader.resolvedSignature(reader.resolvedCallField(1, RC_NODE)),
		).toBe(reader.resolvedCallField(1, RC_SIGNATURE));
		expect(reader.resolvedSignature(1)).toBe(TYPE_NONE);
		expect(() => reader.resolvedCallField(2, RC_NODE)).toThrow(RangeError);
		expect(() => reader.resolvedCallField(-1, RC_NODE)).toThrow(RangeError);
	});

	it("are in the JSON view", () => {
		const code = `declare function f(a: string): number;
f("a");`;
		const fixture = typesOf(code);
		const tree = toTypeTree(fixture.types, fixture.parsed, fixture.scope);

		expect(tree.calls).toHaveLength(1);
		expect(tree.calls[0].node.type).toBe("CallExpression");
		expect(fixture.queries.typeToStringById(tree.calls[0].type)).toBe(
			"(string) => number",
		);
	});
});
