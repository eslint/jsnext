/**
 * @fileoverview The members of a class or an interface of the standard
 * library, read by type: `get` on a `Map<string, number>` is
 * `(key: string) => number | undefined`. They are read from the library's
 * own buffer, mounted beside the file's, with the reference's type
 * arguments in place of the library's type parameters.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	TMF_METHOD,
	TMF_OPTIONAL,
	TMF_READONLY,
	TMF_SYMBOL,
	Types,
} from "../../src/index.js";
import { typesOf } from "./helpers.js";

/**
 * A reference to a name where it is read alone, `name;`.
 * @param code The source text.
 * @param name The name.
 * @returns The reference.
 */
function use(
	code: string,
	name: string,
): { type: string; start: number; end: number } {
	const start = new RegExp(`(?<![\\w$])${name};`, "u").exec(code)!.index;

	return { type: "Identifier", start, end: start + name.length };
}

/**
 * The type of a member of a name, spelled out.
 * @param queries The queries.
 * @param code The source text.
 * @param name The name.
 * @param member The member's name.
 * @returns The type as text, `null` for a member with none.
 */
function memberOf(
	queries: Types,
	code: string,
	name: string,
	member: string,
): string | null {
	const type = queries.getPropertyTypeId(use(code, name), member);

	return type === 0 ? null : queries.typeToStringById(type);
}

const CODE = `declare const map: Map<string, number>; declare const list: string[]; declare const fixed: readonly number[];
declare const promise: Promise<boolean>; declare const match: RegExpMatchArray; declare const set: Set<{ a: 1 }>;
declare const date: Date; declare const pair: [1, 2]; declare const text: string; declare const error: Error;
map; list; fixed; promise; match; set; date; pair; text; error;`;

describe("a member of a type of the standard library", () => {
	it("has the library's type, with the type arguments in it", () => {
		const { queries } = typesOf(CODE);

		expect(memberOf(queries, CODE, "map", "get")).toBe(
			"(string) => number | undefined",
		);
		expect(memberOf(queries, CODE, "map", "has")).toBe(
			"(string) => boolean",
		);
		expect(memberOf(queries, CODE, "map", "size")).toBe("number");
		expect(memberOf(queries, CODE, "map", "forEach")).toBe(
			"((number, string, Map<string, number>) => void, any) => void",
		);
		expect(memberOf(queries, CODE, "set", "has")).toBe(
			"({ a: 1 }) => boolean",
		);
		expect(memberOf(queries, CODE, "promise", "finally")).toBe(
			"((() => void) | null | undefined) => Promise<boolean>",
		);
		expect(memberOf(queries, CODE, "date", "getTime")).toBe("() => number");
		expect(memberOf(queries, CODE, "error", "message")).toBe("string");

		// A member no declaration of the type writes.
		expect(memberOf(queries, CODE, "map", "nope")).toBeNull();
	});

	it("is read under a well-known symbol too", () => {
		const { queries } = typesOf(CODE);

		expect(memberOf(queries, CODE, "map", "[Symbol.iterator]")).toBe(
			"() => MapIterator<[string, number]>",
		);
		expect(memberOf(queries, CODE, "list", "[Symbol.iterator]")).toBe(
			"() => ArrayIterator<string>",
		);
		expect(memberOf(queries, CODE, "promise", "[Symbol.toStringTag]")).toBe(
			"string",
		);

		// A primitive's, from the interface the library boxes it as.
		expect(memberOf(queries, CODE, "text", "[Symbol.iterator]")).toBe(
			"() => StringIterator<string>",
		);
		expect(
			queries.getPropertyFlags(use(CODE, "text"), "[Symbol.iterator]"),
		).toBe(TMF_METHOD | TMF_SYMBOL);
		expect(memberOf(queries, CODE, "text", "toUpperCase")).toBe(
			"() => string",
		);
	});

	it("is read off an array as `Array` and `ReadonlyArray` declare it", () => {
		const { queries } = typesOf(CODE);

		expect(memberOf(queries, CODE, "list", "push")).toBe(
			"(string[]) => number",
		);
		expect(memberOf(queries, CODE, "list", "at")).toBe(
			"(number) => string | undefined",
		);
		expect(memberOf(queries, CODE, "list", "length")).toBe("number");
		expect(memberOf(queries, CODE, "fixed", "includes")).toBe(
			"(number, number | undefined) => boolean",
		);
		expect(memberOf(queries, CODE, "fixed", "push")).toBeNull();

		// A tuple is an array of its elements, between them.
		expect(memberOf(queries, CODE, "pair", "push")).toBe(
			"((1 | 2)[]) => number",
		);
	});

	it("is read through a base the library writes", () => {
		const { queries } = typesOf(CODE);

		expect(memberOf(queries, CODE, "match", "index")).toBe("number");
		expect(memberOf(queries, CODE, "match", "push")).toBe(
			"(string[]) => number",
		);
		expect(memberOf(queries, CODE, "match", "length")).toBe("number");
	});

	it("has the flags it is declared with", () => {
		const { queries } = typesOf(CODE);

		expect(queries.getPropertyFlags(use(CODE, "map"), "size")).toBe(
			TMF_READONLY,
		);
		expect(queries.getPropertyFlags(use(CODE, "map"), "get")).toBe(
			TMF_METHOD,
		);
		expect(queries.getPropertyFlags(use(CODE, "error"), "cause")).toBe(
			TMF_OPTIONAL,
		);
		expect(
			queries.getPropertyFlags(use(CODE, "map"), "[Symbol.iterator]"),
		).toBe(TMF_METHOD | TMF_SYMBOL);
		expect(queries.getPropertyFlags(use(CODE, "map"), "nope")).toBe(0);

		// The library's declaration is in no file the queries were given.
		expect(
			queries.getPropertyDeclaration(use(CODE, "map"), "get"),
		).toBeNull();
	});

	it("is answered as declared where the argument cannot be written in", () => {
		const { queries } = typesOf(CODE);

		// A method with type parameters of its own keeps them.
		expect(memberOf(queries, CODE, "list", "map")).toBe(
			"((string, number, string[]) => U, any) => U[]",
		);
	});

	it("is read for a type a namespace of the library declares once", () => {
		const code = `declare const collator: Intl.Collator; declare const segments: Intl.Segments; declare const locale: Intl.Locale;
declare const format: Intl.NumberFormat; declare const options: Intl.DateTimeFormatOptions;
collator; segments; locale; format; options;`;
		const { queries } = typesOf(code);

		expect(queries.getPropertyNames(use(code, "collator"))).toEqual([
			"compare",
			"resolvedOptions",
		]);
		expect(queries.getBaseTypeIds(use(code, "collator"))).toEqual([]);
		expect(queries.getIndexSignatures(use(code, "collator"))).toEqual([]);
		expect(memberOf(queries, code, "collator", "resolvedOptions")).toBe(
			"() => ResolvedCollatorOptions",
		);

		// Its members under a symbol are read off the record's own list.
		expect(queries.getPropertyNames(use(code, "segments"))).toEqual([
			"containing",
			"[Symbol.iterator]",
		]);
		expect(queries.getPropertyNames(use(code, "locale"))).toContain(
			"language",
		);
	});

	it("is read for a type several blocks of a namespace add to", () => {
		const code = `declare const format: Intl.NumberFormat; declare const options: Intl.DateTimeFormatOptions;
declare const plural: Intl.PluralRules;
format; options; plural;`;
		const { queries } = typesOf(code);

		/*
		 * The library adds to these in a `namespace Intl` for each
		 * version of the language, and each is one type with them all.
		 */
		expect(queries.getPropertyNames(use(code, "format"))).toEqual([
			"format",
			"resolvedOptions",
			"formatToParts",
			"formatRange",
			"formatRangeToParts",
		]);
		expect(queries.getBaseTypeIds(use(code, "format"))).toEqual([]);
		expect(queries.getIndexSignatures(use(code, "format"))).toEqual([]);
		expect(memberOf(queries, code, "format", "format")).toBe(
			"{ (number): string; (number | bigint): string; (number | bigint | StringNumericLiteral): string; }",
		);
		expect(memberOf(queries, code, "format", "formatRange")).toBe(
			"(number | bigint | StringNumericLiteral, number | bigint | StringNumericLiteral) => string",
		);
		expect(memberOf(queries, code, "format", "resolvedOptions")).toBe(
			"() => ResolvedNumberFormatOptions",
		);

		expect(queries.getPropertyNames(use(code, "options"))).toEqual([
			"localeMatcher",
			"weekday",
			"era",
			"year",
			"month",
			"day",
			"hour",
			"minute",
			"second",
			"timeZoneName",
			"formatMatcher",
			"hour12",
			"timeZone",
			"calendar",
			"dayPeriod",
			"numberingSystem",
			"dateStyle",
			"timeStyle",
			"hourCycle",
			"fractionalSecondDigits",
		]);
		expect(memberOf(queries, code, "options", "dateStyle")).toBe(
			'"full" | "long" | "medium" | "short" | undefined',
		);

		// A name one block reads is what another declares.
		expect(memberOf(queries, code, "plural", "select")).toBe(
			"(number) => LDMLPluralRule",
		);
	});

	it("is not read for a type the program adds to", () => {
		const code = `interface Map<K, V> { get(key: K, fallback: V): V }
declare const map: Map<string, number>; declare const set: Set<string>;
map; set;`;
		const parsed = parse(code);
		const queries = new Types(
			inferTypes(parsed, analyze(parsed, { sourceType: "script" })),
			parsed,
		);

		expect(memberOf(queries, code, "map", "has")).toBeNull();
		expect(memberOf(queries, code, "set", "has")).toBe(
			"(string) => boolean",
		);

		// Nor for one a buffer given as a global adds to.
		const added = parse(
			`interface Set<T> { has(value: T, deep: boolean): boolean }`,
		);
		const globals = [
			inferTypes(added, analyze(added, { sourceType: "script" })),
		];
		const reading = `declare const set: Set<string>; declare const map: Map<string, 1>; set; map;`;
		const read = parse(reading);
		const given = new Types(
			inferTypes(read, analyze(read, { sourceType: "module" }), {
				globals,
			}),
			read,
			{ globals },
		);

		expect(memberOf(given, reading, "set", "add")).toBeNull();
		expect(memberOf(given, reading, "map", "has")).toBe(
			"(string) => boolean",
		);
	});
});
