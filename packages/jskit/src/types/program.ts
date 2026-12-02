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
 */

import {
	AstReader,
	NODE_A,
	NODE_B,
	NODE_C,
	N_ExportAllDeclaration,
	N_ExportNamedDeclaration,
	N_ImportDeclaration,
	supplySource,
} from "../parse/index.js";
import { BinaryAst } from "../scope/index.js";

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
	 * Each module specifier the file writes that the host resolved to a
	 * file it could read, as written, to that file. This is the lookup
	 * `resolveTypeExport()` takes. A specifier that names an ambient
	 * module one of the host's `globals` declares is not here: it means
	 * that declaration, and no file.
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
	 *      declares, `declare module "name"`, is never asked about.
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
	 * inferred before any other file, in the order given, with the
	 * globals of those before it.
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
 * `import` declaration and every `export … from`, each once, in source
 * order. These are the keys `inferTypes()`'s `imports` option is read by.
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
	if (text !== undefined) {
		supplySource(parsed, text);
	}

	const reader = new AstReader(parsed);
	const ast = new BinaryAst(reader);
	const statements = reader.field(reader.root, NODE_A);
	const size = reader.listSize(statements);
	const found = new Set<string>();

	for (let i = 0; i < size; i++) {
		const statement = reader.listItem(statements, i);
		let source = 0;

		switch (reader.kind(statement)) {
			case N_ImportDeclaration:
			case N_ExportAllDeclaration:
				source = reader.field(statement, NODE_B);
				break;
			case N_ExportNamedDeclaration:
				source = reader.field(statement, NODE_C);
				break;
			default:
				break;
		}

		if (source !== 0) {
			found.add(ast.literalString(source));
		}
	}

	return Array.from(found);
}

/** A file whose imports are being followed. */
interface Frame<Id> {
	/** The file. */
	id: Id;

	/** Its buffers. */
	source: ProgramSource;

	/** The specifiers it writes. */
	specifiers: string[];

	/** How many of them have been followed. */
	at: number;

	/** The type buffer found for each, by specifier. */
	buffers: Record<string, ArrayBufferLike>;

	/** The file each was resolved to, by specifier. */
	resolved: Map<string, Id>;
}

/**
 * Infers a file and, first, every file it imports. The files are
 * followed with a list in place of the call stack, which a long chain of
 * imports would otherwise exhaust.
 * @param root The file.
 * @param host The caller's answers.
 * @param files The files inferred so far, which this adds to.
 * @param missing The files the host could not read, which this adds to.
 * @param globals The type buffers to give each file as its globals.
 * @param ambient The names of the ambient modules those declare, which
 *      no file is looked up for.
 * @param infer `inferTypes()`.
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
			imports: Record<string, ArrayBufferLike>;
			globals: readonly ArrayBufferLike[];
		},
	) => ArrayBuffer,
): void {
	const stack: Frame<Id>[] = [];
	const open = new Set<Id>();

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

		open.add(id);
		stack.push({
			id,
			source,
			specifiers: moduleSpecifiersOf(source.parsed, source.text),
			at: 0,
			buffers: {},
			resolved: new Map(),
		});

		return true;
	}

	begin(root);

	while (stack.length !== 0) {
		const frame = stack[stack.length - 1];

		if (frame.at < frame.specifiers.length) {
			const specifier = frame.specifiers[frame.at];

			// An ambient module is its declaration, whatever file there is.
			const target = ambient.has(specifier)
				? null
				: host.resolve(specifier, frame.id);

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
			}

			if (target !== null && !missing.has(target)) {
				frame.resolved.set(specifier, target);
			}

			frame.at++;
			continue;
		}

		stack.pop();
		open.delete(frame.id);
		files.set(frame.id, {
			parsed: frame.source.parsed,
			scope: frame.source.scope,
			types: infer(frame.source.parsed, frame.source.scope, {
				text: frame.source.text,
				lib: host.lib,
				imports: frame.buffers,
				globals,
			}),
			imports: frame.resolved,
		});
	}
}
