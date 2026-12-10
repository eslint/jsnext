/**
 * @fileoverview The files of a program, inferred in the order their
 * imports need.
 *
 * `inferTypes()` reads one file, and types a name the file imports only
 * when it is handed the type buffer of the file the name comes from. So
 * a program of several files has an order: a file after everything it
 * imports. `inferProgramTypes()` is that loop and nothing else. It never
 * touches a file system and never parses: which file a specifier means,
 * and what a file's buffers are, it asks the host.
 *
 * It asks for no more than a file needs. A module whose names the file
 * never uses, `import "./setup"` or an import left unused, tells the
 * walk nothing, so its file is neither resolved nor read.
 */

import {
	AstReader,
	MODULE_GLOBAL,
	MODULE_KIND_MASK,
	MODULE_KIND_SHIFT,
	NODE_A,
	NODE_B,
	NODE_C,
	N_ClassDeclaration,
	N_ExportAllDeclaration,
	N_ExportDefaultDeclaration,
	N_ExportNamedDeclaration,
	N_FunctionDeclaration,
	N_Identifier,
	N_ImportDeclaration,
	N_ImportSpecifier,
	N_Literal,
	N_TSDeclareFunction,
	N_TSEnumDeclaration,
	N_TSExportAssignment,
	N_TSExternalModuleReference,
	N_TSImportEqualsDeclaration,
	N_TSInterfaceDeclaration,
	N_TSModuleBlock,
	N_TSModuleDeclaration,
	N_TSNamespaceExportDeclaration,
	N_TSTypeAliasDeclaration,
	N_VariableDeclarator,
	supplySource,
} from "../parse/index.js";
import {
	BinaryAst,
	R_RESOLVED,
	ScopeBufferReader,
	V_IDENTIFIERS,
} from "../scope/index.js";
import { typeNodeHandle } from "./handles.js";
import { EX_SOURCE } from "./types-buffer.js";
import { TypesBufferReader } from "./types-buffer-reader.js";

/**
 * The buffers of one file, as a host hands them to
 * `inferProgramTypes()`.
 */
export interface ProgramSource {
	/** The parse buffer returned by `parse()`. */
	parsed: ArrayBufferLike;

	/** The scope buffer returned by `analyze()` over that parse buffer. */
	scope: ArrayBufferLike;

	/**
	 * The program text, for a parse buffer that cannot otherwise reach
	 * it: `inferTypes()`'s `text` option.
	 */
	text?: string;

	/**
	 * Whether the file is a declaration file, a `.d.ts`:
	 * `inferTypes()`'s `declaration` option.
	 */
	declaration?: boolean;
}

/**
 * One file of a program, inferred.
 */
export interface ProgramFile<Id> {
	/** The parse buffer the host gave for the file. */
	parsed: ArrayBufferLike;

	/** The scope buffer the host gave for the file. */
	scope: ArrayBufferLike;

	/** The type buffer `inferTypes()` returned for the file. */
	types: ArrayBuffer;

	/**
	 * Each module specifier the file needs that the host resolved to a
	 * file it could read, as written, to that file. This is the lookup
	 * `resolveTypeExport()` takes. A specifier that names an ambient
	 * module one of the host's `globals` declares is not here: it means
	 * that declaration, and no file. Neither is one the file uses no name
	 * of, which the host was never asked about.
	 */
	imports: ReadonlyMap<string, Id>;
}

/**
 * What `inferProgramTypes()` asks of its caller.
 */
export interface ProgramHost<Id> {
	/**
	 * Says which file a module specifier means.
	 * @param specifier The specifier as the importing file writes it.
	 *      One that names an ambient module a file of `globals`
	 *      declares, `declare module "name"`, is never asked about, and
	 *      neither is one the file uses no name of.
	 * @param importer The file that writes it.
	 * @returns The file, or `null` for a module to leave alone: one that
	 *      is no file, or one the caller does not want followed.
	 */
	resolve(specifier: string, importer: Id): Id | null;

	/**
	 * Hands over a file's buffers.
	 * @param id The file.
	 * @returns The buffers, or `null` for a file that cannot be read.
	 */
	read(id: Id): ProgramSource | null;

	/**
	 * The files whose globals every file of the program can name. Each is
	 * inferred before any other file, with the globals of every other:
	 * one listed after it too. Where there are several, that takes two
	 * rounds, and one that could name what a file listed after it
	 * declares is inferred in both. The host is asked for each once all
	 * the same. Where none of them writes a module specifier, only one
	 * that names a later file and is named by another is inferred twice.
	 * So it is where one imports another, wherever each is listed: the
	 * imported one is inferred first, as long as it names no file
	 * inferred after it. Two that import each other are each inferred
	 * once too, where neither names a file inferred after them and no
	 * third file of `globals` imports either.
	 */
	globals?: Iterable<Id>;

	/** `inferTypes()`'s `lib` option, for every file. */
	lib?: boolean;

	/**
	 * The files inferred so far. A file found here is not read again, and
	 * every file inferred is added, so a map kept between calls makes
	 * each file's work happen once. It holds for one `lib` and one list
	 * of `globals`: a file's buffer says what those made of it.
	 */
	cache?: Map<Id, ProgramFile<Id>>;
}

/**
 * Lists the modules a file reads names from: the specifier of every
 * `import` declaration, every `export … from`, and every
 * `import x = require()`, each once, in source order. Those written in
 * the body of a module the file declares, `declare module "name" { }`,
 * are listed with the file's own. These are the keys `inferTypes()`'s
 * `imports` option is read by.
 * @param parsed The parse buffer returned by `parse()`.
 * @param text The program text, for a buffer that cannot otherwise reach
 *      it.
 * @returns The specifiers, with any escapes resolved.
 * @throws {TypeError} When the buffer is not a parse buffer, or the
 *      source text is unreachable and `text` does not supply it.
 */
export function moduleSpecifiersOf(
	parsed: ArrayBufferLike,
	text?: string,
): string[] {
	return listSpecifiers(parsed, null, text);
}

/**
 * Lists the modules a file needs the type buffers of: those of
 * `moduleSpecifiersOf()` that the walk would read a name from. Every
 * `export … from` is one, since the names are the file's own exports.
 * An `import` is one when the file uses a name it binds, as a value or
 * as a type. `import "./setup"` binds none, and an import nothing uses
 * tells the walk nothing, so neither is listed.
 * @param parsed The parse buffer returned by `parse()`.
 * @param scope The scope buffer returned by `analyze()` over it.
 * @param text The program text, for a buffer that cannot otherwise reach
 *      it.
 * @returns The specifiers, with any escapes resolved, each once, in
 *      source order.
 * @throws {TypeError} When a buffer is not what it is passed as, or the
 *      source text is unreachable and `text` does not supply it.
 */
export function neededModuleSpecifiersOf(
	parsed: ArrayBufferLike,
	scope: ArrayBufferLike,
	text?: string,
): string[] {
	return listSpecifiers(parsed, scope, text);
}

/**
 * Lists the module specifiers a file writes: all of them, or those a
 * name is used from.
 * @param parsed The parse buffer.
 * @param scope The scope buffer, to leave out an import whose names
 *      nothing uses; `null` to list every specifier.
 * @param text The program text, for a buffer that cannot otherwise reach
 *      it.
 * @returns The specifiers, each once, in source order.
 */
function listSpecifiers(
	parsed: ArrayBufferLike,
	scope: ArrayBufferLike | null,
	text: string | undefined,
): string[] {
	if (text !== undefined) {
		supplySource(parsed, text);
	}

	const reader = new AstReader(parsed);
	const ast = new BinaryAst(reader);
	const found = new Set<string>();

	// The handle of every identifier that declares a name the file uses.
	let used: Set<number> | null = null;

	/**
	 * Whether the name an identifier declares is one to follow.
	 * @param id The identifier's node index.
	 * @returns `true` when every specifier is listed, or the file refers
	 *      to the name.
	 */
	function isUsed(id: number): boolean {
		if (scope === null) {
			return true;
		}

		used ??= usedDeclarations(new ScopeBufferReader(scope));

		return used.has(typeNodeHandle(reader, id));
	}

	/**
	 * Lists the specifiers of a list of statements.
	 * @param statements The list's handle.
	 * @param nested Whether the list is the body of a declared module,
	 *      which holds no such module of its own.
	 * @returns Nothing.
	 */
	function visit(statements: number, nested: boolean): void {
		const size = reader.listSize(statements);

		for (let i = 0; i < size; i++) {
			const statement = reader.listItem(statements, i);
			let source = 0;

			switch (reader.kind(statement)) {
				case N_ExportAllDeclaration:
					source = reader.field(statement, NODE_B);
					break;

				case N_ExportNamedDeclaration:
					source = reader.field(statement, NODE_C);
					break;

				case N_ImportDeclaration: {
					const specifiers = reader.field(statement, NODE_A);
					const count = reader.listSize(specifiers);

					if (scope === null) {
						source = reader.field(statement, NODE_B);
					}

					for (let j = 0; j < count && source === 0; j++) {
						const specifier = reader.listItem(specifiers, j);

						if (
							isUsed(
								reader.kind(specifier) === N_ImportSpecifier
									? reader.field(specifier, NODE_B)
									: reader.field(specifier, NODE_A),
							)
						) {
							source = reader.field(statement, NODE_B);
						}
					}

					break;
				}

				case N_TSImportEqualsDeclaration: {
					const reference = reader.field(statement, NODE_B);

					// `import x = A.B` names no module.
					if (
						reader.kind(reference) ===
							N_TSExternalModuleReference &&
						isUsed(reader.field(statement, NODE_A))
					) {
						source = reader.field(reference, NODE_A);
					}

					break;
				}

				case N_TSModuleDeclaration: {
					const body = reader.field(statement, NODE_B);

					if (
						!nested &&
						reader.kind(reader.field(statement, NODE_A)) ===
							N_Literal &&
						body !== 0 &&
						reader.kind(body) === N_TSModuleBlock
					) {
						visit(reader.field(body, NODE_A), true);
					}

					break;
				}

				default:
					break;
			}

			if (source !== 0) {
				found.add(ast.literalString(source));
			}
		}
	}

	visit(reader.field(reader.root, NODE_A), false);

	return Array.from(found);
}

/**
 * What a file could declare for other files to name, read off its syntax
 * alone.
 */
export interface DeclaredNames {
	/** Every name a declaration anywhere in the file gives. */
	names: string[];

	/** The name of every module the file declares, `declare module "x"`. */
	modules: string[];

	/** Whether a declaration's name is one this does not read. */
	unknown: boolean;
}

/**
 * Lists the names a file declares, at any depth, without inferring it.
 * The globals a file gives a program are among them — what it declares
 * at its top, or in `declare global` — so the list says which files
 * could name the file before any buffer for it exists. It is more than
 * the globals on purpose: a name declared inside a function is listed
 * too, and a file that names it is only taken to name this one.
 * @param parsed The parse buffer, with its source in reach.
 * @returns The names, the modules, and whether some declaration binds a
 *      pattern or a dotted name, which is not listed.
 */
export function declaredNamesOf(parsed: ArrayBufferLike): DeclaredNames {
	const reader = new AstReader(parsed);
	const ast = new BinaryAst(reader);
	const names = new Set<string>();
	const modules = new Set<string>();
	let unknown = false;

	for (let node = 1; node < reader.nodeCount; node++) {
		switch (reader.kind(node)) {
			case N_VariableDeclarator:
			case N_FunctionDeclaration:
			case N_TSDeclareFunction:
			case N_ClassDeclaration:
			case N_TSInterfaceDeclaration:
			case N_TSTypeAliasDeclaration:
			case N_TSEnumDeclaration:
			case N_TSModuleDeclaration:
			case N_TSImportEqualsDeclaration:
			case N_TSNamespaceExportDeclaration: {
				const id = reader.field(node, NODE_A);

				if (id === 0) {
					// `export default function () {}` names nothing.
				} else if (
					reader.kind(node) === N_TSModuleDeclaration &&
					(reader.flags(node) & MODULE_KIND_MASK) >>>
						MODULE_KIND_SHIFT ===
						MODULE_GLOBAL
				) {
					// `declare global { }` is a block, and names nothing.
				} else if (reader.kind(id) === N_Identifier) {
					names.add(ast.name(id));
				} else if (
					reader.kind(node) === N_TSModuleDeclaration &&
					reader.kind(id) === N_Literal
				) {
					modules.add(ast.literalString(id));
				} else {
					unknown = true;
				}

				break;
			}

			default:
				break;
		}
	}

	return {
		names: Array.from(names),
		modules: Array.from(modules),
		unknown,
	};
}

/**
 * Lists the names a module declares as globals, without inferring it:
 * what its `declare global` blocks declare, at any depth, and the name
 * of `export as namespace`. Nothing else a module declares is a global,
 * so the list says what another file could read of this one's buffer
 * where that is given to it as globals and not as an import.
 * @param parsed The parse buffer, with its source in reach.
 * @returns Each name, to the number of declarations that give it, or
 *      `null` for a script, whose every top-level declaration is a
 *      global, and where a declaration in such a block binds something
 *      other than one name.
 */
export function globalNamesOf(
	parsed: ArrayBufferLike,
): Map<string, number> | null {
	const reader = new AstReader(parsed);
	const ast = new BinaryAst(reader);
	const names = new Map<string, number>();
	const list = reader.field(reader.root, NODE_A);
	const size = reader.listSize(list);
	let isModule = false;

	// As the walk decides it.
	for (let i = 0; i < size && !isModule; i++) {
		switch (reader.kind(reader.listItem(list, i))) {
			case N_ImportDeclaration:
			case N_ExportNamedDeclaration:
			case N_ExportDefaultDeclaration:
			case N_ExportAllDeclaration:
			case N_TSExportAssignment:
			case N_TSImportEqualsDeclaration:
				isModule = true;
				break;
			default:
				break;
		}
	}

	if (!isModule) {
		return null;
	}

	// Where each `declare global` block starts and ends.
	const blocks: number[] = [];

	for (let node = 1; node < reader.nodeCount; node++) {
		if (
			reader.kind(node) === N_TSModuleDeclaration &&
			(reader.flags(node) & MODULE_KIND_MASK) >>> MODULE_KIND_SHIFT ===
				MODULE_GLOBAL
		) {
			blocks.push(reader.start(node), reader.end(node));
		}
	}

	for (let node = 1; node < reader.nodeCount; node++) {
		let inside = false;

		switch (reader.kind(node)) {
			case N_TSNamespaceExportDeclaration:
				inside = true;
				break;
			case N_VariableDeclarator:
			case N_FunctionDeclaration:
			case N_TSDeclareFunction:
			case N_ClassDeclaration:
			case N_TSInterfaceDeclaration:
			case N_TSTypeAliasDeclaration:
			case N_TSEnumDeclaration:
			case N_TSModuleDeclaration:
			case N_TSImportEqualsDeclaration: {
				const start = reader.start(node);

				for (let b = 0; b < blocks.length && !inside; b += 2) {
					inside = start > blocks[b] && start < blocks[b + 1];
				}

				break;
			}

			default:
				break;
		}

		if (inside) {
			const id = reader.field(node, NODE_A);

			if (id === 0 || reader.kind(id) !== N_Identifier) {
				return null;
			}

			const name = ast.name(id);

			names.set(name, (names.get(name) ?? 0) + 1);
		}
	}

	return names;
}

/**
 * Finds the declarations of every name a file refers to.
 * @param scope The reader over the file's scope buffer.
 * @returns The handle of each identifier that declares a symbol some
 *      reference resolves to.
 */
function usedDeclarations(scope: ScopeBufferReader): Set<number> {
	const referenced = new Uint8Array(scope.symbolCount);
	const handles = new Set<number>();

	for (let i = 0; i < scope.referenceCount; i++) {
		const resolved = scope.referenceField(i, R_RESOLVED);

		if (resolved !== 0) {
			referenced[resolved - 1] = 1;
		}
	}

	for (let symbol = 0; symbol < referenced.length; symbol++) {
		if (referenced[symbol] === 1) {
			const idents = scope.listItems(
				scope.symbolField(symbol, V_IDENTIFIERS),
			);

			for (let i = 0; i < idents.length; i++) {
				handles.add(idents[i]);
			}
		}
	}

	return handles;
}

/** A file whose imports are being followed. */
interface Frame<Id> {
	/** The file. */
	id: Id;

	/** Its buffers. */
	source: ProgramSource;

	/** The specifiers it needs the buffers of. */
	specifiers: string[];

	/** How many of them have been followed. */
	at: number;

	/** Whether the one being followed has been resolved. */
	asked: boolean;

	/** The file it was resolved to, `null` for none. */
	target: Id | null;

	/**
	 * The type buffer found for each, by specifier: `null` for one that
	 * means a file whose buffer is not to hand.
	 */
	buffers: Record<string, ArrayBufferLike | null>;

	/** The file each was resolved to, by specifier. */
	resolved: Map<string, Id>;

	/** Its place among the files begun, counted from the first. */
	index: number;

	/**
	 * The lowest place it leads back to: its own, unless it or a file it
	 * imports reaches a file begun before it and not yet settled.
	 */
	low: number;

	/** How many files were waiting on a ring when it was begun. */
	mark: number;

	/** Whether it was inferred without the buffer of a file it imports. */
	short: boolean;
}

/**
 * Whether two buffers hold the same bytes.
 * @param a One buffer.
 * @param b The other.
 * @returns `true` when they do.
 */
function sameBytes(a: ArrayBufferLike, b: ArrayBufferLike): boolean {
	if (a.byteLength !== b.byteLength) {
		return false;
	}

	const left = new Uint8Array(a);
	const right = new Uint8Array(b);

	for (let i = 0; i < left.length; i++) {
		if (left[i] !== right[i]) {
			return false;
		}
	}

	return true;
}

/** The specifiers each type buffer exports a name again from. */
const exportedFrom = /* @__PURE__ */ new WeakMap<
	ArrayBufferLike,
	Set<string>
>();

/**
 * The specifiers a file exports a name again from, as its type buffer
 * lists them: `export { key } from "./keys"`, `export * from`, and a
 * name it imports and then exports.
 * @param types The file's type buffer.
 * @returns The specifiers, as the file writes them.
 */
function exportSources(types: ArrayBufferLike): Set<string> {
	let sources = exportedFrom.get(types);

	if (sources === undefined) {
		const reader = new TypesBufferReader(types);

		sources = new Set();

		for (let i = 0; i < reader.exportCount; i++) {
			const source = reader.exportField(i, EX_SOURCE);

			if (source !== 0) {
				sources.add(reader.string(source - 1));
			}
		}

		exportedFrom.set(types, sources);
	}

	return sources;
}

/**
 * Which specifiers of a file's imports mean a file the file names too:
 * the `sameFiles` option of `inferTypes()`. Each file resolved its own
 * specifiers, so two that came to one file are the same file.
 *
 * A file the file does not name is one it can still reach: a file it
 * imports exports a name again from there. That file's buffer is added
 * to the frame's under a specifier no file can write, so that a symbol
 * made there is the one symbol by whichever file it is reached through.
 * @param frame The file, every specifier of it followed.
 * @param files The files inferred so far.
 * @returns For a specifier of the file's, each specifier that file
 *      writes for a file this one has the buffer of, to this one's
 *      specifier for it; `undefined` for none.
 */
function sameFiles<Id>(
	frame: Frame<Id>,
	files: ReadonlyMap<Id, ProgramFile<Id>>,
): Record<string, Record<string, string>> | undefined {
	// The first specifier this file writes for each file it has.
	const ours = new Map<Id, string>();

	// Every specifier that means a file, the reached ones after its own.
	const named: [string, Id][] = [];

	for (const [specifier, id] of frame.resolved) {
		if (
			!ours.has(id) &&
			frame.buffers[specifier] !== null &&
			frame.buffers[specifier] !== undefined
		) {
			ours.set(id, specifier);
		}
	}

	for (const entry of frame.resolved) {
		named.push(entry);
	}

	let same: Record<string, Record<string, string>> | undefined;
	let reached = 0;

	for (let i = 0; i < named.length; i++) {
		const [specifier, id] = named[i];
		const file = ours.has(id) ? files.get(id) : undefined;

		if (file === undefined) {
			continue;
		}

		for (const [theirs, to] of file.imports) {
			let here = ours.get(to);

			// A file reached only through what this one exports again.
			if (here === undefined && exportSources(file.types).has(theirs)) {
				const other = files.get(to);

				if (other !== undefined) {
					here = `\0${reached++}`;
					ours.set(to, here);
					frame.buffers[here] = other.types;
					named.push([here, to]);
				}
			}

			if (here !== undefined) {
				same ??= Object.create(null) as Record<
					string,
					Record<string, string>
				>;
				same[specifier] ??= Object.create(null) as Record<
					string,
					string
				>;
				same[specifier][theirs] = here;
			}
		}
	}

	return same;
}

/**
 * Infers a file and, first, every file it imports. The files are
 * followed with a list in place of the call stack, which a long chain of
 * imports would otherwise exhaust.
 *
 * Files that import each other in a ring cannot each go after the rest,
 * so the one reached first is inferred without the buffer of a file
 * still being followed. Once the last of the ring is inferred, each one
 * made short of a buffer is inferred again with what the first pass made
 * of the others, and so is each one after a file whose buffer that
 * changed, in the order the first pass made them. That is one more
 * pass and no more: a name that needs a third to settle stays a name.
 * @param root The file.
 * @param host The caller's answers.
 * @param files The files inferred so far, which this adds to.
 * @param missing The files the host could not read, which this adds to.
 * @param globals The type buffers to give each file as its globals.
 * @param ambient The names of the ambient modules those declare, which
 *      no file is looked up for.
 * @param infer `inferTypes()`.
 * @param made Told of each file as it is inferred, and may answer with
 *      the globals to give the files inferred after it.
 * @returns Nothing.
 */
export function inferFile<Id>(
	root: Id,
	host: ProgramHost<Id>,
	files: Map<Id, ProgramFile<Id>>,
	missing: Set<Id>,
	globals: readonly ArrayBufferLike[],
	ambient: ReadonlySet<string>,
	infer: (
		parsed: ArrayBufferLike,
		scope: ArrayBufferLike,
		options: {
			text?: string;
			lib?: boolean;
			declaration?: boolean;
			imports: Record<string, ArrayBufferLike | null>;
			globals: readonly ArrayBufferLike[];
			sameFiles?: Record<string, Record<string, string>>;
		},
	) => ArrayBuffer,
	made?: (
		id: Id,
		types: ArrayBuffer,
	) => readonly ArrayBufferLike[] | undefined,
): void {
	const stack: Frame<Id>[] = [];
	const open = new Map<Id, number>();

	// The files inferred whose ring is not closed yet, and the place of each.
	const waiting: Frame<Id>[] = [];
	const places = new Map<Id, number>();
	let given = globals;
	let begun = 0;

	/**
	 * Starts on a file, unless it is done or cannot be read.
	 * @param id The file.
	 * @returns `true` when the file is now the one being followed.
	 */
	function begin(id: Id): boolean {
		if (files.has(id) || missing.has(id)) {
			return false;
		}

		const source = host.read(id);

		if (source === null) {
			missing.add(id);

			return false;
		}

		open.set(id, begun);
		stack.push({
			id,
			source,
			specifiers: neededModuleSpecifiersOf(
				source.parsed,
				source.scope,
				source.text,
			),
			at: 0,
			asked: false,
			target: null,
			buffers: {},
			resolved: new Map(),
			index: begun,
			low: begun,
			mark: waiting.length,
			short: false,
		});
		begun++;

		return true;
	}

	/**
	 * Infers a file with the buffers in its frame and records it.
	 * @param frame The file, every specifier of it followed.
	 * @returns `true` when the buffer is not the one recorded before.
	 */
	function make(frame: Frame<Id>): boolean {
		// Before the buffers are handed over: it adds the files reached.
		const same = sameFiles(frame, files);

		const types = infer(frame.source.parsed, frame.source.scope, {
			text: frame.source.text,
			lib: host.lib,
			declaration: frame.source.declaration,
			imports: frame.buffers,
			globals: given,
			sameFiles: same,
		});
		const before = files.get(frame.id);

		if (before !== undefined && sameBytes(before.types, types)) {
			return false;
		}

		files.set(frame.id, {
			parsed: frame.source.parsed,
			scope: frame.source.scope,
			types,
			imports: frame.resolved,
		});

		if (made !== undefined) {
			given = made(frame.id, types) ?? given;
		}

		return true;
	}

	begin(root);

	while (stack.length !== 0) {
		const frame = stack[stack.length - 1];

		if (frame.at < frame.specifiers.length) {
			const specifier = frame.specifiers[frame.at];

			// Asked once, however long the file it means takes to infer.
			if (!frame.asked) {
				frame.asked = true;

				// An ambient module is its declaration, whatever file there is.
				frame.target = ambient.has(specifier)
					? null
					: host.resolve(specifier, frame.id);
			}

			const target = frame.target;

			/*
			 * A file that is still open imports this one, directly or
			 * through others. One of the two has to go first, and the one
			 * that does is inferred without the other's buffer.
			 */
			if (target !== null && !open.has(target) && begin(target)) {
				continue;
			}

			const done = target === null ? undefined : files.get(target);

			if (done !== undefined) {
				frame.buffers[specifier] = done.types;

				// One of a ring still open, so this file is of that ring.
				const place = places.get(target!);

				if (place !== undefined && place < frame.low) {
					frame.low = place;
				}
			} else if (target !== null && open.has(target)) {
				// A file all the same, which no pattern stands in for.
				frame.buffers[specifier] = null;
				frame.short = true;
				frame.low = Math.min(frame.low, open.get(target)!);
			}

			if (target !== null && !missing.has(target)) {
				frame.resolved.set(specifier, target);
			}

			frame.at++;
			frame.asked = false;
			continue;
		}

		stack.pop();
		open.delete(frame.id);
		make(frame);

		// What this file leads back to, the file that imports it does too.
		if (stack.length !== 0 && frame.low < stack[stack.length - 1].low) {
			stack[stack.length - 1].low = frame.low;
		}

		// A file begun before this one, and still open, closes the ring.
		if (frame.low < frame.index) {
			waiting.push(frame);
			places.set(frame.id, frame.index);
			continue;
		}

		// Alone, and short of no buffer but its own where it names itself.
		if (waiting.length === frame.mark && !frame.short) {
			continue;
		}

		/*
		 * The ring is whole: every file waiting since this one was begun,
		 * and this one. Each was made after those before it here, so one
		 * that had every buffer reads another only where an earlier
		 * file's has changed.
		 */
		const ring = waiting.splice(frame.mark);
		let changed = false;

		ring.push(frame);

		for (let i = 0; i < ring.length; i++) {
			const member = ring[i];

			places.delete(member.id);

			if (!member.short && !changed) {
				continue;
			}

			const buffers: Record<string, ArrayBufferLike | null> = {};

			for (const [specifier, id] of member.resolved) {
				const file = files.get(id);

				buffers[specifier] = file === undefined ? null : file.types;
			}

			member.buffers = buffers;

			if (make(member)) {
				changed = true;
			}
		}
	}
}
