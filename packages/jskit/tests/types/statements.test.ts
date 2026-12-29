/**
 * @fileoverview Programs worked through one expression at a time.
 *
 * Each entry in `fixtures/statements.json` is a program about one part of the
 * language and what `typeToString()` answers for every expression statement
 * in it. The answers were written down only where `ts.TypeChecker` gives the
 * same one, so a change here is a change away from the checker; `null` marks
 * an expression the two do not spell alike or the analysis says nothing
 * about, which other suites are for.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	toTypeTree,
	Types,
	type AnyNode,
	type ParseResult,
} from "../../src/index.js";

/** One program and what its expression statements are. */
interface Entry {
	name: string;
	modules?: Record<string, string[]>;
	code: string[];
	types: [expression: string, type: string | null][];
}

const entries: Entry[] = JSON.parse(
	readFileSync(
		new URL("./fixtures/statements.json", import.meta.url),
		"utf8",
	),
);

/**
 * Collects the expression of every expression statement, in source order.
 * @param value The tree, subtree, or leaf to search.
 * @param found The expressions found so far.
 * @returns The same list, for chaining.
 */
function expressionsOf(value: unknown, found: AnyNode[] = []): AnyNode[] {
	if (value !== null && typeof value === "object") {
		const node = value as { type?: string; expression?: AnyNode };

		if (node.type === "ExpressionStatement") {
			found.push(node.expression!);
		}

		for (const child of Object.values(value)) {
			expressionsOf(child, found);
		}
	}

	return found;
}

/**
 * Infers the types of one module.
 * @param code The source text.
 * @param imports The type buffers of the modules it may import.
 * @returns The buffers of all three phases.
 */
function infer(
	code: string,
	imports: Record<string, ArrayBuffer>,
): { parsed: ParseResult; scope: ArrayBuffer; types: ArrayBuffer } {
	const parsed = parse(code);
	const scope = analyze(parsed, { sourceType: "module" });

	return { parsed, scope, types: inferTypes(parsed, scope, { imports }) };
}

describe("the type of every expression statement", () => {
	it.each(entries)("agrees with the checker about $name", entry => {
		const code = entry.code.join("\n");
		const imports: Record<string, ArrayBuffer> = {};

		// A module is listed after the modules it imports itself.
		for (const [name, lines] of Object.entries(entry.modules ?? {})) {
			imports[name] = infer(lines.join("\n"), { ...imports }).types;
		}

		const { parsed, scope, types } = infer(code, imports);
		const queries = new Types(types, parsed);
		const expressions = expressionsOf(toAST(parsed));

		expect(expressions).toHaveLength(entry.types.length);

		const answers = expressions.map((expression, i) => [
			code.slice(expression.start, expression.end),
			entry.types[i][1] === null
				? null
				: queries.typeToString(expression),
		]);

		expect(answers).toEqual(entry.types);
		expect(toTypeTree(types, parsed, scope)).toBeDefined();
	});
});
