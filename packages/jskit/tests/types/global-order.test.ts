/**
 * @fileoverview The order a global's declarations merge in: every
 * script's, in the order the buffers are given, and then what each
 * module's `declare global` block adds, wherever its buffer is.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	Types,
	type InferTypesOptions,
} from "../../src/index.js";

/**
 * Infers the types of one file.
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
 * What the queries answer for each expression statement of a program.
 * @param code The source text.
 * @param globals The source of each file whose globals it can name.
 * @returns The type and the property names of each, in source order.
 */
function answers(
	code: string,
	globals: string[],
): { type: string; names: string[] | null }[] {
	const buffers = globals.map(text => typesOf(text));
	const parsed = parse(code, { source: true });
	const queries = new Types(typesOf(code, { globals: buffers }), parsed, {
		globals: buffers,
	});
	const found: { type: string; names: string[] | null }[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push({
				type: queries.typeToString(statement.expression),
				names: queries.getPropertyNames(statement.expression),
			});
		}
	}

	return found;
}

const USING = "export {};\ndeclare const s: Settings; s;";

describe("the order a global's declarations merge in", () => {
	it("lists a script's members before a module's block, given first", () => {
		expect(
			answers(USING, [
				"export {};\ndeclare global { interface Settings { others: 1 } }",
				"interface Settings { theirs: 2 }",
			])[0].names,
		).toEqual(["theirs", "others"]);
	});

	it("lists the scripts in their order, then the blocks in theirs", () => {
		expect(
			answers(USING, [
				"export {};\ndeclare global { interface Settings { two: 1 } }",
				"interface Settings { theirs: 2 }",
				"export {};\ndeclare global { interface Settings { one: 1 } }",
				"interface Settings { last: 2 }",
			])[0].names,
		).toEqual(["theirs", "last", "two", "one"]);
	});

	it("lists a class's members where the class is declared", () => {
		expect(
			answers(
				"export {};\ndeclare const s: Settings; s; new Settings();",
				[
					"export {};\ndeclare global { interface Settings { others: 1 } }",
					"interface Settings { theirs: 2 }",
					"declare class Settings { cls: 1 }",
				],
			),
		).toEqual([
			{ type: "Settings", names: ["theirs", "cls", "others"] },
			{ type: "Settings", names: ["theirs", "cls", "others"] },
		]);
	});

	it("lists what is added to a library interface the same way", () => {
		const names = answers("export {};\ndeclare const d: Date; d;", [
			"export {};\ndeclare global { interface Date { block: 1 } }",
			"interface Date { script: 1 }",
		])[0].names;

		expect(names?.slice(-3)).toEqual([
			"script",
			"block",
			"[Symbol.toPrimitive]",
		]);
	});

	it("puts a script's overload before a block's", () => {
		expect(
			answers("export {};\nf;", [
				"export {};\ndeclare global { function f(x: string): 1; }",
				"declare function f(x: number): 2;",
			])[0].type,
		).toBe("{ (number): 2; (string): 1; }");
	});
});

describe("what a file itself adds to a global other files declare", () => {
	const BLOCK =
		"export {};\ndeclare global { interface Settings { mine: 1 } }\ndeclare const s: Settings; s;";

	/**
	 * The names listed for the first expression statement.
	 * @param code The source text.
	 * @param globals The source of each file whose globals it can name.
	 * @returns The names, `null` where they are not listed.
	 */
	function listed(code: string, globals: string[]): string[] | null {
		return answers(code, globals)[0].names;
	}

	it("lists a module's block after every script", () => {
		expect(listed(BLOCK, ["interface Settings { theirs: 2 }"])).toEqual([
			"theirs",
			"mine",
		]);
		expect(
			listed(BLOCK, [
				"interface Settings { theirs: 2 }",
				"interface Settings { more: 3 }",
			]),
		).toEqual(["theirs", "more", "mine"]);
	});

	it("lists a block after a class, and for what the class makes", () => {
		expect(
			answers(`${BLOCK} new Settings();`, [
				"declare class Settings { k: 2 }",
			]).map(answer => answer.names),
		).toEqual([
			["k", "mine"],
			["k", "mine"],
		]);
	});

	it("lists every declaration the file's blocks hold", () => {
		const scripts = ["interface Settings { theirs: 2 }"];

		expect(
			listed(
				"export {};\ndeclare global { interface Settings { mine: 1 } }\ndeclare global { interface Settings { more: 1 } }\ndeclare const s: Settings; s;",
				scripts,
			),
		).toEqual(["theirs", "mine", "more"]);
		expect(
			listed(
				"export {};\ndeclare global { interface Settings { mine: 1 } interface Settings { more: 1 } }\ndeclare const s: Settings; s;",
				scripts,
			),
		).toEqual(["theirs", "mine", "more"]);
	});

	it("lists a base's members and a symbol's after the block's", () => {
		expect(
			listed(BLOCK, [
				"interface Base { b: 1 }\ninterface Settings extends Base { theirs: 2; [Symbol.toPrimitive]: 1 }",
			]),
		).toEqual(["theirs", "mine", "[Symbol.toPrimitive]", "b"]);
	});

	it("lists them for a type that extends the global", () => {
		expect(
			listed(
				"export {};\ndeclare global { interface Settings { mine: 1 } }\ninterface Mine extends Settings { own: 1 }\ndeclare const m: Mine; m;",
				["interface Settings { theirs: 2 }"],
			),
		).toEqual(["own", "theirs", "mine"]);
	});

	it("lists a block's alone where no other file declares the name", () => {
		expect(listed(BLOCK, ["interface Other { o: 1 }"])).toEqual(["mine"]);
	});

	it("does not list where another module's block adds to the name", () => {
		expect(
			listed(BLOCK, [
				"interface Settings { theirs: 2 }",
				"export {};\ndeclare global { interface Settings { others: 3 } }",
			]),
		).toBeNull();
	});

	it("does not list where the queries are not given the globals", () => {
		const buffers = [typesOf("interface Settings { theirs: 2 }")];
		const parsed = parse(BLOCK, { source: true });
		const queries = new Types(typesOf(BLOCK, { globals: buffers }), parsed);
		const statement = toAST(parsed).body.at(-1);

		expect(
			statement?.type === "ExpressionStatement"
				? queries.getPropertyNames(statement.expression)
				: [],
		).toBeNull();
	});

	it("lists a property both sides write where the script writes it", () => {
		expect(
			listed(
				"export {};\ndeclare global { interface Settings { mine: 1; p: number; q: string } }\ndeclare const s: Settings; s;",
				[
					"interface Settings { q: boolean; theirs: 2; readonly p: number }",
				],
			),
		).toEqual(["q", "theirs", "p", "mine"]);
		expect(
			listed(
				"export {};\ndeclare global { interface Box<T> { p: T; m(a: string): T } }\ndeclare const s: Box<1>; s;",
				["interface Box<T> { m(a: number): T[]; p: T }"],
			),
		).toEqual(["m", "p"]);
	});

	it("does not list where the two sides may say one thing twice", () => {
		const cases: [string, string][] = [
			// A property optional on a side, and a method beside a property.
			["p?: number", "interface Settings { p: number }"],
			["p: number", "interface Settings { p?: number }"],
			["p: number", "interface Settings { get p(): number }"],
			[
				"m: (a: number) => number",
				"interface Settings { m(a: string): string }",
			],
			[
				"m?(a: number): number",
				"interface Settings { m(a: string): string }",
			],
			// So may an index signature be, and a member under a symbol.
			[
				"mine: 1; [k: string]: number",
				"interface Settings { theirs: 2; [k: string]: unknown }",
			],
			[
				"mine: 1; [k: number]: 1",
				"interface Settings { theirs: 2; [k: number]: number }",
			],
			[
				"mine: 1; [Symbol.iterator]: 3",
				"interface Settings { theirs: 2; [Symbol.iterator]: 3 }",
			],
			// An index signature by a symbol or a pattern is not compared.
			["mine: 1; [k: symbol]: 1", "interface Settings { theirs: 2 }"],
			[
				"mine: 1; [k: `data-${string}`]: 1",
				"interface Settings { theirs: 2 }",
			],
		];

		for (const [members, script] of cases) {
			expect(
				listed(
					`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; s;`,
					[script],
				),
			).toBeNull();
		}
	});

	it("reads a method both sides write as the overloads of both", () => {
		/**
		 * What `getPropertyTypeId()` answers for a member of the last
		 * statement's expression, and the names it lists.
		 * @param code The module's text.
		 * @param scripts The text of each script of globals.
		 * @returns The member `m` as text, and the names.
		 */
		const read = (
			code: string,
			scripts: string[],
		): [string, string[] | null] => {
			const globals = scripts.map(text => typesOf(text));
			const parsed = parse(code, { source: true });
			const queries = new Types(typesOf(code, { globals }), parsed, {
				globals,
			});
			const statement = toAST(parsed).body.at(-1);

			if (statement?.type !== "ExpressionStatement") {
				return ["", null];
			}

			return [
				queries.typeToStringById(
					queries.getPropertyTypeId(statement.expression, "m"),
				),
				queries.getPropertyNames(statement.expression),
			];
		};
		const block = (members: string): string =>
			`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; s;`;

		// The script's signatures first, and the name where first written.
		expect(
			read(block("m(a: string): string; own: 1"), [
				"interface Settings { m(a: number): number; n: 2 }",
			]),
		).toEqual([
			"{ (number): number; (string): string; }",
			["m", "n", "own"],
		]);

		// A class the script declares, and two blocks of the file.
		expect(
			read(block("m(a: string): string"), [
				"declare class Settings { m(a: number): number; k: 1 }",
			]),
		).toEqual(["{ (number): number; (string): string; }", ["m", "k"]]);
		expect(
			read(
				"export {};\ndeclare global { interface Settings { m(a: string): 1 } }\ndeclare global { interface Settings { m(a: boolean): 2 } }\ndeclare const s: Settings; s;",
				["interface Settings { m(a: number): 0; z: 1 }"],
			),
		).toEqual(["{ (number): 0; (string): 1; (boolean): 2; }", ["m", "z"]]);

		// Overloads on either side.
		expect(
			read(block("m(a: string): string; m(a: boolean): boolean"), [
				"interface Settings { m(a: number): number; m(a: bigint): bigint }",
			])[0],
		).toBe(
			"{ (number): number; (bigint): bigint; (string): string; (boolean): boolean; }",
		);
	});

	it("types a read and a call of a method the file's block and a script both write", () => {
		/**
		 * The type of each expression statement of a module.
		 * @param code The module's text.
		 * @param scripts The text of each script of globals.
		 * @returns The types, in order.
		 */
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);
		const block = (members: string, uses: string): string =>
			`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; ${uses}`;

		// The script's signatures first, and the one a call selects.
		expect(
			types(block("m(a: string): 2", 's.m; s.m(1); s.m("a");'), [
				"interface Settings { m(a: number): 1; p: 5 }",
			]),
		).toEqual(["{ (number): 1; (string): 2; }", "1", "2"]);

		// A later declaration's signature is tried before an earlier one's.
		expect(
			types(block("m(a: number | string): 2", "s.m(1);"), [
				"interface Settings { m(a: number): 1 }",
			]),
		).toEqual(["2"]);
		expect(
			types(block("m(a: number): 2", "s.m(1);"), [
				"interface Settings { m(a: number | string): 1 }",
			]),
		).toEqual(["2"]);

		// Each side's overloads, and two blocks of the file.
		expect(
			types(
				block(
					"m(a: string): 2; m(a: boolean): 3",
					"s.m; s.m(1); s.m(true);",
				),
				["interface Settings { m(a: number): 1; m(a: symbol): 4 }"],
			),
		).toEqual([
			"{ (number): 1; (symbol): 4; (string): 2; (boolean): 3; }",
			"1",
			"3",
		]);
		expect(
			types(
				"export {};\ndeclare global { interface Settings { m(a: string): 2 } }\ndeclare global { interface Settings { m(a: boolean): 3 } }\ndeclare const s: Settings; s.m(true); s.m(1);",
				["interface Settings { m(a: number): 1 }"],
			),
		).toEqual(["3", "1"]);

		// A class the script declares, with the block's interface.
		expect(
			types(block("m(a: string): 2", 's.m(1); s.m("a");'), [
				"declare class Settings { m(a: number): 1 }",
			]),
		).toEqual(["1", "2"]);
	});

	it("types a method both sides write for a generic global's type arguments", () => {
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);
		const box = (members: string, uses: string): string =>
			`export {};\ndeclare global { interface Box<T> { ${members} } }\n${uses}`;

		expect(
			types(
				box(
					"m(a: number): T[]; w: T",
					'declare const b: Box<boolean>; b.m; b.m(1); b.m("s"); b.v; b.w;',
				),
				["interface Box<T> { m(a: string): T; v: T }"],
			),
		).toEqual([
			"{ (string): boolean; (number): boolean[]; }",
			"boolean[]",
			"boolean",
			"boolean",
			"boolean",
		]);

		// A parameter of the interface's type, and the block's tried first.
		expect(
			types(
				box(
					"m(a: number): 2",
					'declare const b: Box<string>; declare const n: Box<number>; b.m("s"); b.m(1); n.m(1);',
				),
				["interface Box<T> { m(a: T): 1 }"],
			),
		).toEqual(["1", "2", "2"]);

		// A method with type parameters of its own, a default, and `this`.
		expect(
			types(
				box(
					"m<V>(a: V, b: number): T | V",
					'declare const b: Box<boolean>; b.m(1, 2); b.m(1, "s");',
				),
				["interface Box<T> { m<U>(a: U, b: string): [T, U] }"],
			),
		).toEqual(["boolean | 1", "[boolean, number]"]);
		expect(
			types(
				'export {};\ndeclare global { interface Box<T = string> { m(a: number): T[] } }\ndeclare const b: Box; b.m(1); b.m("s");',
				["interface Box<T = string> { m(a: string): T }"],
			),
		).toEqual(["string[]", "string"]);
		expect(
			types(
				box(
					"m(a: number): T",
					'declare const b: Box<boolean>; b.m(1); b.m("s");',
				),
				["interface Box<T> { m(a: string): this }"],
			),
		).toEqual(["boolean", "Box<boolean>"]);

		// A class the script declares.
		expect(
			types(
				box(
					"a: T; m(a: number): T[]",
					'declare const b: Box<boolean>; b.a; b.m(1); b.m("s");',
				),
				["declare class Box<T> { a: T; m(a: string): T }"],
			),
		).toEqual(["boolean", "boolean[]", "boolean"]);
	});

	it("reads a property both sides write as the script's", () => {
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);

		// The first declaration is the one the checker reads.
		expect(
			types(
				"export {};\ndeclare global { interface Settings { a: number; b: { y: 2 }; c: () => 2; p: 1 } }\ndeclare const s: Settings; s.a; s.b; s.b.x; s.c(); s.p;",
				[
					"interface Settings { a: string; readonly b: { x: 1 }; c: () => 1; p: 1 }",
				],
			),
		).toEqual(["string", "{ x: 1 }", "1", "1", "1"]);

		// For the type arguments, and through a pattern.
		expect(
			types(
				"export {};\ndeclare global { interface Box<T> { a: T; b: T } }\ndeclare const s: Box<boolean>; s.a; s.b; const { a } = s; a;",
				["interface Box<T> { a: T; b: T[] }"],
			),
		).toEqual(["boolean", "boolean[]", "boolean"]);
		expect(
			types(
				"export {};\ndeclare global { interface Box { a: number } }\ndeclare const s: Box; s.a;",
				["declare class Box { a: string }"],
			),
		).toEqual(["string"]);
	});

	it("reads a member either side writes as optional", () => {
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);
		const block = (members: string, uses: string): string =>
			`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; ${uses}`;

		// A method is absent where either writes it so, and both are joined.
		expect(
			types(
				block(
					"m(a: string): 2; n?(a: string): 2; o?(a: string): 2",
					's.m; s.n; s.o; s.m!(1); s.n!("a"); s.o!(1); s.o?.("a");',
				),
				[
					"interface Settings { m?(a: number): 1; n(a: number): 1; o?(a: number): 1 }",
				],
			),
		).toEqual([
			"{ (number): 1; (string): 2; } | undefined",
			"{ (number): 1; (string): 2; } | undefined",
			"{ (number): 1; (string): 2; } | undefined",
			"1",
			"2",
			"1",
			"2 | undefined",
		]);

		// A property is the script's, optional or not as the script says.
		expect(
			types(block("p?: 1; q?: 1; r: 1", "s.p; s.q; s.r;"), [
				"interface Settings { p?: 1; q: 1; r?: 1 }",
			]),
		).toEqual(["1 | undefined", "1", "1 | undefined"]);

		// For the type arguments.
		expect(
			types(
				'export {};\ndeclare global { interface Box<T> { m?(a: T[]): 2; p?: T } }\ndeclare const b: Box<string>; b.m; b.m!(["a"]); b.p;',
				["interface Box<T> { m?(a: T): 1; p: T[] }"],
			),
		).toEqual([
			"{ (string): 1; (string[]): 2; } | undefined",
			"2",
			"string[]",
		]);
	});

	it("reads the script's where one side writes a method and the other a property", () => {
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);
		const block = (members: string, uses: string): string =>
			`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; ${uses}`;

		// A method of the script's, which a property here adds nothing to.
		expect(
			types(
				block(
					"m: number; n: (a: number) => 2; o?: string; q?: () => 1",
					's.m; s.n; s.n("a"); s.o; s.q;',
				),
				[
					"interface Settings { m?(a: string): 1; n(a: string): 1; o?(a: string): 1; o?(a: number): 2; q?(): 2 }",
				],
			),
		).toEqual([
			"((string) => 1) | undefined",
			"(string) => 1",
			"1",
			"{ (string): 1; (number): 2; } | undefined",
			"(() => 2) | undefined",
		]);

		// Optional here, the method may be absent, as the checker has it.
		expect(
			types(block("m?: number; n?: 1", "s.m; s.n;"), [
				"interface Settings { m(a: string): 1; n(): 1; n(a: 1): 2 }",
			]),
		).toEqual([
			"((string) => 1) | undefined",
			"{ (): 1; (1): 2; } | undefined",
		]);

		// A property of the script's, optional as the script writes it.
		expect(
			types(
				block(
					"m(a: string): 1; n?(a: string): 1; o?(): 2; r?(): 1",
					"s.m; s.n; s.o; s.r;",
				),
				[
					"interface Settings { m?: number; n: number; o: () => 1; r?: () => 2 }",
				],
			),
		).toEqual([
			"number | undefined",
			"number",
			"() => 1",
			"(() => 2) | undefined",
		]);

		// For the type arguments.
		expect(
			types(
				"export {};\ndeclare global { interface Box<T> { m: T; n?: T; p(): T } }\ndeclare const b: Box<string>; b.m; b.n; b.p;",
				["interface Box<T> { m?(a: T): 1; n(a: T): T; p: T[] }"],
			),
		).toEqual([
			"((string) => 1) | undefined",
			"((string) => string) | undefined",
			"string[]",
		]);
	});

	it("reads the script's where either side writes an accessor", () => {
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);
		const block = (members: string, uses: string): string =>
			`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; ${uses}`;

		// An accessor of the script's is the one read, whatever is here.
		expect(
			types(
				block(
					"p: 2; g?: 1; n(): 1; set o(v: string); q: 1; q(): 2",
					"s.p; s.g; s.n; s.o; s.q; s.r;",
				),
				[
					"interface Settings { get p(): 1; get g(): 1; get n(): number; get o(): 1; q: 3; get r(): 4; set r(v: 4) }",
				],
			),
		).toEqual(["1", "1", "number", "1", "3", "4"]);

		// A method of the script's, which an accessor here adds nothing to.
		expect(
			types(
				block(
					"get n(): number; get m(): 1; set m(v: 1); get o(): 3; get own(): 5",
					"s.n; s.n(); s.m; s.o; s.own;",
				),
				[
					"interface Settings { n(): 1; m?(): 2; o(): 1; o(a: string): 2 }",
				],
			),
		).toEqual([
			"() => 1",
			"1",
			"(() => 2) | undefined",
			"{ (): 1; (string): 2; }",
			"5",
		]);

		// For the type arguments.
		expect(
			types(
				"export {};\ndeclare global { interface Box<T> { n: number; get m(): T } }\ndeclare const b: Box<string>; b.n; b.m;",
				["interface Box<T> { get n(): T; m(a: T): T }"],
			),
		).toEqual(["string", "(string) => string"]);
	});

	it("reads a member the script only inherits as the block writes it", () => {
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);
		const block = (members: string, uses: string): string =>
			`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; ${uses}`;

		// What a type declares comes before what a base of it has.
		expect(
			types(
				block(
					'a: "x"; n(a: string): 2; o?: 3; get g(): 4',
					"s.a; s.n; s.o; s.g; s.q; s.n('a');",
				),
				[
					"interface Base { a: string; n(): 1; o: 3; g: number }\ninterface Settings extends Base { q: 1 }",
				],
			),
		).toEqual(['"x"', "(string) => 2", "3 | undefined", "4", "1", "2"]);

		// Through a base of a base, and for a class.
		expect(
			types(block("n(a: string): 2; p: 2", "s.n; s.p; s.own;"), [
				"interface A { n(): 1 }\ninterface Base extends A { p: 1 }\ninterface Settings extends Base { own: 1 }",
			]),
		).toEqual(["(string) => 2", "2", "1"]);
		expect(
			types(block("n(a: string): 2; p: 2", "s.n; s.p;"), [
				"class Base { n(): 1 { return 1 } p = 1 }\nclass Settings extends Base { own = 1 }",
			]),
		).toEqual(["(string) => 2", "2"]);

		// With the type arguments the reference gives.
		expect(
			types(
				`export {};\ndeclare global { interface Settings<T> { n(a: T): 2; p?: T } }\ndeclare const s: Settings<string>; s.n; s.p;`,
				[
					"interface Base<T> { n(): T; p: T }\ninterface Settings<T> extends Base<T> { own: 1 }",
				],
			),
		).toEqual(["(string) => 2", "string | undefined"]);
	});

	it("joins the methods a block writes before a property of the name", () => {
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);
		const block = (members: string, uses: string): string =>
			`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; ${uses}`;

		// The property is kept beside them and adds no signature.
		expect(
			types(block("n(a: string): 2; n: number", "s.n; s.n('a');"), [
				"interface Settings { n(): 1 }",
			]),
		).toEqual(["{ (): 1; (string): 2; }", "2"]);

		// A method after it is an error the checker leaves out.
		expect(
			types(
				block(
					"o(a: number): 2; o: 1; o(a: string): 3; m: number; m(a: string): 2",
					"s.o; s.m;",
				),
				["interface Settings { o(): 1; m(): 1 }"],
			),
		).toEqual(["{ (): 1; (number): 2; }", "() => 1"]);

		// Optional where one that is kept says so.
		expect(
			types(
				block(
					"n(a: string): 2; n?: number; n(a: number): 3; o?: 1; o(a: string): 3; m(a: string): 2; m: 1",
					"s.n; s.o; s.m;",
				),
				["interface Settings { n(): 1; o(): 1; m?(): 1 }"],
			),
		).toEqual([
			"{ (): 1; (string): 2; } | undefined",
			"(() => 1) | undefined",
			"{ (): 1; (string): 2; } | undefined",
		]);

		// Two declarations in the block are one run of members.
		expect(
			types(
				`export {};\ndeclare global { interface Settings { n(a: string): 2; o: 1 } interface Settings { n: number; n(a: number): 3; o(a: string): 2 } }\ndeclare const s: Settings; s.n; s.o;`,
				["interface Settings { n(): 1; o(): 1 }"],
			),
		).toEqual(["{ (): 1; (string): 2; }", "() => 1"]);
	});

	it("reads the one of a script's class and interface that writes the name", () => {
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);
		const block = (members: string, uses: string): string =>
			`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; ${uses}`;

		// Each record holds half of the members, and the one that
		// writes a name is the script's side of it.
		for (const script of [
			"class Settings { a = 1 }\ninterface Settings { n(): 1; p: 1 }",
			"interface Settings { n(): 1; p: 1 }\nclass Settings { a = 1 }",
		]) {
			expect(
				types(
					block(
						"n(a: string): 2; p: 2; a: 2; fresh: 3",
						's.n; s.p; s.a; s.fresh; s.n("a"); s.n();',
					),
					[script],
				),
			).toEqual([
				"{ (): 1; (string): 2; }",
				"1",
				"number",
				"3",
				"2",
				"1",
			]);
		}

		// A name both write is an overload or a repeat, read from neither.
		expect(
			types(block("m(a: boolean): 3; fresh: 3", "s.m; s.fresh; s.a;"), [
				"declare class Settings { a: 1; m(): 1 }\ninterface Settings { m(a: string): 2 }",
			]),
		).toEqual(["unknown", "3", "1"]);

		// Nor is any of the other's where a type parameter stands in it,
		// or one the first might inherit where the other has a base.
		expect(
			answers(
				"export {};\ndeclare global { interface Box<T> { n(a: T): 2; q: T } }\ndeclare const b: Box<string>; b.n; b.q; b.c;",
				["declare class Box<T> { c: T }\ninterface Box<T> { n(): T }"],
			).map(answer => answer.type),
		).toEqual(["unknown", "unknown", "string"]);
		expect(
			types(block("fresh: 3", "s.fresh; s.a; s.n; s.m;"), [
				"interface Base { m(): 1 }\ndeclare class Settings { a: 1 }\ninterface Settings extends Base { n(): 1 }",
			]),
		).toEqual(["unknown", "1", "() => 1", "unknown"]);
	});

	it("reads a member of a script's class and interface with no block", () => {
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);

		expect(
			types(
				"export {};\ndeclare const b: Box; b.n; b.p; b.c; b.cm; b.cm('a'); new Box().n; new Box().cm;",
				[
					"declare class Box { c: 1; cm(): 1 }\ninterface Box { n(): 1; p: 2; cm(a: string): 2 }",
				],
			),
		).toEqual([
			"() => 1",
			"2",
			"1",
			"{ (): 1; (string): 2; }",
			"2",
			"() => 1",
			"{ (): 1; (string): 2; }",
		]);
	});

	it("does not type a read of a member the two sides write another way", () => {
		const types = (code: string, scripts: string[]): string[] =>
			answers(code, scripts).map(answer => answer.type);
		const block = (members: string, uses: string): string =>
			`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; ${uses}`;

		// A method there, beside a method and an accessor here, and an
		// accessor there that only sets. A property that leads a method
		// here leaves the method there as it is.
		expect(
			types(
				block(
					"m: number; m(a: string): 2; n(a: string): 2; get n(): number; s: 6; t: 2",
					"s.m; s.n; s.s; s.t;",
				),
				[
					"interface Settings { m(a: number): 1; n(): 1; set s(v: 5); set t(v: string); get t(): 1 }",
				],
			),
		).toEqual(["(number) => 1", "unknown", "unknown", "unknown"]);

		// A method two scripts write, beside a property here.
		expect(
			types(block("m: number", "s.m;"), [
				"interface Settings { m?(a: string): 1 }",
				"interface Settings { m?(a: number): 2 }",
			]),
		).toEqual(["unknown"]);

		// A property two scripts write, which is the first's, and one
		// a script and another module's block write.
		expect(
			types(block("p: 3; q: 4", "s.p; s.q;"), [
				"interface Settings { p: 1 }",
				"interface Settings { p: 2 }",
			]),
		).toEqual(["unknown", "4"]);
		expect(
			types(block("p: 3", "s.p;"), [
				"interface Settings { p: 1 }",
				"export {};\ndeclare global { interface Settings { p: 2 } }",
			]),
		).toEqual(["unknown"]);

		// A parameter typed as a literal, which is tried first, is read.
		expect(
			types(block('m(a: "x"): 2', "s.m;"), [
				"interface Settings { m(a: string): 1 }",
			]),
		).toEqual(['{ (string): 1; ("x"): 2; }']);

		// Two scripts, or another module's block, that write it too.
		expect(
			types(block("m(a: string): 2", "s.m; s.m(1);"), [
				"interface Settings { m(a: number): 1 }",
				"interface Settings { m(a: boolean): 3 }",
			]),
		).toEqual(["unknown", "unknown"]);
		expect(
			types(block("m(a: string): 2", "s.m;"), [
				"interface Settings { m(a: number): 1 }",
				"export {};\ndeclare global { interface Settings { m(a: boolean): 3 } }",
			]),
		).toEqual(["unknown"]);

		// One the script's interface inherits, where another module's
		// block writes it too.
		expect(
			types(block("m(a: string): 2; p: 2", "s.m; s.p;"), [
				"interface Base { m(a: number): 1; p: 1 }\ninterface Settings extends Base { q: 1 }",
				"export {};\ndeclare global { interface Settings { m(a: boolean): 3; p: 3 } }",
			]),
		).toEqual(["unknown", "unknown"]);

		// A generic interface whose type parameters are named otherwise.
		// A parameter a type argument makes a literal is not written as
		// one, so the block's signature is still tried first.
		expect(
			types(
				"export {};\ndeclare global { interface Box<U> { m(a: string): U; p: U } }\ndeclare const s: Box<5>; s.m; s.p;",
				["interface Box<T> { m(a: number): T[]; p: T }"],
			),
		).toEqual(["unknown", "unknown"]);
		expect(
			types(
				"export {};\ndeclare global { interface Box<T> { m(a: number): 2 } }\ndeclare const s: Box<1>; s.m(1);",
				["interface Box<T> { m(a: T): 1 }"],
			),
		).toEqual(["2"]);

		// The library's interface.
		expect(
			types(
				'export {};\ndeclare global { interface Array<T> { at(a: string): 2 } }\ndeclare const s: number[]; s.at; s.at("x");',
				[],
			),
		).toEqual(["unknown", "unknown"]);
	});

	it("does not read a method whose overloads are not all known", () => {
		const read = (code: string, scripts: string[]): string => {
			const globals = scripts.map(text => typesOf(text));
			const parsed = parse(code, { source: true });
			const queries = new Types(typesOf(code, { globals }), parsed, {
				globals,
			});
			const statement = toAST(parsed).body.at(-1);

			return statement?.type === "ExpressionStatement"
				? queries.typeToStringById(
						queries.getPropertyTypeId(statement.expression, "m"),
					)
				: "";
		};
		const block = (members: string): string =>
			`export {};\ndeclare global { interface Settings { ${members} } }\ndeclare const s: Settings; s;`;
		const using = "export {};\ndeclare const s: Settings; s;";

		// Two scripts: the copy holds what the first of them writes.
		expect(
			read(using, [
				"interface Settings { m(a: number): number }",
				"interface Settings { m(a: symbol): symbol }",
			]),
		).toBe("unknown");
		expect(
			read(block("m(a: string): string"), [
				"interface Settings { m(a: number): number }",
				"interface Settings { m(a: symbol): symbol }",
			]),
		).toBe("unknown");

		// One script is the whole of it.
		expect(
			read(using, ["interface Settings { m(a: number): number }"]),
		).toBe("(number) => number");

		// Optional, beside a property, and a parameter typed as a literal.
		expect(
			read(block("m?(a: string): string"), [
				"interface Settings { m(a: number): number }",
			]),
		).toBe("unknown");
		expect(
			read(block("m: (a: string) => string"), [
				"interface Settings { m(a: number): number }",
			]),
		).toBe("unknown");
		expect(
			read(block("m(a: 1): string"), [
				"interface Settings { m(a: number): number }",
			]),
		).toBe("unknown");

		// Another module's block may add to it.
		expect(
			read(block("m(a: string): string"), [
				"interface Settings { m(a: number): number }",
				"export {};\ndeclare global { interface Settings { m(a: bigint): bigint } }",
			]),
		).toBe("unknown");
	});

	it("lists a block's index signatures after the scripts'", () => {
		const read = (code: string, script: string) => {
			const globals = [typesOf(script)];
			const parsed = parse(code, { source: true });
			const queries = new Types(typesOf(code, { globals }), parsed, {
				globals,
			});
			const body = toAST(parsed).body;
			const last = body[body.length - 1] as { expression: never };

			return {
				names: queries.getPropertyNames(last.expression),
				indexes: queries
					.getIndexSignatures(last.expression)
					?.map(
						index =>
							`${queries.typeToStringById(index.keyTypeId)}: ${queries.typeToStringById(index.typeId)}`,
					),
			};
		};

		expect(
			read(
				"export {};\ndeclare global { interface Settings { [k: string]: number; mine: 1 } }\ndeclare const s: Settings; s;",
				"interface Settings { theirs: 2 }",
			),
		).toEqual({ names: ["theirs", "mine"], indexes: ["string: number"] });
		expect(
			read(
				"export {};\ndeclare global { interface Settings { [k: number]: 2; mine: 1 } }\ndeclare const s: Settings; s;",
				"interface Settings { [k: string]: number; theirs: 2 }",
			),
		).toEqual({
			names: ["theirs", "mine"],
			indexes: ["string: number", "number: 2"],
		});
		expect(
			read(
				"export {};\ndeclare global { interface Settings { [k: number]: 2; mine: 1 } }\ndeclare global { interface Settings { [k: string]: number; more: 1 } }\ndeclare const s: Settings; s;",
				"interface Settings { theirs: 2 }",
			),
		).toEqual({
			names: ["theirs", "mine", "more"],
			indexes: ["number: 2", "string: number"],
		});
	});

	it("lists a block's members under a symbol after every name", () => {
		expect(
			listed(
				"export {};\ndeclare global { interface Settings { [Symbol.iterator](): void; mine: 1 } }\ndeclare const s: Settings; s;",
				["interface Settings { theirs: 2 }"],
			),
		).toEqual(["theirs", "mine", "[Symbol.iterator]"]);
		expect(
			listed(
				"export {};\ndeclare global { interface Settings { [Symbol.iterator](): void; mine: 1 } }\ndeclare const s: Settings; s;",
				[
					"interface Settings { [Symbol.toPrimitive](): void; theirs: 2 }",
				],
			),
		).toEqual([
			"theirs",
			"mine",
			"[Symbol.toPrimitive]",
			"[Symbol.iterator]",
		]);
		expect(
			listed(
				"export {};\ndeclare global { interface Settings { [Symbol.iterator](): void; mine: 1 } }\ndeclare global { interface Settings { [Symbol.toPrimitive](): void; more: 1 } }\ndeclare const s: Settings; s;",
				["interface Settings { theirs: 2 }"],
			),
		).toEqual([
			"theirs",
			"mine",
			"more",
			"[Symbol.iterator]",
			"[Symbol.toPrimitive]",
		]);
	});

	it("lists an interface both sides give the same type parameters", () => {
		const found = answers(
			`export {};
declare global { interface Settings<T, U extends string> { mine: T; more: U[] } }
declare const s: Settings<1, "a">; s; s.mine; s.theirs; s.more;
function f<Q>(q: Settings<Q, "b">) { return q; }`,
			[
				"interface Settings<T, U extends string> { theirs: [T, U] }",
				"interface Settings<T, U extends string> { last: T }",
			],
		);

		expect(found[0]).toEqual({
			type: 'Settings<1, "a">',
			names: ["theirs", "last", "mine", "more"],
		});
		expect(found.slice(1).map(answer => answer.type)).toEqual([
			"1",
			'[1, "a"]',
			'"a"[]',
		]);
	});

	it("does not list where the two sides' type parameters differ", () => {
		const cases: [string, string, string][] = [
			// Under other names they are no declaration of one interface.
			["<U>", "<T>", "<1>"],
			["<B, A>", "<A, B>", "<1, 2>"],
			["<T, U>", "<T>", "<1, 2>"],
			["", "<T>", "<1>"],
			["<T>", "", ""],
		];

		for (const [mine, theirs, written] of cases) {
			expect(
				listed(
					`export {};\ndeclare global { interface Settings${mine} { mine: 1 } }\ndeclare const s: Settings${written}; s;`,
					[`interface Settings${theirs} { theirs: 2 }`],
				),
			).toBeNull();
		}
	});

	it("lists what a block's interface extends after every own member", () => {
		const local =
			"export {};\ninterface Local { l: 1 }\ndeclare global { interface Settings extends Local { mine: 1 } }\ndeclare const s: Settings; s;";

		expect(listed(local, ["interface Settings { theirs: 2 }"])).toEqual([
			"theirs",
			"mine",
			"l",
		]);

		// The scripts' bases come before the block's.
		expect(
			listed(local, [
				"interface Base { b: 1 }\ninterface Settings extends Base { theirs: 2 }",
			]),
		).toEqual(["theirs", "mine", "b", "l"]);
		expect(
			listed(
				"export {};\ninterface L1 { l1: 1 } interface L2 { l2: 1 }\ndeclare global { interface Settings extends L1 { mine: 1 } }\ndeclare global { interface Settings extends L2 { more: 1 } }\ndeclare const s: Settings; s;",
				[
					"interface Base { b: 1 }\ninterface Settings extends Base { theirs: 2 }",
				],
			),
		).toEqual(["theirs", "mine", "more", "b", "l1", "l2"]);
	});

	it("lists a name a block's base shares with the rest once", () => {
		expect(
			listed(
				"export {};\ninterface Local { l: 1; theirs: 2; b: 1; mine: number }\ndeclare global { interface Settings extends Local { mine: 1 } }\ndeclare const s: Settings; s;",
				[
					"interface Base { b: 1; z: 2 }\ninterface Settings extends Base { theirs: 2 }",
				],
			),
		).toEqual(["theirs", "mine", "b", "z", "l"]);
	});

	it("lists a block's base that is a global, a class, or the library's", () => {
		expect(
			listed(
				"export {};\ndeclare global { interface Settings extends Other, Base { mine: 1 } }\ndeclare const s: Settings; s;",
				[
					"interface Base { b: 1; z: 2 }\ninterface Other { o: 1 }\ninterface Settings extends Base { theirs: 2 }",
				],
			),
		).toEqual(["theirs", "mine", "b", "z", "o"]);
		expect(
			listed(
				"export {};\nclass K { k = 1; m() {} }\ndeclare global { interface Settings extends K { mine: 1 } }\ndeclare const s: Settings; s;",
				["interface Settings { theirs: 2 }"],
			),
		).toEqual(["theirs", "mine", "k", "m"]);
		expect(
			listed(
				"export {};\ndeclare global { interface Settings extends Error { mine: 1 } }\ndeclare const s: Settings; s;",
				["interface Settings { theirs: 2 }"],
			),
		).toEqual(["theirs", "mine", "name", "message", "stack", "cause"]);
	});

	it("lists a generic block's base, and one with type arguments", () => {
		expect(
			listed(
				"export {};\ninterface Local<U> { l: U }\ndeclare global { interface Box<T> extends Local<T> { mine: T } }\ndeclare const s: Box<1>; s;",
				["interface Box<T> { theirs: T }"],
			),
		).toEqual(["theirs", "mine", "l"]);
		expect(
			listed(
				"export {};\ninterface Local<U> { l: U }\ndeclare global { interface Settings extends Local<string> { mine: 1 } }\ndeclare const s: Settings; s;",
				["interface Settings { theirs: 2 }"],
			),
		).toEqual(["theirs", "mine", "l"]);
	});

	it("reads a member of a block's base by its name", () => {
		const scripts = [
			"interface Base { b: 1 }\ninterface Settings extends Base { theirs: 2 }",
		].map(text => typesOf(text));
		const code =
			"export {};\ninterface Local { l: 3; b: 1 }\ndeclare global { interface Settings extends Local { mine: 1 } }\ndeclare const s: Settings; s;";
		const parsed = parse(code, { source: true });
		const queries = new Types(typesOf(code, { globals: scripts }), parsed, {
			globals: scripts,
		});
		const body = toAST(parsed).body;
		const last = body[body.length - 1] as { expression: never };
		const read = (name: string) =>
			queries.typeToStringById(
				queries.getPropertyTypeId(last.expression, name),
			);

		expect(["theirs", "mine", "b", "l"].map(read)).toEqual([
			"2",
			"1",
			"1",
			"3",
		]);
		expect(queries.getPropertyTypeId(last.expression, "none")).toBe(0);
	});

	it("does not list where the file declares the name elsewhere too", () => {
		expect(
			listed(
				"export {};\ndeclare global { interface Settings { mine: 1 } }\nnamespace N { export interface Settings { n: 1 } }\ndeclare const s: Settings; s;",
				["interface Settings { theirs: 2 }"],
			),
		).toBeNull();
	});

	it("does not list a script's own declaration of a global", () => {
		const scripts = ["interface Settings { a: 1 }"];

		expect(
			listed(
				"interface Settings { c: 1 }\ndeclare const s: Settings; s;",
				scripts,
			),
		).toBeNull();
		expect(
			answers(
				"class Settings { c = 1 }\ndeclare const s: Settings; s; new Settings();",
				scripts,
			).map(answer => answer.names),
		).toEqual([null, null]);
		// A name no script given declares is the file's alone.
		expect(
			listed(
				"interface Mine { c: 1 }\ndeclare const s: Mine; s;",
				scripts,
			),
		).toEqual(["c"]);
	});
});
