/**
 * @fileoverview `analyzeTree()` over trees with a node missing.
 *
 * A tree from this toolkit's own decoder is complete, but `analyzeTree()`
 * takes any ESTree tree, and one from an error-tolerant parser or halfway
 * through a transform can hold `null` where a node belongs. The walk leaves
 * the hole alone and goes on with everything around it, which is what each
 * case checks: what is still declared, and what is still referenced.
 */

import { describe, expect, it } from "vitest";
import { analyzeTree, parse, toAST, toScopeManager } from "../../src/index.js";

/** What an analysis found, as names. */
interface Found {
	declared: string[];
	referenced: string[];
}

/**
 * Analyzes a program after putting `null` in place of one node.
 * @param code The source text.
 * @param path Where the node is, as property names from the `Program`.
 * @returns The names declared and referenced, in order.
 */
function analyzeWithout(code: string, path: string): Found {
	const tree = toAST(parse(code));
	const keys = path.split(".");
	const last = keys.pop()!;
	let holder = tree as unknown as Record<string, unknown>;

	for (const key of keys) {
		holder = holder[key] as Record<string, unknown>;
	}

	expect(holder[last], `${path} names a node`).toBeInstanceOf(Object);
	holder[last] = null;

	const manager = toScopeManager(
		analyzeTree(tree, { sourceType: "module", lib: [] }),
		tree,
	);
	const declared: string[] = [];
	const referenced: string[] = [];

	for (const scope of manager.scopes) {
		for (const variable of scope.variables) {
			if (variable.name !== "arguments") {
				declared.push(variable.name);
			}
		}

		for (const reference of scope.references) {
			referenced.push(reference.identifier.name as string);
		}
	}

	return { declared, referenced };
}

describe("analyzeTree() with a node missing", () => {
	it.each<[string, string, string[], string[]]>([
		// Values.
		["let a, b = c;", "body.0.declarations.0", ["b"], ["b", "c"]],
		["for (let a of b);", "body.0.left.declarations.0", [], ["b"]],
		["a = b;", "body.0.expression.left", [], ["b"]],
		["function f(a, b) { b; }", "body.0.params.0", ["f", "b"], ["b"]],
		["class A { b() {} c = d; }", "body.0.body.body.0", ["A", "A"], ["d"]],
		["class A extends b {}", "body.0.body", ["A", "A"], ["b"]],
		[
			"class A { constructor(private a: B, c: D) {} }",
			"body.0.body.body.0.value.params.0.parameter",
			["A", "A", "c"],
			["D"],
		],

		// Modules.
		["import { a, b } from 'c';", "body.0.specifiers.0", ["b"], []],
		["import { a, b } from 'c';", "body.0.specifiers.0.local", ["b"], []],
		[
			"let a, b; export { a, b };",
			"body.1.specifiers.0",
			["a", "b"],
			["b"],
		],
		["export default a; b;", "body.0.declaration", [], ["b"]],
		["import a = b.c;", "body.0.id", [], ["b"]],
		["export = a; b;", "body.0.expression", [], ["b"]],

		// Types.
		["enum A { b = c }", "body.0.id", ["b"], ["c"]],
		["enum A { b, c = d }", "body.0.body.members.0", ["A", "c"], ["d"]],
		["enum A { b = c }", "body.0.body.members.0.id", ["A"], ["c"]],
		["enum A { b = c } d;", "body.0.body", ["A"], ["d"]],
		["interface A extends B {}", "body.0.id", [], ["B"]],
		["type A = B;", "body.0.id", [], ["B"]],
		[
			"type A<T, U> = U;",
			"body.0.typeParameters.params.0",
			["A", "U"],
			["U"],
		],
		[
			"type A<T extends B> = C;",
			"body.0.typeParameters.params.0.name",
			["A"],
			["B", "C"],
		],
		[
			"type A = (b: C, d: E) => F;",
			"body.0.typeAnnotation.params.0",
			["A", "d"],
			["E", "F"],
		],
		[
			"type A = { [B in C]: D };",
			"body.0.typeAnnotation.key",
			["A"],
			["C", "D"],
		],
		[
			"type A = B extends (infer C)[] ? D : E;",
			"body.0.typeAnnotation.extendsType.elementType.typeParameter",
			["A"],
			["B", "D", "E"],
		],
		[
			"type A = B extends (infer C extends D)[] ? E : F;",
			"body.0.typeAnnotation.extendsType.elementType.typeParameter.name",
			["A"],
			["B", "D", "E", "F"],
		],
		[
			"interface A { [b: C]: D }",
			"body.0.body.body.0.parameters.0",
			["A"],
			["D"],
		],
	])(
		"reads the rest of %j without %s",
		(code, path, declared, referenced) => {
			const found = analyzeWithout(code, path);

			expect(found.declared).toEqual(declared);
			expect(found.referenced.sort()).toEqual(referenced);
		},
	);
});
