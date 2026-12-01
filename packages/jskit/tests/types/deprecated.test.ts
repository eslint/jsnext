/**
 * @fileoverview Deprecation: which names a `@deprecated` JSDoc tag marks.
 * `isDeprecated()` answers for an identifier — a reference to a variable,
 * a function, a class, or a type, or the name a member is read by — and
 * says `true` only where the checker's JSDoc tags say so too: each
 * single-file program here is also graded against `ts.TypeChecker`
 * through `fixtures/conformance.json`.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	toTypeTree,
	Types,
	TypesBufferReader,
} from "../../src/index.js";

/**
 * The type buffer of a program.
 * @param code The source text.
 * @param imports The buffers of the files it imports, by specifier.
 * @returns The parse buffer, the scope buffer, and the type buffer.
 */
function typesOf(
	code: string,
	imports?: Record<string, ArrayBuffer>,
): { parsed: ArrayBuffer; scope: ArrayBuffer; types: ArrayBuffer } {
	const parsed = parse(code, { source: true });
	const scope = analyze(parsed, { sourceType: "module" });
	const types = inferTypes(
		parsed,
		scope,
		imports === undefined ? {} : { imports },
	);

	return { parsed, scope, types };
}

/**
 * The debugging view of a program's type buffer.
 * @param code The source text.
 * @param imports The buffers of the files it imports, by specifier.
 * @returns The type tree.
 */
function treeOf(
	code: string,
	imports?: Record<string, ArrayBuffer>,
): ReturnType<typeof toTypeTree> {
	const { parsed, scope, types } = typesOf(code, imports);

	return toTypeTree(types, parsed, scope);
}

/**
 * Every identifier of a program that names something deprecated, in
 * source order.
 * @param code The source text.
 * @param imports The buffers of the files it imports, by specifier.
 * @returns One entry for each: the line it is on, then its text.
 */
function deprecated(
	code: string,
	imports?: Record<string, ArrayBuffer>,
): string[] {
	const { parsed, types } = typesOf(code, imports);
	const queries = new Types(types, parsed);
	const found = new Map<number, string>();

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
			typeof node.type === "string" &&
			typeof node.start === "number" &&
			queries.isDeprecated(node as never)
		) {
			const line = code.slice(0, node.start).split("\n").length;

			found.set(
				node.start,
				`${line}: ${code.slice(node.start, node.end)}`,
			);
		}

		for (const key of Object.keys(node)) {
			visit((node as Record<string, unknown>)[key]);
		}
	})(toAST(parsed));

	return [...found.keys()].sort((a, b) => a - b).map(at => found.get(at)!);
}

describe("a deprecated declaration", () => {
	it("marks every reference to a function, a class, or a variable", () => {
		const code = `/** @deprecated */
function old() {}
/** @deprecated Use \`Other\`. */
class Legacy {}
/** @deprecated */
const value = 1;
/** @deprecated */
let counter = 0;
function current() {}
old();
old;
new Legacy();
value;
counter = 2;
counter++;
current();
const held = { value, old };
held;`;

		expect(deprecated(code)).toEqual([
			"10: old",
			"11: old",
			"12: Legacy",
			"13: value",
			"14: counter",
			"15: counter",
			"17: value",
			"17: old",
		]);
	});

	it("marks a type where it is named", () => {
		const code = `/** @deprecated */
interface Shape { side: number }
/** @deprecated */
type Name = string;
/** @deprecated */
enum Level { Low }
/** @deprecated */
namespace Space { export const inner = 1; }
interface Kept { side: number }
let a: Shape;
let b: Name;
let c: Level = Level.Low;
let d: Kept;
function take<T extends Shape>(x: T): Name | null { return null; }
Space.inner;
a; b; c; d; take;`;

		expect(deprecated(code)).toEqual([
			"10: Shape",
			"11: Name",
			"12: Level",
			"12: Level",
			"14: Shape",
			"14: Name",
			"15: Space",
		]);
	});

	it("reads through export, declare, and abstract", () => {
		const code = `/** @deprecated */
export function shown() {}
/** @deprecated */
export const arrow = (x: number) => x;
/** @deprecated */
export default function main() {}
/** @deprecated */
declare function ambient(): void;
/** @deprecated */
abstract class Base { abstract run(): void; }
/**
 * Long form.
 * @deprecated since 2.0
 */
export class Documented {}
shown();
arrow(1);
main();
ambient();
let base: Base;
new Documented();
base;`;

		expect(deprecated(code)).toEqual([
			"16: shown",
			"17: arrow",
			"18: main",
			"19: ambient",
			"20: Base",
			"21: Documented",
		]);
	});

	it("does not mark the declaration's own name, its parameters, or what a pattern binds", () => {
		const code = `/** @deprecated */
function old(node: number, { a }: { a: number }) { node; a; return old; }
/** @deprecated */
const { p, q } = { p: 1, q: 2 };
/** @deprecated */
const [r] = [1];
/** @deprecated */
class Self { again(): Self { return new Self(); } }
p; q; r;`;

		expect(deprecated(code)).toEqual(["2: old", "8: Self", "8: Self"]);
	});

	it("marks a declaration inside a function or a block", () => {
		const code = `function outer() {
	/** @deprecated */
	const local = 1;
	/** @deprecated */
	function helper() {}
	helper();
	return local;
}
{
	/** @deprecated */
	let scoped = 1;
	scoped;
}
outer;`;

		expect(deprecated(code)).toEqual([
			"6: helper",
			"7: local",
			"12: scoped",
		]);
	});

	it("passes over an import alias and a declaration that is no statement of a list", () => {
		const code = `/** @deprecated */
import Alias = require("./nowhere");
/** @deprecated */
type Generic<T> = T[];
/** @deprecated */
declare let first: number, second: number;
declare const pick: number;
switch (pick) {
	case 1:
		/** @deprecated */
		const inCase = 1;
		inCase;
}
for (;;) {
	/** @deprecated */
	const inLoop = 1;
	inLoop;
	break;
}
let g: Generic<number>;
Alias; first; second; g;`;

		expect(deprecated(code)).toEqual(["17: inLoop", "20: Generic"]);
	});
});

describe("a deprecated member", () => {
	it("marks the name a member is read by", () => {
		const code = `class Box {
	/** @deprecated */
	old() {}
	/** @deprecated */
	field = 1;
	/** @deprecated */
	static made = 1;
	/** @deprecated */
	get size() { return 1; }
	kept = 1;
}
const box = new Box();
box.old();
box.old;
box.field;
Box.made;
box.size;
box.kept;`;

		expect(deprecated(code)).toEqual([
			"13: old",
			"14: old",
			"15: field",
			"16: made",
			"17: size",
		]);
	});

	it("marks members of interfaces, type literals, object literals, enums, and namespaces", () => {
		const code = `interface Point {
	/** @deprecated */
	x: number;
	y: number;
}
type Pair = {
	/** @deprecated */
	first: number;
	second: number;
};
const literal = {
	/** @deprecated */
	a: 1,
	b: 2,
};
enum Level {
	/** @deprecated */
	Low,
	High,
}
namespace Space {
	/** @deprecated */
	export const inner = 1;
	export const outer = 2;
}
declare const point: Point;
declare const pair: Pair;
point.x; point.y; pair.first; pair.second; literal.a; literal.b; Level.Low; Level.High; Space.inner; Space.outer;`;

		expect(deprecated(code)).toEqual([
			"28: x",
			"28: first",
			"28: a",
			"28: Low",
			"28: inner",
		]);
	});

	it("reads a member through a reference, a base, and a union", () => {
		const code = `interface Base {
	/** @deprecated */
	old: number;
	kept: number;
}
interface Derived extends Base { more: number }
interface Other {
	/** @deprecated */
	old: string;
}
interface Plain { old: boolean }
declare const derived: Derived;
declare const both: Base | Other;
declare const mixed: Base | Plain;
declare const nested: { inner: Base };
derived.old; derived.kept; both.old; mixed.old; nested.inner.old; nested.inner;`;

		expect(deprecated(code)).toEqual(["16: old", "16: old", "16: old"]);
	});

	it("does not mark a member a subclass declares again without the tag", () => {
		const code = `class Base {
	/** @deprecated */
	run() {}
}
class Derived extends Base {
	run() {}
}
new Base().run();
new Derived().run();`;

		expect(deprecated(code)).toEqual(["8: run"]);
	});

	it("reads private names, optional members, and accessors", () => {
		const code = `class C {
	/** @deprecated */
	constructor(public a: number) {}
	/** @deprecated */
	get size() { return 1; }
	set size(x: number) {}
	/** @deprecated */
	#secret = 1;
	read() { return this.#secret; }
	/** @deprecated */
	"quoted" = 1;
	/** @deprecated */
	[key: string]: unknown;
}
interface K {
	/** @deprecated */
	(): void;
	/** @deprecated */
	opt?: number;
}
declare const k: K;
const c = new C(1);
c.constructor; c.size; c.size = 1; c.quoted; c.anything; c.a;
k(); k.opt; k?.opt;
function f(this: K) { return this.opt; }
const { opt } = k;
f; opt;`;

		// The `new` and the call go through a deprecated signature.
		expect(deprecated(code)).toEqual([
			"9: #secret",
			"22: C",
			"23: size",
			"23: size",
			"23: quoted",
			"24: k",
			"24: opt",
			"24: opt",
			"25: opt",
		]);
	});
});

describe("overloads", () => {
	it("marks a function every signature of which is deprecated, and a call through one that is", () => {
		const code = `/** @deprecated */
function all(a: string): void;
/** @deprecated */
function all(a: number): void;
function all(a: unknown) {}
function some(a: string): void;
/** @deprecated */
function some(a: number): void;
function some(a: unknown) {}
all("a");
all(1);
all;
some("a");
some(1);
some;`;

		// `some` is not deprecated as a name: only its call with a number.
		expect(deprecated(code)).toEqual([
			"10: all",
			"11: all",
			"12: all",
			"14: some",
		]);
	});

	it("marks a method every signature of which is deprecated, across declarations", () => {
		const code = `interface Api {
	/** @deprecated */
	first(): void;
	first(a: number): void;
	/** @deprecated */
	every(): void;
	/** @deprecated */
	every(a: number): void;
	/** @deprecated */
	split(): void;
}
interface Api {
	/** @deprecated */
	split(a: number): void;
	every(a: string): void;
}
class Impl {
	/** @deprecated */
	one(): void;
	one(a: number): void;
	one(a?: number) {}
	/** @deprecated */
	two(): void;
	/** @deprecated */
	two(a: number): void;
	two(a?: number) {}
}
declare const api: Api;
api.first(); api.first(1); api.every(); api.every("a"); api.split(); api.split(1);
new Impl().one(); new Impl().one(1); new Impl().two(); new Impl().two(1);`;

		expect(deprecated(code)).toEqual([
			"29: first",
			"29: every",
			"29: split",
			"29: split",
			"30: one",
			"30: two",
			"30: two",
		]);
	});

	it("marks a call by the signature it goes through", () => {
		const code = `/** @deprecated */
function over(x: string): string;
function over(x: number): number;
function over(x: any): any { return x; }
class Box {
	/** @deprecated */
	take(x: string): void;
	take(x: number): void;
	take(x: any): void {}
	/** @deprecated */
	static make(x: string): Box;
	static make(x: number): Box;
	static make(x: any): Box { return new Box(); }
}
interface Api {
	/** @deprecated */
	(x: string): void;
	(x: number): void;
}
class Made {
	/** @deprecated */
	constructor(x: number) {}
}
declare const api: Api;
declare const box: Box;
declare const either: string | number;
over("a"); over(1); over(either); over;
box.take("a"); box.take(1); box["take"]("a"); box.take;
Box.make("a"); Box.make(1);
api("a"); api(1); api;
new Made(1); Made;
const kept = over;
kept("a"); kept(1);`;

		expect(deprecated(code)).toEqual([
			"27: over",
			"28: take",
			"29: make",
			"30: api",
			"31: Made",
			"33: kept",
		]);
	});
});

describe("where the tag must stand", () => {
	it("reads the last doc comment before the declaration", () => {
		const code = `/** @deprecated */
/** The one that counts. */
function earlier() {}
/** Described. */
/** @deprecated */
function later() {}
/** @deprecated */
// A line comment between.
/* A block comment between. */
function between() {}
/* @deprecated */
function plain() {}
// @deprecated
function line() {}
/** */
function empty() {}
earlier(); later(); between(); plain(); line(); empty();`;

		expect(deprecated(code)).toEqual(["17: later", "17: between"]);
	});

	it("passes over a comment on the line of the token before", () => {
		const code = `class Box { /** @deprecated */ same() {}
	/** @deprecated */ next() {}
	last() {} /** @deprecated */
	after() {}
}
const literal = { /** @deprecated */ a: 1,
	/** @deprecated */ b: 2 };
const box = new Box();
box.same(); box.next(); box.last(); box.after(); literal.a; literal.b;`;

		expect(deprecated(code)).toEqual(["9: next", "9: b"]);
	});

	it("reads the tag anywhere in the comment, as a word of its own", () => {
		const code = `/** Old. @deprecated in the middle */
function middle() {}
/**
 * @param x A value. @deprecated after another tag
 */
function after(x: number) {}
/** @deprecatedly */
function longer() {}
/** mail@deprecated */
function joined() {}
/**
 * Mentions \`@deprecated\` in code.
 */
function quoted() {}
/**@deprecated*/
function tight() {}
/***/
function stars() {}
const text = "/** @deprecated */";
function afterText() {}
middle(); after(1); longer(); joined(); quoted(); tight(); stars(); afterText(); text;`;

		expect(deprecated(code)).toEqual([
			"21: middle",
			"21: after",
			"21: tight",
		]);
	});

	it("passes over a statement that declares several variables", () => {
		const code = `/** @deprecated */
const first = 1, second = 2;
/** @deprecated */
const only = 3;
first; second; only;`;

		expect(deprecated(code)).toEqual(["5: only"]);
	});

	it("reads a comment at the start of the file, after a hashbang", () => {
		const code = `#!/usr/bin/env node
/** @deprecated */
function start() {}
start();`;

		expect(deprecated(code)).toEqual(["4: start"]);
	});

	it("passes over a tag that is not before a declaration", () => {
		const code = `function host(/** @deprecated */ a: number) { return a; }
const x = /** @deprecated */ 1;
function body() {
	return 1; /** @deprecated */
}
/** @deprecated */
x;
host(1); body();
/** @deprecated */`;

		expect(deprecated(code)).toEqual([]);
	});
});

describe("the standard library", () => {
	it("marks what the library deprecates", () => {
		const code = `declare const date: Date;
"text".substr(1);
"text".slice(1);
escape("a");
unescape("a");
encodeURIComponent("a");
date.getYear();
date.getFullYear();`;

		expect(deprecated(code)).toEqual([
			"2: substr",
			"4: escape",
			"5: unescape",
		]);
	});

	it("reads a local declaration before the library's", () => {
		const code = `function escape(text: string) { return text; }
interface Mine { substr(from: number): string }
declare const mine: Mine;
escape("a");
mine.substr(1);`;

		expect(deprecated(code)).toEqual([]);
	});
});

describe("another file's deprecations", () => {
	const EXPORTING = `/** @deprecated */
export function old() {}
export function current() {}
/** @deprecated */
export const value = 1;
/** @deprecated */
export class Legacy {}
export class Box {
	/** @deprecated */
	gone() {}
	kept() {}
}
/** @deprecated */
export default function main() {}
export interface Shape {
	/** @deprecated */
	side: number;
}`;

	it("marks an import of a name the other file deprecates", () => {
		const code = `import main, { old, current, value, Legacy, Box } from "./b";
old();
current();
value;
new Legacy();
main();
new Box().gone();
new Box().kept();`;
		const imports = { "./b": typesOf(EXPORTING).types };

		expect(deprecated(code, imports)).toEqual([
			"2: old",
			"4: value",
			"5: Legacy",
			"6: main",
			"7: gone",
		]);
	});

	it("says nothing of an import with no buffer for its file", () => {
		const code = `import { old } from "./b";
old();`;

		expect(deprecated(code)).toEqual([]);
		expect(deprecated(code, {})).toEqual([]);
	});

	it("keeps the mark on a name exported again", () => {
		const middle = `import { old, current } from "./b";
export { old, current };
export { value as renamed } from "./b";`;
		const exporting = typesOf(EXPORTING).types;
		const through = typesOf(middle, { "./b": exporting }).types;
		const code = `import { old, current } from "./m";
old();
current();`;

		expect(deprecated(code, { "./m": through })).toEqual(["2: old"]);
		expect(
			treeOf(middle, { "./b": exporting })
				.exports.filter(entry => entry.deprecated)
				.map(entry => entry.name),
		).toEqual(["old", "renamed"]);
	});

	it("lists a script's deprecated globals as its exports", () => {
		const tree = treeOf(`/** @deprecated */
function old() {}
function current() {}`);

		expect(
			tree.exports.map(entry => [entry.name, entry.deprecated]),
		).toEqual([
			["old", true],
			["current", false],
		]);
	});
});

describe("the recorded uses", () => {
	const code = `class Box {
	/** @deprecated */
	old() {}
	kept() {}
}
/** @deprecated */
function gone() {}
new Box().old();
gone();`;

	it("answers for a node index and for a node of the tree", () => {
		const { parsed, types } = typesOf(code);
		const queries = new Types(types, parsed);
		const reader = new TypesBufferReader(types);

		expect(reader.deprecatedCount).toBe(2);
		expect(treeOf(code).deprecated.map(node => node.type)).toEqual([
			"Identifier",
			"Identifier",
		]);

		for (let i = 0; i < reader.deprecatedCount; i++) {
			expect(reader.isDeprecated(reader.deprecatedAt(i))).toBe(true);
		}

		expect(reader.isDeprecated(0)).toBe(false);
		expect(reader.isDeprecated(reader.deprecatedAt(0) + 4)).toBe(false);
		expect(reader.isDeprecated(reader.deprecatedAt(1) + 4)).toBe(false);
		expect(() => reader.deprecatedAt(2)).toThrow(RangeError);
		expect(() => reader.deprecatedAt(-1)).toThrow(RangeError);
		expect(queries.isDeprecated(0)).toBe(false);
	});

	it("marks the member in the type tree", () => {
		const marked = treeOf(code)
			.types.flatMap(type => type.members)
			.filter(member => member.flags.includes("deprecated"))
			.map(member => member.name);

		expect(marked).toEqual(["old"]);
	});

	it("answers false for a node of another kind at the same place", () => {
		const { parsed, types } = typesOf(code);
		const queries = new Types(types, parsed);
		const at = code.lastIndexOf("gone");

		expect(
			queries.isDeprecated({
				type: "Identifier",
				start: at,
				end: at + 4,
			} as never),
		).toBe(true);
		expect(
			queries.isDeprecated({ type: "Identifier", start: at } as never),
		).toBe(true);
		expect(
			queries.isDeprecated({
				type: "CallExpression",
				start: at,
				end: at + 6,
			} as never),
		).toBe(false);
		expect(
			queries.isDeprecated({
				type: "Identifier",
				start: at,
				end: at + 3,
			} as never),
		).toBe(false);
	});

	it("records nothing in a file with no tag", () => {
		const { types } = typesOf(`function current() {}
current();
[1].length;`);

		expect(new TypesBufferReader(types).deprecatedCount).toBe(0);
	});

	it("says nothing of the library when the library is not read", () => {
		const parsed = parse(`"text".substr(1); escape("a");`, {
			source: true,
		});
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
			{ lib: false },
		);

		expect(new TypesBufferReader(types).deprecatedCount).toBe(0);
	});
});
