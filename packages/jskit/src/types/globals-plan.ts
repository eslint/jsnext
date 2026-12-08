/**
 * @fileoverview Which files of a program's `globals` could name which,
 * read off their text: what `inferProgramTypes()` decides by how many
 * times each has to be inferred.
 *
 * A file of `globals` may name what any other declares, and a buffer is
 * made from the buffers it is handed, so several such files are inferred
 * in rounds. Nothing here infers anything. It reads what files write and
 * what they declare, and answers conservatively: a file is taken to name
 * another wherever a word of its code is a name the other declares — a
 * name, or a word of a string or a template, which may be a key. A
 * comment names nothing, and is not read.
 *
 * But for the name an interface is declared with. Declaring one reads
 * nothing: the buffer of `interface I { a: 1 }` is the same whatever
 * another file's `interface I` holds, since the two are joined by
 * whoever reads `I`. So two files that add to one interface name
 * nothing of each other's by that, unless one writes the name again or
 * writes `this`, which inside the interface means the whole of it.
 */

import {
	AstReader,
	NODE_A,
	NODE_B,
	N_Identifier,
	N_JSXIdentifier,
	N_Literal,
	N_TemplateElement,
	N_ThisExpression,
	N_TSInterfaceDeclaration,
	N_TSThisType,
} from "../parse/index.js";
import { libTypes } from "./lib-types.js";
import {
	declaredNamesOf,
	globalNamesOf,
	moduleSpecifiersOf,
	neededModuleSpecifiersOf,
} from "./program.js";
import type {
	DeclaredNames,
	ProgramFile,
	ProgramHost,
	ProgramSource,
} from "./program.js";
import { isWellKnownLibType } from "./well-known.js";

/** A run of characters that could be an identifier. */
export const WORD = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu;

/** A name that is one identifier and nothing else. */
export const IDENTIFIER = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

/** What the files inferred in one turn of the first round write. */
export interface Written {
	/** Every run of characters in them that could be an identifier. */
	words: Set<string>;

	/** The text of each. */
	texts: string[];

	/** The module specifiers they write. */
	specifiers: Set<string>;

	/**
	 * Whether an identifier could be written in a way the text does not
	 * show: with an escape, or in a file whose text is out of reach.
	 */
	opaque: boolean;

	/** Whether a string could be: any of them writes a backslash. */
	escaped: boolean;
}

/**
 * Reads what a list of files write, to say which names they could mean.
 * @param files The files, with their parse buffers.
 * @returns The words, the text, and the specifiers.
 */
/**
 * How many times each name is the name an interface is declared with,
 * in one file: `interface Name`, wherever it is written.
 * @param reader The file's parse buffer.
 * @returns Each such name, to the number of declarations.
 */
function interfaceNamesOf(reader: AstReader): Map<string, number> {
	const names = new Map<string, number>();

	for (let node = 1; node < reader.nodeCount; node++) {
		if (reader.kind(node) !== N_TSInterfaceDeclaration) {
			continue;
		}

		const id = reader.field(node, NODE_A);

		if (reader.kind(id) === N_Identifier) {
			const name = reader.source.slice(reader.start(id), reader.end(id));

			names.set(name, (names.get(name) ?? 0) + 1);
		}
	}

	return names;
}

/**
 * Every run of characters in a file's code that could be an identifier:
 * each name it writes, `this`, and the words of its strings and
 * templates, once for each time it is written. What a comment says is
 * no part of it.
 * @param reader The file's parse buffer.
 * @param text The file's text.
 * @returns The words, in no order.
 */
export function wordsOf(reader: AstReader, text: string): string[] {
	const words: string[] = [];

	for (let node = 1; node < reader.nodeCount; node++) {
		let end: number;

		switch (reader.kind(node)) {
			case N_Identifier: {
				// A parameter's name ends where its type begins.
				const annotation = reader.field(node, NODE_B);

				end =
					annotation === 0
						? reader.end(node)
						: reader.start(annotation);
				break;
			}

			case N_JSXIdentifier:
			case N_Literal:
			case N_TemplateElement:
			case N_ThisExpression:
			case N_TSThisType:
				end = reader.end(node);
				break;

			default:
				continue;
		}

		const found = text.slice(reader.start(node), end).match(WORD);

		for (let i = 0; found !== null && i < found.length; i++) {
			words.push(found[i]);
		}
	}

	return words;
}

export function writtenIn(
	files: Iterable<{ parsed: ArrayBufferLike }>,
): Written {
	const written: Written = {
		words: new Set(),
		texts: [],
		specifiers: new Set(),
		opaque: false,
		escaped: false,
	};

	for (const file of files) {
		let text: string;
		let reader: AstReader;

		try {
			reader = new AstReader(file.parsed);
			text = reader.source;
		} catch {
			written.opaque = true;
			written.escaped = true;
			continue;
		}

		// An escape spells a name the text does not.
		written.opaque ||= text.includes("\\u");
		written.escaped ||= text.includes("\\");
		written.texts.push(text);

		const words = wordsOf(reader, text);
		const declaring = interfaceNamesOf(reader);

		/*
		 * A name written only where an interface is declared with it
		 * is no use of it. `this` could be one that names nothing.
		 */
		if (declaring.size === 0 || words.includes("this")) {
			for (let i = 0; i < words.length; i++) {
				written.words.add(words[i]);
			}
		} else {
			for (let i = 0; i < words.length; i++) {
				const left = declaring.get(words[i]);

				if (left === undefined || left === 0) {
					written.words.add(words[i]);
				} else {
					declaring.set(words[i], left - 1);
				}
			}
		}

		for (const specifier of moduleSpecifiersOf(file.parsed)) {
			written.specifiers.add(specifier);
		}
	}

	return written;
}

/**
 * Whether what some files write could name what another declares.
 * @param written What the files write.
 * @param declared What the other declares.
 * @returns `true` unless nothing written could mean any of it.
 */
export function couldName(written: Written, declared: DeclaredNames): boolean {
	const library = libTypes();

	if (declared.unknown) {
		return true;
	}

	for (let i = 0; i < declared.names.length; i++) {
		const name = declared.names[i];

		// A name of the library's is read by every file that reads that.
		if (
			library.exportOf(name) !== -1 ||
			isWellKnownLibType(name) ||
			!IDENTIFIER.test(name) ||
			written.opaque ||
			written.words.has(name)
		) {
			return true;
		}
	}

	for (let i = 0; i < declared.modules.length; i++) {
		const name = declared.modules[i];

		// A pattern fits specifiers it is no part of.
		if (
			name.includes("*") ||
			written.escaped ||
			written.texts.some(text => text.includes(name))
		) {
			return true;
		}
	}

	return false;
}

/**
 * Adds what some files write to what others do.
 * @param own What the others write, which is added to.
 * @param theirs What the files write.
 * @returns Nothing.
 */
function addWritten(own: Written, theirs: Written): void {
	for (const word of theirs.words) {
		own.words.add(word);
	}

	for (const specifier of theirs.specifiers) {
		own.specifiers.add(specifier);
	}

	own.texts.push(...theirs.texts);
	own.opaque ||= theirs.opaque;
	own.escaped ||= theirs.escaped;
}

/**
 * The buffers made so far, in the order their files are listed.
 * @param drafts Each file's buffer, `null` for one not made.
 * @param skip The index of a file to leave out, or `-1`.
 * @returns The buffers there are.
 */
export function kept(
	drafts: readonly (ArrayBuffer | null)[],
	skip: number,
): ArrayBuffer[] {
	const buffers: ArrayBuffer[] = [];

	for (let i = 0; i < drafts.length; i++) {
		const draft = drafts[i];

		if (i !== skip && draft !== null) {
			buffers.push(draft);
		}
	}

	return buffers;
}

/** Which files of `globals` a second inference is for. */
export interface GlobalsPlan {
	/**
	 * Where each file to infer is listed, in the order to infer them
	 * in: a file of `globals` that another imports comes before it,
	 * and the rest are in the order listed. Of those that import each
	 * other in a ring only the one listed first is here, and inferring
	 * it infers the others.
	 */
	order: number[];

	/**
	 * Where the first listed file of the ring each is in is listed,
	 * `-1` for a file in none. Two that import each other are a ring.
	 */
	ring: number[];

	/** Whether each could name what a file inferred after it declares. */
	late: boolean[];

	/** Whether any other could name what each declares. */
	named: boolean[];
}

/**
 * The files a file of `globals` is inferred with: itself, and every
 * file its imports lead to, which are inferred ahead of it in its turn.
 * They are found as `inferFile()` finds them, by the specifiers a name
 * needs, each resolved by the host.
 * @param root The file of `globals`.
 * @param source Its buffers.
 * @param host The host, which is asked to resolve and to read.
 * @param files The files inferred so far.
 * @param order Every file of `globals`, to where it is listed.
 * @param before Where to list each file of `globals` that an import
 *      leads to. Its turn comes first and has made its buffer by then,
 *      so it is no part of this one.
 * @returns The buffers of each, the file's own first, or `null` where
 *      an import leads to a file already inferred, whose buffer was
 *      made with globals not known here.
 */
function turnOf<Id>(
	root: Id,
	source: ProgramSource,
	host: ProgramHost<Id>,
	files: ReadonlyMap<Id, ProgramFile<Id>>,
	order: ReadonlyMap<Id, number>,
	before: number[],
): ProgramSource[] | null {
	const turn = [source];
	const seen = new Set<Id>([root]);
	const ids = [root];

	for (let at = 0; at < turn.length; at++) {
		const specifiers = neededModuleSpecifiersOf(
			turn[at].parsed,
			turn[at].scope,
			turn[at].text,
		);

		for (let i = 0; i < specifiers.length; i++) {
			const target = host.resolve(specifiers[i], ids[at]);

			if (target === null || seen.has(target)) {
				continue;
			}

			const listed = order.get(target);

			if (listed !== undefined) {
				seen.add(target);
				before.push(listed);
				continue;
			}

			if (files.has(target)) {
				return null;
			}

			seen.add(target);

			const read = host.read(target);

			// A file that cannot be read is inferred by nothing.
			if (read !== null) {
				turn.push(read);
				ids.push(target);
			}
		}
	}

	return turn;
}

/**
 * Whether the one turn a ring takes makes the buffers two rounds would.
 *
 * In the turn, each file is given the globals of the ring's files made
 * before it, but for the first listed, which is made last. A round gives
 * every file of the turn the first round's buffer of each of those,
 * which was made without any of them. The two agree where no file
 * could name what one of them gives as globals but one made after it,
 * and where that one was made before any file named any of them: then
 * it is made as the first round made it, and no file reads another's
 * before it is made, or reads one the turn made differently. A file's
 * own are another matter:
 * a round gives it its own first buffer too, and the turn does not, so
 * none of them may write a name it gives but to declare it.
 *
 * The files are followed as `inferFile()` follows them, since the order
 * they are made in is what decides it.
 * @param first Where the ring's first listed file is listed.
 * @param ids The files of `globals`.
 * @param host The host, which is asked to resolve and to read.
 * @param order Every file of `globals`, to where it is listed.
 * @param ring The ring each file of `globals` is in.
 * @returns `null` unless the turn is known to make the same buffers
 *      in the end. Then, where each file of the ring is listed that
 *      reads another's globals in the turn: the first buffer a round
 *      makes of it is made without those, so it is another buffer, and
 *      the plan holds only where no file outside the ring reads it.
 */
function ringStands<Id>(
	first: number,
	ids: readonly Id[],
	host: ProgramHost<Id>,
	order: ReadonlyMap<Id, number>,
	ring: readonly number[],
): number[] | null {
	const made: { listed: number; source: ProgramSource }[] = [];
	const stack: {
		id: Id;
		listed: number;
		source: ProgramSource;
		specifiers: string[];
		at: number;
	}[] = [];
	const seen = new Set<Id>();

	/**
	 * Starts on a file, unless it was made before this turn.
	 * @param id The file.
	 * @returns `true` when the file is now the one being followed.
	 */
	function begin(id: Id): boolean {
		const listed = order.get(id) ?? -1;

		if (seen.has(id) || (listed !== -1 && ring[listed] !== first)) {
			return false;
		}

		seen.add(id);

		const source = host.read(id);

		if (source === null) {
			return false;
		}

		stack.push({
			id,
			listed,
			source,
			specifiers: neededModuleSpecifiersOf(
				source.parsed,
				source.scope,
				source.text,
			),
			at: 0,
		});

		return true;
	}

	begin(ids[first]);

	while (stack.length !== 0) {
		const frame = stack[stack.length - 1];

		if (frame.at < frame.specifiers.length) {
			const target = host.resolve(frame.specifiers[frame.at++], frame.id);

			if (target !== null) {
				begin(target);
			}

			continue;
		}

		stack.pop();
		made.push({ listed: frame.listed, source: frame.source });
	}

	// What each of the ring but the first listed gives as globals.
	const given = new Map<number, DeclaredNames>();
	const none = writtenIn([]);

	for (let at = 0; at < made.length; at++) {
		const { listed, source } = made[at];

		if (listed === -1 || listed === first) {
			continue;
		}

		const names = globalNamesOf(source.parsed);
		let reader: AstReader;
		let text: string;

		try {
			reader = new AstReader(source.parsed);
			text = reader.source;
		} catch {
			return null;
		}

		if (names === null || text.includes("\\u")) {
			return null;
		}

		const theirs = {
			names: Array.from(names.keys()),
			modules: [],
			unknown: false,
		};

		// A name of the library's is read by every file that reads that.
		if (couldName(none, theirs)) {
			return null;
		}

		// Written more times than it is declared, or as `this`.
		const words = wordsOf(reader, text);

		for (let i = 0; i < words.length; i++) {
			const left = names.get(words[i]);

			if (left === 0 || (words[i] === "this" && names.size !== 0)) {
				return null;
			}

			if (left !== undefined) {
				names.set(words[i], left - 1);
			}
		}

		given.set(listed, theirs);
	}

	/*
	 * The files of the ring made before any file names what the ring
	 * gives: each is made as the first round made it, so the buffer the
	 * turn gives a later file is the one a round would. One made after
	 * that is given other buffers than a round gives it, and makes
	 * another, so no file may name what it gives, the first listed
	 * included.
	 */
	const settled = new Set<number>();
	const readers: number[] = [];
	let untouched = true;

	for (let at = 0; at < made.length; at++) {
		const written = writtenIn([made[at].source]);
		let names = false;

		for (const [listed, theirs] of given) {
			if (listed !== made[at].listed && couldName(written, theirs)) {
				if (!settled.has(listed)) {
					return null;
				}

				names = true;
			}
		}

		if (names) {
			untouched = false;

			if (made[at].listed !== -1) {
				readers.push(made[at].listed);
			}
		} else if (untouched && given.has(made[at].listed)) {
			settled.add(made[at].listed);
		}
	}

	return readers;
}

/**
 * Says, before any file of `globals` is inferred, which of them could
 * name which, so that each is inferred as few times as that allows.
 *
 * A file's turn is the file and every file its imports lead to, and
 * what it could name is in the text of those. A file names another
 * where a word of its turn is a name the other declares, and what it
 * names names things in turn, since a buffer brings in what its own
 * declarations refer to.
 *
 * It answers only where each turn is known before anything is
 * inferred. An import that leads to a file already inferred is not,
 * nor is any import where a file of `globals` declares a module,
 * `declare module "name"`, which stands in for the file a specifier
 * would mean once its buffer is made.
 *
 * An import that leads to another file of `globals` is known where
 * that file is inferred once: its turn is taken first, wherever the
 * file is listed, so its buffer is made by then and is the one it
 * keeps, and the importing turn reads it as it reads any file's, and
 * names what that file's turn names. Inferred again, the import would
 * read a buffer that is not the last.
 *
 * Files that import each other in a ring cannot all go first, and
 * need not: they take one turn between them, the turn of the one listed
 * first, in which the others are inferred before it, the one that
 * imports it first of all and without its buffer, as any files that
 * import each other are. That is known where the ring names nothing a
 * file inferred after it declares, so that each keeps the one buffer
 * made. A ring is every file that leads back to another of it, however
 * many of the ring each imports: the order they are inferred in is the
 * order the imports are followed in, which is a round's too. A file of `globals`
 * outside the ring may import one of them where it is listed after the
 * ring's first: the ring's turn comes before its own, and it reads the
 * buffers that turn made as it reads any file's. Listed before, its own
 * turn would be the one to make the ring, entering it by another file. And the files of the turn are made with different
 * globals than a round would give them, those of the ring's files made
 * before each, so the turn is taken only where that is known to make no
 * difference: `ringStands()`.
 * @param ids The files of `globals`, two or more.
 * @param host The host, which is asked to read each, and to resolve
 *      and read what each imports.
 * @param files The files inferred so far.
 * @returns The plan, or `null` where a file is cached, listed twice,
 *      or unreadable, a turn is not known, a ring of files of
 *      `globals` imports another ring's file, a ring's one turn
 *      could make other buffers than two rounds, or a file reads a
 *      buffer the first round makes otherwise than the turn does.
 */
export function planGlobals<Id>(
	ids: readonly Id[],
	host: ProgramHost<Id>,
	files: ReadonlyMap<Id, ProgramFile<Id>>,
): GlobalsPlan | null {
	const turns: ProgramSource[][] = [];
	const written: Written[] = [];
	const declared: DeclaredNames[] = [];
	const order = new Map<Id, number>();
	const imported: number[][] = [];
	let modules = false;
	let imports = false;

	for (let i = 0; i < ids.length; i++) {
		order.set(ids[i], i);
	}

	if (order.size !== ids.length) {
		return null;
	}

	for (let i = 0; i < ids.length; i++) {
		const source = files.has(ids[i]) ? null : host.read(ids[i]);

		if (source === null) {
			return null;
		}

		const names = declaredNamesOf(source.parsed);

		modules ||= names.modules.length !== 0;
		imports ||= moduleSpecifiersOf(source.parsed, source.text).length !== 0;

		// A module one of them declares may be what another imports.
		if (modules && imports) {
			return null;
		}

		const before: number[] = [];
		const turn = turnOf(ids[i], source, host, files, order, before);

		if (turn === null) {
			return null;
		}

		turns.push(turn);
		declared.push(names);
		imported.push(before);
	}

	const count = ids.length;

	// A file another imports first, and the rest as they are listed.
	const sequence: number[] = [];
	const rank: number[] = [];
	const state: number[] = [];
	const ring: number[] = [];

	// When the search came to each, and the earliest it leads back to.
	const came: number[] = [];
	const back: number[] = [];

	// The files come to whose ring is not yet closed.
	const open: number[] = [];
	let visits = 0;

	for (let i = 0; i < count; i++) {
		state.push(0);
		rank.push(-1);
		ring.push(-1);
		came.push(-1);
		back.push(-1);
	}

	for (let start = 0; start < count; start++) {
		const path = [start];
		const next = [0];

		if (state[start] !== 0) {
			continue;
		}

		state[start] = 1;
		came[start] = back[start] = visits++;
		open.push(start);

		while (path.length !== 0) {
			const at = path[path.length - 1];
			const leads = imported[at];

			if (next[next.length - 1] === leads.length) {
				rank[at] = sequence.length;
				sequence.push(at);
				path.pop();
				next.pop();

				if (path.length !== 0) {
					const from = path[path.length - 1];

					back[from] = Math.min(back[from], back[at]);
				}

				/*
				 * Nothing from here leads back past it: the files come to
				 * since, that lead back here, are a ring with it, and take
				 * one turn. A file two rings share makes them one.
				 */
				if (back[at] === came[at]) {
					const alone = open[open.length - 1] === at;

					for (;;) {
						const member = open.pop()!;

						state[member] = 2;

						if (!alone) {
							ring[member] = at;
						}

						if (member === at) {
							break;
						}
					}
				}

				continue;
			}

			const target = leads[next[next.length - 1]++];

			if (state[target] === 0) {
				state[target] = 1;
				came[target] = back[target] = visits++;
				open.push(target);
				path.push(target);
				next.push(0);
			} else if (state[target] === 1) {
				// A file on the way here, or of a ring still open.
				back[at] = Math.min(back[at], came[target]);
			}
		}
	}

	/*
	 * A file outside a ring would enter it by another way. The ring is
	 * entered at the file listed first, which the search came to first.
	 */
	for (let i = 0; i < count; i++) {
		for (let b = 0; b < imported[i].length; b++) {
			const theirs = ring[imported[i][b]];

			/*
			 * A file of no ring reads a ring's file as it reads any made
			 * before it, where it is listed after the ring's first: listed
			 * before, its own turn would be the one to make the ring.
			 */
			if (theirs !== -1 && ring[i] === -1) {
				if (theirs > i) {
					return null;
				}
			} else if (theirs !== -1 && theirs !== ring[i]) {
				return null;
			}
		}

		if (ring[i] !== -1 && ring[i] > i) {
			return null;
		}
	}

	for (let i = 0; i < count; i++) {
		written.push(writtenIn([]));
	}

	for (let s = 0; s < count; s++) {
		const own = writtenIn(turns[sequence[s]]);
		const before = imported[sequence[s]];

		// What an imported file of `globals` names, this one may through it.
		for (let b = 0; b < before.length; b++) {
			const theirs = ring[before[b]];

			addWritten(own, written[before[b]]);

			// And what any of its ring names, which are made in one turn.
			for (let j = 0; theirs !== -1 && j < count; j++) {
				if (ring[j] === theirs && ring[sequence[s]] !== theirs) {
					addWritten(own, written[j]);
				}
			}
		}

		written[sequence[s]] = own;
	}

	// The files of a ring that read another's globals in its turn.
	const readers: number[] = [];

	for (let i = 0; i < count; i++) {
		const theirs =
			ring[i] === i ? ringStands(i, ids, host, order, ring) : [];

		if (theirs === null) {
			return null;
		}

		for (let r = 0; r < theirs.length; r++) {
			readers.push(theirs[r]);
		}
	}

	/*
	 * A ring is one turn, at the place of the file listed first, which
	 * came last of it and read what the rest wrote.
	 */
	const turnsIn: number[] = [];

	for (let s = 0; s < count; s++) {
		const at = sequence[s];

		if (ring[at] === -1) {
			turnsIn.push(at);
		} else if (ring[at] === at) {
			for (let j = 0; j < count; j++) {
				if (ring[j] === at) {
					written[j] = written[at];
					rank[j] = rank[at];
				}
			}

			turnsIn.push(at);
		}
	}

	// Which file each names, and then through any number of others.
	const reach: boolean[][] = [];

	for (let i = 0; i < count; i++) {
		const row: boolean[] = [];

		for (let j = 0; j < count; j++) {
			row.push(
				i !== j &&
					(ring[i] === -1 || ring[i] !== ring[j]) &&
					couldName(written[i], declared[j]),
			);
		}

		reach.push(row);
	}

	for (let k = 0; k < count; k++) {
		for (let i = 0; i < count; i++) {
			for (let j = 0; reach[i][k] && j < count; j++) {
				reach[i][j] ||= reach[k][j];
			}
		}
	}

	// A round's first buffer of each of those is another, read by no file.
	for (let r = 0; r < readers.length; r++) {
		for (let j = 0; j < count; j++) {
			if (ring[j] !== ring[readers[r]] && reach[j][readers[r]]) {
				return null;
			}
		}
	}

	const late: boolean[] = [];
	const named: boolean[] = [];

	for (let i = 0; i < count; i++) {
		let after = false;
		let read = false;

		for (let j = 0; j < count; j++) {
			after ||= rank[j] > rank[i] && reach[i][j];
			read ||=
				j !== i &&
				(ring[i] === -1 || ring[i] !== ring[j]) &&
				reach[j][i];
		}

		late.push(after);
		named.push(read);
	}

	for (let i = 0; i < count; i++) {
		const first = ring[i];

		if (first !== -1) {
			// Each of a ring would be read before it is the one it keeps.
			if (late[i]) {
				return null;
			}

			named[first] ||= named[i];
		}
	}

	for (let i = 0; i < count; i++) {
		if (ring[i] !== -1) {
			named[i] = named[ring[i]];
		}
	}

	/*
	 * A ring's turn makes each file of the ring at the place of the one
	 * listed first. A file listed between them is given the globals of
	 * one listed after it, which the first round does not give it, and
	 * that matters where the first buffer made of it is read: where the
	 * file is named by another, or another file of `globals` imports it.
	 */
	const read: boolean[] = [];

	// Where a round would make each: in the turn of the first that imports it.
	const place: number[] = [];

	for (let i = 0; i < count; i++) {
		read.push(named[i]);
		place.push(i);
	}

	for (let s = count - 1; s >= 0; s--) {
		const i = sequence[s];

		for (let b = 0; b < imported[i].length; b++) {
			const target = imported[i][b];

			read[target] = true;
			place[target] = Math.min(place[target], place[i]);
		}
	}

	for (let i = 0; i < count; i++) {
		for (
			let j = place[i] + 1;
			read[i] && ring[i] === -1 && j < count;
			j++
		) {
			if (ring[j] !== -1 && rank[j] < rank[i] && reach[i][j]) {
				return null;
			}
		}
	}

	// An imported file of `globals` has to keep the buffer that was read.
	for (let i = 0; i < count; i++) {
		for (let b = 0; b < imported[i].length; b++) {
			if (late[imported[i][b]]) {
				return null;
			}
		}
	}

	return { order: turnsIn, ring, late, named };
}
