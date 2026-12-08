/**
 * @fileoverview A type buffer read as another file's: by the names it
 * exports and the members its types have, with nothing but the buffer in
 * hand.
 *
 * The walk reads its own file through the parse and scope buffers. A type
 * that lives in another buffer — the standard library's, an imported
 * file's — has neither, so everything the walk asks of it goes through
 * here: "what does this name export?", "which member of this type has that
 * name?". Both answers are indexed once and kept, since one buffer serves
 * every file that reads it.
 */

import { TypesBufferReader } from "./types-buffer-reader.js";
import {
	EXF_DEPRECATED,
	EXF_GLOBAL,
	EXF_MODULE,
	EX_FLAGS,
	EX_NAME,
	TMF_INDEX_NUMBER,
	TMF_INDEX_STRING,
	TM_FLAGS,
	TM_NAME,
	TYS_CLASS,
	TYS_CONSTRUCTOR,
	TYS_INTERFACE,
	TYS_REFERENCE,
	TYPES_F_MODULE,
	TYPES_F_TYPE_EXPORTS,
	TYPES_F_TYPE_NAMES,
	TYPES_H_FLAGS,
	TY_DATA1,
	TY_MEMBER_COUNT,
	TY_MEMBER_FIRST,
	TY_NODE,
	TY_SHAPE,
	TY_SYMBOL,
} from "./types-buffer.js";

/**
 * A type buffer, indexed for reading from another file's walk.
 *
 * A script's buffer also says what each ambient module it declares
 * exports. Those are read the way a file's own exports are, each through
 * an index of its own over the same buffer: `modules`.
 */
export class ForeignTypes {
	/** The reader over the buffer. */
	readonly reader: TypesBufferReader;

	/** Exported name to the position of its export record. */
	readonly #exports = new Map<string, number>();

	/**
	 * The positions of the export records indexed here, in order: the
	 * file's own exports, or those of one ambient module it declares.
	 */
	readonly entries: readonly number[];

	/**
	 * What each ambient module the file declares exports, by the
	 * module's name. Empty for a file that declares none, and for the
	 * index of an ambient module itself.
	 */
	readonly modules: ReadonlyMap<string, ForeignTypes>;

	/**
	 * The globals the file declares, indexed as exports are: the file's
	 * own index for a script, whose exports are its globals, and for a
	 * module an index of what its `declare global` blocks declare.
	 * `null` for a module with none, and for the index of an ambient
	 * module.
	 */
	readonly globals: ForeignTypes | null;

	/**
	 * The index of the file the records are in, for the index of an
	 * ambient module; `null` for the file's own.
	 */
	readonly #whole: ForeignTypes | null;

	/** Whether any name the file exports is marked `@deprecated`. */
	readonly hasDeprecatedExports: boolean;

	/**
	 * Whether the file is a module, whose exports are what it exports; a
	 * script's are the globals it declares.
	 */
	readonly isModule: boolean;

	/**
	 * Whether the file may export a name as a type alone that its
	 * export record calls a value: `export type { C }` of a class.
	 */
	readonly exportsTypes: boolean;

	/**
	 * Whether it may for a reason other than `export type * from`,
	 * whose names are members of a namespace import all the same.
	 */
	readonly exportsTypeNames: boolean;

	/** Type ID to the member ID each of its member names has. */
	readonly #members = new Map<number, Map<string, number>>();

	/**
	 * Symbol ID to the class or interface that carries it, `undefined`
	 * until one is asked for.
	 */
	#records: Map<number, number> | undefined;

	/**
	 * The symbols two declarations each have a record for, a class and
	 * an interface of one name, `undefined` until one is asked for.
	 */
	#split: Set<number> | undefined;

	/**
	 * Type ID of a class's instances to the class's constructor,
	 * `undefined` until one is asked for.
	 */
	#constructors: Map<number, number> | undefined;

	/**
	 * Indexes a type buffer's exports.
	 * @param buffer The type buffer.
	 * @param whole The index of the whole file, to index what one
	 *      ambient module it declares exports; left out for the file's
	 *      own exports.
	 * @param first The position of the module's first record.
	 * @param end The position after its last.
	 * @throws {TypeError} When the buffer is not a type buffer this version
	 *      reads.
	 */
	constructor(
		buffer: ArrayBufferLike,
		whole: ForeignTypes | null = null,
		first = 0,
		end = 0,
	) {
		const reader =
			whole === null ? new TypesBufferReader(buffer) : whole.reader;
		const entries: number[] = [];
		const modules = new Map<string, ForeignTypes>();

		this.reader = reader;
		this.#whole = whole;
		this.isModule = (reader.words[TYPES_H_FLAGS] & TYPES_F_MODULE) !== 0;
		this.exportsTypes =
			(reader.words[TYPES_H_FLAGS] & TYPES_F_TYPE_EXPORTS) !== 0;
		this.exportsTypeNames =
			(reader.words[TYPES_H_FLAGS] & TYPES_F_TYPE_NAMES) !== 0;

		let deprecated = false;

		for (
			let i = first;
			i < (whole === null ? reader.exportCount : end);
			i++
		) {
			entries.push(i);
			this.#exports.set(reader.string(reader.exportField(i, EX_NAME)), i);
			deprecated ||=
				(reader.exportField(i, EX_FLAGS) & EXF_DEPRECATED) !== 0;
		}

		let globals: ForeignTypes | null =
			whole === null && !this.isModule ? this : null;

		// Each ambient module: the records from its name to the next one.
		if (whole === null) {
			const count = reader.exportCount + reader.ambientCount;
			let at = reader.exportCount;

			while (at < count) {
				let next = at + 1;

				while (
					next < count &&
					(reader.exportField(next, EX_FLAGS) &
						(EXF_MODULE | EXF_GLOBAL)) ===
						0
				) {
					next++;
				}

				if ((reader.exportField(at, EX_FLAGS) & EXF_GLOBAL) !== 0) {
					globals = new ForeignTypes(buffer, this, at + 1, next);
				}

				if ((reader.exportField(at, EX_FLAGS) & EXF_MODULE) !== 0) {
					modules.set(
						reader.string(reader.exportField(at, EX_NAME)),
						new ForeignTypes(buffer, this, at + 1, next),
					);
				}

				at = next;
			}
		}

		this.entries = entries;
		this.modules = modules;
		this.globals = globals;
		this.hasDeprecatedExports = deprecated;
	}

	/**
	 * Whether the file marks a name it exports `@deprecated`.
	 * @param name The name the file exports it under.
	 * @returns `true` when it exports the name and every declaration of
	 *      it is deprecated.
	 */
	isDeprecatedExport(name: string): boolean {
		const entry = this.hasDeprecatedExports ? this.exportOf(name) : -1;

		return (
			entry !== -1 &&
			(this.reader.exportField(entry, EX_FLAGS) & EXF_DEPRECATED) !== 0
		);
	}

	/**
	 * The export record of a name.
	 * @param name The name the file exports it under.
	 * @returns The record's position, `-1` when the file exports no such
	 *      name.
	 */
	exportOf(name: string): number {
		return this.#exports.get(name) ?? -1;
	}

	/**
	 * The class or interface a symbol names. A reference names its type by
	 * a scope symbol wherever there is one; this is the way to the record
	 * for a name that has none, which is a type the file copied from
	 * another to export it again.
	 * @param symbol The symbol's ID.
	 * @returns The type ID of the first class or interface that carries
	 *      the symbol, `-1` when none does.
	 */
	recordOf(symbol: number): number {
		if (this.#whole !== null) {
			return this.#whole.recordOf(symbol);
		}

		let records = this.#records;

		if (records === undefined) {
			const reader = this.reader;

			records = new Map();

			for (let type = 0; type < reader.typeCount; type++) {
				const shape = reader.typeField(type, TY_SHAPE);
				const named = reader.typeField(type, TY_SYMBOL);

				if (
					named !== 0 &&
					(shape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
					(shape & TYS_REFERENCE) === 0 &&
					!records.has(named - 1)
				) {
					records.set(named - 1, type);
				}
			}

			this.#records = records;
		}

		return records.get(symbol) ?? -1;
	}

	/**
	 * Whether a class or an interface is one of two declarations that
	 * make one type, each with a record of its own: a class and an
	 * interface of one name. Neither record holds the other's members.
	 * @param type The class's or interface's type ID.
	 * @returns `true` when another declaration's record carries its
	 *      symbol.
	 */
	isSplit(type: number): boolean {
		if (this.#whole !== null) {
			return this.#whole.isSplit(type);
		}

		const reader = this.reader;
		let split = this.#split;

		if (split === undefined) {
			const nodes = new Map<number, number>();

			split = new Set();

			for (let at = 0; at < reader.typeCount; at++) {
				const shape = reader.typeField(at, TY_SHAPE);
				const named = reader.typeField(at, TY_SYMBOL);
				const node = reader.typeField(at, TY_NODE);

				// A copy made for type arguments is of the same declaration.
				if (
					named === 0 ||
					node === 0 ||
					(shape & (TYS_CLASS | TYS_INTERFACE)) === 0 ||
					(shape & TYS_REFERENCE) !== 0
				) {
					continue;
				}

				const first = nodes.get(named);

				if (first === undefined) {
					nodes.set(named, node);
				} else if (first !== node) {
					split.add(named);
				}
			}

			this.#split = split;
		}

		return split.has(reader.typeField(type, TY_SYMBOL));
	}

	/**
	 * The constructor of a class: what the class is as a value, which
	 * holds its static members.
	 * @param instance The type ID of the class's instances.
	 * @returns The constructor's type ID, `-1` when the type is no class
	 *      the buffer declares.
	 */
	constructorOf(instance: number): number {
		if (this.#whole !== null) {
			return this.#whole.constructorOf(instance);
		}

		let constructors = this.#constructors;

		if (constructors === undefined) {
			const reader = this.reader;

			constructors = new Map();

			for (let type = 0; type < reader.typeCount; type++) {
				const made = reader.typeField(type, TY_DATA1);

				if (
					(reader.typeField(type, TY_SHAPE) & TYS_CONSTRUCTOR) !==
						0 &&
					reader.typeField(type, TY_SYMBOL) !== 0 &&
					!constructors.has(made)
				) {
					constructors.set(made, type);
				}
			}

			this.#constructors = constructors;
		}

		return constructors.get(instance) ?? -1;
	}

	/**
	 * The records of the other declarations that make one type with a
	 * class or an interface: the interface of a class's name, or the
	 * class of an interface's.
	 * @param type The class's or interface's type ID.
	 * @returns The type ID of each other declaration's record, in the
	 *      order the buffer lists them; none for a type that is not
	 *      split.
	 */
	halvesOf(type: number): number[] {
		if (this.#whole !== null) {
			return this.#whole.halvesOf(type);
		}

		const reader = this.reader;
		const symbol = reader.typeField(type, TY_SYMBOL);
		const nodes = new Set([reader.typeField(type, TY_NODE)]);
		const halves: number[] = [];

		for (let at = 0; symbol !== 0 && at < reader.typeCount; at++) {
			const shape = reader.typeField(at, TY_SHAPE);
			const node = reader.typeField(at, TY_NODE);

			// A copy made for type arguments is of the same declaration.
			if (
				reader.typeField(at, TY_SYMBOL) === symbol &&
				node !== 0 &&
				(shape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
				(shape & TYS_REFERENCE) === 0 &&
				!nodes.has(node)
			) {
				nodes.add(node);
				halves.push(at);
			}
		}

		return halves;
	}

	/**
	 * The member of a type that has a name, among the type's own members.
	 * @param type The type's ID.
	 * @param name The member's name.
	 * @returns The member's ID, `-1` when the type's own run has no member
	 *      of that name. An index signature has no name and is never it.
	 */
	memberOf(type: number, name: string): number {
		if (this.#whole !== null) {
			return this.#whole.memberOf(type, name);
		}

		let names = this.#members.get(type);

		if (names === undefined) {
			const reader = this.reader;
			const first = reader.typeField(type, TY_MEMBER_FIRST);
			const count = reader.typeField(type, TY_MEMBER_COUNT);

			names = new Map();

			for (let i = 0; i < count; i++) {
				if (
					(reader.memberField(first + i, TM_FLAGS) &
						(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !==
					0
				) {
					continue;
				}

				const key = reader.string(
					reader.memberField(first + i, TM_NAME),
				);

				// The first member of a name is the one a read finds.
				if (!names.has(key)) {
					names.set(key, first + i);
				}
			}

			this.#members.set(type, names);
		}

		return names.get(name) ?? -1;
	}
}
