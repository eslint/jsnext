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
import { IDENTIFIER, kept, planGlobals, writtenIn } from "./globals-plan.js";
import type { Written } from "./globals-plan.js";
import { inferFile } from "./program.js";
import type { ProgramFile, ProgramHost, ProgramSource } from "./program.js";
import { EX_NAME } from "./types-buffer.js";
import { TypesBuilder } from "./types-builder.js";
import { TypesWalker } from "./types-walker.js";
import { isWellKnownLibType } from "./well-known.js";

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
	 * Which specifiers of two files mean one file. A file names another
	 * by a specifier of its own, and so does each file it imports, so
	 * nothing in the buffers says that `"./made.js"` here and
	 * `"../made.js"` in an imported file are the same file. Keyed by a
	 * specifier of `imports`, each value maps a specifier that file
	 * writes to the specifier of `imports` that means the same file.
	 *
	 * It is what lets a symbol be the one symbol however it is reached:
	 * `key` imported from the file that makes it and an interface
	 * imported from a file that exports `key` again, under any name. A
	 * symbol reached two ways with nothing here to join them is read as
	 * two, and a member under it is not found. `inferProgramTypes()`
	 * fills this in.
	 */
	sameFiles?: Readonly<Record<string, Readonly<Record<string, string>>>>;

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
/**
 * The `sameFiles` option as the walk reads it.
 * @param same The option.
 * @returns A map of maps, or `null` for nothing given.
 */
function sameFiles(
	same:
		Readonly<Record<string, Readonly<Record<string, string>>>> | undefined,
): Map<string, Map<string, string>> | null {
	if (same === undefined) {
		return null;
	}

	const files = new Map<string, Map<string, string>>();

	for (const specifier of Object.keys(same)) {
		files.set(specifier, new Map(Object.entries(same[specifier])));
	}

	return files;
}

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

		// Three at a time: a specifier, one that file writes, and ours.
		const same: string[] = [];

		if (options.sameFiles !== undefined) {
			for (const specifier of Object.keys(options.sameFiles)) {
				const written = options.sameFiles[specifier];

				for (const theirs of Object.keys(written)) {
					same.push(specifier, theirs, written[theirs]);
				}
			}
		}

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
			same,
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
		sameFiles(options.sameFiles),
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
 * reached first is inferred without the other's buffer, and then again
 * once the other is made, so each reads the other's types whichever is
 * the entry. A ring of files gets that one more pass and no more.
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
	 * Several files of `globals` are read to plan them before any is
	 * inferred, with the files they import, so what the host hands over
	 * is kept for the inference that follows, and so is what it resolves
	 * a specifier to. It is kept throughout, plan or no plan, so the
	 * host is asked for each file once however many times the rounds
	 * infer it: a file's buffers are the same each time it is read.
	 */
	const sources = new Map<Id, ProgramSource | null>();
	const resolved = new Map<Id, Map<string, Id | null>>();
	const reading: ProgramHost<Id> =
		ids.length > 1
			? {
					resolve(specifier, importer) {
						let asked = resolved.get(importer);

						if (asked === undefined) {
							asked = new Map();
							resolved.set(importer, asked);
						}

						let target = asked.get(specifier);

						if (target === undefined) {
							target = host.resolve(specifier, importer);
							asked.set(specifier, target);
						}

						return target;
					},
					read(id) {
						let source = sources.get(id);

						if (source === undefined) {
							source = host.read(id);
							sources.set(id, source);
						}

						return source;
					},
					lib: host.lib,
				}
			: host;
	const plan = ids.length > 1 ? planGlobals(ids, reading, files) : null;

	/*
	 * Where the files of every turn are known ahead, a file of
	 * `globals` and what it imports, which could name which is known
	 * before any is inferred. The reading the
	 * two rounds below end at gives each file the first round's buffer
	 * of every other, and a first-round buffer is made with those of the
	 * files before it. So a file that could name nothing after it is
	 * inferred once, in its place; one that could, and that no file
	 * could name, once, after the rest, since its first-round buffer
	 * would be read by nothing; and only a file that both names a later
	 * one and is named is inferred twice.
	 *
	 * Those that import each other in a ring take one turn, the turn
	 * of the one listed first: the others are inferred in it, before
	 * it, and the globals of each are given to the files inferred from
	 * there on.
	 */
	if (plan !== null) {
		const drafts: (ArrayBuffer | null)[] = ids.map(() => null);
		const scratch = new Map<Id, ProgramFile<Id>>();

		/*
		 * In the plan's order, which takes a file another imports
		 * first, wherever it is listed. The buffers each is given are
		 * in the order the files are listed all the same.
		 */
		for (let at = 0; at < plan.order.length; at++) {
			const i = plan.order[at];

			if (plan.late[i] && !plan.named[i]) {
				continue;
			}

			const into = plan.late[i] ? scratch : files;

			/*
			 * A file of `globals` inferred before, where an import leads
			 * to it, is read and not inferred again: the plan holds only
			 * where such a file's buffer is already the one it keeps.
			 */
			for (let j = 0; plan.late[i] && j < at; j++) {
				const first = plan.order[j];

				// A ring's turn made every file of the ring.
				for (let k = first; k < ids.length; k++) {
					const done =
						k === first || plan.ring[k] === first
							? files.get(ids[k])
							: undefined;

					if (done !== undefined) {
						scratch.set(ids[k], done);
					}
				}
			}

			// The rest of the ring this one is listed first of.
			const others = new Map<Id, number>();

			for (let j = i + 1; plan.ring[i] === i && j < ids.length; j++) {
				if (plan.ring[j] === i) {
					others.set(ids[j], j);
				}
			}

			inferFile(
				ids[i],
				reading,
				into,
				missing,
				kept(drafts, -1),
				ambient,
				inferTypes,
				others.size === 0
					? undefined
					: (id, types) => {
							const other = others.get(id);

							if (other === undefined) {
								return undefined;
							}

							drafts[other] = types;

							return kept(drafts, -1);
						},
			);
			drafts[i] = into.get(ids[i])!.types;
		}

		for (let i = 0; i < ids.length; i++) {
			if (plan.late[i]) {
				inferFile(
					ids[i],
					reading,
					files,
					missing,
					kept(drafts, i),
					ambient,
					inferTypes,
				);
			}

			const types = files.get(ids[i])!.types;
			const declared = globalTypes([types])[0];

			globals.push(types);

			if (!declared.isModule) {
				for (const name of declared.modules.keys()) {
					ambient.add(name);
				}
			}
		}
	}

	/*
	 * A file of `globals` may name what any other declares, one listed
	 * after it too, and `inferTypes()` takes the others' buffers up
	 * front. So where there are several, each is inferred first with
	 * those before it, into a map of its own, which is enough to say
	 * what each declares. One that could name nothing a later file
	 * declares has read all it would read, and that buffer is kept; any
	 * other is inferred again, with what the first round made of every
	 * other.
	 */
	const early = ids.length > 1 && plan === null ? new Map(files) : files;
	const drafts: (ArrayBuffer | null)[] = [];

	// What each turn of the first round read, and what its file declares.
	const turns: Id[][] = [];
	const declares: { names: string[]; modules: string[] }[] = [];
	const known = new Set(early.keys());

	for (const id of plan === null ? ids : []) {
		inferFile(
			id,
			reading,
			early,
			missing,
			globals.slice(),
			ambient,
			inferTypes,
		);

		const file = early.get(id);
		const turn: Id[] = [];
		const names: string[] = [];
		const modules: string[] = [];

		for (const read of early.keys()) {
			if (!known.has(read)) {
				known.add(read);
				turn.push(read);
			}
		}

		drafts.push(file === undefined ? null : file.types);

		if (file !== undefined) {
			globals.push(file.types);

			const declared = globalTypes([file.types])[0];
			const listed = declared.globals;

			if (!declared.isModule) {
				for (const name of declared.modules.keys()) {
					ambient.add(name);
				}
			}

			for (const name of declared.modules.keys()) {
				modules.push(name);
			}

			if (listed !== null) {
				for (let i = 0; i < listed.entries.length; i++) {
					names.push(
						listed.reader.string(
							listed.reader.exportField(
								listed.entries[i],
								EX_NAME,
							),
						),
					);
				}
			}
		}

		turns.push(turn);
		declares.push({ names, modules });
	}

	if (early !== files) {
		const library = libTypes();
		const settled: boolean[] = [];

		// The files a cache held: every turn reads what they name.
		const before = writtenIn(files.values());
		const written: Written[] = [];

		for (let i = 0; i < ids.length; i++) {
			const turn: ProgramFile<Id>[] = [];

			for (let j = 0; j < turns[i].length; j++) {
				turn.push(early.get(turns[i][j])!);
			}

			written.push(writtenIn(turn));
		}

		/*
		 * A turn read the globals of the files before it and no others,
		 * so its buffers stand where nothing it could name is declared
		 * after it: no word of its files, of those before it, or of the
		 * library's own, and no module it writes a specifier for.
		 */
		for (let i = 0; i < ids.length; i++) {
			let stands = turns[i].length !== 0;

			// A module the file declares itself, where it also names it.
			for (let m = 0; m < declares[i].modules.length && stands; m++) {
				stands = !written[i].specifiers.has(declares[i].modules[m]);
			}

			for (let j = i + 1; j < ids.length && stands; j++) {
				const { names, modules } = declares[j];

				for (let n = 0; n < names.length && stands; n++) {
					const name = names[n];

					stands =
						library.exportOf(name) === -1 &&
						!isWellKnownLibType(name) &&
						IDENTIFIER.test(name) &&
						!before.opaque &&
						!before.words.has(name);

					for (let k = 0; k <= i && stands; k++) {
						stands =
							!written[k].opaque && !written[k].words.has(name);
					}
				}

				for (let m = 0; m < modules.length && stands; m++) {
					const name = modules[m];

					// A pattern fits specifiers it is no part of.
					stands =
						!name.includes("*") &&
						!before.escaped &&
						!before.texts.some(text => text.includes(name));

					for (let k = 0; k <= i && stands; k++) {
						stands =
							!written[k].escaped &&
							!written[k].texts.some(text => text.includes(name));
					}
				}
			}

			settled.push(stands);
		}

		// Kept as they are, before any other is inferred again.
		for (let i = 0; i < ids.length; i++) {
			for (let j = 0; settled[i] && j < turns[i].length; j++) {
				files.set(turns[i][j], early.get(turns[i][j])!);
			}
		}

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
				reading,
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
