/**
 * @fileoverview The phase an import names, and how it reaches the tree.
 *
 * ESTree records the phase as `phase` on the `ImportDeclaration`:
 * `"defer"` for `import defer * as ns`, and `null` for an ordinary import.
 * `@typescript-eslint/parser` puts the property on every import, which the
 * `ts` fixtures check against it. `espree` reads no phase at all and puts the
 * property on nothing, so `js` mode carries it only where there is a phase to
 * report — which keeps every program `espree` accepts decoding exactly as it
 * does there. That half has no reference to compare against, so it is pinned
 * here.
 */

import { describe, expect, it } from "vitest";
import { parse, toAST } from "../../src/index.js";

/**
 * Parses a module and decodes its first statement.
 * @param code The module's source text.
 * @param dialect The dialect to parse and decode it in.
 * @returns The first statement of the decoded program.
 */
function first(code: string, dialect: "js" | "ts" = "js") {
	return toAST(parse(code, { dialect }), { dialect }).body[0] as Record<
		string,
		unknown
	>;
}

describe("import defer", () => {
	it("records the phase in both dialects", () => {
		const code = 'import defer * as ns from "m";';

		expect(first(code)).toMatchObject({
			type: "ImportDeclaration",
			phase: "defer",
			specifiers: [
				{
					type: "ImportNamespaceSpecifier",
					local: { name: "ns" },
				},
			],
		});
		expect(first(code, "ts").phase).toBe("defer");
	});

	it("leaves an ordinary import without one", () => {
		const code = 'import * as ns from "m";';

		expect(first(code)).not.toHaveProperty("phase");
		expect(first(code, "ts").phase).toBeNull();
	});

	/*
	 * The word is a phase only when an import clause follows it, so each of
	 * these binds a default named `defer` instead.
	 */
	it("reads `defer` as a binding where no clause follows it", () => {
		for (const code of [
			'import defer from "m";',
			'import defer, * as ns from "m";',
			'import defer, { a } from "m";',
		]) {
			const node = first(code);

			expect(node).not.toHaveProperty("phase");
			expect((node.specifiers as unknown[])[0]).toMatchObject({
				type: "ImportDefaultSpecifier",
				local: { name: "defer" },
			});
		}
	});

	/*
	 * A clause may begin with `from` as a binding, so `from` only closes the
	 * clause when a module specifier comes straight after it.
	 */
	it("reads `defer from from` as a phase with a binding named `from`", () => {
		expect(first('import defer from from "m";')).toMatchObject({
			phase: "defer",
			specifiers: [{ local: { name: "from" } }],
		});
	});

	it("refuses an escaped `defer`, which spells a binding", () => {
		expect(() => parse('import \\u0064efer * as ns from "m";')).toThrow(
			/Expected 'from'/u,
		);
	});
});

describe("a default binding without a comma", () => {
	it("is a syntax error, whatever follows it", () => {
		for (const code of [
			'import a * as ns from "m";',
			'import a { b } from "m";',
			'import a, from "m";',
		]) {
			expect(() => parse(code)).toThrow();
		}
	});
});
