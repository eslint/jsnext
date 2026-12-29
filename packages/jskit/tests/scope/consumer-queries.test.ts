/**
 * @fileoverview The less common ways of asking about a scope analysis: with
 * the text supplied late, about a node from another tree, or in CommonJS.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	parse,
	Scopes,
	toAST,
	toScopeManager,
	toScopeTree,
	type ParseResult,
} from "../../src/index.js";

describe("Scopes", () => {
	it("reads names from text supplied with the buffer", () => {
		const code = "let first;";
		const parsed = parse(code) as ArrayBuffer;
		const scope = analyze(parsed);
		const copy = parsed.slice(0) as ParseResult;
		const scopes = new Scopes(scope, copy, { text: code });

		expect(
			scopes.scopeSymbols(1).map(symbol => scopes.symbolName(symbol)),
		).toEqual(["first"]);
	});

	it("finds no scope for a node the program does not have", () => {
		const parsed = parse("function f() {}");
		const tree = toAST(parsed);
		const other = toAST(parse("function g() {}; function f() {}"));
		const scopes = new Scopes(analyze(parsed), tree);

		expect(scopes.getScope(tree.body[0])).not.toBeNull();
		expect(scopes.getScope(other.body[2])).toBeNull();
	});
});

describe("toScopeManager()", () => {
	it("marks a variable used only when told so", () => {
		const parsed = parse("let a;");
		const tree = toAST(parsed);
		const manager = toScopeManager(analyze(parsed), tree);
		const variable = manager.scopes[1].variables[0] as unknown as {
			eslintUsed: boolean;
		};

		variable.eslintUsed = false;
		expect(variable.eslintUsed).toBe(false);
		variable.eslintUsed = true;
		expect(variable.eslintUsed).toBe(true);
	});
});

describe("toScopeTree()", () => {
	it.each(["script", "module", "commonjs"] as const)(
		"names the %s source type",
		sourceType => {
			const parsed = parse("a;", { sourceType });

			expect(
				toScopeTree(analyze(parsed, { sourceType }), parsed).sourceType,
			).toBe(sourceType);
		},
	);
});
