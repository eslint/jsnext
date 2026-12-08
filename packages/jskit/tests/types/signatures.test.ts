/**
 * @fileoverview What the analysis records of signatures and of the members
 * that declare them, and the queries that read it back.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	AstReader,
	inferTypes,
	NODE_KIND_NAMES,
	parse,
	toAST,
	TMF_GETTER,
	TMF_METHOD,
	TMF_OPTIONAL,
	TMF_PRIVATE,
	TMF_PROTECTED,
	TMF_READONLY,
	TMF_STATIC,
	toTypeTree,
	Types,
	TYPE_NONE,
} from "../../src/index.js";

/** A program's queries, and the expression its last statement is. */
interface Asked {
	queries: Types;
	node: never;
}

/**
 * Analyzes a program and finds the expression of one of its statements.
 * @param code The source text.
 * @param statement Which top-level statement to take, the last by default.
 * @returns The queries and the statement's expression.
 */
function ask(code: string, statement = -1): Asked {
	const parsed = parse(code, { source: true });
	const queries = new Types(
		inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
		parsed,
	);
	const body = toAST(parsed).body;
	const at = statement < 0 ? body.length + statement : statement;

	return {
		queries,
		node: (body[at] as unknown as { expression: never }).expression,
	};
}

/**
 * Renders signatures the way a function type is rendered.
 * @param queries The program's queries.
 * @param signatures The signatures' type IDs.
 * @returns One rendering for each.
 */
function rendered(queries: Types, signatures: number[]): string[] {
	return signatures.map(
		signature =>
			`(${queries
				.parameterTypeIdsById(signature)
				.map(type => queries.typeToStringById(type))
				.join(", ")}) => ${queries.typeToStringById(
				queries.returnTypeIdById(signature),
			)}`,
	);
}

describe("call signatures", () => {
	/**
	 * The call signatures of the last statement's expression.
	 * @param code The source text.
	 * @returns One rendering for each signature.
	 */
	function calls(code: string): string[] {
		const { queries, node } = ask(code);

		return rendered(queries, queries.getCallSignatures(node));
	}

	it("lists one signature for a function", () => {
		expect(calls(`function f(a: string): number { return 1; } f;`)).toEqual(
			["(string) => number"],
		);
		expect(calls(`const f = (a: boolean): void => {}; f;`)).toEqual([
			"(boolean) => void",
		]);
		expect(calls(`declare const f: (a: string) => number; f;`)).toEqual([
			"(string) => number",
		]);
	});

	it("lists every overload of an overloaded function, as written", () => {
		expect(
			calls(
				`function f(a: string): string;
				function f(a: number): number;
				function f(a: any): any { return a; }
				f;`,
			),
		).toEqual(["(string) => string", "(number) => number"]);
		expect(
			calls(
				`interface I { m(a: string): 1; m(a: number): 2; }
				declare const i: I;
				i.m;`,
			),
		).toEqual(["(string) => 1", "(number) => 2"]);
	});

	it("lists the call signatures of an interface and a type literal", () => {
		expect(
			calls(`interface F { (x: number): string } declare const f: F; f;`),
		).toEqual(["(number) => string"]);
		expect(
			calls(
				`type G = { (x: number): string; (x: string): number; p: number };
				declare const g: G;
				g;`,
			),
		).toEqual(["(number) => string", "(string) => number"]);
	});

	it("reads a name for a function type and an inherited signature", () => {
		expect(
			calls(`type Fn = (a: string) => number; declare const f: Fn; f;`),
		).toEqual(["(string) => number"]);
		expect(
			calls(
				`interface Base { (x: number): string }
				interface Derived extends Base { p: number }
				declare const d: Derived;
				d;`,
			),
		).toEqual(["(number) => string"]);
	});

	it("lists none for what is not known to be called", () => {
		expect(calls(`declare const o: { p: number }; o;`)).toEqual([]);
		expect(calls(`declare const s: string; s;`)).toEqual([]);
		expect(calls(`declare const u: unknown; u;`)).toEqual([]);
		expect(calls(`class C {} C;`)).toEqual([]);
		expect(
			calls(`interface I { p: number } declare const i: I; i;`),
		).toEqual([]);
		expect(
			calls(`declare const f: (() => string) | (() => number); f;`),
		).toEqual([]);
		expect(calls(`declare const m: Map<string, number>; m;`)).toEqual([]);
		expect(calls(`nothing;`)).toEqual([]);
	});

	it("says nothing of a type that is not one signature", () => {
		const { queries, node } = ask(
			`function f(a: string): string;
			function f(a: number): number;
			function f(a: any): any { return a; }
			f;`,
		);
		const overloaded = queries.getTypeId(node);

		expect(queries.parameterTypeIdsById(overloaded)).toEqual([]);
		expect(queries.returnTypeIdById(overloaded)).toBe(TYPE_NONE);
		expect(queries.parameterTypeIdsById(TYPE_NONE)).toEqual([]);
		expect(queries.returnTypeIdById(TYPE_NONE)).toBe(TYPE_NONE);
	});
});

describe("construct signatures", () => {
	/**
	 * The construct signatures of the last statement's expression.
	 * @param code The source text.
	 * @returns One rendering for each signature.
	 */
	function constructs(code: string): string[] {
		const { queries, node } = ask(code);

		return rendered(queries, queries.getConstructSignatures(node));
	}

	it("lists the construct signatures of an interface", () => {
		expect(
			constructs(
				`interface W { w: 1 }
				interface Maker { new (x: string): W; new (x: number): W }
				declare const m: Maker;
				m;`,
			),
		).toEqual(["(string) => W", "(number) => W"]);
	});

	it("lists a constructor type written out as its own signature", () => {
		expect(
			constructs(
				`interface W { w: 1 }
				declare const m: new (x: string) => W;
				m;`,
			),
		).toEqual(["(string) => W"]);
	});

	it("lists none for a function, a class, or a plain object", () => {
		expect(constructs(`function f() {} f;`)).toEqual([]);
		expect(constructs(`class C { constructor(a: string) {} } C;`)).toEqual(
			[],
		);
		expect(constructs(`declare const o: { p: number }; o;`)).toEqual([]);
		expect(
			constructs(
				`interface F { (x: number): string } declare const f: F; f;`,
			),
		).toEqual([]);
	});

	it("keeps a constructor type out of the call signatures", () => {
		const { queries, node } = ask(
			`interface W { w: 1 } declare const m: new (x: string) => W; m;`,
		);

		expect(queries.getCallSignatures(node)).toEqual([]);
	});
});

describe("a property read through type arguments", () => {
	/**
	 * The type of a property of the last statement's expression.
	 * @param code The source text.
	 * @param name The property's name.
	 * @returns The property's type, rendered.
	 */
	function property(code: string, name: string): string {
		const { queries, node } = ask(code);

		return queries.typeToStringById(queries.getPropertyTypeId(node, name));
	}

	it("answers with the argument written for a type parameter", () => {
		const box = `class Box<T, U = number> { value!: T; other!: U; list!: T[]; n!: number }`;

		expect(
			property(`${box} declare const b: Box<string>; b;`, "value"),
		).toBe("string");
		expect(
			property(
				`${box} declare const b: Box<string, boolean>; b;`,
				"other",
			),
		).toBe("boolean");
		expect(property(`${box} declare const b: Box<string>; b;`, "n")).toBe(
			"number",
		);
		expect(
			property(
				`interface I<T> { v: T } declare const i: I<"a" | "b">; i;`,
				"v",
			),
		).toBe(`"a" | "b"`);
	});

	it("answers with a default, and with nothing where there is none", () => {
		const box = `class Box<T, U = number> { value!: T; other!: U }`;

		expect(
			property(`${box} declare const b: Box<string>; b;`, "other"),
		).toBe("number");
		expect(property(`${box} const b = new Box(); b;`, "value")).toBe(
			"unknown",
		);
	});

	it("reads through a base written with arguments, and an alias", () => {
		expect(
			property(
				`class A<T> { v!: T }
				class B extends A<string> {}
				declare const b: B;
				b;`,
				"v",
			),
		).toBe("string");
		expect(
			property(
				`class A<U> { v!: U }
				class B<T> extends A<T> {}
				declare const b: B<number>;
				b;`,
				"v",
			),
		).toBe("number");
		expect(
			property(
				`class Box<T> { value!: T }
				type SB = Box<string>;
				declare const b: SB;
				b;`,
				"value",
			),
		).toBe("string");
		expect(
			property(
				`interface Inner<T> { v: T }
				type Outer<T> = Inner<T>;
				declare const o: Outer<boolean>;
				o;`,
				"v",
			),
		).toBe("boolean");
	});

	it("puts an argument where a type holds the parameter deeper", () => {
		expect(
			property(
				`class Box<T> { list!: T[] } declare const b: Box<string>; b;`,
				"list",
			),
		).toBe("string[]");

		// Through a base whose arguments mention the type's own parameter.
		expect(
			property(
				`interface Gen<T> { a: T | 1; [Symbol.iterator](): Iterator<T> }
				interface Sub<U> extends Gen<U[]> { s: U }
				declare const sub: Sub<number>;
				sub;`,
				"a",
			),
		).toBe("number[] | 1");
		expect(
			property(
				`interface Gen<T> { [Symbol.iterator](): Iterator<T> }
				interface Sub<U> extends Gen<U[]> { s: U }
				declare const sub: Sub<number>;
				sub;`,
				"[Symbol.iterator]",
			),
		).toBe("() => Iterator<number[]>");
	});

	it("leaves a type it cannot write out with the argument as declared", () => {
		// A method with type parameters of its own keeps them.
		expect(
			property(
				`class Box<T> { map<U>(f: (x: T) => U): U { return f(null!); } } declare const b: Box<string>; b;`,
				"map",
			),
		).toBe("((string) => U) => U");

		// A parameter nothing is inferred for is `unknown`, as the checker has it.
		expect(
			property(
				`class Box<T> { list!: T[]; one!: T } const b = new Box(); b;`,
				"list",
			),
		).toBe("unknown[]");
	});

	it("still reads a plain member, a missing one, and no type at all", () => {
		expect(
			property(`interface P { k: string } declare const p: P; p;`, "k"),
		).toBe("string");
		expect(
			property(`interface P { k: string } declare const p: P; p;`, "z"),
		).toBe("unknown");
		expect(
			property(
				`interface Q { [key: string]: number; k: string }
				declare const q: Q;
				q;`,
				"k",
			),
		).toBe("string");
		expect(property(`nothing;`, "k")).toBe("unknown");
		expect(
			property(
				`class Box<T> { value!: T } class Box2<T> extends Box<T> {}
				declare const b: Box2<string>;
				b;`,
				"missing",
			),
		).toBe("unknown");
	});
});

describe("where a member was declared", () => {
	/**
	 * The node that declares a property of the last statement's
	 * expression.
	 * @param code The source text.
	 * @param name The property's name.
	 * @returns The node's type and text, or `null`.
	 */
	function declaration(code: string, name: string): string | null {
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const reader = new AstReader(parsed);
		const body = toAST(parsed).body;
		const last = body[body.length - 1] as unknown as { expression: never };
		const node = queries.getPropertyDeclaration(last.expression, name);

		return node === null
			? null
			: `${NODE_KIND_NAMES[reader.kind(node)]}: ${code.slice(
					reader.start(node),
					reader.end(node),
				)}`;
	}

	it("names the signature an interface or a type literal wrote", () => {
		const code = `interface I { a: string; m(x: number): void; readonly [k: string]: unknown }
		declare const i: I; i;`;

		expect(declaration(code, "a")).toBe("TSPropertySignature: a: string;");
		expect(declaration(code, "m")).toBe(
			"TSMethodSignature: m(x: number): void;",
		);
		expect(declaration(`declare const o: { p: 1 }; o;`, "p")).toBe(
			"TSPropertySignature: p: 1",
		);
	});

	it("names the member of a class, and a parameter property", () => {
		const code = `class C {
			f = 1;
			m() {}
			get g() { return 1; }
			static s = "";
			constructor(public p: string, q: number) {}
		}
		declare const c: C;`;

		expect(declaration(`${code} c;`, "f")).toBe(
			"PropertyDefinition: f = 1;",
		);
		expect(declaration(`${code} c;`, "m")).toBe("MethodDefinition: m() {}");
		expect(declaration(`${code} c;`, "g")).toBe(
			"MethodDefinition: get g() { return 1; }",
		);
		expect(declaration(`${code} c;`, "p")).toBe(
			"TSParameterProperty: public p: string",
		);
		expect(declaration(`${code} c;`, "q")).toBeNull();
		expect(declaration(`${code} C;`, "s")).toBe(
			`PropertyDefinition: static s = "";`,
		);
	});

	it("names the first of a method's overloads, and a base's member", () => {
		expect(
			declaration(
				`interface I { m(a: string): 1; m(a: number): 2 }
				declare const i: I; i;`,
				"m",
			),
		).toBe("TSMethodSignature: m(a: string): 1;");
		expect(
			declaration(
				`class A { v = 1 } class B extends A {} declare const b: B; b;`,
				"v",
			),
		).toBe("PropertyDefinition: v = 1");
	});

	it("names an object literal's property and an enum's member", () => {
		expect(declaration(`const o = { k: 1, m() {} }; o;`, "k")).toBe(
			"Property: k: 1",
		);
		expect(declaration(`const o = { k: 1, m() {} }; o;`, "m")).toBe(
			"Property: m() {}",
		);
		expect(declaration(`enum E { A, B = 2 } E;`, "B")).toBe(
			"TSEnumMember: B = 2",
		);
	});

	it("keeps the node through type arguments, a rest, and a namespace", () => {
		expect(
			declaration(
				`class Box<T> { value!: T } declare const b: Box<string>; b;`,
				"value",
			),
		).toBe("PropertyDefinition: value!: T");
		expect(
			declaration(
				`declare const o: { a: 1; b: 2 }; const { a, ...rest } = o; rest;`,
				"b",
			),
		).toBe("TSPropertySignature: b: 2");
		expect(declaration(`namespace N { export const v = 1; } N;`, "v")).toBe(
			"Identifier: v",
		);
	});

	it("names nothing for an unknown member or one declared elsewhere", () => {
		expect(declaration(`declare const o: { p: 1 }; o;`, "z")).toBeNull();
		expect(
			declaration(`declare const s: string[]; s;`, "length"),
		).toBeNull();
		expect(declaration(`nothing;`, "p")).toBeNull();
	});

	it("lists the declaring node in the JSON view", () => {
		const code = `interface I { a: string } declare const i: I;`;
		const parsed = parse(code, { source: true });
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = toTypeTree(inferTypes(parsed, scope), parsed, scope);
		const record = tree.types.find(type => type.name === "I")!;

		expect(record.members).toEqual([
			{
				name: "a",
				type: expect.any(Number),
				flags: [],
				node: { type: "TSPropertySignature", start: 14, end: 23 },
			},
		]);
	});
});

describe("how a class member was written", () => {
	const code = `class P {
		private a = 1;
		protected b = "";
		public d = 1;
		#f = 2;
		readonly r?: string;
		private m() {}
		protected get g() { return 1; }
		static c = true;
		private static s() {}
		static #e = 1;
		static [key: string]: unknown;
		constructor(private pp: string, protected readonly qq: number, public rr = 1, plain: boolean) {}
	}
	declare const p: P;`;

	/**
	 * The flags of a property of the last statement's expression.
	 * @param program The source text.
	 * @param name The property's name.
	 * @returns The member's flags.
	 */
	function flags(program: string, name: string): number {
		const { queries, node } = ask(program);

		return queries.getPropertyFlags(node, name);
	}

	it("marks private and protected instance members", () => {
		expect(flags(`${code} p;`, "a")).toBe(TMF_PRIVATE);
		expect(flags(`${code} p;`, "b")).toBe(TMF_PROTECTED);
		expect(flags(`${code} p;`, "d")).toBe(0);
		expect(flags(`${code} p;`, "#f")).toBe(0);
		expect(flags(`${code} p;`, "r")).toBe(TMF_READONLY | TMF_OPTIONAL);
		expect(flags(`${code} p;`, "m")).toBe(TMF_METHOD | TMF_PRIVATE);
		expect(flags(`${code} p;`, "g")).toBe(TMF_GETTER | TMF_PROTECTED);
	});

	it("marks a parameter property with its access", () => {
		expect(flags(`${code} p;`, "pp")).toBe(TMF_PRIVATE);
		expect(flags(`${code} p;`, "qq")).toBe(TMF_PROTECTED | TMF_READONLY);
		expect(flags(`${code} p;`, "rr")).toBe(0);
		expect(flags(`${code} p;`, "plain")).toBe(0);
	});

	it("marks static members, on the class's own name", () => {
		expect(flags(`${code} P;`, "c")).toBe(TMF_STATIC);
		expect(flags(`${code} P;`, "s")).toBe(
			TMF_METHOD | TMF_PRIVATE | TMF_STATIC,
		);
		expect(flags(`${code} P;`, "#e")).toBe(TMF_STATIC);
		expect(flags(`${code} p;`, "c")).toBe(0);
		expect(flags(`${code} P;`, "a")).toBe(0);
	});

	it("names the flags in the JSON view, a static index signature too", () => {
		const parsed = parse(code, { source: true });
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = toTypeTree(inferTypes(parsed, scope), parsed, scope);
		const named = (shape: string): string[] =>
			tree.types
				.find(type => type.name === "P" && type.shape.includes(shape))!
				.members.map(
					member => `${member.name}: ${member.flags.join(" ")}`,
				);

		expect(named("class")).toEqual([
			"a: private",
			"b: protected",
			"d: ",
			"#f: ",
			"r: optional readonly",
			"m: method private",
			"g: getter protected",
			"pp: private",
			"qq: readonly protected",
			"rr: ",
		]);
		expect(named("constructor")).toEqual([
			"c: static",
			"s: method private static",
			"#e: static",
			"null: index-string static",
		]);
	});

	it("leaves an interface's and an object's members unmarked", () => {
		expect(flags(`interface I { a: 1 } declare const i: I; i;`, "a")).toBe(
			0,
		);
		expect(flags(`const o = { m() {} }; o;`, "m")).toBe(TMF_METHOD);
		expect(flags(`nothing;`, "a")).toBe(0);
	});
});

describe("a parameter typed by its default", () => {
	/**
	 * The type of the last statement's expression, rendered.
	 * @param code The source text.
	 * @returns The rendering.
	 */
	function typeOf(code: string): string {
		const { queries, node } = ask(code);

		return queries.typeToString(node);
	}

	it("is stated in the function's signature", () => {
		expect(typeOf(`function f(x = 1, y = "a") { return x; } f;`)).toBe(
			"(number, string) => number",
		);
		expect(typeOf(`const f = (a = true) => a; f;`)).toBe(
			"(boolean) => boolean",
		);
		expect(
			typeOf(
				`class K { m(p = 1, q?: string) { return p; } }
				declare const k: K;
				k.m;`,
			),
		).toBe("(number, string | undefined) => number");
	});

	it("keeps an asserted literal and reads another parameter", () => {
		expect(typeOf(`function f(a = "x" as const, n = [1, 2]) {} f;`)).toBe(
			`("x", number[]) => void`,
		);
		expect(typeOf(`function g<T>(a: T, b = a) { return b; } g;`)).toBe(
			"(T, T) => T",
		);
	});

	it("leaves the place empty where the default says nothing", () => {
		expect(typeOf(`function f(a = unknownName) {} f;`)).toBe("(?) => void");
		expect(typeOf(`function f({ b } = { b: 1 }) {} f;`)).toBe(
			"(?) => void",
		);
		expect(typeOf(`function f(a: string = "x") {} f;`)).toBe(
			"(string) => void",
		);
	});

	it("is listed as a parameter's type and marked optional", () => {
		const { queries, node } = ask(`function f(a: string, b = 1) {} f;`);
		const [signature] = queries.getCallSignatures(node);

		expect(
			queries
				.parameterTypeIdsById(signature)
				.map(type => queries.typeToStringById(type)),
		).toEqual(["string", "number"]);
	});
});

describe("what is read off an any", () => {
	/**
	 * The types of a program's expression statements, by their text.
	 * @param code The source text.
	 * @returns Each statement's expression and its rendered type.
	 */
	function statements(code: string): Record<string, string> {
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const out: Record<string, string> = {};

		for (const statement of toAST(parsed).body) {
			if (statement.type === "ExpressionStatement") {
				const expression = statement.expression as unknown as {
					start: number;
					end: number;
				};

				out[code.slice(expression.start, expression.end)] =
					queries.typeToString(expression as never);
			}
		}

		return out;
	}

	it("is any, by a name, a key, or an optional chain", () => {
		expect(
			statements(
				`declare const x: any;
				x.foo; x.foo.bar; x[0]; x["k"]; x?.foo; x?.a.b;`,
			),
		).toEqual({
			"x.foo": "any",
			"x.foo.bar": "any",
			"x[0]": "any",
			'x["k"]': "any",
			"x?.foo": "any",
			"x?.a.b": "any",
		});
	});

	it("is any when called, constructed, or used as a tag", () => {
		expect(
			statements(
				`declare const x: any;
				x(); x(1, "a"); x.foo(); x?.(); new x(); new x.K(1); x\`t\`;`,
			),
		).toEqual({
			"x()": "any",
			'x(1, "a")': "any",
			"x.foo()": "any",
			"x?.()": "any",
			"new x()": "any",
			"new x.K(1)": "any",
			"x`t`": "any",
		});
	});

	it("is any through a name for it, a member, and a pattern", () => {
		expect(
			statements(
				`type A = any;
				declare const y: A;
				declare const o: { p: any; q: string };
				declare const z: any;
				const { a, b: { c } } = z;
				y.z; y(1); o.p.r; o.p(); o.q; a; c; JSON.parse("1").k;`,
			),
		).toEqual({
			"y.z": "any",
			"y(1)": "any",
			"o.p.r": "any",
			"o.p()": "any",
			"o.q": "string",
			a: "any",
			c: "any",
			'JSON.parse("1").k': "any",
		});
	});

	it("still types the arguments of a call of an any", () => {
		const types = statements(
			`declare const x: any; declare const s: string;
			x(s.length, () => s);
			s.length;`,
		);

		expect(types["s.length"]).toBe("number");
	});

	it("says nothing of a read off what is not known at all", () => {
		expect(statements(`missing.x; missing(); new missing();`)).toEqual({
			"missing.x": "unknown",
			"missing()": "unknown",
			"new missing()": "unknown",
		});
		expect(
			statements(
				`declare const u: unknown; declare const n: never; u; n;`,
			),
		).toEqual({ u: "unknown", n: "never" });
	});
});

describe("a call written before its function is typed", () => {
	/**
	 * The type of every call in a program, by the call's text.
	 * @param code The source text.
	 * @returns Each call's rendered type; the first call of a text wins.
	 */
	function calls(code: string): Record<string, string> {
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const reader = new AstReader(parsed);
		const out: Record<string, string> = {};

		for (let node = 1; node < reader.nodeCount; node++) {
			if (NODE_KIND_NAMES[reader.kind(node)] === "CallExpression") {
				out[code.slice(reader.start(node), reader.end(node))] ??=
					queries.typeToString(node);
			}
		}

		return out;
	}

	it("is typed by a function declared with a name further down", () => {
		expect(
			calls(
				`function early() { return late(); }
				const late = () => 1;
				early();`,
			),
		).toEqual({ "late()": "number", "early()": "number" });
		expect(
			calls(
				`function early() { return late(); }
				const late = function (): string { return ""; };`,
			),
		).toEqual({ "late()": "string" });
	});

	it("is typed by a declaration and a method further down", () => {
		expect(
			calls(
				`function early() { return late(); }
				const k = 5;
				function late() { return k; }
				early();`,
			),
		).toEqual({ "late()": "number", "early()": "number" });
		expect(
			calls(
				`class C {
					m() { return this.n(); }
					n() { return 1; }
					o = () => this.p();
					p() { return "s"; }
				}
				declare const c: C;
				c.m(); c.o();`,
			),
		).toEqual({
			"this.n()": "number",
			"this.p()": "string",
			"c.m()": "number",
			"c.o()": "string",
		});
	});

	it("settles one function after another", () => {
		expect(
			calls(
				`function a() { return b(); }
				function b() { return c(); }
				const c = () => d();
				function d() { return [1]; }
				a();`,
			),
		).toEqual({
			"b()": "number[]",
			"c()": "number[]",
			"d()": "number[]",
			"a()": "number[]",
		});
	});

	it("is the plain value of a predicate, and may stop short", () => {
		expect(
			calls(
				`function test(x: unknown) { return isString(x); }
				const isString = (x: unknown): x is string => typeof x === "string";
				function maybe(o?: { f: number }) { return o?.f.toFixed(); }
				function chained(g?: { h: null }) { return g?.h ?? late(); }
				const late = () => 1;
				function short() { return opt?.(); }
				declare const opt: undefined | (() => string);`,
			),
		).toMatchObject({ "isString(x)": "boolean", "late()": "number" });
	});

	it("types a generic callee declared further down, and leaves a method that returns a type parameter", () => {
		expect(
			calls(
				`function gen<T>(x: T) { return wrap(x); }
				function wrap<U>(y: U) { return y; }
				class G<T> { v!: T; a() { return this.b(); } b() { return this.v; } }
				function typed() { return late<string>(); }
				const late = <V>() => [] as V[];`,
			),
		).toEqual({
			"wrap(x)": "T",
			"this.b()": "unknown",
			"late<string>()": "string[]",
		});
	});

	it("leaves a function that calls itself, and what is no function", () => {
		expect(
			calls(
				`function rec() { return rec2(); }
				function rec2() { return rec(); }
				function other() { return notYet(); }
				const notYet = Math.random() > 0.5 ? () => 1 : () => "a";
				function nope() { return value(); }
				let value;
				function ends(flag: boolean) { if (flag) { return late(); } }
				const late = () => 1;
				ends(true);`,
			),
		).toMatchObject({
			"rec2()": "unknown",
			"rec()": "unknown",
			"notYet()": "unknown",
			"value()": "unknown",
			"late()": "number",
			"ends(true)": "number | undefined",
		});
	});

	it("types what is worked out from the call", () => {
		const parsed = parse(
			`function uses() { const v = late(); return v; }
			const late = () => 1;
			uses();`,
			{ source: true },
		);
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const last = toAST(parsed).body[2] as unknown as { expression: never };

		expect(queries.typeToString(last.expression)).toBe("number");
	});
});

describe("the expression this", () => {
	/**
	 * The types of every expression statement in a program, however deep,
	 * by the expression's text, and the program's queries.
	 * @param code The source text.
	 * @returns Each expression's rendered type, and the queries with the
	 *      expressions themselves.
	 */
	function deep(code: string): {
		types: Record<string, string>;
		queries: Types;
		nodes: Record<string, never>;
	} {
		const parsed = parse(code, { source: true });
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
			parsed,
		);
		const types: Record<string, string> = {};
		const nodes: Record<string, never> = {};

		(function walk(value: unknown): void {
			if (Array.isArray(value)) {
				value.forEach(walk);
			} else if (value !== null && typeof value === "object") {
				const node = value as {
					type?: string;
					expression?: { start: number; end: number };
				};

				if (node.type === "ExpressionStatement" && node.expression) {
					const text = code.slice(
						node.expression.start,
						node.expression.end,
					);

					types[text] = queries.typeToString(
						node.expression as never,
					);
					nodes[text] = node.expression as never;
				}

				Object.values(value).forEach(walk);
			}
		})(toAST(parsed));

		return { types, queries, nodes };
	}

	const code = `class A {
		v = 1;
		n: string | null = null;
		self() { this; const me = this; me; me.v; this.v; return this; }
		other() { return this.self(); }
		arrow = () => this;
		get g() { return this; }
		list = [this];
		static s() { this; return this; }
		[Symbol.iterator](): Iterator<number> { return [1][Symbol.iterator](); }
		loop() { for (const x of this) { x; } return [...this]; }
		opt() { return this?.v; }
		des() { const { v } = this; v; }
		inner() { return function () { this; }; }
	}
	class B extends A { own() { return this.self(); } }
	declare const a: A;
	declare const b: B;
	a.self(); b.self(); a.other(); a.arrow(); a.g; a.list; A.s(); b.own(); a.loop(); a.opt();`;

	it("is the this type in a class's own methods and fields", () => {
		const { types } = deep(code);

		expect(types.this).toBe("unknown");
		expect(types.me).toBe("this");
		expect(types["me.v"]).toBe("number");
		expect(types["this.v"]).toBe("number");
		expect(types.x).toBe("number");
		expect(types.v).toBe("number");
	});

	it("is the type of what a method returning it is called on", () => {
		expect(deep(code).types).toMatchObject({
			"a.self()": "A",
			"b.self()": "B",
			"a.other()": "A",
			"a.arrow()": "A",
			"a.g": "A",
			"a.list": "A[]",
			"b.own()": "B",
		});
	});

	it("is still the constructor in a static member", () => {
		expect(deep(code).types["A.s()"]).toBe("typeof A");
		expect(deep(`class S { static s() { this; } }`).types.this).toBe(
			"typeof S",
		);
	});

	it("is iterated and read as the class is, and is never undefined", () => {
		expect(deep(code).types).toMatchObject({
			"a.loop()": "number[]",
			"a.opt()": "number",
		});
	});

	it("answers every predicate as the class's instance does", () => {
		const { queries, nodes, types } = deep(
			`class A {
				then(f: () => void) {}
				m() { this; }
			}
			class L extends Array<number> { m() { this.length; } }
			function f<T extends string, U, V extends string[], W extends null>(t: T, u: U, v: V, w: W) { t; u; v; w; }`,
		);

		expect(types.this).toBe("this");
		expect(queries.isTypeOf(nodes.this, "object")).toBe(true);
		expect(queries.isTypeOf(nodes.this, "function")).toBe(false);
		expect(queries.isAwaitable(nodes.this)).toBe(true);
		expect(queries.isNullish(nodes.this)).toBe(false);
		expect(queries.getTypeName(nodes.this)).toBe("this");
		expect(
			queries.typeToStringById(
				queries.getPropertyTypeId(nodes.this, "then"),
			),
		).toBe("(() => void) => void");
		expect(
			queries.typeToStringById(queries.getConstrainedTypeId(nodes.this)),
		).toBe("A");

		// So does any type parameter with a constraint, and none without.
		expect(queries.isTypeOf(nodes.t, "string")).toBe(true);
		expect(queries.isTypeOf(nodes.u, "string")).toBe(false);
		expect(queries.isArray(nodes.v)).toBe(true);
		expect(queries.isTuple(nodes.v)).toBe(false);
		expect(
			queries.typeToStringById(queries.getElementTypeId(nodes.v)),
		).toBe("string");
		expect(queries.isNullish(nodes.w)).toBe(true);
		expect(queries.isNullish(nodes.u)).toBe(false);
		expect(queries.isArray(nodes.u)).toBe(false);
		expect(queries.getCallSignatures(nodes.u)).toEqual([]);
	});

	it("is what the code around it made it outside a class's members", () => {
		const { types } = deep(
			`class A { inner() { return function () { this; }; } }
			const o = { n: 1, m() { this.n; } };`,
		);

		expect(types.this).toBe("unknown");
		expect(types["this.n"]).toBe("number");
	});

	it("uses the this type a class wrote for itself", () => {
		const { types } = deep(
			`class A { self(): this { this; return this; } }
			declare const a: A;
			a.self();`,
		);

		expect(types.this).toBe("this");
		expect(types["a.self()"]).toBe("A");
	});
});

describe("a this parameter", () => {
	it("is left out of a signature's parameters and read on its own", () => {
		const { queries, node } = ask(
			"interface I { v: string } function f(this: I, a: number) { return this; } f;",
		);
		const [signature] = queries.getCallSignatures(node);

		expect(
			queries
				.parameterTypeIdsById(signature)
				.map(type => queries.typeToStringById(type)),
		).toEqual(["number"]);
		expect(
			queries.typeToStringById(
				queries.thisParameterTypeIdById(signature),
			),
		).toBe("I");
		expect(
			queries.typeToStringById(queries.returnTypeIdById(signature)),
		).toBe("I");
	});

	it("is none for a signature that declares none, and for no signature", () => {
		const { queries, node } = ask(
			"function f(a: number) {} function g() {} [f, g, 1];",
		);
		const elements = (node as unknown as { elements: never[] }).elements;
		const [f] = queries.getCallSignatures(elements[0]);
		const [g] = queries.getCallSignatures(elements[1]);

		expect(queries.thisParameterTypeIdById(f)).toBe(TYPE_NONE);
		expect(queries.thisParameterTypeIdById(g)).toBe(TYPE_NONE);
		expect(
			queries.thisParameterTypeIdById(queries.getTypeId(elements[2])),
		).toBe(TYPE_NONE);
		expect(queries.parameterTypeIdsById(g)).toEqual([]);
	});
});
