/**
 * @fileoverview Which files of a program's `globals` could name which,
 * read off their text: what `inferProgramTypes()` decides by how many
 * times each has to be inferred.
 *
 * A file of `globals` may name what any other declares, and a buffer is
 * made from the buffers it is handed, so several such files are inferred
 * in rounds. Nothing here infers anything. It reads what files write and
 * what they declare, and answers conservatively: a file is taken to name
 * another wherever a word of its text is a name the other declares.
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
	N_Identifier,
	N_TSInterfaceDeclaration,
} from "../parse/index.js";
import { libTypes } from "./lib-types.js";
import {
	declaredNamesOf,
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

		const words: string[] = text.match(WORD) ?? [];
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
	 * and the rest are in the order listed. Of two that import each
	 * other only the one listed first is here, and inferring it infers
	 * the other.
	 */
	order: number[];

	/**
	 * Where the file each imports and is imported by is listed, `-1`
	 * for a file with none.
	 */
	pair: number[];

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
 * Two that import each other cannot both go first, and need not: they
 * take one turn between them, the turn of the one listed first, in
 * which the other is inferred before it without its buffer, as any two
 * files that import each other are. That is known where the two name
 * nothing a file inferred after them declares, so that each keeps the
 * one buffer made, and where no third file of `globals` imports
 * either, which would enter the two by another file.
 * @param ids The files of `globals`, two or more.
 * @param host The host, which is asked to read each, and to resolve
 *      and read what each imports.
 * @param files The files inferred so far.
 * @returns The plan, or `null` where a file is cached, listed twice,
 *      or unreadable, a turn is not known, or three or more files of
 *      `globals` import each other in a ring.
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
	const pair: number[] = [];

	for (let i = 0; i < count; i++) {
		state.push(0);
		rank.push(-1);
		pair.push(-1);
	}

	for (let start = 0; start < count; start++) {
		const path = [start];
		const next = [0];

		if (state[start] !== 0) {
			continue;
		}

		state[start] = 1;

		while (path.length !== 0) {
			const at = path[path.length - 1];
			const leads = imported[at];

			if (next[next.length - 1] === leads.length) {
				state[at] = 2;
				rank[at] = sequence.length;
				sequence.push(at);
				path.pop();
				next.pop();
				continue;
			}

			const target = leads[next[next.length - 1]++];

			/*
			 * A file on the way here imports this one back. Two that
			 * import each other take one turn; a ring of more has no
			 * plan, and every ring of more shows here as a file that is
			 * not the one before, or as a file in two such pairs.
			 */
			if (state[target] === 1) {
				if (
					path[path.length - 2] !== target ||
					pair[at] !== -1 ||
					pair[target] !== -1
				) {
					return null;
				}

				pair[at] = target;
				pair[target] = at;
				continue;
			}

			if (state[target] === 0) {
				state[target] = 1;
				path.push(target);
				next.push(0);
			}
		}
	}

	// A third file would enter two that import each other by another way.
	for (let i = 0; i < count; i++) {
		for (let b = 0; b < imported[i].length; b++) {
			const other = pair[imported[i][b]];

			if (other !== -1 && other !== i) {
				return null;
			}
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
			const theirs = written[before[b]];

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

		written[sequence[s]] = own;
	}

	/*
	 * Two that import each other are one turn, at the place of the one
	 * that came second, which read what the first wrote.
	 */
	const turnsIn: number[] = [];

	for (let s = 0; s < count; s++) {
		const at = sequence[s];
		const other = pair[at];

		if (other === -1) {
			turnsIn.push(at);
		} else if (rank[other] < rank[at]) {
			written[other] = written[at];
			rank[other] = rank[at];
			turnsIn.push(Math.min(at, other));
		}
	}

	// Which file each names, and then through any number of others.
	const reach: boolean[][] = [];

	for (let i = 0; i < count; i++) {
		const row: boolean[] = [];

		for (let j = 0; j < count; j++) {
			row.push(
				i !== j && pair[i] !== j && couldName(written[i], declared[j]),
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

	const late: boolean[] = [];
	const named: boolean[] = [];

	for (let i = 0; i < count; i++) {
		let after = false;
		let read = false;

		for (let j = 0; j < count; j++) {
			after ||= rank[j] > rank[i] && reach[i][j];
			read ||= j !== i && j !== pair[i] && reach[j][i];
		}

		late.push(after);
		named.push(read);
	}

	for (let i = 0; i < count; i++) {
		const other = pair[i];

		if (other > i) {
			// Each of the two would be read before it is the one it keeps.
			if (late[i] || late[other]) {
				return null;
			}

			named[i] ||= named[other];
			named[other] = named[i];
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

	return { order: turnsIn, pair, late, named };
}
