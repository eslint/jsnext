/**
 * @fileoverview A call or a `new` through an intersection type: it goes
 * through the one type in the intersection that has a signature, where
 * every other is known to have none.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferProgramTypes,
	inferTypes,
	parse,
	toAST,
	toTypeTree,
	Types,
	type ProgramHost,
} from "../../src/index.js";

const TYPES = `interface Opts { timeout?: number }
interface Callable { (name: string): void; (name: string, options: Opts): number }
interface Extra { each: number }
interface Other { (): string }
interface Based extends Opts { x: number }
class K { m = 1 }
type Chain<T extends string, F> = F & { [x in T]: Chain<T, F> } & { fn: () => void };
type Cond<T> = T extends string ? { a: 1 } : () => number;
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

describe("a call through an intersection", () => {
	it("goes through the interface that has the signatures", () => {
		expect(
			statements(`declare const a: Callable & Extra;
declare const b: Extra & Callable;
declare const c: Callable & { each: number };
a("x"); a("x", {}); b("x"); c("x", {});`),
		).toEqual(["void", "number", "void", "number"]);
	});

	it("goes through a function type, which is its own signature", () => {
		expect(
			statements(`declare const fn: ((a: number) => string) & { tag: string };
declare const gen: (<T>(a: T) => T[]) & Extra;
declare const made: (new () => Date) & { tag: string };
declare const mixed: ((a: number) => string) & (new () => Date);
fn(1); fn.tag; gen("a"); new made(); mixed(1); new mixed();`),
		).toEqual(["string", "string", "string[]", "Date", "string", "Date"]);
	});

	it("reads past a mapped type, which nothing calls", () => {
		expect(
			statements(`declare const test: Chain<"only" | "skip", Callable> & Extra;
declare const mapped: Callable & { [K in "a" | "b"]: number };
test("x"); test("x", {}); mapped("x");`),
		).toEqual(["void", "number", "void"]);
	});

	it("is not known where another type may have a signature too", () => {
		expect(
			statements(`declare const two: Callable & Other;
declare const cond: Callable & Cond<number>;
declare const based: Callable & Based;
declare const cls: Callable & K;
declare const made: (new () => Date) & { tag: string };
two("x"); cond("x"); based("x"); cls("x"); made();`),
		).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown"]);
	});
});

describe("a mapped type", () => {
	it("is recorded as one, and as nothing else", () => {
		const parsed = parse(`type M = { [K in "a"]: number }; let m: M;`, {
			source: true,
		});
		const scope = analyze(parsed, { sourceType: "module" });
		const tree = toTypeTree(inferTypes(parsed, scope), parsed, scope);

		expect(
			tree.types
				.filter(type => type.shape.includes("mapped"))
				.map(type => [type.flags, type.shape]),
		).toEqual([[["unknown"], ["deferred", "mapped"]]]);
	});

	it("is still one in a file that imports it", () => {
		const sources: Record<string, string> = {
			"/api.ts": `interface Run<C> { (name: string, fn?: (context: C) => void): void }
interface More { skipIf(condition: boolean): number }
type Chain<T extends string, F> = F & { [x in T]: Chain<T, F> } & { fn: () => void };
export type API<C = object> = Chain<"only", Run<C>> & More & { each: number };
export declare const test: API;`,
			"/main.ts": `import { test } from "./api";
test("x"); test("x", () => {}); test.each; test.skipIf(true);`,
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
		).toEqual(["void", "void", "number", "number"]);
	});
});
