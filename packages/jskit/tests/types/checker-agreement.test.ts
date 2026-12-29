/**
 * @fileoverview Places where the analysis once answered differently from
 * `ts.TypeChecker` about a type the program states outright, and what it
 * answers now.
 */

import { describe, expect, it } from "vitest";
import {
	TMF_READONLY,
	TM_FLAGS,
	TYF_ANY,
	TYF_BIGINT,
	TYF_BIGINT_LITERAL,
	TYF_BOOLEAN,
	TYF_BOOLEAN_LITERAL,
	TYF_ENUM,
	TYF_ENUM_LITERAL,
	TYF_INTERSECTION,
	TYF_NULL,
	TYF_NUMBER,
	TYF_NUMBER_LITERAL,
	TYF_OBJECT,
	TYF_STRING,
	TYF_STRING_LITERAL,
	TYF_UNION,
	TYF_UNKNOWN,
	TYPE_BOOLEAN,
	TYPE_FALSE,
	TYPE_NONE,
	TYPE_NULL,
	TYPE_NUMBER,
	TYPE_STRING,
	TYPE_TRUE,
	TYS_CLASS,
	TYS_FOREIGN,
	TYS_INTERFACE,
	TYS_READONLY,
	TYS_REFERENCE,
	TY_MEMBER_COUNT,
	TY_MEMBER_FIRST,
	TY_SHAPE,
	Types,
	analyze,
	inferTypes,
	parse,
	toTypeTree,
} from "../../src/index.js";
import { nodeOf, typesOf, type TypesFixture } from "./helpers.js";

/**
 * A reference to the identifier a snippet starts at.
 * @param code The program.
 * @param snippet Text that begins with the identifier.
 * @returns The positional reference.
 */
function use(code: string, snippet: string): { type: string; start: number } {
	return { type: "Identifier", start: code.lastIndexOf(snippet) };
}

/**
 * The shape word of the type recorded at an identifier.
 * @param fixture The fixture holding the program.
 * @param code The program.
 * @param snippet Text that begins with the identifier.
 * @returns The `TYS_*` bits.
 */
function shapeAt(fixture: TypesFixture, code: string, snippet: string): number {
	return fixture.reader.typeField(
		fixture.queries.getTypeId(use(code, snippet)),
		TY_SHAPE,
	);
}

describe("readonly arrays", () => {
	it("records readonly T[] as an array of T", () => {
		const code = `let a: readonly number[]; a;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isArray(use(code, "a;"))).toBe(true);
		expect(fixture.queries.isTuple(use(code, "a;"))).toBe(false);
		expect(fixture.queries.getElementTypeId(use(code, "a;"))).toBe(
			TYPE_NUMBER,
		);
		expect(fixture.queries.mayBeNullish(use(code, "a;"))).toBe(false);
	});

	it("records it as the reference ReadonlyArray<T> spells", () => {
		const code = `let a: readonly string[]; let b: ReadonlyArray<string>; let c: string[]; a; b; c;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeName(use(code, "a;"))).toBe(
			"ReadonlyArray",
		);
		expect(fixture.queries.getTypeOrigin(use(code, "a;"))).toEqual({
			kind: "lib",
			specifier: null,
		});
		expect(shapeAt(fixture, code, "a;") & TYS_READONLY).toBe(TYS_READONLY);
		expect(shapeAt(fixture, code, "b;") & TYS_READONLY).toBe(TYS_READONLY);
		expect(shapeAt(fixture, code, "c;") & TYS_READONLY).toBe(0);
	});

	it("renders the way the checker does", () => {
		const code = `let a: readonly number[]; let b: readonly (string | number)[]; let c: ReadonlyArray<string>; let d: readonly string[][]; a; b; c; d;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			"readonly number[]",
		);
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe(
			"readonly (string | number)[]",
		);
		expect(fixture.queries.typeToString(use(code, "c;"))).toBe(
			"readonly string[]",
		);
		expect(fixture.queries.typeToString(use(code, "d;"))).toBe(
			"readonly string[][]",
		);
	});

	it("reads elements and loop variables through it", () => {
		const code = `declare const a: readonly string[];
const first = a[0];
for (const item of a) { item; }
first;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeId(use(code, "first;"))).toBe(
			TYPE_STRING,
		);
		expect(fixture.queries.getTypeId(use(code, "item;"))).toBe(TYPE_STRING);
	});

	it("normalizes a readonly tuple of one rest element to it", () => {
		const code = `let a: readonly [...string[]]; a;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isArray(use(code, "a;"))).toBe(true);
		expect(fixture.queries.isTuple(use(code, "a;"))).toBe(false);
		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			"readonly string[]",
		);
	});

	it("still defers the operators that compute a type", () => {
		const code = `let k: keyof Elsewhere; k;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isArray(use(code, "k;"))).toBe(false);
		expect(fixture.queries.isTypeOf(use(code, "k;"), "string")).toBe(false);
	});
});

describe("readonly tuples", () => {
	it("records readonly [A, B] as a tuple", () => {
		const code = `let t: readonly [number, string]; let m: [number, string]; t; m;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isTuple(use(code, "t;"))).toBe(true);
		expect(fixture.queries.isArray(use(code, "t;"))).toBe(false);
		expect(fixture.queries.isTypeOf(use(code, "t;"), "object")).toBe(true);
		expect(fixture.queries.mayBeNullish(use(code, "t;"))).toBe(false);
		expect(shapeAt(fixture, code, "t;") & TYS_READONLY).toBe(TYS_READONLY);
		expect(shapeAt(fixture, code, "m;") & TYS_READONLY).toBe(0);
	});

	it("renders it with its markers", () => {
		const code = `let t: readonly [a: number, b?: string, ...rest: boolean[]]; let e: readonly []; t; e;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "t;"))).toBe(
			"readonly [number, string?, ...boolean[]]",
		);
		expect(fixture.queries.typeToString(use(code, "e;"))).toBe(
			"readonly []",
		);
	});

	it("reads positions, length, and loop variables through it", () => {
		const code = `declare const t: readonly [number, string?];
const first = t[0];
const second = t[1];
const size = t.length;
for (const item of t) { item; }
first; second; size;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeId(use(code, "first;"))).toBe(
			TYPE_NUMBER,
		);
		expect(fixture.queries.typeToString(use(code, "second;"))).toBe(
			"string | undefined",
		);
		expect(fixture.queries.isTypeOf(use(code, "size;"), "number")).toBe(
			true,
		);
		expect(fixture.queries.typeToString(use(code, "item;"))).toBe(
			"number | string | undefined",
		);
	});
});

describe("const assertions", () => {
	it("keeps the type of the expression it wraps", () => {
		const code = `const c = { k: "v" } as const; const k = c.k; c; k;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeName(use(code, "c;"))).toBe(null);
		expect(fixture.queries.isTypeOf(use(code, "c;"), "object")).toBe(true);
		expect(fixture.queries.isTypeOf(use(code, "k;"), "string")).toBe(true);
		expect(fixture.queries.typeToString(use(code, "k;"))).toBe('"v"');
		expect(
			fixture.queries.typeToStringById(
				fixture.queries.getPropertyTypeId(use(code, "c;"), "k"),
			),
		).toBe('"v"');
	});

	it("records nothing for the word const itself", () => {
		const code = `const c = { k: 1 } as const;`;
		const fixture = typesOf(code);

		expect(() => nodeOf(fixture, "TSTypeReference")).not.toThrow();
		expect(
			fixture.queries.getTypeId(nodeOf(fixture, "TSTypeReference")),
		).toBe(TYPE_NONE);
	});

	it("leaves properties unwidened and marks them readonly", () => {
		const code = `const c = { a: 1, b: "x", n: { t: true } } as const; const w = { a: 1 }; c; w;`;
		const fixture = typesOf(code);
		const members = (snippet: string): number[] => {
			const type = fixture.queries.getTypeId(use(code, snippet));
			const first = fixture.reader.typeField(type, TY_MEMBER_FIRST);
			const count = fixture.reader.typeField(type, TY_MEMBER_COUNT);
			const flags: number[] = [];

			for (let i = 0; i < count; i++) {
				flags.push(fixture.reader.memberField(first + i, TM_FLAGS));
			}

			return flags;
		};

		expect(fixture.queries.typeToString(use(code, "c;"))).toBe(
			'{ readonly a: 1; readonly b: "x"; readonly n: { readonly t: true } }',
		);
		expect(fixture.queries.typeToString(use(code, "w;"))).toBe(
			"{ a: number }",
		);
		expect(members("c;").every(flags => (flags & TMF_READONLY) !== 0)).toBe(
			true,
		);
		expect(members("w;").some(flags => (flags & TMF_READONLY) !== 0)).toBe(
			false,
		);
	});

	it("types an array literal as a readonly tuple", () => {
		const code = `const t = [1, "a", [true]] as const; const head = t[0]; const size = t.length; t; head; size;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isTuple(use(code, "t;"))).toBe(true);
		expect(fixture.queries.isArray(use(code, "t;"))).toBe(false);
		expect(shapeAt(fixture, code, "t;") & TYS_READONLY).toBe(TYS_READONLY);
		expect(fixture.queries.typeToString(use(code, "t;"))).toBe(
			'readonly [1, "a", readonly [true]]',
		);
		expect(fixture.queries.typeToString(use(code, "head;"))).toBe("1");
		expect(fixture.queries.isTypeOf(use(code, "size;"), "number")).toBe(
			true,
		);
	});

	it("types a hole as undefined", () => {
		const code = `const b = [1, , 2] as const; const e = [,] as const; const mid = b[1]; for (const item of b) { item; } b; e; mid;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isTuple(use(code, "b;"))).toBe(true);
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe(
			"readonly [1, undefined, 2]",
		);
		expect(fixture.queries.typeToString(use(code, "e;"))).toBe(
			"readonly [undefined]",
		);
		expect(fixture.queries.isNullish(use(code, "mid;"))).toBe(true);
		expect(fixture.queries.typeToString(use(code, "item;"))).toBe(
			"1 | undefined | 2",
		);
	});

	it("types a spread array as the rest element", () => {
		const code = `declare const r: number[]; declare const s: readonly string[];
const a = [1, ...r, "z"] as const; const f = [1, ...s] as const;
const head = a[0]; const later = a[4]; for (const item of f) { item; } a; f; head; later;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isTuple(use(code, "a;"))).toBe(true);
		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			'readonly [1, ...number[], "z"]',
		);
		expect(fixture.queries.typeToString(use(code, "f;"))).toBe(
			"readonly [1, ...string[]]",
		);
		expect(fixture.queries.typeToString(use(code, "head;"))).toBe("1");
		expect(fixture.queries.typeToString(use(code, "later;"))).toBe(
			'number | "z"',
		);
		expect(fixture.queries.typeToString(use(code, "item;"))).toBe(
			"1 | string",
		);
	});

	it("types a literal that is one spread as the array made readonly", () => {
		const code = `declare const r: number[]; const a = [...r] as const; a;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isArray(use(code, "a;"))).toBe(true);
		expect(fixture.queries.isTuple(use(code, "a;"))).toBe(false);
		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			"readonly number[]",
		);
	});

	it("spreads a tuple into positions of its own", () => {
		const code = `declare const t: [1, 2]; declare const r: readonly ["a", "b"]; declare const v: [1, ...boolean[]];
const a = [1, ...t] as const; const d = [...t, ...r] as const; const f = [0, ...v, 9] as const; const j = [...t] as const;
const k = [...[1, "s"] as const, 2] as const; const e = [...[] as const] as const;
const last = a[2]; const far = f[4]; for (const item of a) { item; } a; d; f; j; k; e; last; far;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isTuple(use(code, "a;"))).toBe(true);
		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			"readonly [1, 1, 2]",
		);
		expect(fixture.queries.typeToString(use(code, "d;"))).toBe(
			'readonly [1, 2, "a", "b"]',
		);
		expect(fixture.queries.typeToString(use(code, "f;"))).toBe(
			"readonly [0, 1, ...boolean[], 9]",
		);
		expect(fixture.queries.typeToString(use(code, "j;"))).toBe(
			"readonly [1, 2]",
		);
		expect(fixture.queries.typeToString(use(code, "k;"))).toBe(
			'readonly [1, "s", 2]',
		);
		expect(fixture.queries.typeToString(use(code, "e;"))).toBe(
			"readonly []",
		);
		expect(fixture.queries.typeToString(use(code, "last;"))).toBe("2");
		expect(fixture.queries.typeToString(use(code, "far;"))).toBe(
			"boolean | 9",
		);
		expect(fixture.queries.typeToString(use(code, "item;"))).toBe("1 | 2");
	});

	it("merges two rest elements, and what is between them, into one", () => {
		const code = `declare const r: number[]; declare const s: readonly string[]; declare const t: [1, 2]; declare const v: [1, ...boolean[]];
const b = [...r, ...s] as const; const c = [1, ...r, 2, ...s, 3] as const; const g = [...t, ...r] as const;
const h = [...r, "k", ...t] as const; const i = [...v, ...r] as const;
const head = c[0]; const mid = c[1]; for (const item of c) { item; } b; c; g; h; i; head; mid;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isArray(use(code, "b;"))).toBe(true);
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe(
			"readonly (number | string)[]",
		);
		expect(fixture.queries.typeToString(use(code, "c;"))).toBe(
			"readonly [1, ...(number | string)[], 3]",
		);
		expect(fixture.queries.typeToString(use(code, "g;"))).toBe(
			"readonly [1, 2, ...number[]]",
		);
		expect(fixture.queries.typeToString(use(code, "h;"))).toBe(
			'readonly [...number[], "k", 1, 2]',
		);
		expect(fixture.queries.typeToString(use(code, "i;"))).toBe(
			"readonly [1, ...(boolean | number)[]]",
		);
		expect(fixture.queries.typeToString(use(code, "head;"))).toBe("1");
		expect(fixture.queries.typeToString(use(code, "mid;"))).toBe(
			"number | string",
		);
		expect(fixture.queries.typeToString(use(code, "item;"))).toBe(
			"number | string",
		);
	});

	it("keeps a spread tuple's optional element optional at the end", () => {
		const code = `declare const o: [1, 2?]; declare const t: [1, 2?, 3?]; declare const n: [a: 1, b?: 2]; declare const r: number[];
const a = [0, ...o] as const; const b = [...t] as const; const c = [...n] as const; const d = [...o, ...r] as const;
const last = a[2]; for (const item of a) { item; } const again = [...a] as const; a; b; c; d; last; again;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isTuple(use(code, "a;"))).toBe(true);
		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			"readonly [0, 1, 2?]",
		);
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe(
			"readonly [1, 2?, 3?]",
		);
		expect(fixture.queries.typeToString(use(code, "c;"))).toBe(
			"readonly [1, 2?]",
		);
		expect(fixture.queries.typeToString(use(code, "d;"))).toBe(
			"readonly [1, 2?, ...number[]]",
		);
		expect(fixture.queries.typeToString(use(code, "last;"))).toBe(
			"2 | undefined",
		);
		expect(fixture.queries.typeToString(use(code, "item;"))).toBe(
			"0 | 1 | 2 | undefined",
		);
		expect(fixture.queries.typeToString(use(code, "again;"))).toBe(
			"readonly [0, 1, 2?]",
		);
	});

	it("makes an optional element required when one follows it", () => {
		const code = `declare const o: [1, 2?]; declare const r: number[];
const a = [0, ...o, 9] as const; const b = [...o, ...o] as const; const c = [...r, ...o] as const; const mid = a[2]; a; b; c; mid;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			"readonly [0, 1, 2 | undefined, 9]",
		);
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe(
			"readonly [1, 2 | undefined, 1, 2?]",
		);
		expect(fixture.queries.isArray(use(code, "c;"))).toBe(true);
		expect(fixture.queries.typeToString(use(code, "c;"))).toBe(
			"readonly (number | undefined)[]",
		);
		expect(fixture.queries.typeToString(use(code, "mid;"))).toBe(
			"2 | undefined",
		);
	});

	it("spreads a string or a library iterable as a rest element", () => {
		const code = `declare const s: Set<number>; declare const r: ReadonlySet<string>; declare const i: Iterable<boolean>; declare const t: string; declare const n: any;
const a = [...s] as const; const b = [1, ...r] as const; const c = [...i, 2] as const; const d = [...t] as const; const e = [...n] as const; a; b; c; d; e;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isArray(use(code, "a;"))).toBe(true);
		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			"readonly number[]",
		);
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe(
			"readonly [1, ...string[]]",
		);
		expect(fixture.queries.typeToString(use(code, "c;"))).toBe(
			"readonly [...boolean[], 2]",
		);
		expect(fixture.queries.typeToString(use(code, "d;"))).toBe(
			"readonly string[]",
		);
		expect(fixture.queries.typeToString(use(code, "e;"))).toBe(
			"readonly any[]",
		);
	});

	it("spreads a map as a rest element of pairs", () => {
		const code = `declare const m: Map<string, number>;
const a = [...m] as const; const b = [0, ...m] as const; const c = [...m]; a; b; c;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			"readonly [string, number][]",
		);
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe(
			"readonly [0, ...[string, number][]]",
		);
		expect(fixture.queries.typeToString(use(code, "c;"))).toBe(
			"[string, number][]",
		);
	});

	it("claims nothing for a tuple it cannot spell", () => {
		const code = `declare const m: WeakMap<object, number>; class Own { *[Symbol.iterator]() {} } declare const o: Own;
const c = [missing.x] as const; const d = [...m] as const; const e = [...o] as const; c; d; e;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeId(use(code, "c;"))).toBe(TYPE_NONE);
		expect(fixture.queries.getTypeId(use(code, "d;"))).toBe(TYPE_NONE);
		expect(fixture.queries.getTypeId(use(code, "e;"))).toBe(TYPE_NONE);
	});

	it("keeps the asserted literal on a mutable binding", () => {
		const code = `let a = "a" as const; var b = <const>1; let c = "c" as "c"; let d = null as null; let w = "w"; a; b; c; d; w;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "a;"))).toBe('"a"');
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe("1");
		expect(fixture.queries.typeToString(use(code, "c;"))).toBe('"c"');
		expect(fixture.queries.isNullish(use(code, "d;"))).toBe(true);
		expect(fixture.queries.typeToString(use(code, "w;"))).toBe("string");
	});

	it("keeps the asserted literal on a property", () => {
		const code = `let o = { a: "x" as const, b: <"y">"y", c: "z" as "z" | "w", d: 1 as const, e: "e" }; o;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "o;"))).toBe(
			'{ a: "x"; b: "y"; c: "z" | "w"; d: 1; e: string }',
		);
	});

	it("keeps the asserted literal on an array element", () => {
		const code = `declare const n: number; let a = ["x" as const, 1 as 1]; const b = ["x" as const, "y"]; const c = ["x" as const, n]; let d = [null as null]; a; b; c; d;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "a;"))).toBe(
			'("x" | 1)[]',
		);
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe("string[]");
		expect(fixture.queries.typeToString(use(code, "c;"))).toBe(
			'("x" | number)[]',
		);
		expect(fixture.queries.typeToString(use(code, "d;"))).toBe("null[]");
	});

	it("reads the angle-bracket form the same way", () => {
		const code = `const c = <const>{ k: "v" }; const k = c.k; k;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "k;"))).toBe('"v"');
	});

	it("stops at an expression that is not a literal", () => {
		const code = `const c = { o: (0, [1]), p: [1] } as const; const o = c.o; const p = c.p; o; p;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isArray(use(code, "o;"))).toBe(true);
		expect(fixture.queries.typeToString(use(code, "o;"))).toBe("number[]");
		expect(fixture.queries.isTuple(use(code, "p;"))).toBe(true);
	});

	it("still converts an ordinary assertion", () => {
		const code = `declare const u: unknown; const s = u as string; const n = <number>u; s; n;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeId(use(code, "s;"))).toBe(TYPE_STRING);
		expect(fixture.queries.getTypeId(use(code, "n;"))).toBe(TYPE_NUMBER);
	});
});

describe("an intersection with a union constituent", () => {
	/**
	 * The rendering of the type a binding `x` is declared with, and its
	 * constituents'.
	 * @param annotation The type as written.
	 * @param prelude Declarations the annotation needs.
	 * @returns The rendering, then each constituent's.
	 */
	function distributed(annotation: string, prelude = ""): string[] {
		const code = `${prelude}declare const x: ${annotation}; x;`;
		const fixture = typesOf(code);

		return [
			fixture.queries.typeToString(use(code, "x;")),
			...fixture.queries
				.constituentTypeIds(fixture.queries.getTypeId(use(code, "x;")))
				.map(id => fixture.queries.typeToStringById(id)),
		];
	}

	const OBJECTS = "type A = { a: 1 }; type B = { b: 1 }; type C = { c: 1 }; ";

	it("is the union of each alternative intersected", () => {
		const code = `${OBJECTS}declare const x: (A | B) & C; x;`;
		const fixture = typesOf(code);
		const flags = fixture.queries.getTypeFlags(use(code, "x;"));

		expect(flags & TYF_UNION).toBe(TYF_UNION);
		expect(distributed("(A | B) & C", OBJECTS)).toEqual([
			"(A & C) | (B & C)",
			"A & C",
			"B & C",
		]);
		expect(fixture.queries.isTypeOf(use(code, "x;"), "object")).toBe(true);
	});

	it("varies the first union fastest, as the checker does", () => {
		expect(
			distributed("(A | B) & (C | D)", `${OBJECTS}type D = { d: 1 }; `),
		).toEqual([
			"(A & C) | (B & C) | (A & D) | (B & D)",
			"A & C",
			"B & C",
			"A & D",
			"B & D",
		]);
	});

	it("drops an alternative that is never", () => {
		const code = `declare const x: (string | null) & {}; declare const y: ("a" | 1) & string; x; y;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeId(use(code, "x;"))).toBe(TYPE_STRING);
		expect(fixture.queries.mayBeNullish(use(code, "x;"))).toBe(false);
		expect(fixture.queries.typeToString(use(code, "y;"))).toBe('"a"');
		expect(fixture.queries.isTypeOf(use(code, "y;"), "string")).toBe(true);
		expect(distributed("(string | number) & (number | boolean)")).toEqual([
			"number",
			"number",
		]);
		expect(distributed("(string | null) & object")).toEqual([
			"never",
			"never",
		]);
		expect(distributed("(null | { a: 1 }) & { b: 1 }")[0]).toBe(
			"{ a: 1 } & { b: 1 }",
		);
	});

	it("narrows a primitive by a literal of it", () => {
		expect(distributed('("a" | "b") & ("b" | "c")')[0]).toBe('"b"');
		expect(distributed('(1 | 2 | "x") & number')[0]).toBe("1 | 2");
		expect(distributed("(true | 1) & boolean")[0]).toBe("true");
		expect(distributed("(boolean | string) & true")[0]).toBe("true");
		expect(distributed("(1n | 1) & bigint")[0]).toBe("1n");
		expect(distributed("(symbol | 1) & symbol")[0]).toBe("symbol");
		expect(distributed("(`a${string}` | 1) & string")[0]).toBe(
			"`a${string}`",
		);
	});

	it("compares number and bigint literals by value", () => {
		expect(distributed("(0x10 | 2) & (16 | 3)")[0]).toBe("0x10");
		expect(distributed("(0x10n | 2n) & (16n | 3n)")[0]).toBe("0x10n");
	});

	it("drops {} beside a primitive or an object", () => {
		expect(distributed("(boolean | 1) & {}")[0]).toBe("boolean | 1");
		expect(distributed("(string | { a: 1 }) & {}")[0]).toBe(
			"string | { a: 1 }",
		);
		expect(distributed("(string | number[]) & {}")[0]).toBe(
			"string | number[]",
		);
		expect(distributed("({} | null) & object")[0]).toBe("object");
	});

	it("keeps object beside an object, as the checker does", () => {
		expect(distributed("(string | number[]) & object")[0]).toBe(
			"number[] & object",
		);
	});

	it("keeps a brand beside the primitive it brands", () => {
		expect(distributed("(string | number) & { brand: 1 }")).toEqual([
			"(string & { brand: 1 }) | (number & { brand: 1 })",
			"string & { brand: 1 }",
			"number & { brand: 1 }",
		]);
	});

	it("reduces a local name by what it declares", () => {
		const code = `${OBJECTS}declare const x: (A | null) & B; x;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "x;"))).toBe("A & B");
		expect(fixture.queries.mayBeNullish(use(code, "x;"))).toBe(false);
		expect(distributed("(string | A) & {}", OBJECTS)[0]).toBe("string | A");
		expect(distributed("(A | string) & A", OBJECTS)[0]).toBe(
			"A | (string & A)",
		);
		expect(distributed("(I | null) & {}", "interface I { i: 1 } ")[0]).toBe(
			"I",
		);
		expect(
			distributed("(K | undefined) & {}", "class K { k = 1 } ")[0],
		).toBe("K");
		expect(distributed("(F | null) & {}", "type F = () => void; ")[0]).toBe(
			"F",
		);
		expect(
			distributed(
				"(G<1> | null) & A",
				`${OBJECTS}type G<T> = { g: T }; `,
			)[0],
		).toBe("G<1> & A");
	});

	it("follows an alias to a primitive, a literal, or an empty object", () => {
		const prelude =
			'type S = string; type L = "a"; type N = null; type Em = {}; type O = object; type A = { a: 1 }; type AA = A; ';

		expect(distributed('("a" | 1) & S', prelude)[0]).toBe('"a"');
		expect(distributed("(S | number) & L", prelude)[0]).toBe('"a"');
		expect(distributed("(N | A) & {}", prelude)[0]).toBe("A");
		expect(distributed("(string | null) & Em", prelude)[0]).toBe("string");
		expect(distributed("(string | A) & O", prelude)[0]).toBe("A & O");
		expect(distributed("(AA | null) & {}", prelude)[0]).toBe("A");
		expect(distributed("(S | null) & A", prelude)[0]).toBe("string & A");
	});

	it("reads an enum as narrower than the base its members share", () => {
		expect(distributed("(E | string) & number", "enum E { X } ")[0]).toBe(
			"E",
		);
		expect(distributed("(E | null) & {}", "enum E { X, Y } ")).toEqual([
			"E",
			"E.X",
			"E.Y",
		]);
		expect(
			distributed("(S | number) & string", 'enum S { P = "p" } ')[0],
		).toBe("S");
		expect(
			distributed("(M | boolean) & number", 'enum M { A, B = "b" } ')[0],
		).toBe("M.A");
	});

	it("takes an enum that mixes strings and numbers member by member", () => {
		const prelude =
			'enum M { A, B = "b", C = 2 } declare function g(): number; enum N { A = g(), B = "b" } ';

		expect(distributed("M & number", prelude)).toEqual([
			"M.A | M.C",
			"M.A",
			"M.C",
		]);
		expect(distributed("M & string", prelude)[0]).toBe("M.B");
		// Every member of an enum is the enum again.
		expect(distributed("(M | null) & {}", prelude)).toEqual([
			"M",
			"M.A",
			"M.B",
			"M.C",
		]);
		expect(distributed("N & string", prelude)[0]).toBe("N.B");
	});

	it("takes an enum with a computed member one by one too", () => {
		const prelude =
			'declare function g(): number; const cs = "s"; enum N { A = g(), B = 1 } enum P { A = cs, B = g(), C = 2 } ';

		// A computed member is a number, and `number` stays beside it.
		expect(distributed("N & number", prelude)).toEqual([
			"(N.A & number) | N.B",
			"N.A & number",
			"N.B",
		]);
		expect(distributed("N & string", prelude)[0]).toBe("never");
		expect(distributed("(N | string) & number", prelude)[0]).toBe(
			"(N.A & number) | N.B",
		);
		expect(distributed("(N.A | null) & {}", prelude)[0]).toBe("N.A");
		expect(distributed("(N.A | {}) & object", prelude)[0]).toBe("object");
		expect(distributed("P & string", prelude)[0]).toBe("P.A");
		expect(distributed("P & number", prelude)[0]).toBe(
			"(P.B & number) | P.C",
		);
	});

	it("leaves an enum a name from elsewhere initializes a member of", () => {
		const prelude = 'import { v } from "./v"; enum U { A = v, B = 1 } ';

		expect(distributed("U & string", prelude)[0]).toBe("U & string");
		expect(distributed("(U.A | null) & string", prelude)[0]).toBe(
			"U.A & string",
		);
	});

	it("reads a name declared further down the file", () => {
		expect(distributed("(Late | null) & {}; type Late = { l: 1 }")[0]).toBe(
			"Late",
		);
		expect(distributed("(LI | null) & {}; interface LI { x: 1 }")[0]).toBe(
			"LI",
		);
		expect(
			distributed("(LC | undefined) & {}; class LC { c = 1 }")[0],
		).toBe("LC");
		expect(distributed("(LS | 1) & string; type LS = string")[0]).toBe(
			"string",
		);
		expect(
			distributed(
				"(L2 | null) & {}; type L2 = L1; type L1 = { l: 1 }",
			)[0],
		).toBe("L1");
	});

	it("survives an alias that names itself", () => {
		expect(
			distributed(
				"(R1 | null) & {}; type R1 = (R2 | null) & {}; type R2 = (R1 | null) & {}",
			)[0],
		).toBe("R1 & {}");
	});

	it("distributes over a name that is an alias of a union", () => {
		const prelude =
			"type U = string | number; type UN = string | null; type U2 = U; ";
		const code = `${prelude}declare const x: UN & {}; x;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeId(use(code, "x;"))).toBe(TYPE_STRING);
		expect(fixture.queries.mayBeNullish(use(code, "x;"))).toBe(false);
		expect(distributed("(string | number) & U", prelude)[0]).toBe(
			"string | number",
		);
		expect(distributed("U & string", prelude)[0]).toBe("string");
		expect(distributed("(U | boolean) & (UN | 1)", prelude)[0]).toBe(
			"string | 1",
		);
		expect(distributed("U2 & number", prelude)[0]).toBe("number");
		expect(distributed("U & { brand: 1 }", prelude)[0]).toBe(
			"(string & { brand: 1 }) | (number & { brand: 1 })",
		);
		expect(distributed("Fw & {}; type Fw = number | undefined")[0]).toBe(
			"number",
		);
	});

	it("reads a generic alias of a union with its arguments in place", () => {
		const prelude =
			'type G<T> = T | null; type H<T, U = number> = T | U | undefined; type D<T, U = T> = T | U | null; type Id<T> = T; type W<T> = T | "w" | Late; interface Late { l: 1 } ';

		expect(distributed("G<string> & {}", prelude)[0]).toBe("string");
		expect(distributed("G<string | undefined> & {}", prelude)[0]).toBe(
			"string",
		);
		expect(distributed("G<G<number>> & {}", prelude)[0]).toBe("number");
		expect(distributed("H<string> & {}", prelude)[0]).toBe(
			"string | number",
		);
		expect(distributed("D<string> & {}", prelude)[0]).toBe("string");
		expect(distributed("Id<string | null> & {}", prelude)[0]).toBe(
			"string",
		);
		expect(distributed("W<number> & {}", prelude)[0]).toBe(
			'number | "w" | Late',
		);
		expect(distributed('(G<"a"> | 1) & string', prelude)[0]).toBe('"a"');
		expect(
			distributed("After<bigint> & {}; type After<T> = T | undefined")[0],
		).toBe("bigint");

		const code = `${prelude}declare const x: G<string> & {}; x;`;

		expect(typesOf(code).queries.mayBeNullish(use(code, "x;"))).toBe(false);
	});

	it("leaves a generic alias it would have to substitute into", () => {
		const prelude =
			"type K<T> = T[] | null; type F<T> = ((x: T) => void) | null; type G<T> = T | null; type B<T> = { v: T }; type R<T, U = T[]> = T | U; type N<T> = T | null; ";

		expect(distributed("K<string> & {}", prelude)[0]).toBe(
			"K<string> & {}",
		);
		expect(distributed("F<string> & {}", prelude)[0]).toBe(
			"F<string> & {}",
		);
		expect(distributed("R<string> & {}", prelude)[0]).toBe(
			"R<string> & {}",
		);
		expect(distributed("(B<string> | null) & {}", prelude)[0]).toBe(
			"B<string>",
		);
		expect(distributed("G<any> & {}", prelude)[0]).toBe("G<any> & {}");
		expect(distributed("N & {}", prelude)[0]).toBe("N & {}");
		expect(
			distributed("Df & {}", "type Df<T = string> = T | null; ")[0],
		).toBe("string");
		expect(distributed("Missing<string> & {}", prelude)[0]).toBe(
			"Missing<string> & {}",
		);
	});

	it("compares a name for one literal by its value", () => {
		const prelude =
			'type L = "a"; type N1 = 1; type LL = L; type H = 0x10; type T = true; type Nu = null; ';

		expect(distributed('(L | 1) & "b"', prelude)[0]).toBe("never");
		expect(distributed('(L | 1) & "a"', prelude)[0]).toBe('"a"');
		expect(distributed('(N1 | "x") & 1', prelude)[0]).toBe("1");
		expect(distributed('(N1 | "x") & 2', prelude)[0]).toBe("never");
		expect(distributed("(L | N1) & LL", prelude)[0]).toBe('"a"');
		expect(distributed("(H | 2) & 16", prelude)[0]).toBe("0x10");
		expect(distributed("(T | 1) & false", prelude)[0]).toBe("never");
		expect(distributed("(Nu | 1) & null", prelude)[0]).toBe("null");
		expect(distributed("(Nu | 1) & undefined", prelude)[0]).toBe("never");
	});

	it("leaves a name standing when what it declares is not known", () => {
		expect(distributed("(Missing | null) & {}")[0]).toBe("Missing & {}");
		expect(distributed("(string | void) & {}")[0]).toBe(
			"string | (void & {})",
		);
	});

	it("writes one alternative once", () => {
		expect(distributed("(A | B) & (A | B)", OBJECTS)).toEqual([
			"A | (B & A) | B",
			"A",
			"B & A",
			"B",
		]);
	});

	it("reduces an enum member by its base", () => {
		const prelude =
			'declare function g(): number; enum E { X, S = "s", C = g() } ';

		expect(distributed("(E.X | string) & number", prelude)[0]).toBe("E.X");
		expect(distributed("(E.S | number) & string", prelude)[0]).toBe("E.S");
		expect(distributed("(E.C | string) & number", prelude)[0]).toBe(
			"E.C & number",
		);
	});

	it("is left whole past the cap, and beside a type not evaluated", () => {
		const code = `type A = { a: 1 }; type B = { b: 1 }; class C { c = 1 }
declare const x: (1 | 2 | 3 | 4 | 5) & (1 | 2 | 3 | 4) & number;
declare const y: (1 | 2 | 3 | 4) & (1 | 2 | 3 | 4) & number;
declare const z: (A | B) & keyof C;
x; y; z;`;
		const fixture = typesOf(code);
		const flags = fixture.queries.getTypeFlags(use(code, "x;"));

		expect(flags & TYF_INTERSECTION).toBe(TYF_INTERSECTION);
		expect(flags & TYF_UNION).toBe(0);
		expect(fixture.queries.typeToString(use(code, "x;"))).toBe(
			"(1 | 2 | 3 | 4 | 5) & (1 | 2 | 3 | 4) & number",
		);
		expect(
			fixture.queries.constituentTypeIds(
				fixture.queries.getTypeId(use(code, "x;")),
			),
		).toHaveLength(3);
		expect(fixture.queries.typeToString(use(code, "y;"))).toBe(
			"1 | 2 | 3 | 4",
		);
		expect(
			fixture.queries.getTypeFlags(use(code, "z;")) & TYF_INTERSECTION,
		).toBe(TYF_INTERSECTION);
	});

	it("is any beside any, and loses an unknown", () => {
		expect(distributed("any & {}")[0]).toBe("any");
		expect(distributed("(A | B) & (C | any)", OBJECTS)[0]).toBe("any");
		expect(distributed("unknown & string")[0]).toBe("string");
		expect(distributed("unknown & {}")[0]).toBe("{}");
		expect(distributed("unknown & unknown")[0]).toBe("unknown");
		expect(distributed("unknown & (string | null)")[0]).toBe(
			"string | null",
		);
		expect(distributed("A & unknown & B", OBJECTS)[0]).toBe("A & B");
		expect(distributed("(unknown | string) & number")[0]).toBe("number");
	});

	it("is never beside never, whatever else it holds", () => {
		expect(distributed("any & never")[0]).toBe("never");
		expect(distributed("string & never")[0]).toBe("never");
		expect(distributed("(A | B) & never", OBJECTS)[0]).toBe("never");
	});

	it("is bracketed inside a union, and not flattened into it", () => {
		const code = `${OBJECTS}declare const u: string | ({ a: 1 } & { b: 1 }); declare const x: string | ((A | B) & C); u; x;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "u;"))).toBe(
			"string | ({ a: 1 } & { b: 1 })",
		);
		expect(fixture.queries.typeToString(use(code, "x;"))).toBe(
			"string | (A & C) | (B & C)",
		);
	});

	it("is not widened as a union or as a literal", () => {
		const code = `type B = { b: 1 }; declare const v: ("a" | "b") & B; declare const w: "a" & B; let x = v; let y = w; x; y;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "x;"))).toBe(
			'("a" & B) | ("b" & B)',
		);
		expect(fixture.queries.typeToString(use(code, "y;"))).toBe('"a" & B');
	});
});

describe("an intersection with no union constituent", () => {
	/**
	 * Renders the type an annotation declares.
	 * @param annotation The type annotation.
	 * @param prelude Declarations the annotation refers to.
	 * @returns The rendered type.
	 */
	function plain(annotation: string, prelude = ""): string {
		const code = `${prelude}declare const x: ${annotation}; x;`;

		return typesOf(code).queries.typeToString(use(code, "x;"));
	}

	const NAMES =
		'type A = { a: 1 }; type B = { b: 1 }; interface I { i: 1 } class C { c = 1 } type L = "a"; type Tm = `a${string}`; enum E { X, Y } ';

	it("is never when two constituents share no value", () => {
		expect(plain("string & number")).toBe("never");
		expect(plain("1 & 2")).toBe("never");
		expect(plain("symbol & string")).toBe("never");
		expect(plain("string & object")).toBe("never");
		expect(plain("null & {}")).toBe("never");
		expect(plain("undefined & {}")).toBe("never");
		expect(plain("C & null", NAMES)).toBe("never");
		expect(plain("string & {} & number")).toBe("never");
	});

	it("is the literal when a literal narrows its primitive", () => {
		expect(plain('"a" & string')).toBe('"a"');
		expect(plain("true & boolean")).toBe("true");
		expect(plain('"a" & "a"')).toBe('"a"');
		expect(plain("Tm & string", NAMES)).toBe("`a${string}`");
		expect(plain("E & number", NAMES)).toBe("E");
		expect(plain("E.X & number", NAMES)).toBe("E.X");
	});

	it("drops an empty object that adds nothing", () => {
		expect(plain('"a" & {}')).toBe('"a"');
		expect(plain("A & {}", NAMES)).toBe("A");
		expect(plain("I & {}", NAMES)).toBe("I");
		expect(plain("L & {}", NAMES)).toBe('"a"');
		expect(plain("E & {}", NAMES)).toBe("E");
		expect(plain("symbol & {}")).toBe("symbol");
		expect(plain("boolean & {}")).toBe("boolean");
		expect(plain("object & {}")).toBe("object");
		expect(plain("{} & {}")).toBe("{}");
		expect(plain("string & {} & A", NAMES)).toBe("string & A");
		expect(plain("string & {} & {}")).toBe("string");
		expect(plain("string & {} & string")).toBe("string");
	});

	it("keeps the empty object in the forms the checker keeps it in", () => {
		expect(plain("string & {}")).toBe("string & {}");
		expect(plain("{} & string")).toBe("{} & string");
		expect(plain("number & {}")).toBe("number & {}");
		expect(plain("bigint & {}")).toBe("bigint & {}");
		expect(plain("Tm & {}", NAMES)).toBe("Tm & {}");
		expect(plain("S & {}", "type S = string; ")).toBe("S & {}");
		expect(plain("(string & {}) | null")).toBe("(string & {}) | null");

		// The `{}` has to be written as one, not named.
		expect(plain("string & Em", "type Em = {}; ")).toBe("string");

		const code = "declare const x: string & {}; x;";
		const fixture = typesOf(code);

		expect(
			fixture.queries.getTypeFlags(use(code, "x;")) & TYF_INTERSECTION,
		).toBe(TYF_INTERSECTION);
		expect(
			fixture.queries.constituentTypeIds(
				fixture.queries.getTypeId(use(code, "x;")),
			),
		).toHaveLength(2);
	});

	it("keeps what no rule reduces", () => {
		expect(plain("A & B", NAMES)).toBe("A & B");
		expect(plain("A & object", NAMES)).toBe("A & object");
		expect(plain("void & {}")).toBe("void & {}");
		expect(plain('Tn & "v1"', "type Tn = `v${number}`; ")).toBe(
			'Tn & "v1"',
		);
		expect(plain("keyof K & string", "class K { a = 1 } ")).toBe(
			"keyof K & string",
		);
	});

	it("flattens an intersection written inside it", () => {
		expect(plain("(string & {}) & (number | string)")).toBe("string");
		expect(plain("(A & B) & {}", NAMES)).toBe("A & B");
		expect(plain("(A & B) & (I & A)", NAMES)).toBe("A & B & I");
		expect(plain('("a" & string) & {}')).toBe('"a"');
	});
});

describe("an enum's two records", () => {
	it("flags the enum type as an enum and nothing else", () => {
		const code = `enum E { A, B } enum S { X = "x" } declare const e: E; declare const s: S; declare const n: E | null; e; s; n;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getResolvedTypeFlags(use(code, "e;"))).toBe(
			TYF_ENUM,
		);
		expect(fixture.queries.getResolvedTypeFlags(use(code, "s;"))).toBe(
			TYF_ENUM,
		);
		expect(fixture.queries.isTypeOf(use(code, "e;"), "number")).toBe(true);
		expect(fixture.queries.isTypeOf(use(code, "e;"), "object")).toBe(false);
		expect(fixture.queries.isTypeOf(use(code, "s;"), "string")).toBe(true);
		expect(fixture.queries.isTypeOf(use(code, "n;"), "object")).toBe(false);
		expect(fixture.queries.isEnumLike(use(code, "e;"))).toBe(true);
	});

	it("keeps the enum object an object", () => {
		const code = `enum E { A, B } const v = E; const a = E.A; declare const x: E; v; a; x;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeFlags(use(code, "v;"))).toBe(TYF_OBJECT);
		expect(fixture.queries.isTypeOf(use(code, "v;"), "object")).toBe(true);
		expect(fixture.queries.isTypeOf(use(code, "v;"), "number")).toBe(false);
		expect(fixture.queries.typeToString(use(code, "a;"))).toBe("E.A");
		expect(
			fixture.queries.typeToStringById(
				fixture.queries.getPropertyTypeId(use(code, "v;"), "B"),
			),
		).toBe("E.B");
		expect(
			fixture.queries.typeToStringById(
				fixture.queries.propertyTypeIdById(
					fixture.queries.getResolvedTypeId(use(code, "x;")),
					"B",
				),
			),
		).toBe("E.B");
	});
});

describe("flags through a reference", () => {
	it("answers with the flags of what a local name declares", () => {
		const code = `enum E { A, B }
type U = string | null;
interface I { p: number }
declare const e: E; declare const u: U; declare const i: I;
e; u; i;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeFlags(use(code, "e;"))).toBe(TYF_OBJECT);
		expect(fixture.queries.getResolvedTypeFlags(use(code, "e;"))).toBe(
			TYF_ENUM,
		);
		expect(fixture.queries.getResolvedTypeFlags(use(code, "u;"))).toBe(
			TYF_UNION | TYF_STRING | TYF_NULL,
		);
		expect(fixture.queries.getResolvedTypeFlags(use(code, "i;"))).toBe(
			TYF_OBJECT,
		);
	});

	it("follows an alias of an alias", () => {
		const code = `type A = number; type B = A; declare const b: B; b;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getResolvedTypeFlags(use(code, "b;"))).toBe(
			TYF_NUMBER,
		);
	});

	it("answers as getTypeFlags() does for a type that is no reference", () => {
		const code = `declare const s: "a" | 1; declare const o: { k: 1 }; s; o;`;
		const fixture = typesOf(code);

		for (const snippet of ["s;", "o;"]) {
			expect(
				fixture.queries.getResolvedTypeFlags(use(code, snippet)),
			).toBe(fixture.queries.getTypeFlags(use(code, snippet)));
		}
	});

	it("claims nothing for a reference it cannot follow", () => {
		const code = `import type { X } from "x";
declare const x: X; declare const p: Partial<string>; declare const g: Missing; declare const n: unknown[];
declare function f();
x; p; g; n; f();`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeFlags(use(code, "p;"))).toBe(TYF_OBJECT);
		expect(fixture.queries.getResolvedTypeFlags(use(code, "x;"))).toBe(0);
		expect(fixture.queries.getResolvedTypeFlags(use(code, "p;"))).toBe(0);
		expect(fixture.queries.getResolvedTypeFlags(use(code, "g;"))).toBe(0);
		expect(fixture.queries.getResolvedTypeFlags(use(code, "n;"))).toBe(
			TYF_OBJECT,
		);
		expect(
			fixture.queries.getResolvedTypeFlags(
				nodeOf(fixture, "CallExpression"),
			),
		).toBe(0);
		expect(fixture.queries.resolvedTypeFlagsById(TYPE_NONE)).toBe(0);
	});
});

describe("resolving a reference", () => {
	it("reaches the record a local declaration wrote", () => {
		const code = `interface I { p: number }
class C { q = 1 }
enum E { A }
declare const i: I; declare const c: C; declare const e: E;
i; c; e;`;
		const fixture = typesOf(code);
		const shapeOf = (snippet: string): number =>
			fixture.reader.typeField(
				fixture.queries.getResolvedTypeId(use(code, snippet)),
				TY_SHAPE,
			);

		expect(shapeAt(fixture, code, "i;") & TYS_REFERENCE).toBe(
			TYS_REFERENCE,
		);
		expect(shapeOf("i;")).toBe(TYS_INTERFACE);
		expect(shapeOf("c;") & TYS_CLASS).toBe(TYS_CLASS);
		expect(
			fixture.queries.typeFlagsById(
				fixture.queries.getResolvedTypeId(use(code, "e;")),
			) & TYF_ENUM,
		).toBe(TYF_ENUM);
		expect(fixture.queries.getResolvedTypeId(use(code, "i;"))).toBe(
			fixture.queries.getTypeId(
				nodeOf(fixture, "TSInterfaceDeclaration"),
			),
		);
	});

	it("follows an alias to its target, through other aliases", () => {
		const code = `type A = { k: string }; type B = A; type N = number;
declare const b: B; declare const n: N;
b; n;`;
		const fixture = typesOf(code);
		const resolved = fixture.queries.getResolvedTypeId(use(code, "b;"));

		expect(fixture.queries.typeToStringById(resolved)).toBe(
			"{ k: string }",
		);
		expect(fixture.queries.propertyTypeIdById(resolved, "k")).toBe(
			TYPE_STRING,
		);
		expect(fixture.queries.getResolvedTypeId(use(code, "n;"))).toBe(
			TYPE_NUMBER,
		);
	});

	it("leaves a type that is no local reference where it is", () => {
		const code = `import type { X } from "x";
declare const x: X; declare const p: Promise<string>; declare const g: Missing; declare const u: string | null;
x; p; g; u;`;
		const fixture = typesOf(code);

		for (const snippet of ["p;", "g;", "u;"]) {
			expect(fixture.queries.getResolvedTypeId(use(code, snippet))).toBe(
				fixture.queries.getTypeId(use(code, snippet)),
			);
		}

		// An imported name reaches the import binding, which is foreign.
		expect(
			fixture.reader.typeField(
				fixture.queries.getResolvedTypeId(use(code, "x;")),
				TY_SHAPE,
			),
		).toBe(TYS_REFERENCE | TYS_FOREIGN);

		expect(fixture.queries.resolveTypeId(TYPE_NONE)).toBe(TYPE_NONE);
		expect(fixture.queries.resolveTypeId(TYPE_STRING)).toBe(TYPE_STRING);
	});

	it("does not apply type arguments", () => {
		const code = `interface Box<T> { value: T } declare const b: Box<string>; b;`;
		const fixture = typesOf(code);
		const resolved = fixture.queries.getResolvedTypeId(use(code, "b;"));

		expect(
			fixture.queries.typeToStringById(
				fixture.queries.propertyTypeIdById(resolved, "value"),
			),
		).toBe("T");
	});
});

describe("a union's flags", () => {
	it("are TYF_UNION and every constituent's", () => {
		const code = `declare const u: string | null; declare const s: string; u; s;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeFlags(use(code, "u;"))).toBe(
			TYF_UNION | TYF_STRING | TYF_NULL,
		);
		expect(fixture.queries.getTypeFlags(use(code, "s;"))).toBe(TYF_STRING);
	});

	it("are an intersection's too", () => {
		const code = `declare const b: string & { brand: true }; b;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeFlags(use(code, "b;"))).toBe(
			TYF_INTERSECTION | TYF_STRING | TYF_OBJECT,
		);
	});

	it("carry a nested union's constituents, flattened", () => {
		const code = `type N = null | undefined; declare const u: 1 | "a" | (true | bigint); declare const n: N | number; u; n;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeFlags(use(code, "u;"))).toBe(
			TYF_UNION |
				TYF_NUMBER_LITERAL |
				TYF_STRING_LITERAL |
				TYF_BOOLEAN_LITERAL |
				TYF_BIGINT,
		);

		// A reference constituent is not followed: it is flagged as one.
		expect(fixture.queries.getTypeFlags(use(code, "n;"))).toBe(
			TYF_UNION | TYF_OBJECT | TYF_NUMBER,
		);
	});

	it("answer the whole-type questions in one read", () => {
		const code = `declare const u: string | null; declare const v: null | undefined; u; v;`;
		const fixture = typesOf(code);

		expect(fixture.queries.mayBeNullish(use(code, "u;"))).toBe(true);
		expect(fixture.queries.isNullish(use(code, "u;"))).toBe(false);
		expect(fixture.queries.isNullish(use(code, "v;"))).toBe(true);
		expect(fixture.queries.isTypeOf(use(code, "u;"), "string")).toBe(false);
	});
});

describe("literals a union's base type covers", () => {
	/**
	 * The rendered type and flags of the binding `x` in a declaration.
	 * @param annotation The type `x` is declared with.
	 * @param prelude Declarations the annotation needs.
	 * @returns The rendering and the flags word.
	 */
	function declared(annotation: string, prelude = ""): [string, number] {
		const code = `${prelude}declare const x: ${annotation}; x;`;
		const fixture = typesOf(code);

		return [
			fixture.queries.typeToString(use(code, "x;")),
			fixture.queries.getTypeFlags(use(code, "x;")),
		];
	}

	it("lets any and unknown absorb the union, and never vanish", () => {
		expect(declared("any | string")).toEqual(["any", TYF_ANY]);
		expect(declared("unknown | string")).toEqual(["unknown", TYF_UNKNOWN]);
		expect(declared("any | unknown")[0]).toBe("any");
		expect(declared("unknown | null | undefined")[0]).toBe("unknown");
		expect(declared("never | string")).toEqual(["string", TYF_STRING]);
		expect(declared("string | never | null")[0]).toBe("string | null");
		expect(declared("any | never")[0]).toBe("any");
		expect(declared("never | never")[0]).toBe("never");
	});

	it("keeps a deferred type, which only carries the unknown flag", () => {
		expect(declared("keyof T | string", "class T { a = 1 } ")[0]).toBe(
			"keyof T | string",
		);
		expect(declared("keyof T | never", "class T { a = 1 } ")[0]).toBe(
			"keyof T",
		);
	});

	it("absorbs in a union an expression builds too", () => {
		const code = `declare const c: boolean; declare const an: any; declare const un: unknown; declare const nv: never;
const a = c ? an : "s"; const b = c ? un : 1; const d = c ? nv : 1; a; b; d;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "a;"))).toBe("any");
		expect(fixture.queries.typeToString(use(code, "b;"))).toBe("unknown");
		expect(fixture.queries.typeToString(use(code, "d;"))).toBe("1");
	});

	it("drops a string literal beside string", () => {
		expect(declared('string | "a"')).toEqual(["string", TYF_STRING]);
		expect(declared('"a" | string | "b"')).toEqual(["string", TYF_STRING]);
		expect(declared("`a${string}` | string")).toEqual([
			"string",
			TYF_STRING,
		]);
	});

	it("drops number, bigint, and boolean literals the same way", () => {
		expect(declared("1 | number | -2")).toEqual(["number", TYF_NUMBER]);
		expect(declared("1n | bigint")).toEqual(["bigint", TYF_BIGINT]);
		expect(declared("true | boolean | false")[0]).toBe("boolean");
	});

	it("keeps the literals no constituent covers", () => {
		expect(declared('string | 1 | "a" | null')[0]).toBe(
			"string | 1 | null",
		);
		expect(declared('"a" | "b"')[0]).toBe('"a" | "b"');
		expect(declared("true | false")[0]).toBe("true | false");
	});

	it("reduces through an alias written inline", () => {
		expect(declared('(string | number) | ("a" | 1 | true)')[0]).toBe(
			"string | number | true",
		);
	});

	it("drops an enum member beside the primitive its value belongs to", () => {
		expect(declared("number | E.A", "enum E { A, B } ")).toEqual([
			"number",
			TYF_NUMBER,
		]);
		expect(declared("S.X | string", 'enum S { X = "x" } ')).toEqual([
			"string",
			TYF_STRING,
		]);
		expect(declared("E.A | string", "enum E { A, B } ")[0]).toBe(
			"E.A | string",
		);
	});

	it("reads an enum member's value off a constant initializer", () => {
		const prelude =
			'enum F { A = 1 << 2, B = A | 1, C = F.A + 1, D = -A, S = `s`, T = "a" + "b" } ';

		expect(declared("F.B | number", prelude)[0]).toBe("number");
		expect(declared("F.C | F.D | number", prelude)[0]).toBe("number");
		expect(declared("F.S | F.T | string", prelude)[0]).toBe("string");
		expect(declared("F.S | number", prelude)[0]).toBe("F.S | number");
	});

	it("keeps an enum member whose value is computed", () => {
		const prelude =
			"declare function g(): number; enum N { A = g(), B = 2 } ";

		expect(declared("N.A | number", prelude)[0]).toBe("N.A | number");
		expect(declared("N.B | number", prelude)[0]).toBe("number");
		expect(declared("N | number", prelude)[0]).toBe("N.A | number");
	});

	it("reads an enum member's value through a constant", () => {
		const prelude =
			'const cs = "s"; const cn = 3; let ln = 4; const an: number = 5; enum P { A = cs, B = cn, G = -cn, H = cn + cs, I = ln, J = an, K = Infinity, L = late } const late = 7; ';

		expect(declared("P.A | P.H | string", prelude)[0]).toBe("string");
		expect(declared("P.B | P.G | P.K | number", prelude)[0]).toBe("number");

		// A `let`, an annotated constant, and one declared after its use.
		expect(declared("P.I | P.J | P.L | number", prelude)[0]).toBe(
			"P.I | P.J | P.L | number",
		);
		expect(declared("P | string", prelude)[0]).toBe(
			"P.B | P.G | P.I | P.J | P.K | P.L | string",
		);
	});

	it("reads an enum member's value through another enum", () => {
		const prelude =
			'enum O { X = "x", Y = 2 } enum P { C = O.X, D = O.Y, E = O["Y"], F = Math.PI, N = O.Missing } enum Q { A = R.A, B = "q" } enum R { A = 1, B = Q.B as any } ';

		expect(declared("P.C | string", prelude)[0]).toBe("string");
		expect(declared("P.D | P.E | number", prelude)[0]).toBe("number");
		expect(declared("P.F | number", prelude)[0]).toBe("P.F | number");
		expect(declared("P.N | number", prelude)[0]).toBe("P.N | number");

		// `Q` is declared while `R` is, and `R` on the way.
		expect(declared("Q | number", prelude)[0]).toBe("Q.B | number");
		expect(declared("R.A | number", prelude)[0]).toBe("number");
	});

	it("claims nothing for an enum member a name from elsewhere initializes", () => {
		const prelude =
			'import { v, w } from "./v"; namespace NS { export const x = 1; } enum P { A = v, B = w.x, C = NS.x, D = globalThing, E = -v, F = v + 1, G = a.b.c } ';

		expect(declared("P | number", prelude)[0]).toBe("P | number");
		expect(declared("P | string", prelude)[0]).toBe("P | string");
	});

	it("drops an enum every member of which is covered", () => {
		expect(declared("E | number", "enum E { A, B } ")).toEqual([
			"number",
			TYF_NUMBER,
		]);
		expect(declared("S | string", 'enum S { X = "x" } ')[0]).toBe("string");
		expect(declared("E | number", "enum E {} ")[0]).toBe("E | number");
		expect(declared("E | string", "enum E { A, B } ")[0]).toBe(
			"E | string",
		);
	});

	it("leaves the members of a mixed enum the primitive does not cover", () => {
		const prelude = 'enum M { A, B = "b", C = 2 } ';

		expect(declared("M | number", prelude)[0]).toBe("M.B | number");
		expect(declared("M | string", prelude)[0]).toBe("M.A | M.C | string");
		expect(declared("M | number | string", prelude)[0]).toBe(
			"number | string",
		);
		expect(declared("M.A | M | number | M.B", prelude)[0]).toBe(
			"M.B | number",
		);
		expect(declared("M | number", prelude)[1]).toBe(
			TYF_UNION | TYF_NUMBER | TYF_STRING_LITERAL | TYF_ENUM_LITERAL,
		);
	});

	it("reduces against an enum declared after its use", () => {
		const code = `declare const x: E.A | number; declare const y: E | number; enum E { A, B } x; y;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "x;"))).toBe("number");
		expect(fixture.queries.typeToString(use(code, "y;"))).toBe("number");
	});

	it("reduces an enum member a union an expression builds holds", () => {
		const code = `enum E { A, B } enum S { X = "x" } declare const k: boolean; declare const n: number;
const d = k ? E.A : n; let f = k ? S.X : "q"; d; f;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "d;"))).toBe("number");
		expect(fixture.queries.typeToString(use(code, "f;"))).toBe("string");
	});

	it("types E.A in type position as the member", () => {
		const code = `enum E { A, B } declare const x: E.A; declare const y: E.Missing; x; y;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeFlags(use(code, "x;"))).toBe(
			TYF_NUMBER_LITERAL | TYF_ENUM_LITERAL,
		);
		expect(fixture.queries.isTypeOf(use(code, "x;"), "number")).toBe(true);
		expect(fixture.queries.typeToString(use(code, "x;"))).toBe("E.A");
		expect(fixture.queries.typeToString(use(code, "y;"))).toBe("E.Missing");
		expect(fixture.queries.isTypeOf(use(code, "y;"), "number")).toBe(false);
	});

	it("keeps what is not a plain literal", () => {
		expect(declared('string | ("a" & { b: 1 })')[1] & TYF_UNION).toBe(
			TYF_UNION,
		);
		expect(declared("string | S", 'type S = "a"; ')[0]).toBe("string");
		expect(declared("string | O", "type O = { a: 1 }; ")[0]).toBe(
			"string | O",
		);
	});

	it("reduces a union an expression builds", () => {
		const code = `declare const s: string; declare const c: boolean; const v = c ? s : "a"; v;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeId(use(code, "v;"))).toBe(TYPE_STRING);
	});
});

describe("number literals of one value", () => {
	/**
	 * How a union annotation is rendered once recorded.
	 * @param annotation The type as written.
	 * @returns The rendering.
	 */
	function rendered(annotation: string): string {
		const code = `declare const x: ${annotation}; x;`;
		const fixture = typesOf(code);

		return fixture.queries.typeToString(use(code, "x;"));
	}

	it("are one constituent, whatever the radix", () => {
		const code = `declare const x: 0x10 | 16; x;`;
		const fixture = typesOf(code);
		const type = fixture.queries.getTypeId(use(code, "x;"));

		expect(fixture.queries.constituentTypeIds(type)).toHaveLength(1);
		expect(fixture.queries.getTypeFlags(use(code, "x;"))).toBe(
			TYF_NUMBER_LITERAL,
		);
		expect(rendered("0x10 | 16")).toBe("0x10");
		expect(rendered("16 | 0X10 | 0o20 | 0b1_0000 | 1_6 | 17")).toBe(
			"16 | 17",
		);
	});

	it("are one constituent, however the decimal is written", () => {
		expect(rendered("1 | 1.0 | 1e0 | 1. | 10e-1 | 2")).toBe("1 | 2");
		expect(rendered(".5 | 0.5 | 5E-1")).toBe(".5");
		expect(rendered("1_000 | 1e3 | 1000.0")).toBe("1_000");
	});

	it("compare negative literals by value too", () => {
		expect(rendered("-1 | -0x1 | - 1 | 1")).toBe("-1 | 1");
	});

	it("stay apart when the values differ", () => {
		expect(rendered("1 | 2 | 0x3")).toBe("1 | 2 | 0x3");
		expect(rendered("0.1 | 0.10000001")).toBe("0.1 | 0.10000001");
		expect(rendered('1 | "1"')).toBe('1 | "1"');
		expect(rendered("1 | 1n")).toBe("1 | 1n");
	});

	it("round a literal too long for a double the way the engine does", () => {
		expect(rendered("9007199254740993 | 9007199254740992")).toBe(
			"9007199254740993",
		);
		expect(rendered("0x20000000000001 | 0x20000000000000")).toBe(
			"0x20000000000001",
		);
	});

	it("are one bigint constituent, whatever the radix", () => {
		const code = `declare const x: 0x10n | 16n; x;`;
		const fixture = typesOf(code);
		const type = fixture.queries.getTypeId(use(code, "x;"));

		expect(fixture.queries.constituentTypeIds(type)).toHaveLength(1);
		expect(fixture.queries.getTypeFlags(use(code, "x;"))).toBe(
			TYF_BIGINT_LITERAL,
		);
		expect(rendered("0x10n | 16n")).toBe("0x10n");
		expect(rendered("1_0n | 10n | 0b1010n | 0o12n | 0XAn | 11n")).toBe(
			"1_0n | 11n",
		);
		expect(
			rendered(
				"0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFn | 87112285931760246646623899502532662132735n | 1n",
			),
		).toBe("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFn | 1n");
	});

	it("tell a negative bigint from a positive one, and from a number", () => {
		expect(rendered("-1n | - 0x1n | 1n")).toBe("-1n | 1n");
		expect(rendered("-0n | 0n")).toBe("-0n");
		expect(rendered("1n | 1 | 0x1n")).toBe("1n | 1");

		const code = `declare const x: -1n; x;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isTypeOf(use(code, "x;"), "bigint")).toBe(true);
		expect(fixture.queries.isTypeOf(use(code, "x;"), "number")).toBe(false);
	});

	it("leave an enum member beside the number it equals", () => {
		const code = `enum E { A = 1 } declare const x: 1 | E.A; x;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "x;"))).toBe("1 | E.A");
	});
});

describe("boolean as a constituent", () => {
	/**
	 * The constituents of the type a binding `x` is declared with.
	 * @param annotation The type as written.
	 * @param prelude Declarations the annotation needs.
	 * @returns The fixture and the constituent type IDs.
	 */
	function constituents(
		annotation: string,
		prelude = "",
	): [TypesFixture, number[]] {
		const code = `${prelude}declare const x: ${annotation}; x;`;
		const fixture = typesOf(code);

		return [
			fixture,
			fixture.queries.constituentTypeIds(
				fixture.queries.getTypeId(use(code, "x;")),
			),
		];
	}

	it("expands to false and true inside a union", () => {
		expect(constituents("boolean | string")[1]).toEqual([
			TYPE_FALSE,
			TYPE_TRUE,
			TYPE_STRING,
		]);
		expect(constituents("string | boolean | null")[1]).toEqual([
			TYPE_STRING,
			TYPE_FALSE,
			TYPE_TRUE,
			TYPE_NULL,
		]);
	});

	it("expands on its own, as the checker's boolean is a union", () => {
		expect(constituents("boolean")[1]).toEqual([TYPE_FALSE, TYPE_TRUE]);
		expect(typesOf("").queries.constituentTypeIds(TYPE_BOOLEAN)).toEqual([
			TYPE_FALSE,
			TYPE_TRUE,
		]);
	});

	it("leaves every other type alone", () => {
		expect(constituents("string")[1]).toEqual([TYPE_STRING]);
		expect(constituents("true | string")[1]).toEqual([
			TYPE_TRUE,
			TYPE_STRING,
		]);
		expect(constituents("true | false")[1]).toEqual([
			TYPE_TRUE,
			TYPE_FALSE,
		]);
		expect(typesOf("").queries.constituentTypeIds(TYPE_NONE)).toEqual([]);
	});

	it("returns an intersection's constituents as recorded", () => {
		const [fixture, parts] = constituents("boolean & { brand: 1 }");

		expect(parts).toHaveLength(2);
		expect(parts[0]).toBe(TYPE_BOOLEAN);
		expect(fixture.queries.isTypeOfById(parts[1], "object")).toBe(true);
	});

	it("does not change how the union classifies or renders", () => {
		const code = `declare const x: boolean | string; declare const b: boolean | true; x; b;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "x;"))).toBe(
			"boolean | string",
		);
		expect(fixture.queries.isTypeOf(use(code, "b;"), "boolean")).toBe(true);
		expect(fixture.queries.getTypeFlags(use(code, "x;"))).toBe(
			TYF_UNION | TYF_BOOLEAN | TYF_STRING,
		);
	});
});

describe("an enum as a union of its members", () => {
	/**
	 * The rendered constituents of the type a binding `x` is declared with.
	 * @param prelude The declarations the annotation needs.
	 * @param annotation The type as written.
	 * @returns One rendering per constituent.
	 */
	function members(prelude: string, annotation: string): string[] {
		const code = `${prelude} declare const x: ${annotation}; x;`;
		const fixture = typesOf(code);

		return fixture.queries
			.constituentTypeIds(fixture.queries.getTypeId(use(code, "x;")))
			.map(id => fixture.queries.typeToStringById(id));
	}

	it("expands to its members' types", () => {
		const code = `enum E { A, B } declare const x: E; x;`;
		const fixture = typesOf(code);
		const parts = fixture.queries.constituentTypeIds(
			fixture.queries.getTypeId(use(code, "x;")),
		);

		expect(parts).toHaveLength(2);

		for (const part of parts) {
			expect(fixture.queries.typeFlagsById(part) & TYF_ENUM_LITERAL).toBe(
				TYF_ENUM_LITERAL,
			);
		}

		expect(parts.map(id => fixture.queries.typeToStringById(id))).toEqual([
			"E.A",
			"E.B",
		]);
	});

	it("expands inside a union, beside what else is there", () => {
		expect(members("enum E { A, B }", "E | string | boolean")).toEqual([
			"E.A",
			"E.B",
			"string",
			"false",
			"true",
		]);
	});

	it("reads literal initializers of every kind", () => {
		expect(members('enum S { A = "a", B = "b" }', "S")).toEqual([
			"S.A",
			"S.B",
		]);
		expect(members("enum N { A = -1, B = 0x10, C }", "N")).toEqual([
			"N.A",
			"N.B",
			"N.C",
		]);
		expect(members("declare const enum C { A = 1 }", "C")).toEqual(["C.A"]);
	});

	it("expands the enum type itself, not only a reference to it", () => {
		const code = `enum E { A, B } declare const x: E; x;`;
		const fixture = typesOf(code);
		const enumType = fixture.queries.getResolvedTypeId(use(code, "x;"));

		expect(fixture.queries.constituentTypeIds(enumType)).toHaveLength(2);
	});

	it("expands an enum with a computed member too", () => {
		expect(
			members(
				"declare function f(): number; enum E { A = f(), B = 2 }",
				"E",
			),
		).toEqual(["E.A", "E.B"]);
		expect(members("enum E { A = 1 << 2, B = A | 1 }", "E")).toEqual([
			"E.A",
			"E.B",
		]);
		expect(
			members("enum E { A = `a`, B = E.A + 1 }", "E | number"),
		).toEqual(["E.A", "E.B", "number"]);
	});

	it("expands an enum declared twice to every declaration's members", () => {
		expect(members("enum E { A } enum E { B = 1 }", "E")).toEqual([
			"E.A",
			"E.B",
		]);
		expect(
			members(
				'enum E { A = "a" } enum E { B = "b" } enum E { C = A }',
				"E",
			),
		).toEqual(["E.A", "E.B"]);

		const code = `enum E { A } declare const x: E; declare const y: E.B | number; enum E { B = 1 } const b = E.B; x; y; b;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "b;"))).toBe("E.B");
		expect(fixture.queries.typeToString(use(code, "y;"))).toBe("number");
		expect(fixture.queries.isTypeOf(use(code, "x;"), "number")).toBe(true);
	});

	it("leaves an enum with no members whole", () => {
		expect(members("enum E {}", "E")).toEqual(["E"]);
	});

	it("leaves a member, and a value that is no enum, alone", () => {
		const code = `enum E { A, B } const a = E.A; a;`;
		const fixture = typesOf(code);
		const member = fixture.queries.getTypeId(use(code, "a;"));

		expect(fixture.queries.constituentTypeIds(member)).toEqual([member]);
		expect(members("interface I { a: 1 }", "I")).toEqual(["I"]);
	});

	it("does not change how the enum classifies or renders", () => {
		const code = `enum E { A, B } declare const x: E | null; x;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "x;"))).toBe("E | null");
		expect(fixture.queries.isEnumLike(use(code, "x;"))).toBe(false);
		expect(fixture.queries.mayBeNullish(use(code, "x;"))).toBe(true);
	});
});

describe("an enum member as a unit type", () => {
	/**
	 * Renders the type an annotation declares, then its constituents.
	 * @param annotation The type annotation.
	 * @param prelude Declarations the annotation refers to.
	 * @returns The rendered type, then each constituent's.
	 */
	function unit(annotation: string, prelude: string): string[] {
		const code = `${prelude}declare const x: ${annotation}; x;`;
		const fixture = typesOf(code);

		return [
			fixture.queries.typeToString(use(code, "x;")),
			...fixture.queries
				.constituentTypeIds(fixture.queries.getTypeId(use(code, "x;")))
				.map(id => fixture.queries.typeToStringById(id)),
		];
	}

	const ENUMS =
		'enum D { A = 1, B = 1, C = "c", D2 = "c", Z = 2 } enum E { X, Y } enum F { X, Y } enum S { Only = "o" } ';

	it("gives two members that state one value one type", () => {
		expect(unit("D", ENUMS)).toEqual(["D", "D.A", "D.C", "D.Z"]);
		expect(unit("D.A | D.B", ENUMS)).toEqual(["D.A", "D.A"]);
		expect(unit("D.B", ENUMS)[0]).toBe("D.A");
		expect(unit("D | number", ENUMS)[0]).toBe("D.C | number");

		const code = `${ENUMS}const b = D.B; const d = D.D2; b; d;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "b;"))).toBe("D.A");
		expect(fixture.queries.typeToString(use(code, "d;"))).toBe("D.C");
	});

	it("folds the arithmetic that states a member's value", () => {
		const prelude = `const k = 4; enum Two { V = 2 }
enum Ar { A = 1 << 4, B = 16, C = 0x10, D = 2 ** 4, E = 32 >> 1, F = -16 >>> 28, G = 15, H = 5 % 3, I = 2, J = 7 / 2, K = 3.5, L = ~-17, M = 1_6, N = k * 4, O = Two.V + 14, P = (1 | 2) & 3, Q = 3, R = -1 >>> 0, S = 4294967295, T = 1 << 31, U = -2147483648, V = 0.1 + 0.2, W = 0.3, X = -0, Y = 0, Z = (-2) ** 3, AA = -8 } `;

		expect(unit("Ar", prelude).slice(1)).toEqual([
			"Ar.A",
			"Ar.F",
			"Ar.H",
			"Ar.J",
			"Ar.P",
			"Ar.R",
			"Ar.T",
			"Ar.V",
			"Ar.W",
			"Ar.X",
			"Ar.Z",
		]);
	});

	it("counts up from the member before", () => {
		const prelude = "enum Auto { A, B, C = 1, D, E = 5, F, G = F } ";

		expect(unit("Auto", prelude).slice(1)).toEqual([
			"Auto.A",
			"Auto.B",
			"Auto.D",
			"Auto.E",
			"Auto.F",
		]);
	});

	it("folds the strings a member's value is joined from", () => {
		const prelude =
			'const ks = "s"; enum St { A = "a" + "b", B = "ab", C = ks + "x", D = "sx", E = `ab`, F = "a" + 1, G = "a1", H = 12 + "x", I = "12x" } ';

		expect(unit("St", prelude).slice(1)).toEqual([
			"St.A",
			"St.C",
			"St.F",
			"St.H",
		]);
	});

	it("spells a number joined into a string the way the language does", () => {
		const prelude =
			'enum St { A = "n" + 1.5, B = "n1.5", C = "v" + (0.1 + 0.2), D = "v0.30000000000000004", E = "v" + 1e21, F = "v1e+21", G = "v" + 1e-7, H = "v1e-7", I = "v" + 123456789012345680000, J = "v123456789012345680000", K = "v" + 0.000001, L = "v0.000001", M = "v" + -0, N = "v0", O = "v" + 2 / 0, P = "vInfinity", Q = "v" + -2.5e-10, R = "v-2.5e-10" } ';

		expect(unit("St", prelude).slice(1)).toEqual([
			"St.A",
			"St.C",
			"St.E",
			"St.G",
			"St.I",
			"St.K",
			"St.M",
			"St.O",
			"St.Q",
		]);
	});

	it("reads the escapes in a template with no substitution", () => {
		const prelude =
			'enum Tp { A = `a\\nb`, B = "a\\nb", C = `q\\u0041`, D = "qA", E = `two\nlines`, F = "two\\nlines" } ';

		expect(unit("Tp", prelude).slice(1)).toEqual(["Tp.A", "Tp.C", "Tp.E"]);
	});

	it("types a template with a malformed escape as a string", () => {
		for (const escape of ["\\u{110000}", "\\u{r}", "\\xg"]) {
			const fixture = typesOf(
				`const a = \`${escape}\`; type T = \`${escape}\`; tag\`${escape}\`;`,
			);

			expect(
				fixture.queries.getTypeId(nodeOf(fixture, "TemplateLiteral")),
			).toBe(TYPE_STRING);

			// The type is read by a path of its own.
			expect(
				fixture.queries.getTypeId(nodeOf(fixture, "TSLiteralType")),
			).toBe(TYPE_STRING);
		}
	});

	it("folds a template whose substitutions fold", () => {
		const prelude =
			'const s = "s"; enum St { A = `x${s}`, B = "xs", C = `n${1 + 1}${St.A}`, D = "n2xs", E = `${""}`, F = "" } ';

		expect(unit("St", prelude).slice(1)).toEqual(["St.A", "St.C", "St.E"]);
	});

	it("keeps apart members whose value it does not fold", () => {
		const prelude =
			'declare const s: string; enum St { A = `x${s}`, B = "xs" } enum Big { A = 2 ** 60, B = 1152921504606846976, C = 2 ** 0.5, D = 1.4142135623730951 } ';

		expect(unit("St", prelude).slice(1)).toEqual(["St.A", "St.B"]);
		expect(unit("Big", prelude).slice(1)).toEqual([
			"Big.A",
			"Big.B",
			"Big.C",
			"Big.D",
		]);

		// Neither is known to differ, so neither is ruled out.
		expect(unit("St.A & St.B", prelude)[0]).toBe("St.A & St.B");
	});

	it("shares no value between two members, or a member and a literal", () => {
		expect(unit("D.A & D.Z", ENUMS)[0]).toBe("never");
		expect(unit("E.X & E.Y", ENUMS)[0]).toBe("never");
		expect(unit("E.X & F.X", ENUMS)[0]).toBe("never");
		expect(unit("E.X & 0", ENUMS)[0]).toBe("never");
		expect(unit('D.C & "c"', ENUMS)[0]).toBe("never");
		expect(unit('(E.X | "s") & 0', ENUMS)[0]).toBe("never");
		expect(unit('(D.A | "x") & D.Z', ENUMS)[0]).toBe("never");
		expect(unit("D.A & D.B", ENUMS)[0]).toBe("D.A");
		expect(unit("(D.A | null) & D.B", ENUMS)[0]).toBe("D.A");
		expect(unit("E.X & E.X", ENUMS)[0]).toBe("E.X");
	});

	it("narrows an enum to the member it is intersected with", () => {
		expect(unit("E & E.X", ENUMS)[0]).toBe("E.X");
		expect(unit("E.Y & E", ENUMS)[0]).toBe("E.Y");
		expect(unit('(E | "s") & E.Y', ENUMS)[0]).toBe("E.Y");
		expect(unit("D & D.B", ENUMS)[0]).toBe("D.A");
		expect(unit("E & E", ENUMS)[0]).toBe("E");
		expect(unit("E & EE", `${ENUMS}type EE = E; `)[0]).toBe("E");
	});

	it("shares no value between an enum and a literal or another enum", () => {
		expect(unit("E & 0", ENUMS)[0]).toBe("never");
		expect(unit("E & F", ENUMS)[0]).toBe("never");
		expect(unit("E & F.X", ENUMS)[0]).toBe("never");
		expect(unit("D & 1", ENUMS)[0]).toBe("never");
	});

	it("names the enum where every member of it is left", () => {
		expect(unit("(D | null) & {}", ENUMS)[0]).toBe("D");
		expect(unit("S.Only & {}", ENUMS)[0]).toBe("S");
		expect(unit("(D | boolean) & (number | string)", ENUMS)[0]).toBe("D");

		// `string` covers the member that is one, so the enum is not whole.
		expect(unit("(D | string) & (number | string)", ENUMS)[0]).toBe(
			"D.A | D.Z | string",
		);
	});

	it("leaves a member that hides an enum of its name unread", () => {
		const prelude =
			'enum Z { V = "v" } enum Sh { Z = 1, A = Z.V, B = "v" } ';

		expect(unit("Sh.A & string", prelude)[0]).toBe("Sh.A & string");
		expect(unit("Sh", prelude).slice(1)).toEqual(["Sh.Z", "Sh.A", "Sh.B"]);
	});
});

describe("rendering a deferred type", () => {
	/**
	 * How the type a binding `x` is declared with is rendered.
	 * @param annotation The type as written.
	 * @param prelude Declarations the annotation needs.
	 * @returns The rendering.
	 */
	function rendered(annotation: string, prelude = ""): string {
		const code = `${prelude}declare const x: ${annotation}; x;`;
		const fixture = typesOf(code);

		return fixture.queries.typeToString(use(code, "x;"));
	}

	it("prints the source text of a type operator", () => {
		expect(rendered("keyof T", "class T { a = 1; b = 2 } ")).toBe(
			"keyof T",
		);
		expect(rendered("typeof y", "declare const y: number; ")).toBe(
			"typeof y",
		);
		expect(rendered("unique symbol")).toBe("unique symbol");
	});

	it("prints conditional, mapped, and indexed-access types", () => {
		expect(rendered("T extends string ? 1 : 2", "type T = string; ")).toBe(
			"T extends string ? 1 : 2",
		);
		expect(rendered("{ [K in 'a' | 'b']: K }")).toBe(
			"{ [K in 'a' | 'b']: K }",
		);
		expect(rendered('T["a"]', "class T { a = 1 } ")).toBe('T["a"]');
	});

	it("collapses the whitespace of a type written over several lines", () => {
		expect(rendered("{\n\t[K in 'a']:\n\t\tK;\n}")).toBe(
			"{ [K in 'a']: K; }",
		);
	});

	it("prints it where it sits inside another type", () => {
		expect(rendered("(keyof T)[] | null", "class T { a = 1 } ")).toBe(
			"(keyof T)[] | null",
		);
		expect(rendered("Promise<typeof y>", "declare const y: 1; ")).toBe(
			"Promise<typeof y>",
		);
		expect(rendered("{ k: keyof T }", "class T { a = 1 } ")).toBe(
			"{ k: keyof T }",
		);
	});

	it("still renders a qualified name by its name", () => {
		expect(rendered("NS.Inner<string>")).toBe("NS.Inner<string>");
	});

	it("still claims nothing about the type", () => {
		const code = `class T { a = 1 } declare const x: keyof T; x;`;
		const fixture = typesOf(code);

		expect(fixture.queries.isTypeOf(use(code, "x;"), "string")).toBe(false);
		expect(fixture.queries.mayBeNullish(use(code, "x;"))).toBe(true);
	});

	it("marks the gap when the source text is out of reach", () => {
		const code = `class T { a = 1 } declare const x: (keyof T)[]; x;`;
		const parsed = parse(code);
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
		);
		const copy = parsed.slice(0);
		const queries = new Types(types, copy);

		expect(queries.typeToString(use(code, "x;"))).toBe("?[]");
		expect(queries.typeToString(use(code, "x;"))).toBe("?[]");
	});

	it("prints it from the text it is handed", () => {
		const code = `class T { a = 1 } declare const x: keyof T; x;`;
		const parsed = parse(code);
		const scope = analyze(parsed, { sourceType: "module" });
		const types = inferTypes(parsed, scope);
		const queries = new Types(types, parsed.slice(0), { text: code });

		expect(queries.typeToString(use(code, "x;"))).toBe("keyof T");
		expect(() => new Types(types, parsed.slice(0), { text: "x" })).toThrow(
			TypeError,
		);
		expect(
			JSON.stringify(
				toTypeTree(types, parsed.slice(0), scope, { text: code }),
			),
		).toContain("keyof T");
	});

	it("takes the text as a fallback, never an override", () => {
		const code = `class T { a = 1 } declare const x: keyof T; x;`;
		const parsed = parse(code, { source: true });
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
		);
		const queries = new Types(types, parsed.slice(0), {
			text: code.replace("keyof", "KEYOF"),
		});

		expect(queries.typeToString(use(code, "x;"))).toBe("keyof T");
	});
});

describe("rendering what a signature does not state", () => {
	/**
	 * How the value of a binding is rendered.
	 * @param code The program, ending in a use of `f`.
	 * @returns The rendering.
	 */
	function rendered(code: string): string {
		return typesOf(code).queries.typeToString(use(code, "f;"));
	}

	it("does not claim a return type that was not written", () => {
		expect(rendered(`declare function f(a: string); f;`)).toBe(
			"(string) => ?",
		);
		expect(rendered(`const f = (a: number, b) => { return b; }; f;`)).toBe(
			"(number, ?) => ?",
		);
		expect(rendered(`declare function f(a: string); f;`)).not.toContain(
			"unknown",
		);
	});

	it("does not claim a parameter type that was not written", () => {
		expect(rendered(`function f(a, b: string): void {} f;`)).toBe(
			"(?, string) => void",
		);
		expect(rendered(`declare function f(a); f;`)).toBe("(?) => ?");
	});

	it("renders what was written as before", () => {
		expect(rendered(`function f(a: string): number { return 1; } f;`)).toBe(
			"(string) => number",
		);
		expect(rendered(`declare const f: (a: unknown) => unknown; f;`)).toBe(
			"(unknown) => unknown",
		);
		expect(rendered(`async function f(a) { return a; } f;`)).toBe(
			"(?) => Promise<unknown>",
		);
	});

	it("marks the gaps in an overloaded function's signatures", () => {
		expect(
			rendered(`function f(a: string): string;
function f(a: number);
function f(a: any): any { return a; }
f;`),
		).toBe("{ (string): string; (number): ?; }");
	});

	it("marks the gap in a method and a nested function type", () => {
		const code = `const o = { m(a: string) { return n; }, n: (b) => { return b; } }; declare const n; o;`;
		const fixture = typesOf(code);

		expect(fixture.queries.typeToString(use(code, "o;"))).toBe(
			"{ m: (string) => ?; n: (?) => ? }",
		);
	});

	it("still answers unknown for a node nothing is recorded for", () => {
		const code = `const f = missing.x; f;`;
		const fixture = typesOf(code);

		expect(fixture.queries.getTypeId(use(code, "f;"))).toBe(TYPE_NONE);
		expect(fixture.queries.typeToString(use(code, "f;"))).toBe("unknown");
	});
});

describe("an array literal with a spread", () => {
	/**
	 * Renders the types of the bindings a program declares and then names.
	 * @param code The program, ending in one `name;` per binding.
	 * @param names The bindings to render.
	 * @returns The rendered types, in order.
	 */
	function rendered(code: string, names: string[]): string[] {
		const fixture = typesOf(code);

		return names.map(name =>
			fixture.queries.typeToString(use(code, `${name};`)),
		);
	}

	const PRELUDE = `declare const s: Set<number>; declare const tp: [1, 2]; declare const to: [1, 2?]; declare const tr: [string, ...boolean[]];
declare const xs: number[]; declare const str: string; declare const an: any; declare const us: string[] | Set<number>;`;

	it("takes what iterating the spread value yields", () => {
		const code = `${PRELUDE}
const a = [...s]; const b = [...str]; const c = [...an]; const d = [...us]; const e = ["a", ...xs]; a; b; c; d; e;`;

		expect(rendered(code, ["a", "b", "c", "d", "e"])).toEqual([
			"number[]",
			"string[]",
			"any[]",
			"(string | number)[]",
			"(string | number)[]",
		]);
	});

	it("takes a tuple's elements without widening them", () => {
		const code = `${PRELUDE}
const a = [...tp]; const b = [...to]; const c = [...tr]; let d = [...tp]; const e = [...tp, "x" as const]; a; b; c; d; e;`;

		expect(rendered(code, ["a", "b", "c", "d", "e"])).toEqual([
			"(1 | 2)[]",
			"(1 | 2 | undefined)[]",
			"(string | boolean)[]",
			"(1 | 2)[]",
			'(1 | 2 | "x")[]',
		]);
	});

	it("widens the literals written beside the spread", () => {
		const code = `${PRELUDE}
const a = [1, ...tp]; const b = [1, ...s]; a; b;`;

		expect(rendered(code, ["a", "b"])).toEqual(["number[]", "number[]"]);
	});

	it("claims nothing for a spread it cannot iterate", () => {
		const code = `${PRELUDE} declare const n: number; declare function f(): Unknown;
const a = [...n]; const b = [...f()]; const c = [1, ...missing]; a; b; c;`;

		expect(rendered(code, ["a", "b", "c"])).toEqual([
			"unknown[]",
			"unknown[]",
			"unknown[]",
		]);
	});
});
