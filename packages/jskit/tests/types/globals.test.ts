/**
 * @fileoverview Globals: what the walk reads from the type buffer of a
 * script the program can see, when `inferTypes()` is handed one. A script
 * is a file with no `import` and no `export`; every name it declares at
 * its top level is a global of the whole program.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	toTypeTree,
	Types,
	EXF_MODULE,
	EX_FLAGS,
	EX_NAME,
	TYPES_F_MODULE,
	TYPES_H_FLAGS,
	TypesBufferReader,
	typeExportsOf,
	type InferTypesOptions,
} from "../../src/index.js";

/** A script: every name here is a global. */
const AMBIENT = `interface Shape { area(): number; name: string }
interface Wide extends Shape { extra: boolean }
interface GBox<T> { value: T; get(): T }
declare class Point { x: number; y: number; static origin: Point; dist(other: Point): number }
declare class Late extends Point { late: string }
declare const config: { debug: boolean; level: number };
declare function load(path: string): Promise<string>;
type Id = string | number;
type Many<T> = T[];
declare enum Color { Red, Green }
declare namespace NS { interface Inner { v: string } class Hidden { h: number } const k: number; const made: Hidden }
declare const hid: NS.Hidden;
interface Outer extends NS.Inner { o: 1 }
declare const mine: number;
/** @deprecated */ declare const old: string;`;

/** A program that names them. */
const USING = `declare const shape: Shape; declare const wide: Wide; declare const box: GBox<string>;
declare const id: Id; declare const many: Many<string>; declare const color: Color;
declare const inner: NS.Inner; declare const far: NS.Hidden;
class Mine extends Point { z = 1; }
interface Deep extends Wide { deep: 1 }
declare const deep: Deep;
shape; shape.area(); shape.name; wide.extra; wide.name; box.value; box.get();
id; many; color; Color.Red; inner.v; far.h; NS.k; NS.made.h; hid.h;
config; config.debug; config.level; load("x");
new Point(); new Point().x; Point.origin; Point.origin.dist(new Point());
new Mine().z; new Mine().x; new Late().late; new Late().y; deep.deep; deep.extra; deep.name;
declare const outer: Outer; outer.o; outer.v;
nothing; nothing.x; old;`;

describe("an interface of the library's a script adds to", () => {
	it("is not known to be an object", () => {
		const code = `declare const d: Date; declare const r: RegExp; d; r;`;
		const parsed = parse(code, { source: true });
		const globals = [typesOf(`interface Date { (): void }`)];
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
			{ globals },
		);
		const queries = new Types(types, parsed, { globals });
		const [d, r] = toAST(parsed)
			.body.filter(statement => statement.type === "ExpressionStatement")
			.map(statement => statement.expression as never);

		// The library's record is not the whole of `Date` here.
		expect(queries.isTypeOf(d, "object")).toBe(false);
		expect(queries.isTypeOf(d, "function")).toBe(false);
		expect(queries.isTypeOf(r, "object")).toBe(true);
	});
});

/**
 * Infers the types of one program.
 * @param code The source text.
 * @param options How the types are inferred.
 * @returns The type buffer.
 */
function typesOf(code: string, options: InferTypesOptions = {}): ArrayBuffer {
	const parsed = parse(code, { source: true });

	return inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
}

/**
 * The type of every expression statement in a program, in source order.
 * @param code The source text.
 * @param options How the types are inferred.
 * @returns One entry for each statement: its own text, without its
 *      semicolon, then what `typeToString()` answers for the expression.
 */
function statements(code: string, options: InferTypesOptions = {}): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
	const queries = new Types(types, parsed);
	const found: string[] = [];

	(function visit(value: unknown): void {
		if (value === null || typeof value !== "object") {
			return;
		}

		if (Array.isArray(value)) {
			value.forEach(visit);
			return;
		}

		const node = value as {
			type?: string;
			expression?: { start: number; end: number };
		};

		if (node.type === "ExpressionStatement" && node.expression) {
			const text = code.slice(node.expression.start, node.expression.end);

			found.push(
				`${text} => ${queries.typeToString(node.expression as never)}`,
			);
		}

		for (const key of Object.keys(node)) {
			visit((node as Record<string, unknown>)[key]);
		}
	})(toAST(parsed));

	return found;
}

/**
 * The names a program uses that are marked deprecated, in source order.
 * @param code The source text.
 * @param options How the types are inferred.
 * @returns The name of each identifier `isDeprecated()` answers for.
 */
function deprecatedUses(
	code: string,
	options: InferTypesOptions = {},
): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
	const queries = new Types(types, parsed);
	const found: string[] = [];

	(function visit(value: unknown): void {
		if (value === null || typeof value !== "object") {
			return;
		}

		if (Array.isArray(value)) {
			value.forEach(visit);
			return;
		}

		const node = value as { type?: string; name?: string };

		if (node.type === "Identifier" && queries.isDeprecated(node as never)) {
			found.push(String(node.name));
		}

		for (const key of Object.keys(node)) {
			visit((node as Record<string, unknown>)[key]);
		}
	})(toAST(parsed));

	return found;
}

describe("a global a script declares, when its buffer is given", () => {
	it("is what the script says of it", () => {
		expect(statements(USING, { globals: [typesOf(AMBIENT)] })).toEqual([
			"shape => Shape",
			"shape.area() => number",
			"shape.name => string",
			"wide.extra => boolean",
			"wide.name => string",
			"box.value => string",
			"box.get() => string",
			"id => string | number",
			"many => string[]",
			"color => Color",
			"Color.Red => Color.Red",
			"inner.v => string",
			"far.h => number",
			"NS.k => number",
			"NS.made.h => number",
			"hid.h => number",
			"config => { debug: boolean; level: number }",
			"config.debug => boolean",
			"config.level => number",
			'load("x") => Promise<string>',
			"new Point() => Point",
			"new Point().x => number",
			"Point.origin => Point",
			"Point.origin.dist(new Point()) => number",
			"new Mine().z => number",
			"new Mine().x => number",
			"new Late().late => string",
			"new Late().y => number",
			"deep.deep => 1",
			"deep.extra => boolean",
			"deep.name => string",
			"outer.o => 1",
			"outer.v => string",
			"nothing => unknown",
			"nothing.x => unknown",
			"old => string",
		]);
	});

	it("is not known without the buffer", () => {
		const found = statements(USING);

		expect(found).toContain("shape.name => unknown");
		expect(found).toContain("config => unknown");
		expect(found).toContain("new Point().x => unknown");
		expect(found).toContain("id => Id");
		expect(found).toContain("new Mine().z => number");
	});

	it("is read by a script and by a module alike", () => {
		const globals = [typesOf(AMBIENT)];

		expect(
			statements(`export {}; config.level; new Point().y;`, { globals }),
		).toEqual(["config.level => number", "new Point().y => number"]);
		expect(statements(`config.level;`, { globals })).toEqual([
			"config.level => number",
		]);
	});

	it("is followed by a reader that is not given the script", () => {
		const code = `declare const wide: Wide; declare const box: GBox<string>; declare const far: NS.Hidden;
class Mine extends Point { z = 1; }
wide; box; far; new Mine(); nothing;`;
		const parsed = parse(code, { source: true });
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
			{ globals: [typesOf(AMBIENT)] },
		);
		const queries = new Types(types, parsed);
		const [wide, box, far, mine, nothing] = toAST(parsed)
			.body.filter(statement => statement.type === "ExpressionStatement")
			.map(statement => statement.expression as never);

		/*
		 * The walk copied what the name declares into the file's own
		 * buffer, and the queries follow the name to the copy.
		 */
		expect(queries.typeToString(wide)).toBe("Wide");
		expect(queries.getPropertyNames(wide)).toEqual([
			"extra",
			"area",
			"name",
		]);
		expect(queries.isTypeOf(wide, "object")).toBe(true);
		expect(
			queries
				.getBaseTypeIds(wide)
				?.map(base => queries.typeToStringById(base)),
		).toEqual(["Shape"]);

		// With the type arguments the name is written with.
		expect(queries.getPropertyNames(box)).toEqual(["value", "get"]);
		expect(
			queries
				.getTypeArgumentIds(box)
				?.map(argument => queries.typeToStringById(argument)),
		).toEqual(["string"]);
		expect(
			queries.typeToStringById(queries.getPropertyTypeId(box, "value")),
		).toBe("string");

		// A class the script declares inside a namespace, and a base.
		expect(queries.getPropertyNames(far)).toEqual(["h"]);
		expect(queries.getPropertyNames(mine)).toEqual(["z", "x", "y", "dist"]);

		// A name no script declares still leads nowhere.
		expect(queries.getPropertyNames(nothing)).toBeNull();
	});
});

describe("which name a global is read for", () => {
	const globals = [typesOf(AMBIENT)];

	it("is never one the file declares itself", () => {
		expect(
			statements(
				`const config = "local"; interface Shape { own: 1 } declare const shape: Shape; config; shape.own; shape.name;`,
				{ globals },
			),
		).toEqual([
			'config => "local"',
			"shape.own => 1",
			"shape.name => unknown",
		]);
	});

	it("is never one the standard library declares", () => {
		const shadowing = typesOf(
			`declare const Math: { mine: string }; interface Map<K, V> { mine: K } declare const fresh: 1;`,
			{ lib: false },
		);

		expect(
			statements(
				`declare const map: Map<string, number>; Math.PI; map.size; fresh;`,
				{ globals: [shadowing] },
			),
		).toEqual(["Math.PI => number", "map.size => number", "fresh => 1"]);
	});

	it("is read where the standard library is not", () => {
		expect(
			statements(`config.debug; new Point().x; Math;`, {
				globals,
				lib: false,
			}),
		).toEqual([
			"config.debug => boolean",
			"new Point().x => number",
			"Math => unknown",
		]);
	});

	it("is not one a module exports, whatever globals it declares", () => {
		const module = typesOf(
			`export interface Shape { nope: 1 } export const config = 1; export class Point { p = 1; }`,
		);

		expect(
			statements(
				`declare const shape: Shape; shape.nope; config; new Point().p;`,
				{ globals: [module] },
			),
		).toEqual([
			"shape.nope => unknown",
			"config => unknown",
			"new Point().p => unknown",
		]);
	});

	it("is an alias applied to the type arguments it is written with", () => {
		const aliases = typesOf(
			`type Pair<A, B = A> = { first: A; second: B }; type Maybe<T> = T | undefined; interface Rec<T> { r: T }`,
		);

		expect(
			statements(
				`declare const many: Many<string>; declare const bare: Many; declare const pair: Pair<number>;
declare const maybe: Maybe<Rec<string>>; declare const wrong: Id<string>; declare const none: Nothing<string>;
many; bare; pair; pair.second; maybe; maybe?.r; wrong; none;`,
				{ globals: [globals[0], aliases] },
			),
		).toEqual([
			"many => string[]",
			"bare => Many",
			"pair => { first: number; second: number }",
			"pair.second => number",
			"maybe => Rec<string> | undefined",
			"maybe?.r => string | undefined",
			"wrong => Id<string>",
			"none => Nothing<string>",
		]);
	});
});

describe("a global several scripts declare", () => {
	const first = typesOf(`interface Merged { a: string; shared(): number }
interface Wide2 extends Merged { w: boolean }
declare class Klass { k: number; static make(): Klass }
interface Split { s: string }
interface Over { m(a: string): string; p: 1 }
interface GenM<T> { g: T }
interface BaseA { fromA: 1; both: 1; same: string }
interface Deriv extends BaseA { own: 1 }
declare function twice(a: string): string;
declare namespace Spread { const one: 1 }
interface Keyed { named: 1 } interface Indexed { [key: string]: number; i: 1 }
interface Called { (): 1 } interface Short { [Symbol.iterator]: 1 }
declare enum Color { Red } type Alias = 1; declare var again: 1;
declare namespace NS { interface Merged { inner: 1 } const made: Merged }`);
	const second = typesOf(`interface Merged { b: number }
interface Klass { extra: string }
declare const Split: { create(): Split };
interface Over { m(a: number): number; q: 2 }
interface GenM<T> { h: T }
interface BaseB { fromB: 2; both: 2; same: string }
interface Deriv extends BaseB { other: 2 }
declare function twice(a: number): number;
declare namespace Spread { const two: 2 }
interface Keyed { [key: string]: number } interface Indexed { [key: number]: 1; j: 2 }
interface Called { (): 2; c: 1 } interface Short { s: 1 }
interface Color { c: 1 } interface Alias { a: 1 } declare var again: 1;`);
	const globals = [first, second];

	/**
	 * What the queries say of each expression statement of a program.
	 * @param code The source text.
	 * @param given The globals' buffers.
	 * @returns One entry for each statement: the names of its type's
	 *      properties, `null` where they are not known.
	 */
	function names(code: string, given: ArrayBuffer[]): (string[] | null)[] {
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				globals: given,
			}),
			parsed,
		);

		return toAST(parsed)
			.body.filter(statement => statement.type === "ExpressionStatement")
			.map(statement =>
				queries.getPropertyNames(statement.expression as never),
			);
	}

	it("has the members of every declaration of an interface", () => {
		const code = `declare const merged: Merged; declare const wide: Wide2;
merged; merged.a; merged.b; merged.shared(); merged.none; wide.w; wide.a; wide.b;`;
		const expected = [
			"merged => Merged",
			"merged.a => string",
			"merged.b => number",
			"merged.shared() => number",
			"merged.none => unknown",
			"wide.w => boolean",
			"wide.a => string",
			"wide.b => number",
		];

		expect(statements(code, { globals })).toEqual(expected);

		// Whichever script is given first.
		expect(statements(code, { globals: [second, first] })).toEqual(
			expected,
		);
	});

	it("has the members an interface adds to a class", () => {
		expect(
			statements(
				`class Mine extends Klass { z = 1; }
new Klass(); new Klass().k; new Klass().extra; Klass.make().extra; new Mine().extra; new Mine().k;`,
				{ globals: [second, first] },
			),
		).toEqual([
			"new Klass() => Klass",
			"new Klass().k => number",
			"new Klass().extra => string",
			"Klass.make().extra => string",
			"new Mine().extra => string",
			"new Mine().k => number",
		]);
	});

	it("is a value by one script and a type by another", () => {
		expect(
			statements(
				`declare const split: Split; split.s; Split; Split.create(); Split.create().s; export default Split;`,
				{ globals },
			),
		).toEqual([
			"split.s => string",
			"Split => { create: () => Split }",
			"Split.create() => Split",
			"Split.create().s => string",
		]);
	});

	it("inherits what the bases of each declaration have", () => {
		expect(
			statements(
				`declare const deriv: Deriv;
deriv.own; deriv.other; deriv.fromA; deriv.fromB; deriv.same; deriv.both;`,
				{ globals },
			),
		).toEqual([
			"deriv.own => 1",
			"deriv.other => 2",
			"deriv.fromA => 1",
			"deriv.fromB => 2",
			// Two bases with the member agree on its type, or it is not read.
			"deriv.same => string",
			"deriv.both => unknown",
		]);
	});

	it("is copied whole for the queries, where the declarations add up", () => {
		expect(
			names(
				`declare const merged: Merged; declare const wide: Wide2; declare const deriv: Deriv; declare const keyed: Keyed;
class Mine extends Klass { z = 1; }
merged; wide; deriv; keyed; new Klass(); new Mine(); NS.made;`,
				globals,
			),
		).toEqual([
			["a", "shared", "b"],
			["w", "a", "shared", "b"],
			["own", "other", "fromA", "both", "same", "fromB"],
			["named"],
			["k", "extra"],
			["z", "k", "extra"],
			// A type inside a namespace is no part of the global it is named as.
			["inner"],
		]);
	});

	it("is not listed where two declarations say something of one member", () => {
		const code = `declare const over: Over; declare const indexed: Indexed; declare const called: Called; declare const short: Short;
over; over.m; over.p; over.q; indexed; indexed.i; indexed.j; called; called.c; short; short.s;`;

		// A member one declaration has is read all the same.
		expect(statements(code, { globals })).toEqual([
			"over => Over",
			// A method two of them have has the signatures of both.
			"over.m => { (string): string; (number): number; }",
			"over.p => 1",
			"over.q => 2",
			"indexed => Indexed",
			"indexed.i => 1",
			"indexed.j => 2",
			"called => Called",
			"called.c => 1",
			"short => Short",
			"short.s => 1",
		]);
		expect(names(code, globals)).toEqual([
			null,
			null,
			expect.any(Array),
			expect.any(Array),
			// An index signature for a string and one for a number are two.
			["i", "j"],
			expect.any(Array),
			expect.any(Array),
			null,
			expect.any(Array),
			// A member under a well-known symbol is on a list of its own.
			["s", "[Symbol.iterator]"],
			expect.any(Array),
		]);
	});

	it("is not read where the declarations make something else", () => {
		expect(
			statements(
				`declare const gen: GenM<string>; declare const color: Color; declare const alias: Alias;
gen; gen.g; gen.h; twice; twice("a"); Spread; Spread.one; color; alias; again;`,
				{ globals },
			),
		).toEqual([
			// Type parameters are no bar: each takes as many.
			"gen => GenM<string>",
			"gen.g => string",
			"gen.h => string",
			// A function two scripts declare has the signatures of both.
			"twice => { (string): string; (number): number; }",
			'twice("a") => string',
			"Spread => unknown",
			"Spread.one => unknown",
			"color => Color",
			"alias => Alias",
			"again => unknown",
		]);
	});

	it("is one type to a file that imports it from another", () => {
		const exporting = `export function make(): Merged { return null!; } export function wider(): Wide2 { return null!; }`;
		const importing = `import { make, wider } from "./a"; make().b; make().a; wider().b; wider().w;`;
		const imports = { "./a": typesOf(exporting, { globals }) };

		// The importing file is given the same scripts.
		expect(statements(importing, { imports, globals })).toEqual([
			"make().b => number",
			"make().a => string",
			"wider().b => number",
			"wider().w => boolean",
		]);
	});
});

describe("what a script adds to the standard library", () => {
	const adding = typesOf(
		'interface Array<T> { added: T; last(): T | undefined; concat(x: 1): 1; twice: 1 }\ninterface ReadonlyArray<T> { r: T }\ninterface String { shout(): string }\ninterface Number { n: 5 }\ninterface Math { extra: 2 }\ninterface JSON { more: 3 }\ninterface Map<K, V> { first: V; pair(): [K, V] }\ninterface Promise<T> { done: T }\ninterface TypeError { name: "TypeError"; code: 1 }\ninterface Set<Item> { renamed: Item }\ninterface RegExp {\n/** @deprecated */ old: 1 }',
	);
	const module = typesOf(
		"export {};\ndeclare global { interface Array<T> { twice: 2; viaModule: T[] } interface Date { stamp(): number } }",
	);
	const using =
		'declare const a: Array<number>; declare const s: string; declare const ro: readonly string[];\ndeclare const p: Promise<string>; declare const e: TypeError; declare const set: Set<number>;\nclass List extends Array<string> {}\na.added; [1].added; a.last(); ro.r; "x".shout(); s.shout(); (1).n; Math.extra; JSON.more;\nnew Map<string, number>().first; new Map<string, number>().pair(); p.done; new List().added;\ne.name; e.code; e.message; a.viaModule; new Date().stamp();\na.length; a.includes; s.length; Math.PI;\na.concat; a.twice; set.renamed; /x/.old;';

	it("is a member of the library's interface, for its type arguments", () => {
		expect(statements(using, { globals: [adding, module] })).toEqual([
			"a.added => number",
			"[1].added => number",
			"a.last() => number | undefined",
			"ro.r => string",
			'"x".shout() => string',
			"s.shout() => string",
			"(1).n => 5",
			"Math.extra => 2",
			"JSON.more => 3",
			"new Map<string, number>().first => number",
			"new Map<string, number>().pair() => [string, number]",
			"p.done => string",
			"new List().added => string",
			'e.name => "TypeError"',
			"e.code => 1",
			"e.message => string",
			"a.viaModule => number[]",
			"new Date().stamp() => number",
			"a.length => number",
			"a.includes => (number, number | undefined) => boolean",
			"s.length => number",
			"Math.PI => number",
			"a.concat => { (ConcatArray<number>[]): number[]; ((number | ConcatArray<number>)[]): number[]; (1): 1; }",
			"a.twice => unknown",
			"set.renamed => unknown",
			"/x/.old => 1",
		]);
	});

	it("is not read without the script", () => {
		expect(
			statements(`declare const a: Array<number>; a.added; a.length;`),
		).toEqual(["a.added => unknown", "a.length => number"]);
	});

	it("is not read where the library is not", () => {
		expect(
			statements(`declare const a: Array<number>; a.added; Math.extra;`, {
				globals: [adding],
				lib: false,
			}),
		).toEqual(["a.added => unknown", "Math.extra => unknown"]);
	});

	it("is deprecated where the script says so", () => {
		expect(
			deprecatedUses(`/x/.old; /x/.source; [1].added;`, {
				globals: [adding],
			}),
		).toEqual(["old"]);
	});

	/**
	 * The names `getPropertyNames()` lists for each expression statement.
	 * @param code The source text.
	 * @param globals The buffers given as globals, to both.
	 * @param told Whether the queries are given them too.
	 * @returns The names past the library's own, or `null`.
	 */
	function listed(
		code: string,
		globals: ArrayBuffer[],
		told = true,
	): (string[] | null)[] {
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				globals,
			}),
			parsed,
			told ? { globals } : {},
		);
		const plain = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const found: (string[] | null)[] = [];

		for (const statement of toAST(parsed).body) {
			if (statement.type === "ExpressionStatement") {
				const names = queries.getPropertyNames(statement.expression);
				const known =
					plain.getPropertyNames(statement.expression) ?? [];

				found.push(
					names === null
						? null
						: names.filter(name => !known.includes(name)),
				);
			}
		}

		return found;
	}

	it("is listed among the interface's properties, given the script", () => {
		const using = `declare const a: Array<number>; declare const e: TypeError; declare const d: Date;
declare const m: Map<string, number>; declare const set: Set<number>; declare const r: RegExp;
a; e; d; m; r; (1); "x"; set; Math;`;

		expect(listed(using, [adding, module])).toEqual([
			["added", "last", "twice", "viaModule"],
			["code"],
			["stamp"],
			["first", "pair"],
			["old"],
			// A primitive's members are not listed where a script adds any.
			null,
			null,
			// Other type parameters are another interface's.
			null,
			["extra"],
		]);
		expect(listed(using, [adding, module], false)).toEqual([
			[],
			[],
			[],
			[],
			[],
			[],
			[],
			[],
			[],
		]);
	});

	it("is listed before what a base of the interface has", () => {
		const parsed = parse(`declare const e: TypeError; e;`, {
			source: true,
		});
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				globals: [adding],
			}),
			parsed,
			{ globals: [adding] },
		);
		const statement = toAST(parsed).body[1];

		expect(
			statement.type === "ExpressionStatement"
				? queries.getPropertyNames(statement.expression)
				: null,
		).toEqual(["name", "code", "message", "stack", "cause"]);
	});

	it("is not listed where it is no plain member", () => {
		const indexed = typesOf(
			"interface Date { [key: string]: unknown }\ninterface RegExp extends Date { x: 1 }\ninterface Object { everywhere: 1 }",
		);

		expect(
			listed(
				`declare const d: Date; declare const r: RegExp; declare const u: { a: 1 } | { a: 2 }; d; r; u;`,
				[indexed],
			),
		).toEqual([null, null, null]);
	});
});

describe("what a module adds to a global another file declares", () => {
	const script = typesOf(
		"interface Settings { theirs: 2; both: 1 }\ninterface GBox<T> { value: T }\ninterface Other<U> { o: U }\ninterface One { a: 1 }",
	);
	const second = typesOf("interface One { b: 2 }");
	const code =
		"export {};\ndeclare global {\n\tinterface Settings { mine: 1; both: 2;\n/** @deprecated */ gone: 3 }\n\tinterface GBox<T> { extra: T[]; pair(): [T, T] }\n\tinterface Other<T> { renamed: T }\n\tinterface Array<T> { mine: T; concat(x: 1): 1 }\n\tinterface Promise<T> { done: T }\n\tinterface One { c: 3 }\n\tinterface Alone { x: 1 }\n}\ndeclare const settings: Settings; declare const box: GBox<string>; declare const other: Other<number>;\ndeclare const a: Array<string>; declare const p: Promise<number>; declare const one: One; declare const alone: Alone;\nsettings.mine; settings.theirs; settings.both; settings.gone; box.extra; box.pair(); box.value; other.renamed; other.o;\na.mine; [1].mine; a.length; a.concat; p.done; one.a; one.b; one.c; alone.x;";

	it("is read in the module, beside what the others declare", () => {
		expect(statements(code, { globals: [script, second] })).toEqual([
			"settings.mine => 1",
			"settings.theirs => 2",
			// A property both declare is the script's, the first written.
			"settings.both => 1",
			"settings.gone => 3",
			"box.extra => string[]",
			"box.pair() => [string, string]",
			"box.value => string",
			// Other type parameters are no declaration of the same interface.
			"other.renamed => unknown",
			"other.o => number",
			// The standard library's interfaces are added to the same way.
			"a.mine => string",
			"[1].mine => number",
			"a.length => number",
			"a.concat => unknown",
			"p.done => number",
			// Two scripts and the module make one interface.
			"one.a => 1",
			"one.b => 2",
			"one.c => 3",
			"alone.x => 1",
		]);
	});

	it("is deprecated where the module says so", () => {
		expect(deprecatedUses(code, { globals: [script] })).toEqual(["gone"]);
	});

	it("is the module's alone where no other file is given", () => {
		expect(
			statements(code, { lib: false }).filter(
				text => !text.endsWith("unknown"),
			),
		).toEqual([
			"settings.mine => 1",
			"settings.both => 2",
			"settings.gone => 3",
			"box.extra => string[]",
			"box.pair() => [string, string]",
			"other.renamed => number",
			// A name of the library's is not the file's, whoever reads it.
			"a.length => number",
			"one.c => 3",
			"alone.x => 1",
		]);
	});
});

describe("a function several scripts declare", () => {
	const one = typesOf(
		'declare function f(a: string): string;\ndeclare function g(a: string): 1;\ndeclare function g(a: boolean): 2;\ndeclare function h(): void; declare const k: number;\ndeclare function v(a: string): string;\ndeclare function wide(a: string | number): "first";\ndeclare function lit(a: "x"): 1;\ninterface I { m(a: string): 1; n(a: string | number): "one"; p: 1; q(a: "k"): 1 }\ninterface G<T> { m(a: T): T }\ninterface Array<T> { concat(x: boolean): "mine"; indexOf(x: string, y: string, z: string): "three" }\ndeclare class K { m(a: string): 1 }',
	);
	const two = typesOf(
		'declare function f(a: number): number;\ndeclare function g(a: number): 3;\ninterface h { x: 1 }\ndeclare function k(): void;\ndeclare namespace v { const x: 1 }\ndeclare function wide(a: number): "second";\ndeclare function lit(a: string): 2;\ninterface I { m(a: number): 2; n(a: number): "two"; p: 2; q(a: string): 2 }\ninterface G<T> { m(a: T, b: T): T[] }\ninterface K { m(a: number): 2 }',
	);
	const using =
		'f(1); f("a"); f; g(1); g(true); g("s"); h(); k; v("a"); f(null as any); wide(1); wide("s"); lit("x"); lit;\ndeclare const i: I; i.m(1); i.m("s"); i.n(1); i.n("s"); i.p; i.q("k");\ndeclare const gg: G<string>; gg.m("a"); gg.m("a", "b"); [1].concat(true); [1].concat; [1].indexOf("a", "b", "c"); [1].indexOf(1);\nnew K().m(1);';

	it("has the signatures of each, a later script's tried first", () => {
		expect(statements(using, { globals: [one, two] })).toEqual([
			"f(1) => number",
			'f("a") => string',
			"f => { (string): string; (number): number; }",
			"g(1) => 3",
			"g(true) => 2",
			'g("s") => 1',
			// A function beside an interface is the one buffer's.
			"h() => void",
			// A function and a constant are no one thing.
			"k => unknown",
			// Neither are a function and a namespace.
			'v("a") => unknown',
			// An argument that fits two signatures picks neither.
			"f(null as any) => unknown",
			// The later declaration's signature is tried first.
			'wide(1) => "second"',
			'wide("s") => "first"',
			// One with a literal parameter is tried before any, by its text.
			'lit("x") => 1',
			'lit => { ("x"): 1; (string): 2; }',
			// A method two declarations of an interface have is overloaded.
			"i.m(1) => 2",
			'i.m("s") => 1',
			'i.n(1) => "two"',
			'i.n("s") => "one"',
			// A property two of them have is not.
			"i.p => unknown",
			'i.q("k") => 1',
			'gg.m("a") => string',
			'gg.m("a", "b") => string[]',
			// So is a method a script adds to one the library declares.
			'[1].concat(true) => "mine"',
			'[1].concat => { (ConcatArray<number>[]): number[]; ((number | ConcatArray<number>)[]): number[]; (boolean): "mine"; }',
			'[1].indexOf("a", "b", "c") => "three"',
			"[1].indexOf(1) => number",
			// A class's method and an interface's are not read as one.
			"new K().m(1) => unknown",
		]);
	});

	it("tries them the other way about where the scripts are", () => {
		const found = statements(using, { globals: [two, one] });

		expect(found.slice(0, 3)).toEqual([
			"f(1) => number",
			'f("a") => string',
			"f => { (number): number; (string): string; }",
		]);
		expect(found.slice(10, 12)).toEqual([
			'wide(1) => "first"',
			'wide("s") => "first"',
		]);
		expect(found.slice(16, 18)).toEqual([
			'i.n(1) => "one"',
			'i.n("s") => "one"',
		]);
	});

	it("is the one script's where one alone is given", () => {
		expect(
			statements(`f(1); f; wide(1); [1].concat(true);`, {
				globals: [two],
			}),
		).toEqual([
			"f(1) => number",
			"f => (number) => number",
			'wide(1) => "second"',
			"[1].concat(true) => number[]",
		]);
	});
});

describe("a generic global several scripts declare", () => {
	const one = typesOf(
		"interface Base<B> { base: B }\ninterface Box<T> extends Base<T> { value: T; own: string }\ninterface Pair<A, B> { first: A }\ndeclare class Kls<T> { k: T; constructor(k: T); }\ninterface Diff<T> { a: T }\ninterface Defaulted<T = string> { d: T }\ninterface Twice<T> { one: T } interface Twice<T> { two: T }\ninterface Odd<T> { o1: T } interface Odd<O> { o2: O }\ninterface Renamed<T> { r1: T }\ninterface Plain { p: 1 }",
	);
	const two = typesOf(
		"interface Box<T> { extra: T | null; list: T[] }\ninterface Pair<A, B> { second: B; swap(): Pair<B, A> }\ninterface Kls<T> extends Iterable<T> { added: T[] }\ninterface Diff<T, U> { b: U }\ninterface Renamed<R> { r2: R }\ninterface Defaulted<T = string> { e: T }\ninterface Twice<T> { three: T }\ninterface Odd<T> { o3: T }\ninterface Plain<T> { q: T }",
	);
	const using =
		'declare const b: Box<number>; declare const p: Pair<string, boolean>; declare const d: Diff<number>;\ndeclare const def: Defaulted; declare const tw: Twice<1>; declare const plain: Plain; declare let bare: Box; declare const odd: Odd<1>; declare const re: Renamed<1>;\nclass Mine extends Kls<number> { z = 1 }\nfunction through<T>(x: Box<T>) { return x.extra; }\nb.value; b.extra; b.list; b.own; b.base; p.first; p.second; p.swap(); p.swap().second;\nnew Kls<string>("a").k; new Kls<string>("a").added; new Mine(1).added; new Mine(1).k;\ndef.d; def.e; tw.one; tw.two; tw.three; through(b);\nd.a; d.b; plain.p; plain.q; bare.value; odd.o1; odd.o3; re.r1; re.r2;\nb; p; new Mine(1); tw;\nexport function boxed(): Box<string> { return null!; }\nexport { Mine };';
	const expected = [
		"b.value => number",
		// Each buffer has a `T` of its own, and they are one parameter.
		"b.extra => number | null",
		"b.list => number[]",
		"b.own => string",
		"b.base => number",
		"p.first => string",
		"p.second => boolean",
		"p.swap() => Pair<boolean, string>",
		"p.swap().second => string",
		'new Kls<string>("a").k => string',
		'new Kls<string>("a").added => string[]',
		"new Mine(1).added => number[]",
		"new Mine(1).k => number",
		// A default is the first declaration's.
		"def.d => string",
		"def.e => string",
		// Two declarations in one script, and one in another.
		"tw.one => 1",
		"tw.two => 1",
		"tw.three => 1",
		"through(b) => number | null",
		// Declarations with other type parameters are not one type.
		"d.a => unknown",
		"d.b => unknown",
		"plain.p => unknown",
		"plain.q => unknown",
		"bare.value => unknown",
		"odd.o1 => unknown",
		"odd.o3 => unknown",
		"re.r1 => unknown",
		"re.r2 => unknown",
		"b => Box<number>",
		"p => Pair<string, boolean>",
		"new Mine(1) => Mine",
		"tw => Twice<1>",
	];

	it("has every declaration's members, for the type arguments given", () => {
		expect(statements(using, { globals: [one, two] })).toEqual(expected);
	});

	it("is the same whichever script comes first", () => {
		expect(statements(using, { globals: [two, one] })).toEqual(expected);
	});

	it("is copied with the first declaration's type parameters", () => {
		const parsed = parse(using, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				globals: [one, two],
			}),
			parsed,
		);
		const listed = toAST(parsed)
			.body.filter(statement => statement.type === "ExpressionStatement")
			.slice(-4)
			.map(statement =>
				queries.getPropertyNames(statement.expression as never),
			);

		expect(listed).toEqual([
			// A base written with type arguments is kept as the name.
			["value", "own", "extra", "list", "base"],
			["first", "second", "swap"],
			["z", "k", "added", "[Symbol.iterator]"],
			["one", "two", "three"],
		]);
	});

	it("is one type to a file that imports it from another", () => {
		const globals = [one, two];
		const imports = { "./a": typesOf(using, { globals }) };

		expect(
			statements(
				`import { boxed, Mine } from "./a"; boxed().value; boxed().extra; boxed().list; new Mine(1).added; new Mine(1).z;`,
				{ imports, globals },
			),
		).toEqual([
			"boxed().value => string",
			"boxed().extra => string | null",
			"boxed().list => string[]",
			"new Mine(1).added => number[]",
			"new Mine(1).z => number",
		]);

		// Without the scripts, what the file copied is all there is.
		expect(
			statements(
				`import { Mine } from "./a"; new Mine(1).added; new Mine(1).k;`,
				{ imports },
			),
		).toEqual(["new Mine(1).added => number[]", "new Mine(1).k => number"]);
	});
});

describe("what a file that uses globals exports", () => {
	const globals = [typesOf(AMBIENT)];

	/**
	 * What a program's default export means.
	 * @param code The source text.
	 * @returns The `EXF_*` bits of the export.
	 */
	function defaultMeaning(code: string): { value: boolean; type: boolean } {
		const parsed = parse(code, { source: true });
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
			{ globals },
		);
		const found = typeExportsOf(types).find(
			entry => entry.name === "default",
		)!;

		return { value: found.isValue, type: found.isType };
	}

	it("says what a global it exports by default is", () => {
		expect(defaultMeaning(`export default config;`)).toEqual({
			value: true,
			type: false,
		});
		expect(defaultMeaning(`export default Point;`)).toEqual({
			value: true,
			type: true,
		});
		expect(defaultMeaning(`export default Shape;`)).toEqual({
			value: false,
			type: true,
		});
		expect(defaultMeaning(`export default nothing;`)).toEqual({
			value: false,
			type: false,
		});
	});

	it("is read by the file that imports it", () => {
		const exporting = typesOf(
			`export function make(): Wide { return null!; } export const origin = Point.origin; export class Mine extends Point { z = 1; }`,
			{ globals },
		);

		const importing = `import { make, origin, Mine } from "./a"; make(); make().extra; make().name; origin.x; new Mine().z; new Mine().y;`;

		expect(
			statements(importing, { imports: { "./a": exporting }, globals }),
		).toEqual([
			"make() => Wide",
			"make().extra => boolean",
			"make().name => string",
			"origin.x => number",
			"new Mine().z => number",
			"new Mine().y => number",
		]);

		/*
		 * A global is the same name in every file, so a file given no
		 * globals reads it as the name it is. What a class inherits from
		 * one is another matter: the exporting file's buffer holds it.
		 */
		expect(
			statements(importing, { imports: { "./a": exporting } }),
		).toEqual([
			"make() => Wide",
			"make().extra => unknown",
			"make().name => unknown",
			"origin.x => unknown",
			"new Mine().z => number",
			"new Mine().y => number",
		]);
	});
});

describe("an ambient module a script declares", () => {
	/** A script that declares modules, and one global. */
	const MODULES = `declare module "pkg" {
	export const version: string;
	function make(): Options;
	interface Options { depth: number; nested: Options }
	enum Kind { A, B }
	namespace ns { const inner: boolean; namespace deep { const d: 1 } }
	class Box<T> { value: T; static of(): Box<number> }
	type Id = string | number;
	type Many<T> = T[];
}
declare module "def" { export default class D { n: number } export function f(): D; }
declare module "explicit" { const hidden: number; const shown: string; export { shown }; export function g(): 1; }
declare module "expression" { const d: number; function unlisted(): 1; export default d; }
declare module "assigned" { const x: { y: number }; export = x; }
declare module "starred" { const kept: 1; export * from "elsewhere"; }
declare module "bare";
declare const globalThing: number;`;

	it("is what a name imported from it is read from", () => {
		expect(
			statements(
				`import { version, make, Options, Kind, ns, Box, Id, Many } from "pkg";
import * as all from "pkg";
declare const o: Options; declare const b: Box<string>; declare const id: Id; declare const many: Many<boolean>;
version; make(); make().depth; o.nested.nested.depth; Kind.A; ns.inner; ns.deep.d;
b.value; Box.of().value; new Box<number>().value; id; many; all.version; all.make().depth;
class Mine extends Box<string> { z = 1 }
new Mine().value; globalThing;`,
				{ globals: [typesOf(MODULES)] },
			),
		).toEqual([
			"version => string",
			"make() => Options",
			"make().depth => number",
			"o.nested.nested.depth => number",
			"Kind.A => Kind.A",
			"ns.inner => boolean",
			"ns.deep.d => 1",
			"b.value => string",
			"Box.of().value => number",
			"new Box<number>().value => number",
			"id => Id",
			"many => Many<boolean>",
			"all.version => string",
			"all.make().depth => number",
			"new Mine().value => string",
			"globalThing => number",
		]);
	});

	it("exports every declaration, unless it says what it exports", () => {
		expect(
			statements(
				`import D, { f } from "def"; import { shown, hidden, g } from "explicit";
import d, { unlisted } from "expression"; import { x } from "assigned"; import { kept } from "starred";
import bare, { any } from "bare";
new D().n; f().n; shown; hidden; g(); d; unlisted; x; kept; bare; any;`,
				{ globals: [typesOf(MODULES)] },
			),
		).toEqual([
			"new D().n => number",
			"f().n => number",
			"shown => string",
			"hidden => hidden",
			"g() => 1",
			"d => number",
			"unlisted => unlisted",
			"x => x",
			"kept => kept",
			"bare => default",
			"any => any",
		]);
	});

	it("is not known without the script, and is no global", () => {
		expect(
			statements(`import { version } from "pkg"; version; pkg; make;`),
		).toEqual(["version => version", "pkg => unknown", "make => unknown"]);
		expect(
			statements(`pkg; make; version; Options;`, {
				globals: [typesOf(MODULES)],
			}),
		).toEqual([
			"pkg => unknown",
			"make => unknown",
			"version => unknown",
			"Options => unknown",
		]);
	});

	it("is read before a file given for the same name, and never for a path", () => {
		const file = typesOf(
			`export const version = 1; export const only = 2;`,
		);
		const path = typesOf(
			`declare module "./pkg" { export const version: string }`,
		);

		expect(
			statements(
				`import { version, only } from "pkg"; import { version as there } from "./pkg";
version; only; there;`,
				{
					imports: { pkg: file, "./pkg": file },
					globals: [typesOf(MODULES), path],
				},
			),
		).toEqual(["version => string", "only => only", "there => 1"]);
	});

	it("is one module from every declaration of it in a script", () => {
		const twice =
			typesOf(`declare module "twice" { export const first: 1; interface Shared { a: 1 } function over(a: string): string; }
declare module "twice" { export const second: 2; interface Shared { b: 2 } function over(a: number): number; }`);

		expect(
			statements(
				`import { first, second, Shared, over } from "twice";
declare const shared: Shared;
first; second; shared.a; shared.b; over;`,
				{ globals: [twice] },
			),
		).toEqual([
			"first => 1",
			"second => 2",
			// An interface both declare is one interface.
			"shared.a => 1",
			"shared.b => 2",
			// A function both declare is one function.
			"over => { (string): string; (number): number; }",
		]);
	});

	it("is read name by name where two scripts declare it", () => {
		const one = typesOf(
			`declare module "split" { export const s: 1; export const both: 1 }`,
		);
		const two =
			typesOf(`declare module "split" { export const t: 2; export const both: 2 }
declare module "whole" { export const w: 3 }`);

		expect(
			statements(
				`import { s, t, both } from "split"; import * as all from "split"; import { w } from "whole";
export { s as again } from "split";
s; t; both; all; all.s; w;`,
				{
					imports: { split: typesOf(`export const s = "file";`) },
					globals: [one, two],
				},
			),
		).toEqual([
			// What one of them alone declares is that one's.
			"s => 1",
			"t => 2",
			// What both declare, and the module as a whole, neither says.
			"both => both",
			"all => all",
			"all.s => unknown",
			"w => 3",
		]);
	});

	it("is read by the script that declares it, and by one after it", () => {
		expect(
			statements(
				`declare const made: import("pkg").Options;
declare module "pkg" { interface Options { depth: number } }
declare module "user" { import { Options } from "pkg"; const o: Options; }
made;`,
			),
		).toEqual(['made => import("pkg").Options']);

		const user = typesOf(
			`declare module "user" { import { Options } from "pkg"; export const o: Options; export { Options } }`,
			{ globals: [typesOf(MODULES)] },
		);

		expect(
			statements(`import { o } from "user"; o; o.depth;`, {
				globals: [typesOf(MODULES), user],
			}),
		).toEqual(["o => Options", "o.depth => number"]);
	});

	it("is exported again by a module, as a file's exports are", () => {
		const helper = typesOf(
			`export { make as again } from "pkg"; export * from "def"; export * as whole from "pkg";
import { Box } from "pkg"; export { Box };`,
			{ globals: [typesOf(MODULES)] },
		);

		expect(
			statements(
				`import D, { again, f, whole, Box } from "./helper";
again().depth; f().n; whole.version; D; new Box<string>().value;`,
				{ imports: { "./helper": helper } },
			),
		).toEqual([
			"again().depth => number",
			"f().n => number",
			"whole.version => string",
			"D => default",
			"new Box<string>().value => string",
		]);
	});

	it("is listed after the script's own exports, which it is none of", () => {
		const buffer = typesOf(MODULES);
		const reader = new TypesBufferReader(buffer);
		const names: string[] = [];

		for (let i = 0; i < reader.ambientCount; i++) {
			const entry = reader.exportCount + i;

			if ((reader.exportField(entry, EX_FLAGS) & EXF_MODULE) !== 0) {
				names.push(reader.string(reader.exportField(entry, EX_NAME)));
			}
		}

		expect(typeExportsOf(buffer).map(found => found.name)).toEqual([
			"globalThing",
		]);
		expect(names).toEqual([
			"pkg",
			"def",
			"explicit",
			"expression",
			"assigned",
			"starred",
			"bare",
		]);
		expect(() =>
			reader.exportField(
				reader.exportCount + reader.ambientCount,
				EX_NAME,
			),
		).toThrow(RangeError);

		const parsed = parse(
			`declare module "a" { const one: 1; type T = string; }
declare module "b";
declare const g: 1;`,
			{ source: true },
		);
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = toTypeTree(inferTypes(parsed, scope), parsed, scope);

		expect(tree.exports.map(found => found.name)).toEqual(["g"]);
		expect(
			tree.modules.map(module => [
				module.name,
				module.exports.map(found => [
					found.name,
					found.meaning,
					found.deprecated,
				]),
			]),
		).toEqual([
			[
				"a",
				[
					["one", ["value"], false],
					["T", ["type"], false],
				],
			],
			["b", []],
		]);

		// A module lists them the same way: there they add to another module.
		const adding = typesOf(
			`export {}; declare module "pkg" { const a: 1 }`,
		);

		expect(new TypesBufferReader(adding).ambientCount).toBe(2);
		expect(typeExportsOf(adding)).toEqual([]);
		expect(typeExportsOf(adding, "pkg").map(found => found.name)).toEqual([
			"a",
		]);
		expect(typeExportsOf(adding, "other")).toEqual([]);
	});
});

describe("what another file adds to an interface of a module", () => {
	const file = typesOf(
		"export interface Request { url: string; send(a: string): 1 }\nexport interface Box<T> { value: T }\nexport interface Base { b: 1 }\nexport interface Derived extends Base { d: 2 }\nexport class Kls { k: number; m(a: string): 1 }\nexport declare function make(): Request;\nexport interface Other<U> { o: U }",
	);
	const ambient = typesOf(
		'declare module "pkg" {\nexport interface Request { url: string; send(a: string): 1 }\nexport interface Box<T> { value: T }\nexport interface Base { b: 1 }\nexport interface Derived extends Base { d: 2 }\nexport class Kls { k: number; m(a: string): 1 }\nexport function make(): Request;\nexport interface Other<U> { o: U }\n}',
	);
	const augment = typesOf(
		'export {};\ndeclare module "pkg" { interface Request { user: string; send(a: number): 2 } interface Box<T> { more: T[] } interface Base { extra: 3 } interface Kls { added: 1; m(a: number): 2 } interface Other<T> { renamed: T } interface Fresh { f: 1 } }',
	);
	const code =
		'import { Request, Box, Derived, Kls, make, Other, Fresh } from "pkg";\ndeclare const r: Request; declare const b: Box<string>; declare const d: Derived; declare const o: Other<number>; declare const f: Fresh;\nr.url; r.user; r.send("a"); r.send(1); b.value; b.more; d.d; d.b; d.extra; new Kls().k; new Kls().added; new Kls().m(1);\nmake().user; o.o; o.renamed; f.f; r; b;';
	const merged = [
		"r.url => string",
		"r.user => string",
		// A method both declare has the signatures of both.
		'r.send("a") => 1',
		"r.send(1) => 2",
		"b.value => string",
		"b.more => string[]",
		"d.d => 2",
		"d.b => 1",
		// What is added to a base is the base's.
		"d.extra => 3",
		"new Kls().k => number",
		"new Kls().added => 1",
		// A class's method and an interface's are not read as one.
		"new Kls().m(1) => unknown",
		"make().user => string",
		"o.o => number",
		// Other type parameters are no declaration of the same interface.
		"o.renamed => unknown",
		"f.f => 1",
		"r => Request",
		"b => Box<string>",
	];

	it("is a member of the module's own, for a file's buffer", () => {
		expect(
			statements(code, { globals: [augment], imports: { pkg: file } }),
		).toEqual(merged);
	});

	it("is a member of the module's own, for a module a script declares", () => {
		expect(statements(code, { globals: [ambient, augment] })).toEqual(
			merged,
		);
	});

	it("is not read without the file that adds it", () => {
		expect(
			statements(code, { imports: { pkg: file } }).filter(text =>
				/user|more|extra|added|f\.f/u.test(text),
			),
		).toEqual([
			"r.user => unknown",
			"b.more => unknown",
			"d.extra => unknown",
			"new Kls().added => unknown",
			"make().user => unknown",
			"f.f => unknown",
		]);
	});

	it("leaves the interface's members unlisted", () => {
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				globals: [augment],
				imports: { pkg: file },
			}),
			parsed,
		);
		const plain = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" }), {
				imports: { pkg: file },
			}),
			parsed,
		);
		const body = toAST(parsed).body;
		const last = body[body.length - 2];

		if (last.type !== "ExpressionStatement") {
			throw new Error("Expected a statement.");
		}

		expect(queries.getPropertyNames(last.expression)).toBeNull();
		expect(plain.getPropertyNames(last.expression)).toEqual([
			"url",
			"send",
		]);
	});
});

describe("what `export =` exports", () => {
	/** A script whose modules each export one thing. */
	const ASSIGNED = `declare module "m" { const x: { y: number }; export = x; }
declare module "fn" { function f(): string; namespace f { const extra: 1; interface Opts { deep: 2 } } export = f; }
declare module "esm" { export const a: 1; export interface T { t: 3 } }
declare module "cls" { class C { c: number } export = C; }
declare module "expr" { export = 1; }`;

	/** A program that binds them. */
	const ASSIGNING = `import x = require("m"); import f = require("fn"); import ns = require("esm"); import C = require("cls");
import none = require("nothing"); import rel = require("./file"); import expr = require("expr");
import * as star from "m"; import d from "m"; import alias = Local.Inner;
namespace Local { export namespace Inner { export const v = 1; } }
declare const o: f.Opts; declare const i: C; declare const n: ns.T;
x.y; f(); f.extra; ns.a; new C().c; o.deep; i.c; n.t; none; rel.z; expr; star; d;
class Mine extends C { m = 1 } new Mine().c;
export { x as again };`;

	it("is what `import x = require()` binds", () => {
		expect(
			statements(ASSIGNING, {
				globals: [typesOf(ASSIGNED)],
				imports: {
					"./file": typesOf(
						`declare const z: { z: number }; export = z;`,
					),
				},
			}),
		).toEqual([
			"x.y => number",
			"f() => string",
			"f.extra => 1",
			// A module with no `export =` is bound whole.
			"ns.a => 1",
			"new C().c => number",
			"o.deep => 2",
			"i.c => number",
			"n.t => 3",
			// No buffer: the name the module exports it under.
			"none => export=",
			"rel.z => number",
			// An expression is no name, and is not read.
			"expr => export=",
			// `import *` and a default import bind it too.
			"star => { y: number }",
			"d => { y: number }",
			"new Mine().c => number",
		]);
	});

	it("is what a default import binds, and `import *` where it is not called", () => {
		expect(
			statements(
				'import make from "fn"; import Thing from "cls"; import N from "ns"; import o from "obj"; import p from "plain"; import d from "both";\nimport * as sfn from "fn"; import * as scls from "cls"; import * as sns from "ns"; import * as sp from "plain"; import m from "merged";\nimport Local from "./local"; import * as sLocal from "./local"; import named from "named"; import { a as one } from "ns";\nmake("a"); new Thing().x; Thing.s; N.a; N.f(); o; p.a; d;\nsfn; scls; sns.a; sns.f(); sp.a; m(); m.extra; new Local().y; sLocal; named; one;\ndeclare const t: Thing; t.x; declare const i: N.I; i.i; declare const j: sns.I; j.i;',
				{
					globals: [
						typesOf(
							'declare module "fn" { function make(a: string): number; export = make; }\ndeclare module "cls" { class Thing { x: number; static s: string } export = Thing; }\ndeclare module "ns" { namespace N { const a: 1; function f(): 2; interface I { i: 3 } } export = N; }\ndeclare module "obj" { const o: { a: 1; default: 2 }; export = o; }\ndeclare module "named" { interface Shape { a: 1 } const o: Shape; export = o; }\ndeclare module "plain" { const p: { a: 1 }; export = p; }\ndeclare module "both" { const d: 1; export default d; }\ndeclare module "merged" { function m(): 1; namespace m { const extra: 2 } export = m; }',
						),
					],
					imports: {
						"./local": typesOf(
							"declare class Local { y: string } export = Local;",
						),
					},
				},
			),
		).toEqual([
			'make("a") => number',
			"new Thing().x => number",
			"Thing.s => string",
			"N.a => 1",
			"N.f() => 2",
			// What is assigned has a `default` of its own, which is not read.
			"o => default",
			"p.a => 1",
			// A module's own default is its default.
			"d => 1",
			// A function or a class imported whole is the checker's to make.
			"sfn => sfn",
			"scls => scls",
			"sns.a => 1",
			"sns.f() => 2",
			"sp.a => 1",
			"m() => 1",
			"m.extra => 2",
			"new Local().y => string",
			"sLocal => sLocal",
			// A value typed by a name may have a `default` out of sight.
			"named => default",
			// A named import is not read.
			"one => a",
			"t.x => number",
			"i.i => 3",
			"j.i => unknown",
		]);
	});

	it("is listed under a name no module exports", () => {
		const parsed = parse(ASSIGNED, { source: true });
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = toTypeTree(inferTypes(parsed, scope), parsed, scope);

		expect(
			tree.modules.map(module => [
				module.name,
				module.exports.map(found => [found.name, found.meaning]),
			]),
		).toEqual([
			["m", [["export=", ["value"]]]],
			["fn", [["export=", ["value", "namespace"]]]],
			[
				"esm",
				[
					["a", ["value"]],
					["T", ["type"]],
				],
			],
			["cls", [["export=", ["value", "type"]]]],
			// What an expression is is not known, and that it is assigned is.
			["expr", [["export=", []]]],
		]);

		// A file's own is listed with its exports.
		expect(
			typeExportsOf(typesOf(`const z = { z: 1 }; export = z;`)).map(
				found => found.name,
			),
		).toEqual(["export="]);
	});

	it("is no name `export *` or a namespace passes on", () => {
		const file = typesOf(`const z = { z: 1 }; export = z;`);

		expect(
			typeExportsOf(
				typesOf(
					`export * from "./file"; export * as ns from "./file";`,
					{
						imports: { "./file": file },
					},
				),
			).map(found => found.name),
		).toEqual(["ns"]);
		expect(
			statements(`import * as ns from "./file"; ns["export="];`, {
				imports: { "./file": file },
			}),
		).toEqual(['ns["export="] => unknown']);
	});
});

describe("which module a specifier means", () => {
	/** A script of patterns, and half of a module. */
	const PATTERNS = `declare module "*.css" { const classes: { a: string }; export default classes; }
declare module "*.svg" { export const svg: 1; }
declare module "x*" { const v: 1; export default v; }
declare module "x.*" { const v: 2; export default v; }
declare module "ab-*" { const v: 3; export default v; }
declare module "ab-*-cd" { const v: 4; export default v; }
declare module "tie-*" { const v: 5; export default v; }
declare module "a*b*" { const v: 6; export default v; }
declare module "split" { export const s: 1; export const both: 1; interface Sh { a: 1 } }`;

	/** A script with the other half. */
	const MORE = `declare module "split" { export const t: 2; export const both: 2; interface Sh { b: 1 } const unlisted: 1; class Hidden { h: 1 } export function make(): Hidden; export {}; }
declare module "tie-*" { const v: 7; export default v; }`;

	/** A module that adds to other modules. */
	const ADDING = `export {};
declare module "pkg" { export const added: 2; interface Req { user: string } interface Extra { x: boolean } }
declare module "augOnly" { export const only: 3; }
declare module "./rel" { export const relAdded: 4; }
declare module "split" { export const third: 3; }`;

	/** A program that imports from all of them. */
	const MATCHING = `import css from "./a.css"; import { svg } from "pic.svg"; import txt from "x.txt"; import both from "ab-x-cd"; import tie from "tie-x";
import short from "x"; import twoStars from "a1b2"; import known from "./known.css"; import held from "./held.css";
import { s, t, both as twice, Sh, make } from "split"; import * as whole from "split"; import { third } from "split";
import { base, added, Req, Extra } from "pkg"; import * as all from "pkg"; import { only } from "augOnly"; import { rel, relAdded } from "./rel";
declare const r: Req; declare const e: Extra; declare const sh: Sh;
css.a; svg; txt; both; tie; short; twoStars; known; held; s; t; twice; sh.a; make().h; whole; third;
base; added; r.own; r.user; e.x; all.base; all.added; only; rel; relAdded;`;

	it("is the pattern that fits best, a module's parts, and what is added", () => {
		expect(
			statements(MATCHING, {
				globals: [typesOf(PATTERNS), typesOf(MORE), typesOf(ADDING)],
				imports: {
					pkg: typesOf(
						`export const base = 1; export interface Req { own: number }`,
					),
					"./rel": typesOf(`export const rel = 1;`),
					"./known.css": typesOf(
						`const file = "file"; export default file;`,
					),
					"./held.css": null,
				},
			}),
		).toEqual([
			"css.a => string",
			"svg => 1",
			// The longest text before the `*` wins.
			"txt => 2",
			// Two that tie on it, and a pattern two scripts declare.
			"both => default",
			"tie => default",
			// The `*` may stand for nothing; two of them are no pattern.
			"short => 1",
			"twoStars => default",
			// A file comes before a pattern, with its buffer or without.
			'known => "file"',
			"held => default",
			// A module two scripts declare, name by name.
			"s => 1",
			"t => 2",
			"twice => both",
			// One half exports it, and says what it has.
			"sh.a => 1",
			"make().h => 1",
			"whole => whole",
			"third => 3",
			// What a module file adds, beside what the module exports.
			"base => 1",
			"added => 2",
			"r.own => number",
			"r.user => string",
			"e.x => boolean",
			"all.base => 1",
			"all.added => unknown",
			"only => 3",
			"rel => 1",
			// A path is no name two files write the same way.
			"relAdded => relAdded",
		]);
	});

	it("is no pattern without the script that declares it", () => {
		expect(statements(`import css from "./a.css"; css;`)).toEqual([
			"css => default",
		]);
	});
});

describe("what an ambient module marks deprecated", () => {
	/** A doc comment marks the declaration on the lines after it. */
	const MARKED = `declare module "m" {
	/** @deprecated */
	export function old(): void;
	export const fresh: 1;
	/** @deprecated */
	interface Gone { a: 1 }
	namespace ns {
		/** @deprecated */
		const inner: 1;
		const keep: 2;
	}
}`;

	it("is deprecated where a file imports it", () => {
		expect(
			deprecatedUses(
				`import { old, fresh, Gone, ns } from "m";
old(); fresh; let g: Gone; ns.inner; ns.keep;`,
				{ globals: [typesOf(MARKED)] },
			),
		).toEqual(["old", "Gone", "inner"]);
	});

	it("is listed so in the module's exports", () => {
		const parsed = parse(MARKED, { source: true });
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = toTypeTree(inferTypes(parsed, scope), parsed, scope);

		expect(
			tree.modules[0].exports.map(found => [
				found.name,
				found.deprecated,
			]),
		).toEqual([
			["old", true],
			["fresh", false],
			["Gone", true],
			["ns", false],
		]);
	});

	it("is not for a comment on the line of the token before", () => {
		// The checker reads that comment as the brace's, not the function's.
		expect(
			deprecatedUses(`import { old } from "m"; old();`, {
				globals: [
					typesOf(
						`declare module "m" { /** @deprecated */ export function old(): void; }`,
					),
				],
			}),
		).toEqual([]);
	});
});

describe("the globals a module declares", () => {
	/** A module that adds to the global scope. */
	const AUGMENT = `export const own = 1;
const hiddenInModule = 2;
declare global {
	interface Settings { locale: string }
	interface Once { o: string }
	interface Fresh { f: boolean }
	const config: { debug: boolean };
	function load(): Once;
	class Point { x: number; static origin: Point }
	namespace NS { const k: number; interface Inner { v: string } }
	type Alias = string | number;
	type Many<T> = T[];
}
declare global { interface Fresh { g: 1 } const again: 2; }`;

	it("are read as a script's are, and its own names are not", () => {
		expect(
			statements(
				`declare const one: Once; declare const a: Alias; declare const m: Many<string>; declare const inner: NS.Inner;
one.o; config.debug; load().o; new Point().x; Point.origin.x; NS.k; inner.v; a; m; again;
own; hiddenInModule;
class Mine extends Point { z = 1 }
new Mine().x;`,
				{ globals: [typesOf(AUGMENT)] },
			),
		).toEqual([
			"one.o => string",
			"config.debug => boolean",
			"load().o => string",
			"new Point().x => number",
			"Point.origin.x => number",
			"NS.k => number",
			"inner.v => string",
			"a => string | number",
			"m => string[]",
			"again => 2",
			"own => unknown",
			"hiddenInModule => unknown",
			"new Mine().x => number",
		]);
	});

	it("merge with what a script declares", () => {
		const script = typesOf(`interface Settings { theme: string }`);

		expect(
			statements(`declare const s: Settings; s.theme; s.locale;`, {
				globals: [script, typesOf(AUGMENT)],
			}),
		).toEqual(["s.theme => string", "s.locale => string"]);
	});

	it("are one interface where two blocks of the module declare it", () => {
		expect(
			statements(`declare const f: Fresh; f.f; f.g;`, {
				globals: [typesOf(AUGMENT)],
			}),
		).toEqual(["f.f => boolean", "f.g => 1"]);

		// And it merges with what another file declares, as any does.
		expect(
			statements(`declare const f: Fresh; f.f; f.h;`, {
				globals: [
					typesOf(AUGMENT),
					typesOf(`interface Fresh { h: 1 }`),
				],
			}),
		).toEqual(["f.f => boolean", "f.h => 1"]);

		// A constant two blocks declare is no one thing.
		expect(
			statements(`again;`, {
				globals: [
					typesOf(
						`export {};\ndeclare global { const again: 1 }\ndeclare global { const again: 2 }`,
					),
				],
			}),
		).toEqual(["again => unknown"]);
	});

	/** A module that uses the globals it declares. */
	const OWN = `export {};
declare global {
	const g: number; const cfg: { debug: boolean }; function load(): Once; let mine: string | number;
	interface Once { o: string } interface Settings { locale: string } interface GBox<T> { value: T; get(): T }
	class Point { x: number; static origin: Point }
	namespace NS { const k: number; interface Inner { v: string } class C { c: 1 } }
	type Alias = string | number; type Many<T> = T[]; enum Color { Red }
	/** @deprecated */
	const old: 1;
	const twice: 1; interface Twice { a: 1 } interface Array<T> { extra: T }
	const shared: 1; interface Shared { own: 1 }
}
declare global { const twice: 2; interface Twice { b: 1 } }
declare const s: Settings; declare const a: Alias; declare const m: Many<string>; declare const inner: NS.Inner;
declare const c: Color; declare const t: Twice; declare const b: GBox<number>; declare const sh: Shared;
g; cfg.debug; load(); load().o; new Point().x; Point.origin.x; NS.k; new NS.C().c; Color.Red; old; twice; mine;
s.locale; a; m; inner.v; c; t.a; b.value; b.get(); shared; sh.own; sh.other;
class Mine extends Point { z = 1 }
new Mine().x; new Mine().z;
function f(p: Settings) { return p.locale; } f(s);
{ const g = 'shadow'; g; }`;

	it("are read in the module itself, as another file reads them", () => {
		expect(statements(OWN)).toEqual([
			"g => number",
			"cfg.debug => boolean",
			"load() => Once",
			"load().o => string",
			"new Point().x => number",
			"Point.origin.x => number",
			"NS.k => number",
			"new NS.C().c => 1",
			"Color.Red => Color.Red",
			"old => 1",
			// Two blocks declare it, each in a scope of its own.
			"twice => unknown",
			"mine => string | number",
			"s.locale => string",
			"a => Alias",
			"m => Many<string>",
			"inner.v => string",
			"c => Color",
			"t.a => 1",
			"b.value => number",
			"b.get() => number",
			"shared => 1",
			"sh.own => 1",
			"sh.other => unknown",
			"new Mine().x => number",
			"new Mine().z => number",
			"f(s) => string",
			'g => "shadow"',
		]);
		expect(deprecatedUses(OWN)).toEqual(["old"]);
	});

	it("are another buffer's to describe where one declares the name too", () => {
		// What the script says of it, and nothing of the module's own part.
		expect(
			statements(OWN, {
				globals: [
					typesOf(
						`declare const shared: 2; interface Shared { other: 2 }`,
					),
				],
			}).filter(line => /^sh/u.test(line)),
		).toEqual(["shared => 2", "sh.own => 1", "sh.other => 2"]);
	});

	it("are read no earlier than a later declaration of the file is", () => {
		expect(
			statements(`declare const early: Late; early.l; declare const deep: NS.Inner; deep.v; export {};
declare global { interface Late { l: 1 } namespace NS { interface Inner { v: 1 } } }
declare const late: NS.Inner; late.v;`),
		).toEqual(["early.l => 1", "deep.v => unknown", "late.v => 1"]);
	});

	it("are a script's own names in a script, which has no such block", () => {
		expect(
			statements(`declare global { const inScript: 1 } inScript;`),
		).toEqual(["inScript => unknown"]);
	});

	it("are listed after the module's exports, which they are none of", () => {
		const parsed = parse(AUGMENT, { source: true });
		const scope = analyze(parsed, { sourceType: "module" });
		const buffer = inferTypes(parsed, scope);
		const tree = toTypeTree(buffer, parsed, scope);

		expect(typeExportsOf(buffer).map(found => found.name)).toEqual(["own"]);
		expect(tree.modules).toEqual([]);
		expect(tree.globals.map(found => [found.name, found.meaning])).toEqual([
			["load", ["value"]],
			["Settings", ["type"]],
			["Once", ["type"]],
			["Fresh", ["type"]],
			["config", ["value"]],
			["Point", ["value", "type"]],
			["NS", ["value", "namespace"]],
			["Alias", ["type"]],
			["Many", ["type"]],
			["again", ["value"]],
		]);

		// A module with no such block lists none, and neither does a script.
		expect(
			toTypeTree(
				typesOf(`export const a = 1;`),
				parse(`export const a = 1;`, { source: true }),
				analyze(parse(`export const a = 1;`, { source: true }), {
					sourceType: "module",
				}),
			).globals,
		).toEqual([]);
		expect(
			new TypesBufferReader(typesOf(`declare const a: 1;`)).ambientCount,
		).toBe(0);
	});
});

describe("how a buffer says which kind of file it is", () => {
	/**
	 * The header's flags word.
	 * @param code The source text.
	 * @returns The word.
	 */
	function flagsOf(code: string): number {
		return new TypesBufferReader(typesOf(code)).words[TYPES_H_FLAGS];
	}

	it("marks a module and leaves a script unmarked", () => {
		expect(flagsOf(`const a = 1;`) & TYPES_F_MODULE).toBe(0);
		expect(flagsOf(`declare const a: 1;`) & TYPES_F_MODULE).toBe(0);
		expect(flagsOf(`export const a = 1;`) & TYPES_F_MODULE).toBe(
			TYPES_F_MODULE,
		);
		expect(flagsOf(`import "./a";`) & TYPES_F_MODULE).toBe(TYPES_F_MODULE);
		expect(flagsOf(`export {};`) & TYPES_F_MODULE).toBe(TYPES_F_MODULE);
	});

	it("refuses a globals buffer that is no type buffer", () => {
		expect(() => typesOf(`a;`, { globals: [new ArrayBuffer(8)] })).toThrow(
			TypeError,
		);
	});
});
