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

/*
 * `@typescript-eslint/parser` does not read `import source` yet, so neither
 * dialect has a reference tree; the shape is ESTree's, from
 * stage3/source-phase-imports.md.
 */
describe("import source", () => {
	it("records the phase in both dialects", () => {
		const code = 'import source wasm from "./m.wasm";';
		const shape = {
			type: "ImportDeclaration",
			phase: "source",
			specifiers: [
				{
					type: "ImportDefaultSpecifier",
					local: { name: "wasm" },
				},
			],
		};

		expect(first(code)).toMatchObject(shape);
		expect(first(code, "ts")).toMatchObject(shape);
	});

	it("reads `source` as a binding where no clause follows it", () => {
		for (const code of [
			'import source from "m";',
			'import source, * as ns from "m";',
			'import source, { a } from "m";',
		]) {
			const node = first(code);

			expect(node).not.toHaveProperty("phase");
			expect((node.specifiers as unknown[])[0]).toMatchObject({
				type: "ImportDefaultSpecifier",
				local: { name: "source" },
			});
		}
	});

	it("reads `source from from` as a phase with a binding named `from`", () => {
		expect(first('import source from from "m";')).toMatchObject({
			phase: "source",
			specifiers: [{ local: { name: "from" } }],
		});
		expect(first('import source source from "m";')).toMatchObject({
			phase: "source",
			specifiers: [{ local: { name: "source" } }],
		});
	});

	it("takes a TypeScript binding named `type` after the phase", () => {
		expect(first('import source type from "m";', "ts")).toMatchObject({
			phase: "source",
			importKind: "value",
			specifiers: [{ local: { name: "type" } }],
		});
	});

	it("refuses an escaped `source`, which spells a binding", () => {
		expect(() => parse('import \\u0073ource x from "m";')).toThrow(
			/Expected 'from'/u,
		);
	});
});

describe("import.defer()", () => {
	/**
	 * Parses a script holding one expression statement and decodes the
	 * expression.
	 * @param code The expression statement's source text.
	 * @param dialect The dialect to parse and decode it in.
	 * @returns The decoded expression.
	 */
	function expression(code: string, dialect: "js" | "ts" = "js") {
		return first(code, dialect).expression as Record<string, unknown>;
	}

	it("records the phase on the ImportExpression in both dialects", () => {
		const code = 'import.defer("m", { with: {} });';

		expect(expression(code)).toMatchObject({
			type: "ImportExpression",
			phase: "defer",
			source: { value: "m" },
			options: { type: "ObjectExpression" },
		});
		expect(expression(code, "ts").phase).toBe("defer");
	});

	it("leaves an ordinary import() without one", () => {
		expect(expression('import("m");')).not.toHaveProperty("phase");
		expect(expression('import("m");', "ts").phase).toBeNull();
	});

	/*
	 * The phase and the parentheses together are the call. Without them the
	 * word is a meta-property, one `import` does not have, and
	 * `validate()` is the one to say so.
	 */
	it("reads import.defer without a call as a meta-property", () => {
		expect(expression("import.defer;")).toMatchObject({
			type: "MetaProperty",
			property: { name: "defer" },
		});
	});

	it("refuses new on it, as on import()", () => {
		expect(() => parse('new import.defer("m");')).toThrow(
			"'new' cannot be applied to a dynamic import.",
		);
		expect(expression('new (import.defer("m"));')).toMatchObject({
			type: "NewExpression",
			callee: { type: "ImportExpression", phase: "defer" },
		});
	});
});

describe("import.source()", () => {
	/**
	 * Parses one expression statement and decodes the expression.
	 * @param code The expression statement's source text.
	 * @param dialect The dialect to parse and decode it in.
	 * @returns The decoded expression.
	 */
	function expression(code: string, dialect: "js" | "ts" = "js") {
		return first(code, dialect).expression as Record<string, unknown>;
	}

	// No reference reads it yet; the shape is ESTree's.
	it("records the phase on the ImportExpression in both dialects", () => {
		const code = 'import.source("./m.wasm");';
		const shape = {
			type: "ImportExpression",
			phase: "source",
			source: { value: "./m.wasm" },
		};

		expect(expression(code)).toMatchObject(shape);
		expect(expression(code, "ts")).toMatchObject(shape);
	});

	it("reads import.source without a call as a meta-property", () => {
		expect(expression("import.source;")).toMatchObject({
			type: "MetaProperty",
			property: { name: "source" },
		});
	});

	it("refuses new on it, as on import()", () => {
		expect(() => parse('new import.source("m");')).toThrow(
			"'new' cannot be applied to a dynamic import.",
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
