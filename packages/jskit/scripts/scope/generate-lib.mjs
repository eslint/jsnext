/**
 * @fileoverview Regenerates the TypeScript standard library tables that the
 * scope analyzer's `lib` option reads, in both implementations.
 *
 * Which globals a `lib` declares is a fact about TypeScript's own
 * `lib.*.d.ts` files, not a decision, so it is derived rather than written by
 * hand. Each file is parsed with the TypeScript compiler installed in this
 * repository, and every top-level declaration in it is classified:
 *
 * | Declaration                       | Characteristics          |
 * | --------------------------------- | ------------------------ |
 * | `declare var`, `declare let`      | value, writable          |
 * | `declare const`, `declare function` | value                  |
 * | `interface`, `type`               | type                     |
 * | `declare class`, `declare enum`   | value and type           |
 * | `declare namespace` with values   | value and type           |
 * | `declare namespace` without       | type                     |
 *
 * "Writable" follows the type checker: TypeScript lets a program assign to a
 * `var` or `let`, and rejects an assignment to a `const`, a function, a
 * class, an enum, or a namespace. A name declared more than once in a file —
 * `interface Promise<T>` beside `declare var Promise` — has the union of its
 * declarations' characteristics, and so does a name several files in one
 * `lib` declare, which is resolved at analysis time.
 *
 *     node scripts/scope/generate-lib.mjs
 *
 * The written files are committed. Rerun this when the TypeScript dependency
 * moves, and commit the result with it.
 */

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const ts = require("typescript");

/** Where TypeScript keeps its `lib.*.d.ts` files. */
const LIB_DIR = dirname(require.resolve("typescript/lib/lib.d.ts"));

/** Where the TypeScript table is written. */
const TS_OUTPUT = new URL("../../src/scope/lib-tables.ts", import.meta.url);

/** Where the Rust table is written. */
const RUST_OUTPUT = new URL(
	"../../../jskit-native/crates/jskit-core/src/scope/lib_tables.rs",
	import.meta.url,
);

/** The characteristic bits, as `lib-tables.ts` documents them. */
const VALUE = 1;
const TYPE = 2;
const WRITABLE = 4;

/**
 * Files that no `lib` name maps to, because a compiler target selects them
 * instead. They are named the way a target's default library is named.
 */
const TARGET_FILES = new Map([
	["lib.d.ts", "lib"],
	["lib.es6.d.ts", "es2015.full"],
]);

/**
 * The name a file goes by in the table.
 * @param fileName The `lib.*.d.ts` file name.
 * @param byFile The `lib` names that map to each file, canonical first.
 * @returns The name.
 */
function nameOfFile(fileName, byFile) {
	if (TARGET_FILES.has(fileName)) {
		return TARGET_FILES.get(fileName);
	}

	const names = byFile.get(fileName);

	if (names !== undefined) {
		return names[0];
	}

	// `lib.es2020.full.d.ts` and the rest of the target defaults.
	return fileName.slice("lib.".length, -".d.ts".length);
}

/**
 * Whether a namespace body declares anything that exists at run time.
 * @param body The namespace body.
 * @returns `true` when the namespace is instantiated.
 */
function isInstantiated(body) {
	if (body === undefined) {
		return false;
	}

	if (ts.isModuleDeclaration(body)) {
		return isInstantiated(body.body);
	}

	return body.statements.some(statement => {
		switch (statement.kind) {
			case ts.SyntaxKind.InterfaceDeclaration:
			case ts.SyntaxKind.TypeAliasDeclaration:
				return false;
			case ts.SyntaxKind.ModuleDeclaration:
				return isInstantiated(statement.body);
			default:
				return true;
		}
	});
}

/**
 * The characteristics one top-level statement gives each name it declares.
 * @param statement The statement.
 * @returns `[name, characteristics]` pairs, in declaration order.
 */
function declarationsOf(statement) {
	switch (statement.kind) {
		case ts.SyntaxKind.VariableStatement: {
			const list = statement.declarationList;
			const isConst = (list.flags & ts.NodeFlags.Const) !== 0;

			return list.declarations.map(declaration => [
				declaration.name.text,
				isConst ? VALUE : VALUE | WRITABLE,
			]);
		}

		case ts.SyntaxKind.FunctionDeclaration:
			return [[statement.name.text, VALUE]];

		case ts.SyntaxKind.InterfaceDeclaration:
		case ts.SyntaxKind.TypeAliasDeclaration:
			return [[statement.name.text, TYPE]];

		case ts.SyntaxKind.ClassDeclaration:
		case ts.SyntaxKind.EnumDeclaration:
			return [[statement.name.text, VALUE | TYPE]];

		case ts.SyntaxKind.ModuleDeclaration:
			return [
				[
					statement.name.text,
					isInstantiated(statement.body) ? VALUE | TYPE : TYPE,
				],
			];

		default:
			throw new Error(
				`Unexpected ${ts.SyntaxKind[statement.kind]} at the top level of a lib file.`,
			);
	}
}

/**
 * Reads one lib file into its references and its globals.
 * @param fileName The `lib.*.d.ts` file name.
 * @returns The `lib` names it references and its globals by name.
 */
function readLib(fileName) {
	const text = readFileSync(join(LIB_DIR, fileName), "utf8");
	const source = ts.createSourceFile(
		fileName,
		text,
		ts.ScriptTarget.Latest,
		false,
	);
	const globals = new Map();

	/*
	 * A file that is a module — `lib.esnext.iterator.d.ts` is one, so that it
	 * can declare an abstract class without making it global — contributes
	 * only what its `declare global` blocks hold.
	 */
	const isModule = ts.isExternalModule(source);

	/**
	 * Records the globals a list of statements declares.
	 * @param statements The statements.
	 * @param global Whether the statements are in the global scope.
	 * @returns Nothing.
	 */
	function collect(statements, global) {
		for (const statement of statements) {
			if (
				ts.isModuleDeclaration(statement) &&
				(statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0
			) {
				collect(statement.body.statements, true);
				continue;
			}

			if (!global || ts.isExportDeclaration(statement)) {
				continue;
			}

			for (const [name, characteristics] of declarationsOf(statement)) {
				globals.set(name, (globals.get(name) ?? 0) | characteristics);
			}
		}
	}

	collect(source.statements, !isModule);

	return {
		references: source.libReferenceDirectives.map(directive =>
			directive.fileName.toLowerCase(),
		),
		globals,
	};
}

/**
 * Builds one table entry per `lib` name, sorted by name. Each entry is one
 * space-separated string: the name, then `@name` for every lib it pulls in,
 * then a digit and a name for every global it declares, the digit being the
 * global's characteristics.
 * @returns The entries.
 */
function buildEntries() {
	const byFile = new Map();

	for (const [name, fileName] of ts.libMap) {
		if (!byFile.has(fileName)) {
			byFile.set(fileName, []);
		}

		byFile.get(fileName).push(name);
	}

	// The canonical name is the one the file is named after.
	for (const [fileName, names] of byFile) {
		names.sort(
			(a, b) =>
				Number(`lib.${b}.d.ts` === fileName) -
				Number(`lib.${a}.d.ts` === fileName),
		);
	}

	const entries = new Map();

	for (const fileName of readdirSync(LIB_DIR)) {
		if (!/^lib\..*\.d\.ts$/u.test(fileName) && fileName !== "lib.d.ts") {
			continue;
		}

		const name = nameOfFile(fileName, byFile);
		const { references, globals } = readLib(fileName);
		const tokens = [name];

		for (const reference of references) {
			tokens.push(`@${reference}`);
		}

		for (const [global, characteristics] of globals) {
			tokens.push(`${characteristics}${global}`);
		}

		entries.set(name, tokens.join(" "));

		// Every other name for the same file pulls the canonical one in.
		for (const alias of byFile.get(fileName)?.slice(1) ?? []) {
			entries.set(alias, `${alias} @${name}`);
		}
	}

	for (const entry of entries.values()) {
		for (const token of entry.split(" ")) {
			if (token.startsWith("@") && !entries.has(token.slice(1))) {
				throw new Error(`"${entry.split(" ")[0]}" names ${token}.`);
			}
		}
	}

	return [...entries.keys()].sort().map(name => entries.get(name));
}

/**
 * Splits an entry into pieces short enough to keep the lines readable.
 * @param entry The entry.
 * @returns The pieces, each ending in a space but the last.
 */
function chunk(entry) {
	const pieces = [];
	let piece = "";

	for (const token of entry.split(" ")) {
		if (piece.length > 0 && piece.length + token.length > 64) {
			pieces.push(piece);
			piece = "";
		}

		piece +=
			piece.length === 0 && pieces.length === 0 ? token : ` ${token}`;
	}

	pieces.push(piece);

	return pieces;
}

/**
 * Renders the TypeScript module.
 * @param entries The table entries.
 * @returns The module text.
 */
function renderTypeScript(entries) {
	const lines = entries.map(entry =>
		chunk(entry)
			.map(piece => `\t${JSON.stringify(piece)}`)
			.join(" +\n\t"),
	);

	return `/**
 * @fileoverview The globals each TypeScript \`lib\` declares.
 *
 * **Generated by \`scripts/scope/generate-lib.mjs\` from TypeScript
 * ${ts.version}. Do not edit.** \`jskit-native\`'s \`scope/lib_tables.rs\` is
 * generated from the same run and holds the same strings.
 *
 * One string per \`lib\` name, sorted by name, so that the whole table is one
 * array of string constants and loading it allocates nothing else. Each is
 * space-separated:
 *
 * - the \`lib\` name;
 * - \`@name\` for each \`lib\` it pulls in, as its file's
 *   \`/// <reference lib>\` directives do;
 * - a digit and a name for each global it declares, the digit being the
 *   global's characteristics: ${VALUE} when it is a value, ${TYPE} when it is a type, and
 *   ${WRITABLE} when the type checker lets a program assign it.
 *
 * \`lib.ts\` turns these into the globals an analysis declares.
 */

export const LIB_TABLE: readonly string[] = [
${lines.join(",\n")},
];
`;
}

/**
 * Renders the Rust module.
 * @param entries The table entries.
 * @returns The module text.
 */
function renderRust(entries) {
	const lines = entries.map(
		entry =>
			`    ${JSON.stringify(chunk(entry).join("\n"))
				.replaceAll("\\n", "\\\n")
				.replaceAll("\\\n ", "\\\n\\x20")},`,
	);

	return `//! The globals each TypeScript \`lib\` declares.
//!
//! **Generated by \`packages/jskit/scripts/scope/generate-lib.mjs\` from
//! TypeScript ${ts.version}. Do not edit.** It holds the same strings as
//! \`packages/jskit/src/scope/lib-tables.ts\`; see that file for the format.

/// One space-separated entry per \`lib\` name, sorted by name.
pub const LIB_TABLE: &[&str] = &[
${lines.join("\n")}
];
`;
}

const entries = buildEntries();

writeFileSync(TS_OUTPUT, renderTypeScript(entries));
writeFileSync(RUST_OUTPUT, renderRust(entries));

console.log(
	`Wrote ${entries.length} lib entries from TypeScript ${ts.version}.`,
);
