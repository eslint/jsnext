/**
 * @fileoverview The types a query makes, read as though the buffer held them.
 *
 * A type buffer is finished when `inferTypes()` returns it, and some answers
 * are types the program never wrote: `string | number` for what is left of
 * `string | number | null` without the `null`. `Types` reads the buffer
 * through this class, which keeps such types beside it. One made here has an
 * ID past the last the buffer holds, and its record and its list of
 * constituents are laid out as the buffer's own are, so every query reads it
 * as it reads any other type.
 *
 * A type another buffer holds is read the same way. `mount()` copies that
 * buffer's records in beside this one's, each ID in them moved past this
 * buffer's own, so that a type of the other buffer has an ID here and
 * answers every query. That is how a primitive's members are read:
 * `boxed-types.ts` has them in a buffer of their own. It is how a member
 * of a class or an interface of the standard library is read too, from
 * the library's own buffer.
 *
 * Nothing here writes to the buffer. A made type's ID means something to the
 * one `Types` instance that made it, and to nothing else that reads the
 * buffer.
 */

import { TypesBufferReader } from "./types-buffer-reader.js";
import {
	MEMBER_WORDS,
	SY_NAME,
	SY_ORIGIN,
	SY_SPECIFIER,
	TM_FLAGS,
	TMF_INDEX_KEYED,
	TMF_OPTIONAL,
	TM_NAME,
	TM_NODE,
	TM_TYPE,
	TYF_BIGINT_LITERAL,
	TYF_ENUM_LITERAL,
	TYF_INTERSECTION,
	TYF_NUMBER_LITERAL,
	TYF_OBJECT,
	TYF_STRING_LITERAL,
	TYF_TEMPLATE_LITERAL,
	TYF_TYPE_PARAMETER,
	TYF_UNION,
	TYF_UNKNOWN,
	TYPES_H_STRING_COUNT,
	TYPE_INTRINSIC_COUNT,
	TYPE_UNDEFINED,
	TYPE_SYMBOL_WORDS,
	TYPE_WORDS,
	TYO_LIB,
	TYS_DEFERRED,
	TYS_FUNCTION,
	TYS_OVERLOADED,
	TYS_PREDICATE,
	TYS_REFERENCE,
	TYS_TUPLE,
	TY_DATA0,
	TY_DATA1,
	TY_FLAGS,
	TY_MEMBER_COUNT,
	TY_MEMBER_FIRST,
	TY_NODE,
	TY_SHAPE,
	TY_SYMBOL,
} from "./types-buffer.js";

/**
 * Where the IDs of the strings and symbols made here start: past any a
 * buffer or a mounted buffer has.
 */
const MADE_BASE = 0x40000000;

/**
 * Reads a type buffer and the types made beside it.
 */
export class TypesOverlay extends TypesBufferReader {
	/** The made types' records, `TYPE_WORDS` words each. */
	readonly #records: number[] = [];

	/** The made lists: a count, then the items. */
	readonly #pool: number[] = [];

	/** The made unions by their constituents, so that one list is one type. */
	readonly #unions = new Map<string, number>();

	/** The copies made of a record, by what each was made of. */
	readonly #derived = new Map<string, number>();

	/** The mounted members' records, `MEMBER_WORDS` words each. */
	readonly #members: number[] = [];

	/** The mounted symbols' records, `TYPE_SYMBOL_WORDS` words each. */
	readonly #symbols: number[] = [];

	/** Mounted or made function to the pool handle of its parameters' markers. */
	readonly #markers = new Map<number, number>();

	/** Mounted type to the pool handle of what its member run leaves out. */
	readonly #extras = new Map<number, number>();

	/** Mounted overloaded function to the pool handle of its call order. */
	readonly #orders = new Map<number, number>();

	/** Mounted type to the pool handle of its type parameters. */
	readonly #parameters = new Map<number, number>();

	/** Mounted type to the function it is called through. */
	readonly #calls = new Map<number, number>();

	/** Mounted type to the function `new` goes through. */
	readonly #constructs = new Map<number, number>();

	/** The names of the made symbols: a made string's ID is its index. */
	readonly #madeStrings: string[] = [];

	/** The made symbols' records, `TYPE_SYMBOL_WORDS` words each. */
	readonly #madeSymbols: number[] = [];

	/** The made references to types of the standard library, by name. */
	readonly #libReferences = new Map<string, number>();

	/** The made number literal types, by the text of the number. */
	readonly #numberLiterals = new Map<string, number>();

	/** The made string literal types, by the text of the string. */
	readonly #stringLiterals = new Map<string, number>();

	/** The mounted buffers, whose strings are read where they are. */
	readonly #mounted: TypesBufferReader[] = [];

	/**
	 * The ID here of each mounted buffer's first string, and at the end
	 * the ID the next mounted buffer's first string would have.
	 */
	readonly #stringBases: number[];

	/**
	 * Creates a reader over one buffer, with nothing made beside it yet.
	 * @param buffer The type buffer.
	 * @throws {TypeError} When the buffer is not a type buffer this version
	 *      reads.
	 */
	constructor(buffer: ArrayBufferLike) {
		super(buffer);
		this.#stringBases = [this.words[TYPES_H_STRING_COUNT]];
	}

	/**
	 * Reads one field of a type record, the buffer's or a made one.
	 * @param type The type's ID.
	 * @param field The `TY_*` field index.
	 * @returns The word.
	 */
	override typeField(type: number, field: number): number {
		return type < this.typeCount
			? super.typeField(type, field)
			: this.#records[(type - this.typeCount) * TYPE_WORDS + field];
	}

	/**
	 * How many items a pooled list holds, the buffer's or a made one.
	 * @param handle The pool handle.
	 * @returns The item count, `0` for the empty list.
	 */
	override listCount(handle: number): number {
		return handle < this.words.length
			? super.listCount(handle)
			: this.#pool[handle - this.words.length];
	}

	/**
	 * One item of a pooled list, the buffer's or a made one.
	 * @param handle The pool handle.
	 * @param index The item's position.
	 * @returns The item.
	 */
	override listItem(handle: number, index: number): number {
		return handle < this.words.length
			? super.listItem(handle, index)
			: this.#pool[handle - this.words.length + 1 + index];
	}

	/**
	 * Reads one field of a member record, the buffer's or a mounted one.
	 * @param member The member's ID.
	 * @param field The `TM_*` field index.
	 * @returns The word.
	 */
	override memberField(member: number, field: number): number {
		return member < this.memberCount
			? super.memberField(member, field)
			: this.#members[(member - this.memberCount) * MEMBER_WORDS + field];
	}

	/**
	 * Reads one field of a symbol record, the buffer's or a mounted one.
	 * @param symbol The symbol's ID.
	 * @param field The `SY_*` field index.
	 * @returns The word.
	 */
	override symbolField(symbol: number, field: number): number {
		if (symbol >= MADE_BASE) {
			return this.#madeSymbols[
				(symbol - MADE_BASE) * TYPE_SYMBOL_WORDS + field
			];
		}

		return symbol < this.symbolCount
			? super.symbolField(symbol, field)
			: this.#symbols[
					(symbol - this.symbolCount) * TYPE_SYMBOL_WORDS + field
				];
	}

	/**
	 * The string with an ID, the buffer's or the mounted buffer's.
	 * @param id The string ID.
	 * @returns The string.
	 */
	override string(id: number): string {
		if (id >= MADE_BASE) {
			return this.#madeStrings[id - MADE_BASE];
		}

		const bases = this.#stringBases;

		if (id < bases[0]) {
			return super.string(id);
		}

		let at = 0;

		while (id >= bases[at + 1]) {
			at++;
		}

		return this.#mounted[at].string(id - bases[at]);
	}

	/**
	 * The type parameters of a type, the buffer's or a mounted one's.
	 * @param type The type's ID.
	 * @returns The pool handle of the groups, or `0` for a type with none.
	 */
	override typeParameters(type: number): number {
		return type < this.typeCount
			? super.typeParameters(type)
			: (this.#parameters.get(type) ?? 0);
	}

	/**
	 * The function a type is called through, the buffer's or a mounted
	 * one's.
	 * @param type The type's ID.
	 * @returns The function's type ID, or `0`.
	 */
	override callSignature(type: number): number {
		return type < this.typeCount
			? super.callSignature(type)
			: (this.#calls.get(type) ?? 0);
	}

	/**
	 * The function `new` goes through, the buffer's or a mounted one's.
	 * @param type The type's ID.
	 * @returns The function's type ID, or `0`.
	 */
	override constructSignature(type: number): number {
		return type < this.typeCount
			? super.constructSignature(type)
			: (this.#constructs.get(type) ?? 0);
	}

	/**
	 * What a type's member run leaves out, the buffer's or a mounted one.
	 * @param type The object type's ID.
	 * @returns The pool handle of the list, or `0` for a type with none.
	 */
	override extraMembers(type: number): number {
		return type < this.typeCount
			? super.extraMembers(type)
			: (this.#extras.get(type) ?? 0);
	}

	/**
	 * How a function takes its arguments, the buffer's or a mounted one.
	 * @param type The function's type ID.
	 * @returns The pool handle of the markers, or `0` for a function
	 *      whose every parameter is required.
	 */
	override parameterMarkers(type: number): number {
		return type < this.typeCount
			? super.parameterMarkers(type)
			: (this.#markers.get(type) ?? 0);
	}

	/**
	 * The order a call tries an overloaded function's signatures in, the
	 * buffer's or a mounted one's.
	 * @param type The overloaded function's type ID.
	 * @returns The pool handle of the signatures in that order, or `0`
	 *      when it is the order the record lists them in.
	 */
	override callOrder(type: number): number {
		return type < this.typeCount
			? super.callOrder(type)
			: (this.#orders.get(type) ?? 0);
	}

	/**
	 * Copies another buffer's types in beside this one's, so that each has
	 * an ID here. A buffer is mounted once.
	 *
	 * Every record is copied, with each type ID, string ID, and list it
	 * holds moved to where it is here, and so are a type's type
	 * parameters, its signatures, and what its member run leaves out. A
	 * record's node is left behind with the program it belongs to, and a
	 * symbol names its type and nothing in this program's scopes.
	 * @param source The buffer to mount.
	 * @param library Whether it is the standard library's own buffer,
	 *      whose every symbol is then one of the library's here.
	 * @returns What to add to the ID a type has in `source` for its ID
	 *      here. An intrinsic type's ID is the same in both.
	 */
	mount(source: TypesBufferReader, library = false): number {
		const offset =
			this.typeCount +
			this.#records.length / TYPE_WORDS -
			TYPE_INTRINSIC_COUNT;
		const bases = this.#stringBases;
		const strings = bases[bases.length - 1];
		const pool = this.#pool;
		const base = this.words.length;

		// Past the buffer's members and symbols, and any made before this.
		const members = this.memberCount + this.#members.length / MEMBER_WORDS;
		const symbols =
			this.symbolCount + this.#symbols.length / TYPE_SYMBOL_WORDS;

		/** A list's items are type IDs, string IDs, or neither. */
		const TYPED = 1;
		const STRINGS = 2;
		const PLAIN = 0;

		/**
		 * The ID here of a type of the mounted buffer.
		 * @param type The type's ID there.
		 * @returns Its ID here.
		 */
		const moved = (type: number): number =>
			type < TYPE_INTRINSIC_COUNT ? type : type + offset;

		/**
		 * Copies a list of the mounted buffer into the made pool.
		 * @param handle The list's pool handle there.
		 * @param items What its items are.
		 * @returns The copy's pool handle here, `0` for the empty list.
		 */
		const copied = (handle: number, items: number): number => {
			if (handle === 0) {
				return 0;
			}

			const count = source.listCount(handle);
			const made = base + pool.length;

			pool.push(count);

			for (let i = 0; i < count; i++) {
				const item = source.listItem(handle, i);

				pool.push(
					items === TYPED
						? moved(item)
						: items === STRINGS
							? item + strings
							: item,
				);
			}

			return made;
		};

		this.#mounted.push(source);
		bases.push(strings + source.words[TYPES_H_STRING_COUNT]);

		for (let type = TYPE_INTRINSIC_COUNT; type < source.typeCount; type++) {
			const flags = source.typeField(type, TY_FLAGS);
			const shape = source.typeField(type, TY_SHAPE);
			const symbol = source.typeField(type, TY_SYMBOL);
			const count = source.typeField(type, TY_MEMBER_COUNT);
			const first = source.typeField(type, TY_DATA0);
			const second = source.typeField(type, TY_DATA1);
			let data0: number;
			let data1: number;

			// What the two words hold turns on what the record is.
			if ((flags & (TYF_UNION | TYF_INTERSECTION)) !== 0) {
				data0 = copied(first, TYPED);
				data1 = second;
			} else if (
				flags === TYF_STRING_LITERAL ||
				flags === TYF_NUMBER_LITERAL ||
				flags === TYF_BIGINT_LITERAL
			) {
				data0 = first + strings;
				data1 = second;
			} else if (flags === TYF_ENUM_LITERAL) {
				data0 = first + strings;
				data1 = moved(second);
			} else if (flags === TYF_TYPE_PARAMETER) {
				data0 = moved(first);
				data1 = moved(second);
			} else if ((flags & TYF_TEMPLATE_LITERAL) !== 0) {
				data0 = copied(first, STRINGS);
				data1 = copied(second, TYPED);
			} else if ((flags & TYF_OBJECT) === 0) {
				data0 = first;
				data1 = second;
			} else if ((shape & TYS_PREDICATE) !== 0) {
				data0 = first;
				data1 = moved(second);
			} else if ((shape & TYS_TUPLE) !== 0) {
				data0 = copied(first, TYPED);
				data1 = copied(second, PLAIN);
			} else {
				data0 = copied(first, TYPED);
				data1 = moved(second);
			}

			this.#records.push(
				flags,
				shape,
				symbol === 0 ? 0 : symbol + symbols,
				data0,
				data1,
				count === 0
					? 0
					: source.typeField(type, TY_MEMBER_FIRST) + members,
				count,
				0,
			);

			const markers = source.parameterMarkers(type);
			const order = source.callOrder(type);
			const parameters = source.typeParameters(type);
			const called = source.callSignature(type);
			const constructed = source.constructSignature(type);

			if (markers !== 0) {
				this.#markers.set(type + offset, copied(markers, PLAIN));
			}

			if (order !== 0) {
				this.#orders.set(type + offset, copied(order, TYPED));
			}

			if (called !== 0) {
				this.#calls.set(type + offset, moved(called));
			}

			if (constructed !== 0) {
				this.#constructs.set(type + offset, moved(constructed));
			}

			// How many one declaration has, then each declaration's.
			if (parameters !== 0) {
				const size = source.listCount(parameters);

				this.#parameters.set(type + offset, base + pool.length);
				pool.push(size, source.listItem(parameters, 0));

				for (let at = 1; at < size; at++) {
					pool.push(moved(source.listItem(parameters, at)));
				}
			}

			// Groups laid out as members are, after a word that is neither.
			const extra = source.extraMembers(type);

			if (extra !== 0) {
				const size = source.listCount(extra);

				this.#extras.set(type + offset, base + pool.length);
				pool.push(size, source.listItem(extra, 0));

				for (let at = 1; at < size; at += MEMBER_WORDS) {
					const flags = source.listItem(extra, at + TM_FLAGS);
					const name = source.listItem(extra, at + TM_NAME);

					pool.push(
						(flags & TMF_INDEX_KEYED) !== 0
							? moved(name)
							: name + strings,
						moved(source.listItem(extra, at + TM_TYPE)),
						flags,
						0,
					);
				}
			}
		}

		for (let member = 0; member < source.memberCount; member++) {
			this.#members.push(
				source.memberField(member, TM_NAME) + strings,
				moved(source.memberField(member, TM_TYPE)),
				source.memberField(member, TM_FLAGS),
				0,
			);
		}

		for (let symbol = 0; symbol < source.symbolCount; symbol++) {
			const specifier = source.symbolField(symbol, SY_SPECIFIER);

			this.#symbols.push(
				source.symbolField(symbol, SY_NAME) + strings,
				library ? TYO_LIB : source.symbolField(symbol, SY_ORIGIN),
				specifier === 0 ? 0 : specifier + strings,
				0,
				0,
			);
		}

		return offset;
	}

	/**
	 * A record of the buffer's with other types in its list, made the
	 * first time it is asked for: a signature with its type parameters
	 * replaced, `(x: string) => string` for `(x: T) => T`, and the
	 * `string[]` or `Box<string>` such a signature takes or returns.
	 *
	 * The copy is what the record it is made from is — the same flags,
	 * shape, symbol, and node, and for a function the same markers. It
	 * has no type parameters of its own unless it is asked to keep the
	 * record's: a signature whose own are replaced has none left, and
	 * one read through another's arguments still has its own.
	 * @param source The ID of the record copied: a function, a reference,
	 *      an array, or a tuple.
	 * @param items What its list holds in the copy: the parameters' types,
	 *      the type arguments, or the elements.
	 * @param second Its second data word in the copy: a function's return
	 *      type, what a generic alias's arguments make of it, or a
	 *      tuple's markers.
	 * @param generic Whether the copy keeps the record's type
	 *      parameters, or the type parameters it has in their place:
	 *      one group, each made by `derivedParameter()` or the
	 *      record's own.
	 * @returns The copy's type ID, the same for the same four.
	 */
	derived(
		source: number,
		items: readonly number[],
		second: number,
		generic: boolean | readonly number[] = false,
	): number {
		const key = `${source}:${items.join(",")}:${second}${
			generic === false
				? ""
				: `<${generic === true ? "" : generic.join(",")}`
		}`;
		const known = this.#derived.get(key);

		if (known !== undefined) {
			return known;
		}

		let list = 0;

		if (items.length > 0) {
			list = this.words.length + this.#pool.length;
			this.#pool.push(items.length);

			for (let i = 0; i < items.length; i++) {
				this.#pool.push(items[i]);
			}
		}

		const type = this.typeCount + this.#records.length / TYPE_WORDS;
		const markers = this.parameterMarkers(source);

		this.#records.push(
			this.typeField(source, TY_FLAGS),
			this.typeField(source, TY_SHAPE),
			this.typeField(source, TY_SYMBOL),
			list,
			second,
			0,
			0,
			this.typeField(source, TY_NODE),
		);

		if (markers !== 0) {
			this.#markers.set(type, markers);
		}

		if (generic === true) {
			this.#parameters.set(type, this.typeParameters(source));
		} else if (generic !== false) {
			this.#parameters.set(type, this.words.length + this.#pool.length);
			this.#pool.push(generic.length + 1, generic.length);

			for (let i = 0; i < generic.length; i++) {
				this.#pool.push(generic[i]);
			}
		}

		this.#derived.set(key, type);

		return type;
	}

	/**
	 * A type parameter of the buffer's that extends and defaults to
	 * other types, made the first time it is asked for: the
	 * `U extends string` a `con<U extends A>(u: U): U` has once `A` is
	 * `string`. The copy has the record's name and node, and is a type
	 * parameter apart from it.
	 * @param source The ID of the type parameter copied.
	 * @param constraint What the copy extends, `TYPE_NONE` for nothing.
	 * @param fallback What it defaults to, `TYPE_NONE` for nothing.
	 * @returns The copy's type ID, the same for the same three.
	 */
	derivedParameter(
		source: number,
		constraint: number,
		fallback: number,
	): number {
		const key = `${source}^${constraint},${fallback}`;
		const known = this.#derived.get(key);

		if (known !== undefined) {
			return known;
		}

		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		this.#records.push(
			this.typeField(source, TY_FLAGS),
			this.typeField(source, TY_SHAPE),
			this.typeField(source, TY_SYMBOL),
			constraint,
			fallback,
			0,
			0,
			this.typeField(source, TY_NODE),
		);
		this.#derived.set(key, type);

		return type;
	}

	/**
	 * An object type of the buffer's with other types for its members,
	 * made the first time it is asked for: `{ value: string }` for
	 * `{ value: T }`. The copy is what the record it is made from is,
	 * with members of the same names and flags in the same order.
	 * @param source The ID of the object type copied.
	 * @param types The type of each of its members in the copy.
	 * @returns The copy's type ID, the same for the same two.
	 */
	derivedObject(source: number, types: readonly number[]): number {
		const key = `${source}{${types.join(",")}`;
		const known = this.#derived.get(key);

		if (known !== undefined) {
			return known;
		}

		const first = this.typeField(source, TY_MEMBER_FIRST);
		const run = this.memberCount + this.#members.length / MEMBER_WORDS;
		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		for (let i = 0; i < types.length; i++) {
			this.#members.push(
				this.memberField(first + i, TM_NAME),
				types[i],
				this.memberField(first + i, TM_FLAGS),
				this.memberField(first + i, TM_NODE),
			);
		}

		this.#records.push(
			this.typeField(source, TY_FLAGS),
			this.typeField(source, TY_SHAPE),
			this.typeField(source, TY_SYMBOL),
			this.typeField(source, TY_DATA0),
			this.typeField(source, TY_DATA1),
			run,
			types.length,
			this.typeField(source, TY_NODE),
		);
		this.#derived.set(key, type);

		return type;
	}

	/**
	 * An object type of the buffer's with members added that it lacks,
	 * each optional and `undefined`, made the first time it is asked
	 * for: `{ b: number; d?: undefined }` for `{ b: number }`. That is
	 * what the checker makes of an object literal read beside others
	 * that have the members. The copy has no node: it is what no
	 * expression writes.
	 * @param source The ID of the object type copied.
	 * @param missing The string ID of each member's name, in order.
	 * @returns The copy's type ID, the same for the same two.
	 */
	widenedObject(source: number, missing: readonly number[]): number {
		const key = `${source}?${missing.join(",")}`;
		const known = this.#derived.get(key);

		if (known !== undefined) {
			return known;
		}

		const first = this.typeField(source, TY_MEMBER_FIRST);
		const count = this.typeField(source, TY_MEMBER_COUNT);
		const run = this.memberCount + this.#members.length / MEMBER_WORDS;
		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		for (let i = 0; i < count; i++) {
			this.#members.push(
				this.memberField(first + i, TM_NAME),
				this.memberField(first + i, TM_TYPE),
				this.memberField(first + i, TM_FLAGS),
				this.memberField(first + i, TM_NODE),
			);
		}

		for (let i = 0; i < missing.length; i++) {
			this.#members.push(missing[i], TYPE_UNDEFINED, TMF_OPTIONAL, 0);
		}

		this.#records.push(
			this.typeField(source, TY_FLAGS),
			this.typeField(source, TY_SHAPE),
			this.typeField(source, TY_SYMBOL),
			this.typeField(source, TY_DATA0),
			this.typeField(source, TY_DATA1),
			run,
			count + missing.length,
			0,
		);
		this.#derived.set(key, type);

		return type;
	}

	/**
	 * One function whose signatures are those of several, made the first
	 * time it is asked for: what the methods of one name that a class
	 * and an interface each declare are together.
	 * @param signatures The signatures' function type IDs, two or more,
	 *      in the order they are listed in.
	 * @param order The same signatures in the order a call tries them.
	 * @param returns The type ID every signature returns, `TYPE_NONE`
	 *      where they differ.
	 * @returns The overloaded function's type ID, the same for the same
	 *      signatures in the same two orders.
	 */
	overloaded(
		signatures: readonly number[],
		order: readonly number[],
		returns: number,
	): number {
		const key = `(${signatures.join(",")}|${order.join(",")}`;
		const known = this.#derived.get(key);

		if (known !== undefined) {
			return known;
		}

		const pool = this.#pool;
		const listed = this.words.length + pool.length;

		pool.push(signatures.length);

		for (let i = 0; i < signatures.length; i++) {
			pool.push(signatures[i]);
		}

		const tried = this.words.length + pool.length;

		pool.push(order.length);

		for (let i = 0; i < order.length; i++) {
			pool.push(order[i]);
		}

		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		this.#records.push(
			TYF_OBJECT,
			TYS_FUNCTION | TYS_OVERLOADED,
			0,
			listed,
			returns,
			0,
			0,
			this.typeField(signatures[0], TY_NODE),
		);
		this.#orders.set(type, tried);
		this.#derived.set(key, type);

		return type;
	}

	/**
	 * A reference to a class or an interface of the standard library by
	 * its name, made the first time it is asked for: what the walk writes
	 * for the name in a file that mentions it, for a file that may not.
	 * It has a symbol of its own, which names the type and says where it
	 * comes from, and no type arguments.
	 * @param name The type's name in the standard library.
	 * @returns The reference's type ID, the same for the same name.
	 */
	libReference(name: string): number {
		const known = this.#libReferences.get(name);

		if (known !== undefined) {
			return known;
		}

		const symbol = MADE_BASE + this.#madeStrings.length;
		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		// One name to a symbol, so the two are numbered alike.
		this.#madeSymbols.push(symbol, TYO_LIB, 0, 0, 0);
		this.#madeStrings.push(name);
		this.#records.push(
			TYF_OBJECT,
			TYS_REFERENCE,
			symbol + 1,
			0,
			0,
			0,
			0,
			0,
		);
		this.#libReferences.set(name, type);

		return type;
	}

	/**
	 * A type parameter of a class or an interface of the standard
	 * library by its name, made the first time it is asked for. The
	 * library's own has no ID here; this one stands for it where a type
	 * of the library's is written out, and says nothing of a constraint
	 * or a default.
	 * @param name The type parameter's name.
	 * @returns The type parameter's type ID, the same for the same name.
	 */
	libTypeParameter(name: string): number {
		const key = `<${name}>`;
		const known = this.#libReferences.get(key);

		if (known !== undefined) {
			return known;
		}

		const symbol = MADE_BASE + this.#madeStrings.length;
		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		this.#madeSymbols.push(symbol, TYO_LIB, 0, 0, 0);
		this.#madeStrings.push(name);
		this.#records.push(TYF_TYPE_PARAMETER, 0, symbol + 1, 0, 0, 0, 0, 0);
		this.#libReferences.set(key, type);

		return type;
	}

	/**
	 * A reference to a class or an interface of the standard library
	 * with type arguments, made the first time it is asked for.
	 * @param name The type's name in the standard library.
	 * @param args The type arguments' type IDs, one or more.
	 * @returns The reference's type ID, the same for the same name and
	 *      arguments.
	 */
	libReferenceTo(name: string, args: readonly number[]): number {
		const key = `${name}<${args.join(",")}>`;
		const known = this.#libReferences.get(key);

		if (known !== undefined) {
			return known;
		}

		// The symbol the bare reference has names this one too.
		const symbol = this.typeField(this.libReference(name), TY_SYMBOL);
		const list = this.words.length + this.#pool.length;

		this.#pool.push(args.length);

		for (let i = 0; i < args.length; i++) {
			this.#pool.push(args[i]);
		}

		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		this.#records.push(TYF_OBJECT, TYS_REFERENCE, symbol, list, 0, 0, 0, 0);
		this.#libReferences.set(key, type);

		return type;
	}

	/**
	 * The type of one number, made the first time it is asked for: what
	 * the walk writes for the literal in a file that writes it, for a
	 * file that may not.
	 * @param text The number as the walk would spell it, `2`.
	 * @returns The literal's type ID, the same for the same text.
	 */
	numberLiteral(text: string): number {
		const known = this.#numberLiterals.get(text);

		if (known !== undefined) {
			return known;
		}

		const made = MADE_BASE + this.#madeStrings.length;
		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		// A string with no symbol behind it, numbered as the symbols are.
		this.#madeSymbols.push(made, 0, 0, 0, 0);
		this.#madeStrings.push(text);
		this.#records.push(TYF_NUMBER_LITERAL, 0, 0, made, 0, 0, 0, 0);
		this.#numberLiterals.set(text, type);

		return type;
	}

	/**
	 * The type of one string, made the first time it is asked for: what
	 * the walk writes for the literal in a file that writes it, for a
	 * file that may not.
	 * @param text The string's value, `x` for `"x"`.
	 * @returns The literal's type ID, the same for the same text.
	 */
	stringLiteral(text: string): number {
		const known = this.#stringLiterals.get(text);

		if (known !== undefined) {
			return known;
		}

		const made = MADE_BASE + this.#madeStrings.length;
		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		// A string with no symbol behind it, numbered as the symbols are.
		this.#madeSymbols.push(made, 0, 0, 0, 0);
		this.#madeStrings.push(text);
		this.#records.push(TYF_STRING_LITERAL, 0, 0, made, 0, 0, 0, 0);
		this.#stringLiterals.set(text, type);

		return type;
	}

	/**
	 * An indexed access type of two types, made the first time it is
	 * asked for: the `{ x: 1 }[U]` an `A[U]` is once `A` is
	 * `{ x: 1 }`. It is a type the analysis reads past, as the one the
	 * program wrote is, with no node: the two types are in its record.
	 * @param object The ID of the type that is read from.
	 * @param index The ID of the type it is read by.
	 * @returns The type's ID, the same for the same two.
	 */
	indexed(object: number, index: number): number {
		const key = `${object}[${index}`;
		const known = this.#derived.get(key);

		if (known !== undefined) {
			return known;
		}

		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		this.#records.push(
			TYF_UNKNOWN,
			TYS_DEFERRED,
			0,
			object,
			index,
			0,
			0,
			0,
		);
		this.#derived.set(key, type);

		return type;
	}

	/**
	 * The union of some types, made the first time it is asked for.
	 * @param parts The constituents, two or more, already reduced: no
	 *      union among them, and no type twice.
	 * @returns The union's type ID, the same for the same constituents in
	 *      the same order.
	 */
	union(parts: readonly number[]): number {
		const key = parts.join(",");
		const known = this.#unions.get(key);

		if (known !== undefined) {
			return known;
		}

		/*
		 * No handle the buffer gives out reaches the length of the buffer,
		 * so one at or past it is a made list's.
		 */
		const list = this.words.length + this.#pool.length;
		let flags = TYF_UNION;

		this.#pool.push(parts.length);

		for (let i = 0; i < parts.length; i++) {
			flags |= this.typeField(parts[i], TY_FLAGS);
			this.#pool.push(parts[i]);
		}

		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		for (let field = 0; field < TYPE_WORDS; field++) {
			this.#records.push(0);
		}

		this.#records[this.#records.length - TYPE_WORDS + TY_FLAGS] = flags;
		this.#records[this.#records.length - TYPE_WORDS + TY_DATA0] = list;
		this.#unions.set(key, type);

		return type;
	}
}
