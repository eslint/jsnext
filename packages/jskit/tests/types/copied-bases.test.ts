/**
 * @fileoverview A class or an interface one file exports for another: the
 * copy keeps a base named with type arguments, and one whose bases it
 * could not keep answers nothing about what `typeof` gives.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferProgramTypes,
	parse,
	toAST,
	Types,
	type ProgramHost,
} from "../../src/index.js";

/**
 * A host over files held in memory.
 * @param sources Each file's text, by path. A specifier `./x` means the
 *      file `/x.ts`.
 * @returns The host.
 */
function hostOf(sources: Record<string, string>): ProgramHost<string> {
	return {
		resolve(specifier) {
			return specifier.startsWith("./")
				? `/${specifier.slice(2)}.ts`
				: null;
		},
		read(id) {
			if (!(id in sources)) {
				return null;
			}

			const parsed = parse(sources[id], { source: true });

			return { parsed, scope: analyze(parsed, { sourceType: "module" }) };
		},
	};
}

/**
 * What the queries answer for every expression statement of `/main.ts`.
 * @param sources Each file's text, by path.
 * @returns One entry for each statement: its type as text, then `fn`,
 *      `obj`, or `-` for what `typeof` is known to give.
 */
function answers(sources: Record<string, string>): string[] {
	const file = inferProgramTypes(["/main.ts"], hostOf(sources)).get(
		"/main.ts",
	)!;
	const queries = new Types(file.types, file.parsed);
	const found: string[] = [];

	for (const statement of toAST(file.parsed).body) {
		if (statement.type === "ExpressionStatement") {
			const node = statement.expression as never;
			let kind = "-";

			if (queries.isTypeOf(node, "function")) {
				kind = "fn";
			} else if (queries.isTypeOf(node, "object")) {
				kind = "obj";
			}

			found.push(`${queries.typeToString(node)} ${kind}`);
		}
	}

	return found;
}

describe("a base named with type arguments", () => {
	const base = `export interface Matchers<R, T> { toBe(expected: T): R; size: number }
export interface Negated<T> { not: Assertion<T> }
export interface Assertion<T> extends Matchers<void, T>, Negated<T> { own: T }`;
	const mid = `import type { Assertion } from "./base";
export declare function check<T>(value: T): Assertion<T>;
export type { Assertion };`;
	const main = `import { check } from "./mid";
declare const s: string;
check(s); check(s).own; check(s).size; check(s).toBe("a"); check(s).not; check(s).not.size;`;

	it("is kept by the copy another file reads the interface through", () => {
		expect(
			answers({ "/base.ts": base, "/mid.ts": mid, "/main.ts": main }),
		).toEqual([
			"Assertion<string> obj",
			"string -",
			"number -",
			"void -",
			"Assertion<string> obj",
			"number -",
		]);
	});

	it("is kept for a class that extends a class", () => {
		expect(
			answers({
				"/base.ts": `export class Box<T> { value!: T; map(): Box<T> { return this; } }
export class Named<T> extends Box<T[]> { name = "n" }`,
				"/mid.ts": `import { Named } from "./base";
export declare function make<T>(value: T): Named<T>;
export { Named };`,
				"/main.ts": `import { make } from "./mid";
make(1).name; make(1).value; make(1).map();`,
			}),
		).toEqual(["string -", "number[] obj", "Box<number[]> obj"]);
	});
});

describe("an interface whose bases make it a function", () => {
	it("is one where the base is an intersection with a function", () => {
		expect(
			answers({
				"/main.ts": `interface Plain { a: number }
type Fn = () => void;
type Both = Plain & Fn;
interface Called extends Both { b: number }
interface Kept extends Plain { c: number }
declare const called: Called; declare const kept: Kept;
called; kept;`,
			}),
		).toEqual(["Called fn", "Kept obj"]);
	});

	it("is not known for a copy that left a base out", () => {
		expect(
			answers({
				"/base.ts": `interface Plain<T> { a: T }
type Both<T> = Plain<T> & ((value: T) => void);
export interface Called<T> extends Both<T> { b: T }`,
				"/mid.ts": `import type { Called } from "./base";
export declare function make<T>(value: T): Called<T>;
export type { Called };`,
				"/main.ts": `import { make } from "./mid";
make(1); make(1).b;`,
			}),
		).toEqual(["Called<number> -", "number -"]);
	});
});
