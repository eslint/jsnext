/**
 * @fileoverview The public API: one entry point onto the analysis, and two
 * ways to read what it produces.
 *
 * `inferTypes()` reads the parser's binary parse buffer and the scope
 * analyzer's binary scope buffer and returns one `ArrayBuffer` in the binary
 * type format (`types-buffer.ts`), where every type, member, and symbol has
 * a stable integer ID and every node reference is a byte offset into the
 * parse buffer.
 *
 * Two consumers read that buffer:
 *
 * - `Types` answers the classification questions rules ask — `isNullish()`,
 *   `isTypeOf()`, `isAwaitable()` — keyed by a node index or a `NodeRef`.
 * - `toTypeTree()` renders a plain JSON tree, for debugging and golden
 *   files.
 */

import { AstReader, native, supplySource } from "../parse/index.js";
import { ScopeBufferReader } from "../scope/index.js";
import { ForeignTypes } from "./foreign-types.js";
import { libTypes } from "./lib-types.js";
import { inferFile } from "./program.js";
import type { ProgramFile, ProgramHost } from "./program.js";
import { TypesBuilder } from "./types-builder.js";
import { TypesWalker } from "./types-walker.js";

export { TypesBufferReader } from "./types-buffer-reader.js";
export {
	Types,
	resolveTypeExport,
	typeExportsOf,
	typeStarExportsOf,
	type TypesOptions,
} from "./types.js";
export type {
	IndexSignature,
	ResolvedTypeExport,
	TypeExport,
	TypeExportFile,
	TypeExportSource,
	TypeOfName,
	TypeOrigin,
	TypePredicate,
} from "./types.js";
export { moduleSpecifiersOf, neededModuleSpecifiersOf } from "./program.js";
export type { ProgramFile, ProgramHost, ProgramSource } from "./program.js";
export { toTypeTree } from "./to-type-tree.js";
export type {
	TypeTree,
	TypeTreeEntry,
	TypeTreeExport,
	TypeTreeMember,
	TypeTreeNode,
	TypeTreeSymbol,
	TypeTreeType,
} from "./to-type-tree.js";
export * from "./types-buffer.js";

/**
 * Options for `inferTypes()`.
 */
export interface InferTypesOptions {
	/**
	 * The program text the parse buffer was parsed from, for a buffer that
	 * cannot otherwise reach it — one parsed without `{ source: true }` and
	 * then read outside the process that parsed it. A fallback, never an
	 * override. The walk reads text throughout — names, literal values,
	 * member keys all come from it — so a buffer whose text is unreachable
	 * cannot be analyzed at all.
	 */
	text?: string;

	/**
	 * Whether to read the standard library's types, which is what types
	 * `map.get(key)` and `"a".length`. `true` by default. `false` reads
	 * the program alone, as a program that is itself the standard library
	 * has to be read.
	 */
	lib?: boolean;

	/**
	 * Whether the program is a declaration file, a `.d.ts`. Every
	 * namespace of one is ambient whether or not it says `declare`, and
	 * an ambient namespace exports what it declares: `A` of
	 * `export namespace N { interface A { } }` is `N.A` there and a name
	 * of the block's own anywhere else. A file is a declaration file by
	 * its name, which the text does not say. `false` by default.
	 */
	declaration?: boolean;

	/**
	 * The type buffers of the files the program imports, keyed by module
	 * specifier exactly as the program writes it: `"./util.js"`,
	 * `"lodash"`. A name imported from one of them is typed by what that
	 * file's buffer exports under it; a name imported from a file with no
	 * buffer here stays a name. Which file a specifier means is the
	 * caller's to resolve. A specifier that is no path and names an
	 * ambient module one of `globals` declares is read from that
	 * declaration instead, whatever is here.
	 *
	 * `null` for a specifier says it means a file whose buffer is not to
	 * hand. That differs from leaving it out in one way: a specifier with
	 * nothing here at all is read from the ambient module whose pattern
	 * fits it, `declare module "*.css"`, as the checker reads one it
	 * finds no file for.
	 */
	imports?: Readonly<Record<string, ArrayBufferLike | null>>;

	/**
	 * The type buffers of the files whose globals the program can name: a
	 * project's ambient declarations, a package's `declare const $`. A
	 * name no scope of the program declares, and the standard library
	 * does not either, is typed by what the one buffer here that declares
	 * it says. A script declares globals this way — a file with no
	 * `import` and no `export` — and a module only in `declare global`,
	 * so nothing else a module's buffer holds is read here. A
	 * class or an interface several of the buffers declare has the
	 * members of each, where none takes type parameters; any other name
	 * two of them make the same kind of thing is typed by neither, since
	 * no one buffer describes what the declarations merge into. Which
	 * files are in reach is the caller's to decide.
	 *
	 * A script also declares modules, `declare module "name" { }`, and a
	 * name the program imports from `"name"` is typed by what that
	 * declaration exports. Two of the buffers that declare the same
	 * module declare one module between them, and it is read from
	 * neither.
	 */
	globals?: readonly ArrayBufferLike[];
}

/** Type buffers already indexed for reading from another file's walk. */
const indexed = /* @__PURE__ */ new WeakMap<ArrayBufferLike, ForeignTypes>();

/**
 * Indexes the type buffers a program imports.
 * @param imports The buffers, by module specifier.
 * @returns The same buffers, indexed, or `null` when there are none.
 */
function importedTypes(
	imports: Readonly<Record<string, ArrayBufferLike | null>> | undefined,
): Map<string, ForeignTypes | null> | null {
	if (imports === undefined) {
		return null;
	}

	const types = new Map<string, ForeignTypes | null>();

	for (const specifier of Object.keys(imports)) {
		const buffer = imports[specifier];

		// A file with no buffer here: known to be one, and no more.
		if (buffer === null) {
			types.set(specifier, null);
			continue;
		}

		let foreign = indexed.get(buffer);

		if (foreign === undefined) {
			foreign = new ForeignTypes(buffer);
			indexed.set(buffer, foreign);
		}

		types.set(specifier, foreign);
	}

	return types.size === 0 ? null : types;
}

/**
 * Indexes the type buffers whose globals a program can name.
 * @param globals The buffers.
 * @returns The same buffers, indexed.
 */
function globalTypes(
	globals: readonly ArrayBufferLike[] | undefined,
): ForeignTypes[] {
	const types: ForeignTypes[] = [];

	if (globals !== undefined) {
		for (let i = 0; i < globals.length; i++) {
			let foreign = indexed.get(globals[i]);

			if (foreign === undefined) {
				foreign = new ForeignTypes(globals[i]);
				indexed.set(globals[i], foreign);
			}

			types.push(foreign);
		}
	}

	return types;
}

/**
 * Infers what types a parsed program states, without checking anything.
 *
 * The analysis runs on the binary buffers directly, so nothing is decoded
 * into ESTree objects along the way, and the result is itself binary: an
 * `ArrayBuffer` in the type buffer format. Hand it to `Types` for
 * classification queries or `toTypeTree()` for a JSON-ready debugging view.
 *
 * The scope buffer must come from `analyze()` over the same parse result —
 * both buffers name nodes by the same byte offsets, and that is also how
 * the type buffer binds a symbol's type to its scope symbol. A buffer from
 * `analyzeTree()` names nodes another way and is refused.
 * @param parsed The parse buffer returned by `parse()`.
 * @param scope The scope buffer returned by `analyze()`.
 * @param options How the program should be read.
 * @returns The type buffer.
 * @throws {TypeError} When either buffer is not what its parameter claims,
 *      or an imported file's buffer or a globals buffer is not a type
 *      buffer,
 *      or the scope buffer was produced by `analyzeTree()`, or the source
 *      text is unreachable and `options.text` does not supply it.
 */
export function inferTypes(
	parsed: ArrayBufferLike,
	scope: ArrayBufferLike,
	options: InferTypesOptions = {},
): ArrayBuffer {
	if (options.text !== undefined) {
		supplySource(parsed, options.text);
	}

	const reader = new AstReader(parsed);
	const scopeReader = new ScopeBufferReader(scope);

	if (scopeReader.treeHandles) {
		throw new TypeError(
			"The scope buffer stores tree handles; inferTypes() needs a buffer from analyze() over the same parse result.",
		);
	}

	/*
	 * The native implementation writes the same buffer, so when a binding is
	 * registered the TypeScript walk below never runs. Both need the source
	 * text — names and literal values are slices of it — so reaching it is
	 * not optional here the way it is for `createGraph()`.
	 */
	if (native !== null && native.inferTypes !== undefined) {
		const specifiers: string[] = [];
		const buffers: ArrayBuffer[] = [];

		// The files known to be files, with no buffer to hand.
		const files: string[] = [];

		if (options.imports !== undefined) {
			for (const specifier of Object.keys(options.imports)) {
				const buffer = options.imports[specifier];

				if (buffer === null) {
					files.push(specifier);
				} else {
					specifiers.push(specifier);
					buffers.push(buffer as ArrayBuffer);
				}
			}
		}

		return native.inferTypes(
			parsed as ArrayBuffer,
			scope as ArrayBuffer,
			reader.source,
			options.lib !== false,
			specifiers,
			buffers,
			options.globals === undefined
				? []
				: (options.globals as ArrayBuffer[]),
			files,
			options.declaration === true,
		);
	}

	const builder = new TypesBuilder(scopeReader.symbolCount);

	new TypesWalker(
		reader,
		scopeReader,
		builder,
		options.lib === false ? null : libTypes(),
		importedTypes(options.imports),
		globalTypes(options.globals),
		options.declaration === true,
	).build();

	return builder.finish();
}

/**
 * Infers the types of a program's files, each after the files it imports.
 *
 * `inferTypes()` types a name a file imports only when it is handed the
 * type buffer of the file the name comes from, so several files have to
 * be inferred in an order. This is that loop: starting at each entry, it
 * asks the host which file every module specifier means and for that
 * file's buffers, infers the files a file imports before the file, and
 * hands each the buffers of those. It reads no file system and parses
 * nothing; a host that resolves nothing gets its entries inferred alone.
 *
 * A file's imports are followed before the file is inferred, since the
 * walk takes its buffers up front, but only those a name needs: an
 * `import` that binds no name, or none the file goes on to use, is
 * neither resolved nor read. `neededModuleSpecifiersOf()` is that list.
 * What a file does use is read whole, with what it needs in turn;
 * `resolve` answering `null` is how a host bounds that, and `cache` is
 * how it pays for a file once.
 *
 * Two files that import each other cannot both go second. The one
 * reached first is inferred without the other's buffer, so which names it
 * leaves as names turns on the order of the entries.
 * @param entries The files to infer.
 * @param host Which file a specifier means, and what a file's buffers
 *      are.
 * @returns Every file inferred, entries and what they reach alike, each
 *      after the files it imports: `host.cache` itself when one is
 *      given. A file the host could not read is absent.
 * @throws {TypeError} When `inferTypes()` does, for any file.
 */
export function inferProgramTypes<Id>(
	entries: Iterable<Id>,
	host: ProgramHost<Id>,
): Map<Id, ProgramFile<Id>> {
	const files = host.cache ?? new Map<Id, ProgramFile<Id>>();
	const missing = new Set<Id>();
	const globals: ArrayBuffer[] = [];
	const ambient = new Set<string>();
	const ids = host.globals === undefined ? [] : [...host.globals];

	/*
	 * A file of `globals` may name what any other declares, one listed
	 * after it too, and `inferTypes()` takes the others' buffers up
	 * front. So where there are several, each is inferred twice: first
	 * with those before it, into a map of its own, which is enough to
	 * say what each declares; then with what that round made of every
	 * other, which is the buffer kept.
	 */
	const early = ids.length > 1 ? new Map(files) : files;
	const drafts: (ArrayBuffer | null)[] = [];

	for (const id of ids) {
		inferFile(
			id,
			host,
			early,
			missing,
			globals.slice(),
			ambient,
			inferTypes,
		);

		const file = early.get(id);

		drafts.push(file === undefined ? null : file.types);

		if (file !== undefined) {
			globals.push(file.types);

			const declared = globalTypes([file.types])[0];

			if (!declared.isModule) {
				for (const name of declared.modules.keys()) {
					ambient.add(name);
				}
			}
		}
	}

	if (early !== files) {
		globals.length = 0;

		for (let i = 0; i < ids.length; i++) {
			const others: ArrayBuffer[] = [];

			for (let j = 0; j < drafts.length; j++) {
				const draft = drafts[j];

				if (j !== i && draft !== null) {
					others.push(draft);
				}
			}

			inferFile(
				ids[i],
				host,
				files,
				missing,
				others,
				ambient,
				inferTypes,
			);

			const file = files.get(ids[i]);

			if (file !== undefined) {
				globals.push(file.types);
			}
		}
	}

	for (const id of entries) {
		inferFile(id, host, files, missing, globals, ambient, inferTypes);
	}

	return files;
}
