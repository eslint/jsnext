/**
 * @fileoverview A call through a generic type named with no type
 * arguments: the type's parameters are their defaults, and overloads that
 * all return one type leave the call's type in no doubt.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferProgramTypes,
	inferTypes,
	parse,
	toAST,
	Types,
	type ProgramHost,
} from "../../src/index.js";

const TYPES = `interface Coll<E = object> { name: string; ctx: E }
type Factory<E = object> = (test: Coll<E>) => void;
interface One<E = object> { <O extends E = E>(name: string, fn?: Factory<O>): Coll<O> }
interface Simple<E = object> { (name: string): Coll<E>; m(): E; p: E }
type Lit<E = object> = { (name: string): Coll<E>; p: E };
type Fn<E = object> = (name: string) => E;
type Bare<E> = (name: string) => E;
interface Callable<E = object> {
	<O extends E = E>(name: string, fn: Factory<O>, options: number): Coll<O>;
	<O extends E = E>(name: string, fn?: Factory<O>, options?: number): Coll<O>;
	<O extends E = E>(name: string, options: { a: 1 }, fn?: Factory<O>): Coll<O>;
}
interface Mixed {
	(name: string, fn: () => void, options: number): string;
	(name: string, fn?: () => void, options?: number): number;
}
type Chain<T> = T & { skip: T; only: T };
type API<E = object> = Chain<Callable<E>> & { skipIf: (c: any) => Chain<Callable<E>> };
`;

/**
 * The type of every expression statement of a program.
 * @param code The program's text, after the shared type declarations.
 * @returns Each statement's type, as the queries print it.
 */
function statements(code: string): string[] {
	const parsed = parse(TYPES + code, { source: true });
	const queries = new Types(
		inferTypes(parsed, analyze(parsed, { sourceType: "module" })),
		parsed,
	);
	const found: string[] = [];

	for (const statement of toAST(parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
		}
	}

	return found;
}

describe("a call through a generic type named alone", () => {
	it("gives an interface's type parameters their defaults", () => {
		expect(
			statements(
				`declare const one: One; declare const simple: Simple;
declare const dated: Simple<Date>;
one("x"); one("x", () => {}); simple("x"); simple.m(); simple.p;
dated("x");`,
			),
		).toEqual([
			"Coll<object>",
			"Coll<object>",
			"Coll<object>",
			"object",
			"object",
			"Coll<Date>",
		]);
	});

	it("gives an alias's type parameters their defaults", () => {
		expect(
			statements(
				`declare const lit: Lit; declare const fn: Fn;
declare const stated: Fn<string>;
lit("x"); lit.p; fn("x"); stated("x");`,
			),
		).toEqual(["Coll<object>", "object", "object", "string"]);
	});

	it("leaves a parameter with no default unknown", () => {
		expect(statements(`declare const bare: Bare; bare("x");`)).toEqual([
			"unknown",
		]);
	});

	it("goes through an intersection the name stands for", () => {
		expect(
			statements(
				`declare const api: API;
api("x"); api("x", () => {}); api.skip("x", () => {});
api.skipIf(true)("x", () => {});`,
			),
		).toEqual([
			"Coll<object>",
			"Coll<object>",
			"Coll<object>",
			"Coll<object>",
		]);
	});
});

describe("a call that several overloads may take", () => {
	it("returns what every one of them returns", () => {
		expect(
			statements(
				`declare const call: Callable;
call("x"); call("x", () => {}); call("x", { a: 1 }, () => {});`,
			),
		).toEqual(["Coll<object>", "Coll<object>", "Coll<object>"]);
	});

	it("leaves out a signature the call cannot go through", () => {
		expect(
			statements(
				`declare const mixed: Mixed; mixed("x"); mixed("x", () => {});`,
			),
		).toEqual(["number", "number"]);
	});
});

describe("a generic alias named alone, read from another file", () => {
	it("is what its defaults make of it, however far it is brought", () => {
		const sources: Record<string, string> = {
			"/defs.ts": `interface Coll<E = object> { name: string; ctx: E }
type Factory<E = object> = (test: Coll<E>) => void;
interface Callable<E = object> {
	<O extends E = E>(name: string, fn: Factory<O>, options: number): Coll<O>;
	<O extends E = E>(name: string, fn?: Factory<O>, options?: number): Coll<O>;
}
type Chain<T extends string, F extends (...args: any) => any> = F & { [x in T]: Chain<T, F> } & { fn: (...args: Parameters<F>) => ReturnType<F> };
type Inner<E = object> = Chain<"only" | "skip", Callable<E>>;
export type API<E = object> = Inner<E> & { skipIf: (c: any) => Inner<E> };`,
			"/mid.ts": `import { API } from "./defs";
declare const suite: API;
export { suite };`,
			"/top.ts": `export { suite } from "./mid";`,
			"/main.ts": `import { suite } from "./top";
suite("x"); suite("x", () => {}); suite.skipIf(true)("x");`,
		};
		const host: ProgramHost<string> = {
			resolve: specifier => `/${specifier.slice(2)}.ts`,
			read(id) {
				const parsed = parse(sources[id], { source: true });

				return {
					parsed,
					scope: analyze(parsed, { sourceType: "module" }),
				};
			},
		};
		const file = inferProgramTypes(["/main.ts"], host).get("/main.ts")!;
		const queries = new Types(file.types, file.parsed);

		expect(
			toAST(file.parsed)
				.body.filter(
					statement => statement.type === "ExpressionStatement",
				)
				.map(statement =>
					queries.typeToString(statement.expression as never),
				),
		).toEqual(["Coll<object>", "Coll<object>", "Coll<object>"]);
	});
});
