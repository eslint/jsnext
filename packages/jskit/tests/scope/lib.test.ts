/**
 * @fileoverview The `lib` option: TypeScript's standard library declared as
 * globals, each a value, a type, or both, and each resolving only the
 * references it can stand for.
 */

import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import {
	analyze,
	analyzeTree,
	BINDING_ORIGIN_CONFIGURED_GLOBAL,
	BINDING_ORIGIN_LIB_GLOBAL,
	BINDING_ORIGIN_UNRESOLVED,
	eslintParser,
	GLOBAL_TYPE,
	GLOBAL_VALUE,
	GLOBAL_WRITABLE,
	parse,
	resolveLib,
	OPT_LIB_TYPES_ONLY,
	SCOPE_H_LIB,
	SCOPE_H_OPTIONS,
	ScopeBufferReader,
	Scopes,
	toAST,
	toScopeManager,
	type AnalyzeOptions,
	type EsTreeNode,
} from "../../src/index.js";

/**
 * Analyzes source text on the binary path and rehydrates the object graph
 * over the decoded tree.
 * @param code The source text.
 * @param options The analysis options.
 * @returns The scope manager and the `Scopes` view.
 */
function analyzed(code: string, options: AnalyzeOptions = {}) {
	const parsed = parse(code, { sourceType: options.sourceType ?? "module" });
	const buffer = analyze(parsed, options);
	const program = toAST(parsed) as unknown as EsTreeNode;

	return {
		manager: toScopeManager(buffer, program),
		scopes: new Scopes(buffer, parsed),
	};
}

/**
 * The global scope's variable of a name.
 * @param code The source text.
 * @param name The name.
 * @param options The analysis options.
 * @returns The variable, or `undefined`.
 */
function globalVariable(
	code: string,
	name: string,
	options: AnalyzeOptions = {},
) {
	return analyzed(code, options).manager.globalScope!.set.get(name);
}

/**
 * The names a global scope's unresolved references spell.
 * @param code The source text.
 * @param options The analysis options.
 * @returns The names, in order.
 */
function throughNames(code: string, options: AnalyzeOptions = {}): string[] {
	return analyzed(code, options).manager.globalScope!.through.map(
		reference => reference.identifier.name,
	);
}

describe("the lib option", () => {
	it("declares from esnext when not told otherwise", () => {
		expect(
			globalVariable(
				"new AsyncDisposableStack();",
				"AsyncDisposableStack",
			),
		).toBeDefined();
	});

	it("declares only the globals some reference resolves to", () => {
		const { manager } = analyzed(
			"let a: PropertyKey = parseInt(x); new Map<Promise<void>, 1>(); Map;",
		);
		const names = manager.globalScope!.variables.map(
			variable => variable.name,
		);

		// Library order, not the order the references were written in.
		const order = resolveLib(["esnext"]).names;

		expect(names).toEqual(
			["Promise", "PropertyKey", "parseInt", "Map"].sort(
				(a, b) => order.indexOf(a) - order.indexOf(b),
			),
		);
		expect(manager.globalScope!.set.get("Map")!.references).toHaveLength(2);
	});

	it("records the lib in the buffer, and only used globals as symbols", () => {
		const parsed = parse("Map;");
		const buffer = analyze(parsed, { lib: ["ES5", "es2015.collection"] });
		const reader = new ScopeBufferReader(buffer);

		expect(reader.string(reader.words[SCOPE_H_LIB] - 1)).toBe(
			"es5,es2015.collection",
		);
		expect(new Scopes(buffer, parsed).globalSymbol("Promise")).toBeNull();
		expect(new Scopes(buffer, parsed).globalSymbol("Map")).not.toBeNull();

		const bare = analyze(parsed, { lib: [] });

		expect(new ScopeBufferReader(bare).words[SCOPE_H_LIB]).toBe(0);
	});

	it("declares nothing for an empty list", () => {
		expect(globalVariable("", "Promise", { lib: [] })).toBeUndefined();
		expect(throughNames("Promise;", { lib: [] })).toEqual(["Promise"]);
	});

	it("declares only what the named libs reach", () => {
		const code = "let p: Promise<1>; Map; document;";

		expect(globalVariable(code, "Promise", { lib: ["es5"] })).toBeDefined();
		expect(globalVariable(code, "Map", { lib: ["es5"] })).toBeUndefined();
		expect(
			globalVariable(code, "document", { lib: ["dom"] }),
		).toBeDefined();
	});

	it("resolves a value reference to a global that is a value", () => {
		const variable = globalVariable("new Promise(f => f());", "Promise");

		expect(variable!.references).toHaveLength(1);
		expect(throughNames("new Promise(f => f());")).toEqual([]);
	});

	it("resolves a type reference to a global that is a type", () => {
		const variable = globalVariable("let a: PropertyKey;", "PropertyKey");

		expect(variable!.references).toHaveLength(1);
	});

	it("leaves a value reference to a type-only global unresolved", () => {
		const code = "PropertyKey;";

		expect(globalVariable(code, "PropertyKey")!.references).toEqual([]);
		expect(throughNames(code)).toEqual(["PropertyKey"]);
	});

	it("leaves a type reference to a value-only global unresolved", () => {
		const code = "let a: parseInt;";

		expect(globalVariable(code, "parseInt")!.references).toEqual([]);
		expect(throughNames(code)).toEqual(["parseInt"]);
	});

	it("merges a name several libs declare", () => {
		const variable = globalVariable("Promise;", "Promise", {
			lib: ["es2015"],
		})!;

		expect(variable.globalCharacteristics).toBe(
			GLOBAL_VALUE | GLOBAL_TYPE | GLOBAL_WRITABLE,
		);
		expect(variable.isValueVariable).toBe(true);
		expect(variable.isTypeVariable).toBe(true);
	});

	it("marks a lib global's type and value on the variable", () => {
		const type = globalVariable("let a: PropertyKey;", "PropertyKey")!;
		const value = globalVariable("parseInt;", "parseInt")!;

		expect(type.isTypeVariable).toBe(true);
		expect(type.isValueVariable).toBe(false);
		expect(value.isTypeVariable).toBe(false);
		expect(value.isValueVariable).toBe(true);
	});

	it("marks a var writable and a function not", () => {
		expect(globalVariable("NaN;", "NaN")!.writeable).toBe(true);
		expect(globalVariable("parseInt;", "parseInt")!.writeable).toBe(false);
	});

	it("gives a configured global no writeable field", () => {
		const variable = globalVariable("", "window", {
			lib: [],
			globals: ["window"],
		})!;

		expect(variable.writeable).toBeUndefined();
		expect(variable.globalCharacteristics).toBe(GLOBAL_VALUE | GLOBAL_TYPE);
	});

	it("lets a declaration in the global scope win", () => {
		const variable = globalVariable(
			"var Promise = 1; Promise;",
			"Promise",
			{
				sourceType: "script",
			},
		)!;

		expect(variable.defs).toHaveLength(1);
		expect(variable.globalCharacteristics).toBe(0);
		expect(variable.writeable).toBeUndefined();
	});

	it("resolves a qualified type name past an interface to the global", () => {
		const code = "interface Intl {} let a: Intl.NumberFormat;";

		// The module's own `Intl` cannot hold types, so the library's does.
		expect(globalVariable(code, "Intl")!.references).toHaveLength(1);

		// In a script the declaration is the global, so nothing holds them.
		for (const options of [{}, { globals: ["Intl"] }]) {
			expect(
				throughNames(code, { sourceType: "script", ...options }),
			).toEqual(["Intl"]);
		}
	});

	it("leaves a module-scope declaration shadowing the global", () => {
		const { manager } = analyzed("const Promise = 1; Promise;");

		expect(manager.globalScope!.set.get("Promise")!.references).toEqual([]);
	});

	it("reports a lib global's origin", () => {
		const code = "Promise;";
		const { scopes } = analyzed(code);
		const node = { type: "Identifier", start: 0, end: 7 } as const;

		expect(scopes.getBindingOrigins(node)).toBe(BINDING_ORIGIN_LIB_GLOBAL);
		expect(scopes.isGlobalReference(node)).toBe(true);

		const bare = analyzed(code, { lib: [] }).scopes;

		expect(bare.getBindingOrigins(node)).toBe(BINDING_ORIGIN_UNRESOLVED);
	});

	it("lets a configured global replace a lib global", () => {
		const { scopes, manager } = analyzed("Promise;", {
			globals: ["Promise"],
		});
		const variable = manager.globalScope!.set.get("Promise")!;

		expect(
			scopes.getBindingOrigins({ type: "Identifier", start: 0, end: 7 }),
		).toBe(BINDING_ORIGIN_CONFIGURED_GLOBAL);
		expect(variable.globalCharacteristics).toBe(GLOBAL_VALUE | GLOBAL_TYPE);
		expect(variable.writeable).toBeUndefined();
	});

	it("reads names in any case", () => {
		expect(resolveLib(["ESNext", "DOM"])).toBe(
			resolveLib(["esnext", "dom"]),
		);
	});

	it("throws on a lib TypeScript does not define", () => {
		const parsed = parse("");

		expect(() => analyze(parsed, { lib: ["es1999"] })).toThrow(
			new TypeError('Unknown lib "es1999".'),
		);
	});

	it("declares the same globals on both entry points", () => {
		const code = "new Promise<PropertyKey>(f => f()); PropertyKey;";
		const result = parse(code);
		const binary = toScopeManager(analyze(result), result);
		const program = toAST(result) as unknown as EsTreeNode;
		const tree = toScopeManager(analyzeTree(program), program);

		/**
		 * Summarizes a global scope.
		 * @param manager The scope manager.
		 * @returns Each variable's name, characteristics, and reference count.
		 */
		function summary(manager: typeof binary) {
			return manager.globalScope!.variables.map(variable => [
				variable.name,
				variable.globalCharacteristics,
				variable.references.length,
			]);
		}

		expect(summary(tree)).toEqual(summary(binary));
		expect(
			tree.globalScope!.through.map(ref => ref.identifier.name),
		).toEqual(["PropertyKey"]);
	});
});

describe("the `const` of a const assertion", () => {
	it.each([
		["x as const", "[1] as const;", {}],
		["<const>x", "<const>[1];", {}],
		["an empty lib", "[1] as const;", { lib: [] }],
		["libReferences: types", "1 as const;", { libReferences: "types" }],
	] as [string, string, AnalyzeOptions][])(
		"is declared as a type, for %s",
		(_, code, options) => {
			const { manager } = analyzed(code, options);
			const { variables, through } = manager.globalScope!;

			expect(through).toEqual([]);
			expect(variables.map(variable => variable.name)).toEqual(["const"]);
			expect(variables[0].globalCharacteristics).toBe(GLOBAL_TYPE);
			expect(variables[0].isTypeVariable).toBe(true);
			expect(variables[0].isValueVariable).toBe(false);
			expect(variables[0].writeable).toBe(false);
			expect(variables[0].references).toHaveLength(1);
		},
	);

	it("is one variable, after every library global", () => {
		const { manager } = analyzed(
			"1 as const; let k: PropertyKey; 2 as const;",
		);
		const { variables, set } = manager.globalScope!;

		expect(variables.map(variable => variable.name)).toEqual([
			"PropertyKey",
			"const",
		]);
		expect(set.get("const")!.references).toHaveLength(2);
	});

	it("is declared only where something uses it", () => {
		const { manager } = analyzed("const a = 1;", { lib: [] });

		expect(manager.globalScope!.variables).toEqual([]);
		expect(manager.globalScope!.set.has("const")).toBe(false);
	});

	it("is declared on the tree path too", () => {
		const program = toAST(parse("[1] as const;")) as unknown as EsTreeNode;
		const { globalScope } = toScopeManager(
			analyzeTree(program, { lib: [] }),
			program,
		);

		expect(globalScope!.through).toEqual([]);
		expect(globalScope!.set.get("const")!.globalCharacteristics).toBe(
			GLOBAL_TYPE,
		);
	});

	it("keeps no-undef quiet without hiding undefined names", () => {
		const messages = new Linter().verify(
			"[1] as const; <const>[2]; missing as Missing;",
			{
				files: ["**/*.ts"],
				languageOptions: { parser: eslintParser },
				rules: { "no-undef": "error" },
			},
			"a.ts",
		);

		expect(messages.map(message => message.message)).toEqual([
			"'missing' is not defined.",
			"'Missing' is not defined.",
		]);
	});
});

describe("the global scope's set", () => {
	it("looks a lib global no reference used up on demand", () => {
		const { manager } = analyzed("Map;");
		const globalScope = manager.globalScope!;

		expect(globalScope.variables.map(variable => variable.name)).toEqual([
			"Map",
		]);
		expect(globalScope.set.has("Iterator")).toBe(true);
		expect(globalScope.variables).toHaveLength(1);

		const iterator = globalScope.set.get("Iterator")!;

		expect(iterator.globalCharacteristics).toBe(
			GLOBAL_VALUE | GLOBAL_TYPE | GLOBAL_WRITABLE,
		);
		expect(iterator.writeable).toBe(true);
		expect(iterator.references).toEqual([]);
		expect(iterator.scope).toBe(globalScope);
		expect(globalScope.set.get("Iterator")).toBe(iterator);
		expect(globalScope.variables.map(variable => variable.name)).toEqual([
			"Map",
			"Iterator",
		]);
	});

	it("answers for a name neither the file nor the lib has", () => {
		const { manager } = analyzed("");

		expect(manager.globalScope!.set.has("document")).toBe(false);
		expect(manager.globalScope!.set.get("document")).toBeUndefined();
		expect(manager.globalScope!.variables).toEqual([]);
	});

	it("is a plain map without a lib", () => {
		const { manager } = analyzed("", { lib: [] });

		expect(manager.globalScope!.set.get("Map")).toBeUndefined();
	});

	it("does the same over a tree", () => {
		const result = parse("");
		const program = toAST(result) as unknown as EsTreeNode;
		const manager = toScopeManager(analyzeTree(program), program);

		expect(manager.globalScope!.set.get("Iterator")).toBeDefined();
	});

	it("lets ESLint configure a lib global it never saw used", () => {
		const { manager } = analyzed("");

		manager.addGlobals(["Iterator"]);

		expect(manager.globalScope!.variables.map(v => v.name)).toEqual([
			"Iterator",
		]);
	});

	it("lets no-shadow find a lib global nothing else uses", () => {
		const messages = new Linter().verify(
			"function f() { let Iterator = 1; return Iterator; }",
			{
				files: ["**/*.ts"],
				languageOptions: { parser: eslintParser, globals: {} },
				rules: { "no-shadow": ["error", { builtinGlobals: true }] },
			},
			"a.ts",
		);

		expect(messages.map(message => message.message)).toEqual([
			"'Iterator' is already a global variable.",
		]);
	});
});

describe("libReferences", () => {
	it("leaves value references for the host under types", () => {
		const code = "let p: Promise<1> = new Promise(f => f(1)); PropertyKey;";
		const { manager } = analyzed(code, { libReferences: "types" });
		const globalScope = manager.globalScope!;

		expect(globalScope.set.get("Promise")!.references).toHaveLength(1);
		expect(globalScope.through.map(ref => ref.identifier.name)).toEqual([
			"Promise",
			"PropertyKey",
		]);
		expect(manager.options.libReferences).toBe("types");
	});

	it("records the mode in the buffer", () => {
		const parsed = parse("");
		const options = (buffer: ArrayBuffer) =>
			new ScopeBufferReader(buffer).words[SCOPE_H_OPTIONS];

		expect(
			options(analyze(parsed, { libReferences: "types" })) &
				OPT_LIB_TYPES_ONLY,
		).not.toBe(0);
		expect(options(analyze(parsed)) & OPT_LIB_TYPES_ONLY).toBe(0);
	});

	it("looks up only type-only globals on demand under types", () => {
		const { manager } = analyzed("", { libReferences: "types" });
		const set = manager.globalScope!.set;

		expect(set.has("Map")).toBe(false);
		expect(set.get("Map")).toBeUndefined();
		expect(set.get("PropertyKey")!.globalCharacteristics).toBe(GLOBAL_TYPE);
	});

	it("lets a configured global resolve values as well", () => {
		const { manager } = analyzed("Promise;", {
			libReferences: "types",
			globals: ["Promise"],
		});

		expect(manager.globalScope!.through).toEqual([]);
	});

	it("throws on an unknown mode", () => {
		expect(() =>
			analyze(parse(""), {
				libReferences: "values" as unknown as "types",
			}),
		).toThrow(new TypeError("Unknown libReferences: values"));
	});
});

describe("the ESLint parser's lib", () => {
	it("resolves only types to esnext in a TypeScript file", () => {
		const { scopeManager } = eslintParser.parseForESLint(
			"let p: Promise<1> = Promise.resolve(1);",
			{ filePath: "a.ts" },
		);
		const globalScope = scopeManager.globalScope!;

		expect(globalScope.set.get("Promise")!.references).toHaveLength(1);
		expect(globalScope.through.map(ref => ref.identifier.name)).toEqual([
			"Promise",
		]);
	});

	it("leaves value names to ESLint's configured globals", () => {
		const linter = new Linter();
		const config = (globals: Record<string, "off" | "readonly">) => ({
			files: ["**/*.ts"],
			languageOptions: { parser: eslintParser, globals },
			rules: {
				"prefer-promise-reject-errors": "error",
				"no-undef": "error",
			},
		});
		const code = "Promise.reject('x'); PropertyKey; let k: PropertyKey;";

		expect(
			linter.verify(code, config({}), "a.ts").map(m => m.ruleId),
		).toEqual(["prefer-promise-reject-errors", "no-undef"]);
		expect(
			linter
				.verify(code, config({ Promise: "off" }), "a.ts")
				.map(m => m.message),
		).toEqual([
			"'Promise' is not defined.",
			"'PropertyKey' is not defined.",
		]);
	});

	it("answers existence checks for value names from ESLint alone", () => {
		const messages = new Linter().verify(
			"({}).hasOwnProperty.call(a, b);",
			{
				files: ["**/*.ts"],
				languageOptions: {
					parser: eslintParser,
					globals: { Object: "off" },
				},
				rules: { "prefer-object-has-own": "error" },
			},
			"a.ts",
		);

		expect(messages).toEqual([]);
	});

	it("declares nothing for a JavaScript file, as eslint-scope does", () => {
		const { scopeManager } = eslintParser.parseForESLint("Promise;", {
			filePath: "a.js",
		});

		expect(scopeManager.globalScope!.variables).toEqual([]);
		expect(scopeManager.globalScope!.through).toHaveLength(1);
	});

	it("takes lib from the parser options", () => {
		const { scopeManager } = eslintParser.parseForESLint(
			"let e: HTMLElement;",
			{ filePath: "a.ts", lib: ["dom"] },
		);

		expect(scopeManager.globalScope!.through).toEqual([]);
	});
});
