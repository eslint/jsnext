/**
 * @fileoverview The scope buffer and its three consumers, as a consumer sees
 * them: `Scopes` queries against the buffer, `toScopeTree()`'s serializable
 * view, `toScopeManager()`'s object graph, and the properties the format
 * guarantees — stable IDs, determinism, and path checking.
 *
 * The conformance suites already prove the rehydrated graph matches the
 * reference implementations; this file covers what is new in the binary
 * contract itself.
 */

import * as espree from "espree";
import { describe, expect, it } from "vitest";
import {
	analyze,
	analyzeTree,
	parse,
	Scopes,
	toAST,
	toScopeManager,
	toScopeTree,
	type EsTreeNode,
} from "../../src/index.js";

/**
 * Parses and analyzes source text on the binary path.
 * @param code The source text.
 * @param options How the program should be interpreted.
 * @returns The parse result and the scope buffer.
 */
function analyzed(
	code: string,
	options: Parameters<typeof analyze>[1] = {},
): { parsed: ReturnType<typeof parse>; buffer: ArrayBuffer } {
	const parsed = parse(code);

	return {
		parsed,
		buffer: analyze(parsed, { sourceType: "module", ...options }),
	};
}

describe("the scope buffer", () => {
	it("is deterministic for the same program and options", () => {
		const first = analyzed("const a = 1; a; missing;");
		const second = analyzed("const a = 1; a; missing;");

		expect(new Uint8Array(first.buffer)).toEqual(
			new Uint8Array(second.buffer),
		);
	});

	it("rejects a buffer that is not a scope buffer", () => {
		const { parsed } = analyzed("a;");

		expect(() => new Scopes(parsed, parsed)).toThrow(
			/Not a jskit scope buffer/u,
		);
	});

	it("refuses a tree whose nodes are not stable between two reads", () => {
		/*
		 * `analyzeTree()` enumerates the tree to assign handles and then walks
		 * it again to build the graph. A property that hands back a different
		 * object each time breaks the one assumption the whole scheme rests
		 * on, so it is reported rather than silently mis-recorded.
		 */
		const program = {
			type: "Program",
			range: [0, 1],
			get body(): EsTreeNode[] {
				return [
					{
						type: "ExpressionStatement",
						range: [0, 1],
						expression: {
							type: "Identifier",
							name: "a",
							range: [0, 1],
						},
					} as unknown as EsTreeNode,
				];
			},
		} as unknown as EsTreeNode;

		expect(() => analyzeTree(program)).toThrow(
			/not reachable from the program/u,
		);
	});

	it("rejects a source from the other path", () => {
		const { parsed, buffer } = analyzed("a;");
		const tree = espree.parse("a;", {
			ecmaVersion: "latest",
			sourceType: "module",
			range: true,
		}) as unknown as EsTreeNode;
		const treeBuffer = analyzeTree(tree, { sourceType: "module" });

		expect(() => toScopeManager(buffer, tree)).toThrow(
			/came from analyze\(\)/u,
		);
		expect(() => toScopeManager(treeBuffer, parsed)).toThrow(
			/came from analyzeTree\(\)/u,
		);
	});
});

describe("Scopes", () => {
	it("answers isGlobalReference exactly as ESLint does", () => {
		const { parsed, buffer } = analyzed(
			"console.log(missing); function f(console) { console.log(1); }",
			{ globals: ["console"] },
		);
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);
		const consoleVar = manager.globalScope!.set.get("console")!;
		const globalUse = consoleVar.references[0].identifier;
		const shadowedUse = manager.scopes
			.find(scope => scope.type === "function")!
			.references.find(
				reference => reference.name === "console",
			)!.identifier;
		const unresolvedUse = manager.globalScope!.through[0].identifier;

		expect(scopes.isGlobalReference(globalUse)).toBe(true);
		expect(scopes.isGlobalReference(shadowedUse)).toBe(false);
		expect(scopes.isGlobalReference(unresolvedUse)).toBe(false);
	});

	it("returns resolved and unresolved references to a global name", () => {
		const { parsed, buffer } = analyzed(
			"console.log(1); console.error(2);",
			{
				globals: ["console"],
			},
		);
		const scopes = new Scopes(buffer, parsed);

		expect(scopes.getGlobalReferences("console")).toHaveLength(2);
		expect(scopes.getGlobalReferences("Symbol")).toHaveLength(0);

		const unshimmed = analyzed("Symbol('a');", { lib: [] });
		const unresolved = new Scopes(unshimmed.buffer, unshimmed.parsed);
		const [reference] = unresolved.getGlobalReferences("Symbol");

		expect(unresolved.referenceResolved(reference)).toBe(null);
		expect(unresolved.referenceName(reference)).toBe("Symbol");
	});

	it("maps a declaration node to its symbols", () => {
		const { parsed, buffer } = analyzed("const a = 1, b = 2;");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);
		const declaration = manager.scopes[1].variables[0].defs[0].parent!;

		expect(
			scopes
				.getDeclaredSymbols(declaration)
				.map(id => scopes.symbolName(id)),
		).toEqual(["a", "b"]);
	});

	it("iterates a symbol's references with read and write flags", () => {
		const { parsed, buffer } = analyzed("let a = 1; a; a = 2;");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);
		const symbol = manager.scopes[1].set.get("a")!.symbolId;
		const references = scopes.getReferences(symbol);

		expect(references).toHaveLength(3);
		expect(references.map(id => scopes.referenceIsWrite(id))).toEqual([
			true,
			false,
			true,
		]);
		expect(references.map(id => scopes.referenceIsRead(id))).toEqual([
			false,
			true,
			false,
		]);
		expect(references.map(id => scopes.referenceIsInit(id))).toEqual([
			true,
			false,
			false,
		]);
		expect(scopes.symbolHasDefinitions(symbol)).toBe(true);
		expect(scopes.symbolDefinitionTypes(symbol)).toEqual(["Variable"]);
	});

	it("summarizes a symbol's reads and writes without walking its references", () => {
		const { parsed, buffer } = analyzed(
			"let a = 1; a; a = 2; a += 3; let unused; let readOnce = 1; readOnce;",
		);
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);
		const module = manager.scopes[1];

		/**
		 * The counts recorded for one binding of the module scope.
		 * @param name The binding's name.
		 * @returns Its read, write, and reference counts, and whether it is
		 *      initialized.
		 */
		function counts(name: string): [number, number, number, boolean] {
			const symbol = module.set.get(name)!.symbolId;

			return [
				scopes.getSymbolReadCount(symbol),
				scopes.getSymbolWriteCount(symbol),
				scopes.getSymbolReferenceCount(symbol),
				scopes.isSymbolInitialized(symbol),
			];
		}

		/*
		 * `a += 3` reads and writes, so the counts outnumber the references;
		 * the initializer is a reference but not a counted write.
		 */
		expect(counts("a")).toEqual([2, 2, 4, true]);
		expect(counts("unused")).toEqual([0, 0, 0, false]);

		// What `prefer-const` asks: initialized, and never assigned again.
		expect(counts("readOnce")).toEqual([1, 0, 2, true]);
	});

	it("counts an assignment after a bare declaration as a write, not an initializer", () => {
		const { parsed, buffer } = analyzed(
			"let a; a = 1; for (const b of []) b; for (let c in {}) c = 1;",
		);
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);

		/**
		 * The write count and initialized bit of a binding, wherever it is.
		 * @param name The binding's name.
		 * @returns Its write count and whether it is initialized.
		 */
		function writes(name: string): [number, boolean] {
			const variable = manager.scopes
				.flatMap(scope => scope.variables)
				.find(candidate => candidate.name === name)!;
			const symbol = variable.symbolId;

			// The rehydrated variable says what the buffer says.
			expect([variable.writeCount, variable.initialized]).toEqual([
				scopes.getSymbolWriteCount(symbol),
				scopes.isSymbolInitialized(symbol),
			]);

			return [
				scopes.getSymbolWriteCount(symbol),
				scopes.isSymbolInitialized(symbol),
			];
		}

		expect(writes("a")).toEqual([1, false]);

		// A `for-of`/`for-in` head initializes the binding it declares.
		expect(writes("b")).toEqual([0, true]);
		expect(writes("c")).toEqual([1, true]);
	});

	it("agrees with the reference flags on every symbol of a program", () => {
		const { parsed, buffer } = analyzed(
			`
				const a = 1;
				let b = a;
				b = a + 1;
				b++;
				for (const item of [a, b]) { console.log(item); }
				function f(p = a) { p = p + 1; return p; }
				class C { m() { return f(b); } }
				new C();
				undeclared = a;
			`,
			{ sourceType: "script" },
		);
		const scopes = new Scopes(buffer, parsed);

		for (let symbol = 0; symbol < scopes.symbolCount; symbol++) {
			const references = scopes.getReferences(symbol);

			expect(scopes.getSymbolReadCount(symbol)).toBe(
				references.filter(id => scopes.referenceIsRead(id)).length,
			);
			expect(scopes.getSymbolWriteCount(symbol)).toBe(
				references.filter(
					id =>
						scopes.referenceIsWrite(id) &&
						!scopes.referenceIsInit(id),
				).length,
			);
			expect(scopes.isSymbolInitialized(symbol)).toBe(
				references.some(
					id =>
						scopes.referenceIsWrite(id) &&
						scopes.referenceIsInit(id),
				),
			);
			expect(scopes.getSymbolReferenceCount(symbol)).toBe(
				references.length,
			);
		}
	});

	it("resolves a name from a scope the way a reference does", () => {
		const { parsed, buffer } = analyzed(
			"let a = 1; function f() { let a = 2; return a; }",
		);
		const scopes = new Scopes(buffer, parsed);
		const module = scopes.upper(scopes.scopeCount - 1)!;
		const inner = scopes.scopeCount - 1;
		const outer = scopes.getOwnSymbolByName(module, "a")!;
		const shadowing = scopes.getOwnSymbolByName(inner, "a")!;

		expect(shadowing).not.toBe(outer);
		expect(scopes.getSymbolByName(inner, "a")).toBe(shadowing);

		// `f` is bound outside, so the chain has to be climbed to find it.
		expect(scopes.getOwnSymbolByName(inner, "f")).toBeNull();
		expect(scopes.getSymbolByName(inner, "f")).toBe(
			scopes.getOwnSymbolByName(module, "f"),
		);
		expect(scopes.getSymbolByName(inner, "nothing")).toBeNull();
	});

	it("reports unresolved references per scope", () => {
		const { parsed, buffer } = analyzed(
			"function f() { return outer + inner; } let inner;",
		);
		const scopes = new Scopes(buffer, parsed);
		const functionScope = scopes.scopeCount - 1;

		expect(
			scopes
				.getUnresolvedReferences(scopes.globalScope)
				.map(id => scopes.referenceName(id)),
		).toEqual(["outer"]);

		// A function's through list is what it closes over.
		expect(
			scopes
				.getUnresolvedReferences(functionScope)
				.map(id => scopes.referenceName(id))
				.sort(),
		).toEqual(["inner", "outer"]);
	});

	it("walks the scope chain", () => {
		const { parsed, buffer } = analyzed(
			"'use strict'; function f() { { let a; } }",
			{ sourceType: "script" },
		);
		const scopes = new Scopes(buffer, parsed);
		const block = scopes.scopeCount - 1;

		expect(scopes.scopeType(scopes.globalScope)).toBe("global");
		expect(scopes.scopeType(block)).toBe("block");
		expect(scopes.upper(scopes.globalScope)).toBe(null);
		expect(scopes.scopeType(scopes.upper(block)!)).toBe("function");
		expect(scopes.scopeType(scopes.variableScope(block))).toBe("function");
		expect(scopes.isStrict(scopes.globalScope)).toBe(true);
	});

	it("finds the scope a node opened", () => {
		const { parsed, buffer } = analyzed("const f = function g() {};");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);
		const functionNode = manager.scopes.find(
			scope => scope.type === "function",
		)!.block;

		// The function-expression-name scope is skipped, as acquire() skips it.
		expect(scopes.scopeType(scopes.getScope(functionNode)!)).toBe(
			"function",
		);
		expect(
			scopes.getScope(manager.scopes[1].variables[0].identifiers[0]),
		).toBe(null);
	});

	it("counts the scopes, symbols, and references it holds", () => {
		const { parsed, buffer } = analyzed("const a = 1; function f() { a; }");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);

		expect(scopes.scopeCount).toBe(manager.scopes.length);
		expect(scopes.symbolCount).toBe(
			manager.scopes.reduce(
				(total, scope) => total + scope.variables.length,
				0,
			),
		);
		expect(scopes.referenceCount).toBe(
			manager.scopes.reduce(
				(total, scope) => total + scope.references.length,
				0,
			),
		);
		expect(scopes.globalScope).toBe(0);
	});

	it("hands back the node a scope was opened by", () => {
		const { parsed, buffer } = analyzed("function f() {}");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);

		for (let scope = 0; scope < scopes.scopeCount; scope++) {
			expect(scopes.scopeBlock(scope)).toBe(manager.scopes[scope].block);
		}
	});

	it("prefers the innermost scope a node opened when asked", () => {
		const { parsed, buffer } = analyzed("const f = function g() {};");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);
		const functionNode = manager.scopes.find(
			scope => scope.type === "function",
		)!.block;
		const program = manager.scopes[0].block;

		// The function node opens the name scope and the function scope; both
		// directions skip the name scope, so both land on the function.
		expect(scopes.scopeType(scopes.getScope(functionNode, true)!)).toBe(
			"function",
		);

		// The program opens the global scope and the module scope.
		expect(scopes.getScope(program)).toBe(0);
		expect(scopes.scopeType(scopes.getScope(program, true)!)).toBe(
			"module",
		);
	});

	it("reports no scope for a node that opened none, either direction", () => {
		const { parsed, buffer } = analyzed("const a = 1;");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);
		const identifier = manager.scopes[1].variables[0].identifiers[0];

		expect(scopes.getScope(identifier)).toBeNull();
		expect(scopes.getScope(identifier, true)).toBeNull();
	});

	it("resolves a single identifier to its reference", () => {
		const { parsed, buffer } = analyzed("const a = 1; a;");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);
		const identifier = manager.scopes[1].references[1].identifier;
		const reference = scopes.resolveReference(identifier)!;

		expect(scopes.referenceIdentifier(reference)).toBe(identifier);
		expect(scopes.symbolName(scopes.referenceResolved(reference)!)).toBe(
			"a",
		);
		expect(scopes.referenceScope(reference)).toBe(1);
	});

	it("keeps usage marks in a side table, not the buffer", () => {
		const { parsed, buffer } = analyzed("const a = 1;");
		const before = new Uint8Array(buffer).slice();
		const scopes = new Scopes(buffer, parsed);

		expect(scopes.isSymbolUsed(0)).toBe(false);
		scopes.markSymbolAsUsed(0);
		expect(scopes.isSymbolUsed(0)).toBe(true);
		expect(new Uint8Array(buffer)).toEqual(before);

		// A fresh view over the same buffer starts clean.
		expect(new Scopes(buffer, parsed).isSymbolUsed(0)).toBe(false);
	});

	it("hands back the caller's own nodes on the tree path", () => {
		const tree = espree.parse("const a = 1; a;", {
			ecmaVersion: "latest",
			sourceType: "module",
			range: true,
		}) as unknown as EsTreeNode;
		const buffer = analyzeTree(tree, { sourceType: "module" });
		const scopes = new Scopes<EsTreeNode>(buffer, tree);
		const statement = (tree.body as EsTreeNode[])[1];
		const identifier = statement.expression as EsTreeNode;
		const reference = scopes.resolveReference(identifier)!;

		expect(scopes.referenceIdentifier(reference)).toBe(identifier);
		expect(scopes.isGlobalReference(identifier)).toBe(false);
	});
});

describe("Scopes queries by node position", () => {
	it("answers isGlobalReference from a { type, start } alone", () => {
		const code =
			"console.log(missing); function f(console) { console.log(1); }";
		const { parsed, buffer } = analyzed(code, { globals: ["console"] });
		const scopes = new Scopes(buffer, parsed);

		// The decoded tree is what an ESLint rule would be holding.
		const ast = toAST(parse(code, { tokens: true }));
		const statement = ast.body[0] as unknown as Record<string, never>;
		const globalUse = (statement.expression as Record<string, never>)
			.callee as { object: { type: string; start: number; end: number } };

		expect(scopes.isGlobalReference(globalUse.object)).toBe(true);

		// The same name shadowed by a parameter, at its own position.
		const shadowedStart = code.indexOf("console.log(1)");

		expect(
			scopes.isGlobalReference({
				type: "Identifier",
				start: shadowedStart,
				end: shadowedStart + "console".length,
			}),
		).toBe(false);

		// A position the buffer stores nothing for.
		expect(scopes.isGlobalReference({ type: "Identifier", start: 7 })).toBe(
			false,
		);
	});

	it("resolves scopes, declarations, and references by position", () => {
		const code = "function f() {} const a = 1, b = a;";
		const { parsed, buffer } = analyzed(code);
		const scopes = new Scopes(buffer, parsed);

		/*
		 * `Program` and `function f() {}` both start at offset 0, so the type
		 * is what tells the two scope openers apart.
		 */
		const programScope = scopes.getScope(
			{ type: "Program", start: 0 },
			true,
		)!;
		const functionScope = scopes.getScope({
			type: "FunctionDeclaration",
			start: 0,
		})!;

		expect(scopes.scopeType(programScope)).toBe("module");
		expect(scopes.scopeType(functionScope)).toBe("function");
		expect(scopes.getScope({ type: "Identifier", start: 9 })).toBe(null);

		const declared = scopes.getDeclaredSymbols({
			type: "VariableDeclaration",
			start: code.indexOf("const"),
		});

		expect(declared.map(id => scopes.symbolName(id))).toEqual(["a", "b"]);

		const reference = scopes.resolveReference({
			type: "Identifier",
			start: code.lastIndexOf("a"),
		})!;

		expect(scopes.referenceName(reference)).toBe("a");
		expect(scopes.referenceResolved(reference)).toBe(declared[0]);
	});

	it("checks the end when the position carries one", () => {
		const code = "let a = 1; a;";
		const { parsed, buffer } = analyzed(code);
		const scopes = new Scopes(buffer, parsed);
		const start = code.indexOf("a;");

		expect(
			scopes.resolveReference({ type: "Identifier", start, end: 12 }),
		).not.toBe(null);
		expect(
			scopes.resolveReference({ type: "Identifier", start, end: 13 }),
		).toBe(null);
	});

	it("resolves a position against a tree-path buffer too", () => {
		const code = "let a = 1; a;";
		const tree = espree.parse(code, {
			ecmaVersion: "latest",
			sourceType: "module",
			range: true,
		}) as unknown as EsTreeNode;
		const buffer = analyzeTree(tree, { sourceType: "module" });
		const scopes = new Scopes<EsTreeNode>(buffer, tree);

		/*
		 * A fresh object rather than the tree's own node, which is what a
		 * consumer that re-decoded the program would be holding.
		 */
		const reference = scopes.resolveReference({
			type: "Identifier",
			start: code.indexOf("a;"),
		})!;

		expect(reference).not.toBe(null);
		expect(scopes.referenceName(reference)).toBe("a");
	});
});

describe("toScopeManager", () => {
	it("shares usage marks with a Scopes view when asked", () => {
		const { parsed, buffer } = analyzed("const a = 1;");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed, { scopes });
		const variable = manager.scopes[1].set.get("a")!;

		expect(variable.eslintUsed).toBe(false);
		variable.eslintUsed = true;
		expect(scopes.isSymbolUsed(variable.symbolId)).toBe(true);

		scopes.markSymbolAsUsed(manager.scopes[1].set.get("a")!.symbolId);
		expect(variable.eslintUsed).toBe(true);
	});

	it("carries the read and write counts onto every variable", () => {
		const { parsed, buffer } = analyzed("let a = 1; a; a = 2; a += 3;");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);

		for (const scope of manager.scopes) {
			for (const variable of scope.variables) {
				expect(variable.readCount).toBe(
					variable.references.filter(reference => reference.isRead())
						.length,
				);
				expect(variable.writeCount).toBe(
					variable.references.filter(
						reference => reference.isWrite() && !reference.init,
					).length,
				);
				expect(variable.initialized).toBe(
					scopes.isSymbolInitialized(variable.symbolId),
				);

				// The rehydrated graph and the buffer say the same thing.
				expect(variable.readCount).toBe(
					scopes.getSymbolReadCount(variable.symbolId),
				);
				expect(variable.writeCount).toBe(
					scopes.getSymbolWriteCount(variable.symbolId),
				);
			}
		}

		const a = manager.scopes[1].set.get("a")!;

		expect([a.readCount, a.writeCount, a.initialized]).toEqual([
			2,
			2,
			true,
		]);
	});

	it("assigns each variable its stable symbol ID", () => {
		const { parsed, buffer } = analyzed("const a = 1; function f(b) {}");
		const scopes = new Scopes(buffer, parsed);
		const manager = toScopeManager(buffer, parsed);

		for (const scope of manager.scopes) {
			for (const variable of scope.variables) {
				expect(scopes.symbolName(variable.symbolId)).toBe(
					variable.name,
				);
				expect(scopes.symbolScope(variable.symbolId)).toBe(
					manager.scopes.indexOf(scope),
				);
			}
		}
	});
});

describe("toScopeTree", () => {
	it("produces a self-contained, JSON-serializable tree", () => {
		const { parsed, buffer } = analyzed(
			"const a = 1; function f() { return a; } undeclared = 2;",
			{ sourceType: "script", lib: [] },
		);
		const tree = toScopeTree(buffer, parsed);

		expect(JSON.parse(JSON.stringify(tree))).toEqual(tree);
		expect(tree.sourceType).toBe("script");

		const root = tree.root!;

		expect(root.type).toBe("global");
		expect(root.block).toEqual({
			type: "Program",
			start: 0,
			end: expect.any(Number),
		});
		expect(root.variables.map(variable => variable.name)).toEqual([
			"a",
			"f",
		]);
		expect(root.variables[0]).toMatchObject({
			name: "a",
			readCount: 1,
			writeCount: 0,
			initialized: true,
		});
		expect(root.implicit!.map(variable => variable.name)).toEqual([
			"undeclared",
		]);
		expect(root.childScopes).toHaveLength(1);
		expect(root.childScopes[0].type).toBe("function");

		const read = root.childScopes[0].references[0];

		expect(read.name).toBe("a");
		expect(read.read).toBe(true);
		const { references, ...a } = root.variables.find(
			variable => variable.name === "a",
		)!;

		expect(read.resolved).toEqual(a);
		expect(references.map(reference => reference.referenceId)).toContain(
			read.referenceId,
		);
	});

	it("spells out binding origins on variables and references", () => {
		const { parsed, buffer } = analyzed(
			"var v; function f(p) { arguments; v; p; Promise; missing; undeclared; } undeclared = 2;",
			{ sourceType: "script", globals: ["Promise"] },
		);
		const root = toScopeTree(buffer, parsed).root!;
		const fScope = root.childScopes[0];
		const originsOf = (name: string): string[] =>
			fScope.references.find(reference => reference.name === name)!
				.origins;

		expect(root.variables.find(v => v.name === "v")!.origins).toEqual([
			"Variable",
		]);
		expect(root.variables.find(v => v.name === "Promise")!.origins).toEqual(
			["ConfiguredGlobal"],
		);
		expect(root.implicit![0].origins).toEqual(["ImplicitGlobalVariable"]);
		expect(originsOf("arguments")).toEqual(["Arguments"]);
		expect(originsOf("v")).toEqual(["Variable"]);
		expect(originsOf("p")).toEqual(["Parameter"]);
		expect(originsOf("Promise")).toEqual(["ConfiguredGlobal"]);
		expect(originsOf("missing")).toEqual(["Unresolved"]);
		expect(originsOf("undeclared")).toEqual(["ImplicitGlobal"]);
	});

	it("names every cross-link by its node, never by a bare ID", () => {
		const { parsed, buffer } = analyzed(
			"let a = 1; function f() { { a; missing; } }",
			{ sourceType: "script" },
		);
		const root = toScopeTree(buffer, parsed).root!;
		const fScope = root.childScopes[0];
		const block = fScope.childScopes[0];
		const variable = root.variables.find(v => v.name === "a")!;

		expect(fScope.type).toBe("function");
		expect(block.type).toBe("block");

		expect(block.variableScope).toEqual({
			scopeId: fScope.scopeId,
			type: "function",
			block: fScope.block,
		});
		expect(block.through.map(reference => reference.name)).toEqual([
			"a",
			"missing",
		]);
		expect(block.through[0].identifier).toMatchObject({
			type: "Identifier",
		});
		expect(block.through[0].resolved).toMatchObject({
			name: "a",
			symbolId: variable.symbolId,
			identifiers: [{ type: "Identifier", start: 4, end: 5 }],
		});
		expect(variable.references.map(reference => reference.name)).toEqual([
			"a",
			"a",
		]);
		expect(variable.references[1].identifier).toEqual(
			block.through[0].identifier,
		);
	});

	it("renders the same shape from both paths", () => {
		const code = "let x = 1; x++;";
		const { parsed, buffer } = analyzed(code, { dialect: "js" });
		const tree = espree.parse(code, {
			ecmaVersion: "latest",
			sourceType: "module",
			range: true,
		}) as unknown as EsTreeNode;
		const treeBuffer = analyzeTree(tree, {
			sourceType: "module",
			dialect: "js",
		});

		expect(toScopeTree(treeBuffer, tree)).toEqual(
			toScopeTree(buffer, parsed),
		);
	});
});

describe("a tree toAST() decoded, paired with analyze()", () => {
	const CODE =
		"import { a } from 'm'; let b = a; function f(c = b) { return c + d; } ({ b } = f());";

	/**
	 * Runs the four public steps: parse, decode, analyze the parse buffer, and
	 * hand the consumers the decoded `Program`.
	 * @returns The decoded tree and the scope buffer over its parse result.
	 */
	function pipeline(): { program: EsTreeNode; buffer: ArrayBuffer } {
		const parsed = parse(CODE);

		return {
			program: toAST(parsed) as unknown as EsTreeNode,
			buffer: analyze(parsed, { sourceType: "module" }),
		};
	}

	/**
	 * Every node object a scope graph hands back, in a fixed order.
	 * @param manager The graph.
	 * @returns The nodes.
	 */
	function graphNodes(
		manager: ReturnType<typeof toScopeManager<EsTreeNode>>,
	): unknown[] {
		const nodes: unknown[] = [];

		for (const scope of manager.scopes) {
			nodes.push(scope.block);

			for (const variable of scope.variables) {
				nodes.push(...variable.identifiers);

				for (const def of variable.defs) {
					nodes.push(def.name, def.node, def.parent);
				}
			}

			for (const reference of scope.references) {
				nodes.push(reference.identifier, reference.writeExpr);
			}
		}

		return nodes;
	}

	it("rehydrates over the tree's own objects, as analyzeTree() would", () => {
		const { program, buffer } = pipeline();
		const manager = toScopeManager(buffer, program);
		const expected = toScopeManager(
			analyzeTree(program, { sourceType: "module" }),
			program,
		);

		expect(manager.globalScope!.block).toBe(program);
		expect(manager.reader).toBeNull();

		const actual = graphNodes(manager);
		const wanted = graphNodes(expected);

		expect(actual).toHaveLength(wanted.length);
		actual.forEach((node, i) => {
			expect(node).toBe(wanted[i]);
		});
	});

	it("answers Scopes queries keyed by the tree's own nodes", () => {
		const { program, buffer } = pipeline();
		const scopes = new Scopes<EsTreeNode>(buffer, program);
		const statement = (program.body as EsTreeNode[])[1];
		const declarator = (statement.declarations as EsTreeNode[])[0];
		const init = declarator.init as EsTreeNode;
		const reference = scopes.resolveReference(init)!;

		expect(scopes.referenceIdentifier(reference)).toBe(init);
		expect(scopes.isGlobalReference(init)).toBe(false);
	});

	it("renders the same scope tree as the parse result does", () => {
		const parsed = parse(CODE);
		const program = toAST(parsed) as unknown as EsTreeNode;
		const buffer = analyze(parsed, { sourceType: "module" });

		expect(toScopeTree(buffer, program)).toEqual(
			toScopeTree(buffer, parsed),
		);
	});

	it("keeps the table out of sight, so a copy of the tree is refused", () => {
		const { program, buffer } = pipeline();
		const copy = JSON.parse(JSON.stringify(program)) as EsTreeNode;

		expect(copy).toEqual(program);
		expect(() => toScopeManager(buffer, copy)).toThrow(
			/or a Program toAST\(\) decoded from it/u,
		);
	});

	it("refuses a tree decoded from a different parse result", () => {
		const { buffer } = pipeline();
		const other = toAST(parse("x;")) as unknown as EsTreeNode;

		expect(() => toScopeManager(buffer, other)).toThrow(
			/not written over the parse result/u,
		);
	});
});
